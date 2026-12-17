// Latent recording: while the transport plays and recording is armed (recordArmed: the Rec pill,
// or R), an armed latent layer records the latent stream reaching it (from the nearest producer
// behind it, app/stack/models.js) into new clips, one per
// voice of the stream, each placed where its voice is on the timeline (for a live input: the
// playhead, at the input dot).
// Clips grow on the timeline while they record and are saved when the recording ends (stop,
// disarm, recording disarmed, or the source going away). Arming recording while playing starts
// recording there.
import { effect } from '@preact/signals';
import { persist } from '@live/runtime';
import { audioContext } from '../../lib/audio.js';
import { stack, stackLayerById, records } from './stack.js';
import { subscribe, producerBehind, producedKind } from './models.js';
import { playing, time, cue, seeks, holdInput, nudgeInput } from '../timeline/Playhead.jsx';
import { clips, addClip, updateClip, removeClip, CLIP_HEIGHT, LANE, duration } from '../timeline/clips.js';
import { masksOf } from '../timeline/layers.js';

const UPDATE_EVERY = 4; // frames between redraws of a growing clip

/**
 * @typedef {object} Take  one voice of the stream, recorded into one clip
 * @property {string|null} clipId  created with the first frame
 * @property {number} n
 * @property {number} missed
 * @property {number} dim
 * @property {Float32Array} buf
 *
 * @typedef {object} Recording
 * @property {string} sourceId   the producer layer
 * @property {number} startFrame context frame at the playhead's start
 * @property {number} t0         playhead time at the start, seconds
 * @property {number} cue        playhead cue this recording started at (seeks re-anchor it)
 * @property {number} seek       seeks counter this recording started at (seeks re-anchor it)
 * @property {Map<string, Take>} takes  by voice: each voice that reaches the layer gets its own clip
 * @property {number} n          frames of the longest take
 * @property {number} missed     missed frames over all takes (zeros)
 * @property {() => void} unsub
 */
/** @type {import('@preact/signals').Signal<Record<string, Recording>>} by latent layer id */
export const recordings = persist('recorder.recordings', {});

/**
 * Whether recording is armed: armed latent layers record only while it is on and the transport
 * plays. A transport control, so per machine and not saved, like playing (Playhead.jsx).
 * Dropped audio (audioDrop.js) doesn't need it.
 */
export const recordArmed = persist('recorder.recordArmed', false);
export const toggleRecordArm = () => (recordArmed.value = !recordArmed.peek());

/** The layer whose latents reach latent layer `l`, or null (nothing, or audio, reaches it). */
export function latentSourceOf(l) {
  const src = producerBehind(l);
  return src && producedKind(src) === 'latent' ? src : null;
}

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2));

/** Where a new clip goes when its stream has no position: the layer's first mask, else below the clips it would overlap. */
function laneFor(l, t0) {
  const m = masksOf(l.id).find((r) => r.h < 1e6);
  if (m) return m.y + Math.max(0, (m.h - CLIP_HEIGHT) / 2);
  const overlapping = clips.value.filter((c) => c.t + duration(c) > t0);
  return overlapping.length ? Math.max(...overlapping.map((c) => c.y)) + LANE : 0;
}

/** Saves a take's frames as a finished clip (an exact copy, no longer growing): what `end` does per take. */
function finalizeTake(take) {
  if (!clips.peek().some((c) => c.id === take.clipId)) return; // deleted while recording
  if (!take.n) removeClip(take.clipId);
  // An exact copy of the frames, saved with the other clips from now on.
  else updateClip(take.clipId, { length: take.n, data: take.buf.slice(0, take.n * take.dim), recording: undefined });
}

/**
 * `lane`: this layer's place among the layers recording at once (0 = backmost). They record the
 * same input, so each one's clips go a lane lower than those of the layer behind it.
 */
function begin(l, sourceId, lane) {
  const ctx = audioContext();
  const rec = { sourceId, lane, startFrame: Math.round(ctx.currentTime * ctx.sampleRate), t0: time.peek(), cue: cue.peek(), seek: seeks.peek(), takes: new Map(), n: 0, missed: 0 };
  rec.unsub = subscribe(sourceId, ({ kind, data: frame, missed, start, rate, dim, voice, t, y, voices }) => {
    if (kind === 'flush') {
      // A seek or stop cut these voices off: finalize their takes so the next frame starts a fresh
      // clip where the stream is now, instead of appending into the clip anchored before it.
      for (const v of voices) {
        const take = rec.takes.get(v);
        if (take) { finalizeTake(take); rec.takes.delete(v); }
      }
      return;
    }
    if (kind !== 'latent' || start < rec.startFrame) return; // a voice's end; or a frame from before this take started
    let take = rec.takes.get(voice);
    if (!take) {
      take = { clipId: newId(), n: 0, missed: 0, dim, buf: new Float32Array(dim * Math.ceil(rate * 30)) };
      addClip({
        id: take.clipId,
        t: t ?? rec.t0 + (start - rec.startFrame) / ctx.sampleRate,
        // The trace goes where the stream is: a unit's y is a clip's centre line.
        y: (y !== undefined ? y - CLIP_HEIGHT / 2 : laneFor(stackLayerById(l.id) ?? l, rec.t0)) + lane * LANE,
        layer: l.id, // it plays from this layer (latentPlayback.js)
        rate,
        dim,
        length: 0,
        data: take.buf.subarray(0, 0),
        recording: true,
      });
      rec.takes.set(voice, take);
    }
    if (dim !== take.dim) return;
    if ((take.n + 1) * dim > take.buf.length) {
      const grown = new Float32Array(take.buf.length * 2);
      grown.set(take.buf);
      take.buf = grown;
    }
    take.buf.set(frame, take.n * dim);
    take.n++;
    rec.n = Math.max(rec.n, take.n);
    if (missed) take.missed++, rec.missed++;
    if (take.n % UPDATE_EVERY === 0) updateClip(take.clipId, { length: take.n, data: take.buf.subarray(0, take.n * dim) });
  });
  recordings.value = { ...recordings.peek(), [l.id]: rec };
}

function end(id) {
  const rec = recordings.peek()[id];
  if (!rec) return;
  rec.unsub();
  if ([...rec.takes.values()].some((take) => take.n)) tookLanes = Math.max(tookLanes, (rec.lane ?? 0) + 1);
  const next = { ...recordings.peek() };
  delete next[id];
  recordings.value = next;
  for (const take of rec.takes.values()) finalizeTake(take);
  if (rec.missed) console.warn(`latent recording: ${rec.missed} frames missed their inference (zeros)`);
}

/**
 * A seek repositions the stream while a recording runs: the frames already taken are a finished
 * clip where they were, and the next frame starts a fresh clip at the stream's new position. So the
 * transport's seek (which cuts voices off with `flush`, models.js) doesn't bake post-seek content
 * into a clip anchored before it. Mirrors `latentPlayback.js`/`prebake.js` run restart on cue/seek.
 */
function reseek(rec) {
  const ctx = audioContext();
  for (const take of rec.takes.values()) finalizeTake(take);
  rec.takes.clear();
  rec.startFrame = Math.round(ctx.currentTime * ctx.sampleRate);
  rec.t0 = time.peek();
  rec.cue = cue.peek();
  rec.seek = seeks.peek();
  rec.n = 0;
}

const stopEffect = effect(() => {
  const on = playing.value && recordArmed.value;
  const c = cue.value, n = seeks.value;
  const recs = recordings.peek();
  const want = new Map();
  for (const l of stack.value) {
    if (!records(l) || !on) continue;
    const src = latentSourceOf(l);
    if (src) want.set(l.id, src.id);
  }
  for (const id of Object.keys(recs)) {
    const rec = recs[id];
    if (want.get(id) !== rec.sourceId) end(id);
    // A seek keeps playing and armed: re-anchor the running recording so post-seek frames don't
    // append into the clip anchored before it (voices that got no `flush` reach it this way too).
    else if (rec.cue !== c || rec.seek !== n) reseek(rec);
  }
  [...want].forEach(([id, src], lane) => !recordings.peek()[id] && begin(stackLayerById(id), src, lane));
});

// While a recording runs, the live input's world position stays put (Playhead.jsx). When it ends
// having made clips, the input dot moves below the lanes they took, so the next take goes below them.
let tookLanes = 0;
const stopHold = effect(() => {
  const on = Object.keys(recordings.value).length > 0;
  holdInput(on);
  if (!on && tookLanes) nudgeInput(tookLanes * LANE), (tookLanes = 0);
});

export function dispose() {
  stopEffect();
  stopHold();
  // Recordings keep running across a module swap: their listeners live in models.js.
}
