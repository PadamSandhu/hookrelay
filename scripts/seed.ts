import path from 'path';
import { signWebhookPayload } from '../src/core/signing';
import { createStore } from '../src/server/store';

async function seed(): Promise<void> {
  const dbPath =
    process.env.HOOKRELAY_DB_PATH ?? path.join(process.cwd(), 'hookrelay.sqlite');
  const store = await createStore({ dbPath });
  const now = Date.now();

  const billingEndpoint = store.createEndpoint(
    {
      name: 'Northstar Billing Ledger',
      url: 'https://hooks.northstar-ledger.example/v1/webhooks',
      topicPatterns: ['invoice.*', 'payout.#'],
      rateLimitPerSec: 30,
      timeoutMs: 4000,
      maxAttempts: 4
    },
    now - 3600000
  );

  const checkoutEndpoint = store.createEndpoint(
    {
      name: 'Verve Checkout Fulfillment',
      url: 'https://api.verve-commerce.example/hooks/orders',
      topicPatterns: ['checkout.#', 'refund.created'],
      rateLimitPerSec: 20,
      timeoutMs: 5000,
      maxAttempts: 3
    },
    now - 3500000
  );

  store.rotateEndpointSecret(
    billingEndpoint.id,
    86400000,
    undefined,
    now - 1800000
  );

  const paidEvent = store.publishEvent(
    {
      topic: 'invoice.paid',
      idempotencyKey: 'idemp_inv_77210',
      payload: {
        invoiceId: 'inv_77210',
        merchantId: 'mrc_northstar_04',
        amountCents: 24900,
        currency: 'USD'
      }
    },
    now - 600000
  );

  for (const dlv of paidEvent.deliveries) {
    const rawBody = JSON.stringify({
      id: paidEvent.event.id,
      topic: paidEvent.event.topic,
      createdAt: paidEvent.event.createdAt,
      data: paidEvent.event.payload
    });
    const ep = store.getEndpoint(dlv.endpointId)!;
    const sig = signWebhookPayload(
      rawBody,
      ep.secrets,
      Math.floor((now - 599000) / 1000)
    );
    store.recordAttemptOutcome({
      deliveryId: dlv.id,
      isReplay: false,
      requestHeaders: {
        'content-type': 'application/json',
        'x-hookrelay-signature': sig,
        'x-hookrelay-delivery': dlv.id,
        'x-hookrelay-event': paidEvent.event.id,
        'x-hookrelay-topic': paidEvent.event.topic
      },
      requestBody: rawBody,
      responseStatus: 200,
      responseHeaders: { 'content-type': 'application/json' },
      responseSnippet: '{"received":true}',
      errorReason: null,
      durationMs: 42,
      nextStatus: 'delivered',
      nextAttemptCount: 1,
      nextAttemptAt: now - 599000,
      nowMs: now - 599000
    });
  }

  const checkoutEvent = store.publishEvent(
    {
      topic: 'checkout.session.completed',
      idempotencyKey: 'idemp_chk_31908',
      payload: {
        sessionId: 'chk_31908',
        orderRef: 'ORD-88219',
        subtotalCents: 8950,
        currency: 'CAD'
      }
    },
    now - 300000
  );

  for (const dlv of checkoutEvent.deliveries) {
    const rawBody = JSON.stringify({
      id: checkoutEvent.event.id,
      topic: checkoutEvent.event.topic,
      createdAt: checkoutEvent.event.createdAt,
      data: checkoutEvent.event.payload
    });
    const ep = store.getEndpoint(dlv.endpointId)!;
    for (let attempt = 1; attempt <= checkoutEndpoint.maxAttempts; attempt++) {
      const ts = now - (300000 - attempt * 25000);
      const sig = signWebhookPayload(rawBody, ep.secrets, Math.floor(ts / 1000));
      const isFinal = attempt === checkoutEndpoint.maxAttempts;
      store.recordAttemptOutcome({
        deliveryId: dlv.id,
        isReplay: false,
        requestHeaders: {
          'content-type': 'application/json',
          'x-hookrelay-signature': sig,
          'x-hookrelay-delivery': dlv.id,
          'x-hookrelay-event': checkoutEvent.event.id,
          'x-hookrelay-topic': checkoutEvent.event.topic
        },
        requestBody: rawBody,
        responseStatus: 503,
        responseHeaders: { 'retry-after': '15' },
        responseSnippet: '{"error":"downstream warehouse unavailable"}',
        errorReason: 'HTTP 503',
        durationMs: 118 + attempt * 19,
        nextStatus: isFinal ? 'dlq' : 'retrying',
        nextAttemptCount: attempt,
        nextAttemptAt: ts + 15000,
        nowMs: ts
      });
    }
  }

  store.close();
  console.log(`Seeded hookrelay database at ${dbPath}`);
}

seed().catch((err) => {
  console.error(err);
  process.exit(1);
});
