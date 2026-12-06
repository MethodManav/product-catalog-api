import { Router } from 'express';
import { getHealth, getMetrics, resetMetrics } from '../controllers/healthController';

const router = Router();

router.get('/health', getHealth);
router.get('/api/metrics', getMetrics);
router.post('/api/metrics/reset', resetMetrics);

export default router;

