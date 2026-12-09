'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import api from '../../lib/api';

export interface LaporanPhotoExtra { id: number; urutan: number; sumber: string | null }

interface Props {
  laporanId: number;
  first: { data: string | null; sumber: string | null } | null;
  extra: LaporanPhotoExtra[];
  source: 'admin' | 'ppj';
}

interface Slide { key: string; fotoId: number | null; sumber: string | null }

const GALERI_BADGE = 'Dari galeri';

function photoUrl(source: Props['source'], laporanId: number, fotoId: number) {
  return source === 'admin' ? `/admin/emergency/${laporanId}/foto/${fotoId}` : `/laporan/${laporanId}/foto/${fotoId}`;
}

function GaleriBadge() {
  return <span className="absolute top-1 left-1 bg-black/60 text-white text-[10px] font-semibold px-1.5 py-0.5 rounded">{GALERI_BADGE}</span>;
}

export default function LaporanPhotos({ laporanId, first, extra, source }: Props) {
  const [firstData, setFirstData] = useState<string | null>(first?.data ?? null);
  const [firstSumber, setFirstSumber] = useState<string | null>(first?.sumber ?? null);
  const [fetchedExtra, setFetchedExtra] = useState<LaporanPhotoExtra[] | null>(null);
  const [firstStatus, setFirstStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  const [cache, setCache] = useState<Record<number, string>>({});
  const [failed, setFailed] = useState<Record<number, boolean>>({});
  const [lightbox, setLightbox] = useState<number | null>(null);
  const requested = useRef<Set<number>>(new Set());
  const touchStartX = useRef<number | null>(null);

  const extras = fetchedExtra ?? extra;
  const needsFirstFetch = source === 'admin' && !first?.data;

  const loadFirst = useCallback(() => {
    setFirstStatus('loading');
    api.get(`/admin/emergency/${laporanId}/foto`, { timeout: 20000 })
      .then(res => {
        const d = res.data?.data;
        setFirstData(d?.foto || null);
        setFirstSumber(d?.fotoSumber ?? null);
        if (Array.isArray(d?.fotoLain)) setFetchedExtra(d.fotoLain);
        setFirstStatus('idle');
      })
      .catch(() => setFirstStatus('error'));
  }, [laporanId]);

  useEffect(() => { if (needsFirstFetch) loadFirst(); }, [needsFirstFetch, loadFirst]);

  const loadExtra = useCallback((fotoId: number, force = false) => {
    if (!force && requested.current.has(fotoId)) return;
    requested.current.add(fotoId);
    setFailed(f => ({ ...f, [fotoId]: false }));
    api.get(photoUrl(source, laporanId, fotoId), { timeout: 20000 })
      .then(res => {
        const foto = res.data?.data?.foto;
        if (foto) setCache(c => ({ ...c, [fotoId]: foto }));
        else setFailed(f => ({ ...f, [fotoId]: true }));
      })
      .catch(() => setFailed(f => ({ ...f, [fotoId]: true })));
  }, [source, laporanId]);

  const slides: Slide[] = [
    ...(firstData ? [{ key: 'first', fotoId: null, sumber: firstSumber }] : []),
    ...extras.map(e => ({ key: `x${e.id}`, fotoId: e.id, sumber: e.sumber })),
  ];
  const dataOf = (s: Slide) => (s.fotoId === null ? firstData : cache[s.fotoId] ?? null);

  // Muat foto tambahan di lightbox saat dibuka / berpindah.
  useEffect(() => {
    if (lightbox === null) return;
    const s = slides[lightbox];
    if (s?.fotoId != null) loadExtra(s.fotoId);
  });

  useEffect(() => {
    if (lightbox === null) return;
    const total = extras.length + (firstData ? 1 : 0);
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setLightbox(null);
      else if (ev.key === 'ArrowLeft') setLightbox(i => (i === null ? i : Math.max(0, i - 1)));
      else if (ev.key === 'ArrowRight') setLightbox(i => (i === null ? i : Math.min(total - 1, i + 1)));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightbox, extras.length, firstData]);

  if (firstStatus === 'loading' && slides.length === 0) {
    return <div className="w-full h-24 bg-slate-100 animate-pulse flex items-center justify-center text-xs font-semibold text-slate-400">Memuat foto…</div>;
  }
  if (firstStatus === 'error' && slides.length === 0) {
    return (
      <div className="w-full py-4 bg-slate-50 flex flex-col items-center gap-2 text-xs font-semibold text-slate-500">
        Foto gagal dimuat.
        <button type="button" onClick={loadFirst} className="text-primary hover:underline">Coba lagi</button>
      </div>
    );
  }
  if (slides.length === 0) {
    return source === 'admin'
      ? <div className="w-full py-4 bg-slate-50 flex items-center justify-center gap-2 text-xs font-semibold text-slate-400"><span className="material-symbols-outlined text-[18px]">no_photography</span>Laporan ini dikirim tanpa foto</div>
      : null;
  }

  const cur = lightbox !== null ? slides[lightbox] : null;
  const curData = cur ? dataOf(cur) : null;

  return (
    <div className="w-full">
      <div className="grid grid-cols-3 gap-1.5 p-1.5 bg-slate-100">
        {slides.map((s, i) => (
          <Thumb
            key={s.key}
            slide={s}
            data={dataOf(s)}
            failed={s.fotoId != null && !!failed[s.fotoId]}
            index={i}
            onVisible={() => { if (s.fotoId != null) loadExtra(s.fotoId); }}
            onRetry={() => { if (s.fotoId != null) loadExtra(s.fotoId, true); }}
            onOpen={() => setLightbox(i)}
          />
        ))}
      </div>
      {cur && (
        <div
          className="fixed inset-0 z-[10000] bg-black/90 flex flex-col items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Foto laporan"
          onClick={() => setLightbox(null)}
          onTouchStart={e => { touchStartX.current = e.touches[0].clientX; }}
          onTouchEnd={e => {
            const start = touchStartX.current;
            touchStartX.current = null;
            if (start === null || lightbox === null) return;
            const dx = e.changedTouches[0].clientX - start;
            if (dx > 50) setLightbox(Math.max(0, lightbox - 1));
            else if (dx < -50) setLightbox(Math.min(slides.length - 1, lightbox + 1));
          }}
        >
          <button type="button" aria-label="Tutup" onClick={() => setLightbox(null)} className="absolute top-4 right-4 text-white/80 hover:text-white"><span className="material-symbols-outlined">close</span></button>
          <div className="relative max-w-full max-h-[80vh] flex items-center justify-center" onClick={e => e.stopPropagation()}>
            {curData
              ? <img src={curData} alt={`Foto ${lightbox! + 1} dari ${slides.length}`} className="max-w-full max-h-[80vh] object-contain" />
              : <div className="text-white/70 text-sm font-semibold">{cur.fotoId != null && failed[cur.fotoId] ? 'Foto gagal dimuat.' : 'Memuat foto…'}</div>}
            {cur.sumber === 'galeri' && <GaleriBadge />}
          </div>
          <div className="mt-3 flex items-center gap-4 text-white text-sm font-semibold" onClick={e => e.stopPropagation()}>
            <button type="button" disabled={lightbox === 0} onClick={() => setLightbox(i => (i === null ? i : Math.max(0, i - 1)))} className="px-3 py-1.5 rounded bg-white/15 disabled:opacity-30">Sebelumnya</button>
            <span>{lightbox! + 1} / {slides.length}</span>
            <button type="button" disabled={lightbox === slides.length - 1} onClick={() => setLightbox(i => (i === null ? i : Math.min(slides.length - 1, i + 1)))} className="px-3 py-1.5 rounded bg-white/15 disabled:opacity-30">Berikutnya</button>
          </div>
        </div>
      )}
    </div>
  );
}

function Thumb({ slide, data, failed, index, onVisible, onRetry, onOpen }: {
  slide: Slide; data: string | null; failed: boolean; index: number;
  onVisible: () => void; onRetry: () => void; onOpen: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (slide.fotoId === null || data) return;
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') { onVisible(); return; }
    const io = new IntersectionObserver(entries => {
      if (entries.some(en => en.isIntersecting)) { onVisible(); io.disconnect(); }
    }, { rootMargin: '200px' });
    io.observe(el);
    return () => io.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slide.fotoId, data]);
  return (
    <div ref={ref} className="relative aspect-square bg-slate-200 rounded overflow-hidden">
      {data ? (
        <button type="button" onClick={onOpen} className="w-full h-full block" aria-label={`Buka foto ${index + 1}`}>
          <img src={data} alt={`Foto ${index + 1}`} className="w-full h-full object-cover" />
        </button>
      ) : failed ? (
        <button type="button" onClick={onRetry} className="w-full h-full flex items-center justify-center text-[10px] font-semibold text-slate-500 text-center px-1">Gagal. Coba lagi</button>
      ) : (
        <div className="w-full h-full animate-pulse" />
      )}
      {slide.sumber === 'galeri' && <GaleriBadge />}
    </div>
  );
}
