// Selecting on the canvas, over all items whose things can be selected (items.js `selection`): the marquee, which of them a
// press leaves selected, Delete and ⌘/Ctrl+D. The items don't know of each other. What is selected stays theirs.
import { signal } from '@preact/signals';
import { persist } from '@live/runtime';
import { act } from '../../net/shared.js';
import { canvasItems, callItem as call } from './items.js';

const DRAG_PX = 3;

/** The marquee being drawn: { x, y, w, h }, world. */
export const marquee = signal(null);

const isSelectable = (item) => !!(item.selection && item.select);
/** Front to back. */
const selectable = () => canvasItems().reverse().filter(isSelectable);
const idsOf = (item) => call(item, 'selection') ?? [];
const filled = () => selectable().filter((item) => idsOf(item).length);

// Code can select things as well (going to a point from a MIDI key, say) while others are selected that the user has
// forgotten. So several items are only acted on at once if it was here that their things were selected together.
const together = persist('canvas.together', {}); // item id -> ids
const remember = () => void (together.value = Object.fromEntries(selectable().map((item) => [item.id, idsOf(item)])));
/** The items whose selection keys and drags are for: all that have one, or the frontmost if they don't belong together. */
function current() {
  const items = filled();
  return items.every((item) => idsOf(item).every((id) => together.peek()[item.id]?.includes(id))) ? items : items.slice(0, 1);
}

// Ctrl+click on a Mac opens a menu, for what is selected.
const isMenuPress = (e) => e.ctrlKey && e.pointerType !== 'touch' && /^Mac/.test(navigator.platform);

/** Hands a press to the items, front to back. Returns the gesture of whichever took it, or a marquee, or nothing. */
export function press(p, e) {
  const plain = e.button === 0 && !isMenuPress(e), marks = plain && e.altKey && selectable().length > 0;
  const items = canvasItems().reverse(), before = e.shiftKey ? filled() : current();
  let gesture = null;
  // Items with an order below 0 are a background, and may take every press: the marquee comes before them.
  const i = items.findIndex((item) => (marks && item.order < 0) || (gesture = call(item, 'onPointerDown', p, e)));
  if (marks && !gesture) return drawMarquee(p, e.shiftKey);
  if (!plain) return gesture;
  const drop = (list) => list.forEach((item) => call(item, 'select', []));
  if (!gesture || !isSelectable(items[i])) {
    drop(items.slice(0, gesture ? i : undefined).filter(isSelectable)); // those it went past; others can be what it is about
    return gesture;
  }
  const others = selectable().filter((item) => item.id !== items[i].id);
  const join = gesture.together ? others.filter((item) => before.some((b) => b.id === item.id)) : [];
  if (gesture.together || !e.shiftKey || e.altKey) drop(others.filter((item) => !join.includes(item)));
  const all = [gesture, ...join.map((item) => call(item, 'dragSelection', p, e)).filter(Boolean)];
  return {
    move: (...args) => all.forEach((g) => g.move?.(...args)),
    up(...args) {
      all.forEach((g) => g.up?.(...args));
      remember();
    },
    cancel: () => all.forEach((g) => g.cancel?.()),
  };
}

/** Selects what the rectangle touches, with `add` besides what was selected. */
function drawMarquee(p, add) {
  const items = selectable(), was = items.map(idsOf), base = was.map((ids) => (add ? ids : []));
  const select = (lists) => items.forEach((item, i) => call(item, 'select', lists[i]));
  select(base);
  return {
    move(q) {
      if (!marquee.peek() && Math.hypot(q.sx - p.sx, q.sy - p.sy) < DRAG_PX) return;
      const m = (marquee.value = { x: Math.min(p.x, q.x), y: Math.min(p.y, q.y), w: Math.abs(q.x - p.x), h: Math.abs(q.y - p.y) });
      select(items.map((item, i) => [...new Set([...base[i], ...(call(item, 'touching', m) ?? [])])]));
    },
    up() {
      marquee.value = null;
      remember();
    },
    cancel() {
      marquee.value = null;
      select(was);
    },
  };
}

export function drawSelecting(ctx, v) {
  const m = marquee.value;
  if (!m) return;
  const box = [(m.x - v.x) * v.zoom, (m.y - v.y) * v.zoom, m.w * v.zoom, m.h * v.zoom];
  ctx.fillStyle = ctx.strokeStyle = getComputedStyle(ctx.canvas).getPropertyValue('--canvas-select').trim() || '#4c8dff';
  ctx.globalAlpha = 0.08;
  ctx.fillRect(...box);
  ctx.globalAlpha = 1;
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 3]);
  ctx.strokeRect(...box);
}

// ---- keys ------------------------------------------------------------------------------------

// Checkboxes, buttons, sliders etc. don't count: clicking one leaves it focused.
const NOT_TEXT = new Set(['checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'color', 'file', 'image']);
const isTyping = (el) => !!el?.closest?.('textarea, select, [contenteditable]:not([contenteditable="false"])') || (el?.tagName === 'INPUT' && !NOT_TEXT.has(el.type));

/** From the left end of what is selected to the right one, world. */
function width(items) {
  const boxes = items.flatMap((item) => idsOf(item).map((id) => call(item, 'locate', id)).filter(Boolean));
  return boxes.length ? Math.max(...boxes.map((b) => b.x + b.w)) - Math.min(...boxes.map((b) => b.x)) : 0;
}

function onKey(e) {
  const remove = e.key === 'Delete' || e.key === 'Backspace';
  const copy = e.code === 'KeyD' && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey;
  if ((!remove && !copy) || isTyping(e.target)) return;
  const does = remove ? 'removeSelection' : 'duplicateSelection';
  const items = current().filter((item) => item[does]);
  if (!items.length) return;
  e.preventDefault(); // ⌘D: not the browser's bookmark
  e.stopImmediatePropagation(); // nor what others would do with theirs, which isn't meant now
  if (e.repeat) return; // held, it doesn't go on to what else is selected
  if (items.length === 1) return void call(items[0], does);
  const given = copy ? [width(items)] : []; // one distance for all: the copies lie to each other as the originals do
  act(remove ? 'delete selected' : 'duplicate selected', () => items.forEach((item) => call(item, does, ...given))); // one step to undo
  remember();
}
window.addEventListener('keydown', onKey);
export const dispose = () => window.removeEventListener('keydown', onKey);
