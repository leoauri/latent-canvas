// Handles on the top edge of clips that have stretching on: dragging one stretches what is between it and the next
// ones, or the ends of the data.
import { act } from '../../net/shared.js';
import { view } from '../../app/canvas/view.js';
import { xToTime } from '../timeline/axis.js';
import { bringToFront, clips, heightOf, selection, skipOf, sourceOf, stretches, updateClip, warpOf } from './store.js';
import { boxOf, handlesOf, HANDLE } from './draw.js';

const MIN_HEIGHT = 24; // px a clip has to be high on the screen for its handles to take presses
const ABOVE = 7, BELOW = 5, BESIDE = 3; // px around the edge where a handle can be placed
const SNAP = 6; // px from a clip's end within which a new handle goes exactly on it

/** The clip whose top edge or handle is under p, and the index of the handle (-1: none), or null. */
export function handleAt(p) {
  const v = view.peek();
  for (const c of [...clips.peek()].reverse()) {
    const b = boxOf(c, v);
    if (c.recording || !c.length || b.h < MIN_HEIGHT || !stretches(c)) {
      if (p.sx >= b.x && p.sx <= b.x + b.w && p.sy >= b.y && p.sy <= b.y + b.h) return null;
      continue;
    }
    let index = -1, nearest = HANDLE.half * b.h;
    if (p.sy >= b.y - HANDLE.up * b.h && p.sy <= b.y + HANDLE.down * b.h)
      for (const h of handlesOf(c, b)) {
        const d = Math.abs(h.x - p.sx);
        if (d <= nearest) ((index = h.index), (nearest = d));
      }
    if (index >= 0) return { c, b, index };
    if (p.sx < b.x - BESIDE || p.sx > b.x + b.w + BESIDE || p.sy < b.y - ABOVE || p.sy > b.y + b.h) continue;
    return p.sy > b.y + BELOW ? null : { c, b, index };
  }
  return null;
}

/** The gesture of a press at p on what handleAt found: places a handle, or takes the one there. A click on one removes it. */
export function dragHandle({ c, b, index }, p) {
  const placed = index < 0, start = skipOf(c), end = start + c.length;
  if (!selection.peek().includes(c.id)) selection.value = [c.id]; // handles beyond the edges only show on selected clips
  bringToFront([c.id]);
  // Says that stretching is on: once its last handle is gone, a clip that only had a warp would count as off.
  // The clip grows to reach a handle at place `at`.
  const put = (warp, at = start) => {
    const skip = Math.min(start, Math.floor(at));
    updateClip(c.id, { warp, stretch: true, t: c.t + (skip - start) / c.rate, skip, length: Math.max(end, Math.ceil(at)) - skip });
  };
  let warp = warpOf(c) ?? [];
  if (placed) {
    const x = p.sx - b.x, edge = x < b.w / 2 ? start : end;
    const snaps = Math.min(x, b.w - x) < SNAP && !warp.some((m) => m.at === edge);
    const at = snaps ? edge : start + Math.max(0, Math.min(1, x / b.w)) * c.length, handle = { at, from: sourceOf(c, at) };
    warp = [...warp, handle].sort((x, y) => x.at - y.at);
    index = warp.indexOf(handle);
    act('add stretch handle', () => put(warp));
  }
  const lo = warp[index - 1]?.at ?? -Infinity, hi = warp[index + 1]?.at ?? Infinity, gap = Math.min(1, (hi - lo) / 4);
  let moving = false;
  return {
    move(q) {
      if (!moving && Math.abs(q.sx - p.sx) < 3) return;
      moving = true;
      let at = Math.max(lo + gap, Math.min(hi - gap, warp[index].at + xToTime(q.x - p.x) * c.rate));
      const whole = Math.round(at); // clips end on whole vectors
      const { from } = warp[index], outermost = from <= 0 || from >= c.data.length / c.dim;
      if ((at < start || at > end || outermost) && whole > lo && whole < hi) at = whole;
      put(warp.map((m, i) => (i === index ? { ...m, at } : m)), at);
    },
    up() {
      if (moving || placed) return;
      const rest = warp.filter((_, i) => i !== index);
      act('remove stretch handle', () => put(rest.length ? rest : undefined));
    },
    cancel: () => (moving || placed) && updateClip(c.id, { warp: c.warp, stretch: c.stretch, t: c.t, skip: c.skip, length: c.length }),
  };
}

/** For the hint line, as a list: how to stretch, when any of `list` can be. */
export function stretchHint(list) {
  const on = list.filter(stretches);
  if (!on.length) return [];
  return [on.some((c) => heightOf(c) * view.value.zoom >= MIN_HEIGHT) ? 'Top edge: stretch' : 'Zoom in to stretch'];
}

/** The entry in the clips' menu. Turned off, a clip keeps its warp for the next time. */
export const stretchEntry = {
  label: 'Clip stretching',
  title: 'Click the top edge of the clip to place a handle, drag handles to stretch, click one to remove it. Zoom in first if the clip is low.',
  checked: (list) => (list.every(stretches) ? true : list.some(stretches) ? 'mixed' : false),
  run(list) {
    const stretch = !list.every(stretches);
    act(`turn clip stretching ${stretch ? 'on' : 'off'}`, () => list.forEach((c) => updateClip(c.id, { stretch })));
  },
};
