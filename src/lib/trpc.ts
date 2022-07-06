import { createTRPCClient, TRPCClient } from '@trpc/client';
import superjson from 'superjson';
import type { AppRouter } from '../server/trpc';

export function getTrpcClient(baseUrl = '/api/trpc'): TRPCClient<AppRouter> {
  const url = typeof window === 'undefined'
    ? `${process.env.HOOKRELAY_API_ORIGIN ?? 'http://127.0.0.1:4100'}/api/trpc`
    : baseUrl;
  return createTRPCClient<AppRouter>({ url, transformer: superjson });
}
