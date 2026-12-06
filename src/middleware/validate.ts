import { NextFunction, Request, Response } from 'express';
import mongoose from 'mongoose';
import { ApiError } from '../utils/apiError';
import {
  CreateProductInput,
  ListProductsQuery,
  UpdateProductInput,
} from '../services/productService';

const ALLOWED_UPDATE_FIELDS = new Set([
  'name',
  'description',
  'price',
  'category',
  'stock',
  'isActive',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function validateObjectId(req: Request, _res: Response, next: NextFunction): void {
  const { id } = req.params;
  if (!id || !mongoose.Types.ObjectId.isValid(id)) {
    return next(ApiError.badRequest(`Invalid product id: "${id}"`));
  }
  next();
}

export function validateListQuery(req: Request, res: Response, next: NextFunction): void {
  const rawPage = req.query.page;
  const rawLimit = req.query.limit;
  const rawCategory = req.query.category;
  const rawIsActive = req.query.isActive;

  let page = 1;
  if (rawPage !== undefined) {
    if (typeof rawPage !== 'string' || !/^\d+$/.test(rawPage)) {
      return next(ApiError.badRequest('Query parameter "page" must be a positive integer'));
    }
    page = Number.parseInt(rawPage, 10);
    if (page < 1) {
      return next(ApiError.badRequest('Query parameter "page" must be at least 1'));
    }
  }

  let limit = 10;
  if (rawLimit !== undefined) {
    if (typeof rawLimit !== 'string' || !/^\d+$/.test(rawLimit)) {
      return next(ApiError.badRequest('Query parameter "limit" must be a positive integer'));
    }
    limit = Number.parseInt(rawLimit, 10);
    if (limit < 1 || limit > 100) {
      return next(ApiError.badRequest('Query parameter "limit" must be between 1 and 100'));
    }
  }

  let category: string | undefined;
  if (rawCategory !== undefined) {
    if (typeof rawCategory !== 'string' || rawCategory.trim() === '') {
      return next(ApiError.badRequest('Query parameter "category" must be a non-empty string'));
    }
    category = rawCategory.trim().toLowerCase();
  }

  let isActive: boolean | undefined;
  if (rawIsActive !== undefined) {
    if (rawIsActive !== 'true' && rawIsActive !== 'false') {
      return next(ApiError.badRequest('Query parameter "isActive" must be "true" or "false"'));
    }
    isActive = rawIsActive === 'true';
  }

  const parsedQuery: ListProductsQuery = { page, limit, category, isActive };
  res.locals.listQuery = parsedQuery;
  next();
}

export function validateCreateProduct(req: Request, res: Response, next: NextFunction): void {
  if (!isPlainObject(req.body)) {
    return next(ApiError.badRequest('Request body must be a JSON object'));
  }

  const errors: string[] = [];
  const { name, description, price, category, stock, isActive } = req.body;

  if (typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 120) {
    errors.push('Field "name" must be a string between 2 and 120 characters');
  }

  if (
    typeof description !== 'string' ||
    description.trim().length < 5 ||
    description.trim().length > 2000
  ) {
    errors.push('Field "description" must be a string between 5 and 2000 characters');
  }

  if (typeof price !== 'number' || !Number.isFinite(price) || price < 0) {
    errors.push('Field "price" must be a non-negative finite number');
  }

  if (typeof category !== 'string' || category.trim().length === 0) {
    errors.push('Field "category" must be a non-empty string');
  }

  if (typeof stock !== 'number' || !Number.isInteger(stock) || stock < 0) {
    errors.push('Field "stock" must be a non-negative integer');
  }

  if (isActive !== undefined && typeof isActive !== 'boolean') {
    errors.push('Field "isActive" must be a boolean when provided');
  }

  if (errors.length > 0) {
    return next(ApiError.badRequest('Invalid product payload', errors));
  }

  const sanitized: CreateProductInput = {
    name: (name as string).trim(),
    description: (description as string).trim(),
    price: price as number,
    category: (category as string).trim().toLowerCase(),
    stock: stock as number,
    ...(isActive !== undefined ? { isActive: isActive as boolean } : {}),
  };

  res.locals.createPayload = sanitized;
  next();
}

export function validateUpdateProduct(req: Request, res: Response, next: NextFunction): void {
  if (!isPlainObject(req.body)) {
    return next(ApiError.badRequest('Request body must be a JSON object'));
  }

  const keys = Object.keys(req.body).filter((key) => ALLOWED_UPDATE_FIELDS.has(key));
  if (keys.length === 0) {
    return next(
      ApiError.badRequest(
        'At least one valid updatable field (name, description, price, category, stock, isActive) must be provided'
      )
    );
  }

  const errors: string[] = [];
  const sanitized: UpdateProductInput = {};
  const { name, description, price, category, stock, isActive } = req.body;

  if (name !== undefined) {
    if (typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 120) {
      errors.push('Field "name" must be a string between 2 and 120 characters');
    } else {
      sanitized.name = name.trim();
    }
  }

  if (description !== undefined) {
    if (
      typeof description !== 'string' ||
      description.trim().length < 5 ||
      description.trim().length > 2000
    ) {
      errors.push('Field "description" must be a string between 5 and 2000 characters');
    } else {
      sanitized.description = description.trim();
    }
  }

  if (price !== undefined) {
    if (typeof price !== 'number' || !Number.isFinite(price) || price < 0) {
      errors.push('Field "price" must be a non-negative finite number');
    } else {
      sanitized.price = price;
    }
  }

  if (category !== undefined) {
    if (typeof category !== 'string' || category.trim().length === 0) {
      errors.push('Field "category" must be a non-empty string');
    } else {
      sanitized.category = category.trim().toLowerCase();
    }
  }

  if (stock !== undefined) {
    if (typeof stock !== 'number' || !Number.isInteger(stock) || stock < 0) {
      errors.push('Field "stock" must be a non-negative integer');
    } else {
      sanitized.stock = stock;
    }
  }

  if (isActive !== undefined) {
    if (typeof isActive !== 'boolean') {
      errors.push('Field "isActive" must be a boolean');
    } else {
      sanitized.isActive = isActive;
    }
  }

  if (errors.length > 0) {
    return next(ApiError.badRequest('Invalid product update payload', errors));
  }

  res.locals.updatePayload = sanitized;
  next();
}

