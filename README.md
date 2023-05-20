# hookrelay

Receives events from other systems and forwards them to one or more URLs. Each request is signed using a timestamp and HMAC-SHA256; two secrets may be configured to allow transitioning to a new secret. Failed requests are retried with increasing delay, and if too many consecutive requests fail, the destination will be considered 'broken'. Any remaining requests to deliver after maximum retries will be queued for later manual delivery. Events can be viewed and compared, and groups of failed deliveries retried, via a Next.js/tRPC web interface.

## Quick Start

```bash
npm install --no-package-lock
npm run build:server
node dist/scripts/seed.js
node dist/src/server/index.js
```

Start the Next.js inspector in a second terminal:

```bash
npm run dev:web
```

## Environment

- `PORT` (default `4100`)
- `HOST` (default `0.0.0.0`)
- `HOOKRELAY_DB_PATH` (default `./hookrelay.sqlite`)
- `HOOKRELAY_API_KEY` (default `hr_live_gateway_key`)
- `HOOKRELAY_WORKER_INTERVAL_MS` (default `1500`)
- `HOOKRELAY_API_ORIGIN` (default `http://127.0.0.1:4100`)

## Tests

```bash
npm run typecheck
npm test
```

## License

MIT
