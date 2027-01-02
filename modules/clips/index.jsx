// Clips on the canvas: drawing, presses, keys, drops, and what others have selected.
import { addCanvasItem } from '../../app/canvas/items.js';
import { view } from '../../app/canvas/view.js';
import { addPill } from '../../ui/pills.jsx';
import { act } from '../../net/shared.js';
import * as presence from '../../net/presence.js';
import { registerExtension } from '../../chat/extensions.js';
import { timeToX, xToTime } from '../timeline/axis.js';
import { clips, selection, duration, clipById, addClip, removeClips, duplicateClips, heightOf, newHeight } from './store.js';
import { drawClips, drawMap, boxOf } from './draw.js';
import { splitting, muting, cut } from './tools.js';
import { stretchHint, stretchEntry } from './stretch.js';
import { addClipMenuEntry } from './menu.jsx';
import { hover, cursor, onPointerDown, dragSelection } from './gestures.js';
import { isLatents, readLatents } from './assets.js';
import './playback.js';
import '../../net/net.css';
import './clips.css';

const rectOf = (c) => ({ x: timeToX(c.t), y: c.y, w: timeToX(duration(c)), h: heightOf(c) }); // world
/** The rectangle of the clip with this id, or of the primary selected one. */
function locate(what) {
  const c = clipById(what === 'selected' ? selection.value.findLast(clipById) : what);
  return c && rectOf(c);
}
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

const TOOLS = 'S/M + click: split/mute';
function hint() {
  if (splitting.value) return 'Click a clip: split it there';
  if (muting.value) return 'Click a clip: mute or unmute it';
  const chosen = selection.value.map(clipById).filter(Boolean);
  if (!chosen.length) return clips.value.length > 0 && ['Drag a clip: move, its edges: trim', TOOLS, 'Right-click: more', 'Alt+drag: marquee (+Shift: add)'].join(' · ');
  const [c] = chosen;
  const what = chosen.length > 1 ? `${chosen.length} clips` : `${c.length} vectors × ${c.dim} @ ${+c.rate.toFixed(2)} Hz, ${duration(c).toFixed(2)} s`;
  return [what, ...stretchHint(chosen), 'Alt+drag: copy', TOOLS, 'Right-click: more', '⌘/Ctrl+D: duplicate', 'Delete: remove'].join(' · ');
}

const DeletePill = () => {
  const n = selection.value.filter(clipById).length;
  return n > 0 && <button class="net-pill touch-only clips-delete" onClick={deleteSelected}>Delete {n}</button>;
};

/** What the canvas needs for the marquee, for the keys, and to select clips along with other things (app/canvas/items.js). */
const selecting = {
  selection: () => selection.value.filter(clipById),
  select: (ids) => void (selection.value = ids),
  touching: (r) => clips.value.map((c) => [c.id, rectOf(c)]).filter(([, b]) => b.x <= r.x + r.w && b.x + b.w >= r.x && b.y <= r.y + r.h && b.y + b.h >= r.y).map(([id]) => id),
  dragSelection,
  removeSelection: deleteSelected,
  duplicateSelection: (dx) => act('duplicate clips', () => duplicateClips(selection.peek(), dx && xToTime(dx))),
};

const PROMPT = `# Clips (module clips)
Clips of latent vectors on the timeline, shared with everyone in the session.
- modules/clips/store.js: clips (signal, back to front) of { id, t (seconds), y and h (world: top edge and height), rate (vectors per second), dim, length (vectors that show and play), skip (vectors of data hidden before them, 0 when missing, negative when stretched out past the start of the data; length can then exceed the data too), data (Float32Array, vector after vector, also the trimmed-off ones: what plays, unless stretched, is data.subarray(skip * dim, (skip + length) * dim)), muted (true: greyed out and sends nothing), stretch and warp (see below) }; selection (signal of ids); addClip({ t, y, rate, dim, data }), updateClip(id, patch) (new data shows whole), trimClip(clip, 'start' | 'end', dt), splitClip(id, index) (before the index-th vector it shows), removeClips(ids), duplicateClips(ids, dt). Never change data in place: pass a new Float32Array. Without h, a new clip is 10 px high at the current zoom, and zooms with the canvas from then on. For parallel lanes give clips the same h, 1.6 * h apart.
- Stretching is off for a clip until it is turned on in the clip's right-click menu, or by updateClip(id, { stretch: true }). Then handles on its top edge stretch what is between them: warp is [{ at, from }], vector \`from\` of the data is at place \`at\`, both counted like skip and rising, linear in between; beyond the outermost ones the data runs unstretched, its excess pushed off the side (trimClip outwards shows it), or stretches from its end where it would leave a gap. A clip still plays at \`rate\`, each time the vector then underneath. So whatever looks up a clip's vectors by time uses vectorAt(clip, place) for the index, place = skipOf(clip) + (seconds into the clip) * rate.
- Hooks: addClipMenuEntry(id, { label, title, order, checked(clips), run(clips) }) in modules/clips/menu.jsx adds an entry to the right-click menu of clips. The canvas item 'clips' has locate(<clip id> or 'selected'): that clip's world rectangle, for pointing at it.
- While the timeline plays, the clips are emitted as the stream 'clips' (lib/streams.js), meta { clip, offset, y } (see modules/clips/playback.js). A voice is named by the id of the clip it begins with, and goes on without an end through clips that touch: each starting exactly where the one before ends, same y, h, rate and dim, not muted. meta.clip is the id of the clip a vector is from (after a model it is that of the latest vector the model got, so slightly early). Nothing is connected to it: to hear clips, connect('clips', runModel(<decoder id>)) and that model to openOutput() (lib/models.js, lib/audioIO.js). The decoder's input width has to be the clips' dim. To send clips different ways (each to a model of its own, say), choose by clipById(msg.meta?.clip), and pass flushes to all. Also keep clips that go different ways from being joined, or a voice changes model halfway: keepClipsApart(id, (a, b) => boolean) in modules/clips/joins.js, true for two touching clips (b right after a) that must be separate voices; it returns what takes it out again. Nothing is registered there.
- To record vectors from anything (a controller, a mapping) into a clip while the timeline plays: record(run, { read, dim, rate, y }) in modules/clips/record.js; its comment shows how. What to record is up to the session, which registers it with addRecorder of modules/timeline/transport.js (that brings up the Arm pill).
- Make clips from audio with renderOffline(<encoder id>, samples), which gives { data, dim, rate }.`;

const offs = [
  addCanvasItem('clips', { draw: (ctx, v, size) => drawClips(ctx, v, size, { hover: hover.value, cut: cut() }), drawMap, bounds: () => clips.value.map(rectOf), locate, Overlay: PeerSelections, cursor, onPointerDown, onDrop, hint, ...selecting }),
  addPill('clips.delete', { Pill: DeletePill, order: -15 }),
  addClipMenuEntry('stretch', stretchEntry),
  presence.publish('clips.selection', selection),
  registerExtension('clips', { prompt: (scope) => (scope?.startsWith('automerge') ? null : PROMPT) }),
];
export const dispose = () => offs.forEach((off) => off());
