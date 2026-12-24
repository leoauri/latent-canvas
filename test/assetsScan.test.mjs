// Pure helpers for the assets window: scanning documents for blob references, and computing which
// stored blobs are unused (the "Remove unused" feature).   npm test -- --fast
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanDoc, modelGroups, unusedBlobs, where } from '../live/net/assetsScan.js';

const H = (n) => 'sha256-' + String(n).repeat(64).slice(0, 64);
const h1 = H('a'), h2 = H('b'), h3 = H('c'), h4 = H('d');

// ---- scanDoc ------------------------------------------------------------------------------

test('scanDoc finds blob hashes anywhere in a document', () => {
  const doc = { state: { clip: h1, 'stack.layers': { items: { x: { model: { hashes: { 0: h2 } } } } } }, meta: { name: 'S' } };
  const used = scanDoc(doc);
  assert.deepEqual([...used.keys()].sort(), [h1, h2]);
  assert.deepEqual([...used.get(h1)], ['clip']);
  assert.deepEqual([...used.get(h2)], ['stack.layers.0']);
});

test('scanDoc finds hashes inside arrays and { val } wrappers', () => {
  const doc = { tracks: [{ file: { val: h1 } }, { file: h2 }] };
  const used = scanDoc(doc);
  assert.deepEqual([...used.keys()].sort(), [h1, h2]);
  assert.deepEqual([...used.get(h1)], ['tracks.file']);
  assert.deepEqual([...used.get(h2)], ['tracks.file']);
});

test('scanDoc ignores strings that are not blob hashes (wrong length or prefix)', () => {
  const doc = { a: 'sha256-deadbeef', b: 'x'.repeat(71), c: 'sha256-' + 'g'.repeat(64), d: h1 };
  const used = scanDoc(doc);
  assert.deepEqual([...used.keys()], [h1]);
});

test('scanDoc does not descend into typed arrays or dates', () => {
  const doc = { buf: new Uint8Array([1, 2, 3]), when: new Date(0), good: h1 };
  const used = scanDoc(doc);
  assert.deepEqual([...used.keys()], [h1]);
});

test('scanDoc accumulates multiple places for the same hash', () => {
  const doc = { clip: h1, other: { nested: h1 } };
  const used = scanDoc(doc);
  assert.equal(used.size, 1);
  assert.deepEqual([...used.get(h1)].sort(), ['clip', 'other.nested']);
});

test('scanDoc returns an empty map for null or empty documents', () => {
  assert.equal(scanDoc(null).size, 0);
  assert.equal(scanDoc({}).size, 0);
  assert.equal(scanDoc(undefined).size, 0);
});

test('scanDoc accepts a pre-existing output map', () => {
  const out = new Map([[h1, new Set(['x'])]]);
  scanDoc({ clip: h2 }, out);
  assert.deepEqual([...out.keys()].sort(), [h1, h2]);
  assert.deepEqual([...out.get(h1)], ['x']);
});

// ---- modelGroups --------------------------------------------------------------------------

test('modelGroups returns hash lists for every model ref in shared state', () => {
  const doc = { state: { dec: { id: 'x', files: ['model.json'], hashes: { 'model.json': h1, 'weights.bin': h2 } },
    other: { id: 'y', files: ['cfg.json'], hashes: { 'cfg.json': h3 } },
    empty: { id: 'z', files: [], hashes: {} } } };
  assert.deepEqual(modelGroups(doc), [[h1, h2], [h3]]);
});

test('modelGroups unwraps { val } hash entries and ignores non-hash strings', () => {
  const doc = { state: { m: { files: ['a'], hashes: { a: { val: h1 }, b: 'not-a-hash', c: h2 } } } };
  assert.deepEqual(modelGroups(doc), [[h1, h2]]);
});

test('modelGroups is empty for a document without model refs', () => {
  assert.deepEqual(modelGroups({}), []);
  assert.deepEqual(modelGroups(null), []);
  assert.deepEqual(modelGroups({ state: {} }), []);
  assert.deepEqual(modelGroups({ state: { notes: { items: { a: { text: h1 } } } } }), []);
});

// ---- where --------------------------------------------------------------------------------

test('where drops state and items keys, and abbreviates deep paths', () => {
  assert.equal(where(['state', 'clip']), 'clip');
  assert.equal(where(['state', 'stack', 'items', 'x', 'model']), 'stack.model');
  assert.equal(where(['code', 'changes', 'abc', 'def']), 'code.changes');
  assert.equal(where(['a', 'b', 'c', 'd']), 'a.d');
  assert.equal(where(['a', 'b']), 'a.b');
  assert.equal(where([]), '(root)');
});

// ---- unusedBlobs --------------------------------------------------------------------------

const idx = (hashes) => Object.fromEntries(hashes.map((h) => [h, { size: 100, complete: true }]));
const emptyRecent = { set: new Set(), scanned: 0 };
const doneOthers = { done: true, byHash: new Map(), unknown: [], groups: [] };
const pendingOthers = { done: false, byHash: new Map(), unknown: [], groups: [] };

test('unusedBlobs is empty while the open session has not been scanned (the bug)', () => {
  // Simulate the loading state: the session's document references h1, but handle is null so used
  // is empty. Before the fix, h1 would be offered for deletion; now unusedBlobs returns [].
  const used = new Map(); // empty: handle is null during session.open()
  const result = unusedBlobs(idx([h1, h2]), {}, used, emptyRecent, doneOthers, false);
  assert.deepEqual(result, []);
});

test('unusedBlobs is empty while the other-session scan is still running', () => {
  const used = new Map([[h1, new Set(['clip'])]]);
  const result = unusedBlobs(idx([h1, h2]), {}, used, emptyRecent, pendingOthers, true);
  assert.deepEqual(result, []);
});

test('unusedBlobs lists blobs nothing references once everything is scanned', () => {
  const used = new Map([[h1, new Set(['clip'])]]);
  const result = unusedBlobs(idx([h1, h2, h3]), {}, used, emptyRecent, doneOthers, true);
  assert.deepEqual(result, [h2, h3]);
});

test('unusedBlobs excludes blobs in the open session recent history', () => {
  const used = new Map();
  const recent = { set: new Set([h1]), scanned: 1 };
  const result = unusedBlobs(idx([h1, h2]), {}, used, recent, doneOthers, true);
  assert.deepEqual(result, [h2]);
});

test('unusedBlobs excludes blobs referenced by other sessions', () => {
  const used = new Map();
  const byHash = new Map([[h1, new Set(['Jam'])]]);
  const others = { done: true, byHash, unknown: [], groups: [] };
  const result = unusedBlobs(idx([h1, h2]), {}, used, emptyRecent, others, true);
  assert.deepEqual(result, [h2]);
});

test('unusedBlobs excludes blobs that are being actively transferred', () => {
  const used = new Map();
  const tr = { [h1]: { state: 'fetching' }, [h2]: { state: 'waiting' }, [h3]: { state: 'done' } };
  const result = unusedBlobs(idx([h1, h2, h3, h4]), tr, used, emptyRecent, doneOthers, true);
  assert.deepEqual(result, [h3, h4]);
});

test('unusedBlobs with both scanned and others.done false returns empty', () => {
  const used = new Map([[h1, new Set(['clip'])]]);
  const result = unusedBlobs(idx([h1, h2]), {}, used, emptyRecent, pendingOthers, false);
  assert.deepEqual(result, []);
});

test('unusedBlobs with everything referenced returns empty', () => {
  const used = new Map([[h1, new Set(['clip'])]]);
  const recent = { set: new Set([h2]), scanned: 1 };
  const byHash = new Map([[h3, new Set(['Jam'])]]);
  const tr = { [h4]: { state: 'fetching' } };
  const others = { done: true, byHash, unknown: [], groups: [] };
  const result = unusedBlobs(idx([h1, h2, h3, h4]), tr, used, recent, others, true);
  assert.deepEqual(result, []);
});
