import express from 'express';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import { requestLogger } from './middleware/requestLogger';
import healthRoutes from './routes/healthRoutes';
import productRoutes from './routes/productRoutes';

export function createApp(): express.Application {
  const app = express();

  app.use(express.json({ limit: '1mb' }));
  app.use(requestLogger);

  app.use(healthRoutes);
  app.use('/api/products', productRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

