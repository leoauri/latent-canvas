// The Joy-Cons pill and window: connect controllers, see what they send, measure them at rest.
import { useRef, useEffect } from 'preact/hooks';
import { signal } from '@preact/signals';
import { addPill } from '../../ui/pills.jsx';
import { registerWindowKind, FloatingWindow } from '../../ui/FloatingWindow.jsx';
import { toggleWindow, findWindow } from '../../ui/windows.js';
import { registerExtension } from '../../chat/extensions.js';
import { controllers, connect, retry, supported } from './controllers.js';
import '../../net/net.css';
import './joycon.css';

const AXES = ['x', 'y', 'z'];
const COLORS = ['#d5483f', '#24945a', '#3c7de0'];
const message = signal('');
const measuring = signal(new Set()); // controllers

async function choose() {
  message.value = '';
  try {
    if (!(await connect())) message.value = 'No controller was chosen.';
  } catch (e) {
    message.value = `The browser couldn't ask for a controller: ${e.message}`;
  }
}

async function measure(c) {
  message.value = '';
  measuring.value = new Set(measuring.peek()).add(c);
  const r = await c.measureRest();
  measuring.value = new Set([...measuring.peek()].filter((x) => x !== c));
  if (!r) message.value = 'Nothing was measured: the controller sent no motion.';
}

function plot(canvas, history, kind, range) {
  const w = (canvas.width = canvas.clientWidth * devicePixelRatio), h = (canvas.height = canvas.clientHeight * devicePixelRatio);
  const g = canvas.getContext('2d');
  g.strokeStyle = '#8888';
  g.beginPath();
  g.moveTo(0, h / 2);
  g.lineTo(w, h / 2);
  g.stroke();
  g.lineWidth = 1.5 * devicePixelRatio;
  COLORS.forEach((color, axis) => {
    g.strokeStyle = color;
    g.beginPath();
    history.forEach((s, i) => g.lineTo((i / 399) * w, (h / 2) * (1 - s[kind][axis] / range)));
    g.stroke();
  });
}

const numbers = (v, digits) => v.map((x) => x.toFixed(digits).padStart(8)).join('');

/** What it sends now. Written straight to the elements on each frame, without rendering. */
function Live({ c }) {
  const root = useRef(null);
  useEffect(() => {
    const node = root.current; // the ref is emptied before the last frame is cancelled
    const el = (name) => node.querySelector(`.joycon-${name}`);
    let frame = requestAnimationFrame(function draw() {
      frame = requestAnimationFrame(draw);
      const s = c.state.peek(), t = c.times;
      if (!s || t.length < 2) return void (el('rate').textContent = 'No motion reports yet');
      const silent = performance.now() - t.at(-1);
      let gap = 0;
      for (let i = 1; i < t.length; i++) gap = Math.max(gap, t[i] - t[i - 1]);
      el('rate').textContent = silent > 1000 ? `Nothing for ${Math.floor(silent / 1000)} s` : `${((1000 * (t.length - 1)) / (t.at(-1) - t[0])).toFixed(0)} reports/s, longest gap ${gap.toFixed(0)} ms, battery ${s.battery}/4${s.charging ? ', charging' : ''}`;
      el('stick').textContent = `stick ${s.stick.x.toFixed(2).padStart(5)} ${s.stick.y.toFixed(2).padStart(5)}   ${Object.keys(s.buttons).join(' ')}`;
      el('gyro').textContent = numbers(s.gyro, 1);
      el('accel').textContent = numbers(s.accel, 3);
      plot(el('gyro-graph'), c.history, 'gyro', 2000);
      plot(el('accel-graph'), c.history, 'accel', 8);
    });
    return () => cancelAnimationFrame(frame);
  }, [c]);
  const axes = AXES.map((a, i) => <b style={{ color: COLORS[i] }}> {a}</b>);
  return (
    <div ref={root} class="joycon-live">
      <div class="net-muted joycon-rate" />
      <div class="joycon-numbers joycon-stick" />
      <div>Gyro, ±2000 °/s{axes}</div>
      <div class="joycon-numbers joycon-gyro" />
      <canvas class="joycon-graph joycon-gyro-graph" />
      <div>Accelerometer, ±8 g{axes}</div>
      <div class="joycon-numbers joycon-accel" />
      <canvas class="joycon-graph joycon-accel-graph" />
    </div>
  );
}

function Rest({ c }) {
  const r = c.rest.value;
  if (!r) return <p class="net-muted">Not measured at rest: gyro drift isn't corrected.</p>;
  const notes = [Math.abs(r.g - 1) > 0.15 && 'its accelerometer is off, so tilt from it is unreliable', r.wander > 3 && 'its gyro is unsteady, or it was moving'].filter(Boolean);
  return (
    <p class={notes.length ? 'net-warn' : 'net-muted'}>
      At rest: {r.g.toFixed(2)} g, gyro steady to ±{r.wander.toFixed(1)} °/s{notes.length > 0 && `. ${notes.join('; ').replace(/^i/, 'I')}`}.
    </p>
  );
}

function ControllerItem({ c }) {
  const { state, message: error } = c.status.value;
  const busy = measuring.value.has(c);
  return (
    <section data-joycon={c.id}>
      <div class="net-row">
        <span class={`net-dot ${state === 'live' ? 'net-open' : state === 'error' ? 'net-closed' : 'net-connecting'}`} />
        <strong class="net-grow" title={c.id}>{c.side === 'left' ? 'Left' : 'Right'}{c.address && ` ${c.address.slice(-6)}`}</strong>
        {state === 'live' && (
          <button disabled={busy} onClick={() => measure(c)} title="Lay it still first. Corrects the gyro's drift, and is remembered for this controller.">
            {busy ? 'Keep it still…' : 'Measure at rest'}
          </button>
        )}
        {state === 'error' && <button onClick={() => retry(c)}>Try again</button>}
      </div>
      {state === 'starting' && <p class="net-muted">Starting…</p>}
      {state === 'error' && <p class="net-error">It couldn't be started: {error}</p>}
      {state === 'live' && <Live c={c} />}
      {state === 'live' && <Rest c={c} />}
      {state === 'live' && c.missing.length > 0 && <p class="net-muted">No answer for: {c.missing.join(', ')}. Usual values are used instead.</p>}
    </section>
  );
}

function Body() {
  if (!supported) return <div class="net-body"><p class="net-warn">This browser can't read the controllers. Open the page in Chrome, Opera or Edge on a computer, at an https or localhost address.</p></div>;
  return (
    <div class="net-body">
      <section>
        <div class="net-row"><button onClick={choose}>Connect a controller</button></div>
        <p class="net-muted">Pair it in the computer's Bluetooth settings first. The browser remembers it afterwards.</p>
        {message.value && <p class="net-error">{message.value}</p>}
      </section>
      {controllers.value.map((c) => <ControllerItem key={c} c={c} />)}
    </div>
  );
}

function Pill() {
  const live = controllers.value.filter((c) => c.status.value.state === 'live').length;
  return (
    <button class={`net-pill joycon-pill${findWindow('joycon') ? ' net-pill-on' : ''}`} onClick={() => toggleWindow('joycon', {}, { rect: { w: 380, h: 620 } })} title="Joy-Cons: connect controllers and see what they send">
      <span class={`net-dot ${live ? 'net-open' : 'net-idle'}`} />
      Joy-Cons{live > 0 && ` ${live}`}
    </button>
  );
}

const PROMPT = `# Joy-Cons (module joycon)
The page reads Nintendo Joy-Cons: import { controller, controllers, onReport } from 'modules/joycon/controllers.js' (use the relative path).
- controller('left' | 'right') is the first live one of that side, or null; controllers.value lists all. Reactive.
- c.state.value is its latest report, null when there is none: { buttons: { a: true } (only pressed ones: a b x y r zr plus home / up down left right l zl minus capture, and sl sr stick on both), stick: { x, y } (-1..1), gyro: [x, y, z] (°/s), accel: [x, y, z] (g, gravity included), accelFromRest (g; null until measured at rest), samples (the report's 2 newest motion samples, oldest first), battery (0..4), time }.
- onReport((state, c) => …) gets every report, about 60 a second per controller; it returns the function that stops it, for dispose(). Use it for sound and gestures: components reading state.value render on every report.
- Controllers are this page's own, not shared. To let peers see an effect, share the effect, at a lower rate.
- A controller that goes away is an event (controller() turns null), not a zero. Many are copies with biased sensors: don't derive tilt from accel without checking c.rest.value.g is near 1.
- They can't be tried without the user: only a click can connect one.`;

const offs = [
  addPill('joycon', { Pill }),
  registerWindowKind('joycon', {
    render: (win) => (
      <FloatingWindow win={win} title="Joy-Cons" class="net-window">
        <Body />
      </FloatingWindow>
    ),
  }),
  registerExtension('joycon', { prompt: (scope) => (scope?.startsWith('automerge') ? null : PROMPT) }),
];
export const dispose = () => offs.forEach((off) => off());
