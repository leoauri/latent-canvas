# Blocks for other modules: two examples

Nothing here is loaded: they are starting points. Blocks isn't wired to other modules, because what a patch needs from them
differs: which scale, which button, what is recorded where. So the session's own code makes the block, a few lines that read the
other module's signals and streams. Put one in a file `modules/<name>/index.js` (it is loaded by itself), and change it to what
is wanted. `test/blocks.mjs` runs both as they are.

## A Joy-Con, with the joycon module

Its motion and trigger as outputs. Each sensor is over a round reference, so that ±1 is a strong movement on every channel:
gyro over 500 °/s, acceleration from rest over 2 g. Motion counts from rest, so there is none (null, not 0) before the
controller was measured lying still. Controllers belong to the page they are connected to: everyone has the block, each plays
their own.

```js
import { controller } from '../joycon/controllers.js';
import { blockKinds } from '../blocks/kinds.js';

const AXES = ['x', 'y', 'z'], COLORS = ['255,95,80', '70,220,130', '90,155,255'];
const trigger = (b) => (b.side === 'left' ? 'zl' : 'zr');

export const dispose = blockKinds.add('joycon', {
  order: 0,
  label: 'Joy-Con',
  about: 'Turning (gyro) and moving (accelerometer) of a controller connected to this page, and its trigger.',
  variants: [{ label: 'Left Joy-Con', settings: { side: 'left' } }, { label: 'Right Joy-Con', settings: { side: 'right' } }],
  size: () => ({ w: 180, h: 100 }),
  ports: (b) => [
    ...['gyro', 'accel'].flatMap((sensor, s) => AXES.map((axis, i) => ({ name: `${sensor}-${axis}`, out: true, type: 'control', color: COLORS[i], x: 25 + i * 24 + s * 82, y: 82 }))),
    { name: trigger(b), out: true, type: 'control', x: 162, y: 22 },
  ],
  value(b, port) {
    const s = controller(b.side)?.state.value;
    if (port === trigger(b)) return s ? Number(!!s.buttons[port]) : null;
    if (!s?.accelFromRest) return null;
    const [sensor, axis] = port.split('-'), i = AXES.indexOf(axis);
    return sensor === 'gyro' ? s.gyro[i] / 500 : s.accelFromRest[i] / 2;
  },
  draw(ctx, b) {
    const c = controller(b.side);
    ctx.fillStyle = '#ececf1';
    ctx.font = '600 14px system-ui, sans-serif';
    ctx.fillText(`Joy-Con ${b.side}`, 14, 26);
    ctx.fillStyle = '#9a9aa3';
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillText(!c ? 'not connected' : !c.rest.value ? 'measure at rest' : '', 14, 43);
    ctx.textAlign = 'center';
    ctx.fillText('gyro', 49, 66);
    ctx.fillText('accel', 131, 66);
  },
});
```

## The timeline, with the timeline and clips modules

Passes on what comes in, along with the stream of the clips under the playhead, and records what comes in into a clip while the
timeline is armed and plays, at the rate of the model it is wired to. The timeline's Arm pill (and R) is there as long as such a
block is (`addRecorder`). A take ends when the input does (a switch before it, say).
A gain or a switch after it doesn't reach the clips' stream, so they go before it. Any vector can be recorded, not only motion.

```js
import { computed, untracked } from '@preact/signals';
import { clips } from '../clips/store.js';
import { record } from '../clips/record.js';
import { run, armed, addRecorder } from '../timeline/transport.js';
import { blockKinds, valueAt, neededAfter } from '../blocks/kinds.js';

const LANE = 286; // world y of the middle of the clips it records
const USUAL_RATE = 48000 / 1024; // vectors per second, where nothing after it says one

export const dispose = blockKinds.add('timeline', {
  order: 20,
  label: 'Timeline',
  about: 'Passes on what comes in along with the clips under the playhead, and records it into clips while armed and playing.',
  size: () => ({ w: 150, h: 84 }),
  ports: () => [{ name: 'in', type: 'vector', x: 75, y: 14 }, { name: 'out', out: true, type: 'latents', x: 75, y: 70 }],
  value: (b) => valueAt(b.id, 'in'),
  streams: () => ['clips'],
  draw(ctx) {
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ececf1';
    ctx.font = '600 14px system-ui, sans-serif';
    ctx.fillText('timeline', 75, 40);
    ctx.fillStyle = '#9a9aa3';
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillText(armed.value ? (run.value ? 'recording' : 'armed') : `${clips.value.length} clips`, 75, 56);
  },
  start(id) {
    const dim = computed(() => valueAt(id, 'in')?.length ?? 0);
    return addRecorder(`blocks.${id}`, (r) => {
      if (!dim.value) return; // nothing comes in: no take, until something does
      const rate = untracked(() => neededAfter(id, 'out', 'rate')) ?? USUAL_RATE;
      return record(r, { read: () => valueAt(id, 'in'), dim: dim.value, rate, y: () => LANE });
    });
  },
});
```
