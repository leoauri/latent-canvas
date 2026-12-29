// The patch on the canvas: drawing, moving and wiring blocks, and drops.
import { signal } from '@preact/signals';
import { toScreen } from '../../app/canvas/view.js';
import { blocks, wires, updateBlock, removeBlock, blockById, setWire, scaleOf, endOf, parts } from './store.js';
import { blockKinds, kindOf, sizeOf, portsOf, portOf, levelAt, fits } from './kinds.js';

const CABLES = { control: ['200,200,215', 1.5], vector: ['110,170,255', 4], latents: ['110,170,255', 4], audio: ['255,190,80', 2] }; // color, width
const styleOf = (port) => { const [color, width] = CABLES[port.type] ?? CABLES.control; return [port.color ?? color, port.width ?? width]; };
const REACH = 14;
const dragging = signal(null); // { from: "<block>:<port>", x, y }
const focused = signal(null); // the block under the mouse, or pressed last: it shows its ×

const place = (b, port) => ({ ...port, id: endOf(b.id, port.name), x: b.x + port.x * scaleOf(b), y: b.y + port.y * scaleOf(b), scale: scaleOf(b) });
const allPorts = () => blocks.value.flatMap((b) => portsOf(b).map((p) => place(b, p)));
const portAt = (p, ok = () => true) => {
  const dist = (q) => Math.hypot(q.x - p.x, q.y - p.y);
  return allPorts().filter((q) => dist(q) <= REACH * q.scale && ok(q)).sort((a, b) => dist(a) - dist(b))[0];
};
const rectOf = (b) => {
  const { w, h } = sizeOf(b), s = scaleOf(b);
  return { x: b.x, y: b.y, w: w * s, h: h * s };
};
export const bounds = () => blocks.value.map(rectOf);
const blockAt = (p) => blocks.value.findLast((b) => {
  const { x, y, w, h } = rectOf(b);
  return p.x >= x && p.x <= x + w && p.y >= y && p.y <= y + h;
});
const inside = (b, p) => ({ ...p, x: (p.x - b.x) / scaleOf(b), y: (p.y - b.y) / scaleOf(b) });
const onClose = (b, p) => {
  const q = inside(b, p);
  return focused.peek() === b.id && Math.hypot(q.x - sizeOf(b).w + 12, q.y - 12) <= 9;
};

function dragWire(from, p) {
  dragging.value = { from, x: p.x, y: p.y };
  return {
    move: (q) => (dragging.value = { from, x: q.x, y: q.y }),
    up(q) {
      dragging.value = null;
      const to = portAt(q, (t) => fits(from, t.id));
      if (to) setWire(to.id, from);
    },
    cancel: () => (dragging.value = null),
  };
}

export function onPointerDown(p, e) {
  if (e.button !== 0) return;
  const b = blockAt(p);
  if (b && onClose(b, p)) return removeBlock(b.id), {};
  focused.value = b?.id ?? null;
  const port = portAt(p);
  if (port?.out) return dragWire(port.id, p);
  const from = port && wires.peek()[port.id];
  if (from) return setWire(port.id, null), portOf(blockById(parts(from)[0]), parts(from)[1]) ? dragWire(from, p) : {};
  if (!b) return;
  const gesture = kindOf(b)?.press?.(b, inside(b, p), e);
  if (gesture) {
    const local = (fn) => fn && ((q, ev) => fn(inside(b, q), ev));
    return { ...gesture, move: local(gesture.move), up: local(gesture.up) };
  }
  return {
    move: (q) => updateBlock(b.id, { x: b.x + q.x - p.x, y: b.y + q.y - p.y }),
    cancel: () => updateBlock(b.id, { x: b.x, y: b.y }),
  };
}

export function cursor(p) {
  const b = blockAt(p);
  if (focused.peek() !== (b?.id ?? null)) focused.value = b?.id ?? null;
  if (b && onClose(b, p)) return 'pointer';
  if (portAt(p)) return 'crosshair';
  return b && (kindOf(b)?.cursor?.(b, inside(b, p)) || 'grab');
}

/** The kind of the block it is dropped on is asked first, then the others. Each gets the files the ones before left. */
export async function onDrop(drop, p) {
  const b = blockAt(p) ?? null, mine = kindOf(b);
  const taken = [];
  for (const k of [mine, ...blockKinds.all().filter((x) => x.id !== mine?.id)]) {
    const files = drop.files?.filter((f) => !taken.includes(f)) ?? [];
    if (taken.length && !files.length) break;
    const took = await k?.onDrop?.({ ...drop, files }, p, b);
    if (Array.isArray(took)) taken.push(...took);
    else if (took) return true;
  }
  return taken.length ? taken : false;
}

// ---- drawing ---------------------------------------------------------------------------------

function dot(ctx, port, level) {
  const { x, y, scale } = port, [color] = styleOf(port);
  ctx.fillStyle = `rgba(${color},${0.15 + 0.85 * level})`;
  ctx.strokeStyle = `rgba(${color},0.7)`;
  ctx.lineWidth = scale;
  ctx.beginPath();
  ctx.arc(x, y, 6 * scale, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
}

function cable(ctx, a, b) {
  const bend = Math.min(80 * a.scale, Math.max(20 * a.scale, Math.abs(b.y - a.y) / 2));
  const [color, width] = styleOf(a);
  ctx.strokeStyle = `rgba(${color},0.8)`;
  ctx.lineWidth = width * a.scale;
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.bezierCurveTo(a.x, a.y + bend, b.x, b.y - bend, b.x, b.y);
  ctx.stroke();
}

function drawBlock(ctx, b) {
  const { w, h } = sizeOf(b), kind = kindOf(b);
  ctx.save();
  ctx.translate(b.x, b.y);
  ctx.scale(scaleOf(b), scaleOf(b));
  ctx.lineWidth = 1;
  ctx.fillStyle = '#202025';
  ctx.strokeStyle = '#55555f';
  ctx.beginPath();
  ctx.roundRect(0, 0, w, h, 10);
  ctx.fill();
  ctx.stroke();
  ctx.save();
  if (kind) kind.draw?.(ctx, b);
  else {
    ctx.fillStyle = '#9a9aa3';
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillText(`“${b.kind}” isn't on this page`, 10, 34, w - 20);
  }
  ctx.restore();
  if (focused.value === b.id) {
    ctx.strokeStyle = '#9a9aa3';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (const s of [-1, 1]) ctx.moveTo(w - 12 - 4, 12 - 4 * s), ctx.lineTo(w - 12 + 4, 12 + 4 * s);
    ctx.stroke();
  }
  ctx.restore();
}

export function draw(ctx, view) {
  ctx.translate(...toScreen(0, 0, view));
  ctx.scale(view.zoom, view.zoom);
  for (const b of blocks.value) {
    drawBlock(ctx, b);
    for (const p of portsOf(b)) dot(ctx, place(b, p), levelAt(b.id, p.name));
  }
  const at = Object.fromEntries(allPorts().map((p) => [p.id, p]));
  for (const [to, from] of Object.entries(wires.value)) if (at[from]?.out && at[to]) cable(ctx, at[from], at[to]);
  const d = dragging.value;
  if (d && at[d.from]) cable(ctx, at[d.from], d);
}
