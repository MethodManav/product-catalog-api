import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  app,
  clearTestState,
  setupTestEnvironment,
  teardownTestEnvironment,
} from './helpers/testContext';

describe('Product Catalog CRUD API', () => {
  beforeAll(async () => {
    await setupTestEnvironment();
  });

  beforeEach(async () => {
    await clearTestState();
  });

  afterAll(async () => {
    await teardownTestEnvironment();
  });

  it('creates a product with valid payload and returns 201', async () => {
    const payload = {
      name: 'Wireless Trackball Mouse',
      description: 'Precision thumb-operated wireless trackball mouse with dual Bluetooth.',
      price: 69.99,
      category: 'Electronics',
      stock: 25,
    };

    const res = await request(app).post('/api/products').send(payload);

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toMatchObject({
      name: 'Wireless Trackball Mouse',
      description: payload.description,
      price: 69.99,
      category: 'electronics',
      stock: 25,
      isActive: true,
    });
    expect(res.body.data.id).toBeTypeOf('string');
    expect(res.body.data.createdAt).toBeTypeOf('string');
  });

  it('rejects invalid product payloads with 400 VALIDATION_ERROR', async () => {
    const res = await request(app).post('/api/products').send({
      name: 'A',
      description: 'Hi',
      price: -10,
      category: '',
      stock: 1.5,
    });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(Array.isArray(res.body.error.details)).toBe(true);
  });

  it('lists products with pagination and category filtering', async () => {
    await request(app).post('/api/products').send({
      name: 'Studio Headphones',
      description: 'Closed-back reference studio headphones.',
      price: 150,
      category: 'audio',
      stock: 10,
    });
    await request(app).post('/api/products').send({
      name: 'USB-C Hub',
      description: '6-port compact aluminum USB-C hub.',
      price: 45,
      category: 'accessories',
      stock: 30,
    });
    await request(app).post('/api/products').send({
      name: 'Condenser Mic',
      description: 'Desktop cardioid USB microphone.',
      price: 110,
      category: 'audio',
      stock: 12,
    });

    const allRes = await request(app).get('/api/products?page=1&limit=2');
    expect(allRes.status).toBe(200);
    expect(allRes.body.data).toHaveLength(2);
    expect(allRes.body.meta.pagination).toMatchObject({
      page: 1,
      limit: 2,
      totalItems: 3,
      totalPages: 2,
      hasNextPage: true,
      hasPrevPage: false,
    });

    const filteredRes = await request(app).get('/api/products?category=audio');
    expect(filteredRes.status).toBe(200);
    expect(filteredRes.body.data).toHaveLength(2);
    expect(filteredRes.body.data.every((p: { category: string }) => p.category === 'audio')).toBe(
      true
    );
  });

  it('fetches a single product by id and returns 400/404 for bad or missing ids', async () => {
    const createRes = await request(app).post('/api/products').send({
      name: 'Desk Lamp',
      description: 'Dimmable aluminum LED desk lamp.',
      price: 49.5,
      category: 'office',
      stock: 20,
    });
    const productId = createRes.body.data.id;

    const getRes = await request(app).get(`/api/products/${productId}`);
    expect(getRes.status).toBe(200);
    expect(getRes.body.data.id).toBe(productId);
    expect(getRes.body.data.name).toBe('Desk Lamp');

    const badIdRes = await request(app).get('/api/products/not-an-object-id');
    expect(badIdRes.status).toBe(400);
    expect(badIdRes.body.error.code).toBe('VALIDATION_ERROR');

    const missingIdRes = await request(app).get('/api/products/507f1f77bcf86cd799439011');
    expect(missingIdRes.status).toBe(404);
    expect(missingIdRes.body.error.code).toBe('NOT_FOUND');
  });

  it('updates a product and returns the updated document', async () => {
    const createRes = await request(app).post('/api/products').send({
      name: 'Laptop Sleeve',
      description: 'Padded 14-inch laptop sleeve.',
      price: 25,
      category: 'accessories',
      stock: 50,
    });
    const productId = createRes.body.data.id;

    const updateRes = await request(app).put(`/api/products/${productId}`).send({
      price: 29.99,
      stock: 40,
    });

    expect(updateRes.status).toBe(200);
    expect(updateRes.body.data.price).toBe(29.99);
    expect(updateRes.body.data.stock).toBe(40);
    expect(updateRes.body.data.name).toBe('Laptop Sleeve');
  });

  it('deletes a product when it has not been cached yet and returns 404 afterwards', async () => {
    const createRes = await request(app).post('/api/products').send({
      name: 'Cable Clips',
      description: 'Pack of 6 adhesive desk cable clips.',
      price: 9.99,
      category: 'accessories',
      stock: 100,
    });
    const productId = createRes.body.data.id;

    const deleteRes = await request(app).delete(`/api/products/${productId}`);
    expect(deleteRes.status).toBe(200);
    expect(deleteRes.body.data.id).toBe(productId);

    // Since GET /:id was never called before DELETE, Redis has no cached copy.
    const getAfterDelete = await request(app).get(`/api/products/${productId}`);
    expect(getAfterDelete.status).toBe(404);
  });
});

