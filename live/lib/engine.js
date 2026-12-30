// The engine: everything that computes or makes sound (the shared AudioContext, audio inputs and
// outputs, models, playback). Off, the page still syncs its session and files with peers, but runs
// no model and holds no audio device. Per machine, kept across reloads; never shared.
// `?engine=off` in the URL starts it off (the always-on peer, scripts/peer.mjs).
import { persist } from '@live/runtime';
import * as db from './db.js';

const forcedOff = new URLSearchParams(location.search).get('engine') === 'off';

/** Whether the engine runs. */
export const engineOn = persist('engine.on', !forcedOff);
if (forcedOff) engineOn.value = false;

const unbind = db.sync(engineOn, 'engine.on', { hydrate: (v) => !forcedOff && v !== false });

/** Counts up when something was asked for that needs the engine while it is off: its pill lights up (app/EnginePill.jsx). */
export const engineMissed = persist('engine.missed', 0);
/** Call it instead of doing nothing silently. It doesn't start the engine: it may be off on purpose. */
export const missEngine = () => void (engineOn.peek() || (engineMissed.value = engineMissed.peek() + 1));

export const toggleEngine = () => void (engineOn.value = !engineOn.peek());

export function dispose() {
  unbind();
}
