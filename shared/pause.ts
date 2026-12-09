import { haversineMeters } from './geo';
import { MAX_STORED_ROUTE_POINTS, type RoutePoint } from './route';

export interface PauseInterval { pausedAt: number; resumedAt: number | null }

/** Total paused milliseconds overlapping [startMs, endMs]; open pauses run until endMs. */
export function pausedMs(pauses: PauseInterval[], startMs: number, endMs: number): number {
  let total = 0;
  for (const p of pauses) {
    const from = Math.max(p.pausedAt, startMs), to = Math.min(p.resumedAt ?? endMs, endMs);
    if (to > from) total += to - from;
  }
  return total;
}

export function subtractPauses(gaps: { from: Date; to: Date }[], pauses: PauseInterval[], minMs: number): { from: Date; to: Date }[] {
  const out: { from: Date; to: Date }[] = [];
  for (const gap of gaps) {
    const gTo = gap.to.getTime();
    let pieces: [number, number][] = [[gap.from.getTime(), gTo]];
    for (const p of pauses) {
      const pFrom = p.pausedAt, pTo = p.resumedAt ?? gTo;
      const next: [number, number][] = [];
      for (const [a, b] of pieces) {
        if (pTo <= a || pFrom >= b) { next.push([a, b]); continue; }
        if (pFrom > a) next.push([a, pFrom]);
        if (pTo < b) next.push([pTo, b]);
      }
      pieces = next;
    }
    for (const [a, b] of pieces) if (b - a >= minMs) out.push({ from: new Date(a), to: new Date(b) });
  }
  return out;
}

export function normalizeBreaks(value: unknown, routeLength: number): number[] | null {
  if (!Array.isArray(value)) return null;
  const out: number[] = [];
  for (const n of value) {
    if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0 || n >= routeLength) continue;
    if (out.length && n <= out[out.length - 1]!) continue;
    out.push(n);
  }
  return out.length ? out : null;
}

export function compactRouteWithBreaks(route: RoutePoint[], breaks: number[], limit = MAX_STORED_ROUTE_POINTS): { route: RoutePoint[]; breaks: number[] } {
  if (route.length <= limit) return { route, breaks: normalizeBreaks(breaks, route.length) ?? [] };
  if (limit < 2) throw new Error('A route needs at least two endpoints');
  const sourceIdx = Array.from({ length: limit }, (_, i) => Math.round(i * (route.length - 1) / (limit - 1)));
  const valid = normalizeBreaks(breaks, route.length) ?? [];
  const mapped: number[] = [];
  for (const b of valid) {
    let lo = 0, hi = limit; // first compacted index whose source index >= b
    while (lo < hi) { const mid = (lo + hi) >> 1; if (sourceIdx[mid]! >= b) hi = mid; else lo = mid + 1; }
    if (lo <= 0 || lo >= limit) continue;
    if (mapped.length && lo <= mapped[mapped.length - 1]!) continue;
    mapped.push(lo);
  }
  return { route: sourceIdx.map(i => route[i]!), breaks: mapped };
}

export function splitRoute(route: RoutePoint[], breaks: number[]): RoutePoint[][] {
  const segments: RoutePoint[][] = [];
  let start = 0;
  for (const b of breaks) {
    if (b <= start || b >= route.length) continue;
    segments.push(route.slice(start, b));
    start = b;
  }
  segments.push(route.slice(start));
  return segments;
}

export interface PauseSkip { fromIndex: number; toIndex: number; distanceM: number; durationMs: number | null; speedKmh: number | null }

export function routeSummary(route: RoutePoint[], breaks: number[], pauses: PauseInterval[] = []): { recordedM: number; skippedM: number; skips: PauseSkip[] } {
  const valid = breaks.filter(b => Number.isInteger(b) && b > 0 && b < route.length);
  const closed = pauses.filter(p => p.resumedAt !== null).sort((a, b) => a.pausedAt - b.pausedAt);
  const useDurations = closed.length === valid.length;
  const skips: PauseSkip[] = valid.map((b, k) => {
    const a = route[b - 1]!, c = route[b]!;
    const distanceM = haversineMeters(a[0], a[1], c[0], c[1]);
    const durationMs = useDurations ? closed[k]!.resumedAt! - closed[k]!.pausedAt : null;
    const speedKmh = durationMs !== null && durationMs > 0 ? distanceM / durationMs * 3600 : null;
    return { fromIndex: b - 1, toIndex: b, distanceM, durationMs, speedKmh };
  });
  let recordedM = 0;
  for (const seg of splitRoute(route, valid)) {
    for (let i = 1; i < seg.length; i++) recordedM += haversineMeters(seg[i - 1]![0], seg[i - 1]![1], seg[i]![0], seg[i]![1]);
  }
  return { recordedM, skippedM: skips.reduce((s, k) => s + k.distanceM, 0), skips };
}

export interface RouteDraft { route: RoutePoint[]; breaks: number[]; breakPending: boolean }

export function appendRoutePoint(draft: RouteDraft, point: RoutePoint): RouteDraft {
  const breaks = draft.breakPending && draft.route.length > 0 ? [...draft.breaks, draft.route.length] : draft.breaks;
  return { route: [...draft.route, point], breaks, breakPending: false };
}
