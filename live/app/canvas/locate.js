// Lets guides (ui/guide) point at things drawn on the canvas, which are no DOM elements: a target
// { canvas: '<item id>', find?: '<what>' } becomes a "spot", which guides treat like an element. Where it is comes from
// the item's `locate` or `bounds` (items.js), asked again each time, so a spot follows what moves.
// Registered rather than imported by the guide: published changes depend on the guide, and must not depend on the canvas.
import { registry } from '../../lib/registry.js';
import { busyNow } from '../../lib/busy.js';
import { view, toScreen } from './view.js';
import { canvasItems } from './items.js';

const MIN = 14; // px: something smaller still gets a ring around this much
const PEEK = 24; // px of something that must show for it to count as in view
const EDGE = 24; // px kept free around something brought into view
const COVERS = '[data-window], .minimap, .net-pills > *, .preview-banner'; // what lies over the canvas

const isRect = (r) => [r?.x, r?.y, r?.w, r?.h].every(Number.isFinite) && r.w >= 0 && r.h >= 0;
const surface = () => document.querySelector('.canvas-surface');

/** Where a target is now: its world rectangle, or a string saying why there is none. */
function find({ canvas: id, find: what }) {
  const items = canvasItems();
  const item = items.find((i) => i.id === id);
  if (!item) return `no canvas item "${id}" (there are: ${items.map((i) => i.id).join(', ') || 'none'})`;
  const call = what === undefined ? 'bounds()' : `locate(${JSON.stringify(what)})`;
  try {
    if (what === undefined) return (item.bounds?.() ?? []).find(isRect) ?? `canvas item "${id}" has nothing on the canvas (no bounds)`;
    if (!item.locate) return `canvas item "${id}" can't locate single things (it has no locate; leave out find for its first one)`;
    const r = item.locate(what);
    return isRect(r) ? r : r ? `canvas item "${id}": ${call} gave no rectangle { x, y, w, h }` : `canvas item "${id}": ${call} found nothing`;
  } catch (e) {
    return `canvas item "${id}": ${call} threw: ${e?.message || e}`;
  }
}

const box = (left, top, right, bottom) => ({ left, top, right, bottom, width: right - left, height: bottom - top });
/** A world rectangle on the page (px), at least MIN wide and high. */
function onPage(r) {
  const c = surface().getBoundingClientRect(), v = view.peek();
  const [x0, y0] = toScreen(r.x, r.y, v), [x1, y1] = toScreen(r.x + r.w, r.y + r.h, v);
  const dx = Math.max(0, MIN - (x1 - x0)) / 2, dy = Math.max(0, MIN - (y1 - y0)) / 2;
  return box(c.left + x0 - dx, c.top + y0 - dy, c.left + x1 + dx, c.top + y1 + dy);
}
/** The part of it on the canvas area; without size when out of view. */
function inView(b) {
  const c = surface().getBoundingClientRect();
  const s = box(Math.max(b.left, c.left), Math.max(b.top, c.top), Math.min(b.right, c.right), Math.min(b.bottom, c.bottom));
  return s.width > 0 && s.height > 0 ? s : box(0, 0, 0, 0);
}

/** The spot of a target: { el } or, when it isn't there, { note }. */
function spot(target) {
  const r = find(target);
  if (typeof r === 'string') return { note: r };
  if (!surface()) return { note: 'there is no canvas on the page' };
  const now = () => (surface() ? find(target) : '');
  const el = {
    target,
    get isConnected() {
      return typeof now() !== 'string';
    },
    getBoundingClientRect() {
      const w = now();
      return typeof w === 'string' ? box(0, 0, 0, 0) : inView(onPage(w));
    },
    /** Whether a press is on it. */
    pressed(e) {
      if (!e.target.closest?.('.canvas') || e.target.closest('.minimap')) return false;
      const b = el.getBoundingClientRect();
      return b.width > 0 && e.clientX >= b.left && e.clientX <= b.right && e.clientY >= b.top && e.clientY <= b.bottom;
    },
  };
  return { el };
}

const held = new Set(); // pointers that are down: the view must not move under a drag
const onDown = (e) => held.add(e.pointerId);
const onUp = (e) => held.delete(e.pointerId);

const meet = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/**
 * Brings spots into view when one isn't (off the edge, or under a window): all of them if they fit, else the first.
 * Pans as little as it can, to a place nothing covers if there is one. Not while something plays or is dragged.
 */
function reveal(spots) {
  if (!spots.length || !surface() || held.size || busyNow()) return;
  const area = surface().getBoundingClientRect();
  const covers = [...document.querySelectorAll(COVERS)].map((el) => el.getBoundingClientRect()).filter((r) => r.width && meet(r, area));
  const shows = (b) => {
    const s = inView(b), x = s.left + s.width / 2, y = s.top + s.height / 2;
    return s.width >= Math.min(PEEK, b.width) && s.height >= Math.min(PEEK, b.height) && !covers.some((c) => x > c.left && x < c.right && y > c.top && y < c.bottom);
  };
  const boxes = spots.map((s) => find(s.target)).filter(isRect).map(onPage);
  if (!boxes.length || boxes.every(shows)) return;
  const free = box(area.left + EDGE, area.top + EDGE, area.right - EDGE, area.bottom - EDGE);
  let b = box(...['left', 'top'].map((k) => Math.min(...boxes.map((r) => r[k]))), ...['right', 'bottom'].map((k) => Math.max(...boxes.map((r) => r[k]))));
  if (b.width > free.width || b.height > free.height) {
    if (shows(boxes[0])) return;
    b = boxes[0];
  }
  // How far to move along one axis: to the nearest edge, or so that something bigger than the area fills it.
  const nearest = (a0, a1, lo, hi) => {
    const [p, q] = [lo - a0, hi - a1].sort((m, n) => m - n);
    return a1 - a0 <= hi - lo ? Math.max(lo - a0, Math.min(hi - a1, 0)) : Math.max(p, Math.min(q, 0));
  };
  const plain = [nearest(b.left, b.right, free.left, free.right), nearest(b.top, b.bottom, free.top, free.bottom)];
  const xs = [plain[0], ...covers.flatMap((c) => [c.left - EDGE - b.right, c.right + EDGE - b.left])];
  const ys = [plain[1], ...covers.flatMap((c) => [c.top - EDGE - b.bottom, c.bottom + EDGE - b.top])];
  const fits = ([dx, dy]) => {
    const m = box(b.left + dx, b.top + dy, b.right + dx, b.bottom + dy);
    return m.left >= free.left - 1 && m.right <= free.right + 1 && m.top >= free.top - 1 && m.bottom <= free.bottom + 1 && !covers.some((c) => meet(c, m));
  };
  const ways = xs.flatMap((dx) => ys.map((dy) => [dx, dy])).filter(fits).sort((m, n) => Math.hypot(...m) - Math.hypot(...n));
  const [dx, dy] = ways[0] ?? plain;
  const v = view.peek();
  if (dx || dy) view.value = { ...v, x: v.x - dx / v.zoom, y: v.y - dy / v.zoom };
}

const off = registry('guide.targets').add('canvas', { spot, reveal });
for (const [type, fn] of [['pointerdown', onDown], ['pointerup', onUp], ['pointercancel', onUp]]) window.addEventListener(type, fn, true);

export function dispose() {
  off();
  for (const [type, fn] of [['pointerdown', onDown], ['pointerup', onUp], ['pointercancel', onUp]]) window.removeEventListener(type, fn, true);
}
