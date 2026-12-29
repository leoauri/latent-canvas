// The kinds of block, and what flows between blocks. A kind is registered, also by code outside this module:
//
//   export const dispose = blockKinds.add('invert', {
//     label: 'Invert', about: 'Turns every channel around.',
//     size: () => ({ w: 110, h: 70 }),
//     ports: () => [{ name: 'in', type: 'vector', x: 55, y: 14 }, { name: 'out', out: true, type: 'vector', x: 55, y: 56 }],
//     value: (b) => valueAt(b.id, 'in')?.map((v) => -v) ?? null,
//   });
//
//   label, about      for the Blocks window. order: its place there
//   variants          instead of one entry there: [{ label, settings }]
//   settings          what a new block starts with. They are fields of the block, shared
//   size(b)           { w, h }, px at the zoom the block was added at (it scales with the canvas)
//   ports(b)          [{ name, type, x, y (in the block), out?, takes? }]. An input takes its own type, or
//                     those in `takes`
//   value(b, port)    what an output carries now, or null while there is nothing. Reactive
//   streams(b, port)  the ids of the streams (lib/streams.js) an output emits
//   level(b, port)    0..1, how bright a port is; by default from its value
//   draw(ctx, b)      in the block's own coordinates, over its box. Reactive, like a canvas item's
//   press(b, p, e)    a press at p (in the block; p.sy in screen px): returns a gesture to take it
//   cursor(b, p)      the CSS cursor there, or nothing for a hand
//   onDrop(drop, p, b) files or an asset dropped at p (world), on block b or none; as a canvas item's onDrop:
//                     true if all is taken, or an array of the files that are
//   rate(b, port)     how many vectors per second an input takes, if it has a rate, for what records or sends to it
//   dim(b, port)      how many channels an input takes, if only one number will do, for what makes vectors for it
//   start(id)         runs while the block exists; returns the function that stops it, also for a reload
//   removed(id)       the block is gone
//
// Types: 'control' is a number, 'vector' an array of them, 'latents' a vector and/or streams of latent
// frames, 'audio' only streams. Others can be made up: any two ports of the same type fit together. `color`
// ("r,g,b") on a port paints it and, on an output, its cable, which `width` makes thicker. Null means nothing is there, which is not the same as zeros.
import { registry } from '../../lib/registry.js';
import { blockById, wires, parts, endOf } from './store.js';

export const blockKinds = registry('blocks.kinds');
export const kindOf = (b) => blockKinds.all().find((k) => k.id === b?.kind) ?? null;
export const sizeOf = (b) => kindOf(b)?.size(b) ?? { w: 140, h: 60 };
export const portsOf = (b) => kindOf(b)?.ports(b) ?? [];
export const portOf = (b, name) => portsOf(b).find((p) => p.name === name) ?? null;

/** The output wired to an input: { block, port }, or null. Wires to blocks or ports that are gone don't count. */
export function sourceOf(id, input) {
  const from = wires.value[endOf(id, input)];
  if (!from) return null;
  const [block, name] = parts(from), b = blockById(block);
  return portOf(b, name)?.out ? { block: b, port: name } : null;
}

// Two people wiring at once can close a circle, which nobody can on their own: in one, nothing flows.
const visiting = new Set();
function follow(id, port, fn, none) {
  const b = blockById(id), at = portOf(b, port), key = endOf(id, port);
  if (!at || visiting.has(key)) return none;
  visiting.add(key);
  try {
    if (at.out) return fn(kindOf(b), b, port) ?? none;
    const s = sourceOf(id, port);
    return s ? follow(s.block.id, s.port, fn, none) : none;
  } finally {
    visiting.delete(key);
  }
}
/** What a port carries now, or null. Reactive. */
export const valueAt = (id, port) => follow(id, port, (k, b, out) => k.value?.(b, out), null);
/** The streams that reach (or leave) a port. Reactive. */
export const streamsAt = (id, port) => follow(id, port, (k, b, out) => k.streams?.(b, out), []);
/** How bright a port is, 0..1. Reactive. */
export const levelAt = (id, port) => follow(id, port, (k, b, out) => k.level?.(b, out) ?? glow(k.value?.(b, out)), 0);
export const glow = (v) => (v == null ? 0 : Math.sqrt(Math.min(1, Math.max(0, ...[v].flat().map(Math.abs)))));

/**
 * What the blocks after an output need: 'dim' (channels) or 'rate' (vectors per second), or null if none says. Blocks
 * without an opinion (a gain, say) are looked through. Reactive. For what makes or records vectors.
 */
export function neededAfter(id, port, what, seen = new Set()) {
  if (seen.has(id)) return null;
  seen.add(id);
  for (const [input, output] of Object.entries(wires.value)) {
    if (output !== endOf(id, port)) continue;
    const [to, name] = parts(input), b = blockById(to);
    const need = kindOf(b)?.[what]?.(b, name);
    if (need) return need;
    for (const p of portsOf(b)) {
      const further = p.out && (p.type === 'vector' || p.type === 'latents') && neededAfter(to, p.name, what, seen);
      if (further) return further;
    }
  }
  return null;
}

/** Whether output `from` may be wired to input `to`: the types fit, and it closes no circle. */
export function fits(from, to) {
  const [fromId, fromPort] = parts(from), [toId, toPort] = parts(to);
  const a = portOf(blockById(fromId), fromPort), b = portOf(blockById(toId), toPort);
  if (!a?.out || !b || b.out || !(b.takes ?? [b.type]).includes(a.type)) return false;
  const seen = new Set(), queue = [fromId];
  for (let id; (id = queue.pop()); ) {
    if (id === toId) return false;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const [input, output] of Object.entries(wires.peek())) if (parts(input)[0] === id) queue.push(parts(output)[0]);
  }
  return true;
}
