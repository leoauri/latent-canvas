#!/usr/bin/env node
// The blocks module in real browsers: adding and wiring with a real mouse, what flows from made-up controllers
// to a made-up model, recording, blocks of other code, a reload, and sharing the patch with a peer. The Joy-Con and timeline
// blocks are those of modules/blocks/examples.md, put into the session as an agent would. Real models: test/models.mjs.
//
//   npm test, or on its own: node test/blocks.mjs        (its own rig on port 5327)
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = { ...process.env, E2E_PORT: '5327', REDAW_SIGNAL_URL: '', REDAW_MODULE_DIRS: 'modules' };
const rig = async (...a) => (await promisify(execFile)(process.execPath, [path.join(ROOT, 'scripts/e2e.mjs'), ...a], { env, cwd: ROOT, maxBuffer: 1e8 })).stdout.trim();
const t0 = Date.now();
const step = (s) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(3)}s] ${s}`);
const fail = (what, got) => {
  throw new Error(`${what}; got: ${JSON.stringify(got)}`);
};
const PRELUDE = `
  const { vfs, loader } = __redaw.runtime, L = (p) => loader.get(p);
  const B = L('modules/blocks/store.js'), K = L('modules/blocks/kinds.js'), J = L('modules/joycon/controllers.js'), C = L('modules/clips/store.js'), T = L('modules/timeline/transport.js'), V = L('app/canvas/view.js'), M = L('lib/models.js');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, ms = 10000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) { const v = await fn(); if (v) return v; } throw new Error('timed out: ' + fn); };
  const surface = document.querySelector('.canvas-surface');
  surface.setPointerCapture = () => {};
  const pointer = (type, [x, y]) => surface.dispatchEvent(new PointerEvent('pointer' + type, { clientX: x, clientY: y, bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', button: 0 }));
  const client = (x, y) => { const r = surface.getBoundingClientRect(), [sx, sy] = V.toScreen(x, y); return [r.left + sx, r.top + sy]; };
  const drag = (a, b) => { pointer('move', client(...a)); pointer('down', client(...a)); pointer('move', client(...b)); pointer('up', client(...b)); };
  const of = (kind, side) => B.blocks.value.find((b) => b.kind === kind && (!side || b.side === side));
  const at = (b, port) => { const p = K.portOf(b, port), s = b.scale ?? 1; return [b.x + p.x * s, b.y + p.y * s]; };
  const wire = (a, out, b, input) => drag(at(a, out), at(b, input));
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
const add = (...ids) => ids.map((id) => `{ const r = await L('net/modules.js').add('${id}'); if (!r.ok) throw new Error(JSON.stringify(r)); }`).join('\n');
const noErrors = async (tab) => {
  const errors = JSON.parse(await rig(tab, 'console')).filter((l) => /\[(pageerror|error)\]/.test(l));
  if (errors.length) fail(`errors in ${tab}`, errors);
};
const [joyconBlock, timelineBlock] = [...fs.readFileSync(path.join(ROOT, 'modules/blocks/examples.md'), 'utf8').matchAll(/```js\n([\s\S]*?)```/g)].map((m) => m[1]);
/** Writes a file of the session's own and applies it. */
const write = (file, text) => `for (const [name, input] of [['str_replace_based_edit_tool', { command: 'create', path: ${JSON.stringify(file)}, file_text: ${JSON.stringify(text)} }], ['apply_changes', { label: 'a block' }]]) { const r = await L('chat/tools.js').runTool({ id: 't', name, input }, {}); if (r.is_error) throw new Error(JSON.stringify(r.content)); }`;
const near = (got, want) => got?.length === want.length && got.every((v, i) => Math.abs(v - want[i]) < 1e-6);

/** The ports of a model block: from the model it refers to, without loading it; and what happens to its wires when that changes. */
async function ports() {
  const got = await run('A', `
    const s = (name, kind, more) => ({ name, slot: 0, kind, channels: 1, samples: 512, ...(kind === 'latent' && { dim: 8, channels: 8, samples: 1 }), ...more }), w = (name, size) => ({ name, slot: 0, size, value: Array(size).fill(0) });
    const model = (io) => ({ name: 'm', files: [], hashes: {}, added: 0, ...(io && { io: { inputs: [], outputs: [], params: [], values: [], unitRate: 50, ...io } }) });
    const look = (io) => { const b = { id: 'x', kind: 'model', model: model(io) }, ps = K.portsOf(b), { w, h } = K.sizeOf(b); return { text: ps.map((p) => (p.out ? '>' : '') + p.name + ':' + p.type).join(), w, h, fine: ps.every((p, i) => p.x >= 16 && p.x <= w - 16 && p.y > 0 && p.y < h && ps.slice(i + 1).every((q) => Math.hypot(p.x - q.x, p.y - q.y) >= 60)) }; };
    const cases = {
      old: [null, 'in:latents,>out:audio', 200],
      encoder: [{ inputs: [s('x', 'audio')], outputs: [s('z', 'latent')] }, 'in:audio,>out:latents', 200],
      sum: [{ inputs: [s('a', 'audio'), s('b', 'audio')], outputs: [s('y', 'audio')] }, 'a:audio,b:audio,>out:audio', 200],
      names: [{ inputs: [s('in', 'latent')], params: [w('in', 1), w('style:a', 4)], outputs: [s('y', 'audio')], values: [w('level', 1), w('out', 2)] }, 'in:latents,in_:control,style_a:vector,>out:audio,>level:control,>out_:vector', 200],
      wide: [{ inputs: Array.from({ length: 6 }, (_, i) => s('i' + i, 'latent')), outputs: [s('y', 'audio')] }, 'i0:latents,i1:latents,i2:latents,i3:latents,i4:latents,i5:latents,>out:audio', 384],
      maker: [{ outputs: [s('l', 'audio'), s('z', 'latent')] }, '>l:audio,>z:latents', 200],
    };
    const r = {};
    for (const [k, [io, text, width]] of Object.entries(cases)) { const x = look(io); r[k] = (x.text === text && x.w === width && x.fine) || x; }
    const sized = { id: 'x', kind: 'model', model: model({ inputs: [s('z', 'latent'), s('q', 'latent', { samples: 4 })] }) }, kind = K.kindOf(sized);
    r.needs = kind.dim(sized, 'z') === 8 && kind.rate(sized, 'z') === 50 && kind.rate(sized, 'q') === 200; // also while it isn't loaded
    // Another model on the same block: wires to ports it has stay, the others go, as one step
    V.view.value = { x: 0, y: 0, zoom: 1 };
    const a = B.addBlock('model', { model: model({ inputs: [s('x', 'audio')], outputs: [s('z', 'latent')] }) }), b = B.addBlock('model', { x: 300, model: model({ inputs: [s('z', 'latent'), s('k', 'latent')], outputs: [s('y', 'audio')] }) }), c = B.addBlock('speakers', { x: 600 });
    wire(a, 'out', b, 'z'), wire(a, 'out', b, 'k'), wire(b, 'out', c, 'in');
    const before = Object.keys(B.wires.value).length, H = L('net/history.js');
    const put = (name, text) => Object.assign(new File([text], name), { folder: 'new' });
    const canvas = L('app/canvas/items.js').canvasItems().find((i) => i.id === 'blocks');
    const spec = (name, channels, time) => ({ name, axes: [['batch', 1], ['channel', channels], ['time', time]] });
    const files = [put('n.model.json', JSON.stringify({ models: [{ path: 'n.onnx' }], inputs: [spec('z', 8, 1), spec('other', 8, 1)], outputs: [spec('y', 1, 512)] })), put('n.onnx', 'x')];
    await canvas.onDrop({ files, asset: null }, { x: 340, y: 40 });
    r.replaced = before === 3 && B.blocks.value.length === 3 && B.blockById(b.id).model.name === 'n' && Object.keys(B.wires.value).sort().join() === [b.id + ':z', c.id + ':in'].sort().join();
    H.undoLast();
    r.undone = B.blockById(b.id).model.name === 'm' && Object.keys(B.wires.value).length === 3;
    [a, b, c].forEach((x) => B.removeBlock(x.id));
    await until(() => !B.blocks.value.length);
    r.closed = Object.values(M.runtimes.value).every((x) => !x);
    return r;`);
  const wrong = Object.keys(got).filter((k) => got[k] !== true);
  if (wrong.length) fail(`model ports: ${wrong.join(', ')}`, got);
  step('a model block has the ports of its model, loaded or not, and keeps the wires that still fit');
}

async function main() {
  await open('A');
  const alone = await run('A', `${add('blocks')} return { modules: [...vfs.modules.keys()], kinds: L('modules/blocks/kinds.js').blockKinds.all().map((k) => k.id) };`);
  if (alone.modules.join() !== 'blocks' || alone.kinds.join() !== 'input,pack,gain,switch,model,speakers') fail('blocks needs no other module', alone);
  const byItself = await run('A', `
    // Two made-up kinds, wired by a type of their own.
    const size = () => ({ w: 60, h: 60 });
    const offs = [
      K.blockKinds.add('test-word', { label: 'Word', about: '', size, ports: () => [{ name: 'out', out: true, type: 'word', color: '255,0,255', x: 30, y: 46 }], value: (b) => b.word }),
      K.blockKinds.add('test-shout', { label: 'Shout', about: '', size, ports: () => [{ name: 'in', type: 'word', x: 30, y: 14 }, { name: 'number', type: 'control', x: 10, y: 30 }, { name: 'out', out: true, type: 'word', x: 30, y: 46 }], value: (b) => K.valueAt(b.id, 'in')?.toUpperCase() ?? null, level: () => 1, onDrop: ({ files }, p, b) => files[0]?.name === 'mine' && (globalThis.dropped = b?.kind ?? 'none', true) }),
    ];
    V.view.value = { x: 0, y: 0, zoom: 1 };
    const word = B.addBlock('test-word', { x: 60, y: 60, word: 'hey' }), shout = B.addBlock('test-shout', { x: 60, y: 200 });
    wire(word, 'out', shout, 'number');
    const refused = Object.keys(B.wires.value).length;
    wire(word, 'out', shout, 'in');
    const v = K.valueAt(shout.id, 'out');
    const canvas = L('app/canvas/items.js').canvasItems().find((i) => i.id === 'blocks');
    const drops = [await canvas.onDrop({ files: [{ name: 'other' }], asset: null }, { x: 80, y: 220 }), await canvas.onDrop({ files: [{ name: 'mine' }], asset: null }, { x: 80, y: 220 }), globalThis.dropped];
    await sleep(100); // drawn
    // Added at another zoom: the usual size on the screen, and its port where it is drawn
    V.view.value = { x: 0, y: 0, zoom: 0.1 };
    const far = B.addBlock('test-shout', { x: 3000, y: 2000 });
    wire(word, 'out', far, 'in'); // from a block that is a speck now
    const scaled = [canvas.bounds().at(-1).w * 0.1, B.wires.value[far.id + ':in'] === word.id + ':out'].map(String).join();
    B.removeBlock(far.id);
    V.view.value = { x: 0, y: 0, zoom: 1 };
    [word, shout].forEach((b) => B.removeBlock(b.id));
    offs.forEach((off) => off());
    return [refused, v, drops, scaled, B.blocks.value.length, Object.keys(B.wires.value).length];`);
  if (JSON.stringify(byItself) !== '[0,"HEY",[false,true,"test-shout"],"60,true",0,0]') fail('blocks by itself', byItself);
  await ports();
  const more = await run('A', `
    ${add('joycon', 'clips')}
    const before = [L('modules/timeline/transport.js').canArm.value, L('modules/blocks/kinds.js').blockKinds.all().length];
    ${write('modules/my-joycon/index.js', joyconBlock)}
    ${write('modules/my-timeline/index.js', timelineBlock)}
    return [...before, L('modules/blocks/kinds.js').blockKinds.all().map((k) => k.id).join()];`);
  if (more.join(' ') !== 'false 6 joycon,input,pack,gain,switch,timeline,model,speakers') fail('the examples in examples.md', more);
  step('blocks alone, also with made-up kinds; the examples for Joy-Cons and the timeline');
  await rig('A', 'click', '.blocks-pill');
  for (const label of ['Left Joy-Con', 'Right Joy-Con', 'Pack', 'Gain', 'Switch', 'Timeline', 'Model', 'Speakers']) await rig('A', 'click', `[data-block-kind] button:text-is("${label}")`);
  const wired = await run('A', `
    L('ui/windows.js').closeWindow?.(L('ui/windows.js').findWindow('blocks').id);
    V.view.value = { x: 0, y: 0, zoom: 0.6 };
    const spots = [['joycon', 40, 60, 'left'], ['joycon', 260, 60, 'right'], ['pack', 40, 230], ['gain', 420, 200], ['switch', 420, 340], ['timeline', 560, 200], ['model', 560, 330], ['speakers', 600, 470]];
    for (const [kind, x, y, side] of spots) B.updateBlock(of(kind, side).id, { x, y });
    const l = of('joycon', 'left'), r = of('joycon', 'right'), pack = of('pack');
    ['accel-x', 'accel-y', 'accel-z'].forEach((p, i) => (wire(l, p, pack, String(i)), wire(r, p, pack, String(3 + i))));
    ['gyro-x', 'gyro-y', 'gyro-z'].forEach((p, i) => (wire(l, p, pack, String(6 + i)), wire(r, p, pack, String(9 + i))));
    wire(pack, 'out', of('gain'), 'in');
    wire(of('gain'), 'out', of('switch'), 'in');
    wire(l, 'zl', of('switch'), 'toggle');
    wire(of('switch'), 'out', of('timeline'), 'in');
    wire(of('timeline'), 'out', of('model'), 'in');
    wire(of('model'), 'out', of('speakers'), 'in');
    const n = Object.keys(B.wires.value).length;
    wire(of('model'), 'out', of('gain'), 'in'); // audio into numbers
    wire(of('switch'), 'out', of('gain'), 'in'); // a circle
    return [B.blocks.value.length, n, Object.keys(B.wires.value).length, B.wires.value[of('gain').id + ':in'] === pack.id + ':out'];`);
  if (wired.join() !== '8,18,18,true') fail('adding and wiring', wired);
  step('blocks added from the window and wired with the mouse; what does not fit is refused');

  // ---- values: nothing without controllers, or before they were measured
  const flow = await run('A', `
    let made = 0;
    const signal = (v) => __redaw.runtime.persist(\`test.\${made++}\`, v);
    const state = (gyro, accel, zl) => ({ gyro, accel: [0, 0, 1], accelFromRest: accel, buttons: zl ? { zl: true } : {} });
    const fake = (side, s) => ({ side, id: side, status: signal({ state: 'live' }), state: signal(s), rest: signal(s.accelFromRest ? { gyro: [0, 0, 0] } : null), missing: [] });
    const out = () => K.valueAt(of('model').id, 'in');
    const none = out();
    const l = fake('left', state([500, -250, 0], null)), r = fake('right', state([0, 0, 1000], [0, 0, 2]));
    globalThis.fakes = { l, r, state };
    const { gain } = of('gain');
    J.controllers.value = [l];
    const unmeasured = out();
    J.controllers.value = [l, r];
    const right = out();
    l.state.value = state([500, -250, 0], [2, -1, 0]);
    const both = out();
    B.updateBlock(of('gain').id, { gain: 2 });
    const doubled = out();
    B.updateBlock(of('gain').id, { gain });
    const press = async (down) => { l.state.value = state([500, -250, 0], [2, -1, 0], down); await sleep(20); return of('switch').on !== false; };
    const flips = [await press(true), await press(true), await press(false), await press(true), await press(false)];
    B.updateBlock(of('switch').id, { on: false });
    const off = out();
    B.updateBlock(of('switch').id, { on: true });
    return { none, unmeasured, right, both, doubled, flips, off };`);
  const both = [1, -0.5, 0, 0, 0, 1, 1, -0.5, 0, 0, 0, 2];
  if (flow.none || flow.unmeasured || flow.off) fail('nothing is null', flow);
  if (!near(flow.right, [0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 2]) || !near(flow.both, both) || !near(flow.doubled, both.map((v) => v * 2))) fail('the values', flow);
  if (flow.flips.join() !== 'false,false,false,true,true') fail('each press flips the switch once', flow.flips);
  step('neutral values through pack, gain and switch; a button flips it');

  // ---- a model that only counts, and recording at its rate
  const sound = await run('A', `
    const id = 'blocks.' + of('model').id, got = (globalThis.got = { units: [], voices: 0 });
    const model = { input: { kind: 'latent', dim: 12 }, output: { kind: 'audio', channels: 1 }, rate: 20, hop: 2205, destroy() {}, voice(out) { got.voices++; return { push: (unit, start) => (got.units.push([...unit]), out(new Float32Array(2205), { start })), end() {}, inFlight: () => false }; } };
    // The block refers to a model without files, which can't load; the made-up one takes its place.
    B.updateBlock(of('model').id, { model: { name: 'counter', files: [], hashes: {}, added: 0 } });
    await until(() => M.runtimes.value[id]?.status === 'error');
    M.runtimes.value = { ...M.runtimes.value, [id]: { status: 'ready', ref: {}, model } };
    await until(() => got.units.length > 2);
    const live = got.units.at(-1), glows = K.levelAt(of('speakers').id, 'in');
    const arms = [T.canArm.value];
    T.armed.value = true;
    arms.push(T.armed.value);
    T.play();
    await sleep(900);
    B.updateBlock(of('switch').id, { on: false }); // ends the take
    await sleep(100);
    const clip = C.clips.value[0];
    const quiet = K.levelAt(of('speakers').id, 'in');
    T.stop();
    T.armed.value = false;
    const voices = got.voices;
    T.seek(clip.t);
    T.play(); // the switch is off: only the clip
    await until(() => got.voices > voices);
    T.stop();
    B.updateBlock(of('switch').id, { on: true });
    return { arms, live, glows, quiet, n: C.clips.value.length, dim: clip.dim, rate: clip.rate, length: clip.length, recording: !!clip.recording, first: [...clip.data.subarray(0, 12)] };`);
  if (!near(sound.live, both) || sound.glows !== 1 || sound.quiet !== 0) fail('the model gets what is live', sound);
  if (sound.arms.join() !== 'true,true') fail('the timeline block can be armed', sound.arms);
  if (sound.n !== 1 || sound.dim !== 12 || sound.rate !== 20 || sound.length < 10 || sound.recording || !near(sound.first, both)) fail('recording a clip', sound);
  step('live into the model, recorded into a clip, and the clip played as a voice of its own');

  // ---- moving, unplugging, removing, and a kind of block that other code brings
  const edits = await run('A', `
    const pack = of('pack'), was = [pack.x, pack.y];
    drag([pack.x + 200, pack.y + 40], [pack.x + 210, pack.y + 60]);
    const moved = [of('pack').x - was[0], of('pack').y - was[1]].map(Math.round);
    const off = K.blockKinds.add('test-map', { label: 'Map', about: '', size: () => ({ w: 100, h: 60 }), ports: () => [{ name: 'in', type: 'vector', x: 50, y: 14 }, { name: 'out', out: true, type: 'vector', x: 50, y: 46 }], value: (b) => K.valueAt(b.id, 'in')?.map((v) => -v) ?? null });
    const map = B.addBlock('test-map', { x: 60, y: 420, scale: 1 });
    B.setWire(map.id + ':in', of('gain').id + ':out');
    B.setWire(of('switch').id + ':in', map.id + ':out');
    const mapped = K.valueAt(of('model').id, 'in');
    off(); // the code is gone: the block stays, and carries nothing
    const without = K.valueAt(of('model').id, 'in');
    await sleep(50);
    const b = B.blockById(map.id);
    const p = [b.x + 128, b.y + 12]; // the × of a block of unknown kind, 140 wide
    pointer('move', client(...p)); pointer('down', client(...p)); pointer('up', client(...p));
    const left = [B.blockById(map.id), Object.values(B.wires.value).some((w) => w.startsWith(map.id)) || Object.keys(B.wires.value).some((w) => w.startsWith(map.id))];
    B.setWire(of('switch').id + ':in', of('gain').id + ':out');
    drag(at(of('speakers'), 'in'), [300, 520]);
    const unplugged = !(of('speakers').id + ':in' in B.wires.value);
    wire(of('model'), 'out', of('speakers'), 'in');
    // two peers closing a circle at once
    const w = B.wires.value;
    B.wires.value = { ...w, [of('gain').id + ':in']: of('switch').id + ':out' };
    const circle = K.valueAt(of('model').id, 'in');
    B.wires.value = w;
    return { moved, mapped, without, left, unplugged, circle };`);
  if (edits.moved.join() !== '10,20' || !near(edits.mapped, both.map((v) => -v)) || edits.without || edits.left[0] || edits.left[1] || !edits.unplugged || edits.circle) fail('editing the patch', edits);
  step('moved, unplugged, removed; a block of other code; a circle carries nothing');

  const reloaded = await run('A', `
    const e = await L('chat/tools.js').runTool({ id: 't', name: 'replace_in_code', input: { find: 'drop a model here', replace: 'drop any model here', module: 'blocks' } }, {});
    if (e.is_error) throw new Error(e.content);
    const r = await L('chat/tools.js').runTool({ id: 't', name: 'apply_changes', input: { label: 'reload' } }, {});
    if (r.is_error) throw new Error(r.content);
    await sleep(300);
    const n = globalThis.got.units.length;
    await until(() => globalThis.got.units.length > n + 3);
    return [r.content.slice(0, 200), L('modules/blocks/kinds.js').levelAt(B.blocks.value.find((b) => b.kind === 'speakers').id, 'in')];`);
  if (reloaded[1] !== 1) fail('a reload keeps it running', reloaded);
  step('a reload of the module keeps the model running');

  const hash = await run('A', `return location.hash;`);
  await open('B', hash);
  const peer = await run('B', `${add('blocks')} const B2 = L('modules/blocks/store.js'), K2 = L('modules/blocks/kinds.js'); await until(() => B2.blocks.value.length === 8 && Object.keys(B2.wires.value).length === 18); return K2.valueAt(B2.blocks.value.find((b) => b.kind === 'model').id, 'in');`);
  if (peer !== null) fail("a peer has the patch, not the controllers' motion", peer);
  await run('B', `B.updateBlock(of('gain').id, { gain: 3 });`);
  await run('A', `await until(() => of('gain').gain === 3); V.view.value = { x: 0, y: 0, zoom: 1 };`);
  console.log(await rig('A', 'screenshot'));
  await noErrors('A');
  await noErrors('B');
  step('shared with a peer');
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
