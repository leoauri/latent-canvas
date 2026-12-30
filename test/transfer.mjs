#!/usr/bin/env node
// Exporting a session and importing it in another browser: state, code, modules and assets arrive, the past and the keys
// don't, the original is left alone, and a peer who joins the import can get its code.
//
//   npm test, or on its own: node test/transfer.mjs        (its own rig on port 5347)
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = { ...process.env, E2E_PORT: '5347', REDAW_SIGNAL_URL: '', REDAW_MODULE_DIRS: ['modules', 'test/fixtures/modules'].join(path.delimiter) };
const rig = async (...a) => (await promisify(execFile)(process.execPath, [path.join(ROOT, 'scripts/e2e.mjs'), ...a], { env, cwd: ROOT, maxBuffer: 1e8 })).stdout.trim();
const t0 = Date.now();
const step = (s) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(3)}s] ${s}`);
const fail = (what, got) => {
  throw new Error(`${what}; got: ${JSON.stringify(got)?.slice(0, 2000)}`);
};
const PRELUDE = `
  const { vfs, loader } = __redaw.runtime;
  const L = (p) => loader.get(p);
  const until = async (fn, ms = 10000) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) { const v = await fn(); if (v) return v; } throw new Error('timed out: ' + fn); };
  const commit = async (path, text, label) => { const id = 'x' + Math.random(); vfs.createOverlay({ id }).write(path, text); const r = await vfs.promote(id, { label, observeMs: 100 }); if (!r.ok) throw new Error(JSON.stringify(r)); };
`;
async function run(tab, body) {
  const r = JSON.parse(await rig(tab, 'eval', `async () => { ${PRELUDE} try { return JSON.stringify({ value: await (async () => { ${body} })() }) } catch (e) { return JSON.stringify({ error: String(e?.stack || e) }) } }`));
  if (r.error) throw new Error(`${tab}: ${r.error}`);
  return r.value;
}
const open = async (tab, hash) => {
  await rig(tab, 'goto', ...(hash ? [hash] : []));
  const r = JSON.parse(await rig(tab, 'wait', `() => { ${PRELUDE} return L('net/session.js')?.status.value === 'ready' && L('net/modules.js').library.value?.length >= 3; }`, '20000'));
  if (!r.ok) fail(`${tab} did not open`, r.last);
};

async function main() {
  await open('A');
  const made = await run('A', `
    const r = await L('net/modules.js').add('shapes');
    if (r && r.ok === false) throw new Error(JSON.stringify(r));
    await until(() => L('modules/shapes/store.js'));
    const store = L('modules/shapes/store.js');
    store.addShape({ x: 1.5, y: 20, label: 'kept' });
    store.removeShape(store.addShape({ label: 'DELETED-MATERIAL' }).id);
    const hash = await L('net/blobs.js').put(new Uint8Array(1500000).map((_, i) => i * 7), { name: 'noise.bin', folder: 'raw' });
    store.updateShape(store.shapes.value[0].id, { sample: hash });
    await commit('own/note.js', 'export const note = "first draft";\\n', 'draft');
    await commit('own/note.js', 'export const note = "mine";\\n', 'note');
    const before = JSON.stringify(L('net/session.js').handle.value.heads());
    const x = await L('net/transfer.js').exportSession();
    const bytes = new Uint8Array(await x.blob.arrayBuffer());
    const has = (s) => new TextDecoder('latin1').decode(bytes).includes(s);
    let b64 = ''; for (let i = 0; i < bytes.length; i += 30000) b64 += btoa(String.fromCharCode(...bytes.subarray(i, i + 30000)));
    return { hash, doc: L('net/session.js').currentDoc.value, x: { ...x, blob: 0 }, past: ['DELETED-MATERIAL', 'first draft'].filter(has),
      same: before === JSON.stringify(L('net/session.js').handle.value.heads()), b64 };`);
  if (made.x.assets !== 1 || !made.x.files || made.x.missing.length || made.x.secrets.length) fail('export', made.x);
  if (made.past.length) fail('the export must not hold what was deleted', made.past);
  if (!made.same) fail('exporting must not change the session', made.same);
  step('exported, without the past');

  const warned = await run('A', `
    const store = L('modules/shapes/store.js');
    await commit('own/key.js', 'export const k = "sk-' + 'abcdefghij'.repeat(3) + '";\\n', 'key');
    store.updateShape(store.shapes.value[0].id, { other: 'sha256-' + '0'.repeat(64) });
    const { secrets, missing } = await L('net/transfer.js').exportSession();
    return { secrets, missing };`);
  if (warned.secrets.join() !== 'own/key.js' || warned.missing.length !== 1) fail('keys and missing assets are pointed out', warned);
  step('a key in the code and a missing asset are pointed out');

  // The zip goes over in pieces: a command line has a limit.
  await open('B');
  const old = await run('B', `window.__zip = ''; return L('net/session.js').currentDoc.value;`);
  for (let i = 0; i < made.b64.length; i += 200000) await run('B', `window.__zip += '${made.b64.slice(i, i + 200000)}';`);
  const read = await run('B', `
    const file = new Blob([Uint8Array.from(atob(window.__zip), (c) => c.charCodeAt(0))]);
    const x = await L('net/transfer.js').readExport(file);
    window.__x = x;
    return { files: x.files.map((f) => f.path), modules: x.modules, assets: x.assets, ran: !!L('own/note.js') };`);
  if (read.ran || read.assets !== 1 || !read.files.includes('own/note.js') || read.modules.length !== 1) fail('reading an export shows what is in it and runs nothing', read);
  await run('B', `await L('net/transfer.js').importSession(window.__x);`);
  const check = `
    await until(() => L('modules/shapes/store.js')?.shapes.value.length);
    const s = L('net/session.js');
    const file = await L('net/blobs.js').get(${JSON.stringify(made.hash)});
    return { doc: s.currentDoc.value, status: s.status.value, note: /mine/.test(vfs.readCommitted('own/note.js') ?? '') ? 'mine' : null, shapes: L('modules/shapes/store.js').shapes.value, size: file?.size, known: s.sessions.value.length,
      modules: [...vfs.modules.keys()], published: L('net/changes.js').published.value.map((c) => c.name), incoming: L('net/changes.js').incoming.value.length };`;
  const good = (r, what) => {
    if (r.status !== 'ready' || r.note !== 'mine' || r.shapes.length !== 1 || r.shapes[0].label !== 'kept' || r.shapes[0].x !== 1.5 || r.size !== 1500000 || r.modules.join() !== 'shapes' || r.published.length !== 1 || r.incoming) fail(what, r);
    if (r.doc === made.doc || r.doc === old || r.known !== 2) fail(`${what}: a session of its own, next to the others`, r);
  };
  good(await run('B', check), 'imported');
  await new Promise((r) => setTimeout(r, 1000)); // the document is saved after a pause
  await rig('B', 'reload');
  await open('B');
  good(await run('B', check), 'after a reload');
  step('imported in another browser, and still there after a reload');

  await run('B', `const s = L('modules/shapes/store.js'); s.updateShape(s.shapes.value[0].id, { label: 'edited' }); await until(() => L('net/session.js').handle.value.doc().state.shapes.items[s.shapes.value[0].id].label === 'edited');`);
  if ((await run('A', `return L('modules/shapes/store.js').shapes.value[0].label;`)) !== 'kept') fail('the original stays as it was', null);
  step('it can be edited, apart from the original');

  await open('C', await run('B', `return location.hash`));
  const peer = await run('C', `
    const ch = L('net/changes.js');
    const c = await until(() => ch.incoming.value[0]);
    const r = await ch.apply(c.id);
    await until(() => L('modules/shapes/store.js')?.shapes.value.length);
    return { ok: r.ok, note: /mine/.test(vfs.readCommitted('own/note.js') ?? '') ? 'mine' : null, label: L('modules/shapes/store.js').shapes.value[0].label };`);
  if (!peer.ok || peer.note !== 'mine' || peer.label !== 'edited') fail('a peer gets the code of an import', peer);
  step('a peer who joins the import gets its code');

  for (const tab of ['A', 'B', 'C']) {
    const errors = JSON.parse(await rig(tab, 'console')).filter((l) => /\[(pageerror|error)\]/.test(l));
    if (errors.length) fail(`errors in ${tab}`, errors);
  }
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
