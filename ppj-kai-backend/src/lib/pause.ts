import type { Prisma } from '@prisma/client';
import type { PauseInterval } from '../../../shared/pause';

type PauseDb = Pick<Prisma.TransactionClient, 'trackingPause'>;

/** Pauses of one session in ms, oldest first. Open pauses have resumedAt null. */
export async function loadPauses(db: PauseDb, trackingId: number): Promise<PauseInterval[]> {
  const rows = await db.trackingPause.findMany({
    where: { trackingId },
    orderBy: { pausedAt: 'asc' },
    select: { pausedAt: true, resumedAt: true },
  });
  return rows.map(row => ({ pausedAt: row.pausedAt.getTime(), resumedAt: row.resumedAt?.getTime() ?? null }));
}

/** Ends the open pause (stop, force stop) at `at`, never before it began. Call under lockTracking. */
export async function closeOpenPause(tx: PauseDb, trackingId: number, at: Date): Promise<void> {
  const open = await tx.trackingPause.findFirst({ where: { trackingId, resumedAt: null }, select: { id: true, pausedAt: true } });
  if (!open) return;
  await tx.trackingPause.update({ where: { id: open.id }, data: { resumedAt: at > open.pausedAt ? at : open.pausedAt } });
}
