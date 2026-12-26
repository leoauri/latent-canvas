# Timeline

The canvas's x axis becomes time, 100 world units per second. Click or drag on empty canvas to place the
playhead, Space plays from there and stops; on touch, tap and use the Play pill. *Follow* pages the view along.
Playback is each page's own.

- `axis.js`: seconds to world x and back.
- `transport.js`: cue, play, stop, seek, and the one clock that what plays along the timeline goes by; its header
  shows how to use it. Playback runs on the audio clock, and the playhead shows what is heard, not what is
  being scheduled.
- `typing.js`: whether a key press belongs to a text field, for shortcuts.

It makes no sound. Layers, masks, recording and the live input's dot, which the old timeline (git tag
`pre-modules`) had too, are not in it.
