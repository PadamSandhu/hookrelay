export interface BackoffOptions {
  baseMs?: number;
  maxMs?: number;
  factor?: number;
  jitterRatio?: number;
  seed?: number;
}

export function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function calculateBackoffDelayMs(attemptNumber: number, options: BackoffOptions = {}): number {
  const baseMs = Math.max(1, options.baseMs ?? 1000);
  const maxMs = Math.max(baseMs, options.maxMs ?? 600000);
  const factor = Math.max(1, options.factor ?? 2);
  const jitterRatio = Math.min(1, Math.max(0, options.jitterRatio ?? 0.25));
  const raw = Math.min(maxMs, baseMs * Math.pow(factor, Math.max(0, attemptNumber - 1)));
  if (jitterRatio === 0) return Math.round(raw);
  const rng = options.seed !== undefined ? createSeededRng(options.seed + attemptNumber * 7919) : Math.random;
  const delta = (rng() * 2 - 1) * (raw * jitterRatio);
  return Math.max(1, Math.min(maxMs, Math.round(raw + delta)));
}

export function parseRetryAfterMs(headerValue: string | undefined, nowMs = Date.now()): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number.parseInt(trimmed, 10);
    return Number.isFinite(seconds) ? Math.max(0, seconds * 1000) : null;
  }
  const parsedDate = Date.parse(trimmed);
  return Number.isFinite(parsedDate) ? Math.max(0, parsedDate - nowMs) : null;
}
