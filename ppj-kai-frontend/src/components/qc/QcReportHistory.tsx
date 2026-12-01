'use client';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { formatDuration, petugasColor } from '../../../../shared/display';
import api from '../../lib/api';
import { showToast } from '../../lib/toast';
import { inDateRange } from '../../lib/dateRange';
import DateRangeFilter from '../common/DateRangeFilter';

export interface QcHistoryTugas {
  id: number;
  jalur: string;
  tanggal: string;
  status: string;
  user: { nama: string; nipp: string };
  tracking?: { id: number; durasi: number | null; approvalStatus?: string; rejectionReason?: string | null; forcedStopAt?: string | null; laporan: unknown[] }[];
}

/** Finished inspections: waiting for approval, approved, or rejected by the PPJ's manager. */
const FINISHED: Record<string, { label: string; cls: string; bar: string }> = {
  need_approval: { label: 'Butuh Approval', cls: 'bg-amber-100 text-amber-800 border-amber-300', bar: 'bg-amber-400' },
  completed: { label: 'Disetujui', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200', bar: 'bg-emerald-500' },
  rejected: { label: 'Ditolak', cls: 'bg-rose-50 text-rose-700 border-rose-200', bar: 'bg-rose-500' },
};
const RANGES = [{ value: '7', label: '7 hari terakhir' }, { value: '30', label: '30 hari terakhir' }, { value: '90', label: '90 hari terakhir' }, { value: 'all', label: 'Semua waktu' }, { value: 'custom', label: 'Pilih rentang tanggal…' }];

// The PDF endpoint answers errors as JSON, but a blob request hands them back as a Blob.
async function blobErrorMessage(error: unknown): Promise<string> {
  const data = (error as { response?: { data?: unknown } })?.response?.data;
  if (data instanceof Blob) {
    try { return (JSON.parse(await data.text()) as { message?: string }).message || ''; } catch { return ''; }
  }
  return '';
}

/**
 * Riwayat laporan hasil tracking for QC. `tugas` is already scoped to the QC's wilayah by the
 * server and narrowed by the page's wilayah filter, which is rendered here as `wilayahFilter`.
 */
export default function QcReportHistory({ tugas, wilayahFilter }: { tugas: QcHistoryTugas[]; wilayahFilter?: ReactNode }) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all');
  const [range, setRange] = useState('30');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const [downloadingId, setDownloadingId] = useState<number | null>(null);

  const finished = useMemo(() => tugas.filter(t => t.status in FINISHED && t.tracking?.[0]), [tugas]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const since = range === 'all' || range === 'custom' ? null : (() => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - Number(range) + 1); return d.getTime(); })();
    return finished
      .filter(t => status === 'all' || t.status === status)
      .filter(t => since === null || new Date(t.tanggal).getTime() >= since)
      .filter(t => range !== 'custom' || inDateRange(t.tanggal.slice(0, 10), custom.from, custom.to))
      .filter(t => !q || [t.jalur, t.user?.nama, t.user?.nipp].some(v => v?.toLowerCase().includes(q)))
      .sort((a, b) => new Date(b.tanggal).getTime() - new Date(a.tanggal).getTime() || b.id - a.id);
  }, [finished, query, status, range, custom]);

  const [preview, setPreview] = useState<{ tugas: QcHistoryTugas; url: string | null; error: string } | null>(null);
  const fileName = (t: QcHistoryTugas) => `Laporan_Inspeksi_PPJ_${t.id}${t.status === 'completed' ? '' : '_DRAFT'}.pdf`;
  const fetchPdf = async (t: QcHistoryTugas) => {
    const res = await api.get(`/tugas/${t.id}/report`, { responseType: 'blob', timeout: 60000 });
    return URL.createObjectURL(new Blob([res.data], { type: 'application/pdf' }));
  };
  const saveUrl = (url: string, t: QcHistoryTugas) => {
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName(t);
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  const download = async (t: QcHistoryTugas) => {
    // Reuse the PDF already loaded in the preview instead of generating it again.
    if (preview?.tugas.id === t.id && preview.url) { saveUrl(preview.url, t); return; }
    setDownloadingId(t.id);
    try {
      const url = await fetchPdf(t);
      saveUrl(url, t);
      URL.revokeObjectURL(url);
    } catch (error) {
      showToast((await blobErrorMessage(error)) || 'Gagal mengunduh laporan PDF.', 'error');
    } finally {
      setDownloadingId(null);
    }
  };

  const openPreview = async (t: QcHistoryTugas) => {
    setPreview({ tugas: t, url: null, error: '' });
    try {
      const url = await fetchPdf(t);
      // The user may have closed or switched reports while the PDF was generated.
      setPreview(current => {
        if (current?.tugas.id === t.id && !current.url) return { ...current, url };
        URL.revokeObjectURL(url);
        return current;
      });
    } catch (error) {
      const message = (await blobErrorMessage(error)) || 'Gagal memuat laporan.';
      setPreview(current => (current?.tugas.id === t.id ? { ...current, error: message } : current));
    }
  };
  const closePreview = () => setPreview(current => { if (current?.url) URL.revokeObjectURL(current.url); return null; });
  useEffect(() => {
    if (!preview) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closePreview(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [preview]);

  const control = 'border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-800 bg-white focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none font-medium shadow-sm';
  return (
    <div className="p-4 md:p-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
        <div>
          <h2 className="text-lg font-extrabold text-slate-800 mb-1 tracking-tight">Riwayat Laporan</h2>
          <p className="text-sm text-slate-500">{shown.length} dari {finished.length} laporan hasil tracking di wilayah Anda</p>
        </div>
        {wilayahFilter}
      </div>
      <div className="grid grid-cols-1 md:grid-cols-[1fr_auto_auto] gap-2 mb-5">
        <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Cari nama, NIPP, atau jalur..." aria-label="Cari laporan" className={control} />
        <select value={status} onChange={e => setStatus(e.target.value)} aria-label="Filter status" className={control}>
          <option value="all">Semua status</option>
          {Object.entries(FINISHED).map(([key, s]) => <option key={key} value={key}>{s.label}</option>)}
        </select>
        <select value={range} onChange={e => setRange(e.target.value)} aria-label="Rentang tanggal" className={control}>
          {RANGES.map(r => <option key={r.value} value={r.value}>{r.label}</option>)}
        </select>
      </div>
      {range === 'custom' && (
        <DateRangeFilter from={custom.from} to={custom.to} onChange={(from, to) => setCustom({ from, to })} className="mb-5 -mt-3" />
      )}

      {shown.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 text-center">
          <span className="material-symbols-outlined text-slate-200 text-6xl mb-4">history</span>
          <p className="text-slate-500 font-medium">Tidak ada laporan untuk filter ini.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
          {shown.map(t => {
            const tracking = t.tracking![0];
            const s = FINISHED[t.status];
            const draft = t.status !== 'completed';
            return (
              <div key={t.id} className="relative bg-slate-50 rounded-xl border border-slate-200 overflow-hidden flex flex-col">
                <div className={`h-1 ${s.bar}`} />
                <div className="p-4 flex flex-col gap-2 flex-1">
                  <div className="flex justify-between items-start gap-2">
                    <p className="font-bold text-slate-800 text-sm leading-snug flex-1">{t.jalur}</p>
                    <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider border shrink-0 ${s.cls}`}>{s.label}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="w-6 h-6 rounded-full flex items-center justify-center text-white text-[8px] font-bold shrink-0" style={{ background: petugasColor(t.user?.nipp || '') }}>
                      {t.user?.nama?.substring(0, 2).toUpperCase()}
                    </div>
                    <span className="text-xs text-slate-600 font-medium truncate">{t.user?.nama} · {t.user?.nipp}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 font-medium">
                    <span className="flex items-center gap-1"><span className="material-symbols-outlined text-[14px]">calendar_month</span>{new Date(t.tanggal).toLocaleDateString('id-ID', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}</span>
                    {tracking.durasi ? <span className="flex items-center gap-1"><span className="material-symbols-outlined text-[14px]">schedule</span>{formatDuration(tracking.durasi)}</span> : null}
                    <span className="flex items-center gap-1"><span className="material-symbols-outlined text-[14px]">report</span>{tracking.laporan?.length ?? 0} temuan</span>
                  </div>
                  {tracking.forcedStopAt && <p className="text-[11px] text-amber-700 font-semibold">Dihentikan paksa oleh pengelola</p>}
                  {t.status === 'rejected' && tracking.rejectionReason && (
                    <p className="text-[11px] text-rose-700">Alasan ditolak: {tracking.rejectionReason}</p>
                  )}
                  <div className="mt-auto flex justify-end gap-2 pt-1">
                    <button
                      onClick={() => void openPreview(t)}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-900 text-white hover:bg-indigo-700"
                    >
                      <span className="material-symbols-outlined text-[16px]">visibility</span>
                      Lihat Laporan
                    </button>
                    <button
                      onClick={() => void download(t)}
                      disabled={downloadingId === t.id}
                      title={draft ? 'Unduh PDF draft (belum disetujui)' : 'Unduh PDF laporan'}
                      className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-bold disabled:opacity-50 ${draft ? 'border-amber-300 text-amber-800 bg-amber-50 hover:bg-amber-100' : 'border-indigo-300 text-indigo-700 bg-indigo-50 hover:bg-indigo-100'}`}
                    >
                      <span className="material-symbols-outlined text-[16px]">download</span>
                      {downloadingId === t.id ? 'Mengunduh…' : draft ? 'PDF Draft' : 'PDF'}
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {preview && (
        <div className="fixed inset-0 z-[9999] bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-2 md:p-6" onClick={closePreview}>
          <div role="dialog" aria-modal="true" aria-label="Pratinjau laporan" className="bg-white w-full max-w-5xl h-full max-h-[92vh] rounded-2xl shadow-2xl overflow-hidden flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="px-4 md:px-5 py-3 border-b border-slate-200 flex items-center gap-3">
              <div className="flex-1 min-w-0">
                <p className="font-bold text-slate-800 text-sm truncate">{preview.tugas.jalur}</p>
                <p className="text-xs text-slate-500 truncate">
                  {preview.tugas.user?.nama} · {new Date(preview.tugas.tanggal).toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' })}
                  {preview.tugas.status !== 'completed' && <span className="ml-2 font-bold text-amber-700">DRAFT · belum disetujui</span>}
                </p>
              </div>
              <button
                onClick={() => void download(preview.tugas)}
                disabled={!preview.url && downloadingId === preview.tugas.id}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-indigo-300 text-indigo-700 bg-indigo-50 hover:bg-indigo-100 text-xs font-bold disabled:opacity-50"
              >
                <span className="material-symbols-outlined text-[16px]">download</span>
                <span className="hidden sm:inline">Unduh PDF</span>
              </button>
              <button onClick={closePreview} title="Tutup" className="text-slate-400 hover:text-slate-700">
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>
            <div className="flex-1 bg-slate-100 relative">
              {preview.url ? (
                <iframe src={preview.url} title={`Laporan ${preview.tugas.jalur}`} className="w-full h-full border-0" />
              ) : (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-center p-6">
                  {preview.error ? (
                    <>
                      <span className="material-symbols-outlined text-rose-400 text-5xl">error</span>
                      <p className="text-sm text-slate-600 font-medium">{preview.error}</p>
                    </>
                  ) : (
                    <>
                      <span className="material-symbols-outlined text-indigo-500 text-5xl animate-spin">progress_activity</span>
                      <p className="text-sm text-slate-500 font-medium">Menyiapkan laporan…</p>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
