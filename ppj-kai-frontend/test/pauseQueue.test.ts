import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applySentAction, currentPause, mergePauses, PauseQueue, type PauseAction } from '../src/lib/pauseQueue';

class MemoryStorage {
  map = new Map<string, string>();
  get length() { return this.map.size; }
  clear() { this.map.clear(); }
  getItem(k: string) { return this.map.get(k) ?? null; }
  key(i: number) { return [...this.map.keys()][i] ?? null; }
  removeItem(k: string) { this.map.delete(k); }
  setItem(k: string, v: string) { this.map.set(k, v); }
}
const KEY = 'pause_queue_v1:http://api/:7:42';
const t0 = Date.parse('2026-12-09T08:00:00Z');
const pause = (at: number, reason = 'Hujan deras'): PauseAction => ({ type: 'pause', at, reason });
const resume = (at: number): PauseAction => ({ type: 'resume', at });
const httpError = (status: number, code?: string) => Object.assign(new Error(String(status)), { response: { status, data: code ? { code } : {} } });
const forceStopped = () => httpError(409, 'TRACKING_FORCE_STOPPED');

test('queue sends in order', async () => {
  const storage = new MemoryStorage();
  const q = new PauseQueue(KEY, storage);
  q.push(pause(t0)); q.push(resume(t0 + 1000)); q.push(pause(t0 + 2000, 'Petir'));
  const sent: PauseAction[] = [];
  assert.equal(await q.flush(async a => { sent.push(a); }), 'done');
  assert.deepEqual(sent.map(a => [a.type, a.at]), [['pause', t0], ['resume', t0 + 1000], ['pause', t0 + 2000]]);
  assert.deepEqual(q.actions, []);
  assert.deepEqual(new PauseQueue(KEY, storage).actions, []);
});

test('queue keeps remaining on failure', async () => {
  const storage = new MemoryStorage();
  const q = new PauseQueue(KEY, storage);
  q.push(pause(t0)); q.push(resume(t0 + 1000)); q.push(pause(t0 + 2000));
  const sent: PauseAction[] = [];
  let calls = 0;
  const result = await q.flush(async a => { calls++; if (calls === 2) throw new Error('offline'); sent.push(a); });
  assert.equal(result, 'retry');
  assert.equal(calls, 2, 'stops at first failure, never skips ahead');
  assert.deepEqual(sent.map(a => a.type), ['pause']);
  assert.deepEqual(q.actions.map(a => a.type), ['resume', 'pause']);
  // Survives a reload with the same key.
  assert.deepEqual(new PauseQueue(KEY, storage).actions.map(a => a.at), [t0 + 1000, t0 + 2000]);
});

test('queue drops duplicate pause', () => {
  const q = new PauseQueue(KEY, new MemoryStorage());
  q.push(pause(t0)); q.push(pause(t0 + 500));
  assert.deepEqual(q.actions.map(a => a.at), [t0]);
  q.push(resume(t0 + 1000)); q.push(resume(t0 + 1500));
  assert.deepEqual(q.actions.map(a => [a.type, a.at]), [['pause', t0], ['resume', t0 + 1000]]);
});

test('queue stops on force-stop', async () => {
  const storage = new MemoryStorage();
  const q = new PauseQueue(KEY, storage);
  q.push(pause(t0)); q.push(resume(t0 + 1000));
  let calls = 0;
  assert.equal(await q.flush(async () => { calls++; throw forceStopped(); }), 'closed');
  assert.equal(calls, 1);
  assert.deepEqual(q.actions, []);
  assert.equal(q.closedByForceStop, true);
  assert.deepEqual(new PauseQueue(KEY, storage).actions, []);
});

test('queue closes on any 409', async () => {
  const storage = new MemoryStorage();
  const q = new PauseQueue(KEY, storage);
  q.push(pause(t0)); q.push(resume(t0 + 1000));
  let calls = 0;
  assert.equal(await q.flush(async () => { calls++; throw httpError(409); }), 'closed');
  assert.equal(calls, 1);
  assert.deepEqual(q.actions, []);
  assert.equal(q.closedByForceStop, false);
  assert.deepEqual(new PauseQueue(KEY, storage).actions, []);
});

test('queue drops non-retryable 4xx and continues', async () => {
  const q = new PauseQueue(KEY, new MemoryStorage());
  q.push(pause(t0)); q.push(resume(t0 + 1000)); q.push(pause(t0 + 2000));
  const sent: number[] = [];
  const result = await q.flush(async a => { if (a.at === t0) throw httpError(400); sent.push(a.at); });
  assert.equal(result, 'done');
  assert.deepEqual(sent, [t0 + 1000, t0 + 2000], 'remaining actions still go in order');
  assert.deepEqual(q.actions, []);
});

test('queue retries on 429', async () => {
  for (const status of [429, 408, 500, 503]) {
    const q = new PauseQueue(KEY, new MemoryStorage());
    q.push(pause(t0)); q.push(resume(t0 + 1000));
    let calls = 0;
    assert.equal(await q.flush(async () => { calls++; throw httpError(status); }), 'retry', String(status));
    assert.equal(calls, 1);
    assert.deepEqual(q.actions.map(a => a.type), ['pause', 'resume']);
  }
});

test('queue flushes once at a time', async () => {
  const q = new PauseQueue(KEY, new MemoryStorage());
  q.push(pause(t0));
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const a = q.flush(async () => { calls++; await gate; });
  const b = q.flush(async () => { calls++; });
  release();
  assert.deepEqual(await Promise.all([a, b]), ['done', 'done']);
  assert.equal(calls, 1);
});

test('queue ignores corrupt storage', () => {
  const storage = new MemoryStorage();
  storage.setItem(KEY, '{"nope":1}');
  const q = new PauseQueue(KEY, storage);
  assert.deepEqual(q.actions, []);
  assert.equal(q.storageError, true);
});

test('S4 currentPause from queued pause while offline', async () => {
  const q = new PauseQueue(KEY, new MemoryStorage());
  q.push(pause(t0 + 60_000, 'Petir'));
  assert.equal(await q.flush(async () => { throw new Error('Network Error'); }), 'retry');
  assert.deepEqual(currentPause([], q.actions), { since: t0 + 60_000, reason: 'Petir' });
  q.push(resume(t0 + 120_000));
  assert.equal(currentPause([], q.actions), null);
  assert.deepEqual(mergePauses([], q.actions), [{ pausedAt: t0 + 60_000, resumedAt: t0 + 120_000 }]);
});

test('S5 currentPause from server after reload', () => {
  const server = [
    { pausedAt: new Date(t0).toISOString(), resumedAt: new Date(t0 + 1000).toISOString(), reason: 'Petir' },
    { pausedAt: new Date(t0 + 5000).toISOString(), resumedAt: null, reason: 'Hujan deras' },
  ];
  assert.deepEqual(currentPause(server, []), { since: t0 + 5000, reason: 'Hujan deras' });
  // A queued pause that already reached the server keeps the server's (earlier) start.
  assert.deepEqual(currentPause(server, [pause(t0 + 6000, 'Petir')]), { since: t0 + 5000, reason: 'Hujan deras' });
  assert.equal(currentPause(server, [resume(t0 + 9000)]), null);
  assert.equal(currentPause(server.slice(0, 1), []), null);
});

test('applySentAction keeps the screen paused once the queue is empty', () => {
  const sentPause = { pausedAt: new Date(t0).toISOString(), resumedAt: null, reason: 'Hujan deras' };
  let server = applySentAction([], pause(t0), sentPause);
  assert.deepEqual(currentPause(server, []), { since: t0, reason: 'Hujan deras' });
  server = applySentAction(server, pause(t0 + 10), sentPause); // idempotent replay
  assert.equal(server.length, 1);
  server = applySentAction(server, resume(t0 + 3000), { ...sentPause, resumedAt: new Date(t0 + 3000).toISOString() });
  assert.equal(currentPause(server, []), null);
  // Resume with nothing open on the server closes any stale local open pause.
  const stale = applySentAction([sentPause], resume(t0 + 4000), null);
  assert.equal(currentPause(stale, []), null);
});

test('queue keeps action on 401/403', async () => {
  for (const status of [401, 403]) {
    const storage = new MemoryStorage();
    const q = new PauseQueue(KEY, storage);
    q.push(pause(t0)); q.push(resume(t0 + 1000));
    let calls = 0;
    assert.equal(await q.flush(async () => { calls++; throw httpError(status); }), 'retry', String(status));
    assert.equal(calls, 1);
    assert.deepEqual(q.actions.map(a => a.type), ['pause', 'resume']);
    assert.deepEqual(new PauseQueue(KEY, storage).actions.map(a => a.type), ['pause', 'resume']);
  }
});
