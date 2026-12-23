// Models: storing their files, keeping them loaded, and running them on streams (streams.js) or offline.
// Nothing here decides which models a session has or what they are connected to: modules do. A module
// keeps the ref storeModel returns wherever it keeps its state (in the shared session, usually: refs name
// files by content hash, so peers fetch them from whoever has them), opens it under an id, and connects it.
//
//   const ref = await storeModel(files, name);          // files: Map name -> Blob (e.g. from readDrop)
//   openModel('dec', ref);                              // runtimes.value.dec: loading -> ready
//   const m = runModel('dec');                          // once ready; emits under 'dec'
//   const off = connect('mic', m);  const out = openOutput();  connect('dec', out);
//   off(); m.stop(); closeModel('dec');
//
// For a whole buffer use renderOffline(id, data): it runs as fast as the model goes and waits for every
// frame, where pushing into a live voice faster than real time loses frames (late units come out as zeros).
import { effect } from '@preact/signals';
import { persist } from '@live/runtime';
import * as blobs from '../net/blobs.js';
import { audioContext } from './audio.js';
import { engineOn } from './engine.js';
import { createStreamModel, describeModel } from './streamModel.js';
import { emit } from './streams.js';

/**
 * @typedef {{ name: string, files: string[], hashes: Record<string, string>, added: number }} ModelRef
 * @typedef {{ status: 'loading' | 'ready' | 'error', ref: ModelRef, error?: string, detail?: string, model?: object }} ModelRuntime
 *   detail: what it waits for while loading; model: lib/streamModel.js createStreamModel's result
 */

// A voice whose producer sent nothing this long and no `end` is ended as if it had, so its state is freed.
const VOICE_IDLE_MS = 250;

/** @type {import('@preact/signals').Signal<Record<string, ModelRuntime>>} the open models, by id */
export const runtimes = persist('models.runtimes', {});
/** @type {import('@preact/signals').Signal<Record<string, string>>} problems found while running, by id */
export const warnings = persist('models.warnings', {});
const wanted = persist('models.wanted', () => new Map()).value; // id -> ref: open, also while the engine is off

const setIn = (sig, id, v) => {
  const next = { ...sig.peek() }; // peek: called from effects, which must not depend on it
  if (v) next[id] = v;
  else delete next[id];
  sig.value = next;
};
const warn = (id, text) => warnings.peek()[id] !== text && setIn(warnings, id, text);

/** Stores a model's files (its anira config, model file and optional meta) in the assets. -> ModelRef */
export async function storeModel(files, name) {
  const { configName, meta } = await describeModel(files); // refuse files without a config early
  const hashes = {};
  for (const [n, f] of files) hashes[n] = await blobs.put(f, { name: n, type: f.type });
  const label = (typeof meta.model === 'string' && meta.model.trim()) || name || configName.replace(/\.(anira|model)\.json$/i, '');
  return { name: label, files: [...files.keys()], hashes, added: Date.now() };
}

/** Loads a model and keeps it loaded under `id` until closeModel (with the engine off, until it is on again). */
export function openModel(id, ref) {
  if (JSON.stringify(wanted.get(id)?.hashes) === JSON.stringify(ref.hashes)) return;
  closeModel(id);
  wanted.set(id, ref);
  if (engineOn.peek()) start(id, ref);
}

export function closeModel(id) {
  wanted.delete(id);
  unload(id);
}

function unload(id) {
  runtimes.peek()[id]?.model?.destroy();
  setIn(runtimes, id, null);
  setIn(warnings, id, null);
}

async function start(id, ref) {
  const mine = { status: 'loading', ref };
  let shown = mine;
  const show = (v) => setIn(runtimes, id, (shown = v));
  const current = () => runtimes.peek()[id] === shown;
  show(mine);
  try {
    const files = new Map();
    for (const n of ref.files) {
      const hash = ref.hashes[n];
      let f = await blobs.get(hash);
      if (!f) {
        if (current()) show({ status: 'loading', ref, detail: `fetching ${n} from peers` });
        f = await blobs.ensure(hash, { name: n });
      }
      files.set(n, f);
    }
    if (!current()) return;
    const onStatus = (detail) => current() && show({ status: 'loading', ref, detail });
    const model = await createStreamModel({ files, sampleRate: audioContext().sampleRate, onStatus });
    if (!current()) return model.destroy();
    show({ status: 'ready', ref, model });
  } catch (e) {
    if (!current()) return;
    console.warn(`model ${id} (${ref.name}):`, e);
    show({ status: 'error', ref, error: String(e?.message || e) });
  }
}

const offEngine = effect(() => {
  const on = engineOn.value;
  for (const [id, ref] of wanted) {
    if (!on) unload(id);
    else if (!runtimes.peek()[id]) start(id, ref);
  }
});

function readyModel(id) {
  const rt = runtimes.peek()[id];
  if (rt?.status !== 'ready') throw new Error(`model ${id} is not ready (${rt?.error ?? rt?.status ?? 'not open'})`);
  return rt.model;
}

/**
 * Runs a whole buffer through model `id`, never missing a frame. Encoder: context-rate mono audio in,
 * latent frames out (n * dim, at `rate` per second). Decoder: the reverse.
 * Resolves to { data, frames, missed, ms, dim, rate, sampleRate }.
 */
export async function renderOffline(id, data, opts) {
  const model = readyModel(id);
  const r = await model.render(data, opts);
  return { ...r, dim: model.output.kind === 'latent' ? model.output.channels : model.input.dim, rate: model.rate, sampleRate: model.sampleRate };
}

/**
 * Resamples a latent stream at any rate onto a grid of one unit per `hop` context frames, as a
 * zero-order hold: a frame holds from its start for 1 / rate seconds, and every grid point in
 * that span gets it, for fn(frame, start), once the context clock reaches the point. A gap of
 * under a hop keeps the previous frame; a longer one restarts the grid at the next frame.
 */
function holdResample(hop, fn) {
  const ctx = audioContext();
  let next = null, held = null, until = 0;
  const run = (to) => {
    for (; held && next <= to && next < until; next += hop) fn(held, next);
  };
  const timer = setInterval(() => run(ctx.currentTime * ctx.sampleRate), 5);
  const feed = ({ data, start, rate }) => {
    if (next !== null && start - next <= hop) (until = Math.max(until, start)), run(start - 1);
    else next = start;
    held = data;
    until = start + ctx.sampleRate / rate;
    run(ctx.currentTime * ctx.sampleRate);
  };
  feed.stop = () => clearInterval(timer);
  feed.busy = () => held !== null && next < until;
  return feed;
}

/**
 * Runs model `id` (which must be ready) on the streams connected to it, and emits what comes out under
 * `out` (default: `id`). Every voice has a state of its own, and they run in parallel. A voice ends on its
 * `end` once its last units are out of the model, and the end goes on after them.
 * `other(message)`: gets what the model doesn't take (another kind, latents of another width, and those
 * voices' ends), e.g. (m) => emit(out, m) to let it pass. By default it is dropped, and wrong widths are
 * reported in `warnings`.
 * -> { handler, stop() }
 */
export function runModel(id, { out = id, other } = {}) {
  const model = readyModel(id);
  const sr = audioContext().sampleRate;
  const voices = new Map(); // voice -> { voice, feed, last, ending, outEnd, meta }
  const withMeta = (v) => v.meta !== undefined && { meta: v.meta };
  const close = (key, v) => {
    v.voice.end();
    v.feed.stop?.();
    voices.delete(key);
    const start = v.outEnd ?? v.ending?.start;
    if (start !== undefined) emit(out, { kind: 'end', voice: key, start, ...withMeta(v) }); // else nothing came out: nothing to end
  };
  const drained = (v) => !v.feed.busy?.() && !v.voice.inFlight?.();
  const settle = setInterval(() => {
    const now = performance.now();
    for (const [key, v] of voices) if (drained(v) && (v.ending || now - v.last > VOICE_IDLE_MS)) close(key, v);
  }, 10);
  const latentIn = model.input.kind === 'latent';
  const takes = (msg) => {
    if (msg.kind !== model.input.kind) return false;
    if (!latentIn || msg.dim === model.input.dim) return true;
    if (!other) warn(id, `skipping ${msg.dim}-d latents: the model takes ${model.input.dim}-d`);
    return false;
  };
  const start = (key) => {
    const v = { last: 0, ending: null, outEnd: undefined, meta: undefined };
    v.voice = model.voice((data, { missed, start }) => {
      const audio = model.output.kind === 'audio';
      v.outEnd = start + (audio ? data.length : sr / model.rate);
      emit(out, audio
        ? { kind: 'audio', data, start, voice: key, ...withMeta(v) }
        : { kind: 'latent', data, dim: model.output.channels, rate: model.rate, start, missed, voice: key, ...withMeta(v) });
    });
    // The model's voice re-blocks (and resamples) audio itself; latents are held onto its frame grid.
    v.feed = latentIn ? holdResample(model.hop, (unit, at) => v.voice.push(unit, at)) : (msg) => v.voice.push(msg.data, msg.start);
    voices.set(key, v);
    return v;
  };
  return {
    handler(msg) {
      if (msg.kind === 'flush') {
        // Their pending outputs are dropped with the voices; what is connected to us flushes too.
        for (const key of msg.voices) voices.get(key)?.voice.end(), voices.get(key)?.feed.stop?.(), voices.delete(key);
        return emit(out, msg);
      }
      let v = voices.get(msg.voice);
      if (msg.kind === 'end') {
        if (v) v.ending = msg; // closed once what was pushed is out (settle)
        else other?.(msg);
        return;
      }
      if (!takes(msg)) return other?.(msg);
      if (v?.ending) close(msg.voice, v), (v = null); // frames after its end start it again
      v ??= start(msg.voice);
      if (msg.meta !== undefined) v.meta = msg.meta;
      v.last = performance.now();
      v.feed(msg);
    },
    stop() {
      clearInterval(settle);
      for (const v of voices.values()) v.voice.end(), v.feed.stop?.();
      voices.clear();
    },
  };
}

export function dispose() {
  offEngine();
}
