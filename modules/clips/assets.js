// A latent file from the assets as a clip. The file is only numbers: how many make a vector, and how many
// vectors a second, is known from the clips that use it, in any session on this machine.
import * as blobs from '../../net/blobs.js';
import * as session from '../../net/session.js';
import * as history from '../../net/history.js';
import { repo } from '../../net/docs.js';
import { LATENT_TYPE } from './store.js';

export const isLatents = (asset) => asset?.type === LATENT_TYPE || /^clip .*\.f32$/.test(asset?.name ?? ''); // fetched from a peer, it has no type

function shapeIn(doc, hash) {
  // 'timeline.clips': sessions from before modules (git tag pre-modules).
  for (const key of ['clips', 'timeline.clips'])
    for (const c of Object.values(doc?.state?.[key]?.items ?? {}))
      if (String(c?.dataHash?.val ?? c?.dataHash) === hash && c.dim > 0 && c.rate > 0) return { dim: Number(c.dim), rate: Number(c.rate) };
  return null;
}
async function shapeOf(hash) {
  const h = session.handle.peek();
  const now = shapeIn(h?.doc(), hash);
  if (now) return now;
  for (const e of [...history.entries.peek()].reverse()) {
    try {
      const was = shapeIn(h.view(e.before).doc(), hash); // a clip deleted since
      if (was) return was;
    } catch {}
  }
  for (const s of session.sessions.peek()) {
    if (s.doc === session.currentDoc.peek()) continue;
    try {
      const other = await repo.find(s.doc, { allowableStates: ['ready', 'unavailable'] });
      const found = other.isReady() && shapeIn(other.doc(), hash);
      if (found) return found;
    } catch {}
  }
  return null;
}

/** { rate, dim, data } of the latent file `hash`, for addClip. */
export async function readLatents(hash) {
  const shape = await shapeOf(hash);
  if (!shape) throw new Error('no session here says what dimensions and rate this file has');
  const file = await blobs.get(hash);
  if (!file) throw new Error('the file is not complete in this browser');
  return { ...shape, data: new Float32Array(await file.arrayBuffer()) };
}
