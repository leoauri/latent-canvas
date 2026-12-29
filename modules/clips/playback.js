// While the timeline plays, the clips under the playhead are emitted as the stream 'clips' (lib/streams.js):
// each vector is sent when playback reaches it, at the clip's own rate. A clip entered between two vectors (by a
// seek, or by being moved) sends the one it is in at once. Where there is no clip, or a muted one, nothing is sent:
// a voice's end is an event, and a stop or seek cuts the voices off with a flush.
// A voice begins with a clip and is named after it, by its id. Where the next clip follows without a gap (joins.js) it
// goes on through that one, so clips one after another are one voice, named after the one it began with. Should
// that clip come to sound again meanwhile (moved back under the playhead), it gets another name: '<id>:2'.
//   meta: { clip, offset, y }   clip: id of the clip the vector is from; timeline seconds = start / sample rate + offset;
//                               y: world y of the clip's middle
import { effect } from '@preact/signals';
import { emit } from '../../lib/streams.js';
import { run, position, frameAt } from '../timeline/transport.js';
import { clips, duration, heightOf, skipOf, vectorAt } from './store.js';
import { joins, plays, SAME } from './joins.js';

export const STREAM = 'clips';
const TICK_MS = 5;
const MAX_LAG = 0.5; // seconds behind after a stall: skip ahead instead of catching up

function play(r) {
  const voices = new Map(); // clip id -> { voice, origin, rate, next, meta }: its name, the clip as it was when last sent, and the next place in its data
  const used = new Set(); // the name of every voice of this run: one that ended may still be sounding further on
  const originOf = (c) => c.t - skipOf(c) / c.rate; // when its data would start: trimming leaves it where it is
  const inPlace = (c, v) => Math.abs(originOf(c) - v.origin) < SAME && c.rate === v.rate;
  let at = position(r);

  function newName(id) {
    const taken = new Set([...voices.values()].map((v) => v.voice));
    let name = id;
    for (let n = 2; taken.has(name); n++) name = `${id}:${n}`;
    return name;
  }
  /**
   * The voice that goes on in clip c, handed over to it, or null: that of a clip before it in a row, when its next vector
   * is due just when one of c's is. Mostly that is c's first; after a split behind the playhead it is a later one.
   */
  function handOver(c, before) {
    let a = before.get(c.id);
    while (a && !voices.has(a.id)) a = before.get(a.id);
    const v = a && voices.get(a.id);
    if (!v || v.rate !== c.rate) return null;
    const origin = originOf(c), due = v.origin + v.next / v.rate, next = Math.round((due - origin) * c.rate);
    if (!(Math.abs(origin + next / c.rate - due) < 2 * SAME) || next < skipOf(c) || next >= skipOf(c) + c.length) return null;
    voices.delete(a.id);
    return { ...v, origin, next };
  }

  function tick() {
    const now = position(r);
    if (now <= at) return; // the clock moves in steps of a ms or more: far over SAME, so a seam is never seen half done
    if (now - at > MAX_LAG) {
      at = now;
      for (const v of voices.values()) v.origin = NaN; // entered anew
    }
    const list = clips.peek(), under = new Set();
    let before = null; // looked up only when a clip is entered
    // In the order they start, so that one is done when its voice goes on in the next.
    for (const c of list.filter((c) => plays(c) && c.t <= now && c.t + duration(c) > at + SAME).sort((a, b) => a.t - b.t)) {
      under.add(c.id);
      let v = voices.get(c.id);
      if (!v || !inPlace(c, v)) {
        const voice = v?.voice; // moved: its voice goes on from the new place
        v = (!v && handOver(c, (before ??= joins(list)))) || { voice: voice ?? newName(c.id), origin: originOf(c), rate: c.rate, next: skipOf(c) + Math.max(0, Math.floor((at - c.t) * c.rate)) };
        voices.set(c.id, v);
        used.add(v.voice);
      }
      v.meta = { clip: c.id, offset: r.t0 - r.at, y: c.y + heightOf(c) / 2 };
      for (; v.next < skipOf(c) + c.length; v.next++) {
        const t = Math.max(v.origin + v.next / c.rate, at);
        if (t > now) break;
        const i = vectorAt(c, v.next); // stretching changes which vector is under each tick, not the rate
        emit(STREAM, { kind: 'latent', data: c.data.subarray(i * c.dim, (i + 1) * c.dim), dim: c.dim, rate: c.rate, start: frameAt(t, r), voice: v.voice, meta: v.meta });
      }
    }
    for (const [id, v] of voices) {
      if (under.has(id)) continue;
      // It ran out, or was muted, removed or moved away: then it ends here.
      const c = list.find((x) => x.id === id && inPlace(x, v));
      const cut = c && v.next > skipOf(c) + c.length; // trimmed to before what was sent already: not to end before that
      voices.delete(id);
      emit(STREAM, { kind: 'end', voice: v.voice, start: frameAt(c && !cut ? Math.min(now, c.t + duration(c)) : now, r), meta: v.meta });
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
