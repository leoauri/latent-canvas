#!/usr/bin/env node
// Models of every shape in a real browser, with real inference: the tiny ones of test/fixtures/models (make.py says what each
// computes). Their inputs and outputs read from the config alone and as anira has them, whole buffers through each, a folder
// of them dropped on the canvas, and blocks wired together with streams running through.
//
//   npm test, or on its own: node test/models.mjs        (its own rig on port 5367)
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), FIXTURES = path.join(ROOT, 'test/fixtures/models');
const env = { ...process.env, E2E_PORT: '5367', REDAW_SIGNAL_URL: '', REDAW_MODULE_DIRS: 'modules' };
const rig = async (...a) => (await promisify(execFile)(process.execPath, [path.join(ROOT, 'scripts/e2e.mjs'), ...a], { env, cwd: ROOT, maxBuffer: 1e8 })).stdout.trim();
const t0 = Date.now();
const step = (s) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(3)}s] ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (what, got) => {
  throw new Error(`${what}; got: ${JSON.stringify(got)}`);
};
const all = (what, got) => {
  const wrong = Object.keys(got).filter((k) => got[k] !== true);
  if (wrong.length) fail(`${what}: ${wrong.join(', ')}`, got);
};
const files = Object.fromEntries(fs.readdirSync(FIXTURES).filter((f) => /\.(json|onnx)$/.test(f)).map((f) => [f, fs.readFileSync(path.join(FIXTURES, f)).toString('base64')]));
const PRELUDE = `
  const { vfs, loader } = __redaw.runtime, L = (p) => loader.get(p);
  const B = L('modules/blocks/store.js'), K = L('modules/blocks/kinds.js'), V = L('app/canvas/view.js'), M = L('lib/models.js'), S = L('lib/streams.js'), D = L('lib/streamModel.js'), Au = L('lib/audio.js');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, ms = 10000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) { const v = await fn(); if (v) return v; } throw new Error('timed out: ' + fn); };
  const FILES = (globalThis.FILES ??= {});
  const file = (n) => new File([Uint8Array.from(atob(FILES[n]), (c) => c.charCodeAt(0))], n);
  const filesOf = (m) => new Map(Object.keys(FILES).filter((n) => n.startsWith(m + '.')).map((n) => [n, file(n)]));
  const load = (m) => D.createStreamModel({ files: filesOf(m), sampleRate: 48000 });
  const make = (n, fn) => Float32Array.from({ length: n }, (_, i) => fn(i));
  const same = (a, b, by = 1e-5) => a.length === b.length && a.every((x, i) => Math.abs(x - b[i]) <= by);
  const of = (kind) => B.blocks.value.find((b) => b.kind === kind);
  const block = (name) => B.blocks.value.find((b) => b.model?.name === name);
  const collect = (id) => { const got = []; got.off = S.subscribe(id, (m) => got.push(m)); return got; };
`;
async function run(tab, body) {
  const r = JSON.parse(await rig(tab, 'eval', `async () => { ${PRELUDE} try { return JSON.stringify({ value: await (async () => { ${body} })() }) } catch (e) { return JSON.stringify({ error: String(e?.stack || e) }) } }`));
  if (r.error) throw new Error(`${tab}: ${r.error}`);
  return r.value;
}

async function buffers() {
  const read = await run('A', `
    const out = {};
    for (const m of ['gain', 'swap', 'minus', 'scale', 'split', 'turn', 'encode', 'decode', 'make', 'meter']) {
      const { io, problem } = await D.describeModel(filesOf(m)), model = await load(m);
      const of = (x) => JSON.stringify([x.inputs, x.outputs, x.params, x.values]);
      out[m] = problem ?? (of(io) === of(model) && io.unitRate === model.rate);
      model.destroy();
    }
    return out;`);
  all('read from the config alone as anira has it', read);
  all('whole buffers', await run('A', `
    const N = 5120, a = make(N, (i) => Math.sin(i / 20)), b = make(N, (i) => i / N), r = {};
    const run = async (m, data, fn) => { const model = await load(m); try { const x = await model.render(data); r[m] = !x.missed && (await fn(x, model)); } finally { model.destroy(); } };
    await run('gain', a, async (x, model) => { model.setParam('gain', 3); const y = await model.render(a); model.setParam('gain', null); return same(x.data, a) && same(y.data, a.map((v) => 3 * v)) && same((await model.render(a)).data, a); });
    await run('swap', [a, b], (x) => same(x.channels[0], b) && same(x.channels[1], a) && same(x.data, a.map((v, i) => (v + b[i]) / 2)));
    await run('minus', { a, b }, (x) => same(x.data, a.map((v, i) => v - b[i])));
    await run('scale', { audio: a, z: make(40, (i) => (i % 4 ? 9 : i / 4)) }, (x) => same(x.data, a.map((v, i) => v * Math.floor(i / 512))));
    await run('split', b, (x) => same(x.outputs[0].data, b.map((v) => 2 * v)) && x.outputs[1].name === 'means' && same(x.outputs[1].data, make(40, (i) => (Math.floor(i / 4) * 512 + 255.5) / N)));
    await run('turn', make(40, (i) => i), (x) => same(x.data, make(40, (i) => -i)));
    await run('encode', make(48000, () => 0.5), (x, m) => m.rate === 46.875 && x.data.length === 184 && same(x.data.slice(8), make(176, () => 0.5), 1e-3));
    await run('decode', make(40, () => 0.3), (x) => same(x.data.slice(500, 9500), make(9000, () => 0.3), 1e-3));
    await run('make', 0.2, (x) => x.data.length === 19 * 512 && same(x.data, make(19 * 512, () => 0.25)));
    const meter = await load('meter');
    r.nothingToRender = await meter.render(a).then(() => false, (e) => /no streamed output/.test(e.message));
    meter.destroy();
    r.missingInput = await load('minus').then(async (m) => { try { return await m.render({ a }).then(() => false, (e) => /no data for b/.test(e.message)); } finally { m.destroy(); } });
    return r;`));
  step('models of every shape, read and run: parameters, stereo, two inputs, two outputs, latents to latents, none in, none out');
}

async function kinds() {
  all('what a tensor is', await run('A', `
    const { readIo } = L('lib/modelIo.js');
    const t = (name, channels, time, more) => ({ name, axes: [['batch', 1], ['channel', channels], ['time', time]], ...more });
    const io = (inputs, outputs, meta = {}) => readIo(JSON.stringify({ models: [], inputs, outputs }), meta, 48000);
    const kinds = (x) => [...x.inputs, ...x.outputs].map((s) => s.kind + ' ' + s.channels + 'x' + s.samples).join();
    const error = (fn) => { try { fn(); return ''; } catch (e) { return e.message; } };
    const c = io([t('x', 3, 512)], [t('y', 32, 1)], { control: ['time_s', 'a', 'b'], sample_rate: 24000 });
    return {
      stereo: kinds(io([t('x', 2, 512)], [t('y', 6, 256)])) === 'audio 2x512,audio 6x256',
      framesInAUnit: kinds(io([t('x', 1, 4096)], [t('y', 32, 4)])) === 'audio 1x4096,latent 32x4',
      fewLatents: kinds(io([t('x', 32, 4)], [t('y', 32, 4)])) === 'latent 32x4,latent 32x4',
      said: kinds(io([t('x', 2, 16)], [t('y', 1, 16)], { tensors: { x: 'audio', y: 'latent' } })) === 'audio 2x16,latent 1x16',
      saidWrong: /x is “video”/.test(error(() => io([t('x', 2, 16)], [], { tensors: { x: 'video' } }))),
      control: c.inputs[0].kind === 'latent' && c.inputs[0].dim === 2 && c.unitRate === 24000 / 512,
      window: kinds(io([t('x', 1, 3000, { window: { min: 3000, max: 3000 }, overlap: 2488 })], [t('y', 1, 512)])) === 'audio 1x512,audio 1x512',
      dynamic: kinds(io([t('x', 2, 'dynamic')], [t('y', 2, 'dynamic', { window: { min: 64, max: 512 } })], { quantum: 2048 })) === 'audio 2x2048,audio 2x512',
      optional: JSON.stringify(io([t('x', 1, 512), t('y', 1, 512)], [], { optional: ['x', 'y'] }).inputs.map((s) => !!s.optional)) === '[false,true]',
      buffer: /picture: .*buffer/.test(error(() => io([t('picture', 3, 8, { role: 'buffer' })], []))),
      frameRate: io([t('x', 4, 1)], [], { frame_rate: 20 }).unitRate === 20 && io([t('x', 4, 1)], []).unitRate === null,
    };`));
  step('audio or latents: from the shape, or as the meta file says');
}

async function live() {
  await run('A', `{ const r = await L('net/modules.js').add('blocks'); if (!r.ok) throw new Error(JSON.stringify(r)); }`);
  await rig('A', 'click', '.canvas-hud, .canvas-surface').catch(() => {}); // a gesture, for the audio context
  all('a folder of models', await run('A', `
    V.view.value = { x: 0, y: 0, zoom: 0.6 };
    const { canvasItems } = L('app/canvas/items.js');
    const list = Object.keys(FILES).map((n) => Object.assign(file(n), { folder: 'models' }));
    const took = await canvasItems().find((i) => i.id === 'blocks').onDrop({ files: list, asset: null }, { x: 1000, y: 560 });
    const b = B.blocks.value, rect = (x) => { const s = K.sizeOf(x); return [x.x, x.y, x.x + s.w * x.scale, x.y + s.h * x.scale]; };
    const apart = b.every((x, i) => b.slice(i + 1).every((y) => { const p = rect(x), q = rect(y); return p[2] < q[0] || q[2] < p[0] || p[3] < q[1] || q[3] < p[1]; }));
    const ports = (n) => K.portsOf(block(n)).map((p) => (p.out ? '>' : '') + p.name + ':' + p.type).join();
    const spaced = b.every((x) => { const s = K.sizeOf(x), at = K.portsOf(x); return at.every((p, i) => p.x > 8 && p.x < s.w - 8 && at.slice(i + 1).every((q) => Math.hypot(p.x - q.x, p.y - q.y) > 40)); });
    return {
      each: b.length === 10 && took.length === list.length, apart, spaced,
      usualSize: b.every((x) => x.scale === 1 / 0.6),
      gain: ports('gain') === 'in:audio,gain:control,>out:audio', minus: ports('minus') === 'a:audio,b:audio,>out:audio', scale: ports('scale') === 'audio:audio,z:latents,>out:audio',
      split: ports('split') === 'in:audio,>twice:audio,>means:latents,>peak:control', encode: ports('encode') === 'in:audio,>out:latents', decode: ports('decode') === 'in:latents,>out:audio',
      make: ports('make') === 'level:control,>out:audio', meter: ports('meter') === 'in:audio,>peak:control',
      notLoaded: Object.keys(M.runtimes.value).length === 0,
    };`));
  step('a folder of them dropped: a block for each');

  all('wired', await run('A', `
    const r = {}, sr = 48000, ctx = Au.audioContext();
    await ctx.resume();
    // Sources: two streams of audio and one of latents, each constant, in blocks as they would come in
    const size = () => ({ w: 60, h: 60 }), source = (type) => ({ label: 'Source', about: '', size, ports: () => [{ name: 'out', out: true, type, x: 30, y: 46 }], streams: (b) => [b.stream] });
    globalThis.offs = [K.blockKinds.add('test-audio', source('audio')), K.blockKinds.add('test-latents', source('latents')),
      K.blockKinds.add('test-number', { label: 'Number', about: '', size, ports: () => [{ name: 'out', out: true, type: 'control', x: 30, y: 46 }], value: (b) => b.value })];
    const send = (id, message, frames) => { let next = ctx.currentTime * sr; const t = setInterval(() => { for (; next <= ctx.currentTime * sr; next += frames) S.emit(id, { start: Math.round(next), voice: id, ...message }); }, 5); return () => (clearInterval(t), S.emit(id, { kind: 'end', voice: id, start: Math.round(next) })); };
    const flat = (n, v) => new Float32Array(n).fill(v);
    const stops = { a: send('t.a', { kind: 'audio', data: flat(1024, 0.6) }, 1024), b: send('t.b', { kind: 'audio', data: flat(700, 0.2) }, 700), z: send('t.z', { kind: 'latent', data: Float32Array.of(0.5, 0, 0, 0), dim: 4, rate: 50 }, 960) };
    const add = (kind, x, s) => B.addBlock(kind, { x, y: 40, ...s });
    const a = add('test-audio', 40, { stream: 't.a' }), b = add('test-audio', 160, { stream: 't.b' }), z = add('test-latents', 280, { stream: 't.z' }), two = add('test-number', 400, { value: 2 });
    const wire = (from, out, to, input) => { if (!K.fits(from.id + ':' + out, to.id + ':' + input)) throw new Error('does not fit: ' + input); B.setWire(to.id + ':' + input, from.id + ':' + out); };
    const id = (n, port) => K.streamsAt(block(n).id, port)[0];
    const audio = (n) => (m) => m.kind === 'audio' && !m.missed && m.data;
    const settled = (got, v) => until(() => { const x = got.filter((m) => m.kind !== 'end').slice(-4); return x.length === 4 && x.every((m) => m.data.every((s) => Math.abs(s - v) < 0.01)); }).then(() => true);

    // Two inputs: nothing comes out while one has nothing, then their difference, aligned; and it pauses again
    wire(a, 'out', block('minus'), 'a');
    const diff = collect(id('minus', 'out'));
    await until(() => M.runtimes.value['blocks.' + block('minus').id]?.status === 'ready');
    await sleep(300);
    r.waits = diff.length === 0;
    wire(b, 'out', block('minus'), 'b');
    r.difference = await settled(diff, 0.4);
    const units = diff.filter((m) => m.kind === 'audio');
    r.inOrder = units.slice(1).every((m, i) => Math.abs(m.start - units[i].start - units[i].data.length) <= 1);
    B.setWire(block('minus').id + ':b', null);
    await sleep(400);
    const n = diff.length;
    await sleep(200);
    r.pauses = diff.length === n;

    // Audio with latents of another rate; a parameter, and back to its default
    wire(a, 'out', block('scale'), 'audio'), wire(z, 'out', block('scale'), 'z');
    r.scaled = await settled(collect(id('scale', 'out')), 0.3);
    wire(a, 'out', block('gain'), 'in'), wire(two, 'out', block('gain'), 'gain');
    const louder = collect(id('gain', 'out'));
    r.set = await settled(louder, 1.2);
    B.setWire(block('gain').id + ':gain', null);
    r.byDefault = await settled(louder, 0.6);

    // An encoder into a model on latents into a decoder, 24 kHz inside
    wire(a, 'out', block('encode'), 'in'), wire(block('encode'), 'out', block('turn'), 'in'), wire(block('turn'), 'out', block('decode'), 'in');
    const codes = collect(id('turn', 'out')), end = collect(id('decode', 'out'));
    r.chain = await settled(end, -0.6);
    const latent = codes.at(-1);
    r.latents = latent.dim === 4 && Math.abs(latent.rate - 46.875) < 1e-6;

    // Latents held longer than a voice may be silent, end to end: one voice throughout, which still ends once nothing comes
    const long = M.runModel('blocks.' + block('turn').id, { out: 't.long' }), held = collect('t.long'), from = ctx.currentTime * sr;
    for (let i = 0; i < 4; i++) {
      await until(() => ctx.currentTime * sr >= from + i * 0.6 * sr);
      long.handler({ kind: 'latent', data: Float32Array.of(i + 1, 0, 0, 0), dim: 4, rate: 1 / 0.6, start: Math.round(from + i * 0.6 * sr), voice: 'long' });
    }
    await until(() => held.some((m) => m.kind === 'latent' && Math.abs(m.data[0] + 4) < 1e-5));
    const frames = held.filter((m) => m.kind === 'latent');
    r.heldIsOneVoice = !held.some((m) => m.kind === 'end') && frames.slice(1).every((m, i) => Math.abs(m.start - frames[i].start - sr / m.rate) <= 1);
    r.heldEnds = await until(() => held.at(-1).kind === 'end').then(() => true);
    long.stop(), held.off();

    // Several outputs, and values read whole
    wire(b, 'out', block('split'), 'in');
    r.twice = await settled(collect(id('split', 'twice')), 0.4);
    r.means = await settled(collect(id('split', 'means')), 0.2);
    r.peak = await until(() => Math.abs(K.valueAt(block('split').id, 'peak') - 0.2) < 1e-6);
    wire(a, 'out', block('meter'), 'in');
    r.meter = await until(() => Math.abs(K.valueAt(block('meter').id, 'peak') - 0.6) < 1e-6);
    wire(block('meter'), 'peak', block('make'), 'level'); // loads it; nothing takes its sound yet
    const made = collect('blocks.' + block('make').id);
    await until(() => M.runtimes.value['blocks.' + block('make').id]?.status === 'ready');
    await sleep(200);
    r.idle = made.length === 0;
    const out = B.addBlock('speakers', { x: 520, y: 40 });
    wire(block('make'), 'out', out, 'in');
    r.made = await settled(made, 0.6);

    // Stereo through a model: mono goes to both sides, the mix stays in data
    wire(a, 'out', block('swap'), 'in');
    const swapped = collect(id('swap', 'out'));
    r.monoIntoStereo = (await settled(swapped, 0.6)) && swapped.at(-1).channels.length === 2;
    stops.a(), stops.b(), stops.z();
    r.ends = await until(() => [diff, louder, end, swapped].every((g) => g.at(-1).kind === 'end')).then(() => true);
    r.valueGone = await until(() => K.valueAt(block('meter').id, 'peak') === null);
    const stats = Object.values(M.runtimes.value).map((x) => x.model?.stats());
    r.noErrors = stats.every((s) => s && !s.errors) || JSON.stringify(stats);
    return r;`));
  step('blocks wired: two inputs aligned, waiting and pausing; parameters; encoder to latents to decoder; several outputs; values; no input; stereo');
  console.log(await rig('A', 'screenshot'));

  // An audio input: a device that hums, opened by a click on its block and not before
  await run('A', `
    globalThis.asked = 0;
    navigator.mediaDevices.getUserMedia = async () => { asked++; const ctx = Au.audioContext(), osc = ctx.createOscillator(), to = ctx.createMediaStreamDestination(); osc.frequency.value = 440; osc.connect(to); osc.start(); return to.stream; };
    const b = B.addBlock('input', { x: 640, y: 40, scale: 1 });
    B.setWire(block('gain').id + ':in', b.id + ':out');`);
  await sleep(300);
  all('audio input', await run('A', `
    const b = of('input'), heard = collect('blocks.' + block('gain').id), r = { closedAtFirst: asked === 0 && !Au.inputs.value['blocks.' + b.id] };
    const surface = document.querySelector('.canvas-surface'), box = surface.getBoundingClientRect(), [x, y] = V.toScreen(b.x + 80, b.y + 42);
    surface.setPointerCapture = () => {};
    for (const type of ['down', 'up']) surface.dispatchEvent(new PointerEvent('pointer' + type, { clientX: box.left + x, clientY: box.top + y, bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', button: 0 }));
    r.opens = await until(() => Au.inputs.value['blocks.' + b.id]?.status === 'open') && asked === 1;
    r.throughTheModel = await until(() => heard.filter((m) => m.kind === 'audio').slice(-3).some((m) => Math.max(...m.data) > 0.5)).then(() => true);
    B.removeBlock(b.id);
    r.closes = await until(() => !Au.inputs.value['blocks.' + b.id]).then(() => true);
    return r;`));
  step('an audio input opened by a click, through a model');

  // Left and right at the speakers
  all('stereo', await run('A', `
    const { createMixer } = L('lib/audioBlocks.js'), sr = 48000, ctx = new OfflineAudioContext(2, 4096, sr);
    const mixer = await createMixer(ctx, { delay: 0 });
    mixer.push(new Float32Array(512).fill(0.25), 1024, new Float32Array(512).fill(0.5));
    mixer.push(new Float32Array(512).fill(0.125), 2048);
    await sleep(100);
    const got = await ctx.startRendering(), at = (c, i) => got.getChannelData(c)[i];
    return { left: at(0, 1100) === 0.25, right: at(1, 1100) === 0.5, mono: at(0, 2100) === 0.125 && at(1, 2100) === 0.125, silent: at(0, 100) === 0 };`));
  step('stereo and mono at the speakers');
}

let failed = false;
try {
  await rig('down');
  await rig('up');
  await rig('A', 'goto');
  const r = JSON.parse(await rig('A', 'wait', `() => { const L = (p) => __redaw.runtime.loader.get(p); return L('net/session.js')?.status.value === 'ready' && L('net/modules.js').library.value?.length > 0; }`, '20000'));
  if (!r.ok) fail('A is not ready', r);
  await run('A', `globalThis.FILES = ${JSON.stringify(files)};`);
  await buffers();
  await kinds();
  await live();
  const errors = JSON.parse(await rig('A', 'console')).filter((l) => /\[(pageerror|error)\]|canvas item/.test(l));
  if (errors.length) fail('errors in A', errors);
  step('PASS');
} catch (e) {
  failed = true;
  console.error(`FAIL: ${e.stack}`);
} finally {
  await rig('down').catch(() => {});
}
process.exit(failed ? 1 : 0);
