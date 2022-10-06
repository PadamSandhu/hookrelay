import path from 'path';
import { DeliveryDispatcher } from '../core/dispatcher';
import { createApp } from './app';
import { createStore } from './store';

async function main(): Promise<void> {
  const port = Number.parseInt(process.env.PORT ?? '4100', 10);
  const host = process.env.HOST ?? '0.0.0.0';
  const dbPath =
    process.env.HOOKRELAY_DB_PATH ?? path.join(process.cwd(), 'hookrelay.sqlite');
  const workerIntervalMs = Number.parseInt(
    process.env.HOOKRELAY_WORKER_INTERVAL_MS ?? '1500',
    10
  );

  const store = await createStore({ dbPath });
  const dispatcher = new DeliveryDispatcher(store);
  const { app } = createApp({ store, dispatcher, logger: true });

  let draining = false;
  const timer = setInterval(async () => {
    if (draining) {
      return;
    }
    draining = true;
    try {
      await dispatcher.drainDue(25);
    } catch (err) {
      app.log.error({ err }, 'worker drain failed');
    } finally {
      draining = false;
    }
  }, workerIntervalMs);

  const shutdown = async () => {
    clearInterval(timer);
    await app.close();
    store.close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await app.listen({ port, host });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
