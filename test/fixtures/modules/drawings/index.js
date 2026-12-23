import { addCanvasItem } from '../../app/canvas/items.js';
import { drawings } from './store.js';

export const dispose = addCanvasItem('drawings', {
  draw(ctx, view) {
    for (const { x, y, points } of drawings.value) {
      ctx.beginPath();
      for (let i = 0; i + 1 < points.length; i += 2) ctx.lineTo((x + points[i] - view.x) * view.zoom, (y + points[i + 1] - view.y) * view.zoom);
      ctx.stroke();
    }
  },
  bounds: () => drawings.value.map(({ x, y }) => ({ x, y, w: 1, h: 1 })),
});
