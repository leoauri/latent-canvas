// The canvas viewport, shared by everything drawn on the canvas. The canvas is a plain, infinite
// x/y plane with one zoom for both axes; neither axis means anything in itself (a module may map x to
// time, say). A world unit is one pixel at zoom 1; y points down. Each page has its own view.
import { persist, env } from '@live/runtime';
import * as db from '../../lib/db.js';

export const MIN_ZOOM = 0.01;
export const MAX_ZOOM = 500;

/** x, y: the world point at the top left corner; zoom: pixels per world unit. */
const ok = (v) => [v?.x, v?.y, v?.zoom].every(Number.isFinite) && v.zoom > 0;
export const view = persist('canvas.view', () => fitted(env.view?.at) ?? { x: 0, y: 0, zoom: 1 });

/** The view with the size it is seen at, to be shown on another screen (an export's `at`). */
export const viewAt = () => ({ ...view.peek(), w: window.innerWidth, h: window.innerHeight });
/** A view that shows all that one did, in the middle; null if it isn't one. */
function fitted(at) {
  if (!ok(at) || !(at.w > 0) || !(at.h > 0)) return null;
  const zoom = at.zoom * Math.min(1, window.innerWidth / at.w, window.innerHeight / at.h);
  return { x: at.x + at.w / at.zoom / 2 - window.innerWidth / zoom / 2, y: at.y + at.h / at.zoom / 2 - window.innerHeight / zoom / 2, zoom };
}
export const dispose = db.sync(view, 'canvas.view', { hydrate: (v) => (ok(v) ? v : { x: 0, y: 0, zoom: 1 }) });

export const toScreen = (x, y, v = view.value) => [(x - v.x) * v.zoom, (y - v.y) * v.zoom];
export const toWorld = (sx, sy, v = view.value) => [v.x + sx / v.zoom, v.y + sy / v.zoom];

export function panBy(dxPx, dyPx) {
  const v = view.value;
  view.value = { ...v, x: v.x + dxPx / v.zoom, y: v.y + dyPx / v.zoom };
}

/** Zooms by `factor`, keeping the point under screen (sx, sy) fixed. */
export function zoomAt(sx, sy, factor) {
  const v = view.value;
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v.zoom * factor));
  const [x, y] = toWorld(sx, sy, v);
  view.value = { zoom, x: x - sx / zoom, y: y - sy / zoom };
}
