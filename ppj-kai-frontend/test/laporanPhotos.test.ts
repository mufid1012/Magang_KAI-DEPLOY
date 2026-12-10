import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newDraftPhoto, uploadPending, type DraftPhoto } from '../src/lib/laporanPhotos';

const mk = (n: number): DraftPhoto[] => Array.from({ length: n }, (_, i) => newDraftPhoto({ data: `data:${i}`, sumber: 'kamera' }));
const httpErr = (status: number) => Object.assign(new Error(`HTTP ${status}`), { response: { status } });

test('uploadPending sends in order', async () => {
  const photos = mk(3);
  const calls: string[] = [];
  const res = await uploadPending(photos, async (p) => { calls.push(p.data); }, () => {});
  assert.deepEqual(calls, ['data:0', 'data:1', 'data:2']);
  assert.equal(res.closed, false);
  assert.ok(res.photos.every(p => p.status === 'done'));
});

test('uploadPending marks failed and continues', async () => {
  const photos = mk(3);
  const res = await uploadPending(photos, async (p) => { if (p.data === 'data:1') throw httpErr(500); }, () => {});
  assert.deepEqual(res.photos.map(p => p.status), ['done', 'failed', 'done']);
  assert.equal(res.closed, false);
});

test('uploadPending stops on 409', async () => {
  const photos = mk(4);
  const calls: string[] = [];
  const res = await uploadPending(photos, async (p) => { calls.push(p.data); if (p.data === 'data:1') throw httpErr(409); }, () => {});
  assert.equal(res.closed, true);
  assert.deepEqual(calls, ['data:0', 'data:1']);
  assert.deepEqual(res.photos.map(p => p.status), ['done', 'pending', 'pending', 'pending']);
});

test('uploadPending retries failed photos and skips done ones', async () => {
  const photos = mk(2);
  photos[0].status = 'done';
  photos[1].status = 'failed';
  const calls: string[] = [];
  const res = await uploadPending(photos, async (p) => { calls.push(p.data); }, () => {});
  assert.deepEqual(calls, ['data:1']);
  assert.ok(res.photos.every(p => p.status === 'done'));
});

test('newDraftPhoto clientId matches pattern', () => {
  const p = newDraftPhoto({ data: 'x', sumber: 'galeri' });
  assert.match(p.clientId, /^[A-Za-z0-9_-]{32}$/);
  assert.equal(p.status, 'pending');
  assert.equal(p.sumber, 'galeri');
});
