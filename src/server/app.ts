import Fastify, { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { DeliveryDispatcher } from '../core/dispatcher';
import { verifyWebhookSignature } from '../core/signing';
import { HookRelayStore } from './store';

export interface CreateAppOptions {
  store: HookRelayStore;
  dispatcher?: DeliveryDispatcher;
  apiKey?: string;
  logger?: boolean;
}

const verifyBodySchema = z.object({
  payload: z.string(),
  header: z.string(),
  secrets: z.array(z.string().min(1)).min(1),
  nowSec: z.number().int().optional(),
  toleranceSec: z.number().int().min(0).optional(),
  maxFutureSkewSec: z.number().int().min(0).optional()
});

export function createApp(options: CreateAppOptions): { app: FastifyInstance; dispatcher: DeliveryDispatcher } {
  const store = options.store;
  const dispatcher = options.dispatcher ?? new DeliveryDispatcher(store);
  const app = Fastify({ logger: options.logger ?? false });

  app.get('/health', async (_request, reply) =>
    reply.code(200).send({ ok: true, status: 'healthy', timestamp: Date.now(), metrics: store.getMetricsOverview() })
  );

  app.post('/v1/verify', async (request, reply) => {
    const parsed = verifyBodySchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'validation_error', issues: parsed.error.issues });
    return reply.code(200).send(verifyWebhookSignature(parsed.data));
  });

  return { app, dispatcher };
}
