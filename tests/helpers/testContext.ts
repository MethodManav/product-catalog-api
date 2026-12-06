import { createApp } from '../../src/app';
import { connectDatabase, disconnectDatabase } from '../../src/config/db';
import { connectRedis, disconnectRedis, getRedisClient, isRedisConnected } from '../../src/config/redis';
import { Product } from '../../src/models/Product';
import { metricsService } from '../../src/services/metricsService';

export const TEST_MONGO_URI =
  process.env.MONGO_TEST_URI || 'mongodb://localhost:27017/product_catalog_test';

export const app = createApp();

export async function setupTestEnvironment(): Promise<void> {
  await connectDatabase(TEST_MONGO_URI);
  await connectRedis();

  if (!isRedisConnected()) {
    throw new Error(
      'Redis must be running locally (localhost:6379) to run the integration test suite'
    );
  }
}

export async function clearTestState(): Promise<void> {
  await Product.deleteMany({});
  metricsService.reset();

  if (isRedisConnected()) {
    const redis = getRedisClient();
    const keys = await redis.keys('catalog:*');
    if (keys.length > 0) {
      await redis.del(...keys);
    }
  }
}

export async function teardownTestEnvironment(): Promise<void> {
  await clearTestState();
  await disconnectRedis();
  await disconnectDatabase();
}

