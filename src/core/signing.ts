import crypto from 'crypto';
import { EndpointSecret, SignatureVerifyInput, SignatureVerifyResult } from '../shared/types';

export const HEADER_SIGNATURE = 'x-hookrelay-signature';
export const HEADER_DELIVERY_ID = 'x-hookrelay-delivery';
export const HEADER_EVENT_ID = 'x-hookrelay-event';
export const HEADER_TOPIC = 'x-hookrelay-topic';
export const HEADER_ATTEMPT = 'x-hookrelay-attempt';
export const HEADER_REPLAY = 'x-hookrelay-replay';
export const DEFAULT_TOLERANCE_SEC = 300;
export const DEFAULT_MAX_FUTURE_SKEW_SEC = 60;

export function generateSecret(prefix = 'whsec_'): string {
  return `${prefix}${crypto.randomBytes(24).toString('hex')}`;
}

export function maskSecret(value: string): string {
  return value.length <= 10 ? '***' : `${value.slice(0, 8)}...${value.slice(-4)}`;
}

export function activeSecretsAt(secrets: EndpointSecret[], nowMs = Date.now()): EndpointSecret[] {
  return secrets
    .filter((entry) => entry.expiresAt === null || entry.expiresAt > nowMs)
    .sort((a, b) => b.createdAt - a.createdAt);
}

export function computeHmacHex(payload: string, timestampSec: number, secret: string): string {
  return crypto.createHmac('sha256', secret).update(`${timestampSec}.${payload}`, 'utf8').digest('hex');
}

export function signWebhookPayload(
  payload: string,
  secrets: Array<EndpointSecret | string>,
  nowSec = Math.floor(Date.now() / 1000)
): string {
  const nowMs = nowSec * 1000;
  const normalized: string[] = [];

  for (const item of secrets) {
    if (typeof item === 'string') {
      if (item.length > 0 && !normalized.includes(item)) normalized.push(item);
    } else if ((item.expiresAt === null || item.expiresAt > nowMs) && !normalized.includes(item.value)) {
      normalized.push(item.value);
    }
  }

  if (normalized.length === 0) {
    throw new Error('No active signing secret available');
  }

  const sigParts = normalized.map((secret) => `v1=${computeHmacHex(payload, nowSec, secret)}`);
  return `t=${nowSec},${sigParts.join(',')}`;
}

export function parseSignatureHeader(header: string): { timestampSec: number | null; v1Signatures: string[] } {
  if (!header || typeof header !== 'string') return { timestampSec: null, v1Signatures: [] };
  let timestampSec: number | null = null;
  const v1Signatures: string[] = [];

  for (const rawPart of header.split(',')) {
    const part = rawPart.trim();
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    const val = part.slice(eqIndex + 1).trim();
    if (key === 't' && /^\d+$/.test(val)) {
      const parsed = Number.parseInt(val, 10);
      if (Number.isSafeInteger(parsed)) timestampSec = parsed;
    } else if (key === 'v1' && val.length > 0) {
      v1Signatures.push(val.toLowerCase());
    }
  }

  return { timestampSec, v1Signatures };
}

function safeHexEqual(aHex: string, bHex: string): boolean {
  if (!/^[0-9a-f]+$/i.test(aHex) || !/^[0-9a-f]+$/i.test(bHex)) return false;
  if (aHex.length !== bHex.length || aHex.length % 2 !== 0) return false;
  const bufA = Buffer.from(aHex, 'hex');
  const bufB = Buffer.from(bHex, 'hex');
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

export function verifyWebhookSignature(input: SignatureVerifyInput): SignatureVerifyResult {
  const nowSec = input.nowSec ?? Math.floor(Date.now() / 1000);
  const toleranceSec = input.toleranceSec ?? DEFAULT_TOLERANCE_SEC;
  const maxFutureSkewSec = input.maxFutureSkewSec ?? DEFAULT_MAX_FUTURE_SKEW_SEC;
  const parsed = parseSignatureHeader(input.header);

  if (parsed.timestampSec === null) {
    return { valid: false, timestampSec: null, matchedSecretIndex: null, ageSec: null, reason: 'missing or malformed timestamp component', signaturesChecked: 0 };
  }
  const ageSec = nowSec - parsed.timestampSec;
  if (parsed.v1Signatures.length === 0) {
    return { valid: false, timestampSec: parsed.timestampSec, matchedSecretIndex: null, ageSec, reason: 'no v1 signature found in header', signaturesChecked: 0 };
  }
  if (ageSec > toleranceSec) {
    return { valid: false, timestampSec: parsed.timestampSec, matchedSecretIndex: null, ageSec, reason: `timestamp expired (${ageSec}s > ${toleranceSec}s tolerance)`, signaturesChecked: 0 };
  }
  if (-ageSec > maxFutureSkewSec) {
    return { valid: false, timestampSec: parsed.timestampSec, matchedSecretIndex: null, ageSec, reason: `timestamp exceeds max future skew (${-ageSec}s > ${maxFutureSkewSec}s)`, signaturesChecked: 0 };
  }

  let checked = 0;
  for (let sIdx = 0; sIdx < input.secrets.length; sIdx++) {
    const secret = input.secrets[sIdx];
    if (!secret) continue;
    const expected = computeHmacHex(input.payload, parsed.timestampSec, secret);
    for (const candidate of parsed.v1Signatures) {
      checked += 1;
      if (safeHexEqual(expected, candidate)) {
        return { valid: true, timestampSec: parsed.timestampSec, matchedSecretIndex: sIdx, ageSec, reason: null, signaturesChecked: checked };
      }
    }
  }

  return { valid: false, timestampSec: parsed.timestampSec, matchedSecretIndex: null, ageSec, reason: 'signature mismatch', signaturesChecked: checked };
}
