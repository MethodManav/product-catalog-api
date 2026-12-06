import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectRedis, disconnectRedis, getRedisClient } from '../src/config/redis';
import {
  app,
  clearTestState,
  setupTestEnvironment,
  teardownTestEnvironment,
} from './helpers/testContext';

describe('Redis Unavailable & Fault-Tolerance Behaviour', () => {
  beforeAll(async () => {
    await setupTestEnvironment();
  });

  beforeEach(async () => {
    await clearTestState();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await connectRedis();
  });

  afterAll(async () => {
    await teardownTestEnvironment();
  });

  it('serves requests from MongoDB and reports degraded health when Redis is disconnected', async () => {
    const createRes = await request(app).post('/api/products').send({
      name: 'Fallback Test Product',
      description: 'Product used to verify graceful MongoDB fallback when Redis is down.',
      price: 99.0,
      category: 'electronics',
      stock: 8,
    });
    const productId = createRes.body.data.id;

    // Simulate Redis going offline
    await disconnectRedis();

    const healthRes = await request(app).get('/health');
    expect(healthRes.status).toBe(200);
    expect(healthRes.body.data).toMatchObject({
      status: 'degraded',
      mongodb: 'connected',
      redis: 'disconnected',
    });

    const detailRes = await request(app).get(`/api/products/${productId}`);
    expect(detailRes.status).toBe(200);
    expect(detailRes.headers['x-cache']).toBe('MISS');
    expect(detailRes.body.meta.source).toBe('database');
    expect(detailRes.body.data.name).toBe('Fallback Test Product');

    const listRes = await request(app).get('/api/products');
    expect(listRes.status).toBe(200);
    expect(listRes.headers['x-cache']).toBe('MISS');
    expect(listRes.body.data).toHaveLength(1);

    const metricsRes = await request(app).get('/api/metrics');
    expect(metricsRes.body.data.redisConnected).toBe(false);
    expect(metricsRes.body.data.cacheErrors).toBe(2);
    expect(metricsRes.body.data.mongoReads).toBe(2);
  });

  it('falls back to MongoDB without failing if a Redis command throws mid-request', async () => {
    const createRes = await request(app).post('/api/products').send({
      name: 'Timeout Recovery Product',
      description: 'Product used to verify command-level Redis error handling.',
      price: 59.0,
      category: 'office',
      stock: 12,
    });
    const productId = createRes.body.data.id;

    const redisClient = getRedisClient();
    vi.spyOn(redisClient, 'get').mockRejectedValueOnce(new Error('Command timed out'));
    vi.spyOn(redisClient, 'set').mockRejectedValueOnce(new Error('Command timed out'));

    const res = await request(app).get(`/api/products/${productId}`);
    expect(res.status).toBe(200);
    expect(res.headers['x-cache']).toBe('MISS');
    expect(res.body.meta.source).toBe('database');
    expect(res.body.data.id).toBe(productId);

    const metricsRes = await request(app).get('/api/metrics');
    expect(metricsRes.body.data.cacheErrors).toBe(2);
    expect(metricsRes.body.data.mongoReads).toBe(1);
  });
});

