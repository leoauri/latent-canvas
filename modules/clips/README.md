# Clips

Sequences of latent vectors on the timeline, shared with the session. Click to select (Shift adds), drag to move
(Shift keeps to one axis), drag an edge to trim, Alt+drag to copy, Alt+drag on empty canvas for a marquee, Ctrl/⌘+D to duplicate, Delete
to remove. Things of other modules that the marquee touches (points of fulldim) are selected, moved, copied and removed along with them. While S is held the cursor is a knife that splits the clip it clicks, between two vectors; while M is held a click
mutes a clip (greyed out, sends nothing) or unmutes it. Latent files (`clip ….f32`) dragged from the Assets window become clips, also ones from sessions made
before modules, as long as that session is still on this machine.

A new clip is 10 px high at the zoom it is made at, and scales with the canvas from then on (`h`, world units).

Trimming hides vectors and deletes none: drag the edge back out and they are there again. `data` always has all of
them, `length` is how many show and play, and `skip` (0 when missing) how many are hidden before those. Splitting
does the same: each half still has all the vectors. From code: `trimClip(clip, 'start' | 'end', seconds)`, `splitClip(id, index)`.

**Stretching** is off until it is turned on for a clip: right-click it (Ctrl+click on a Mac) and tick *Clip stretching*; on a
selected clip that goes for all selected ones. Then a click on the top edge places a handle, dragging a handle stretches what is
between it and its neighbours, and a click on one removes it, all when zoomed in enough. An outer handle moved towards the clip's
edge pushes vectors off that side: drag the edge out to show them. Moved away from it, it stretches from the end of the data.
Dragged past the edge, a handle takes the edge along, so a clip can get longer than its data (and `skip` negative). A handle placed
within 6 px of an end goes exactly on it; on the very start or end of the data, the clip ends there, also when it is moved inwards.
Handles beyond the edges show while the clip is selected. The clip still sends vectors at its
rate, each time the one then underneath. The handles are in `warp`, whether it is on in `stretch`: turned off, the clip shows and
plays unstretched, cut back to its data, and `warp` waits. A clip with a `warp` and no `stretch` counts as on. A clip given new vectors loses the warp.

So whatever looks up a clip's vectors by time asks `vectorAt(clip, skipOf(clip) + seconds * clip.rate)` (`store.js`).

**Clips make no sound by themselves.** While the timeline plays they are emitted as the stream `clips`
(`playback.js`). Whatever routes signals in the session connects it, for example:

```js
connect('clips', runModel('dec'));    // an open, ready decoder: lib/models.js
connect('dec', openOutput());         // lib/audioIO.js
```

**Clips that touch are one voice.** Each clip begins a voice, named by its id, which ends with it. But where another clip starts
exactly where it ends, in the same lane (same `y` and `h`) and with the same `rate` and `dim`, the voice goes on in that one: a model gets
no `end` and keeps its state. So splitting a clip changes nothing in the sound, and a ⌘/Ctrl+D copy plays on from its original. A
muted clip, or one being recorded, breaks the row. If several clips could go on, one does (the other half of a split, else the lowest
id) and the others get voices of their own. Each message says in `meta.clip` which clip its vector is from; `voice` is
only the clip the voice began with.

A session that sends clips to different models has to keep those apart, or a voice would go on in the wrong model. Nothing does so by itself:

```js
const off = keepClipsApart('models', (a, b) => modelOf(a) !== modelOf(b)); // joins.js; b comes right after a
```

**Anything can be recorded into clips**: `record.js` takes a function that returns the vector there is now. When to record, from
what and at which rate is for the session to say; `addRecorder` of the timeline module puts it behind the Arm pill.

- `store.js`: the clips and what changes them. The document has a clip's place and the hash of its vectors
  (state key `clips`), the asset store the vectors. A clip being recorded has `recording` set until it is done.
- `draw.js`, `gestures.js`, `assets.js`: drawing, presses, files. `tools.js`: the held keys. `stretch.js`: the handles.
- `joins.js`: which clips play on from one another, and `keepClipsApart(id, (a, b) => boolean)`.
- `menu.jsx`: the right-click menu. `addClipMenuEntry(id, { label, title, order, checked(clips), run(clips) })` adds an entry.
- The canvas item `clips` has `locate(<clip id> | 'selected')`: where a clip is (world rectangle), for pointing at it.

Unlike in the old base (git tag `pre-modules`) a clip is on no layer, and dropped audio files go to the assets:
encoding needs a model, which this module doesn't choose.
