import { connectDatabase, disconnectDatabase } from './config/db';
import { env } from './config/env';
import { connectRedis, disconnectRedis } from './config/redis';
import { createApp } from './app';
import { logger } from './utils/logger';

async function startServer(): Promise<void> {
  try {
    await connectDatabase();
    await connectRedis();

    const app = createApp();
    const server = app.listen(env.port, () => {
      logger.info(`Product Catalog API listening on port ${env.port}`, {
        nodeEnv: env.nodeEnv,
        redisTtlSeconds: env.redisTtlSeconds,
        cacheInvalidationEnabled: env.cacheInvalidationEnabled,
      });
    });

    const shutdown = async (signal: string) => {
      logger.info(`Received ${signal}, shutting down gracefully`);
      server.close(async () => {
        await Promise.allSettled([disconnectRedis(), disconnectDatabase()]);
        process.exit(0);
      });
    };

    process.on('SIGINT', () => void shutdown('SIGINT'));
    process.on('SIGTERM', () => void shutdown('SIGTERM'));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error('Failed to start server', { message });
    process.exit(1);
  }
}

void startServer();
