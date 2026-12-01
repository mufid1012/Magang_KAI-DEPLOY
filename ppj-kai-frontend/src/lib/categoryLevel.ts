/**
 * Tingkat kategori temuan disimpan di KategoriTemuan.color:
 * 'error' = Darurat (merah), 'warning' = Hati-hati (kuning), selain itu ('primary') = Normal (hijau).
 * Sama dengan aturan backend di src/lib/reportSeverity.ts dan warna PDF laporan.
 */
export type CategoryLevel = 'darurat' | 'waspada' | 'normal';

export const categoryLevel = (color: string | null | undefined): CategoryLevel =>
  color === 'error' ? 'darurat' : color === 'warning' ? 'waspada' : 'normal';

/** Pilihan di form kategori, urut dari yang paling berat. */
export const CATEGORY_LEVEL_OPTIONS = [
  { color: 'error', label: 'Darurat', hint: 'Merah, membunyikan alarm admin' },
  { color: 'warning', label: 'Hati-hati', hint: 'Kuning' },
  { color: 'primary', label: 'Normal', hint: 'Hijau' },
] as const;

/** Kelas Tailwind per tingkat (ditulis utuh agar tidak terbuang saat build). */
export const CATEGORY_LEVEL_CLASS: Record<CategoryLevel, { chip: string; card: string; icon: string; dot: string; picked: string }> = {
  darurat: {
    chip: 'bg-rose-100 text-rose-700',
    card: 'bg-rose-50/50 border-rose-200',
    icon: 'bg-rose-100 text-rose-600',
    dot: 'bg-rose-500',
    picked: 'border-rose-500 bg-rose-50 text-rose-700',
  },
  waspada: {
    chip: 'bg-amber-100 text-amber-800',
    card: 'bg-amber-50/50 border-amber-200',
    icon: 'bg-amber-100 text-amber-700',
    dot: 'bg-amber-400',
    picked: 'border-amber-500 bg-amber-50 text-amber-800',
  },
  normal: {
    chip: 'bg-emerald-100 text-emerald-700',
    card: 'bg-emerald-50/50 border-emerald-200',
    icon: 'bg-emerald-100 text-emerald-700',
    dot: 'bg-emerald-500',
    picked: 'border-emerald-500 bg-emerald-50 text-emerald-700',
  },
};

export const categoryClass = (color: string | null | undefined) => CATEGORY_LEVEL_CLASS[categoryLevel(color)];
