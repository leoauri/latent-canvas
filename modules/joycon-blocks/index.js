// A Joy-Con of this page: its motion as controls. The outputs are neutral: each sensor over a round reference,
// so that ±1 is a strong movement on every channel and a harder one goes beyond. What a model or an older
// setup wants instead (other scales, gravity) belongs in the patch: a gain, or a kind of block of its own.
import { controller } from '../joycon/controllers.js';
import { openWindow } from '../../ui/windows.js';
import { registerExtension } from '../../chat/extensions.js';
import { blockKinds } from '../blocks/kinds.js';

export const REFERENCE = { gyro: 500, accel: 2 }; // °/s and g
const COLORS = ['255,95,80', '70,220,130', '90,155,255'];
const AXES = ['x', 'y', 'z'];
const trigger = (b) => (b.side === 'left' ? 'zl' : 'zr');
const statusAt = (p) => p.y >= 30 && p.y <= 48;

/** Its motion counts from rest, so there is none until it has been measured lying still. */
function motion(b, port) {
  const s = controller(b.side)?.state.value;
  if (!s?.accelFromRest) return null;
  const [sensor, axis] = port.split('-'), i = AXES.indexOf(axis);
  return sensor === 'gyro' ? s.gyro[i] / REFERENCE.gyro : s.accelFromRest[i] / REFERENCE.accel;
}
function status(b) {
  const c = controller(b.side);
  return !c ? 'not connected' : !c.rest.value ? 'measure at rest' : null;
}

const PROMPT = `# Joy-Con blocks (module joycon-blocks)
A kind of block, joycon ({ side: 'left' | 'right' }), with outputs gyro-x gyro-y gyro-z accel-x accel-y accel-z, and zl or zr. They are neutral: gyro in units of ${REFERENCE.gyro} °/s, accel from rest in units of ${REFERENCE.accel} g, null until the controller was measured at rest. Don't change that for one patch: a mapping that belongs to a certain model or setup is a kind of block in the session's own code.`;

const offs = [registerExtension('joycon-blocks', { prompt: (scope) => (scope?.startsWith('automerge') ? null : PROMPT) }), blockKinds.add('joycon', {
  order: 0,
  label: 'Joy-Con',
  about: 'Turning (gyro) and moving (accelerometer) of a controller connected to this page, and its trigger.',
  variants: [{ label: 'Left Joy-Con', settings: { side: 'left' } }, { label: 'Right Joy-Con', settings: { side: 'right' } }],
  settings: { side: 'left' },
  size: () => ({ w: 180, h: 120 }),
  ports: (b) => [
    ...['gyro', 'accel'].flatMap((sensor, s) => AXES.map((axis, i) => ({ name: `${sensor}-${axis}`, out: true, type: 'control', color: COLORS[i], x: 25 + i * 24 + s * 82, y: 96 }))),
    { name: trigger(b), out: true, type: 'control', x: 16, y: 58 },
  ],
  value(b, port) {
    if (port !== trigger(b)) return motion(b, port);
    const s = controller(b.side)?.state.value;
    return s ? Number(!!s.buttons[port]) : null;
  },
  draw(ctx, b) {
    ctx.fillStyle = '#ececf1';
    ctx.font = '600 14px system-ui, sans-serif';
    ctx.fillText(b.side === 'left' ? 'Left' : 'Right', 14, 26);
    ctx.fillStyle = '#9a9aa3';
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillText(status(b) ?? '', 14, 43);
    ctx.fillText(trigger(b).toUpperCase(), 32, 62);
    ctx.textAlign = 'center';
    ctx.fillText('gyro', 49, 79);
    ctx.fillText('accel', 131, 79);
  },
  press: (b, p) => (statusAt(p) && status(b) ? (openWindow('joycon', {}, { rect: { w: 380, h: 620 } }), {}) : undefined),
  cursor: (b, p) => statusAt(p) && status(b) && 'pointer',
})];
export const dispose = () => offs.forEach((off) => off());
