// A model, whatever goes in and out of it: a port for each stream, parameter and value its config has (lib/modelIo.js).
// The vector that comes in live is one voice of it, and each voice of a stream (a clip, say) another, so they run in
// parallel and don't disturb each other.
import { signal, computed, effect, untracked } from '@preact/signals';
import { audioContext } from '../../../lib/audio.js';
import { engineOn } from '../../../lib/engine.js';
import { openModel, closeModel, runModel, runtimes, storeModel } from '../../../lib/models.js';
import { describeModel } from '../../../lib/streamModel.js';
import { framesOf } from '../../../lib/modelIo.js';
import { connect, emit } from '../../../lib/streams.js';
import { persist } from '@live/runtime';
import { blockById, addBlock, updateBlock, newScale, wires, parts, setWire } from '../store.js';
import { blockKinds, valueAt, streamsAt, neededAfter, fits, glow } from '../kinds.js';
import { isModelFile, modelFilesFor, modelsIn } from '../../../app/assetDrag.js';
import { showMessage } from '../../../app/canvas/Canvas.jsx';
import { act } from '../../../net/shared.js';

const TICK_MS = 10;
const USUAL_RATE = 48000 / 1024; // vectors per second, where neither the model nor what comes after it says one
/** The id a block's model is open under, and of the stream of its first output. */
const modelId = (id) => `blocks.${id}`;
const runs = persist('blocks.model.runs', {}); // block id -> its run (lib/models.js runModel), while the model is loaded
const odd = persist('blocks.model.odd', {}); // block id -> what comes in that the model can't take
const setIn = (sig, id, v) => sig.peek()[id] !== v && (sig.value = { ...sig.peek(), [id]: v });

// ---- ports -----------------------------------------------------------------------------------

const UNKNOWN = { inputs: [{ kind: 'latent' }], outputs: [{ kind: 'audio' }], params: [], values: [] };
/**
 * The block's inputs and outputs. They are stored with the model, so that everyone has them, whether it is loaded or not.
 * Blocks from before that show those of the loaded model, or one in and one out: the names are the same.
 */
function ioOf(b) {
  if (b.model?.io) return b.model.io;
  const m = b.model && runtimes.value[modelId(b.id)]?.model;
  return m ? { inputs: m.inputs ?? [m.input], outputs: m.outputs ?? [m.output], params: m.params ?? [], values: m.values ?? [], unitRate: m.rate } : UNKNOWN;
}

const WIDTH = 200, SPACE = 64;
/** { w, h, ins, outs, ports }: a lone stream's port is in or out, the others have their tensor's name, and labels. */
function layout(b) {
  const io = ioOf(b), used = new Set();
  const port = (t, lone, more) => {
    let name = lone ?? String(t.name).replaceAll(':', '_');
    while (used.has(name)) name += '_';
    used.add(name);
    return { name, t, label: t.name ?? name, ...more };
  };
  const stream = (list, lone) => (t) => port(t, list.length === 1 ? lone : null, { type: t.kind === 'audio' ? 'audio' : 'latents', stream: true });
  const whole = (t) => port(t, null, { type: t.size === 1 ? 'control' : 'vector' });
  const streamsIn = io.inputs.map(stream(io.inputs, 'in')), streamsOut = io.outputs.map(stream(io.outputs, 'out')); // first, so that they get those names
  const ins = [...streamsIn, ...io.params.map(whole)];
  const outs = [...streamsOut, ...io.values.map(whole)].map((p) => ({ ...p, out: true }));
  for (const p of ins) if (p.type === 'latents') p.takes = b.model ? ['vector', 'latents'] : ['vector', 'latents', 'audio'];
  const w = Math.max(WIDTH, Math.max(ins.length, outs.length) * SPACE), h = ins.length > 1 || outs.length > 1 ? 128 : 100;
  const spread = (list, y) => list.forEach((p, i) => ((p.x = (w * (i + 0.5)) / list.length), (p.y = y)));
  spread(ins, 16);
  spread(outs, h - 16);
  return { w, h, ins, outs, ports: [...ins, ...outs] };
}
const portOf = (b, name) => layout(b).ports.find((p) => p.name === name);

// ---- what it says ----------------------------------------------------------------------------

const wired = (id) => Object.entries(wires.value).some((ends) => ends.some((end) => parts(end)[0] === id));
const heard = (id) => Object.values(wires.value).some((from) => parts(from)[0] === id);
const flow = (list) => {
  if (list.length !== 1) return list.length ? `${list.length} streams` : 'values';
  const [t] = list;
  return t.kind === 'audio' ? (t.channels > 1 ? `${t.channels}-ch audio` : 'audio') : `${t.dim ?? t.channels} channels`;
};

function status(b) {
  if (!b.model) return 'drop a model here';
  if (!engineOn.value) return 'engine off';
  const rt = runtimes.value[modelId(b.id)];
  if (!rt) return wired(b.id) ? 'loading' : 'loads once it is wired';
  if (rt.status === 'loading') return rt.detail ?? 'loading';
  if (rt.status === 'error') return `error: ${rt.error}`;
  const io = ioOf(b), { ins } = layout(b), at = (p) => (ins.length > 1 ? `${p.label} ` : '');
  for (const p of ins) {
    const v = p.type === 'audio' ? null : valueAt(b.id, p.name), want = p.t.dim ?? p.t.size;
    if (v !== null && [v].flat().length !== want) return `${at(p)}takes ${want} channels, gets ${[v].flat().length}`;
  }
  if (odd.value[b.id]) return odd.value[b.id];
  // Nothing is made up for an input without a stream: the model waits for it.
  const empty = ins.filter((p) => p.stream && !p.t.optional && valueAt(b.id, p.name) === null && !streamsAt(b.id, p.name).length);
  if (empty.length && io.inputs.length > 1) return `waits for ${empty.map((p) => p.label).join(', ')}`;
  return `${runs.value[b.id]?.active?.value ? 'running' : 'ready'}, ${io.inputs.length ? `${flow(io.inputs)} → ` : ''}${flow(io.outputs)}`;
}

/** What a value of the model (read whole, not a stream) is now, or null while it doesn't run. */
function valueOf(b, port) {
  const p = portOf(b, port);
  if (!p?.out || p.stream) return null;
  const v = runs.value[b.id]?.values?.value[p.t.name];
  return v ? (p.type === 'control' ? v[0] : [...v]) : null;
}

// ---- what runs -------------------------------------------------------------------------------

function start(id) {
  const model = computed(() => runtimes.value[modelId(id)]?.model ?? null);
  const runner = signal(null);
  // A model takes a lot of memory, and a dropped folder can have many: each is loaded when it is first wired, and stays.
  let used = false;
  const needed = computed(() => (used ||= wired(id)));
  const ref = computed(() => JSON.stringify(blockById(id)?.model ?? null));
  // One without inputs would run forever: it does while something is wired to its outputs.
  const goes = computed(() => !!model.value && ((model.value.inputs ?? [1]).length > 0 || heard(id)));

  /** Feeds one input: the streams wired to it, and the vector there as a voice of its own. */
  function feed(run, m, p, i) {
    const to = run.inputs[i], alone = run.inputs.length === 1;
    const streams = computed(() => streamsAt(id, p.name).join('\n')); // one string, so that it only changes when they do
    const offs = [effect(() => {
      setIn(odd, id, undefined);
      if (!streams.value) return;
      const list = streams.value.split('\n');
      // A model with several inputs goes by the voices' names, so there they keep them if they can.
      const cut = list.map((s) => connect(s, to, alone || list.length > 1 ? { tag: s } : {}));
      return () => cut.forEach((off) => off());
    })];
    if (p.type === 'latents') {
      const { dim } = p.t, latents = `${modelId(id)}.latents${i ? `.${i}` : ''}`;
      const isLive = computed(() => valueAt(id, p.name)?.length === dim);
      offs.push(effect(() => {
        if (!isLive.value) return;
        const ctx = audioContext(), off = connect(latents, to);
        const rate = untracked(() => (m.rate ? m.rate * framesOf(p.t) : layout(blockById(id)).outs.reduce((r, o) => r ?? neededAfter(id, o.name, 'rate'), null) ?? USUAL_RATE));
        const timer = setInterval(() => {
          const v = valueAt(id, p.name);
          if (v?.length === dim) emit(latents, { kind: 'latent', data: Float32Array.from(v), dim, rate, start: ctx.currentTime * ctx.sampleRate, voice: 'live' });
        }, TICK_MS);
        return () => (clearInterval(timer), off());
      }));
    }
    return () => offs.forEach((off) => off());
  }

  const offs = [
    effect(() => {
      const r = JSON.parse(ref.value);
      if (r && needed.value) openModel(modelId(id), r);
      else closeModel(modelId(id));
    }),
    effect(() => {
      if (!goes.value) return;
      const m = model.value;
      const other = (msg, input) => {
        if (msg.kind === 'end') return;
        const what = msg.kind === 'latent' ? `${msg.dim} channels` : msg.channels ? `${msg.channels.length}-channel audio` : 'audio';
        setIn(odd, id, `${(m.inputs?.length ?? 1) > 1 ? `${input} ` : ''}can't take ${what}`);
      };
      const run = runModel(modelId(id), { other });
      setIn(runs, id, run);
      runner.value = run;
      return () => {
        runner.value = null;
        if (runs.peek()[id] === run) setIn(runs, id, undefined); // on a reload the new version's is there already
        run.stop();
      };
    }),
    effect(() => {
      const run = runner.value;
      if (!run) return;
      const cut = untracked(() => {
        const m = model.peek();
        return layout(blockById(id)).ins.map((p, i) => (p.stream ? feed(run, m, p, i) : effect(() => {
          const v = valueAt(id, p.name), fine = v !== null && [v].flat().length === p.t.size;
          m.setParam(p.t.name, fine ? v : null); // its default while nothing sets it
        })));
      });
      return () => cut.forEach((off) => off());
    }),
  ];
  return () => offs.reverse().forEach((off) => off());
}

// ---- drops -----------------------------------------------------------------------------------

/** Sets block b's model. Wires to ports the new one doesn't have, or that no longer fit, go. */
const setModel = (b, model) => act('set model', () => {
  updateBlock(b.id, { model });
  for (const [to, from] of Object.entries(wires.peek())) if ([to, from].some((end) => parts(end)[0] === b.id) && !fits(from, to)) setWire(to, null);
});

const GAP = 24;
/** A block for each model, in rows around p. */
function place(models, p) {
  const s = newScale(), sizes = models.map((model) => layout({ model }));
  const columns = Math.ceil(Math.sqrt(models.length)), w = Math.max(...sizes.map((z) => z.w)) + GAP;
  const rows = [];
  for (let i = 0; i < models.length; i += columns) rows.push(Math.max(...sizes.slice(i, i + columns).map((z) => z.h)) + GAP);
  const top = p.y - (rows.reduce((a, h) => a + h, -GAP) / 2) * s, left = p.x - ((columns * w - GAP) / 2) * s;
  act(models.length > 1 ? `add ${models.length} models` : 'add block', () => models.forEach((model, i) => {
    const above = rows.slice(0, Math.floor(i / columns)).reduce((a, h) => a + h, 0);
    addBlock('model', { x: left + ((i % columns) * w + (w - GAP - sizes[i].w) / 2) * s, y: top + above * s, model, scale: s });
  }));
}

/**
 * Each model among the files gets a block; a single one dropped on a model block takes the place of its model. Files of
 * models that can't be used, and those that belong to none, are left to others.
 */
async function onDrop({ files, asset }, p, b) {
  if (asset && !isModelFile(asset.name)) return false;
  const found = asset ? [await modelFilesFor(asset.hash)] : await modelsIn(files);
  if (!found.length) return false;
  const note = found.length > 1 && showMessage(`Adding ${found.length} models…`, { ms: 0, kind: 'note' });
  const refs = [], took = new Set(), failed = [];
  for (const m of found) {
    try {
      if (m.error) throw new Error(m.error);
      const { problem } = await describeModel(m.files);
      if (problem) throw new Error(problem);
      refs.push(await storeModel(m.files, m.name));
      for (const f of m.files.values()) took.add(f);
    } catch (e) {
      failed.push(`“${[m.config?.folder, m.name].filter(Boolean).join('/')}”: ${e.message || e}`);
    }
  }
  if (note) note.remove();
  if (failed.length) showMessage(`${failed.length === 1 ? 'A model was' : `${failed.length} models were`} not added. ${failed.join('; ')}`, { ms: 0 });
  if (found.length === 1 && refs.length && b?.kind === 'model' && blockById(b.id)) setModel(b, refs[0]);
  else if (refs.length) place(refs, p);
  return asset ? true : [...took];
}

// ---- the kind --------------------------------------------------------------------------------

const clip = (ctx, text, width) => {
  if (ctx.measureText(text).width <= width) return text;
  let n = text.length;
  while (n > 1 && ctx.measureText(`${text.slice(0, n)}…`).width > width) n--;
  return `${text.slice(0, n)}…`;
};
const inputAt = (b, name) => {
  const p = portOf(b, name);
  return p && !p.out ? p : null;
};

export const dispose = blockKinds.add('model', {
  order: 30,
  label: 'Model',
  about: 'Runs a model, with an input and an output for each stream it has. Drop a model on it, from Assets or from your files. A folder of models dropped on the canvas gives a block for each.',
  size: (b) => layout(b),
  ports: (b) => layout(b).ports,
  streams(b, port) {
    const { outs } = layout(b), i = outs.findIndex((p) => p.name === port);
    return outs[i]?.stream ? [i ? `${modelId(b.id)}.${outs[i].t.name}` : modelId(b.id)] : [];
  },
  value: valueOf,
  rate(b, port) {
    const p = inputAt(b, port), { unitRate } = ioOf(b);
    return p?.type === 'latents' && unitRate ? unitRate * framesOf(p.t) : null;
  },
  dim: (b, port) => inputAt(b, port)?.t.dim ?? (inputAt(b, port)?.type === 'vector' ? inputAt(b, port).t.size : null),
  onDrop,
  level: (b, port) => (portOf(b, port)?.stream ? Number(!!runs.value[b.id]?.active?.value) : glow(valueOf(b, port))),
  draw(ctx, b) {
    const { w, h, ins, outs } = layout(b), middle = h / 2 - 4;
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ececf1';
    ctx.font = '600 14px system-ui, sans-serif';
    ctx.fillText(clip(ctx, b.model?.name ?? 'Model', w - 24), w / 2, middle);
    ctx.fillStyle = '#9a9aa3';
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillText(clip(ctx, status(b), w - 16), w / 2, middle + 17);
    ctx.font = '10px system-ui, sans-serif';
    for (const [list, y] of [[ins, 34], [outs, h - 27]]) if (list.length > 1) for (const p of list) ctx.fillText(clip(ctx, p.label, w / list.length - 6), p.x, y);
  },
  start, // on a reload the model stays open: the new version is already using it
  removed: (id) => closeModel(modelId(id)),
});
