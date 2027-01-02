#!/usr/bin/env node
// The agent's audio_health tool (live/chat/audioHealth.js) in a real browser, with real inference: nothing playing, a healthy
// stream through a model, and a problem made at each stage in turn, which has to show up there and not elsewhere.
//
//   npm test, or on its own: node test/audiohealth.mjs        (its own rig on port 5397)
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), FIXTURES = path.join(ROOT, 'test/fixtures/models');
const env = { ...process.env, E2E_PORT: '5397', REDAW_SIGNAL_URL: '', REDAW_MODULE_DIRS: 'modules' };
const rig = async (...a) => (await promisify(execFile)(process.execPath, [path.join(ROOT, 'scripts/e2e.mjs'), ...a], { env, cwd: ROOT, maxBuffer: 1e8 })).stdout.trim();
const t0 = Date.now();
const step = (s) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(3)}s] ${s}`);
const files = Object.fromEntries(['gain.model.json', 'gain.meta.json', 'gain.onnx', 'slow/slow.model.json', 'slow/slow.onnx'].map((f) => [path.basename(f), fs.readFileSync(path.join(FIXTURES, f)).toString('base64')]));
const PRELUDE = `
  const L = (p) => __redaw.runtime.loader.get(p);
  const M = L('lib/models.js'), S = L('lib/streams.js'), Au = L('lib/audio.js'), IO = L('lib/audioIO.js');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, ms = 30000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) { const v = await fn(); if (v) return v; } throw new Error('timed out: ' + fn); };
  const health = async (input = { seconds: 2 }) => { const r = await L('chat/tools.js').runTool({ id: 't', name: 'audio_health', input }, {}); if (r.is_error) throw new Error(r.content); return r.content; };
  const open = async (m) => {
    const ref = await M.storeModel(new Map(Object.keys(FILES).filter((n) => n.startsWith(m + '.')).map((n) => [n, new File([Uint8Array.from(atob(FILES[n]), (c) => c.charCodeAt(0))], n)])), m);
    M.openModel(m, ref);
    await until(() => { const r = M.runtimes.value[m]; if (r?.status === 'error') throw new Error(r.error); return r?.status === 'ready'; });
  };
`;
async function run(body) {
  const r = JSON.parse(await rig('A', 'eval', `async () => { ${PRELUDE} try { return JSON.stringify({ value: await (async () => { ${body} })() }) } catch (e) { return JSON.stringify({ error: String(e?.stack || e) }) } }`));
  if (r.error) throw new Error(r.error);
  return r.value;
}
/** The report has each of `has`, and none of `not`. */
function check(what, report, has, not = []) {
  const wrong = [...has.filter((x) => !x.test(report)).map((x) => `lacks ${x}`), ...not.filter((x) => x.test(report)).map((x) => `has ${x}`)];
  if (wrong.length) throw new Error(`${what}: ${wrong.join(', ')}; got:\n${report}`);
  step(`${what}\n${report}`);
}

async function stages() {
  check('no audio context yet', await run('return health()'), [/^Nothing is playing: the audio context is not made yet/]);
  if (await run('return !!Au.currentContext()')) throw new Error('the tool made an audio context');
  await rig('A', 'click', '.canvas-hud, .canvas-surface').catch(() => {}); // a gesture, for the audio context
  await run(`await Au.audioContext().resume(); globalThis.out = IO.openOutput(); await until(out.ready); await open('gain');`);
  check('nothing playing', await run('return health()'), [/=> Nothing was playing/], [/No problem/]);

  // A stream in real time, as a timeline would make it, through the model to the speakers
  await run(`
    const ctx = Au.audioContext(), sr = 48000, data = Float32Array.from({ length: 1024 }, (_, i) => 0.001 * Math.sin(i / 20));
    let next = ctx.currentTime * sr;
    setInterval(() => { for (; next <= ctx.currentTime * sr; next += 1024) S.emit('t.in', { kind: 'audio', data, start: Math.round(next), voice: 'v' }); }, 5);
    globalThis.through = (id) => { const m = M.runModel(id), offs = [S.connect('t.in', m), S.connect(id, out)]; return () => (offs.forEach((f) => f()), m.stop()); };
    globalThis.stop = through('gain');
    await sleep(2500);`);
  const healthy = await run('return health()');
  check('healthy', healthy, [/no underruns/, /clock kept up/, /mixer: \d+ blocks, 0 late/, /model gain \(gain\): 1 voice, \d+ units out, 0 missed; \d+ inferences of/, /inference threads: \d+% busy/, /=> No problem at any stage/], [/NaN|Infinity|undefined|null/]);

  // What Firefox doesn't have
  check('healthy, in a browser that says less', await run(`
    const types = Object.getOwnPropertyDescriptor(PerformanceObserver, 'supportedEntryTypes');
    Object.defineProperty(Au.currentContext(), 'playbackStats', { value: undefined, configurable: true });
    Object.defineProperty(PerformanceObserver, 'supportedEntryTypes', { value: ['paint'], configurable: true });
    try { return await health(); } finally { delete Au.currentContext().playbackStats; Object.defineProperty(PerformanceObserver, 'supportedEntryTypes', types); }`), [/no underrun counter .*; the audio clock kept up/, /=> No problem at any stage/], [/no underruns/]);

  check('the main thread blocked', await run(`
    setTimeout(function hog() { const end = performance.now() + 900; while (performance.now() < end); }, 600);
    return health();`), [/main thread: \d+ STALLS? .* the longest (8|9|1\d)\d\d ms/, /no underruns/, /=> The main thread was held up/], [/too slow/, /audio thread itself/]);

  await run(`stop(); await open('slow'); globalThis.stop = through('slow'); await sleep(2000);`);
  check('a model too slow for real time', await run('return health({ seconds: 3 })'), [/model slow \(slow\): .* MISSED/, /=> model slow \(slow\) is too slow for real time/, /no underruns/], [/main thread was held up/, /audio thread itself/, /model gain/]);

  await run(`
    stop(); M.closeModel('slow'); globalThis.stop = through('gain');
    const ctx = Au.audioContext();
    await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob(["registerProcessor('hog', class extends AudioWorkletProcessor { process() { const end = Date.now() + 8; while (Date.now() < end); return true; } })"], { type: 'text/javascript' })));
    globalThis.hog = new AudioWorkletNode(ctx, 'hog');
    hog.connect(ctx.destination);
    await sleep(1500);`);
  check('a worklet too slow', await run('return health()'), [/UNDERRUNS/, /=> The audio thread itself did not keep up/], [/too slow for real time/, /main thread was held up/]);

  await run('hog.disconnect(); stop(); await Au.audioContext().suspend();');
  check('suspended', await run('return health()'), [/^Nothing is playing: the audio context is suspended/]);
}

let failed = false;
try {
  await rig('down');
  await rig('up');
  await rig('A', 'goto');
  const r = JSON.parse(await rig('A', 'wait', `() => __redaw.runtime.loader.get('net/session.js')?.status.value === 'ready'`, '20000'));
  if (!r.ok) throw new Error(`A is not ready: ${JSON.stringify(r)}`);
  await run(`globalThis.FILES = ${JSON.stringify(files)};`);
  await stages();
  const errors = JSON.parse(await rig('A', 'console')).filter((l) => /\[(pageerror|error)\]/.test(l));
  if (errors.length) throw new Error(`errors in A: ${errors.join('\n')}`);
  step('PASS');
} catch (e) {
  failed = true;
  console.error(`FAIL: ${e.stack}`);
} finally {
  await rig('down').catch(() => {});
}
process.exit(failed ? 1 : 0);
