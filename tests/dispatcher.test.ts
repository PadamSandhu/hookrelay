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

dispatcherSuite.run();
