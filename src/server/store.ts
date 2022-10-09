import fs from 'fs';
import path from 'path';
import { nanoid } from 'nanoid';
import initSqlJs, { SqlDatabase, SqlValue } from 'sql.js';
import { CircuitSnapshot } from '../core/circuit-breaker';
import { generateSecret, maskSecret } from '../core/signing';
import { matchesAnyTopicPattern } from '../core/topic-matcher';
import {
  CreateEndpointInput,
  DeliveryAttempt,
  DeliveryDetail,
  DeliveryJob,
  DeliveryStatus,
  DlqEntry,
  Endpoint,
  EndpointSecret,
  MetricsOverview,
  PublicEndpoint,
  PublishEventInput,
  WebhookEvent
} from '../shared/types';

export interface StoreOptions {
  dbPath?: string;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS endpoints (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL, topic_patterns TEXT NOT NULL,
  secrets TEXT NOT NULL, rate_limit_per_sec INTEGER NOT NULL, timeout_ms INTEGER NOT NULL,
  max_attempts INTEGER NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
  circuit_state TEXT NOT NULL DEFAULT 'closed', consecutive_failures INTEGER NOT NULL DEFAULT 0,
  consecutive_successes INTEGER NOT NULL DEFAULT 0, circuit_opened_at INTEGER,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY, topic TEXT NOT NULL, idempotency_key TEXT UNIQUE,
  payload TEXT NOT NULL, headers TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS deliveries (
  id TEXT PRIMARY KEY, event_id TEXT NOT NULL, endpoint_id TEXT NOT NULL, topic TEXT NOT NULL,
  status TEXT NOT NULL, attempt_count INTEGER NOT NULL DEFAULT 0, max_attempts INTEGER NOT NULL,
  next_attempt_at INTEGER NOT NULL, last_status_code INTEGER, last_duration_ms INTEGER,
  last_error TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_deliveries_due ON deliveries(status, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_deliveries_endpoint ON deliveries(endpoint_id, created_at DESC);
CREATE TABLE IF NOT EXISTS attempts (
  id TEXT PRIMARY KEY, delivery_id TEXT NOT NULL, attempt_number INTEGER NOT NULL,
  is_replay INTEGER NOT NULL DEFAULT 0, request_headers TEXT NOT NULL, request_body TEXT NOT NULL,
  response_status INTEGER, response_headers TEXT NOT NULL, response_snippet TEXT,
  error_reason TEXT, duration_ms INTEGER NOT NULL, attempted_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_attempts_delivery ON attempts(delivery_id, attempt_number ASC);
CREATE TABLE IF NOT EXISTS dlq_entries (
  id TEXT PRIMARY KEY, delivery_id TEXT NOT NULL UNIQUE, event_id TEXT NOT NULL,
  endpoint_id TEXT NOT NULL, topic TEXT NOT NULL, attempt_count INTEGER NOT NULL,
  last_status_code INTEGER, last_error TEXT, replayed_at INTEGER, failed_at INTEGER NOT NULL
);
`;

export function toPublicEndpoint(endpoint: Endpoint, nowMs = Date.now()): PublicEndpoint {
  const sorted = [...endpoint.secrets].sort((a, b) => b.createdAt - a.createdAt);
  const active = sorted[0];
  const previous = sorted.find(
    (s, idx) => idx > 0 && (s.expiresAt === null || s.expiresAt > nowMs)
  );
  const { secrets: _secrets, ...rest } = endpoint;
  return {
    ...rest,
    activeSecretPreview: active ? maskSecret(active.value) : '***',
    rotatedSecretActive: Boolean(previous),
    secretGraceUntil: previous ? previous.expiresAt : null
  };
}

export class HookRelayStore {
  private db: SqlDatabase;
  private dbPath: string | null;

  constructor(db: SqlDatabase, dbPath: string | null) {
    this.db = db;
    this.dbPath = dbPath;
    this.db.run(SCHEMA_SQL);
  }

  persist(): void {
    if (!this.dbPath) return;
    const dir = path.dirname(this.dbPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.dbPath}.tmp`;
    fs.writeFileSync(tmpPath, Buffer.from(this.db.export()));
    fs.renameSync(tmpPath, this.dbPath);
  }

  close(): void {
    this.persist();
    this.db.close();
  }

  private queryAll(sql: string, params: SqlValue[] = []): Record<string, SqlValue>[] {
    const stmt = this.db.prepare(sql);
    try {
      stmt.bind(params);
      const rows: Record<string, SqlValue>[] = [];
      while (stmt.step()) rows.push(stmt.getAsObject());
      return rows;
    } finally {
      stmt.free();
    }
  }

  private queryOne(sql: string, params: SqlValue[] = []): Record<string, SqlValue> | null {
    const rows = this.queryAll(sql, params);
    return rows.length > 0 ? rows[0] : null;
  }

  private mapEndpoint(row: Record<string, SqlValue>): Endpoint {
    return {
      id: String(row.id),
      name: String(row.name),
      url: String(row.url),
      topicPatterns: JSON.parse(String(row.topic_patterns)) as string[],
      secrets: JSON.parse(String(row.secrets)) as EndpointSecret[],
      rateLimitPerSec: Number(row.rate_limit_per_sec),
      timeoutMs: Number(row.timeout_ms),
      maxAttempts: Number(row.max_attempts),
      enabled: Number(row.enabled) === 1,
      circuitState: String(row.circuit_state) as Endpoint['circuitState'],
      consecutiveFailures: Number(row.consecutive_failures),
      consecutiveSuccesses: Number(row.consecutive_successes),
      circuitOpenedAt: row.circuit_opened_at !== null ? Number(row.circuit_opened_at) : null,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at)
    };
  }

  private mapEvent(row: Record<string, SqlValue>): WebhookEvent {
    return {
      id: String(row.id),
      topic: String(row.topic),
      idempotencyKey: row.idempotency_key !== null ? String(row.idempotency_key) : null,
      payload: JSON.parse(String(row.payload)) as Record<string, unknown>,
      headers: JSON.parse(String(row.headers)) as Record<string, string>,
      createdAt: Number(row.created_at)
    };
  }

  private mapDelivery(row: Record<string, SqlValue>): DeliveryJob {
    return {
      id: String(row.id),
      eventId: String(row.event_id),
      endpointId: String(row.endpoint_id),
      topic: String(row.topic),
      status: String(row.status) as DeliveryStatus,
      attemptCount: Number(row.attempt_count),
      maxAttempts: Number(row.max_attempts),
      nextAttemptAt: Number(row.next_attempt_at),
      lastStatusCode: row.last_status_code !== null ? Number(row.last_status_code) : null,
      lastDurationMs: row.last_duration_ms !== null ? Number(row.last_duration_ms) : null,
      lastError: row.last_error !== null ? String(row.last_error) : null,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at)
    };
  }

  private mapAttempt(row: Record<string, SqlValue>): DeliveryAttempt {
    return {
      id: String(row.id),
      deliveryId: String(row.delivery_id),
      attemptNumber: Number(row.attempt_number),
      isReplay: Number(row.is_replay) === 1,
      requestHeaders: JSON.parse(String(row.request_headers)) as Record<string, string>,
      requestBody: String(row.request_body),
      responseStatus: row.response_status !== null ? Number(row.response_status) : null,
      responseHeaders: JSON.parse(String(row.response_headers)) as Record<string, string>,
      responseSnippet: row.response_snippet !== null ? String(row.response_snippet) : null,
      errorReason: row.error_reason !== null ? String(row.error_reason) : null,
      durationMs: Number(row.duration_ms),
      attemptedAt: Number(row.attempted_at)
    };
  }

  private mapDlqEntry(row: Record<string, SqlValue>): DlqEntry {
    return {
      id: String(row.id),
      deliveryId: String(row.delivery_id),
      eventId: String(row.event_id),
      endpointId: String(row.endpoint_id),
      endpointName: String(row.endpoint_name),
      endpointUrl: String(row.endpoint_url),
      topic: String(row.topic),
      attemptCount: Number(row.attempt_count),
      lastStatusCode: row.last_status_code !== null ? Number(row.last_status_code) : null,
      lastError: row.last_error !== null ? String(row.last_error) : null,
      replayedAt: row.replayed_at !== null ? Number(row.replayed_at) : null,
      failedAt: Number(row.failed_at)
    };
  }

  createEndpoint(input: CreateEndpointInput, nowMs = Date.now()): Endpoint {
    const id = `ep_${nanoid(12)}`;
    const secret: EndpointSecret = {
      id: `sec_${nanoid(8)}`,
      value: input.secret && input.secret.trim().length > 0 ? input.secret.trim() : generateSecret(),
      createdAt: nowMs,
      expiresAt: null
    };
    this.db.run(
      `INSERT INTO endpoints (id, name, url, topic_patterns, secrets, rate_limit_per_sec,
        timeout_ms, max_attempts, enabled, circuit_state, consecutive_failures,
        consecutive_successes, circuit_opened_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 'closed', 0, 0, NULL, ?, ?)`,
      [
        id,
        input.name.trim(),
        input.url.trim(),
        JSON.stringify(input.topicPatterns),
        JSON.stringify([secret]),
        Math.max(1, input.rateLimitPerSec ?? 25),
        Math.max(250, input.timeoutMs ?? 5000),
        Math.max(1, Math.min(20, input.maxAttempts ?? 5)),
        nowMs,
        nowMs
      ]
    );
    this.persist();
    return this.getEndpoint(id)!;
  }

  getEndpoint(id: string): Endpoint | null {
    const row = this.queryOne('SELECT * FROM endpoints WHERE id = ?', [id]);
    return row ? this.mapEndpoint(row) : null;
  }

  getPublicEndpoint(id: string, nowMs = Date.now()): PublicEndpoint | null {
    const ep = this.getEndpoint(id);
    return ep ? toPublicEndpoint(ep, nowMs) : null;
  }

  listEndpoints(nowMs = Date.now()): PublicEndpoint[] {
    return this.queryAll('SELECT * FROM endpoints ORDER BY created_at DESC').map((r) =>
      toPublicEndpoint(this.mapEndpoint(r), nowMs)
    );
  }

  listMatchingEndpoints(topic: string): Endpoint[] {
    return this.queryAll('SELECT * FROM endpoints WHERE enabled = 1')
      .map((r) => this.mapEndpoint(r))
      .filter((ep) => matchesAnyTopicPattern(ep.topicPatterns, topic));
  }

  rotateEndpointSecret(
    id: string,
    gracePeriodMs = 86400000,
    nextSecretValue?: string,
    nowMs = Date.now()
  ): { endpoint: PublicEndpoint; newSecret: string } | null {
    const ep = this.getEndpoint(id);
    if (!ep) return null;
    const newSecret = nextSecretValue && nextSecretValue.trim().length > 0
      ? nextSecretValue.trim()
      : generateSecret();
    const updatedSecrets: EndpointSecret[] = ep.secrets
      .filter((s) => s.expiresAt === null || s.expiresAt > nowMs)
      .map((s) => ({ ...s, expiresAt: s.expiresAt ?? nowMs + Math.max(0, gracePeriodMs) }));
    updatedSecrets.unshift({ id: `sec_${nanoid(8)}`, value: newSecret, createdAt: nowMs, expiresAt: null });

    this.db.run('UPDATE endpoints SET secrets = ?, updated_at = ? WHERE id = ?', [
      JSON.stringify(updatedSecrets.slice(0, 4)),
      nowMs,
      id
    ]);
    this.persist();
    return { endpoint: this.getPublicEndpoint(id, nowMs)!, newSecret };
  }

  updateEndpointCircuit(id: string, snapshot: CircuitSnapshot, nowMs = Date.now()): void {
    this.db.run(
      `UPDATE endpoints SET circuit_state = ?, consecutive_failures = ?, consecutive_successes = ?,
       circuit_opened_at = ?, updated_at = ? WHERE id = ?`,
      [snapshot.circuitState, snapshot.consecutiveFailures, snapshot.consecutiveSuccesses, snapshot.circuitOpenedAt, nowMs, id]
    );
    this.persist();
  }

  publishEvent(
    input: PublishEventInput,
    nowMs = Date.now()
  ): { event: WebhookEvent; deduplicated: boolean; deliveries: DeliveryJob[] } {
    if (input.idempotencyKey) {
      const existingRow = this.queryOne('SELECT * FROM events WHERE idempotency_key = ?', [input.idempotencyKey]);
      if (existingRow) {
        const existingEvent = this.mapEvent(existingRow);
        const existingDeliveries = this.queryAll(
          'SELECT * FROM deliveries WHERE event_id = ? ORDER BY created_at ASC',
          [existingEvent.id]
        ).map((r) => this.mapDelivery(r));
        return { event: existingEvent, deduplicated: true, deliveries: existingDeliveries };
      }
    }

    const eventId = `evt_${nanoid(12)}`;
    this.db.run(
      'INSERT INTO events (id, topic, idempotency_key, payload, headers, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [eventId, input.topic, input.idempotencyKey ?? null, JSON.stringify(input.payload), JSON.stringify(input.headers ?? {}), nowMs]
    );

    const createdDeliveries: DeliveryJob[] = [];
    for (const ep of this.listMatchingEndpoints(input.topic)) {
      const deliveryId = `dlv_${nanoid(12)}`;
      this.db.run(
        `INSERT INTO deliveries (id, event_id, endpoint_id, topic, status, attempt_count, max_attempts,
          next_attempt_at, last_status_code, last_duration_ms, last_error, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'pending', 0, ?, ?, NULL, NULL, NULL, ?, ?)`,
        [deliveryId, eventId, ep.id, input.topic, ep.maxAttempts, nowMs, nowMs, nowMs]
      );
      createdDeliveries.push(this.getDelivery(deliveryId)!);
    }

    this.persist();
    return { event: this.getEvent(eventId)!, deduplicated: false, deliveries: createdDeliveries };
  }

  getEvent(id: string): WebhookEvent | null {
    const row = this.queryOne('SELECT * FROM events WHERE id = ?', [id]);
    return row ? this.mapEvent(row) : null;
  }

  getDelivery(id: string): DeliveryJob | null {
    const row = this.queryOne('SELECT * FROM deliveries WHERE id = ?', [id]);
    return row ? this.mapDelivery(row) : null;
  }

  listDeliveries(filter: { endpointId?: string; status?: DeliveryStatus; limit?: number } = {}): DeliveryJob[] {
    const clauses: string[] = [];
    const params: SqlValue[] = [];
    if (filter.endpointId) { clauses.push('endpoint_id = ?'); params.push(filter.endpointId); }
    if (filter.status) { clauses.push('status = ?'); params.push(filter.status); }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    params.push(Math.max(1, Math.min(200, filter.limit ?? 50)));
    return this.queryAll(`SELECT * FROM deliveries ${where} ORDER BY created_at DESC LIMIT ?`, params)
      .map((r) => this.mapDelivery(r));
  }

  listDueDeliveries(nowMs = Date.now(), limit = 25): DeliveryJob[] {
    return this.queryAll(
      `SELECT * FROM deliveries WHERE status IN ('pending', 'retrying', 'circuit_skipped')
       AND next_attempt_at <= ? ORDER BY next_attempt_at ASC LIMIT ?`,
      [nowMs, limit]
    ).map((r) => this.mapDelivery(r));
  }

  listAttempts(deliveryId: string): DeliveryAttempt[] {
    return this.queryAll(
      'SELECT * FROM attempts WHERE delivery_id = ? ORDER BY attempt_number ASC',
      [deliveryId]
    ).map((r) => this.mapAttempt(r));
  }

  getDeliveryDetail(id: string, nowMs = Date.now()): DeliveryDetail | null {
    const delivery = this.getDelivery(id);
    if (!delivery) return null;
    const event = this.getEvent(delivery.eventId);
    const endpoint = this.getPublicEndpoint(delivery.endpointId, nowMs);
    if (!event || !endpoint) return null;
    const dlqRows = this.queryAll(
      `SELECT d.*, e.name AS endpoint_name, e.url AS endpoint_url
       FROM dlq_entries d JOIN endpoints e ON e.id = d.endpoint_id WHERE d.delivery_id = ?`,
      [id]
    );
    return {
      delivery,
      event,
      endpoint,
      attempts: this.listAttempts(id),
      dlqEntry: dlqRows.length > 0 ? this.mapDlqEntry(dlqRows[0]) : null
    };
  }

  recordAttemptOutcome(params: {
    deliveryId: string;
    isReplay: boolean;
    requestHeaders: Record<string, string>;
    requestBody: string;
    responseStatus: number | null;
    responseHeaders: Record<string, string>;
    responseSnippet: string | null;
    errorReason: string | null;
    durationMs: number;
    nextStatus: DeliveryStatus;
    nextAttemptCount: number;
    nextAttemptAt: number;
    nowMs: number;
  }): DeliveryAttempt {
    const prior = Number(
      this.queryOne('SELECT COUNT(*) AS cnt FROM attempts WHERE delivery_id = ?', [params.deliveryId])?.cnt ?? 0
    );
    const attemptId = `att_${nanoid(12)}`;

    this.db.run(
      `INSERT INTO attempts (id, delivery_id, attempt_number, is_replay, request_headers, request_body,
        response_status, response_headers, response_snippet, error_reason, duration_ms, attempted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        attemptId, params.deliveryId, prior + 1, params.isReplay ? 1 : 0,
        JSON.stringify(params.requestHeaders), params.requestBody, params.responseStatus,
        JSON.stringify(params.responseHeaders), params.responseSnippet, params.errorReason,
        params.durationMs, params.nowMs
      ]
    );

    this.db.run(
      `UPDATE deliveries SET status = ?, attempt_count = ?, next_attempt_at = ?,
       last_status_code = ?, last_duration_ms = ?, last_error = ?, updated_at = ? WHERE id = ?`,
      [
        params.nextStatus, params.nextAttemptCount, params.nextAttemptAt,
        params.responseStatus, params.durationMs, params.errorReason, params.nowMs, params.deliveryId
      ]
    );

    if (params.nextStatus === 'dlq') {
      const dlv = this.getDelivery(params.deliveryId)!;
      const existingDlq = this.queryOne('SELECT id FROM dlq_entries WHERE delivery_id = ?', [params.deliveryId]);
      if (existingDlq) {
        this.db.run(
          'UPDATE dlq_entries SET attempt_count = ?, last_status_code = ?, last_error = ?, replayed_at = NULL, failed_at = ? WHERE delivery_id = ?',
          [params.nextAttemptCount, params.responseStatus, params.errorReason, params.nowMs, params.deliveryId]
        );
      } else {
        this.db.run(
          `INSERT INTO dlq_entries (id, delivery_id, event_id, endpoint_id, topic, attempt_count,
            last_status_code, last_error, replayed_at, failed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
          [`dlq_${nanoid(12)}`, dlv.id, dlv.eventId, dlv.endpointId, dlv.topic, params.nextAttemptCount, params.responseStatus, params.errorReason, params.nowMs]
        );
      }
    }

    this.persist();
    return this.mapAttempt(this.queryOne('SELECT * FROM attempts WHERE id = ?', [attemptId])!);
  }

  markDeliveryCircuitSkipped(deliveryId: string, nextAttemptAt: number, nowMs = Date.now()): void {
    this.db.run(
      "UPDATE deliveries SET status = 'circuit_skipped', next_attempt_at = ?, last_error = ?, updated_at = ? WHERE id = ?",
      [nextAttemptAt, 'circuit breaker open', nowMs, deliveryId]
    );
    this.persist();
  }

  replayDelivery(deliveryId: string, nowMs = Date.now()): DeliveryJob | null {
    if (!this.getDelivery(deliveryId)) return null;
    this.db.run(
      `UPDATE deliveries SET status = 'pending', attempt_count = 0, next_attempt_at = ?,
       last_error = NULL, last_status_code = NULL, updated_at = ? WHERE id = ?`,
      [nowMs, nowMs, deliveryId]
    );
    this.db.run('UPDATE dlq_entries SET replayed_at = ? WHERE delivery_id = ?', [nowMs, deliveryId]);
    this.persist();
    return this.getDelivery(deliveryId);
  }

  listDlqEntries(options: { includeReplayed?: boolean; limit?: number } = {}): DlqEntry[] {
    const where = options.includeReplayed ? '' : 'WHERE d.replayed_at IS NULL';
    const limit = Math.max(1, Math.min(200, options.limit ?? 100));
    return this.queryAll(
      `SELECT d.*, e.name AS endpoint_name, e.url AS endpoint_url
       FROM dlq_entries d JOIN endpoints e ON e.id = d.endpoint_id ${where}
       ORDER BY d.failed_at DESC LIMIT ?`,
      [limit]
    ).map((r) => this.mapDlqEntry(r));
  }

  replayDlqBatch(deliveryIds: string[], nowMs = Date.now()): DeliveryJob[] {
    const replayed: DeliveryJob[] = [];
    for (const deliveryId of deliveryIds) {
      const job = this.replayDelivery(deliveryId, nowMs);
      if (job) replayed.push(job);
    }
    return replayed;
  }

  getMetricsOverview(nowMs = Date.now()): MetricsOverview {
    const count = (sql: string, params: SqlValue[] = []) =>
      Number(this.queryOne(sql, params)?.cnt ?? 0);
    const totalEvents = count('SELECT COUNT(*) AS cnt FROM events');
    const totalDeliveries = count('SELECT COUNT(*) AS cnt FROM deliveries');
    const deliveredCount = count("SELECT COUNT(*) AS cnt FROM deliveries WHERE status = 'delivered'");
    const pendingCount = count("SELECT COUNT(*) AS cnt FROM deliveries WHERE status IN ('pending', 'retrying', 'circuit_skipped')");
    const dlqCount = count('SELECT COUNT(*) AS cnt FROM dlq_entries WHERE replayed_at IS NULL');
    const terminal = deliveredCount + dlqCount;
    const successRate = terminal === 0 ? 100 : Math.round((deliveredCount / terminal) * 1000) / 10;

    const durations = this.queryAll('SELECT duration_ms FROM attempts ORDER BY duration_ms ASC').map((r) =>
      Number(r.duration_ms)
    );
    const avgLatencyMs = durations.length === 0 ? 0 : Math.round(durations.reduce((a, b) => a + b, 0) / durations.length);
    const p95LatencyMs =
      durations.length === 0
        ? 0
        : durations[Math.min(durations.length - 1, Math.max(0, Math.ceil(durations.length * 0.95) - 1))];

    return {
      totalEvents,
      totalDeliveries,
      deliveredCount,
      pendingCount,
      dlqCount,
      successRate,
      p95LatencyMs,
      avgLatencyMs,
      endpointsTotal: count('SELECT COUNT(*) AS cnt FROM endpoints'),
      circuitsOpen: count("SELECT COUNT(*) AS cnt FROM endpoints WHERE circuit_state = 'open'"),
      circuitsHalfOpen: count("SELECT COUNT(*) AS cnt FROM endpoints WHERE circuit_state = 'half_open'"),
      recentThroughputPerMin: count('SELECT COUNT(*) AS cnt FROM attempts WHERE attempted_at >= ?', [nowMs - 60000])
    };
  }
}

export async function createStore(options: StoreOptions = {}): Promise<HookRelayStore> {
  const SQL = await initSqlJs();
  const dbPath = options.dbPath ?? null;
  const db = dbPath && fs.existsSync(dbPath)
    ? new SQL.Database(fs.readFileSync(dbPath))
    : new SQL.Database();
  return new HookRelayStore(db, dbPath);
}
