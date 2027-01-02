// Dragging blob-store assets and their folders (net/AssetsWindow.jsx rows), and reading what is dropped on the page.
// What happens to a dropped asset is up to the canvas items (app/canvas/items.js `onDrop`).
import * as blobs from '../net/blobs.js';

export const ASSET_MIME = 'application/x-redaw-asset';
// A type of its own: whoever takes ASSET_MIME expects one file.
export const FOLDER_MIME = 'application/x-redaw-asset-folder';
const MODEL_FILE_RE = /(\.(anira\.json|model\.json|onnx|tflite|pt)|(^|[._])meta\.json)$/i;

export const isAssetDrag = (e) => [...(e.dataTransfer?.types ?? [])].includes(ASSET_MIME);

// Object URLs per hash, made ahead of time: dragstart is synchronous but reading a blob is not.
const fileUrls = new Map();

export function prepareAssetDrag(hash) {
  if (fileUrls.has(hash) || !blobs.has(hash)) return;
  fileUrls.set(hash, null);
  blobs.get(hash).then(
    (file) => (file ? fileUrls.set(hash, URL.createObjectURL(file)) : fileUrls.delete(hash)),
    () => fileUrls.delete(hash),
  );
}

export function startAssetDrag(e, hash) {
  const entry = blobs.index.value[hash];
  e.dataTransfer.setData(ASSET_MIME, JSON.stringify({ hash, name: entry?.name ?? null, type: entry?.type ?? null, folder: entry?.folder ?? null }));
  // Chromium only: dropping onto the desktop / a file manager saves the file.
  const url = fileUrls.get(hash);
  if (url) {
    const name = (entry?.name || hash).replace(/[:/\\]/g, '_');
    e.dataTransfer.setData('DownloadURL', `${entry?.type || 'application/octet-stream'}:${name}:${url}`);
  }
  e.dataTransfer.effectAllowed = 'copy';
}

export function startFolderDrag(e, folder) {
  e.dataTransfer.setData(FOLDER_MIME, folder);
  e.dataTransfer.effectAllowed = 'copy';
}

export function dispose() {
  for (const url of fileUrls.values()) url && URL.revokeObjectURL(url);
  fileUrls.clear();
}

/** The dragged asset { hash, name, type, folder }, readable only in the drop event. */
export function assetOf(dataTransfer) {
  try {
    return JSON.parse(dataTransfer.getData(ASSET_MIME));
  } catch {
    return null;
  }
}

export const isReferenceDrag = (e) => isAssetDrag(e) || [...(e.dataTransfer?.types ?? [])].includes(FOLDER_MIME);

/**
 * The dragged asset or folder as text for a message to the agent (chat/prompt.js explains it there), or null; readable only
 * in the drop event. Names aren't unique, so an asset has the start of its id too, as the Assets window shows it.
 */
export function referenceOf(dataTransfer) {
  const folder = dataTransfer.getData(FOLDER_MIME);
  if (folder) return `[asset folder ${JSON.stringify(folder)}]`;
  const a = assetOf(dataTransfer);
  if (!a?.hash) return null;
  const path = [a.folder, a.name].filter(Boolean).join('/');
  return `[asset ${path ? `${JSON.stringify(path)} ` : ''}${a.hash.slice(0, 15)}]`;
}

export const isModelFile = (name) => !!name && MODEL_FILE_RE.test(name);

/**
 * The model an asset file belongs to: the complete files sharing its name's stem (decode.onnx -> decode.*). When the
 * dragged file was stored as part of a model bundle (blobs.put's `bundle` option, set by storeModel), siblings are taken
 * from that bundle only — so two models that share the conventional filenames don't get mixed into one chimeric model.
 * Files without a bundle tag (or a name no tagged sibling has) fall back to those of the dragged file's own folder first,
 * then by `added`-closeness to the dragged entry, which is robust to peer fetches resetting `added` per blob. The dragged
 * hash always wins its own name.
 */
export async function modelFilesFor(hash) {
  const idx = blobs.index.value;
  const dragged = idx[hash];
  const name = dragged?.name;
  if (!name || !MODEL_FILE_RE.test(name)) throw new Error('not a model file');
  const stem = name.replace(MODEL_FILE_RE, '');
  const folder = dragged.folder ?? null;
  const bundle = dragged.bundle ?? null;
  const at = dragged.added ?? 0;
  const isSibling = (e) =>
    e.complete && e.name && MODEL_FILE_RE.test(e.name) && e.name.replace(MODEL_FILE_RE, '') === stem;
  const byName = new Map();
  // Prefer the dragged file's own model bundle: its files were stored together, so each name
  // resolves to one blob. (At most one entry per name per bundle, so the last one wins is fine.)
  const bundleResolved = new Set();
  if (bundle) for (const [h, e] of Object.entries(idx)) if (e.bundle === bundle && isSibling(e)) {
    byName.set(e.name, { h, e });
    bundleResolved.add(e.name);
  }
  // Names without a bundle match fall back to folder proximity, then added-closeness to the dragged
  // entry. Models land as a batch, so a sibling of the same model is closest in `added`; a
  // peer-fetched file (which resets `added`) can't outrun a same-model sibling via a newer stamp.
  const near = (h, e) => (h === hash ? 2 : (e.folder ?? null) === folder ? 1 : 0);
  for (const [h, e] of Object.entries(idx)) {
    if (!isSibling(e) || bundleResolved.has(e.name)) continue;
    const prev = byName.get(e.name);
    if (!prev || (near(h, e) - near(prev.h, prev.e) || Math.abs(prev.e.added - at) - Math.abs(e.added - at)) > 0)
      byName.set(e.name, { h, e });
  }
  // Without a meta file of that name, a general one (export_meta.json) from its folder
  if (folder && ![...byName.keys()].some((n) => isMeta({ name: n }))) {
    const general = Object.entries(idx).find(([, e]) => e.complete && e.name && e.folder === folder && isMeta(e) && !/\.meta\.json$/i.test(e.name));
    if (general) byName.set(general[1].name, { h: general[0], e: general[1] });
  }
  const files = new Map();
  for (const [n, { h }] of byName) files.set(n, await blobs.get(h));
  return { files, name: stem };
}

const isConfig = (f) => /\.(anira|model)\.json$/i.test(f.name);
const isMeta = (f) => /(^|[._])meta\.json$/i.test(f.name);
const stemOf = (name) => name.replace(MODEL_FILE_RE, '');
const fileName = (path) => String(path).split(/[\\/]/).pop();

/** The model files a config (the text of an *.anira.json or *.model.json) names, without their folders. */
function weightsIn(text) {
  const doc = JSON.parse(text), named = doc.inference_config ? [doc.inference_config.model_data].flat().map((m) => m?.model_path) : (doc.models ?? []).map((m) => m?.path);
  return [...new Set(named.filter((p) => typeof p === 'string' && p).map(fileName))];
}

/**
 * The models among files (File, with `folder`): one for each config. Its weights are what the config names, or else what shares
 * its name; its meta file the one that shares its name, or a general one (export_meta.json) in its folder. Files in the config's
 * folder come first, then those elsewhere. Two models can share files.
 * -> [{ name, config: File, files: Map name -> File, error? }]; `error`: why it can't be run as it is
 */
export async function modelsIn(files) {
  const configs = files.filter(isConfig);
  return Promise.all(configs.map(async (config) => {
    const stem = stemOf(config.name), here = files.filter((f) => f.folder === config.folder);
    const find = (ok) => here.find(ok) ?? files.find(ok);
    const alone = configs.filter((f) => f.folder === config.folder).length === 1;
    const model = { name: stem, config, files: new Map([[config.name, config]]) };
    try {
      let names = weightsIn(await config.text());
      if (!names.length) names = files.filter((f) => stemOf(f.name) === stem && isModelFile(f.name) && !/\.json$/i.test(f.name)).map((f) => f.name);
      const missing = names.filter((n) => {
        const f = find((x) => x.name === n);
        if (f) model.files.set(n, f);
        return !f;
      });
      if (missing.length) model.error = `${missing.join(', ')} isn't there`;
      if (!names.length) model.error = 'its config names no model file';
    } catch (e) {
      model.error = `its config can't be read (${e.message})`;
    }
    const general = (f) => isMeta(f) && (alone || !/\.meta\.json$/i.test(f.name));
    const meta = here.find((f) => isMeta(f) && stemOf(f.name) === stem) ?? here.find(general) ?? files.find((f) => isMeta(f) && stemOf(f.name) === stem);
    if (meta) model.files.set(meta.name, meta);
    return model;
  }));
}

/**
 * Reads a drop (folders with all that is in them, or loose files) into Map<name, File> and a name for the model. A file from
 * a folder has `folder`, its path from (and with) the dropped one: 'drums/kicks'. If a name comes twice, the later file's
 * key is its path ('drums/snares/1.wav'); its `name` stays '1.wav'. Hidden files and folders in a folder are skipped.
 */
export async function readDrop(dataTransfer) {
  // Entries must be taken synchronously, inside the drop event.
  const entries = [...dataTransfer.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  const files = new Map();
  let folder = null;
  const fileOf = (entry) => new Promise((res, rej) => entry.file(res, rej));
  const readAll = async (dir) => {
    const reader = dir.createReader();
    const out = [];
    for (let batch; (batch = await new Promise((res, rej) => reader.readEntries(res, rej))).length; ) out.push(...batch);
    return out;
  };
  const add = (f, path) => {
    if (path) f.folder = path;
    const long = path ? `${path}/${f.name}` : f.name;
    let key = files.has(f.name) ? long : f.name;
    for (let n = 2; files.has(key); n++) key = `${long} (${n})`;
    files.set(key, f);
  };
  const walk = async (dir, path) => {
    for (const c of await readAll(dir)) {
      if (c.name.startsWith('.')) continue; // .DS_Store, .git
      if (c.isDirectory) await walk(c, `${path}/${c.name}`);
      else add(await fileOf(c), path);
    }
  };
  for (const e of entries) {
    if (e.isFile) add(await fileOf(e));
    else if (e.isDirectory) {
      folder ??= e.name;
      await walk(e, e.name);
    }
  }
  if (!entries.length) for (const f of dataTransfer.files) add(f);
  return { files, name: folder };
}
