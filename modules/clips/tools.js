// While S is held the cursor is a knife: a click on a clip splits it there. While M is held a click mutes or unmutes it.
import { signal } from '@preact/signals';
import { act } from '../../net/shared.js';
import { view } from '../../app/canvas/view.js';
import { isTyping } from '../timeline/typing.js';
import { splitClip, updateClip } from './store.js';
import { boxOf, clipAt } from './draw.js';

const pointer = signal(null); // where it is over the canvas, as toolCursor got it

/** [a signal, true while `key` (a lower-case letter) is down; what takes the listeners out again] */
function holdKey(key) {
  const held = signal(false);
  let code = null; // of the press: with Alt or Shift the letter of its keyup can be another one
  const hold = (on) => void (held.value = on);
  const listeners = {
    keydown(e) {
      if (e.metaKey || e.ctrlKey || e.altKey) hold(false); // a Mac sends no keyup for a letter while Command is down
      else if (e.key?.toLowerCase() === key && !isTyping(e.target)) ((code = e.code), hold(true));
    },
    keyup: (e) => (e.key?.toLowerCase() === key || (code && e.code === code)) && hold(false),
    blur: (e) => e.target === window && hold(false), // its keyup goes to another window
  };
  for (const type in listeners) window.addEventListener(type, listeners[type], true);
  return [held, () => { for (const type in listeners) window.removeEventListener(type, listeners[type], true); }];
}
export const [splitting, offSplit] = holdKey('s');
export const [muting, offMute] = holdKey('m');

function onMove(e) {
  if (pointer.peek() && !e.target?.closest?.('.canvas-surface')) pointer.value = null;
}
window.addEventListener('pointermove', onMove, true);

const SPEAKER = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" stroke-linecap="round" stroke-linejoin="round"><g fill="#202025" stroke="#fff" stroke-width="5"><path d="M3 9h4l5-4v14l-5-4H3z"/><path d="M16 9l5 6M21 9l-5 6"/></g><g fill="#202025" stroke="#202025" stroke-width="2"><path d="M3 9h4l5-4v14l-5-4H3z"/><path d="M16 9l5 6M21 9l-5 6"/></g></svg>`;
const MUTE_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(SPEAKER)}") 12 12, pointer`;

/** The clip under p and the vector nearest to it to cut before, or null. */
function cutAt(p) {
  const c = clipAt(p);
  if (!c || c.recording || c.length < 2) return null;
  const b = boxOf(c, view.peek());
  return { c, index: Math.max(1, Math.min(c.length - 1, Math.round(((p.sx - b.x) / b.w) * c.length))) };
}
/** Where a click would split now, for drawing (which reads the clips and the view itself). */
export const cut = () => (splitting.value && pointer.value ? cutAt(pointer.value) : null);

export function toolCursor(p) {
  const was = pointer.peek();
  if (!was || ['x', 'y', 'sx', 'sy'].some((k) => was[k] !== p[k])) pointer.value = p;
  // Both read, not peeked at: the canvas asks again when one changes.
  const knife = splitting.value, mute = muting.value;
  if (knife) return cutAt(p) ? 'none' : 'crosshair'; // the line it draws stands in for the cursor
  return mute ? MUTE_CURSOR : null;
}

/** The gesture of a press while a key is held. It also takes those beside the clips: a miss mustn't move the playhead. */
export function toolPress(p) {
  if (splitting.peek()) {
    const at = cutAt(p);
    if (at) act('split clip', () => splitClip(at.c.id, at.index));
  } else if (muting.peek()) {
    const c = clipAt(p);
    if (c && !c.recording) act(c.muted ? 'unmute clip' : 'mute clip', () => updateClip(c.id, { muted: c.muted ? undefined : true }));
  } else return null;
  return {};
}

export function dispose() {
  offSplit();
  offMute();
  window.removeEventListener('pointermove', onMove, true);
}
