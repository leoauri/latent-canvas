// Streaming models on anira: any number of streams of audio or latent frames in, and any number out, beside
// parameters set from outside and values read whole. An encoder takes blocks of `hop` audio samples and gives one
// latent frame per block, a decoder the reverse; which tensor is what is read from the config (modelIo.js).
// The page's main thread drives the handler (push_data / pop_data, as the JUCE example does):
// anira's audio node cannot serve streams at different rates on its two sides.
//
// A model runs unit by unit. One unit (an audio block, or a latent frame) goes in on every streamed input at
// once, and gets exactly one unit popped on every streamed output, in order, so the streams stay aligned:
// a unit whose inference missed (ANIRA_MISSED) is popped and passed
// on like any other (zeros, flagged `missed`), never waited for. Pops are lazy so main-thread
// stalls don't turn into misses: a unit is popped once it is available, or once it is overdue.
//
// Several streamed inputs: a unit is pushed when every input has its part of it, all from the same stretch of time.
// Absence is not data, so while a required input has nothing, the model doesn't run, and what the others have for
// that time is dropped; zeros are never made up for it. The one exception is an input that the meta file lists as
// `optional`: there the model's maker says that zeros mean "nothing", and it gets them while no stream is open.
// Parameters are not streams: one that nobody sets has its default.
//
// A model without streamed inputs makes a unit whenever its voice is told to (tick); one without streamed outputs
// only has values.
import {
  ModelConfig, ContractHandle, Pipeline, InferenceHandler, heap, layout, anira_status, ONNXRUNTIME_WEB_ENGINE_ID,
  ANIRA_DTYPE_F32, ANIRA_DTYPE_F64, ANIRA_DTYPE_I8, ANIRA_DTYPE_U8, ANIRA_DTYPE_I16, ANIRA_DTYPE_I32, ANIRA_DTYPE_I64, ANIRA_DTYPE_BOOL8,
} from '@anira-project/anira';
import { aniraCore, workersStarted } from './anira.js';
import { fixOnnxShapes } from './onnxShapes.js';
import { createResampler } from './resample.js';
import { describeIo, framesOf, readIo } from './modelIo.js';
import { mixOf } from './streams.js';
import { SAMPLE_RATE } from './audio.js';

const OVERDUE_MS = 300; // pop (and count as missed) a unit not available this long after its push
const PREPARED_VOICES = 4; // handlers prepared at load, so that many streams start without a stall
// The host here is the page's main thread: after it was busy, the blocks that queued up meanwhile
// arrive back to back. The contracts declare that as the host's burst (anira sizes the latency and
// the inferences in flight for it), in units of the input: a push still carries one unit.
const BURST_UNITS = 3;
const USUAL_UNIT_RATE = 50; // inferences per second to prepare for, where the model has no rate of its own
const WAIT_S = 2; // how long an input's units are kept for the other inputs to catch up

// The element types of tensors: numbers go in and come out as they are (an int16 of audio is not scaled).
const DTYPES = {
  float32: [ANIRA_DTYPE_F32, Float32Array], float64: [ANIRA_DTYPE_F64, Float64Array],
  int8: [ANIRA_DTYPE_I8, Int8Array], uint8: [ANIRA_DTYPE_U8, Uint8Array], int16: [ANIRA_DTYPE_I16, Int16Array], int32: [ANIRA_DTYPE_I32, Int32Array],
  int64: [ANIRA_DTYPE_I64, BigInt64Array], bool8: [ANIRA_DTYPE_BOOL8, Uint8Array], bool: [ANIRA_DTYPE_BOOL8, Uint8Array],
};
const converter = (Type) => (Type === Float32Array || Type === Float64Array ? null : Type === BigInt64Array ? (x) => BigInt(Math.round(x)) : Math.round);

const basename = (p) => String(p).split(/[\\/]/).pop();

/**
 * Model files by name -> what the model needs. Takes a `*.anira.json` (anira 2.x, upgraded by
 * anira) or a `*.model.json` (3.x), its model file(s), and an optional meta file (`*.meta.json`,
 * or `*_meta.json` / `meta.json`, such as an `export_meta.json`).
 *
 * `io`: its inputs and outputs, as modelIo.js reads them from the config and the meta file (its comment has the meta
 * contract), or null and why in `problem`: loading it then says the same, or anira makes sense of what this can't read.
 * @param {Map<string, Blob>} files
 */
export async function describeModel(files) {
  const names = [...files.keys()];
  const configName = names.find((n) => /\.model\.json$/i.test(n)) ?? names.find((n) => /\.anira\.json$/i.test(n));
  if (!configName) throw new Error(`no model config (*.anira.json or *.model.json) among: ${names.join(', ') || 'no files'}`);
  const metaName = names.find((n) => /(^|[._])meta\.json$/i.test(n));
  const meta = metaName ? JSON.parse(await files.get(metaName).text()) : {};
  const configText = await files.get(configName).text();
  let io = null, problem;
  try {
    io = readIo(configText, meta, SAMPLE_RATE);
  } catch (e) {
    problem = String(e?.message || e);
  }
  return { configName, configText, meta, io, problem };
}

/**
 * What tells the inference Workers (src/anira-worker.js) which loaded model a file belongs to: a last field of the ONNX file, its
 * description, with the address of a word in the shared memory. The word is 2 until the model is destroyed. It is never freed, so no
 * two models get the same. After it are three more that the Workers keep: the inferences run, the microseconds they took together
 * (both wrap around) and the longest one's. (1, as older code has it, says that there is no room for these.)
 */
function modelMark(m) {
  const cell = m._malloc(16);
  heap(m).HEAP32.set([2, 0, 0, 0], cell / 4);
  const text = new TextEncoder().encode(`redaw-model:${String(cell).padStart(12, '0')}`);
  const timing = (reset) => {
    const at = cell / 4, [runs, busyUs, longestUs] = heap(m).HEAP32.slice(at + 1, at + 4);
    if (reset) heap(m).HEAP32[at + 3] = 0;
    return { runs, busyUs, longestUs };
  };
  return { bytes: Uint8Array.from([(6 << 3) | 2, text.length, ...text]), over: () => void (heap(m).HEAP32[cell / 4] = 0), timing };
}

/**
 * The config in v3 spelling (destroys `config`). anira 3.0.0-alpha.3 upgrades a 2.x document
 * without its `state_config`: the state tensors come out as Static inputs and outputs, so every
 * inference would start from a zero state. The pairs are restored here as v3 State tensors
 * (input `role: "state"` fed from its output by `state_source`), which anira then carries.
 */
function upgradeStatePairs(text, config) {
  let v3;
  try {
    v3 = JSON.parse(config.toJson());
  } finally {
    config.destroy();
  }
  const pairs = JSON.parse(text).state_config?.state_pairs ?? [];
  for (const { input_tensor: i, output_tensor: o } of pairs) {
    const input = v3.inputs?.[i], output = v3.outputs?.[o];
    if (!input || !output) throw new Error(`state pair ${i} <- ${o} names no tensor`);
    input.role = 'state';
    input.state_source = output.name;
    output.role = 'state';
  }
  return v3;
}

/**
 * Loads a model and prepares handlers for it at `sampleRate`, one per voice (a stateful model
 * needs its own state per stream, and so its own handler).
 * The result's `inputs` / `outputs` say what flows on each side, `params` and `values` what is set and read whole
 * (modelIo.js describeIo); `input` / `output` are the first of each, or null.
 * `onStatus(text)` says what it is waiting for while it loads.
 */
export async function createStreamModel({ files, sampleRate, onStatus }) {
  const { configText, configName, meta } = await describeModel(files);
  const { anira, context } = await aniraCore();
  const mark = modelMark(anira.module);
  let shapes = null; // the config's tensor extents, written into ONNX files' symbolic dimensions
  const load = (json, fetchModel) =>
    ModelConfig.fromJson(anira, json, {
      baseUrl: 'https://model.invalid/',
      fetchModel,
      fetch: async (url) => {
        const name = basename(new URL(String(url)).pathname);
        const f = files.get(name);
        if (!f) throw new Error(`model file ${name} was not dropped with ${configName}`);
        if (!shapes || !/\.onnx$/i.test(name)) return new Response(f);
        return new Response(new Blob([fixOnnxShapes(new Uint8Array(await f.arrayBuffer()), shapes), mark.bytes]));
      },
    });
  const v3 = upgradeStatePairs(configText, await load(configText, () => false));
  const io = describeIo(v3, meta, sampleRate);
  const { inputs, outputs, params, values } = io;
  // The model runs at its own rate inside; its audio is resampled to and from the context's.
  const { unitRate } = io;
  const specs = { in: v3.inputs ?? [], out: v3.outputs ?? [] };
  const dtypeOf = (spec) => {
    const t = DTYPES[spec.dtype ?? 'float32'];
    if (!t) throw new Error(`${spec.name}: tensors of ${spec.dtype} are not supported here (${Object.keys(DTYPES).join(', ')} are)`);
    return t;
  };
  for (const t of [...inputs, ...params]) dtypeOf(specs.in[t.slot]);
  for (const t of [...outputs, ...values]) dtypeOf(specs.out[t.slot]);
  // The tensor the contract's host blocks count in: the one the config names, else anira's default.
  const anchor = [...inputs, ...outputs].find((t) => t.name === v3.anchor) ?? inputs[0] ?? outputs[0];

  // ONNX models run on the ONNX Runtime Web engine of anira's worker module (several threads per
  // inference); anira's built-in ONNX Runtime runs one thread here, too slow for the decoder.
  for (const entry of v3.models ?? []) if (/^onnx/i.test(entry.engine ?? '') || /\.onnx$/i.test(entry.path ?? '')) entry.engine = ONNXRUNTIME_WEB_ENGINE_ID;
  const extentsOf = (spec) => (spec.axes ?? []).map(([, n]) => n);
  shapes = { inputs: specs.in.map(extentsOf), outputs: specs.out.map(extentsOf) };
  const config = await load(JSON.stringify(v3));
  const hostRate = (unitRate ?? USUAL_UNIT_RATE) * anchor.samples;
  const m = anira.module;
  const handlers = []; // every handler made, for destroy
  const settings = new Map(params.map((p) => [p.name, p.value])); // what the parameters are set to
  const setOn = (handler, p) => {
    const spec = specs.in[p.slot], [, Type] = dtypeOf(spec), convert = converter(Type);
    handler.setStaticInput(p.slot, Type.from(settings.get(p.name), convert ?? ((x) => x)));
  };
  const latenciesOf = (handler) => outputs.map((t) => handler.getLatency(t.slot));

  /** A prepared handler under `hard` (a contract's "hard" object). */
  function prepareHandler(hard) {
    const contract = ContractHandle.fromJson(anira, JSON.stringify({ hard: { on_miss: 'zeros', ...hard } }));
    try {
      contract.hardHostBlocks(anchor.samples, BURST_UNITS * anchor.samples, hostRate);
      const pipeline = Pipeline.create(anira).addInference(config).addEngine(ONNXRUNTIME_WEB_ENGINE_ID);
      const handler = InferenceHandler.create(context, pipeline);
      pipeline.destroy();
      handlers.push(handler);
      for (const p of params) setOn(handler, p);
      const plan = handler.prepare(contract).plans()[handler.getPlan()];
      return { handler, plan, latencies: latenciesOf(handler) };
    } finally {
      contract.destroy();
    }
  }

  /** Prepares a handler again under an explicit budget, no warm-up. */
  function rePrepare(entry, ms) {
    const contract = ContractHandle.fromJson(anira, JSON.stringify({ hard: { on_miss: 'zeros', budget: { ms }, warmup: 'none' } }));
    try {
      contract.hardHostBlocks(anchor.samples, BURST_UNITS * anchor.samples, hostRate);
      entry.handler.prepare(contract);
      entry.latencies = latenciesOf(entry.handler);
    } finally {
      contract.destroy();
    }
  }

  let first;
  try {
    // The warm-up runs on the Workers.
    await workersStarted(context, (n, of, s) => onStatus?.(`starting inference workers: ${n} of ${of} (${s} s)`));
    onStatus?.('warming up');
    first = prepareHandler({ budget: 'measured', warmup: 'until_stable' });
  } catch (e) {
    for (const h of handlers) h.destroy();
    config.destroy();
    mark.over();
    throw e;
  }
  const { plan } = first;
  // The warm-up measured one inference running alone. Voices run in parallel and slow each other
  // down, so every voice gets a budget with headroom, up to most of a hop: a longer latency,
  // which the mixer's delay covers.
  const hopMs = 1000 / (unitRate ?? USUAL_UNIT_RATE);
  const budgetMs = Math.round(Math.min(0.9 * hopMs, Math.max(3 * plan.budgetMs, 0.5 * hopMs)) * 10) / 10;
  try {
    rePrepare(first, budgetMs);
  } catch (e) {
    for (const h of handlers) h.destroy();
    config.destroy();
    mark.over();
    throw e;
  }

  /** A voice: one handler (its own state) and its host memory, driven by push(). */
  function makeVoice({ handler, latencies }) {
    // Host memory: a tensor record for every slot of both sides (in slot order: a push takes all inputs at once), each
    // with its shape and a unit of data, and scratch.
    const T = layout.anira_tensor.size;
    const nIn = specs.in.length, nOut = specs.out.length;
    const sized = (t, spec, shape) => ({ ...t, shape, n: shape.reduce((a, n) => a * n, 1), dtype: dtypeOf(spec) });
    const block = (list, side) => list.map((t) => sized(t, specs[side][t.slot], [t.channels, t.samples]));
    const ins = block(inputs, 'in');
    const outs = block(outputs, 'out').map((t, i) => ({ ...t, seed: 0, latency: latencies[i], pending: [] })); // pending: { at: performance.now(), start } per unit not yet answered; seed: samples of the latency's seeded zeros still to discard
    const reads = values.map((t) => sized(t, specs.out[t.slot], (specs.out[t.slot].axes ?? []).map(([, n]) => n)));
    let size = (nIn + nOut) * T + 16;
    const place = (t) => ((t.shapeAt = size), (size += 8 * Math.max(1, t.shape.length)), (t.dataAt = size), (size += (t.n * t.dtype[1].BYTES_PER_ELEMENT + 7) & ~7));
    const all = [...ins, ...outs, ...reads];
    all.forEach(place);
    const base = m._malloc(size + 8), top = (base + 7) & ~7;
    const inT = top, outT = inT + nIn * T, scratch = outT + nOut * T;
    const init = (t, at) => {
      heap(m).HEAP64.set(t.shape.map(BigInt), (top + t.shapeAt) / 8);
      m._anira_tensor_init_host(at, top + t.dataAt, t.dtype[0], t.shape.length, top + t.shapeAt);
    };
    for (let i = 0; i < nIn; i++) {
      heap(m).HEAP64[scratch / 8] = 0n;
      m._anira_tensor_init_host(inT + i * T, 0, ANIRA_DTYPE_F32, 1, scratch); // an empty tensor: a slot a push leaves out
    }
    for (const t of ins) init(t, inT + t.slot * T);
    for (const t of [...outs, ...reads]) init(t, outT + t.slot * T);
    const memory = (t) => new t.dtype[1](heap(m).HEAPU32.buffer, top + t.dataAt, t.n); // made anew: the heap can grow
    const read = (t) => Float32Array.from(memory(t), Number);
    const native = handler.native();

    let onOutput = null, onValues = null;
    let was = null; // the values before this stream: anira gives those of the last one until it has new ones
    /** Points an output's tensor at `n` samples (a whole unit, or the seed's remainder). */
    const outSamples = (t, n) => init({ ...t, shape: [t.channels, n] }, outT + t.slot * T);
    // offline: a render that waits for every unit (render()): nothing is ever popped as overdue.
    const voice = { units: 0, missed: 0, errors: 0, lastError: null, lastPush: 0, offline: false };

    const available = (slot) => {
      m._anira_handler_get_available_samples(native, slot, 0, scratch);
      return heap(m).HEAPU32[scratch / 4];
    };
    const fail = (where, st) => {
      voice.errors++;
      voice.lastError = `${where}: ${anira.abi.anira_status_string(st) ?? st}`;
    };
    const pop = (t) => m._anira_handler_pop_data(native, outT + t.slot * T, t.slot, scratch + 4);

    /**
     * Pops every unit of an output that is available or overdue, oldest first. The output ring starts with the
     * latency's seeded zeros (any number of samples, not always whole units): those are discarded
     * first, the remainder of a unit in one short pop, so every later pop is one whole unit that
     * answers the oldest pending input unit.
     */
    function drainOutput(t, output) {
      if (!t.pending.length) return;
      const now = performance.now();
      let avail = available(t.slot);
      while (t.seed > 0) {
        const n = t.seed % t.samples || t.samples;
        if (avail < n) return;
        if (n !== t.samples) outSamples(t, n);
        const st = pop(t);
        if (n !== t.samples) outSamples(t, t.samples);
        if (st !== anira_status.ANIRA_OK) return void fail(`pop ${t.name} (latency)`, st);
        t.seed -= n;
        avail -= n;
      }
      while (onOutput && t.pending.length) {
        const due = avail >= t.samples || (!voice.offline && now - t.pending[0].at > OVERDUE_MS);
        if (!due) break;
        const st = pop(t);
        if (st !== anira_status.ANIRA_OK && st !== anira_status.ANIRA_MISSED) {
          fail(`pop ${t.name}`, st);
          break; // a failure (not a miss): try again with the next push
        }
        // Without streamed inputs a pop also orders the next unit, which may have been collected with it.
        avail = ins.length ? Math.max(0, avail - t.samples) : available(t.slot);
        const { start } = t.pending.shift(), missed = st === anira_status.ANIRA_MISSED;
        if (output === 0) voice.units++, missed && voice.missed++;
        onOutput.push(read(t), { missed, start, output });
      }
    }

    /** The values as they are now, when they changed; none before the stream's first inference is done. */
    function readValues() {
      if (!onValues || !reads.length || !voice.lastPush) return;
      if (!outs.length) available(reads[0].slot); // collects what is done; with streamed outputs drainOutput did
      let changed = false;
      const now = reads.map((t, i) => {
        const st = m._anira_handler_get_static_output(native, t.slot, outT + t.slot * T);
        if (st < 0) return (fail(`read ${t.name}`, st), was[i]);
        const v = read(t);
        if (v.some((x, k) => x !== was[i][k])) changed = true;
        return v;
      });
      if (!changed && (voice.told || (voice.units === voice.unitsBefore && performance.now() - voice.firstPush < OVERDUE_MS))) return;
      was = now;
      voice.told = true;
      onValues(Object.fromEntries(reads.map((t, i) => [t.name, now[i]])));
    }

    function drain() {
      outs.forEach((t, i) => onOutput && drainOutput(t, i));
      if (onOutput) readValues();
    }

    const pushed = (start) => {
      voice.lastPush = performance.now();
      voice.firstPush ||= voice.lastPush;
      for (const t of outs) t.pending.push({ at: voice.lastPush, start });
      drain();
      return true;
    };
    /** One unit of every streamed input (channel-major; null: zeros, for an optional one); false if it was refused. */
    voice.push = (units, start) => {
      if (!onOutput) return false;
      ins.forEach((t, i) => {
        const data = units[i], to = memory(t), convert = converter(t.dtype[1]);
        if (!data) to.fill(t.dtype[1] === BigInt64Array ? 0n : 0);
        else if (t.control) {
          // time_s: seconds since the voice's first unit, running on through the unit's samples.
          voice.t0 ??= start;
          const s = (start - voice.t0) / sampleRate, rate = io.unitRate * t.samples;
          let k = 0;
          for (const [c, name] of t.control.entries()) {
            const x = name === 'time_s' ? null : data[k++];
            for (let j = 0; j < t.samples; j++) to[c * t.samples + j] = x ?? s + j / rate;
          }
        } else if (convert) for (let j = 0; j < t.n; j++) to[j] = convert(data[j]);
        else to.set(data.length === t.n ? data : data.subarray(0, t.n));
      });
      const st = m._anira_handler_push_data_multi(native, inT, nIn);
      if (st < 0) return (fail('push', st), false);
      return pushed(start);
    };
    /** Without streamed inputs: the unit that starts at `start` is wanted. */
    voice.tick = (start) => !!onOutput && pushed(start);
    voice.drain = drain;
    voice.inFlight = () => Math.max(0, ...outs.map((t) => t.pending.length));
    /** Starts a new stream: zero state, empty rings (anira_handler_reset). */
    voice.begin = (fn, valuesFn) => {
      m._anira_handler_reset(native);
      for (const t of outs) (t.pending = []), (t.seed = t.latency);
      voice.t0 = null;
      voice.lastPush = voice.firstPush = 0;
      voice.told = false;
      voice.unitsBefore = voice.units;
      was = reads.map((t) => (m._anira_handler_get_static_output(native, t.slot, outT + t.slot * T), read(t)));
      onOutput = typeof fn === 'function' ? { push: fn, flush: () => {} } : fn;
      onValues = valuesFn;
    };
    voice.end = () => {
      if (onOutput) onOutput.flush?.();
      onOutput = null;
      voice.offline = false;
    };
    voice.free = () => m._free(base);
    return voice;
  }

  const idle = [makeVoice(first)];
  const busy = new Set();
  const all = [...idle];
  const grow = () => {
    const v = makeVoice(prepareHandler({ budget: { ms: budgetMs }, warmup: { fixed: 2 } }));
    all.push(v);
    return v;
  };
  for (let i = 1; i < PREPARED_VOICES; i++) idle.push(grow());
  const poll = setInterval(() => busy.forEach((v) => v.drain()), 4);
  // Units an offline render keeps in flight: as many as a burst of the host, which the handler is sized for.
  const RENDER_WINDOW = BURST_UNITS;
  const RENDER_POLL_MS = 2; // how often an offline render looks for finished units (browsers clamp to ~4 ms)
  let alive = true;
  const unitFrames = unitRate ? sampleRate / unitRate : null; // context frames per unit

  /**
   * Context-rate audio in chunks of any length -> model-rate units of tensor `t`, each with
   * the context frame it starts at. A chunk not following on from the last restarts the stream, at the first
   * frame from its start on that `snap` allows. Takes the channels as [Float32Array], or one Float32Array for mono.
   */
  function audioIn(t, unitLen, pushUnit, snap) {
    const rate = sampleRate * (t.samples / unitLen), ratio = unitLen / t.samples; // context frames per model sample
    let rs = null, s0 = 0, expect = 0, skip = 0, unit = null, n = 0, outCount = 0;
    const accumulate = (x) => {
      for (let i = 0; i < x[0].length; ) {
        const k = Math.min(t.samples - n, x[0].length - i);
        x.forEach((c, j) => unit.set(c.subarray(i, i + k), j * t.samples + n));
        (n += k), (i += k);
        if (n === t.samples) {
          pushUnit(unit, Math.round(s0 + outCount * ratio));
          outCount += t.samples;
          (unit = new Float32Array(t.channels * t.samples)), (n = 0);
        }
      }
    };
    return {
      push(data, start) {
        let chans = Array.isArray(data) ? data : [data];
        if (chans.length !== t.channels) chans = t.channels === 1 ? [mixOf(chans)] : Array(t.channels).fill(mixOf(chans));
        if (!rs || Math.abs(start - expect) > 1) {
          s0 = snap(start);
          rs = chans.map(() => (Math.abs(ratio - 1) < 1e-9 ? { push: (x) => x, flush: () => new Float32Array(0) } : createResampler(sampleRate, rate)));
          (skip = Math.round(s0 - start)), (unit = new Float32Array(t.channels * t.samples)), (n = 0), (outCount = 0), (expect = start);
        }
        expect += chans[0].length;
        const drop = Math.min(skip, chans[0].length);
        skip -= drop;
        const x = chans.map((c, i) => rs[i].push(drop ? c.subarray(drop) : c));
        accumulate(x);
      },
      /** Drains the resampler tail and pushes the final zero-padded partial unit. */
      flush() {
        if (!rs) return;
        accumulate(rs.map((r) => r.flush()));
        if (n > 0) pushUnit(unit, Math.round(s0 + outCount * ratio));
        (n = 0), (rs = null);
      },
    };
  }

  /** Model-rate audio units out -> context-rate chunks, each with its context start frame, and `channels` if there are several. */
  function audioOut(t, unitLen, onOut) {
    const rate = sampleRate * (t.samples / unitLen), same = Math.abs(rate - sampleRate) < 1e-6;
    let rs = null, s0 = 0, expect = null, count = 0;
    return {
      push(data, info) {
        let y = Array.from({ length: t.channels }, (_, c) => data.subarray(c * t.samples, (c + 1) * t.samples));
        if (!same) {
          if (expect === null || Math.abs(info.start - expect) > 1) (rs = y.map(() => createResampler(rate, sampleRate))), (s0 = Math.round(info.start)), (count = 0);
          expect = info.start + unitLen;
          y = y.map((c, i) => rs[i].push(c));
          if (!y[0].length) return;
          info = { ...info, start: s0 + count };
          count += y[0].length;
        }
        onOut(mixOf(y), y.length > 1 ? { ...info, channels: y } : info);
      },
      /** Drains the resampler tail so the stream ends at the same length a zero-padded flush gives. */
      flush() {
        if (!rs) return;
        const y = rs.map((r) => r.flush());
        if (y[0].length) {
          const info = { missed: false, start: s0 + count };
          onOut(mixOf(y), y.length > 1 ? { ...info, channels: y } : info);
          count += y[0].length;
        }
        (rs = null);
      },
    };
  }

  /** Units of latents out -> frames, each with its own start (mostly one per unit). */
  function latentOut(t, unitLen, onOut) {
    if (t.samples === 1) return { push: onOut, flush: () => {} };
    return {
      push(data, info) {
        for (let i = 0; i < t.samples; i++) onOut(Float32Array.from({ length: t.dim }, (_, c) => data[c * t.samples + i]), { ...info, start: info.start + (i * unitLen) / t.samples });
      },
      flush: () => {},
    };
  }
  /** What a raw voice's outputs go through on their way out. */
  const outlet = (unitLen, onOut) => {
    const to = outputs.map((t) => (t.kind === 'audio' ? audioOut : latentOut)(t, unitLen, onOut));
    return {
      push: (data, info) => to[info.output].push(data, info),
      flush: () => to.forEach((o) => o.flush()),
    };
  };

  /**
   * Puts the units of several inputs together: unit k of each, once all have it. What some input has no unit for is
   * dropped, except for an optional one no stream is open on (absent).
   */
  function joiner(push) {
    const queues = inputs.map(() => []), absent = inputs.map(() => true);
    const longest = Math.ceil(WAIT_S * (unitRate ?? USUAL_UNIT_RATE));
    const free = (i) => inputs[i].optional && absent[i];
    function pump() {
      for (;;) {
        if (queues.some((q, i) => !q.length && !free(i))) return;
        const heads = queues.filter((q, i) => q.length && !free(i)).map((q) => q[0].k);
        if (!heads.length) return;
        const k = Math.max(...heads);
        for (const q of queues) while (q.length && q[0].k < k) q.shift();
        if (queues.some((q, i) => q[0]?.k !== k && !free(i))) continue;
        const units = queues.map((q) => (q[0]?.k === k ? q.shift() : null));
        push(units.map((u) => u?.data ?? null), units.find((u) => u).start);
      }
    }
    return {
      add(i, k, data, start) {
        queues[i].push({ k, data, start });
        if (queues[i].length > longest) queues[i].shift();
        pump();
      },
      /** Whether no stream is open on input i. */
      absent: (i, is) => absent[i] !== is && ((absent[i] = is), pump()),
    };
  }

  return {
    inputs, outputs, params, values,
    input: inputs[0] ?? null, output: outputs[0] ?? null,
    latency: first.latencies[0] ?? 0,
    modelRate: io.hop ? unitRate * io.hop : null,
    /** Context frames per unit, so per latent frame (not always whole when the rates differ); null: the model has no rate of its own. */
    hop: unitFrames,
    sampleRate,
    /** Units per second: latent frames, where a unit has one. null: as many as come in. */
    rate: unitRate,
    meta,
    /** The warm-up's figures (one inference alone), the budget every voice runs with, and how many of its inferences can run at once (1 with a state). */
    plan: plan && { budgetMs, measuredMs: plan.budgetMs, medianMs: plan.medianMs, rtFactor: plan.rtFactor, rtVerdict: plan.rtVerdict, parallel: plan.rtParallel },
    /** Sets a parameter (a number, or one per element) for every voice, from the next inference on; null: its default. */
    setParam(name, value) {
      const p = params.find((x) => x.name === name);
      if (!p) throw new Error(`the model has no parameter ${name}`);
      const v = value == null ? p.value : Array.from([value].flat());
      if (v.length !== p.size) throw new Error(`${name} takes ${p.size} values, not ${v.length}`);
      if (!alive || v.every((x, i) => x === settings.get(name)[i])) return;
      settings.set(name, v);
      for (const h of handlers) setOn(h, p);
    },
    /**
     * A voice for one stream: { push(data, start), inFlight(), end() }. Its outputs go to onOutput(data,
     * { missed, start, output }) in stream order, one per input unit (the latency's seeded zeros are
     * discarded); `output`: which of `outputs`; audio of several channels has them in `channels`, and their mix as data.
     * push takes audio in chunks of any length (or [Float32Array], one per channel), latents a unit at a time.
     * With several streamed inputs, give each its own: pushTo(i, data, start), latents at the starts that snap(frame)
     * allows (the first one from a frame on), and say absent(i, true or false) as streams come and go.
     * Without any, tick(start) makes the unit that starts there. onValues({ name: Float32Array }): the model's values,
     * whenever they change. `unitFrames`: context frames per unit, for a model without a rate of its own.
     * Prepared handlers are reused, from a fresh state; more are made on demand
     * (which blocks the page for the new handler's warm-up).
     */
    voice(onOutput, { onValues, unitFrames: len = unitFrames ?? sampleRate / USUAL_UNIT_RATE } = {}) {
      if (!alive) throw new Error('the model was destroyed');
      const v = idle.shift() ?? grow(); // the longest idle: its last stream's inferences are long done
      v.begin(outlet(len, onOutput), onValues);
      busy.add(v);
      // Several inputs are cut at the same places: a grid of units from the first frame that comes in.
      const several = inputs.length > 1 && joiner((units, start) => v.push(units, start));
      let origin = null;
      const snap = (start) => {
        if (!several) return start;
        origin ??= start;
        return origin + Math.ceil((start - origin) / len - 1e-6) * len;
      };
      const feeds = inputs.map((t, i) => {
        const unit = several ? (data, start) => several.add(i, Math.round((start - origin) / len), data, start) : (data, start) => v.push([data], start);
        return t.kind === 'audio' ? audioIn(t, len, unit, snap) : { push: unit, flush: () => {} };
      });
      return {
        push: (data, start) => feeds[0].push(data, start),
        pushTo: (i, data, start) => feeds[i].push(data, start),
        snap,
        absent: (i, is) => several && several.absent(i, is),
        tick: (start) => v.tick(start),
        /** Units pushed and not yet out. */
        inFlight: () => v.inFlight(),
        end() {
          if (!busy.delete(v)) return;
          v.end();
          idle.push(v);
        },
      };
    },
    /**
     * Offline: runs a whole stream through a fresh voice as fast as the inferences go, not at the
     * pace of the clock. Each unit is waited for, so none misses (unlike a live voice, which pops a
     * unit that is late as zeros). Takes what the input takes: context-rate audio (Float32Array, or one per channel in
     * an array), or latent frames (Float32Array of n * dim, frame-major). With several streamed inputs, an object
     * of them by name, all from the same start (as many units as the shortest has; zeros for an optional one that isn't
     * there); without any, how many seconds. Resolves to
     * { data, channels?, frames, missed, ms, outputs }: the first output's latent frames (n * dim) or context-rate
     * audio; `outputs`: [{ name, data, channels? }] of all; `frames`: units out; `ms`: how long it took. Runs on its own handler,
     * beside live voices (they share the inference threads). `onProgress(done, total)` per unit;
     * `signal` (AbortSignal) stops it.
     */
    async render(data, { onProgress, signal } = {}) {
      if (!alive) throw new Error('the model was destroyed');
      if (!outputs.length) throw new Error('the model has no streamed output to render: its values can only be read live');
      const t0 = performance.now(), len = unitFrames ?? sampleRate / USUAL_UNIT_RATE;
      const given = inputs.length > 1 ? inputs.map((t) => data?.[t.name]) : [data];
      const parts = inputs.map((t, i) => {
        const units = [], x = given[i];
        if (!x) {
          if (t.optional) return null;
          throw new Error(`no data for ${t.name}`);
        }
        if (t.kind === 'audio') {
          const a = audioIn(t, len, (u) => units.push(u), (s) => s);
          a.push(x, 0);
          a.flush();
        } else {
          const f = framesOf(t), w = t.dim;
          for (let k = 0; (k + 1) * f * w <= x.length; k++) {
            const u = x.subarray(k * f * w, (k + 1) * f * w);
            units.push(f === 1 ? u : Float32Array.from(u, (_, j) => u[(j % f) * w + Math.floor(j / f)]));
          }
        }
        return units;
      });
      const total = inputs.length ? Math.min(...parts.filter(Boolean).map((p) => p.length)) : Math.ceil((data * sampleRate) / len);
      if (!Number.isFinite(total)) throw new Error('nothing to render');
      const v = idle.shift() ?? grow();
      const out = outputs.map(() => []);
      let missed = 0;
      v.begin(outlet(len, (y, info) => (out[info.output].push(info.channels ?? [y]), info.output === 0 && info.missed && missed++)));
      v.offline = true;
      // Results are polled: anira has no non-blocking completion signal. Its waiting pop
      // (anira_handler_pop_data_wait) blocks the calling thread, and handlers run on the page's
      // main thread, so it would freeze the page. A render on its own thread could use it instead.
      // A timer, not a back-to-back message loop, so the main thread is free between polls.
      const poll = () => new Promise((r) => setTimeout(r, RENDER_POLL_MS));
      const check = () => {
        if (signal?.aborted) throw signal.reason ?? new Error('aborted');
        if (!alive) throw new Error('the model was destroyed');
      };
      try {
        for (let i = 0; i < total; i++) {
          check();
          while (v.inFlight() >= RENDER_WINDOW) {
            await poll();
            check();
            v.drain();
          }
          const start = Math.round(i * len);
          if (!(inputs.length ? v.push(parts.map((p) => p?.[i] ?? null), start) : v.tick(start))) throw new Error(`push refused: ${v.lastError}`);
          onProgress?.(i + 1, total);
        }
        while (v.inFlight()) {
          await poll();
          check();
          v.drain();
        }
      } finally {
        v.end();
        if (alive) idle.push(v);
      }
      const joined = out.map((pieces, o) => {
        const channels = (pieces[0] ?? [null]).map((_, c) => {
          const all = new Float32Array(pieces.reduce((a, y) => a + y[c].length, 0));
          let at = 0;
          for (const y of pieces) all.set(y[c], at), (at += y[c].length);
          return all;
        });
        return { name: outputs[o].name, data: mixOf(channels), ...(channels.length > 1 && { channels }) };
      });
      const { name, ...main } = joined[0];
      return { ...main, outputs: joined, frames: total, missed, ms: performance.now() - t0 };
    },
    /**
     * Totals over every voice; `voices`: streaming now, `handlers`: prepared; `inference`: what the Workers timed, offline renders
     * too (modelMark). `resetLongest`: the longest run is counted anew from here.
     */
    stats: ({ resetLongest = false } = {}) => {
      const sum = { units: 0, missed: 0, errors: 0, lastError: null, voices: busy.size, handlers: all.length, inference: mark.timing(resetLongest) };
      for (const v of all) (sum.units += v.units), (sum.missed += v.missed), (sum.errors += v.errors), (sum.lastError = v.lastError ?? sum.lastError);
      return sum;
    },
    destroy() {
      if (!alive) return;
      alive = false;
      clearInterval(poll);
      for (const h of handlers) h.destroy();
      for (const v of all) v.free();
      config.destroy();
      mark.over();
    },
  };
}
