// A decoder model: latents in, audio out. The vector that comes in live is one voice of it, and each
// voice of a stream (a clip, say) another, so they run in parallel and don't disturb each other.
import { signal, computed, effect } from '@preact/signals';
import { audioContext } from '../../../lib/audio.js';
import { engineOn } from '../../../lib/engine.js';
import { openModel, closeModel, runModel, runtimes, storeModel } from '../../../lib/models.js';
import { connect, emit } from '../../../lib/streams.js';
import { persist } from '@live/runtime';
import { blockById, addBlock, updateBlock, newScale } from '../store.js';
import { blockKinds, valueAt, streamsAt } from '../kinds.js';
import { isModelFile, modelFilesFor } from '../../../app/assetDrag.js';
import { act } from '../../../net/shared.js';

const TICK_MS = 10;
/** The id a block's model is open under, and of the stream of its sound. */
const modelId = (id) => `blocks.${id}`;
const live = persist('blocks.model.live', {}); // block id -> the run of its live voice, while there is one

const decoder = (id) => {
  const model = runtimes.value[modelId(id)]?.model;
  return model?.input.kind === 'latent' ? model : null;
};

function status(b) {
  if (!b.model) return 'drop a model here';
  if (!engineOn.value) return 'engine off';
  const rt = runtimes.value[modelId(b.id)];
  if (!rt || rt.status === 'loading') return rt?.detail ?? 'loading';
  if (rt.status === 'error') return `error: ${rt.error}`;
  if (!decoder(b.id)) return 'not a decoder: it takes audio';
  const v = valueAt(b.id, 'in'), { dim } = rt.model.input;
  if (v && v.length !== dim) return `takes ${dim} channels, gets ${v.length}`;
  return live.value[b.id] ? `running, ${dim} channels` : `ready, ${dim} channels`;
}

function start(id) {
  const model = computed(() => decoder(id));
  const runner = signal(null);
  const latents = `${modelId(id)}.latents`;
  const isLive = computed(() => !!runner.value && !!model.value && valueAt(id, 'in')?.length === model.value.input.dim);
  const streams = computed(() => streamsAt(id, 'in').join('\n')); // one string, so that it only changes when they do
  const ref = computed(() => JSON.stringify(blockById(id)?.model ?? null));
  const offs = [
    effect(() => {
      const r = JSON.parse(ref.value);
      if (r) openModel(modelId(id), r);
      else closeModel(modelId(id));
    }),
    effect(() => {
      if (!model.value) return;
      const run = runModel(modelId(id), { other() {} }); // latents of another width are not for this model
      runner.value = run;
      return () => {
        runner.value = null;
        run.stop();
      };
    }),
    effect(() => {
      const run = runner.value;
      if (!run || !streams.value) return;
      const cut = streams.value.split('\n').map((s) => connect(s, run, { tag: s }));
      return () => cut.forEach((off) => off());
    }),
    effect(() => {
      if (!isLive.value) return;
      const { rate, input } = model.peek(), ctx = audioContext();
      const off = connect(latents, runner.peek());
      const timer = setInterval(() => {
        const v = valueAt(id, 'in');
        if (v?.length === input.dim) emit(latents, { kind: 'latent', data: Float32Array.from(v), dim: input.dim, rate, start: ctx.currentTime * ctx.sampleRate, voice: 'live' });
      }, TICK_MS);
      live.value = { ...live.peek(), [id]: timer };
      return () => {
        clearInterval(timer);
        off();
        if (live.peek()[id] === timer) live.value = { ...live.peek(), [id]: undefined }; // on a reload the new version's voice is there already
      };
    }),
  ];
  return () => offs.reverse().forEach((off) => off());
}

/** A model dropped on a model block becomes its model; dropped elsewhere it gets a block. */
async function onDrop({ files, asset }, p, b) {
  const isConfig = (f) => /\.(anira|model)\.json$/i.test(f.name);
  if (asset ? !isModelFile(asset.name) : !files.some(isConfig)) return false;
  const found = asset ? await modelFilesFor(asset.hash) : { files: new Map(files.filter((f) => isModelFile(f.name)).map((f) => [f.name, f])) };
  const model = await storeModel(found.files, found.name);
  if (b?.kind === 'model') act('set model', () => updateBlock(b.id, { model }));
  else addBlock('model', { x: p.x - 100 * newScale(), y: p.y - 50 * newScale(), model });
  return true;
}

export const dispose = blockKinds.add('model', {
  order: 30,
  label: 'Decoder model',
  about: 'Turns latents into sound. Drop a model on it, from Assets or from your files.',
  size: () => ({ w: 200, h: 100 }),
  ports: () => [{ name: 'in', type: 'latents', takes: ['vector', 'latents'], x: 100, y: 16 }, { name: 'out', out: true, type: 'audio', x: 100, y: 84 }],
  streams: (b) => [modelId(b.id)],
  rate: (b) => decoder(b.id)?.rate ?? null,
  dim: (b) => decoder(b.id)?.input.dim ?? null,
  onDrop,
  level: (b) => (live.value[b.id] ? 1 : 0),
  draw(ctx, b) {
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ececf1';
    ctx.font = '600 14px system-ui, sans-serif';
    ctx.fillText(b.model?.name ?? 'Decoder', 100, 46, 180);
    ctx.fillStyle = '#9a9aa3';
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillText(status(b), 100, 63, 180);
  },
  start, // on a reload the model stays open: the new version is already using it
  removed: (id) => closeModel(modelId(id)),
});
