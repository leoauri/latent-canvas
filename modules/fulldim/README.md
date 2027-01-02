# Fulldim

The node interface of fulldim-interface (Godot, tom-cards) on the canvas. A point stands for a whole vector, its place on
the canvas for nothing: you arrange points as you like, and explore by going between them.

- **Origin, Random, Unexplored**: zeros; a random vector; a random vector within the
  spread of the ones there are, away from each of them. Drag their pictures out of the window, or click them.
- **Lines**: drag 🔗 from one point to another, and slide the small one on the line, also past its ends. It starts on
  top of the point you came from, so from its vector; that point is still there to press, at its rim. Pull it off to remove it.
- **Hyperspiral**: linked to a point, a line along which every dimension swings at its own speed, ever further out.
- **📌** makes a place on a line a point of its own (Copy), right underneath it. Linking to such a place does so too.
- **Mappings**: a button or key that takes you to a point shows as a label over it. Press the label, then Backspace, to remove it.

Enter makes new random numbers, Backspace removes, Esc leaves the point.

**Several at once**: Alt+drag on empty canvas selects the points the marquee touches (Shift adds), Shift+click adds or removes one.
Dragging one of them moves them all (Shift keeps to one axis), Alt+drag copies them, also with Alt pressed or released in the middle,
Ctrl/⌘+D puts copies right after them, Backspace removes them, and Enter gives all that can have them new random numbers. None of
this changes where you are, unless that point is removed: only a plain click on a point goes there (and the press of a drag, if
the point wasn't one of several). Clips (module `clips`) that the marquee touches are selected, moved, copied and removed along with the points.

- Places on lines follow their ends. In a selection that has points too they stay where they are on their line, so they sound the
  same; several of them alone slide together.
- Copies of points take the lines between them along. A place copied without its line's ends is a second place on the same line;
  with one of them, it is on a line from the copy of that end to the other one. Mappings stay with the originals.

The points and mappings are shared with the session. Where you are is your own: every page goes through the same map for itself.

It is connected to nothing, and makes no sound by itself. These are the hooks (`store.js`), for a session's own code:

```js
activeVector.value                                  // the vector you are at, or null; reactive
widths.add('my-patch', { dim: () => 12 });          // what new points are for takes 12 dimensions
goTo(id); updatePoint(id, { t: 0.3 });              // go to a point, slide along a line, from anything
enter(id);                                          // go to a point without selecting it: for a sequence, say
selection.value; select([id, id2]);                 // the selected points (not the same as the active one), and selecting
press('cc:1:32', { label: 'S1' });                  // a button was pressed: go to its point, or map it to the active one
```

`press` is the whole mapping: call it once per press with a string that names the button. If that has a point, you go there. If it
has none, it gets the active one, unless that is mapped already; for a place on a line, a pinned copy. `setMapping(trigger, id,
{ label })`, `removeMapping(trigger)` and `mappingOf(trigger)` are for code. MIDI buttons, for example:

```js
navigator.requestMIDIAccess().then((midi) => midi.inputs.forEach((input) => (input.onmidimessage = ({ data: [status, number, value] }) => {
  if (status >> 4 === 11 && value === 127) press(`cc:${(status & 15) + 1}:${number}`, { label: `CC ${number}` });
})));
```

The canvas item has `locate(what)`, for hint arrows: the rectangle of a point by its id, `'active'`, `'selected'` (of
several, the last one), or a kind. `selected` is the id of that one; writing it selects one point alone.

For example as a block, with the module `blocks`:

```js
blockKinds.add('fulldim', {
  label: 'Fulldim', about: 'The point you are at.', size: () => ({ w: 110, h: 60 }),
  ports: () => [{ name: 'out', out: true, type: 'vector', x: 55, y: 46 }], value: () => activeVector.value,
});
widths.add('fulldim', { dim: () => { const b = blocks.value.find((x) => x.kind === 'fulldim'); return b && neededAfter(b.id, 'out', 'dim'); } });
```

## What is different from the Godot version

- Unexplored works as there, also when there are fewer than three points or no spread to go by: then it picks from the same
  cube as Random (there, the button was off).
- A spiral has a frequency for every dimension (the last one was fixed, and hardly moved) and phases (without them, every
  spiral left its centre along the same diagonal).
- Places on lines are smaller than points and always in front of them, so neither hides the other.
- Mappings are labels, not nodes with an arrow, and any trigger can have one, not just a key.
- Pressing a spiral doesn't leave the point you are at.
- Enter instead of Space, which plays the timeline.
- Origin has the width that is needed. Saved scenes, the PCA mode and the slider scene are not here.

- `space.js`: the vectors. `store.js`: the points. `canvas.js`, `keys.js`, `palette.jsx`: what you see and press.
