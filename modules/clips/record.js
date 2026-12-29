// Recording vectors into a clip, from anything that has them: a controller, a mapping, a model's output.
import { act } from '../../net/shared.js';
import { run, position } from '../timeline/transport.js';
import { addClip, updateClip, removeClips, newHeight } from './store.js';

const TICK_MS = 5;
const MIN_VECTORS = 4; // shorter takes are dropped: dragging the playhead while recording starts one per move

/**
 * Records along run `r` of the timeline, from where it is now, until the function it returns is called:
 *
 *   // while armed and playing (modules/timeline/transport.js); this also brings up the Arm pill
 *   addRecorder('mine', (r) => record(r, { read, dim: 12, rate: 21.5, y: () => 100 }));
 *
 *   read()  the vector there is now (an array of `dim` numbers), or null: then nothing is written, so end the take
 *   rate    vectors per second: that of the model the clip is for
 *   y()     world y of the clip's middle
 */
export function record(r, { read, dim, rate, y }) {
  const t0 = position(r);
  let buf = new Float32Array(256 * dim), n = 0, clip = null;
  const timer = setInterval(() => {
    const now = position(r), values = read(), before = n;
    for (; values?.length === dim && t0 + n / rate <= now; n++) {
      if ((n + 1) * dim > buf.length) {
        const bigger = new Float32Array(buf.length * 2);
        bigger.set(buf);
        buf = bigger;
      }
      buf.set(values, n * dim);
    }
    if (n === before) return;
    const data = buf.slice(0, n * dim);
    if (clip) updateClip(clip, { data });
    else {
      const h = newHeight();
      clip = addClip({ t: t0, y: y() - h / 2, h, rate, dim, data, recording: true }).id;
    }
  }, TICK_MS);
  return () => {
    clearInterval(timer);
    if (!clip) return;
    // Still playing: the clip has to end before the playhead, or its last vector would sound at once.
    const keep = run.peek() === r ? Math.min(n, Math.floor((position(r) - t0 - 0.02) * rate)) : n;
    if (keep < MIN_VECTORS) removeClips([clip]);
    else act('record clip', () => updateClip(clip, { data: buf.slice(0, keep * dim), recording: undefined }));
  };
}
