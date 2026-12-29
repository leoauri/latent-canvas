// The points, as everyone in the session has them, and which one this page is at.
import { batch, computed } from '@preact/signals';
import { persist } from '@live/runtime';
import { shared, act } from '../../net/shared.js';
import { view } from '../../app/canvas/view.js';
import { registry } from '../../lib/registry.js';
import { randomVector, unexploredVector, randomSpiral, spiralOffset, mix, pack, unpack } from './space.js';

/**
 * { id, kind, scale, … }, back to front (places on a line are in front of all the others: `layers`). x, y: the middle, in the world. scale: world units per px it is drawn with. Vectors are strings (space.js: pack, unpack).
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
/**
 * What takes you to which point: { [trigger]: { point: id, label } }. A trigger is any string that whatever is pressed goes
 * by ('cc:1:32', 'key:q'); nothing presses one here.
 */
export const mappings = persist('fulldim.mappings', {});
/** The trigger whose label is selected, on this page. */
export const selectedMapping = persist('fulldim.selectedMapping', null);
const offs = [
  shared('fulldim.mappings', mappings, { kind: 'map', label: 'edit mappings', valid: (m) => typeof m?.point === 'string' && (m.label == null || typeof m.label === 'string') }),
  shared('fulldim.points', points, { kind: 'list', label: 'edit points', ids: ['a', 'b', 'v', 'freqs', 'phases'], valid }),
];
export const dispose = () => offs.forEach((off) => off());

const byId = computed(() => new Map(points.value.map((p) => [p.id, p])));
export const pointById = (id) => byId.value.get(id) ?? null;
/** Back to front, as drawn and pressed. A place on a line is small and starts on top of a point: behind one it would be lost. */
export const layers = computed(() => [...points.value.filter((p) => !isLine(p)), ...points.value.filter(isLine)]);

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
  selectedMapping.value = null;
  if (hasVector(pointById(id))) active.value = id;
}
/** Goes nowhere: no vector is active. */
export const leave = () => void (active.value = null);

const forget = () => tried.peek().length && (tried.value = []); // exploring went on elsewhere

/** A point that is not on the canvas yet. */
export const newPoint = (kind, fields = {}) => ({ scale: newScale(), ...(fields.v ? {} : roll(kind)), ...fields, id: crypto.randomUUID(), kind });
/** Puts it there: in front, or right behind the point with the id `behind`. */
export function placePoint(p, behind) {
  if (p.kind !== 'unexplored' && p.kind !== 'spiral') forget();
  act(`add ${p.kind}`, () => {
    const i = points.peek().findIndex((q) => q.id === behind);
    points.value = i < 0 ? [...points.peek(), p] : points.peek().toSpliced(i, 0, p);
  });
  return p;
}
export const addPoint = (kind, fields) => placePoint(newPoint(kind, fields));
export function updatePoint(id, patch) {
  if ('t' in patch) forget();
  points.value = points.peek().map((p) => (p.id === id ? { ...p, ...patch } : p));
}

/** Lines go with their ends, and mappings with their point. */
export function removePoint(id) {
  const gone = new Set(points.peek().filter((p) => p.id === id || (isLine(p) && (p.a === id || p.b === id))).map((p) => p.id));
  act('remove point', () => {
    points.value = points.peek().filter((p) => !gone.has(p.id));
    keepMappings((_, m) => !gone.has(m.point));
  });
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

/** The point that pinning a place on a line would give, if there is one: its copy, or the point it lies on and is the same as. */
function pinned(p) {
  const v = vectorOf(p), at = placeOf(p);
  if (!v || !at) return null;
  const packed = pack(v), there = points.peek().find((q) => q.kind === 'copy' && q.v === packed);
  return there ?? points.peek().findLast((q) => {
    const w = !isLine(q) && Math.hypot(q.x - at.x, q.y - at.y) < 0.01 * scaleOf(q) && vectorOf(q, v.length);
    return w && w.length === v.length && w.every((x, i) => Math.abs(x - v[i]) < 1e-6);
  }) ?? null;
}
/**
 * The place on a line as a point of its own, right behind it, with the same centre: its rim shows around the place, so it is
 * never made smaller than that. The same place twice gives the same point.
 */
export function pin(id) {
  const p = pointById(id), v = vectorOf(p), at = placeOf(p);
  if (!v || !at) return null;
  return pinned(p) ?? placePoint(newPoint('copy', { ...at, v: pack(v), scale: Math.max(newScale(), scaleOf(p)) }), id);
}

export function canLink(fromId, toId) {
  const from = pointById(fromId), to = pointById(toId);
  if (!from || !to || from === to || isLine(from)) return false;
  if (isLine(to)) return pinned(to) !== from; // only a place that is `from` itself has nothing to go to
  return to.kind !== 'spiral' || hasVector(from);
}
/**
 * Puts a line between two points. A place on a line is pinned first, and that is linked. The new place starts on top of the
 * point that was linked from (or on the end that has a vector), so that sliding it starts from what is heard there. It is
 * never bigger than that point is drawn, which could not be pressed any more.
 */
export function link(fromId, toId) {
  if (!canLink(fromId, toId)) return null;
  const from = pointById(fromId), to = isLine(pointById(toId)) ? pin(toId) : pointById(toId);
  if (!to || to.id === fromId) return null;
  const spiral = [from, to].find((p) => p.kind === 'spiral'), a = spiral === from ? to : from;
  return addPoint(spiral ? 'walk' : 'mix', { a: a.id, b: (a === from ? to : from).id, t: 0, scale: Math.min(newScale(), scaleOf(a)) });
}

// ---- mappings ----------------------------------------------------------------------------------

/** The mapping of a trigger, or null: it has none, or its point is gone, which leaves the trigger free. */
export function mappingOf(trigger) {
  const m = Object.hasOwn(mappings.value, trigger) ? mappings.value[trigger] : null;
  return m && pointById(m.point) ? m : null;
}
function keepMappings(keep) {
  const all = Object.entries(mappings.peek()), kept = all.filter(([trigger, m]) => keep(trigger, m));
  if (kept.length < all.length) mappings.value = Object.fromEntries(kept);
}
/** Maps a trigger to a point that has a vector. A point has one mapping, and a trigger one point: this one replaces others. */
export function setMapping(trigger, id, { label } = {}) {
  if (!hasVector(pointById(id))) return false;
  act('map to point', () => {
    keepMappings((t, m) => m.point !== id);
    mappings.value = { ...mappings.peek(), [trigger]: { point: id, label: label ?? trigger } };
  });
  return true;
}
export function removeMapping(trigger) {
  act('remove mapping', () => keepMappings((t) => t !== trigger));
  if (selectedMapping.peek() === trigger) selectedMapping.value = null;
}
/**
 * A trigger was pressed (a button, a key: once per press). Goes to its point; one that is free is mapped to the active
 * point, if that has no mapping yet. A place on a line would slide away under it, so a pinned copy is mapped, and the place
 * stays the active one. Returns the point, or null if nothing happened.
 */
export function press(trigger, { label } = {}) {
  const to = mappingOf(trigger)?.point;
  if (to) {
    const chosen = selectedMapping.peek();
    batch(() => {
      goTo(to);
      if (chosen) (selected.value = null), (selectedMapping.value = chosen); // Delete stays for the mapping, not the point
    });
    return pointById(to);
  }
  const p = pointById(active.peek());
  if (!vectorOf(p)) return null;
  return act('map to point', () => {
    const q = isLine(p) ? pin(p.id) : p;
    if (!q || Object.values(mappings.peek()).some((m) => m.point === q.id)) return null;
    return setMapping(trigger, q.id, { label }) ? q : null;
  });
}
