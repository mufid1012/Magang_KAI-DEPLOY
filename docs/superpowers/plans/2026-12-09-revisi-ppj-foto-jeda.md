# Revisi PPJ: Foto dan Jeda Inspeksi — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** PPJ bisa mengirim foto berapa pun (dikompres, dari kamera atau galeri) dan menjeda inspeksi tanpa approval, dengan ruas yang dilewati saat jeda tercatat sebagai "tidak diinspeksi".

**Architecture:** Fungsi murni baru di `shared/pause.ts` (durasi, celah GPS, rute dengan titik putus) dipakai backend dan frontend. Dua migrasi additive: foto (`laporan_foto` + kolom sumber foto) dan jeda (`tracking_pause` + `tracking.route_breaks`). Status tracking tetap `started` saat jeda; jeda = baris `tracking_pause` dengan `resumed_at` NULL.

**Tech Stack:** Next.js 16 / React 19, Express 5, Prisma 5, MySQL 8, node:test + tsx, pdfmake, canvas, Leaflet.

**Spec:** `docs/superpowers/specs/2026-12-09-revisi-ppj-foto-jeda-design.md` (baca dulu; bagian 6 = skenario wajib S1–S12)

## Global Constraints

- Ikuti `AGENTS.md`: bypass tidak diubah; `lockTracking` sebelum membaca state; transaksi/claim bersyarat; scope admin/KUPT = managerId, QC = stasiun wilayah; Super Admin tidak didesain ulang.
- Migrasi hanya additive. Nama folder: `20261209100000_laporan_foto_sumber` dan `20261209110000_tracking_pause`.
- Batas server tidak diubah: body 10 MB, `MAX_PHOTO_LENGTH = 7_000_000`.
- Kompres: sisi terpanjang 1600 px, kualitas JPEG 0.8 → 0.5 (turun 0.1), target ≤ 1.200.000 karakter, fallback sisi 1280 lalu 1024.
- Sumber foto: `'kamera' | 'galeri'`; `null` = data lama.
- Foto laporan tanpa batas jumlah; foto ke-2 dst. diunggah satu per satu; `clientId` cocok `/^[A-Za-z0-9_-]{8,40}$/`.
- Alasan jeda persis: `Hujan deras`, `Petir`, `Cuaca buruk lainnya`, `Kondisi tidak aman lainnya`. Catatan jeda ≤ 500 karakter.
- Ambang QC: `PAUSE_MOVE_M: 200`, `PAUSE_SPEED_KMH: 12`, `PAUSE_LONG_MIN: 120`.
- Konfirmasi lanjut jika titik pertama > 200 m dari titik jeda.
- Teks UI bahasa Indonesia.
- Kerja di branch `feat/ppj-foto-jeda` dari HEAD saat ini. **Jangan commit/push kecuali pemilik proyek mengizinkan**; langkah "Commit" = siapkan commit saat diizinkan.
- Test unit: backend `npm --prefix ppj-kai-backend test` (file `src/**/*.test.ts`), frontend/shared `npm --prefix ppj-kai-frontend test` (file `test/*.test.ts`). Integrasi: `npm --prefix ppj-kai-backend run test:db` hanya dengan `AUDIT_DATABASE_URL` ke `127.0.0.1/ppj_audit*`.
- Verifikasi akhir: `npm run verify` di root.

## Review Focus

1. **Jeda ditekan dua kali / dikirim ulang** → tetap satu jeda terbuka (Task 7 test `pause is idempotent`, Task 9 test `queue drops duplicate pause`).
2. **Jam HP salah** (stempel jeda di masa depan atau sebelum mulai) → dijepit ke rentang sah (Task 7 test `pausedAt is clamped`).
3. **Galeri memberi file bukan gambar atau HEIC yang tak terbaca** → pesan "Format foto tidak didukung…", tidak ada request (Task 1 test `isSupportedImageType`).
4. **Lanjut lalu langsung selesai tanpa titik GPS baru** → indeks break ≥ panjang rute dibuang (Task 6 test `normalizeBreaks drops out-of-range`).
5. **Unggah foto setelah admin menghentikan paksa** → 409, HP berhenti mencoba ulang dan memberi tahu PPJ (Task 3 test `photo upload rejected after stop`, Task 4 test `uploadPending stops on 409`).

---

### Task 1: Kompres foto di HP

**Files:**
- Create: `ppj-kai-frontend/src/lib/imageCompress.ts`
- Modify: `ppj-kai-frontend/src/hooks/useCamera.ts`
- Test: `ppj-kai-frontend/test/imageCompress.test.ts`

**Interfaces:**
- Produces:
  - `export type PhotoSource = 'kamera' | 'galeri'`
  - `export interface PickedPhoto { data: string; sumber: PhotoSource }`
  - `export const COMPRESS = { MAX_SIDE: 1600, FALLBACK_SIDES: [1280, 1024], QUALITIES: [0.8, 0.7, 0.6, 0.5], TARGET_LENGTH: 1_200_000 } as const`
  - `export function fitWithin(width: number, height: number, maxSide: number): { width: number; height: number }`
  - `export function isSupportedImageType(mime: string): boolean` (true untuk `image/jpeg|jpg|png|webp|gif|heic|heif`; HEIC tetap dicoba lalu gagal dengan pesan bila tak terdekode)
  - `export const UNSUPPORTED_PHOTO_MESSAGE = 'Format foto tidak didukung. Pilih foto JPG/PNG atau ambil dengan kamera.'`
  - `export async function compressImage(source: File | Blob | HTMLCanvasElement): Promise<string>` (browser saja)
  - `useCamera(facingMode, onCapture: (photo: PickedPhoto) => void, onError?: () => void)`

- [ ] **Step 1: Tulis test gagal** — `fitWithin(4000, 3000, 1600)` → `{ width: 1600, height: 1200 }`; `fitWithin(800, 600, 1600)` → `{ width: 800, height: 600 }`; `fitWithin(3000, 4000, 1600)` → `{ width: 1200, height: 1600 }`; `isSupportedImageType('application/pdf') === false`; `isSupportedImageType('image/jpeg') === true`; `isSupportedImageType('video/mp4') === false`.
- [ ] **Step 2: Jalankan** `npm --prefix ppj-kai-frontend test` → FAIL (modul tidak ada).
- [ ] **Step 3: Implementasi** `imageCompress.ts`. `compressImage`: dekode dengan `createImageBitmap(source, { imageOrientation: 'from-image' })` (fallback `<img>` + object URL); untuk tiap sisi di `[MAX_SIDE, ...FALLBACK_SIDES]` dan tiap kualitas di `QUALITIES`, gambar ke canvas `fitWithin`, `toDataURL('image/jpeg', q)`; kembalikan hasil pertama dengan panjang ≤ `TARGET_LENGTH`, atau hasil terakhir. Gagal dekode → `throw new Error(UNSUPPORTED_PHOTO_MESSAGE)`. Rumus `fitWithin`: skala `min(1, maxSide / max(w, h))`, dibulatkan.
- [ ] **Step 4: Ubah `useCamera`**: `capture` memanggil `compressImage(canvas)` lalu `onCapture({ data, sumber: 'kamera' })`; gagal `getUserMedia` → toast `'Kamera tidak dapat dibuka. Gunakan tombol Galeri.'` dan panggil `onError?.()`.
- [ ] **Step 5: Jalankan** test frontend + `npm --prefix ppj-kai-frontend run typecheck` → PASS (pemanggil `useCamera` diperbarui di Task 2 dan 4; sementara sesuaikan pemanggil agar typecheck lolos).
- [ ] **Step 6: Commit** `feat(ppj): kompres otomatis foto sebelum dikirim`.

### Task 2: Migrasi foto, sumber foto absensi, galeri saat kamera gagal

**Files:**
- Create: `ppj-kai-backend/prisma/migrations/20261209100000_laporan_foto_sumber/migration.sql`
- Modify: `ppj-kai-backend/prisma/schema.prisma`, `ppj-kai-backend/src/lib/photo.ts`, `ppj-kai-backend/src/controllers/tracking.controller.ts` (start, stop), `ppj-kai-backend/src/lib/inspectionReport.ts` (label foto awal/selesai), `ppj-kai-backend/src/controllers/tugas.controller.ts`, `ppj-kai-frontend/src/app/inspeksi/[id]/page.tsx`, `ppj-kai-frontend/src/components/admin/TaskDetailModal.tsx`
- Test: `ppj-kai-backend/src/lib/photo.test.ts` (baru), `ppj-kai-backend/src/controllers/ppjGuards.test.ts` (tambah kasus)

**Interfaces:**
- Consumes: `compressImage`, `PickedPhoto`, `isSupportedImageType`, `UNSUPPORTED_PHOTO_MESSAGE` (Task 1)
- Produces:
  - Prisma: `Tracking.fotoAwalSumber String? @map("foto_awal_sumber") @db.VarChar(10)`, `Tracking.fotoSelesaiSumber String? @map("foto_selesai_sumber") @db.VarChar(10)`, `Laporan.fotoSumber String? @map("foto_sumber") @db.VarChar(10)`, `Laporan.fotoLain LaporanFoto[]`, model `LaporanFoto` persis seperti spec 5.4 (termasuk `clientId` dan `@@unique([laporanId, clientId])`).
  - `export function parsePhotoSource(value: unknown): 'kamera' | 'galeri' | null` di `lib/photo.ts` (selain dua nilai itu → `null`).
  - Body baru: `POST /tracking/start/:tugasId` terima `fotoAwalSumber`; `POST /tracking/stop/:id` terima `fotoSelesaiSumber`.
  - `ReportInput.tracking.fotoAwalSumber / fotoSelesaiSumber: string | null`.

- [ ] **Step 1: Tulis migrasi SQL**:
  ```sql
  ALTER TABLE `tracking` ADD COLUMN `foto_awal_sumber` VARCHAR(10) NULL, ADD COLUMN `foto_selesai_sumber` VARCHAR(10) NULL;
  ALTER TABLE `laporan` ADD COLUMN `foto_sumber` VARCHAR(10) NULL;
  CREATE TABLE `laporan_foto` (
    `id` INT NOT NULL AUTO_INCREMENT, `laporan_id` INT NOT NULL, `urutan` INT NOT NULL,
    `foto` LONGTEXT NOT NULL, `sumber` VARCHAR(10) NULL, `client_id` VARCHAR(40) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE INDEX `laporan_foto_laporan_id_client_id_key`(`laporan_id`, `client_id`),
    PRIMARY KEY (`id`)
  ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
  ALTER TABLE `laporan_foto` ADD CONSTRAINT `laporan_foto_laporan_id_fkey` FOREIGN KEY (`laporan_id`) REFERENCES `laporan`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
  ```
  Sesuaikan collation dengan migrasi terakhir di folder yang sama. Perbarui `schema.prisma`, jalankan `npx prisma generate` di `ppj-kai-backend`.
- [ ] **Step 2: Tulis test gagal** — `photo.test.ts`: `parsePhotoSource('kamera') === 'kamera'`, `('galeri') === 'galeri'`, `('Galeri') === null`, `(undefined) === null`, `(5) === null`. `ppjGuards.test.ts`: stop bypass dengan `fotoSelesaiSumber: 'galeri'` menulis `fotoSelesaiSumber: 'galeri'` ke `tracking.updateMany` (ikuti pola mock `$transaction` di file itu).
- [ ] **Step 3: Jalankan** `npm --prefix ppj-kai-backend test` → FAIL.
- [ ] **Step 4: Implementasi backend**: `parsePhotoSource`; simpan sumber di start dan stop (hanya bila foto ada, selain itu `null`); `tugas.controller` meneruskan sumber ke `buildInspectionReport`; PDF menulis label kecil "Dari galeri" di bawah foto awal/selesai yang sumbernya `galeri`.
- [ ] **Step 5: Implementasi frontend PPJ** (`inspeksi/[id]/page.tsx`): state `selfie` dan `endSelfie` menjadi `PickedPhoto | null`; `handleGalleryUpload`/`handleEndGalleryUpload` cek `isSupportedImageType(file.type || 'image/jpeg')`, lalu `compressImage(file)` → `{ data, sumber: 'galeri' }`; error → `showToast(err.message, 'error')`. Kirim `fotoAwalSumber`/`fotoSelesaiSumber`. Saat `useCamera` memanggil `onError`, beri cincin sorot (`ring-2 ring-amber-400`) pada tombol "Pilih dari Galeri".
- [ ] **Step 6: Admin** — `TaskDetailModal`: badge kecil "Dari galeri" di foto awal/selesai bila sumber `galeri`.
- [ ] **Step 7: Jalankan** test backend & frontend, `typecheck` kedua modul → PASS.
- [ ] **Step 8: Commit** `feat: catat sumber foto absensi dan galeri saat kamera gagal`.

### Task 3: API banyak foto per laporan

**Files:**
- Modify: `ppj-kai-backend/src/controllers/laporan.controller.ts`, `ppj-kai-backend/src/routes/laporan.routes.ts`, `ppj-kai-backend/src/controllers/monitoring.controller.ts` (`getAllEmergency`, `getEmergencyPhoto`, baru `getEmergencyExtraPhoto`), `ppj-kai-backend/src/routes/admin.routes.ts`, `ppj-kai-backend/src/controllers/tugas.controller.ts` (`getTugasById`, PDF findings), `ppj-kai-backend/src/controllers/assignment.controller.ts` (`getAdminTugasById`), `ppj-kai-backend/src/lib/inspectionReport.ts`
- Test: `ppj-kai-backend/src/controllers/laporanFoto.test.ts` (baru), `ppj-kai-backend/src/lib/inspectionReport.test.ts`, `ppj-kai-backend/test/laporanFoto.test.ts` (integrasi baru)

**Interfaces:**
- Consumes: model `LaporanFoto`, `parsePhotoSource` (Task 2)
- Produces:
  - `POST /laporan` body tambahan `fotoSumber?`; respons tetap `{ success, data: laporan }` (punya `id`).
  - `POST /laporan/:id/foto` (role ppj) body `{ foto: string; sumber: 'kamera'|'galeri'; clientId: string }` → `201 { success, data: { id, urutan } }`; kirim ulang `clientId` sama → `200` dengan baris yang sudah ada. 404 bukan milik PPJ; 409 `{ code: 'LAPORAN_CLOSED' }` bila tracking bukan `started` (dan pakai `forceStoppedError` → `TRACKING_FORCE_STOPPED` bila dihentikan paksa); 400/413 dari `checkPhoto`.
  - `GET /laporan/:id/foto/:fotoId` (role ppj, pemilik) → `{ success, data: { foto, sumber } }`.
  - `GET /admin/emergency/:id/foto` → `{ success, data: { foto, fotoSumber, fotoLain: { id, urutan, sumber }[] } }`.
  - `GET /admin/emergency/:id/foto/:fotoId` → `{ success, data: { foto, sumber } }`, scope sama dengan `getEmergencyPhoto`.
  - `getAllEmergency` tiap item tambah `fotoSumber` dan `_count: { fotoLain: number }`.
  - `getTugasById` & `getAdminTugasById`: `laporan[].fotoLain: { id, urutan, sumber }[]` (tanpa isi foto) dan `laporan[].fotoSumber`.
  - `ReportFinding.fotos: { data: string; sumber: string | null }[]` menggantikan `foto` (foto pertama di indeks 0).

- [ ] **Step 1: Tulis test unit gagal** (`laporanFoto.test.ts`, mock prisma seperti `forceStop.test.ts`): `photo upload assigns next urutan` (urutan maks 3 → 4); `photo upload is idempotent per clientId`; `photo upload rejected after stop` (tracking `stopped` → 409 `LAPORAN_CLOSED`); `photo upload rejects bad clientId` (`'a b'` → 400); `photo upload by other PPJ is 404`.
- [ ] **Step 2: Tulis test gagal PDF** di `inspectionReport.test.ts`: temuan dengan 4 foto menghasilkan 4 node `image` di blok temuan; foto `sumber: 'galeri'` punya teks "Dari galeri".
- [ ] **Step 3: Jalankan** `npm --prefix ppj-kai-backend test` → FAIL.
- [ ] **Step 4: Implementasi** endpoint dan include di atas. Upload: di `$transaction`, `SELECT id FROM laporan WHERE id = ? FOR UPDATE`, cek kepemilikan via `tracking.tugas.assignedTo`, cari `clientId`, lalu `urutan = (max urutan ?? 1) + 1`. Pakai `uploadLimiter` di route upload. PDF: grid 3 kolom `{ columns }` per baris, `fit: [150, 112]`, label "Dari galeri" bila perlu.
- [ ] **Step 5: Tulis test integrasi** `test/laporanFoto.test.ts` (pola `test/qc.test.ts`): PPJ membuat laporan + 11 foto tambahan (S12: total 12) → admin `GET /admin/emergency/:id/foto` mengembalikan 11 `fotoLain` berurutan 2..12; kirim ulang satu `clientId` tidak menambah baris; setelah stop, upload → 409.
- [ ] **Step 6: Jalankan** test unit → PASS; test integrasi bila DB audit tersedia → PASS.
- [ ] **Step 7: Commit** `feat(laporan): foto tanpa batas diunggah satu per satu`.

### Task 4: Pemilih foto dan pengiriman berurutan di PPJ

**Files:**
- Create: `ppj-kai-frontend/src/components/inspeksi/PhotoPicker.tsx`, `ppj-kai-frontend/src/lib/laporanPhotos.ts`
- Modify: `ppj-kai-frontend/src/app/inspeksi/[id]/page.tsx` (modal Laporan Darurat, `handleKirimLaporan`, `handleKirimKendala`, modal Selesai), `ppj-kai-frontend/src/components/inspeksi/KendalaModal.tsx`
- Test: `ppj-kai-frontend/test/laporanPhotos.test.ts`

**Interfaces:**
- Consumes: `PickedPhoto`, `compressImage`, `useCamera` (Task 1); API Task 3.
- Produces:
  - `export interface DraftPhoto extends PickedPhoto { clientId: string; status: 'pending' | 'sending' | 'done' | 'failed' }`
  - `export function newDraftPhoto(photo: PickedPhoto): DraftPhoto` (`clientId` 32 karakter dari `crypto.randomUUID()` tanpa `-`)
  - `export async function uploadPending(photos: DraftPhoto[], send: (p: DraftPhoto) => Promise<void>, onUpdate: (photos: DraftPhoto[]) => void): Promise<{ photos: DraftPhoto[]; closed: boolean }>` — berurutan; gagal → `failed` lalu lanjut ke foto berikutnya; error HTTP 409 → hentikan semua, `closed: true`.
  - `PhotoPicker` props `{ photos: DraftPhoto[]; onChange(photos: DraftPhoto[]): void; facingMode: 'user' | 'environment'; tone: 'error' | 'orange' }`
  - `KendalaModal.onSubmit(reason: string, note: string, photos: DraftPhoto[]): Promise<boolean>`

- [ ] **Step 1: Tulis test gagal**: `uploadPending sends in order` (urutan panggilan = urutan foto); `uploadPending marks failed and continues` (foto ke-2 gagal 500 → status `failed`, foto ke-3 `done`); `uploadPending stops on 409` (`closed: true`, sisa tetap `pending`); `newDraftPhoto clientId matches pattern`.
- [ ] **Step 2: Jalankan** test frontend → FAIL.
- [ ] **Step 3: Implementasi** `laporanPhotos.ts` dan `PhotoPicker` (thumbnail + ✕, tombol Kamera dan Galeri; galeri `<input type="file" accept="image/*" multiple>` tanpa `capture`; tiap file dicek `isSupportedImageType` lalu `compressImage`; kamera gagal → sorot tombol Galeri).
- [ ] **Step 4: Alur kirim**: `POST /laporan` dengan foto pertama (`fotoUrl`, `fotoSumber`), lalu `uploadPending` untuk sisanya via `POST /laporan/:id/foto`; tampilkan "Mengunggah foto i dari n…"; foto `failed` → tombol "Coba lagi"; `closed` → toast "Inspeksi sudah ditutup, foto tidak bisa ditambahkan." Simpan foto yang belum terkirim di state halaman `unsentPhotos: { laporanId: number; photos: DraftPhoto[] }[]`.
- [ ] **Step 5: Kendala PPJ** memakai `PhotoPicker` (opsional) dengan alur yang sama.
- [ ] **Step 6: Modal Selesai**: bila `unsentPhotos` berisi foto belum `done`, tampilkan `showConfirm('Masih ada N foto laporan yang belum terkirim. Tetap selesaikan inspeksi?')` sebelum `handleStopTracking`.
- [ ] **Step 7: Jalankan** test, typecheck, lint frontend → PASS.
- [ ] **Step 8: Commit** `feat(ppj): banyak foto di laporan darurat dan kendala`.

### Task 5: Tampilan banyak foto (admin, QC, PPJ selesai)

**Files:**
- Create: `ppj-kai-frontend/src/components/common/LaporanPhotos.tsx`
- Modify: `ppj-kai-frontend/src/app/admin/page.tsx` (detail laporan ±baris 721–740 dan 1373), `ppj-kai-frontend/src/app/qc/page.tsx` (±baris 197, 523), `ppj-kai-frontend/src/components/admin/TaskDetailModal.tsx`, `ppj-kai-frontend/src/components/admin/PetugasHistory.tsx`, `ppj-kai-frontend/src/app/inspeksi/[id]/selesai/page.tsx`

**Interfaces:**
- Consumes: endpoint Task 3.
- Produces: `LaporanPhotos` props `{ laporanId: number; first: { data: string | null; sumber: string | null } | null; extra: { id: number; urutan: number; sumber: string | null }[]; source: 'admin' | 'ppj' }`. `source` menentukan URL (`/admin/emergency/:id/foto/:fotoId` atau `/laporan/:id/foto/:fotoId`). Bila `first.data` null dan `source === 'admin'`, ambil dari `/admin/emergency/:id/foto`.

- [ ] **Step 1: Implementasi** `LaporanPhotos`: deret thumbnail; foto tambahan dimuat saat terlihat (`IntersectionObserver`), cache per `fotoId` di komponen; ketuk → lightbox dengan tombol sebelumnya/berikutnya dan geser; badge "Dari galeri".
- [ ] **Step 2: Pasang** di lima lokasi; daftar laporan admin/QC menampilkan "+N foto" dari `_count.fotoLain`.
- [ ] **Step 3: Jalankan** typecheck, lint, build frontend → PASS. Cek manual dengan laporan 1 foto (data lama) dan 12 foto.
- [ ] **Step 4: Commit** `feat: tampilkan semua foto laporan di admin, QC, dan PPJ`.

### Task 6: Fungsi murni jeda dan rute bertitik putus

**Files:**
- Create: `shared/pause.ts`
- Modify: `shared/display.ts` (tambah `PAUSE_REASONS`)
- Test: `ppj-kai-frontend/test/pause.test.ts`

**Interfaces:**
- Consumes: `RoutePoint`, `MAX_STORED_ROUTE_POINTS`, `compactRoute` (`shared/route.ts`); `haversineMeters` (`shared/geo.ts`).
- Produces:
  - `export const PAUSE_REASONS = ['Hujan deras', 'Petir', 'Cuaca buruk lainnya', 'Kondisi tidak aman lainnya'] as const` (di `shared/display.ts`)
  - `export interface PauseInterval { pausedAt: number; resumedAt: number | null }` (ms)
  - `export function pausedMs(pauses: PauseInterval[], startMs: number, endMs: number): number`
  - `export function subtractPauses(gaps: { from: Date; to: Date }[], pauses: PauseInterval[], minMs: number): { from: Date; to: Date }[]`
  - `export function normalizeBreaks(value: unknown, routeLength: number): number[] | null` — array integer naik ketat, buang yang `<= 0` atau `>= routeLength`; bukan array → `null`; hasil kosong → `null`.
  - `export function compactRouteWithBreaks(route: RoutePoint[], breaks: number[], limit = MAX_STORED_ROUTE_POINTS): { route: RoutePoint[]; breaks: number[] }`
  - `export function splitRoute(route: RoutePoint[], breaks: number[]): RoutePoint[][]`
  - `export interface PauseSkip { fromIndex: number; toIndex: number; distanceM: number; durationMs: number | null; speedKmh: number | null }`
  - `export function routeSummary(route: RoutePoint[], breaks: number[], pauses?: PauseInterval[]): { recordedM: number; skippedM: number; skips: PauseSkip[] }`
  - `export interface RouteDraft { route: RoutePoint[]; breaks: number[]; breakPending: boolean }`
  - `export function appendRoutePoint(draft: RouteDraft, point: RoutePoint): RouteDraft`

Algoritma yang tidak ditentukan oleh signature:
- `subtractPauses`: untuk tiap celah, kurangi semua irisan jeda (jeda terbuka = sampai `to` celah); dari potongan sisa, simpan yang durasinya `>= minMs`.
- `compactRouteWithBreaks`: indeks hasil pemadatan dipetakan `round(i * (len - 1) / (limit - 1))` seperti `compactRoute`; break baru = indeks hasil pertama yang memetakan ke indeks asli `>= break`. Buang duplikat dan yang tidak sah.
- `routeSummary`: `skips[k]` = pasangan titik `(breaks[k] - 1, breaks[k])`. Jeda tertutup diurutkan menurut `pausedAt`; bila jumlahnya sama dengan jumlah break, `durationMs` dan `speedKmh = distanceM / durationMs * 3600` diisi, selain itu `null`.
- `appendRoutePoint`: bila `breakPending` dan rute tidak kosong, catat `breaks.push(route.length)` sebelum menambah titik, lalu `breakPending = false`.

- [ ] **Step 1: Tulis test gagal** dengan helper `line(from, to, n)`. Titik Lempuyangan `[-7.7898, 110.3756]`, Maguwo `[-7.7834, 110.4365]` (±6,7 km; pakai `haversineMeters` untuk menghitung km yang diharapkan, toleransi 1%):
  - `S1 routeSummary`: segmen km 0–1 lalu break lalu km 4–7; jeda 45 menit → `skippedM ≈ 3 km`, `recordedM ≈ total − 3 km`, `skips[0].speedKmh ≈ 4`.
  - `S2`: jeda sama tapi 6 menit → `speedKmh ≈ 30`.
  - `S3`: jeda dan lanjut di titik sama → `skippedM < 200`.
  - `S8`: dua break → `skips.length === 2`, `skippedM` = jumlah keduanya.
  - `S10`: rute 30.000 titik dengan break di 12.000 → setelah `compactRouteWithBreaks` (limit 20.000), break menunjuk titik pertama segmen kedua (koordinat sama dengan titik asli 12.000 atau titik pertama sesudahnya).
  - `S11`: `routeSummary(route, [])` → `recordedM` sama dengan penjumlahan haversine biasa, `skips` kosong.
  - `pausedMs`: mulai 08:00, jeda 08:15–09:00, akhir 10:00 → `2_700_000`; jeda terbuka 09:30 → dihitung sampai akhir.
  - `subtractPauses`: celah 08:14–09:01 dengan jeda 08:15–09:00, `minMs = 120000` → kosong; celah 08:00–08:20 dengan jeda 08:15–09:00 → satu celah 08:00–08:15.
  - `normalizeBreaks drops out-of-range`: `([0, 3, 3, 9, 2], 5)` → `[3]` (0 dibuang karena ≤ 0, 3 kedua dan 2 dibuang karena tidak naik ketat, 9 dibuang karena ≥ 5); `([1.5], 5)` → `null`; `('x', 5)` → `null`.
  - `S7 appendRoutePoint`: `breakPending` tetap sampai titik pertama diterima, lalu break = indeks titik itu.
- [ ] **Step 2: Jalankan** test frontend → FAIL.
- [ ] **Step 3: Implementasi** `shared/pause.ts` dan `PAUSE_REASONS`.
- [ ] **Step 4: Jalankan** → PASS; `typecheck` kedua modul → PASS.
- [ ] **Step 5: Commit** `feat(shared): perhitungan jeda dan rute bertitik putus`.

### Task 7: Jeda di backend

**Files:**
- Create: `ppj-kai-backend/prisma/migrations/20261209110000_tracking_pause/migration.sql`, `ppj-kai-backend/src/controllers/pause.controller.ts`, `ppj-kai-backend/src/lib/pause.ts`
- Modify: `ppj-kai-backend/prisma/schema.prisma`, `ppj-kai-backend/src/routes/tracking.routes.ts`, `ppj-kai-backend/src/controllers/tracking.controller.ts` (`getActiveTracking`, `stopTracking`, `forceStopTracking`, `createNearbyWarning`), `ppj-kai-backend/src/lib/telemetry.ts` (`loadGpsGaps`, `serverRoute`), `ppj-kai-backend/src/controllers/monitoring.controller.ts` (`getLivePositions`), `ppj-kai-backend/src/controllers/admin.controller.ts` (ekspor ulang bila perlu)
- Test: `ppj-kai-backend/src/controllers/pause.test.ts` (baru), `ppj-kai-backend/src/controllers/forceStop.test.ts`, `ppj-kai-backend/test/pause.test.ts` (integrasi baru)

**Interfaces:**
- Consumes: `pausedMs`, `subtractPauses`, `normalizeBreaks`, `compactRouteWithBreaks`, `PAUSE_REASONS` (Task 6); `lockTracking`, `forceStoppedError` (`lib/telemetry.ts`); `audit` (`lib/audit.ts`).
- Produces:
  - Prisma `TrackingPause` persis spec 5.5 dengan relasi `Tracking.pauses TrackingPause[]`; `Tracking.routeBreaks Json? @map("route_breaks")`.
  - `lib/pause.ts`: `loadPauses(db, trackingId: number): Promise<PauseInterval[]>`; `closeOpenPause(tx, trackingId: number, at: Date): Promise<void>` (set `resumedAt = max(at, pausedAt)`).
  - `POST /tracking/pause/:id` body `{ reason, note?, lat?, lng?, pausedAt?: number }` → `{ success, data: { id, pausedAt, resumedAt: null, reason } }`.
  - `POST /tracking/resume/:id` body `{ lat?, lng?, resumedAt?: number }` → `{ success, data: pause | null }`.
  - `GET /tracking/active/:tugasId` tambah `pauses: { pausedAt: string; resumedAt: string | null; reason: string }[]`.
  - `POST /tracking/stop/:id` terima `routeBreaks?: number[]`; tersimpan setelah `normalizeBreaks` + `compactRouteWithBreaks` bersama rute.
  - `serverRoute(db, trackingId)` mengembalikan `{ route: RoutePoint[]; breaks: number[] }` (break = indeks sampel pertama dengan `capturedAt > pausedAt` dari tiap jeda tertutup, bila ada sampel sebelumnya). Perbarui semua pemanggil.
  - `loadGpsGaps` memotong celah dengan jeda (`subtractPauses`, `TELEMETRY.GPS_GAP_MS`); tipe `SampleDb` diperluas menjadi `Pick<Prisma.TransactionClient, 'trackingSample' | 'trackingPause'>`.
  - `parseRoute(value, limit = MAX_STORED_ROUTE_POINTS)` di `shared/route.ts` mendapat parameter `limit`; stop memanggil `parseRoute(routePath, Infinity)` lalu `compactRouteWithBreaks`, supaya indeks break dari HP masih cocok sebelum dipadatkan.
  - Live: tiap item tambah `pause: { since: string; reason: string } | null`.

- [ ] **Step 1: Tulis migrasi SQL** (`tracking_pause` sesuai spec + `ALTER TABLE tracking ADD COLUMN route_breaks JSON NULL`, FK `ON DELETE CASCADE`, index `(tracking_id, resumed_at)`), perbarui schema, `npx prisma generate`.
- [ ] **Step 2: Tulis test unit gagal** (`pause.test.ts`, mock `$transaction` seperti `forceStop.test.ts`):
  - `pause is idempotent`: jeda terbuka ada → 200, tidak ada `create`.
  - `pausedAt is clamped`: `pausedAt` 1 jam di masa depan → disimpan `now`; sebelum `startTime` → disimpan `startTime`; sebelum `resumedAt` jeda sebelumnya → disimpan `resumedAt` itu.
  - `pause rejects unknown reason` → 400; catatan 501 karakter → 400.
  - `resume without open pause is no-op` → 200 `data: null`.
  - `pause after force stop is 409 TRACKING_FORCE_STOPPED`.
  - `stop subtracts paused time` (S1: mulai 08:00, jeda 08:15–09:00, stop 10:00 → `durasi: 4500`) dan menutup jeda terbuka.
  - Di `forceStop.test.ts`: `S6 force stop closes open pause and excludes it from durasi`.
  - `S9 serverRoute breaks from sample times`.
  - `warning skips paused recipients`: query penerima berisi `pauses: { none: { resumedAt: null } }`.
- [ ] **Step 3: Jalankan** `npm --prefix ppj-kai-backend test` → FAIL.
- [ ] **Step 4: Implementasi** controller, route (`requireRole('ppj')`), `lib/pause.ts`, perubahan stop/force-stop/active/warning/live/`loadGpsGaps`/`serverRoute`. Pause & resume memakai `lockTracking` dan `audit(tx, userId, 'tracking.pause' | 'tracking.resume', 'tracking', id, { reason })`.
- [ ] **Step 5: Tulis test integrasi** `test/pause.test.ts`: pause → live menampilkan `pause.reason`; pause dua kali → satu baris; resume dengan `resumedAt` dari HP; `POST /laporan` saat jeda diterima; stop saat jeda → jeda tertutup, `durasi` dikurangi; `routeBreaks` tersimpan; pause dengan `pausedAt` lampau (S4) diterima dan dijepit.
- [ ] **Step 6: Jalankan** test unit → PASS; integrasi bila DB audit tersedia → PASS.
- [ ] **Step 7: Commit** `feat(tracking): jeda inspeksi tanpa approval`.

### Task 8: Jeda di QC dan PDF

**Files:**
- Modify: `ppj-kai-backend/src/lib/qcReview.ts`, `ppj-kai-backend/src/controllers/qc.controller.ts`, `ppj-kai-backend/src/lib/inspectionReport.ts`, `ppj-kai-backend/src/lib/staticMap.ts`, `ppj-kai-backend/src/controllers/tugas.controller.ts`
- Test: `ppj-kai-backend/src/lib/qcReview.test.ts`, `ppj-kai-backend/src/lib/inspectionReport.test.ts`

**Interfaces:**
- Consumes: `routeSummary`, `splitRoute`, `PauseInterval` (Task 6); `loadPauses` (Task 7).
- Produces:
  - `QC_THRESHOLDS` tambah `PAUSE_MOVE_M: 200`, `PAUSE_SPEED_KMH: 12`, `PAUSE_LONG_MIN: 120`.
  - `QcFlag` tambah `'pindah_saat_jeda' | 'pindah_cepat_saat_jeda' | 'jeda_lama'`.
  - `ReviewInput` tambah `pauseSkips: { distanceM: number; speedKmh: number | null }[]` dan `pausedTotalMs: number`.
  - `export function reportRouteWithBreaks(tracking: { routePath: string | null; routeBreaks: unknown; startLat: number | null; startLong: number | null }): { route: LatLng[]; breaks: number[] }` (bila titik mulai ditambahkan di depan, semua break +1). `reportRoute` lama tetap ada untuk pemanggil lain.
  - `renderStaticMap(route, markers, { breaks?: number[] })`: segmen digambar biru, sambungan antar segmen digambar abu-abu putus-putus (`#9aa0a6`, `setLineDash([8, 6])`, lebar 3).
  - `ReportInput.tracking.pauses: { pausedAt: Date; resumedAt: Date | null; reason: string }[]`; `ReportInput.routeBreaks: number[]`.

- [ ] **Step 1: Tulis test gagal**: `qcReview.test.ts` — S1 (`pauseSkips: [{ distanceM: 3000, speedKmh: 4 }]`) → berisi `pindah_saat_jeda`, tidak berisi `pindah_cepat_saat_jeda`/`gps_hilang`; S2 (`speedKmh: 30`) → berisi keduanya; S3 (`distanceM: 150`) → tidak ada tanda jeda; `pausedTotalMs = 120 * 60_000` → `jeda_lama`. `inspectionReport.test.ts` — S1: sel "Jarak tempuh" memakai `recordedM`, ada teks "Tidak terekam saat jeda" dan bagian "Jeda inspeksi" berisi alasan "Hujan deras"; `reportRouteWithBreaks` menggeser break +1 saat titik mulai ditambahkan; S11 tanpa jeda → keluaran sama seperti sebelumnya.
- [ ] **Step 2: Jalankan** test backend → FAIL.
- [ ] **Step 3: Implementasi** tanda QC; `qc.controller` memuat jeda sesi selesai (satu query `trackingPause.findMany` untuk semua id); `longestGapSec` untuk sesi yang punya jeda dihitung dari `loadGpsGaps` (sudah memotong jeda), sesi lain tetap SQL; PDF ringkasan "Terekam X km · Tidak terekam saat jeda Y km (N jeda)" dan tabel jeda (mulai–lanjut, durasi, alasan, jarak berpindah); peta statis dengan `breaks`.
- [ ] **Step 4: Jalankan** test → PASS.
- [ ] **Step 5: Commit** `feat(qc,pdf): tanda dan ringkasan jeda inspeksi`.

### Task 9: Jeda di aplikasi PPJ

**Files:**
- Create: `ppj-kai-frontend/src/lib/pauseQueue.ts`, `ppj-kai-frontend/src/components/inspeksi/PauseSheet.tsx`, `ppj-kai-frontend/src/components/inspeksi/PausedScreen.tsx`
- Modify: `ppj-kai-frontend/src/hooks/useGPS.ts`, `ppj-kai-frontend/src/app/inspeksi/[id]/page.tsx`
- Test: `ppj-kai-frontend/test/pauseQueue.test.ts`

**Interfaces:**
- Consumes: `PAUSE_REASONS`, `pausedMs`, `appendRoutePoint`, `RouteDraft`, `compactRouteWithBreaks` (Task 6); endpoint Task 7.
- Produces:
  - `useGPS(enabled = true)`: `enabled === false` → watcher browser/native dilepas, `position` tetap nilai terakhir.
  - `export type PauseAction = { type: 'pause'; at: number; reason: string; note?: string; lat?: number; lng?: number } | { type: 'resume'; at: number; lat?: number; lng?: number }`
  - `export class PauseQueue { constructor(key: string, storage: Storage); actions: PauseAction[]; push(a: PauseAction): void; async flush(send: (a: PauseAction) => Promise<void>): Promise<'done' | 'retry' | 'closed'> }` — kirim berurutan, hapus yang terkirim, berhenti di gagal pertama (`retry`), HTTP 409 `TRACKING_FORCE_STOPPED` → kosongkan dan `closed`. `push` membuang `pause` bila aksi terakhir sudah `pause` (dan `resume` bila terakhir `resume`).
  - `export function currentPause(server: { pausedAt: string; resumedAt: string | null; reason: string }[], queued: PauseAction[]): { since: number; reason: string } | null`
  - Kunci localStorage: `pause_queue_v1:${baseURL}:${userId}:${trackingId}`; rute: simpan `{ trackingId, trackPath, routeBreaks }` di `STORAGE_KEY` yang ada.

- [ ] **Step 1: Tulis test gagal**: `queue sends in order`; `queue keeps remaining on failure` (`retry`, aksi tersisa tetap); `queue drops duplicate pause`; `queue stops on force-stop` (`closed`); `S4 currentPause from queued pause while offline`; `S5 currentPause from server after reload` (jeda terbuka di server, antrean kosong).
- [ ] **Step 2: Jalankan** test frontend → FAIL.
- [ ] **Step 3: Implementasi** `PauseQueue`, `currentPause`, `useGPS(enabled)`.
- [ ] **Step 4: Halaman PPJ**:
  - Tombol **Jeda** di samping "Selesai Inspeksi".
  - `PauseSheet`: alasan `PAUSE_REASONS` sekali ketuk, catatan opsional (≤ 500), tombol "Jeda Sekarang".
  - Saat jeda: `push(pause)`, `useGPS(false)`, timer berhenti, polling jadwal kereta & warning berhenti, `TelemetryCard` tetap terpasang (antrean lama tetap tersinkron), tombol Selesai disembunyikan, `flush` dicoba segera dan setiap 10 detik / event `online`.
  - `PausedScreen` sesuai sketsa spec 5.5 (status "tersimpan di server ✓" / "menunggu sinyal…"), tombol "Lanjutkan Inspeksi" dan "Laporan Darurat".
  - Lanjutkan: `push(resume)`, GPS menyala, `breakPending = true`; rute pakai `appendRoutePoint`; saat titik pertama tiba dan > 200 m dari titik jeda → `showConfirm('Anda ±X km dari titik jeda. Bagian ini tercatat tidak diinspeksi.')` (informasi, tanpa membatalkan).
  - Waktu tampil: `elapsed = (now − start − pausedMs(pauses, start, now)) / 1000`.
  - Restore (`fetchTugasDetail`): gabungkan `pauses` dari `/tracking/active` dan antrean → bila ada jeda, langsung tampil `PausedScreen` dengan GPS mati.
  - Stop: kirim `routePath` + `routeBreaks` dari `compactRouteWithBreaks`; antrean jeda di-`flush` dulu.
  - Angka "Jarak" di panel = `routeSummary(...).recordedM`.
- [ ] **Step 5: Jalankan** test, typecheck, lint frontend → PASS.
- [ ] **Step 6: Commit** `feat(ppj): tombol jeda yang tetap jalan tanpa sinyal`.

### Task 10: Peta dan tampilan jeda (PPJ, admin, QC)

**Files:**
- Modify: `ppj-kai-frontend/src/components/map/DynamicMap.tsx`, `ppj-kai-frontend/src/app/inspeksi/[id]/selesai/page.tsx`, `ppj-kai-frontend/src/components/admin/TaskDetailModal.tsx`, `ppj-kai-frontend/src/components/admin/TelemetryDetail.tsx`, `ppj-kai-frontend/src/components/admin/LiveSpeedList.tsx`, `ppj-kai-frontend/src/components/map/AdminMap.tsx`, `ppj-kai-frontend/src/app/admin/page.tsx`, `ppj-kai-frontend/src/app/qc/page.tsx`, `ppj-kai-backend/src/controllers/tugas.controller.ts` (`getTugasById` sertakan `pauses`, `routeBreaks`), `ppj-kai-backend/src/controllers/assignment.controller.ts` (`getAdminTugasById` sertakan `pauses`)

**Interfaces:**
- Consumes: `splitRoute`, `routeSummary` (Task 6); `pause` di live positions, `pauses`/`routeBreaks` di detail (Task 7).
- Produces: `DynamicMap` prop baru `routeBreaks?: number[]` dan `pauseLabels?: string[]` (label per ruas jeda, contoh `'Jeda 14:05–14:50 · tidak diinspeksi'`).

- [ ] **Step 1: `DynamicMap`**: `splitRoute` → tiap segmen `buildRailAlignedTrack` terpisah, biru seperti sekarang; ruas jeda (titik akhir segmen k → titik awal segmen k+1) abu-abu putus-putus (`dashArray: '8 6'`, `color: '#9aa0a6'`), diselaraskan ke rel dengan `buildRailAlignedTrack([P, R], railwaySegments)` bila menghasilkan > 2 titik, selain itu lurus; tooltip label; penanda ⏸ di P dan ▶ di R.
- [ ] **Step 2: Halaman selesai PPJ dan `TaskDetailModal`**: ringkasan "Terekam X km · Tidak terekam saat jeda Y km (N jeda)" dan daftar jeda (jam mulai–lanjut, durasi, alasan, jarak berpindah). `TelemetryDetail` tidak menampilkan celah GPS yang tertutup jeda (sudah dipotong server) dan menampilkan baris jeda.
- [ ] **Step 3: Live admin/QC**: badge "Dijeda · {reason} · sejak HH:MM" di `LiveSpeedList` dan popup marker `AdminMap`; badge ini menggantikan status "data kedaluwarsa"/"tidak ada sinyal" untuk PPJ tersebut.
- [ ] **Step 4: Jalankan** typecheck, lint, build frontend dan test backend → PASS.
- [ ] **Step 5: Cek manual S1** di browser (mode bypass, posisi diganti lewat DevTools Sensors): peta biru–abu putus-putus–biru, angka jarak tidak memasukkan ruas jeda, admin melihat badge "Dijeda".
- [ ] **Step 6: Commit** `feat: tampilkan ruas jeda di peta dan detail tugas`.

### Task 11: Dokumentasi dan verifikasi akhir

**Files:**
- Modify: `AGENTS.md`, `docs/MIGRATIONS.md`, `docs/TELEMETRY.md`

- [ ] **Step 1: Dokumentasi**: `AGENTS.md` — jeda (tabel `tracking_pause`, status tetap `started`, tanpa approval, `route_breaks`), foto tanpa batas (`laporan_foto`, unggah per foto, sumber foto). `MIGRATIONS.md` — bagian "Foto laporan dan jeda inspeksi (revisi 09-12-2026)" dengan dua migrasi. `TELEMETRY.md` — celah GPS dipotong jeda; tanda QC baru dan ambangnya.
- [ ] **Step 2: Jalankan** `npm run verify` di root → semua PASS.
- [ ] **Step 3: Integrasi** (bila DB audit ada): `prisma migrate deploy` ke `ppj_audit*`, lalu `npm --prefix ppj-kai-backend run test:db` → PASS.
- [ ] **Step 4: Daftar uji manual di HP Android** (aplikasi PPJ), catat hasilnya untuk pemilik proyek: galeri dari absensi, Laporan Darurat, Kendala PPJ; izin kamera ditolak lalu pilih galeri; S1 (jeda → berjalan → HP mati → lanjut jauh); S4 (jeda tanpa sinyal); S5 (tutup aplikasi saat jeda).
- [ ] **Step 5: Commit** `docs: jeda inspeksi dan foto laporan`.

---

## Pemetaan skenario spec bagian 6 → test

| Skenario | Test |
|---|---|
| S1, S2, S3, S8, S10, S11 | Task 6 (`pause.test.ts`), Task 8 (`qcReview.test.ts`, `inspectionReport.test.ts`) |
| S1 durasi | Task 7 `stop subtracts paused time` |
| S4, S5 | Task 9 `pauseQueue.test.ts`, Task 7 integrasi, manual Task 11 |
| S6 | Task 7 `forceStop.test.ts` |
| S7 | Task 6 `appendRoutePoint` |
| S9 | Task 7 `serverRoute breaks from sample times` |
| S12 | Task 3 integrasi, Task 4 `uploadPending` |
