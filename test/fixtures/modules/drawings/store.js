// Shared drawings: the document holds each one's place and the hash of its points, the asset store the points.
import { persist } from '@live/runtime';
import { shared, act } from '../../net/shared.js';
import * as blobs from '../../net/blobs.js';

export const drawings = persist('drawings', []); // { id, x, y, length, points: Float32Array [x0, y0, x1, …] }

const hashes = persist('drawings.hashes', () => new WeakMap()).value; // points -> hash
const loaded = persist('drawings.loaded', () => new Map()).value; // hash -> Promise<points>
const storing = new WeakSet();
async function store(d) {
  if (hashes.has(d.points) || storing.has(d.points)) return;
  storing.add(d.points);
  const { buffer, byteOffset, byteLength } = d.points;
  const hash = await blobs.put(new Uint8Array(buffer, byteOffset, byteLength), { name: `drawing ${d.id}.f32` });
  hashes.set(d.points, hash);
  loaded.set(hash, Promise.resolve(d.points));
  drawings.value = [...drawings.peek()]; // can be shared now
}
function load(hash, name) {
  if (!loaded.has(hash))
    loaded.set(
      hash,
      (async () => {
        const points = new Float32Array(await ((await blobs.get(hash)) ?? (await blobs.ensure(hash, { name }))).arrayBuffer());
        hashes.set(points, hash);
        return points;
      })().catch((e) => (loaded.delete(hash), Promise.reject(e))),
    );
  return loaded.get(hash);
}

const offs = [
  shared('drawings', drawings, {
    kind: 'list',
    label: 'edit drawings',
    keepLocal: (d) => !hashes.has(d.points),
    valid: (d) => Number.isFinite(d?.x) && Number.isFinite(d.y) && Number.isInteger(d.length) && d.length >= 0 && typeof d.hash === 'string',
    encode: ({ points, ...d }) => ({ ...d, hash: hashes.get(points) }),
    decode: ({ hash, ...d }, prev) => (prev && hashes.get(prev.points) === hash ? { ...d, points: prev.points } : load(hash, `drawing ${d.id}.f32`).then((points) => ({ ...d, points }))),
  }),
  drawings.subscribe((list) => list.forEach((d) => store(d).catch((e) => console.warn('drawings: storing failed', e)))),
];

export function addDrawing({ id = crypto.randomUUID(), x = 0, y = 0, points }) {
  act('add drawing', () => (drawings.value = [...drawings.peek(), { id, x, y, length: points.length, points }]));
  return id;
}
export const updateDrawing = (id, patch) => (drawings.value = drawings.peek().map((d) => (d.id === id ? { ...d, ...patch } : d)));
export const removeDrawing = (id) => act('remove drawing', () => (drawings.value = drawings.peek().filter((d) => d.id !== id)));

export const dispose = () => offs.forEach((off) => off());
