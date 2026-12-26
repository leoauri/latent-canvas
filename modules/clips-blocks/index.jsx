// The timeline as a block: passes on what comes in, along with the clips under the playhead, and records what
// comes in into clips while armed and playing. Arming is this page's own; the clips are shared.
import { computed, effect, untracked } from '@preact/signals';
import { persist } from '@live/runtime';
import { addCanvasItem } from '../../app/canvas/items.js';
import { toScreen } from '../../app/canvas/view.js';
import { addPill } from '../../ui/pills.jsx';
import { registerExtension } from '../../chat/extensions.js';
import { clips, duration, skipOf } from '../clips/store.js';
import { record } from '../clips/record.js';
import { STREAM } from '../clips/playback.js';
import { run, time, playing } from '../timeline/transport.js';
import { timeToX } from '../timeline/axis.js';
import { isTyping } from '../timeline/typing.js';
import { blocks } from '../blocks/store.js';
import { blockKinds, valueAt, neededAfter, glow } from '../blocks/kinds.js';

const RED = '#ff5a36';
const USUAL_RATE = 44100 / 2048; // vectors per second, where nothing says one

export const armed = persist('clips-blocks.armed', false);
/** World y of the middle of the next recorded clip. */
export const laneY = persist('clips-blocks.laneY', 286);
const toggleArmed = () => (armed.value = !armed.peek());
const present = computed(() => blocks.value.some((b) => b.kind === 'timeline'));
const sounding = computed(() => (playing.value ? clips.value.filter((c) => !c.recording && c.t <= time.value && time.value < c.t + duration(c)) : []));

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
      const i = skipOf(c) + Math.floor((time.value - c.t) * c.rate);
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
        if (!r || !armed.value || !dim.value) return;
        const rate = untracked(() => neededAfter(id, 'out', 'rate')) ?? USUAL_RATE;
        return record(r, { read: () => valueAt(id, 'in'), dim: dim.value, rate, y: () => laneY.peek() });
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
