// Shortcuts for the selected points or mapping. Delete and ⌘/Ctrl+D for points are the canvas's (canvas.js: selecting).
import { selection, active, pointById, reroll, rerollAll, canReroll, leave, selectedMapping, mappingOf, removeMapping } from './store.js';
import { cancelDrag } from './palette.jsx';

const NOT_TEXT = new Set(['checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'color', 'file', 'image']);
const isTyping = (el) => !!el?.closest?.('textarea, select, [contenteditable]:not([contenteditable="false"])') || (el?.tagName === 'INPUT' && !NOT_TEXT.has(el.type));

let taken = null; // the key that did something here, while it is held
function take(e) {
  taken = e.key;
  e.preventDefault();
  e.stopImmediatePropagation();
}

// Before the others' listeners: a clip can still be selected while a mapping is, and Backspace is for the mapping.
function onKey(e) {
  if (e.repeat) return void (e.key === taken && take(e)); // held, it doesn't go on to the clip either
  taken = null;
  if (e.key === 'Escape' && cancelDrag()) return take(e);
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || isTyping(e.target)) return;
  if (e.key === 'Escape') return void (active.peek() && leave()); // others may have a use for it as well
  const remove = e.key === 'Backspace' || e.key === 'Delete', mapping = selectedMapping.peek();
  if (remove && mappingOf(mapping)) return take(e), removeMapping(mapping);
  const ids = selection.peek();
  if (e.key !== 'Enter' || e.target?.closest?.('button, a') || !ids.some((id) => canReroll(pointById(id)))) return;
  take(e);
  ids.length > 1 ? rerollAll(ids) : reroll(ids[0]);
}
window.addEventListener('keydown', onKey, true);
export const dispose = () => window.removeEventListener('keydown', onKey, true);
