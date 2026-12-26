// Clips on the canvas: drawing, presses, keys, drops, and what others have selected.
import { addCanvasItem } from '../../app/canvas/items.js';
import { view } from '../../app/canvas/view.js';
import { addPill } from '../../ui/pills.jsx';
import { act } from '../../net/shared.js';
import * as presence from '../../net/presence.js';
import { registerExtension } from '../../chat/extensions.js';
import { timeToX, xToTime } from '../timeline/axis.js';
import { isTyping } from '../timeline/typing.js';
import { clips, selection, duration, clipById, addClip, removeClips, duplicateClips, heightOf, newHeight } from './store.js';
import { drawClips, drawMap, boxOf } from './draw.js';
import { hover, marquee, cursor, onPointerDown } from './gestures.js';
import { isLatents, readLatents } from './assets.js';
import './playback.js';
import '../../net/net.css';
import './clips.css';

const deleteSelected = () => act('delete clips', () => removeClips(selection.peek()));

/** What others have selected, in their colours. */
function PeerSelections() {
  if (!presence.show.value) return null;
  const v = view.value;
  return Object.entries(presence.others.value).flatMap(([peer, p]) => {
    const ids = p.state['clips.selection'];
    return (Array.isArray(ids) ? ids : []).map(clipById).filter(Boolean).map((c) => {
      const b = boxOf(c, v);
      return <div key={`${peer} ${c.id}`} class="clips-peer" style={{ borderColor: p.color, left: `${b.x - 2}px`, top: `${b.y - 2}px`, width: `${b.w + 4}px`, height: `${b.h + 4}px` }} />;
    });
  });
}

async function onDrop({ asset }, p) {
  if (!isLatents(asset)) return false;
  const h = newHeight(); // for the zoom it was dropped at
  const c = addClip({ ...(await readLatents(asset.hash)), t: xToTime(p.x), y: p.y - h / 2, h });
  selection.value = [c.id];
  return true;
}

function hint() {
  const chosen = selection.value.map(clipById).filter(Boolean);
  if (!chosen.length) return clips.value.length > 0 && 'Drag a clip: move, its edges: trim · Alt+drag: marquee (+Shift: add)';
  const [c] = chosen;
  const what = chosen.length > 1 ? `${chosen.length} clips` : `${c.length} vectors × ${c.dim} @ ${+c.rate.toFixed(2)} Hz, ${duration(c).toFixed(2)} s`;
  return `${what} · Alt+drag: copy · ⌘/Ctrl+D: duplicate · Delete: remove`;
}

const DeletePill = () => {
  const n = selection.value.filter(clipById).length;
  return n > 0 && <button class="net-pill touch-only clips-delete" onClick={deleteSelected}>Delete {n}</button>;
};

function onKey(e) {
  if (!selection.peek().some(clipById) || isTyping(e.target)) return;
  if (e.key === 'Delete' || e.key === 'Backspace') {
    e.preventDefault();
    deleteSelected();
  } else if (e.code === 'KeyD' && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
    e.preventDefault(); // not the browser's bookmark
    act('duplicate clips', () => duplicateClips(selection.peek()));
  }
}
window.addEventListener('keydown', onKey);

const PROMPT = `# Clips (module clips)
Clips of latent vectors on the timeline, shared with everyone in the session.
- modules/clips/store.js: clips (signal, back to front) of { id, t (seconds), y and h (world: top edge and height), rate (vectors per second), dim, length (vectors that show and play), skip (vectors of data hidden before them, 0 when missing), data (Float32Array, vector after vector, also the trimmed-off ones: what plays is data.subarray(skip * dim, (skip + length) * dim)) }; selection (signal of ids); addClip({ t, y, rate, dim, data }), updateClip(id, patch) (new data shows whole), trimClip(clip, 'start' | 'end', dt), removeClips(ids), duplicateClips(ids, dt). Never change data in place: pass a new Float32Array. Without h, a new clip is 10 px high at the current zoom, and zooms with the canvas from then on. For parallel lanes give clips the same h, 1.6 * h apart.
- While the timeline plays, the clips are emitted as the stream 'clips' (lib/streams.js), one voice per clip with the clip's id as voice, meta { offset, y } (see modules/clips/playback.js). Nothing is connected to it: to hear clips, connect('clips', runModel(<decoder id>)) and that model to openOutput() (lib/models.js, lib/audioIO.js). The decoder's input width has to be the clips' dim. To send clips different ways, choose by msg.voice (clipById).
- To record vectors from anything (a controller, a mapping) into a clip while the timeline plays: record(run, { read, dim, rate, y }) in modules/clips/record.js; its comment shows how. What to record, and the control that starts it, are up to the session.
- Make clips from audio with renderOffline(<encoder id>, samples), which gives { data, dim, rate }.`;

const offs = [
  addCanvasItem('clips', { draw: (ctx, v, size) => drawClips(ctx, v, size, { hover: hover.value, marquee: marquee.value }), drawMap, bounds: () => clips.value.map((c) => ({ x: timeToX(c.t), y: c.y, w: timeToX(duration(c)), h: heightOf(c) })), Overlay: PeerSelections, cursor, onPointerDown, onDrop, hint }),
  addPill('clips.delete', { Pill: DeletePill, order: -15 }),
  presence.publish('clips.selection', selection),
  registerExtension('clips', { prompt: (scope) => (scope?.startsWith('automerge') ? null : PROMPT) }),
];
export function dispose() {
  offs.forEach((off) => off());
  window.removeEventListener('keydown', onKey);
}
