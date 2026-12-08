import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../src/config/env';
import { getRedisClient } from '../src/config/redis';
import { Product } from '../src/models/Product';
import * as cacheService from '../src/services/cacheService';
import {
  escapeRedisGlob,
  productDetailKey,
  productListKey,
  productListPatternForCategory,
} from '../src/utils/cacheKeys';
import {
  app,
  clearTestState,
  setupTestEnvironment,
  teardownTestEnvironment,
} from './helpers/testContext';

describe('Redis Cache-Aside, Targeted Invalidation & Single-Flight', () => {
  beforeAll(async () => {
    await setupTestEnvironment();
  });

  beforeEach(async () => {
    env.cacheInvalidationEnabled = true;
    await clearTestState();
  });

  afterEach(() => {
    vi.restoreAllMocks();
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

  it('caches distinct pagination, category, and isActive filter combinations independently', async () => {
    await request(app).post('/api/products').send({
      name: 'Active Keyboard',
      description: 'Active electronics mechanical keyboard.',
      price: 120.0,
      category: 'electronics',
      stock: 10,
      isActive: true,
    });
    await request(app).post('/api/products').send({
      name: 'Active Mouse',
      description: 'Active electronics wireless mouse.',
      price: 60.0,
      category: 'electronics',
      stock: 15,
      isActive: true,
    });
    await request(app).post('/api/products').send({
      name: 'Legacy Keypad',
      description: 'Inactive archived electronics keypad.',
      price: 30.0,
      category: 'electronics',
      stock: 0,
      isActive: false,
    });

    const p1Active = await request(app).get(
      '/api/products?page=1&limit=1&category=electronics&isActive=true'
    );
    expect(p1Active.status).toBe(200);
    expect(p1Active.headers['x-cache']).toBe('MISS');
    expect(p1Active.body.data).toHaveLength(1);
    expect(p1Active.body.meta.pagination.totalItems).toBe(2);

    const p2Active = await request(app).get(
      '/api/products?page=2&limit=1&category=electronics&isActive=true'
    );
    expect(p2Active.status).toBe(200);
    expect(p2Active.headers['x-cache']).toBe('MISS');
    expect(p2Active.body.data).toHaveLength(1);
    expect(p2Active.body.data[0].id).not.toBe(p1Active.body.data[0].id);

    const inactiveOnly = await request(app).get(
      '/api/products?page=1&limit=10&category=electronics&isActive=false'
    );
    expect(inactiveOnly.status).toBe(200);
    expect(inactiveOnly.headers['x-cache']).toBe('MISS');
    expect(inactiveOnly.body.data).toHaveLength(1);
    expect(inactiveOnly.body.data[0].name).toBe('Legacy Keypad');

    // Second requests hit their respective filter cache keys
    const p1Hit = await request(app).get(
      '/api/products?page=1&limit=1&category=electronics&isActive=true'
    );
    const inactiveHit = await request(app).get(
      '/api/products?page=1&limit=10&category=electronics&isActive=false'
    );
    expect(p1Hit.headers['x-cache']).toBe('HIT');
    expect(inactiveHit.headers['x-cache']).toBe('HIT');
  });

  it('invalidates affected detail and list caches on PUT while preserving unrelated caches', async () => {
    const officeRes = await request(app).post('/api/products').send({
      name: 'Standing Desk Mat',
      description: 'Anti-fatigue foam standing desk mat.',
      price: 45.0,
      category: 'office',
      stock: 20,
    });
    const officeId = officeRes.body.data.id;

    const elecRes = await request(app).post('/api/products').send({
      name: '4K Webcam',
      description: 'Ultra HD webcam with autofocus.',
      price: 99.0,
      category: 'electronics',
      stock: 15,
    });
    const elecId = elecRes.body.data.id;

    // Warm detail caches and both category lists + unfiltered list
    await request(app).get(`/api/products/${officeId}`);
    await request(app).get(`/api/products/${elecId}`);
    await request(app).get('/api/products?page=1&limit=10&category=office');
    await request(app).get('/api/products?page=1&limit=10&category=electronics');
    await request(app).get('/api/products?page=1&limit=10');

    // Update only the office product (price & stock)
    const updateRes = await request(app).put(`/api/products/${officeId}`).send({
      price: 79.99,
      stock: 5,
    });
    expect(updateRes.status).toBe(200);
    expect(updateRes.body.data.price).toBe(79.99);

    const mongoDoc = await Product.findById(officeId).lean();
    expect(mongoDoc?.price).toBe(79.99);

    // Affected keys are invalidated
    expect(await getRedisClient().get(productDetailKey(officeId))).toBeNull();
    expect(
      await getRedisClient().get(productListKey({ page: 1, limit: 10, category: 'office' }))
    ).toBeNull();
    expect(await getRedisClient().get(productListKey({ page: 1, limit: 10 }))).toBeNull();

    // Unrelated product detail and unrelated category list remain cached!
    expect(await getRedisClient().get(productDetailKey(elecId))).not.toBeNull();
    expect(
      await getRedisClient().get(productListKey({ page: 1, limit: 10, category: 'electronics' }))
    ).not.toBeNull();

    // Next GETs for updated item/lists serve fresh data from MongoDB, then re-cache
    const freshGet = await request(app).get(`/api/products/${officeId}`);
    expect(freshGet.status).toBe(200);
    expect(freshGet.headers['x-cache']).toBe('MISS');
    expect(freshGet.body.data.price).toBe(79.99);

    const unrelatedList = await request(app).get('/api/products?page=1&limit=10&category=electronics');
    expect(unrelatedList.headers['x-cache']).toBe('HIT');
  });

  it('invalidates both old and new category lists when PUT changes product category', async () => {
    const createRes = await request(app).post('/api/products').send({
      name: 'USB Desk Speaker',
      description: 'Compact stereo USB speaker.',
      price: 39.0,
      category: 'office',
      stock: 10,
    });
    const productId = createRes.body.data.id;

    await request(app).post('/api/products').send({
      name: 'Studio Monitor',
      description: 'Reference desktop monitor speaker.',
      price: 199.0,
      category: 'audio',
      stock: 8,
    });

    await request(app).get('/api/products?page=1&limit=10&category=office');
    await request(app).get('/api/products?page=1&limit=10&category=audio');

    const updateRes = await request(app).put(`/api/products/${productId}`).send({
      category: 'audio',
    });
    expect(updateRes.status).toBe(200);

    const officeList = await request(app).get('/api/products?page=1&limit=10&category=office');
    expect(officeList.headers['x-cache']).toBe('MISS');
    expect(officeList.body.data).toHaveLength(0);

    const audioList = await request(app).get('/api/products?page=1&limit=10&category=audio');
    expect(audioList.headers['x-cache']).toBe('MISS');
    expect(audioList.body.data).toHaveLength(2);
  });

  it('invalidates detail and affected list caches on DELETE while preserving unrelated categories', async () => {
    const elecRes = await request(app).post('/api/products').send({
      name: 'Portable SSD 500GB',
      description: 'Compact USB-C solid state drive.',
      price: 69.0,
      category: 'electronics',
      stock: 15,
    });
    const elecId = elecRes.body.data.id;

    await request(app).post('/api/products').send({
      name: 'Ergonomic Footrest',
      description: 'Adjustable under-desk footrest.',
      price: 35.0,
      category: 'office',
      stock: 20,
    });

    await request(app).get(`/api/products/${elecId}`);
    await request(app).get('/api/products?page=1&limit=10&category=electronics');
    await request(app).get('/api/products?page=1&limit=10&category=office');
    await request(app).get('/api/products?page=1&limit=10');

    const deleteRes = await request(app).delete(`/api/products/${elecId}`);
    expect(deleteRes.status).toBe(200);
    expect(await Product.findById(elecId)).toBeNull();

    const getAfterDelete = await request(app).get(`/api/products/${elecId}`);
    expect(getAfterDelete.status).toBe(404);
    expect(getAfterDelete.body.error.code).toBe('NOT_FOUND');

    const elecList = await request(app).get('/api/products?page=1&limit=10&category=electronics');
    expect(elecList.headers['x-cache']).toBe('MISS');
    expect(elecList.body.data).toHaveLength(0);

    const allList = await request(app).get('/api/products?page=1&limit=10');
    expect(allList.headers['x-cache']).toBe('MISS');
    expect(allList.body.data).toHaveLength(1);

    const officeList = await request(app).get('/api/products?page=1&limit=10&category=office');
    expect(officeList.headers['x-cache']).toBe('HIT');
  });

  it('invalidates affected list caches on POST create so new products appear immediately', async () => {
    await request(app).post('/api/products').send({
      name: 'Initial Product',
      description: 'First seeded product in electronics.',
      price: 20.0,
      category: 'electronics',
      stock: 10,
    });

    const firstList = await request(app).get('/api/products?page=1&limit=10');
    expect(firstList.status).toBe(200);
    expect(firstList.body.data).toHaveLength(1);

    await request(app).post('/api/products').send({
      name: 'Newly Added Product',
      description: 'Second product created after list was cached.',
      price: 30.0,
      category: 'electronics',
      stock: 15,
    });

    const freshList = await request(app).get('/api/products?page=1&limit=10');
    expect(freshList.status).toBe(200);
    expect(freshList.headers['x-cache']).toBe('MISS');
    expect(freshList.body.meta.source).toBe('database');
    expect(freshList.body.data).toHaveLength(2);
    expect(freshList.body.meta.pagination.totalItems).toBe(2);
  });

  it('coalesces concurrent cold/invalidated reads into a single MongoDB query (stampede protection)', async () => {
    const createRes = await request(app).post('/api/products').send({
      name: 'Hot Concurrent Product',
      description: 'Product used to verify single-flight concurrent cache refresh.',
      price: 89.0,
      category: 'electronics',
      stock: 40,
    });
    const productId = createRes.body.data.id;

    // Reset metrics before firing 20 concurrent detail GETs
    await request(app).post('/api/metrics/reset');

    const detailResponses = await Promise.all(
      Array.from({ length: 20 }, () => request(app).get(`/api/products/${productId}`))
    );

    for (const res of detailResponses) {
      expect(res.status).toBe(200);
      expect(res.body.data.price).toBe(89.0);
    }

    const afterDetailMetrics = await request(app).get('/api/metrics');
    expect(afterDetailMetrics.body.data.mongoReads).toBe(1);

    // Update product (invalidates cache) and fire 20 concurrent list GETs
    await request(app).put(`/api/products/${productId}`).send({ price: 95.0 });
    await request(app).post('/api/metrics/reset');

    const listResponses = await Promise.all(
      Array.from({ length: 20 }, () => request(app).get('/api/products?page=1&limit=10'))
    );

    for (const res of listResponses) {
      expect(res.status).toBe(200);
      expect(res.body.data[0].price).toBe(95.0);
    }

    const afterListMetrics = await request(app).get('/api/metrics');
    expect(afterListMetrics.body.data.mongoReads).toBe(1);
  });

  it('coalesces concurrent requests after TTL expiration into a single MongoDB read', async () => {
    const createRes = await request(app).post('/api/products').send({
      name: 'TTL Expiry Probe Product',
      description: 'Product used to verify single-flight refresh after Redis TTL expiry.',
      price: 55.0,
      category: 'electronics',
      stock: 15,
    });
    const product = createRes.body.data;

    // Seed Redis with a 1-second TTL, then wait until Redis expires the key
    await cacheService.setJson(productDetailKey(product.id), product, 1);
    expect(await getRedisClient().get(productDetailKey(product.id))).not.toBeNull();

    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(await getRedisClient().get(productDetailKey(product.id))).toBeNull();

    await request(app).post('/api/metrics/reset');

    const responses = await Promise.all(
      Array.from({ length: 50 }, () => request(app).get(`/api/products/${product.id}`))
    );

    expect(responses).toHaveLength(50);
    for (const res of responses) {
      expect(res.status).toBe(200);
      expect(res.body.data.price).toBe(55.0);
    }

    const metricsRes = await request(app).get('/api/metrics');
    expect(metricsRes.body.data.mongoReads).toBe(1);
  });

  it('prevents an older in-flight detail read from repopulating Redis after PUT mutation (epoch guard)', async () => {
    const createRes = await request(app).post('/api/products').send({
      name: 'Epoch Guard Detail Product',
      description: 'Product used to verify epoch guard prevents stale cache writeback.',
      price: 100.0,
      category: 'office',
      stock: 10,
    });
    const productId = createRes.body.data.id;

    const originalFindById = Product.findById.bind(Product);
    let notifyReadFetched!: () => void;
    const readFetched = new Promise<void>((resolve) => {
      notifyReadFetched = resolve;
    });
    let releaseSlowRead!: () => void;
    const slowReadGate = new Promise<void>((resolve) => {
      releaseSlowRead = resolve;
    });

    vi.spyOn(Product, 'findById').mockImplementationOnce(((
      ...args: Parameters<typeof Product.findById>
    ) => {
      const query = originalFindById(...args);
      const originalThen = query.then.bind(query);
      query.then = ((
        onFulfilled?: ((value: unknown) => unknown) | null,
        onRejected?: ((reason: unknown) => unknown) | null
      ) =>
        originalThen()
          .then(async (result: unknown) => {
            notifyReadFetched();
            await slowReadGate;
            return result;
          })
          .then(onFulfilled, onRejected)) as typeof query.then;
      return query;
    }) as typeof Product.findById);

    // 1. Start slow GET (supertest sends on .then) and wait until MongoDB returns pre-mutation price 100
    const slowGetPromise = request(app)
      .get(`/api/products/${productId}`)
      .then((res) => res);
    await readFetched;

    // 2. Concurrent PUT updates price to 250 and bumps detail epoch
    const putRes = await request(app).put(`/api/products/${productId}`).send({ price: 250.0 });
    expect(putRes.status).toBe(200);
    expect(putRes.body.data.price).toBe(250.0);

    // 3. Release the older in-flight GET (which still holds pre-mutation price 100)
    releaseSlowRead();
    const slowGetRes = await slowGetPromise;
    expect(slowGetRes.status).toBe(200);
    expect(slowGetRes.body.data.price).toBe(100.0);

    // Epoch guard must have skipped writing stale price 100 into Redis
    expect(await getRedisClient().get(productDetailKey(productId))).toBeNull();

    // 4. Subsequent GET fetches fresh price 250 and caches it
    const freshGet = await request(app).get(`/api/products/${productId}`);
    expect(freshGet.status).toBe(200);
    expect(freshGet.headers['x-cache']).toBe('MISS');
    expect(freshGet.body.data.price).toBe(250.0);
  });

  it('prevents an older in-flight list read from repopulating Redis after POST creation (list epoch guard)', async () => {
    await request(app).post('/api/products').send({
      name: 'List Epoch Item 1',
      description: 'Initial item before slow list read.',
      price: 25.0,
      category: 'office',
      stock: 5,
    });

    const originalFind = Product.find.bind(Product);
    let notifyListFetched!: () => void;
    const listFetched = new Promise<void>((resolve) => {
      notifyListFetched = resolve;
    });
    let releaseSlowList!: () => void;
    const slowListGate = new Promise<void>((resolve) => {
      releaseSlowList = resolve;
    });

    vi.spyOn(Product, 'find').mockImplementationOnce(((
      ...args: Parameters<typeof Product.find>
    ) => {
      const query = originalFind(...args);
      const originalThen = query.then.bind(query);
      query.then = ((
        onFulfilled?: ((value: unknown) => unknown) | null,
        onRejected?: ((reason: unknown) => unknown) | null
      ) =>
        originalThen()
          .then(async (result: unknown) => {
            notifyListFetched();
            await slowListGate;
            return result;
          })
          .then(onFulfilled, onRejected)) as typeof query.then;
      return query;
    }) as typeof Product.find);

    const slowListPromise = request(app)
      .get('/api/products?page=1&limit=10')
      .then((res) => res);
    await listFetched;

    await request(app).post('/api/products').send({
      name: 'List Epoch Item 2',
      description: 'Second item created while list read was in flight.',
      price: 35.0,
      category: 'office',
      stock: 5,
    });

    releaseSlowList();
    const slowListRes = await slowListPromise;
    expect(slowListRes.status).toBe(200);
    expect(slowListRes.body.data).toHaveLength(1);

    // List epoch guard must have prevented writing the outdated 1-item list into Redis
    expect(await getRedisClient().get(productListKey({ page: 1, limit: 10 }))).toBeNull();

    const freshList = await request(app).get('/api/products?page=1&limit=10');
    expect(freshList.status).toBe(200);
    expect(freshList.headers['x-cache']).toBe('MISS');
    expect(freshList.body.data).toHaveLength(2);
  });

  it('invalidates isActive-filtered lists on PUT and preserves list caches on 404 mutations', async () => {
    const createRes = await request(app).post('/api/products').send({
      name: 'Toggle Active Item',
      description: 'Product toggled between active and inactive states.',
      price: 40.0,
      category: 'accessories',
      stock: 10,
      isActive: true,
    });
    const productId = createRes.body.data.id;

    // Warm active=true and active=false caches
    const activeBefore = await request(app).get(
      '/api/products?page=1&limit=10&category=accessories&isActive=true'
    );
    expect(activeBefore.body.data).toHaveLength(1);

    const inactiveBefore = await request(app).get(
      '/api/products?page=1&limit=10&category=accessories&isActive=false'
    );
    expect(inactiveBefore.body.data).toHaveLength(0);

    // 404 PUT and DELETE must NOT invalidate existing caches
    const missingPut = await request(app)
      .put('/api/products/507f1f77bcf86cd799439011')
      .send({ price: 99 });
    expect(missingPut.status).toBe(404);

    const missingDelete = await request(app).delete('/api/products/507f1f77bcf86cd799439011');
    expect(missingDelete.status).toBe(404);

    const stillCached = await request(app).get(
      '/api/products?page=1&limit=10&category=accessories&isActive=true'
    );
    expect(stillCached.headers['x-cache']).toBe('HIT');

    // Toggle isActive -> false and confirm both filtered lists refresh immediately
    const toggleRes = await request(app).put(`/api/products/${productId}`).send({ isActive: false });
    expect(toggleRes.status).toBe(200);

    const activeAfter = await request(app).get(
      '/api/products?page=1&limit=10&category=accessories&isActive=true'
    );
    expect(activeAfter.headers['x-cache']).toBe('MISS');
    expect(activeAfter.body.data).toHaveLength(0);

    const inactiveAfter = await request(app).get(
      '/api/products?page=1&limit=10&category=accessories&isActive=false'
    );
    expect(inactiveAfter.headers['x-cache']).toBe('MISS');
    expect(inactiveAfter.body.data).toHaveLength(1);
  });

  it('escapes Redis glob metacharacters in category invalidation patterns (escapeRedisGlob)', async () => {
    expect(escapeRedisGlob('home*?[a]\\b')).toBe('home\\*\\?\\[a\\]\\\\b');
    expect(productListPatternForCategory('home*')).toBe(
      'catalog:products:list:page=*:limit=*:category=home\\*:*'
    );

    const wildcardRes = await request(app).post('/api/products').send({
      name: 'Wildcard Category Item',
      description: 'Product with asterisk in category name.',
      price: 30.0,
      category: 'home*',
      stock: 10,
    });
    const wildcardId = wildcardRes.body.data.id;

    await request(app).post('/api/products').send({
      name: 'Home Office Item',
      description: 'Product in normal home-office category.',
      price: 60.0,
      category: 'home-office',
      stock: 10,
    });

    // Warm caches for both `home*` and `home-office`
    await request(app).get('/api/products?page=1&limit=10&category=home*');
    await request(app).get('/api/products?page=1&limit=10&category=home-office');

    // Mutate the `home*` item; `home-office` cache must remain intact
    await request(app).put(`/api/products/${wildcardId}`).send({ price: 35.0 });

    const wildcardList = await request(app).get('/api/products?page=1&limit=10&category=home*');
    expect(wildcardList.headers['x-cache']).toBe('MISS');
    expect(wildcardList.body.data[0].price).toBe(35.0);

    const officeList = await request(app).get('/api/products?page=1&limit=10&category=home-office');
    expect(officeList.headers['x-cache']).toBe('HIT');
  });

  it('prevents an older in-flight detail read from restoring a deleted product in Redis (DELETE epoch guard)', async () => {
    const createRes = await request(app).post('/api/products').send({
      name: 'Epoch Guard Delete Product',
      description: 'Product used to verify epoch guard prevents deleted item cache writeback.',
      price: 110.0,
      category: 'office',
      stock: 8,
    });
    const productId = createRes.body.data.id;

    const originalFindById = Product.findById.bind(Product);
    let notifyReadFetched!: () => void;
    const readFetched = new Promise<void>((resolve) => {
      notifyReadFetched = resolve;
    });
    let releaseSlowRead!: () => void;
    const slowReadGate = new Promise<void>((resolve) => {
      releaseSlowRead = resolve;
    });

    vi.spyOn(Product, 'findById').mockImplementationOnce(((
      ...args: Parameters<typeof Product.findById>
    ) => {
      const query = originalFindById(...args);
      const originalThen = query.then.bind(query);
      query.then = ((
        onFulfilled?: ((value: unknown) => unknown) | null,
        onRejected?: ((reason: unknown) => unknown) | null
      ) =>
        originalThen()
          .then(async (result: unknown) => {
            notifyReadFetched();
            await slowReadGate;
            return result;
          })
          .then(onFulfilled, onRejected)) as typeof query.then;
      return query;
    }) as typeof Product.findById);

    // 1. Start slow GET and wait until MongoDB returns the product before deletion
    const slowGetPromise = request(app)
      .get(`/api/products/${productId}`)
      .then((res) => res);
    await readFetched;

    // 2. Concurrent DELETE removes the product and bumps detail epoch
    const deleteRes = await request(app).delete(`/api/products/${productId}`);
    expect(deleteRes.status).toBe(200);

    // 3. Release the older in-flight GET
    releaseSlowRead();
    const slowGetRes = await slowGetPromise;
    expect(slowGetRes.status).toBe(200);

    // Epoch guard must have skipped writing the deleted product into Redis
    expect(await getRedisClient().get(productDetailKey(productId))).toBeNull();

    // 4. Subsequent GET returns 404 NOT_FOUND
    const getAfterDelete = await request(app).get(`/api/products/${productId}`);
    expect(getAfterDelete.status).toBe(404);
    expect(getAfterDelete.body.error.code).toBe('NOT_FOUND');
  });
});

describe('Configurable Cache Invalidation Mode (CACHE_INVALIDATION_ENABLED)', () => {
  const originalEnvInvalidation = env.cacheInvalidationEnabled;

  beforeAll(async () => {
    await setupTestEnvironment();
  });

  beforeEach(async () => {
    env.cacheInvalidationEnabled = originalEnvInvalidation;
    await clearTestState();
  });

  afterEach(() => {
    env.cacheInvalidationEnabled = originalEnvInvalidation;
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    env.cacheInvalidationEnabled = originalEnvInvalidation;
    await teardownTestEnvironment();
  });

  it('parses CACHE_INVALIDATION_ENABLED with safe default true and independent REDIS_TTL_SECONDS', async () => {
    const prevInvalidation = process.env.CACHE_INVALIDATION_ENABLED;
    const prevTtl = process.env.REDIS_TTL_SECONDS;

    try {
      delete process.env.CACHE_INVALIDATION_ENABLED;
      delete process.env.REDIS_TTL_SECONDS;
      vi.resetModules();
      const defaultEnv = (await import('../src/config/env')).env;
      expect(defaultEnv.cacheInvalidationEnabled).toBe(true);
      expect(defaultEnv.redisTtlSeconds).toBe(300);

      process.env.CACHE_INVALIDATION_ENABLED = 'false';
      process.env.REDIS_TTL_SECONDS = '300';
      vi.resetModules();
      const disabledEnv = (await import('../src/config/env')).env;
      expect(disabledEnv.cacheInvalidationEnabled).toBe(false);
      expect(disabledEnv.redisTtlSeconds).toBe(300);

      process.env.CACHE_INVALIDATION_ENABLED = ' TRUE ';
      process.env.REDIS_TTL_SECONDS = '60';
      vi.resetModules();
      const enabledEnv = (await import('../src/config/env')).env;
      expect(enabledEnv.cacheInvalidationEnabled).toBe(true);
      expect(enabledEnv.redisTtlSeconds).toBe(60);

      process.env.CACHE_INVALIDATION_ENABLED = 'invalid';
      vi.resetModules();
      await expect(import('../src/config/env')).rejects.toThrow(
        'Invalid environment variable CACHE_INVALIDATION_ENABLED'
      );
    } finally {
      if (prevInvalidation === undefined) {
        delete process.env.CACHE_INVALIDATION_ENABLED;
      } else {
        process.env.CACHE_INVALIDATION_ENABLED = prevInvalidation;
      }
      if (prevTtl === undefined) {
        delete process.env.REDIS_TTL_SECONDS;
      } else {
        process.env.REDIS_TTL_SECONDS = prevTtl;
      }
      vi.resetModules();
    }
  });

  it('serves stale cached data on GET after PUT when CACHE_INVALIDATION_ENABLED=false while MongoDB is updated', async () => {
    env.cacheInvalidationEnabled = false;

    const createRes = await request(app).post('/api/products').send({
      name: 'Baseline Stale PUT Product',
      description: 'Product used to verify stale reads after PUT when invalidation is disabled.',
      price: 50.0,
      category: 'electronics',
      stock: 20,
    });
    expect(createRes.status).toBe(201);
    const productId = createRes.body.data.id;

    // Warm both detail and list caches (Redis reads/writes remain enabled)
    const warmDetail = await request(app).get(`/api/products/${productId}`);
    expect(warmDetail.status).toBe(200);
    expect(warmDetail.headers['x-cache']).toBe('MISS');
    expect(warmDetail.body.data.price).toBe(50.0);

    const warmList = await request(app).get('/api/products?page=1&limit=10&category=electronics');
    expect(warmList.status).toBe(200);
    expect(warmList.headers['x-cache']).toBe('MISS');
    expect(warmList.body.data[0].price).toBe(50.0);

    // Update product in MongoDB
    const updateRes = await request(app).put(`/api/products/${productId}`).send({
      price: 99.99,
      stock: 5,
    });
    expect(updateRes.status).toBe(200);
    expect(updateRes.body.data.price).toBe(99.99);
    expect(updateRes.body.data.stock).toBe(5);

    // MongoDB has the updated data
    const mongoDoc = await Product.findById(productId).lean();
    expect(mongoDoc?.price).toBe(99.99);
    expect(mongoDoc?.stock).toBe(5);

    // Redis keys remain cached with TTL intact
    const detailTtl = await getRedisClient().ttl(productDetailKey(productId));
    expect(detailTtl).toBeGreaterThan(0);

    // GET returns stale cached data until TTL expires
    const staleDetail = await request(app).get(`/api/products/${productId}`);
    expect(staleDetail.status).toBe(200);
    expect(staleDetail.headers['x-cache']).toBe('HIT');
    expect(staleDetail.body.meta.source).toBe('cache');
    expect(staleDetail.body.data.price).toBe(50.0);
    expect(staleDetail.body.data.stock).toBe(20);

    const staleList = await request(app).get('/api/products?page=1&limit=10&category=electronics');
    expect(staleList.status).toBe(200);
    expect(staleList.headers['x-cache']).toBe('HIT');
    expect(staleList.body.meta.source).toBe('cache');
    expect(staleList.body.data[0].price).toBe(50.0);
  });

  it('serves stale cached data on GET after DELETE when CACHE_INVALIDATION_ENABLED=false while MongoDB document is removed', async () => {
    env.cacheInvalidationEnabled = false;

    const createRes = await request(app).post('/api/products').send({
      name: 'Baseline Stale DELETE Product',
      description: 'Product used to verify stale reads after DELETE when invalidation is disabled.',
      price: 75.0,
      category: 'office',
      stock: 12,
    });
    const productId = createRes.body.data.id;

    // Warm detail and list caches
    const warmDetail = await request(app).get(`/api/products/${productId}`);
    expect(warmDetail.headers['x-cache']).toBe('MISS');

    const warmList = await request(app).get('/api/products?page=1&limit=10&category=office');
    expect(warmList.headers['x-cache']).toBe('MISS');
    expect(warmList.body.data).toHaveLength(1);

    // Delete from MongoDB
    const deleteRes = await request(app).delete(`/api/products/${productId}`);
    expect(deleteRes.status).toBe(200);
    expect(await Product.findById(productId)).toBeNull();

    // GET continues returning stale cached record while TTL is valid
    const staleDetail = await request(app).get(`/api/products/${productId}`);
    expect(staleDetail.status).toBe(200);
    expect(staleDetail.headers['x-cache']).toBe('HIT');
    expect(staleDetail.body.meta.source).toBe('cache');
    expect(staleDetail.body.data.id).toBe(productId);

    const staleList = await request(app).get('/api/products?page=1&limit=10&category=office');
    expect(staleList.status).toBe(200);
    expect(staleList.headers['x-cache']).toBe('HIT');
    expect(staleList.body.meta.source).toBe('cache');
    expect(staleList.body.data).toHaveLength(1);
  });

  it('skips list cache invalidation on POST when CACHE_INVALIDATION_ENABLED=false while MongoDB stores new product', async () => {
    env.cacheInvalidationEnabled = false;

    await request(app).post('/api/products').send({
      name: 'Initial Cached Item',
      description: 'First product cached in list response.',
      price: 20.0,
      category: 'accessories',
      stock: 10,
    });

    const warmList = await request(app).get('/api/products?page=1&limit=10&category=accessories');
    expect(warmList.status).toBe(200);
    expect(warmList.headers['x-cache']).toBe('MISS');
    expect(warmList.body.data).toHaveLength(1);

    const secondCreate = await request(app).post('/api/products').send({
      name: 'Second Uncached Item',
      description: 'Second product created while cache invalidation is disabled.',
      price: 30.0,
      category: 'accessories',
      stock: 15,
    });
    expect(secondCreate.status).toBe(201);
    expect(await Product.countDocuments({ category: 'accessories' })).toBe(2);

    const staleList = await request(app).get('/api/products?page=1&limit=10&category=accessories');
    expect(staleList.status).toBe(200);
    expect(staleList.headers['x-cache']).toBe('HIT');
    expect(staleList.body.meta.source).toBe('cache');
    expect(staleList.body.data).toHaveLength(1);
  });

  it('immediately returns updated data after PUT and 404 after DELETE when CACHE_INVALIDATION_ENABLED=true', async () => {
    env.cacheInvalidationEnabled = true;

    const createRes = await request(app).post('/api/products').send({
      name: 'Enabled Mode Product',
      description: 'Product used to verify immediate invalidation when enabled.',
      price: 40.0,
      category: 'audio',
      stock: 15,
    });
    const productId = createRes.body.data.id;

    // Warm caches
    const firstGet = await request(app).get(`/api/products/${productId}`);
    expect(firstGet.headers['x-cache']).toBe('MISS');
    const secondGet = await request(app).get(`/api/products/${productId}`);
    expect(secondGet.headers['x-cache']).toBe('HIT');

    // PUT invalidates cache -> next GET immediately returns updated data
    const putRes = await request(app).put(`/api/products/${productId}`).send({ price: 65.0 });
    expect(putRes.status).toBe(200);

    const getAfterPut = await request(app).get(`/api/products/${productId}`);
    expect(getAfterPut.status).toBe(200);
    expect(getAfterPut.headers['x-cache']).toBe('MISS');
    expect(getAfterPut.body.meta.source).toBe('database');
    expect(getAfterPut.body.data.price).toBe(65.0);

    // DELETE invalidates cache -> next GET immediately returns 404
    const deleteRes = await request(app).delete(`/api/products/${productId}`);
    expect(deleteRes.status).toBe(200);

    const getAfterDelete = await request(app).get(`/api/products/${productId}`);
    expect(getAfterDelete.status).toBe(404);
    expect(getAfterDelete.body.error.code).toBe('NOT_FOUND');
  });
});
