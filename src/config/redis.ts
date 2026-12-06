import Redis from 'ioredis';
import { env } from './env';
import { logger } from '../utils/logger';

let redisClient: Redis | null = null;
let redisReady = false;

export function getRedisClient(): Redis {
  if (!redisClient) {
    redisClient = new Redis({
      host: env.redisHost,
      port: env.redisPort,
      password: env.redisPassword,
      connectTimeout: env.redisConnectTimeoutMs,
      commandTimeout: env.redisCommandTimeoutMs,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      lazyConnect: true,
      retryStrategy(times: number) {
        return Math.min(times * 250, 3000);
      },
    });

    redisClient.on('ready', () => {
      redisReady = true;
      logger.info('Redis connected', { host: env.redisHost, port: env.redisPort });
    });

    redisClient.on('close', () => {
      if (redisReady) {
        logger.warn('Redis connection closed');
      }
      redisReady = false;
    });

    redisClient.on('end', () => {
      redisReady = false;
    });

    redisClient.on('error', (err) => {
      redisReady = false;
      logger.warn('Redis error', { message: err.message });
    });
  }

  return redisClient;
}

export async function connectRedis(): Promise<void> {
  const client = getRedisClient();
  if (client.status === 'ready' || client.status === 'connecting') {
    return;
  }

  try {
    await client.connect();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn('Initial Redis connection failed; continuing in database-fallback mode', {
      message,
    });
  }
}

export async function disconnectRedis(): Promise<void> {
  if (!redisClient) {
    return;
  }

  const client = redisClient;
  redisClient = null;
  redisReady = false;

  try {
    if (client.status === 'ready') {
      await client.quit();
    } else {
      client.disconnect();
    }
  } catch {
    client.disconnect();
  }
}

export function isRedisConnected(): boolean {
  return Boolean(redisClient && redisClient.status === 'ready' && redisReady);
}

