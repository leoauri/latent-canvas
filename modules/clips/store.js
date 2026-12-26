// Clips: sequences of latent vectors over time, each at its own rate. Shared: the document holds a clip's
// place and the hash of its vectors, the asset store the vectors, fetched from peers when missing.
import { persist } from '@live/runtime';
import { shared } from '../../net/shared.js';
import * as blobs from '../../net/blobs.js';
import * as db from '../../lib/db.js';
import { view } from '../../app/canvas/view.js';

const NEW_HEIGHT = 10; // px on the screen of whoever adds the clip; from then on it zooms with the canvas
/** World height a clip added now gets. */
export const newHeight = () => NEW_HEIGHT / view.peek().zoom;
/** A clip's world height (clips from version 1.0 have none of their own). */
export const heightOf = (c) => c.h ?? NEW_HEIGHT;
/** How many of its vectors are hidden before the first one that shows. */
export const skipOf = (c) => c.skip ?? 0;
export const LATENT_TYPE = 'application/x-redaw-latents';

/**
 * @typedef {object} Clip
 * @property {string} id
 * @property {number} t       start, seconds
 * @property {number} y       world y of the top edge
 * @property {number} [h]     world height: see heightOf
 * @property {number} rate    vectors per second
 * @property {number} dim     numbers per vector
 * @property {number} length  vectors that show and play
 * @property {number} [skip]  vectors of the data hidden before those (0 when missing)
 * @property {Float32Array} data  all its vectors, one after the other, also those trimmed off either end.
 *   Never changed in place: a clip with other vectors gets a new array
 * @property {boolean} [recording]  still growing: stays on this page, and isn't played, until this is gone
 */

/** @type {import('@preact/signals').Signal<Clip[]>} back to front */
export const clips = persist('clips', []);
/** Ids of the selected clips, this page's own. The last one is the primary. */
export const selection = persist('clips.selection', []);

const hashes = persist('clips.hashes', () => new WeakMap()).value; // data -> hash
const loaded = persist('clips.loaded', () => new Map()).value; // hash -> Promise<data>
const storing = new WeakSet();
async function store(c) {
  if (c.recording || hashes.has(c.data) || storing.has(c.data)) return;
  storing.add(c.data);
  try {
    const { buffer, byteOffset, byteLength } = c.data;
    const hash = await blobs.put(new Uint8Array(buffer, byteOffset, byteLength), { name: `clip ${c.id}.f32`, type: LATENT_TYPE });
    hashes.set(c.data, hash);
    loaded.set(hash, Promise.resolve(c.data));
    clips.value = [...clips.peek()]; // can be shared now
  } catch (e) {
    storing.delete(c.data); // tried again with the next change
    console.warn(`clips: storing ${c.id} failed`, e);
  }
}
function load(hash, name) {
  if (!loaded.has(hash))
    loaded.set(
      hash,
      (async () => {
        const data = new Float32Array(await ((await blobs.get(hash)) ?? (await blobs.ensure(hash, { name }))).arrayBuffer());
        hashes.set(data, hash);
        return data;
      })().catch((e) => (loaded.delete(hash), Promise.reject(e))),
    );
  return loaded.get(hash);
}

const isShape = (c) => [c?.t, c?.y, heightOf(c ?? {})].every(Number.isFinite) && heightOf(c) > 0 && Number.isFinite(c.rate) && c.rate > 0 && Number.isInteger(c.dim) && c.dim > 0 && c.dim <= 4096;
const total = (c) => c.data.length / c.dim;
// Two peers trimming opposite edges at once can add up to more than there is.
const within = (c) => (skipOf(c) + c.length > total(c) ? { ...c, length: Math.max(0, total(c) - skipOf(c)) } : c);
const offs = [
  shared('clips', clips, {
    kind: 'list',
    label: 'edit clips',
    keepLocal: (c) => c.recording || !hashes.has(c.data),
    valid: (c) => isShape(c) && Number.isInteger(c.length) && c.length >= 0 && Number.isInteger(skipOf(c)) && skipOf(c) >= 0 && typeof c.dataHash === 'string',
    encode: ({ data, recording, ...c }) => ({ ...c, dataHash: hashes.get(data) }),
    decode: ({ dataHash, ...c }, prev) => {
      if (prev && hashes.get(prev.data) === dataHash) return within({ ...c, data: prev.data });
      return load(dataHash, `clip ${c.id}.f32`).then((data) => {
        if (data.length >= c.length * c.dim) return within({ ...c, data });
        console.warn(`clips: ${c.id} is left out: its file is shorter than it says`);
        return null;
      });
    },
  }),
  clips.subscribe((list) => list.forEach(store)),
  db.sync(selection, 'clips.selection', { hydrate: (v) => (Array.isArray(v) ? v : []) }),
];
export const dispose = () => offs.forEach((off) => off());

export const duration = (c) => c.length / c.rate;
export const clipById = (id) => clips.value.find((c) => c.id === id) ?? null;

const fitted = (c) => {
  if (!isShape(c) || !(c.data instanceof Float32Array)) throw new Error('a clip needs { t, y, rate, dim, data: Float32Array }');
  if (c.data.length % c.dim) throw new Error(`${c.data.length} numbers don't divide into vectors of ${c.dim}`);
  const { skip, ...rest } = c;
  return { ...rest, length: c.data.length / c.dim };
};
/** Adds a clip { t, y, h?, rate, dim, data } on top; its length follows from the data. Returns it. */
export function addClip({ id = crypto.randomUUID(), t = 0, y = 0, h = newHeight(), ...rest }) {
  const clip = fitted({ ...rest, id, t, y, h });
  clips.value = [...clips.peek(), clip];
  return clip;
}
export const updateClip = (id, patch) => void (clips.value = clips.peek().map((c) => (c.id === id ? (patch.data || patch.dim ? fitted : (x) => x)({ ...c, ...patch }) : c)));
/** Moves the 'start' or 'end' edge of a clip dt seconds from where it is in `was`, by whole vectors, as far as its data goes. */
export function trimClip(was, edge, dt) {
  const skip = skipOf(was), end = skip + was.length, by = Math.round(dt * was.rate);
  if (edge === 'end') return updateClip(was.id, { length: Math.max(skip + 1, Math.min(total(was), end + by)) - skip });
  const first = Math.max(0, Math.min(end - 1, skip + by));
  updateClip(was.id, { t: was.t + (first - skip) / was.rate, skip: first, length: end - first });
}
export function removeClips(ids) {
  const gone = new Set(ids);
  clips.value = clips.peek().filter((c) => !gone.has(c.id));
  if (selection.peek().some((id) => gone.has(id))) selection.value = selection.peek().filter((id) => !gone.has(id));
}
/** Puts each clip in `from` ({ id: { t, y } }) at that place plus dt seconds and dy, in one change. */
export const moveClips = (from, dt, dy) => void (clips.value = clips.peek().map((c) => (from[c.id] ? { ...c, t: from[c.id].t + dt, y: from[c.id].y + dy } : c)));
/**
 * Copies clips `ids` (not ones still recording), dt seconds later (default: the time they span, so that
 * the copies follow right after), on top, and selects the copies. Returns them. They share the vectors.
 */
export function duplicateClips(ids, dt) {
  const src = clips.peek().filter((c) => ids.includes(c.id) && !c.recording);
  if (!src.length) return [];
  dt ??= Math.max(...src.map((c) => c.t + duration(c))) - Math.min(...src.map((c) => c.t));
  const copies = src.map((c) => ({ ...c, id: crypto.randomUUID(), t: c.t + dt }));
  clips.value = [...clips.peek(), ...copies];
  selection.value = copies.map((c) => c.id);
  return copies;
}
/** Moves clips `ids` to the top, keeping their order among themselves. */
export function bringToFront(ids) {
  const list = clips.peek(), front = list.filter((c) => ids.includes(c.id));
  if (front.every((c, i) => list[list.length - front.length + i] === c)) return;
  clips.value = [...list.filter((c) => !ids.includes(c.id)), ...front];
}
