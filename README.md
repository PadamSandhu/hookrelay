# hookrelay

Webhook delivery gateway, HMAC-SHA256 signature verifier, retry/DLQ worker, and Next.js + tRPC v9 replay inspector.

## Architecture

- **Signing & Verification (`src/core/signing.ts`)**: Timestamped `x-hookrelay-signature` headers (`t=<unix_sec>,v1=<hex>,v1=<rotated_hex>`) supporting zero-downtime secret rotation within a configurable grace period, `crypto.timingSafeEqual` digest comparison, and replay-window skew enforcement.
- **Routing, Backoff & Circuit Breaker (`src/core/`)**: Segment glob matching (`invoice.*`, `checkout.#`, `!exclusions`), exponential backoff with optional deterministic seeded jitter and `Retry-After` support, per-endpoint circuit breaker (`closed` -> `open` -> `half_open` -> `closed`), and SQLite (`sql.js`) persistence (`src/server/store.ts`).
- **Gateway & Typed API (`src/server/app.ts`, `src/server/trpc.ts`)**: Fastify HTTP ingestion (`GET /health`, `POST /v1/events` with `x-api-key`/`Bearer` auth and idempotency deduplication, `POST /v1/verify`) and tRPC v9 procedures under `/api/trpc/*`.
- **Replay Inspector (`src/pages/`, `src/components/`)**: Next.js 12 console with gateway throughput/p95 latency metrics, endpoint secret rotation controls, chronological attempt waterfall, line-by-line JSON payload & header diffing, interactive HMAC debugger, and batch DLQ replay.

## Quick Start

```bash
npm install --no-package-lock
npm run build:server
node dist/scripts/seed.js
node dist/src/server/index.js
```

Run the Next.js inspector in a second terminal:

```bash
npm run dev:web
```

## Verification

```bash
npm run typecheck
npm test
```

## Environment Variables

- `PORT` (default `4100`)
- `HOST` (default `0.0.0.0`)
- `HOOKRELAY_DB_PATH` (default `./hookrelay.sqlite`)
- `HOOKRELAY_API_KEY` (default `hr_live_gateway_key`)
- `HOOKRELAY_WORKER_INTERVAL_MS` (default `1500`)
- `HOOKRELAY_API_ORIGIN` (default `http://127.0.0.1:4100`)
