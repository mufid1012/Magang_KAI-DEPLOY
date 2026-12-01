/**
 * Crops the empty margin around an online signature (PNG data URL from the signature pad), so every
 * signature in the PDF is scaled by its strokes and not by how much of the pad was left blank.
 * 'canvas' is optional (see staticMap.ts); without it the original image is returned unchanged.
 */
let createCanvas: any = null;
let loadImage: any = null;
try {
  const canvasModule = require('canvas');
  createCanvas = canvasModule.createCanvas;
  loadImage = canvasModule.loadImage;
} catch {
  // Optional dependency; trimming is skipped.
}

const PAD = 4;

export async function trimSignature(src: string | null | undefined): Promise<string | null> {
  if (!src || !/^data:image\/png;base64,/i.test(src)) return src ?? null;
  if (!createCanvas || !loadImage) return src;
  try {
    const img = await loadImage(src);
    const w: number = img.width;
    const h: number = img.height;
    if (!w || !h) return src;
    const canvas = createCanvas(w, h);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const { data } = ctx.getImageData(0, 0, w, h);
    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        // A stroke is any visible pixel that is not near-white (pads may export a white background).
        const ink = data[i + 3] > 24 && (data[i] < 230 || data[i + 1] < 230 || data[i + 2] < 230);
        if (!ink) continue;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    if (maxX < 0) return src; // blank pad: leave as is
    const x0 = Math.max(0, minX - PAD), y0 = Math.max(0, minY - PAD);
    const cw = Math.min(w, maxX + PAD + 1) - x0, ch = Math.min(h, maxY + PAD + 1) - y0;
    if (cw === w && ch === h) return src;
    const out = createCanvas(cw, ch);
    out.getContext('2d').drawImage(canvas, x0, y0, cw, ch, 0, 0, cw, ch);
    return out.toDataURL('image/png');
  } catch {
    return src;
  }
}
