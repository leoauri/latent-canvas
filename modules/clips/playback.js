// While the timeline plays, the clips under the playhead are emitted as the stream 'clips' (lib/streams.js):
// one voice per clip, its id, with each vector sent when playback reaches it, at the clip's own rate. A clip
// entered between two vectors (by a seek, or by being moved) sends the one it is in at once. Where there is
// no clip nothing is sent: a voice's end is an event, and a stop or seek cuts the voices off with a flush.
//   meta: { offset, y }   timeline seconds = start / sample rate + offset; y: world y of the clip's middle
import { effect } from '@preact/signals';
import { emit } from '../../lib/streams.js';
import { run, position, frameAt } from '../timeline/transport.js';
import { clips, duration, heightOf, skipOf } from './store.js';

export const STREAM = 'clips';
const TICK_MS = 5;
const MAX_LAG = 0.5; // seconds behind after a stall: skip ahead instead of catching up

function play(r) {
  const voices = new Map(); // clip id -> { origin, rate, next, meta }: as it was when last sent, and the next vector of its data
  const used = new Set(); // every voice of this run: one that ended may still be sounding further on
  const originOf = (c) => c.t - skipOf(c) / c.rate; // when its data would start: trimming leaves it where it is
  const inPlace = (c, v) => Math.abs(originOf(c) - v.origin) < 1e-6 && c.rate === v.rate;
  let at = position(r);

  function tick() {
    const now = position(r);
    if (now < at) return;
    if (now - at > MAX_LAG) {
      at = now;
      for (const v of voices.values()) v.origin = NaN; // entered anew
    }
    const list = clips.peek(), under = new Set();
    for (const c of list) {
      const end = c.t + duration(c);
      if (c.recording || !c.length || c.t > now || end <= at) continue;
      under.add(c.id);
      let v = voices.get(c.id);
      if (!v || !inPlace(c, v)) {
        voices.set(c.id, (v = { origin: originOf(c), rate: c.rate, next: skipOf(c) + Math.max(0, Math.floor((at - c.t) * c.rate)) }));
        used.add(c.id);
      }
      v.meta = { offset: r.t0 - r.at, y: c.y + heightOf(c) / 2 };
      for (; v.next < skipOf(c) + c.length; v.next++) {
        const t = Math.max(v.origin + v.next / c.rate, at);
        if (t > now) break;
        emit(STREAM, { kind: 'latent', data: c.data.subarray(v.next * c.dim, (v.next + 1) * c.dim), dim: c.dim, rate: c.rate, start: frameAt(t, r), voice: c.id, meta: v.meta });
      }
    }
    for (const [id, v] of voices) {
      if (under.has(id)) continue;
      // It ran out, or was removed or moved away: then it ends here.
      const c = list.find((x) => x.id === id && inPlace(x, v));
      const cut = c && v.next > skipOf(c) + c.length; // trimmed to before what was sent already: not to end before that
      voices.delete(id);
      emit(STREAM, { kind: 'end', voice: id, start: frameAt(c && !cut ? Math.min(now, c.t + duration(c)) : now, r), meta: v.meta });
    }
    at = now;
  }
  const timer = setInterval(tick, TICK_MS);
  return () => {
    clearInterval(timer);
    if (used.size) emit(STREAM, { kind: 'flush', voices: [...used] });
  };
}

export const dispose = effect(() => {
  const r = run.value;
  if (r) return play(r);
});
