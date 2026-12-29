// What is in the window: a picture of each kind of node, to click, or to drag onto the canvas.
import { useEffect, useRef } from 'preact/hooks';
import { view, toWorld } from '../../app/canvas/view.js';
import { points, newPoint, placePoint, goTo, newScale } from './store.js';
import { drawNode } from './canvas.js';
import { pack } from './space.js';
import './fulldim.css';

const SIZE = 44, SLOP = 4; // px; SLOP: how far a press may wander and still be a click
const PICTURE = { id: 'picture', v: pack([-0.6, -0.5, 0.5, -0.7, 0.1, 0.1, -0.5, 0.6, 0.7, 0.5]), freqs: pack([22, 17.5]), phases: pack([0.4, 2]) };
const DRAWER = [
  ['origin', 'Origin', 'All zeros.'],
  ['random', 'Random', 'A random vector.'],
  ['unexplored', 'Unexplored', 'A random vector within the spread of the points there are, away from each of them and from those you passed over with Enter.'],
  ['spiral', 'Hyperspiral', 'Link it to a point, and slide along a curve that winds outwards from there through all dimensions.'],
];

const surface = () => document.querySelector('.canvas-surface');
/** Puts a new point on the canvas where the pointer is, or in the view. */
function add(p, clientX, clientY) {
  const r = surface()?.getBoundingClientRect() ?? { left: 0, top: 0, width: 800, height: 600 }, scale = newScale();
  const step = (points.peek().length % 8) * 50 - 175; // px, so that several in a row don't hide each other
  const [x, y] = clientX === undefined ? toWorld(r.width / 2 + step, r.height / 3, view.peek()) : toWorld(clientX - r.left, clientY - r.top, view.peek());
  goTo(placePoint({ ...p, x, y, scale }).id);
}

function paint(canvas, p) {
  const dpr = devicePixelRatio || 1, ctx = canvas.getContext('2d');
  canvas.className = 'fulldim-picture';
  canvas.width = canvas.height = SIZE * dpr;
  ctx.scale(dpr, dpr);
  ctx.translate(SIZE / 2, SIZE / 2);
  drawNode(ctx, p);
}

let drag = null; // { kind, cancel() } of the press on a picture, until it is released
/** Ends a drag out of the window without a point. Returns whether there was one. */
export function cancelDrag() {
  const dragging = !!drag?.moved;
  drag?.end();
  return dragging;
}
export const dispose = cancelDrag;

/** From the press on; `onMoved` is called once it is a drag. The node is made then, and lands as it is. */
function startDrag(e, kind, onMoved) {
  cancelDrag();
  const { pointerId, clientX, clientY } = e;
  let p = null, el = null;
  const move = (m) => {
    if (m.pointerId !== pointerId) return;
    if (!p) {
      if (Math.hypot(m.clientX - clientX, m.clientY - clientY) <= SLOP) return;
      mine.moved = true;
      onMoved();
      p = newPoint(kind);
      el = document.createElement('canvas');
      paint(el, p);
      el.classList.add('fulldim-dragged');
      document.body.append(el);
    }
    el.style.left = `${m.clientX}px`;
    el.style.top = `${m.clientY}px`;
  };
  const up = (m) => {
    if (m.pointerId !== pointerId) return;
    mine.end();
    const on = p && m.type === 'pointerup' && surface();
    if (on && document.elementFromPoint(m.clientX, m.clientY) === on) add(p, m.clientX, m.clientY);
  };
  const listeners = { pointermove: move, pointerup: up, pointercancel: up };
  const mine = {
    kind,
    moved: false,
    end() {
      for (const type in listeners) window.removeEventListener(type, listeners[type]);
      el?.remove();
      drag = null;
    },
  };
  for (const type in listeners) window.addEventListener(type, listeners[type]);
  drag = mine;
}

function NodeButton({ kind, label }) {
  const picture = useRef(null), dragged = useRef(false);
  useEffect(() => paint(picture.current, { kind, ...PICTURE }), [kind]);
  useEffect(() => () => void (drag?.kind === kind && cancelDrag()), [kind]); // the window was closed meanwhile
  const onPointerDown = (e) => {
    dragged.current = false;
    if (e.button !== 0 || !e.isPrimary) return;
    const button = e.currentTarget;
    button.setPointerCapture(e.pointerId);
    startDrag(e, kind, () => ((dragged.current = true), button.blur())); // Enter is for the new point then
  };
  const onClick = (e) => {
    if (e.detail && dragged.current) return;
    if (e.detail) e.currentTarget.blur();
    add(newPoint(kind));
  };
  return (
    <button class="fulldim-node" onPointerDown={onPointerDown} onClick={onClick} title="Drag it onto the canvas, or click">
      <canvas ref={picture} class="fulldim-picture" />
      {label}
    </button>
  );
}

export const Palette = () => (
  <div class="net-body">
    {DRAWER.map(([kind, label, about]) => (
      <section key={kind} data-fulldim-kind={kind}>
        <NodeButton kind={kind} label={label} />
        <p class="net-muted">{about}</p>
      </section>
    ))}
    <p class="net-muted">Press a point to go there. Drag 🔗 from it to another one to slide between the two; 📌 keeps a place on a line.</p>
  </div>
);
