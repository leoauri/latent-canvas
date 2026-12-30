#!/usr/bin/env node
// An exported session unpacked into a folder of a plain web server: the page shows it, with its code, assets and models, and keeps
// or sends nothing, and shows what is loading. The server has the two headers of the export's .htaccess and nothing else to offer.
//
//   npm test, or on its own: node test/viewer.mjs        (its own rig on port 5377; the server on a free one)
//   node test/viewer.mjs <folder>                        also leaves the unpacked export there (a new folder), e.g. for a real Apache
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = { ...process.env, E2E_PORT: '5377', REDAW_SIGNAL_URL: 'wss://signal.invalid/OWN-SETTING', OPENAI_BASE_URL: 'https://llm.invalid/OWN-SETTING', REDAW_MODULE_DIRS: ['modules', 'test/fixtures/modules'].join(path.delimiter) };
const rig = async (...a) => (await promisify(execFile)(process.execPath, [path.join(ROOT, 'scripts/e2e.mjs'), ...a], { env, cwd: ROOT, maxBuffer: 2e8 })).stdout.trim();
const t0 = Date.now();
const step = (s) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(3)}s] ${s}`);
const fail = (what, got) => {
  throw new Error(`${what}; got: ${JSON.stringify(got)?.slice(0, 2000)}`);
};
const PRELUDE = `
  const { vfs, loader } = __redaw.runtime;
  const L = (p) => loader.get(p);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, ms = 10000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) { const v = await fn(); if (v) return v; } throw new Error('timed out: ' + fn); };
`;
async function run(tab, body) {
  const r = JSON.parse(await rig(tab, 'eval', `async () => { ${PRELUDE} try { return JSON.stringify({ value: await (async () => { ${body} })() }) } catch (e) { return JSON.stringify({ error: String(e?.stack || e) }) } }`));
  if (r.error) throw new Error(`${tab}: ${r.error}`);
  return r.value;
}
const open = async (tab, url) => {
  await rig(tab, 'goto', ...(url ? [url] : []));
  const r = JSON.parse(await rig(tab, 'wait', `() => globalThis.__redaw?.runtime?.loader.get('net/session.js')?.status.value === 'ready'`, '20000'));
  if (!r.ok) fail(`${tab} did not open`, [r.last, await rig(tab, 'text'), await rig(tab, 'console')]);
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'redaw-viewer-'));
const requests = [];
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  requests.push(p);
  const file = path.join(tmp, p.endsWith('/') ? `${p}index.html` : p);
  const type = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json' }[path.extname(file)];
  if (!file.startsWith(tmp) || !fs.existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200, { ...(type && { 'content-type': type }), 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' });
  const data = fs.readFileSync(file);
  if (!/sha256-/.test(p) || data.length < 1e6) return res.end(data);
  // Large assets come slowly, to see the progress.
  let at = 0;
  const timer = setInterval(() => {
    res.write(data.subarray(at, (at += 3e5)));
    if (at >= data.length) clearInterval(timer), res.end();
  }, 200);
});

async function main() {
  const model = Object.fromEntries(['gain.model.json', 'gain.meta.json', 'gain.onnx'].map((f) => [f, fs.readFileSync(path.join(ROOT, 'test/fixtures/models', f)).toString('base64')]));
  await open('A');
  const b64 = await run('A', `
    for (const m of ['shapes', 'timeline']) { const r = await L('net/modules.js').add(m); if (r?.ok === false) throw new Error(JSON.stringify(r)); }
    const store = await until(() => L('modules/shapes/store.js'));
    const files = new Map(Object.entries(${JSON.stringify(model)}).map(([n, b]) => [n, new File([Uint8Array.from(atob(b), (c) => c.charCodeAt(0))], n)]));
    const s = store.addShape({ x: 5000, y: 7000, label: 'shown' });
    store.updateShape(s.id, { model: await L('lib/models.js').storeModel(files, 'gain') });
    const sample = await L('net/blobs.js').put(new Uint8Array(3000000).map((_, i) => i * 7), { name: 'long.bin' });
    store.updateShape(s.id, { sample });
    L('modules/timeline/transport.js').seek(12.5);
    vfs.createOverlay({ id: 'again' }).write('modules/timeline/transport.js', vfs.readCommitted('modules/timeline/transport.js') + '\\n// reloaded\\n');
    const again = await vfs.promote('again', { label: 'reload the timeline', observeMs: 100 }); // the playhead is still found after that
    if (!again.ok) throw new Error(JSON.stringify(again));
    const id = 'own';
    vfs.createOverlay({ id }).write('main.jsx', vfs.readCommitted('main.jsx') + '\\nwindow.ownCode = 1; localStorage.own = 1;\\n');
    const r = await vfs.promote(id, { label: 'own', observeMs: 100 });
    if (!r.ok) throw new Error(JSON.stringify(r));
    L('app/canvas/view.js').view.value = { x: 4900, y: 6900, zoom: 2 };
    L('net/session.js').rename('A <b>piece</b>');
    await sleep(200);
    const x = await L('net/transfer.js').exportSession();
    if (x.noPage || x.missing.length || x.secrets.length) throw new Error(JSON.stringify({ ...x, blob: 0 }));
    return await new Promise((resolve) => { const f = new FileReader(); f.onload = () => resolve(f.result.split(',')[1]); f.readAsDataURL(x.blob); });`);
  const zip = path.join(tmp, 'x.zip'), site = path.join(tmp, 'some/folder');
  fs.writeFileSync(zip, Buffer.from(b64, 'base64'));
  fs.mkdirSync(site, { recursive: true });
  execFileSync('unzip', ['-q', zip, '-d', site]);
  if (process.argv[2]) fs.cpSync(site, process.argv[2], { recursive: true, errorOnExist: true, force: false });
  const has = ['index.html', '.htaccess', 'session/session.json', 'session/state.automerge'].filter((f) => !fs.existsSync(path.join(site, f)));
  if (has.length) fail('missing from the export', has);
  const kept = [...fs.readFileSync(path.join(site, '.htaccess'), 'utf8').matchAll(/<FilesMatch "(.*)">/g)].map((m) => new RegExp(m[1]));
  const unkept = fs.readdirSync(path.join(site, 'assets')).filter((f) => !kept.some((re) => re.test(f)));
  if (unkept.length || kept.some((re) => re.test('index.html') || re.test('app.json'))) fail('browsers keep the files named after their contents, and only those', unkept);
  const leaks = fs.readdirSync(path.join(site, 'assets')).filter((f) => fs.readFileSync(path.join(site, 'assets', f)).includes('OWN-SETTING'));
  if (leaks.length) fail("this machine's settings must not be in the page", leaks);
  step(`exported with its page (${(fs.statSync(zip).size / 1e6).toFixed(1)} MB)`);

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://localhost:${server.address().port}/some/folder/`;
  await rig('V', 'init', `(() => { const W = window.WebSocket; window.sockets = 0; window.WebSocket = class extends W { constructor(...a) { super(...a); window.sockets++; } }; window.realStorage = localStorage; window.realDatabases = indexedDB.databases.bind(indexedDB); })()`);
  await open('V', url);
  const seen = await run('V', `
    const store = await until(() => L('modules/shapes/store.js')?.shapes.value.length && L('modules/shapes/store.js'));
    const s = store.shapes.value[0], v = L('app/canvas/view.js').view.value;
    return { label: s.label, own: window.ownCode, pills: [...document.querySelectorAll('.net-pill')].filter((p) => p.offsetParent !== null || p.getClientRects().length).map((p) => p.textContent), title: document.title, waiting: /Loading “/.test(document.getElementById('root').textContent),
      hud: document.querySelector('.canvas-hud').textContent, windows: L('ui/windows.js').windows.value.length, inView: s.x > v.x && s.y > v.y && s.x < v.x + innerWidth / v.zoom && s.y < v.y + innerHeight / v.zoom, hash: location.hash };`);
  if (seen.label !== 'shown' || seen.own !== 1 || seen.title !== 'A <b>piece</b>' || !seen.inView || seen.windows || seen.hash || seen.waiting || /agent/.test(seen.hud)) fail('the page shows the session', seen);
  if (seen.pills.some((p) => /Summon|Changes|Modules|Assets/.test(p)) || !seen.pills.some((p) => /View only/.test(p)) || !seen.pills.some((p) => /Engine/.test(p))) fail('only the pills a visitor needs', seen.pills);
  if (requests.some((p) => /sha256-/.test(p))) step('note: assets were loaded ahead of use');
  step('the page shows the session, from a subfolder');

  const played = await run('V', `
    const { hashes } = L('modules/shapes/store.js').shapes.value[0].model, blobs = L('net/blobs.js');
    const files = new Map(); for (const [n, h] of Object.entries(hashes)) files.set(n, await blobs.get(h));
    const model = await L('lib/streamModel.js').createStreamModel({ files, sampleRate: 48000 });
    const a = Float32Array.from({ length: 5120 }, (_, i) => Math.sin(i / 20)), { data } = await model.render(a);
    model.destroy();
    const own = await blobs.put(new Uint8Array([1, 2, 3]), { name: 'mine' });
    return { isolated: crossOriginIsolated, names: [...files.values()].map((f) => f.name), same: data.length === a.length && data.every((x, i) => Math.abs(x - a[i]) < 1e-5), put: (await blobs.get(own)).size };`);
  if (!played.isolated || !played.same || played.names.length !== 3 || played.put !== 3) fail('its model runs, and files can be added', played);
  const early = await run('V', `
    const M = L('lib/models.js'), { fetched } = __redaw.runtime.env.view, ort = () => Object.entries(fetched.value).find(([u]) => /ort-wasm/.test(u))?.[1];
    const before = !!ort();
    M.openModel('t', L('modules/shapes/store.js').shapes.value[0].model);
    await until(() => ort()?.done);
    const rt = await until(() => M.runtimes.value.t.status !== 'loading' && M.runtimes.value.t, 30000);
    M.closeModel('t');
    return { before, bytes: ort().got, status: rt.status, error: rt.error };`);
  if (early.before || early.bytes < 1e7 || early.status !== 'ready') fail("the threads' runtime is loaded where it counts, once there is a model", early);
  step('its model runs');

  const loading = await run('V', `
    const pill = () => document.querySelector('.net-pill-loading')?.textContent ?? null, seen = [];
    const done = L('net/blobs.js').get(L('modules/shapes/store.js').shapes.value[0].sample).then((f) => f.arrayBuffer());
    let bytes = null; done.then((b) => (bytes = new Uint8Array(b)));
    await until(() => { const t = pill(); if (t && seen.at(-1) !== t) seen.push(t); return bytes; });
    await until(() => !pill());
    return { seen, ok: bytes.length === 3000000 && bytes[1000] === (7000 & 255), cue: L('modules/timeline/transport.js').cue.value, time: L('modules/timeline/transport.js').time.value };`);
  if (!loading.ok || loading.seen.length < 3 || !loading.seen.every((t) => /^Loading [\d.]+ of [\d.]+ MB$/.test(t))) fail('loading shows its progress, and goes away', loading);
  if (loading.cue !== 12.5 || loading.time !== 12.5) fail('the playhead is where it was', loading);
  step(`the playhead is where it was; loading shows: ${loading.seen.slice(0, 3).join(', ')}, …`);

  await rig('V', 'press', 'Shift+Space');
  const edited = await run('V', `
    const store = L('modules/shapes/store.js');
    store.updateShape(store.shapes.value[0].id, { label: 'changed' });
    await until(() => L('net/session.js').handle.value.doc().state.shapes.items[store.shapes.value[0].id].label === 'changed');
    L('net/history.js').undoLast();
    const undone = store.shapes.value[0].label;
    store.updateShape(store.shapes.value[0].id, { label: 'changed' });
    localStorage.setItem('a', 1);
    await sleep(1500);
    return { undone, windows: L('ui/windows.js').windows.value.length, sockets, stored: realStorage.length, databases: (await realDatabases()).map((d) => d.name), own: localStorage.own };`);
  if (edited.undone !== 'shown' || edited.windows || edited.sockets || edited.stored || edited.databases.length || edited.own !== '1') fail('it can be played with; nothing is stored or connected', edited);
  await rig('V', 'reload');
  await open('V', url);
  const again = await run('V', `return (await until(() => L('modules/shapes/store.js')?.shapes.value[0])).label;`);
  if (again !== 'shown') fail('a reload shows it as it was', again);
  step('changes stay in the page, and are gone after a reload');

  for (const tab of ['A', 'V']) {
    const errors = JSON.parse(await rig(tab, 'console')).filter((l) => /\[(pageerror|error)\]/.test(l) && !/signal\.invalid/.test(l));
    if (errors.length) fail(`errors in ${tab}`, errors);
  }
  await rig('V', 'screenshot').then((p) => console.log(p));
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
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
