// Drawing clips: each is a row of coloured cells, one per vector, stretched to its duration.
import { timeToX } from '../timeline/axis.js';
import { clips, selection, duration, heightOf, skipOf } from './store.js';

const projections = new Map(); // dim -> 3 x dim matrix turning a vector into a colour, always the same
function projection(dim) {
  let p = projections.get(dim);
  if (!p) {
    p = new Float32Array(3 * dim);
    let s = (0x9e3779b9 ^ dim) >>> 0;
    const a = Math.sqrt(3 / dim); // unit-variance inputs -> unit-variance outputs
    for (let i = 0; i < p.length; i++) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      p[i] = ((s / 2 ** 32) * 2 - 1) * a;
    }
    projections.set(dim, p);
  }
  return p;
}

const MAX_WIDTH = 16384; // px a canvas can safely have: longer clips skip vectors
const bitmaps = new WeakMap(); // data -> canvas, one pixel high
function bitmap({ data, dim }) {
  let c = bitmaps.get(data);
  if (c) return c;
  const length = data.length / dim;
  const P = projection(dim);
  c = document.createElement('canvas');
  c.width = Math.max(1, Math.min(MAX_WIDTH, length));
  c.height = 1;
  const g = c.getContext('2d'), img = g.createImageData(c.width, 1);
  for (let x = 0; x < c.width; x++) {
    const i = Math.floor((x * length) / c.width);
    for (let k = 0; k < 3; k++) {
      let s = 0;
      for (let d = 0; d < dim; d++) s += P[k * dim + d] * data[i * dim + d];
      img.data[x * 4 + k] = 128 + 112 * Math.tanh(s);
    }
    img.data[x * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  bitmaps.set(data, c);
  return c;
}

/** The part of its bitmap a clip shows: { img, first, count }, in the bitmap's pixels. */
function shown(c) {
  const img = bitmap(c), per = (img.width * c.dim) / c.data.length;
  return { img, first: skipOf(c) * per, count: c.length * per };
}

/** Where a clip is on the screen, px. However far out the view is, something of it stays visible. */
export function boxOf(c, v) {
  return { x: (timeToX(c.t) - v.x) * v.zoom, y: (c.y - v.y) * v.zoom, w: Math.max(2, timeToX(duration(c)) * v.zoom), h: Math.max(2, heightOf(c) * v.zoom) };
}

/** `hover`: a clip's id or null; `marquee`: { x, y, w, h } (world) or null. */
export function drawClips(ctx, v, { w, h }, { hover, marquee }) {
  const accent = getComputedStyle(ctx.canvas).getPropertyValue('--canvas-select').trim() || '#4c8dff';
  const chosen = new Set(selection.value), outlined = [];
  for (const c of clips.value) {
    const b = boxOf(c, v);
    if (!c.length || b.x > w || b.x + b.w < 0 || b.y > h || b.y + b.h < 0) continue;
    // Only the part in view, and cell by cell when zoomed in, so that the clip's rate can be seen.
    const { img, first, count } = shown(c), cell = b.w / count, x0 = b.x - first * cell;
    const from = Math.max(first, Math.floor(-x0 / cell)), to = Math.min(first + count, Math.ceil((w - x0) / cell));
    ctx.imageSmoothingEnabled = cell < 1;
    if (to > from) ctx.drawImage(img, from, 0, to - from, 1, x0 + from * cell, b.y, (to - from) * cell, b.h);
    if (chosen.has(c.id) || c.id === hover) outlined.push([b, chosen.has(c.id)]);
  }
  for (const [b, on] of outlined) {
    const left = Math.max(b.x, -4), right = Math.min(b.x + b.w, w + 4);
    ctx.globalAlpha = on ? 1 : 0.6;
    ctx.strokeStyle = on ? accent : '#1d1d1f';
    const line = (ctx.lineWidth = on ? 2 : 1); // its inner edge on the clip's
    ctx.strokeRect(left - line / 2, b.y - line / 2, right - left + line, b.h + line);
  }
  if (marquee) {
    const box = [(marquee.x - v.x) * v.zoom, (marquee.y - v.y) * v.zoom, marquee.w * v.zoom, marquee.h * v.zoom];
    ctx.fillStyle = ctx.strokeStyle = accent;
    ctx.globalAlpha = 0.08;
    ctx.fillRect(...box);
    ctx.globalAlpha = 1;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(...box);
  }
}

export function drawMap(ctx, { X, Y }) {
  for (const c of clips.value) {
    if (!c.length) continue;
    const { img, first, count } = shown(c);
    ctx.drawImage(img, first, 0, count, 1, X(timeToX(c.t)), Y(c.y), Math.max(1, X(timeToX(c.t + duration(c))) - X(timeToX(c.t))), Math.max(2, Y(c.y + heightOf(c)) - Y(c.y)));
  }
}
