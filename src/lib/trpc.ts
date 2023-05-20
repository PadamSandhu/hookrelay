import { createTRPCClient, TRPCClient } from '@trpc/client';
import superjson from 'superjson';
import type { AppRouter } from '../server/trpc';

let cachedClient: TRPCClient<AppRouter> | null = null;

export function getTrpcClient(baseUrl = '/api/trpc'): TRPCClient<AppRouter> {
  if (typeof window === 'undefined') {
    const serverOrigin = process.env.HOOKRELAY_API_ORIGIN ?? 'http://127.0.0.1:4100';
    return createTRPCClient<AppRouter>({
      url: `${serverOrigin}/api/trpc`,
      transformer: superjson
    });
  }
  if (!cachedClient) {
    cachedClient = createTRPCClient<AppRouter>({
      url: baseUrl,
      transformer: superjson
    });
  }
  return cachedClient;
}
