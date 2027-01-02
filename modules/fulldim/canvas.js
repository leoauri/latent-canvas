// The points on the canvas: drawing, moving, sliding along lines, and linking.
import { signal } from '@preact/signals';
import { toScreen } from '../../app/canvas/view.js';
import { act } from '../../net/shared.js';
import { points, layers, active, selected, selection, select, dims, pointById, placeOf, vectorOf, isLine, scaleOf, hasVector, canReroll, goTo, enter, updatePoint, updatePoints, movedBy, copyPoints, dropPoints, removePoint, removePoints, reroll, pin, link, canLink, mappings, mappingOf, selectedMapping } from './store.js';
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
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const near = (p, q, r) => !!q && Math.hypot(p.x - q.x, p.y - q.y) <= r;
const pointAt = (p) => layers.value.findLast((q) => near(p, at(q), Math.max(RADIUS[q.kind], 12) * scaleOf(q))) ?? null;
const box = (p) => {
  const c = p && at(p), r = p && radiusOf(p);
  return c ? { x: c.x - r, y: c.y - r, w: 2 * r, h: 2 * r } : null;
};
export const bounds = () => points.value.map(box).filter(Boolean);
/** Where a point is that is named by its id, as 'active' or 'selected' (of several, the last one), or by its kind (the frontmost one). */
export const locate = (what) => box(pointById({ active: active.value, selected: selected.value }[what] ?? what) ?? layers.value.findLast((p) => p.kind === what));

/** On the overview: the same circles, small, but never too small to see. */
export function drawMap(ctx, { X, Y }) {
  for (const p of layers.value) {
    const c = placeOf(p);
    if (!c) continue;
    circle(ctx, X(c.x), Y(c.y), Math.max(1.5, X(c.x + radiusOf(p)) - X(c.x)));
    ctx.fillStyle = COLORS[p.kind];
    ctx.fill();
  }
}

// ---- handles, under the selected point, if it is the only one -------------------------------------------------------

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
/** The nearest one: a place that was slid a little off a point is not in the way of the point. */
function linkTarget(from, p) {
  let best = null, least = Infinity;
  for (const q of layers.value) {
    const c = at(q), d = c ? Math.hypot(p.x - c.x, p.y - c.y) : Infinity;
    if (d <= least && d <= LINK_REACH * scaleOf(q) && canLink(from, q.id)) (best = q), (least = d);
  }
  return best;
}

function handles() {
  const ids = selection.value, p = ids.length === 1 ? pointById(ids[0]) : null, c = p && !torn.value && at(p);
  if (!c) return [];
  const list = [isLine(p) ? pinHandle : linkHandle, ...(canReroll(p) ? [rerollHandle] : []), removeHandle];
  const s = scaleOf(p);
  return list.map((h, i) => ({ ...h, of: p, scale: s, x: c.x + (i - (list.length - 1) / 2) * 22 * s, y: c.y + (RADIUS[p.kind] + 18) * s }));
}
const handleAt = (p) => handles().find((h) => near(p, h, (HANDLE + 2) * h.scale));

// ---- labels of the mappings, over their points -----------------------------------------------

const FONT = '600 11px system-ui, sans-serif', LABEL = 18, GAP = 4;
const measure = document.createElement('canvas').getContext('2d');

/** x, y (world): the middle; w: px at scale s. Next to each other where peers mapped the same point at the same time. */
function labels() {
  const byPoint = new Map();
  for (const [trigger, { point, label }] of Object.entries(mappings.value)) byPoint.set(point, [...(byPoint.get(point) ?? []), { trigger, point, name: label || trigger }]);
  measure.font = FONT;
  return [...byPoint].flatMap(([id, list]) => {
    const p = pointById(id), c = p && at(p);
    if (!c) return [];
    const s = scaleOf(p), y = c.y - (RADIUS[p.kind] + 17) * s;
    for (const l of list) l.w = measure.measureText(l.name).width + 12;
    let left = -list.reduce((sum, l) => sum + l.w + GAP, -GAP) / 2;
    return list.map((l) => {
      const x = c.x + (left + l.w / 2) * s;
      left += l.w + GAP;
      return { ...l, x, y, s };
    });
  });
}
const labelAt = (p) => labels().findLast((l) => Math.abs(p.x - l.x) <= (l.w / 2) * l.s && Math.abs(p.y - l.y) <= (LABEL / 2) * l.s);

// ---- presses ---------------------------------------------------------------------------------

/** Slides a place on a line that was at `p` when the drag began; pulled too far off, it comes loose. */
function slide(p, x, y) {
  const c = placeOf(p), to = c && { x: c.x + x, y: c.y + y };
  if (!c) return;
  const a = pointById(p.a), b = pointById(p.b);
  const dx = b.x - a.x, dy = b.y - a.y, d2 = dx * dx + dy * dy;
  if (!d2) return; // its ends are on top of each other
  const t = ((to.x - a.x) * dx + (to.y - a.y) * dy) / d2;
  const off = Math.hypot(a.x + dx * t - to.x, a.y + dy * t - to.y);
  torn.value = off > TEAR[p.kind] * scaleOf(p) ? { id: p.id, x: to.x, y: to.y } : null;
  if (!torn.peek()) updatePoint(p.id, { t });
}

export function onPointerDown(p, e) {
  if (e.button !== 0) return;
  const handle = !e.altKey && !e.shiftKey && handleAt(p);
  if (handle) return handle.press(handle.of, p);
  const label = labelAt(p);
  if (label) {
    goTo(null);
    selectedMapping.value = label.trigger;
    return {};
  }
  const q = pointAt(p);
  return q && dragPoints(q, p, e); // on nothing, the canvas deselects
}

/**
 * Selecting, moving and copying, as with clips. A plain press also goes to the point, but one of several only when it is
 * released without a drag: selecting, arranging and copying don't change what is heard. `joined`: the press was on something
 * else that is selected along with these.
 */
function dragPoints(q, p, e, joined = false) {
  const was = selection.peek(), chosen = was.includes(q.id), adds = e.shiftKey && !e.altKey, goes = !e.shiftKey && !e.altKey && !joined;
  // An unselected point is selected alone (Shift: too); a selected one keeps the others.
  const ids = chosen ? [...was.filter((id) => id !== q.id), q.id] : adds ? [...was, q.id] : [q.id];
  select(ids);
  if (goes && ids.length === 1) enter(q.id);

  const from = ids.map(pointById), places = from.every(isLine), el = e.target;
  let last = p, moving = false, copies = null;
  function put(list, dx, dy) {
    torn.value = null;
    if (list.length === 1 && places && !joined) slide(list[0], dx, dy);
    else updatePoints(movedBy(list, dx, dy, { slide: places || !!copies }));
  }
  function dropCopies() {
    if (!copies) return;
    torn.value = null;
    dropPoints(copies.map((c) => c.id));
    copies = null;
    select(ids);
  }
  // Also run when Shift or Alt changes mid-drag, so that they take effect at once.
  function apply(mods) {
    if (!moving && Math.hypot(last.sx - p.sx, last.sy - p.sy) < SLOP) return;
    if (!moving) for (const type of ['keydown', 'keyup']) window.addEventListener(type, onModifier);
    moving = true;
    if (mods.altKey && !copies) {
      put(from, 0, 0); // the originals go back, and copies move instead
      copies = copyPoints(ids);
    } else if (!mods.altKey) dropCopies();
    let dx = last.x - p.x, dy = last.y - p.y;
    if (mods.shiftKey && !places) Math.abs(dx) >= Math.abs(dy) ? (dy = 0) : (dx = 0);
    put(copies ?? from, dx, dy);
    el.style.cursor = copies ? 'copy' : 'grabbing';
  }
  const onModifier = (ev) => (ev.key === 'Shift' || ev.key === 'Alt') && !ev.repeat && apply(ev);
  const done = () => {
    for (const type of ['keydown', 'keyup']) window.removeEventListener(type, onModifier);
    el.style.cursor = '';
  };
  return {
    together: chosen || adds,
    move: (m, ev) => ((last = m), apply(ev)),
    up() {
      done();
      if (torn.peek()) copies ? dropCopies() : removePoint(q.id);
      torn.value = null;
      if (moving || joined) return;
      if (chosen && adds) select(was.filter((id) => id !== q.id)); // Shift+click on a selected one
      else if (goes) enter(q.id);
    },
    // Another finger took over, or the canvas went away: as if it had not been dragged.
    cancel() {
      done();
      dropCopies();
      if (moving) put(from, 0, 0);
      torn.value = null;
    },
  };
}

/** What the canvas needs for the marquee, for the keys, and to select points along with other things (app/canvas/items.js). */
export const selecting = {
  selection: () => selection.value,
  select,
  touching: (r) => points.value.filter((p) => {
    const c = placeOf(p);
    return c && near({ x: clamp(c.x, r.x, r.x + r.w), y: clamp(c.y, r.y, r.y + r.h) }, c, radiusOf(p));
  }).map((p) => p.id),
  dragSelection(p, e) {
    const q = pointById(selection.peek().at(-1));
    return q && dragPoints(q, p, e, true);
  },
  removeSelection: () => removePoints(selection.peek()),
  /** The copies come right after, as those of clips do. */
  duplicateSelection(by) {
    const boxes = selection.peek().map((id) => box(pointById(id))).filter(Boolean);
    if (!boxes.length) return;
    const dx = by || Math.max(...boxes.map((b) => b.x + b.w)) - Math.min(...boxes.map((b) => b.x));
    act('duplicate points', () => {
      const copies = copyPoints(selection.peek()), ids = new Set(copies.map((c) => c.id)), patches = movedBy(copies, dx, 0);
      // A second place on the same line goes next to the first, whichever way the line runs.
      for (const c of copies) {
        if (!isLine(c) || ids.has(c.a) || ids.has(c.b)) continue;
        const a = placeOf(pointById(c.a)), b = placeOf(pointById(c.b)), length = a && b ? Math.hypot(b.x - a.x, b.y - a.y) : 0;
        if (length) patches[c.id] = { t: c.t + (2 * radiusOf(c)) / length };
      }
      updatePoints(patches);
    });
  },
};
export const cursor = (p) => {
  const h = handleAt(p);
  if (h) return h.sign === linkHandle.sign ? 'crosshair' : 'pointer';
  return labelAt(p) ? 'pointer' : pointAt(p) && 'grab';
};

export function hint() {
  if (mappingOf(selectedMapping.value)) return 'Backspace: remove the mapping';
  const ids = selection.value, p = pointById(ids.at(-1));
  if (!p) return points.value.length > 0 && 'Alt+drag: marquee (+Shift: add)';
  const COPY = ['Alt+drag: copy', '⌘/Ctrl+D: duplicate'];
  if (ids.length > 1) return [`${ids.length} points`, 'Drag: move', ...COPY, ids.some((id) => canReroll(pointById(id))) && 'Enter: new random', 'Backspace: remove'].filter(Boolean).join(' · ');
  return [isLine(p) && 'Drag: slide, also past the ends · Pull away: remove', ...COPY, canReroll(p) && 'Enter: new random', 'Backspace: remove', 'Esc: leave the point'].filter(Boolean).join(' · ');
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
const text = (ctx, s, x, y, font, color = '#ececf1') => {
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color;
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

/** A point around (0, 0), at its usual size; it doesn't have to be on the canvas. */
export function drawNode(ctx, p) {
  const r = RADIUS[p.kind], off = torn.value?.id === p.id;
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
}

function drawPoint(ctx, p) {
  const c = at(p);
  if (!c) return;
  ctx.save();
  ctx.translate(c.x, c.y);
  ctx.scale(scaleOf(p), scaleOf(p));
  if (selection.value.length > 1 && selection.value.includes(p.id)) {
    ctx.strokeStyle = getComputedStyle(ctx.canvas).getPropertyValue('--canvas-select').trim() || '#4c8dff';
    ctx.lineWidth = 2;
    circle(ctx, 0, 0, RADIUS[p.kind] + 7); // outside the one that shows where you are
    ctx.stroke();
  }
  // Of another width than the model takes, or on a line between two widths: nothing to hear here.
  if (hasVector(p) && vectorOf(p)?.length !== dims.value) ctx.globalAlpha = 0.35;
  drawNode(ctx, p);
  ctx.restore();
}

function drawLabel(ctx, { trigger, point, name, w, x, y, s }) {
  const here = active.value === point;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);
  ctx.beginPath();
  ctx.roundRect(-w / 2, -LABEL / 2, w, LABEL, 5);
  ctx.fillStyle = here ? '#ffe14d' : '#202025';
  ctx.fill();
  if (selectedMapping.value === trigger) {
    ctx.strokeStyle = '#4db3e6';
    ctx.lineWidth = 2.5;
    ctx.stroke();
  }
  text(ctx, name, 0, 0.5, FONT, here ? '#202025' : undefined);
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
  for (const p of layers.value) drawPoint(ctx, p);
  for (const l of labels()) drawLabel(ctx, l);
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
