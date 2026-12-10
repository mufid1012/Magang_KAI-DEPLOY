'use client';

const wib = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Jakarta' });

/** Shown instead of the active panel while the inspection is paused (GPS off, timer stopped). */
export default function PausedScreen({ since, reason, synced, storageError, onResume, onEmergency }: {
  since: number;
  reason: string;
  /** True once every pause/resume action reached the server. */
  synced: boolean;
  storageError?: boolean;
  onResume: () => void;
  onEmergency: () => void;
}) {
  return (
    <div className="fixed bottom-0 left-0 w-full px-container-padding pb-container-padding z-40 pointer-events-auto">
      <div role="status" className="bg-surface/95 backdrop-blur-xl rounded-2xl shadow-[0px_4px_24px_rgba(0,0,0,0.12)] p-md max-w-3xl mx-auto border-2 border-slate-400/60 flex flex-col gap-md">
        <div className="flex items-center gap-md">
          <div className="w-12 h-12 rounded-full bg-slate-700 text-white flex items-center justify-center shrink-0">
            <span className="material-symbols-outlined text-[28px]" style={{ fontVariationSettings: "'FILL' 1" }}>pause</span>
          </div>
          <div className="flex-1 min-w-0">
            <h2 className="font-h3 text-h3 text-on-surface font-bold">Inspeksi Dijeda</h2>
            <p className="text-[13px] text-on-surface-variant">Sejak {wib.format(since)} WIB · {reason}</p>
          </div>
        </div>
        <p className="text-[13px] text-on-surface">Aman untuk mematikan HP. Buka aplikasi lagi lalu tekan Lanjutkan.</p>
        <div className="flex gap-sm">
          <button onClick={onResume} className="flex-[2] bg-primary text-on-primary rounded-xl h-[52px] flex items-center justify-center gap-sm font-h3 shadow-sm active:scale-[0.98] transition-transform">
            <span className="material-symbols-outlined text-[24px]" style={{ fontVariationSettings: "'FILL' 1" }}>play_circle</span>
            Lanjutkan Inspeksi
          </button>
          <button onClick={onEmergency} className="flex-1 bg-error text-on-error rounded-xl h-[52px] flex items-center justify-center gap-xs font-label-sm shadow-sm active:scale-[0.98] transition-transform">
            <span className="material-symbols-outlined text-[20px]" style={{ fontVariationSettings: "'FILL' 1" }}>warning</span>
            Laporan Darurat
          </button>
        </div>
        <p className={`text-[12px] ${synced ? 'text-primary' : 'text-amber-700'}`}>
          Status: {synced ? 'tersimpan di server ✓' : 'menunggu sinyal…'}
          {storageError && <span className="block text-error">Penyimpanan lokal bermasalah; jangan tutup aplikasi sampai status tersimpan.</span>}
        </p>
      </div>
    </div>
  );
}
