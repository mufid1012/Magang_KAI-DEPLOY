import { normalizeBreaks, routeSummary, type PauseInterval, type PauseSkip } from './pause';
import type { RoutePoint } from './route';

/** A pause as the API returns it (ISO strings). */
export interface PauseRecord { pausedAt: string; resumedAt: string | null; reason: string; note?: string | null }

const TIME_FORMAT = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** HH:MM in WIB, regardless of the viewer's timezone. */
export function formatWibClock(value: string | number | Date): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '-' : TIME_FORMAT.format(date);
}

export function formatKmId(meters: number): string {
  return `${(meters / 1000).toFixed(1).replace('.', ',')} km`;
}

export function formatPauseDuration(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} menit`;
  const h = Math.floor(minutes / 60), m = minutes % 60;
  return m ? `${h} jam ${m} menit` : `${h} jam`;
}

/** Map tooltip for one skipped stretch, e.g. "Jeda 14:05–14:50 · tidak diinspeksi". */
export function pauseMapLabel(pause: Pick<PauseRecord, 'pausedAt' | 'resumedAt'> | undefined): string {
  if (!pause) return 'Jeda · tidak diinspeksi';
  const from = formatWibClock(pause.pausedAt);
  return pause.resumedAt ? `Jeda ${from}–${formatWibClock(pause.resumedAt)} · tidak diinspeksi` : `Jeda sejak ${from} · tidak diinspeksi`;
}

/** Live badge for admin/QC: "Dijeda · Hujan deras · sejak 14:05". */
export function pauseBadgeText(pause: { since: string | number; reason: string }): string {
  return `Dijeda · ${pause.reason} · sejak ${formatWibClock(pause.since)}`;
}

/** Normalised break indexes for a stored route (Json column may hold anything). */
export function parseRouteBreaks(value: unknown, routeLength: number): number[] {
  return normalizeBreaks(value, routeLength) ?? [];
}

const toIntervals = (pauses: PauseRecord[]): PauseInterval[] =>
  pauses.map(p => ({ pausedAt: Date.parse(p.pausedAt), resumedAt: p.resumedAt ? Date.parse(p.resumedAt) : null }));

export interface PauseRow {
  from: string;
  to: string | null;
  durationMs: number | null;
  reason: string;
  note: string | null;
  /** Straight-line distance moved while paused; null when it cannot be matched to a route break. */
  distanceM: number | null;
}

export interface PauseOverview {
  recordedM: number;
  skippedM: number;
  count: number;
  summaryText: string;
  rows: PauseRow[];
  /** One label per route break, for the map. */
  mapLabels: string[];
}

/** Everything the UI needs about pauses of one tracking; closed pauses pair with route breaks in order. */
export function buildPauseOverview(route: RoutePoint[], breaksRaw: unknown, pauses: PauseRecord[]): PauseOverview {
  const breaks = parseRouteBreaks(breaksRaw, route.length);
  const sorted = [...pauses].sort((a, b) => Date.parse(a.pausedAt) - Date.parse(b.pausedAt));
  const summary = routeSummary(route, breaks, toIntervals(sorted));
  const closed = sorted.filter(p => p.resumedAt !== null);
  const paired = closed.length === summary.skips.length;
  const skipFor = (p: PauseRecord): PauseSkip | null => {
    if (!paired || p.resumedAt === null) return null;
    return summary.skips[closed.indexOf(p)] ?? null;
  };
  const rows: PauseRow[] = sorted.map(p => ({
    from: p.pausedAt,
    to: p.resumedAt,
    durationMs: p.resumedAt ? Date.parse(p.resumedAt) - Date.parse(p.pausedAt) : null,
    reason: p.reason,
    note: p.note?.trim() ? p.note.trim() : null,
    distanceM: skipFor(p)?.distanceM ?? null,
  }));
  const mapLabels = summary.skips.map((_, k) => pauseMapLabel(paired ? closed[k] : undefined));
  const count = Math.max(sorted.length, summary.skips.length);
  const base = `Terekam ${formatKmId(summary.recordedM)}`;
  const summaryText = summary.skips.length
    ? `${base} · Tidak terekam saat jeda ${formatKmId(summary.skippedM)} (${summary.skips.length} jeda)`
    : base;
  return { recordedM: summary.recordedM, skippedM: summary.skippedM, count, summaryText, rows, mapLabels };
}
