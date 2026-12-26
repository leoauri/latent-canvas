#!/usr/bin/env node
// The timeline and clips modules in real browsers: the transport, what the clips emit while it plays,
// selecting, moving, trimming, copying and the marquee with a real mouse, and sharing clips with a peer.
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
  step('click, Space, follow, engine off');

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
  const kept = await run('A', `return [C.clips.value.length, T.cue.value];`);
  if (kept[0] !== 5 || !near(kept[1], 2.4, 1e-6)) fail('after a reload', kept);
  const removed = await run('A', `
    const M = L('net/modules.js');
    for (const id of ['clips', 'timeline']) { const r = await M.remove(id); if (!r.ok) throw new Error(JSON.stringify(r)); }
    await sleep(100);
    return [document.querySelectorAll('.timeline-playhead, .timeline-follow').length, vfs.modules.size, !!document.querySelector('.canvas')];`);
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
