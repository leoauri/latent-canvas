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
//   drawMap(ctx, map) draws on the overview; map: { X(x), Y(y), W, H } (px). Default: its bounds as boxes
//   onPointerDown(p, e)
//                     a press (front to back, until one takes it): return a gesture
//                     { move?(p, e), up?(p, e), cancel?() } to take it, or nothing to leave it
//   cursor(p)         the CSS cursor over p, or nothing
//   onDrop(drop, p)   files or an asset dropped on the canvas; drop: { files: File[], asset: { hash,
//                     name, type } | null }. Return true (or a promise) when it is taken. Files nobody
//                     takes go to the assets.
//   hint()            a line for the hint bar while it applies, or nothing
import { registry } from '../../lib/registry.js';

const items = registry('canvas.items');
export const addCanvasItem = (id, item) => items.add(id, item);
/** Back to front. */
export const canvasItems = () => items.all();
