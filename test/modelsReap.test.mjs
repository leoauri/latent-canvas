// The idle-reap gating logic from live/app/stack/models.js, tested in isolation.
// models.js cannot be imported in Node (browser audio APIs, @preact/signals, IndexedDB), so the
// reaper's decision predicate is copied verbatim and driven with minimal voice/feed shapes.
//   npm test -- --fast
import { test } from 'node:test';
import assert from 'node:assert/strict';

const VOICE_IDLE_MS = 250;

// Copied verbatim from live/app/stack/models.js (the settle interval body).
const drained = (v) => !v.feed.busy?.() && !v.voice.inFlight?.();
const shouldClose = (v, now) =>
  drained(v) && (v.ending || (v.feed.announcesEnd === false && now - v.last > VOICE_IDLE_MS));

const makeVoice = (o = {}) => ({
  feed: { busy: () => false, announcesEnd: undefined, ...o.feed },
  voice: { inFlight: () => false, ...o.voice },
  last: o.last ?? 0,
  ending: o.ending ?? undefined,
});

test('latent voice (announcesEnd unset) idle > 250ms, not ending: NOT closed', () => {
  const v = makeVoice({ last: 0 }); // latent feed: no announcesEnd property
  assert.equal(shouldClose(v, 500), false); // 500ms idle
  assert.equal(shouldClose(v, 1000), false); // 1000ms idle (rate-1 clip)
  assert.equal(shouldClose(v, 10000), false); // 10s idle
});

test('latent voice (announcesEnd unset) idle > 250ms, ending: closed', () => {
  const v = makeVoice({ last: 0, ending: { start: 100 } });
  assert.ok(shouldClose(v, 500)); // ending path: returns the truthy ending object
});

test('audio voice (announcesEnd=false) idle > 250ms, not ending: closed', () => {
  const v = makeVoice({ feed: { announcesEnd: false } });
  assert.equal(shouldClose(v, 500), true);
});

test('audio voice (announcesEnd=false) idle < 250ms, not ending: NOT closed', () => {
  const v = makeVoice({ last: 150, feed: { announcesEnd: false } });
  assert.equal(shouldClose(v, 200), false); // 50ms idle
  assert.equal(shouldClose(v, 399), false); // 249ms idle
});

test('audio voice (announcesEnd=false) idle exactly 250ms boundary: NOT closed', () => {
  const v = makeVoice({ last: 0, feed: { announcesEnd: false } });
  assert.equal(shouldClose(v, 250), false); // not strictly greater
});

test('audio voice (announcesEnd=false) idle 251ms: closed', () => {
  const v = makeVoice({ last: 0, feed: { announcesEnd: false } });
  assert.equal(shouldClose(v, 251), true);
});

test('latent voice drained false (model in flight): NOT closed even if idle and ending', () => {
  const v = makeVoice({
    feed: { announcesEnd: undefined },
    voice: { inFlight: () => 1 },
    last: 0,
    ending: { start: 100 },
  });
  assert.equal(shouldClose(v, 500), false);
});

test('latent voice drained false (resampler busy): NOT closed even if idle and ending', () => {
  const v = makeVoice({
    feed: { busy: () => true, announcesEnd: undefined },
    last: 0,
    ending: { start: 100 },
  });
  assert.equal(shouldClose(v, 500), false);
});

test('audio voice drained false (model in flight): NOT closed even if idle', () => {
  const v = makeVoice({
    feed: { announcesEnd: false },
    voice: { inFlight: () => 1 },
    last: 0,
  });
  assert.equal(shouldClose(v, 500), false);
});

test('audio voice drained false (resampler busy): NOT closed even if idle', () => {
  const v = makeVoice({
    feed: { busy: () => true, announcesEnd: false },
    last: 0,
  });
  assert.equal(shouldClose(v, 500), false);
});

test('latent voice with announcesEnd explicitly true is NOT idle-reaped', () => {
  // A feed could set announcesEnd: true explicitly; it must not be idle-reaped.
  const v = makeVoice({ feed: { announcesEnd: true } });
  assert.equal(shouldClose(v, 1000), false);
});

test('ending overrides announcesEnd check: ending audio voice is closed regardless', () => {
  // An audio voice that also received an end: closed via ending path (not the idle path).
  const v = makeVoice({ feed: { announcesEnd: false }, ending: { start: 100 }, last: 10 });
  assert.ok(shouldClose(v, 20)); // only 10ms idle, but ending (returns truthy ending object)
});
