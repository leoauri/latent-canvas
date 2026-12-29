// Drawing clips: each is a row of coloured cells, one per vector, stretched to its duration.
import { view } from '../../app/canvas/view.js';
import { timeToX } from '../timeline/axis.js';
import { clips, selection, duration, heightOf, skipOf, piecesOf, warpOf } from './store.js';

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

/** What a clip shows, piece by piece: first and count in its bitmap's pixels, left and right as fractions of its width. */
function shown(c) {
  const img = bitmap(c), per = (img.width * c.dim) / c.data.length, place = (at) => (at - skipOf(c)) / c.length;
  return piecesOf(c).map((p) => ({ img, first: p.from * per, count: (p.until - p.from) * per, left: place(p.at), right: place(p.to) }));
}

/** Where a clip is on the screen, px. However far out the view is, something of it stays visible. */
export function boxOf(c, v) {
  return { x: (timeToX(c.t) - v.x) * v.zoom, y: (c.y - v.y) * v.zoom, w: Math.max(2, timeToX(duration(c)) * v.zoom), h: Math.max(2, heightOf(c) * v.zoom) };
}

const HIT_PAD = 3;
/** The frontmost clip under p. */
export function clipAt(p) {
  const v = view.peek();
  return clips.peek().findLast((c) => {
    const b = boxOf(c, v);
    return p.sx >= b.x - HIT_PAD && p.sx <= b.x + b.w + HIT_PAD && p.sy >= b.y - HIT_PAD && p.sy <= b.y + b.h + HIT_PAD;
  });
}

/** A stretch handle's size around the clip's top edge, in clip heights. */
export const HANDLE = { half: 0.18, up: 0.22, down: 0.12 };
/** The handles of a clip that show (those beyond its edges only while it is selected), each with its index in the warp and its place on the screen, px. */
export const handlesOf = (c, b) =>
  (warpOf(c) ?? []).map((m, index) => ({ index, at: m.at, x: b.x + ((m.at - skipOf(c)) / c.length) * b.w })).filter((m) => selection.value.includes(c.id) || (m.at >= skipOf(c) && m.at <= skipOf(c) + c.length));

function drawHandles(ctx, c, b) {
  const half = HANDLE.half * b.h, top = b.y - HANDLE.up * b.h;
  ctx.fillStyle = '#202025';
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 0.03 * b.h;
  for (const { x } of handlesOf(c, b)) {
    ctx.beginPath();
    if (x < b.x || x > b.x + b.w) {
      ctx.moveTo(x < b.x ? b.x : b.x + b.w, b.y);
      ctx.lineTo(x, b.y);
    }
    ctx.moveTo(x, b.y);
    ctx.lineTo(x, b.y + b.h);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x - half, top);
    ctx.lineTo(x + half, top);
    ctx.lineTo(x, b.y + HANDLE.down * b.h);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
}

/** Where the knife would cut clip c, before its index-th vector. */
function drawCut(ctx, { c, index }, v) {
  const b = boxOf(c, v), x = b.x + (index / c.length) * b.w;
  for (const [style, width] of [['#202025', 4], ['#fff', 2]]) {
    ctx.strokeStyle = style;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(x, b.y - 6);
    ctx.lineTo(x, b.y + b.h + 6);
    ctx.stroke();
  }
}

/** `hover`: a clip's id or null; `cut`: { c, index } or null; `marquee`: { x, y, w, h } (world) or null. */
export function drawClips(ctx, v, { w, h }, { hover, marquee, cut }) {
  const accent = getComputedStyle(ctx.canvas).getPropertyValue('--canvas-select').trim() || '#4c8dff';
  const chosen = new Set(selection.value), outlined = [], handled = [];
  for (const c of clips.value) {
    const b = boxOf(c, v);
    if (c.length && warpOf(c)) handled.push([c, b]);
    if (!c.length || b.x > w || b.x + b.w < 0 || b.y > h || b.y + b.h < 0) continue;
    // Only the part in view, and cell by cell when zoomed in, so that the clip's rate can be seen.
    const joint = (at) => (at <= 0 || at >= 1 ? b.x + at * b.w : Math.round(b.x + at * b.w)); // whole pixels: no seams
    for (const { img, first, count, left, right } of shown(c)) {
      const cell = (joint(right) - joint(left)) / count, x0 = joint(left) - first * cell;
      if (!(cell > 0)) continue;
      const from = Math.max(first, Math.floor(-x0 / cell)), to = Math.min(first + count, Math.ceil((w - x0) / cell));
      ctx.imageSmoothingEnabled = cell < 1;
      if (to > from) ctx.drawImage(img, from, 0, to - from, 1, x0 + from * cell, b.y, (to - from) * cell, b.h);
    }
    if (c.muted) {
      ctx.fillStyle = 'rgba(205, 205, 210, 0.85)';
      ctx.fillRect(b.x, b.y, b.w, b.h);
    }
    if (chosen.has(c.id) || c.id === hover) outlined.push([b, chosen.has(c.id)]);
  }
  for (const [b, on] of outlined) {
    const left = Math.max(b.x, -4), right = Math.min(b.x + b.w, w + 4);
    ctx.globalAlpha = on ? 1 : 0.6;
    ctx.strokeStyle = on ? accent : '#1d1d1f';
    const line = (ctx.lineWidth = on ? 2 : 1); // its inner edge on the clip's
    ctx.strokeRect(left - line / 2, b.y - line / 2, right - left + line, b.h + line);
  }
  ctx.globalAlpha = 1;
  for (const [c, b] of handled) drawHandles(ctx, c, b);
  if (cut) drawCut(ctx, cut, v);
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
    const x = X(timeToX(c.t)), width = Math.max(1, X(timeToX(c.t + duration(c))) - x);
    ctx.globalAlpha = c.muted ? 0.25 : 1;
    for (const { img, first, count, left, right } of shown(c))
      ctx.drawImage(img, first, 0, count, 1, x + left * width, Y(c.y), (right - left) * width, Math.max(2, Y(c.y + heightOf(c)) - Y(c.y)));
  }
}
