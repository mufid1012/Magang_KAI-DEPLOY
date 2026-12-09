'use client';
import { useRef, useState } from 'react';
import { useCamera } from '../../hooks/useCamera';
import { compressImage, isSupportedImageType, UNSUPPORTED_PHOTO_MESSAGE } from '../../lib/imageCompress';
import { newDraftPhoto, type DraftPhoto } from '../../lib/laporanPhotos';
import { showToast } from '../../lib/toast';

const TONES = {
  error: { btn: 'border-error/40 text-error bg-error-container/10 hover:bg-error-container/20', video: 'bg-error' },
  orange: { btn: 'border-orange-500/40 text-orange-600 bg-orange-50 hover:bg-orange-100', video: 'bg-orange-500' },
} as const;

/** Multi-photo picker (camera + gallery) for laporan darurat and kendala. No upper limit on photo count. */
export default function PhotoPicker({ photos, onChange, facingMode, tone }: {
  photos: DraftPhoto[];
  onChange: (photos: DraftPhoto[]) => void;
  facingMode: 'user' | 'environment';
  tone: 'error' | 'orange';
}) {
  const t = TONES[tone];
  const [galleryHint, setGalleryHint] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const latest = useRef(photos);
  latest.current = photos;

  const add = (added: DraftPhoto[]) => { latest.current = [...latest.current, ...added]; onChange(latest.current); };
  const camera = useCamera(facingMode, (photo) => { setGalleryHint(false); add([newDraftPhoto(photo)]); }, () => setGalleryHint(true));

  const onFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    const added: DraftPhoto[] = [];
    for (const file of files) {
      if (!isSupportedImageType(file.type || 'image/jpeg')) { showToast(UNSUPPORTED_PHOTO_MESSAGE, 'error'); continue; }
      try { added.push(newDraftPhoto({ data: await compressImage(file), sumber: 'galeri' })); }
      catch (err) { showToast(err instanceof Error ? err.message : UNSUPPORTED_PHOTO_MESSAGE, 'error'); }
    }
    if (added.length) { setGalleryHint(false); add(added); }
  };

  const remove = (clientId: string) => { latest.current = latest.current.filter(p => p.clientId !== clientId); onChange(latest.current); };

  return (
    <div className="flex flex-col gap-xs">
      <span className="font-label-sm text-label-sm text-on-surface-variant uppercase">Foto ({photos.length})</span>
      {camera.active && (
        <div className="relative w-full aspect-video bg-black rounded-xl overflow-hidden">
          <video ref={camera.videoRef} autoPlay playsInline muted className="w-full h-full object-cover" />
          <div className="absolute bottom-3 left-0 right-0 flex justify-center gap-md">
            <button type="button" onClick={camera.capture} aria-label="Ambil foto" className={`w-14 h-14 ${t.video} rounded-full border-4 border-white shadow-lg flex items-center justify-center active:scale-90 transition-transform`}>
              <span className="material-symbols-outlined text-white text-[28px]">photo_camera</span>
            </button>
            <button type="button" onClick={camera.stop} aria-label="Tutup kamera" className="w-10 h-10 bg-surface/80 backdrop-blur rounded-full flex items-center justify-center self-center">
              <span className="material-symbols-outlined text-[20px]">close</span>
            </button>
          </div>
        </div>
      )}
      <div className="flex flex-wrap gap-sm">
        {photos.map((p, i) => (
          <div key={p.clientId} className="relative w-20 h-20 rounded-lg overflow-hidden border border-outline-variant">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={p.data} alt={`Foto ${i + 1}`} className="w-full h-full object-cover" />
            {p.status === 'done' && <span className="absolute bottom-0 left-0 right-0 bg-green-600/80 text-white text-[10px] text-center">Terkirim</span>}
            {p.status === 'sending' && <span className="absolute bottom-0 left-0 right-0 bg-black/60 text-white text-[10px] text-center">Mengirim</span>}
            {p.status === 'failed' && <span className="absolute bottom-0 left-0 right-0 bg-red-600/80 text-white text-[10px] text-center">Gagal</span>}
            {p.status === 'pending' && (
              <button type="button" onClick={() => remove(p.clientId)} aria-label={`Hapus foto ${i + 1}`} className="absolute top-0.5 right-0.5 w-5 h-5 rounded-full bg-black/60 text-white flex items-center justify-center">
                <span className="material-symbols-outlined text-[14px]">close</span>
              </button>
            )}
          </div>
        ))}
        <button type="button" onClick={camera.open} disabled={camera.active} className={`w-20 h-20 rounded-lg border-2 border-dashed flex flex-col items-center justify-center gap-0.5 disabled:opacity-50 ${t.btn}`}>
          <span className="material-symbols-outlined text-[24px]">add_a_photo</span>
          <span className="text-[11px]">Kamera</span>
        </button>
        <button type="button" onClick={() => fileRef.current?.click()} className={`w-20 h-20 rounded-lg border-2 border-dashed flex flex-col items-center justify-center gap-0.5 ${t.btn} ${galleryHint ? 'ring-2 ring-amber-400' : ''}`}>
          <span className="material-symbols-outlined text-[24px]">photo_library</span>
          <span className="text-[11px]">Galeri</span>
        </button>
        <input ref={fileRef} type="file" accept="image/*" multiple className="hidden" onChange={onFiles} />
      </div>
    </div>
  );
}
