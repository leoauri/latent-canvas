// What is on the canvas. The canvas itself is blank: modules add items, each a kind of thing they
// draw and handle (all notes, say; not one item per note).
//
//   const off = addCanvasItem('notes', { draw, bounds, onPointerDown });   export const dispose = off;
//
// Every field is optional. World coordinates are view.js's; `p` is { x, y (world), sx, sy (screen px) }.
// Something new gets its usual size on the screen at the current zoom, and scales with the canvas from then on: keep
// its scale, 1 / view.peek().zoom (world units per px), with it. A fixed world size is a speck or a wall at other zooms.
//
//   order             lower is further back (default 0)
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
//   cursor(p)         the CSS cursor over p, or nothing. Asked when the pointer moves and, while it rests, after a redraw
//                     (the view or something drawn changed) and when a signal it read changed. It may write
//                     signals (what is hovered), but only when they change
//   onDrop(drop, p)   files or an asset dropped on the canvas; drop: { files: File[], asset: { hash,
//                     name, type } | null }. Return (or resolve to) true when all of it is taken, or an array of
//                     the files you took: the others are offered to the next item, and what nobody
//                     takes goes to the assets. A file from a dropped folder has `folder` ('drums/kicks'), and names
//                     can repeat between folders
//   hint()            a line for the hint bar while it applies, or nothing
import { registry } from '../../lib/registry.js';

const items = registry('canvas.items');
export const addCanvasItem = (id, item) => items.add(id, item);
/** Back to front. */
export const canvasItems = () => items.all();
