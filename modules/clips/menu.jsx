// The menu a right-click on a clip opens (Ctrl+click on a Mac, a long press on touch). On one of the selected clips it is
// about all of them, else about that clip; the selection stays as it is. The rest of the canvas keeps the browser's menu.
//
//   const off = addClipMenuEntry('mine', { label: 'Reverse', run(clips) { … } });   export const dispose = off;
//
//   label, title      its text and tooltip
//   order             lower is further up (default 0)
//   checked(clips)    makes it one with a tick: true, false, or 'mixed'
//   run(clips)        what it does
import { render } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { effect, signal } from '@preact/signals';
import { registry } from '../../lib/registry.js';
import { canvasItems } from '../../app/canvas/items.js';
import { toWorld, view } from '../../app/canvas/view.js';
import { isTyping } from '../timeline/typing.js';
import { clipById, selection } from './store.js';
import { boxOf, clipAt } from './draw.js';
import { hover } from './gestures.js';
import { handleAt } from './stretch.js';

const entries = registry('clips.menu');
export const addClipMenuEntry = (id, entry) => entries.add(id, entry);

const open = signal(null); // { ids, x, y } (client px)
const close = () => void (open.value = null);
const MARGIN = 8; // px to the edges of the window

function Menu() {
  const ref = useRef(null), at = open.value;
  useLayoutEffect(() => {
    const el = ref.current, was = document.activeElement;
    if (!at || !el) return;
    el.style.left = `${Math.max(MARGIN, Math.min(at.x, window.innerWidth - el.offsetWidth - MARGIN))}px`;
    el.style.top = `${Math.max(MARGIN, Math.min(at.y, window.innerHeight - el.offsetHeight - MARGIN))}px`;
    el.querySelector('button')?.focus({ preventScroll: true });
    return () => {
      const now = document.activeElement;
      if (!now || now === document.body || el.contains(now)) was?.focus?.({ preventScroll: true });
    };
  }, [at]);
  const list = (at?.ids ?? []).map(clipById).filter(Boolean);
  if (!list.length) return null;
  function onKeyDown(e) {
    e.stopPropagation(); // Space would play, Delete remove the clips
    const all = [...ref.current.querySelectorAll('button')], i = all.indexOf(document.activeElement);
    const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: -1 }[e.key];
    if (e.key === 'Escape' || e.key === 'Tab') close();
    else if (to !== undefined) all.at(to % all.length)?.focus();
    else return;
    e.preventDefault();
  }
  return (
    <div ref={ref} class="clips-menu" role="menu" aria-label={list.length > 1 ? `${list.length} clips` : 'Clip'} onKeyDown={onKeyDown}>
      {entries.all().map(({ id, label, title, checked, run }) => {
        const on = checked?.(list);
        return (
          <button key={id} role={checked ? 'menuitemcheckbox' : 'menuitem'} aria-checked={checked && String(on)} title={title} tabIndex={-1} onClick={() => (close(), run(list))}>
            <span class="clips-menu-tick">{on === 'mixed' ? '–' : on ? '✓' : ''}</span>
            {label}
          </button>
        );
      })}
      {list.length > 1 && <small>{list.length} selected clips</small>}
    </div>
  );
}

const openFor = (c, x, y) => (open.value = { ids: selection.peek().includes(c.id) ? [...selection.peek()] : [c.id], x, y });

/** Whether another canvas item lies over the clips at p. */
function covered(p) {
  const items = canvasItems();
  return items.slice(items.findIndex((i) => i.id === 'clips') + 1).some((i) => i.cursor?.(p));
}

function onContextMenu(e) {
  if (e.target?.closest?.('.clips-menu')) return e.preventDefault();
  const canvas = e.target?.closest?.('.canvas-surface');
  if (!canvas) return;
  const r = canvas.getBoundingClientRect(), sx = e.clientX - r.left, sy = e.clientY - r.top, [x, y] = toWorld(sx, sy, view.peek());
  const p = { x, y, sx, sy }, c = handleAt(p)?.c ?? clipAt(p);
  if (!c || covered(p)) return;
  e.preventDefault();
  // A long press has begun a drag: given up, or the clip would follow the finger with the menu open.
  if (e.pointerType === 'touch') canvas.dispatchEvent(new PointerEvent('pointercancel', { pointerId: e.pointerId, pointerType: 'touch' }));
  hover.value = c.id;
  openFor(c, e.clientX, e.clientY);
}
// The keyboard's ways to a context menu, for the primary selected clip.
function onKey(e) {
  if (!(e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) || isTyping(e.target) || e.target?.closest?.('.window')) return;
  const c = clipById(selection.peek().findLast(clipById)), canvas = document.querySelector('.canvas-surface');
  if (!c || !canvas) return;
  e.preventDefault();
  const b = boxOf(c, view.peek()), r = canvas.getBoundingClientRect();
  openFor(c, r.left + b.x, r.top + b.y + b.h);
}
// A press beside the menu closes it, and on the canvas does nothing else.
function onPress(e) {
  if (!open.peek() || e.target?.closest?.('.clips-menu')) return;
  close();
  if (e.target?.closest?.('.canvas-surface')) e.stopPropagation();
}
const listeners = [['contextmenu', onContextMenu], ['keydown', onKey], ['pointerdown', onPress, true], ['wheel', close, true], ['resize', close]];
for (const l of listeners) window.addEventListener(...l);
const offView = effect(() => {
  view.value; // panned or zoomed, also by the playhead
  close();
});

const host = document.createElement('div');
document.body.append(host);
render(<Menu />, host);

export function dispose() {
  offView();
  for (const l of listeners) window.removeEventListener(...l);
  render(null, host);
  host.remove();
}
