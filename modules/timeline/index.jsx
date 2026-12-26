// The playhead on the canvas, its keys and its pills.
import { useEffect, useRef } from 'preact/hooks';
import { addCanvasItem } from '../../app/canvas/items.js';
import { view, panBy, toScreen } from '../../app/canvas/view.js';
import { addPill } from '../../ui/pills.jsx';
import { addBusyReason } from '../../lib/busy.js';
import { registerExtension } from '../../chat/extensions.js';
import { cue, time, playing, follow, seek, toggle } from './transport.js';
import { timeToX, xToTime } from './axis.js';
import { isTyping } from './typing.js';
import '../../net/net.css';
import './timeline.css';

const FOLLOW_MARGIN = 24; // px
const TAP_PX = 8; // a finger moving less than this places the playhead, more pans

function Line({ t, dim }) {
  return <div class={`timeline-playhead${dim ? ' timeline-cue' : ''}`} style={{ transform: `translateX(${toScreen(timeToX(t), 0)[0]}px)` }} />;
}

function Overlay() {
  const ref = useRef(null);
  useEffect(() => {
    if (!playing.value || !follow.value) return;
    const x = timeToX(time.value), v = view.peek();
    const sx = (x - v.x) * v.zoom;
    if (sx < 0 || sx > ref.current.clientWidth - FOLLOW_MARGIN) view.value = { ...v, x: x - FOLLOW_MARGIN / v.zoom };
  });
  return (
    <div ref={ref} class="timeline-layer">
      {playing.value && <Line t={cue.value} dim />}
      <Line t={time.value} />
    </div>
  );
}

function onPointerDown(p, e) {
  if (e.pointerType === 'touch') {
    let { clientX, clientY } = e, tap = true;
    return {
      move(q, ev) {
        if (tap && Math.hypot(q.sx - p.sx, q.sy - p.sy) < TAP_PX) return;
        tap = false;
        panBy(clientX - ev.clientX, clientY - ev.clientY);
        ({ clientX, clientY } = ev);
      },
      up: () => tap && seek(xToTime(p.x)),
    };
  }
  if (e.button !== 0) return;
  seek(xToTime(p.x));
  return { move: (q) => seek(xToTime(q.x)) };
}

function drawMap(ctx, { X, W, H }) {
  ctx.fillStyle = '#ff5a36';
  ctx.fillRect(Math.min(W - 1, Math.max(0, X(timeToX(time.value)) - 0.5)), 0, 1, H);
}

const PlayPill = () => (
  <button class="net-pill touch-only timeline-play" onClick={toggle}>
    {playing.value ? '■ Stop' : '▶ Play'}
  </button>
);
const FollowPill = () => (
  <button
    class={`net-pill timeline-follow${follow.value ? ' net-pill-on' : ''}`}
    onClick={() => (follow.value = !follow.peek())}
    title={follow.value ? 'The view jumps to the playhead when it leaves the view. Click to stop following.' : 'The view stays put during playback. Click to follow the playhead.'}
  >
    <span class={`net-dot ${follow.value ? 'net-open' : 'net-idle'}`} />
    {follow.value ? 'Follow on' : 'Follow off'}
  </button>
);

// A focused button or checkbox activates on Space's keyup: swallowed once the press was ours.
const swallowSpaceUp = (e) => {
  if (e.code !== 'Space') return;
  e.preventDefault();
  window.removeEventListener('keyup', swallowSpaceUp, true);
};
function onKey(e) {
  if (e.code !== 'Space' || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
  e.preventDefault(); // also for repeats, so a held Space doesn't scroll or press buttons
  if (e.repeat) return;
  window.addEventListener('keyup', swallowSpaceUp, true);
  toggle();
}
window.addEventListener('keydown', onKey);

const PROMPT = `# Timeline (module timeline)
The canvas's x axis is time: modules/timeline/axis.js has timeToX(seconds) and xToTime(world x), 100 world units per second. y means nothing.
- modules/timeline/transport.js: cue, time, playing, follow (signals), play(), stop(), toggle(), seek(seconds). All of it is this page's own, not shared. \`time\` is what is heard now, for drawing; it changes every frame, so read it only where that is wanted.
- To make something play along the timeline, start it from \`run\` and take times from position() and frameAt(t), as the comment at the top of transport.js shows. Don't keep a clock of your own.
- play() needs the engine on, and the browser holds the audio clock still until the user has clicked or pressed a key on the page.`;

const offs = [
  // At the back: it takes the presses nothing else wants.
  addCanvasItem('timeline', { order: -100, Overlay, onPointerDown, drawMap, hint: () => 'Click: place playhead · Space: play' }),
  addPill('timeline.play', { Pill: PlayPill, order: -20 }),
  addPill('timeline.follow', { Pill: FollowPill, order: -10 }),
  addBusyReason('timeline', () => playing.peek() && 'playing'),
  registerExtension('timeline', { prompt: (scope) => (scope?.startsWith('automerge') ? null : PROMPT) }),
];
export function dispose() {
  offs.forEach((off) => off());
  window.removeEventListener('keydown', onKey);
  window.removeEventListener('keyup', swallowSpaceUp, true);
}
