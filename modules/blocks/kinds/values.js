// Blocks that only work on numbers: pack, gain, switch.
import { computed, effect } from '@preact/signals';
import { act } from '../../../net/shared.js';
import { updateBlock, blockById } from '../store.js';
import { blockKinds, valueAt } from '../kinds.js';

const title = (ctx, text, x, y) => {
  ctx.fillStyle = '#ececf1';
  ctx.font = '600 14px system-ui, sans-serif';
  ctx.fillText(text, x, y);
};
const within = (p, r) => p.x >= r.x - 4 && p.x <= r.x + r.w + 4 && p.y >= r.y - 4 && p.y <= r.y + r.h + 4;

// ---- pack: controls -> a vector --------------------------------------------------------------

const MAX_CHANNELS = 64;
const channelsOf = (b) => Math.max(1, Math.min(MAX_CHANNELS, Math.round(b.channels) || 1));
const packWidth = (b) => Math.max(150, 50 + (channelsOf(b) - 1) * 24);
const STEPS = [[{ x: 78, y: 38, w: 16, h: 16 }, '−', -1], [{ x: 102, y: 38, w: 16, h: 16 }, '+', 1]];
const stepAt = (p) => STEPS.find(([r]) => p.x >= r.x - 2 && p.x <= r.x + r.w + 2 && within(p, r));

const pack = {
  order: 10,
  label: 'Pack',
  about: 'Makes one vector of single channels. − and + change how many.',
  settings: { channels: 12 },
  size: (b) => ({ w: packWidth(b), h: 70 }),
  ports: (b) => [
    ...Array.from({ length: channelsOf(b) }, (_, i) => ({ name: String(i), type: 'control', x: 25 + i * 24, y: 16 })),
    { name: 'out', out: true, type: 'vector', x: packWidth(b) / 2 + (channelsOf(b) < 9 ? 60 : 0), y: 56 },
  ],
  // A vector has a fixed width: channels without a value are 0 in it, but if none has one there is no vector.
  value(b) {
    const v = Array.from({ length: channelsOf(b) }, (_, i) => valueAt(b.id, String(i)));
    return v.some((x) => x !== null) ? v.map((x) => x ?? 0) : null;
  },
  draw(ctx, b) {
    title(ctx, `pack ${channelsOf(b)}`, 14, 51);
    ctx.textAlign = 'center';
    for (const [r, sign] of STEPS) {
      ctx.fillStyle = '#44444d';
      ctx.beginPath();
      ctx.roundRect(r.x, r.y, r.w, r.h, 4);
      ctx.fill();
      ctx.fillStyle = '#ececf1';
      ctx.fillText(sign, r.x + r.w / 2, r.y + 13);
    }
  },
  press(b, p) {
    const step = stepAt(p);
    if (!step) return;
    act('change channels', () => updateBlock(b.id, { channels: Math.max(1, Math.min(MAX_CHANNELS, channelsOf(b) + step[2])) }));
    return {};
  },
  cursor: (b, p) => stepAt(p) && 'pointer',
};

// ---- gain ------------------------------------------------------------------------------------

const GAIN_MAX = 5;
const KNOB = { x: 55, y: 48, r: 16 };
const gainOf = (b) => (Number.isFinite(b.gain) ? b.gain : 1);
const onKnob = (p) => Math.hypot(p.x - KNOB.x, p.y - KNOB.y) <= KNOB.r + 3;

const gain = {
  order: 11,
  label: 'Gain',
  about: `Multiplies every channel by 0 to ${GAIN_MAX}. Drag the knob up or down.`,
  settings: { gain: 1 },
  size: () => ({ w: 110, h: 110 }),
  ports: () => [{ name: 'in', type: 'vector', x: 55, y: 14 }, { name: 'out', out: true, type: 'vector', x: 55, y: 96 }],
  value: (b) => valueAt(b.id, 'in')?.map((v) => v * gainOf(b)) ?? null,
  draw(ctx, b) {
    title(ctx, 'gain', 10, 20);
    ctx.fillStyle = '#9a9aa3';
    ctx.font = '11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(gainOf(b).toFixed(2), KNOB.x, 78);
    const start = Math.PI * 0.75, sweep = Math.PI * 1.5, angle = start + (sweep * Math.min(GAIN_MAX, Math.max(0, gainOf(b)))) / GAIN_MAX;
    ctx.lineWidth = 4;
    for (const [end, color] of [[start + sweep, '#44444d'], [angle, 'rgb(110,170,255)']]) {
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.arc(KNOB.x, KNOB.y, KNOB.r, start, end);
      ctx.stroke();
    }
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#ececf1';
    ctx.beginPath();
    ctx.moveTo(KNOB.x, KNOB.y);
    ctx.lineTo(KNOB.x + Math.cos(angle) * 11, KNOB.y + Math.sin(angle) * 11);
    ctx.stroke();
  },
  press(b, p) {
    if (!onKnob(p)) return;
    const from = gainOf(b);
    return {
      move: (q) => updateBlock(b.id, { gain: Math.max(0, Math.min(GAIN_MAX, from + ((p.sy - q.sy) / 150) * GAIN_MAX)) }),
      cancel: () => updateBlock(b.id, { gain: from }),
    };
  },
  cursor: (b, p) => onKnob(p) && 'ns-resize',
};

// ---- switch ----------------------------------------------------------------------------------

const TOGGLE = { x: 40, y: 27, w: 30, h: 16 };
const isOn = (b) => b?.on !== false;
const flip = (id) => act('flip switch', () => updateBlock(id, { on: !isOn(blockById(id)) }));

const gate = {
  order: 12,
  label: 'Switch',
  about: 'Lets the signal through or not. Click it, or wire a button to its left side: each press flips it, for everyone.',
  settings: { on: true },
  size: () => ({ w: 110, h: 70 }),
  ports: () => [{ name: 'in', type: 'vector', x: 55, y: 14 }, { name: 'out', out: true, type: 'vector', x: 55, y: 56 }, { name: 'toggle', type: 'control', x: 14, y: 35 }],
  value: (b) => (isOn(b) ? valueAt(b.id, 'in') : null),
  draw(ctx, b) {
    const { x, y, w, h } = TOGGLE, r = h / 2;
    ctx.fillStyle = isOn(b) ? 'rgb(90,200,120)' : '#44444d';
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();
    ctx.fillStyle = '#ececf1';
    ctx.beginPath();
    ctx.arc(x + (isOn(b) ? w - r : r), y + r, r - 2, 0, Math.PI * 2);
    ctx.fill();
  },
  press: (b, p) => (within(p, TOGGLE) ? (flip(b.id), {}) : undefined),
  cursor: (b, p) => within(p, TOGGLE) && 'pointer',
  // Only the page the button is connected to sees it go down, so one press flips once. A button that is
  // already down when it appears doesn't count.
  start(id) {
    const down = computed(() => {
      const v = valueAt(id, 'toggle');
      return v === null ? null : v > 0.5;
    });
    let was = null;
    return effect(() => {
      const now = down.value;
      if (now && was === false) queueMicrotask(() => flip(id));
      was = now;
    });
  },
};

const offs = [blockKinds.add('pack', pack), blockKinds.add('gain', gain), blockKinds.add('switch', gate)];
export const dispose = () => offs.forEach((off) => off());
