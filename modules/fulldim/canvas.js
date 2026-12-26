// The points on the canvas: drawing, moving, sliding along lines, and linking.
import { signal } from '@preact/signals';
import { toScreen } from '../../app/canvas/view.js';
import { act } from '../../net/shared.js';
import { points, active, selected, dims, pointById, placeOf, vectorOf, isLine, scaleOf, hasVector, canReroll, goTo, updatePoint, removePoint, reroll, pin, link, canLink } from './store.js';
import { unpack, spiralOffset } from './space.js';

// Sizes are px at the zoom a point was added at: times its scale, they are world units.
const RADIUS = { origin: 18, random: 18, unexplored: 18, copy: 18, spiral: 18, mix: 9, walk: 9 };
const COLORS = { origin: '#26597f', random: '#e68050', unexplored: '#62b862', copy: '#4db3e6', spiral: '#9933cc', mix: '#cc4dcc', walk: '#cc4dcc' };
const TEAR = { mix: 75, walk: 120 }; // this far off its line, a place on it comes off
const LINK_REACH = 26;
const HANDLE = 9;
const SLOP = 3; // screen px a press may wander before it is a drag

const radiusOf = (p) => RADIUS[p.kind] * scaleOf(p);
const torn = signal(null); // { id, x, y }: pulled off its line, removed on release
const linking = signal(null); // { from, x, y }

const at = (p) => (torn.value?.id === p.id ? torn.value : placeOf(p));
const near = (p, q, r) => !!q && Math.hypot(p.x - q.x, p.y - q.y) <= r;
const pointAt = (p) => points.value.findLast((q) => near(p, at(q), Math.max(RADIUS[q.kind], 12) * scaleOf(q))) ?? null;
export const bounds = () => points.value.flatMap((p) => {
  const c = placeOf(p), r = radiusOf(p);
  return c ? [{ x: c.x - r, y: c.y - r, w: 2 * r, h: 2 * r }] : [];
});

/** On the overview: the same circles, small, but never too small to see. */
export function drawMap(ctx, { X, Y }) {
  for (const p of points.value) {
    const c = placeOf(p);
    if (!c) continue;
    circle(ctx, X(c.x), Y(c.y), Math.max(1.5, X(c.x + radiusOf(p)) - X(c.x)));
    ctx.fillStyle = COLORS[p.kind];
    ctx.fill();
  }
}

// ---- handles, under the selected point -------------------------------------------------------

const removeHandle = { sign: '×', press: (p) => (removePoint(p.id), {}) };
const rerollHandle = { sign: '🎲', press: (p) => (reroll(p.id), {}) };
const pinHandle = { sign: '📌', press: (p) => (goTo(pin(p.id)?.id ?? p.id), {}) };
const linkHandle = {
  sign: '🔗',
  press(p, q) {
    linking.value = { from: p.id, x: q.x, y: q.y };
    return {
      move: (m) => (linking.value = { from: p.id, x: m.x, y: m.y }),
      up(m) {
        linking.value = null;
        const to = linkTarget(p.id, m);
        if (to) link(p.id, to.id);
      },
      cancel: () => (linking.value = null),
    };
  },
};
const linkTarget = (from, p) => points.value.findLast((q) => near(p, at(q), LINK_REACH * scaleOf(q)) && canLink(from, q.id)) ?? null;

function handles() {
  const p = pointById(selected.value), c = p && !torn.value && at(p);
  if (!c) return [];
  const list = [isLine(p) ? pinHandle : linkHandle, ...(canReroll(p) ? [rerollHandle] : []), removeHandle];
  const s = scaleOf(p);
  return list.map((h, i) => ({ ...h, of: p, scale: s, x: c.x + (i - (list.length - 1) / 2) * 22 * s, y: c.y + (RADIUS[p.kind] + 18) * s }));
}
const handleAt = (p) => handles().find((h) => near(p, h, (HANDLE + 2) * h.scale));

// ---- presses ---------------------------------------------------------------------------------

function slide(p, to) {
  const a = pointById(p.a), b = pointById(p.b);
  if (!a || !b) return;
  const dx = b.x - a.x, dy = b.y - a.y, d2 = dx * dx + dy * dy;
  if (!d2) return; // its ends are on top of each other
  const t = ((to.x - a.x) * dx + (to.y - a.y) * dy) / d2;
  const off = Math.hypot(a.x + dx * t - to.x, a.y + dy * t - to.y);
  torn.value = off > TEAR[p.kind] * scaleOf(p) ? { id: p.id, x: to.x, y: to.y } : null;
  if (!torn.peek()) updatePoint(p.id, { t });
}

export function onPointerDown(p, e) {
  if (e.button !== 0) return;
  const handle = handleAt(p);
  if (handle) return handle.press(handle.of, p);
  const q = pointAt(p);
  goTo(q?.id ?? null);
  if (!q) return;
  const c = placeOf(q), was = isLine(q) ? { t: q.t } : c;
  let dragging = false;
  return {
    move(m) {
      dragging ||= Math.hypot(m.sx - p.sx, m.sy - p.sy) > SLOP;
      if (!dragging) return;
      const to = { x: c.x + m.x - p.x, y: c.y + m.y - p.y };
      if (isLine(q)) slide(q, to);
      else updatePoint(q.id, to);
    },
    up() {
      if (torn.peek()) removePoint(q.id);
      torn.value = null;
    },
    cancel() {
      torn.value = null;
      if (dragging) act('move point', () => updatePoint(q.id, was));
    },
  };
}
export const cursor = (p) => {
  const h = handleAt(p);
  return h ? (h.sign === linkHandle.sign ? 'crosshair' : 'pointer') : pointAt(p) && 'grab';
};

export function hint() {
  const p = pointById(selected.value);
  if (!p) return null;
  return [isLine(p) && 'Drag: slide, also past the ends · Pull away: remove', canReroll(p) && 'Enter: new random', 'Backspace: remove', 'Esc: leave the point'].filter(Boolean).join(' · ');
}

// ---- drawing ---------------------------------------------------------------------------------

function line(ctx, a, b, color, s) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5 * s;
  ctx.setLineDash([10 * s, 5 * s]);
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
  ctx.restore();
}

const circle = (ctx, x, y, r) => (ctx.beginPath(), ctx.arc(x, y, r, 0, Math.PI * 2));
const text = (ctx, s, x, y, font) => {
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ececf1';
  ctx.fillText(s, x, y);
};

const spiralPaths = new WeakMap(); // freqs -> Path2D
/** The spiral itself, in its first two dimensions: from the middle, always outwards, to the rim. */
function spiralPath(freqs, phases) {
  if (spiralPaths.has(freqs)) return spiralPaths.get(freqs);
  const flat = { freqs: freqs.slice(0, 2), phases: phases.slice(0, 2) }, STEPS = 600;
  const scale = RADIUS.spiral / Math.hypot(...spiralOffset(flat, 1)), path = new Path2D();
  for (let i = 0; i <= STEPS; i++) {
    const [x, y = 0] = spiralOffset(flat, i / STEPS);
    path.lineTo(x * scale, y * scale);
  }
  spiralPaths.set(freqs, path);
  return path;
}

/** What tells the kinds apart, around (0, 0). */
const MARKS = {
  origin: (ctx) => (circle(ctx, 0, 0, 8), ctx.stroke()),
  copy: (ctx) => (circle(ctx, 0, 0, 8), (ctx.fillStyle = '#2f7ea8'), ctx.fill(), ctx.stroke()),
  // Five dots, placed by its first numbers: a new vector looks new.
  random(ctx, p) {
    const v = vectorOf(p) ?? [];
    ctx.fillStyle = '#ececf1';
    for (let i = 0; i < 5; i++) circle(ctx, 8.5 * (v[2 * i] ?? 0), 8.5 * (v[2 * i + 1] ?? 0), 1.8), ctx.fill();
  },
  unexplored(ctx, p) {
    const v = vectorOf(p) ?? [];
    ctx.fillStyle = '#2d5c2d';
    for (let i = 0; i < 8; i++) {
      const angle = (i / 8) * Math.PI * 2, r = 10 + 3 * (v[i] ?? 0);
      circle(ctx, Math.cos(angle) * r, Math.sin(angle) * r, 2.1), ctx.fill();
    }
  },
  spiral(ctx, p) {
    ctx.lineWidth = 1.2;
    ctx.lineJoin = 'round';
    ctx.stroke(spiralPath(unpack(p.freqs), unpack(p.phases)));
  },
};

function drawPoint(ctx, p) {
  const c = at(p), r = RADIUS[p.kind], off = torn.value?.id === p.id;
  if (!c) return;
  ctx.save();
  ctx.translate(c.x, c.y);
  ctx.scale(scaleOf(p), scaleOf(p));
  // Of another width than the model takes, or on a line between two widths: nothing to hear here.
  if (hasVector(p) && vectorOf(p)?.length !== dims.value) ctx.globalAlpha = 0.35;
  ctx.fillStyle = COLORS[p.kind];
  ctx.strokeStyle = off ? '#ff5a36' : '#ececf1';
  ctx.lineWidth = off || selected.value === p.id ? 2.5 : 1.2;
  circle(ctx, 0, 0, r);
  ctx.fill();
  ctx.stroke();
  ctx.lineWidth = 1.5;
  MARKS[p.kind]?.(ctx, p);
  if (active.value === p.id) {
    ctx.strokeStyle = '#ffe14d';
    ctx.lineWidth = 2.5;
    circle(ctx, 0, 0, r + 4);
    ctx.stroke();
  }
  ctx.restore();
}

export function draw(ctx, view) {
  ctx.translate(...toScreen(0, 0, view));
  ctx.scale(view.zoom, view.zoom);
  for (const p of points.value) {
    const c = at(p);
    if (!c) continue;
    if (isLine(p) && torn.value?.id !== p.id) {
      const a = pointById(p.a), b = pointById(p.b);
      line(ctx, p.t < 0 ? c : a, p.t > 1 ? c : b, '#8a8a94', scaleOf(p));
    }
  }
  for (const p of points.value) drawPoint(ctx, p);
  for (const h of handles()) {
    ctx.fillStyle = '#202025';
    ctx.strokeStyle = '#55555f';
    ctx.lineWidth = 1;
    ctx.save();
    ctx.translate(h.x, h.y);
    ctx.scale(h.scale, h.scale);
    circle(ctx, 0, 0, HANDLE);
    ctx.fill();
    ctx.stroke();
    text(ctx, h.sign, 0, 1, '10px system-ui, sans-serif');
    ctx.restore();
  }
  const l = linking.value, from = l && pointById(l.from);
  if (from) line(ctx, at(from), l, linkTarget(l.from, l) ? '#5ac878' : '#ff6666', scaleOf(from));
}
