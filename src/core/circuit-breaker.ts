import { CircuitState } from '../shared/types';

export interface CircuitConfig {
  failureThreshold?: number;
  successThreshold?: number;
  cooldownMs?: number;
}

export interface CircuitSnapshot {
  circuitState: CircuitState;
  consecutiveFailures: number;
  consecutiveSuccesses: number;
  circuitOpenedAt: number | null;
}

export const DEFAULT_FAILURE_THRESHOLD = 5;
export const DEFAULT_SUCCESS_THRESHOLD = 2;
export const DEFAULT_COOLDOWN_MS = 30000;

export function isRetryableHttpOutcome(statusCode: number | null): boolean {
  return statusCode === null || statusCode === 408 || statusCode === 429 || statusCode >= 500;
}

export function isCircuitBreakerFailure(statusCode: number | null): boolean {
  return statusCode === null || statusCode === 429 || statusCode >= 500;
}

export function evaluateCircuitAccess(
  snapshot: CircuitSnapshot,
  nowMs = Date.now(),
  config: CircuitConfig = {}
): { allowed: boolean; next: CircuitSnapshot } {
  const cooldownMs = config.cooldownMs ?? DEFAULT_COOLDOWN_MS;
  if (snapshot.circuitState === 'closed' || snapshot.circuitState === 'half_open') return { allowed: true, next: snapshot };
  const openedAt = snapshot.circuitOpenedAt ?? nowMs;
  if (nowMs - openedAt >= cooldownMs) {
    return {
      allowed: true,
      next: { circuitState: 'half_open', consecutiveFailures: 0, consecutiveSuccesses: 0, circuitOpenedAt: snapshot.circuitOpenedAt }
    };
  }
  return { allowed: false, next: snapshot };
}

export function recordCircuitOutcome(
  snapshot: CircuitSnapshot,
  succeeded: boolean,
  nowMs = Date.now(),
  config: CircuitConfig = {}
): CircuitSnapshot {
  const failureThreshold = config.failureThreshold ?? DEFAULT_FAILURE_THRESHOLD;
  const successThreshold = config.successThreshold ?? DEFAULT_SUCCESS_THRESHOLD;

  if (succeeded) {
    if (snapshot.circuitState === 'half_open') {
      const nextSuccesses = snapshot.consecutiveSuccesses + 1;
      return nextSuccesses >= successThreshold
        ? { circuitState: 'closed', consecutiveFailures: 0, consecutiveSuccesses: 0, circuitOpenedAt: null }
        : { ...snapshot, consecutiveFailures: 0, consecutiveSuccesses: nextSuccesses };
    }
    return { circuitState: 'closed', consecutiveFailures: 0, consecutiveSuccesses: snapshot.consecutiveSuccesses + 1, circuitOpenedAt: null };
  }

  if (snapshot.circuitState === 'half_open') {
    return { circuitState: 'open', consecutiveFailures: failureThreshold, consecutiveSuccesses: 0, circuitOpenedAt: nowMs };
  }
  const nextFailures = snapshot.consecutiveFailures + 1;
  return nextFailures >= failureThreshold
    ? { circuitState: 'open', consecutiveFailures: nextFailures, consecutiveSuccesses: 0, circuitOpenedAt: nowMs }
    : { ...snapshot, consecutiveFailures: nextFailures, consecutiveSuccesses: 0 };
}
