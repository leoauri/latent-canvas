# Fulldim

The node interface of fulldim-interface (Godot, tom-cards) on the canvas. A point stands for a whole vector, its place on
the canvas for nothing: you arrange points as you like, and explore by going between them.

- **Origin, Random, Unexplored**: zeros; a random vector; a random vector far from all the others.
- **Lines**: drag 🔗 from one point to another, and slide the point on the line, also past its ends. Pull it off to remove it.
- **Hyperspiral**: linked to a point, a line along which every dimension swings at its own speed, ever further out.
- **📌** makes a place on a line a point of its own (Copy). Linking to such a place does so too.

Enter makes new random numbers, Backspace removes, Esc leaves the point.

The points are shared with the session. Where you are is your own: every page goes through the same map for itself.

It is connected to nothing, and makes no sound by itself. These are the hooks (`store.js`), for a session's own code:

```js
activeVector.value                                  // the vector you are at, or null; reactive
widths.add('my-patch', { dim: () => 12 });          // what new points are for takes 12 dimensions
goTo(id); updatePoint(id, { t: 0.3 });              // go to a point, slide along a line, from anything
```

For example as a block, with the module `blocks`:

```js
blockKinds.add('fulldim', {
  label: 'Fulldim', about: 'The point you are at.', size: () => ({ w: 110, h: 60 }),
  ports: () => [{ name: 'out', out: true, type: 'vector', x: 55, y: 46 }], value: () => activeVector.value,
});
widths.add('fulldim', { dim: () => { const b = blocks.value.find((x) => x.kind === 'fulldim'); return b && neededAfter(b.id, 'out', 'dim'); } });
```

## What is different from the Godot version

- Unexplored picks from the same cube as Random. There, it drew from the spread of the existing points, made narrower each time, so
  that repeated use closed in on their middle, and it needed three points to start.
- A spiral has a frequency for every dimension (the last one was fixed, and hardly moved) and phases (without them, every
  spiral left its centre along the same diagonal).
- A new place on a line starts in the middle, not hidden on top of a point; a pinned copy goes beside the line.
- Pressing a spiral doesn't leave the point you are at.
- Enter instead of Space, which plays the timeline.
- Origin has the width that is needed. Key points, saved scenes, the PCA mode and the slider scene are not here.

- `space.js`: the vectors. `store.js`: the points. `canvas.js`, `keys.js`: what you see and press.
