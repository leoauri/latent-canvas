#!/usr/bin/env node
// Playhead drag-seek near the right edge during playback with follow on: the follow effect must
// not page the view under the held pointer, which would re-map the (stationary) pointer's screen x
// to a later time and seek → page → seek the cue forward (up to a screen-width-of-time per px).
//
// Reproduces the bug from commit 585f995 ("move playhead as I drag"): drag-seek + follow paging
// formed a feedback loop. The fix suspends the follow effect while a drag from this host is active.
//
//   npm run build && node test/playhead.mjs
//
// Uses its own rig (port 5399). Takes under 30 s.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const run = promisify(execFile);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'playhead-e2e-'));
const env = { ...process.env, E2E_PORT: '5399' };
const rig = (...a) => run(process.execPath, [path.join(ROOT, 'scripts/e2e.mjs'), ...a], { env, cwd: ROOT }).then((r) => r.stdout.trim());
const t0 = Date.now();
const step = (s) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(3)}s] ${s}`);

// Reset to a clean state: stopped, follow on, view at t0=0 pps=100, cue/time at 0, no clock anchor
// (a stale anchor from a prior seek makes heardTime return a position far from time.value).
const RESET = `() => {
  const P = __redaw.runtime.loader.get('app/timeline/Playhead.jsx');
  const V = __redaw.runtime.loader.get('app/timeline/view.js');
  P.playing.value = false;
  globalThis.__redaw_persist.get('playhead.clock').value.anchor = null;
  P.follow.value = true;
  V.view.value = { t0: 0, y0: 0, pps: 100, ys: 1 };
  P.cue.value = 0; P.time.value = 0;
  return true;
}`;

// Drag the playhead `px` right from `startX` (timeline-local px), 1px per move with a rAF+timeout
// between each so Preact's follow effect flushes. Returns the cue samples.
const DRAG = `
async (startX, px) => {
  const P = __redaw.runtime.loader.get('app/timeline/Playhead.jsx');
  const el = document.querySelector('.timeline');
  const r = el.getBoundingClientRect();
  const fire = (target, type, x) => target.dispatchEvent(new PointerEvent(type, {
    bubbles: true, clientX: Math.round(r.left + x), clientY: Math.round(r.top + r.height / 2),
    button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse',
  }));
  const flush = () => new Promise((res) => requestAnimationFrame(() => setTimeout(res, 20)));
  fire(el, 'pointerdown', startX);
  await flush();
  const cues = [P.cue.value];
  for (let i = 1; i <= px; i++) { fire(window, 'pointermove', startX + i); await flush(); cues.push(P.cue.value); }
  fire(window, 'pointerup', startX + px);
  await flush();
  return cues;
}
`;

let failed = false;
try {
  await rig('down').catch(() => {});
  step(JSON.parse(await rig('up')).url);

  await rig('A', 'goto');
  await rig('A', 'wait', `() => !!document.querySelector('.timeline')`, '15000');
  step('timeline rendered');

  const width = JSON.parse(await rig('A', 'eval', `() => document.querySelector('.timeline').clientWidth`));

  // --- Case 1: the bug — drag near the right edge while playing with follow on. ---
  await rig('A', 'eval', RESET);
  // Set playing = true and start the drag in the SAME eval, so the follow effect (deferred to a
  // microtask) can't page the view between setting playing and the pointerdown setting the drag flag.
  const bugCues = JSON.parse(await rig('A', 'eval', `async () => {
    __redaw.runtime.loader.get('app/timeline/Playhead.jsx').playing.value = true;
  return (${DRAG})(${width - 10}, 10);
  }`));
  const bugAdvance = bugCues[bugCues.length - 1] - bugCues[0];
  step(`case 1 (right edge, playing, follow): ${bugAdvance.toFixed(2)}s over 10px (${(bugAdvance / 10).toFixed(2)}s/px)`);
  // Fix: ~0.1s (0.01 s/px). Bug: ~125s (12.5 s/px). Threshold well above the fix, well below the bug.
  if (bugAdvance > 2) throw new Error(`case 1: cue rocketed ${bugAdvance.toFixed(1)}s (expected < 2s); cues ${bugCues.map((c) => c.toFixed(1)).join(',')}`);
  if (bugAdvance < 0.05) throw new Error(`case 1: cue barely moved ${bugAdvance.toFixed(3)}s (expected ~0.1s); cues ${bugCues.map((c) => c.toFixed(3)).join(',')}`);

  // --- Case 2: middle-of-timeline drag while playing with follow on — always worked, must not regress. ---
  await rig('A', 'eval', RESET);
  const midCues = JSON.parse(await rig('A', 'eval', `async () => {
    __redaw.runtime.loader.get('app/timeline/Playhead.jsx').playing.value = true;
  return (${DRAG})(${width / 2}, 10);
  }`));
  const midAdvance = midCues[midCues.length - 1] - midCues[0];
  step(`case 2 (middle, playing, follow): ${midAdvance.toFixed(3)}s over 10px`);
  if (Math.abs(midAdvance - 0.1) > 0.05) throw new Error(`case 2: expected ~0.1s, got ${midAdvance.toFixed(3)}s; cues ${midCues.map((c) => c.toFixed(3)).join(',')}`);

  // --- Case 3: right-edge drag while stopped — no follow, must be exactly 0.1s over 10px. ---
  await rig('A', 'eval', RESET);
  const stoppedCues = JSON.parse(await rig('A', 'eval', `(${DRAG})(${width - 10}, 10)`));
  const stoppedAdvance = stoppedCues[stoppedCues.length - 1] - stoppedCues[0];
  step(`case 3 (right edge, stopped): ${stoppedAdvance.toFixed(3)}s over 10px`);
  if (Math.abs(stoppedAdvance - 0.1) > 0.05) throw new Error(`case 3: expected ~0.1s, got ${stoppedAdvance.toFixed(3)}s; cues ${stoppedCues.map((c) => c.toFixed(3)).join(',')}`);

  // --- Case 4: right-edge drag while playing with follow off — must be exactly 0.1s over 10px. ---
  await rig('A', 'eval', `() => { const r = (${RESET})(); __redaw.runtime.loader.get('app/timeline/Playhead.jsx').follow.value = false; return r; }`);
  const noFollowCues = JSON.parse(await rig('A', 'eval', `async () => {
    __redaw.runtime.loader.get('app/timeline/Playhead.jsx').playing.value = true;
  return (${DRAG})(${width - 10}, 10);
  }`));
  const noFollowAdvance = noFollowCues[noFollowCues.length - 1] - noFollowCues[0];
  step(`case 4 (right edge, playing, follow off): ${noFollowAdvance.toFixed(3)}s over 10px`);
  if (Math.abs(noFollowAdvance - 0.1) > 0.05) throw new Error(`case 4: expected ~0.1s, got ${noFollowAdvance.toFixed(3)}s; cues ${noFollowCues.map((c) => c.toFixed(3)).join(',')}`);

  // --- Case 5: during the drag the view must not page; after release, follow resumes and pages. ---
  await rig('A', 'eval', RESET);
  const afterDrag = JSON.parse(await rig('A', 'eval', `async () => {
    const P = __redaw.runtime.loader.get('app/timeline/Playhead.jsx');
    const V = __redaw.runtime.loader.get('app/timeline/view.js');
    const el = document.querySelector('.timeline');
    const r = el.getBoundingClientRect();
    const width = r.width;
    const fire = (target, type, x) => target.dispatchEvent(new PointerEvent(type, {
      bubbles: true, clientX: Math.round(r.left + x), clientY: Math.round(r.top + r.height / 2),
      button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse',
    }));
    const flush = () => new Promise((res) => requestAnimationFrame(() => setTimeout(res, 20)));
    P.playing.value = true;            // enables the follow effect
    fire(el, 'pointerdown', width - 10); // sets the drag flag before the first seek
    await flush();
    fire(window, 'pointermove', width - 5);
    await flush();
    const cueBeforeRelease = P.cue.value;
    const viewT0BeforeRelease = V.view.value.t0;
    fire(window, 'pointerup', width - 5); // clears the drag flag; follow resumes
    // In real playback the tick loop triggers renders; here we nudge time.value to flush the effect.
    P.time.value = P.cue.peek() + 0.0001;
    await flush(); await flush();
    return { cueBeforeRelease, viewT0BeforeRelease, viewT0After: V.view.value.t0, cueAfter: P.cue.value };
  }`));
  step(`case 5 (follow resumes after drag): view.t0 ${afterDrag.viewT0BeforeRelease.toFixed(2)} → ${afterDrag.viewT0After.toFixed(2)}, cue ${afterDrag.cueBeforeRelease.toFixed(2)} → ${afterDrag.cueAfter.toFixed(2)}`);
  // During the drag the view must not have paged (t0 unchanged); after release, follow pages.
  if (afterDrag.viewT0BeforeRelease !== 0) throw new Error(`case 5: view paged during drag (t0=${afterDrag.viewT0BeforeRelease})`);
  if (afterDrag.viewT0After <= 0) throw new Error(`case 5: follow did not resume after drag (t0=${afterDrag.viewT0After})`);

  const errors = (await rig('A', 'console')).split('\n').filter((l) => /\[(pageerror|error)\]/.test(l));
  if (errors.length) throw new Error(`console errors: ${errors.join('; ')}`);

  step('PASS');
} catch (e) {
  failed = true;
  console.error(`FAIL: ${e.message}`);
} finally {
  await rig('down').catch(() => {});
  if (!failed) fs.rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
