// Exporting a session to a file, and importing one as a new, independent session (its own document and room).
// Unpacked on a web server, the same file is a page that shows the session (src/viewed.js; env.view in live code): visitors
// can play with it, on a copy in memory.
//
//   index.html, assets/, …    the built app (src/runtime.js appFiles), its index.html pointing at session/
//   .htaccess                 the headers models need, for Apache
//   session/session.json      { format, name, exported, at, page, app, code: { base, files, modules }, assets }
//     at                      the part of the canvas in view, with the size it was seen at
//     page                    what the page that shows it starts with in its own storage (lib/db.js kv): the playhead
//     app                     path -> size of the app's files, to show how far loading is
//     code.base               path -> source: the whole base it ran on, so that a copy can run without this instance
//     code.files              path -> { source, base }: the session's own code (its vfs layer), with what each was made from
//     code.modules            the records of the modules added to it
//     assets                  blob id -> { size, name, type, folder }
//   session/state.automerge   { meta, state }: the shared state as it is now, in a document without a past
//   session/assets/<blob id>  the files that the state (or the session's code) names
//
// Left out: the document's history, published changes (the code has them already) and the code's history, which hold what
// was deleted; chats, keys and settings; and whatever a module keeps only on this page (persist, lib/db.js).
//
// An import runs someone's code in this page, so the interface shows what is in it first. The merge onto this instance's base is
// the usual one of session layers. Peers get code only as published changes, so the session starts with one that has it all.
import { Automerge } from '@automerge/automerge-repo';
import { vfs, appFiles, persist } from '@live/runtime';
import * as blobs from './blobs.js';
import * as session from './session.js';
import { flush } from './shared.js';
import { blobIds } from './prefetch.js';
import { seedChange } from './changes.js';
import { readZip, writeZip } from '../lib/zip.js';
import { syncedAs } from '../lib/db.js';
import { chat } from '../chat/store.js';
import { viewAt } from '../app/canvas/view.js';

const FORMAT = 1;
const BLOB_ID = /sha256-[0-9a-f]{64}/g;
const ID = /^sha256-[0-9a-f]{64}$/;
const SECRETS = [
  /\b(?:sk|pk|rk)-[\w-]{20,}/, // OpenAI, Anthropic, OpenRouter, …
  /\bAIza[\w-]{30,}/,
  /\bgh[pousr]_\w{30,}|\bgithub_pat_\w{30,}/,
  /\bhf_\w{30,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[abprs]-[\w-]{10,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bBearer\s+[\w.~+/-]{20,}/,
  /\bllmkey=[\w.~%+-]{8,}/i,
  /[#&]room=[\w%-]{16,}/, // an invite link
];

const HTACCESS = `# For the exported session in this folder. Needs AllowOverride FileInfo (or put this in the server's configuration).
<IfModule mod_headers.c>
  # Neural models run in threads that share memory, which browsers allow only with these two.
  Header set Cross-Origin-Opener-Policy "same-origin"
  Header set Cross-Origin-Embedder-Policy "require-corp"
  Header set Cache-Control "no-cache"
  # The session's files are named after their contents.
  <FilesMatch "^sha256-[0-9a-f]+$">
    Header set Cache-Control "public, max-age=31536000, immutable"
  </FilesMatch>
  # So are the app's. Each of the threads that run models loads the same large file, and asking whether it changed doesn't
  # help: Apache sends compressed files again in full.
  <FilesMatch "-[A-Za-z0-9_-]{8}\\.(js|wasm)$">
    Header set Cache-Control "public, max-age=31536000, immutable"
  </FilesMatch>
</IfModule>
<IfModule mod_mime.c>
  AddType application/wasm .wasm
  AddType text/javascript .js
</IfModule>
<IfModule mod_filter.c>
  <IfModule mod_deflate.c>
    AddOutputFilterByType DEFLATE text/html text/javascript application/json application/wasm
  </IfModule>
</IfModule>
`;

// Where the timeline (modules/timeline/transport.js) is, if the session has one: time zero means nothing in particular. The key is
// named here, and not registered by the module, so that sessions with any version of it, or a copy of their own, have it too.
function pageAt() {
  const cue = syncedAs('timeline.cue');
  if (!cue) return {};
  const t = persist('timeline.time', cue.peek()).peek(); // while playing, what is heard; else the cue
  return Number.isFinite(t) ? { 'timeline.cue': t } : {};
}

const escapeHTML = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
/** The app's index.html, showing the session next to it. Browsers run it only from https (or this machine): it says so elsewhere. */
function viewerPage(html, name) {
  const head = `<meta name="redaw-session" content="session/" />
    <script>
      if (location.protocol === 'file:' || !isSecureContext) addEventListener('DOMContentLoaded', () => {
        const p = document.createElement('p');
        p.style.cssText = 'font:14px/1.5 system-ui;padding:24px;margin:0';
        p.textContent = 'This page only works from a web server with https:// (or on localhost), not opened as a file or over http://.';
        document.body.replaceChildren(p);
      });
    </script>
  </head>`;
  // Until the app's own code is there; then LoadingPill.jsx says what is still loading.
  const wait = `<div id="root"><p id="wait" role="status" style="font:14px/1.5 system-ui;padding:24px;margin:0">Loading “${escapeHTML(name)}”…</p></div>`;
  const out = html.replace('<div id="root"></div>', () => wait).replace(/<title>[^<]*<\/title>/, () => `<title>${escapeHTML(name)}</title>`).replace('</head>', () => head);
  if (!out.includes('redaw-session') || !out.includes(wait)) throw new Error("the app's index.html is not as expected");
  return out;
}

/** The app's files for the zip. */
async function viewerFiles(name) {
  const files = await Promise.all((await appFiles()).map(async ({ path, blob }) => ({ name: path, data: await blob(), compress: true })));
  const index = files.find((f) => f.name === 'index.html');
  if (!index) throw new Error('the app has no index.html');
  index.data = viewerPage(await index.data.text(), name);
  return [...files, { name: '.htaccess', data: HTACCESS }];
}

/** A copy of a document's value to start another document with: Automerge's own types stay, but not its objects. */
function copy(v) {
  if (typeof v === 'bigint') return new Automerge.Float64(Number(v));
  if (Array.isArray(v)) return v.map(copy);
  if (!v || typeof v !== 'object' || Object.getPrototypeOf(v) !== Object.prototype) return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, copy(x)]));
}

/** Every string in a document's value, with where it is. */
function* strings(v, path) {
  if (typeof v === 'string') yield [path, v];
  else if (Automerge.isImmutableString(v)) yield [path, v.val];
  else if (v && typeof v === 'object' && !ArrayBuffer.isView(v)) for (const k of Object.keys(v)) yield* strings(v[k], `${path}.${k}`);
}

/**
 * The open session as a zip. `missing`: assets it names that aren't (completely) in this browser, left out. `secrets`: where
 * something looks like a key or an invite link. `noPage`: why it can't be put on a web server, if the app's files weren't to be
 * had; it can still be imported. All are for the user to decide on before the file goes anywhere.
 * @returns {Promise<{ blob: Blob, filename: string, files: number, assets: number, missing: string[], secrets: string[], noPage: string | null }>}
 */
export async function exportSession() {
  const h = session.handle.peek();
  if (!h) throw new Error('No session is open.');
  if (session.trialFork.peek() || vfs.trialState) throw new Error('A preview is running: keep it or revert it first.');
  flush();
  await blobs.ready();
  const doc = h.doc();
  const state = copy(doc.state ?? {});
  const name = String(doc.meta?.name ?? 'Session');
  const code = vfs.exportLayer();

  const ids = blobIds(state);
  for (const f of Object.values(code.files)) for (const [id] of (f.source ?? '').matchAll(BLOB_ID)) ids.add(id);
  const assets = {};
  const assetFiles = [];
  const missing = [];
  for (const id of ids) {
    const file = await blobs.get(id);
    if (!file) {
      missing.push(blobs.index.peek()[id]?.name ?? id);
      continue;
    }
    const { name = null, type = null, folder = null } = blobs.index.peek()[id] ?? {};
    assets[id] = { size: file.size, name, type, folder };
    assetFiles.push({ name: `session/assets/${id}`, data: file });
  }

  const own = chat.apiKey.peek();
  const secret = (s) => (own && own.length >= 8 && s.includes(own)) || SECRETS.some((re) => re.test(s));
  const secrets = new Set();
  for (const [path, source] of Object.entries(code.base)) if (secret(source)) secrets.add(path);
  for (const [path, f] of Object.entries(code.files)) if (secret(f.source ?? '') || secret(f.base ?? '')) secrets.add(path);
  for (const m of code.modules) if (secret(JSON.stringify(m))) secrets.add(`module ${m.id}`);
  for (const [path, s] of strings(state, 'state')) if (secret(s)) secrets.add(path);

  // No seed: whoever opens it must not add what their own page has.
  const base = doc.meta?.base;
  const fresh = Automerge.from({ meta: { name, created: Date.now(), seed: false, ...(base != null && { base }) }, state });
  const at = { at: viewAt(), page: pageAt() }; // before the app is built, which takes a while
  let noPage = null;
  const page = await viewerFiles(name).catch((e) => ((noPage = String(e?.message || e)), []));
  const app = Object.fromEntries(page.filter((f) => f.data instanceof Blob).map((f) => [f.name, f.data.size]));
  const manifest = { format: FORMAT, name, exported: Date.now(), ...at, app, code, assets };
  const blob = await writeZip([
    ...page,
    { name: 'session/session.json', data: JSON.stringify(manifest, null, 1), compress: true },
    { name: 'session/state.automerge', data: Automerge.save(fresh) },
    ...assetFiles,
  ]);
  const slug = name.normalize('NFKD').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'session';
  return { blob, filename: `${slug}-${new Date().toISOString().slice(0, 10)}.zip`, files: Object.keys(code.files).length, assets: assetFiles.length, missing, secrets: [...secrets], noPage };
}

const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const isSource = (s) => s === null || typeof s === 'string';
const isPath = (p) => !!p && !/[\r\n\\\0]/.test(p) && !p.split('/').some((s) => !s || s === '.' || s === '..');

/** Reads an export without running or storing any of it. -> what importSession takes; throws if it isn't one. */
export async function readExport(file) {
  const zip = await readZip(file);
  // Packed again by hand, it may be in a folder of its own.
  const at = [...zip.keys()].filter((n) => /(^|\/)session\/session\.json$/.test(n) && !n.startsWith('__MACOSX/')).sort((a, b) => a.length - b.length)[0];
  if (!at) throw new Error('This zip is not a session export.');
  const root = at.slice(0, -'session.json'.length);
  let m;
  try {
    m = JSON.parse(await (await zip.get(at).blob()).text());
  } catch (e) {
    throw new Error(`session.json can't be read: ${e.message}`);
  }
  if (m?.format > FORMAT) throw new Error('This export is from a newer version of the app.');
  const ok =
    m?.format === FORMAT && typeof m.name === 'string' && isObj(m.code) && isObj(m.code.files) && isObj(m.assets) &&
    Object.entries(m.code.files).every(([p, f]) => isPath(p) && isObj(f) && isSource(f.source) && isSource(f.base)) &&
    Array.isArray(m.code.modules) && m.code.modules.every((x) => isObj(x) && typeof x.id === 'string' && isObj(x.files)) &&
    Object.entries(m.assets).every(([id, a]) => ID.test(id) && isObj(a));
  if (!ok) throw new Error('This export is damaged: session.json is not as expected.');
  if (!zip.has(`${root}state.automerge`)) throw new Error('This export is damaged: its state is missing.');
  const files = Object.entries(m.code.files).map(([path, f]) => ({ path, kind: f.source == null ? 'deleted' : f.base == null ? 'added' : 'modified', source: f.source }));
  return {
    name: m.name,
    exported: m.exported,
    files: files.sort((a, b) => a.path.localeCompare(b.path)),
    modules: m.code.modules.map((x) => x.name ?? x.id),
    assets: Object.keys(m.assets).length,
    bytes: Object.keys(m.assets).reduce((n, id) => n + (zip.get(`${root}assets/${id}`)?.size ?? 0), 0),
    missing: Object.keys(m.assets).filter((id) => !zip.has(`${root}assets/${id}`)).map((id) => m.assets[id].name ?? id),
    zip, root, manifest: m,
  };
}

/** Makes a new session of what readExport read, and opens it: its code runs from here on. onProgress(done, of): assets stored. */
export async function importSession({ zip, root, manifest, name }, { onProgress } = {}) {
  const data = new Uint8Array(await (await zip.get(`${root}state.automerge`).blob()).arrayBuffer());
  const assets = Object.entries(manifest.assets).filter(([id]) => zip.has(`${root}assets/${id}`));
  const text = (x) => (typeof x === 'string' ? x : undefined);
  let done = 0;
  for (const [id, a] of assets) {
    onProgress?.(done++, assets.length);
    const blob = await zip.get(`${root}assets/${id}`).blob();
    const got = await blobs.put(blob, { name: text(a.name), type: text(a.type), folder: text(a.folder) });
    if (got !== id) throw new Error(`The file ${a.name ?? id} in this export is damaged.`);
  }
  onProgress?.(done, assets.length);
  const { files, modules } = manifest.code;
  return session.create({
    name,
    data,
    prepare: async (h) => {
      const list = Object.entries(files).map(([path, f]) => ({ path, before: f.base, after: f.source }));
      const change = list.length ? await seedChange(h, { name: `Code of “${name}”`, intent: 'The code this session was imported with. What is on the canvas may need it.', files: list }) : null;
      await vfs.putLayer(h.url, { files, modules: modules.map((m) => ({ ...m, publish: false, change: change?.id })) });
    },
  });
}
