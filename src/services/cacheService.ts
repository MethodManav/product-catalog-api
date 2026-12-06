import { env } from '../config/env';
import { getRedisClient, isRedisConnected } from '../config/redis';
import { logger } from '../utils/logger';
import { metricsService } from './metricsService';

export async function getJson<T>(key: string): Promise<T | null> {
  if (!isRedisConnected()) {
    metricsService.recordCacheError();
    logger.warn('Redis unavailable during cache read; falling back to MongoDB', { key });
    return null;
  }

  try {
    const raw = await getRedisClient().get(key);
    if (!raw) {
      return null;
    }
    return JSON.parse(raw) as T;
  } catch (err) {
    metricsService.recordCacheError();
    const message = err instanceof Error ? err.message : String(err);
    logger.warn('Failed to read from Redis cache; falling back to MongoDB', { key, message });
    return null;
  }
}

export async function setJson<T>(
  key: string,
  value: T,
  ttlSeconds: number = env.redisTtlSeconds
): Promise<void> {
  if (!isRedisConnected()) {
    return;
  }

  try {
    const serialized = JSON.stringify(value);
    if (ttlSeconds > 0) {
      await getRedisClient().set(key, serialized, 'EX', ttlSeconds);
    } else {
      await getRedisClient().set(key, serialized);
    }
  } catch (err) {
    metricsService.recordCacheError();
    const message = err instanceof Error ? err.message : String(err);
    logger.warn('Failed to write to Redis cache', { key, message });
  }
}

