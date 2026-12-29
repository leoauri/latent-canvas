#!/usr/bin/env node
// The page around the canvas in real browsers: guides pointing at things drawn on the canvas, the page itself holding
// still, and dropped folders: their files, the folders they came from, and what a peer gets.
//
//   npm test, or on its own: node test/canvas.mjs        (its own rig on port 5357)
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = { ...process.env, E2E_PORT: '5357', REDAW_SIGNAL_URL: '', REDAW_MODULE_DIRS: 'modules' };
const rig = async (...a) => (await promisify(execFile)(process.execPath, [path.join(ROOT, 'scripts/e2e.mjs'), ...a], { env, cwd: ROOT, maxBuffer: 1e8 })).stdout.trim();
const t0 = Date.now();
const step = (s) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(3)}s] ${s}`);
const fail = (what, got) => {
  throw new Error(`${what}; got: ${JSON.stringify(got)}`);
};
const PRELUDE = `
  const { vfs, loader } = __redaw.runtime, L = (p) => loader.get(p);
  const G = L('ui/guide/guide.js'), V = L('app/canvas/view.js'), I = L('app/canvas/items.js'), W = L('ui/windows.js'), A = L('app/assetDrag.js'), blobs = L('net/blobs.js');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, ms = 10000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) { const v = await fn(); if (v) return v; } throw new Error('timed out: ' + fn); };
  const surface = document.querySelector('.canvas-surface');
  surface.setPointerCapture = () => {};
  const press = (x, y, el = surface) => { for (const type of ['down', 'up']) el.dispatchEvent(new PointerEvent('pointer' + type, { clientX: x, clientY: y, bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', button: 0 })); };
  const rings = () => [...document.querySelectorAll('.guide-ring')].map((el) => ['left', 'top', 'width', 'height'].map((k) => Math.round(parseFloat(el.style[k]))));
  const near = (a, b) => a?.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= 1);
  // What a file manager's drop looks like: a tree { name: text | tree }.
  const entry = (name, v) => typeof v === 'string'
    ? { name, isFile: true, isDirectory: false, file: (ok) => ok(new File([v], name)) }
    : { name, isFile: false, isDirectory: true, createReader() { const all = Object.entries(v).map(([n, c]) => entry(n, c)); return { readEntries: (ok) => ok(all.splice(0, 2)) }; } };
  const dropOf = (tree) => ({ types: ['Files'], files: [], getData: () => '', items: Object.entries(tree).map(([n, v]) => ({ webkitGetAsEntry: () => entry(n, v) })) });
  const drop = (el, tree) => { const e = new MouseEvent('drop', { clientX: 600, clientY: 400, bubbles: true, cancelable: true }); Object.defineProperty(e, 'dataTransfer', { value: dropOf(tree) }); el.dispatchEvent(e); };
  const assets = () => Object.entries(blobs.index.value).map(([hash, e]) => ({ hash, ...e }));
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
const all = (what, got) => {
  const wrong = Object.keys(got).filter((k) => got[k] !== true);
  if (wrong.length) fail(`${what}: ${wrong.join(', ')}`, got);
};
const shot = async (tab, what) => step(`${what}: ${await rig(tab, 'screenshot')}`);

async function guides() {
  await run('A', `
    const things = (globalThis.things = { big: { x: 300, y: 300, w: 200, h: 100 }, tiny: { x: 700, y: 400, w: 40, h: 2 }, far: { x: 5000, y: 350, w: 200, h: 100 } });
    I.addCanvasItem('things', {
      draw(ctx, v) { ctx.fillStyle = '#69c'; for (const r of Object.values(things)) ctx.fillRect(...V.toScreen(r.x, r.y, v), r.w * v.zoom, r.h * v.zoom); },
      bounds: () => Object.values(things),
      locate: (what) => { if (what === 'boom') throw new Error('oh no'); return things[what] ?? null; },
    });
    I.addCanvasItem('mute', { bounds: () => [] });
    V.view.value = { x: 0, y: 0, zoom: 1 };`);
  const at = (find, more = '') => `{ target: { canvas: 'things'${find ? `, find: '${find}'` : ''} }, text: 'Look'${more} }`;

  all('an arrow at a thing on the canvas', await run('A', `
    const r = {}, one = () => rings()[0];
    r.report = (await G.showGuide({ title: 'Things', steps: [${at('big')}, ${at('tiny')}] })).every((s) => s.ok);
    await until(() => rings().length === 2);
    r.stays = V.view.value.x === 0 && V.view.value.y === 0;
    r.around = near(one(), [296, 296, 208, 108]);
    r.tinyVisible = near(rings()[1], [696, 390, 48, 22]);
    V.panBy(50, 20);
    await sleep(60);
    r.pans = near(one(), [246, 276, 208, 108]);
    V.view.value = { x: 0, y: 0, zoom: 2 };
    await sleep(60);
    r.zooms = near(one(), [596, 596, 408, 208]);
    V.view.value = { x: 0, y: 0, zoom: 1 };
    things.big.x = 340;
    await sleep(60);
    r.followsTheThing = near(one(), [336, 296, 208, 108]);
    things.big.x = 300;
    V.view.value = { x: 600, y: 0, zoom: 1 };
    await sleep(60);
    r.leftTheView = rings().length === 1 && document.querySelectorAll('.guide-label').length === 1;
    V.view.value = { x: 0, y: 0, zoom: 1 };
    await sleep(60);
    r.back = rings().length === 2;
    return r;`));
  await shot('A', 'arrows at things on the canvas');
  all('presses', await run('A', `
    const r = {};
    press(200, 600);
    r.elsewhere = !!G.activeGuide.value;
    press(400, 350, document.querySelector('.net-pill'));
    r.anotherElement = !!G.activeGuide.value;
    press(400, 350);
    r.onIt = !G.activeGuide.value;
    return r;`));
  step('arrows follow things on the canvas; pressing the thing dismisses them');

  all('bringing it into view', await run('A', `
    const r = {}, show = async (steps) => { await G.showGuide({ steps }); await sleep(80); const v = { ...V.view.value }; const n = rings()[0]; G.dismissGuide(); return { v, n }; };
    const reset = () => (V.view.value = { x: 0, y: 0, zoom: 1 });
    for (const w of [...W.windows.value]) W.closeWindow(w.id); // the chat
    await sleep(100);
    let s = await show([${at('far')}]);
    r.least = near([s.v.x, s.v.y], [5200 + 24 - innerWidth, 0]) && s.n[2] === 208;
    reset();
    s = await show([${at()}]);
    r.firstOfBounds = s.v.x === 0 && near(s.n, [296, 296, 208, 108]);
    // Under a window it isn't in view either, and it isn't put under one.
    const id = W.openWindow('assets', {}, { rect: { x: innerWidth - 420, y: 10, w: 400, h: 780 } });
    await sleep(100);
    s = await show([${at('far')}]);
    r.notUnderAWindow = s.n[0] + s.n[2] <= innerWidth - 420;
    W.closeWindow(id);
    reset();
    const off = L('lib/busy.js').addBusyReason('test', () => 'playing');
    s = await show([${at('far')}]);
    r.notWhilePlaying = s.v.x === 0 && !s.n;
    off();
    surface.dispatchEvent(new PointerEvent('pointerdown', { clientX: 5, clientY: 700, bubbles: true, pointerId: 7, button: 0 }));
    s = await show([${at('far')}]);
    r.notWhileDragging = s.v.x === 0;
    surface.dispatchEvent(new PointerEvent('pointerup', { clientX: 5, clientY: 700, bubbles: true, pointerId: 7, button: 0 }));
    const checked = await G.checkGuide({ steps: [${at('far')}] });
    r.checkingMovesNothing = V.view.value.x === 0 && checked[0].ok && /out of view/.test(checked[0].element);
    return r;`));

  all('reports', await run('A', `
    const say = async (step) => { const [s] = await G.checkGuide({ steps: [{ text: 'x', wait: 0, ...step }] }); return s.ok ? 'ok ' + (s.via ?? '') + s.element : s.note; };
    const bad = (target) => { try { G.validateGuide({ steps: [{ target, text: 'x' }] }); return false; } catch (e) { return /canvas/.test(e.message); } };
    const r = {
      noItem: /no canvas item "nope" \\(there are: .*mute.*things/.test(await say({ target: { canvas: 'nope' } })),
      cannotLocate: /can't locate/.test(await say({ target: { canvas: 'mute', find: 'x' } })),
      noBounds: /nothing on the canvas/.test(await say({ target: { canvas: 'mute' } })),
      nothingFound: /locate\\("gone"\\) found nothing/.test(await say({ target: { canvas: 'things', find: 'gone' } })),
      throws: /threw: oh no/.test(await say({ target: { canvas: 'things', find: 'boom' } })),
      inAList: /^ok target/.test(await say({ target: ['.nope', { canvas: 'things', find: 'gone' }, { canvas: 'things', find: 'big' }] })),
      asFallback: /^ok fallback/.test(await say({ target: '.nope', fallback: { target: { canvas: 'things', find: 'big' }, text: 'y' } })),
      malformed: bad({ canvas: 3 }) && bad({ shape: 'x' }) && bad({ canvas: 'things', find: {} }) && bad([]),
    };
    // One that starts throwing while the arrow is up takes only the arrow away.
    await G.showGuide({ steps: [${at('big')}, { target: '.net-pill', text: 'A pill' }] });
    await sleep(60);
    const off = I.addCanvasItem('things', { locate() { throw new Error('later'); } });
    await sleep(60);
    r.throwsLater = rings().length === 1;
    off();
    await sleep(60);
    r.comesBack = rings().length === 2;
    G.dismissGuide();
    return r;`));
  step('out of view, busy, wrong and throwing targets');

  all('guides that travel', await run('A', `
    const json = G.guideJson({ title: 'T', steps: [{ target: [{ canvas: 'things' }, '.a'], text: 'one' }, { target: { canvas: 'things', find: 'big' }, text: 'two', fallback: { target: { canvas: 'things' }, text: 'three' } }, { target: '.b', text: 'four' }] });
    const back = G.parseGuide(json), wire = JSON.parse(json);
    const css = (t) => t.every((s) => typeof s === 'string' && !document.createDocumentFragment().querySelector(s));
    const odd = G.parseGuide({ steps: [{ target: { hologram: 1 }, text: 'gone' }, { target: [{ hologram: 1 }, '.a'], text: 'kept' }, { target: { hologram: 1 }, text: 'gone', fallback: { target: '.b', text: 'instead' } }, { target: '.c', text: 'kept too', fallback: { target: { hologram: 1 }, text: 'x' } }, null, 5] });
    return {
      olderVersionsReadIt: wire.steps.every((s) => css(s.target) && (!s.fallback || css(s.fallback.target))),
      whole: back.steps[0].target[0].canvas === 'things' && back.steps[0].target[1] === '.a' && back.steps[1].target[0].find === 'big' && back.steps[1].fallback.target[0].canvas === 'things' && back.steps[2].target[0] === '.b',
      unknownLeftOut: odd.steps.map((s) => s.text).join() === 'kept,instead,kept too',
      nothingLeft: G.parseGuide({ steps: [{ target: { hologram: 1 }, text: 'x' }] }) === null,
    };`));
  step('a guide with unknown targets keeps the steps that are understood');
}

async function page() {
  all('the page holds still', await run('A', `
    for (const kind of ['assets', 'session', 'changes', 'modules']) W.openWindow(kind);
    await sleep(300);
    const css = (el) => getComputedStyle(el), app = document.querySelector('.layout-app'), root = document.documentElement;
    const r = {
      noOverscroll: css(root).overscrollBehaviorY === 'none' && css(app).overscrollBehaviorY === 'none',
      root: css(root).overflowY === 'hidden' && root.scrollHeight === root.clientHeight,
      app: app.scrollHeight === app.clientHeight,
    };
    const list = document.querySelector('.net-modules');
    list.scrollTop = 50;
    r.windowsScroll = list.scrollTop === 50;
    for (const w of [...W.windows.value]) if (w.kind !== 'chat') W.closeWindow(w.id);
    // A workspace longer than the page still scrolls, and so does a page without the app (the recovery panel).
    const tall = document.createElement('div');
    tall.style.height = '3000px';
    app.append(tall);
    app.scrollTop = 80;
    r.longWorkspace = app.scrollTop === 80;
    tall.remove();
    const layout = document.querySelector('.layout');
    layout.classList.remove('layout');
    r.recoveryPanel = css(root).overflowY === 'visible';
    layout.classList.add('layout');
    return r;`));
  step('the page holds still, what is in it scrolls');
}

async function folders() {
  const read = await run('A', `
    const { files, name } = await A.readDrop(dropOf({ drums: { '.DS_Store': 'x', '.git': { config: 'y' }, 'loop.wav': 'l', kicks: { '1.wav': 'k1', '2.wav': 'k2', '3.wav': 'k3' }, snares: { deep: { '1.wav': 's1' } } }, '1.wav': 'loose' }));
    return { name, files: [...files].map(([k, f]) => [k, f.name, f.folder ?? null]) };`);
  if (JSON.stringify(read) !== JSON.stringify({ name: 'drums', files: [['loop.wav', 'loop.wav', 'drums'], ['1.wav', '1.wav', 'drums/kicks'], ['2.wav', '2.wav', 'drums/kicks'], ['3.wav', '3.wav', 'drums/kicks'], ['drums/snares/deep/1.wav', '1.wav', 'drums/snares/deep'], ['1.wav (2)', '1.wav', null]] })) fail('reading a dropped folder', read);

  all('a folder dropped on the canvas', await run('A', `
    const got = [];
    const off = I.addCanvasItem('drops', { order: 9, onDrop: ({ files }) => void got.push(...files.map((f) => (f.folder ?? '') + ':' + f.name)) });
    drop(surface, { drums: { 'loop.wav': 'loop', kicks: { '1.wav': 'k1' }, snares: { '1.wav': 's1' }, again: { 'copy.wav': 'k1' } }, 'single.wav': 'one' });
    await until(() => assets().length >= 4 && document.querySelector('.canvas-message-note')?.textContent.includes('5 files'));
    off();
    const at = (name) => assets().filter((e) => e.name === name).map((e) => e.folder).sort().join();
    return {
      handlers: got.sort().join() === ':single.wav,drums/again:copy.wav,drums/kicks:1.wav,drums/snares:1.wav,drums:loop.wav',
      bothArrive: at('1.wav') === 'drums/kicks,drums/snares',
      firstFolderKept: !at('copy.wav') && assets().length === 4,
      loose: assets().find((e) => e.name === 'single.wav').folder === null,
      oddOnes: await (async () => { const h = await blobs.put(new Blob(['odd']), { name: 'odd', folder: '../a\\u202e//./b\\n/' + 'x'.repeat(5000) }); const f = blobs.index.value[h].folder; await blobs.remove(h); return f.startsWith('a/b/xxx') && f.length <= 512; })(),
      noFolder: await (async () => { const h = await blobs.put(new Blob(['odd']), { name: 'odd', folder: { a: 1 } }); const f = blobs.index.value[h].folder; await blobs.remove(h); return f === null; })(),
    };`));
  step('a dropped folder arrives whole, with its folders');

  all('the Assets window', await run('A', `
    W.openWindow('assets', {}, { rect: { x: 60, y: 140, w: 420, h: 600 } });
    const body = await until(() => document.querySelector('.net-assets'));
    drop(body, { pads: { warm: { 'pad.wav': 'warm' }, '.hidden': { 'no.wav': 'no' } } });
    await until(() => assets().some((e) => e.folder === 'pads/warm'));
    const set = async (el, v, type) => { el.value = v; el.dispatchEvent(new Event(type, { bubbles: true })); await sleep(80); };
    const heads = () => [...body.querySelectorAll('.net-asset-folder > button .net-grow')].map((el) => el.textContent).join();
    const names = () => [...body.querySelectorAll('.net-asset-name')].map((el) => el.textContent).join();
    const r = { hiddenSkipped: !assets().some((e) => e.name === 'no.wav') };
    await set(body.querySelector('select'), 'name', 'change');
    r.groups = heads() === 'drums,drums/kicks,drums/snares,pads/warm' && names() === 'loop.wav,1.wav,1.wav,pad.wav,single.wav';
    r.looseAsBefore = [...body.querySelectorAll('.net-assets-list')][0].lastElementChild.classList.contains('net-asset');
    body.querySelector('.net-asset-folder > button').click();
    await sleep(80);
    r.collapses = names() === '1.wav,1.wav,pad.wav,single.wav';
    await set(body.querySelector('input[placeholder^=Filter]'), 'drums/', 'input');
    r.filter = names() === 'loop.wav,1.wav,1.wav'; // found in a closed folder too
    await set(body.querySelector('input[placeholder^=Filter]'), '', 'input');
    return r;`));
  await shot('A', 'the Assets window');

  all('files of a model', await run('A', `
    const texts = async (m) => (await Promise.all([...m.files].sort().map(async ([n, f]) => n + '=' + (await f.text())))).join();
    const put = (text, name, folder) => blobs.put(new Blob([text]), { name, folder });
    const a = await put('a-onnx', 'decode.onnx', 'm/a');
    await put('a-config', 'decode.anira.json', 'm/a');
    const b = await put('b-onnx', 'decode.onnx', 'm/b');
    await put('b-config', 'decode.anira.json', 'm/b');
    const c = await put('c-onnx', 'decode.onnx', 'm/c');
    await sleep(5);
    await put('newer', 'decode.onnx');
    const r = {
      a: (await texts(await A.modelFilesFor(a))) === 'decode.anira.json=a-config,decode.onnx=a-onnx',
      b: (await texts(await A.modelFilesFor(b))) === 'decode.anira.json=b-config,decode.onnx=b-onnx',
      sharedConfig: /config,decode.onnx=c-onnx$/.test(await texts(await A.modelFilesFor(c))), // c's config has the bytes of another's
    };
    const score = await put('s-onnx', 'score.onnx', 'm/s');
    await put('s-config', 'score.anira.json', 'm/s');
    await put('s-meta', 'export_meta.json', 'm/s');
    r.generalMeta = (await texts(await A.modelFilesFor(score))) === 'export_meta.json=s-meta,score.anira.json=s-config,score.onnx=s-onnx';
    // The models among files: by what their configs name
    const file = (name, folder, text = name + folder) => Object.assign(new File([text], name), { folder });
    const v3 = (path) => JSON.stringify({ models: [{ path }] }), v2 = (path) => JSON.stringify({ inference_config: { model_data: [{ model_path: path }] } });
    const found = async (...files) => (await A.modelsIn(files)).map((m) => m.name + ': ' + (m.error ?? [...m.files.values()].map((f) => f.folder + '/' + f.name).sort().join()));
    const eq = (got, ...want) => JSON.stringify(got) === JSON.stringify(want) || got;
    r.oneFolder = eq(await found(file('enc.model.json', 'a', v3('enc.onnx')), file('enc.onnx', 'a'), file('dec.anira.json', 'a', v2('w/dec.onnx')), file('dec.onnx', 'a'), file('dec.meta.json', 'a')), 'enc: a/enc.model.json,a/enc.onnx', 'dec: a/dec.anira.json,a/dec.meta.json,a/dec.onnx');
    r.namesake = eq(await found(file('d.model.json', 'a', v3('d.onnx')), file('d.onnx', 'b'), file('d.onnx', 'a'), file('d.model.json', 'b', v3('d.onnx'))), 'd: a/d.model.json,a/d.onnx', 'd: b/d.model.json,b/d.onnx');
    r.sharedWeights = eq(await found(file('x.model.json', 'a', v3('w.onnx')), file('y.model.json', 'a', v3('w.onnx')), file('w.onnx', 'a/w'), file('export_meta.json', 'a')), 'x: a/export_meta.json,a/w/w.onnx,a/x.model.json', 'y: a/export_meta.json,a/w/w.onnx,a/y.model.json');
    r.broken = eq(await found(file('x.model.json', 'a', v3('gone.onnx')), file('y.model.json', 'a', '{')).then((l) => l.map((t) => t.slice(0, 24))), "x: gone.onnx isn't there", "y: its config can't be r");
    r.none = eq(await found(file('w.onnx', 'a')));
    return r;`));
  await run('A', `const r = await L('net/modules.js').add('blocks'); if (!r.ok) throw new Error(JSON.stringify(r));`); // the canvas is made anew
  const drops = await run('A', `
    const { blocks } = L('modules/blocks/store.js'), K = L('modules/blocks/kinds.js'), H = L('net/history.js');
    V.view.value = { x: 0, y: 0, zoom: 1 };
    const spec = (name, channels, time) => ({ name, axes: [['batch', 1], ['channel', channels], ['time', time]] });
    const config = (n, i, o) => JSON.stringify({ models: [{ path: n + '.onnx' }], inputs: [spec('i', ...i)], outputs: [spec('o', ...o)] });
    const pair = (n, i, o) => ({ [n + '.model.json']: config(n, i, o), [n + '.onnx']: 'weights of ' + n });
    const messages = () => [...document.querySelectorAll('.canvas-message')].map((el) => el.textContent).join(' | ');
    const tree = {
      models: {
        ...pair('enc', [1, 512], [8, 1]), ...pair('dec', [8, 1], [1, 512]),
        more: { ...pair('turn', [8, 1], [8, 1]), 'lone.model.json': config('lost', [8, 1], [8, 1]), 'bad.model.json': JSON.stringify({ models: [{ path: 'turn.onnx' }], inputs: [{ name: 'photo', role: 'buffer', axes: [] }], outputs: [] }) },
        sounds: { 'kick.wav': 'a kick for models' },
      },
    };
    const seen = [], off = I.addCanvasItem('test-taker', { order: 99, onDrop: ({ files }) => (seen.push(files.length), files.filter((f) => f.name === 'turn.txt')) });
    tree.models.more['turn.txt'] = 'taken by another item';
    drop(surface, tree); // at 600, 400
    await until(() => assets().some((e) => e.name === 'kick.wav' && e.folder === 'models/sounds'));
    await until(() => /Nothing on the canvas takes/.test(messages()));
    off();
    const b = blocks.value, sized = b.map((x) => ({ ...x, ...K.sizeOf(x) })), said = messages();
    const r = {
      threeBlocks: b.map((x) => x.model.name).sort().join() === 'dec,enc,turn' || b.map((x) => x.model.name),
      types: K.portsOf(b.find((x) => x.model.name === 'enc')).map((p) => p.type).join() === 'audio,latents',
      around: Math.abs((Math.min(...sized.map((x) => x.x)) + Math.max(...sized.map((x) => x.x + x.w))) / 2 - 600) < 1 && Math.abs((Math.min(...sized.map((x) => x.y)) + Math.max(...sized.map((x) => x.y + x.h))) / 2 - 400) < 1,
      apart: sized.every((p, i) => sized.slice(i + 1).every((q) => p.x + p.w < q.x || q.x + q.w < p.x || p.y + p.h < q.y || q.y + q.h < p.y)),
      saysWhy: /2 models were not added/.test(said) && /lone.*lost.onnx isn't there/.test(said) && /bad.*photo/.test(said) || said,
      brokenKept: assets().some((e) => e.name === 'lone.model.json'),
      takenNotKept: !assets().some((e) => e.name === 'turn.txt') && seen.length === 1,
      saysRest: /Nothing on the canvas takes 3 files of these: added to Assets/.test(said) || said,
    };
    return r;`);
  all('a folder of models and other files', drops);
  await shot('A', 'blocks of a dropped folder');
  all('one step', await run('A', `
    const { blocks } = L('modules/blocks/store.js'), H = L('net/history.js'), K = L('modules/blocks/kinds.js');
    document.querySelectorAll('.canvas-message').forEach((el) => el.remove());
    H.undoLast();
    const r = { oneUndo: blocks.value.length === 0 };
    // From Assets, on the canvas and on the block it made
    const onnx = assets().find((e) => e.name === 'enc.onnx'), { onDrop } = L('modules/blocks/canvas.js');
    r.asset = (await onDrop({ files: [], asset: onnx }, { x: 300, y: 300 })) === true && blocks.value.length === 1 && blocks.value[0].model.io.outputs[0].dim === 8;
    r.replaced = (await onDrop({ files: [], asset: assets().find((e) => e.name === 'turn.onnx') }, { x: 300, y: 300 })) === true && blocks.value.length === 1 && blocks.value[0].model.name === 'turn';
    r.nothing = (await onDrop({ files: [new File(['x'], 'x.wav')], asset: null }, { x: 300, y: 300 })) === false;
    L('modules/blocks/store.js').removeBlock(blocks.value[0].id);
    return r;`));
  step('models are put together by config and folder; a dropped folder of them gives a block each, the rest goes to Assets');

  await open('B', await run('A', `return location.hash`));
  const hashes = await run('A', `return assets().filter((e) => e.name === '1.wav').map((e) => e.hash);`);
  const peer = await run('B', `await Promise.all(${JSON.stringify(hashes)}.map((h) => blobs.ensure(h))); return assets().map((e) => e.name + ' ' + e.folder).sort();`);
  if (!['1.wav drums/kicks', '1.wav drums/snares'].every((x) => peer.includes(x))) fail('a peer gets the folder', peer);
  await rig('A', 'reload');
  await rig('A', 'wait', `() => __redaw.runtime.loader.get('net/session.js')?.status.value === 'ready'`);
  const kept = await run('A', `await blobs.ready(); return assets().filter((e) => e.name === '1.wav').map((e) => e.folder).sort().join();`);
  if (kept !== 'drums/kicks,drums/snares') fail('folders after a reload', kept);
  step('a peer gets the folders, and a reload keeps them');
}

let failed = false;
try {
  await rig('down');
  await rig('up');
  await open('A');
  await guides();
  await page();
  await folders();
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
