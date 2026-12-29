// A microphone or another audio device of this page. The block and its wires are shared, what it hears is not: everyone
// opens their own, by a click. Nothing opens by itself.
import { inputs, inputDevices, openInput, closeInput } from '../../../lib/audio.js';
import { streamInput } from '../../../lib/audioIO.js';
import { blockKinds } from '../kinds.js';

const inputId = (id) => `blocks.${id}`; // the audio input, and its stream
const BUTTON = { x: 14, y: 32, w: 132, h: 20 };
const onButton = (p) => p.x >= BUTTON.x && p.x <= BUTTON.x + BUTTON.w && p.y >= BUTTON.y && p.y <= BUTTON.y + BUTTON.h;
const deviceName = (d, i) => d.label || `Input ${i + 1}`;

/** A menu of the devices, at the mouse. Before the first permission the browser doesn't name them: then it is the default one. */
function choose(id, e) {
  const devices = inputDevices.peek().filter((d) => d.deviceId);
  if (devices.length < 2 && !inputs.peek()[inputId(id)]) return void openInput(inputId(id));
  const menu = Object.assign(document.createElement('select'), { className: 'blocks-input-menu', size: Math.min(10, devices.length + 1) });
  menu.append(new Option('Off', ''), ...devices.map((d, i) => new Option(deviceName(d, i), d.deviceId)));
  menu.value = inputs.peek()[inputId(id)]?.deviceId ?? '';
  Object.assign(menu.style, { position: 'fixed', left: `${e.clientX}px`, top: `${e.clientY}px`, zIndex: 'var(--z-window)' });
  menu.onclick = () => {
    const { value } = menu;
    menu.remove();
    if (value) openInput(inputId(id), value);
    else closeInput(inputId(id));
  };
  menu.onkeydown = (k) => (k.key === 'Enter' ? menu.onclick() : k.key === 'Escape' && menu.remove());
  menu.onblur = () => menu.remove();
  document.body.append(menu);
  setTimeout(() => menu.focus()); // after the press, which takes the focus
}

const TEXT = { opening: () => 'opening', open: (i) => i.label || 'on', ended: () => 'unplugged: choose again', error: (i) => i.error };

export const dispose = blockKinds.add('input', {
  order: 5,
  label: 'Audio input',
  about: 'A microphone or audio interface of this page, mixed to mono. Click it to choose one: it opens for you only.',
  size: () => ({ w: 160, h: 86 }),
  ports: () => [{ name: 'out', out: true, type: 'audio', x: 80, y: 70 }],
  streams: (b) => [inputId(b.id)],
  level: (b) => Number(inputs.value[inputId(b.id)]?.status === 'open'),
  draw(ctx, b) {
    const input = inputs.value[inputId(b.id)];
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ececf1';
    ctx.font = '600 14px system-ui, sans-serif';
    ctx.fillText('Audio input', 80, 22);
    ctx.fillStyle = '#44444d';
    ctx.beginPath();
    ctx.roundRect(BUTTON.x, BUTTON.y, BUTTON.w, BUTTON.h, 5);
    ctx.fill();
    ctx.fillStyle = '#ececf1';
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillText(input ? TEXT[input.status](input) : 'click to choose', 80, BUTTON.y + 14, BUTTON.w - 10);
  },
  press: (b, p, e) => (onButton(p) ? { up: () => choose(b.id, e) } : undefined),
  cursor: (b, p) => onButton(p) && 'pointer',
  start: (id) => streamInput(inputId(id)),
  removed: (id) => closeInput(inputId(id)),
});
