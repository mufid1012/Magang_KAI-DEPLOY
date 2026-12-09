import { taskScope } from '../lib/accessScope';
import { Request, Response } from 'express';
import prisma from '../config/database';
import { checkPhoto, parsePhotoSource, PHOTO_FORMAT_MESSAGE } from '../lib/photo';
import { KENDALA_PPJ_KEY } from '../../../shared/display';
import { forceStoppedError, TelemetryError } from '../lib/telemetry';

export const LAPORAN_CLOSED_CODE = 'LAPORAN_CLOSED';
const PHOTO_CLIENT_ID = /^[A-Za-z0-9_-]{8,40}$/;

export const createLaporan = async (req: Request, res: Response) => {
  try {
    const { trackingId, jenisTemuan, deskripsi, lat, lng, fotoUrl } = req.body;
    const userId = (req as any).user.id as number;
    const parsedTrackingId = Number(trackingId);
    const latitude = Number(lat);
    const longitude = Number(lng);

    if (!Number.isSafeInteger(parsedTrackingId) || parsedTrackingId <= 0) {
      return res.status(400).json({ success: false, message: 'ID tracking tidak valid' });
    }
    if (typeof jenisTemuan !== 'string' || !jenisTemuan.trim() || jenisTemuan.trim().length > 50) {
      return res.status(400).json({ success: false, message: 'Jenis temuan tidak valid' });
    }
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
      return res.status(400).json({ success: false, message: 'Posisi GPS tidak valid' });
    }
    if (deskripsi !== undefined && (typeof deskripsi !== 'string' || deskripsi.length > 5000)) {
      return res.status(400).json({ success: false, message: 'Deskripsi terlalu panjang' });
    }
    const photo = checkPhoto(fotoUrl);
    if (!photo.ok) {
      return res.status(photo.status).json({ success: false, message: photo.status === 413 ? 'Foto terlalu besar' : PHOTO_FORMAT_MESSAGE });
    }

    const tracking = await prisma.tracking.findFirst({
      where: {
        id: parsedTrackingId,
        status: 'started',
        tugas: { assignedTo: userId, status: 'in_progress' },
      },
      select: { id: true },
    });
    if (!tracking) {
      return res.status(404).json({ success: false, message: 'Tracking aktif tidak ditemukan' });
    }

    // Kendala PPJ is a fixed report type, so admins cannot disable or delete it as a category.
    if (jenisTemuan.trim() !== KENDALA_PPJ_KEY) {
      const category = await prisma.kategoriTemuan.findUnique({ where: { key: jenisTemuan.trim() }, select: { isActive: true } });
      if (!category?.isActive) return res.status(400).json({ success: false, message: 'Kategori temuan tidak tersedia' });
    }

    const laporan = await prisma.laporan.create({
      data: {
        trackingId: tracking.id,
        jenisTemuan: jenisTemuan.trim(),
        deskripsi: deskripsi || '',
        foto: photo.value ?? '',
        fotoSumber: photo.value ? parsePhotoSource(req.body.fotoSumber) : null,
        latitude,
        longitude,
      }
    });

    return res.json({ success: true, data: laporan });
  } catch (error) {
    console.error('Create laporan error:', error);
    return res.status(500).json({ success: false, message: 'Internal server error' });
  }
};

export const getLaporan = async (req: Request, res: Response) => {
  try {
    const user = (req as any).user as { id: number; role: string };
    const scope = await taskScope(user.id, user.role);
    if (!scope) return res.status(403).json({ success: false, message: 'Access denied' });
    const where = { tracking: { tugas: scope } };

    // Legacy endpoint: keep its shape but not the payload. Report photos come from
    // /admin/emergency/:id/foto, and tracking photos/route from the task detail.
    const laporan = await prisma.laporan.findMany({
      where,
      take: 1000, // shortcut: newest 1000 only, add paging if an old client needs more
      select: {
        id: true, trackingId: true, jenisTemuan: true, deskripsi: true, latitude: true, longitude: true, createdAt: true,
        tracking: {
          select: {
            id: true, tugasId: true, startTime: true, endTime: true, durasi: true, status: true,
            approvalStatus: true, safetyStatus: true, approvedAt: true,
            tugas: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return res.json({ success: true, data: laporan });
  } catch (error) {
    console.error('Get laporan error:', error);
    return res.status(500).json({ success: false, message: 'Internal server error' });
  }
};

/** One extra report photo per request; the first photo travels with POST /laporan. */
export const addLaporanFoto = async (req: Request, res: Response) => {
  try {
    const userId = (req as any).user.id as number;
    const laporanId = Number(req.params.id);
    const { clientId } = req.body ?? {};
    if (!Number.isSafeInteger(laporanId) || laporanId <= 0) {
      return res.status(400).json({ success: false, message: 'ID laporan tidak valid' });
    }
    if (typeof clientId !== 'string' || !PHOTO_CLIENT_ID.test(clientId)) {
      return res.status(400).json({ success: false, message: 'clientId foto tidak valid' });
    }
    const sumber = parsePhotoSource(req.body.sumber);
    if (!sumber) return res.status(400).json({ success: false, message: 'Sumber foto tidak valid' });
    const photo = checkPhoto(req.body.foto);
    if (!photo.ok) {
      return res.status(photo.status).json({ success: false, message: photo.status === 413 ? 'Foto terlalu besar' : PHOTO_FORMAT_MESSAGE });
    }
    if (!photo.value) return res.status(400).json({ success: false, message: PHOTO_FORMAT_MESSAGE });
    const foto = photo.value;

    const result = await prisma.$transaction(async tx => {
      const owned = await tx.laporan.findFirst({
        where: { id: laporanId, tracking: { tugas: { assignedTo: userId } } },
        select: { id: true, trackingId: true },
      });
      if (!owned) return null;
      // Same order as the stop/telemetry writers: tracking row first, then state is read under the lock.
      await tx.$queryRaw`SELECT id FROM tracking WHERE id = ${owned.trackingId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM laporan WHERE id = ${laporanId} FOR UPDATE`;
      const locked = await tx.laporan.findFirst({
        where: { id: laporanId, tracking: { tugas: { assignedTo: userId } } },
        select: { id: true, tracking: { select: { status: true } } },
      });
      if (!locked) return null;

      const existing = await tx.laporanFoto.findUnique({ where: { laporanId_clientId: { laporanId, clientId } }, select: { id: true, urutan: true } });
      if (existing) return { created: false, row: existing };

      if (locked.tracking.status !== 'started') {
        throw (await forceStoppedError(tx, owned.trackingId, userId))
          ?? new TelemetryError(409, 'Inspeksi sudah selesai, foto laporan tidak dapat ditambah.', LAPORAN_CLOSED_CODE);
      }
      const { _max } = await tx.laporanFoto.aggregate({ where: { laporanId }, _max: { urutan: true } });
      const row = await tx.laporanFoto.create({
        data: { laporanId, urutan: (_max.urutan ?? 1) + 1, foto, sumber, clientId },
        select: { id: true, urutan: true },
      });
      return { created: true, row };
    });
    if (!result) return res.status(404).json({ success: false, message: 'Laporan tidak ditemukan' });
    return res.status(result.created ? 201 : 200).json({ success: true, data: { id: result.row.id, urutan: result.row.urutan } });
  } catch (error) {
    if (error instanceof TelemetryError) return res.status(error.status).json({ success: false, message: error.message, code: error.code });
    console.error('Add laporan foto error:', error);
    return res.status(500).json({ success: false, message: 'Internal server error' });
  }
};

/** The owning PPJ reads one extra photo; the list (id, urutan, sumber) comes with the task detail. */
export const getLaporanFoto = async (req: Request, res: Response) => {
  try {
    const userId = (req as any).user.id as number;
    const laporanId = Number(req.params.id);
    const fotoId = Number(req.params.fotoId);
    if (!Number.isSafeInteger(laporanId) || laporanId <= 0 || !Number.isSafeInteger(fotoId) || fotoId <= 0) {
      return res.status(400).json({ success: false, message: 'ID foto tidak valid' });
    }
    const row = await prisma.laporanFoto.findFirst({
      where: { id: fotoId, laporanId, laporan: { tracking: { tugas: { assignedTo: userId } } } },
      select: { foto: true, sumber: true },
    });
    if (!row) return res.status(404).json({ success: false, message: 'Foto tidak ditemukan' });
    return res.json({ success: true, data: { foto: row.foto, sumber: row.sumber } });
  } catch (error) {
    console.error('Get laporan foto error:', error);
    return res.status(500).json({ success: false, message: 'Internal server error' });
  }
};
