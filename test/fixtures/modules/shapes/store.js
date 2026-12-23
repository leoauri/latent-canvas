// The boxes, and the tags people put on them: shared lists. x, y, w, h are world coordinates.
import { persist } from '@live/runtime';
import { shared, act } from '../../net/shared.js';
import { handle, version } from '../../net/session.js';

export const shapes = persist('shapes', []); // { id, x, y, w, h, label, hue?, mic? }, back to front; mic is this machine's own
export const tags = persist('shapes.tags', []); // { id, shape, text }
export const starred = persist('shapes.starred', {}); // shape id -> true

const isShape = (s) => [s?.x, s?.y, s?.w, s?.h].every(Number.isFinite) && typeof s.label === 'string';
const offs = [
  shared('shapes', shapes, { kind: 'list', label: 'edit shapes', valid: isShape, local: ['mic'] }),
  shared('shapes.tags', tags, { kind: 'list', label: 'edit tags', ids: ['shape'], valid: (t) => !!t?.shape && typeof t.text === 'string' }),
  shared('shapes.starred', starred, { kind: 'map' }),
  sweeper(),
];

export const shapeById = (id) => shapes.value.find((s) => s.id === id) ?? null;
export function addShape({ x = 0, y = 0, w = 80, h = 50, label = '' } = {}) {
  const shape = { id: crypto.randomUUID(), x, y, w, h, label };
  act('add shape', () => (shapes.value = [...shapes.peek(), shape]));
  return shape;
}
export const updateShape = (id, patch) => act('change shape', () => (shapes.value = shapes.peek().map((s) => (s.id === id ? { ...s, ...patch } : s))));
/** Moves a shape to `index` in the drawing order. */
export function moveShape(id, index) {
  const rest = shapes.peek().filter((s) => s.id !== id), shape = shapes.peek().find((s) => s.id === id);
  if (shape) act('reorder shapes', () => (shapes.value = [...rest.slice(0, index), shape, ...rest.slice(index)]));
}
const without = (map, ids) => Object.fromEntries(Object.entries(map).filter(([k]) => !ids.has(k)));
function dropOf(ids) {
  if (tags.peek().some((t) => ids.has(t.shape))) tags.value = tags.peek().filter((t) => !ids.has(t.shape));
  if (Object.keys(starred.peek()).some((k) => ids.has(k))) starred.value = without(starred.peek(), ids);
}
export const removeShape = (id) =>
  act('remove shape', () => {
    shapes.value = shapes.peek().filter((s) => s.id !== id);
    dropOf(new Set([id]));
  });
export const addTag = (shape, text) => act('tag shape', () => (tags.value = [...tags.peek(), { id: crypto.randomUUID(), shape, text }]));
export const clearTags = (shape) => act('clear tags', () => (tags.value = tags.peek().filter((t) => t.shape !== shape)));
export const toggleStar = (id) => act('star shape', () => (starred.value = starred.peek()[id] ? without(starred.peek(), new Set([id])) : { ...starred.peek(), [id]: true }));

// Someone may tag a shape while someone else removes it: what refers to shapes gone from the document is
// removed after a pause, so a merge still arriving isn't cut short.
function sweeper() {
  let timer = 0;
  const off = version.subscribe(() => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const items = handle.peek()?.doc()?.state?.shapes?.items;
      if (!items) return;
      const gone = new Set([...tags.peek().map((t) => t.shape), ...Object.keys(starred.peek())].filter((id) => !items[id]));
      if (gone.size) act('sweep tags', () => dropOf(gone));
    }, 1500);
  });
  return () => (off(), clearTimeout(timer));
}

export const dispose = () => offs.forEach((off) => off());
