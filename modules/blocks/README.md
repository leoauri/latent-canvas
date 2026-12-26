# Blocks

A way to put things together by hand: blocks on the canvas with inputs and outputs, and wires between them, shared with the
session. Add blocks from the Blocks window, drag from an output to an input to wire them, drag a wire off its input to
unplug it, and remove a block with its ×.

It is about that interaction, not about certain blocks. It comes with those that only need the base: pack, gain, switch,
decoder model (drop a model on the canvas, or on a model block to replace its model) and speakers. It needs no other module, and
the modules below don't need each other. More blocks come from elsewhere, in any combination:

- `joycon-blocks`: Joy-Cons as blocks.
- `clips-blocks`: the timeline as a block, which records and plays clips.
- a session's own code, for example a mapping that only one model or setup wants.

The comment at the top of `kinds.js` says how to register a kind. If one goes away its blocks stay, and carry nothing.

- `store.js`: the blocks and wires (state keys `blocks`, `blocks.wires`).
- `kinds.js`: what a kind of block is, and what flows between them.
- `kinds/`: the ones that come with it. `canvas.js`: drawing, presses, drops.

Values are read, not sent: `valueAt(id, port)` follows the wires back, and null means that nothing is there. Audio and
latent streams travel as `lib/streams.js` has them; gain and switch work on values only.
