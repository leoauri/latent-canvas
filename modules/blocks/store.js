// The patch as everyone in the session has it: the blocks and the wires between them.
import { persist } from '@live/runtime';
import { view } from '../../app/canvas/view.js';
import { shared, act } from '../../net/shared.js';

/** { id, kind, x, y (world, top left), scale (world units per unit of its kind's drawing), …settings of its kind }, back to front. */
export const blocks = persist('blocks.blocks', []);
/** Input -> the output wired to it, each "<block id>:<port>". An input takes one wire. */
export const wires = persist('blocks.wires', {});

const offs = [
  shared('blocks', blocks, { kind: 'list', label: 'edit blocks', valid: (b) => typeof b?.kind === 'string' && Number.isFinite(b.x) && Number.isFinite(b.y) }),
  shared('blocks.wires', wires, { kind: 'map', label: 'edit wires', valid: (from) => typeof from === 'string' }),
];
export const dispose = () => offs.forEach((off) => off());

/** The scale at which a new block has its usual size on the screen, at the zoom there is now. */
export const newScale = () => 1 / view.peek().zoom;
export const scaleOf = (b) => (b?.scale > 0 && Number.isFinite(b.scale) ? b.scale : 1);
export const blockById = (id) => blocks.value.find((b) => b.id === id) ?? null;
export const endOf = (id, port) => `${id}:${port}`;
/** "<block id>:<port>" -> [block id, port] */
export const parts = (end) => [end.slice(0, end.lastIndexOf(':')), end.slice(end.lastIndexOf(':') + 1)];

export function addBlock(kind, { x = 0, y = 0, ...settings } = {}) {
  const block = { scale: newScale(), ...settings, id: crypto.randomUUID(), kind, x, y };
  act('add block', () => (blocks.value = [...blocks.peek(), block]));
  return block;
}
export const updateBlock = (id, patch) => void (blocks.value = blocks.peek().map((b) => (b.id === id ? { ...b, ...patch } : b)));
export const removeBlock = (id) =>
  act('remove block', () => {
    blocks.value = blocks.peek().filter((b) => b.id !== id);
    wires.value = Object.fromEntries(Object.entries(wires.peek()).filter((ends) => ends.every((end) => parts(end)[0] !== id)));
  });
/** Wires output `from` to input `to`; without `from`, unplugs `to`. */
export function setWire(to, from) {
  const { [to]: _, ...rest } = wires.peek();
  act(from ? 'connect blocks' : 'disconnect blocks', () => (wires.value = from ? { ...rest, [to]: from } : rest));
}
