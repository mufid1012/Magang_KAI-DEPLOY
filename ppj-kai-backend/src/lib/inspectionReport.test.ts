import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildInspectionReport, findingTone, pngSize, printableText, REPORT_COLORS, distanceAlongRouteKm, reportRoute, reportRouteWithBreaks, routeLengthKm, scheduleGap, summarySentence, type ReportInput } from './inspectionReport';
import { planMapView, worldPixel, type LatLng } from './staticMap';

const route: LatLng[] = [[-6.9147, 107.6098], [-6.918, 107.62], [-6.921, 107.635], [-6.925, 107.65]];

function input(overrides: Partial<ReportInput> = {}): ReportInput {
  return {
    id: 12,
    jalur: 'Bandung - Kiaracondong',
    tanggal: new Date('2026-11-14T00:00:00Z'),
    jamMulai: '08:00',
    jamSelesai: '10:00',
    startPoint: { name: 'Sta. Bandung', lat: -6.9147, lng: 107.6098 },
    endPoint: { name: 'Sta. Kiaracondong', lat: -6.925, lng: 107.65 },
    petugas: { nama: 'Petugas Uji', nipp: '000001', jabatan: null, unit: null },
    tracking: {
      status: 'stopped', startTime: new Date('2026-11-14T01:10:00Z'), endTime: new Date('2026-11-14T02:20:00Z'), durasi: 4200,
      start: { lat: -6.9147, lng: 107.6098 }, end: { lat: -6.925, lng: 107.65 }, fotoAwal: null, fotoSelesai: null, fotoAwalSumber: null, fotoSelesaiSumber: null,
      approved: false, approvedAt: null, approver: null, unsafe: true, testMode: false, reportedLoss: 0, sampleCount: 10, averageKmh: 3.2, pauses: [],
    },
    route,
    routeBreaks: [],
    map: { image: null, note: null },
    findings: [
      { no: 1, label: 'Bantalan retak', emergency: false, createdAt: new Date('2026-11-14T01:30:00Z'), lat: -6.918, lng: 107.62, deskripsi: 'Retak rambut', fotos: [], kmFromStart: 1.15 },
      { no: 2, label: 'Rel patah', emergency: true, createdAt: new Date('2026-11-14T01:50:00Z'), lat: -6.921, lng: 107.635, deskripsi: '', fotos: [{ data: 'data:image/webp;base64,AAAA', sumber: null }], kmFromStart: 2.8 },
    ],
    speedEvents: [],
    logo: null,
    printedAt: new Date('2026-11-14T03:00:00Z'),
    ...overrides,
  };
}

test('laporan tidak memakai em dash dan memuat semua bagian', () => {
  const json = JSON.stringify(buildInspectionReport(input()));
  assert.ok(!json.includes('—'));
  for (const heading of ['Identitas tugas', 'Rencana dan realisasi', 'Peta jalur inspeksi', 'Temuan', 'Kecepatan dan kualitas data GPS', 'Verifikasi dan pengesahan']) {
    assert.ok(json.includes(heading), heading);
  }
  assert.ok(json.includes('Draft, belum disetujui'));
  assert.ok(json.includes('formatnya tidak dapat dicetak'), 'foto webp tidak disematkan sebagai gambar');
});

test('kalimat ringkasan menghitung temuan darurat', () => {
  assert.match(summarySentence(input()), /mencatat 2 temuan, 1 di antaranya darurat/);
  assert.match(summarySentence(input({ tracking: null })), /belum dimulai/);
  assert.match(summarySentence(input({ findings: [] })), /tidak mencatat temuan/);
  const noTrail = summarySentence(input({ route: [], tracking: { ...input().tracking!, durasi: 0 } }));
  assert.equal(noTrail, 'Petugas menyelesaikan inspeksi dan mencatat 2 temuan, 1 di antaranya darurat.');
  assert.ok(!JSON.stringify(buildInspectionReport(input({ jamMulai: null }))).includes('- WIB'));
});

test('selisih jadwal dihitung dalam zona WIB', () => {
  assert.equal(scheduleGap('08:00', new Date('2026-11-14T01:10:00Z')), '10 menit setelah jadwal');
  assert.equal(scheduleGap('10:00', new Date('2026-11-14T02:20:00Z')), '40 menit sebelum jadwal');
  assert.equal(scheduleGap('08:00', new Date('2026-11-14T02:20:00Z')), '1 jam 20 menit setelah jadwal');
  assert.equal(scheduleGap(null, new Date()), '-');
});

test('jarak rute dan posisi temuan sepanjang rute', () => {
  const total = routeLengthKm(route);
  assert.ok(total > 4 && total < 5);
  assert.equal(distanceAlongRouteKm(route, -6.9147, 107.6098), 0);
  assert.ok(Math.abs(distanceAlongRouteKm(route, -6.925, 107.65)! - total) < 1e-9);
  assert.equal(distanceAlongRouteKm([route[0]!], 0, 0), null);
});

test('rute satu titik tidak digambar sebagai garis tebakan', () => {
  assert.deepEqual(reportRoute({ routePath: JSON.stringify([[-6.925, 107.65]]), startLat: -6.9147, startLong: 107.6098 }), []);
  const full = reportRoute({ routePath: JSON.stringify(route.slice(1)), startLat: -6.9147, startLong: 107.6098 });
  assert.deepEqual(full, route);
});

test('zoom peta memuat semua titik di dalam bingkai', () => {
  const width = 690, height = 380, padding = 36;
  const view = planMapView(route, width, height, padding);
  for (const [lat, lng] of route) {
    const [x, y] = worldPixel(lat, lng, view.zoom);
    assert.ok(x - view.left >= padding - 1 && x - view.left <= width - padding + 1, `x ${x - view.left}`);
    assert.ok(y - view.top >= padding - 1 && y - view.top <= height - padding + 1, `y ${y - view.top}`);
  }
});

test('pdfmake dapat merender laporan', async () => {
  const pdfmake = require('pdfmake');
  pdfmake.fonts = { Helvetica: { normal: 'Helvetica', bold: 'Helvetica-Bold', italics: 'Helvetica-Oblique', bolditalics: 'Helvetica-BoldOblique' } };
  const buffer: Buffer = await pdfmake.createPdf(buildInspectionReport(input())).getBuffer();
  assert.equal(buffer.subarray(0, 4).toString(), '%PDF');
});

test('laporan mencantumkan periode GPS terputus', () => {
  const base = input();
  const gap = { from: new Date('2026-11-14T01:30:00Z'), to: new Date('2026-11-14T01:47:00Z') };
  const json = JSON.stringify(buildInspectionReport(input({ tracking: { ...base.tracking!, gpsGaps: [gap] } })));
  assert.match(json, /08.30 WIB/); assert.match(json, /08.47 WIB/); // id-ID may print 08.30
  assert.ok(json.includes('Bagian jalur pada periode ini tidak terpantau'));
  assert.ok(JSON.stringify(buildInspectionReport(base)).includes('GPS terkirim terus'));
});

test('tanda tangan online tampil di blok pengesahan; tanpa tanda tangan tetap ruang kosong', async () => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==';
  const base = input().tracking!;
  const signed = JSON.stringify(buildInspectionReport(input({ tracking: { ...base, approved: true, approvedAt: new Date('2026-11-14T03:00:00Z'), approver: { nama: 'Admin', nipp: '1' }, ttdPetugas: png, ttdApprover: png } })));
  assert.equal(signed.split(png).length - 1, 2);
  const unsigned = JSON.stringify(buildInspectionReport(input()));
  assert.ok(!unsigned.includes('data:image/png'));
});

test('temuan darurat berwarna merah, temuan biasa kuning', () => {
  assert.equal(findingTone(true).fill, REPORT_COLORS.danger);
  assert.equal(findingTone(false).fill, REPORT_COLORS.warn);
  const json = JSON.stringify(buildInspectionReport(input()));
  assert.ok(json.includes(REPORT_COLORS.warnSoft) && json.includes(REPORT_COLORS.dangerSoft));
});

test('tingkat temuan: darurat merah, hati-hati kuning, normal hijau', () => {
  assert.equal(findingTone('darurat').fill, REPORT_COLORS.danger);
  assert.equal(findingTone('waspada').fill, REPORT_COLORS.warn);
  assert.equal(findingTone('normal').fill, REPORT_COLORS.ok);
  const base = input();
  const findings = [
    { ...base.findings[0]!, no: 1, emergency: false, level: 'normal' as const, label: 'Baut kendor' },
    { ...base.findings[0]!, no: 2, emergency: false, level: 'waspada' as const, label: 'Bantalan retak' },
    { ...base.findings[1]!, no: 3, emergency: true, level: 'darurat' as const, fotos: [] },
  ];
  const json = JSON.stringify(buildInspectionReport(input({ findings })));
  for (const tint of [REPORT_COLORS.okSoft, REPORT_COLORS.warnSoft, REPORT_COLORS.dangerSoft]) assert.ok(json.includes(tint));
  // Rekap diurutkan dari yang paling berat.
  assert.ok(json.indexOf('"Rel patah"') < json.indexOf('"Bantalan retak"') && json.indexOf('"Bantalan retak"') < json.indexOf('"Baut kendor"'));
});

test('tanda panah jalur diganti karakter yang dapat dicetak Helvetica', () => {
  assert.equal(printableText('Sta. Jenar → Sta. Wojo'), 'Sta. Jenar – Sta. Wojo');
  const json = JSON.stringify(buildInspectionReport(input({ jalur: 'Sta. A → Sta. B' })));
  assert.ok(!json.includes('→') && json.includes('Sta. A – Sta. B'));
});

test('ukuran PNG dibaca dari header untuk menata tanda tangan di atas garis', () => {
  const header = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
  header.writeUInt32BE(13, 8); header.write('IHDR', 12, 'ascii');
  header.writeUInt32BE(300, 16); header.writeUInt32BE(100, 20);
  assert.deepEqual(pngSize(`data:image/png;base64,${header.toString('base64')}`), { width: 300, height: 100 });
  assert.equal(pngSize('data:image/png;base64,iVBORw0KGgo='), null);
});

test('kotak tanda tangan petugas dan penyetuju sama tinggi walau hanya satu yang bertanda tangan', () => {
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  const doc = buildInspectionReport(input({ tracking: { ...input().tracking!, approved: true, approvedAt: new Date('2026-11-14T03:00:00Z'), approver: { nama: 'Admin', nipp: '1' }, ttdPetugas: png, ttdApprover: null } }));
  const boxes = [...JSON.stringify(doc).matchAll(/"heights":\[(\d+)\]/g)].map(m => m[1]);
  assert.equal(boxes.length, 2);
  assert.equal(boxes[0], boxes[1]);
});

test('temuan dengan banyak foto mencetak semua foto dan label galeri', () => {
  const jpg = 'data:image/jpeg;base64,AAAA';
  const base = input();
  const fotos = [{ data: jpg, sumber: 'kamera' }, { data: jpg, sumber: 'galeri' }, { data: jpg, sumber: null }, { data: jpg, sumber: 'kamera' }];
  const doc = buildInspectionReport(input({ findings: [{ ...base.findings[1]!, fotos }] }));
  const json = JSON.stringify(doc);
  assert.equal((json.match(/"image":"data:image\/jpeg/g) ?? []).length, 4);
  assert.equal((json.match(/Dari galeri/g) ?? []).length, 1);
  assert.ok(json.includes('"columns"'), 'foto dalam grid kolom');
});

test('reportRouteWithBreaks menggeser break +1 saat titik mulai ditambahkan', () => {
  const trail = route.slice(1);
  const withStart = reportRouteWithBreaks({ routePath: JSON.stringify(trail), routeBreaks: [1], startLat: -6.9147, startLong: 107.6098 });
  assert.deepEqual(withStart.route, route);
  assert.deepEqual(withStart.breaks, [2]);
  const noStart = reportRouteWithBreaks({ routePath: JSON.stringify(route), routeBreaks: [1, 99], startLat: -6.9147, startLong: 107.6098 });
  assert.deepEqual(noStart.breaks, [1]);
  assert.deepEqual(reportRouteWithBreaks({ routePath: JSON.stringify(trail), routeBreaks: null, startLat: null, startLong: null }).breaks, []);
  assert.deepEqual(reportRouteWithBreaks({ routePath: JSON.stringify([[-6.9, 107.6]]), routeBreaks: [1], startLat: null, startLong: null }), { route: [], breaks: [] });
});

test('S1: jarak tempuh memakai jarak terekam dan jeda dicantumkan dengan alasannya', () => {
  const jump: LatLng[] = [[-7.8000, 110.4000], [-7.8010, 110.4000], [-7.8020, 110.4000], [-7.8290, 110.4000], [-7.8300, 110.4000]];
  const pauses = [{ pausedAt: new Date('2026-11-14T01:30:00Z'), resumedAt: new Date('2026-11-14T02:15:00Z'), reason: 'Hujan deras' }];
  const doc = buildInspectionReport(input({ route: jump, routeBreaks: [3], tracking: { ...input().tracking!, pauses } }));
  const json = JSON.stringify(doc);
  const recorded = routeLengthKm(jump.slice(0, 3)) + routeLengthKm(jump.slice(3));
  const fmt = (km: number) => km.toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  assert.ok(json.includes(`${fmt(recorded)} km`), 'Jarak tempuh = terekam');
  assert.ok(!json.includes(`${fmt(routeLengthKm(jump))} km`), 'bukan panjang total');
  assert.ok(json.includes('Tidak terekam saat jeda'));
  assert.ok(json.includes('Jeda inspeksi'));
  assert.ok(json.includes('Hujan deras'));
  assert.ok(json.includes('1 jeda'));
});

test('S11: tanpa jeda tidak ada bagian jeda dan jarak sama seperti sebelumnya', () => {
  const json = JSON.stringify(buildInspectionReport(input()));
  assert.ok(!json.includes('Jeda inspeksi'));
  assert.ok(!json.includes('Tidak terekam saat jeda'));
  assert.ok(json.includes(`${routeLengthKm(route).toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} km`));
});
