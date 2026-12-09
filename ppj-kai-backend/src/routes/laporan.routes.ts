import { Router } from 'express';
import { addLaporanFoto, createLaporan, getLaporan, getLaporanFoto } from '../controllers/laporan.controller';
import { requireAuth, requireRole } from '../middleware/auth.middleware';
import { uploadLimiter } from '../middleware/rateLimiter';

const router = Router();

router.use(requireAuth);

router.post('/', requireRole('ppj'), createLaporan);
router.post('/:id/foto', requireRole('ppj'), uploadLimiter, addLaporanFoto);
router.get('/:id/foto/:fotoId', requireRole('ppj'), getLaporanFoto);
router.get('/', requireRole('ppj', 'admin', 'kupt', 'qc'), getLaporan);

export default router;
