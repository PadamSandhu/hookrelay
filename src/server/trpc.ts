import * as trpc from '@trpc/server';
import { TRPCError } from '@trpc/server';
import superjson from 'superjson';
import { z } from 'zod';
import { computeAttemptDiff } from '../core/diff';
import { DeliveryDispatcher } from '../core/dispatcher';
import { isValidTopic, isValidTopicPattern } from '../core/topic-matcher';
import { HookRelayStore } from './store';

export interface TrpcContext {
  store: HookRelayStore;
  dispatcher: DeliveryDispatcher;
}

const deliveryStatusSchema = z.enum(['pending', 'retrying', 'delivered', 'dlq', 'circuit_skipped']);

export const appRouter = trpc
  .router<TrpcContext>()
  .transformer(superjson)
  .query('endpoints.list', {
    resolve: ({ ctx }) => ctx.store.listEndpoints()
  })
  .query('endpoints.byId', {
    input: z.object({ id: z.string().min(1) }),
    resolve({ ctx, input }) {
      const endpoint = ctx.store.getPublicEndpoint(input.id);
      if (!endpoint) throw new TRPCError({ code: 'NOT_FOUND', message: 'Endpoint not found' });
      return { endpoint, deliveries: ctx.store.listDeliveries({ endpointId: input.id, limit: 50 }) };
    }
  })
  .mutation('endpoints.create', {
    input: z.object({
      name: z.string().min(1).max(120),
      url: z.string().url(),
      topicPatterns: z.array(z.string().min(1)).min(1).refine(
        (arr) => arr.every((p) => isValidTopicPattern(p.replace(/^!/, ''))),
        { message: 'Invalid topic pattern' }
      ),
      secret: z.string().min(8).optional(),
      rateLimitPerSec: z.number().int().min(1).max(500).optional(),
      timeoutMs: z.number().int().min(250).max(30000).optional(),
      maxAttempts: z.number().int().min(1).max(20).optional()
    }),
    resolve({ ctx, input }) {
      const created = ctx.store.createEndpoint(input);
      return { endpoint: ctx.store.getPublicEndpoint(created.id)!, secret: created.secrets[0].value };
    }
  })
  .mutation('endpoints.rotateSecret', {
    input: z.object({
      id: z.string().min(1),
      gracePeriodSec: z.number().int().min(0).max(604800).optional(),
      nextSecret: z.string().min(8).optional()
    }),
    resolve({ ctx, input }) {
      const result = ctx.store.rotateEndpointSecret(input.id, (input.gracePeriodSec ?? 86400) * 1000, input.nextSecret);
      if (!result) throw new TRPCError({ code: 'NOT_FOUND', message: 'Endpoint not found' });
      return result;
    }
  })
  .mutation('events.publish', {
    input: z.object({
      topic: z.string().min(1).refine(isValidTopic, { message: 'Topic must contain dot-separated literal segments' }),
      payload: z.record(z.unknown()),
      idempotencyKey: z.string().min(1).max(128).optional(),
      headers: z.record(z.string()).optional(),
      dispatchNow: z.boolean().optional()
    }),
    async resolve({ ctx, input }) {
      const published = ctx.store.publishEvent({
        topic: input.topic,
        payload: input.payload,
        idempotencyKey: input.idempotencyKey,
        headers: input.headers
      });
      if (input.dispatchNow && !published.deduplicated) {
        await ctx.dispatcher.drainDue(published.deliveries.length + 5);
      }
      return published;
    }
  })
  .query('deliveries.list', {
    input: z.object({
      endpointId: z.string().optional(),
      status: deliveryStatusSchema.optional(),
      limit: z.number().int().min(1).max(200).optional()
    }).optional(),
    resolve: ({ ctx, input }) => ctx.store.listDeliveries(input ?? {})
  })
  .query('deliveries.byId', {
    input: z.object({ id: z.string().min(1) }),
    resolve({ ctx, input }) {
      const detail = ctx.store.getDeliveryDetail(input.id);
      if (!detail) throw new TRPCError({ code: 'NOT_FOUND', message: 'Delivery not found' });
      return detail;
    }
  })
  .query('deliveries.diff', {
    input: z.object({
      deliveryId: z.string().min(1),
      baseAttemptId: z.string().optional(),
      compareAttemptId: z.string().optional()
    }),
    resolve({ ctx, input }) {
      const attempts = ctx.store.listAttempts(input.deliveryId);
      if (attempts.length === 0) throw new TRPCError({ code: 'NOT_FOUND', message: 'No attempts recorded for delivery' });
      const base = (input.baseAttemptId ? attempts.find((a) => a.id === input.baseAttemptId) : attempts[0]) ?? attempts[0];
      const compare = (input.compareAttemptId ? attempts.find((a) => a.id === input.compareAttemptId) : attempts[attempts.length - 1]) ?? attempts[attempts.length - 1];
      return computeAttemptDiff(input.deliveryId, base, compare);
    }
  })
  .mutation('deliveries.replay', {
    input: z.object({ id: z.string().min(1), immediate: z.boolean().optional() }),
    async resolve({ ctx, input }) {
      const job = ctx.store.replayDelivery(input.id);
      if (!job) throw new TRPCError({ code: 'NOT_FOUND', message: 'Delivery not found' });
      if (input.immediate) await ctx.dispatcher.processDelivery(job);
      return ctx.store.getDelivery(input.id)!;
    }
  })
  .query('dlq.list', {
    input: z.object({ includeReplayed: z.boolean().optional(), limit: z.number().int().min(1).max(200).optional() }).optional(),
    resolve: ({ ctx, input }) => ctx.store.listDlqEntries(input ?? {})
  })
  .mutation('dlq.replayBatch', {
    input: z.object({ deliveryIds: z.array(z.string().min(1)).min(1).max(100), immediate: z.boolean().optional() }),
    async resolve({ ctx, input }) {
      const jobs = ctx.store.replayDlqBatch(input.deliveryIds);
      if (input.immediate) {
        for (const job of jobs) await ctx.dispatcher.processDelivery(job);
      }
      return { replayedCount: jobs.length, deliveries: jobs.map((j) => ctx.store.getDelivery(j.id) ?? j) };
    }
  })
  .query('metrics.overview', {
    resolve: ({ ctx }) => ctx.store.getMetricsOverview()
  });

export type AppRouter = typeof appRouter;
