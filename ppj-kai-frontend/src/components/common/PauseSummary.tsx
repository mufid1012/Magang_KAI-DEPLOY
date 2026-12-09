import { formatKmId, formatPauseDuration, formatWibClock, type PauseOverview } from '../../../../shared/pauseDisplay';

/** Recorded vs. unrecorded distance and the list of pauses of one inspection. Renders nothing without pauses. */
export default function PauseSummary({ overview }: { overview: PauseOverview }) {
  if (overview.count === 0) return null;
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm text-slate-700" aria-label="Jeda inspeksi">
      <p className="text-[10px] font-bold uppercase tracking-widest text-slate-500 mb-2 flex items-center gap-1">
        <span className="material-symbols-outlined text-[16px]">pause_circle</span>Jeda Inspeksi
      </p>
      <p className="text-sm font-semibold text-slate-800">{overview.summaryText}</p>
      <ul className="mt-3 space-y-2">
        {overview.rows.map((row, i) => (
          <li key={`${row.from}-${i}`} className="rounded-lg bg-slate-50 border border-slate-200 p-2 text-xs">
            <p className="font-bold text-slate-800">
              {formatWibClock(row.from)} – {row.to ? formatWibClock(row.to) : 'belum lanjut'} WIB
              {row.durationMs !== null && <span className="font-normal text-slate-500"> · {formatPauseDuration(row.durationMs)}</span>}
            </p>
            <p>{row.reason}{row.note ? ` — ${row.note}` : ''}</p>
            {row.distanceM !== null && <p className="text-slate-500">Berpindah {formatKmId(row.distanceM)} saat jeda (tidak diinspeksi)</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}
