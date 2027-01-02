// Dev-server side of the live module system.
//
//   GET    /__live/files          -> { files: [{ path, mtime, source }] }
//   PUT    /__live/files/<path>   body = file text  -> { mtime }
//   DELETE /__live/files/<path>   -> { ok: true }
//   POST   /__live/chat-log       body = { role, text, session?, chat? } -> appended to .redaw/chat.jsonl (read by the commit hook)
//   PUT    /__live/chat-archive/<id>  body = a page-chat record -> .redaw/chats/<id>.json (full transcript, survives
//                                    cleared browser storage; the page writes it on every save)
//   GET    /__live/modules        -> { modules: [...] }  the module library (vite/modules.js)
//   GET    /__live/app            -> { root, files: [path] }  builds the app (for exported sessions); its files are under root
//   GET    /__live/db             -> the open page's IndexedDB databases and stores (read-only,
//          /__live/db/<db>/<store>[?values]   keys, or all { key, value }   relayed to the page,
//          /__live/db/<db>/<store>/<key>      one value (?jkey=<json> for    src/db-bridge.js;
//                                             non-string keys; ?full: binary data in full)
//   GET    /__live/ls[/<key>]     -> the open page's localStorage (read-only, relayed the same way;
//                                    both answer with headers x-redaw-tab and x-redaw-page: the
//                                    tab that answered. The first to answer, or the one ?tab=
//                                    names: an id, or a browser or session doc only one tab has)
//   GET    /__live/tabs           -> the open tabs: [{ tab: id, browser, title, doc, visible, focused, frame }]
//   ws event "live:changes"       [{ path, mtime, source | null }]  (disk edits: your editor, git; a burst
//                                  of writes, such as a checkout, comes as one batch)
//   ws     /__live/signal          WebRTC signaling relay for multiplayer rooms (vite/signal.js),
//                                  also under `vite preview`
//
// In a production build the same file list is inlined via `virtual:live-bundle` (and the library via
// `virtual:module-library`), so the page also works as a static site (edits then only persist to IndexedDB).
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile, execFileSync } from 'node:child_process';
import { attachSignaling } from './signal.js';
import { readLibrary } from './modules.js';

const VIRTUAL_ID = 'virtual:live-bundle';
const RESOLVED_ID = '\0' + VIRTUAL_ID;
const LIBRARY_ID = 'virtual:module-library';
const RESOLVED_LIBRARY_ID = '\0' + LIBRARY_ID;
const TEXT_EXT = /\.(jsx?|tsx?|mjs|css|json|md|txt|html|svg)$/i;

// Turn on the repo's commit hooks (.githooks, see scripts/commit_prompts.py) for anyone who runs
// the dev server, unless the clone already uses a hooks path of its own.
function enableCommitHooks(cwd) {
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try {
    try { if (git('config', 'core.hooksPath')) return; } catch {} // exits 1 when unset
    git('config', 'core.hooksPath', '.githooks');
    console.log('[redaw] enabled commit hooks: git config core.hooksPath .githooks');
  } catch {} // not a git checkout
}

// The app as a visitor of an exported session gets it: built with the defaults instead of this machine's .env
// (endpoints, signaling server), into a temporary folder. A new build replaces the one before it.
const NEUTRAL = ['OPENAI_API_KEY', 'OPENAI_BASE_URL', 'OPENAI_MODEL', 'OPENAI_MAX_TOKENS', 'REDAW_SIGNAL_URL', 'REDAW_PUBLIC_URL'];
async function buildApp(cwd) {
  const out = await fs.mkdtemp(path.join(os.tmpdir(), 'redaw-app-'));
  try {
    await new Promise((resolve, reject) =>
      execFile(process.execPath, [path.join(cwd, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', out, '--emptyOutDir', '--logLevel', 'error'],
        { cwd, env: { ...process.env, NODE_ENV: 'production', ...Object.fromEntries(NEUTRAL.map((k) => [k, ''])) }, timeout: 120_000 },
        (err, _out, stderr) => (err ? reject(new Error(`building the app failed: ${stderr.trim().slice(0, 1000) || err.message}`)) : resolve())));
    return { out, files: JSON.parse(await fs.readFile(path.join(out, 'app.json'), 'utf8')) };
  } catch (err) {
    await fs.rm(out, { recursive: true, force: true });
    throw err;
  }
}

/** dir: the live modules; modules: the folders of the module library (a later one wins for the same id). */
export default function livePlugin({ dir = 'live', modules = ['modules'] } = {}) {
  let root;
  let libraryDirs;
  let chatLogPath;
  let isBuild = false;

  // Resolve a client-supplied path and make sure it stays inside the live root,
  // including through symlinks.
  async function safePath(rel) {
    if (typeof rel !== 'string' || !rel || rel.includes('\0')) throw new Error('bad path');
    const target = path.resolve(root, decodeURIComponent(rel).replace(/^\/+/, ''));
    const relative = path.relative(root, target);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('path escapes live root');
    if (!TEXT_EXT.test(target)) throw new Error('unsupported file type');
    // Canonicalise the nearest existing ancestor to catch symlinked dirs.
    let probe = target;
    while (!fsSync.existsSync(probe)) probe = path.dirname(probe);
    const real = await fs.realpath(probe);
    const realRoot = await fs.realpath(root);
    if (real !== realRoot && !real.startsWith(realRoot + path.sep)) throw new Error('path escapes live root');
    return target;
  }

  async function listFiles(dirAbs = root, out = []) {
    let entries = [];
    try { entries = await fs.readdir(dirAbs, { withFileTypes: true }); } catch { return out; }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const abs = path.join(dirAbs, e.name);
      if (e.isDirectory()) await listFiles(abs, out);
      else if (e.isFile() && TEXT_EXT.test(e.name)) {
        // Per-file catch: a file that vanishes between readdir and read (a checkout or an
        // editor burst) skips just that file, not the whole list — mirroring read() below.
        let source, stat;
        try { [source, stat] = await Promise.all([fs.readFile(abs, 'utf8'), fs.stat(abs)]); }
        catch { continue; }
        out.push({ path: toRel(abs), mtime: Math.floor(stat.mtimeMs), source });
      }
    }
    return out;
  }

  const toRel = (abs) => path.relative(root, abs).split(path.sep).join('/');

  function readBody(req) {
    return new Promise((resolve, reject) => {
      let data = '';
      req.setEncoding('utf8');
      req.on('data', (c) => { data += c; if (data.length > 5e6) reject(new Error('too large')); });
      req.on('end', () => resolve(data));
      req.on('error', reject);
    });
  }

  return {
    name: 'redaw-live',
    configResolved(cfg) {
      root = path.resolve(cfg.root, dir);
      libraryDirs = modules.map((d) => path.resolve(cfg.root, d));
      chatLogPath = path.resolve(cfg.root, '.redaw', 'chat.jsonl');
      isBuild = cfg.command === 'build';
    },
    resolveId(id) {
      if (id === VIRTUAL_ID) return RESOLVED_ID;
      if (id === LIBRARY_ID) return RESOLVED_LIBRARY_ID;
    },
    async load(id) {
      if (id === RESOLVED_LIBRARY_ID) return `export default ${JSON.stringify(isBuild ? await readLibrary(libraryDirs) : null)};`;
      if (id !== RESOLVED_ID) return;
      // Dev: the client asks the server. Build: inline the current files.
      const files = isBuild ? await listFiles() : null;
      return `export default ${JSON.stringify(files)};`;
    },
    // app.json: the files of the build, so that a page served from it can put them into an export (src/runtime.js appFiles).
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const files = [...new Set([...Object.keys(bundle), 'index.html', 'app.json'])].filter((f) => !f.endsWith('.map'));
        this.emitFile({ type: 'asset', fileName: 'app.json', source: JSON.stringify(files) });
      },
    },
    configurePreviewServer(server) {
      if (server.httpServer) attachSignaling(server.httpServer);
    },
    configureServer(server) {
      enableCommitHooks(server.config.root);
      if (server.httpServer) attachSignaling(server.httpServer); // null in middleware mode
      const sender = (res) => (code, body) => {
        res.statusCode = code;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(body));
      };
      // Cheap CSRF guard: a custom header forces a CORS preflight for foreign origins,
      // and browsers tell us when a request is cross-site.
      const guard = (req, send) => {
        if (req.headers['x-redaw'] !== '1') return send(403, { error: 'missing x-redaw header' }), false;
        const site = req.headers['sec-fetch-site'];
        if (site && site !== 'same-origin' && site !== 'none') return send(403, { error: 'cross-site' }), false;
        return true;
      };

      const builds = []; // newest last; the one before stays until the next, for an export still reading it
      let building = Promise.resolve();
      const drop = (b) => fsSync.rmSync(b.out, { recursive: true, force: true });
      server.httpServer?.on('close', () => builds.splice(0).forEach(drop));
      server.middlewares.use('/__live/app', async (req, res) => {
        const send = sender(res);
        if (!guard(req, send)) return;
        if (req.method !== 'GET') return send(405, { error: 'method not allowed' });
        try {
          const rel = decodeURIComponent((req.url || '/').split('?')[0]).replace(/^\//, '');
          if (!rel) {
            const b = await (building = building.catch(() => {}).then(() => buildApp(server.config.root)));
            builds.push(b);
            if (builds.length > 2) drop(builds.shift());
            return send(200, { root: `/__live/app/${path.basename(b.out)}/`, files: b.files });
          }
          const [id, ...rest] = rel.split('/');
          const b = builds.find((x) => path.basename(x.out) === id);
          if (!b?.files.includes(rest.join('/'))) return send(404, { error: 'no such file in the build' });
          res.setHeader('content-type', 'application/octet-stream');
          res.end(await fs.readFile(path.join(b.out, ...rest)));
        } catch (err) {
          send(500, { error: String(err.message || err) });
        }
      });

      server.middlewares.use('/__live/modules', async (req, res) => {
        const send = sender(res);
        if (!guard(req, send)) return;
        if (req.method !== 'GET') return send(405, { error: 'method not allowed' });
        send(200, { modules: await readLibrary(libraryDirs) });
      });

      server.middlewares.use('/__live/chat-log', async (req, res) => {
        const send = sender(res);
        try {
          if (!guard(req, send)) return;
          if (req.method !== 'POST') return send(405, { error: 'method not allowed' });
          const { role, text, session, chat } = JSON.parse(await readBody(req));
          if (typeof role !== 'string' || typeof text !== 'string') return send(400, { error: 'expected { role, text, session?, chat? }' });
          const line = {
            ts: new Date().toISOString(),
            role,
            text,
            ...(typeof session === 'string' && session && { session }),
            ...(typeof chat === 'string' && chat && { chat }),
          };
          await fs.mkdir(path.dirname(chatLogPath), { recursive: true });
          await fs.appendFile(chatLogPath, JSON.stringify(line) + '\n', 'utf8');
          send(200, { ok: true });
        } catch (err) {
          send(400, { error: String(err.message || err) });
        }
      });

      server.middlewares.use('/__live/chat-archive', async (req, res) => {
        const send = sender(res);
        try {
          if (!guard(req, send)) return;
          if (req.method !== 'PUT') return send(405, { error: 'method not allowed' });
          const id = decodeURIComponent(req.url.replace(/^\/+|[?#].*$/g, ''));
          if (!/^[\w.-]{1,100}$/.test(id) || id.startsWith('.')) return send(400, { error: 'bad chat id' });
          const record = JSON.parse(await readBody(req));
          const dir = path.join(path.dirname(chatLogPath), 'chats');
          await fs.mkdir(dir, { recursive: true });
          const file = path.join(dir, `${id}.json`);
          await fs.writeFile(`${file}.tmp`, JSON.stringify(record), 'utf8');
          await fs.rename(`${file}.tmp`, file);
          send(200, { ok: true });
        } catch (err) {
          send(400, { error: String(err.message || err) });
        }
      });

      // Read-only view of the open page's IndexedDB, relayed over the HMR socket (src/db-bridge.js).
      const pending = new Map(); // id -> called with (reply, client)
      let nextId = 0;
      server.ws.on('live:db-reply', (data, client) => pending.get(data?.id)?.(data, client));
      // Tabs are numbered as they first answer; a reload makes a new one.
      const tabIds = new WeakMap(); // client -> 't1', …
      let nextTab = 0;
      const tabId = (client) => tabIds.get(client) ?? (tabIds.set(client, `t${++nextTab}`), tabIds.get(client));

      /** Asks one tab (its client), or all of them when there is none: the first to answer wins. */
      const ask = (q, client, ms = 5000) =>
        new Promise((resolve) => {
          const id = ++nextId;
          const done = (r) => (clearTimeout(timer), pending.delete(id), resolve(r));
          const timer = setTimeout(() => done({ ok: false, status: 504, error: client ? 'that tab did not answer' : 'no page answered (is a tab open on the dev server?)' }), ms);
          pending.set(id, (r, from) => done({ ...r, tab: tabId(from) }));
          (client ?? server.ws).send('live:db', { id, ...q });
        });

      /** The open tabs: [{ tab, browser, title, doc, visible, focused, frame, client }]. Waits `ms` for those that don't answer. */
      const listTabs = async (ms = 1500) => {
        const all = await Promise.all([...server.ws.clients].map(async (client) => ({ client, r: await ask({ op: 'tab' }, client, ms) })));
        return all.filter(({ r }) => r.ok).map(({ client, r }) => ({ tab: r.tab, ...r.result, client })).sort((x, y) => x.tab.slice(1) - y.tab.slice(1));
      };
      const shown = ({ client, ...t }) => t;

      /** Asks the tab that `want` names: its id, or a browser or session document only one tab has. Without `want`, any. */
      const askPage = async (q, want) => {
        if (want == null) return ask(q);
        const tabs = await listTabs();
        const w = want.toLowerCase();
        const byId = tabs.filter((t) => t.tab === w);
        const found = byId.length ? byId : tabs.filter((t) => t.browser.toLowerCase() === w || (t.doc && (t.doc === want || t.doc === `automerge:${want}`)));
        if (found.length === 1) return ask(q, found[0].client);
        return { ok: false, status: found.length ? 409 : 404, error: found.length ? `several tabs match "${want}": choose one by its id` : `no tab matches "${want}"`, tabs: (found.length ? found : tabs).map(shown) };
      };
      const relay = async (res, send, q, want) => {
        const r = await askPage(q, want);
        if (r.page) res.setHeader('x-redaw-page', r.page);
        if (r.tab) res.setHeader('x-redaw-tab', r.tab);
        if (!r.ok) return send(r.status || 400, { error: r.error, ...(r.tabs && { tabs: r.tabs }) });
        send(200, r.result);
      };

      server.middlewares.use('/__live/tabs', async (req, res) => {
        const send = sender(res);
        try {
          if (!guard(req, send)) return;
          if (req.method !== 'GET') return send(405, { error: 'method not allowed' });
          send(200, (await listTabs()).map(shown));
        } catch (err) {
          send(400, { error: String(err.message || err) });
        }
      });

      server.middlewares.use('/__live/db', async (req, res) => {
        const send = sender(res);
        try {
          if (!guard(req, send)) return;
          if (req.method !== 'GET') return send(405, { error: 'method not allowed' });
          const url = new URL(req.url || '/', 'http://x');
          const [db, store, ...rest] = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
          const full = url.searchParams.has('full');
          let q;
          if (!db) q = { op: 'dbs' };
          else if (!store) return send(400, { error: 'expected /__live/db/<db>/<store>[/<key>]' });
          else if (rest.length || url.searchParams.has('jkey')) {
            const key = url.searchParams.has('jkey') ? JSON.parse(url.searchParams.get('jkey')) : rest.join('/');
            q = { op: 'get', db, store, key, full };
          } else q = { op: url.searchParams.has('values') ? 'all' : 'keys', db, store, full };
          await relay(res, send, q, url.searchParams.get('tab'));
        } catch (err) {
          send(400, { error: String(err.message || err) });
        }
      });

      // Read-only view of the open page's localStorage (auto-merge jobs, chat settings, …), same relay.
      server.middlewares.use('/__live/ls', async (req, res) => {
        const send = sender(res);
        try {
          if (!guard(req, send)) return;
          if (req.method !== 'GET') return send(405, { error: 'method not allowed' });
          const url = new URL(req.url || '/', 'http://x');
          const key = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
          await relay(res, send, key ? { op: 'ls', key } : { op: 'ls' }, url.searchParams.get('tab'));
        } catch (err) {
          send(400, { error: String(err.message || err) });
        }
      });

      server.middlewares.use('/__live/files', async (req, res) => {
        const send = sender(res);
        try {
          if (!guard(req, send)) return;

          const rel = (req.url || '/').split('?')[0].replace(/^\//, '');
          if (req.method === 'GET' && !rel) return send(200, { files: await listFiles() });
          const abs = await safePath(rel);
          if (req.method === 'PUT') {
            const body = await readBody(req);
            await fs.mkdir(path.dirname(abs), { recursive: true });
            await fs.writeFile(abs, body, 'utf8');
            const stat = await fs.stat(abs);
            return send(200, { mtime: Math.floor(stat.mtimeMs) });
          }
          if (req.method === 'DELETE') {
            await fs.rm(abs, { force: true });
            return send(200, { ok: true });
          }
          send(405, { error: 'method not allowed' });
        } catch (err) {
          send(400, { error: String(err.message || err) });
        }
      });

      // Push disk edits (e.g. from your editor) to the page.
      server.watcher.add(root);
      const read = async (abs) => {
        try {
          const [source, stat] = await Promise.all([fs.readFile(abs, 'utf8'), fs.stat(abs)]);
          return { path: toRel(abs), mtime: Math.floor(stat.mtimeMs), source };
        } catch {
          return fs.access(abs).then(() => null, () => ({ path: toRel(abs), mtime: Date.now(), source: null }));
        }
      };
      // Collect writes until QUIET_MS pass without one (at most MAX_WAIT_MS), then read the files
      // and send them as one batch: a checkout or merge lands at once, so files that need each
      // other's new versions are applied together (vfs.external), and successive writes to one file
      // coalesce. A single editor save goes out after QUIET_MS.
      const QUIET_MS = 150, MAX_WAIT_MS = 2000;
      const dirty = new Set();
      let timer = null, first = 0;
      const flush = async () => {
        timer = null;
        const list = [...dirty];
        dirty.clear();
        const batch = (await Promise.all(list.map(read))).filter(Boolean);
        if (batch.length) server.ws.send({ type: 'custom', event: 'live:changes', data: batch });
      };
      const schedule = (abs) => {
        if (!abs.startsWith(root + path.sep) || !TEXT_EXT.test(abs)) return;
        if (!dirty.size) first = Date.now();
        dirty.add(abs);
        clearTimeout(timer);
        timer = setTimeout(flush, Math.max(0, Math.min(QUIET_MS, first + MAX_WAIT_MS - Date.now())));
      };
      server.watcher.on('add', schedule);
      server.watcher.on('change', schedule);
      server.watcher.on('unlink', schedule);
    },
    // Never let Vite's own HMR react to live/ files; the page owns them.
    handleHotUpdate(ctx) {
      if (ctx.file.startsWith(root + path.sep)) return [];
    },
  };
}
