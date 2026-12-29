// Shortcuts for the selected point or mapping.
import { selected, active, pointById, reroll, canReroll, removePoint, leave, selectedMapping, mappingOf, removeMapping } from './store.js';
import { cancelDrag } from './palette.jsx';

const NOT_TEXT = new Set(['checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'color', 'file', 'image']);
const isTyping = (el) => !!el?.closest?.('textarea, select, [contenteditable]:not([contenteditable="false"])') || (el?.tagName === 'INPUT' && !NOT_TEXT.has(el.type));

let taken = null; // the key that did something here, while it is held
function take(e) {
  taken = e.key;
  e.preventDefault();
  e.stopImmediatePropagation();
}

// Before the others' listeners: a clip can still be selected while a point is, and Backspace is for the point.
function onKey(e) {
  if (e.repeat) return void (e.key === taken && take(e)); // held, it doesn't go on to the clip either
  taken = null;
  if (e.key === 'Escape' && cancelDrag()) return take(e);
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || isTyping(e.target)) return;
  if (e.key === 'Escape') return void (active.peek() && leave()); // others may have a use for it as well
  const remove = e.key === 'Backspace' || e.key === 'Delete', mapping = selectedMapping.peek();
  if (remove && mappingOf(mapping)) return take(e), removeMapping(mapping);
  const p = pointById(selected.peek());
  const act = remove ? removePoint : e.key === 'Enter' && canReroll(p) && !e.target?.closest?.('button, a') ? reroll : null;
  if (!p || !act) return;
  take(e);
  act(p.id);
}
window.addEventListener('keydown', onKey, true);
export const dispose = () => window.removeEventListener('keydown', onKey, true);
