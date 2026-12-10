import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildPauseOverview, formatKmId, formatPauseDuration, formatWibClock, pauseBadgeText, pauseMapLabel } from '../../shared/pauseDisplay';
import type { RoutePoint } from '../../shared/route';

const route: RoutePoint[] = [[-7.79, 110.37], [-7.795, 110.37], [-7.82, 110.37], [-7.825, 110.37]];
const pause = { pausedAt: '2026-12-09T07:05:00Z', resumedAt: '2026-12-09T07:50:00Z', reason: 'Hujan deras', note: ' basah ' };

test('formatWibClock uses WIB', () => {
  assert.equal(formatWibClock('2026-12-09T07:05:00Z'), '14:05');
  assert.equal(formatWibClock('2026-12-09T17:30:00Z'), '00:30');
  assert.equal(formatWibClock('bukan tanggal'), '-');
});

test('labels and formats', () => {
  assert.equal(pauseMapLabel(pause), 'Jeda 14:05–14:50 · tidak diinspeksi');
  assert.equal(pauseMapLabel({ pausedAt: pause.pausedAt, resumedAt: null }), 'Jeda sejak 14:05 · tidak diinspeksi');
  assert.equal(pauseMapLabel(undefined), 'Jeda · tidak diinspeksi');
  assert.equal(pauseBadgeText({ since: pause.pausedAt, reason: 'Hujan deras' }), 'Dijeda · Hujan deras · sejak 14:05');
  assert.equal(formatKmId(4012), '4,0 km');
  assert.equal(formatPauseDuration(45 * 60_000), '45 menit');
  assert.equal(formatPauseDuration(125 * 60_000), '2 jam 5 menit');
  assert.equal(formatPauseDuration(120 * 60_000), '2 jam');
});

test('buildPauseOverview pairs closed pauses with breaks and sums skipped distance', () => {
  const o = buildPauseOverview(route, [2], [pause]);
  assert.equal(o.count, 1);
  assert.match(o.summaryText, /^Terekam \d+,\d km · Tidak terekam saat jeda 2,\d km \(1 jeda\)$/);
  assert.equal(o.mapLabels[0], 'Jeda 14:05–14:50 · tidak diinspeksi');
  assert.equal(o.rows[0]!.durationMs, 45 * 60_000);
  assert.equal(o.rows[0]!.note, 'basah');
  assert.ok(o.rows[0]!.distanceM! > 2000);
});

test('buildPauseOverview without breaks reports only recorded distance', () => {
  const o = buildPauseOverview(route, null, []);
  assert.equal(o.count, 0);
  assert.match(o.summaryText, /^Terekam \d+,\d km$/);
  assert.equal(o.skippedM, 0);
});

test('buildPauseOverview ignores out-of-range breaks and keeps open pause without distance', () => {
  const o = buildPauseOverview(route, [4, 9], [{ pausedAt: pause.pausedAt, resumedAt: null, reason: 'Petir' }]);
  assert.equal(o.mapLabels.length, 0);
  assert.equal(o.rows[0]!.distanceM, null);
  assert.equal(o.rows[0]!.to, null);
});

test('mismatched pause and break counts fall back to a generic label', () => {
  const o = buildPauseOverview(route, [2], []);
  assert.equal(o.mapLabels[0], 'Jeda · tidak diinspeksi');
});
