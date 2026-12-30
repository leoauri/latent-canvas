// The transport: where playback starts (the cue), whether it runs, and where it is. Per page, not shared.
//
// Playback is anchored once to the audio clock (`run`), and everything that plays along the timeline takes
// its times from there, so it all lines up. What produces sound does it like this:
//
//   const stop = effect(() => {
//     const r = run.value;               // a new object on every start and seek, null when stopped
//     if (!r) return;
//     const timer = setInterval(() => { … position(r) … emit(id, { start: frameAt(t, r), … }) }, 5);
//     return () => { clearInterval(timer); emit(id, { kind: 'flush', voices }) };   // cut off by a stop or seek
//   });
import { batch, computed, effect } from '@preact/signals';
import { persist } from '@live/runtime';
import * as db from '../../lib/db.js';
import { audioContext } from '../../lib/audio.js';
import { outputDelay } from '../../lib/audioIO.js';
import { engineOn, missEngine } from '../../lib/engine.js';
import { registry } from '../../lib/registry.js';

/** Where playback starts, seconds. */
export const cue = persist('timeline.cue', 0);
/** Playback in progress: at context time `at` (seconds) it was at `t0`. Null when stopped. */
export const run = persist('timeline.run', null); // { ctx, at, t0 }
export const playing = computed(() => run.value !== null);
/** What is heard now, seconds (the cue when stopped). For drawing: it changes once a frame. */
export const time = persist('timeline.time', 0);
/** Whether the view pages along when the playhead leaves it. */
export const follow = persist('timeline.follow', true);

/** Whether playing records. Off on every page load, and while there is nothing that would record. */
export const armed = persist('timeline.armed', false);
const recorders = registry('timeline.recorders');
/** Whether there is anything to arm: without it there is no Arm pill, and R does nothing. */
export const canArm = computed(() => recorders.all().length > 0);
export const toggleArmed = () => void (armed.value = canArm.peek() && !armed.peek());
/**
 * Makes something recordable: `start(r)` is called when run `r` is armed and playing, and returns what ends the take. It
 * runs as an effect: when a signal it read changes, the take ends and it is called again, so it can also begin and end
 * takes by itself, by returning nothing while there is nothing to record.
 *
 *   const off = addRecorder('mine', (r) => record(r, { read, dim, rate, y }));   export const dispose = off;
 *
 * What is recorded, and into what, is up to whoever registers it: clips (modules/clips/record.js) or anything else.
 */
export function addRecorder(id, start) {
  const remove = recorders.add(id, { start });
  // Of two versions of one, during a hot reload, only the newest records.
  const on = computed(() => armed.value && recorders.all().some((x) => x.id === id && x.start === start));
  const end = effect(() => {
    const r = run.value;
    const stop = r && on.value ? start(r) : null;
    if (typeof stop === 'function') return stop;
  });
  return () => (end(), remove());
}

/** Where playback is being scheduled, seconds: a little ahead of `time`, which is what is heard. */
export const position = (r = run.peek()) => (r ? r.t0 + r.ctx.currentTime - r.at : cue.peek());
/** The context frame at which timeline time `t` is scheduled in run `r`. */
export const frameAt = (t, r = run.peek()) => Math.round((r.at + t - r.t0) * r.ctx.sampleRate);

function heard(r) {
  if (r.ctx.state !== 'running') return r.t0;
  const ts = r.ctx.getOutputTimestamp?.();
  const out = ts?.performanceTime ? ts.contextTime + (performance.now() - ts.performanceTime) / 1000 : r.ctx.currentTime - (r.ctx.outputLatency || 0);
  return Math.max(r.t0, r.t0 + out - r.at - outputDelay());
}

function startAt(t) {
  const ctx = audioContext();
  ctx.resume(); // not awaited: until a user gesture allows it, the audio clock (and playback) stands still
  run.value = { ctx, at: ctx.currentTime, t0: t };
}
/** Plays from the cue. While the engine is off, it only lights up the engine's pill. */
export function play() {
  if (engineOn.peek()) startAt(cue.peek());
  else missEngine();
}
/** Stops, and returns to the cue. */
export const stop = () => void (run.value = null);
export const toggle = () => (run.peek() ? stop() : play());
/** Places the cue; while playing, playback goes on from there. */
export function seek(t) {
  batch(() => {
    cue.value = t;
    if (run.peek()) startAt(t);
  });
}

const offs = [
  effect(() => {
    if (!canArm.value) armed.value = false; // not armed unseen, to record as soon as there is something
  }),
  db.sync(cue, 'timeline.cue', { hydrate: (t) => (Number.isFinite(t) ? t : 0) }),
  db.sync(follow, 'timeline.follow', { hydrate: (v) => v !== false }),
  effect(() => {
    if (!engineOn.value) stop();
  }),
  effect(() => {
    const r = run.value;
    if (!r) return void (time.value = cue.value);
    time.value = heard(r);
    let frame = requestAnimationFrame(function tick() {
      time.value = heard(r);
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }),
];
export const dispose = () => offs.forEach((off) => off());
