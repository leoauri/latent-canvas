// Dragging blob-store assets (net/AssetsWindow.jsx rows), and reading what is dropped on the page.
// What happens to a dropped asset is up to the canvas items (app/canvas/items.js `onDrop`).
import * as blobs from '../net/blobs.js';

export const ASSET_MIME = 'application/x-redaw-asset';
const MODEL_FILE_RE = /\.(anira\.json|model\.json|meta\.json|onnx|tflite|pt)$/i;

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
  e.dataTransfer.setData(ASSET_MIME, JSON.stringify({ hash, name: entry?.name ?? null, type: entry?.type ?? null }));
  // Chromium only: dropping onto the desktop / a file manager saves the file.
  const url = fileUrls.get(hash);
  if (url) {
    const name = (entry?.name || hash).replace(/[:/\\]/g, '_');
    e.dataTransfer.setData('DownloadURL', `${entry?.type || 'application/octet-stream'}:${name}:${url}`);
  }
  e.dataTransfer.effectAllowed = 'copy';
}

export function dispose() {
  for (const url of fileUrls.values()) url && URL.revokeObjectURL(url);
  fileUrls.clear();
}

/** The dragged asset { hash, name, type }, readable only in the drop event. */
export function assetOf(dataTransfer) {
  try {
    return JSON.parse(dataTransfer.getData(ASSET_MIME));
  } catch {
    return null;
  }
}

export const isModelFile = (name) => !!name && MODEL_FILE_RE.test(name);

/** The model an asset file belongs to: the complete files sharing its name's stem (decode.onnx -> decode.*). */
export async function modelFilesFor(hash) {
  const idx = blobs.index.value;
  const name = idx[hash]?.name;
  if (!name || !MODEL_FILE_RE.test(name)) throw new Error('not a model file');
  const stem = name.replace(MODEL_FILE_RE, '');
  const byName = new Map();
  for (const [h, e] of Object.entries(idx)) {
    if (!e.complete || !e.name || !MODEL_FILE_RE.test(e.name) || e.name.replace(MODEL_FILE_RE, '') !== stem) continue;
    const prev = byName.get(e.name);
    if (!prev || h === hash || (prev.h !== hash && e.added > prev.e.added)) byName.set(e.name, { h, e });
  }
  const files = new Map();
  for (const [n, { h }] of byName) files.set(n, await blobs.get(h));
  return { files, name: stem };
}

/** Reads a drop (a folder or loose files) into Map<name, File> and a name for the model. */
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
  for (const e of entries) {
    if (e.isFile) files.set(e.name, await fileOf(e));
    else if (e.isDirectory) {
      folder ??= e.name;
      for (const c of await readAll(e)) if (c.isFile) files.set(c.name, await fileOf(c)); // the folder's own files only
    }
  }
  if (!entries.length) for (const f of dataTransfer.files) files.set(f.name, f);
  return { files, name: folder };
}
