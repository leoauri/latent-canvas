// The agent's audio_health tool: where dropouts come from. It reads the counters that every stage of the sound keeps anyway
// (the browser's output, the mixers, the models, the threads they run on) before and after a few seconds, so that old
// glitches don't count, and watches the main thread meanwhile. It only looks: it starts and changes no sound.
import { loader } from '@live/runtime';
import { registerExtension } from './extensions.js';
import { currentContext } from '../lib/audio.js';
import { engineOn } from '../lib/engine.js';
import { openMixers } from '../lib/audioIO.js';
import { runtimes } from '../lib/models.js';
import { INFERENCE_THREADS } from '../lib/anira.js';

const TICK_MS = 10, STALL_MS = 50; // how often the main thread is looked at, and the delay that counts as a stall
const FULL = 0.9; // of the time there is: from here on, inference can't be relied on to keep up

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ms = (x) => `${x < 10 ? Math.round(x * 10) / 10 : Math.round(x)} ms`;
const percent = (x) => `${Math.round(100 * x)}%`;

function read(ctx, resetLongest) {
  const p = ctx.playbackStats; // cumulative; the browser renews it about once a second
  return {
    at: performance.now(),
    clock: ctx.currentTime * 1000,
    under: p && { ms: p.underrunDuration * 1000, events: p.underrunEvents },
    mixers: new Map(openMixers().map((m) => [m, m.stats()])),
    models: new Map(Object.values(runtimes.peek()).filter((r) => r.model).map((r) => [r.model, r.model.stats({ resetLongest })])),
  };
}

/** Waits, and measures how much later than asked the main thread gets to it. `culprit`: the code that held it longest, where the browser says. */
async function watchMainThread(forMs, signal) {
  const stalls = [];
  let culprit = null;
  const look = (entries) => {
    for (const s of entries.flatMap((e) => e.scripts)) if (!(culprit?.duration >= s.duration)) culprit = s;
  };
  const named = PerformanceObserver.supportedEntryTypes.includes('long-animation-frame');
  const observer = named ? new PerformanceObserver((list) => look(list.getEntries())) : null;
  observer?.observe({ type: 'long-animation-frame' });
  const end = performance.now() + forMs;
  for (let last = performance.now(); last < end && !signal?.aborted; ) {
    await sleep(TICK_MS);
    const now = performance.now();
    if (now - last - TICK_MS > STALL_MS) stalls.push(now - last - TICK_MS);
    last = now;
  }
  await sleep(2 * TICK_MS); // after a stall at the very end, the other threads' figures arrive only now
  if (observer) look(observer.takeRecords()), observer.disconnect();
  return { stalls, longest: Math.max(0, ...stalls), culprit };
}

async function measure(seconds, signal) {
  if (!engineOn.peek()) return 'Nothing is playing: the engine is off.';
  const ctx = currentContext();
  if (ctx?.state !== 'running') return `Nothing is playing: the audio context is ${ctx ? ctx.state : 'not made yet'}. Call this again while the problem can be heard.`;
  const a = read(ctx, true);
  const { stalls, longest, culprit } = await watchMainThread(seconds * 1000, signal);
  if (signal?.aborted) throw new Error('Cancelled by the user.');
  const b = read(ctx);
  const wall = b.at - a.at;
  const lines = [], causes = [];

  // The browser's output. Chromium's clock catches up after a single underrun, which its counter has; Firefox's doesn't.
  const lost = wall - (b.clock - a.clock), under = b.under && { ms: b.under.ms - a.under.ms, events: b.under.events - a.under.events };
  lines.push(
    `browser output: ${under ? (under.events ? `UNDERRUNS, ${ms(under.ms)} of sound missing (${under.events} callbacks)` : 'no underruns') + ' (the browser counts them once a second)' : `this browser has no underrun counter (gaps of under ${STALL_MS} ms go unnoticed)`}; ` +
      `the audio clock ${lost > STALL_MS ? `FELL BEHIND by ${ms(lost)}` : 'kept up'}; latency ${ms(1000 * (ctx.outputLatency || ctx.baseLatency))}`,
  );
  if (under?.events || lost > STALL_MS) causes.push('The audio thread itself did not keep up: a heavy AudioWorklet or too many audio nodes, or the machine is overloaded. Model inference and the main thread run elsewhere and cannot cause this directly.');

  // The mixers
  let late = 0, blocks = 0, slack = Infinity; // slack: the shortest delay that wasn't enough, in ms
  for (const [m, s] of b.mixers) {
    const was = a.mixers.get(m) ?? { late: 0, early: 0, blocks: 0 }, d = { late: s.late - was.late, early: s.early - was.early, blocks: s.blocks - was.blocks };
    (late += d.late), (blocks += d.blocks);
    if (d.late) slack = Math.min(slack, (1000 * (was.delay ?? m.delay)) / ctx.sampleRate);
    if (d.early) causes.push(`${d.early} blocks reached the mixer too far ahead of their time and were cut off: whatever makes them runs ahead of the clock.`);
    const delay = (x) => ms((1000 * (x ?? m.delay)) / ctx.sampleRate);
    lines.push(`mixer: ${d.blocks} blocks, ${d.late} late${d.late ? ' (a gap each)' : ''}, ${d.early} too early; its delay ${delay(was.delay) === delay(s.delay) ? '' : `went from ${delay(was.delay)} to `}${delay(s.delay)}`);
  }
  if (!b.mixers.size) lines.push('mixer: none open');

  // The models
  let busyMs = 0, missed = 0, played = blocks > 0;
  const quick = [], slow = [];
  for (const [id, { ref, model }] of Object.entries(runtimes.peek())) {
    const s = b.models.get(model), was = a.models.get(model) ?? { units: 0, missed: 0, errors: 0, voices: 0, inference: { runs: 0, busyUs: 0 } };
    if (!s) continue;
    const t = s.inference, d = { units: s.units - was.units, missed: s.missed - was.missed, errors: s.errors - was.errors };
    const runs = t && (t.runs - was.inference.runs) | 0, runMs = runs ? ((t.busyUs - was.inference.busyUs) | 0) / 1000 / runs : 0;
    const voices = Math.max(s.voices, was.voices);
    if (!voices && !d.units && !runs) continue;
    busyMs += runs ? runs * runMs : 0;
    missed += d.missed;
    played ||= voices > 0;
    // How long a unit lasts; a model without a rate of its own goes at that of its input
    const unitMs = model.rate ? 1000 / model.rate : d.units && voices ? (wall * voices) / d.units : null;
    const name = `model ${id} (${ref.name})`, parallel = model.plan?.parallel || 1, load = unitMs && runMs / unitMs / parallel;
    lines.push(
      `${name}: ${voices} voice${voices === 1 ? '' : 's'}, ${d.units} units out, ${d.missed} MISSED${d.errors ? `, ${d.errors} ERRORS (${s.lastError})` : ''}; `.replace(' 0 MISSED', ' 0 missed') +
        (runs ? `${runs} inferences of ${ms(runMs)} on average, ${ms(t.longestUs / 1000)} at most${unitMs ? `, for units that last ${ms(unitMs)} (load ${percent(load)}${parallel > 1 ? `, with ${parallel} at once` : ''})` : ''}` : d.units ? 'inference times not available (reload the page to get them)' : 'no inference'),
    );
    if (d.errors) causes.push(`${name} fails: ${s.lastError}.`);
    if (d.missed && load >= FULL) slow.push(`${name} is too slow for real time here: its inferences need ${percent(load)} of the time there is.`);
    else if (d.missed) quick.push(name);
  }
  causes.push(...slow);
  const threads = busyMs / (wall * INFERENCE_THREADS);
  if (busyMs) lines.push(`inference threads: ${percent(threads)} busy (${INFERENCE_THREADS}, one inference at a time each)`);

  // The main thread, which carries every block between the stages
  const where = culprit && (culprit.sourceURL ? `${loader.mapUrls(culprit.sourceURL)}${culprit.sourceFunctionName ? ` ${culprit.sourceFunctionName}()` : ''}` : culprit.invoker);
  lines.push(
    `main thread: ${stalls.length ? `${stalls.length} STALL${stalls.length > 1 ? 'S' : ''} of over ${STALL_MS} ms, the longest ${ms(longest)}${where ? `; longest script: ${where}, ${ms(culprit.duration)}` : ''}` : `no stall of over ${STALL_MS} ms`}` +
      `${document.hidden ? '; the page is in the background, where browsers slow its timers down' : ''}`,
  );
  if (quick.length && threads >= FULL) causes.push(`The inference threads are full: too many voices, models or offline renders at once (missed: ${quick.join(', ')}).`);
  else if (!slow.length && stalls.length && (missed || (late && longest > slack / 2))) causes.push(`The main thread was held up and passed blocks on too late (${[late && `${late} late at the mixer`, missed && `${missed} missed by models`].filter(Boolean).join(', ')}).`);
  else if (quick.length) causes.push(`Not clear why ${quick.join(', ')} missed units: inferences are fast enough on average and the main thread was free. Compare the longest inference with how long a unit lasts.`);
  else if (late && !slow.length) causes.push('Not clear why blocks came late at the mixer: no stall was long enough to explain it. Its delay adapts when a stream starts; if this goes on, look at what makes the blocks.');

  if (!played) causes.unshift('Nothing was playing: no block reached a mixer and no model had a voice, so this says nothing about dropouts. Call it again while the problem can be heard.');
  else if (!causes.length) causes.push(`No problem at any stage in this time${stalls.length ? ' (the stalls made nothing late)' : ''}. If a dropout was heard in it, it is in the material, in what a model makes, or after the browser (driver, Bluetooth). If none was, measure for longer.`);
  return [`Measured for ${(wall / 1000).toFixed(1)} s:`, ...lines.map((l) => `- ${l}`), ...causes.map((c) => `=> ${c}`)].join('\n');
}

let last = Promise.resolve(); // one at a time: a second one would reset the longest inference of the first

const unregister = registerExtension('audioHealth', {
  prompt: (scope) => (scope?.startsWith('automerge') ? null : '# Sound problems\nIf sound drops out, crackles or stutters, call audio_health first, while it plays: it says at which stage it goes wrong.'),
  tools: [
    {
      def: {
        type: 'function',
        function: {
          name: 'audio_health',
          description:
            'Where audio dropouts come from: measures every stage of the sound for a few seconds while it plays (underruns of the browser\'s output, late blocks at the mixer, each model\'s missed units and inference time against real time, the inference threads, stalls of the main thread) and says what the figures point at. Only what happens while it measures counts. It starts and changes nothing. Not measurable in browsers: how long each AudioWorklet or node takes, and CPU load (inference times are wall-clock).',
          parameters: { type: 'object', properties: { seconds: { type: 'number', description: 'How long to measure, 1 to 30. Default 4; longer for rare dropouts.' } }, additionalProperties: false },
        },
      },
      run: ({ seconds = 4 }, { session } = {}) => {
        const mine = last.then(() => measure(Math.min(30, Math.max(1, Number(seconds) || 4)), session?.controller.value?.signal));
        last = mine.catch(() => {});
        return mine;
      },
    },
  ],
});

export function dispose() {
  unregister();
}
