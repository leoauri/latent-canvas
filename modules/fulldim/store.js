// The points, as everyone in the session has them, and which one this page is at.
import { computed } from '@preact/signals';
import { persist } from '@live/runtime';
import { shared, act } from '../../net/shared.js';
import { view } from '../../app/canvas/view.js';
import { registry } from '../../lib/registry.js';
import { randomVector, unexploredVector, randomSpiral, spiralOffset, mix, pack, unpack } from './space.js';

/**
 * { id, kind, scale, … }, back to front. x, y: the middle, in the world. scale: world units per px it is drawn with. Vectors are strings (space.js: pack, unpack).
 *   origin              { x, y }: all zeros
 *   random, unexplored  { x, y, v }
 *   copy                { x, y, v }: a vector that was found on a line
 *   spiral              { x, y, freqs, phases }: has no vector itself
 *   mix                 { a, b, t }: on the line from point a to point b
 *   walk                { a, b, t }: on the line from point a to spiral b, along the spiral around a
 */
export const points = persist('fulldim.points', []);
/** The point whose vector goes out, on this page. */
export const active = persist('fulldim.active', null);
/** The point pressed last, on this page: it shows its handles, and shortcuts are for it. */
export const selected = persist('fulldim.selected', null);
/** How many dimensions new points get is said by what connects them to something: widths.add('<its id>', { dim: () => 12 or null }). Reactive. */
export const widths = registry('fulldim.widths');
export const wantedDim = computed(() => widths.all().map((w) => w.dim()).find(Boolean) ?? null);
const tried = persist('fulldim.tried', []); // unexplored vectors that were replaced, so that they don't come up again

const FREE = ['origin', 'random', 'unexplored', 'copy', 'spiral'];
/** The scale at which something new has its usual size on the screen, at the zoom there is now. */
export const newScale = () => 1 / view.peek().zoom;
export const scaleOf = (p) => (p?.scale > 0 && Number.isFinite(p.scale) ? p.scale : 1);
export const isLine = (p) => p?.kind === 'mix' || p?.kind === 'walk';
export const hasVector = (p) => !!p && p.kind !== 'spiral';
export const canReroll = (p) => ['random', 'unexplored', 'spiral', 'walk'].includes(p?.kind);

function valid(p) {
  if (isLine(p)) return typeof p.a === 'string' && typeof p.b === 'string' && Number.isFinite(p.t);
  if (!FREE.includes(p?.kind) || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return false;
  if (p.kind === 'spiral') return !!unpack(p.freqs) && unpack(p.freqs).length === unpack(p.phases)?.length;
  return p.kind === 'origin' || !!unpack(p.v);
}
export const dispose = shared('fulldim.points', points, { kind: 'list', label: 'edit points', ids: ['a', 'b', 'v', 'freqs', 'phases'], valid });

const byId = computed(() => new Map(points.value.map((p) => [p.id, p])));
export const pointById = (id) => byId.value.get(id) ?? null;

export const DEFAULT_DIM = 128;
const widthOf = (p) => unpack(p.v ?? p.freqs)?.length;
/** The width of new vectors: what `widths` says; without that, the one of the points there are. */
export const dims = computed(() => wantedDim.value ?? points.value.map(widthOf).findLast(Boolean) ?? DEFAULT_DIM);

/** Where a point is, or null for a line that lost an end. */
export function placeOf(p) {
  if (!isLine(p)) return p ? { x: p.x, y: p.y } : null;
  const a = pointById(p.a), b = pointById(p.b);
  return a && b && !isLine(a) && !isLine(b) ? { x: a.x + (b.x - a.x) * p.t, y: a.y + (b.y - a.y) * p.t } : null;
}

/** Its vector, or null: it has none, an end is gone, or its ends are of different widths. Reactive. */
export function vectorOf(p, originDim) {
  if (!hasVector(p)) return null;
  if (p.kind === 'origin') return Array(originDim ?? dims.value).fill(0);
  if (!isLine(p)) return unpack(p.v);
  const a = pointById(p.a), b = pointById(p.b);
  if (!a || !b || isLine(a) || isLine(b)) return null;
  const dim = widthOf(a) ?? widthOf(b); // an origin fits the other end, whatever this page is connected to
  const from = vectorOf(a, dim);
  if (p.kind === 'mix') {
    const to = vectorOf(b, dim);
    return from && from.length === to?.length ? mix(from, to, p.t) : null;
  }
  if (b.kind !== 'spiral') return null;
  const spiral = { freqs: unpack(b.freqs), phases: unpack(b.phases) };
  return from && from.length === spiral.freqs?.length ? spiralOffset(spiral, p.t).map((o, i) => from[i] + o) : null;
}
export const activeVector = computed(() => vectorOf(pointById(active.value)));

const known = () => [...points.peek().map((p) => vectorOf(p)).filter(Boolean), ...tried.peek()];
/** The random part of a point, new. */
function roll(kind) {
  const dim = dims.peek();
  if (kind === 'random') return { v: pack(randomVector(dim)) };
  if (kind === 'unexplored') return { v: pack(unexploredVector(dim, known())) };
  if (kind !== 'spiral') return {};
  const { freqs, phases } = randomSpiral(dim);
  return { freqs: pack(freqs), phases: pack(phases) };
}

/** Selects a point and, if it has a vector, goes there. Null selects nothing; the active one stays. */
export function goTo(id) {
  selected.value = id;
  if (hasVector(pointById(id))) active.value = id;
}
/** Goes nowhere: no vector is active. */
export const leave = () => void (active.value = null);

export function addPoint(kind, fields = {}) {
  const p = { scale: newScale(), ...(fields.v ? {} : roll(kind)), ...fields, id: crypto.randomUUID(), kind };
  if (kind !== 'unexplored') tried.value = [];
  act(`add ${kind}`, () => (points.value = [...points.peek(), p]));
  return p;
}
export const updatePoint = (id, patch) => void (points.value = points.peek().map((p) => (p.id === id ? { ...p, ...patch } : p)));

/** Lines go with their ends. */
export function removePoint(id) {
  act('remove point', () => (points.value = points.peek().filter((p) => p.id !== id && !(isLine(p) && (p.a === id || p.b === id)))));
  for (const s of [active, selected]) if (!points.peek().some((p) => p.id === s.peek())) s.value = null;
}

/** New random numbers for a point; for a spiral, or a place on it, a new spiral. */
export function reroll(id) {
  let p = pointById(id);
  if (p?.kind === 'walk') p = pointById(p.b);
  if (!canReroll(p)) return;
  if (p.kind === 'unexplored') tried.value = [...tried.peek(), unpack(p.v)].slice(-500);
  act(`new ${p.kind}`, () => updatePoint(p.id, roll(p.kind)));
  // A spiral is heard through a place on it.
  const on = (w) => w?.kind === 'walk' && w.b === p.id;
  if (p.kind === 'spiral' && !on(pointById(active.peek()))) active.value = points.peek().findLast(on)?.id ?? active.peek();
}

/** The place on a line as a point of its own, next to it. The same place twice gives the same point. */
export function pin(id) {
  const p = pointById(id), v = vectorOf(p), at = placeOf(p);
  if (!v || !at) return null;
  const packed = pack(v), there = points.peek().find((q) => q.kind === 'copy' && q.v === packed);
  if (there) return there;
  const a = pointById(p.a), b = pointById(p.b), d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const side = { x: -(b.y - a.y) / d || 0, y: (b.x - a.x) / d || (b.y === a.y ? 1 : 0) };
  const far = 14 * scaleOf(p) + 36 * newScale();
  return addPoint('copy', { x: at.x + side.x * far, y: at.y + side.y * far, v: packed });
}

export function canLink(fromId, toId) {
  const from = pointById(fromId), to = pointById(toId);
  if (!from || !to || from === to || isLine(from)) return false;
  return to.kind !== 'spiral' || hasVector(from);
}
/** Puts a line between two points. A place on a line is pinned first, and that is linked. */
export function link(fromId, toId) {
  if (!canLink(fromId, toId)) return null;
  const from = pointById(fromId), to = isLine(pointById(toId)) ? pin(toId) : pointById(toId);
  if (!to || to.id === fromId) return null;
  const spiral = [from, to].find((p) => p.kind === 'spiral');
  if (spiral) return addPoint('walk', { a: (spiral === from ? to : from).id, b: spiral.id, t: 0.5 });
  return addPoint('mix', { a: fromId, b: to.id, t: 0.5 });
}
