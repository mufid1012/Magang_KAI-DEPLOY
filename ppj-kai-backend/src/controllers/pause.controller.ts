import { Request, Response } from 'express';
import prisma from '../config/database';
import { audit } from '../lib/audit';
import { lockTracking, TelemetryError } from '../lib/telemetry';
import { PAUSE_REASONS } from '../../../shared/display';

const MAX_NOTE = 500;

/** Position is informational: an invalid or half pair is dropped instead of blocking the phone's queue. */
function position(body: any): { lat: number; lng: number } | null {
  const lat = body?.lat, lng = body?.lng;
  if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
}

/** A phone stamp (late-sent pause/resume) clamped to [min, now]; missing or invalid means now. */
function clampStamp(value: unknown, min: Date, now: Date): Date {
  const ms = typeof value === 'number' && Number.isFinite(value) ? value : now.getTime();
  return new Date(Math.min(Math.max(ms, min.getTime()), now.getTime()));
}

const view = (pause: { id: number; pausedAt: Date; resumedAt: Date | null; reason: string }) =>
  ({ id: pause.id, pausedAt: pause.pausedAt, resumedAt: pause.resumedAt, reason: pause.reason });

function fail(res: Response, error: unknown, label: string) {
  if (error instanceof TelemetryError) return res.status(error.status).json({ success: false, message: error.message, code: error.code });
  console.error(label, error);
  return res.status(500).json({ success: false, message: 'Internal server error' });
}

/** PPJ pauses their own session (bad weather, unsafe). No approval; idempotent while a pause is open. */
export const pauseTracking = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const userId = (req as any).user.id as number;
    const body = req.body ?? {};
    if (!(PAUSE_REASONS as readonly unknown[]).includes(body.reason)) {
      return res.status(400).json({ success: false, message: 'Alasan jeda tidak valid' });
    }
    if (body.note !== undefined && body.note !== null && typeof body.note !== 'string') {
      return res.status(400).json({ success: false, message: 'Catatan jeda tidak valid' });
    }
    const note = typeof body.note === 'string' ? body.note.trim() : '';
    if (note.length > MAX_NOTE) {
      return res.status(400).json({ success: false, message: `Catatan jeda maksimal ${MAX_NOTE} karakter` });
    }
    const at = position(body);

    const data = await prisma.$transaction(async tx => {
      const tracking = await lockTracking(tx, id, userId);
      const open = await tx.trackingPause.findFirst({ where: { trackingId: id, resumedAt: null } });
      if (open) return view(open);
      const last = await tx.trackingPause.findFirst({ where: { trackingId: id }, orderBy: { pausedAt: 'desc' } });
      const now = new Date();
      const floors = [tracking.startTime, last?.resumedAt].filter((d): d is Date => d instanceof Date);
      const min = floors.reduce((a, b) => (b > a ? b : a), new Date(0));
      const created = await tx.trackingPause.create({
        data: { trackingId: id, pausedAt: clampStamp(body.pausedAt, min, now), reason: body.reason, note: note || null, pauseLat: at?.lat ?? null, pauseLng: at?.lng ?? null },
      });
      await audit(tx, userId, 'tracking.pause', 'tracking', id, { reason: body.reason });
      return view(created);
    });
    return res.json({ success: true, data });
  } catch (error) {
    return fail(res, error, 'Pause tracking error:');
  }
};

/** Closes the open pause; without one this is a no-op so a replayed resume is harmless. */
export const resumeTracking = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const userId = (req as any).user.id as number;
    const body = req.body ?? {};
    const at = position(body);
    const data = await prisma.$transaction(async tx => {
      await lockTracking(tx, id, userId);
      const open = await tx.trackingPause.findFirst({ where: { trackingId: id, resumedAt: null } });
      if (!open) return null;
      const updated = await tx.trackingPause.update({
        where: { id: open.id },
        data: { resumedAt: clampStamp(body.resumedAt, open.pausedAt, new Date()), resumeLat: at?.lat ?? null, resumeLng: at?.lng ?? null },
      });
      await audit(tx, userId, 'tracking.resume', 'tracking', id, { reason: open.reason });
      return view(updated);
    });
    return res.json({ success: true, data });
  } catch (error) {
    return fail(res, error, 'Resume tracking error:');
  }
};
