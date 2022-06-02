import assert from 'assert';
import http from 'http';
import { AddressInfo } from 'net';
import { suite } from 'uvu';
import { DeliveryDispatcher } from '../src/core/dispatcher';
import { HEADER_SIGNATURE, verifyWebhookSignature } from '../src/core/signing';
import { createStore } from '../src/server/store';

const dispatcherSuite = suite('dispatcher');

async function startReceiver(
  handler: (
    req: http.IncomingMessage,
    body: string,
    res: http.ServerResponse
  ) => void
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      handler(req, Buffer.concat(chunks).toString('utf8'), res);
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${addr.port}/webhooks`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  };
}

dispatcherSuite(
  'delivers signed webhook over HTTP after transient 503 retries',
  async () => {
    const store = await createStore();
    const secret = 'whsec_northstar_wire_9911';
    let hits = 0;
    let verifiedWireSignature = false;

    const receiver = await startReceiver((req, body, res) => {
      hits += 1;
      const sigHeader = String(req.headers[HEADER_SIGNATURE] ?? '');
      const check = verifyWebhookSignature({
        payload: body,
        header: sigHeader,
        secrets: [secret],
        toleranceSec: 300
      });
      if (check.valid) {
        verifiedWireSignature = true;
      }

      if (hits < 3) {
        res.statusCode = 503;
        res.setHeader('content-type', 'application/json');
        res.end('{"error":"upstream warming"}');
        return;
      }
      res.statusCode = 200;
      res.setHeader('content-type', 'application/json');
      res.end('{"accepted":true}');
    });

    try {
      let clockMs = Date.now();
      const ep = store.createEndpoint(
        {
          name: 'Northstar Settlement',
          url: receiver.url,
          topicPatterns: ['invoice.*'],
          secret,
          maxAttempts: 4
        },
        clockMs
      );

      const pub = store.publishEvent(
        {
          topic: 'invoice.paid',
          payload: { invoiceId: 'inv_5512', amountCents: 6400 }
        },
        clockMs
      );
      assert.strictEqual(pub.deliveries.length, 1);

      const dispatcher = new DeliveryDispatcher(store, {
        backoff: { baseMs: 25, jitterRatio: 0 },
        now: () => clockMs
      });

      const r1 = await dispatcher.drainDue(10);
      assert.strictEqual(r1.retrying, 1);

      clockMs += 100;
      const r2 = await dispatcher.drainDue(10);
      assert.strictEqual(r2.retrying, 1);

      clockMs += 100;
      const r3 = await dispatcher.drainDue(10);
      assert.strictEqual(r3.delivered, 1);

      const detail = store.getDeliveryDetail(pub.deliveries[0].id, clockMs)!;
      assert.strictEqual(detail.delivery.status, 'delivered');
      assert.strictEqual(detail.delivery.attemptCount, 3);
      assert.strictEqual(detail.attempts.length, 3);
      assert.strictEqual(verifiedWireSignature, true);
      assert.strictEqual(detail.endpoint.id, ep.id);
    } finally {
      await receiver.close();
      store.close();
    }
  }
);

dispatcherSuite(
  'promotes permanent 500 failure to DLQ and recovers on manual replay',
  async () => {
    const store = await createStore();
    let mode: 'fail' | 'ok' = 'fail';

    const receiver = await startReceiver((_req, _body, res) => {
      if (mode === 'fail') {
        res.statusCode = 500;
        res.end('internal failure');
        return;
      }
      res.statusCode = 200;
      res.end('{"replayed":true}');
    });

    try {
      let clockMs = Date.now();
      store.createEndpoint(
        {
          name: 'Cobalt Ledger Hook',
          url: receiver.url,
          topicPatterns: ['payout.#'],
          maxAttempts: 2
        },
        clockMs
      );

      const pub = store.publishEvent(
        {
          topic: 'payout.settled',
          payload: { payoutId: 'po_8841', amountCents: 91200 }
        },
        clockMs
      );
      const deliveryId = pub.deliveries[0].id;

      const dispatcher = new DeliveryDispatcher(store, {
        backoff: { baseMs: 10, jitterRatio: 0 },
        now: () => clockMs
      });

      await dispatcher.drainDue(10);
      clockMs += 50;
      const second = await dispatcher.drainDue(10);
      assert.strictEqual(second.dlq, 1);

      const dlqEntries = store.listDlqEntries();
      assert.strictEqual(dlqEntries.length, 1);
      assert.strictEqual(dlqEntries[0].deliveryId, deliveryId);

      mode = 'ok';
      clockMs += 2000;
      const reset = store.replayDelivery(deliveryId, clockMs)!;
      assert.strictEqual(reset.status, 'pending');
      assert.strictEqual(reset.attemptCount, 0);

      const afterReplay = await dispatcher.drainDue(10);
      assert.strictEqual(afterReplay.delivered, 1);
      assert.strictEqual(store.listDlqEntries().length, 0);

      const detail = store.getDeliveryDetail(deliveryId, clockMs)!;
      assert.strictEqual(detail.attempts.length, 3);
      assert.strictEqual(detail.attempts[2].isReplay, true);
      assert.strictEqual(detail.attempts[2].responseStatus, 200);
    } finally {
      await receiver.close();
      store.close();
    }
  }
);

dispatcherSuite(
  'opens circuit breaker on consecutive 502s and recovers after cooldown probe',
  async () => {
    const store = await createStore();
    let healthy = false;
    let receivedCount = 0;

    const receiver = await startReceiver((_req, _body, res) => {
      receivedCount += 1;
      res.statusCode = healthy ? 200 : 502;
      res.end(healthy ? 'ok' : 'bad gateway');
    });

    try {
      let clockMs = Date.now();
      const ep = store.createEndpoint(
        {
          name: 'Harborpay Webhook Sink',
          url: receiver.url,
          topicPatterns: ['order.*'],
          maxAttempts: 5
        },
        clockMs
      );

      const dispatcher = new DeliveryDispatcher(store, {
        backoff: { baseMs: 10, jitterRatio: 0 },
        circuit: { failureThreshold: 2, successThreshold: 1, cooldownMs: 5000 },
        now: () => clockMs
      });

      const e1 = store.publishEvent({ topic: 'order.created', payload: { seq: 1 } }, clockMs);
      const e2 = store.publishEvent({ topic: 'order.created', payload: { seq: 2 } }, clockMs);
      const e3 = store.publishEvent({ topic: 'order.created', payload: { seq: 3 } }, clockMs);

      await dispatcher.processDelivery(e1.deliveries[0]);
      await dispatcher.processDelivery(e2.deliveries[0]);
      assert.strictEqual(store.getEndpoint(ep.id)?.circuitState, 'open');

      const skipped = await dispatcher.processDelivery(e3.deliveries[0]);
      assert.strictEqual(skipped.outcome, 'circuit_skipped');
      assert.strictEqual(receivedCount, 2);

      healthy = true;
      clockMs += 6000;
      const probed = await dispatcher.processDelivery(
        store.getDelivery(e3.deliveries[0].id)!
      );
      assert.strictEqual(probed.outcome, 'delivered');
      assert.strictEqual(store.getEndpoint(ep.id)?.circuitState, 'closed');
    } finally {
      await receiver.close();
      store.close();
    }
  }
);

dispatcherSuite.run();
