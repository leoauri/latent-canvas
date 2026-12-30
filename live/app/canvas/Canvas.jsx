// The infinite canvas: draws what modules put on it (items.js) and hands them presses and drops.
// Touchpad: two-finger scroll pans, pinch zooms. Mouse: wheel pans (shift for horizontal),
// ctrl+wheel zooms, middle-drag pans. Touch: one finger pans where nothing takes it, two pinch.
import { useEffect, useRef } from 'preact/hooks';
import { effect } from '@preact/signals';
import { logs, env } from '@live/runtime';
import { view, panBy, zoomAt, toWorld } from './view.js';
import { canvasItems } from './items.js';
import Minimap from './Minimap.jsx';
import Presence from './Presence.jsx';
import './locate.js'; // guides can point at what is on it
import { isAssetDrag, assetOf, readDrop } from '../assetDrag.js';
import * as blobs from '../../net/blobs.js';
import './canvas.css';

/**
 * A message over the canvas, above the pill row. A note (`ms` 0) stays until removed. Errors also go to
 * the console (the app log agents read), and a click dismisses them. Returns the element.
 */
export function showMessage(msg, { ms = 10000, kind = 'error' } = {}) {
  const el = document.createElement('div');
  el.className = `canvas-message canvas-message-${kind}`;
  el.textContent = msg;
  if (kind === 'error') {
    console.warn(`canvas: ${msg}`);
    el.title = 'Click to dismiss';
    el.onclick = () => el.remove();
  }
  const host = document.querySelector('.canvas'), above = host?.querySelector(':scope > .canvas-message:last-of-type');
  if (above) el.style.bottom = `${host.getBoundingClientRect().bottom - above.getBoundingClientRect().top + 6}px`; // on top of those that are there
  host?.append(el);
  if (ms) setTimeout(() => el.remove(), ms);
  return el;
}

// An item that throws is reported once per message, and doesn't keep the others from working.
const failed = new Map(); // `${id}:${call}` -> last message
function call(item, name, ...args) {
  const key = `${item.id}:${name}`;
  try {
    const r = item[name]?.(...args);
    failed.delete(key);
    return r;
  } catch (e) {
    const text = String(e?.message || e);
    if (failed.get(key) !== text) logs.reportError(e, `canvas item ${item.id}: ${name}`);
    failed.set(key, text);
  }
}
const frontFirst = () => canvasItems().reverse();

/** Stores dropped files in the assets. `rest`: something on the canvas took others of the same drop. */
async function addAssets(files, rest) {
  const what = files.length === 1 ? `“${files[0].name}”` : `${files.length} files`;
  try {
    for (const f of files) await blobs.put(f, { name: f.name, type: f.type || null });
    showMessage(rest ? `Nothing on the canvas takes ${what} of these: added to Assets` : `${what} added to Assets`, { ms: rest ? 8000 : 4000, kind: 'note' });
  } catch (err) {
    showMessage(`${what} not added to Assets: ${err.message || err}`);
  }
}

async function drop(dataTransfer, p) {
  // Both read the event's data now, inside the event; a dropped folder's own files are read after it.
  const asset = assetOf(dataTransfer);
  const reading = asset ? { files: new Map() } : readDrop(dataTransfer);
  const files = [...(await reading).files.values()];
  let rest = files;
  if (!asset && !files.length) return;
  for (const item of frontFirst()) {
    const took = await call(item, 'onDrop', { files: rest, asset }, p);
    if (Array.isArray(took)) rest = rest.filter((f) => !took.includes(f));
    if (took && (!Array.isArray(took) || (files.length && !rest.length))) return;
  }
  if (rest.length) return addAssets(rest, rest.length < files.length);
  showMessage(`Nothing on the canvas takes “${asset.name ?? 'this file'}”`, { ms: 4000, kind: 'note' });
}

export default function Canvas() {
  const ref = useRef(null);

  useEffect(() => {
    const canvas = ref.current;
    const host = canvas.parentElement;
    const ctx = canvas.getContext('2d');
    let w = 0, h = 0, dpr = 1, frame = 0, drag = null, stopWatching = null;

    // The cursor depends on what is under the pointer, which also changes while that rests: so it is asked for again with
    // every frame. Asking can itself bring about a frame (an item writes what is hovered). That one asks too, in case
    // something else changed as well, but not the next: an item that writes something new each time would never stop.
    let pointer = null; // the last event of a pointer that hovers, while it is over the canvas
    let asking = false, ours = false, turns = 0; // ours: the frame due is only from asking; turns: such frames in a row
    let stopAsking = null;

    const schedule = () => {
      if (!asking) ours = false;
      if (frame) return;
      ours = asking;
      frame = requestAnimationFrame(() => {
        frame = 0;
        turns = ours ? turns + 1 : 0;
        draw();
        if (turns < 2 && pointer && document.elementFromPoint(pointer.clientX, pointer.clientY) === canvas) askCursor();
      });
    };
    function askCursor() {
      if (drag || !pointer) return; // a gesture sets its own
      stopAsking?.();
      let asked = false;
      asking = true;
      try {
        stopAsking = effect(() => {
          if (asked) return schedule();
          asked = true;
          const p = at(pointer);
          let cursor = '';
          for (const item of frontFirst()) if ((cursor = call(item, 'cursor', p) || '')) break;
          canvas.style.cursor = cursor;
        });
      } finally {
        asking = false;
      }
    }
    // Painting inside an effect tells which signals the frame read: when one changes, a new frame
    // (with an effect of its own) is due.
    function draw() {
      stopWatching?.();
      let painted = false;
      stopWatching = effect(() => {
        if (painted) return schedule();
        painted = true;
        paint();
      });
    }
    function paint() {
      const v = view.value;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      for (const item of canvasItems()) {
        ctx.save();
        call(item, 'draw', ctx, v, { w, h });
        ctx.restore();
      }
    }

    const local = (e) => {
      const r = canvas.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    };
    const at = (e) => {
      const [sx, sy] = local(e);
      const [x, y] = toWorld(sx, sy, view.peek());
      return { x, y, sx, sy };
    };

    const onWheel = (e) => {
      e.preventDefault(); // also stops browser zoom and swipe-back navigation
      const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? h : 1;
      if (e.ctrlKey || e.metaKey) {
        // Touchpad pinch arrives as ctrl+wheel (Chrome, Firefox); clamp for mouse wheels.
        zoomAt(...local(e), Math.exp(-Math.max(-50, Math.min(50, e.deltaY * k)) * 0.01));
      } else panBy(e.deltaX * k, e.deltaY * k);
    };
    // Safari sends pinch as gesture events instead.
    let gestureScale = 1;
    const onGestureStart = (e) => (e.preventDefault(), (gestureScale = 1));
    const onGestureEnd = (e) => e.preventDefault();
    const onGestureChange = (e) => {
      e.preventDefault();
      zoomAt(...local(e), e.scale / gestureScale);
      gestureScale = e.scale;
    };

    const touches = new Map(); // pointerId -> [sx, sy]
    const spread = () => {
      const [[ax, ay], [bx, by]] = [...touches.values()];
      return { x: (ax + bx) / 2, y: (ay + by) / 2, d: Math.max(1, Math.hypot(ax - bx, ay - by)) };
    };
    const onPointerDown = (e) => {
      if (e.pointerType === 'touch') {
        pointer = null;
        touches.set(e.pointerId, local(e));
        if (touches.size === 2) {
          // The second finger: whatever the first one was doing gives way to the pinch.
          drag?.gesture?.cancel?.();
          canvas.setPointerCapture(e.pointerId);
          return void (drag = { pinch: spread() });
        }
        if (touches.size > 2) return;
      }
      if (drag) return;
      const pan = () => (drag = { id: e.pointerId, x: e.clientX, y: e.clientY });
      if (e.button === 1) (e.preventDefault(), pan());
      else {
        const p = at(e);
        for (const item of frontFirst()) {
          const gesture = call(item, 'onPointerDown', p, e);
          if (!gesture) continue;
          drag = { id: e.pointerId, gesture };
          break;
        }
        if (!drag && e.pointerType === 'touch') pan();
      }
      if (drag) canvas.setPointerCapture(e.pointerId);
    };
    const onPointerMove = (e) => {
      if (touches.has(e.pointerId)) touches.set(e.pointerId, local(e));
      if (e.pointerType !== 'touch') pointer = e;
      if (!drag) return (turns = 0), askCursor();
      if (drag.pinch) {
        if (touches.size !== 2) return;
        const was = drag.pinch, now = (drag.pinch = spread());
        panBy(was.x - now.x, was.y - now.y);
        zoomAt(now.x, now.y, now.d / was.d);
      } else if (drag.id !== e.pointerId) return;
      else if (drag.gesture) drag.gesture.move?.(at(e), e);
      else {
        panBy(drag.x - e.clientX, drag.y - e.clientY);
        ((drag.x = e.clientX), (drag.y = e.clientY));
      }
    };
    const onPointerUp = (e) => {
      touches.delete(e.pointerId);
      if (drag?.pinch) {
        if (!touches.size) drag = null; // the last finger of a pinch doesn't start a pan
        return;
      }
      if (drag?.id !== e.pointerId) return;
      const { gesture } = drag;
      drag = null;
      if (e.type === 'pointerup') gesture?.up?.(at(e), e);
      else gesture?.cancel?.();
      schedule(); // the cursor over what it left there
    };
    const onPointerLeave = () => (pointer = null);

    const takes = (e) => isAssetDrag(e) || [...(e.dataTransfer?.types ?? [])].includes('Files');
    const onDragOver = (e) => {
      if (!takes(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    };
    const onDrop = (e) => {
      if (!takes(e) || e.defaultPrevented) return;
      e.preventDefault();
      drop(e.dataTransfer, at(e)).catch((err) => showMessage(`Not added: ${err.message || err}`));
    };

    const listeners = [
      // On the whole canvas area, not just the canvas element: overlays above it would otherwise let
      // pinches through to browser zoom and stall scrolling.
      [host, 'wheel', onWheel, { passive: false }],
      [host, 'gesturestart', onGestureStart],
      [host, 'gesturechange', onGestureChange],
      [host, 'gestureend', onGestureEnd],
      [host, 'dragover', onDragOver],
      [host, 'drop', onDrop],
      [canvas, 'pointerdown', onPointerDown],
      [canvas, 'pointermove', onPointerMove],
      [canvas, 'pointerup', onPointerUp],
      [canvas, 'pointercancel', onPointerUp],
      [canvas, 'pointerleave', onPointerLeave],
    ];
    for (const [target, type, fn, opts] of listeners) target.addEventListener(type, fn, opts);

    const resize = new ResizeObserver(() => {
      const r = canvas.getBoundingClientRect();
      ((dpr = devicePixelRatio || 1), (w = r.width), (h = r.height));
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      draw(); // synchronously, so resizing doesn't flash an empty canvas
    });
    resize.observe(canvas);

    return () => {
      for (const [target, type, fn, opts] of listeners) target.removeEventListener(type, fn, opts);
      drag?.gesture?.cancel?.();
      resize.disconnect();
      stopWatching?.();
      stopAsking?.();
      cancelAnimationFrame(frame);
    };
  }, []);

  const items = canvasItems();
  const hints = items.map((item) => call(item, 'hint')).filter(Boolean);
  return (
    <div class="canvas">
      <canvas ref={ref} class="canvas-surface" />
      {items.map(({ id, Overlay }) => Overlay && <div key={id} class="canvas-overlay"><Overlay /></div>)}
      <Presence />
      <Minimap />
      <div class="canvas-hud">{[...hints, 'Scroll: pan · Pinch: zoom', !env.view && 'Shift+Space: agent chat (again, when empty: new chat)'].filter(Boolean).join(' · ')}</div>
    </div>
  );
}
