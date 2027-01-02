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
// A model can have any number of inputs and outputs (modelIo.js says how they are read from its config; ref.io lists them,
// also while it isn't loaded). Beyond the first of each: connect(id, m.inputs[1]), and further outputs are streams of their own,
// '<id>.<output name>'. runtimes.value.<id>.model.setParam(name, value) sets a parameter; m.values has what is read whole.
//
// For a whole buffer use renderOffline(id, data): it runs as fast as the model goes and waits for every
// frame, where pushing into a live voice faster than real time loses frames (late units come out as zeros).
import { effect, signal } from '@preact/signals';
import { persist } from '@live/runtime';
import * as blobs from '../net/blobs.js';
import { audioContext } from './audio.js';
import { engineOn } from './engine.js';
import { createStreamModel, describeModel } from './streamModel.js';
import { emit } from './streams.js';
import { framesOf } from './modelIo.js';

/**
 * @typedef {{ name: string, files: string[], hashes: Record<string, string>, added: number, io?: object }} ModelRef
 *   io: modelIo.js describeIo's result; refs stored before it was there have none
 * @typedef {{ status: 'loading' | 'ready' | 'error', ref: ModelRef, error?: string, detail?: string, model?: object }} ModelRuntime
 *   detail: what it waits for while loading; model: lib/streamModel.js createStreamModel's result
 */

// A voice whose feed cannot announce an `end` (audio input) is ended after this long idle, so its state is freed.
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
  const { configName, meta, io } = await describeModel(files); // refuse files without a config early
  const hashes = {};
  for (const [n, f] of files) hashes[n] = await blobs.put(f, { name: n.slice(n.lastIndexOf('/') + 1), type: f.type }); // readDrop's key can be a path
  const label = (typeof meta.model === 'string' && meta.model.trim()) || name || configName.replace(/\.(anira|model)\.json$/i, '');
  return { name: label, files: [...files.keys()], hashes, added: Date.now(), ...(io && { io: JSON.parse(JSON.stringify(io)) }) };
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
 * latent frames out (n * dim, at `rate` per second). Decoder: the reverse. For models with other inputs and outputs see
 * lib/streamModel.js render(). Resolves to { data, frames, missed, ms, dim, rate, sampleRate, outputs }.
 */
export async function renderOffline(id, data, opts) {
  const model = readyModel(id);
  const r = await model.render(data, opts);
  const { input, output } = model;
  return { ...r, dim: output.dim ?? input?.dim, rate: model.rate && model.rate * (output.kind === 'latent' ? output.samples : input?.dim ? framesOf(input) : 1), sampleRate: model.sampleRate };
}

/**
 * Resamples a latent stream at any rate onto a grid of one frame per `hop` context frames, as a
 * zero-order hold: a frame holds from its start for 1 / rate seconds, and every grid point in
 * that span gets it, for fn(frame, start), once the context clock reaches the point. A gap of
 * under a hop keeps the previous frame; a longer one restarts the grid at the next frame, or where `snap` says from there.
 */
function holdResample(hop, fn, snap = (start) => start) {
  const ctx = audioContext();
  let next = null, held = null, until = 0;
  const run = (to) => {
    for (; held && next <= to && next < until; next += hop) fn(held, next);
  };
  const timer = setInterval(() => run(ctx.currentTime * ctx.sampleRate), 5);
  const feed = ({ data, start, rate }) => {
    if (next !== null && start - next <= hop) (until = Math.max(until, start)), run(start - 1);
    else next = snap(start);
    held = data;
    until = start + ctx.sampleRate / rate;
    run(ctx.currentTime * ctx.sampleRate);
  };
  feed.stop = () => clearInterval(timer);
  feed.busy = () => held !== null && next < until;
  /** Whether the latest frame still holds on the context's clock, even if all its grid points are out. */
  feed.holds = () => held !== null && ctx.currentTime * ctx.sampleRate < until;
  return feed;
}

/** Frames, one at a time -> units of tensor `t`, for fn(unit, start). A frame that doesn't follow on starts a new unit. */
function unitsOf(t, hop, fn) {
  const f = framesOf(t);
  if (!(f > 1)) return fn;
  let unit = null, n = 0, from = 0;
  return (frame, at) => {
    if (n && Math.abs(at - (from + n * hop)) > 1) n = 0;
    if (!n) (unit = new Float32Array(t.dim * f)), (from = at);
    for (let c = 0; c < t.dim; c++) unit[c * f + n] = frame[c];
    if (++n === f) (n = 0), fn(unit, from);
  };
}

const RECENT_S = 2; // of a further input's stream, for voices that start a little after it

/**
 * Runs model `id` (which must be ready) on the streams connected to it, and emits what comes out under
 * `out` (default: `id`), and under `<out>.<name>` for each output after the first. Every voice has a state of its own, and
 * they run in parallel. A voice ends on its `end` once its last units are out of the model, and the end goes on after them.
 * A voice whose feed cannot announce an end (audio input) is also ended after VOICE_IDLE_MS idle.
 *
 * With several inputs, the voices are those of the first one. Each goes with the voice of the same name on every other
 * input, or if there is none, with the one that started last there, which then serves several. It makes sound (or latents)
 * while every input has a stream for it (streamModel.js says why, and what `optional` ones do), and pauses otherwise.
 * A model without streamed inputs has one voice, 'made', from now until stop().
 *
 * `other(message, input)`: gets what the model doesn't take (another kind, latents of another width, and those
 * voices' ends), e.g. (m) => emit(out, m) to let it pass. By default it is dropped, and wrong widths are
 * reported in `warnings`. `input`: the name of the input it came to.
 * -> { handler, inputs: [{ name, handler }] (the first is handler too), stop(),
 *      active: signal, whether a voice is there, values: signal { name: Float32Array }, the model's values, {} without a voice }
 */
export function runModel(id, { out = id, other } = {}) {
  const model = readyModel(id);
  const sr = audioContext().sampleRate;
  const inputs = model.inputs ?? [model.input], outputs = model.outputs ?? [model.output];
  const streamOf = (o) => (o ? `${out}.${outputs[o].name}` : out);
  const voices = new Map(); // voice -> { voice, len, feeds, from, last, ending, ends, meta }
  const further = inputs.map(() => new Map()); // per input after the first: voice -> { recent: [message], last }, oldest first
  const active = signal(false), values = signal({});
  const withMeta = (v) => v.meta !== undefined && { meta: v.meta };
  const drop = (key, v) => {
    v.voice?.end();
    v.feeds.forEach((f) => f.stop?.());
    voices.delete(key);
    if (voices.size) return;
    active.value = false;
    values.value = {};
  };
  const close = (key, v) => {
    drop(key, v);
    outputs.forEach((_, o) => {
      const start = v.ends[o] ?? v.ending?.start;
      if (start !== undefined) emit(streamOf(o), { kind: 'end', voice: key, start, ...withMeta(v) }); // else nothing came out: nothing to end
    });
  };
  const drained = (v) => !v.feeds.some((f) => f.busy?.()) && !v.voice?.inFlight?.();
  const settle = setInterval(() => {
    const now = performance.now();
    further.forEach((open, i) => {
      for (const [key, f] of open) if (now - f.last > VOICE_IDLE_MS + (f.recent.at(-1).rate ? 1000 / f.recent.at(-1).rate : 0)) leave(i, key);
    });
    // A voice whose producer can announce an end (clips, models) is closed only on that end, never
    // on idle: a frame that arrives late is only late. The idle reap is for feeds that never end.
    if (inputs.length) for (const [key, v] of voices) {
      if (v.feeds[0].holds?.()) v.last = now; // a long frame still held is not idle
      if (!drained(v)) v.last = now;
      else if (v.ending || (v.feeds[0]?.announcesEnd === false && now - v.last > VOICE_IDLE_MS)) close(key, v);
    }
  }, 10);
  const takes = (msg, i) => {
    const t = inputs[i];
    if (msg.kind !== t.kind) return false;
    const got = msg.kind === 'latent' ? msg.dim : msg.channels?.length ?? 1, want = msg.kind === 'latent' ? t.dim : t.channels ?? 1;
    if (got === want || (msg.kind === 'audio' && (got === 1 || want === 1))) return true; // mono goes to every channel, and any channels mix down to mono
    if (!other) warn(id, msg.kind === 'latent' ? `skipping ${got}-d latents: the model takes ${want}-d` : `skipping ${got}-channel audio: the model takes ${want}`);
    return false;
  };
  /** The model's voice is made with the first thing for it, which also gives the pace of a model that has none of its own. */
  const start = (key, msg) => {
    const len = model.hop ?? (msg?.rate ? (sr / msg.rate) * framesOf(inputs[0]) : sr / 50);
    const v = { last: 0, ending: null, ends: [], from: [], meta: undefined };
    v.voice = model.voice((data, { missed, start, output = 0, channels }) => {
      const t = outputs[output];
      if (t.kind === 'audio') {
        v.ends[output] = start + data.length;
        return emit(streamOf(output), { kind: 'audio', data, ...(channels && { channels }), start, voice: key, ...withMeta(v) });
      }
      const frame = len / (t.samples ?? 1);
      v.ends[output] = start + frame;
      emit(streamOf(output), { kind: 'latent', data, dim: t.dim ?? t.channels, rate: sr / frame, start, missed, voice: key, ...withMeta(v) });
    }, { unitFrames: len, onValues: (x) => (values.value = { ...values.peek(), ...x }) });
    // The model's voice re-blocks (and resamples) audio itself; latents are held onto its frame grid.
    v.feeds = inputs.map((t, i) => {
      const push = inputs.length > 1 ? (data, at) => v.voice.pushTo(i, data, at) : (data, at) => v.voice.push(data, at);
      // Audio input has no `end` to announce, so its voice is the only one idle-reaped.
      if (t.kind !== 'latent') return Object.assign((m) => push(m.channels ?? m.data, m.start), { announcesEnd: false });
      const hop = len / framesOf(t);
      return holdResample(hop, unitsOf(t, hop, push), v.voice.snap);
    });
    voices.set(key, v);
    active.value = true;
    return v;
  };
  /** Feeds voice `v` from input i > 0: `msg`, if it is of the voice that goes with it, and what went before if that is new to it. */
  const follow = (key, v, i, msg) => {
    const open = further[i], from = open.has(key) ? key : [...open.keys()].at(-1);
    v.voice.absent(i, from === undefined);
    if (from !== v.from[i]) {
      v.from[i] = from;
      for (const m of open.get(from)?.recent ?? []) v.feeds[i](m);
    } else if (msg && msg.voice === from) v.feeds[i](msg);
  };
  function leave(i, key) {
    if (!further[i].delete(key)) return;
    for (const [k, v] of voices) if (v.from[i] === key) follow(k, v, i);
  }
  const lead = (msg) => {
    if (msg.kind === 'flush') {
      // Their pending outputs are dropped with the voices; what is connected to us flushes too.
      for (const key of msg.voices) if (voices.has(key)) drop(key, voices.get(key));
      return outputs.forEach((_, o) => emit(streamOf(o), msg));
    }
    let v = voices.get(msg.voice);
    if (msg.kind === 'end') {
      if (v) v.ending = msg; // closed once what was pushed is out (settle)
      else other?.(msg, inputs[0].name);
      return;
    }
    if (!takes(msg, 0)) return other?.(msg, inputs[0].name);
    if (v?.ending) close(msg.voice, v), (v = null); // frames after its end start it again
    if (!v) {
      v = start(msg.voice, msg);
      if (inputs.length > 1) v.voice.absent(0, false), v.voice.snap(msg.start);
      for (let i = 1; i < inputs.length; i++) follow(msg.voice, v, i);
    }
    if (msg.meta !== undefined) v.meta = msg.meta;
    v.last = performance.now();
    v.feeds[0](msg);
  };
  const side = (i) => (msg) => {
    if (msg.kind === 'flush') return msg.voices.forEach((key) => leave(i, key));
    if (msg.kind === 'end') return further[i].has(msg.voice) ? leave(i, msg.voice) : other?.(msg, inputs[i].name);
    if (!takes(msg, i)) return other?.(msg, inputs[i].name);
    if (!further[i].has(msg.voice)) further[i].set(msg.voice, { recent: [], last: 0 });
    const f = further[i].get(msg.voice);
    f.last = performance.now();
    f.recent.push(msg);
    while (f.recent[0].start < msg.start - RECENT_S * sr) f.recent.shift();
    for (const [key, v] of voices) follow(key, v, i, msg);
  };
  let timer = null;
  if (!inputs.length) {
    // Nothing comes in that has a time: units are ordered as the context's clock reaches them.
    const ctx = audioContext(), v = start('made'), len = model.hop ?? sr / 50;
    let next = ctx.currentTime * sr;
    timer = setInterval(() => {
      const now = ctx.currentTime * sr;
      if (now - next > sr) next = now; // the page slept: go on from here
      for (; next <= now; next += len) v.voice.tick(Math.round(next));
    }, 5);
  }
  const handlers = inputs.map((t, i) => ({ name: t.name, handler: i ? side(i) : lead }));
  return {
    handler: handlers[0]?.handler ?? (() => {}),
    inputs: handlers,
    active, values,
    stop() {
      clearInterval(settle);
      clearInterval(timer);
      for (const [key, v] of voices) drop(key, v);
    },
  };
}

export function dispose() {
  offEngine();
}
