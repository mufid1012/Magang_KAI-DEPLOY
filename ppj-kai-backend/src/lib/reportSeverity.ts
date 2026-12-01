import prisma from '../config/database';
import { KENDALA_PPJ_KEY, KENDALA_PPJ_LABEL } from '../../../shared/display';

const LEGACY_EMERGENCY_KEYS = ['emergency', 'berat'];

/** Current category severity matches the admin alarm. Unknown legacy keys retain their fallback. */
export async function emergencyCategoryKeys(): Promise<string[]> {
  const categories = await prisma.kategoriTemuan.findMany({ select: { key: true, color: true } });
  const known = new Set(categories.map(category => category.key));
  return [...categories.filter(category => category.color === 'error').map(category => category.key), ...LEGACY_EMERGENCY_KEYS.filter(key => !known.has(key))];
}

/** Category level from KategoriTemuan.color: error = darurat, warning = waspada, anything else = normal. */
export type CategoryLevel = 'darurat' | 'waspada' | 'normal';
export interface CategoryInfo { label: string; emergency: boolean; level: CategoryLevel }

const levelOf = (color: string): CategoryLevel => (color === 'error' ? 'darurat' : color === 'warning' ? 'waspada' : 'normal');

/** Label and severity per report key, using the same rule as emergencyCategoryKeys. */
export async function categoryLookup(): Promise<(key: string) => CategoryInfo> {
  const categories = await prisma.kategoriTemuan.findMany({ select: { key: true, label: true, color: true } });
  const byKey = new Map(categories.map(category => [category.key, category]));
  return key => {
    const category = byKey.get(key);
    if (category) return { label: category.label, emergency: category.color === 'error', level: levelOf(category.color) };
    // Kendala PPJ (cuaca, kondisi petugas) bukan kerusakan jalur, tetapi perlu diperhatikan.
    if (key === KENDALA_PPJ_KEY) return { label: KENDALA_PPJ_LABEL, emergency: false, level: 'waspada' };
    // Deleted category: the stored key is all that is left.
    const legacyEmergency = LEGACY_EMERGENCY_KEYS.includes(key);
    return { label: key.replace(/_/g, ' ').replace(/^\w/, c => c.toUpperCase()), emergency: legacyEmergency, level: legacyEmergency ? 'darurat' : 'normal' };
  };
}
