# Timeline

The canvas's x axis becomes time, 100 world units per second. Click or drag on empty canvas to place the
playhead, Space plays from there and stops; on touch, tap and use the Play pill. *Follow* (F) pages the view along.
Playback is each page's own. It needs the engine: with it off, Space only lights up the *Engine* pill.

**Recording is prepared, but connected to nothing**: the *Arm* pill and its key, R, only appear once something is registered to be
recorded. What that is, and into what it goes, is wired up in the session, for example into clips:

```js
const off = addRecorder('mine', (r) => record(r, { read, dim, rate, y })); // transport.js; modules/clips/record.js
```

It is called when playback runs armed, and returns what ends the take. Arming is each page's own, and off on every page load.

- `axis.js`: seconds to world x and back.
- `transport.js`: cue, play, stop, seek, and the one clock that what plays along the timeline goes by; its header
  shows how to use it. Playback runs on the audio clock, and the playhead shows what is heard, not what is
  being scheduled.
- `typing.js`: whether a key press belongs to a text field, for shortcuts, and whether a press is a Mac's Ctrl+click.
- The canvas item `timeline` has `locate('playhead' | 'cue')`: where that line is in the part in view (world rectangle).

It makes no sound. Layers, masks, recording itself and the live input's dot, which the old timeline (git tag
`pre-modules`) had too, are not in it.
