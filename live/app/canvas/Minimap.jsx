// A small overview of the canvas (top left): what the canvas items say they occupy (items.js `bounds`,
// `drawMap`), everyone's cursor as a dot in their colour, and the part currently in view as a rectangle.
// Drag the rectangle (or press anywhere to centre the view there, then drag) to move around.
// The dots follow presence state as it arrives (a peer's cursor every THROTTLE_MS in net/presence.js),
// not Presence.jsx's interpolation: at this scale steps of a few px read as movement, and the map
// redraws (at most once a frame) only when something changes rather than every frame.
import { useEffect, useRef } from 'preact/hooks';
import { effect } from '@preact/signals';
import { persist } from '@live/runtime';
import { view } from './view.js';
import { canvasItems } from './items.js';
import * as presence from '../../net/presence.js';

const myCursor = persist('presence.cursor', null);

const W = 200, H = 120, PAD = 6; // px
const isRect = (r) => [r?.x, r?.y, r?.w, r?.h].every(Number.isFinite);
const clamp = (a, lo, hi) => Math.min(hi, Math.max(lo, a));

export default function Minimap() {
  const ref = useRef(null);

  useEffect(() => {
    const canvas = ref.current;
    const host = canvas.closest('.canvas');
    const ctx = canvas.getContext('2d');
    let frame = 0, hostW = 0, hostH = 0, drag = null, fit = null, stopWatching = null;

    // Fits the area with content (the view when there is none) into the box, centred.
    function fitTo(rects, v) {
      const all = rects.length ? rects : [{ x: v.x, y: v.y, w: hostW / v.zoom, h: hostH / v.zoom }];
      const x0 = Math.min(...all.map((r) => r.x)), x1 = Math.max(...all.map((r) => r.x + r.w));
      const y0 = Math.min(...all.map((r) => r.y)), y1 = Math.max(...all.map((r) => r.y + r.h));
      const s = Math.min((W - 2 * PAD) / (x1 - x0 || 1), (H - 2 * PAD) / (y1 - y0 || 1));
      return { s, ox: W / 2 - ((x0 + x1) / 2) * s, oy: H / 2 - ((y0 + y1) / 2) * s };
    }

    function paint() {
      const v = view.value;
      const items = canvasItems().map((item) => {
        try {
          return { item, rects: (item.bounds?.() ?? []).filter(isRect) };
        } catch {
          return { item, rects: [] }; // it shows up as an error where it draws
        }
      });
      if (!drag) fit = fitTo(items.flatMap((i) => i.rects), v); // frozen while dragging, so the map holds still under the pointer
      const { s, ox, oy } = fit;
      const X = (x) => ox + x * s, Y = (y) => oy + y * s;
      const css = getComputedStyle(canvas);
      const dpr = devicePixelRatio || 1;
      if (canvas.width !== W * dpr) ((canvas.width = W * dpr), (canvas.height = H * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);

      for (const { item, rects } of items) {
        ctx.save();
        try {
          if (item.drawMap) item.drawMap(ctx, { X, Y, W, H });
          else {
            ctx.fillStyle = css.getPropertyValue('--muted').trim() || '#888';
            ctx.globalAlpha = 0.5;
            for (const r of rects) ctx.fillRect(X(r.x), Y(r.y), Math.max(1, r.w * s), Math.max(1, r.h * s));
          }
        } catch (e) {
          console.warn(`canvas item ${item.id}: drawMap:`, e);
        }
        ctx.restore();
      }

      // Everyone's cursor (ours included) as a dot, kept inside the box.
      const dot = (c, color) => {
        if (!c || !Number.isFinite(c.x) || !Number.isFinite(c.y)) return;
        ctx.beginPath();
        ctx.arc(clamp(X(c.x), 2, W - 2), clamp(Y(c.y), 2, H - 2), 1.5, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
      };
      if (presence.show.value) for (const p of Object.values(presence.others.value)) dot(p.state.cursor, p.color);
      dot(myCursor.value, presence.myColor);

      // The view, kept at least a sliver inside the box: off the content, it waits at the nearest edge.
      const E = 3;
      const x = clamp(X(v.x), 0, W - E), y = clamp(Y(v.y), 0, H - E);
      const w = Math.max(E, clamp(X(v.x + hostW / v.zoom), E, W) - x), h = Math.max(E, clamp(Y(v.y + hostH / v.zoom), E, H) - y);
      ctx.fillStyle = ctx.strokeStyle = css.getPropertyValue('--canvas-select').trim() || '#4c8dff';
      ctx.globalAlpha = 0.08;
      ctx.fillRect(x, y, w, h);
      ctx.globalAlpha = 1;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x, y, w, h);
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(() => ((frame = 0), draw()));
    };
    // As in Canvas.jsx: a new frame when a signal this one read changes.
    function draw() {
      stopWatching?.();
      let painted = false;
      stopWatching = effect(() => {
        if (painted) return schedule();
        painted = true;
        paint();
      });
    }

    const local = (e) => {
      const rc = canvas.getBoundingClientRect();
      return [e.clientX - rc.left, e.clientY - rc.top];
    };
    // Moves the view so that its top left lands at map point (mx, my).
    const placeView = (mx, my) => (view.value = { ...view.peek(), x: (mx - fit.ox) / fit.s, y: (my - fit.oy) / fit.s });
    const onDown = (e) => {
      if (e.button !== 0 || !fit) return;
      e.preventDefault();
      const v = view.peek();
      const [mx, my] = local(e);
      const vx = fit.ox + v.x * fit.s, vy = fit.oy + v.y * fit.s, vw = (hostW / v.zoom) * fit.s, vh = (hostH / v.zoom) * fit.s;
      const inside = mx >= vx && mx <= vx + vw && my >= vy && my <= vy + vh;
      // Grab the rectangle where pressed; elsewhere, centre it on the press.
      drag = inside ? { dx: mx - vx, dy: my - vy } : { dx: vw / 2, dy: vh / 2 };
      if (!inside) placeView(mx - drag.dx, my - drag.dy);
      canvas.setPointerCapture(e.pointerId);
      canvas.style.cursor = 'grabbing';
    };
    const onMove = (e) => {
      if (!drag) return;
      const [mx, my] = local(e);
      placeView(mx - drag.dx, my - drag.dy);
    };
    const onUp = () => {
      if (!drag) return;
      drag = null;
      canvas.style.cursor = '';
      schedule(); // refit now that the pointer let go
    };
    const listeners = [
      ['pointerdown', onDown],
      ['pointermove', onMove],
      ['pointerup', onUp],
      ['pointercancel', onUp],
    ];
    for (const [type, fn] of listeners) canvas.addEventListener(type, fn);
    const resize = new ResizeObserver(() => ((hostW = host.clientWidth), (hostH = host.clientHeight), draw()));
    resize.observe(host);

    return () => {
      for (const [type, fn] of listeners) canvas.removeEventListener(type, fn);
      resize.disconnect();
      stopWatching?.();
      cancelAnimationFrame(frame);
    };
  }, []);

  return <canvas ref={ref} class="minimap" style={{ width: `${W}px`, height: `${H}px` }} title="Overview: drag to move the view" />;
}
