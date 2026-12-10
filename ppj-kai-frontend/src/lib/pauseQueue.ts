import type { PauseInterval } from '../../../shared/pause';

export type PauseAction =
  | { type: 'pause'; at: number; reason: string; note?: string; lat?: number; lng?: number }
  | { type: 'resume'; at: number; lat?: number; lng?: number };

/** Pause as returned by `/tracking/active`, `/tracking/pause` and `/tracking/resume`. */
export interface ServerPause { pausedAt: string; resumedAt: string | null; reason: string }

type PauseStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const FORCE_STOPPED = 'TRACKING_FORCE_STOPPED';

const finite = (n: unknown) => typeof n === 'number' && Number.isFinite(n);
function validAction(a: unknown): a is PauseAction {
  const x = a as Record<string, unknown> | null;
  if (!x || !finite(x.at)) return false;
  if ((x.lat !== undefined && !finite(x.lat)) || (x.lng !== undefined && !finite(x.lng))) return false;
  if (x.type === 'resume') return true;
  return x.type === 'pause' && typeof x.reason === 'string' && (x.note === undefined || typeof x.note === 'string');
}

function httpResponse(err: unknown) {
  return (err as { response?: { status?: number; data?: { code?: string } } } | null)?.response;
}
/** 4xx that can never succeed on replay. 401/403 (login expired; the action must survive re-login),
 *  408 timeout and 429 rate limit can succeed later. */
const RETRYABLE_4XX = new Set([401, 403, 408, 429]);
const permanent = (status: number) => status >= 400 && status < 500 && !RETRYABLE_4XX.has(status);

/**
 * Pause/resume actions waiting for the server, kept in localStorage per API, account and tracking.
 * The server has no dedupe id for a pause, so a stale pause replayed after a resume would reopen it:
 * actions are sent strictly in order and a failure stops the flush without skipping ahead.
 */
export class PauseQueue {
  actions: PauseAction[] = [];
  storageError = false;
  /** Set when a flush returned 'closed': true if the session was force-stopped by a manager. */
  closedByForceStop = false;
  private flight: Promise<'done' | 'retry' | 'closed'> | null = null;

  constructor(private key: string, private storage: PauseStorage) {
    try {
      const raw = storage.getItem(key);
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed) || !parsed.every(validAction)) throw new Error('Antrean jeda rusak');
        this.actions = parsed;
      }
    } catch { this.storageError = true; }
  }

  private save() {
    try {
      if (this.actions.length) this.storage.setItem(this.key, JSON.stringify(this.actions));
      else this.storage.removeItem(this.key);
      this.storageError = false;
    } catch { this.storageError = true; }
  }

  /** A second pause right after a pause (or resume after resume) is a double tap and is dropped. */
  push(a: PauseAction) {
    if (this.actions.at(-1)?.type === a.type) return;
    this.actions.push(a);
    this.save();
  }

  /** Concurrent callers share one in-flight flush. */
  flush(send: (a: PauseAction) => Promise<void>): Promise<'done' | 'retry' | 'closed'> {
    if (this.flight) return this.flight;
    this.flight = this.run(send).finally(() => { this.flight = null; });
    return this.flight;
  }

  private async run(send: (a: PauseAction) => Promise<void>): Promise<'done' | 'retry' | 'closed'> {
    while (this.actions.length) {
      const head = this.actions[0]!;
      try { await send(head); }
      catch (err) {
        const res = httpResponse(err);
        // Any 409: the session ended (force-stopped or finished); nothing in the queue can be applied.
        if (res?.status === 409) { this.closedByForceStop = res.data?.code === FORCE_STOPPED; this.actions = []; this.save(); return 'closed'; }
        // Network errors, 5xx, 401, 403, 408, 429: keep order and try later. Never skip ahead.
        if (res?.status === undefined || !permanent(res.status)) return 'retry';
        // Other 4xx: this action can never succeed, drop it and continue in order.
      }
      // push only appends, so the head is still the action just sent.
      if (this.actions[0] === head) { this.actions.shift(); this.save(); }
    }
    return 'done';
  }
}

/** Fold server pauses and queued actions into one timeline (oldest first). */
function timeline(server: ServerPause[], queued: PauseAction[]) {
  const out: (PauseInterval & { reason: string })[] = server
    .map(p => ({ pausedAt: Date.parse(p.pausedAt), resumedAt: p.resumedAt ? Date.parse(p.resumedAt) : null, reason: p.reason }))
    .filter(p => Number.isFinite(p.pausedAt))
    .sort((a, b) => a.pausedAt - b.pausedAt);
  for (const a of queued) {
    const last = out.at(-1);
    const open = last && last.resumedAt === null;
    if (a.type === 'pause') { if (!open) out.push({ pausedAt: a.at, resumedAt: null, reason: a.reason }); }
    else if (open) last.resumedAt = Math.max(a.at, last.pausedAt);
  }
  return out;
}

export function mergePauses(server: ServerPause[], queued: PauseAction[]): PauseInterval[] {
  return timeline(server, queued).map(({ pausedAt, resumedAt }) => ({ pausedAt, resumedAt }));
}

export function currentPause(server: ServerPause[], queued: PauseAction[]): { since: number; reason: string } | null {
  const last = timeline(server, queued).at(-1);
  return last && last.resumedAt === null ? { since: last.pausedAt, reason: last.reason } : null;
}

/** Record a sent action's server answer locally, so the paused state holds once the queue empties. */
export function applySentAction(server: ServerPause[], action: PauseAction, data: ServerPause | null): ServerPause[] {
  if (!data) {
    if (action.type === 'pause') return server;
    const at = new Date(action.at).toISOString();
    return server.map(p => (p.resumedAt === null ? { ...p, resumedAt: at } : p));
  }
  const same = (p: ServerPause) => Date.parse(p.pausedAt) === Date.parse(data.pausedAt);
  const entry = { pausedAt: data.pausedAt, resumedAt: data.resumedAt, reason: data.reason };
  return server.some(same) ? server.map(p => (same(p) ? entry : p)) : [...server, entry];
}
