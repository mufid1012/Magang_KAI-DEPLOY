import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import prisma from '../config/database';
import { FORCE_STOPPED_CODE, serverRoute } from '../lib/telemetry';
import { pauseTracking, resumeTracking } from './pause.controller';
import { createNearbyWarning, getActiveTracking, stopTracking } from './tracking.controller';

process.env.TRACKING_BYPASS_ENABLED = 'true';
const db = prisma as any;
const restores: (() => void)[] = [];
function stub(target: any, method: string, implementation: any) {
  const original = target[method];
  target[method] = implementation;
  restores.push(() => { target[method] = original; });
}
afterEach(() => { restores.splice(0).reverse().forEach(restore => restore()); });

const response = () => ({
  statusCode: 200, body: null as any,
  status(code: number) { this.statusCode = code; return this; },
  json(body: any) { this.body = body; return this; },
} as any);
const at = (iso: string) => new Date(`2026-11-15T${iso}:00.000Z`);
const START = at('01:00');
const request = (body: any) => ({ params: { id: '40' }, user: { id: 7, role: 'ppj' }, body } as any);

function pauseClient(options: { open?: any; last?: any; forced?: boolean } = {}) {
  const writes = { created: [] as any[], updated: [] as any[], audits: [] as any[] };
  const client = {
    $queryRaw: async () => [],
    tracking: {
      findFirst: async (args: any) => {
        if (args.where.forcedStopAt) return options.forced ? { id: 40 } : null;
        return options.forced ? null : { id: 40, startTime: START, telemetryState: null, telemetryTest: false, positionCapturedAt: null, telemetryLoss: 0 };
      },
    },
    trackingPause: {
      findFirst: async (args: any) => (args.where.resumedAt === null ? options.open ?? null : options.last ?? null),
      create: async (args: any) => { writes.created.push(args.data); return { id: 3, resumedAt: null, ...args.data }; },
      update: async (args: any) => { writes.updated.push(args); return { ...options.open, ...args.data }; },
    },
    adminAuditLog: { create: async (args: any) => { writes.audits.push(args.data); } },
  };
  stub(db, '$transaction', async (fn: any) => fn(client));
  return writes;
}

test('pause is idempotent: an open pause is returned without creating another', async () => {
  const open = { id: 2, trackingId: 40, pausedAt: at('01:30'), resumedAt: null, reason: 'Petir' };
  const writes = pauseClient({ open });
  const res = response();
  await pauseTracking(request({ reason: 'Hujan deras' }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.id, 2);
  assert.equal(res.body.data.reason, 'Petir');
  assert.equal(writes.created.length, 0);
  assert.equal(writes.audits.length, 0);
});

test('pause stores reason, note, position and audits it', async () => {
  const writes = pauseClient();
  const res = response();
  await pauseTracking(request({ reason: 'Hujan deras', note: '  deras sekali ', lat: -7.8, lng: 110.4 }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(Object.keys(res.body.data).sort(), ['id', 'pausedAt', 'reason', 'resumedAt']);
  assert.equal(res.body.data.resumedAt, null);
  const data = writes.created[0];
  assert.equal(data.trackingId, 40);
  assert.equal(data.reason, 'Hujan deras');
  assert.equal(data.note, 'deras sekali');
  assert.deepEqual([data.pauseLat, data.pauseLng], [-7.8, 110.4]);
  assert.deepEqual(writes.audits[0], { actorId: 7, action: 'tracking.pause', targetType: 'tracking', targetId: 40, detail: { reason: 'Hujan deras' } });
});

test('pausedAt is clamped to [max(startTime, last resumedAt), now]', async () => {
  let writes = pauseClient();
  const before = Date.now();
  await pauseTracking(request({ reason: 'Petir', pausedAt: Date.now() + 3_600_000 }), response());
  const future = writes.created[0].pausedAt.getTime();
  assert.ok(future >= before && future <= Date.now(), 'future stamp is stored as now');

  writes = pauseClient();
  await pauseTracking(request({ reason: 'Petir', pausedAt: START.getTime() - 600_000 }), response());
  assert.equal(writes.created[0].pausedAt.toISOString(), START.toISOString());

  writes = pauseClient({ last: { id: 1, pausedAt: at('01:10'), resumedAt: at('01:20'), reason: 'Petir' } });
  await pauseTracking(request({ reason: 'Petir', pausedAt: at('01:15').getTime() }), response());
  assert.equal(writes.created[0].pausedAt.toISOString(), at('01:20').toISOString());

  writes = pauseClient();
  await pauseTracking(request({ reason: 'Petir', pausedAt: at('01:45').getTime() }), response());
  assert.equal(writes.created[0].pausedAt.toISOString(), at('01:45').toISOString());
});

test('pause rejects an unknown reason or an over-long note before opening a transaction', async () => {
  stub(db, '$transaction', async () => assert.fail('must not open a transaction'));
  for (const body of [{ reason: 'Ngantuk' }, {}, { reason: 'Petir', note: 'x'.repeat(501) }, { reason: 'Petir', note: 5 }]) {
    const res = response();
    await pauseTracking(request(body), res);
    assert.equal(res.statusCode, 400, JSON.stringify(body).slice(0, 40));
  }
});

test('resume without an open pause is a no-op', async () => {
  const writes = pauseClient();
  const res = response();
  await resumeTracking(request({}), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data, null);
  assert.equal(writes.updated.length, 0);
  assert.equal(writes.audits.length, 0);
});

test('resume closes the open pause with the phone stamp clamped to [pausedAt, now]', async () => {
  const open = { id: 2, trackingId: 40, pausedAt: at('01:30'), resumedAt: null, reason: 'Petir' };
  let writes = pauseClient({ open });
  const res = response();
  await resumeTracking(request({ resumedAt: at('02:00').getTime(), lat: -7.81, lng: 110.41 }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(writes.updated[0].where, { id: 2 });
  assert.equal(writes.updated[0].data.resumedAt.toISOString(), at('02:00').toISOString());
  assert.deepEqual([writes.updated[0].data.resumeLat, writes.updated[0].data.resumeLng], [-7.81, 110.41]);
  assert.deepEqual(writes.audits[0], { actorId: 7, action: 'tracking.resume', targetType: 'tracking', targetId: 40, detail: { reason: 'Petir' } });

  writes = pauseClient({ open });
  await resumeTracking(request({ resumedAt: at('01:00').getTime() }), response());
  assert.equal(writes.updated[0].data.resumedAt.toISOString(), at('01:30').toISOString());
});

test('pause and resume after a force stop are 409 TRACKING_FORCE_STOPPED', async () => {
  for (const handler of [pauseTracking, resumeTracking]) {
    pauseClient({ forced: true });
    const res = response();
    await handler(request({ reason: 'Petir' }), res);
    assert.equal(res.statusCode, 409);
    assert.equal(res.body.code, FORCE_STOPPED_CODE);
  }
});

function stopClient(pauses: { pausedAt: Date; resumedAt: Date | null }[]) {
  const writes = { tracking: null as any, closed: [] as any[] };
  stub(db.tracking, 'findFirst', async () => ({ id: 40, tugasId: 5, startTime: START, tugas: { endPointLat: -7.81, endPointLong: 110.01 } }));
  stub(db, '$transaction', async (fn: any) => fn({
    $queryRaw: async () => [],
    tracking: {
      findFirst: async () => ({ id: 40, startTime: START, telemetryState: null, telemetryTest: true, positionCapturedAt: null, telemetryLoss: 0 }),
      updateMany: async (args: any) => { writes.tracking = args; return { count: 1 }; },
    },
    trackingSample: { findMany: async () => [] },
    trackingPause: {
      findMany: async () => pauses.map((p, i) => ({ id: i + 1, ...p })),
      findFirst: async () => { const i = pauses.findIndex(p => p.resumedAt === null); return i < 0 ? null : { id: i + 1, ...pauses[i] }; },
      update: async (args: any) => { writes.closed.push(args); return args.data; },
    },
    laporan: { count: async () => 0 },
    tugasPpj: { updateMany: async () => ({ count: 1 }) },
  }));
  return writes;
}

test('stop subtracts paused time (S1) and closes an open pause', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at('03:00').getTime() });
  const route = [[-7.8, 110.0], [-7.805, 110.005], [-7.81, 110.01]];
  let writes = stopClient([{ pausedAt: at('01:15'), resumedAt: at('02:00') }]);
  const res = response();
  await stopTracking(request({ lat: -7.81, lng: 110.01, bypassMode: true, routePath: route, routeBreaks: [2, 2, 9] }), res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(writes.tracking.data.durasi, 4500);
  assert.deepEqual(writes.tracking.data.routeBreaks, [2]);
  assert.equal(writes.closed.length, 0);

  writes = stopClient([{ pausedAt: at('02:30'), resumedAt: null }]);
  await stopTracking(request({ lat: -7.81, lng: 110.01, bypassMode: true }), response());
  assert.equal(writes.tracking.data.durasi, 5400);
  assert.equal(writes.closed[0].data.resumedAt.toISOString(), at('03:00').toISOString());
  assert.equal(writes.tracking.data.endTime.toISOString(), at('03:00').toISOString());
});

test('S9 serverRoute breaks from sample times', async () => {
  const sample = (time: string, n: number) => ({ capturedAt: at(time), latitude: -7.8 - n / 1000, longitude: 110 + n / 1000 });
  const samples = [sample('01:00', 0), sample('01:05', 1), sample('01:10', 2), sample('01:41', 3), sample('01:45', 4), sample('02:20', 5)];
  const client = {
    trackingSample: { findMany: async () => samples },
    trackingPause: { findMany: async () => [
      { pausedAt: at('00:50'), resumedAt: at('00:55') }, // before any sample: no previous point, no break
      { pausedAt: at('01:12'), resumedAt: at('01:40') },
      { pausedAt: at('01:50'), resumedAt: at('02:15') },
      { pausedAt: at('02:30'), resumedAt: null }, // open and after the last sample
    ] },
  };
  const result = await serverRoute(client as any, 40);
  assert.equal(result.route.length, 6);
  assert.deepEqual(result.breaks, [3, 5]);
});

test('warning skips paused recipients', async () => {
  const route = { startPointLat: -7.8, startPointLong: 110.3, endPointLat: -7.8, endPointLong: 110.5, startPointName: 'Sta. Yogyakarta', endPointName: 'Sta. Lempuyangan' };
  stub(db.tracking, 'findFirst', async () => ({ id: 42, tugas: route }));
  stub(db.warningAlert, 'findFirst', async () => null);
  let where: any;
  stub(db.tracking, 'findMany', async (args: any) => { where = args.where; return []; });
  await createNearbyWarning({ user: { id: 7 }, body: { tugasId: 12, lat: -7.8, lng: 110.37 } } as any, response());
  assert.deepEqual(where.pauses, { none: { resumedAt: null } });
});

test('active tracking returns pauses for the reopened app', async () => {
  stub(db.tracking, 'findFirst', async () => ({ id: 40, startTime: START, routePath: null, telemetryState: null, telemetryTest: false, routeBreaks: null,
    pauses: [{ pausedAt: at('01:15'), resumedAt: at('02:00'), reason: 'Petir' }, { pausedAt: at('02:30'), resumedAt: null, reason: 'Hujan deras' }] }));
  const res = response();
  await getActiveTracking({ params: { tugasId: '12' }, user: { id: 7, role: 'ppj' } } as any, res);
  assert.deepEqual(res.body.pauses, [
    { pausedAt: at('01:15').toISOString(), resumedAt: at('02:00').toISOString(), reason: 'Petir' },
    { pausedAt: at('02:30').toISOString(), resumedAt: null, reason: 'Hujan deras' },
  ]);
});
