/** Whether a press is the Mac's other way to right-click, Ctrl+click: it opens a menu, and does nothing else. */
export const isMenuPress = (e) => e.ctrlKey && e.button === 0 && e.pointerType !== 'touch' && /^Mac/.test(navigator.platform);

// Whether a key press belongs to a text field. Checkboxes, buttons, sliders etc. don't count: clicking one
// leaves it focused, and shortcuts must still work.
const NOT_TEXT = new Set(['checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'color', 'file', 'image']);
export const isTyping = (el) => {
  if (el?.closest?.('textarea, select, [contenteditable]:not([contenteditable="false"])')) return true;
  return el?.tagName === 'INPUT' && !NOT_TEXT.has(el.type);
};
