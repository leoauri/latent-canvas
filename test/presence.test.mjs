// Unit tests for the publish()/unbind hot-swap fix in live/net/presence.js.
//
// The real presence.js imports browser-only modules (room.js, changes.js, @live/runtime which is a
// Vite alias), so it can't be imported directly in Node. Instead we extract the publish()/unbind
// source from the real file and evaluate it against mocks, so the test exercises the ACTUAL
// production code, not a copy that could drift. Run: npm test -- --fast
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { signal, effect } from '@preact/signals';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(ROOT, 'live/net/presence.js'), 'utf8');

// Extract the publishing section: from "const timers" to the end of publish()'s return.
const start = SRC.indexOf('const timers');
const end = SRC.indexOf('// ---- receiving');
const section = SRC.slice(start, end);

// Build a self-contained module: mock the globals presence.js relies on, then eval the section.
// We replace `room.broadcast`, `header()`, and reference `mine`/`timers`/`stacks` as module-level
// vars that the eval'd code declares.
function harness() {
  const broadcasts = [];
  const mine = new Map();

  // Mocks that the extracted code references.
  const room = { broadcast: (msg) => broadcasts.push({ ...msg }) };
  const header = () => ({ type: 'presence', client: 'test', name: 'tester', color: 'red' });
  const THROTTLE_MS = 50;

  // The extracted code declares: const timers, const stacks, function flushKey, export function publish.
  // It references `mine` (declared earlier in presence.js) — we pass it in as a parameter.
  const code = section
    .replace('export function publish', 'function publish')
    .replace(/\broom\.broadcast\b/g, 'room.broadcast');

  // eslint-disable-next-line no-new-func
  const fn = new Function('mine', 'room', 'header', 'THROTTLE_MS', 'performance', 'setTimeout', 'clearTimeout', 'effect', `${code}\nreturn { publish, timers, stacks };`);
  const mod = fn(mine, room, header, THROTTLE_MS, performance, setTimeout, clearTimeout, effect);

  return { broadcasts, mine, ...mod };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// A persist-like memoization (the real persist in src/runtime.js).
function makePersist() {
  const persisted = new Map();
  return (key, initial) => {
    if (!persisted.has(key)) persisted.set(key, signal(typeof initial === 'function' ? initial() : initial));
    return persisted.get(key);
  };
}

function lastBroadcastOf(key, broadcasts) {
  for (let i = broadcasts.length - 1; i >= 0; i--) {
    if (key in broadcasts[i].state) return broadcasts[i].state[key];
  }
  return undefined;
}

// T1: finalize path — old binding's unbind does not clobber the new binding's published state
test('T1: finalize path — old unbind does not null the key (new binding owns it)', async () => {
  const { broadcasts, mine, publish } = harness();
  const persist = makePersist();
  const sel = persist('presence.selection', null);

  const unbind1 = publish('selection', sel);
  sel.value = ['clip-1'];
  await wait(60);
  assert.deepEqual(lastBroadcastOf('selection', broadcasts), ['clip-1'], 'boot: selection published');

  const unbind2 = publish('selection', sel);
  await wait(60);
  assert.deepEqual(lastBroadcastOf('selection', broadcasts), ['clip-1'], 'stage: new binding publishes value');

  unbind1(); // finalize: dispose the OLD binding
  await wait(60);

  assert.deepEqual(lastBroadcastOf('selection', broadcasts), ['clip-1'], 'FINALIZE: old unbind must not null (new binding owns it)');
  assert.deepEqual(mine.get('selection'), ['clip-1'], 'FINALIZE: mine still has the value');

  sel.value = ['clip-2'];
  await wait(60);
  assert.deepEqual(lastBroadcastOf('selection', broadcasts), ['clip-2'], 'FINALIZE: new binding still publishes');
  unbind2();
});

// T2: rollback path — new binding's unbind re-publishes the old binding's value
test('T2: rollback path — new unbind re-publishes old binding, not null', async () => {
  const { broadcasts, mine, publish } = harness();
  const persist = makePersist();
  const sel = persist('presence.selection', null);

  const unbind1 = publish('selection', sel);
  sel.value = ['clip-1'];
  await wait(60);

  const unbind2 = publish('selection', sel);
  await wait(60);

  unbind2(); // rollback: dispose the NEW binding
  await wait(60);

  assert.deepEqual(lastBroadcastOf('selection', broadcasts), ['clip-1'], 'ROLLBACK: old binding re-published, not nulled');
  assert.deepEqual(mine.get('selection'), ['clip-1'], 'ROLLBACK: mine has the surviving binding value');

  sel.value = ['clip-3'];
  await wait(60);
  assert.deepEqual(lastBroadcastOf('selection', broadcasts), ['clip-3'], 'ROLLBACK: old binding still publishes');
  unbind1();
});

// T3: normal unbind (single binding) still nulls
test('T3: normal unbind (single binding) still nulls', async () => {
  const { broadcasts, mine, publish } = harness();
  const persist = makePersist();
  const sel = persist('presence.selection', null);
  const unbind = publish('selection', sel);
  sel.value = ['clip-1'];
  await wait(60);
  assert.deepEqual(lastBroadcastOf('selection', broadcasts), ['clip-1']);

  unbind();
  await wait(60);
  assert.equal(lastBroadcastOf('selection', broadcasts), null, 'normal unbind: null broadcast');
  assert.equal(mine.has('selection'), false, 'normal unbind: mine cleared');
});

// T4: multiple keys are independent
test('T4: multiple keys are independent', async () => {
  const { broadcasts, mine, publish } = harness();
  const persist = makePersist();
  const cursor = persist('presence.cursor', null);
  const sel = persist('presence.selection', null);
  const u1 = publish('cursor', cursor);
  const u2 = publish('selection', sel);
  cursor.value = { t: 1, y: 2 };
  sel.value = ['clip-a'];
  await wait(60);

  u1();
  await wait(60);
  assert.equal(lastBroadcastOf('cursor', broadcasts), null, 'cursor nulled after unbind');
  assert.deepEqual(lastBroadcastOf('selection', broadcasts), ['clip-a'], 'selection unaffected by cursor unbind');
  u2();
  await wait(60);
  assert.equal(lastBroadcastOf('selection', broadcasts), null, 'selection nulled after unbind');
});

// T5: effect guard — only the newest binding writes/flushes (no double-publish)
test('T5: effect guard — only newest binding writes/flushes', async () => {
  const { broadcasts, publish } = harness();
  const persist = makePersist();
  const sel = persist('presence.selection', null);

  const unbind1 = publish('selection', sel);
  sel.value = ['clip-1'];
  await wait(60);
  const countAfterBoot = broadcasts.filter((b) => 'selection' in b.state).length;

  const unbind2 = publish('selection', sel);
  await wait(60);
  const countAfterStage = broadcasts.filter((b) => 'selection' in b.state).length;
  // The new binding's effect fires on creation (publishes ['clip-1']); the old binding's effect also
  // re-fires (same signal) but must be a no-op. So at most one new broadcast.
  assert.ok(countAfterStage - countAfterBoot <= 1, `stage: at most 1 new broadcast, got ${countAfterStage - countAfterBoot}`);

  sel.value = ['clip-2'];
  await wait(60);
  const countAfterChange = broadcasts.filter((b) => 'selection' in b.state).length;
  // Only the new binding should publish; the old binding's effect re-fires but is a no-op.
  assert.ok(countAfterChange - countAfterStage <= 1, `change: at most 1 new broadcast, got ${countAfterChange - countAfterStage}`);

  unbind1();
  unbind2();
});

// T6: verify buggy code fails the tests (regression anchor)
test('T6: buggy code fails the finalize and rollback tests', async () => {
  // Reconstruct the OLD (buggy) publish() inline.
  const broadcasts = [];
  const mine = new Map();
  const room = { broadcast: (msg) => broadcasts.push({ ...msg }) };
  const header = () => ({ type: 'presence', client: 'test', name: 'tester', color: 'red' });
  const THROTTLE_MS = 50;
  const timers = new Set();
  function flushKey(key, t) {
    t.timer = 0;
    t.last = performance.now();
    room.broadcast({ ...header(), state: { [key]: mine.get(key) ?? null } });
  }
  function publish(key, sig) {
    const t = { timer: 0, last: 0 };
    timers.add(t);
    const off = effect(() => {
      const v = sig.value ?? null;
      mine.set(key, v);
      if (t.timer) return;
      const wait = THROTTLE_MS - (performance.now() - t.last);
      if (wait <= 0) flushKey(key, t);
      else t.timer = setTimeout(() => flushKey(key, t), wait);
    });
    return () => {
      off();
      clearTimeout(t.timer);
      timers.delete(t);
      mine.delete(key);
      room.broadcast({ ...header(), state: { [key]: null } });
    };
  }
  const persist = makePersist();

  // Finalize path
  {
    const sel = persist('presence.selection.finalize', null);
    const u1 = publish('selection', sel);
    sel.value = ['clip-1'];
    await wait(60);
    const u2 = publish('selection', sel);
    await wait(60);
    u1();
    await wait(60);
    assert.equal(lastBroadcastOf('selection', broadcasts), null, 'BUGGY finalize: last broadcast IS null (bug confirmed)');
  }

  // Rollback path
  {
    broadcasts.length = 0;
    mine.clear();
    const sel = persist('presence.selection.rollback', null);
    const u1 = publish('selection', sel);
    sel.value = ['clip-1'];
    await wait(60);
    const u2 = publish('selection', sel);
    await wait(60);
    u2();
    await wait(60);
    assert.equal(lastBroadcastOf('selection', broadcasts), null, 'BUGGY rollback: last broadcast IS null (bug confirmed)');
  }
});
