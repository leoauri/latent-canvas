// Virtual file system over the live modules.
//
//   base        the instrument's code, the same in every session. Stored in IndexedDB; mirrored
//               to live/ on disk when served by the Vite dev server ("most recent mtime wins" on
//               boot). In a build, the bundled files replace the local copies on boot.
//               Changed by disk edits (your editor, an agent outside the browser, git).
//   layer       the open session's own code: every file committed while that session is open, as
//               { source, base } over the base (redaw-layers store, one record per session, with
//               its history). Opening another session swaps its layer in; a new or joined session
//               starts with an empty one. Layers never reach disk; peers get them only as
//               published changes. Without a layer (useLayer(null), or a first boot before the
//               first session opens) nothing can be committed: the page never writes the base.
//   committed   what runs: the base with the open session's layer on top. A disk edit to a file
//               the layer changed is three-way merged under it; on conflict the session's version
//               keeps running (and is reported). Disk edits arrive in batches (a checkout or
//               merge at once) and are applied in one transaction. Base files whose new version
//               failed to load (pendingBase(): e.g. they need a new export of a conflicted file)
//               keep their old version running and are tried again with every later disk edit,
//               and staged with a base merge.
//   overlays    named edit buffers over the committed base, one level deep (no nesting). Each
//               file in an overlay remembers the committed source it was edited from (`base`).
//               Reads through an overlay see its edits; nothing runs until it is applied
//               (promoted) or tried. The 'default' overlay is the old single pending buffer: the
//               legacy methods (read/write/remove/list/status/discard/apply) act on it.
//               Overlays persist in IndexedDB. A change from another peer arrives as an overlay
//               too (createOverlay with files + their bases or base hashes).
//   modules     which modules were added to the open session (saved with its layer) and what each brought:
//               { id, name, version, files: { path: { before, after } }, … }, so its code can be told from the
//               rest (ownedLines). Added code is ordinary session code otherwise. An overlay carries the
//               records of modules staged in it (mergeInto) until it is committed.
//   history     committed transactions with before/after sources, for revert().
//
// Promotion (apply/promote) is a per-file three-way merge of the overlay onto the current
// committed files (base = what the overlay started from), then a transaction: stage the new
// module instances, swap them in, observe the page for errors from *any* module for a short
// window (plus an optional check script), then either commit (persist + write to disk) or roll
// the swap back and keep the overlay. Overlapping edits are returned as structured conflicts.
//
// A trial runs an overlay's (merged) sources live without committing; only one at a time. It
// ends with keep (commit what is running) or discard (swap the committed instances back).
// onTrial(fn) listeners hear { phase: 'start'|'keep'|'discard', overlayId }.
import { createStore, get, set, del, entries, clear } from './kv.js';
import { collectErrors, record, reportError, errorText } from './errors.js';
import { normalizePath } from './loader.js';
import { merge3, hashSource, hasConflictMarkers, lineDiff } from './merge.js';
import { ownedLines, pattern, replaceIn } from './ownership.js';

const fileStore = createStore('redaw-files', 'files');
const metaStore = createStore('redaw-meta', 'meta');
const layerStore = createStore('redaw-layers', 'layers');
const HISTORY_LIMIT = 50;
const DEFAULT = 'default';
const AsyncFunction = (async () => {}).constructor;

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let idCounter = 0;
const newId = (prefix = '') => prefix + Date.now().toString(36) + (idCounter++ % 1296).toString(36).padStart(2, '0');

const diskApi = {
  async list() {
    const res = await fetch('/__live/files', { headers: { 'x-redaw': '1' } });
    if (!res.ok) throw new Error(`disk list failed: ${res.status}`);
    return (await res.json()).files;
  },
  async write(path, source) {
    const res = await fetch(`/__live/files/${encodeURI(path)}`, {
      method: 'PUT',
      headers: { 'x-redaw': '1', 'content-type': 'text/plain' },
      body: source,
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`disk write ${path} failed: ${body.error || res.status}`);
    return body.mtime;
  },
  async remove(path) {
    const res = await fetch(`/__live/files/${encodeURI(path)}`, { method: 'DELETE', headers: { 'x-redaw': '1' } });
    if (!res.ok) throw new Error(`disk delete ${path} failed: ${res.status}`);
  },
};

/** "edit live/x.js", "add live/a.js, live/b.js", "edit 5 files". */
function deriveLabel(files) {
  const verb = (f) => (f.before == null ? 'add' : f.after == null ? 'delete' : 'edit');
  if (!files.length) return 'no change';
  const verbs = new Set(files.map(verb));
  const v = verbs.size === 1 ? [...verbs][0] : 'edit';
  return files.length <= 3 ? `${v} ${files.map((f) => 'live/' + f.path).join(', ')}` : `${v} ${files.length} files`;
}

/** History entries are { id, label, intent?, origin, overlayId?, files, at }; `changes`/`time` are legacy aliases. */
function historyEntry(e) {
  const entry = {
    id: e.id,
    label: e.label,
    origin: e.origin || (/^disk: /.test(e.label || '') ? 'editor' : 'agent'),
    files: e.files || e.changes || [],
    at: e.at ?? e.time ?? Date.now(),
  };
  if (e.intent) entry.intent = e.intent;
  if (e.overlayId) entry.overlayId = e.overlayId;
  if (e.revertOf) entry.revertOf = e.revertOf;
  if (e.modules) entry.modules = e.modules.filter(([id]) => id); // [[module id, its record before this (null: none)]]; ids: see _loadLayer
  entry.label ||= deriveLabel(entry.files);
  Object.defineProperty(entry, 'changes', { get: () => entry.files, enumerable: false });
  Object.defineProperty(entry, 'time', { get: () => entry.at, enumerable: false });
  return entry;
}

const sameChanges = (a, b) => a.size === b.size && [...a].every(([p, s]) => b.has(p) && b.get(p) === s);

export class VFS {
  constructor({ loader, disk, bundle, runCheck, fixed = null }) {
    this.loader = loader;
    this.disk = disk; // true when the Vite dev server is there to persist to
    this.bundle = bundle; // files inlined at build time (or null in dev)
    this.fixed = fixed; // an exported session's { base, files, modules } (exportLayer): runs instead of what is stored or bundled
    this.runCheck = runCheck; // (code) => Promise, evaluates a check script in page context
    this.base = new Map(); // path -> { source, mtime, diskMtime }
    this.layerId = null; // the open session's layer (null: none yet, nothing can be committed)
    this.layer = new Map(); // path -> { source: string|null, base: string|null } (base: the base source it was made from)
    this.modules = new Map(); // id -> record: the modules added to the open session
    this.committed = new Map(); // path -> { source }: the base with the layer on top
    // id -> { id, label, origin, peer?, intent?, createdAt, updatedAt,
    //         files: Map path -> { source: string|null, base: string|null|undefined, baseHash?, conflicted? } }
    // base null = the file did not exist; undefined = unknown (a foreign change whose base hash
    // matches nothing we have).
    this.overlayMap = new Map();
    this._ensureOverlay(DEFAULT, { label: 'default', origin: 'agent' });
    this.history = [];
    this.listeners = new Set();
    this.trialListeners = new Set();
    this.trialState = null; // { overlayId, stage, changes, snapshot, startedAt }
    this.queue = Promise.resolve();
    this._ownWrites = new Map(); // path -> recent [{ source, mtime }] this page wrote to disk
    this.pendingError = null; // why the base's pending files (pendingBase()) failed to load, last time
    this.setAside = new Set(); // the session's conflicting files whose base version runs for now (_setAsideStale)
    this.version = 0;
    this.hash = hashSource;
    this.merge3 = merge3;
    this.lineDiff = lineDiff;
    this.ownedLines = ownedLines;
    this.pattern = pattern;
    this.replaceIn = replaceIn;
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  _changed() {
    this.version++;
    for (const fn of this.listeners) fn(this);
  }
  _serial(fn) {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  // ---- boot / sync -------------------------------------------------------------------

  async init() {
    if (this.fixed) {
      const { base, files, modules } = this.fixed;
      this.base = new Map(Object.entries(base).map(([path, source]) => [path, { source, mtime: 0, diskMtime: null }]));
      await this.putLayer('view', { files, modules });
      await this._loadLayer('view');
      this.committed = this._compose();
      this._ensureOverlay(DEFAULT, { label: 'default', origin: 'agent' });
      return this._changed();
    }
    const local = new Map(await entries(fileStore).catch(() => []));
    let remote = null;
    let listFailed = false;
    if (this.disk) {
      // Retry a transient failure: a checkout or an editor burst can make a file vanish mid-scan
      // (the server skips it, but a fresh read can still race the next readdir).
      for (let attempt = 0; attempt < 3; attempt++) {
        try { remote = await this.disk_list(); break; } catch (err) {
          if (attempt < 2) { await sleep(150 * (attempt + 1)); continue; }
          record('warn', [`live: dev server file API unavailable, using local copies (${err.message})`], 'vfs');
          this.disk = false;
          listFailed = true;
        }
      }
    }
    // A failed list is not an empty disk: in dev (no bundle) keep the existing base and IndexedDB
    // copies intact instead of running the destructive merge against [], which would drop every
    // previously-synced file. Build the base from local copies alone (see wasSynced below).
    if (!remote && !listFailed) remote = this.bundle || [];
    // A build's bundle is the base, whatever the mtimes say: the page never writes the base, so
    // local copies can only be older bundles (and builds may stamp every file with the same mtime).
    const fromBundle = !listFailed && remote === this.bundle && remote.length > 0;
    const remoteMap = listFailed ? new Map() : new Map(remote.map((f) => [f.path, f]));
    const pushes = [];
    const deletes = [];

    for (const path of new Set([...remoteMap.keys(), ...local.keys()])) {
      const r = remoteMap.get(path);
      const l = local.get(path);
      const take = (src, mtime, diskMtime) => this.base.set(path, { source: src, mtime, diskMtime });
      if (fromBundle) {
        if (r) take(r.source, r.mtime, r.mtime);
      } else if (r && !l) take(r.source, r.mtime, r.mtime);
      else if (r && l) {
        if (l.deleted) {
          if (l.mtime > r.mtime) deletes.push(path);
          else take(r.source, r.mtime, r.mtime);
        } else if (l.source === r.source) take(r.source, Math.max(l.mtime, r.mtime), r.mtime);
        else if (r.mtime > l.mtime) take(r.source, r.mtime, r.mtime);
        else {
          take(l.source, l.mtime, r.mtime);
          pushes.push(path);
        }
      } else if (l && !l.deleted) {
        const wasSynced = l.diskMtime != null && l.mtime <= l.diskMtime;
        if (!wasSynced || listFailed) {
          take(l.source, l.mtime, listFailed ? (l.diskMtime ?? null) : null);
          if (!listFailed) pushes.push(path);
        }
      }
    }

    // Rewrite IndexedDB to match, then push local-newer state to disk.
    // On a failed list, skip the destructive cleanup: local entries the (absent) remote didn't
    // list are kept in IndexedDB and the base. A later reload or live:changes repopulates them.
    if (!listFailed) for (const path of local.keys()) if (!this.base.has(path)) await del(path, fileStore).catch(() => {});
    for (const [path, f] of this.base) await set(path, f, fileStore).catch(() => {});
    if (this.disk) {
      for (const path of pushes) await this._persistDisk(path).catch((e) => record('warn', [e.message], 'vfs'));
      for (const path of deletes) await diskApi.remove(path).catch((e) => record('warn', [e.message], 'vfs'));
    }
    await this._loadLayer((await get('layer', metaStore).catch(() => null)) ?? null);
    this.committed = this._compose();
    await this._saveLayer();
    for (const o of (await get('overlays', metaStore).catch(() => null)) || []) {
      if (!o?.id || !(o.files instanceof Map)) continue;
      this.overlayMap.set(o.id, { ...o, files: o.files });
    }
    this._ensureOverlay(DEFAULT, { label: 'default', origin: 'agent' });
    this._changed();
  }

  /**
   * Forget this page's committed copies of the live files (the redaw-files store) and reload, so
   * the next boot takes every file from the server (the dev server's live/ folder, or the build's
   * bundle). Queued behind any running transaction so no commit lands after the wipe. Overlays and
   * history are kept.
   */
  resetLocal() {
    return this._serial(async () => {
      await clear(fileStore);
      location.reload();
      await new Promise(() => {}); // hold the queue until the page goes away
    });
  }

  disk_list() {
    return diskApi.list();
  }

  // ---- session layers ----------------------------------------------------------------

  /** The base's source of a file (null: absent). */
  readBase(path) {
    return this.base.get(normalizePath(path))?.source ?? null;
  }

  /** The open layer's files: [{ path, kind: 'added'|'modified'|'deleted', stale }] (stale: made from an older base). */
  layerStatus() {
    return [...this.layer].map(([path, e]) => ({
      path,
      kind: e.source == null ? 'deleted' : e.base == null ? 'added' : 'modified',
      stale: e.base !== this.readBase(path),
    }));
  }

  /**
   * Files where the base changed under the session's own version and the two conflict (the
   * session's version runs): [{ path, base (what the session's version was made from), baseNow, session }].
   */
  layerConflicts() {
    return [...this.layer]
      .filter(([path, e]) => e.base !== this.readBase(path))
      .map(([path, e]) => ({ path, base: e.base, baseNow: this.readBase(path), session: e.source }));
  }

  /**
   * Base files whose current version doesn't run: they (or the session's clean merge onto them)
   * failed to load when they arrived from disk, e.g. because they need a new export of a file that
   * conflicts with the session's version. The old version keeps running. Conflicting files are not
   * listed (layerConflicts), unless set aside (their base version should run).
   * -> [{ path, source (what should run), running }]
   */
  pendingBase() {
    const out = [];
    for (const path of new Set([...this.base.keys(), ...this.committed.keys(), ...this.layer.keys()])) {
      const e = this.layer.get(path);
      const baseSrc = this.readBase(path);
      const conflict = e && e.base !== baseSrc;
      if (conflict && !this.setAside.has(path)) continue;
      const want = e && !conflict ? e.source : baseSrc;
      const running = this.committed.get(path)?.source ?? null;
      if (running !== want) out.push({ path, source: want, running });
    }
    return out;
  }

  /** Resolve a conflict by taking the base's version (the session's own version of the file is dropped). */
  layerUseBase(path) {
    path = normalizePath(path);
    return this._serial(async () => {
      if (this.trialState) return this._busy();
      if (!this.layer.has(path)) return { ok: true, changed: [] };
      this.layer.delete(path);
      this.setAside.delete(path);
      // With the base's pending files: some may have waited for this one.
      const changes = new Map(this.pendingBase().map((p) => [p.path, p.source]));
      const r = await this._transact(changes, { origin: 'base-merge', label: `use the base's ${path}`, observeMs: 300 });
      if (r.phase === 'committed') this.pendingError = null;
      return r;
    });
  }

  /** Resolve a conflict by keeping the session's version as it is (it now counts as made from the current base). */
  layerKeep(path) {
    path = normalizePath(path);
    return this._serial(async () => {
      const e = this.layer.get(path);
      if (!e) return { ok: true };
      this.layer.set(path, { source: e.source, base: this.readBase(path) });
      if (e.source === this.readBase(path)) this.layer.delete(path);
      // Set aside (the base's version runs): bring the session's back, or leave it set aside if it fails.
      if ((this.committed.get(path)?.source ?? null) !== (e.source ?? null)) {
        if (this.trialState) return this.layer.set(path, e), this._busy();
        const r = await this._transact(new Map([[path, e.source]]), { origin: 'base-merge', label: `keep this session's ${path}`, observeMs: 300 });
        if (r.phase !== 'committed') {
          this.layer.set(path, e);
          await this._saveLayer();
          this._changed();
          return r;
        }
        this.setAside.delete(path);
        return r;
      }
      this.setAside.delete(path);
      await this._saveLayer();
      this._changed();
      return { ok: true };
    });
  }

  /**
   * Stage the conflicting files in overlay `id` for an agent to merge: each holds the merge of the
   * new base into the session's version, with conflict markers (<<<<<<< session / ||||||| base /
   * ======= / >>>>>>> new base). The base's pending files (pendingBase) are staged too, as they
   * should run, so the whole new base lands at once. Applying that overlay resolves the conflicts.
   * -> { overlayId, conflicts, pending } (paths)
   */
  stageLayerMerge(id = 'base-merge') {
    if (this.overlayMap.has(id)) this.overlayMap.delete(id);
    const conflicts = this.layerConflicts();
    const pending = this.pendingBase().filter((p) => !conflicts.some((c) => c.path === p.path));
    // The new base, made from the base the session's version started from, merged onto what runs (the session's version).
    const files = [
      ...conflicts.map((c) => ({ path: c.path, source: c.baseNow, base: c.base })),
      ...pending.map((p) => ({ path: p.path, source: p.source, base: p.running })),
    ];
    this.createOverlay({ id, label: 'merge the base into this session', origin: 'base-merge', files });
    const ov = this._ov(id);
    for (const c of conflicts) {
      const r = this._mergeFile(c.path, ov.files.get(c.path), 'new base', c.session, 'session');
      // Made from what runs: the session's version, or the base's while the session's is set aside.
      const running = this._committedOrNull(c.path);
      if (r.conflict) ov.files.set(c.path, { source: r.conflict.merged, base: running, conflicted: hasConflictMarkers(r.conflict.merged) || undefined });
      else ov.files.set(c.path, { source: r.same ? c.session : r.change, base: running });
    }
    for (const f of ov.files.values()) if (f.conflicted === undefined) delete f.conflicted;
    this._touch(ov);
    return { overlayId: id, conflicts: conflicts.map((c) => c.path), pending: pending.map((p) => p.path) };
  }

  /** How the open session's version of a file differs from the base: a line diff (base -> session), '' if it doesn't. */
  layerDiff(path) {
    path = normalizePath(path);
    if (!this.layer.has(path)) return '';
    return lineDiff(this.readBase(path) ?? '', this.readCommitted(path) ?? '');
  }

  /** Another session's layer as stored (the open one as it is now): { files: [{ path, kind }], history } or null. */
  async readLayer(id) {
    if (!id) return null;
    const rec = id === this.layerId ? { files: this.layer, history: this.history } : await get(id, layerStore).catch(() => null);
    if (!rec) return null;
    return {
      files: [...(rec.files ?? new Map())].map(([path, e]) => ({ path, kind: e.source == null ? 'deleted' : e.base == null ? 'added' : 'modified' })),
      history: (rec.history ?? []).map(historyEntry),
    };
  }

  /**
   * The open session's code to take elsewhere (net/transfer.js): { base: { path: source }, files: { path: { source, base } },
   * modules: [record] }. Without its history.
   */
  exportLayer() {
    return {
      base: Object.fromEntries([...this.base].map(([path, f]) => [path, f.source])),
      files: Object.fromEntries([...this.layer].map(([path, e]) => [path, { source: e.source, base: e.base }])),
      modules: [...this.modules.values()].map((m) => ({ ...m })),
    };
  }

  /** Store a layer for a session that has none yet; useLayer(id) then merges it onto the base and runs it. */
  async putLayer(id, { files, modules = [] }) {
    if (!id || id === this.layerId || (await get(id, layerStore))) throw new Error('putLayer: only for a new session');
    const rec = {
      files: new Map(Object.entries(files).map(([path, e]) => [normalizePath(path), { source: e.source, base: e.base }])),
      modules: new Map(modules.map((m) => [m.id, m])),
      history: [],
      at: Date.now(),
    };
    await set(id, rec, layerStore);
  }

  /** When a stored session layer was last saved (ms), or null. */
  async layerSavedAtOf(id) {
    if (id === this.layerId) return this.layerSavedAt ?? null;
    return (await get(id, layerStore).catch(() => null))?.at ?? null;
  }

  /** Delete a stored session layer (not the open one): its code and history are gone. */
  async deleteLayer(id) {
    if (!id || id === this.layerId) throw new Error('deleteLayer: not for the open session');
    await del(id, layerStore);
  }

  /** Load a layer record (files + history) without swapping modules. */
  async _loadLayer(id) {
    this.layerId = id;
    const rec = id ? await get(id, layerStore).catch(() => null) : null;
    this.layer = rec?.files instanceof Map ? rec.files : new Map();
    // replace_in_code used to save a record without an id when it was used without a module: left out.
    this.modules = new Map(rec?.modules instanceof Map ? [...rec.modules].filter(([id]) => id) : []);
    this.layerSavedAt = rec?.at ?? null; // when this layer was last saved (null: new)
    const hist = id ? rec?.history : await get('history', metaStore).catch(() => null);
    this.history = (hist || []).map(historyEntry);
  }

  _saveLayer() {
    if (!this.layerId) return Promise.resolve();
    const rec = { files: new Map(this.layer), modules: new Map(this.modules), history: this.history.map((e) => ({ ...e })), at: Date.now() };
    return set(this.layerId, rec, layerStore).catch((e) => record('warn', [`live: saving the session layer failed: ${e.message}`], 'vfs'));
  }

  /**
   * What runs for one path: the base, or the layer's version of it. A layer file made from an
   * older base is three-way merged onto the current one (and the layer updated); on conflict the
   * layer's version stays as is. -> { source, conflict? }
   */
  _composeFile(path) {
    const baseSrc = this.base.get(path)?.source ?? null;
    const e = this.layer.get(path);
    if (!e) return { source: baseSrc };
    if (e.base === baseSrc) return { source: e.source };
    const r = this._mergeFile(path, e, 'session', baseSrc, 'base');
    if (r.conflict) return { source: this.setAside.has(path) ? baseSrc : e.source, conflict: true };
    const merged = r.same ? baseSrc : r.change;
    if (merged === baseSrc) this.layer.delete(path);
    else this.layer.set(path, { source: merged, base: baseSrc });
    return { source: merged };
  }

  /** The base with the layer on top (merging stale layer files; conflicts are reported). */
  _compose() {
    const out = new Map();
    const conflicts = [];
    for (const path of new Set([...this.base.keys(), ...this.layer.keys()])) {
      const r = this._composeFile(path);
      if (r.conflict) conflicts.push(path);
      if (r.source != null) out.set(path, { source: r.source });
    }
    if (conflicts.length)
      record('warn', [`live: the base changed under this session's own version of ${conflicts.join(', ')} and they conflict; the session's version runs. Resolve it in the Changes window.`], 'vfs');
    return out;
  }

  /**
   * Open a session's layer (null: none, nothing can be committed): swap the running modules to the
   * base with that layer on top. Ends a running trial. Overlays stay (they merge onto the new code).
   */
  useLayer(id = null) {
    return this._serial(async () => {
      id = id || null;
      if (id === this.layerId) return { ok: true, changed: [] };
      if (this.trialState) await this._discardTrial();
      await this._saveLayer();
      await this._loadLayer(id);
      await set('layer', id, metaStore).catch(() => {});
      this.setAside.clear();
      let next = this._compose();
      await this._saveLayer();
      const swapTo = async (next) => {
        const changes = new Map();
        for (const path of new Set([...this.committed.keys(), ...next.keys()])) {
          const a = this.committed.get(path)?.source ?? null;
          const b = next.get(path)?.source ?? null;
          if (a !== b) changes.set(path, b);
        }
        if (!changes.size) return { ok: true, changed: [] };
        const s = await this._swapIn(changes, { observeMs: 0, rollbackOnError: false });
        if (!s.ok) return s;
        this.loader.finalize(s.stage);
        return { ok: true, changed: s.changed, rebuilt: s.stage.rebuilt };
      };
      let result = await swapTo(next);
      // The session's files made from an older base may not load with the new one: set them aside.
      const stale = !result.ok && this._setAsideStale();
      if (stale) {
        const retry = await swapTo((next = this._compose()));
        if (retry.ok) (result = retry), this._noteSetAside(stale);
        else {
          this.setAside.clear();
          next = this._compose();
        }
      }
      if (!result.ok) record('error', [`live: the code of this session failed to load:\n${formatErrors(result.errors)}`], 'vfs');
      this.committed = next;
      this._changed();
      return result;
    });
  }

  /**
   * Set aside the open session's files that conflict with the base (made from an older one): the
   * base's version of them runs instead, until the conflict is resolved or another session opens.
   * Their layer entries stay as they are. Returns the newly set-aside paths, or null.
   */
  _setAsideStale() {
    const stale = this.layerConflicts().map((c) => c.path).filter((p) => !this.setAside.has(p));
    if (!stale.length) return null;
    for (const p of stale) this.setAside.add(p);
    return stale;
  }

  _noteSetAside(stale) {
    record('warn', [`live: this session's own ${stale.join(', ')}, made from an older base, kept the new base from loading. Set aside: the base's version runs for now, and the session's stays in its layer. Merge them in the Changes window.`], 'vfs');
  }

  /**
   * Load every module reachable from the entry. Returns the stage result. If it fails while the
   * session has files made from an older base, it tries again with those set aside (_setAsideStale).
   */
  async boot() {
    return this._serial(async () => {
      if (this.trialState) await this._discardTrial();
      let stage = await this.loader.stage(this.committedSources(), []);
      if (!stage.ok) {
        const stale = this._setAsideStale();
        if (stale) {
          this.committed = this._compose();
          const retry = await this.loader.stage(this.committedSources(), []);
          if (retry.ok) (stage = retry), this._noteSetAside(stale);
          else {
            for (const p of stale) this.setAside.delete(p);
            this.committed = this._compose();
          }
          this._changed();
        }
      }
      if (stage.ok) {
        this.loader.activate(stage);
        this.loader.finalize(stage);
      }
      return stage;
    });
  }

  committedSources() {
    return new Map([...this.committed].map(([p, f]) => [p, f.source]));
  }

  readCommitted(path) {
    return this.committed.get(normalizePath(path))?.source;
  }

  // ---- legacy single-buffer API: the default overlay -----------------------------------

  /** The default overlay's file map (was: the pending buffer). */
  get pending() {
    return this._ov(DEFAULT).files;
  }
  read(path) {
    return this._read(DEFAULT, path);
  }
  /** All paths seen through the default overlay (committed + its edits, minus its deletes). */
  list() {
    return this._list(DEFAULT);
  }
  write(path, source) {
    this._write(DEFAULT, path, source);
  }
  remove(path) {
    this._remove(DEFAULT, path);
  }
  discard(paths) {
    return this._discard(DEFAULT, paths);
  }
  status() {
    return this._status(DEFAULT);
  }
  /**
   * Apply the default overlay as one transaction (see promote). Overlapping edits are not
   * applied; the conflicting files get conflict markers written into the buffer (rebased onto
   * the committed file) so the agent can edit them out and apply again.
   * opts: observeMs (default 800), check, includeConsole (default true), label, intent, origin.
   */
  apply(opts = {}) {
    return this.promote(DEFAULT, { markConflicts: true, ...opts });
  }

  // ---- overlays ------------------------------------------------------------------------

  /**
   * A handle on an overlay (default: the 'default' one), or null if there is none with that id.
   * With { create: true } (plus optional label/origin/peer) a missing overlay is created.
   */
  overlay(id = DEFAULT, { create = false, ...meta } = {}) {
    if (!this.overlayMap.has(id)) {
      if (!create) return null;
      this.createOverlay({ id, ...meta });
    }
    return new Overlay(this, id);
  }

  /** Summaries of every overlay. */
  overlays() {
    return [...this.overlayMap.values()].map((o) => this._summary(o));
  }

  /**
   * Create an overlay. files (optional, e.g. a change published by a peer): an array of
   * { path, source (null = delete), base?, baseHash? } or an object path -> source | { source, base?, baseHash? }.
   * base (string, or null = the file did not exist) is what the change was made from; with only a
   * baseHash (see vfs.hash) the base is looked up among the committed files and the history; with
   * neither, the current committed file is the base.
   */
  createOverlay({ id, label, origin = 'agent', peer, intent, files, modules } = {}) {
    id = id ?? newId('ov-');
    if (this.overlayMap.has(id)) throw new Error(`overlay ${id} already exists`);
    const ov = this._ensureOverlay(id, { label: label ?? id, origin, peer, intent });
    if (modules?.length) ov.modules = { add: modules, remove: [] };
    const list = Array.isArray(files)
      ? files
      : Object.entries(files || {}).map(([path, f]) => (typeof f === 'string' || f === null ? { path, source: f } : { path, ...f }));
    for (const f of list) {
      const path = normalizePath(f.path);
      if (!path) throw new Error('empty path');
      const entry = { source: f.source == null ? null : String(f.source) };
      if (f.base !== undefined) entry.base = f.base;
      else if (f.baseHash !== undefined) {
        entry.base = this._findByHash(path, f.baseHash);
        if (entry.base === undefined) entry.baseHash = f.baseHash;
      } else entry.base = this._committedOrNull(path);
      ov.files.set(path, entry);
    }
    this._touch(ov);
    return new Overlay(this, id);
  }

  /**
   * Merge file versions made from the base (an added or removed module's) into overlay `id`, on top of
   * what it holds: files [{ path, source (null: delete), base }]. Overlaps get conflict markers in the
   * overlay, to be edited out before it applies. `force`d files are written or deleted as given.
   * modules: { add: [record], remove: [id] }, recorded when the overlay is committed.
   * -> { changed: [paths], conflicts: [{ path, kind, marked }] } (marked: it has markers; otherwise nothing was written)
   */
  mergeInto(id, files, { label = 'module', modules } = {}) {
    const ov = this._ov(id);
    const changed = [], conflicts = [];
    for (const { path: p, source, base, force } of files) {
      const path = normalizePath(p);
      const ours = this._read(id, path) ?? null;
      const r = force ? (source === ours ? { same: true } : { change: source }) : this._mergeFile(path, { source, base }, label, ours, 'session');
      if (r.same) continue;
      if (r.conflict) {
        const marked = hasConflictMarkers(r.conflict.merged);
        conflicts.push({ path, kind: r.conflict.kind, marked });
        if (!marked) continue;
        this._write(id, path, r.conflict.merged);
        ov.files.get(path).conflicted = true;
      } else if (r.change == null) this._remove(id, path);
      else this._write(id, path, r.change);
      changed.push(path);
    }
    const now = ov.modules ?? { add: [], remove: [] };
    const add = modules?.add ?? [], remove = modules?.remove ?? [];
    ov.modules = {
      add: [...now.add.filter((m) => !remove.includes(m.id) && !add.some((x) => x.id === m.id)), ...add],
      remove: [...now.remove.filter((x) => !add.some((m) => m.id === x)), ...remove.filter((x) => this.modules.has(x))],
    };
    this._touch(ov);
    return { changed, conflicts };
  }

  /** The modules as seen through overlay `id` (null: committed): Map id -> record. */
  modulesIn(id = null) {
    const out = new Map(this.modules);
    const staged = id && this.overlayMap.get(id)?.modules;
    for (const x of staged?.remove ?? []) out.delete(x);
    for (const m of staged?.add ?? []) out.set(m.id, m);
    return out;
  }

  /** Changes what the record of an added module says (not its code). */
  async updateModule(id, patch) {
    const m = this.modules.get(id);
    if (!m) return;
    this.modules.set(id, { ...m, ...patch });
    await this._saveLayer();
    this._changed();
  }

  /** Remove an overlay entirely (the default one is only emptied). Ends its trial, if any, by discarding. */
  deleteOverlay(id) {
    return this._serial(async () => {
      this._ov(id);
      if (this.trialState?.overlayId === id) await this._discardTrial();
      if (id === DEFAULT) (this._ov(DEFAULT).files.clear(), delete this._ov(DEFAULT).modules);
      else this.overlayMap.delete(id);
      this._touch();
      return true;
    });
  }

  /** The overlay running on trial: { overlayId, startedAt } or null. */
  get trial() {
    return this.trialState && { overlayId: this.trialState.overlayId, startedAt: this.trialState.startedAt };
  }

  /** fn({ phase: 'start'|'keep'|'discard', overlayId }); 'start' listeners may return a promise, awaited before the swap. */
  onTrial(fn) {
    this.trialListeners.add(fn);
    return () => this.trialListeners.delete(fn);
  }

  _ensureOverlay(id, meta) {
    let ov = this.overlayMap.get(id);
    if (!ov) {
      const now = Date.now();
      ov = { id, origin: 'agent', ...meta, createdAt: now, updatedAt: now, files: new Map() };
      for (const k of Object.keys(ov)) if (ov[k] === undefined) delete ov[k];
      this.overlayMap.set(id, ov);
    }
    return ov;
  }

  _ov(id) {
    const ov = this.overlayMap.get(id);
    if (!ov) throw new Error(`no such overlay: ${id}`);
    return ov;
  }

  _summary(o) {
    return {
      id: o.id,
      label: o.label,
      origin: o.origin,
      peer: o.peer,
      intent: o.intent,
      createdAt: o.createdAt,
      updatedAt: o.updatedAt,
      files: o.files.size,
      onTrial: this.trialState?.overlayId === o.id,
    };
  }

  _committedOrNull(path) {
    return this.committed.get(path)?.source ?? null;
  }

  _findByHash(path, hash) {
    if (hash == null) return null;
    const cur = this._committedOrNull(path);
    if (hashSource(cur) === hash) return cur;
    for (let i = this.history.length - 1; i >= 0; i--)
      for (const f of this.history[i].files)
        if (f.path === path) for (const s of [f.after, f.before]) if (s != null && hashSource(s) === hash) return s;
    return undefined;
  }

  /** Mark an overlay changed: persist the overlays (coalesced) and notify. */
  _touch(ov) {
    if (ov) ov.updatedAt = Date.now();
    if (!this._saving) {
      this._saving = Promise.resolve().then(() => {
        this._saving = null;
        const plain = [...this.overlayMap.values()].map((o) => ({ ...o, files: new Map(o.files) }));
        return set('overlays', plain, metaStore).catch((e) => record('warn', [`live: saving overlays failed: ${e.message}`], 'vfs'));
      });
    }
    this._changed();
  }

  _read(id, path) {
    path = normalizePath(path);
    const f = this._ov(id).files.get(path);
    if (f) return f.source ?? undefined;
    return this.committed.get(path)?.source;
  }

  _list(id) {
    const paths = new Set(this.committed.keys());
    for (const [p, c] of this._ov(id).files) c.source == null ? paths.delete(p) : paths.add(p);
    return [...paths].sort();
  }

  _write(id, path, source) {
    path = normalizePath(path);
    if (!path) throw new Error('empty path');
    const ov = this._ov(id);
    const prev = ov.files.get(path);
    const entry = prev ? { ...prev, source: String(source) } : { source: String(source), base: this._committedOrNull(path) };
    if (entry.conflicted && !hasConflictMarkers(entry.source)) delete entry.conflicted;
    ov.files.set(path, entry);
    this._dropNoop(ov, path);
    this._touch(ov);
  }

  _remove(id, path) {
    path = normalizePath(path);
    if (this._read(id, path) === undefined) throw new Error(`no such file: ${path}`);
    const ov = this._ov(id);
    const prev = ov.files.get(path);
    const entry = prev ? { ...prev, source: null } : { source: null, base: this._committedOrNull(path) };
    delete entry.conflicted;
    ov.files.set(path, entry);
    this._dropNoop(ov, path);
    this._touch(ov);
  }

  _dropNoop(ov, path) {
    const c = ov.files.get(path);
    const committed = this._committedOrNull(path);
    if (!c || c.source !== committed || c.base !== committed) return;
    // A base merge that keeps what runs still resolves the conflict when applied (_plan).
    if (ov.origin === 'base-merge' && this.layerConflicts().some((x) => x.path === path)) return;
    ov.files.delete(path);
  }

  _discard(id, paths) {
    const ov = this._ov(id);
    const list = paths?.length ? paths.map(normalizePath) : [...ov.files.keys()];
    for (const p of list) ov.files.delete(p);
    // A staged module none of whose files are left is not being added (or removed) any more.
    if (ov.modules) ov.modules = { add: ov.modules.add.filter((m) => Object.keys(m.files).some((p) => ov.files.has(p))), remove: ov.files.size ? ov.modules.remove : [] };
    this._touch(ov);
    return list;
  }

  _isStale(path, c) {
    const committed = this._committedOrNull(path);
    return c.base === undefined ? c.baseHash !== hashSource(committed) : c.base !== committed;
  }

  _statusOf(path, c) {
    const s = {
      path,
      kind: c.source == null ? 'deleted' : c.base === null || (c.base === undefined && !this.committed.has(path)) ? 'added' : 'modified',
      stale: this._isStale(path, c),
    };
    if (c.conflicted) s.conflicted = true;
    return s;
  }

  _status(id) {
    return [...this._ov(id).files].map(([path, c]) => this._statusOf(path, c));
  }

  _changes(id) {
    return [...this._ov(id).files].map(([path, c]) => ({
      ...this._statusOf(path, c),
      source: c.source,
      base: c.base,
      ...(c.baseHash !== undefined ? { baseHash: c.baseHash } : {}),
    }));
  }

  // ---- merging -------------------------------------------------------------------------

  /**
   * Three-way merge of one file version f ({ source, base }) onto `ours` (default: the committed
   * file; the session layer merges onto the base with it). -> { same } | { change } | { conflict }
   */
  _mergeFile(path, f, label, ours = this._committedOrNull(path), oursLabel = 'committed') {
    const theirs = f.source;
    let base = f.base;
    if (base === undefined && f.baseHash !== undefined && f.baseHash === hashSource(ours)) base = ours;
    if (theirs === ours) return { same: true };
    if (base === ours) return { change: theirs };
    const conflict = (kind, merged) => ({ conflict: { path, kind, base: base ?? null, ours, theirs, merged } });
    if (base === undefined) return conflict('unknown-base', merge3('', ours ?? '', theirs ?? '', { ours: oursLabel, theirs: label }).result);
    if (theirs === base) return { same: true }; // the overlay did not change it; committed did
    if (theirs == null) return conflict('modify/delete', ours); // committed changed it, overlay deletes it
    if (ours == null) return conflict('delete/modify', theirs); // committed deleted it, overlay changed it
    const m = merge3(base ?? '', ours, theirs, { ours: oursLabel, theirs: label });
    if (m.clean) return { change: m.result, merged: true };
    return conflict(base == null ? 'add/add' : 'content', m.result);
  }

  /** What promoting the overlay would do now: { changes: Map path -> source|null, merged: [paths], conflicts, unresolved }. */
  _plan(ov) {
    const changes = new Map();
    const merged = [];
    const conflicts = [];
    const unresolved = [];
    const label = ov.id === DEFAULT ? 'overlay' : `overlay ${ov.id}`;
    for (const [path, f] of ov.files) {
      if (f.conflicted && hasConflictMarkers(f.source)) {
        unresolved.push(path);
        continue;
      }
      const r = this._mergeFile(path, f, label);
      if (r.conflict) conflicts.push(r.conflict);
      else if (!r.same) {
        changes.set(path, r.change);
        if (r.merged) merged.push(path);
      } else if (ov.origin === 'base-merge' && this.layerConflicts().some((c) => c.path === path)) {
        // Merged to what runs already (the session's version, or the base's while it is set aside):
        // committing it as it is still resolves the conflict.
        changes.set(path, this._committedOrNull(path));
      }
    }
    return { changes, merged, conflicts, unresolved };
  }

  _conflictResult(plan, ov, markConflicts) {
    if (markConflicts) {
      // Only text conflicts are written back; modify/delete ones stay as they are.
      for (const c of plan.conflicts)
        if (hasConflictMarkers(c.merged)) ov.files.set(c.path, { source: c.merged, base: c.ours, conflicted: true });
      if (plan.conflicts.length) this._touch(ov);
    }
    const marked = markConflicts
      ? ' The buffer now holds the merge with conflict markers (<<<<<<< committed / ||||||| base / ======= / >>>>>>> overlay) and is rebased onto the committed file: edit the markers out (keep what both sides intended), then apply again.'
      : '';
    const redo = ' Discard the buffered change to this file, re-read it and redo the change.';
    const describe = (c) =>
      ({
        content: 'the committed file and this overlay changed the same lines.',
        'add/add': 'the file was added both in the committed files and in this overlay, with different content.',
        'modify/delete': 'the committed file changed since this overlay deleted it.',
        'delete/modify': 'the committed file was deleted since this overlay changed it.',
        'unknown-base': 'the base this change was made from is unknown here, and it differs from the committed file.',
      })[c.kind] + (hasConflictMarkers(c.merged) ? marked : markConflicts ? redo : '');
    return {
      ok: false,
      phase: 'conflict',
      conflicts: plan.conflicts,
      errors: [
        ...plan.conflicts.map((c) => ({ path: c.path, message: describe(c) })),
        ...plan.unresolved.map((p) => ({ path: p, message: 'still has conflict markers from an earlier merge; edit them out first.' })),
      ],
    };
  }

  /** Dry run of promote: { changes: [paths], merged: [paths], conflicts, unresolved }. */
  preview(id = DEFAULT) {
    const p = this._plan(this._ov(id));
    return { changes: [...p.changes.keys()], merged: p.merged, conflicts: p.conflicts, unresolved: p.unresolved };
  }

  /**
   * Update an overlay's bases to the current committed files. Files that changed underneath are
   * three-way merged into the overlay; paths in `resolved` keep their overlay content as is (you
   * wrote the resolution). Conflicting files stay untouched and are returned, unless
   * markConflicts, which writes the merge with conflict markers into the overlay.
   * -> { ok, rebased: [paths], conflicts }
   */
  rebase(id = DEFAULT, { resolved = [], markConflicts = false } = {}) {
    const ov = this._ov(id);
    const resolvedSet = new Set(resolved.map(normalizePath));
    const rebased = [];
    const conflicts = [];
    const label = id === DEFAULT ? 'overlay' : `overlay ${id}`;
    for (const [path, f] of [...ov.files]) {
      const committed = this._committedOrNull(path);
      if (resolvedSet.has(path)) {
        if (hasConflictMarkers(f.source)) throw new Error(`${path} still has conflict markers`);
        ov.files.set(path, { source: f.source, base: committed });
        rebased.push(path);
      } else if (this._isStale(path, f)) {
        const r = this._mergeFile(path, f, label);
        if (r.conflict) {
          if (markConflicts && hasConflictMarkers(r.conflict.merged)) {
            ov.files.set(path, { source: r.conflict.merged, base: committed, conflicted: true });
            rebased.push(path);
          }
          conflicts.push(r.conflict);
        } else {
          ov.files.set(path, { source: r.same ? f.source : r.change, base: committed });
          rebased.push(path);
        }
      } else continue;
      this._dropNoop(ov, path);
    }
    this._touch(ov);
    return { ok: !conflicts.length, rebased, conflicts };
  }

  /** Write a conflict resolution into an overlay and mark it rebased onto the committed file. */
  resolve(id, path, source) {
    path = normalizePath(path);
    if (source != null && hasConflictMarkers(source)) throw new Error(`${path}: the resolution still has conflict markers`);
    const ov = this._ov(id);
    ov.files.set(path, { source: source == null ? null : String(source), base: this._committedOrNull(path) });
    this._dropNoop(ov, path);
    this._touch(ov);
  }

  /** A foreign-change description of an overlay, for publishing to peers (see createOverlay). */
  exportOverlay(id = DEFAULT) {
    const ov = this._ov(id);
    return {
      id: ov.id,
      label: ov.label,
      intent: ov.intent,
      files: [...ov.files].map(([path, f]) => ({
        path,
        source: f.source,
        base: f.base,
        baseHash: f.base === undefined ? f.baseHash : hashSource(f.base),
      })),
    };
  }

  // ---- transactions ------------------------------------------------------------------

  _busy() {
    const id = this.trialState.overlayId;
    const message = `overlay "${id}" is running on trial; keep or discard the trial first`;
    return { ok: false, phase: 'trial', message, errors: [{ path: '(trial)', message }] };
  }

  /** Remove the promoted files from an overlay; files rewritten meanwhile stay, rebased on the new commit. */
  _settle(ov, snapshot) {
    for (const [p, entry] of snapshot) {
      const cur = ov.files.get(p);
      if (cur === entry) ov.files.delete(p);
      else if (cur) {
        cur.base = this._committedOrNull(p);
        delete cur.baseHash;
        this._dropNoop(ov, p);
      }
    }
    delete ov.modules;
    this._touch(ov);
  }

  /**
   * Promote an overlay: merge it onto the committed files and apply that as one transaction.
   * Conflicts -> { ok: false, phase: 'conflict', conflicts: [{ path, kind, base, ours, theirs, merged }], errors }
   * (with markConflicts, the merges with markers are also written into the overlay and rebased).
   * If the overlay is on trial, this keeps the trial.
   * opts: observeMs (default 800), check, includeConsole (default true), rollbackOnError (default true),
   *       label, intent, origin (default: the overlay's), markConflicts.
   */
  promote(id = DEFAULT, opts = {}) {
    return this._serial(async () => {
      const ov = this._ov(id);
      if (this.trialState) return this.trialState.overlayId === id ? this._keep(opts) : this._busy();
      if (!ov.files.size && !ov.modules?.add.length && !ov.modules?.remove.length) return { ok: true, message: 'nothing to apply', changed: [] };
      const plan = this._plan(ov);
      if (plan.conflicts.length || plan.unresolved.length) return this._conflictResult(plan, ov, opts.markConflicts);
      const snapshot = new Map(ov.files);
      if (!plan.changes.size) {
        if (this.layerId && ov.modules) (this._recordModules(ov.modules), await this._saveLayer()); // its code was here already
        this._settle(ov, snapshot);
        return { ok: true, message: 'nothing to apply (the overlay matches the committed files)', changed: [] };
      }
      const r = await this._transact(plan.changes, this._commitOpts(ov, opts));
      if (r.phase === 'committed') this._settle(ov, snapshot);
      r.merged = plan.merged;
      return r;
    });
  }

  _commitOpts(ov, opts) {
    return { ...opts, origin: opts.origin ?? ov.origin ?? 'agent', overlayId: ov.id, intent: opts.intent ?? ov.intent, modules: ov.modules };
  }


  /**
   * Run an overlay's merged sources live without committing them. Fails (and swaps back) on
   * errors like a transaction. opts: observeMs, check, includeConsole.
   */
  startTrial(id = DEFAULT, opts = {}) {
    return this._serial(async () => {
      const ov = this._ov(id);
      if (!this.layerId) return this._noSession();
      if (this.trialState)
        return this.trialState.overlayId === id ? { ok: false, phase: 'trial', message: `overlay "${id}" is already on trial` } : this._busy();
      const plan = this._plan(ov);
      if (plan.conflicts.length || plan.unresolved.length) return this._conflictResult(plan, ov, false);
      if (!plan.changes.size) return { ok: false, phase: 'trial', message: 'nothing to try: the overlay matches the committed files' };
      await this._emitTrial({ phase: 'start', overlayId: id });
      const s = await this._swapIn(plan.changes, { ...opts, rollbackOnError: true });
      if (!s.ok) {
        await this._emitTrial({ phase: 'discard', overlayId: id });
        return s;
      }
      this.trialState = { overlayId: id, stage: s.stage, changes: plan.changes, snapshot: new Map(ov.files), startedAt: Date.now() };
      this._changed();
      return { ok: true, phase: 'trial', errors: [], rebuilt: s.stage.rebuilt, changed: s.changed, merged: plan.merged };
    });
  }

  /** End the running trial: 'keep' commits it (see promote opts), 'discard' swaps the committed instances back. */
  endTrial(outcome = 'discard', opts = {}) {
    return this._serial(async () => {
      if (!this.trialState) return { ok: false, phase: 'trial', message: 'no trial is running' };
      return outcome === 'keep' ? this._keep(opts) : this._discardTrial();
    });
  }

  async _discardTrial() {
    const t = this.trialState;
    this.trialState = null;
    this.loader.rollback(t.stage);
    await nextFrame();
    await this._emitTrial({ phase: 'discard', overlayId: t.overlayId });
    this._changed();
    return { ok: true, phase: 'discarded', overlayId: t.overlayId, rebuilt: t.stage.rebuilt };
  }

  async _keep(opts) {
    if (!this.layerId) return this._noSession();
    const t = this.trialState;
    const ov = this.overlayMap.get(t.overlayId);
    const plan = ov && this._plan(ov);
    if (plan && !plan.conflicts.length && !plan.unresolved.length && sameChanges(plan.changes, t.changes)) {
      this.trialState = null;
      this.loader.finalize(t.stage);
      const { warnings, entry } = await this._commit(t.changes, this._commitOpts(ov, opts));
      this._settle(ov, t.snapshot);
      await this._emitTrial({ phase: 'keep', overlayId: t.overlayId });
      return { ok: true, phase: 'committed', errors: [], warnings, rebuilt: t.stage.rebuilt, changed: [...t.changes.keys()], merged: plan.merged, entry: entry?.id };
    }
    // The overlay changed during the trial: swap back, then apply its current state as a normal transaction.
    this.trialState = null;
    this.loader.rollback(t.stage);
    await nextFrame();
    if (!plan || plan.conflicts.length || plan.unresolved.length || !plan.changes.size) {
      await this._emitTrial({ phase: 'discard', overlayId: t.overlayId });
      if (!plan) return { ok: false, phase: 'trial', message: `overlay ${t.overlayId} no longer exists; trial discarded` };
      if (!plan.changes.size) return { ok: true, message: 'nothing to apply; trial discarded', changed: [] };
      return this._conflictResult(plan, ov, opts.markConflicts);
    }
    const snapshot = new Map(ov.files);
    const r = await this._transact(plan.changes, this._commitOpts(ov, opts));
    if (r.phase === 'committed') this._settle(ov, snapshot);
    await this._emitTrial({ phase: r.phase === 'committed' ? 'keep' : 'discard', overlayId: t.overlayId });
    r.merged = plan.merged;
    return r;
  }

  async _emitTrial(event) {
    await Promise.all(
      [...this.trialListeners].map(async (fn) => {
        try {
          await fn(event);
        } catch (err) {
          reportError(err, 'vfs.onTrial');
        }
      }),
    );
  }

  /** Undo the last `count` committed transactions, as a transaction itself (they leave the history). */
  revert(count = 1, opts = {}) {
    return this._serial(async () => {
      if (this.trialState) return this._busy();
      const entries = this.history.slice(-count);
      if (!entries.length) return { ok: false, message: 'history is empty' };
      const changes = new Map();
      for (const entry of [...entries].reverse()) for (const ch of entry.files) changes.set(ch.path, ch.before);
      const result = await this._transact(changes, { ...opts, origin: 'revert', record: false });
      if (result.ok) {
        for (const entry of [...entries].reverse()) this._restoreModules(entry);
        this.history.splice(this.history.length - entries.length, entries.length);
        await this._saveHistory();
        result.reverted = entries.map((e) => ({ id: e.id, label: e.label }));
        this._changed();
      }
      return result;
    });
  }

  /**
   * Undo one history entry by id. The newest entry is reverted like revert(1); an older one is
   * undone by a three-way merge onto the current files and recorded as a new 'revert' entry.
   */
  revertEntry(id, opts = {}) {
    if (this.history[this.history.length - 1]?.id === id) return this.revert(1, opts);
    return this._serial(async () => {
      if (this.trialState) return this._busy();
      const entry = this.history.find((e) => e.id === id);
      if (!entry) return { ok: false, message: `no history entry ${id}` };
      const changes = new Map();
      const conflicts = [];
      for (const f of entry.files) {
        const r = this._mergeFile(f.path, { source: f.before, base: f.after }, `before ${entry.label}`);
        if (r.conflict) conflicts.push(r.conflict);
        else if (!r.same) changes.set(f.path, r.change);
      }
      if (conflicts.length) return this._conflictResult({ conflicts, unresolved: [] }, null, false);
      if (!changes.size) return { ok: true, message: 'nothing to revert', changed: [] };
      const result = await this._transact(changes, { ...opts, origin: 'revert', label: opts.label ?? `revert: ${entry.label}`, revertOf: id });
      if (result.ok) {
        this._restoreModules(entry);
        await this._saveLayer();
        result.reverted = [{ id: entry.id, label: entry.label }];
        this._changed();
      }
      return result;
    });
  }

  /**
   * Changes that arrived on disk (your editor, an agent outside the browser, git), [{ path, source,
   * mtime }] (one item: one file): they change the base. Where the open session's layer has its own
   * version of a file, the change is merged under it. Applied in one transaction, so files that need
   * each other's new versions land together, with the base's pending files (pendingBase) from
   * earlier batches. Without rollback; ends a running trial.
   */
  external(batch) {
    const list = Array.isArray(batch) ? batch : [batch];
    return this._serial(async () => {
      const touched = [];
      for (const { path, source, mtime } of list) {
        const b = this.base.get(path);
        if (source == null && !b) continue;
        if (b && b.source === source) {
          b.diskMtime = mtime;
          b.mtime = Math.max(b.mtime, mtime);
          await set(path, b, fileStore).catch(() => {});
          continue;
        }
        // The watcher reads a file a moment after a write, so the echo of one of our own earlier
        // writes can arrive after a newer commit of the same file: same source and mtime -> ignore.
        if (this._ownWrites.get(path)?.some((w) => w.source === source && w.mtime === mtime)) continue;
        if (source == null) {
          this.base.delete(path);
          await set(path, { deleted: true, mtime, source: '' }, fileStore).catch(() => {});
        } else {
          const f = { source, mtime, diskMtime: mtime };
          this.base.set(path, f);
          await set(path, f, fileStore).catch(() => {});
        }
        touched.push(path);
      }
      if (!touched.length) return;
      const conflicts = touched.filter((path) => this._composeFile(path).conflict);
      await this._saveLayer();
      if (conflicts.length)
        record('warn', [`live: ${conflicts.join(', ')} changed on disk, conflicting with this session's own version, which keeps running. Resolve it in the Changes window.`], 'vfs');
      let changes = new Map(this.pendingBase().map((p) => [p.path, p.source]));
      if (!changes.size) return this._changed();
      if (this.trialState) await this._discardTrial();
      // All at once; when files fail to load, the rest goes in without them (a file broken
      // mid-edit doesn't hold back the others). Those stay pending, tried again with the next batch.
      const failures = [];
      for (;;) {
        const result = await this._transact(changes, {
          origin: 'editor',
          fromDisk: true,
          rollbackOnError: false,
          observeMs: 0,
          mtime: Math.max(...list.map((x) => x.mtime ?? 0)),
        });
        if (result.phase === 'committed') {
          if (!result.ok) record('error', [`live: ${[...changes.keys()].join(', ')} changed on disk and failed:\n${formatErrors(result.errors)}`], 'vfs');
          break;
        }
        failures.push(...result.errors);
        const rest = new Map([...changes].filter(([p]) => !result.errors.some((e) => e.path === p)));
        if (!rest.size || rest.size === changes.size) break;
        changes = rest;
      }
      const pending = this.pendingBase().map((p) => p.path);
      this.pendingError = pending.length ? formatErrors(failures) : null;
      if (pending.length) {
        record('error', [`live: ${pending.join(', ')} changed on disk and failed to load; their old versions keep running until they do:\n${this.pendingError}`], 'vfs');
        this._changed();
      }
    });
  }

  /** Stage `changes` over the committed files and swap them in; observe; roll back on errors. */
  async _swapIn(changes, opts) {
    const { observeMs = 800, check, includeConsole = true, rollbackOnError = true } = opts;
    const files = this.committedSources();
    for (const [p, src] of changes) (src == null ? files.delete(p) : files.set(p, src));
    const changed = [...changes.keys()];

    const collector = collectErrors({ includeConsole });
    const stage = await this.loader.stage(files, changed);
    if (!stage.ok) {
      collector.stop();
      return { ok: false, phase: 'evaluate', errors: stage.errors, rolledBack: false };
    }

    this.loader.activate(stage);
    const checkErrors = [];
    await nextFrame();
    if (check) {
      try {
        await this.runCheck(check);
      } catch (err) {
        checkErrors.push({ path: '(check)', message: this.loader.mapUrls(errorText(err)) });
      }
    }
    if (observeMs > 0) await sleep(observeMs);
    await nextFrame();
    const errors = [
      ...collector.stop().map((e) => ({ path: `(${e.source})`, message: this.loader.mapUrls(e.text) })),
      ...checkErrors,
    ];

    if (errors.length && rollbackOnError) {
      this.loader.rollback(stage);
      await nextFrame();
      return { ok: false, phase: 'observe', errors, rolledBack: true, rebuilt: stage.rebuilt };
    }
    return { ok: true, stage, errors, changed };
  }

  /** Commits go to the open session's layer; without one there is nowhere to put them. */
  _noSession() {
    const message = 'no session is open yet, so there is nowhere to commit code (the page never writes the base, live/ on disk)';
    return { ok: false, phase: 'no-session', message, errors: [{ path: '(session)', message }] };
  }

  async _transact(changes, opts) {
    if (!this.layerId && !opts.fromDisk) return this._noSession();
    const s = await this._swapIn(changes, opts);
    if (!s.ok) return s;
    this.loader.finalize(s.stage);
    const { warnings, entry } = await this._commit(changes, opts);
    return { ok: s.errors.length === 0, phase: 'committed', errors: s.errors, warnings, rebuilt: s.stage.rebuilt, changed: s.changed, entry: entry?.id };
  }

  /** Notes modules added and removed; returns what that replaced, for undoing it (historyEntry `modules`). */
  _recordModules({ add = [], remove = [] }) {
    const before = [...new Set([...remove, ...add.map((m) => m.id)])].map((id) => [id, this.modules.get(id) ?? null]);
    for (const id of remove) this.modules.delete(id);
    for (const m of add) this.modules.set(m.id, m);
    return before;
  }

  _restoreModules(entry) {
    for (const [id, m] of entry.modules ?? []) m ? this.modules.set(id, m) : this.modules.delete(id);
  }

  async _commit(changes, { origin, label, intent, overlayId, revertOf, modules, fromDisk, record: addHistory = true }) {
    const warnings = [];
    const files = [];
    for (const [path, source] of changes) {
      const before = this.committed.get(path)?.source ?? null;
      files.push({ path, before, after: source ?? null });
      if (source == null) this.committed.delete(path);
      else this.committed.set(path, { source });
      if (fromDisk) continue; // external() already updated the base (and the layer)
      this.setAside.delete(path); // what runs now is what was committed
      // The open session's own code: kept in its layer, never written to the base or disk
      // (_transact and _keep refuse to commit without a layer).
      const baseSrc = this.base.get(path)?.source ?? null;
      // A merge of the base into the session (origin 'base-merge') resolves its conflict: it is made from the current base.
      const fileBase = origin === 'base-merge' ? baseSrc : this.layer.get(path)?.base ?? baseSrc;
      if ((source ?? null) === baseSrc && fileBase === baseSrc) this.layer.delete(path);
      else this.layer.set(path, { source: source ?? null, base: fileBase });
    }
    const modulesBefore = modules ? this._recordModules(modules) : [];
    let entry = null;
    if (addHistory) {
      entry = historyEntry({ id: newId(), label, intent, origin, overlayId, revertOf, files, at: Date.now(), ...(modulesBefore.length && { modules: modulesBefore }) });
      this.history.push(entry);
      if (this.history.length > HISTORY_LIMIT) this.history.splice(0, this.history.length - HISTORY_LIMIT);
    }
    if (this.pendingError && !this.pendingBase().length) this.pendingError = null;
    await this._saveLayer();
    this._changed();
    return { warnings, entry };
  }

  /** Saves the history (with the open layer, which holds its own). */
  _saveHistory() {
    if (this.layerId) return this._saveLayer();
    return set('history', this.history.map((e) => ({ ...e })), metaStore).catch(() => {});
  }

  async _persistDisk(path) {
    const f = this.base.get(path);
    const mtime = await diskApi.write(path, f.source);
    f.mtime = f.diskMtime = mtime;
    const own = this._ownWrites.get(path) || [];
    own.push({ source: f.source, mtime });
    this._ownWrites.set(path, own.slice(-8));
    await set(path, f, fileStore).catch(() => {});
  }

  /** Run arbitrary code with the page context (used by check scripts and eval_js). */
  static compileScript(code, names) {
    return new AsyncFunction(...names, code);
  }
}

/** A handle on one overlay; the same file API as the legacy VFS methods, scoped to the overlay. */
export class Overlay {
  constructor(vfs, id) {
    this.vfs = vfs;
    this.id = id;
  }
  get info() {
    return this.vfs._summary(this.vfs._ov(this.id));
  }
  get exists() {
    return this.vfs.overlayMap.has(this.id);
  }
  read(path) {
    return this.vfs._read(this.id, path);
  }
  write(path, source) {
    this.vfs._write(this.id, path, source);
  }
  remove(path) {
    this.vfs._remove(this.id, path);
  }
  delete(path) {
    this.vfs._remove(this.id, path);
  }
  list() {
    return this.vfs._list(this.id);
  }
  /** [{ path, kind: 'added'|'modified'|'deleted', stale, conflicted? }] (as vfs.status()). */
  status() {
    return this.vfs._status(this.id);
  }
  /** status() plus source, base (and baseHash when the base is unknown). */
  changes() {
    return this.vfs._changes(this.id);
  }
  /** Drop edits (all, or the given paths). Does not end a trial; see endTrial(). */
  discard(paths) {
    return this.vfs._discard(this.id, paths);
  }
  preview() {
    return this.vfs.preview(this.id);
  }
  apply(opts) {
    return this.vfs.promote(this.id, opts);
  }
  promote(opts) {
    return this.vfs.promote(this.id, opts);
  }
  rebase(opts) {
    return this.vfs.rebase(this.id, opts);
  }
  resolve(path, source) {
    this.vfs.resolve(this.id, path, source);
  }
  trial(opts) {
    return this.vfs.startTrial(this.id, opts);
  }
  get onTrial() {
    return this.vfs.trialState?.overlayId === this.id;
  }
  /** Keep this overlay's running trial (commit it). */
  keep(opts) {
    return this.vfs.promote(this.id, opts);
  }
  /** Discard this overlay's running trial (swap the committed instances back); the edits stay. */
  endTrial() {
    if (!this.onTrial) return Promise.resolve({ ok: false, phase: 'trial', message: `overlay "${this.id}" is not on trial` });
    return this.vfs.endTrial('discard');
  }
  export() {
    return this.vfs.exportOverlay(this.id);
  }
  /** Delete the overlay (ends its trial by discarding). */
  drop() {
    return this.vfs.deleteOverlay(this.id);
  }
}

export function formatErrors(errors = []) {
  return errors.map((e) => `- ${e.path}: ${e.message}`).join('\n');
}
