import http from 'http';
import https from 'https';
import { URL } from 'url';
import { BackoffOptions, calculateBackoffDelayMs, parseRetryAfterMs } from './backoff';
import {
  CircuitConfig,
  DEFAULT_COOLDOWN_MS,
  evaluateCircuitAccess,
  isCircuitBreakerFailure,
  isRetryableHttpOutcome,
  recordCircuitOutcome
} from './circuit-breaker';
import {
  HEADER_ATTEMPT,
  HEADER_DELIVERY_ID,
  HEADER_EVENT_ID,
  HEADER_REPLAY,
  HEADER_SIGNATURE,
  HEADER_TOPIC,
  activeSecretsAt,
  signWebhookPayload
} from './signing';
import { HookRelayStore } from '../server/store';
import { DeliveryAttempt, DeliveryJob } from '../shared/types';

export interface HttpSendResult {
  statusCode: number | null;
  headers: Record<string, string>;
  bodySnippet: string | null;
  errorReason: string | null;
  durationMs: number;
}

export type HttpSender = (params: {
  url: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
}) => Promise<HttpSendResult>;

export interface DispatcherOptions {
  backoff?: BackoffOptions;
  circuit?: CircuitConfig;
  sender?: HttpSender;
  now?: () => number;
}

const MAX_SNIPPET_BYTES = 4096;

export async function defaultHttpSender(params: {
  url: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
}): Promise<HttpSendResult> {
  const startedAt = Date.now();
  const target = new URL(params.url);
  const transport = target.protocol === 'https:' ? https : http;

  return new Promise<HttpSendResult>((resolve) => {
    let settled = false;
    const finish = (result: HttpSendResult) => {
      if (!settled) { settled = true; resolve(result); }
    };

    const req = transport.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || (target.protocol === 'https:' ? 443 : 80),
        path: `${target.pathname}${target.search}`,
        method: 'POST',
        headers: { ...params.headers, 'content-length': Buffer.byteLength(params.body, 'utf8').toString() }
      },
      (res) => {
        const chunks: Buffer[] = [];
        let collected = 0;
        res.on('data', (chunk: Buffer) => {
          if (collected < MAX_SNIPPET_BYTES) {
            const slice = chunk.subarray(0, MAX_SNIPPET_BYTES - collected);
            chunks.push(slice);
            collected += slice.length;
          }
        });
        res.on('end', () => {
          const responseHeaders: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers)) {
            if (typeof v === 'string') responseHeaders[k.toLowerCase()] = v;
            else if (Array.isArray(v)) responseHeaders[k.toLowerCase()] = v.join(', ');
          }
          const rawSnippet = Buffer.concat(chunks).toString('utf8');
          const statusCode = res.statusCode ?? null;
          const isOk = statusCode !== null && statusCode >= 200 && statusCode < 300;
          finish({
            statusCode,
            headers: responseHeaders,
            bodySnippet: rawSnippet.length > 0 ? rawSnippet : null,
            errorReason: isOk ? null : `HTTP ${statusCode ?? 'unknown'}`,
            durationMs: Math.max(1, Date.now() - startedAt)
          });
        });
      }
    );

    req.setTimeout(params.timeoutMs, () => req.destroy(new Error(`Request timed out after ${params.timeoutMs}ms`)));
    req.on('error', (err) => finish({
      statusCode: null,
      headers: {},
      bodySnippet: null,
      errorReason: err.message || 'network error',
      durationMs: Math.max(1, Date.now() - startedAt)
    }));
    req.write(params.body);
    req.end();
  });
}

export class DeliveryDispatcher {
  private store: HookRelayStore;
  private backoff: BackoffOptions;
  private circuit: CircuitConfig;
  private sender: HttpSender;
  private now: () => number;
  private rateBuckets = new Map<string, number[]>();

  constructor(store: HookRelayStore, options: DispatcherOptions = {}) {
    this.store = store;
    this.backoff = options.backoff ?? {};
    this.circuit = options.circuit ?? {};
    this.sender = options.sender ?? defaultHttpSender;
    this.now = options.now ?? (() => Date.now());
  }

  private isRateLimited(endpointId: string, limitPerSec: number, nowMs: number): boolean {
    const timestamps = (this.rateBuckets.get(endpointId) ?? []).filter((ts) => ts > nowMs - 1000);
    if (timestamps.length >= limitPerSec) {
      this.rateBuckets.set(endpointId, timestamps);
      return true;
    }
    timestamps.push(nowMs);
    this.rateBuckets.set(endpointId, timestamps);
    return false;
  }

  async processDelivery(delivery: DeliveryJob): Promise<{
    outcome: 'delivered' | 'retrying' | 'dlq' | 'circuit_skipped' | 'rate_limited';
    attempt?: DeliveryAttempt;
  }> {
    const nowMs = this.now();
    const endpoint = this.store.getEndpoint(delivery.endpointId);
    const event = this.store.getEvent(delivery.eventId);
    if (!endpoint || !event) return { outcome: 'dlq' };

    const circuitCheck = evaluateCircuitAccess(
      {
        circuitState: endpoint.circuitState,
        consecutiveFailures: endpoint.consecutiveFailures,
        consecutiveSuccesses: endpoint.consecutiveSuccesses,
        circuitOpenedAt: endpoint.circuitOpenedAt
      },
      nowMs,
      this.circuit
    );

    if (!circuitCheck.allowed) {
      const retryAt = (endpoint.circuitOpenedAt ?? nowMs) + (this.circuit.cooldownMs ?? DEFAULT_COOLDOWN_MS);
      this.store.markDeliveryCircuitSkipped(delivery.id, retryAt, nowMs);
      return { outcome: 'circuit_skipped' };
    }
    if (circuitCheck.next.circuitState !== endpoint.circuitState) {
      this.store.updateEndpointCircuit(endpoint.id, circuitCheck.next, nowMs);
    }
    if (this.isRateLimited(endpoint.id, endpoint.rateLimitPerSec, nowMs)) {
      return { outcome: 'rate_limited' };
    }

    const rawBody = JSON.stringify({ id: event.id, topic: event.topic, createdAt: event.createdAt, data: event.payload });
    const signingSecrets = activeSecretsAt(endpoint.secrets, nowMs);
    const signatureHeader = signWebhookPayload(
      rawBody,
      signingSecrets.length > 0 ? signingSecrets : endpoint.secrets.map((s) => s.value),
      Math.floor(nowMs / 1000)
    );

    const priorAttempts = this.store.listAttempts(delivery.id).length;
    const isReplay = priorAttempts > delivery.attemptCount;
    const requestHeaders: Record<string, string> = {
      ...event.headers,
      'content-type': 'application/json',
      'user-agent': 'hookrelay/1.0',
      [HEADER_SIGNATURE]: signatureHeader,
      [HEADER_DELIVERY_ID]: delivery.id,
      [HEADER_EVENT_ID]: event.id,
      [HEADER_TOPIC]: event.topic,
      [HEADER_ATTEMPT]: String(priorAttempts + 1),
      'x-hookrelay-gateway': '1'
    };
    if (isReplay) requestHeaders[HEADER_REPLAY] = 'true';

    const sendResult = await this.sender({ url: endpoint.url, headers: requestHeaders, body: rawBody, timeoutMs: endpoint.timeoutMs });
    const completedAt = this.now();
    const succeeded = sendResult.statusCode !== null && sendResult.statusCode >= 200 && sendResult.statusCode < 300;

    if (succeeded) {
      this.store.updateEndpointCircuit(endpoint.id, recordCircuitOutcome(circuitCheck.next, true, completedAt, this.circuit), completedAt);
      const attempt = this.store.recordAttemptOutcome({
        deliveryId: delivery.id, isReplay, requestHeaders, requestBody: rawBody,
        responseStatus: sendResult.statusCode, responseHeaders: sendResult.headers,
        responseSnippet: sendResult.bodySnippet, errorReason: null, durationMs: sendResult.durationMs,
        nextStatus: 'delivered', nextAttemptCount: delivery.attemptCount + 1, nextAttemptAt: completedAt, nowMs: completedAt
      });
      return { outcome: 'delivered', attempt };
    }

    if (isCircuitBreakerFailure(sendResult.statusCode)) {
      this.store.updateEndpointCircuit(endpoint.id, recordCircuitOutcome(circuitCheck.next, false, completedAt, this.circuit), completedAt);
    }

    const nextAttemptCount = delivery.attemptCount + 1;
    const retryable = isRetryableHttpOutcome(sendResult.statusCode) && nextAttemptCount < delivery.maxAttempts;
    const delayMs = retryable
      ? (parseRetryAfterMs(sendResult.headers['retry-after'], completedAt) ?? calculateBackoffDelayMs(nextAttemptCount, this.backoff))
      : 0;
    const nextStatus = retryable ? 'retrying' : 'dlq';
    const attempt = this.store.recordAttemptOutcome({
      deliveryId: delivery.id, isReplay, requestHeaders, requestBody: rawBody,
      responseStatus: sendResult.statusCode, responseHeaders: sendResult.headers,
      responseSnippet: sendResult.bodySnippet, errorReason: sendResult.errorReason, durationMs: sendResult.durationMs,
      nextStatus, nextAttemptCount, nextAttemptAt: completedAt + delayMs, nowMs: completedAt
    });
    return { outcome: nextStatus, attempt };
  }

  async drainDue(limit = 25): Promise<{ processed: number; delivered: number; retrying: number; dlq: number; circuitSkipped: number }> {
    const due = this.store.listDueDeliveries(this.now(), limit);
    let delivered = 0; let retrying = 0; let dlq = 0; let circuitSkipped = 0;
    for (const job of due) {
      const res = await this.processDelivery(job);
      if (res.outcome === 'delivered') delivered += 1;
      else if (res.outcome === 'retrying') retrying += 1;
      else if (res.outcome === 'dlq') dlq += 1;
      else if (res.outcome === 'circuit_skipped') circuitSkipped += 1;
    }
    return { processed: due.length, delivered, retrying, dlq, circuitSkipped };
  }
}
