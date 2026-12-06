import { NextFunction, Request, Response } from 'express';
import * as productService from '../services/productService';
import { sendSuccess } from '../utils/apiResponse';

export async function listProducts(
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const query = res.locals.listQuery as productService.ListProductsQuery;
    const result = await productService.listProducts(query);
    res.setHeader('X-Cache', result.source === 'cache' ? 'HIT' : 'MISS');
    sendSuccess(res, 200, result.items, {
      pagination: result.pagination,
      source: result.source,
    });
  } catch (err) {
    next(err);
  }
}

export async function getProductById(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const result = await productService.getProductById(req.params.id);
    res.setHeader('X-Cache', result.source === 'cache' ? 'HIT' : 'MISS');
    sendSuccess(res, 200, result.product, { source: result.source });
  } catch (err) {
    next(err);
  }
}

export async function createProduct(
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const payload = res.locals.createPayload as productService.CreateProductInput;
    const created = await productService.createProduct(payload);
    sendSuccess(res, 201, created);
  } catch (err) {
    next(err);
  }
}

export async function updateProduct(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const payload = res.locals.updatePayload as productService.UpdateProductInput;
    const updated = await productService.updateProduct(req.params.id, payload);
    sendSuccess(res, 200, updated);
  } catch (err) {
    next(err);
  }
}

export async function deleteProduct(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const deleted = await productService.deleteProduct(req.params.id);
    sendSuccess(res, 200, deleted);
  } catch (err) {
    next(err);
  }
}

