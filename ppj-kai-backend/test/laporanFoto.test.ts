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
const { createApp }: typeof import('../src/app') = require('../src/app');
const prisma: typeof import('../src/config/database').default = require('../src/config/database').default;
const { KENDALA_PPJ_KEY }: typeof import('../../shared/display') = require('../../shared/display');

const PHOTO = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';

test('real MySQL: laporan with 12 photos uploaded one by one, idempotent, closed after stop', async () => {
  const server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('No port');
  const base = `http://127.0.0.1:${address.port}/api`;
  const suffix = Date.now().toString();
  const password = await bcrypt.hash('test-password', 10);
  const admin = await prisma.user.create({ data: { nipp: 'FA' + suffix, nama: 'Foto Admin', password, role: 'admin' } });
  const ppj = await prisma.user.create({ data: { nipp: 'FP' + suffix, nama: 'Foto PPJ', password, role: 'ppj', managerId: admin.id } });
  const otherPpj = await prisma.user.create({ data: { nipp: 'FO' + suffix, nama: 'Foto PPJ lain', password, role: 'ppj', managerId: admin.id } });
  const tokens = new Map<number, string>();
  const request = (path: string, method = 'GET', body?: unknown, user = ppj.id) => fetch(base + path, {
    method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Authorization: 'Bearer ' + tokens.get(user) }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = async (response: Response, status: number) => { const data = await response.json(); assert.equal(response.status, status, JSON.stringify(data)); return data; };
  let tugasId = 0;
  try {
    for (const user of [admin, ppj, otherPpj]) tokens.set(user.id, (await json(await request('/auth/login', 'POST', { nipp: user.nipp, password: 'test-password' }, 0), 200)).token);

    const today = new Date(new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10) + 'T00:00:00Z');
    const tugas = await prisma.tugasPpj.create({ data: {
      jalur: 'Foto ' + suffix, tanggal: today, assignedTo: ppj.id, status: 'in_progress',
      startPointName: 'Sta. Jenar', endPointName: 'Sta. Wojo', startPointLat: -7.802037, startPointLong: 110.000797, endPointLat: -7.862278, endPointLong: 110.041092,
    } });
    tugasId = tugas.id;
    const tracking = await prisma.tracking.create({ data: { tugasId, startTime: new Date(), status: 'started' } });

    const laporan = (await json(await request('/laporan', 'POST', { trackingId: tracking.id, jenisTemuan: KENDALA_PPJ_KEY, deskripsi: 'banyak foto', lat: -7.8, lng: 110.0, fotoUrl: PHOTO, fotoSumber: 'kamera' }), 200)).data;
    const ids: number[] = [];
    for (let i = 2; i <= 12; i++) {
      const created = (await json(await request(`/laporan/${laporan.id}/foto`, 'POST', { foto: PHOTO, sumber: i % 2 ? 'galeri' : 'kamera', clientId: 'client-' + String(i).padStart(4, '0') }), 201)).data;
      assert.equal(created.urutan, i);
      ids.push(created.id);
    }
    // Retry of an already stored photo: same row, no new row.
    const retry = (await json(await request(`/laporan/${laporan.id}/foto`, 'POST', { foto: PHOTO, sumber: 'galeri', clientId: 'client-0005' }), 200)).data;
    assert.deepEqual(retry, { id: ids[3], urutan: 5 });
    assert.equal(await prisma.laporanFoto.count({ where: { laporanId: laporan.id } }), 11);

    await json(await request(`/laporan/${laporan.id}/foto`, 'POST', { foto: PHOTO, sumber: 'kamera', clientId: 'client-9999' }, otherPpj.id), 404);

    const detail = (await json(await request(`/admin/emergency/${laporan.id}/foto`, 'GET', undefined, admin.id), 200)).data;
    assert.equal(detail.foto, PHOTO);
    assert.equal(detail.fotoSumber, 'kamera');
    assert.deepEqual(detail.fotoLain.map((f: { urutan: number }) => f.urutan), [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    assert.ok(detail.fotoLain.every((f: Record<string, unknown>) => !('foto' in f)));
    const one = (await json(await request(`/admin/emergency/${laporan.id}/foto/${ids[0]}`, 'GET', undefined, admin.id), 200)).data;
    assert.deepEqual(one, { foto: PHOTO, sumber: 'kamera' });
    const own = (await json(await request(`/laporan/${laporan.id}/foto/${ids[0]}`), 200)).data;
    assert.equal(own.foto, PHOTO);
    await json(await request(`/laporan/${laporan.id}/foto/${ids[0]}`, 'GET', undefined, otherPpj.id), 404);
    const list = (await json(await request('/admin/emergency', 'GET', undefined, admin.id), 200)).data.find((l: { id: number }) => l.id === laporan.id);
    assert.equal(list._count.fotoLain, 11);
    assert.equal(list.fotoSumber, 'kamera');
    const adminTask = (await json(await request(`/admin/tugas/${tugasId}`, 'GET', undefined, admin.id), 200)).data;
    assert.equal(adminTask.tracking[0].laporan[0].fotoLain.length, 11);

    // After the inspection ends no more photos may be added.
    await prisma.tracking.update({ where: { id: tracking.id }, data: { status: 'stopped', endTime: new Date() } });
    const closed = await json(await request(`/laporan/${laporan.id}/foto`, 'POST', { foto: PHOTO, sumber: 'kamera', clientId: 'client-late1' }), 409);
    assert.equal(closed.code, 'LAPORAN_CLOSED');
    assert.equal(await prisma.laporanFoto.count({ where: { laporanId: laporan.id } }), 11);

    // A force-stopped session reports its own code so the phone stops retrying.
    await prisma.tracking.update({ where: { id: tracking.id }, data: { forcedStopAt: new Date(), forcedStopBy: admin.id, forcedStopReason: 'uji henti paksa' } });
    const forced = await json(await request(`/laporan/${laporan.id}/foto`, 'POST', { foto: PHOTO, sumber: 'kamera', clientId: 'client-late2' }), 409);
    assert.equal(forced.code, 'TRACKING_FORCE_STOPPED');
  } finally {
    if (tugasId) {
      await prisma.laporan.deleteMany({ where: { tracking: { tugasId } } });
      await prisma.tracking.deleteMany({ where: { tugasId } });
      await prisma.tugasPpj.deleteMany({ where: { id: tugasId } });
    }
    await prisma.user.deleteMany({ where: { id: { in: [ppj.id, otherPpj.id, admin.id] } } });
    server.close();
    await prisma.$disconnect();
  }
});
