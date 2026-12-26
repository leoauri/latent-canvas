#!/usr/bin/env node
// The fulldim module in real browsers: adding points, going to them, sliding, linking, pinning and removing with a
// mouse, the width of a made-up model, shortcuts next to those of the timeline, and sharing with a peer.
//
//   npm test, or on its own: node test/fulldim.mjs        (its own rig on port 5337)
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = { ...process.env, E2E_PORT: '5337', REDAW_SIGNAL_URL: '', REDAW_MODULE_DIRS: 'modules' };
const rig = async (...a) => (await promisify(execFile)(process.execPath, [path.join(ROOT, 'scripts/e2e.mjs'), ...a], { env, cwd: ROOT, maxBuffer: 1e8 })).stdout.trim();
const t0 = Date.now();
const step = (s) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(3)}s] ${s}`);
const fail = (what, got) => {
  throw new Error(`${what}; got: ${JSON.stringify(got)}`);
};
const PRELUDE = `
  const { vfs, loader } = __redaw.runtime, L = (p) => loader.get(p);
  const F = L('modules/fulldim/store.js'), S = L('modules/fulldim/space.js'), B = L('modules/blocks/store.js'), K = L('modules/blocks/kinds.js'), V = L('app/canvas/view.js'), M = L('lib/models.js');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, ms = 10000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) { const v = await fn(); if (v) return v; } throw new Error('timed out: ' + fn); };
  const surface = document.querySelector('.canvas-surface');
  surface.setPointerCapture = () => {};
  const pointer = (type, [x, y]) => surface.dispatchEvent(new PointerEvent('pointer' + type, { clientX: x, clientY: y, bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', button: 0 }));
  const client = (x, y) => { const r = surface.getBoundingClientRect(), [sx, sy] = V.toScreen(x, y); return [r.left + sx, r.top + sy]; };
  const drag = (a, ...to) => { pointer('move', client(...a)); pointer('down', client(...a)); for (const b of to) pointer('move', client(...b)); pointer('up', client(...(to.at(-1) ?? a))); };
  const key = (k) => { const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }); document.body.dispatchEvent(e); return e.defaultPrevented; };
  const of = (kind) => F.points.value.findLast((p) => p.kind === kind);
  const xy = (p) => { const c = F.placeOf(p); return [c.x, c.y]; };
  const handle = (p, i, n) => { const [x, y] = xy(p); return [x + (i - (n - 1) / 2) * 22, y + (F.isLine(p) ? 9 : 18) + 18]; };
  const out = () => K.valueAt(B.blocks.value.find((b) => b.kind === 'fulldim').id, 'out');
  const near = (a, b) => a?.length === b?.length && a.every((v, i) => Math.abs(v - b[i]) < 1e-5);
`;
async function run(tab, body) {
  const r = JSON.parse(await rig(tab, 'eval', `async () => { ${PRELUDE} try { return JSON.stringify({ value: await (async () => { ${body} })() }) } catch (e) { return JSON.stringify({ error: String(e?.stack || e) }) } }`));
  if (r.error) throw new Error(`${tab}: ${r.error}`);
  return r.value;
}
async function open(tab, hash) {
  await rig(tab, 'goto', ...(hash ? [hash] : []));
  const r = JSON.parse(await rig(tab, 'wait', `() => { const L = (p) => __redaw.runtime.loader.get(p); return L('net/session.js')?.status.value === 'ready' && L('net/modules.js').library.value?.length > 0; }`, '20000'));
  if (!r.ok) fail(`${tab} is not ready`, r);
}
const add = (id) => `{ const r = await L('net/modules.js').add('${id}'); if (!r.ok) throw new Error(JSON.stringify(r)); }`;
const all = (what, got) => {
  const wrong = Object.keys(got).filter((k) => got[k] !== true);
  if (wrong.length) fail(`${what}: ${wrong.join(', ')}`, got);
};
const noErrors = async (tab) => {
  const errors = JSON.parse(await rig(tab, 'console')).filter((l) => /\[(pageerror|error)\]|canvas item|drift/.test(l));
  if (errors.length) fail(`errors in ${tab}`, errors);
};

async function main() {
  await open('A');
  const mods = await run('A', `${add('fulldim')} L('app/canvas/view.js').view.value = { x: 0, y: 0, zoom: 1 }; return [...vfs.modules.keys()].sort().join();`);
  if (mods !== 'fulldim') fail('it needs no other module', mods);
  await rig('A', 'click', '.fulldim-pill');
  for (const label of ['Origin', 'Random', 'Unexplored', 'Hyperspiral']) await rig('A', 'click', `[data-fulldim-kind] button:text-is("${label}")`);
  all('adding', await run('A', `
    const kinds = F.points.value.map((p) => p.kind).join(), vec = F.vectorOf(of('unexplored'));
    // Dragged out of the window onto the canvas
    const button = document.querySelector('[data-fulldim-kind=random] button'), [x, y] = client(120, 420);
    button.dispatchEvent(new PointerEvent('pointerup', { clientX: x, clientY: y, bubbles: true, button: 0 }));
    const dropped = of('random');
    const r = { kinds: kinds === 'origin,random,unexplored,spiral', width: vec.length === 128, still: F.points.value.length === 5, place: Math.round(dropped.x) === 120 && Math.round(dropped.y) === 420, active: near(F.activeVector.value, F.vectorOf(dropped)) };
    F.removePoint(dropped.id);
    r.silentWhenGone = F.activeVector.value === null;
    const off = F.widths.add('test', { dim: () => 5 });
    r.widthFromOutside = F.dims.value === 5 && F.vectorOf(of('origin')).length === 5;
    off();
    r.andBack = F.dims.value === 128;
    L('ui/windows.js').closeWindow(L('ui/windows.js').findWindow('fulldim').id);
    return r;`));
  step('by itself: points added from the window, of a width that other code says');
  // The wiring that the README shows, as a session's own code would have it.
  await run('A', `${add('blocks')}
    const B1 = L('modules/blocks/store.js'), K1 = L('modules/blocks/kinds.js');
    K1.blockKinds.add('fulldim', { label: 'Fulldim', about: '', size: () => ({ w: 110, h: 60 }), ports: () => [{ name: 'out', out: true, type: 'vector', x: 55, y: 46 }], value: () => F.activeVector.value });
    F.widths.add('fulldim', { dim: () => { const b = B1.blocks.value.find((x) => x.kind === 'fulldim'); return b && K1.neededAfter(b.id, 'out', 'dim'); } });
    B1.addBlock('fulldim', { x: 0, y: 0 });`);

  all('the width of the model', await run('A', `
    const f = B.blocks.value.find((b) => b.kind === 'fulldim'), g = B.addBlock('gain', { x: 700, y: 120, gain: 1 });
    B.updateBlock(f.id, { x: 700, y: 20 });
    const m = B.addBlock('model', { x: 700, y: 260 });
    B.setWire(g.id + ':in', f.id + ':out');
    B.setWire(m.id + ':in', g.id + ':out');
    B.updateBlock(m.id, { model: { name: 'counter', files: [], hashes: {}, added: 0 } });
    const id = 'blocks.' + m.id, got = [];
    await until(() => M.runtimes.value[id]?.status === 'error');
    M.runtimes.value = { ...M.runtimes.value, [id]: { status: 'ready', ref: {}, model: { input: { kind: 'latent', dim: 12 }, output: { kind: 'audio', channels: 1 }, rate: 20, hop: 2205, destroy() {}, voice: (o) => ({ push: (u, start) => (got.push([...u]), o(new Float32Array(2205), { start })), end() {}, inFlight: () => false }) } } };
    const r = { throughGain: F.dims.value === 12 };
    for (const p of F.points.value) F.updatePoint(p.id, { origin: { x: 100, y: 100 }, random: { x: 400, y: 100 }, unexplored: { x: 100, y: 400 }, spiral: { x: 400, y: 400 } }[p.kind]);
    drag(xy(of('random')));
    r.oldWidth = out().length === 128 && got.length === 0;
    r.enter = key('Enter') && out().length === 12;
    F.reroll(of('unexplored').id), F.reroll(of('spiral').id);
    r.all12 = F.vectorOf(of('unexplored')).length === 12 && F.vectorOf(of('origin')).length === 12;
    await until(() => got.length > 1);
    r.reachesModel = near(got.at(-1), out());
    const e = await L('chat/tools.js').runTool({ id: 't', name: 'replace_in_code', input: { find: 'The points, as everyone in the session has them', replace: 'The points, as everyone has them', module: 'fulldim' } }, {});
    const applied = await L('chat/tools.js').runTool({ id: 't', name: 'apply_changes', input: { label: 'reload' } }, {});
    await sleep(100);
    r.widthAfterReload = !e.is_error && !applied.is_error && L('modules/fulldim/store.js') !== F && L('modules/fulldim/store.js').wantedDim.value === 12;
    key('Escape');
    r.left = out() === null;
    return r;`));
  step('points take the width of the model behind a gain, and reach it');

  all('lines', await run('A', `
    const r = {}, o = of('origin'), a = of('random'), u = of('unexplored'), va = F.vectorOf(a);
    drag(xy(o));
    r.origin = near(out(), Array(12).fill(0));
    drag(handle(o, 0, 2), [300, 200], xy(a)); // link
    let m = of('mix');
    r.linked = m?.t === 0.5 && m.a === o.id && m.b === a.id;
    drag(xy(m), [280, 130], [325, 110]);
    m = of('mix');
    r.slid = Math.abs(m.t - 0.75) < 0.01 && near(out(), va.map((v) => v * m.t));
    drag(xy(m), [520, 100]);
    m = of('mix');
    r.beyond = Math.abs(m.t - 1.4) < 0.01;
    drag(xy(m), [250, 100]);
    m = of('mix');
    const was = out();
    drag(xy(a), [400, 160]); // moving an end moves the line, not the vector
    r.arrangement = Math.round(F.placeOf(m).y) === 130;
    F.goTo(m.id);
    r.sameVector = near(out(), was);
    drag(handle(m, 0, 2)); // pin
    const c = of('copy');
    r.pinned = near(F.vectorOf(c), was) && F.active.value === c.id && Math.hypot(xy(c)[0] - xy(m)[0], xy(c)[1] - xy(m)[1]) > 35;
    F.goTo(m.id), drag(handle(m, 0, 2));
    r.pinnedOnce = F.points.value.filter((p) => p.kind === 'copy').length === 1;
    F.goTo(u.id);
    drag(handle(u, 0, 3), xy(of('mix'))); // to a place on a line: to its copy
    r.linkedToCopy = of('mix').b === c.id;
    const n = F.points.value.length;
    F.goTo(u.id);
    drag(handle(u, 0, 3), [600, 500]);
    r.linkedToNothing = F.points.value.length === n;
    const m2 = of('mix');
    drag(xy(m2), [m2 && 700, 600]);
    r.tornOff = !F.pointById(m2.id) && F.points.value.length === n - 1;
    return r;`));
  step('linked, slid, pinned and torn off');

  all('at another zoom', await run('A', `
    const r = {}, canvas = L('app/canvas/items.js').canvasItems().find((i) => i.id === 'fulldim'), before = F.points.value;
    for (const zoom of [0.05, 40]) {
      V.view.value = { x: 1e4, y: 1e4, zoom };
      const w = (px) => 1e4 + px / zoom, a = F.addPoint('random', { x: w(200), y: w(500) }), b = F.addPoint('random', { x: w(400), y: w(500) });
      r['size ' + zoom] = Math.abs(canvas.bounds().at(-1).w * zoom - 36) < 1e-6;
      F.goTo(a.id);
      drag([w(200 - 22), w(500 + 36)], [w(300), w(520)], [w(400), w(500)]);
      const m = of('mix');
      r['linked ' + zoom] = m.a === a.id && m.b === b.id;
      drag([w(300), w(500)], [w(350), w(500)]);
      r['slid ' + zoom] = Math.abs(of('mix').t - 0.75) < 0.01;
      F.removePoint(a.id), F.removePoint(b.id);
    }
    V.view.value = { x: 0, y: 0, zoom: 1 };
    r.cleanedUp = F.points.value.length === before.length;
    return r;`));
  step('the usual size at any zoom');

  all('spirals', await run('A', `
    const r = {}, u = of('unexplored'), s = of('spiral'), center = F.vectorOf(u);
    F.goTo(u.id);
    const before = out();
    drag(xy(s));
    r.keepsSounding = near(out(), before);
    drag(handle(s, 0, 3), xy(u));
    const w = of('walk');
    r.linked = w?.a === u.id && w.b === s.id;
    const d = (v) => Math.hypot(...v.map((x, i) => x - center[i]));
    r.radius = Math.abs(d(F.vectorOf(w)) - 0.5 * Math.sqrt(8)) < 1e-4;
    F.goTo(s.id);
    const freqs = s.freqs;
    key('Enter');
    r.rerolled = of('spiral').freqs !== freqs && F.active.value === w.id;
    await sleep(150);
    return r;`));
  console.log(await rig('A', 'screenshot'));
  step('a spiral around a point');

  const hash = await run('A', `return location.hash;`);
  await open('B', hash);
  const peer = await run('B', `${add('fulldim')} const F2 = L('modules/fulldim/store.js'); await until(() => F2.points.value.length === 7); return { active: F2.active.value, vectors: F2.points.value.map((p) => p.kind === 'origin' ? null : F2.vectorOf(p)) };`);
  const mine = await run('A', `return F.points.value.map((p) => p.kind === 'origin' ? null : F.vectorOf(p));`);
  if (peer.active !== null || JSON.stringify(peer.vectors) !== JSON.stringify(mine)) fail('a peer has the same points, and its own place', { peer, mine });
  await run('B', `F.updatePoint(of('walk').id, { t: 0.9 });`);
  await run('A', `await until(() => of('walk').t === 0.9);`);
  step('shared with a peer');

  all('next to clips', await run('A', `${add('clips-blocks')}
    const C = L('modules/clips/store.js'), T = L('modules/timeline/transport.js'), r = {};
    const clip = C.addClip({ t: 0, y: 600, h: 10, rate: 20, dim: 2, data: new Float32Array(20) });
    C.selection.value = [clip.id];
    F.goTo(of('random').id);
    const n = F.points.value.length;
    key('Backspace');
    r.onlyThePoint = !of('random') && C.clips.value.length === 1;
    r.linesGo = F.points.value.length === n - 2;
    drag([600, 550]); // empty canvas: nothing selected any more
    r.deselected = F.selected.value === null;
    key('Backspace');
    r.nowTheClip = C.clips.value.length === 0;
    return r;`));
  step('Backspace removes the point or the clip, not both');
  await noErrors('A');
  await noErrors('B');
}

let failed = false;
try {
  await rig('down');
  await rig('up');
  await main();
  step('PASS');
} catch (e) {
  failed = true;
  console.error(`FAIL: ${e.stack}`);
} finally {
  await rig('down').catch(() => {});
}
process.exit(failed ? 1 : 0);
