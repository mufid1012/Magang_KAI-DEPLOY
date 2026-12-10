import { validatePositiveParam } from '../middleware/params';
import { Router } from 'express';
import { getTelemetryDetail, startTracking, updateTracking, stopTracking, getActiveTracking, createNearbyWarning, getNearbyWarnings } from '../controllers/tracking.controller';
import { pauseTracking, resumeTracking } from '../controllers/pause.controller';
import { getCurrentTrainAlerts } from '../controllers/trainSchedule.controller';
import { requireAuth, requireRole } from '../middleware/auth.middleware';

const router = Router();
router.param('id', validatePositiveParam);
router.param('tugasId', validatePositiveParam);

router.use(requireAuth);

router.get('/train-alerts', requireRole('ppj'), getCurrentTrainAlerts);
router.post('/warnings', requireRole('ppj'), createNearbyWarning);
router.get('/warnings/nearby', requireRole('ppj'), getNearbyWarnings);
router.get('/:id/telemetry', requireRole('ppj', 'admin', 'kupt', 'qc'), getTelemetryDetail);
router.get('/active/:tugasId', requireRole('ppj'), getActiveTracking);
router.post('/start/:tugasId', requireRole('ppj'), startTracking);
router.post('/update/:id', requireRole('ppj'), updateTracking);
router.post('/stop/:id', requireRole('ppj'), stopTracking);
router.post('/pause/:id', requireRole('ppj'), pauseTracking);
router.post('/resume/:id', requireRole('ppj'), resumeTracking);

export default router;
