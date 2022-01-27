import crypto from 'crypto';
import { EndpointSecret } from '../shared/types';

export const HEADER_SIGNATURE = 'x-hookrelay-signature';
export const HEADER_DELIVERY_ID = 'x-hookrelay-delivery';
export const HEADER_EVENT_ID = 'x-hookrelay-event';
export const HEADER_TOPIC = 'x-hookrelay-topic';

export function generateSecret(prefix = 'whsec_'): string {
  return `${prefix}${crypto.randomBytes(24).toString('hex')}`;
}

export function maskSecret(value: string): string {
  return value.length <= 10 ? '***' : `${value.slice(0, 8)}...${value.slice(-4)}`;
}

export function computeHmacHex(payload: string, timestampSec: number, secret: string): string {
  return crypto.createHmac('sha256', secret).update(`${timestampSec}.${payload}`, 'utf8').digest('hex');
}

export function signWebhookPayload(
  payload: string,
  secrets: Array<EndpointSecret | string>,
  nowSec = Math.floor(Date.now() / 1000)
): string {
  const first = secrets[0];
  const value = typeof first === 'string' ? first : first?.value;
  if (!value) throw new Error('No active signing secret available');
  return `t=${nowSec},v1=${computeHmacHex(payload, nowSec, value)}`;
}
