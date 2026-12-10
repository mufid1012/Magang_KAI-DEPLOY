import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import prisma from '../config/database';
import { addLaporanFoto, getLaporanFoto } from './laporan.controller';

const db = prisma as any;
const originalTransaction = db.$transaction;
afterEach(() => { db.$transaction = originalTransaction; });

const PHOTO = 'data:image/jpeg;base64,AAAA';
const response = () => ({
  statusCode: 200, body: null as any,
  status(code: number) { this.statusCode = code; return this; },
  json(body: any) { this.body = body; return this; },
} as any);
const request = (body: any = {}, user = { id: 7, role: 'ppj' }) => ({
  params: { id: '12' },
  user,
  body: { foto: PHOTO, sumber: 'kamera', clientId: 'abcdefgh1234', ...body },
} as any);

function tx(options: { laporan?: any; existing?: any; maxUrutan?: number | null; forced?: boolean } = {}) {
  const writes: any = { locks: 0 };
  const client = {
    $queryRaw: async () => { writes.locks++; return []; },
    laporan: {
      findFirst: async (args: any) => {
        writes.scope = args.where;
        return options.laporan === undefined ? { id: 12, trackingId: 40, tracking: { status: 'started' } } : options.laporan;
      },
    },
    tracking: { findFirst: async () => (options.forced ? { id: 40 } : null) },
    laporanFoto: {
      findUnique: async (args: any) => { writes.lookup = args.where; return options.existing ?? null; },
      aggregate: async () => ({ _max: { urutan: options.maxUrutan === undefined ? null : options.maxUrutan } }),
      create: async (args: any) => { writes.created = args.data; return { id: 90, urutan: args.data.urutan }; },
    },
  };
  db.$transaction = async (fn: any) => fn(client);
  return writes;
}

test('photo upload assigns next urutan', async () => {
  const writes = tx({ maxUrutan: 3 });
  const res = response();
  await addLaporanFoto(request(), res);
  assert.equal(res.statusCode, 201);
  assert.deepEqual(res.body, { success: true, data: { id: 90, urutan: 4 } });
  assert.deepEqual(writes.created, { laporanId: 12, urutan: 4, foto: PHOTO, sumber: 'kamera', clientId: 'abcdefgh1234' });
  assert.deepEqual(writes.scope, { id: 12, tracking: { tugas: { assignedTo: 7 } } });
});

test('first extra photo gets urutan 2', async () => {
  const writes = tx({ maxUrutan: null });
  const res = response();
  await addLaporanFoto(request(), res);
  assert.equal(writes.created.urutan, 2);
});

test('photo upload is idempotent per clientId', async () => {
  const writes = tx({ existing: { id: 55, urutan: 3 } });
  const res = response();
  await addLaporanFoto(request(), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { success: true, data: { id: 55, urutan: 3 } });
  assert.equal(writes.created, undefined);
  assert.deepEqual(writes.lookup, { laporanId_clientId: { laporanId: 12, clientId: 'abcdefgh1234' } });
});

test('photo upload rejected after stop', async () => {
  tx({ laporan: { id: 12, trackingId: 40, tracking: { status: 'stopped' } } });
  const res = response();
  await addLaporanFoto(request(), res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, 'LAPORAN_CLOSED');
});

test('photo upload after force stop reports the force stop code', async () => {
  tx({ laporan: { id: 12, trackingId: 40, tracking: { status: 'stopped' } }, forced: true });
  const res = response();
  await addLaporanFoto(request(), res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, 'TRACKING_FORCE_STOPPED');
});

test('photo upload rejects bad clientId', async () => {
  db.$transaction = async () => assert.fail('must not open a transaction');
  for (const clientId of ['a b', 'short', 'x'.repeat(41), undefined, 12345678]) {
    const res = response();
    await addLaporanFoto(request({ clientId }), res);
    assert.equal(res.statusCode, 400);
  }
});

test('photo upload rejects missing, malformed or unknown-source photos before the database', async () => {
  db.$transaction = async () => assert.fail('must not open a transaction');
  for (const [body, status] of [[{ foto: '' }, 400], [{ foto: 'not-an-image' }, 400], [{ sumber: 'lain' }, 400]] as const) {
    const res = response();
    await addLaporanFoto(request(body), res);
    assert.equal(res.statusCode, status);
  }
  const res = response();
  await addLaporanFoto(request({ foto: 'data:image/jpeg;base64,' + 'A'.repeat(7_000_001) }), res);
  assert.equal(res.statusCode, 413);
});

test('photo upload by other PPJ is 404', async () => {
  tx({ laporan: null });
  const res = response();
  await addLaporanFoto(request(), res);
  assert.equal(res.statusCode, 404);
});

test('photo read is scoped to the owning PPJ', async () => {
  let where: any;
  const original = db.laporanFoto;
  db.laporanFoto = { findFirst: async (args: any) => { where = args.where; return { foto: PHOTO, sumber: 'galeri' }; } };
  try {
    const res = response();
    await getLaporanFoto({ params: { id: '12', fotoId: '90' }, user: { id: 7, role: 'ppj' } } as any, res);
    assert.deepEqual(res.body, { success: true, data: { foto: PHOTO, sumber: 'galeri' } });
    assert.deepEqual(where, { id: 90, laporanId: 12, laporan: { tracking: { tugas: { assignedTo: 7 } } } });
  } finally { db.laporanFoto = original; }
});
