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

  it('completes write mutations cleanly even if Redis invalidation fails', async () => {
    const createRes = await request(app).post('/api/products').send({
      name: 'Write Resilience Product',
      description: 'Product used to verify write paths tolerate Redis invalidation errors.',
      price: 49.0,
      category: 'electronics',
      stock: 10,
    });
    const productId = createRes.body.data.id;

    const redisClient = getRedisClient();
    vi.spyOn(redisClient, 'unlink').mockRejectedValueOnce(new Error('Redis write failure'));
    vi.spyOn(redisClient, 'scan').mockRejectedValueOnce(new Error('Redis scan failure'));

    const updateRes = await request(app).put(`/api/products/${productId}`).send({
      price: 69.0,
    });
    expect(updateRes.status).toBe(200);
    expect(updateRes.body.data.price).toBe(69.0);

    const metricsRes = await request(app).get('/api/metrics');
    expect(metricsRes.body.data.cacheErrors).toBe(2);
    expect(metricsRes.body.data.mongoWrites).toBe(2);
  });

  it('completes POST, PUT, and DELETE when Redis is disconnected and resumes caching on reconnect', async () => {
    await disconnectRedis();

    const createRes = await request(app).post('/api/products').send({
      name: 'Outage Write Product',
      description: 'Created while Redis is completely disconnected.',
      price: 70.0,
      category: 'office',
      stock: 5,
    });
    expect(createRes.status).toBe(201);
    const productId = createRes.body.data.id;

    const updateRes = await request(app).put(`/api/products/${productId}`).send({ price: 85.0 });
    expect(updateRes.status).toBe(200);
    expect(updateRes.body.data.price).toBe(85.0);

    const deleteRes = await request(app).delete(`/api/products/${productId}`);
    expect(deleteRes.status).toBe(200);

    // Reconnect Redis and confirm cache-aside resumes normally
    await connectRedis();
    const healthRes = await request(app).get('/health');
    expect(healthRes.body.data.status).toBe('healthy');

    const postReconnectCreate = await request(app).post('/api/products').send({
      name: 'Post Reconnect Product',
      description: 'Used to confirm caching resumes after Redis reconnect.',
      price: 50.0,
      category: 'office',
      stock: 10,
    });
    const newId = postReconnectCreate.body.data.id;

    const firstGet = await request(app).get(`/api/products/${newId}`);
    const secondGet = await request(app).get(`/api/products/${newId}`);
    expect(firstGet.headers['x-cache']).toBe('MISS');
    expect(secondGet.headers['x-cache']).toBe('HIT');
  });
});

