import { FilterQuery } from 'mongoose';
import { IProduct, Product, ProductDTO, ProductLean, toProductDTO } from '../models/Product';
import { ApiError } from '../utils/apiError';
import { productDetailKey, productListKey } from '../utils/cacheKeys';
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
  const payload: CachedListPayload = {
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

  await cacheService.setJson(cacheKey, payload);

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

  metricsService.recordMongoRead();
  const doc = await Product.findById(id).lean<ProductLean | null>();

  if (!doc) {
    throw ApiError.notFound(`Product with id "${id}" not found`);
  }

  const product = toProductDTO(doc);
  await cacheService.setJson(cacheKey, product);

  return {
    product,
    source: 'database',
  };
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

  // Intentionally omits cache invalidation for existing product list keys.
  return toProductDTO(created);
}

export async function updateProduct(id: string, input: UpdateProductInput): Promise<ProductDTO> {
  metricsService.recordMongoWrite();
  const updated = await Product.findByIdAndUpdate(
    id,
    { $set: input },
    { new: true, runValidators: true }
  ).lean<ProductLean | null>();

  if (!updated) {
    throw ApiError.notFound(`Product with id "${id}" not found`);
  }

  // Intentionally omits invalidating `catalog:product:<id>` and `catalog:products:list:*`.
  return toProductDTO(updated);
}

export async function deleteProduct(id: string): Promise<ProductDTO> {
  metricsService.recordMongoWrite();
  const deleted = await Product.findByIdAndDelete(id).lean<ProductLean | null>();

  if (!deleted) {
    throw ApiError.notFound(`Product with id "${id}" not found`);
  }

  // Intentionally omits invalidating `catalog:product:<id>` and `catalog:products:list:*`.
  return toProductDTO(deleted);
}
