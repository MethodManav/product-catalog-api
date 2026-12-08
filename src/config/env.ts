import dotenv from 'dotenv';

dotenv.config();

function parsePositiveInt(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined || value.trim() === '') {
    return fallback;
  }

  const parsed = Number.parseInt(value, 10);
  if (Number.isNaN(parsed) || parsed < 0) {
    throw new Error(`Invalid environment variable ${name}: expected a non-negative integer, got "${value}"`);
  }

  return parsed;
}

function parseBoolean(value: string | undefined, fallback: boolean, name: string): boolean {
  if (value === undefined || value.trim() === '') {
    return fallback;
  }

  const normalized = value.trim().toLowerCase();
  if (normalized === 'true') {
    return true;
  }
  if (normalized === 'false') {
    return false;
  }

  throw new Error(`Invalid environment variable ${name}: expected "true" or "false", got "${value}"`);
}

export const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: parsePositiveInt(process.env.PORT, 3000, 'PORT'),
  logLevel: (process.env.LOG_LEVEL || 'info').toLowerCase(),
  mongoUri: process.env.MONGO_URI || 'mongodb://localhost:27017/product_catalog',
  redisHost: process.env.REDIS_HOST || 'localhost',
  redisPort: parsePositiveInt(process.env.REDIS_PORT, 6379, 'REDIS_PORT'),
  redisPassword: process.env.REDIS_PASSWORD || undefined,
  redisTtlSeconds: parsePositiveInt(process.env.REDIS_TTL_SECONDS, 300, 'REDIS_TTL_SECONDS'),
  redisConnectTimeoutMs: parsePositiveInt(process.env.REDIS_CONNECT_TIMEOUT_MS, 1000, 'REDIS_CONNECT_TIMEOUT_MS'),
  redisCommandTimeoutMs: parsePositiveInt(process.env.REDIS_COMMAND_TIMEOUT_MS, 500, 'REDIS_COMMAND_TIMEOUT_MS'),
  cacheInvalidationEnabled: parseBoolean(
    process.env.CACHE_INVALIDATION_ENABLED,
    true,
    'CACHE_INVALIDATION_ENABLED'
  ),
};

