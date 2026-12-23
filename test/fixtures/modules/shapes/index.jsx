import { addCanvasItem } from '../../app/canvas/items.js';
import { addPill } from '../../ui/pills.jsx';
import { shapes, addShape, updateShape } from './store.js';
import './shapes.css';

const hit = (p) => shapes.value.findLast((s) => p.x >= s.x && p.x <= s.x + s.w && p.y >= s.y && p.y <= s.y + s.h);

const offs = [
  addCanvasItem('shapes', {
    draw(ctx, view) {
      ctx.fillStyle = '#8a63d2';
      for (const s of shapes.value) ctx.fillRect((s.x - view.x) * view.zoom, (s.y - view.y) * view.zoom, s.w * view.zoom, s.h * view.zoom);
    },
    bounds: () => shapes.value,
    cursor: (p) => hit(p) && 'move',
    onPointerDown(p) {
      const s = hit(p);
      return s && { move: (q) => updateShape(s.id, { x: s.x + q.x - p.x, y: s.y + q.y - p.y }) };
    },
    hint: () => shapes.value.length > 0 && 'Drag a box to move it',
  }),
  addPill('shapes', { Pill: () => <button class="net-pill shapes-pill" onClick={() => addShape()}>Add box ({shapes.value.length})</button> }),
];

export const dispose = () => offs.forEach((off) => off());
