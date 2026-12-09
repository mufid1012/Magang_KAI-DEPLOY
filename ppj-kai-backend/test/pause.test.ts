import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import bcrypt from 'bcryptjs';

// Explicit opt-in: this suite never accepts the application/production database URL.
const url = process.env.AUDIT_DATABASE_URL;
if (!url || new URL(url).hostname !== '127.0.0.1' || !new URL(url).pathname.startsWith('/ppj_audit')) {
  throw new Error('AUDIT_DATABASE_URL must point to an isolated local ppj_audit* database');
}
process.env.DATABASE_URL = url;
process.env.JWT_SECRET = 'audit-integration-secret-with-more-than-32-characters';
process.env.TRACKING_BYPASS_ENABLED = 'true';
const { createApp }: typeof import('../src/app') = require('../src/app');
const prisma: typeof import('../src/config/database').default = require('../src/config/database').default;
const { KENDALA_PPJ_KEY }: typeof import('../../shared/display') = require('../../shared/display');

const MIN = 60_000;

test('real MySQL: pause without approval, idempotent, clamped, closed by stop and excluded from durasi', async () => {
  const server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('No port');
  const base = `http://127.0.0.1:${address.port}/api`;
  const suffix = Date.now().toString();
  const password = await bcrypt.hash('test-password', 10);
  const admin = await prisma.user.create({ data: { nipp: 'JA' + suffix, nama: 'Jeda Admin', password, role: 'admin' } });
  const ppj = await prisma.user.create({ data: { nipp: 'JP' + suffix, nama: 'Jeda PPJ', password, role: 'ppj', managerId: admin.id } });
  const tokens = new Map<number, string>();
  const request = (path: string, method = 'GET', body?: unknown, user = ppj.id) => fetch(base + path, {
    method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Authorization: 'Bearer ' + tokens.get(user) }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = async (response: Response, status: number) => { const data = await response.json(); assert.equal(response.status, status, JSON.stringify(data)); return data; };
  let tugasId = 0;
  try {
    for (const user of [admin, ppj]) tokens.set(user.id, (await json(await request('/auth/login', 'POST', { nipp: user.nipp, password: 'test-password' }, 0), 200)).token);

    const today = new Date(new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10) + 'T00:00:00Z');
    const tugas = await prisma.tugasPpj.create({ data: {
      jalur: 'Jeda ' + suffix, tanggal: today, assignedTo: ppj.id, status: 'in_progress',
      startPointName: 'Sta. Lempuyangan', endPointName: 'Sta. Maguwo', startPointLat: -7.789, startPointLong: 110.375, endPointLat: -7.784, endPointLong: 110.437,
    } });
    tugasId = tugas.id;
    const start = new Date(Date.now() - 180 * MIN);
    const tracking = await prisma.tracking.create({ data: { tugasId, startTime: start, status: 'started', startLat: -7.789, startLong: 110.375 } });

    // S4: a pause sent late from a phone whose clock is before the session start is accepted and clamped.
    const first = (await json(await request(`/tracking/pause/${tracking.id}`, 'POST', { reason: 'Hujan deras', note: 'deras', lat: -7.788, lng: 110.38, pausedAt: start.getTime() - 10 * MIN }), 200)).data;
    assert.equal(first.reason, 'Hujan deras');
    assert.equal(first.resumedAt, null);
    assert.equal(new Date(first.pausedAt).getTime(), start.getTime());
    // Pressed twice / replayed: still one open pause.
    const again = (await json(await request(`/tracking/pause/${tracking.id}`, 'POST', { reason: 'Petir' }), 200)).data;
    assert.equal(again.id, first.id);
    assert.equal(await prisma.trackingPause.count({ where: { trackingId: tracking.id } }), 1);
    await json(await request(`/tracking/pause/${tracking.id}`, 'POST', { reason: 'Ngantuk' }), 400);

    const live = (await json(await request('/admin/live-positions', 'GET', undefined, admin.id), 200)).data.find((item: { tugasId: number }) => item.tugasId === tugasId);
    assert.equal(live.pause.reason, 'Hujan deras');
    assert.equal(new Date(live.pause.since).getTime(), start.getTime());
    const active = await json(await request(`/tracking/active/${tugasId}`), 200);
    assert.deepEqual(active.pauses, [{ pausedAt: start.toISOString(), resumedAt: null, reason: 'Hujan deras' }]);

    // Emergency/obstacle reports stay allowed during a pause.
    await json(await request('/laporan', 'POST', { trackingId: tracking.id, jenisTemuan: KENDALA_PPJ_KEY, deskripsi: 'pohon tumbang saat jeda', lat: -7.788, lng: 110.38 }), 200);

    // Resume with the phone's own stamp.
    const resumedAt = start.getTime() + 30 * MIN;
    const resumed = (await json(await request(`/tracking/resume/${tracking.id}`, 'POST', { resumedAt, lat: -7.787, lng: 110.39 }), 200)).data;
    assert.equal(new Date(resumed.resumedAt).getTime(), resumedAt);
    assert.equal((await json(await request(`/tracking/resume/${tracking.id}`, 'POST', {}), 200)).data, null);

    // Second pause still open when the PPJ stops: stop closes it and its time is not counted.
    await json(await request(`/tracking/pause/${tracking.id}`, 'POST', { reason: 'Petir', pausedAt: start.getTime() + 150 * MIN }), 200);
    const route = [[-7.789, 110.375], [-7.788, 110.38], [-7.786, 110.42], [-7.784, 110.437]];
    await json(await request(`/tracking/stop/${tracking.id}`, 'POST', { lat: -7.784, lng: 110.437, bypassMode: true, routePath: route, routeBreaks: [2, 2, 9] }), 200);

    const stopped = await prisma.tracking.findUniqueOrThrow({ where: { id: tracking.id }, include: { pauses: { orderBy: { pausedAt: 'asc' } } } });
    assert.equal(stopped.status, 'stopped');
    assert.deepEqual(stopped.routeBreaks, [2]);
    assert.deepEqual(JSON.parse(stopped.routePath!), route);
    assert.equal(stopped.pauses.length, 2);
    assert.ok(stopped.pauses.every(p => p.resumedAt !== null));
    assert.equal(stopped.pauses[1]!.resumedAt!.getTime(), stopped.endTime!.getTime());
    // 180 min session - 30 min first pause - ~30 min open pause = ~120 min.
    assert.ok(Math.abs(stopped.durasi! - 120 * 60) <= 10, `durasi ${stopped.durasi}`);
    assert.deepEqual((await prisma.adminAuditLog.findMany({ where: { targetType: 'tracking', targetId: tracking.id, action: { in: ['tracking.pause', 'tracking.resume'] } }, orderBy: { id: 'asc' } })).map(a => a.action),
      ['tracking.pause', 'tracking.resume', 'tracking.pause']);

    // After the session ends, pausing is no longer possible.
    await json(await request(`/tracking/pause/${tracking.id}`, 'POST', { reason: 'Petir' }), 409);
  } finally {
    if (tugasId) {
      await prisma.laporan.deleteMany({ where: { tracking: { tugasId } } });
      await prisma.tracking.deleteMany({ where: { tugasId } });
      await prisma.tugasPpj.deleteMany({ where: { id: tugasId } });
    }
    await prisma.user.deleteMany({ where: { id: { in: [ppj.id, admin.id] } } });
    server.close();
    await prisma.$disconnect();
  }
});
