import crypto from 'crypto';
import { URL } from 'url';
import Fastify, { FastifyInstance } from 'fastify';
import { resolveHTTPResponse } from '@trpc/server';
import { z } from 'zod';
import { DeliveryDispatcher } from '../core/dispatcher';
import { verifyWebhookSignature } from '../core/signing';
import { isValidTopic } from '../core/topic-matcher';
import { HookRelayStore } from './store';
import { appRouter } from './trpc';

export interface CreateAppOptions {
  store: HookRelayStore;
  dispatcher?: DeliveryDispatcher;
  apiKey?: string;
  logger?: boolean;
}

const publishEventBodySchema = z.object({
  topic: z.string().min(1).refine(isValidTopic, { message: 'Topic must contain dot-separated literal segments' }),
  payload: z.record(z.unknown()),
  idempotencyKey: z.string().min(1).max(128).optional(),
  headers: z.record(z.string()).optional(),
  dispatchNow: z.boolean().optional()
});

const verifyBodySchema = z.object({
  payload: z.string(),
  header: z.string(),
  secrets: z.array(z.string().min(1)).min(1),
  nowSec: z.number().int().optional(),
  toleranceSec: z.number().int().min(0).optional(),
  maxFutureSkewSec: z.number().int().min(0).optional()
});

function extractBearerOrApiKey(headers: Record<string, string | string[] | undefined>): string | null {
  const rawApiKey = headers['x-api-key'];
  if (typeof rawApiKey === 'string' && rawApiKey.trim().length > 0) return rawApiKey.trim();
  const auth = headers['authorization'];
  if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  return null;
}

function safeKeyEquals(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function createApp(options: CreateAppOptions): { app: FastifyInstance; dispatcher: DeliveryDispatcher } {
  const store = options.store;
  const dispatcher = options.dispatcher ?? new DeliveryDispatcher(store);
  const expectedApiKey = options.apiKey ?? process.env.HOOKRELAY_API_KEY ?? 'hr_live_gateway_key';
  const app = Fastify({ logger: options.logger ?? false });

  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('access-control-allow-origin', '*');
    reply.header('access-control-allow-methods', 'GET,POST,OPTIONS');
    reply.header('access-control-allow-headers', 'content-type,authorization,x-api-key');
    return payload;
  });

  app.options('/*', async (_request, reply) => reply.code(204).send());

  app.get('/health', async (_request, reply) =>
    reply.code(200).send({ ok: true, status: 'healthy', timestamp: Date.now(), metrics: store.getMetricsOverview() })
  );

  app.post('/v1/events', async (request, reply) => {
    const token = extractBearerOrApiKey(request.headers as Record<string, string | string[] | undefined>);
    if (!token || !safeKeyEquals(token, expectedApiKey)) {
      return reply.code(401).send({ error: 'unauthorized', message: 'Valid x-api-key or Bearer token required' });
    }
    const parsed = publishEventBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'validation_error', issues: parsed.error.issues });
    }
    const result = store.publishEvent({
      topic: parsed.data.topic,
      payload: parsed.data.payload,
      idempotencyKey: parsed.data.idempotencyKey,
      headers: parsed.data.headers
    });
    if (parsed.data.dispatchNow && !result.deduplicated) {
      await dispatcher.drainDue(result.deliveries.length + 5);
    }
    return reply.code(result.deduplicated ? 200 : 202).send(result);
  });

  app.post('/v1/verify', async (request, reply) => {
    const parsed = verifyBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'validation_error', issues: parsed.error.issues });
    }
    return reply.code(200).send(verifyWebhookSignature(parsed.data));
  });

  app.register(
    async (scope) => {
      scope.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => done(null, body));
      scope.all('/:path', async (req, reply) => {
        const path = (req.params as { path: string }).path;
        const urlObj = new URL(req.url, 'http://localhost');
        const normalizedHeaders: Record<string, string | string[]> = {};
        for (const [k, v] of Object.entries(req.headers)) {
          if (v !== undefined) normalizedHeaders[k] = v;
        }
        const httpResponse = await resolveHTTPResponse({
          router: appRouter,
          createContext: async () => ({ store, dispatcher }),
          path,
          req: { method: req.method, headers: normalizedHeaders, query: urlObj.searchParams, body: req.body ?? 'null' }
        });
        reply.code(httpResponse.status);
        for (const [key, value] of Object.entries(httpResponse.headers ?? {})) {
          if (value !== undefined) reply.header(key, value);
        }
        return reply.send(httpResponse.body);
      });
    },
    { prefix: '/api/trpc' }
  );

  return { app, dispatcher };
}
