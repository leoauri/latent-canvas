// The module library on disk: modules/<id>/ next to live/ (modules/README.md describes the format).
// Read here for the page (vite/live-plugin.js) and by the tests.
import fs from 'node:fs/promises';
import path from 'node:path';

const TEXT_EXT = /\.(jsx?|tsx?|mjs|css|json|md|txt|html|svg)$/i;
const ID = /^[a-z0-9][a-z0-9-]*$/;
const NOT_CODE = new Set(['module.json', 'edits.json', 'README.md']);

async function walk(dir, rel = '') {
  const out = [];
  for (const e of await fs.readdir(path.join(dir, rel), { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue;
    const p = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await walk(dir, p)));
    else if (e.isFile() && TEXT_EXT.test(e.name) && !NOT_CODE.has(p) && !p.startsWith('test/')) out.push(p);
  }
  return out.sort();
}

async function readModule(dir, id) {
  if (!ID.test(id)) throw new Error('the folder name must be lower-case letters, digits and dashes');
  const json = async (name) => {
    const text = await fs.readFile(path.join(dir, name), 'utf8').catch((e) => (e.code === 'ENOENT' ? null : Promise.reject(e)));
    if (text == null) return null;
    try {
      return JSON.parse(text);
    } catch (e) {
      throw new Error(`${name}: ${e.message}`);
    }
  };
  const m = await json('module.json');
  if (!m) throw new Error('module.json is missing');
  for (const k of ['name', 'description', 'version']) if (typeof m[k] !== 'string' || !m[k].trim()) throw new Error(`module.json: "${k}" must be a non-empty string`);
  const requires = m.requires ?? [];
  if (!Array.isArray(requires) || !requires.every((r) => ID.test(r))) throw new Error('module.json: "requires" must be a list of module ids');
  const files = await Promise.all((await walk(dir)).map(async (p) => ({ path: p, source: await fs.readFile(path.join(dir, p), 'utf8') })));
  const edits = (await json('edits.json')) ?? [];
  if (!Array.isArray(edits)) throw new Error('edits.json must be a list');
  if (!files.length && !edits.length) throw new Error('it has no files and no edits');
  return { id, name: m.name, description: m.description, version: m.version, requires, local: m.local === true, files, edits };
}

/** Every module under `dirs`, by id: { id, name, description, version, requires, local, files, edits } or, if unreadable, { id, error }. */
export async function readLibrary(dirs) {
  const out = new Map();
  for (const dir of dirs) {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue;
      out.set(e.name, await readModule(path.join(dir, e.name), e.name).catch((err) => ({ id: e.name, error: err.message })));
    }
  }
  return [...out.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
}
