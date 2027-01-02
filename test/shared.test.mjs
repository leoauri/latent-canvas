import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { pathToFileURL } from 'node:url';
import { resolve as pathResolve } from 'node:path';

register(pathToFileURL(pathResolve('test/shared-loader.mjs')).href, import.meta.url);

const { shared, flush, act, binding } = await import('../live/net/shared.js');
const { signal } = await import('@preact/signals');
const { TestHandle, handle } = await import('./stubs/session.shim.mjs');

handle.value = null;

function openSession(seeds = {}) {
  const h = new TestHandle();
  h.change((d) => {
    d.state ??= {};
    for (const [k, v] of Object.entries(seeds)) d.state[k] = JSON.parse(JSON.stringify(v));
  }, {});
  handle.value = h;
  return h;
}

const noBig = (_k, x) => (typeof x === 'bigint' ? Number(x) : x);
const plain = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v, noBig)));

// Capture console.warn to detect drift warnings.
function captureWarns() {
  const seen = [];
  const orig = console.warn;
  console.warn = (...a) => seen.push(a.join(' '));
  return { seen, restore: () => (console.warn = orig) };
}

// --- T3: invalid peer entry preserved across a single write; seen is the validated view ---
test('T3: map write preserves a peer invalid entry; b.seen is the validated view', () => {
  const masked = signal({});
  const unbind = shared('test.masked', masked, { kind: 'map', valid: (v) => v === true });
  openSession({ 'test.masked': { f: false } }); // peer's invalid entry
  assert.deepEqual(masked.value, {}); // invalid entry filtered from signal
  masked.value = { a: true };
  act('set a', () => {});
  const doc = plain(handle.value.doc().state['test.masked']);
  assert.deepEqual(doc, { f: false, a: true }, 'invalid peer entry f survives the write');
  assert.deepEqual(binding('test.masked').seen, { a: true }, 'b.seen is the validated view (no f)');
  unbind();
  handle.value = null;
});

// --- T4: same-task double flush inside act() does not delete the invalid entry ---
test('T4: act() double-flush (entry+exit) preserves invalid peer entry', () => {
  const masked = signal({});
  const unbind = shared('test.masked', masked, { kind: 'map', valid: (v) => v === true });
  openSession({ 'test.masked': { f: false } });
  masked.value = { a: true }; // dirty at entry
  // act() flushes at entry (writes a:true, sets seen), runs fn (edits masked again), flushes at exit.
  act('edit', () => { masked.value = { a: true, b: true }; });
  const doc = plain(handle.value.doc().state['test.masked']);
  assert.deepEqual(doc, { f: false, a: true, b: true }, 'f survives the same-task double flush');
  unbind();
  handle.value = null;
});

// --- T5: no spurious drift warning / no extra re-read after a map write ---
test('T5: no drift warning and no forced refresh after a map write with an invalid key present', () => {
  const masked = signal({});
  const unbind = shared('test.masked', masked, { kind: 'map', valid: (v) => v === true });
  openSession({ 'test.masked': { f: false } });
  masked.value = { a: true };
  const { seen, restore } = captureWarns();
  act('set a', () => {});
  restore();
  assert.ok(!seen.some((m) => /drift in test\.masked after writing/.test(m)), `no drift warning; got: ${seen.join(' | ')}`);
  // refresh() sets b.seen = null then re-reads; assert seen is non-null (the validated view) right after flush.
  assert.deepEqual(binding('test.masked').seen, { a: true }, 'no forced refresh wiped seen');
  unbind();
  handle.value = null;
});

// --- T6: valid-key write / update / delete still works ---
test('T6: valid map entry add/no-op-update/delete behaves correctly', () => {
  const masked = signal({});
  const unbind = shared('test.masked', masked, { kind: 'map', valid: (v) => v === true });
  openSession({ 'test.masked': {} });
  masked.value = { a: true };
  act('add a', () => {});
  assert.deepEqual(plain(handle.value.doc().state['test.masked']), { a: true }, 'added a');
  // idempotent re-write (no spurious change)
  const beforeHeads = JSON.stringify(handle.value.heads());
  masked.value = { a: true };
  act('re-set a', () => {});
  assert.deepEqual(plain(handle.value.doc().state['test.masked']), { a: true }, 'still just a');
  // delete a (present in seen, absent from new value)
  masked.value = {};
  act('remove a', () => {});
  assert.deepEqual(plain(handle.value.doc().state['test.masked']), {}, 'a deleted');
  unbind();
  handle.value = null;
});

// --- T7: unchanged-read early return in fromDoc for maps ---
test('T7: fromDoc early-returns (no signal re-set) when a remote change did not touch the map', () => {
  const masked = signal({});
  let sets = 0;
  const orig = masked.value;
  const unbind = shared('test.masked', masked, { kind: 'map', valid: (v) => v === true });
  openSession({ 'test.masked': { a: true } });
  assert.deepEqual(masked.value, { a: true }, 'initial read sets signal');
  // Emit a change that does not modify test.masked (but adds an unrelated state key).
  const beforeSet = masked.value;
  handle.value.change((d) => { d.state.other = 1; }, {});
  assert.strictEqual(masked.value, beforeSet, 'signal object identity unchanged (early return)');
  unbind();
  handle.value = null;
});

// --- T8: remote valid key propagates into the signal and survives a local write ---
test('T8: peer valid map entry propagates into the signal and is not deleted by a local write', () => {
  const masked = signal({});
  const unbind = shared('test.masked', masked, { kind: 'map', valid: (v) => v === true });
  openSession({ 'test.masked': {} });
  masked.value = { a: true };
  act('set a', () => {});
  // Peer adds a valid entry c.
  handle.value.change((d) => { d.state['test.masked'].c = true; }, {});
  assert.deepEqual(masked.value, { a: true, c: true }, 'peer valid entry propagated');
  // Local write of d must not delete c.
  masked.value = { a: true, c: true, d: true };
  act('set d', () => {});
  assert.deepEqual(plain(handle.value.doc().state['test.masked']), { a: true, c: true, d: true }, 'c survives local write');
  unbind();
  handle.value = null;
});

// --- T9: list bindings unaffected (invalid entity preserved) ---
test('T9: list binding with an invalid entity preserves it across writes (unaffected by the fix)', () => {
  const layers = signal([]);
  const unbind = shared('test.layers', layers, {
    kind: 'list',
    valid: (e) => Number.isFinite(e?.t),
    encode: (e) => ({ id: e.id, t: e.t }),
    decode: (e) => e,
  });
  // doc has a valid entity (a) and an invalid one (bad: no t).
  openSession({ 'test.layers': { items: { a: { id: 'a', t: 1 }, bad: { id: 'bad' } }, order: ['a', 'bad'] } });
  assert.deepEqual(layers.value.map((e) => e.id), ['a'], 'invalid entity filtered from signal');
  // local write updating the valid entity
  layers.value = [{ id: 'a', t: 2 }];
  act('update a', () => {});
  const doc = plain(handle.value.doc().state['test.layers']);
  assert.equal(doc.items.a.t, 2, 'valid entity updated');
  assert.ok(doc.items.bad, 'invalid entity still in document');
  assert.ok(doc.order.includes('bad'), 'invalid entity still in order');
  unbind();
  handle.value = null;
});

// --- T10: malformed map container (string) is replaced and reads as empty ---
test('T10: malformed map container (string) is replaced and reads as empty', () => {
  const masked = signal({});
  const unbind = shared('test.masked', masked, { kind: 'map', valid: (v) => v === true });
  openSession({ 'test.masked': 'nope' }); // peer replaced the whole map with a string
  assert.deepEqual(masked.value, {}, 'malformed container reads as empty');
  masked.value = { a: true };
  act('set a', () => {});
  assert.deepEqual(plain(handle.value.doc().state['test.masked']), { a: true }, 'container replaced with a fresh map');
  unbind();
  handle.value = null;
});
