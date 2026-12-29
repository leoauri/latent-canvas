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
  const picture = (kind) => {
    const button = document.querySelector('[data-fulldim-kind=' + kind + '] button'), r = button.getBoundingClientRect(), own = [r.x + 22, r.y + 22];
    button.setPointerCapture = () => {};
    const init = ([x, y]) => ({ clientX: x, clientY: y, bubbles: true, cancelable: true, pointerId: 7, isPrimary: true, pointerType: 'touch', button: 0 });
    return { button, press: (type, to = own) => (button.isConnected ? button : document.body).dispatchEvent(new PointerEvent('pointer' + type, init(to))), click: () => button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })) };
  };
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
    const from = picture('random'), ghost = () => document.querySelector('.fulldim-dragged');
    from.press('down'), from.press('move', client(300, 300));
    const image = ghost()?.toDataURL(), box = ghost()?.getBoundingClientRect(), [gx, gy] = client(300, 300);
    const above = ghost() && Number(getComputedStyle(ghost()).zIndex) > Number(getComputedStyle(from.button.closest('.window')).zIndex);
    const follows = Math.abs(box.x + box.width / 2 - gx) < 1 && Math.abs(box.y + box.height / 2 - gy) < 1, notYet = F.points.value.length === 4;
    from.press('move', client(120, 420)), from.press('up', client(120, 420)), from.click();
    const dropped = of('random');
    // The same picture on the canvas: its dots are those of the vector it landed with
    const again = document.createElement('canvas'), dpr = devicePixelRatio || 1;
    again.width = again.height = 44 * dpr;
    const ctx = again.getContext('2d');
    ctx.scale(dpr, dpr), ctx.translate(22, 22);
    const was = [F.active.value, F.selected.value];
    F.active.value = F.selected.value = null;
    L('modules/fulldim/canvas.js').drawNode(ctx, dropped);
    [F.active.value, F.selected.value] = was;
    const r = { kinds: kinds === 'origin,random,unexplored,spiral', width: vec.length === 128, still: F.points.value.length === 5, follows, above, notYet, sameNode: image === again.toDataURL(), ghostGone: !ghost(), pictures: [...document.querySelectorAll('.fulldim-picture')].filter((c) => c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some(Boolean)).length === 4, place: Math.round(dropped.x) === 120 && Math.round(dropped.y) === 420, active: near(F.activeVector.value, F.vectorOf(dropped)) };
    F.removePoint(dropped.id);
    r.silentWhenGone = F.activeVector.value === null;
    const count = F.points.value.length, nothing = () => F.points.value.length === count && !ghost();
    from.press('down'), from.press('move', client(300, 300)), from.press('move'), from.press('up'), from.click();
    r.backOnTheWindow = nothing();
    from.press('down'), from.press('move', client(300, 300)), from.press('cancel', client(300, 300));
    r.cancelled = nothing();
    F.goTo(of('origin').id);
    from.press('down'), from.press('move', client(300, 300));
    r.escape = key('Escape') && nothing() && F.active.value === of('origin').id;
    from.press('up', client(300, 300)), from.click();
    r.afterEscape = nothing();
    from.press('down'), from.press('move', client(300, 300));
    const w = L('ui/windows.js').findWindow('fulldim');
    L('ui/windows.js').closeWindow(w.id);
    await until(() => !ghost());
    from.press('up', client(300, 300));
    r.windowClosed = nothing();
    L('ui/windows.js').toggleWindow('fulldim', {}, { rect: { w: 320, h: 520 } });
    await until(() => document.querySelector('[data-fulldim-kind=random] button'));
    const off = F.widths.add('test', { dim: () => 5 });
    r.pictureLikeANode = (() => { const c = document.querySelector('[data-fulldim-kind=random] canvas'), k = c.width / 44, [red, , blue] = c.getContext('2d').getImageData(Math.round(4.2 * k), 22 * k, 1, 1).data; return Math.abs(red - blue) < 60; })(); // its rim is white, not the red of one torn off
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
    r.linked = m?.t === 0 && m.a === o.id && m.b === a.id;
    r.startsThere = near(F.vectorOf(m), F.vectorOf(o)) && String(xy(m)) === String(xy(o)) && F.active.value === o.id;
    F.points.value = [m, ...F.points.value.filter((p) => p !== m)]; // however they are ordered
    drag([112, 100]); // pressed off its centre
    r.pressTakesIt = F.active.value === m.id && of('mix').t === 0;
    drag([100, 115]);
    r.pointAtTheRim = F.active.value === o.id;
    pointer('down', client(110, 100)), pointer('move', client(115, 100));
    r.fromTheCurrentValue = Math.abs(of('mix').t - 5 / 300) < 1e-6 && near(out(), va.map((v) => v / 60));
    pointer('move', client(335, 110)), pointer('up', client(335, 110));
    m = of('mix');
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
    r.pinned = near(F.vectorOf(c), was) && F.active.value === c.id && near(xy(c), xy(m)) && F.points.value.indexOf(c) === F.points.value.findIndex((p) => p.id === m.id) - 1;
    drag(xy(m));
    r.placeOnTop = F.active.value === m.id;
    drag([xy(m)[0] + 15, xy(m)[1]]);
    r.copyAtTheRim = F.active.value === c.id;
    F.goTo(m.id), drag(handle(m, 0, 2));
    r.pinnedOnce = F.points.value.filter((p) => p.kind === 'copy').length === 1;
    F.goTo(u.id);
    drag(handle(u, 0, 3), xy(of('mix'))); // to a place on a line: to its copy
    r.linkedToCopy = of('mix').b === c.id && of('mix').t === 0 && of('mix').a === u.id;
    F.goTo(of('mix').id);
    r.pinnedOnItsPoint = F.pin(of('mix').id).id === u.id; // it is that point still
    const n = F.points.value.length;
    F.goTo(u.id);
    drag(handle(u, 0, 3), [600, 500]);
    r.linkedToNothing = F.points.value.length === n;
    const m2 = of('mix');
    F.updatePoint(m2.id, { t: 0.5 });
    drag(xy(of('mix')), [700, 600]);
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
      drag([w(200), w(500)], [w(350), w(500)]);
      r['slid ' + zoom] = Math.abs(of('mix').t - 0.75) < 0.01;
      // From a point that was added at another zoom: small enough to leave its rim, and a copy big enough to have one
      F.updatePoint(a.id, { scale: 0.3 / zoom });
      const small = F.link(a.id, b.id);
      r['rim ' + zoom] = F.scaleOf(small) === 0.3 / zoom;
      F.updatePoint(small.id, { t: 0.4, scale: 3 / zoom });
      const copy = F.pin(small.id);
      r['copy ' + zoom] = F.scaleOf(copy) === 3 / zoom;
      F.removePoint(copy.id), F.removePoint(a.id), F.removePoint(b.id);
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
    r.radius = w.t === 0 && d(F.vectorOf(w)) < 1e-6;
    F.updatePoint(w.id, { t: 0.5 });
    r.radiusOut = Math.abs(d(F.vectorOf(of('walk'))) - 0.5 * Math.sqrt(8)) < 1e-4;
    F.goTo(s.id);
    const freqs = s.freqs;
    key('Enter');
    r.rerolled = of('spiral').freqs !== freqs && F.active.value === w.id;
    await sleep(150);
    return r;`));
  console.log(await rig('A', 'screenshot'));
  step('a spiral around a point');

  all('locate', await run('A', `
    const at = L('app/canvas/items.js').canvasItems().find((i) => i.id === 'fulldim').locate, r = {}, a = of('random'), [x, y] = xy(a);
    const is = (b, x, y) => near([b.x + b.w / 2, b.y + b.h / 2, b.w, b.h], [x, y, 36, 36]);
    F.goTo(a.id);
    r.named = [a.id, 'random', 'active', 'selected'].every((what) => is(at(what), x, y));
    F.updatePoint(a.id, { x: x + 10 });
    r.follows = is(at('random'), x + 10, y);
    F.updatePoint(a.id, { x });
    const front = F.addPoint('random', { x: 5, y: 6 });
    r.frontmost = is(at('random'), 5, 6);
    F.removePoint(front.id), F.leave();
    r.nothing = at('active') === null && at('nonsense') === null && at('copy') !== null;
    return r;`));
  all('mappings', await run('A', `
    const r = {}, H = L('net/history.js'), a = of('random'), o = of('origin'), copies = () => F.points.value.filter((p) => p.kind === 'copy').length;
    const label = (p) => { const [x, y] = xy(p); return [x, y - (F.isLine(p) ? 26 : 35)]; };
    F.leave();
    r.nothingActive = F.press('cc:1:32', { label: 'S1' }) === null && !Object.keys(F.mappings.value).length;
    F.goTo(a.id), F.press('cc:1:32', { label: 'S1' });
    r.mapped = F.mappingOf('cc:1:32').point === a.id && F.mappingOf('cc:1:32').label === 'S1';
    r.oncePerPoint = F.press('key:q') === null && F.mappingOf('key:q') === null;
    F.goTo(o.id), F.press('cc:1:32');
    r.goes = F.active.value === a.id && F.mappingOf('cc:1:32').point === a.id;
    // A place on a line: its copy is mapped, and the place stays the active one
    const m = F.link(o.id, a.id), n = copies();
    F.updatePoint(m.id, { t: 0.3 }), F.goTo(m.id), F.press('key:q', { label: 'Q' });
    const c = F.pointById(F.mappingOf('key:q').point);
    r.copyMapped = c.kind === 'copy' && copies() === n + 1 && near(xy(c), xy(F.pointById(m.id))) && near(F.vectorOf(c), F.vectorOf(F.pointById(m.id))) && F.active.value === m.id;
    r.copyHasOne = F.press('key:w') === null && copies() === n + 1;
    await sleep(150);
    // Deleting: the mapping, not the point; and back
    const total = F.points.value.length;
    F.goTo(a.id), drag(label(a));
    r.labelSelected = F.selectedMapping.value === 'cc:1:32' && F.selected.value === null && F.active.value === a.id;
    F.press('key:q'); // playing on doesn't lose the selection
    r.stillSelected = F.active.value === c.id && F.selectedMapping.value === 'cc:1:32';
    r.deleted = key('Backspace') && F.mappingOf('cc:1:32') === null && F.points.value.length === total && F.selectedMapping.value === null;
    drag(label(c)), drag(xy(a));
    r.pointInstead = F.selectedMapping.value === null && F.selected.value === a.id;
    // A point takes its mappings with it, in one step that can be undone
    F.removePoint(c.id);
    r.goneWithPoint = !('key:q' in F.mappings.value);
    H.undoLast();
    await until(() => F.pointById(c.id) && F.mappingOf('key:q')?.point === c.id);
    r.bothBack = true;
    // A mapping whose point a peer removed leaves its trigger free
    F.mappings.value = { ...F.mappings.value, lost: { point: 'gone', label: 'x' } };
    F.goTo(a.id);
    r.free = F.mappingOf('lost') === null && F.press('lost')?.id === a.id;
    r.set = F.setMapping('code', a.id, { label: 'C' }) && F.mappingOf('lost') === null && F.mappingOf('code').point === a.id && F.setMapping('code', of('spiral').id) === false;
    F.removeMapping('code');
    r.removed = F.mappingOf('code') === null;
    F.removePoint(m.id);
    return r;`));
  step('mappings, and where things are');
  await run('A', `F.goTo(of('random').id), F.press('cc:1:41', { label: 'play' }); F.link(of('origin').id, of('unexplored').id); L('ui/windows.js').toggleWindow('fulldim', {}, { rect: { w: 320, h: 520 } }); await sleep(100); const p = picture('spiral'); p.press('down'), p.press('move', [p.button.getBoundingClientRect().x - 60, 250]); await sleep(150);`);
  console.log(await rig('A', 'screenshot'));
  await run('A', `key('Escape'); F.removePoint(of('mix').id); L('ui/windows.js').closeWindow(L('ui/windows.js').findWindow('fulldim').id);`);

  const hash = await run('A', `return location.hash;`);
  await open('B', hash);
  const peer = await run('B', `${add('fulldim')} const F2 = L('modules/fulldim/store.js'); await until(() => F2.points.value.length === ${await run('A', 'return F.points.value.length;')} && F2.mappingOf('key:q')?.label === 'Q'); return { active: F2.active.value, vectors: F2.points.value.map((p) => p.kind === 'origin' ? null : F2.vectorOf(p)) };`);
  const mine = await run('A', `return F.points.value.map((p) => p.kind === 'origin' ? null : F.vectorOf(p));`);
  if (peer.active !== null || JSON.stringify(peer.vectors) !== JSON.stringify(mine)) fail('a peer has the same points, and its own place', { peer, mine });
  await run('B', `F.updatePoint(of('walk').id, { t: 0.9 });`);
  await run('A', `await until(() => of('walk').t === 0.9);`);
  step('shared with a peer');

  all('next to clips', await run('A', `${add('clips')}
    const C = L('modules/clips/store.js'), T = L('modules/timeline/transport.js'), r = {};
    const clip = C.addClip({ t: 0, y: 600, h: 10, rate: 20, dim: 2, data: new Float32Array(20) });
    C.selection.value = [clip.id];
    F.goTo(of('random').id);
    const n = F.points.value.length;
    key('Backspace');
    r.onlyThePoint = !of('random') && C.clips.value.length === 1;
    r.linesGo = F.points.value.length === n - 2;
    const held = new KeyboardEvent('keydown', { key: 'Backspace', repeat: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(held);
    r.heldToo = C.clips.value.length === 1;
    F.selectedMapping.value = 'key:q';
    key('Backspace');
    r.onlyTheMapping = F.mappingOf('key:q') === null && C.clips.value.length === 1;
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
