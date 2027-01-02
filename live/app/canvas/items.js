// What is on the canvas. The canvas itself is blank: modules add items, each a kind of thing they
// draw and handle (all notes, say; not one item per note).
//
//   const off = addCanvasItem('notes', { draw, bounds, onPointerDown });   export const dispose = off;
//
// Every field is optional. World coordinates are view.js's; `p` is { x, y (world), sx, sy (screen px) }.
// Something new gets its usual size on the screen at the current zoom, and scales with the canvas from then on: keep
// its scale, 1 / view.peek().zoom (world units per px), with it. A fixed world size is a speck or a wall at other zooms.
//
//   order             lower is further back (default 0). Below 0: a background, which may take every press
//   draw(ctx, view, { w, h })
//                     draws in CSS px on the shared canvas. It runs again whenever a signal it read
//                     changes, so it needs no redraw call. It must not write signals.
//   Overlay           a component rendered over the canvas, for HTML elements (it covers the canvas
//                     and lets presses through; give what should take them `pointer-events: auto`)
//   bounds()          world rectangles [{ x, y, w, h }] it occupies, for the overview's extent
//   locate(what)      the world rectangle { x, y, w, h } of the thing the string `what` names (an id, a name; say in your
//                     README and prompt what it takes), or null. Guides point at it with the target
//                     { canvas: '<item id>', find: '<what>' } (ui/guide). It is asked every frame while one does, so
//                     answer from live state: a thing that moves is followed
//   drawMap(ctx, map) draws on the overview; map: { X(x), Y(y), W, H } (px). Default: its bounds as boxes
//   onPointerDown(p, e)
//                     a press (front to back, until one takes it): return a gesture
//                     { move?(p, e), up?(p, e), cancel?() } to take it, or nothing to leave it
//                     `together: true` in it says that it moves everything that is selected, not one thing only
//   selection()       ids of the things of this item that are selected. With `select`, the canvas selects in all items that
//                     have both (selection.js): the marquee (Alt+drag where nothing takes the press), and a press on
//                     something, or on nothing, deselects what the others have; so onPointerDown only selects within its
//                     own item. What is selected together is also moved, deleted and duplicated together:
//   select(ids)       selects these and no others; none: also whatever else it may have selected
//   touching(rect)    ids of what a world rectangle { x, y, w, h } touches
//   dragSelection(p, e)
//                     the gesture (as above) that moves what is selected, for a press at p on something of another item;
//                     Alt, also pressed meanwhile, makes it move copies
//   removeSelection() Delete or Backspace. Name it with act (net/shared.js), as the next one
//   duplicateSelection(dx)
//                     ⌘/Ctrl+D: puts copies dx to the right, and selects them. Without dx, right after what they are copies
//                     of; it is given when other items' things are copied as well (and counts those that `locate` finds by id)
//   cursor(p)         the CSS cursor over p, or nothing. Asked when the pointer moves and, while it rests, after a redraw
//                     (the view or something drawn changed) and when a signal it read changed. It may write
//                     signals (what is hovered), but only when they change
//   onDrop(drop, p)   files or an asset dropped on the canvas; drop: { files: File[], asset: { hash,
//                     name, type } | null }. Return (or resolve to) true when all of it is taken, or an array of
//                     the files you took: the others are offered to the next item, and what nobody
//                     takes goes to the assets. A file from a dropped folder has `folder` ('drums/kicks'), and names
//                     can repeat between folders
//   hint()            a line for the hint bar while it applies, or nothing
import { logs } from '@live/runtime';
import { registry } from '../../lib/registry.js';

const items = registry('canvas.items');
export const addCanvasItem = (id, item) => items.add(id, item);
/** Back to front. */
export const canvasItems = () => items.all();

// An item that throws is reported once per message, and doesn't keep the others from working.
const failed = new Map(); // `${id}:${call}` -> last message
export function callItem(item, name, ...args) {
  const key = `${item.id}:${name}`;
  try {
    const r = item[name]?.(...args);
    failed.delete(key);
    return r;
  } catch (e) {
    const text = String(e?.message || e);
    if (failed.get(key) !== text) logs.reportError(e, `canvas item ${item.id}: ${name}`);
    failed.set(key, text);
  }
}
