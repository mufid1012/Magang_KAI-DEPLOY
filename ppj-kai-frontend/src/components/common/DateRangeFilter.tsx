'use client';

/** "Dari"/"Sampai" date inputs with a clear button; values are YYYY-MM-DD or ''. */
export default function DateRangeFilter({ from, to, onChange, className = '' }: {
  from: string;
  to: string;
  onChange: (from: string, to: string) => void;
  className?: string;
}) {
  const input = 'w-full border border-slate-300 rounded-lg px-3 py-2 text-xs font-semibold text-slate-700 bg-white focus:ring-2 focus:ring-primary outline-none';
  return (
    <div className={`flex flex-col sm:flex-row sm:items-end gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 ${className}`}>
      <div className="flex items-center gap-2 text-slate-600 sm:mr-1">
        <span className="material-symbols-outlined text-[19px]">date_range</span>
        <span className="text-xs font-bold uppercase tracking-wider">Rentang Tanggal</span>
      </div>
      <label className="flex-1 min-w-0">
        <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">Dari</span>
        <input type="date" value={from} max={to || undefined} onChange={e => onChange(e.target.value, to)} className={input} />
      </label>
      <label className="flex-1 min-w-0">
        <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">Sampai</span>
        <input type="date" value={to} min={from || undefined} onChange={e => onChange(from, e.target.value)} className={input} />
      </label>
      {(from || to) && (
        <button
          type="button"
          onClick={() => onChange('', '')}
          className="h-[34px] px-3 rounded-lg text-xs font-bold text-slate-500 hover:text-rose-600 hover:bg-rose-50 transition-colors"
        >
          Hapus tanggal
        </button>
      )}
    </div>
  );
}
