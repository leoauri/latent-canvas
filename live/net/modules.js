// Modules: features on top of the base, from the library (modules/ next to live/; modules/README.md).
// Adding one merges its code into the open session's own code; from then on it is ordinary session code,
// to be changed like any other. What is kept besides is a record of what the module brought (vfs modules),
// which tells its code from the rest and says whether it was changed since.
//
// Code goes in through an overlay: a chat's (the agent's tools, chat/moduleTools.js) or `module:<id>` (the
// Modules window). Edits to base files are merged three-way from the base the library was written against,
// so they fit next to the session's own changes; overlaps get conflict markers to resolve.
//
// Peers get a module like any other code: as a published change (changes.js) that carries its code, with
// `module: { id, version }` on top, so nobody needs the same library. isOriginal() compares that code with our own
// library's: only then is it the module as we know it. A module whose manifest says `local` stays on this page.
import { signal, effect } from '@preact/signals';
import { vfs, vfsVersion, persist, moduleLibrary } from '@live/runtime';
import * as changes from './changes.js';
import * as bundles from './bundles.js';
import * as session from './session.js';

/** The library: modules (vite/modules.js readLibrary; unreadable ones are { id, error }), or null until read. */
export const library = persist('net.modules.library', null);
export const libraryError = signal(null);

/** Reads the library again. */
export async function refresh() {
  try {
    library.value = await moduleLibrary();
    libraryError.value = null;
  } catch (e) {
    libraryError.value = String(e?.message || e);
    library.value ??= [];
  }
  return library.value;
}
refresh();

export const inLibrary = (id) => library.value?.find((m) => m.id === id && !m.error) ?? null;
export const rootOf = (id) => `modules/${id}/`;

/** A library module's code as a patch (changes.js). */
export const patchOf = (m) => changes.validatePatch([...m.files.map((f) => ({ path: rootOf(m.id) + f.path, create: f.source })), ...m.edits]);

const canonical = (patch) =>
  JSON.stringify(
    patch
      .map((f) => [f.path, f.delete ? { delete: true } : f.create != null ? { create: f.create } : { edits: f.edits.map((e) => [e.old_str, e.new_str]) }])
      .sort((a, b) => (a[0] < b[0] ? -1 : 1)),
  );

/** Whether a published change is a module exactly as our own library has it (its code compared, not its claim). */
export function isOriginal(change) {
  const m = change.module && change.patch && inLibrary(change.module.id);
  if (!m) return false;
  try {
    return canonical(patchOf(m)) === canonical(change.patch);
  } catch {
    return false;
  }
}

const same = (a, b) => canonical([a]) === canonical([b]);
const listed = (paths) => paths.map((p) => p.replace(/^modules\/[^/]+\//, '')).join(', ');

/** The version of module `id` a peer's can be compared with: the session's (as it runs now), else the library's; or null. */
function ownVersion(id) {
  const root = rootOf(id);
  const m = vfs.modules.get(id);
  const files = new Map([...vfs.committedSources()].filter(([p]) => p.startsWith(root)));
  if (files.size) return { files, edits: m?.edits.filter((f) => !editsGone({ edits: [f] }).length) ?? [], version: m?.version, where: "this session's code" };
  const lib = inLibrary(id);
  return lib && { files: new Map(lib.files.map((f) => [root + f.path, f.source])), edits: lib.edits, version: lib.version, where: "your library's copy" };
}
export const knownModule = (id) => !!ownVersion(id);

/**
 * What an agent has to read of a published bundle (adaptationBrief). Of a module we have some version of, only the
 * difference: its unchanged code is ours already. The change's claim only picks what to compare with; what is left
 * out was compared. failures: its edits that don't apply here.
 */
export function bundleText(c, failures = []) {
  const own = c.module && ownVersion(c.module.id);
  if (!own) return changes.wholeBundle(c, failures);
  const name = JSON.stringify(c.name);
  const { id } = c.module, root = rootOf(id), original = isOriginal(c);
  const out = [], equal = [], fresh = [];
  for (const f of c.patch) {
    const bad = failures.filter((x) => x.path === f.path);
    const have = own.files.get(f.path);
    if (f.create != null && f.create === have) equal.push(f.path);
    else if (!bad.length && own.edits.some((e) => same(e, f))) equal.push(f.path);
    else if (original && !bad.length) fresh.push(f.path);
    else if (f.create != null && have !== undefined) {
      const diff = vfs.lineDiff(have, f.create), whole = f.create.length < diff.length; // rewritten: the new text alone is shorter
      const notes = [bad.length && `DID NOT APPLY: ${bad[0].reason}`, whole && 'rewritten, here whole'].filter(Boolean).join('; ');
      out.push(`--- ${f.path}${notes && ` (${notes})`}\n${whole ? f.create.replace(/^/gm, '+') : diff}`);
    } else out.push(changes.formatPatch([f], bad));
  }
  const brought = new Set(c.patch.map((f) => f.path));
  const gone = [...own.files.keys()].filter((p) => p.startsWith(root) && !brought.has(p));
  const goneEdits = own.edits.filter((f) => !brought.has(f.path)).map((f) => f.path);
  const lib = original && inLibrary(id);
  const copy = original ? "your library's copy" : own.where;
  if (!out.length && !gone.length && !goneEdits.length)
    return `The bundle ${name} is the module ${id} ${(lib || own).version ?? ''}, identical to ${copy} (compared, not claimed): its code isn't repeated here.`;
  return [
    `The bundle ${name} brings the module ${id}. ${original ? `It is identical to your library's copy, version ${lib.version} (compared, not claimed; module_library shows it).` : `It says it is version ${JSON.stringify(c.module.version)}.`}`,
    out.length || !original ? `Below is only how it differs from ${own.where}${own.version ? ` (version ${own.version})` : ''}: line diffs (- ours, + theirs), new files whole. What matched is already in your overlay.` : '',
    ...out,
    equal.length ? `Identical to ${own.where}: ${listed(equal)}.` : '',
    fresh.length ? `Not in ${own.where}, as in your library: ${listed(fresh)}.` : '',
    gone.length ? `Files ${own.where} has and it doesn't: ${listed(gone)}.` : '',
    goneEdits.length ? `Edits to other files ${own.where} has and it doesn't: ${goneEdits.join(', ')}.` : '',
  ].filter(Boolean).join('\n');
}

/** "module timeline 1.0", "based on module timeline 1.0, modified", … for a change that carries a module, or null. */
export function moduleLabel(change) {
  const m = change.module;
  if (!m) return null;
  if (m.modified) return `based on module ${m.id} ${m.version}, modified`;
  if (isOriginal(change)) return `module ${m.id} ${m.version}`;
  return inLibrary(m.id) ? `module ${m.id} ${m.version}, not as in your library` : `module ${m.id} ${m.version}, not in your library`;
}

// ---- adding and removing -----------------------------------------------------------------------

/** `id` and the modules it requires that `have` lacks, in the order to add them. Throws if one can't be had. */
export function closure(id, have = vfs.modulesIn()) {
  const out = [];
  const visit = (x, path) => {
    if (path.includes(x)) throw new Error(`modules require each other: ${[...path, x].join(' -> ')}`);
    if (out.some((m) => m.id === x) || (x !== id && have.has(x))) return;
    const m = library.peek()?.find((l) => l.id === x);
    if (!m) throw new Error(`no module "${x}" in the library${path.length ? ` (required by ${path.at(-1)})` : ''}`);
    if (m.error) throw new Error(`module "${x}" can't be read: ${m.error}`);
    for (const r of m.requires) visit(r, [...path, x]);
    out.push(m);
  };
  visit(id, []);
  return out;
}

/**
 * Stages module `id`, and what it requires, in overlay `ovId`. Nothing runs until that is applied.
 * publish: whether to publish it to the session once it is applied (unless it is `local`).
 * -> { added: [module], files: [paths], conflicts: [{ path, kind, marked }], failures: [{ module, path, reason, edit? }] }
 *    failures: edits that match neither the base nor the overlay's code, to be made by hand
 */
export function stageAdd(id, ovId, { publish = false } = {}) {
  if (vfs.modulesIn(ovId).has(id)) throw new Error(`module "${id}" is already ${vfs.modulesIn().has(id) ? 'added' : 'staged'}`);
  const list = closure(id, vfs.modulesIn(ovId));
  const out = { added: list, files: [], conflicts: [], failures: [] };
  for (const m of list) {
    const files = [];
    const record = { id: m.id, name: m.name, version: m.version, requires: m.requires, files: {}, edits: m.edits, at: Date.now(), ...(publish && !m.local && { publish: true }) };
    for (const f of patchOf(m)) {
      // Made from the base; or, where the base moved on from what the module expects, from what the session has.
      let before = f.create != null ? null : vfs.readBase(f.path);
      let r = changes.patchFile(before, f);
      if (r.failures.length && f.create == null) {
        const have = vfs.overlay(ovId).read(f.path) ?? null;
        const r2 = changes.patchFile(have, f);
        if (r2.failures.length < r.failures.length) ((r = r2), (before = have));
      }
      out.failures.push(...r.failures.map((x) => ({ module: m.id, ...x })));
      if (r.text === before) continue;
      files.push({ path: f.path, source: r.text, base: before });
      record.files[f.path] = { before, after: r.text };
    }
    const { changed, conflicts } = vfs.mergeInto(ovId, files, { label: `module ${m.id}`, modules: { add: [record] } });
    out.files.push(...changed);
    out.conflicts.push(...conflicts);
  }
  return out;
}

/** Modules in `have` that require `id`. */
export const requiredBy = (id, have = vfs.modulesIn()) => [...have.values()].filter((m) => m.requires?.includes(id)).map((m) => m.id);

/**
 * Stages taking module `id` out: its folder goes, its edits to other files are merged back out.
 * -> { files, conflicts } as for stageAdd
 */
export function stageRemove(id, ovId) {
  const have = vfs.modulesIn(ovId);
  const m = have.get(id);
  if (!m) throw new Error(`module "${id}" is not added`);
  const by = requiredBy(id, have);
  if (by.length) throw new Error(`module "${id}" is required by ${by.join(', ')}: remove ${by.length > 1 ? 'those' : 'that'} first`);
  const own = vfs.overlay(ovId).list().filter((p) => p.startsWith(rootOf(id)));
  const files = [
    ...own.map((path) => ({ path, source: null, force: true })),
    ...Object.entries(m.files).filter(([p]) => !p.startsWith(rootOf(id))).map(([path, f]) => ({ path, source: f.before, base: f.after })),
  ];
  const { changed, conflicts } = vfs.mergeInto(ovId, files, { label: `without ${id}`, modules: { remove: [id] } });
  return { files: changed, conflicts };
}

/** Whether an added module's code was changed since it was added. */
export function isModified(m) {
  for (const [path, f] of Object.entries(m.files))
    if (path.startsWith(rootOf(m.id)) && (vfs.readCommitted(path) ?? null) !== f.after) return true;
  if (vfs.list().some((p) => p.startsWith(rootOf(m.id)) && !m.files[p] && vfs.readCommitted(p) !== undefined)) return true;
  return editsGone(m).length > 0;
}

/** A module's edits to files outside its folder whose text is no longer in the session's code: [{ path, edit }]. */
export const editsGone = (m) =>
  m.edits.flatMap((f) => {
    const have = vfs.readCommitted(f.path);
    if (f.delete) return have === undefined ? [] : [{ path: f.path }];
    if (f.create != null) return have === f.create ? [] : [{ path: f.path }];
    return f.edits.flatMap((e, i) => (e.new_str && !have?.includes(e.new_str) ? [{ path: f.path, edit: i }] : []));
  });

/** An added module's code as it is in the session now, as a patch: its folder, and its edits to other files. */
export function currentPatch(m) {
  const own = [...vfs.committedSources()].filter(([p]) => p.startsWith(rootOf(m.id)));
  return changes.validatePatch([...own.map(([path, create]) => ({ path, create })), ...m.edits]);
}

// ---- the Modules window ------------------------------------------------------------------------

const describe = (r) => r.message || (r.errors ?? []).map((e) => `${e.path}: ${e.message}`).join('\n') || 'failed';

async function freshOverlay(id, label) {
  if (vfs.overlay(id)) await vfs.deleteOverlay(id);
  vfs.createOverlay({ id, label });
  return id;
}

/**
 * The user adds (or removes) a module: staged in an overlay of its own, and applied if nothing overlaps.
 * -> { ok, message?, needsAgent? }: with needsAgent, what is staged waits in `blocked`, and brief(id) tells an agent
 * how to finish it (ModulesWindow.jsx starts one).
 */
export const add = (id) => change(id, 'add', (ov) => stageAdd(id, ov, { publish: true }));
export const remove = (id) => change(id, 'remove', (ov) => stageRemove(id, ov));

/** What waits for an agent, by module id: { verb, overlayId, conflicts, failures }. */
export const blocked = persist('net.modules.blocked', {});
const setBlocked = (id, v) => {
  const { [id]: _, ...rest } = blocked.peek();
  blocked.value = v ? { ...rest, [id]: v } : rest;
};

async function change(id, verb, stage) {
  setBlocked(id, null);
  const overlayId = await freshOverlay(`module:${id}`, `${verb} module ${id}`);
  let r;
  try {
    r = stage(overlayId);
  } catch (e) {
    await vfs.deleteOverlay(overlayId);
    return { ok: false, message: e.message };
  }
  const failures = r.failures ?? [];
  if (r.conflicts.length || failures.length) {
    setBlocked(id, { verb, overlayId, conflicts: r.conflicts, failures });
    return { ok: false, needsAgent: true, message: `It overlaps with this session's code in ${[...new Set([...r.conflicts, ...failures].map((x) => x.path))].join(', ')}.` };
  }
  const name = inLibrary(id)?.name ?? id;
  const res = await vfs.promote(overlayId, { label: `${verb} module ${name}`, origin: 'module' });
  if (res.ok) {
    await vfs.deleteOverlay(overlayId);
    return { ok: true };
  }
  setBlocked(id, { verb, overlayId, conflicts: [], failures: [], error: describe(res) });
  return { ok: false, needsAgent: true, message: describe(res) };
}

/** The brief for the agent that finishes adding or removing a module the user asked for. */
export function brief(id) {
  const b = blocked.peek()[id];
  const m = inLibrary(id);
  const marked = b.conflicts.filter((c) => c.marked), bare = b.conflicts.filter((c) => !c.marked);
  const edits = (m?.edits ?? []).filter((f) => b.failures.some((x) => x.path === f.path));
  return [
    `The user is ${b.verb === 'add' ? 'adding' : 'removing'} the module "${m?.name ?? id}" (${id}). It is staged in your overlay; finish it so that it works together with what this session has.`,
    m && b.verb === 'add' ? `What it does: ${m.description}` : '',
    marked.length ? `These files have conflict markers (session: what is here now; module: what it brings), to be edited out keeping what both sides intend: ${marked.map((c) => c.path).join(', ')}.` : '',
    bare.length ? `These could not be merged and are unchanged: ${bare.map((c) => `${c.path} (${c.kind})`).join(', ')}. Work out what the module needs there.` : '',
    edits.length ? `These edits found no unique match. Make the equivalent change where it says DID NOT APPLY:\n${changes.formatPatch(edits, b.failures)}` : '',
    b.error ? `Applying it failed:\n${b.error}` : '',
    'If names collide, rename with replace_in_code (scope "inside" the module, or "outside" it). Then apply_changes. Don\'t propose a bundle: what the user adds is published by itself once it is applied.',
  ].filter(Boolean).join('\n\n');
}

// ---- publishing --------------------------------------------------------------------------------

/** The published change through which the open session has module `id`, or null. */
export const publishedAs = (id) => {
  const c = vfs.modules.get(id)?.change;
  return (c && changes.published.value.find((x) => x.id === c)) || null;
};

/**
 * Publishes an added module to the session, with its code as it is now, after the modules it requires.
 * One a peer published already with the same code isn't published twice. -> the change
 * extra: more patch entries for the same bundle (the edits around the module that make it work here).
 */
export function publish(id, { extra = [], name, intent, guide, follows } = {}) {
  const m = vfs.modules.get(id);
  if (!m) throw new Error(`module "${id}" is not added`);
  const known = publishedAs(id);
  if (known && !extra.length) return known;
  const deps = (m.requires ?? []).filter((r) => vfs.modules.has(r) && !inLibrary(r)?.local).map((r) => publish(r).id);
  const patch = sharedPatch(m, extra);
  const lib = inLibrary(id);
  const modified = lib?.version === m.version ? canonical(patchOf(lib)) !== canonical(patch) : isModified(m);
  const twin = changes.published.peek().find((c) => c.module?.id === id && c.patch && canonical(c.patch) === canonical(patch));
  if (twin) {
    if (!changes.applied.peek().has(twin.id)) changes.markApplied(twin.id);
    vfs.updateModule(id, { publish: false, change: twin.id });
    return twin;
  }
  const c = changes.publish({
    name: name ?? m.name,
    intent: intent ?? lib?.description,
    patch,
    deps,
    follows,
    guide,
    module: { id, version: m.version, ...(modified && { modified: true }) },
  });
  vfs.updateModule(id, { publish: false, change: c.id });
  return c;
}

/** What publish() sends for an added module together with `extra`. Throws if they don't go together. */
export const sharedPatch = (m, extra = []) => joinPatches(currentPatch(m), extra);

/** The changes that brought the modules whose own files `patch` touches: it needs them. */
export const modulesTouched = (patch) =>
  [...new Set(patch.map((f) => /^modules\/([^/]+)\//.exec(f.path)?.[1]).filter(Boolean))].map((id) => publishedAs(id)?.id).filter(Boolean);

/** Two patches as one: edits to the same file go one after the other. */
function joinPatches(a, b) {
  const out = new Map(a.map((f) => [f.path, f]));
  for (const f of b) {
    const have = out.get(f.path);
    if (have?.edits && f.edits) out.set(f.path, { path: f.path, edits: [...have.edits, ...f.edits] });
    else if (have) throw new Error(`${f.path} belongs to the module: its current code goes in by itself, leave it out of the patch`);
    else out.set(f.path, f);
  }
  return changes.validatePatch([...out.values()]);
}

// What the user added is published once it runs, also if an agent resolved conflicts first or the page
// reloaded meanwhile (the wish is kept in the record).
const offPublish = effect(() => {
  vfsVersion.value;
  if (session.status.value !== 'ready' || vfs.trial || vfs.layerId !== session.currentDoc.value) return;
  const todo = [...vfs.modules.values()].filter((m) => m.publish);
  if (!todo.length) return;
  queueMicrotask(() => {
    for (const { id } of todo) {
      if (!vfs.modules.get(id)?.publish) continue;
      try {
        const c = publish(id);
        if (c.author === changes.myName.peek() && !bundles.byId(c.id)) bundles.record(c, { entries: [] });
      } catch (e) {
        console.warn(`module ${id} not published:`, e);
        vfs.updateModule(id, { publish: false });
      }
    }
  });
});

// A module staged for an agent is done with once it is applied (or its removal is).
const offBlocked = effect(() => {
  vfsVersion.value;
  for (const [id, b] of Object.entries(blocked.value)) if (vfs.modules.has(id) === (b.verb === 'add') || !vfs.overlay(b.overlayId)) queueMicrotask(() => blocked.peek()[id] === b && setBlocked(id, null));
});

export function dispose() {
  offPublish();
  offBlocked();
}
