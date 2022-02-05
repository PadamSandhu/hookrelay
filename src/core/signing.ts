import crypto from 'crypto';
import { EndpointSecret } from '../shared/types';

export const HEADER_SIGNATURE = 'x-hookrelay-signature';
export const HEADER_DELIVERY_ID = 'x-hookrelay-delivery';
export const HEADER_EVENT_ID = 'x-hookrelay-event';
export const HEADER_TOPIC = 'x-hookrelay-topic';
export const HEADER_ATTEMPT = 'x-hookrelay-attempt';
export const HEADER_REPLAY = 'x-hookrelay-replay';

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
  if (normalized.length === 0) throw new Error('No active signing secret available');
  return `t=${nowSec},${normalized.map((s) => `v1=${computeHmacHex(payload, nowSec, s)}`).join(',')}`;
}
