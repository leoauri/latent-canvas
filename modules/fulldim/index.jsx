// Fulldim: the canvas item, and the window to add points from.
import { addCanvasItem } from '../../app/canvas/items.js';
import { view, toWorld } from '../../app/canvas/view.js';
import { addPill } from '../../ui/pills.jsx';
import { registerWindowKind, FloatingWindow } from '../../ui/FloatingWindow.jsx';
import { toggleWindow, findWindow } from '../../ui/windows.js';
import { registerExtension } from '../../chat/extensions.js';
import { points, addPoint, goTo, DEFAULT_DIM, newScale } from './store.js';
import { draw, drawMap, bounds, cursor, hint, onPointerDown } from './canvas.js';
import './keys.js';
import '../../net/net.css';

const DRAWER = [
  ['origin', 'Origin', 'All zeros.'],
  ['random', 'Random', 'A random vector.'],
  ['unexplored', 'Unexplored', 'A random vector far from all the points there are, and from those you passed over with Enter.'],
  ['spiral', 'Hyperspiral', 'Link it to a point, and slide along a curve that winds outwards from there through all dimensions.'],
];

const surface = () => document.querySelector('.canvas-surface');
function add(kind, clientX, clientY) {
  const r = surface()?.getBoundingClientRect() ?? { left: 0, top: 0, width: 800, height: 600 };
  const step = (points.peek().length % 8) * 50 - 175; // px, so that several in a row don't hide each other
  const [x, y] = clientX === undefined ? toWorld(r.width / 2, r.height / 3, view.peek()) : toWorld(clientX - r.left, clientY - r.top, view.peek());
  goTo(addPoint(kind, clientX === undefined ? { x: x + step * newScale(), y } : { x, y }).id);
}

/** Click it for a point in the view, or drag it to where the point should be. */
function DrawerButton({ kind, label }) {
  const onPointerUp = (e) => {
    if (e.button === 0 && document.elementFromPoint(e.clientX, e.clientY) === surface()) add(kind, e.clientX, e.clientY);
  };
  const onClick = (e) => {
    if (e.detail && !e.currentTarget.contains(document.elementFromPoint(e.clientX, e.clientY))) return; // it was dragged
    if (e.detail) e.currentTarget.blur(); // Enter is for the new point now
    add(kind);
  };
  return <button style={{ touchAction: 'none' }} onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)} onPointerUp={onPointerUp} onClick={onClick}>{label}</button>;
}

const Body = () => (
  <div class="net-body">
    {DRAWER.map(([kind, label, about]) => (
      <section key={kind} data-fulldim-kind={kind}>
        <div class="net-row"><DrawerButton kind={kind} label={label} /></div>
        <p class="net-muted">{about}</p>
      </section>
    ))}
    <p class="net-muted">Press a point to go there. Drag 🔗 from it to another one to slide between the two; 📌 keeps a place on a line.</p>
  </div>
);

const Pill = () => (
  <button class={`net-pill fulldim-pill${findWindow('fulldim') ? ' net-pill-on' : ''}`} onClick={() => toggleWindow('fulldim', {}, { rect: { w: 320, h: 520 } })} title="Fulldim: points in latent space">
    Fulldim
  </button>
);

const PROMPT = `# Fulldim (module fulldim)
Points on the canvas that each stand for a whole latent vector, shared with everyone in the session. Which one is active (what sounds) is each page's own.
- modules/fulldim/store.js: points (signal, back to front) of { id, kind, x, y, scale, … }: origin, random / unexplored / copy ({ v }), spiral ({ freqs, phases }), and places on a line, mix ({ a, b, t }: between points a and b) and walk ({ a, b, t }: along spiral b around point a). v, freqs and phases are strings: pack(array) and unpack(string) in modules/fulldim/space.js. addPoint(kind, { x, y, v? }), updatePoint(id, patch), removePoint(id), link(fromId, toId), goTo(id), leave(), vectorOf(point); active, activeVector, dims (signals). A new point gets its usual size at the current zoom (scale), and zooms with the canvas from then on.
It is not connected to anything, and that is yours to do in the session's own code, as the user wants it. The hooks:
- Out: activeVector.value, the vector of the active point as an array, or null: no point is active, which is not zeros. With the module blocks, a kind of block whose value() returns it; or emit it as a latent stream; or map it to anything else.
- Width: say how many dimensions new points need, from the model they are for: widths.add('<id>', { dim: () => 12 }) (reactive, null for no opinion) returns the function that takes it out again, for dispose(). Without that they get ${DEFAULT_DIM}, or as many as the points there are. Points of another width are drawn faint; Enter gives a random one the right width.
- In: goTo(id) and updatePoint(id, { t }) let anything (a controller, a sequence) go to points and slide along lines. updatePoint is shared with everyone: not at the rate of a sensor.`;

const offs = [
  addCanvasItem('fulldim', { order: 2, draw, drawMap, bounds, cursor, hint, onPointerDown }),
  addPill('fulldim', { Pill }),
  registerWindowKind('fulldim', {
    render: (win) => (
      <FloatingWindow win={win} title="Fulldim" class="net-window">
        <Body />
      </FloatingWindow>
    ),
  }),
  registerExtension('fulldim', { prompt: (scope) => (scope?.startsWith('automerge') ? null : PROMPT) }),
];
export const dispose = () => offs.forEach((off) => off());
