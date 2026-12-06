import { Request, Response } from 'express';
import { isDatabaseConnected } from '../config/db';
import { isRedisConnected } from '../config/redis';
import { metricsService } from '../services/metricsService';
import { sendSuccess } from '../utils/apiResponse';

export function getHealth(_req: Request, res: Response): void {
  const mongoConnected = isDatabaseConnected();
  const redisConnected = isRedisConnected();

  const statusCode = mongoConnected ? 200 : 503;
  const status = !mongoConnected ? 'unhealthy' : redisConnected ? 'healthy' : 'degraded';

  res.status(statusCode).json({
    success: mongoConnected,
    data: {
      status,
      mongodb: mongoConnected ? 'connected' : 'disconnected',
      redis: redisConnected ? 'connected' : 'disconnected',
      uptimeSeconds: Number(process.uptime().toFixed(2)),
    },
  });
}

export function getMetrics(_req: Request, res: Response): void {
  const snapshot = metricsService.getSnapshot(isRedisConnected(), isDatabaseConnected());
  sendSuccess(res, 200, snapshot);
}

export function resetMetrics(_req: Request, res: Response): void {
  metricsService.reset();
  const snapshot = metricsService.getSnapshot(isRedisConnected(), isDatabaseConnected());
  sendSuccess(res, 200, snapshot);
}
