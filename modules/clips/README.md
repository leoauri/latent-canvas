# Clips

Sequences of latent vectors on the timeline, shared with the session. Click to select (Shift adds), drag to move
(Shift keeps to one axis), Alt+drag to copy, Alt+drag on empty canvas for a marquee, Ctrl/⌘+D to duplicate, Delete
to remove. Latent files (`clip ….f32`) dragged from the Assets window become clips, also ones from sessions made
before modules, as long as that session is still on this machine.

A new clip is 10 px high at the zoom it is made at, and scales with the canvas from then on (`h`, world units).

**Clips make no sound by themselves.** While the timeline plays they are emitted as the stream `clips`, one voice
per clip (`playback.js`). Whatever routes signals in the session connects it, for example:

```js
connect('clips', runModel('dec'));    // an open, ready decoder: lib/models.js
connect('dec', openOutput());         // lib/audioIO.js
```

**Anything can be recorded into clips**: `record.js` takes a function that returns the vector there is now. When to record, from
what and at which rate is for the session to say.

- `store.js`: the clips and what changes them. The document has a clip's place and the hash of its vectors
  (state key `clips`), the asset store the vectors. A clip being recorded has `recording` set until it is done.
- `draw.js`, `gestures.js`, `assets.js`: drawing, presses, files.

Unlike in the old base (git tag `pre-modules`) a clip is on no layer, and dropped audio files go to the assets:
encoding needs a model, which this module doesn't choose.
