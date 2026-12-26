// The timeline as a block: passes on what comes in, along with the clips under the playhead, and records what
// comes in into clips while armed and playing. Arming is this page's own; the clips are shared.
import { computed, effect, untracked } from '@preact/signals';
import { persist } from '@live/runtime';
import { addCanvasItem } from '../../app/canvas/items.js';
import { toScreen } from '../../app/canvas/view.js';
import { addPill } from '../../ui/pills.jsx';
import { act } from '../../net/shared.js';
import { registerExtension } from '../../chat/extensions.js';
import { clips, duration, addClip, updateClip, removeClips, newHeight } from '../clips/store.js';
import { STREAM } from '../clips/playback.js';
import { run, position, time, playing } from '../timeline/transport.js';
import { timeToX } from '../timeline/axis.js';
import { isTyping } from '../timeline/typing.js';
import { blocks, blockById, wires, parts, endOf } from '../blocks/store.js';
import { blockKinds, kindOf, valueAt, glow } from '../blocks/kinds.js';

const RED = '#ff5a36';
const TICK_MS = 5;
const MIN_VECTORS = 4; // shorter takes are dropped: dragging the playhead while recording starts one per move
const USUAL_RATE = 44100 / 2048; // vectors per second, where nothing says one

export const armed = persist('clips-blocks.armed', false);
/** World y of the middle of the next recorded clip. */
export const laneY = persist('clips-blocks.laneY', 286);
const toggleArmed = () => (armed.value = !armed.peek());
const present = computed(() => blocks.value.some((b) => b.kind === 'timeline'));
const sounding = computed(() => (playing.value ? clips.value.filter((c) => !c.recording && c.t <= time.value && time.value < c.t + duration(c)) : []));

/** Clips are recorded at the rate of what they are played into. */
function rateFor(id) {
  for (const [input, output] of Object.entries(wires.peek())) {
    if (output !== endOf(id, 'out')) continue;
    const [to, port] = parts(input), b = blockById(to), rate = kindOf(b)?.rate?.(b, port);
    if (rate) return rate;
  }
  return USUAL_RATE;
}

function take(r, id, dim) {
  const hz = untracked(() => rateFor(id)), t0 = position(r);
  let buf = new Float32Array(256 * dim), n = 0, clip = null;
  const timer = setInterval(() => {
    const now = position(r), values = valueAt(id, 'in'), before = n;
    for (; values?.length === dim && t0 + n / hz <= now; n++) {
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
      clip = addClip({ t: t0, y: laneY.peek() - h / 2, h, rate: hz, dim, data, recording: true }).id;
    }
  }, TICK_MS);
  return () => {
    clearInterval(timer);
    if (!clip) return;
    // Still playing: the clip has to end before the playhead, or its last vector would sound at once.
    const keep = run.peek() === r ? Math.min(n, Math.floor((position(r) - t0 - 0.02) * hz)) : n;
    if (keep < MIN_VECTORS) removeClips([clip]);
    else act('record clip', () => updateClip(clip, { data: buf.slice(0, keep * dim), recording: undefined }));
  };
}

const ArmPill = () =>
  present.value && (
    <button class={`net-pill clips-blocks-arm${armed.value ? ' net-pill-on' : ''}`} onClick={toggleArmed} title="Record what is wired to the timeline block while it plays (R)">
      <span class="net-dot" style={{ background: armed.value ? RED : '#9a9aa3' }} />
      {armed.value ? 'Armed' : 'Arm'}
    </button>
  );

function onKey(e) {
  if (!present.peek() || e.code !== 'KeyR' || e.repeat || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
  e.preventDefault();
  toggleArmed();
}
window.addEventListener('keydown', onKey);

const PROMPT = `# Timeline block (module clips-blocks)
A kind of block, timeline (input in: a vector; output out: what comes in live, along with the stream of the clips). While armed and playing it records its input into clips, at the rate of what it is wired to (a model, say). A gain or switch after it would not reach the clips, so they go before it.`;

const offs = [
  registerExtension('clips-blocks', { prompt: (scope) => (scope?.startsWith('automerge') ? null : PROMPT) }),
  blockKinds.add('timeline', {
    order: 20,
    label: 'Timeline',
    about: 'Passes on what comes in along with the clips under the playhead, and records it into clips while armed (R) and playing.',
    size: () => ({ w: 150, h: 84 }),
    ports: () => [{ name: 'in', type: 'vector', x: 75, y: 14 }, { name: 'out', out: true, type: 'latents', x: 75, y: 70 }],
    value: (b) => valueAt(b.id, 'in'),
    streams: () => [STREAM],
    level: (b) => Math.max(glow(valueAt(b.id, 'in')), ...sounding.value.map((c) => {
      const i = Math.floor((time.value - c.t) * c.rate);
      return glow([...c.data.subarray(i * c.dim, (i + 1) * c.dim)]);
    })),
    draw(ctx) {
      ctx.textAlign = 'center';
      ctx.fillStyle = '#ececf1';
      ctx.font = '600 14px system-ui, sans-serif';
      ctx.fillText('timeline', 75, 38);
      ctx.fillStyle = '#9a9aa3';
      ctx.font = '11px system-ui, sans-serif';
      const n = clips.value.length;
      ctx.fillText(playing.value ? `${sounding.value.length} of ${n} clips` : `${n} clips`, 75, 54);
    },
    start(id) {
      const dim = computed(() => valueAt(id, 'in')?.length ?? 0);
      return effect(() => {
        const r = run.value;
        if (r && armed.value && dim.value) return take(r, id, dim.value);
      });
    },
  }),
  addPill('clips-blocks.arm', { Pill: ArmPill, order: -12 }),
  // Between the clips and the timeline: sees the presses on empty canvas, and lets them through to the playhead.
  addCanvasItem('clips-blocks.lane', {
    order: -50,
    draw(ctx, v) {
      if (!present.value) return;
      const [x, y] = toScreen(timeToX(time.value), laneY.value, v);
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.strokeStyle = ctx.fillStyle = RED;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      if (armed.value) ctx.fill();
    },
    onPointerDown(p, e) {
      if (present.peek() && e.button === 0 && e.pointerType !== 'touch') laneY.value = p.y;
    },
  }),
];
export function dispose() {
  offs.forEach((off) => off());
  window.removeEventListener('keydown', onKey);
}
