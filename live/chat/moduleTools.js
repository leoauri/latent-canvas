// The agent's module tools: browse the library, add and remove modules without their code passing through
// the conversation, and rename things inside or outside a module's code. net/modules.js does the work.
import { vfs } from '@live/runtime';
import * as modules from '../net/modules.js';
import * as changes from '../net/changes.js';

const plural = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;
const lineCount = (s) => s.split('\n').length;

function stateOf(id, fs) {
  const m = vfs.modules.get(id);
  const staged = vfs.modulesIn(fs.id).has(id);
  if (!m) return staged ? 'staged in your overlay, not applied' : 'not added';
  if (!staged) return `added (${m.version}), its removal is staged in your overlay`;
  const pub = modules.publishedAs(id);
  return `added (${m.version})${modules.isModified(m) ? ', modified in this session' : ''}${pub ? `, published as ${pub.id}` : ''}`;
}

/** module_library: all modules; with id, one module's files; with path, a file's code. */
export async function moduleLibrary({ id, path }, fs) {
  const lib = await modules.refresh();
  if (!id) {
    const lines = lib.map((m) => (m.error ? `- ${m.id}: unreadable (${m.error})` : `- ${m.id} ${m.version} "${m.name}" | ${stateOf(m.id, fs)}${m.requires.length ? ` | requires ${m.requires.join(', ')}` : ''}${m.local ? ' | for this page only, never published' : ''}\n  ${m.description}`));
    // Modules a peer brought that our library doesn't have.
    for (const m of vfs.modulesIn(fs.id).values()) if (!lib.some((l) => l.id === m.id)) lines.push(`- ${m.id} ${m.version} "${m.name}" | ${stateOf(m.id, fs)} | not in this library (it came from a peer)`);
    if (modules.libraryError.value) lines.push(`(reading the library failed: ${modules.libraryError.value})`);
    return lines.join('\n') || 'The module library is empty.';
  }
  const m = lib.find((l) => l.id === id);
  if (!m) throw new Error(`no module "${id}" in the library`);
  if (m.error) throw new Error(`module "${id}" can't be read: ${m.error}`);
  const root = modules.rootOf(id);
  if (path) {
    const p = path.startsWith(root) ? path.slice(root.length) : path;
    const f = m.files.find((x) => x.path === p);
    if (f) return f.source;
    const edits = m.edits.filter((x) => x.path === path);
    if (edits.length) return changes.formatPatch(edits);
    throw new Error(`module "${id}" has no file or edit for ${path}`);
  }
  return [
    `${m.name} (${id} ${m.version}): ${stateOf(id, fs)}`,
    m.description,
    m.requires.length ? `Requires: ${m.requires.join(', ')}` : '',
    'Its files:',
    ...m.files.map((f) => `- ${root}${f.path} (${lineCount(f.source)} lines)`),
    m.edits.length ? 'Its edits to other files:' : '',
    ...m.edits.map((f) => `- ${f.path} (${f.create != null ? 'creates it' : f.delete ? 'deletes it' : plural(f.edits.length, 'edit')})`),
  ].filter(Boolean).join('\n');
}

const conflictLines = (r) => [
  ...r.conflicts.map((c) => (c.marked ? `- ${c.path}: overlapping lines, has conflict markers (session / module) in your overlay` : `- ${c.path}: ${c.kind}; left as it is in the session`)),
  ...(r.failures ?? []).map((f) => `- ${f.path}: an edit of ${f.module} finds no unique match (${f.reason}); see it with module_library and make the equivalent change`),
];

function report(what, r) {
  const problems = conflictLines(r);
  return [
    `${what} in your overlay, not running yet. Files: ${r.files.join(', ') || '(none: the code is here already)'}`,
    problems.length ? `To resolve before apply_changes:\n${problems.join('\n')}` : 'It merges cleanly with this session\'s code. Next: apply_changes.',
  ].join('\n');
}

export async function addModule({ id }, fs) {
  await modules.refresh();
  const r = modules.stageAdd(id, fs.id);
  return report(`Staged ${r.added.map((m) => `module ${m.id} ${m.version}`).join(', ')}`, r);
}

export const removeModule = ({ id }, fs) => report(`Staged the removal of module ${id}`, modules.stageRemove(id, fs.id));

/** Per line of `now` in `path`: whether it is module `m`'s. null: none of the file is. */
function linesOf(m, path, now) {
  if (path.startsWith(modules.rootOf(m.id))) return now.split('\n').map(() => true);
  const f = m.files[path];
  return f ? vfs.ownedLines(f.before, f.after, now) : null;
}

/** replace_in_code: find and replace over the code as the overlay has it, optionally only inside or outside a module. */
export function replaceInCode({ find, replace, module: id, scope = id ? 'inside' : 'everywhere', paths, whole_word, regex = false, dry_run = false }, fs) {
  if (!['inside', 'outside', 'everywhere'].includes(scope)) throw new Error('scope must be inside, outside or everywhere');
  if (scope !== 'everywhere' && !id) throw new Error(`scope "${scope}" needs a module`);
  const m = id ? vfs.modulesIn(fs.id).get(id) : null;
  if (id && !m) throw new Error(`module "${id}" is neither added nor staged`);
  const re = vfs.pattern(find, { regex, word: whole_word ?? (!regex && /^[\w$]+$/.test(find)) });
  const among = paths?.length ? (p) => paths.some((x) => p === x || p.startsWith(`${x.replace(/\/$/, '')}/`)) : () => true;
  const done = [], left = [];
  const files = { ...m?.files };
  let edits = m?.edits ?? [];
  for (const path of fs.list().filter(among)) {
    const now = fs.read(path);
    if (now === undefined) continue;
    const mine = m && scope !== 'everywhere' ? linesOf(m, path, now) : null;
    const allow = scope === 'inside' ? (l) => !!mine?.[l] : scope === 'outside' ? (l) => !mine?.[l] : () => true;
    const r = vfs.replaceIn(now, re, replace, { allow, regex });
    if (r.skipped.length && (scope === 'outside' || mine)) left.push(`${path}: ${r.skipped.join(', ')}`);
    if (!r.hits.length) continue;
    done.push(`${path}: ${r.hits.join(', ')}`);
    if (dry_run) continue;
    fs.write(path, r.text);
    // What the module's record says it does to this file follows, so removing or publishing it still fits.
    if (scope !== 'inside' || path.startsWith(modules.rootOf(id)) || !files[path]) continue;
    const { before, after } = files[path];
    const own = (from, to) => {
      const lines = vfs.ownedLines(from, to, to);
      return vfs.replaceIn(to, re, replace, { allow: (l) => lines[l], regex }).text;
    };
    if (after != null) files[path] = { before, after: own(before, after) };
    edits = edits.map((f) => (f.path !== path || f.delete ? f : f.create != null ? { ...f, create: own(null, f.create) } : { ...f, edits: f.edits.map((e) => ({ ...e, new_str: own(e.old_str, e.new_str) })) }));
  }
  if (m && !dry_run && edits !== m.edits && done.length) vfs.mergeInto(fs.id, [], { modules: { add: [{ ...m, files, edits }] } });
  const where = scope === 'everywhere' ? '' : ` ${scope} module ${id}`;
  if (!done.length) return `No match${where}.${left.length ? ` Matches elsewhere in those files, left alone (lines):\n${left.join('\n')}` : ''}`;
  return [
    `${dry_run ? 'Would replace' : 'Replaced'}${where} (path: lines)${dry_run ? '' : ', buffered in your overlay'}:`,
    ...done,
    left.length ? `Left alone, on the other side (path: lines):\n${left.join('\n')}` : '',
  ].filter(Boolean).join('\n');
}
