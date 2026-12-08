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

export async function del(key: string): Promise<void> {
  if (!isRedisConnected()) {
    return;
  }

  try {
    await getRedisClient().unlink(key);
    logger.debug('Invalidated cache key', { key });
  } catch (err) {
    metricsService.recordCacheError();
    const message = err instanceof Error ? err.message : String(err);
    logger.warn('Failed to invalidate Redis cache key', { key, message });
  }
}

export async function delByPattern(pattern: string): Promise<number> {
  if (!isRedisConnected()) {
    return 0;
  }

  try {
    const client = getRedisClient();
    let cursor = '0';
    let removed = 0;

    do {
      const [nextCursor, keys] = await client.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
      cursor = nextCursor;
      if (keys.length > 0) {
        removed += await client.unlink(...keys);
      }
    } while (cursor !== '0');

    if (removed > 0) {
      logger.debug('Invalidated cache keys matching pattern', { pattern, removed });
    }
    return removed;
  } catch (err) {
    metricsService.recordCacheError();
    const message = err instanceof Error ? err.message : String(err);
    logger.warn('Failed to invalidate Redis cache pattern', { pattern, message });
    return 0;
  }
}

export async function delByPatterns(patterns: string[]): Promise<number> {
  if (!isRedisConnected() || patterns.length === 0) {
    return 0;
  }

  const uniquePatterns = Array.from(new Set(patterns));
  const counts = await Promise.all(uniquePatterns.map((pattern) => delByPattern(pattern)));
  return counts.reduce((sum, count) => sum + count, 0);
}
