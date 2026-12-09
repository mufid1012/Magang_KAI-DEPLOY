# Revisi PPJ: foto absensi/temuan dan jeda inspeksi

Tanggal: 2026-12-09 · Status: draft, menunggu persetujuan pemilik proyek

## 1. Latar belakang dan tujuan

Masukan dari lapangan untuk aplikasi PPJ (halaman `/inspeksi/[id]`):

1. **Foto absensi sering ditolak karena terlalu besar.** Server menolak foto lebih dari 7.000.000 karakter
   base64 (`ppj-kai-backend/src/lib/photo.ts`), sedangkan foto galeri HP dikirim apa adanya (6–12 MB).
2. **Laporan temuan/kendala hanya bisa berisi satu foto.** PPJ perlu melampirkan beberapa foto.
3. **Kamera di aplikasi kadang gagal**, jadi PPJ perlu memilih foto dari galeri untuk foto absensi
   dan foto temuan. Foto absensi sudah punya tombol galeri; foto temuan belum.
4. **PPJ perlu menjeda inspeksi tanpa approval admin.** Saat hujan deras, petir, atau cuaca buruk,
   HP harus dimatikan demi keselamatan. Menunggu approval admin justru membahayakan.

Hasil yang diharapkan: PPJ tidak pernah gagal mengirim foto karena ukuran, bisa melampirkan beberapa
foto, tetap bisa melapor walau kamera gagal, dan bisa berteduh dengan aman tanpa merusak data inspeksi.

## 2. Sasaran, bukan sasaran, anti-sasaran

**Sasaran**
- Semua foto PPJ dikompres di HP sebelum dikirim.
- Laporan Darurat dan Kendala PPJ menerima foto **tanpa batas jumlah**, dari kamera atau galeri.
- PPJ bisa menjeda dan melanjutkan inspeksi sendiri, juga saat sinyal hilang.
- Bagian jalur yang dilewati selama jeda **tidak** dihitung sebagai jarak inspeksi dan terlihat jelas
  sebagai "tidak diinspeksi" bagi admin, KUPT, dan QC.

**Bukan sasaran**
- Approval admin untuk jeda.
- Jeda otomatis (misalnya dari data cuaca).
- Antrean offline untuk laporan baru (tetap online-first sesuai AGENTS.md).
- Perubahan APK Android (situs dimuat dari server; pemilih file bawaan Android sudah membuka galeri).
- Perubahan default bypass testing.

**Anti-sasaran** (gagal walau "jalan")
- Ruas yang dilewati saat jeda tampak sudah diinspeksi di peta, angka jarak, atau PDF.
- Tombol jeda gagal saat tidak ada sinyal, atau PPJ harus menunggu server sebelum boleh mematikan HP.
- Laporan Darurat tidak bisa dikirim saat sedang jeda.
- Data lama (laporan satu foto, tracking tanpa jeda) tampil rusak atau berubah.
- PPJ yang sedang jeda dihentikan paksa admin hanya karena dianggap "hilang".

## 3. Batasan dari proyek

- Pertahankan aturan AGENTS.md: transaksi/claim bersyarat, `lockTracking` sebelum membaca state,
  taskGuards, force-stop (`TRACKING_FORCE_STOPPED`), scope akses per role, kompatibilitas `resolveTugasStatus`.
- Mode normal tetap mewajibkan foto akhir, tanda tangan, dan radius 500 m saat selesai; bypass tetap melewatinya.
- Batas body JSON 10 MB (`app.ts`) dan batas per foto 7 MB tetap.
- Migrasi hanya menambah tabel/kolom; tidak menghapus atau memindah data (lihat `docs/MIGRATIONS.md`).
- Tampilan dan navigasi Super Admin tidak didesain ulang; cukup menambah informasi.

## 4. Pendekatan yang dipertimbangkan

### 4.1 Status jeda
| Pendekatan | Untung/rugi | Keputusan |
|---|---|---|
| **A. Tabel `tracking_pause`, status tracking tetap `started`** | Semua guard lama (taskGuards, force-stop, restore sesi, laporan) tetap berlaku tanpa diubah. Status jeda = ada baris jeda yang belum ditutup. | **Dipilih** (keputusan Claude) |
| B. Status tracking baru `paused` | Harus menyentuh setiap query `status: 'started'` (update, stop, laporan, force-stop, live, warning, guard). Risiko regresi tinggi. | Ditolak |

### 4.2 Menandai ruas jeda pada rute
| Pendekatan | Untung/rugi | Keputusan |
|---|---|---|
| **A. Kolom `route_breaks` (indeks titik) dikirim bersama `routePath`** | Rute lama tetap array datar; rute dan penandanya berasal dari sumber yang sama di HP. Untuk rute cadangan server, penanda dihitung dari waktu sampel vs jeda. | **Dipilih** (keputusan Claude) |
| B. Hanya dari waktu sampel di server | `routePath` dari HP tidak punya stempel waktu, jadi tidak bisa dipetakan. | Ditolak |
| C. Ubah format `routePath` menjadi array segmen | Merusak data dan pembaca lama (`parseRoute`, PDF, halaman selesai). | Ditolak |

### 4.3 Penyimpanan banyak foto
| Pendekatan | Untung/rugi | Keputusan |
|---|---|---|
| **A. Foto pertama tetap di `laporan.foto`, foto ke-2 dst. di tabel `laporan_foto`** | Tanpa migrasi data; pembaca lama tetap menampilkan foto pertama. | **Dipilih** (keputusan Claude) |
| B. Semua foto di tabel baru + pindahkan data lama | Lebih rapi, tapi migrasi data LongText besar di produksi. | Ditolak |
| C. Array JSON di `laporan.foto` | Merusak semua pembaca lama. | Ditolak |

### 4.4 Mengirim foto tanpa batas jumlah
Body request dibatasi 10 MB, jadi foto tanpa batas tidak bisa dikirim dalam satu request.

| Pendekatan | Untung/rugi | Keputusan |
|---|---|---|
| **A. Buat laporan dengan foto pertama, lalu unggah foto berikutnya satu per satu** | Tiap request kecil (±1,2 MB); satu foto gagal tidak menggagalkan laporan dan bisa dicoba ulang. | **Dipilih** (keputusan Claude) |
| B. Satu request berisi semua foto | Gagal begitu total foto > 10 MB (±8 foto). | Ditolak |
| C. Naikkan batas body | Request besar mudah gagal di sinyal lapangan yang lemah; tetap ada batas. | Ditolak |

## 5. Rancangan

### 5.1 Kompres foto (frontend saja)

- Util baru `ppj-kai-frontend/src/lib/imageCompress.ts`:
  `compressImage(source: File | string): Promise<string>` mengembalikan data URL JPEG.
  - Sisi terpanjang maksimal 1600 px; kualitas mulai 0.8, turun bertahap sampai 0.5.
  - Target ≤ 1.200.000 karakter. Jika masih lebih besar pada kualitas 0.5, perkecil sisi ke 1280 lalu 1024 px.
  - Hormati orientasi EXIF (pakai `createImageBitmap(file, { imageOrientation: 'from-image' })`, fallback `<img>`).
  - Jika gambar tidak bisa didekode (misalnya HEIC di browser tertentu), lempar error dengan pesan
    "Format foto tidak didukung. Pilih foto JPG/PNG atau ambil dengan kamera."
- Dipakai di: `useCamera` (hasil capture), galeri foto awal, galeri foto akhir, foto Laporan Darurat, foto Kendala PPJ.
- Backend tidak berubah. Pesan 413 lama tetap ada sebagai pengaman.

### 5.2 Sumber foto (kamera/galeri)

Karena galeri dibuka untuk mengatasi kamera yang gagal, foto galeri tetap diterima, tetapi asalnya dicatat
supaya admin/QC tahu foto itu tidak diambil langsung di lokasi. (Keputusan Claude; bisa dihapus jika tidak perlu.)

- Kolom baru nullable `VARCHAR(10)` bernilai `kamera` | `galeri`:
  `tracking.foto_awal_sumber`, `tracking.foto_selesai_sumber`, `laporan.foto_sumber`, `laporan_foto.sumber`.
- Nilai `null` = data lama/tidak diketahui; tidak ditampilkan badge.
- Admin/QC (detail tugas, riwayat petugas, laporan) dan PDF menampilkan label kecil "Dari galeri" pada foto galeri.

### 5.3 Pemilih foto bersama

Komponen baru `ppj-kai-frontend/src/components/inspeksi/PhotoPicker.tsx`, dipakai Laporan Darurat dan Kendala PPJ:

```
Foto (7)
[ foto1 ✕ ] [ foto2 ✕ ] … [ foto7 ✕ ] [ + Kamera ] [ + Galeri ]
```

- Props: `photos`, `onChange`, `facingMode`. Tidak ada batas jumlah.
- Tombol Kamera memakai `useCamera`; tombol Galeri memakai `<input type="file" accept="image/*" multiple>`
  tanpa atribut `capture`, sehingga Android menampilkan galeri.
- Jika kamera gagal dibuka, toast: "Kamera tidak dapat dibuka. Gunakan tombol Galeri." dan tombol Galeri disorot.
- Foto disimpan sebagai data URL hasil kompres (±1,2 MB per foto) di memori halaman sampai laporan terkirim.
- Foto absensi tetap satu foto; tombol galeri yang sudah ada dipertahankan dan ikut dikompres serta dicatat sumbernya.
  Pesan gagal kamera yang sama dipakai di modal absensi.

### 5.4 Banyak foto per laporan

**Database** (migrasi baru)
```prisma
model LaporanFoto {
  id        Int      @id @default(autoincrement())
  laporanId Int      @map("laporan_id")
  urutan    Int                       // 2, 3, …; foto ke-1 ada di laporan.foto
  foto      String   @db.LongText
  sumber    String?  @db.VarChar(10)
  clientId  String   @map("client_id") @db.VarChar(40)
  laporan   Laporan  @relation(fields: [laporanId], references: [id], onDelete: Cascade)
  createdAt DateTime @default(now()) @map("created_at")
  @@unique([laporanId, clientId])
  @@map("laporan_foto")
}
```

**API**
- `POST /laporan` tetap seperti sekarang: `fotoUrl` (foto pertama, boleh kosong) ditambah `fotoSumber?`.
  Respons memuat `id` laporan.
- Baru: `POST /laporan/:id/foto` body `{ foto, sumber }`, satu foto per request, lolos `checkPhoto`.
  - Hanya PPJ pemilik laporan, dan hanya selama tracking laporan itu masih `started`
    (foto tidak bisa ditambah setelah inspeksi selesai, supaya laporan yang sudah di-approve tidak berubah).
  - `urutan` diberikan server (maks. urutan + 1) di dalam transaksi.
  - Idempoten lewat `clientId` (string acak dari HP, unik per laporan): kirim ulang foto yang sama tidak membuat duplikat.
    Simpan di kolom `laporan_foto.client_id VARCHAR(40)` dengan unique `(laporan_id, client_id)`.
  - Tidak ada batas jumlah. Rate limiter `uploadLimiter` tetap dipakai.
- Admin/QC:
  - `GET /admin/emergency/:id/foto` tetap mengembalikan `{ foto }` (foto pertama) untuk klien lama,
    ditambah `fotoLain: [{ id, sumber }]` (tanpa isi foto).
  - Baru: `GET /admin/emergency/:id/foto/:fotoId` mengembalikan isi satu foto. Scope sama seperti endpoint foto sekarang.
  - Halaman PPJ yang membaca laporannya sendiri (halaman selesai) memakai pola daftar + isi per foto yang sama.

**Alur kirim di HP**
1. Tekan Kirim → buat laporan dengan foto pertama.
2. Foto berikutnya diunggah berurutan dengan progres "Mengunggah foto 3 dari 7…".
3. Foto yang gagal ditandai dan bisa dicoba ulang dengan satu tombol. Laporan sudah tersimpan walau ada foto yang gagal.
4. Selama masih ada foto yang belum terkirim, tombol Selesai Inspeksi menampilkan peringatan
   "Masih ada N foto laporan yang belum terkirim" dan meminta konfirmasi.

**Tampilan**
- PPJ: Laporan Darurat dan Kendala PPJ memakai `PhotoPicker`. Kendala PPJ: foto opsional.
- Admin/QC (`TaskDetailModal`, `PetugasHistory`, `IncidentsView`) dan halaman selesai PPJ: thumbnail dimuat
  bertahap saat terlihat, ketuk untuk memperbesar, geser untuk foto berikutnya.
- PDF (`inspectionReport.ts`): semua foto temuan dicetak dalam grid 3 kolom di bawah rincian temuan,
  bisa berlanjut ke halaman berikutnya. Foto galeri diberi label kecil.

**Catatan kapasitas:** tiap foto ±1,2 MB di database. Tanpa batas jumlah, ukuran tabel `laporan_foto` perlu dipantau.
Tidak ada pembersihan otomatis dalam revisi ini.

### 5.5 Jeda inspeksi

#### Database (migrasi baru)
```prisma
model TrackingPause {
  id         Int       @id @default(autoincrement())
  trackingId Int       @map("tracking_id")
  pausedAt   DateTime  @map("paused_at")
  resumedAt  DateTime? @map("resumed_at")
  reason     String    @db.VarChar(100)
  note       String?   @db.VarChar(500)
  pauseLat   Float?    @map("pause_lat")
  pauseLng   Float?    @map("pause_lng")
  resumeLat  Float?    @map("resume_lat")
  resumeLng  Float?    @map("resume_lng")
  tracking   Tracking  @relation(fields: [trackingId], references: [id], onDelete: Cascade)
  createdAt  DateTime  @default(now()) @map("created_at")
  @@index([trackingId, resumedAt])
  @@map("tracking_pause")
}
```
Ditambah kolom `tracking.route_breaks JSON NULL`: array indeks titik `routePath` yang memulai segmen baru setelah jeda.

Alasan jeda (konstanta di `shared/display.ts`): `Hujan deras`, `Petir`, `Cuaca buruk lainnya`, `Kondisi tidak aman lainnya`.

#### API (role `ppj`, pemilik sesi, tanpa approval)
- `POST /tracking/pause/:id` body `{ reason, note?, lat?, lng?, pausedAt? }`
  - Ambil `lockTracking`. Jika sudah ada jeda terbuka, kembalikan jeda itu (200, idempoten).
  - `pausedAt` dari HP (untuk jeda yang terkirim terlambat) dibatasi ke `[max(startTime, resumedAt jeda terakhir), now]`.
  - Audit `tracking.pause`.
- `POST /tracking/resume/:id` body `{ lat?, lng?, resumedAt? }`
  - Tutup jeda terbuka; `resumedAt` dibatasi ke `[pausedAt, now]`. Tanpa jeda terbuka: 200 tanpa perubahan.
  - Audit `tracking.resume`.
- Sesi yang sudah dihentikan paksa: balas 409 `TRACKING_FORCE_STOPPED` seperti endpoint lain.
- `GET /tracking/active/:tugasId` ditambah `pauses: [{ pausedAt, resumedAt, reason }]` dan `routeBreaks`.
- `POST /tracking/stop/:id` menerima `routeBreaks?: number[]` (naik, unik, dalam rentang rute).
  Jeda yang masih terbuka ditutup pada waktu stop.
- Force-stop: jeda terbuka ditutup pada `endTime` (tidak lebih awal dari `pausedAt`).
- Laporan Darurat dan Kendala PPJ tetap boleh dikirim saat jeda.
- `createNearbyWarning`: PPJ yang sedang jeda tidak dipilih sebagai penerima (posisinya basi).

#### Perhitungan (fungsi murni di `shared/pause.ts`, dipakai backend dan frontend)
- `pausedMs(pauses, start, end)`: total waktu jeda yang beririsan dengan `[start, end]`; jeda terbuka dihitung sampai `end`.
- **Durasi** saat stop dan force-stop = `(end − start) − pausedMs`. Timer PPJ memakai rumus yang sama.
- `subtractPauses(gaps, pauses, minMs)`: potong celah GPS dengan rentang jeda; sisa di bawah `minMs` dibuang.
  Dipakai `loadGpsGaps` (detail telemetri, PDF) dan perhitungan `longestGapSec` QC
  (untuk sesi yang punya jeda, hitung di JS dari sampel; sesi tanpa jeda tetap memakai query SQL sekarang).
- `routeLength(route, breaks)`: pasangan titik yang melintasi indeks break tidak dihitung.
  Dipakai angka "Jarak" PPJ, halaman selesai, `routeLengthKm` PDF, dan detail admin jika menghitung jarak.
- `compactRoute` versi baru memetakan ulang indeks break secara proporsional saat rute dipadatkan (>20.000 titik).
- `serverRoute` (rute cadangan) mengembalikan juga break: titik pertama dengan `capturedAt > pausedAt`
  setelah setiap jeda menjadi indeks break.

#### Ringkasan jejak per sesi
Fungsi murni `routeSummary(route, breaks, pauses)` di `shared/pause.ts` menghasilkan:
- `jarakTerekamM`: jumlah panjang segmen yang terekam (tanpa ruas jeda).
- `ruasJeda[]`: per jeda `{ dariTitik, keTitik, jarakM, durasiMs, kecepatanKmh }`, dengan `jarakM` = jarak garis lurus
  titik terakhir sebelum jeda ke titik pertama setelah lanjut, dan `kecepatanKmh = jarakM / durasi jeda`.
- `jarakTidakTerekamM`: jumlah `jarakM` semua ruas jeda.

Ringkasan ini tampil di layar selesai PPJ, detail tugas admin/QC, dan PDF:
"Terekam 4,0 km · Tidak terekam saat jeda 3,0 km (1 jeda)".

#### Peta: ruas jeda bukan anomali, tapi ditandai
- Segmen terekam digambar biru seperti sekarang, diselaraskan ke rel per segmen.
- Ruas jeda digambar **abu-abu putus-putus**, juga diselaraskan ke rel di antara titik jeda (P) dan titik lanjut (R)
  bila geometri rel tersedia; jika tidak, garis lurus putus-putus. Label: "Jeda 14:05–14:50 · tidak diinspeksi".
- Penanda ⏸ di P dan ▶ di R.
- Berlaku di peta PPJ (aktif dan selesai), peta detail admin/QC, dan peta statis PDF.

#### QC
- `pindah_saat_jeda`: ada ruas jeda dengan `jarakM > 200 m`. Artinya ada ruas yang tidak diinspeksi; ini informasi
  untuk ditinjau, bukan kesalahan data.
- `pindah_cepat_saat_jeda` (anomali): ada ruas jeda dengan `jarakM > 200 m` **dan** `kecepatanKmh > 12`
  (sama dengan `TELEMETRY.REVIEW_KMH`). Kemungkinan PPJ naik kendaraan saat jeda.
- `jeda_lama`: total jeda ≥ 120 menit.
- Celah GPS selama jeda tidak menghasilkan `gps_hilang`; mesin kecepatan tidak menghasilkan `kecepatan_tinggi`
  dari lompatan jeda (celah > 12 detik me-reset jendela, sudah begitu di `shared/telemetry.ts`).

#### Frontend PPJ
- `useGPS(enabled = true)`: saat `false`, watcher browser/native dilepas (notifikasi Android ikut hilang).
- Panel aktif mendapat tombol **Jeda** di samping **Selesai Inspeksi**.
- Lembar jeda: pilih alasan sekali ketuk, catatan opsional, tombol besar "Jeda Sekarang".
- Saat ditekan, langsung (tanpa menunggu server): GPS mati, timer berhenti, layar jeda tampil.
  Aksi `pause`/`resume` disimpan di localStorage (kunci per API, akun, dan tracking) lalu dikirim berurutan
  begitu ada koneksi, dengan stempel waktu dari HP.
- Layar jeda:
  ```
  ⏸ Inspeksi Dijeda
  Sejak 14:05 WIB · Hujan deras
  Aman untuk mematikan HP. Buka aplikasi lagi lalu tekan Lanjutkan.
  [ Lanjutkan Inspeksi ]      [ Laporan Darurat ]
  Status: tersimpan di server ✓  /  menunggu sinyal…
  ```
- Selama jeda: polling jadwal kereta dan warning terdekat berhenti; tombol Selesai disembunyikan
  (PPJ menekan Lanjutkan dulu karena selesai butuh posisi GPS untuk radius titik akhir).
- Lanjutkan: GPS menyala; titik pertama memulai segmen baru. Jika titik pertama > 200 m dari titik jeda,
  tampil konfirmasi: "Anda ±1,0 km dari titik jeda. Bagian ini tercatat tidak diinspeksi." (informasi, tidak memblokir).
- Aplikasi dibuka ulang saat jeda: dari `/tracking/active` (dan antrean lokal) langsung tampil layar jeda.
- `trackPath` dan `routeBreaks` disimpan bersama di localStorage, lalu dikirim saat stop.
- `DynamicMap` menggambar segmen dan ruas jeda sesuai bagian "Peta" di atas. Angka "Jarak" di panel PPJ = `jarakTerekamM`.

#### Admin, KUPT, QC
- `GET /admin/live-positions` menambah `pause: { since, reason } | null`. Peta pantau dan daftar Live menampilkan
  badge "Dijeda · Hujan deras · sejak 14:05". Badge ini menggantikan status "tidak ada sinyal".
- Detail tugas (`TaskDetailModal`, `TelemetryDetail`): daftar jeda (jam mulai–lanjut, durasi, alasan, jarak berpindah).
- PDF: bagian ringkas "Jeda inspeksi" (jumlah, total durasi, rincian, jarak tidak terekam) dan ruas jeda di peta statis.
- QC (`qcReview.ts`): ambang baru `PAUSE_MOVE_M: 200`, `PAUSE_SPEED_KMH: 12`, `PAUSE_LONG_MIN: 120`
  untuk tanda pada bagian "QC" di atas. Label tanda baru ditambahkan di tampilan QC.

## 6. Pemeriksaan skenario jeda

Setiap skenario di bawah wajib punya test (unit untuk perhitungan, integrasi MySQL untuk alur API) dan
diperiksa manual di HP. Rute contoh: **Sta. Lempuyangan → Sta. Maguwo, ±7 km**, PPJ berjalan ±4 km/jam.

| # | Kejadian | Hasil yang diharapkan |
|---|---|---|
| S1 | Jalan 1 km, jeda (hujan), PPJ **tetap berjalan** dengan HP mati, buka HP **3 km** dari titik jeda setelah 45 menit, lanjut sampai Maguwo | Peta: biru km 0–1, abu-abu putus-putus km 1–4 berlabel jeda, biru km 4–7. Terekam ±4 km, tidak terekam ±3 km. Durasi tidak menghitung 45 menit jeda. Tanda QC: `pindah_saat_jeda` saja (kecepatan saat jeda ±4 km/jam). **Tidak** ada `kecepatan_tinggi`, `gps_hilang`, atau titik "jump". Selesai di Maguwo tetap lolos radius 500 m. |
| S2 | Sama seperti S1, tetapi 3 km ditempuh dalam 6 menit | Sama seperti S1, ditambah anomali `pindah_cepat_saat_jeda` (±30 km/jam). |
| S3 | Jeda lalu lanjut di tempat yang sama (< 200 m) | Garis jeda pendek tetap digambar; tidak ada tanda QC jeda; tidak ada konfirmasi jarak saat lanjut. |
| S4 | Jeda saat **tanpa sinyal**, HP mati, dibuka lagi di lokasi ber-sinyal | Jeda dan lanjut terkirim berurutan dengan waktu dari HP; hasil sama seperti S1. Admin melihat "Dijeda" baru setelah jeda terkirim. |
| S5 | Aplikasi ditutup/dimuat ulang saat jeda | Layar jeda langsung tampil; timer tetap berhenti; GPS tetap mati sampai Lanjutkan. |
| S6 | Admin menghentikan paksa saat PPJ jeda | Jeda ditutup pada waktu akhir sesi; durasi tidak menghitung jeda; HP menerima `TRACKING_FORCE_STOPPED` saat lanjut. |
| S7 | Setelah lanjut, GPS belum dapat fix akurat beberapa menit | Titik pertama yang diterima tetap memulai segmen baru; menit tanpa fix setelah lanjut dihitung `gps_hilang` seperti biasa (bukan jeda). |
| S8 | Dua kali jeda dalam satu sesi (km 1→2 dan km 5→5) | Dua ruas jeda di peta; ringkasan "2 jeda"; jarak tidak terekam = jumlah keduanya. |
| S9 | Rute HP hilang (data lokal terhapus), selesai memakai rute server | Break dihitung dari waktu sampel server; hasil peta dan jarak sama seperti S1. |
| S10 | Rute panjang > 20.000 titik dengan jeda | Indeks break tetap menunjuk segmen yang benar setelah rute dipadatkan. |
| S11 | Tracking lama tanpa jeda | Peta, jarak, durasi, tanda QC, dan PDF sama persis seperti sebelum revisi. |
| S12 | Laporan Darurat dengan 12 foto dikirim saat jeda | Laporan tersimpan; 12 foto terunggah satu per satu; satu foto gagal bisa dicoba ulang tanpa duplikat. |

## 7. Data lama dan kompatibilitas

- `route_breaks` null = tidak ada jeda; semua perhitungan sama seperti sekarang.
- Laporan tanpa `laporan_foto` tetap tampil satu foto; `foto_sumber` null = tanpa badge.
- Klien PPJ lama yang masih terbuka tetap bisa mengirim `fotoUrl` dan stop tanpa `routeBreaks`.

## 8. Pengujian

- Semua skenario S1–S12 di bagian 6.
- Unit: `compressImage` (ukuran, orientasi, format gagal), `pausedMs`, `subtractPauses`, `routeSummary`,
  `compactRoute` dengan break, validasi `routeBreaks`, tanda QC baru.
- Integrasi MySQL (`ppj_audit*`): pause/resume idempoten, waktu terlambat dibatasi, warning tidak dikirim ke PPJ
  yang jeda, unggah foto idempoten (`clientId`), unggah foto ditolak setelah tracking selesai atau oleh PPJ lain.
- Manual di HP Android (aplikasi PPJ): galeri terbuka dari Laporan Darurat, Kendala PPJ, dan absensi;
  kamera sengaja ditolak izinnya lalu pilih dari galeri; skenario S1, S4, S5 di lapangan.
- `npm run verify`; perbarui `AGENTS.md`, `docs/MIGRATIONS.md`, dan `docs/TELEMETRY.md`.

## 9. Urutan pengerjaan

1. Kompres foto + sumber foto + galeri (5.1–5.3).
2. Banyak foto per laporan (5.4).
3. Jeda inspeksi (5.5), backend dulu lalu frontend PPJ, kemudian admin/QC dan PDF.

Masing-masing commit terpisah.

## 10. Keputusan

Dari pemilik proyek:
- Foto temuan **tanpa batas jumlah**.
- Jeda **tanpa approval admin**.
- Jejak setelah lanjut tetap tercatat; ruas yang dilewati saat jeda harus terlihat jelas dan diperiksa (bagian 6).

Keputusan Claude yang perlu dicek:
1. Foto dikirim satu per satu setelah laporan dibuat; foto tidak bisa ditambah setelah inspeksi selesai.
2. Foto Kendala PPJ opsional.
3. Foto galeri diterima tetapi diberi label "Dari galeri" bagi admin/QC dan di PDF.
4. Jeda tanpa batas durasi; QC diberi tanda jika total jeda ≥ 2 jam.
5. Lanjut boleh dari mana saja; > 200 m dari titik jeda memunculkan konfirmasi dan tanda `pindah_saat_jeda`;
   jika kecepatan selama jeda > 12 km/jam, tanda anomali `pindah_cepat_saat_jeda`.
6. Tombol Selesai disembunyikan saat jeda (PPJ menekan Lanjutkan dulu).
7. Pilihan alasan jeda: Hujan deras, Petir, Cuaca buruk lainnya, Kondisi tidak aman lainnya.

## 11. Diserahkan ke pembangun

Tata letak detail komponen, teks toast, nama fungsi internal, dan urutan test, selama mengikuti dokumen ini.
