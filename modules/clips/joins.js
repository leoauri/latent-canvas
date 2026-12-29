// Which clips play on from one another: where one starts exactly where another ends, in the same lane, the stream of
// vectors goes on in the same voice, so that a model gets no `end` and keeps its state (playback.js).
//
//   const off = keepClipsApart('mine', (a, b) => modelOf(a) !== modelOf(b));   export const dispose = off;
//
// a, b: two such clips, b right after a. While the function returns true for them, b gets a voice of its own. It is asked
// when the playhead gets to b, so it can go by anything there is then. Nothing is registered here.
import { logs } from '@live/runtime';
import { registry } from '../../lib/registry.js';
import { duration, heightOf, skipOf } from './store.js';

const apart = registry('clips.apart');
export const keepClipsApart = (id, fn) => apart.add(id, { apart: fn });

/** Seconds two times can differ and still be the same one: what adding up floats gets wrong, not what anyone can place. A
 *  twentieth of an audio sample; a vector lasts hundreds or thousands of samples. */
export const SAME = 1e-6;
/** Whether a clip sends anything when the playhead gets to it. */
export const plays = (c) => !c.recording && !c.muted && c.length > 0;

function touch(a, b) {
  const h = heightOf(a), eps = h * SAME; // y and h are sums of floats too
  return a !== b && Math.abs(a.t + duration(a) - b.t) < SAME && a.rate === b.rate && a.dim === b.dim && Math.abs(a.y - b.y) < eps && Math.abs(h - heightOf(b)) < eps;
}
const mayJoin = (a, b) =>
  !apart.all().some((x) => {
    try {
      return x.apart(a, b);
    } catch (e) {
      logs.reportError(e, `keepClipsApart ${x.id}`);
      return true;
    }
  });

/**
 * Map: clip id -> the clip it plays on from. Each clip has at most one before and one after it. Where several could be, two
 * parts of the same data that follow each other (a split) belong together, and then the lowest ids: the same on every page.
 */
export function joins(clips) {
  const list = clips.filter(plays).sort((a, b) => a.t - b.t), pairs = [];
  for (const a of list) {
    const end = a.t + duration(a);
    let lo = 0, hi = list.length; // the first one that doesn't start before a's end
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid].t <= end - SAME) lo = mid + 1;
      else hi = mid;
    }
    for (; lo < list.length && list[lo].t < end + SAME; lo++) {
      const b = list[lo];
      if (touch(a, b) && mayJoin(a, b)) pairs.push({ a, b, split: a.data === b.data && skipOf(b) === skipOf(a) + a.length });
    }
  }
  const order = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
  pairs.sort((p, q) => q.split - p.split || order(p.a.id, q.a.id) || order(p.b.id, q.b.id));
  const before = new Map(), taken = new Set();
  for (const { a, b } of pairs) {
    if (taken.has(a.id) || before.has(b.id)) continue;
    taken.add(a.id);
    before.set(b.id, a);
  }
  return before;
}
