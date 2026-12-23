// Others' cursors on the canvas (interpolated), each in the peer's colour. Positions travel in world
// coordinates, so they land in the right place whatever each viewer's zoom and scroll. Also publishes
// ours (net/presence.js). A module shows more of its own with presence.publish(key, signal) and `others`.
// Hidden while presence.show is off (Session window, or Alt+P).
import { useEffect, useRef } from 'preact/hooks';
import { persist } from '@live/runtime';
import * as presence from '../../net/presence.js';
import { view, toScreen, toWorld } from './view.js';

const DELAY_MS = 100; // cursors are drawn this far behind the latest update, interpolating between updates
const KEEP = 12; // cursor samples kept per peer

// ---- ours --------------------------------------------------------------------------------------

const cursor = persist('presence.cursor', null); // { x, y } in world coordinates, or null

const unbind = presence.publish('cursor', cursor);

// ---- theirs: cursor samples for interpolation --------------------------------------------------

const samples = new Map(); // peerId -> [{ x, y, at (local ms) } | { gone: true, at }]
const offSamples = presence.others.subscribe((all) => {
  const now = performance.now();
  for (const [id, p] of Object.entries(all)) {
    const c = p.state.cursor;
    const list = samples.get(id) ?? [];
    const last = list[list.length - 1];
    const next = c && Number.isFinite(c.x) && Number.isFinite(c.y) ? { x: c.x, y: c.y, at: now } : { gone: true, at: now };
    if (last && (last.gone ? next.gone : !next.gone && last.x === next.x && last.y === next.y)) continue;
    list.push(next);
    if (list.length > KEEP) list.splice(0, list.length - KEEP);
    samples.set(id, list);
  }
  for (const id of samples.keys()) if (!all[id]) samples.delete(id);
});

/** Where peer `id`'s cursor is drawn at local time `now`: interpolated DELAY_MS behind, or null. */
function cursorAt(id, now) {
  const list = samples.get(id);
  if (!list?.length) return null;
  const at = now - DELAY_MS;
  let i = list.length - 1;
  while (i > 0 && list[i].at > at) i--;
  const a = list[i];
  const b = list[i + 1];
  if (a.gone && (!b || b.at > at)) return null;
  if (!b || a.gone) return a.gone ? null : { x: a.x, y: a.y };
  if (b.gone) return { x: a.x, y: a.y };
  // After a pause the previous sample is old: move from it over at most DELAY_MS, not the whole pause.
  const from = Math.max(a.at, b.at - DELAY_MS);
  const k = Math.min(1, Math.max(0, (at - from) / (b.at - from)));
  return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
}

// ---- drawing -----------------------------------------------------------------------------------

const Arrow = ({ color }) => (
  <svg class="presence-arrow" width="16" height="20" viewBox="0 0 16 20">
    <path d="M1 1 L1 16 L5 12 L8 19 L11 18 L8 11 L14 11 Z" fill={color} stroke="#fff" stroke-width="1.2" stroke-linejoin="round" />
  </svg>
);

export default function Presence() {
  const ref = useRef(null);

  // Our cursor, while it's over the canvas.
  useEffect(() => {
    const host = ref.current.parentElement;
    const move = (e) => {
      const r = host.getBoundingClientRect();
      const [x, y] = toWorld(e.clientX - r.left, e.clientY - r.top, view.peek());
      cursor.value = { x, y };
    };
    const leave = () => (cursor.value = null);
    const key = (e) => {
      if (e.altKey && e.code === 'KeyP' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        presence.show.value = !presence.show.value;
      }
    };
    host.addEventListener('pointermove', move, { passive: true });
    host.addEventListener('pointerleave', leave);
    window.addEventListener('keydown', key);
    return () => {
      host.removeEventListener('pointermove', move);
      host.removeEventListener('pointerleave', leave);
      window.removeEventListener('keydown', key);
      cursor.value = null;
    };
  }, []);

  // Cursors move every frame: positioned directly, not re-rendered.
  useEffect(() => {
    let frame = requestAnimationFrame(function step() {
      const el = ref.current;
      if (!el) return;
      const now = performance.now();
      const v = view.peek();
      for (const node of el.querySelectorAll('[data-cursor]')) {
        const c = cursorAt(node.dataset.cursor, now);
        node.style.display = c ? '' : 'none';
        if (c) node.style.transform = `translate(${toScreen(c.x, c.y, v).map((n) => `${n}px`).join(', ')})`;
      }
      frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  const peers = presence.show.value ? Object.entries(presence.others.value) : [];
  return (
    <div ref={ref} class="presence-layer">
      {peers.map(([id, p]) => (
        <div key={id} data-cursor={id} class="presence-cursor" style={{ display: 'none' }}>
          <Arrow color={p.color} />
          <span class="presence-name" style={{ background: p.color }}>
            {p.name}
          </span>
        </div>
      ))}
    </div>
  );
}

export function dispose() {
  unbind();
  offSamples();
}
