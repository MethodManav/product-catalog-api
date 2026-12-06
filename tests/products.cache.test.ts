import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getRedisClient } from '../src/config/redis';
import { Product } from '../src/models/Product';
import { productDetailKey, productListKey } from '../src/utils/cacheKeys';
import {
  app,
  clearTestState,
  setupTestEnvironment,
  teardownTestEnvironment,
} from './helpers/testContext';

describe('Redis Cache-Aside & Intentional Invalidation Weaknesses', () => {
  beforeAll(async () => {
    await setupTestEnvironment();
  });

  beforeEach(async () => {
    await clearTestState();
  });

  afterAll(async () => {
    await teardownTestEnvironment();
  });

  it('records cache miss on first read and cache hit on subsequent read for product detail', async () => {
    const createRes = await request(app).post('/api/products').send({
      name: 'Mechanical Keycap Set',
      description: 'Double-shot PBT keycap set for 75% mechanical keyboards.',
      price: 54.0,
      category: 'accessories',
      stock: 35,
    });
    const productId = createRes.body.data.id;

    const firstGet = await request(app).get(`/api/products/${productId}`);
    expect(firstGet.status).toBe(200);
    expect(firstGet.headers['x-cache']).toBe('MISS');
    expect(firstGet.body.meta.source).toBe('database');

    const storedInRedis = await getRedisClient().get(productDetailKey(productId));
    expect(storedInRedis).not.toBeNull();

    const secondGet = await request(app).get(`/api/products/${productId}`);
    expect(secondGet.status).toBe(200);
    expect(secondGet.headers['x-cache']).toBe('HIT');
    expect(secondGet.body.meta.source).toBe('cache');

    const metricsRes = await request(app).get('/api/metrics');
    expect(metricsRes.body.data).toMatchObject({
      cacheHits: 1,
      cacheMisses: 1,
      mongoReads: 1,
      mongoWrites: 1,
      cacheHitRate: 50,
    });
  });

  it('caches product list queries by pagination and filter key', async () => {
    await request(app).post('/api/products').send({
      name: 'USB-C Monitor Cable',
      description: 'DisplayPort over USB-C 4K 60Hz cable.',
      price: 19.99,
      category: 'accessories',
      stock: 80,
    });

    const firstList = await request(app).get('/api/products?page=1&limit=10&category=accessories');
    expect(firstList.status).toBe(200);
    expect(firstList.headers['x-cache']).toBe('MISS');
    expect(firstList.body.meta.source).toBe('database');

    const listKey = productListKey({ page: 1, limit: 10, category: 'accessories' });
    expect(await getRedisClient().get(listKey)).not.toBeNull();

    const secondList = await request(app).get('/api/products?page=1&limit=10&category=accessories');
    expect(secondList.status).toBe(200);
    expect(secondList.headers['x-cache']).toBe('HIT');
    expect(secondList.body.meta.source).toBe('cache');
  });

  it('reproduces stale-cache bug: GET /:id returns outdated product data after PUT update', async () => {
    const createRes = await request(app).post('/api/products').send({
      name: 'Standing Desk Mat',
      description: 'Anti-fatigue foam standing desk mat.',
      price: 45.0,
      category: 'office',
      stock: 20,
    });
    const productId = createRes.body.data.id;

    // 1. Warm the cache
    const initialGet = await request(app).get(`/api/products/${productId}`);
    expect(initialGet.body.data.price).toBe(45.0);
    expect(initialGet.headers['x-cache']).toBe('MISS');

    // 2. Update the product in MongoDB via PUT
    const updateRes = await request(app).put(`/api/products/${productId}`).send({
      price: 79.99,
      stock: 5,
    });
    expect(updateRes.status).toBe(200);
    expect(updateRes.body.data.price).toBe(79.99);

    // Confirm MongoDB actually has the new price
    const mongoDoc = await Product.findById(productId).lean();
    expect(mongoDoc?.price).toBe(79.99);

    // 3. Subsequent GET /:id still serves the stale cached version (initial bug)
    const staleGet = await request(app).get(`/api/products/${productId}`);
    expect(staleGet.status).toBe(200);
    expect(staleGet.headers['x-cache']).toBe('HIT');
    expect(staleGet.body.meta.source).toBe('cache');
    expect(staleGet.body.data.price).toBe(45.0);
    expect(staleGet.body.data.stock).toBe(20);
  });

  it('reproduces stale-cache bug: GET /:id still returns 200 with deleted product after DELETE', async () => {
    const createRes = await request(app).post('/api/products').send({
      name: 'Portable SSD 500GB',
      description: 'Compact USB-C solid state drive.',
      price: 69.0,
      category: 'electronics',
      stock: 15,
    });
    const productId = createRes.body.data.id;

    // 1. Warm the cache
    const warmRes = await request(app).get(`/api/products/${productId}`);
    expect(warmRes.status).toBe(200);

    // 2. Delete the product in MongoDB
    const deleteRes = await request(app).delete(`/api/products/${productId}`);
    expect(deleteRes.status).toBe(200);
    expect(await Product.findById(productId)).toBeNull();

    // 3. Subsequent GET /:id still returns 200 from Redis (initial bug)
    const ghostGet = await request(app).get(`/api/products/${productId}`);
    expect(ghostGet.status).toBe(200);
    expect(ghostGet.headers['x-cache']).toBe('HIT');
    expect(ghostGet.body.data.id).toBe(productId);
  });

  it('reproduces stale-cache bug: cached GET /api/products list misses newly created product', async () => {
    await request(app).post('/api/products').send({
      name: 'Initial Product',
      description: 'First seeded product in electronics.',
      price: 20.0,
      category: 'electronics',
      stock: 10,
    });

    // Warm the list cache
    const firstList = await request(app).get('/api/products?page=1&limit=10');
    expect(firstList.status).toBe(200);
    expect(firstList.body.data).toHaveLength(1);

    // Create a second product
    await request(app).post('/api/products').send({
      name: 'Newly Added Product',
      description: 'Second product created after list was cached.',
      price: 30.0,
      category: 'electronics',
      stock: 15,
    });

    // Cached list still returns only 1 item (initial bug)
    const staleList = await request(app).get('/api/products?page=1&limit=10');
    expect(staleList.status).toBe(200);
    expect(staleList.headers['x-cache']).toBe('HIT');
    expect(staleList.body.data).toHaveLength(1);
    expect(staleList.body.meta.pagination.totalItems).toBe(1);
  });
});

