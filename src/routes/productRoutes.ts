import { Router } from 'express';
import * as productController from '../controllers/productController';
import {
  validateCreateProduct,
  validateListQuery,
  validateObjectId,
  validateUpdateProduct,
} from '../middleware/validate';

const router = Router();

router.get('/', validateListQuery, productController.listProducts);
router.get('/:id', validateObjectId, productController.getProductById);
router.post('/', validateCreateProduct, productController.createProduct);
router.put('/:id', validateObjectId, validateUpdateProduct, productController.updateProduct);
router.delete('/:id', validateObjectId, productController.deleteProduct);

export default router;

