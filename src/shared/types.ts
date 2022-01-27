export type CircuitState = 'closed' | 'open' | 'half_open';
export type DeliveryStatus = 'pending' | 'retrying' | 'delivered' | 'dlq' | 'circuit_skipped';

export interface EndpointSecret {
  id: string;
  value: string;
  createdAt: number;
  expiresAt: number | null;
}

export interface Endpoint {
  id: string;
  name: string;
  url: string;
  topicPatterns: string[];
  secrets: EndpointSecret[];
  rateLimitPerSec: number;
  timeoutMs: number;
  maxAttempts: number;
  enabled: boolean;
  circuitState: CircuitState;
  consecutiveFailures: number;
  consecutiveSuccesses: number;
  circuitOpenedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface PublicEndpoint extends Omit<Endpoint, 'secrets'> {
  activeSecretPreview: string;
  rotatedSecretActive: boolean;
  secretGraceUntil: number | null;
}

export interface WebhookEvent {
  id: string;
  topic: string;
  idempotencyKey: string | null;
  payload: Record<string, unknown>;
  headers: Record<string, string>;
  createdAt: number;
}

export interface DeliveryJob {
  id: string;
  eventId: string;
  endpointId: string;
  topic: string;
  status: DeliveryStatus;
  attemptCount: number;
  maxAttempts: number;
  nextAttemptAt: number;
  lastStatusCode: number | null;
  lastDurationMs: number | null;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface DeliveryAttempt {
  id: string;
  deliveryId: string;
  attemptNumber: number;
  isReplay: boolean;
  requestHeaders: Record<string, string>;
  requestBody: string;
  responseStatus: number | null;
  responseHeaders: Record<string, string>;
  responseSnippet: string | null;
  errorReason: string | null;
  durationMs: number;
  attemptedAt: number;
}

export interface DlqEntry {
  id: string;
  deliveryId: string;
  eventId: string;
  endpointId: string;
  endpointName: string;
  endpointUrl: string;
  topic: string;
  attemptCount: number;
  lastStatusCode: number | null;
  lastError: string | null;
  replayedAt: number | null;
  failedAt: number;
}

export interface DeliveryDetail {
  delivery: DeliveryJob;
  event: WebhookEvent;
  endpoint: PublicEndpoint;
  attempts: DeliveryAttempt[];
  dlqEntry: DlqEntry | null;
}

export interface DiffLine {
  kind: 'same' | 'added' | 'removed';
  text: string;
  leftLine: number | null;
  rightLine: number | null;
}

export interface HeaderDiffItem {
  key: string;
  kind: 'same' | 'added' | 'removed' | 'changed';
  leftValue: string | null;
  rightValue: string | null;
}
