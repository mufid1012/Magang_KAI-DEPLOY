export type PhotoSource = 'kamera' | 'galeri';
export interface PickedPhoto { data: string; sumber: PhotoSource }

export const COMPRESS = {
  MAX_SIDE: 1600,
  FALLBACK_SIDES: [1280, 1024],
  QUALITIES: [0.8, 0.7, 0.6, 0.5],
  TARGET_LENGTH: 1_200_000,
} as const;

export const UNSUPPORTED_PHOTO_MESSAGE = 'Format foto tidak didukung. Pilih foto JPG/PNG atau ambil dengan kamera.';

export function fitWithin(width: number, height: number, maxSide: number): { width: number; height: number } {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

const SUPPORTED = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif']);
export function isSupportedImageType(mime: string): boolean {
  return SUPPORTED.has(mime.trim().toLowerCase());
}

type Decoded = { source: CanvasImageSource; width: number; height: number; release: () => void };

async function decode(source: File | Blob | HTMLCanvasElement): Promise<Decoded> {
  if (typeof HTMLCanvasElement !== 'undefined' && source instanceof HTMLCanvasElement) {
    return { source, width: source.width, height: source.height, release: () => {} };
  }
  const blob = source as Blob;
  try {
    const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    return { source: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() };
  } catch {
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image();
      await new Promise<void>((resolve, reject) => { img.onload = () => resolve(); img.onerror = () => reject(new Error('decode')); img.src = url; });
      return { source: img, width: img.naturalWidth, height: img.naturalHeight, release: () => URL.revokeObjectURL(url) };
    } catch {
      URL.revokeObjectURL(url);
      throw new Error(UNSUPPORTED_PHOTO_MESSAGE);
    }
  }
}

export async function compressImage(source: File | Blob | HTMLCanvasElement): Promise<string> {
  const decoded = await decode(source);
  try {
    if (!decoded.width || !decoded.height) throw new Error(UNSUPPORTED_PHOTO_MESSAGE);
    let last = '';
    for (const side of [COMPRESS.MAX_SIDE, ...COMPRESS.FALLBACK_SIDES]) {
      const { width, height } = fitWithin(decoded.width, decoded.height, side);
      const canvas = document.createElement('canvas');
      canvas.width = width; canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error(UNSUPPORTED_PHOTO_MESSAGE);
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(decoded.source, 0, 0, width, height);
      for (const q of COMPRESS.QUALITIES) {
        last = canvas.toDataURL('image/jpeg', q);
        if (last.length <= COMPRESS.TARGET_LENGTH) return last;
      }
    }
    return last;
  } finally {
    decoded.release();
  }
}
