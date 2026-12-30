#!/usr/bin/env node
// The timeline and clips modules in real browsers: the transport, what the clips emit while it plays,
// clips that touch, the cursor over a resting pointer, selecting, moving, trimming, copying and the marquee, splitting, muting, stretching and the clips' menu, and sharing
// clips with a peer.
//
//   npm test, or on its own: node test/timeline.mjs        (its own rig on port 5317)
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = { ...process.env, E2E_PORT: '5317', REDAW_SIGNAL_URL: '', REDAW_MODULE_DIRS: 'modules' };
const rig = async (...a) => (await promisify(execFile)(process.execPath, [path.join(ROOT, 'scripts/e2e.mjs'), ...a], { env, cwd: ROOT, maxBuffer: 1e8 })).stdout.trim();
const t0 = Date.now();
const step = (s) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(3)}s] ${s}`);
const fail = (what, got) => {
  throw new Error(`${what}; got: ${JSON.stringify(got)}`);
};
const PRELUDE = `
  const { vfs, loader } = __redaw.runtime, L = (p) => loader.get(p);
  const T = L('modules/timeline/transport.js'), C = L('modules/clips/store.js'), V = L('app/canvas/view.js'), S = L('lib/streams.js');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, ms = 10000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) { const v = await fn(); if (v) return v; } throw new Error('timed out: ' + fn); };
  const add = async (id) => { const r = await L('net/modules.js').add(id); if (!r.ok) throw new Error(JSON.stringify(r)); };
  const place = (id) => { const c = C.clipById(id); return c && [Math.round(c.t * 1000) / 1000, Math.round(c.y)]; };
  const ramp = (n, dim) => Float32Array.from({ length: n * dim }, (_, i) => Math.floor(i / dim)); // vector i is all i
  // Made-up pointers on the canvas, with whatever modifiers.
  const surface = document.querySelector('.canvas-surface');
  surface.setPointerCapture = () => {};
  const pointer = (type, x, y, o) => surface.dispatchEvent(new PointerEvent('pointer' + type, { clientX: x, clientY: y, bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', button: 0, ...o }));
  const drag = (points, o) => { pointer('down', ...points[0], o); for (const p of points.slice(1)) pointer('move', ...p, o); pointer('up', ...points.at(-1), o); };
  const key = (type, key, o) => window.dispatchEvent(new KeyboardEvent('key' + type, { key, bubbles: true, cancelable: true, ...o }));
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
const noErrors = async (tab) => {
  const errors = JSON.parse(await rig(tab, 'console')).filter((l) => /\[(pageerror|error)\]/.test(l));
  if (errors.length) fail(`errors in ${tab}`, errors);
};
const near = (a, b, eps) => Math.abs(a - b) <= eps;

async function main() {
  await open('A');
  const added = await run('A', `await add('clips'); return [...vfs.modules.keys()];`);
  if (added.join() !== 'timeline,clips') fail('clips brings the timeline', added);
  step('added, with what it requires');

  // ---- the transport, with a real mouse press and keys (which also let the audio clock run)
  await run('A', `V.view.value = { x: -50, y: -100, zoom: 1 };`);
  await rig('A', 'click', '.canvas-surface');
  const cue = await run('A', `return [T.cue.value, T.time.value, (V.toWorld(surface.clientWidth / 2, 0)[0]) / 100];`);
  if (!near(cue[0], cue[2], 0.02) || cue[1] !== cue[0]) fail('a click places the playhead', cue);
  await rig('A', 'press', 'Space');
  const playing = await run('A', `
    await until(() => T.time.value > T.cue.value + 0.3);
    const a = [T.position(), performance.now()];
    await sleep(500);
    const b = [T.position(), performance.now()];
    return { rate: (b[0] - a[0]) / ((b[1] - a[1]) / 1000), ahead: T.position() - T.time.value, busy: L('lib/busy.js').busyNow(), lines: document.querySelectorAll('.timeline-playhead').length };`);
  if (!near(playing.rate, 1, 0.1) || playing.ahead < -0.05 || playing.busy !== 'playing' || playing.lines !== 2) fail('playing', playing);
  await rig('A', 'press', 'Space');
  const stopped = await run('A', `return [T.playing.value, T.time.value === T.cue.value, L('lib/busy.js').busyNow()];`);
  if (stopped[0] || !stopped[1] || stopped[2]) fail('Space stops, back at the cue', stopped);
  const followed = await run('A', `
    const x = V.view.value.x;
    T.seek(100); // out of view
    await sleep(100);
    const still = V.view.value.x === x;
    T.play();
    await until(() => V.view.value.x > 9000);
    T.follow.value = false;
    V.view.value = { x: -50, y: -100, zoom: 1 };
    await sleep(200);
    const left = V.view.value.x === -50;
    T.follow.value = true;
    L('lib/engine.js').engineOn.value = false;
    const off = T.playing.value;
    T.play();
    const refused = !T.playing.value;
    L('lib/engine.js').engineOn.value = true;
    await until(() => V.view.value.x === -50);
    return { still, left, off, refused };`);
  if (!followed.still || !followed.left || followed.off || !followed.refused) fail('following, and the engine going off', followed);
  await run('A', `L('lib/engine.js').engineOn.value = false; await sleep(100);`);
  await rig('A', 'press', 'Space');
  const lit = await run('A', `
    const pill = [...document.querySelectorAll('.net-pill')].find((p) => p.textContent === 'Engine off');
    const flashes = () => pill.getAnimations().filter((a) => !(a instanceof CSSTransition)).length;
    await until(() => flashes() === 1);
    await until(() => flashes() === 0);
    const still = !T.playing.value && !L('lib/engine.js').engineOn.value;
    L('lib/engine.js').engineOn.value = true;
    await sleep(100);
    T.play();
    await sleep(100);
    const quiet = flashes() === 0 && T.playing.value;
    T.stop();
    return { still, quiet };`);
  if (!lit.still || !lit.quiet) fail('Space with the engine off lights up its pill, and leaves it off', lit);
  step('click, Space, follow, engine off');

  const pills = await run('A', `
    const log = {}, find = () => document.querySelector('.timeline-arm');
    const r = (o) => (key('down', 'r', o), T.armed.value);
    log.ghost = [!!find(), r()]; // nothing to record: no pill, no key
    globalThis.takes = [];
    globalThis.input = __redaw.runtime.persist('test.input', true);
    globalThis.offRecorder = T.addRecorder('test', () => { if (input.value) return takes.push('start'), () => takes.push('end'); });
    await until(find);
    const pill = find();
    log.arm = [T.armed.value, pill.textContent];
    pill.click();
    await sleep(50);
    log.armed = [T.armed.value, pill.textContent, T.playing.value, C.clips.value.length];
    const f = (o) => (key('down', 'f', o), T.follow.value);
    log.f = [f(), f({ repeat: true }), f({ metaKey: true }), f()];
    log.r = [r(), r({ repeat: true }), r({ metaKey: true }), r()];
    const field = document.body.appendChild(document.createElement('input'));
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true }));
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }));
    field.remove();
    log.typing = [T.follow.value, T.armed.value];
    const item = L('app/canvas/items.js').canvasItems().find((i) => i.id === 'timeline');
    T.seek(3);
    await sleep(50);
    V.view.value = { x: -50, y: -100, zoom: 2 };
    log.locate = [item.locate('playhead'), item.locate('cue'), item.locate('x')].map((r) => r && [r.x, r.y, r.w, r.h * 2 === surface.clientHeight]);
    V.view.value = { x: -50, y: -100, zoom: 1 };
    return log;`);
  const wantPills = { ghost: [false, false], arm: [false, 'Arm'], armed: [true, 'Armed', false, 0], f: [false, false, false, true], r: [false, false, false, true], typing: [true, true], locate: [[299.5, -100, 1, true], [299.5, -100, 1, true], null] };
  for (const k in wantPills) if (JSON.stringify(pills[k]) !== JSON.stringify(wantPills[k])) fail(`pills: ${k} should be ${JSON.stringify(wantPills[k])}`, pills);
  step('Arm and R only with something to record; F; where the playhead is');
  const takes = await run('A', `
    const log = [], note = () => log.push(takes.splice(0).join());
    note(); // armed, not playing
    T.play(); note();
    input.value = false; note();
    input.value = true; note();
    T.toggleArmed(); note();
    T.toggleArmed(); note();
    T.stop(); note();
    const newer = T.addRecorder('test', () => (takes.push('newer'), () => {})); // a hot reload: the new version comes before the old one goes
    T.play(); note();
    offRecorder(); note();
    newer(); note();
    T.stop();
    await sleep(50);
    return [log, T.armed.value, !!document.querySelector('.timeline-arm')];`);
  if (JSON.stringify(takes) !== '[["","start","end","start","end","start","end","newer","",""],false,false]') fail('takes', takes);
  step('what is registered records while armed and playing; gone, it takes the pill along');

  // ---- what the clips emit
  const sent = await run('A', `
    const got = [];
    const off = S.subscribe('clips', (m) => got.push(m));
    const a = C.addClip({ id: 'a', t: 1, y: 0, rate: 50, dim: 4, data: ramp(20, 4) }); // 1 to 1.4 s
    C.addClip({ id: 'b', t: 1.2, y: 16, rate: 10, dim: 2, data: ramp(100, 2) }); // 1.2 to 11.2 s
    T.seek(1.105); // inside a's vector 5
    T.play();
    const r = T.run.value, sr = r.ctx.sampleRate;
    const at = (m) => m.start / sr + r.t0 - r.at;
    await until(() => got.some((m) => m.kind === 'end' && m.voice === 'a'));
    await until(() => got.filter((m) => m.voice === 'b').length > 3);
    const ofA = got.filter((m) => m.voice === 'a'), frames = ofA.filter((m) => m.kind === 'latent');
    const out = {
      first: [frames[0].data[0], at(frames[0])], indices: frames.map((m) => m.data[0]), late: Math.max(...frames.slice(1).map((m) => Math.abs(at(m) - (1 + m.data[0] / 50)))),
      shape: [frames[0].dim, frames[0].rate, frames[0].data.length], end: [ofA.at(-1).kind, at(ofA.at(-1))], offset: frames[0].start / sr + frames[0].meta.offset, y: frames[0].meta.y,
      b: [got.find((m) => m.voice === 'b').data[0], at(got.find((m) => m.voice === 'b'))],
    };
    // Moved while it plays, so that the playhead is elsewhere in it; then deleted.
    got.length = 0;
    C.updateClip('b', { t: T.position() - 5.05 });
    await until(() => got.some((m) => m.data?.[0] === 50));
    C.removeClips(['b']);
    out.removed = (await until(() => got.find((m) => m.kind === 'end'))).voice;
    got.length = 0;
    await sleep(100);
    out.silent = got.length;
    T.stop();
    out.flush = got.map((m) => [m.kind, m.voices?.slice().sort().join()]);
    got.length = 0;
    T.play();
    await until(() => got.length);
    T.seek(50);
    out.seek = got.at(-1).kind;
    got.length = 0;
    await sleep(100);
    out.nothing = got.length;
    T.stop();
    off();
    return out;`);
  if (sent.first[0] !== 5 || !near(sent.first[1], 1.105, 0.001) || sent.indices.join() !== '5,6,7,8,9,10,11,12,13,14,15,16,17,18,19' || sent.late > 0.001) fail('each vector is sent once, at its time', sent);
  if (sent.shape.join() !== '4,50,4' || sent.end[0] !== 'end' || !near(sent.end[1], 1.4, 0.001) || !near(sent.offset, 1.105, 0.001) || sent.y !== 5) fail('the messages', sent);
  if (sent.b[0] !== 0 || !near(sent.b[1], 1.2, 0.001) || sent.removed !== 'b' || sent.silent) fail('a second voice, moved and deleted', sent);
  if (JSON.stringify(sent.flush) !== '[["flush","a,b"]]' || sent.seek !== 'flush' || sent.nothing) fail('a stop and a seek cut off', sent);
  step('the stream: vectors on time, ends, flushes, changes while playing');

  // ---- gestures. The view is at (-50, -100), zoom 1: a clip at t, y is at screen 50 + 100 t, 100 + y.
  const moved = await run('A', `
    C.removeClips(C.clips.value.map((c) => c.id));
    V.view.value = { x: -50, y: -100, zoom: 1 };
    T.seek(0);
    for (const [id, t, y] of [['p', 3, 100], ['q', 3, 130], ['r', 6, 200]]) C.addClip({ id, t, y, rate: 10, dim: 2, data: ramp(10, 2) }); // 100 px long
    const log = {}, sel = () => C.selection.value.join();
    drag([[380, 205], [430, 255]]);
    log.move = [place('p'), sel(), T.cue.value];
    drag([[430, 255], [480, 265]], { shiftKey: true });
    log.axis = place('p');
    drag([[380, 235]], { shiftKey: true });
    log.both = sel();
    drag([[380, 235]], { shiftKey: true });
    log.one = sel();
    drag([[380, 235], [380, 335]], { altKey: true });
    log.copy = [C.clips.value.length, place('q'), place(C.selection.value[0]), C.clipById(C.selection.value[0]).data === C.clipById('q').data];
    const copy = C.selection.value[0];
    // Alt pressed, then let go, in the middle of a drag: a copy, then none.
    pointer('down', 380, 335); pointer('move', 380, 435);
    key('down', 'Alt', { altKey: true });
    log.midway = [C.clips.value.length, place(copy)];
    key('up', 'Alt');
    log.back = [C.clips.value.length, place(copy)];
    pointer('cancel', 380, 435);
    log.cancelled = [place(copy), sel() === copy];
    drag([[340, 220], [480, 350]], { altKey: true });
    log.marquee = [C.selection.value.length];
    drag([[460, 300], [440, 245]], { altKey: true }); // backwards, over the end of p
    log.marquee.push(sel());
    drag([[340, 225], [360, 235]], { altKey: true, shiftKey: true });
    log.marquee.push(sel());
    drag([[100, 400]]);
    log.empty = [sel(), T.cue.value];
    drag([[660, 305]]);
    key('down', 'd', { code: 'KeyD', ctrlKey: true });
    log.duplicate = [C.clips.value.length, place(C.selection.value[0])];
    key('down', 'Delete');
    log.deleted = [C.clips.value.length, sel()];
    // A finger on empty canvas pans, a tap places the playhead.
    const touch = { pointerType: 'touch' };
    drag([[300, 500], [330, 510]], touch);
    log.pan = [V.view.value.x, V.view.value.y, T.cue.value];
    drag([[320, 500]], touch);
    log.tap = T.cue.value;
    V.view.value = { x: -50, y: -100, zoom: 1 };
    return log;`);
  const want = {
    move: [[3.5, 150], 'p', 0], axis: [4, 150], both: 'p,q', one: 'p', copy: [4, [3, 130], [3, 230], true], midway: [5, [3, 230]], back: [4, [3, 330]],
    cancelled: [[3, 230], true], marquee: [3, 'p', 'p,q'], empty: ['', 0.5], duplicate: [5, [7, 200]], deleted: [4, ''], pan: [-80, -110, 0.5], tap: 2.4,
  };
  for (const k in want) if (JSON.stringify(moved[k]) !== JSON.stringify(want[k])) fail(`gestures: ${k} should be ${JSON.stringify(want[k])}`, moved);
  step('select, move, copy, marquee, duplicate, delete, touch');

  // Trimming clip e, at 350 to 450 px, 10 px a vector.
  const trimmed = await run('A', `
    const log = {}, e = () => { const c = C.clipById('e'); return [Math.round(c.t * 1000) / 1000, c.skip ?? 0, c.length, c.data.length]; };
    C.addClip({ id: 'e', t: 3, y: 300, rate: 10, dim: 2, data: ramp(10, 2) });
    const cursorAt = async (x) => { pointer('move', x, 405); await sleep(50); return surface.style.cursor; };
    log.cursors = [await cursorAt(352), await cursorAt(400), await cursorAt(448)];
    drag([[352, 405], [383, 425]]);
    log.start = [e(), Math.round(C.clipById('e').y)];
    drag([[448, 405], [407, 405]]);
    log.end = e();
    const [copy] = C.duplicateClips(['e'], 0);
    log.copy = [copy.skip, copy.length];
    C.removeClips([copy.id]);
    pointer('down', 382, 405); pointer('move', 395, 405);
    log.during = e();
    pointer('cancel', 395, 405);
    log.cancelled = e();
    // What plays is what shows, at the time it had before; trimmed further while it sounds, its voice goes on.
    const got = [], off = S.subscribe('clips', (m) => m.voice === 'e' && got.push(m));
    T.seek(3.2);
    T.play();
    const r = T.run.value, at = (m) => m.start / r.ctx.sampleRate + r.t0 - r.at;
    await until(() => got.length);
    C.trimClip(C.clipById('e'), 'end', 0.1);
    await until(() => got.some((m) => m.kind === 'end'));
    log.played = got.map((m) => m.kind === 'end' ? 'end' : m.data[0]);
    log.late = Math.max(...got.map((m) => Math.abs(at(m) - (m.kind === 'end' ? 3.7 : 3 + m.data[0] / 10))));
    T.stop();
    // Its end trimmed to before the playhead while it sounds: it ends now, not before what was sent.
    got.length = 0;
    T.seek(3.4);
    T.play();
    const r2 = T.run.value;
    await until(() => got.some((m) => m.data?.[0] === 5));
    C.trimClip(C.clipById('e'), 'end', -0.3);
    const cut = await until(() => got.find((m) => m.kind === 'end'));
    log.cut = cut.start >= got.findLast((m) => m.kind === 'latent').start;
    T.stop();
    C.trimClip(C.clipById('e'), 'end', 0.3);
    off();
    T.seek(0.5);
    drag([[382, 405], [100, 405]]);
    drag([[418, 405], [900, 405]]);
    log.whole = e();
    drag([[448, 405], [100, 405]]);
    log.least = e();
    C.updateClip('e', { data: ramp(4, 2) });
    log.replaced = e();
    // Too narrow for edges: it moves.
    V.view.value = { x: -50, y: -100, zoom: 0.25 };
    drag([[126, 101], [136, 101]]);
    log.narrow = e().slice(1);
    C.removeClips(['e']);
    V.view.value = { x: -50, y: -100, zoom: 1 };
    T.seek(2.4);
    return log;`);
  const wantTrimmed = {
    cursors: ['ew-resize', 'grab', 'ew-resize'], start: [[3.3, 3, 7, 20], 300], end: [3.3, 3, 3, 20], copy: [3, 3], during: [3.4, 4, 2, 20], cancelled: [3.3, 3, 3, 20],
    played: [3, 4, 5, 6, 'end'], cut: true, whole: [3, 0, 10, 20], least: [3, 0, 1, 20], replaced: [3, 0, 4, 8], narrow: [0, 4, 8],
  };
  for (const k in wantTrimmed) if (JSON.stringify(trimmed[k]) !== JSON.stringify(wantTrimmed[k])) fail(`trimming: ${k} should be ${JSON.stringify(wantTrimmed[k])}`, trimmed);
  if (trimmed.late > 0.001) fail('trimmed vectors keep their time', trimmed);
  step('trim: edges, copies, cancel, playback, back out');

  const scaled = await run('A', `
    const shown = async () => { await sleep(60); const b = L('modules/clips/draw.js').boxOf(C.clipById('z'), V.view.value); return [b.w, b.h]; };
    V.view.value = { x: -50, y: -100, zoom: 4 };
    C.addClip({ id: 'z', t: 0, y: 0, rate: 10, dim: 2, data: ramp(10, 2) });
    const made = [C.clipById('z').h, ...(await shown())];
    V.view.value = { ...V.view.value, zoom: 8 };
    const closer = await shown();
    V.view.value = { ...V.view.value, zoom: 0.1 };
    const far = await shown();
    const [copy] = C.duplicateClips(['z']);
    C.removeClips(['z', copy.id]);
    V.view.value = { x: -50, y: -100, zoom: 1 };
    return { made, closer, far, copy: copy.h };`);
  if (JSON.stringify(scaled) !== '{"made":[2.5,400,10],"closer":[800,20],"far":[10,2],"copy":2.5}') fail('a clip is made for the zoom, and scales with it', scaled);
  step('a new clip fits the zoom, and scales from then on');

  // Opacity from 3 px above clip q (at 350, 230) down to its edge: hovered, then selected.
  const outline = await run('A', `
    const g = surface.getContext('2d'), above = async () => { await sleep(100); return Array.from({ length: 3 }, (_, i) => g.getImageData(400, 227 + i, 1, 1).data[3]); };
    if (devicePixelRatio !== 1) throw new Error('the pixels are not CSS px here');
    pointer('move', 400, 235);
    const hovered = await above();
    drag([[400, 235]]);
    const selected = await above();
    C.selection.value = [];
    pointer('move', 100, 400);
    return { hovered, selected };`);
  if (JSON.stringify(outline) !== '{"hovered":[0,0,153],"selected":[0,255,255]}') fail('outlines are sharp and right around the clip', outline);
  step('hover and selection outlines');

  // ---- S and M. Clip k is at 350 to 450 px, 10 px a vector, 500 to 540 px down.
  const PLAYED = `
    // What clips send from t0 until their last end: [vector, seconds], voices aside.
    const played = async (t0, ends) => {
      const got = [], off = S.subscribe('clips', (m) => !others.includes(m.voice) && got.push(m));
      T.seek(t0);
      T.play();
      const r = T.run.value;
      await until(() => got.filter((m) => m.kind === 'end').length >= ends);
      T.stop();
      off();
      return got.filter((m) => m.kind === 'latent').map((m) => [m.data[0], Math.round((m.start / r.ctx.sampleRate + r.t0 - r.at) * 1000) / 1000]);
    };
    const others = C.clips.value.map((c) => c.id), mine = () => C.clips.value.filter((c) => !others.includes(c.id));
    const clear = () => C.removeClips(mine().map((c) => c.id));
    const pixel = async (x, y) => { await sleep(80); return [...surface.getContext('2d').getImageData(x, y, 1, 1).data].join(); };`;
  const tools = await run('A', `${PLAYED}
    const log = {}, cue = T.cue.value;
    C.addClip({ id: 'k', t: 3, y: 400, h: 40, rate: 10, dim: 2, data: ramp(10, 2) });
    C.selection.value = ['k'];
    pointer('move', 393, 520);
    const plain = [surface.style.cursor, await pixel(390, 520)];
    key('down', 's', { code: 'KeyS' });
    await sleep(80); // the pointer rests: the canvas asks for the cursor with the next frame
    log.knife = [plain[0], surface.style.cursor, (await pixel(390, 520)) !== plain[1], document.querySelector('.canvas-hud').textContent.includes('split it')];
    drag([[100, 520]]); // beside the clips: nothing
    log.beside = [T.cue.value === cue, C.selection.value.join()];
    drag([[393, 520], [420, 560]]);
    log.split = mine().map((c) => [Math.round(c.t * 1000) / 1000, c.skip ?? 0, c.length, c.data.length]);
    log.selected = C.selection.value.length;
    pointer('move', 370, 520);
    key('up', 'ß', { code: 'KeyS', altKey: true });
    await sleep(80);
    log.after = surface.style.cursor;
    key('down', 's', { metaKey: true, code: 'KeyS' });
    log.save = surface.style.cursor;
    key('down', 's', { code: 'KeyS' });
    window.dispatchEvent(new FocusEvent('blur'));
    await sleep(80);
    log.blur = surface.style.cursor;
    log.played = await played(3, 1); // one end: both halves are one voice
    log.bad = [C.splitClip('k', 0), C.splitClip('k', 4), C.splitClip('none', 1), mine().length];
    clear();

    // Muted while it sounds: its voice ends. Unmuted: it begins where the playhead is.
    C.addClip({ id: 'k', t: 3, y: 400, h: 40, rate: 10, dim: 2, data: ramp(100, 2) });
    const got = [], off = S.subscribe('clips', (m) => m.voice === 'k' && got.push(m)), before = await pixel(391, 520);
    T.follow.value = false;
    T.seek(3);
    T.play();
    await until(() => got.length > 2);
    key('down', 'm', { code: 'KeyM' });
    pointer('move', 391, 520);
    log.speaker = surface.style.cursor.startsWith('url');
    drag([[391, 520]]);
    log.muted = [C.clipById('k').muted, (await until(() => got.find((m) => m.kind === 'end'))).voice];
    got.length = 0;
    await sleep(250);
    log.silent = [got.length, (await pixel(391, 520)) !== before];
    drag([[391, 520]]);
    key('up', 'm', { code: 'KeyM' });
    const first = await until(() => got[0]);
    log.unmuted = [first.kind, first.data[0] > 4, 'muted' in L('net/session.js').handle.value.doc().state.clips.items.k];
    T.stop();
    T.follow.value = true;
    off();
    clear();
    T.seek(cue);
    return log;`);
  const wantTools = {
    knife: ['grab', 'none', true, true], beside: [true, 'k'], split: [[3, 0, 4, 20], [3.4, 4, 6, 20]], selected: 2, after: 'grab', save: 'grab', blur: 'grab',
    played: Array.from({ length: 10 }, (_, i) => [i, (30 + i) / 10]), bad: [null, null, null, 2], speaker: true, muted: [true, 'k'], silent: [0, true], unmuted: ['latent', true, false],
  };
  for (const k in wantTools) if (JSON.stringify(tools[k]) !== JSON.stringify(wantTools[k])) fail(`S and M: ${k} should be ${JSON.stringify(wantTools[k])}`, tools);
  step('S splits, M mutes and unmutes, neither sticks');

  // ---- clips that touch. Vector i of clip x is 100 x + i, so what comes out says which one it is from.
  const joined = await run('A', `
    const log = {}, others = C.clips.value.map((c) => c.id), cue = T.cue.value;
    const J = L('modules/clips/joins.js');
    const clear = () => C.removeClips(C.clips.value.filter((c) => !others.includes(c.id)).map((c) => c.id));
    const data = (from, n = 10, dim = 2) => Float32Array.from({ length: n * dim }, (_, i) => from + Math.floor(i / dim));
    const clip = (id, t, from, o) => C.addClip({ id, t, y: 400, h: 40, rate: 50, dim: 2, data: data(from), ...o }); // 0.2 s
    // Plays from t0; at(t, fn) runs fn once t is reached. Every message as 'voice<clip:vector' or 'voice end', with its time.
    const play = async (t0, t1, ...edits) => {
      const got = [], off = S.subscribe('clips', (m) => got.push(m));
      T.seek(t0);
      T.play();
      const r = T.run.value;
      const timer = setInterval(() => { while (edits.length && T.position(r) >= edits[0][0]) edits.shift()[1](); }, 1);
      await until(() => T.position(r) > t1);
      clearInterval(timer);
      T.stop();
      off();
      const time = (m) => m.start / r.ctx.sampleRate + r.t0 - r.at;
      return { text: got.map((m) => m.kind === 'flush' ? 'flush ' + m.voices.sort() : m.kind === 'end' ? m.voice + ' end' : m.voice + '<' + m.meta.clip + ':' + m.data[0]), got, time };
    };
    // Runs of vectors that follow each other, short: 'a<a:0-9'.
    const brief = ({ text }) => {
      const out = [];
      for (const s of text) {
        const [, who, i] = s.match(/^(.*<.*:)(\\d+)$/) ?? [];
        const last = out.at(-1);
        if (who && last?.who === who && last.to + 1 === +i) last.to++;
        else out.push(who ? { who, from: +i, to: +i } : { s });
      }
      return out.map((o) => o.s ?? o.who + o.from + (o.to > o.from ? '-' + o.to : '')).join(' ');
    };
    T.follow.value = false;

    clip('a', 20, 100); clip('b', 20.2, 200); clip('c', 20.2 + 0.2, 300, { data: data(300, 3) }); // the sum isn't 20.4
    const chain = await play(19.95, 20.55);
    log.chain = brief(chain);
    const times = chain.got.filter((m) => m.kind === 'latent').map(chain.time);
    log.onTime = times.every((t, i) => Math.abs(t - 20 - i / 50) < 0.0001) && Math.abs(chain.time(chain.got.at(-2)) - 20.46) < 0.0001;
    log.middle = brief(await play(20.31, 20.55));
    log.seam = brief(await play(20.2, 20.55));
    const seek = await play(20.05, 20.55, [20.1, () => T.seek(20.35)]);
    log.seek = seek.text.filter((s) => !s.includes('<')).join(' ') + ' ' + seek.text.at(-2).includes('end');
    C.updateClip('b', { muted: true });
    log.muted = brief(await play(19.95, 20.55));
    C.updateClip('b', { muted: undefined, recording: true });
    log.recording = brief(await play(19.95, 20.55));
    clear();

    // What keeps b from going on in a's voice.
    // Voice by voice: whether a's end or b's start is sent first depends on when the clock is looked at.
    const byVoice = ({ text }) => brief({ text: [...text.filter((s) => /^a( |<)/.test(s)), ...text.filter((s) => !/^a( |<)/.test(s))] });
    const pair = async (o) => { clip('a', 20, 100); clip('b', 20.2, 200, o); const r = byVoice(await play(19.95, 20.5)); clear(); return r; };
    log.apart = {};
    for (const [name, o] of Object.entries({ later: { t: 20.2001 }, y: { y: 401 }, h: { h: 41 }, rate: { rate: 49 }, dim: { dim: 3, data: data(200, 10, 3) } })) {
      log.apart[name] = await pair(o);
    }
    log.apart.early = await pair({ t: 20.1999 });
    const asked = [], off = J.keepClipsApart('test', (a, b) => (asked.push(a.id + b.id), true));
    log.vetoed = byVoice(await (clip('a', 20, 100), clip('b', 20.2, 200), play(19.95, 20.5)));
    off();
    log.asked = [...new Set(asked)].join();
    log.allowed = brief(await play(19.95, 20.5));
    clear();

    // Several at the same place: each goes on in one at most, and the halves of a split stay together.
    clip('a2', 20, 200); clip('a1', 20, 100); clip('b2', 20.2, 400); clip('b1', 20.2, 300); clip('b3', 20.2, 500);
    const pairs = () => [...J.joins(C.clips.value)].map(([b, a]) => a.id + b).sort().join();
    log.several = [pairs()];
    C.bringToFront(['a2', 'b2']);
    log.several.push(pairs());
    const many = await play(19.95, 20.5);
    log.voices = ['a1', 'a2', 'b3'].map((v) => brief({ text: many.text.filter((s) => s.startsWith(v + '<') || s === v + ' end') }));
    clear();
    clip('z', 20, 100); clip('y', 20, 200);
    const [zr, yr] = ['z', 'y'].map((id) => C.splitClip(id, 5));
    log.halves = pairs() === ['y' + yr, 'z' + zr].join();
    clear();

    // A split, and a copy as Cmd+D makes it.
    const text = (r) => brief(r).replaceAll(right, 'R');
    let right;
    clip('a', 20, 100);
    right = C.splitClip('a', 4);
    log.split = text(await play(19.95, 20.3));
    clear();
    clip('a', 20, 100);
    right = C.duplicateClips(['a'])[0].id;
    log.copy = text(await play(19.95, 20.5));
    clear();

    // Changed while it sounds. A long clip a, 20 to 21 s.
    const long = (id = 'a', t = 20, from = 0) => clip(id, t, from, { data: data(from, 50) });
    const once = (r) => { const v = r.got.filter((m) => m.kind === 'latent').map((m) => m.data[0]); return v.every((x, i) => x === i) && v.length; };
    const ends = (r) => r.text.filter((s) => s.endsWith(' end')).join();
    const names = (r) => [...new Set(r.got.filter((m) => m.kind === 'latent').map((m) => m.voice))].join();
    long();
    let r = await play(20, 21.05, [20.5, () => { C.splitClip('a', 10); }]); // behind the playhead
    log.splitBehind = [once(r), ends(r), names(r)];
    clear(); long();
    r = await play(20, 21.05, [20.5, () => { let id = 'a'; for (let i = 0; i < 4; i++) id = C.splitClip(id, 5); }]);
    log.splitOften = [once(r), ends(r), names(r)];
    clear(); long();
    r = await play(20, 21.05, [20.3, () => { C.splitClip('a', 40); }]); // ahead of it
    log.splitAhead = [once(r), ends(r), names(r)];
    clear();
    const edited = async (fn, t = 20.1) => { clip('a', 20, 100); clip('b', 20.2, 200); const r = brief(await play(19.95, 20.55, [t, fn])); clear(); return r; };
    log.moved = await edited(() => C.updateClip('b', { t: 20.25 }));
    log.trimmed = await edited(() => C.trimClip(C.clipById('b'), 'start', 0.1));
    log.nowMuted = await edited(() => C.updateClip('b', { muted: true }));
    log.deleted = await edited(() => C.removeClips(['b']));
    log.firstGone = await edited(() => C.removeClips(['a']), 20.3);
    log.added = await edited(() => clip('c', 20.4, 300, { data: data(300, 3) }));
    // The clip that a sounding voice is named after comes back under the playhead: a voice of its own.
    const again = await (clip('a', 20, 100), long('b', 20.2, 200), play(19.95, 20.6, [20.35, () => C.updateClip('a', { t: 20.3 })]));
    log.again = [...new Set(again.text.map((s) => s.replace(/(<.*):\\d+$/, '$1')))].join(' ');
    clear();
    C.updateClip(clip('a', 20, 100).id, { stretch: true, warp: [{ at: 5, from: 2 }] });
    clip('b', 20.2, 200);
    log.warped = ends(await play(19.95, 20.5));
    clear();
    T.follow.value = true;
    T.seek(cue);
    return log;`);
  const separate = 'a<a:100-109 a end b<b:200-209 b end flush a,b';
  const wantJoined = {
    chain: 'a<a:100-109 a<b:200-209 a<c:300-302 a end flush a', onTime: true, middle: 'b<b:205-209 b<c:300-302 b end flush b', seam: 'b<b:200-209 b<c:300-302 b end flush b',
    seek: 'flush a b end flush b true', muted: 'a<a:100-109 a end c<c:300-302 c end flush a,c', recording: 'a<a:100-109 a end c<c:300-302 c end flush a,c',
    apart: Object.fromEntries(['later', 'y', 'h', 'rate', 'dim', 'early'].map((k) => [k, separate])),
    vetoed: separate, asked: 'ab', allowed: 'a<a:100-109 a<b:200-209 a end flush a',
    several: ['a1b1,a2b2', 'a1b1,a2b2'], voices: ['a1<a1:100-109 a1<b1:300-309 a1 end', 'a2<a2:200-209 a2<b2:400-409 a2 end', 'b3<b3:500-509 b3 end'], halves: true,
    split: 'a<a:100-103 a<R:104-109 a end flush a', copy: 'a<a:100-109 a<R:100-109 a end flush a',
    splitBehind: [50, 'a end', 'a'], splitOften: [50, 'a end', 'a'], splitAhead: [50, 'a end', 'a'],
    moved: 'a<a:100-109 a end b<b:200-209 b end flush a,b', trimmed: 'a<a:100-109 a end b<b:205-209 b end flush a,b', nowMuted: 'a<a:100-109 a end flush a', deleted: 'a<a:100-109 a end flush a',
    firstGone: 'a<a:100-109 a<b:200-209 a end flush a', added: 'a<a:100-109 a<b:200-209 a<c:300-302 a end flush a', again: 'a<a a<b a:2<a a:2 end flush a,a:2', warped: 'a end',
  };
  for (const k in wantJoined) if (JSON.stringify(joined[k]) !== JSON.stringify(wantJoined[k])) fail(`touching clips: ${k} should be ${JSON.stringify(wantJoined[k])}`, joined);
  step('clips that touch are one voice: rows, splits, copies, what keeps them apart, changes while playing');

  // ---- the cursor while the pointer rests. Clip k is at 350 to 450 px.
  const cursors = await run('A', `
    const log = {}, was = V.view.value, shown = async () => { await sleep(100); return surface.style.cursor; };
    C.addClip({ id: 'k', t: 3, y: 400, h: 40, rate: 10, dim: 2, data: ramp(10, 2) });
    pointer('move', 440, 520);
    log.zoom = [await shown()];
    V.zoomAt(350, 500, 1.2); // its end goes from 450 to 470
    log.zoom.push(await shown());
    V.zoomAt(350, 500, 0.9 / 1.2); // to 440
    log.zoom.push(await shown());
    V.view.value = was;
    // A pinch where the pointer is: the end of the clip comes nearer to it.
    log.pinch = [await shown()];
    for (let i = 0; i < 2; i++) surface.dispatchEvent(new WheelEvent('wheel', { clientX: 440, clientY: 520, deltaY: 40, ctrlKey: true, bubbles: true, cancelable: true }));
    log.pinch.push(await shown());
    V.view.value = was;
    log.pan = [await shown()];
    V.panBy(-300, 0);
    log.pan.push(await shown(), L('modules/clips/gestures.js').hover.value);
    V.view.value = was;
    await shown();
    C.updateClip('k', { t: 2.9 }); // as a peer would
    log.clip = [await shown()];
    C.updateClip('k', { t: 3 });
    log.clip.push(await shown());
    // Not during a gesture, but right after it.
    pointer('down', 440, 520);
    surface.style.cursor = 'help';
    V.zoomAt(350, 500, 0.9);
    log.drag = [await shown()];
    pointer('up', 440, 520);
    log.drag.push(await shown());
    // Not when it is elsewhere: gone, or under a window that opened.
    V.view.value = was;
    await shown();
    const cover = document.body.appendChild(document.createElement('div'));
    cover.style.cssText = 'position:fixed;left:430px;top:510px;width:20px;height:20px;z-index:9999'; // not over the real pointer
    V.zoomAt(350, 500, 0.9);
    log.covered = [await shown()];
    cover.remove();
    V.view.value = { ...V.view.value };
    log.covered.push(await shown());
    surface.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }));
    V.view.value = was;
    log.left = await shown();
    // An item that writes something new every time it is asked doesn't keep the canvas busy.
    const item = L('app/canvas/items.js');
    let asked = 0, drawn = 0;
    const seen = __redaw.runtime.persist('test.noisy', null);
    const off = item.addCanvasItem('noisy', { order: 9, draw: () => (seen.value, drawn++), cursor: () => ((seen.value = {}), asked++, 'help') });
    await sleep(100);
    pointer('move', 440, 520);
    await sleep(100);
    const before = [asked, drawn];
    await sleep(300);
    log.settles = asked === before[0] && drawn === before[1] && asked > 0;
    off();
    pointer('move', 100, 400);
    C.removeClips(['k']);
    return log;`);
  const wantCursors = {
    zoom: ['grab', 'grab', 'ew-resize'], pinch: ['grab', 'ew-resize'], pan: ['grab', '', null], clip: ['ew-resize', 'grab'], drag: ['help', 'ew-resize'], covered: ['grab', 'ew-resize'], left: 'ew-resize', settles: true,
  };
  for (const k in wantCursors) if (JSON.stringify(cursors[k]) !== JSON.stringify(wantCursors[k])) fail(`the cursor: ${k} should be ${JSON.stringify(wantCursors[k])}`, cursors);
  step('the cursor follows what is under a resting pointer');

  // ---- the menu and stretching, on the same clip
  const menu = await run('A', `
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true });
    const others = C.clips.value.map((c) => c.id), log = {}, cue = T.cue.value;
    C.addClip({ id: 'k', t: 3, y: 400, h: 40, rate: 10, dim: 2, data: ramp(10, 2) });
    C.addClip({ id: 'l', t: 5, y: 400, h: 40, rate: 10, dim: 2, data: ramp(10, 2) });
    const right = async (x, y, o) => { const e = new PointerEvent('contextmenu', { clientX: x, clientY: y, button: 2, bubbles: true, cancelable: true, ...o }); surface.dispatchEvent(e); await sleep(50); return e.defaultPrevented; };
    const shown = () => document.querySelector('.clips-menu'), tick = () => shown()?.querySelector('button').getAttribute('aria-checked'), choose = async () => { shown().querySelector('button').click(); await sleep(50); };
    const on = () => ['k', 'l'].map((id) => C.stretches(C.clipById(id))).join();
    const mac = { ctrlKey: true };
    pointer('down', 400, 520, mac); log.empty = [await right(100, 520), !!shown()];
    pointer('up', 400, 520, mac);
    drag([[100, 520], [150, 520]], mac);
    drag([[400, 520], [450, 560]], mac);
    drag([[400, 520], [450, 560]], { button: 2 });
    log.still = [place('k'), T.cue.value === cue, C.selection.value.length];
    log.opened = [await right(400, 520), tick(), document.activeElement === shown().querySelector('button')];
    drag([[100, 520]]); // beside it: only closes it
    await sleep(50);
    log.closed = [!!shown(), T.cue.value === cue];
    await right(400, 520);
    V.panBy(1, 0); V.panBy(-1, 0);
    await sleep(50);
    log.panned = !!shown();
    await right(400, 520);
    await choose();
    log.one = [on(), !!shown(), C.selection.value.length];
    C.selection.value = ['k', 'l'];
    await right(400, 520);
    log.mixed = tick();
    await choose();
    log.all = on();
    await right(600, 520);
    log.checked = tick();
    await choose();
    log.none = on();
    await right(1000, 520); // no clip
    const M = L('modules/clips/menu.jsx'), off = M.addClipMenuEntry('test', { label: 'Count', order: 1, run: (list) => (globalThis.counted = list.length) });
    await right(400, 520);
    const rows = [...shown().querySelectorAll('button')];
    shown().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    log.entry = [rows.map((r) => r.getAttribute('role')), document.activeElement === rows[1]];
    rows[1].click();
    off();
    log.counted = globalThis.counted;
    await sleep(50);
    // At the corner of the window it stays inside.
    V.view.value = { x: 350 - innerWidth, y: 440 - innerHeight, zoom: 1 };
    await right(innerWidth - 4, innerHeight - 4);
    const box = shown()?.getBoundingClientRect();
    log.inside = box && box.right <= innerWidth && box.bottom <= innerHeight && box.width > 50;
    V.view.value = { x: -50, y: -100, zoom: 1 };
    C.selection.value = ['l'];
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }));
    await sleep(50);
    log.byKey = !!shown();
    delete navigator.platform;
    return log;`);
  await rig('A', 'press', 'Space'); // chooses, and doesn't play
  await rig('A', 'wait', `() => !document.querySelector('.clips-menu')`);
  menu.space = await run('A', `const r = [C.stretches(C.clipById('l')), C.stretches(C.clipById('k')), T.playing.value]; window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true })); await until(() => document.querySelector('.clips-menu')); return r;`);
  await rig('A', 'press', 'Escape');
  menu.escape = await run('A', `await sleep(50); const r = [!!document.querySelector('.clips-menu'), C.clips.value.length]; C.removeClips(['k', 'l']); return r;`);
  const wantMenu = {
    empty: [false, false], still: [[3, 400], true, 0], opened: [true, 'false', true], closed: [false, true], panned: false, one: ['true,false', false, 0], mixed: 'mixed', all: 'true,true', checked: 'true', none: 'false,false',
    entry: [['menuitemcheckbox', 'menuitem'], true], counted: 2, inside: true, byKey: true, space: [true, false, false], escape: [false, 6],
  };
  for (const k in wantMenu) if (JSON.stringify(menu[k]) !== JSON.stringify(wantMenu[k])) fail(`the menu: ${k} should be ${JSON.stringify(wantMenu[k])}`, menu);
  step('the menu of the clips: what opens and closes it, one or all selected, keys, entries of others');

  const stretched = await run('A', `${PLAYED}
    const log = {}, k = () => C.clipById('k'), warp = () => (k().warp ?? []).map((m) => [Math.round(m.at * 100) / 100, Math.round(m.from * 100) / 100]);
    const map = () => Array.from({ length: k().length }, (_, i) => C.vectorAt(k(), (k().skip ?? 0) + i)).join();
    const cursorAt = (x, y) => (pointer('move', x, y), surface.style.cursor);
    T.follow.value = false;
    C.addClip({ id: 'k', t: 3, y: 400, h: 40, rate: 10, dim: 2, data: ramp(10, 2) });
    log.off = cursorAt(400, 501);
    C.updateClip('k', { stretch: true });
    log.cursors = [cursorAt(400, 501), cursorAt(352, 501), cursorAt(352, 520), cursorAt(400, 520)];
    drag([[400, 501]]);
    log.placed = [warp(), map()];
    drag([[400, 501], [420, 501]]); // its data stretches from the start, and is pushed off at the end
    log.right = [warp(), map(), cursorAt(420, 501)];
    drag([[390, 501], [370, 501]]); // a second one: only what is between and beside them
    log.two = [warp(), map()];
    log.pieces = C.piecesOf(k()).length;
    drag([[370, 501], [100, 501]]);
    log.edge = [warp()[0][0], C.skipOf(k()), k().length, k().t]; // past the clip's edge, which goes along
    drag([[100, 501]]);
    log.removed = warp();
    pointer('down', 380, 501); pointer('move', 390, 501); pointer('cancel', 390, 501);
    log.cancelled = warp();
    C.updateClip('k', { stretch: false });
    log.turnedOff = [warp(), map(), cursorAt(420, 501), C.piecesOf(k()).length];
    C.updateClip('k', { stretch: undefined }); // as clips from before the switch are
    log.old = [C.stretches(k()), map()];
    drag([[420, 501]]);
    log.last = [warp(), C.stretches(k())]; // without handles it is still on
    C.updateClip('k', { warp: [{ at: 5, from: 2 }, { at: 3, from: 9 }] });
    log.broken = map();
    V.view.value = { ...V.view.value, zoom: 0.5 }; // 20 px high: too low
    log.low = cursorAt(200, 251);
    V.view.value = { ...V.view.value, zoom: 1 };

    // Splitting and trimming leave what sounds as it is.
    C.updateClip('k', { data: ramp(20, 2), rate: 50, t: 3 });
    log.replaced = 'warp' in k();
    C.updateClip('k', { warp: [{ at: 5, from: 10 }] });
    const whole = await played(3, 1);
    log.whole = whole.map(([i]) => i).join();
    log.times = whole.every(([, t], i) => Math.abs(t - 3 - i / 50) < 0.0011);
    C.splitClip('k', 7);
    log.halves = JSON.stringify(await played(3, 1)) === JSON.stringify(whole);
    C.trimClip(k(), 'start', 0.06);
    log.trimmed = JSON.stringify(await played(2.9, 1)) === JSON.stringify(whole.slice(3));
    clear();
    T.follow.value = true;
    T.seek(2.4);
    return log;`);
  const wantStretched = {
    off: 'grab', cursors: ['crosshair', 'crosshair', 'ew-resize', 'grab'], placed: [[[5, 5]], '0,1,2,3,4,5,6,7,8,9'],
    right: [[[7, 5]], '0,0,1,2,2,3,4,5,6,7', 'col-resize'], two: [[[2, 2.86], [7, 5]], '0,1,2,3,3,4,4,5,6,7'], pieces: 3, edge: [-25, -25, 35, 0.5], removed: [[7, 5]], cancelled: [[7, 5]],
    turnedOff: [[[7, 5]], '0,1,2,3,4,5,6,7,8,9', 'grab', 1], old: [true, '0,0,1,2,2,3,4,5,6,7'], last: [[], true], broken: '0,1,2,3,4,5,6,7,8,9', low: 'grab',
    replaced: false, whole: '5,6,7,8,9,10,10,11,12,12,13,14,14,15,16,16,17,18,18,19', times: true, halves: true, trimmed: true,
  };
  for (const k in wantStretched) if (JSON.stringify(stretched[k]) !== JSON.stringify(wantStretched[k])) fail(`stretching: ${k} should be ${JSON.stringify(wantStretched[k])}`, stretched);
  step('stretching: handles, on and off, old clips, playback, split and trimmed');

  // Clip k is at 350..450 px, 10 px per vector. Presses at y 501 are on its top edge, at 520 on its sides.
  const reached = await run('A', `${PLAYED}
    const log = {}, k = () => C.clipById('k'), shape = () => [Math.round(k().t * 1000) / 1000, C.skipOf(k()), k().length];
    const map = () => Array.from({ length: k().length }, (_, i) => C.vectorAt(k(), C.skipOf(k()) + i)).join();
    const fresh = (warp) => { clear(); C.addClip({ id: 'k', t: 3, y: 400, h: 40, rate: 10, dim: 2, data: ramp(10, 2) }); C.updateClip('k', { stretch: true, warp }); };
    T.follow.value = false;
    fresh();
    drag([[400, 501], [430, 501]]); // pushes three vectors off the end
    log.pushed = [shape(), map()];
    drag([[448, 520], [900, 520]]); // the end dragged out, as far as there is anything
    log.end = [shape(), map()];
    C.updateClip('k', { stretch: false });
    log.off = [shape(), map()];
    fresh();
    drag([[400, 501], [370, 501]]); // and off the start
    log.pushedStart = [shape(), map()];
    drag([[352, 520], [10, 520]]);
    log.start = [shape(), map()];
    fresh([{ at: 5.5, from: 5 }]); // half a vector: also then the last one can be shown
    C.trimClip(k(), 'end', 9);
    log.half = [shape(), map()];
    fresh();
    drag([[448, 501], [500, 501]]); // a handle on the end, with none to stretch against: the data slides
    log.slid = [shape(), k().warp];
    fresh();
    drag([[352, 501]]);
    drag([[448, 501], [548, 501]]); // one on both ends: stretched to twice the length
    log.twice = [shape(), map()];
    pointer('down', 550, 501); pointer('move', 700, 501); pointer('cancel', 700, 501);
    log.cancelled = shape();
    // Longer than its data, from a negative skip: split in two, it still plays as one.
    fresh([{ at: -4, from: 0 }, { at: 16, from: 10 }]);
    C.trimClip(k(), 'start', -9);
    C.trimClip(k(), 'end', 9);
    log.both = [shape(), map()];
    const whole = await played(2.5, 1);
    log.whole = whole.map(([i]) => i).join();
    const right = C.splitClip('k', 2); // the seam where the places are still negative
    log.halves = JSON.stringify(await played(2.5, 1)) === JSON.stringify(whole);
    log.joined = L('modules/clips/joins.js').joins(C.clips.peek()).get(right)?.id;
    clear();
    T.follow.value = true;
    T.seek(2.4);
    return log;`);
  const twice = '0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9';
  const wantReached = {
    pushed: [[3, 0, 10], '0,0,1,1,2,3,3,4,5,6'], end: [[3, 0, 13], '0,0,1,1,2,3,3,4,5,6,7,8,9'], off: [[3, 0, 10], '0,1,2,3,4,5,6,7,8,9'],
    pushedStart: [[3, 0, 10], reached.pushedStart[1]], start: [[2.7, -3, 13], `0,1,2,${reached.pushedStart[1]}`],
    half: [[3, 0, 11], '0,0,1,2,3,4,5,6,7,8,9'], slid: [[3, 0, 15], [{ at: 15, from: 10 }]], twice: [[3, 0, 20], twice], cancelled: [3, 0, 20],
    both: [[2.6, -4, 20], twice], whole: twice, halves: true, joined: 'k',
  };
  for (const k in wantReached) if (JSON.stringify(reached[k]) !== JSON.stringify(wantReached[k])) fail(`stretching past the edges: ${k} should be ${JSON.stringify(wantReached[k])}`, reached);
  step('stretching past the edges: what is pushed off can be shown, handles on the ends, longer than the data');

  const located = await run('A', `
    const { locate } = L('app/canvas/items.js').canvasItems().find((i) => i.id === 'clips'), was = C.selection.value;
    C.selection.value = ['p', 'q'];
    const r = [locate('selected'), locate('p'), locate('none')].map((b) => b && [b.x, b.y, b.w, b.h].map(Math.round));
    C.selection.value = [];
    r.push(locate('selected'));
    C.selection.value = was;
    return r;`);
  if (JSON.stringify(located) !== '[[300,130,100,10],[400,150,100,10],null,null]') fail('where a clip is', located);

  // ---- a peer
  await open('B', await run('A', `return location.hash;`));
  await run('B', `await until(() => L('net/changes.js').published.value.length === 2); await add('clips');`);
  const peer = await run('B', `
    await until(() => C.clips.value.length === 4);
    const p = C.clipById('p');
    C.updateClip('p', { t: 9 });
    C.selection.value = ['r'];
    return [p.t, p.dim, p.rate, p.length, p.data.join()];`);
  if (JSON.stringify(peer) !== JSON.stringify([4, 2, 10, 10, Array.from({ length: 20 }, (_, i) => Math.floor(i / 2)).join()])) fail('the peer has the clip and its vectors', peer);
  const back = await run('A', `await until(() => C.clipById('p').t === 9); await until(() => document.querySelector('.clips-peer')); const b = document.querySelector('.clips-peer').getBoundingClientRect(); return [document.querySelectorAll('.clips-peer').length, b.x, b.y, b.width, b.height];`);
  if (back.join() !== '1,648,298,104,14') fail("the peer's selection shows, right around the clip", back); // r is at 650, 300, 100 x 10
  step('a peer gets the clips, moves one, and shows what it selected');

  await run('A', `C.trimClip(C.clipById('q'), 'start', 0.4); C.trimClip(C.clipById('q'), 'end', -0.2);`);
  const peerTrim = await run('B', `const c = await until(() => { const c = C.clipById('q'); return c.length === 4 && c; }); return [Math.round(c.t * 1000) / 1000, c.skip, c.length, c.data.length];`);
  if (peerTrim.join() !== '3.4,4,4,20') fail('the peer gets the trimmed clip, with what is hidden', peerTrim);
  step('a peer gets a trim');

  const { warp } = await run('A', `const warp = [{ at: 2, from: 3.5 }]; C.updateClip('p', { warp, stretch: true, muted: true }); return { warp };`);
  const peerWarp = await run('B', `
    const c = await until(() => { const c = C.clipById('p'); return c.muted && c.warp && c; });
    C.updateClip('p', { muted: undefined, stretch: false });
    return [c.warp, C.stretches(c), C.vectorAt(c, 2)];`);
  if (JSON.stringify(peerWarp) !== JSON.stringify([warp, true, 3])) fail('the peer gets the stretching', peerWarp);
  const undone = await run('A', `
    const c = await until(() => { const c = C.clipById('p'); return c.stretch === false && !c.muted && c; });
    // Values of code to come don't make the clip go away.
    C.updateClip('p', { muted: 'soon', stretch: 7, warp: 'none' });
    await sleep(200);
    return [c.warp];`);
  if (JSON.stringify(undone[0]) !== JSON.stringify(warp)) fail('turned off, the warp stays', undone);
  const odd = await run('B', `const c = await until(() => { const c = C.clipById('p'); return c?.muted === 'soon' && c; }); return [C.stretches(c), C.vectorAt(c, 2)];`);
  if (odd.join() !== 'false,2') fail('values it does not know', odd);
  await run('A', `C.updateClip('p', { muted: undefined, stretch: undefined, warp: undefined });`);
  step('a peer gets stretching and muting');

  await run('A', `C.addClip({ id: 'long', t: 9, y: 900, rate: 10, dim: 2, data: ramp(10, 2) }); C.updateClip('long', { warp: [{ at: -4, from: 0 }, { at: 16, from: 10 }], stretch: true }); C.trimClip(C.clipById('long'), 'start', -9); C.trimClip(C.clipById('long'), 'end', 9);`);
  const peerLong = await run('B', `const c = await until(() => { const c = C.clipById('long'); return c?.length === 20 && c; }); return [Math.round(c.t * 1000) / 1000, c.skip, C.vectorAt(c, -4), C.vectorAt(c, 15)];`);
  if (peerLong.join() !== '8.6,-4,0,9') fail('the peer gets a clip longer than its data', peerLong);
  await run('A', `C.removeClips(['long']);`);
  await run('B', `await until(() => !C.clipById('long'));`);
  step('a peer gets a clip stretched out past its data');

  // ---- a latent file from the assets, of a clip that is gone; other files are left to the canvas
  const dropped = await run('A', `
    const lone = C.addClip({ id: 'lone', t: 0, y: 300, rate: 25, dim: 3, data: ramp(7, 3).map((x) => x + 0.5) });
    const hash = await until(() => Object.entries(L('net/blobs.js').index.value).find(([, e]) => e.name === 'clip lone.f32')?.[0]);
    await until(() => L('net/session.js').handle.value.doc().state.clips.items.lone);
    await sleep(100);
    C.selection.value = ['lone'];
    key('down', 'Delete');
    await sleep(100);
    if (C.clipById('lone')) throw new Error('not deleted');
    const d = new DataTransfer();
    d.setData('application/x-redaw-asset', JSON.stringify({ hash, name: 'clip lone.f32', type: null }));
    surface.dispatchEvent(new DragEvent('drop', { clientX: 250, clientY: 450, bubbles: true, cancelable: true, dataTransfer: d }));
    const c = await until(() => C.clips.value.find((c) => c.dim === 3));
    return [place(c.id), c.rate, c.length, c.data[0], C.selection.value.join() === c.id];`);
  if (JSON.stringify(dropped) !== JSON.stringify([[2, 345], 25, 7, 0.5, true])) fail('a latent file becomes a clip where it is dropped', dropped);
  step('a latent file from the assets');
  console.log(await rig('A', 'screenshot'));

  await rig('A', 'reload');
  await rig('A', 'wait', `() => __redaw.runtime.loader.get('modules/clips/store.js')?.clips.value.length === 5`, '20000');
  const kept = await run('A', `return [C.clips.value.length, T.cue.value, T.armed.value];`);
  if (kept[2] || kept[0] !== 5 || !near(kept[1], 2.4, 1e-6)) fail('after a reload', kept);
  const removed = await run('A', `
    const M = L('net/modules.js');
    for (const id of ['clips', 'timeline']) { const r = await M.remove(id); if (!r.ok) throw new Error(JSON.stringify(r)); }
    await sleep(100);
    const e = new PointerEvent('contextmenu', { clientX: 400, clientY: 310, bubbles: true, cancelable: true });
    surface.dispatchEvent(e);
    if (e.defaultPrevented) throw new Error('the menu is still there');
    return [document.querySelectorAll('.timeline-playhead, .timeline-follow, .timeline-arm').length, vfs.modules.size, !!document.querySelector('.canvas')];`);
  if (removed.join() !== '0,0,true') fail('removing both', removed);
  await noErrors('A');
  await noErrors('B');
  step('kept over a reload, and removed');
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
