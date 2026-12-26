// Shortcuts for the selected point.
import { selected, active, pointById, reroll, canReroll, removePoint, leave } from './store.js';

const NOT_TEXT = new Set(['checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'color', 'file', 'image']);
const isTyping = (el) => !!el?.closest?.('textarea, select, [contenteditable]:not([contenteditable="false"])') || (el?.tagName === 'INPUT' && !NOT_TEXT.has(el.type));

// Before the others' listeners: a clip can still be selected while a point is, and Backspace is for the point.
function onKey(e) {
  if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || isTyping(e.target)) return;
  if (e.key === 'Escape') return void (active.peek() && leave()); // others may have a use for it as well
  const p = pointById(selected.peek());
  const act = (e.key === 'Backspace' || e.key === 'Delete') ? removePoint : e.key === 'Enter' && canReroll(p) && !e.target?.closest?.('button, a') ? reroll : null;
  if (!p || !act) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  act(p.id);
}
window.addEventListener('keydown', onKey, true);
export const dispose = () => window.removeEventListener('keydown', onKey, true);
