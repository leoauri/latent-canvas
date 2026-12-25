// Unit tests for clipMetaFor's history fallback (live/app/assetDrag.js).
//   npm test -- --fast
//
// assetDrag.js imports browser-only modules (blobs.js -> navigator.storage, session.js ->
// window/localStorage, docs.js -> IndexedDBStorageAdapter). A loader hook redirects those four
// imports to in-process stubs (test/_assetDrag-stubs.mjs) so the real clipMetaFor runs against a
// live Automerge handle in Node. The find()/scan logic under test is the shipped code, unmodified.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { Repo } from '@automerge/automerge-repo';
import * as stubs from './_assetDrag-stubs.mjs';

register('./_assetDrag-loader.mjs', import.meta.url);

const { session, history, blobs, blobStore } = stubs;

// Import assetDrag after registering the loader so its imports get redirected.
const { clipMetaFor, clipFromAsset } = await import('../live/app/assetDrag.js');

// ---- constants & helpers ----
const HASH = 'sha256-deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef';

const clip = (dim = 64, rate = 24000) => ({ id: 'c1', dataHash: HASH, dim, rate });

function addClip(d, c = clip()) {
  d.state ??= {};
  d.state['timeline.clips'] = { items: {}, order: [] };
  d.state['timeline.clips'].items[c.id] = c;
  d.state['timeline.clips'].order = [c.id];
}
function removeClip(d) {
  const s = d.state['timeline.clips'];
  if (!s) return;
  delete s.items['c1'];
  s.order = [];
}

async function freshHandle() {
  const repo = new Repo();
  const h = repo.create();
  await h.whenReady(['ready']);
  return h;
}

function reset() {
  session.handle.value = null;
  history.entries.value = [];
  blobStore.clear();
}

/** Record a local-style history entry { before, after } around a handle change. */
function recordAround(h, fn, label = 'edit') {
  const before = h.heads();
  h.change(fn);
  const after = h.heads();
  const e = { id: Math.random().toString(36).slice(2, 8), label, origin: 'local', keys: ['timeline.clips'], before, after, at: Date.now() };
  history.entries.value = [...history.entries.value, e];
  return e;
}

/** Apply a "remote" change to the handle WITHOUT recording a history entry (peer delete). */
function remoteChange(h, fn) {
  h.change(fn);
}

function findIn(doc, hash = HASH) {
  for (const c of Object.values(doc?.state?.['timeline.clips']?.items ?? {}))
    if (c?.dataHash === hash && c.dim > 0 && c.rate > 0) return { dim: c.dim, rate: c.rate };
  return null;
}

// ---- tests ----

test('recovers metadata from the creating entry\'s after heads after a remote delete (the bug)', async () => {
  reset();
  const h = await freshHandle();
  session.handle.value = h;
  recordAround(h, (d) => addClip(d));
  remoteChange(h, (d) => removeClip(d));
  assert.equal(findIn(h.doc()), null, 'clip gone from current doc');
  // Before fix: scan viewed only `before` heads -> null. After: scans `after` -> recovered.
  const meta = await clipMetaFor(HASH);
  assert.deepEqual(meta, { dim: 64, rate: 24000 });
});

test('recovers metadata from a local delete entry\'s before heads (no regression)', async () => {
  reset();
  const h = await freshHandle();
  session.handle.value = h;
  recordAround(h, (d) => addClip(d));
  recordAround(h, (d) => removeClip(d));
  const meta = await clipMetaFor(HASH);
  assert.deepEqual(meta, { dim: 64, rate: 24000 });
});

test('returns the current doc\'s clip when still present (no history scan)', async () => {
  reset();
  const h = await freshHandle();
  session.handle.value = h;
  recordAround(h, (d) => addClip(d));
  const meta = await clipMetaFor(HASH);
  assert.deepEqual(meta, { dim: 64, rate: 24000 });
});

test('prefers the newest recorded state (newest-first)', async () => {
  reset();
  const h = await freshHandle();
  session.handle.value = h;
  recordAround(h, (d) => addClip(d, clip(64, 24000)));
  recordAround(h, (d) => { d.state['timeline.clips'].items['c1'].dim = 128; });
  remoteChange(h, (d) => removeClip(d));
  const meta = await clipMetaFor(HASH);
  assert.equal(meta.dim, 128, 'newest entry\'s after state wins');
});

test('swallows a view error on an entry and continues to the next', async () => {
  reset();
  const h = await freshHandle();
  session.handle.value = h;
  recordAround(h, (d) => addClip(d));
  // A second entry with unresolvable heads (e.g. a discarded trial fork's states gone).
  history.entries.value = [...history.entries.value, { id: 'bad', label: 'x', origin: 'local', keys: ['timeline.clips'], before: ['not-a-real-head-zzz'], after: ['also-fake-zzz'], at: Date.now() }];
  remoteChange(h, (d) => removeClip(d));
  const meta = await clipMetaFor(HASH);
  assert.deepEqual(meta, { dim: 64, rate: 24000 }, 'bad entry skipped, good entry found');
});

test('returns null when no recorded state contains the clip', async () => {
  reset();
  const h = await freshHandle();
  session.handle.value = h;
  const meta = await clipMetaFor('sha256-doesnotexist0000000000000000000000000000000000000000000000');
  assert.equal(meta, null);
});

test('clipFromAsset recovers and builds the clip after a remote delete', async () => {
  reset();
  const h = await freshHandle();
  session.handle.value = h;
  recordAround(h, (d) => addClip(d, clip(4, 1000)));
  remoteChange(h, (d) => removeClip(d));
  const buf = new Float32Array(8).fill(1).buffer;
  blobStore.set(HASH, new File([buf], 'x.f32', { type: 'application/x-redaw-latents' }));
  const c = await clipFromAsset(HASH);
  assert.equal(c.dim, 4);
  assert.equal(c.rate, 1000);
  assert.equal(c.length, 2);
  assert.ok(c.data instanceof Float32Array);
});
