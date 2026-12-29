# Blocks

A way to put things together by hand: blocks on the canvas with inputs and outputs, and wires between them, shared with the
session. Add blocks from the Blocks window, drag from an output to an input to wire them, drag a wire off its input to
unplug it, and remove a block with its ×.

It is about that interaction, not about certain blocks. It comes with those that only need the base: pack, gain, switch, audio
input, model and speakers. It needs no other module, and isn't wired to any. More blocks come from a session's own code: a mapping
that only one model or setup wants, or what another module offers (a signal, a stream), as a kind of block of a few lines.
`examples.md` has two to start from, a Joy-Con and the timeline (recording what comes in into clips). They are examples, not
part of what runs; the file is in the module, so that the in-app agent can read it.

**Models.** A model block runs any model anira can run: a port for each stream (audio of any number of channels, or latents), for each
parameter, and for each value it computes. The ports come from its config (`live/lib/modelIo.js` says how, and what a meta file can
add) and are stored with the block, so everyone has them, whether the model is loaded or not. The lone stream of a side is
called `in` or `out`, others by their tensor.

- Drop a model on the canvas, or on a model block to replace its model (wires stay where the new one has the port). A dropped
  folder gives a block for each config in it and below. Files that belong to no model go on to other canvas items, or to Assets.
- Models go into each other: encoder to decoder, latents to latents, audio to audio.
- With several inputs, a model runs while each has a stream; nothing is made up for one that has none, except where the meta
  file calls an input `optional`. The voices are those of the first input (`runModel` in `live/lib/models.js`).
- A parameter has the default of the meta file (`defaults`, else 0) while nothing is wired to it.
- A model is loaded once something is wired to its block, so that a folder of them doesn't fill the memory.

An audio input block opens a microphone or interface for the page of whoever clicks it, and only then. It is mono.

The comment at the top of `kinds.js` says how to register a kind. If one goes away its blocks stay, and carry nothing.

- `store.js`: the blocks and wires (state keys `blocks`, `blocks.wires`).
- `kinds.js`: what a kind of block is, and what flows between them.
- `kinds/`: the ones that come with it. `canvas.js`: drawing, presses, drops.

Values are read, not sent: `valueAt(id, port)` follows the wires back, and null means that nothing is there. `neededAfter(id, port, 'dim')` tells what makes
vectors how many channels the model at the other end takes (`'rate'`: how many a second). Audio and
latent streams travel as `lib/streams.js` has them; gain and switch work on values only.
