import { FilterQuery } from 'mongoose';
import { env } from '../config/env';
import { IProduct, Product, ProductDTO, ProductLean, toProductDTO } from '../models/Product';
import { ApiError } from '../utils/apiError';
import {
  getAffectedListPatterns,
  productDetailKey,
  productListKey,
} from '../utils/cacheKeys';
import { logger } from '../utils/logger';
import * as cacheService from './cacheService';
import { metricsService } from './metricsService';

export interface ListProductsQuery {
  page: number;
  limit: number;
  category?: string;
  isActive?: boolean;
}

export interface PaginationMeta {
  page: number;
  limit: number;
  totalItems: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPrevPage: boolean;
}

export interface ListProductsResult {
  items: ProductDTO[];
  pagination: PaginationMeta;
  source: 'database' | 'cache';
}

export interface ProductDetailResult {
  product: ProductDTO;
  source: 'database' | 'cache';
}

export interface CreateProductInput {
  name: string;
  description: string;
  price: number;
  category: string;
  stock: number;
  isActive?: boolean;
}

export interface UpdateProductInput {
  name?: string;
  description?: string;
  price?: number;
  category?: string;
  stock?: number;
  isActive?: boolean;
}

interface CachedListPayload {
  items: ProductDTO[];
  pagination: PaginationMeta;
}

// Single-flight map coalesces concurrent cache misses for the same key into one DB read.
const inFlightReads = new Map<string, Promise<unknown>>();
// Epoch counters prevent an in-flight read started before a write from repopulating stale data.
const detailEpochs = new Map<string, number>();
let listEpoch = 0;

function getDetailEpoch(id: string): number {
  return detailEpochs.get(id) ?? 0;
}

function bumpDetailEpoch(id: string): void {
  const nextEpoch = getDetailEpoch(id) + 1;
  if (detailEpochs.size > 5000) {
    // Only prune stale epoch entries that do not have an active in-flight read.
    for (const key of detailEpochs.keys()) {
      if (!inFlightReads.has(productDetailKey(key))) {
        detailEpochs.delete(key);
      }
    }
  }
  detailEpochs.set(id, nextEpoch);
  inFlightReads.delete(productDetailKey(id));
}

function bumpListEpoch(categories: Array<string | undefined>): void {
  listEpoch += 1;
  const affectedCategories = new Set<string>(['all']);
  for (const cat of categories) {
    if (cat && cat.trim() !== '') {
      affectedCategories.add(cat.trim().toLowerCase());
    }
  }

  for (const key of inFlightReads.keys()) {
    if (!key.startsWith('catalog:products:list:')) {
      continue;
    }
    for (const cat of affectedCategories) {
      if (key.includes(`:category=${cat}:`)) {
        inFlightReads.delete(key);
        break;
      }
    }
  }
}

async function runSingleFlight<T>(key: string, loader: () => Promise<T>): Promise<T> {
  const existing = inFlightReads.get(key) as Promise<T> | undefined;
  if (existing) {
    return existing;
  }

  const promise = loader().finally(() => {
    if (inFlightReads.get(key) === promise) {
      inFlightReads.delete(key);
    }
  });
  inFlightReads.set(key, promise);
  return promise;
}

export async function listProducts(query: ListProductsQuery): Promise<ListProductsResult> {
  const cacheKey = productListKey(query);
  const cached = await cacheService.getJson<CachedListPayload>(cacheKey);

  if (cached) {
    metricsService.recordCacheHit();
    logger.debug('Cache HIT for product list', { key: cacheKey });
    return {
      items: cached.items,
      pagination: cached.pagination,
      source: 'cache',
    };
  }

  metricsService.recordCacheMiss();
  logger.debug('Cache MISS for product list', { key: cacheKey });

  const payload = await runSingleFlight<CachedListPayload>(cacheKey, async () => {
    const epochAtStart = listEpoch;
    const filter: FilterQuery<IProduct> = {};
    if (query.category) {
      filter.category = query.category;
    }
    if (query.isActive !== undefined) {
      filter.isActive = query.isActive;
    }

    const skip = (query.page - 1) * query.limit;

    metricsService.recordMongoRead();
    const [docs, totalItems] = await Promise.all([
      Product.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(query.limit)
        .lean<ProductLean[]>(),
      Product.countDocuments(filter),
    ]);

    const totalPages = totalItems === 0 ? 0 : Math.ceil(totalItems / query.limit);
    const freshPayload: CachedListPayload = {
      items: docs.map(toProductDTO),
      pagination: {
        page: query.page,
        limit: query.limit,
        totalItems,
        totalPages,
        hasNextPage: query.page < totalPages,
        hasPrevPage: query.page > 1 && totalPages > 0,
      },
    };

    if (listEpoch === epochAtStart) {
      await cacheService.setJson(cacheKey, freshPayload);
    }

    return freshPayload;
  });

  return {
    ...payload,
    source: 'database',
  };
}

export async function getProductById(id: string): Promise<ProductDetailResult> {
  const cacheKey = productDetailKey(id);
  const cached = await cacheService.getJson<ProductDTO>(cacheKey);

  if (cached) {
    metricsService.recordCacheHit();
    logger.debug('Cache HIT for product detail', { key: cacheKey });
    return {
      product: cached,
      source: 'cache',
    };
  }

  metricsService.recordCacheMiss();
  logger.debug('Cache MISS for product detail', { key: cacheKey });

  const product = await runSingleFlight<ProductDTO>(cacheKey, async () => {
    const epochAtStart = getDetailEpoch(id);

    metricsService.recordMongoRead();
    const doc = await Product.findById(id).lean<ProductLean | null>();

    if (!doc) {
      throw ApiError.notFound(`Product with id "${id}" not found`);
    }

    const dto = toProductDTO(doc);
    if (getDetailEpoch(id) === epochAtStart) {
      await cacheService.setJson(cacheKey, dto);
    }

    return dto;
  });

  return {
    product,
    source: 'database',
  };
}

async function invalidateProductCaches(
  affectedCategories: Array<string | undefined>,
  productId?: string
): Promise<void> {
  if (productId) {
    bumpDetailEpoch(productId);
  }
  bumpListEpoch(affectedCategories);

  if (!env.cacheInvalidationEnabled) {
    logger.debug('Cache invalidation disabled; skipping Redis invalidation', {
      productId,
      affectedCategories,
    });
    return;
  }

  const listPatterns = getAffectedListPatterns(affectedCategories);
  if (productId) {
    await Promise.all([
      cacheService.del(productDetailKey(productId)),
      cacheService.delByPatterns(listPatterns),
    ]);
    return;
  }

  await cacheService.delByPatterns(listPatterns);
}

export async function createProduct(input: CreateProductInput): Promise<ProductDTO> {
  metricsService.recordMongoWrite();
  const created = await Product.create({
    name: input.name,
    description: input.description,
    price: input.price,
    category: input.category,
    stock: input.stock,
    isActive: input.isActive ?? true,
  });

  await invalidateProductCaches([created.category]);

  return toProductDTO(created);
}

export async function updateProduct(id: string, input: UpdateProductInput): Promise<ProductDTO> {
  const existingCategory =
    input.category !== undefined
      ? (await Product.findById(id).select('category').lean<{ category: string } | null>())?.category
      : undefined;

  metricsService.recordMongoWrite();
  const updated = await Product.findByIdAndUpdate(
    id,
    { $set: input },
    { new: true, runValidators: true }
  ).lean<ProductLean | null>();

  if (!updated) {
    throw ApiError.notFound(`Product with id "${id}" not found`);
  }

  await invalidateProductCaches([existingCategory, updated.category], id);

  return toProductDTO(updated);
}

export async function deleteProduct(id: string): Promise<ProductDTO> {
  metricsService.recordMongoWrite();
  const deleted = await Product.findByIdAndDelete(id).lean<ProductLean | null>();

  if (!deleted) {
    throw ApiError.notFound(`Product with id "${id}" not found`);
  }

  await invalidateProductCaches([deleted.category], id);

  return toProductDTO(deleted);
}
