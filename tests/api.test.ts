import assert from 'assert';
import fs from 'fs';
import http from 'http';
import { AddressInfo } from 'net';
import os from 'os';
import path from 'path';
import { createTRPCClient } from '@trpc/client';
import superjson from 'superjson';
import { suite } from 'uvu';
import { signWebhookPayload } from '../src/core/signing';
import { createApp } from '../src/server/app';
import { createStore } from '../src/server/store';
import type { AppRouter } from '../src/server/trpc';

const api = suite('api');

function makeInjectClient(app: ReturnType<typeof createApp>['app']) {
  const customFetch = (async (
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
    const rawUrl = typeof input === 'string' ? input : input.toString();
    const parsed = new URL(rawUrl, 'http://127.0.0.1');
    const headers: Record<string, string> = {};
    if (init?.headers) {
      const h = init.headers as Record<string, string>;
      for (const [k, v] of Object.entries(h)) {
        headers[k] = v;
      }
    }
    const res = await app.inject({
      method: (init?.method ?? 'GET') as 'GET' | 'POST',
      url: `${parsed.pathname}${parsed.search}`,
      headers,
      payload: typeof init?.body === 'string' ? init.body : undefined
    });
    return {
      ok: res.statusCode >= 200 && res.statusCode < 300,
      status: res.statusCode,
      json: async () => JSON.parse(res.payload),
      text: async () => res.payload
    } as unknown as Response;
  }) as typeof fetch;

  return createTRPCClient<AppRouter>({
    url: 'http://127.0.0.1/api/trpc',
    transformer: superjson,
    fetch: customFetch
  });
}

api('serves health, auth-guarded /v1/events with idempotency, and /v1/verify', async () => {
  const store = await createStore();
  const { app } = createApp({ store, apiKey: 'hr_test_secret_key' });

  try {
    const health = await app.inject({ method: 'GET', url: '/health' });
    assert.strictEqual(health.statusCode, 200);
    const healthJson = health.json();
    assert.strictEqual(healthJson.ok, true);
    assert.strictEqual(healthJson.status, 'healthy');

    const unauth = await app.inject({
      method: 'POST',
      url: '/v1/events',
      payload: { topic: 'invoice.paid', payload: { amount: 100 } }
    });
    assert.strictEqual(unauth.statusCode, 401);

    store.createEndpoint({
      name: 'Verve Billing Sink',
      url: 'https://hooks.verve-commerce.example/billing',
      topicPatterns: ['invoice.*']
    });

    const first = await app.inject({
      method: 'POST',
      url: '/v1/events',
      headers: { 'x-api-key': 'hr_test_secret_key' },
      payload: {
        topic: 'invoice.paid',
        idempotencyKey: 'idemp_invoice_1001',
        payload: { invoiceId: 'inv_1001', amountCents: 4500 }
      }
    });
    assert.strictEqual(first.statusCode, 202);
    const firstJson = first.json();
    assert.strictEqual(firstJson.deduplicated, false);
    assert.strictEqual(firstJson.deliveries.length, 1);

    const second = await app.inject({
      method: 'POST',
      url: '/v1/events',
      headers: { authorization: 'Bearer hr_test_secret_key' },
      payload: {
        topic: 'invoice.paid',
        idempotencyKey: 'idemp_invoice_1001',
        payload: { invoiceId: 'inv_1001', amountCents: 4500 }
      }
    });
    assert.strictEqual(second.statusCode, 200);
    const secondJson = second.json();
    assert.strictEqual(secondJson.deduplicated, true);
    assert.strictEqual(secondJson.event.id, firstJson.event.id);

    const nowSec = Math.floor(Date.now() / 1000);
    const bodyStr = JSON.stringify({ invoiceId: 'inv_1001' });
    const sig = signWebhookPayload(bodyStr, ['whsec_verify_key_1'], nowSec);

    const verifyRes = await app.inject({
      method: 'POST',
      url: '/v1/verify',
      payload: {
        payload: bodyStr,
        header: sig,
        secrets: ['whsec_other', 'whsec_verify_key_1'],
        nowSec: nowSec + 5
      }
    });
    assert.strictEqual(verifyRes.statusCode, 200);
    const verifyJson = verifyRes.json();
    assert.strictEqual(verifyJson.valid, true);
    assert.strictEqual(verifyJson.matchedSecretIndex, 1);
  } finally {
    await app.close();
    store.close();
  }
});

api('exposes full tRPC v9 lifecycle including rotation, diff, and DLQ batch replay', async () => {
  const store = await createStore();
  let returnFail = true;
  const receiver = http.createServer((_req, res) => {
    res.statusCode = returnFail ? 500 : 200;
    res.end(returnFail ? '{"error":"down"}' : '{"ok":true}');
  });
  await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', resolve));
  const addr = receiver.address() as AddressInfo;
  const targetUrl = `http://127.0.0.1:${addr.port}/hook`;

  const { app } = createApp({ store });
  const client = makeInjectClient(app);

  try {
    const created = await client.mutation('endpoints.create', {
      name: 'Meridian Treasury',
      url: targetUrl,
      topicPatterns: ['payout.#'],
      maxAttempts: 1
    });
    assert.ok(created.secret.startsWith('whsec_'));

    const rotated = await client.mutation('endpoints.rotateSecret', {
      id: created.endpoint.id,
      gracePeriodSec: 3600
    });
    assert.strictEqual(rotated.endpoint.rotatedSecretActive, true);
    assert.notStrictEqual(rotated.newSecret, created.secret);

    const listedEndpoints = await client.query('endpoints.list');
    assert.strictEqual(listedEndpoints.length, 1);

    const pub = await client.mutation('events.publish', {
      topic: 'payout.settled',
      payload: { payoutId: 'po_302', amountCents: 18500 },
      dispatchNow: true
    });
    assert.strictEqual(pub.deliveries.length, 1);
    const deliveryId = pub.deliveries[0].id;

    const dlqBefore = await client.query('dlq.list');
    assert.strictEqual(dlqBefore.length, 1);
    assert.strictEqual(dlqBefore[0].deliveryId, deliveryId);

    returnFail = false;
    const batch = await client.mutation('dlq.replayBatch', {
      deliveryIds: [deliveryId],
      immediate: true
    });
    assert.strictEqual(batch.replayedCount, 1);
    assert.strictEqual(batch.deliveries[0].status, 'delivered');

    const dlqAfter = await client.query('dlq.list');
    assert.strictEqual(dlqAfter.length, 0);

    const detail = await client.query('deliveries.byId', { id: deliveryId });
    assert.strictEqual(detail.attempts.length, 2);

    const diff = await client.query('deliveries.diff', { deliveryId });
    assert.strictEqual(diff.baseAttemptNumber, 1);
    assert.strictEqual(diff.compareAttemptNumber, 2);
    assert.strictEqual(diff.hasChanges, true);

    const overview = await client.query('metrics.overview');
    assert.strictEqual(overview.deliveredCount, 1);
    assert.strictEqual(overview.dlqCount, 0);

    const epById = await client.query('endpoints.byId', { id: created.endpoint.id });
    assert.strictEqual(epById.deliveries.length, 1);

    const singleReplay = await client.mutation('deliveries.replay', {
      id: deliveryId,
      immediate: true
    });
    assert.strictEqual(singleReplay.status, 'delivered');
  } finally {
    await app.close();
    await new Promise<void>((resolve) => receiver.close(() => resolve()));
    store.close();
  }
});

api('persists endpoints and events across SQLite file reopen', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hookrelay-test-'));
  const dbPath = path.join(tmpDir, 'state.sqlite');

  try {
    const store1 = await createStore({ dbPath });
    const ep = store1.createEndpoint({
      name: 'Harborpay Settlement',
      url: 'https://hooks.harborpay-settlement.example/events',
      topicPatterns: ['settlement.*']
    });
    store1.publishEvent({
      topic: 'settlement.completed',
      idempotencyKey: 'idemp_settle_44',
      payload: { batchId: 'bat_44', totalCents: 310000 }
    });
    store1.close();

    const store2 = await createStore({ dbPath });
    const loadedEp = store2.getPublicEndpoint(ep.id);
    assert.ok(loadedEp !== null);
    assert.strictEqual(loadedEp?.name, 'Harborpay Settlement');
    const deliveries = store2.listDeliveries({ endpointId: ep.id });
    assert.strictEqual(deliveries.length, 1);
    store2.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

api.run();
