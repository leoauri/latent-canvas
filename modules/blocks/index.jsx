// Blocks: the canvas item, the window to add them from, and what runs for each block.
import { effect, untracked } from '@preact/signals';
import { addCanvasItem } from '../../app/canvas/items.js';
import { view, toWorld } from '../../app/canvas/view.js';
import { addPill } from '../../ui/pills.jsx';
import { registerWindowKind, FloatingWindow } from '../../ui/FloatingWindow.jsx';
import { toggleWindow, findWindow } from '../../ui/windows.js';
import { registerExtension } from '../../chat/extensions.js';
import { blocks, addBlock, newScale } from './store.js';
import { blockKinds, kindOf } from './kinds.js';
import { draw, bounds, cursor, onPointerDown, onDrop } from './canvas.js';
import './kinds/values.js';
import './kinds/input.js';
import './kinds/model.js';
import './kinds/speakers.js';
import '../../net/net.css';

// ---- what runs -------------------------------------------------------------------------------

const running = new Map(); // block id -> { kind, stop }
const offRun = effect(() => {
  const now = new Map(blocks.value.map((b) => [b.id, kindOf(b)?.start]));
  const kinds = new Map(blockKinds.all().map((k) => [k.id, k]));
  untracked(() => {
    for (const [id, r] of running) {
      if (now.has(id) && now.get(id) === r.start) continue;
      running.delete(id);
      r.stop();
      if (!now.has(id)) kinds.get(r.kind)?.removed?.(id);
    }
    for (const b of blocks.peek()) {
      const start = now.get(b.id);
      if (start && !running.has(b.id)) running.set(b.id, { kind: b.kind, start, stop: start(b.id) });
    }
  });
});

// ---- the window ------------------------------------------------------------------------------

function add(kind, settings) {
  const canvas = document.querySelector('.canvas-surface');
  const [x, y] = toWorld((canvas?.clientWidth ?? 800) / 2, (canvas?.clientHeight ?? 600) / 3, view.peek());
  const b = { ...structuredClone(kind.settings ?? {}), ...settings, kind: kind.id };
  const { w, h } = kind.size(b), s = newScale(), step = (blocks.peek().length % 8) * 24; // so that several in a row don't hide each other
  addBlock(kind.id, { ...b, x: x + (step - w / 2) * s, y: y + (step - h / 2) * s });
}

const Body = () => (
  <div class="net-body">
    {blockKinds.all().map((k) => (
      <section key={k.id} data-block-kind={k.id}>
        <div class="net-row">
          {(k.variants ?? [{ label: k.label }]).map((v) => <button key={v.label} onClick={() => add(k, v.settings)}>{v.label}</button>)}
        </div>
        <p class="net-muted">{k.about}</p>
      </section>
    ))}
    <p class="net-muted">Drag from an output (bottom) to an input to wire them, and a wire off its input to unplug it.</p>
  </div>
);

const Pill = () => (
  <button class={`net-pill blocks-pill${findWindow('blocks') ? ' net-pill-on' : ''}`} onClick={() => toggleWindow('blocks', {}, { rect: { w: 320, h: 560 } })} title="Blocks: add to the patch on the canvas">
    Blocks
  </button>
);

const PROMPT = `# Blocks (module blocks)
A patch on the canvas, shared with everyone in the session: blocks wired together.
- modules/blocks/store.js: blocks (signal) of { id, kind, x, y, …settings }, wires (signal: "<block id>:<input>" -> "<block id>:<output>"); addBlock(kind, { x, y, …settings }) (at its usual size on the screen for the current zoom), updateBlock(id, patch), removeBlock(id), setWire(to, from).
- modules/blocks/kinds.js: valueAt(id, port) is what a port carries now (reactive), fits(from, to) whether a wire is allowed, neededAfter(id, port, 'dim' | 'rate') what the blocks after an output need (a model's channels, its vectors per second).
- Kinds that come with it: pack ({ channels }: control inputs 0…, vector output out), gain ({ gain }: in, out), switch ({ on }: in, toggle, out), input (an audio device of this page, opened only by the user's click; out: audio), model ({ model: ModelRef }, any model), speakers (in: audio).
- A model block has a port for each stream of its model (block.model.io, read from its config by lib/modelIo.js): \`in\` and \`out\` where there is one on that side, else the tensors' names. Streams are audio or latents (latents inputs take vectors too); parameters are control or vector inputs with a default, values it computes are control or vector outputs. Any output goes to any input of the same type, also model to model. With several inputs it runs while all of them have a stream. It is loaded once something is wired to it. A folder of models dropped on the canvas makes a block for each.
- Nothing is wired to other modules. To bring in what one offers, write a kind of block in the session's own code whose value() reads that module's signal, or whose streams() names its stream. A mapping that belongs to a certain model or setup is a kind of block in the session's own code.
- To add a kind of block, call blockKinds.add(id, …) in a file of its own; the comment at the top of kinds.js describes the fields, and modules/blocks/examples.md has two to start from: a Joy-Con, and the timeline as a block that records into clips. Don't edit this module for it.`;

const offs = [
  addCanvasItem('blocks', { order: 1, draw, bounds, cursor, onPointerDown, onDrop }),
  addPill('blocks', { Pill }),
  registerWindowKind('blocks', {
    render: (win) => (
      <FloatingWindow win={win} title="Blocks" class="net-window">
        <Body />
      </FloatingWindow>
    ),
  }),
  registerExtension('blocks', { prompt: (scope) => (scope?.startsWith('automerge') ? null : PROMPT) }),
];

export function dispose() {
  offs.forEach((off) => off());
  offRun();
  for (const r of running.values()) r.stop();
  running.clear();
}
