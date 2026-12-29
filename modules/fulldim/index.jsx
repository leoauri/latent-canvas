// Fulldim: the canvas item, and the window to add points from.
import { addCanvasItem } from '../../app/canvas/items.js';
import { addPill } from '../../ui/pills.jsx';
import { registerWindowKind, FloatingWindow } from '../../ui/FloatingWindow.jsx';
import { toggleWindow, findWindow } from '../../ui/windows.js';
import { registerExtension } from '../../chat/extensions.js';
import { DEFAULT_DIM } from './store.js';
import { draw, drawMap, bounds, locate, cursor, hint, onPointerDown } from './canvas.js';
import { Palette } from './palette.jsx';
import './keys.js';
import '../../net/net.css';

const Pill = () => (
  <button class={`net-pill fulldim-pill${findWindow('fulldim') ? ' net-pill-on' : ''}`} onClick={() => toggleWindow('fulldim', {}, { rect: { w: 320, h: 520 } })} title="Fulldim: points in latent space">
    Fulldim
  </button>
);

const PROMPT = `# Fulldim (module fulldim)
Points on the canvas that each stand for a whole latent vector, shared with everyone in the session. Which one is active (what sounds) is each page's own.
- modules/fulldim/store.js: points (signal, back to front) of { id, kind, x, y, scale, … }: origin, random / unexplored / copy ({ v }), spiral ({ freqs, phases }), and places on a line, mix ({ a, b, t }: between points a and b) and walk ({ a, b, t }: along spiral b around point a). v, freqs and phases are strings: pack(array) and unpack(string) in modules/fulldim/space.js. addPoint(kind, { x, y, v? }), updatePoint(id, patch), removePoint(id), link(fromId, toId), pin(id) (a place on a line as a copy), goTo(id), leave(), vectorOf(point); active, activeVector, dims (signals). A new point gets its usual size at the current zoom (scale), and zooms with the canvas from then on.
It is not connected to anything, and that is yours to do in the session's own code, as the user wants it. The hooks:
- Out: activeVector.value, the vector of the active point as an array, or null: no point is active, which is not zeros. With the module blocks, a kind of block whose value() returns it; or emit it as a latent stream; or map it to anything else.
- Width: say how many dimensions new points need, from the model they are for: widths.add('<id>', { dim: () => 12 }) (reactive, null for no opinion) returns the function that takes it out again, for dispose(). Without that they get ${DEFAULT_DIM}, or as many as the points there are. Points of another width are drawn faint; Enter gives a random one the right width.
- In: goTo(id) and updatePoint(id, { t }) let anything (a controller, a sequence) go to points and slide along lines. updatePoint is shared with everyone: not at the rate of a sensor.
- Mappings, trigger -> point, are here, shared, and drawn as labels over their points (press one, Backspace: remove it), but nothing presses a trigger. Call press('<trigger>', { label }) once per press of anything: a MIDI button (press('cc:1:32', { label: 'S1' }) when its value goes to 127), a key, a Joy-Con button. It goes to the trigger's point; a free trigger is mapped to the active point, unless that has a mapping already (for a place on a line, a pinned copy is mapped). A trigger is any string that is the same each time. From code: setMapping(trigger, pointId, { label }), removeMapping(trigger), mappingOf(trigger); mappings (signal) of { [trigger]: { point, label } }.
- Hint arrows: the canvas item 'fulldim' has locate(what), so { canvas: 'fulldim', find: what } is where a point is; what: its id, 'active', 'selected', or a kind ('random': the frontmost of them). The pictures to drag points from are in the window (kind 'fulldim'): '[data-fulldim-kind=random] button'.`;

const offs = [
  addCanvasItem('fulldim', { order: 2, draw, drawMap, bounds, locate, cursor, hint, onPointerDown }),
  addPill('fulldim', { Pill }),
  registerWindowKind('fulldim', {
    render: (win) => (
      <FloatingWindow win={win} title="Fulldim" class="net-window">
        <Palette />
      </FloatingWindow>
    ),
  }),
  registerExtension('fulldim', { prompt: (scope) => (scope?.startsWith('automerge') ? null : PROMPT) }),
];
export const dispose = () => offs.forEach((off) => off());
