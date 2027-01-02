// Presses on the canvas: selecting, moving, trimming and copying clips. Those while a key is held are
// in tools.js, those on the stretch handles in stretch.js.
import { signal } from '@preact/signals';
import { view } from '../../app/canvas/view.js';
import { xToTime } from '../timeline/axis.js';
import { isMenuPress } from '../timeline/typing.js';
import { clips, selection, clipById, moveClips, removeClips, duplicateClips, bringToFront, trimClip } from './store.js';
import { boxOf, clipAt } from './draw.js';
import { toolCursor, toolPress } from './tools.js';
import { handleAt, dragHandle } from './stretch.js';

const DRAG_PX = 3;
const EDGE_PX = 6, MIN_EDGED = 16; // narrower clips can only be moved: zoom in to trim them

export const hover = signal(null); // clip id

function edgeAt(c, p) {
  const b = boxOf(c, view.peek());
  if (c.recording || !c.length || b.w < MIN_EDGED) return null;
  return p.sx < b.x + EDGE_PX ? 'start' : p.sx > b.x + b.w - EDGE_PX ? 'end' : null;
}

export function cursor(p) {
  const handle = handleAt(p), c = handle?.c ?? clipAt(p);
  hover.value = c?.id ?? null;
  const tool = toolCursor(p);
  if (tool) return tool;
  if (handle) return handle.index < 0 ? 'crosshair' : 'col-resize';
  return c && (edgeAt(c, p) ? 'ew-resize' : 'grab');
}

export function onPointerDown(p, e) {
  if (e.button !== 0) return;
  if (isMenuPress(e)) return (handleAt(p) || clipAt(p)) && {}; // taken, so that it doesn't get to what is behind either
  const tool = toolPress(p);
  if (tool) return tool;
  const handle = !e.altKey && !e.shiftKey && handleAt(p);
  if (handle) return dragHandle(handle, p);
  const c = clipAt(p);
  const edge = c && !e.altKey && !e.shiftKey && edgeAt(c, p);
  if (edge) return dragEdge(c, edge, p);
  return c && dragClips(c, p, e); // others go on to what is behind (the playhead); the canvas deselects
}

/** Moves the selected clips, for a press on something else that is selected with them. */
export function dragSelection(p, e) {
  const c = selection.peek().map(clipById).findLast(Boolean);
  return c && dragClips(c, p, e, true);
}

function dragEdge(c, edge, p) {
  if (!selection.peek().includes(c.id)) selection.value = [c.id];
  bringToFront([c.id]);
  let moving = false;
  return {
    move(q) {
      if (!moving && Math.abs(q.sx - p.sx) < DRAG_PX) return;
      moving = true;
      trimClip(c, edge, xToTime(q.x - p.x));
    },
    up() {},
    cancel: () => moving && trimClip(c, edge, 0),
  };
}

/** `joined`: the press was on something else, so a click isn't for c. */
function dragClips(c, p, e, joined = false) {
  const was = selection.peek(), selected = was.includes(c.id), adds = e.shiftKey && !e.altKey;
  // An unselected clip is selected alone (Shift: too); a selected one keeps the group.
  const ids = selected ? [...was.filter((id) => id !== c.id), c.id] : adds ? [...was, c.id] : [c.id];
  let deselect = selected && adds && !joined; // Shift+click on a selected one, unless it becomes a drag
  selection.value = ids;
  if (!e.altKey) bringToFront(ids);

  const placesOf = (which) => Object.fromEntries(clips.peek().filter((x) => which.includes(x.id)).map((x) => [x.id, { t: x.t, y: x.y }]));
  const from = placesOf(ids), el = e.target;
  let last = p, moving = false, copies = null;
  function dropCopies() {
    if (!copies) return;
    removeClips(Object.keys(copies));
    copies = null;
    selection.value = ids;
  }
  // Also run when Shift or Alt changes mid-drag, so that they take effect at once.
  function apply(mods) {
    if (!moving && Math.hypot(last.sx - p.sx, last.sy - p.sy) < DRAG_PX) return;
    moving = true;
    deselect = false;
    if (mods.altKey && !copies) {
      moveClips(from, 0, 0); // the originals go back, and copies move instead
      copies = placesOf(duplicateClips(ids, 0).map((x) => x.id));
    } else if (!mods.altKey) dropCopies();
    let dx = last.x - p.x, dy = last.y - p.y;
    if (mods.shiftKey) Math.abs(dx) >= Math.abs(dy) ? (dy = 0) : (dx = 0);
    moveClips(copies ?? from, xToTime(dx), dy);
    el.style.cursor = copies ? 'copy' : 'grabbing';
  }
  const onModifier = (ev) => (ev.key === 'Shift' || ev.key === 'Alt') && !ev.repeat && apply(ev);
  const done = () => {
    window.removeEventListener('keydown', onModifier);
    window.removeEventListener('keyup', onModifier);
    el.style.cursor = '';
  };
  window.addEventListener('keydown', onModifier);
  window.addEventListener('keyup', onModifier);
  return {
    together: selected || adds,
    move: (q, ev) => ((last = q), apply(ev)),
    up() {
      done();
      if (deselect) selection.value = selection.peek().filter((id) => id !== c.id);
    },
    // Another finger took over, or the canvas went away: as if it had not been dragged.
    cancel() {
      done();
      dropCopies();
      if (moving) moveClips(from, 0, 0);
    },
  };
}
