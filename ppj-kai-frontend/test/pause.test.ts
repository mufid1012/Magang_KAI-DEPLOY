import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendRoutePoint, compactRouteWithBreaks, normalizeBreaks, pausedMs, routeSummary, splitRoute, subtractPauses } from '../../shared/pause';
import { PAUSE_REASONS } from '../../shared/display';
import { haversineMeters } from '../../shared/geo';
import type { RoutePoint } from '../../shared/route';

const A: RoutePoint = [-7.7898, 110.3756], B: RoutePoint = [-7.7834, 110.4365];
const at = (f: number): RoutePoint => [A[0] + (B[0] - A[0]) * f, A[1] + (B[1] - A[1]) * f];
const total = haversineMeters(A[0], A[1], B[0], B[1]);
function line(from: number, to: number, n: number): RoutePoint[] {
  return Array.from({ length: n }, (_, i) => at(from + (to - from) * (i / (n - 1))));
}
const sumHav = (r: RoutePoint[]) => { let s = 0; for (let i = 1; i < r.length; i++) s += haversineMeters(r[i-1]![0], r[i-1]![1], r[i]![0], r[i]![1]); return s; };
const near = (a: number, b: number, tol = 0.01) => assert.ok(Math.abs(a - b) <= Math.abs(b) * tol, `${a} !~ ${b}`);
const MIN = 60_000;
const t0 = Date.parse('2026-12-09T08:00:00Z');

test('PAUSE_REASONS exact', () => {
  assert.deepEqual([...PAUSE_REASONS], ['Hujan deras', 'Petir', 'Cuaca buruk lainnya', 'Kondisi tidak aman lainnya']);
});

function scenario(pauseMin: number) {
  const first = line(0, 1 / 7, 10), second = line(4 / 7, 1, 10);
  const route = [...first, ...second];
  const s = routeSummary(route, [10], [{ pausedAt: t0, resumedAt: t0 + pauseMin * MIN }]);
  return { route, s, gap: haversineMeters(...first.at(-1)!, ...second[0]!) };
}
test('S1 routeSummary 45 min', () => {
  const { route, s, gap } = scenario(45);
  near(s.skippedM, gap); near(s.recordedM, sumHav(route) - gap);
  near(s.skips[0]!.speedKmh!, gap / 1000 / 0.75);
  assert.ok(Math.abs(s.skips[0]!.speedKmh! - 4) < 0.3);
  assert.equal(s.skips[0]!.durationMs, 45 * MIN);
});
test('S2 6 min is ~30 km/h', () => {
  const { s } = scenario(6);
  assert.ok(Math.abs(s.skips[0]!.speedKmh! - 30) < 2);
});
test('S3 resume at same point', () => {
  const route = [...line(0, 0.3, 5), ...line(0.3, 0.6, 5)];
  const s = routeSummary(route, [5], [{ pausedAt: t0, resumedAt: t0 + 10 * MIN }]);
  assert.ok(s.skippedM < 200);
});
test('S8 two breaks', () => {
  const route = [...line(0, 0.1, 4), ...line(0.3, 0.4, 4), ...line(0.7, 1, 4)];
  const s = routeSummary(route, [4, 8], [{ pausedAt: t0, resumedAt: t0 + MIN }, { pausedAt: t0 + 10 * MIN, resumedAt: t0 + 20 * MIN }]);
  assert.equal(s.skips.length, 2);
  near(s.skippedM, s.skips[0]!.distanceM + s.skips[1]!.distanceM);
  assert.equal(s.skips[1]!.durationMs, 10 * MIN);
  near(s.recordedM, sumHav(route) - s.skippedM);
});
test('skips duration null when pause count mismatches', () => {
  const route = [...line(0, 0.1, 3), ...line(0.5, 0.6, 3)];
  const s = routeSummary(route, [3], []);
  assert.equal(s.skips[0]!.durationMs, null); assert.equal(s.skips[0]!.speedKmh, null);
});
test('S10 compact keeps break at second segment start', () => {
  const route: RoutePoint[] = Array.from({ length: 30000 }, (_, i) => [-7 + i * 1e-5, 110 + i * 1e-5]);
  const r = compactRouteWithBreaks(route, [12000], 20000);
  assert.equal(r.route.length, 20000);
  assert.equal(r.breaks.length, 1);
  const p = r.route[r.breaks[0]!]!;
  const idx = Math.round(p[0] * 0 + (p[0] + 7) / 1e-5);
  assert.ok(idx >= 12000 && idx < 12000 + 3);
  const prev = r.route[r.breaks[0]! - 1]!;
  assert.ok(Math.round((prev[0] + 7) / 1e-5) < 12000);
});
test('compact unchanged under limit, normalized', () => {
  const route = line(0, 1, 10);
  const r = compactRouteWithBreaks(route, [3, 3, 99]);
  assert.equal(r.route, route); assert.deepEqual(r.breaks, [3]);
});
test('S11 no breaks', () => {
  const route = line(0, 1, 50);
  const s = routeSummary(route, []);
  near(s.recordedM, sumHav(route)); near(s.recordedM, total); assert.deepEqual(s.skips, []);
  assert.equal(s.skippedM, 0);
});
test('splitRoute', () => {
  const route = line(0, 1, 6);
  assert.deepEqual(splitRoute(route, [2, 4]), [route.slice(0, 2), route.slice(2, 4), route.slice(4)]);
  assert.deepEqual(splitRoute(route, []), [route]);
});
test('pausedMs', () => {
  const p = [{ pausedAt: t0 + 15 * MIN, resumedAt: t0 + 60 * MIN }];
  assert.equal(pausedMs(p, t0, t0 + 120 * MIN), 2_700_000);
  assert.equal(pausedMs([{ pausedAt: t0 + 90 * MIN, resumedAt: null }], t0, t0 + 120 * MIN), 30 * MIN);
});
test('subtractPauses', () => {
  const pauses = [{ pausedAt: t0 + 15 * MIN, resumedAt: t0 + 60 * MIN }];
  const d = (m: number) => new Date(t0 + m * MIN);
  assert.deepEqual(subtractPauses([{ from: d(14), to: d(61) }], pauses, 120000), []);
  assert.deepEqual(subtractPauses([{ from: d(0), to: d(20) }], pauses, 120000), [{ from: d(0), to: d(15) }]);
});
test('normalizeBreaks drops out-of-range', () => {
  assert.deepEqual(normalizeBreaks([0, 3, 3, 9, 2], 5), [3]);
  assert.equal(normalizeBreaks([1.5], 5), null);
  assert.equal(normalizeBreaks('x', 5), null);
});
test('S7 appendRoutePoint', () => {
  let d = { route: line(0, 0.1, 3), breaks: [] as number[], breakPending: true };
  assert.equal(d.breakPending, true);
  d = appendRoutePoint(d, at(0.5));
  assert.deepEqual(d.breaks, [3]); assert.equal(d.breakPending, false); assert.equal(d.route.length, 4);
  d = appendRoutePoint(d, at(0.6));
  assert.deepEqual(d.breaks, [3]);
  const e = appendRoutePoint({ route: [], breaks: [], breakPending: true }, at(0));
  assert.deepEqual(e.breaks, []);
});
