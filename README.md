# hookrelay

`hookrelay` receives webhooks from various sources around the business, and makes onward deliveries to endpoints, with exponentially increasing backoff, individual circuit breakers and an SQLite-backed DLQ. All deliveries include an HMAC-SHA256 of key parts of the request, keyed by one of up to 2 secrets per endpoint. This allows consumers to transition to using a new secret, receiving correctly signed requests with both old and new secrets.

![Webhook gateway overview](./docs/demo.gif)

## Delivery & circuit-breaker lifecycle

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/architecture-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/architecture-light.svg" />
  <img alt="hookrelay delivery pipeline architecture" src="./docs/architecture-light.svg" />
</picture>

```mermaid
stateDiagram-v2
    state "Delivery Job" as Delivery {
        [*] --> pending : event published
        pending --> delivered : 2xx response
        pending --> retrying : 408 / 429 / 5xx & attempts < max
        pending --> dlq : non-retryable or max attempts
        pending --> circuit_skipped : circuit open
        retrying --> delivered : 2xx response
        retrying --> retrying : retryable & attempts < max
        retrying --> dlq : max attempts reached
        retrying --> circuit_skipped : circuit open
        circuit_skipped --> delivered : probe 2xx
        circuit_skipped --> retrying : cooldown elapsed & failure
        dlq --> pending : manual or batch replay
        delivered --> [*]
    }

    state "Endpoint Circuit Breaker" as Circuit {
        [*] --> closed
        closed --> open : consecutiveFailures >= 5
        open --> half_open : cooldownMs >= 30000
        half_open --> closed : consecutiveSuccesses >= 2
        half_open --> open : 429 / 5xx / timeout
    }
```

After 5 consecutive failures (HTTP 408, 429, 5xx or no response) against an endpoint, its circuit will be open for 30 seconds. Further deliveries to that endpoint will be marked `circuit_skipped`. On exhaustion of all backoff attempts, the event will be added to the DLQ. The Next.js frontend allows viewing of the body of events in the DLQ and their last successful delivery, and replaying one or more events.

## Compiling & running the worker

After building the TS code and populating `hookrelay.sqlite` with some example endpoints and failed events, run the delivery process listening on port 4100 and the Next.js app:

```bash
npm install
npm run build:server
node dist/scripts/seed.js
node dist/src/server/index.js
```

```bash
npm run dev:web
```

<details>
<summary>Sample X-HookRelay-Signature verification (Node.js)</summary>

```js
import crypto from 'node:crypto';

export function verifySignature(rawBody, header, activeSecrets, toleranceSec = 300) {
  let ts = null;
  const signatures = [];
  for (const rawPart of header.split(',')) {
    const [k, v] = rawPart.trim().split('=');
    if (k === 't' && /^\d+$/.test(v || '')) ts = Number.parseInt(v, 10);
    if (k === 'v1' && v) signatures.push(Buffer.from(v, 'hex'));
  }
  if (!Number.isSafeInteger(ts) || signatures.length === 0) return false;
  const ageSec = Math.floor(Date.now() / 1000) - ts;
  if (ageSec > toleranceSec || -ageSec > 60) return false;

  return activeSecrets.some((secret) => {
    const expected = Buffer.from(
      crypto.createHmac('sha256', secret).update(`${ts}.${rawBody}`, 'utf8').digest('hex'),
      'hex'
    );
    return signatures.some(
      (sig) => sig.length === expected.length && crypto.timingSafeEqual(expected, sig)
    );
  });
}
```

</details>

Configuration is via environment variables: `PORT` (`4100`), `HOOKRELAY_DB_PATH` (`./hookrelay.sqlite`), `HOOKRELAY_API_KEY`, and `HOOKRELAY_WORKER_INTERVAL_MS` (`1500`). Run `npm run typecheck && npm test` to execute the test suite.
