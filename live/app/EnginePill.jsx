// Starts and stops the engine (lib/engine.js): off, the session keeps syncing but nothing computes
// or holds the audio device.
import { useEffect, useRef } from 'preact/hooks';
import { engineOn, engineMissed, toggleEngine } from '../lib/engine.js';
import '../net/net.css';

export function EnginePill() {
  const on = engineOn.value;
  const ref = useRef(null);
  const missed = engineMissed.value;
  const seen = useRef(missed);
  useEffect(() => {
    if (seen.current === missed) return;
    seen.current = missed;
    ref.current.scrollIntoView({ block: 'nearest', inline: 'nearest' }); // the row scrolls sideways on narrow screens
    const lit = { background: 'oklch(0.88 0.17 95)', color: '#1b1b1b' };
    ref.current.animate([lit, { ...lit, offset: 0.6 }, {}], { duration: 1200 });
  }, [missed]);
  return (
    <button
      ref={ref}
      class="net-pill"
      onClick={toggleEngine}
      title={on ? 'Engine running: models, audio and playback. Click to stop.' : 'Engine stopped: the session syncs, but no models, audio or playback. Click to start.'}
    >
      <span class={`net-dot ${on ? 'net-open' : 'net-idle'}`} />
      {on ? 'Engine on' : 'Engine off'}
    </button>
  );
}
