import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reviewFlags, type ReviewInput } from './qcReview';

// Sta. Jenar -> Sta. Wojo, sekitar 8 km garis lurus: taksiran 2 jam, batas singkat 1 jam.
const base: ReviewInput = {
  start: { lat: -7.802037, lng: 110.000797 }, end: { lat: -7.862278, lng: 110.041092 },
  durasiSec: 2 * 3600, stopLat: -7.862278, stopLng: 110.041092,
  earlyStopReason: null, forcedStopAt: null, speedEventCount: 0, longestGapSec: 0,
  pauseSkips: [], pausedTotalMs: 0,
};

test('patroli wajar tidak ditandai', () => {
  assert.deepEqual(reviewFlags(base), []);
});

test('durasi di bawah separuh taksiran ditandai singkat', () => {
  assert.deepEqual(reviewFlags({ ...base, durasiSec: 40 * 60 }), ['durasi_singkat']);
  assert.deepEqual(reviewFlags({ ...base, durasiSec: 70 * 60 }), []);
});

test('jalur pendek tetap ditandai bila selesai di bawah 10 menit', () => {
  const short = { ...base, end: base.start, stopLat: base.start.lat, stopLng: base.start.lng };
  assert.deepEqual(reviewFlags({ ...short, durasiSec: 5 * 60 }), ['durasi_singkat']);
  assert.deepEqual(reviewFlags({ ...short, durasiSec: 15 * 60 }), []);
});

test('kecepatan, GPS hilang, dan henti paksa ditandai', () => {
  assert.deepEqual(reviewFlags({ ...base, speedEventCount: 2, longestGapSec: 300, forcedStopAt: new Date() }),
    ['kecepatan_tinggi', 'gps_hilang', 'dihentikan_paksa']);
  assert.deepEqual(reviewFlags({ ...base, longestGapSec: 299 }), []);
});

test('berhenti jauh dari titik akhir ditandai, kecuali sudah memberi alasan berhenti awal', () => {
  const far = { ...base, stopLat: base.start.lat, stopLng: base.start.lng };
  assert.deepEqual(reviewFlags(far), ['jauh_dari_akhir']);
  assert.deepEqual(reviewFlags({ ...far, earlyStopReason: 'Rel tertutup longsor' }), ['berhenti_awal']);
});

test('sesi tanpa durasi tidak ditandai singkat', () => {
  assert.deepEqual(reviewFlags({ ...base, durasiSec: null }), []);
});

test('S1: pindah jauh saat jeda dengan kecepatan jalan hanya memberi tanda pindah_saat_jeda', () => {
  const flags = reviewFlags({ ...base, pauseSkips: [{ distanceM: 3000, speedKmh: 4 }], pausedTotalMs: 45 * 60_000 });
  assert.ok(flags.includes('pindah_saat_jeda'));
  assert.ok(!flags.includes('pindah_cepat_saat_jeda'));
  assert.ok(!flags.includes('gps_hilang'));
  assert.ok(!flags.includes('kecepatan_tinggi'));
});

test('S2: pindah cepat saat jeda ditandai anomali', () => {
  const flags = reviewFlags({ ...base, pauseSkips: [{ distanceM: 3000, speedKmh: 30 }] });
  assert.ok(flags.includes('pindah_saat_jeda'));
  assert.ok(flags.includes('pindah_cepat_saat_jeda'));
  assert.ok(!reviewFlags({ ...base, pauseSkips: [{ distanceM: 3000, speedKmh: null }] }).includes('pindah_cepat_saat_jeda'));
});

test('S3: pindah di bawah 200 m tidak memberi tanda jeda', () => {
  assert.deepEqual(reviewFlags({ ...base, pauseSkips: [{ distanceM: 150, speedKmh: 50 }] }), []);
  assert.deepEqual(reviewFlags({ ...base, pauseSkips: [{ distanceM: 200, speedKmh: 50 }] }), []);
});

test('total jeda 120 menit atau lebih ditandai jeda_lama', () => {
  assert.ok(reviewFlags({ ...base, pausedTotalMs: 120 * 60_000 }).includes('jeda_lama'));
  assert.ok(!reviewFlags({ ...base, pausedTotalMs: 120 * 60_000 - 1 }).includes('jeda_lama'));
});
