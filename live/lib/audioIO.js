// The ends of the streams (streams.js): live audio inputs as producers, the speakers as a consumer.
import { effect } from '@preact/signals';
import { audioContext, inputs, SAMPLE_RATE } from './audio.js';
import { engineOn } from './engine.js';
import { createTap, createMixer, OUTPUT_DELAY } from './audioBlocks.js';
import { emit, endOf } from './streams.js';

const BLOCK = 1024; // samples per block of a live input

/**
 * Streams the live input `id` (audio.js openInput) under that id while it is open: one voice,
 * `in:<id>`. `meta(start)`: optional, the meta of the block starting at that context frame; returning
 * false drops the block. Returns the function that stops it.
 */
export function streamInput(id, { meta } = {}) {
  let current = null; // { source, tap, last, stopped }
  const close = () => {
    const t = current;
    current = null;
    if (!t) return;
    t.stopped = true;
    t.tap?.destroy();
    if (t.last) emit(id, { kind: 'end', voice: `in:${id}`, start: endOf(t.last), ...(t.last.meta !== undefined && { meta: t.last.meta }) });
  };
  const off = effect(() => {
    const input = inputs.value[id];
    const source = input?.status === 'open' ? input.source : null;
    if (source === (current?.source ?? null)) return;
    close();
    if (!source) return;
    const t = (current = { source, tap: null, last: null, stopped: false });
    createTap(audioContext(), BLOCK, (data, start) => {
      if (t.stopped) return;
      const m = meta?.(start);
      if (m === false) return;
      t.last = { kind: 'audio', data, start, voice: `in:${id}`, ...(m !== undefined && { meta: m }) };
      emit(id, t.last);
    }).then(
      (tap) => {
        if (t.stopped) return tap.destroy();
        t.tap = tap;
        source.connect(tap.node);
      },
      (e) => console.warn(`audio input ${id}:`, e),
    );
  });
  return () => (off(), close());
}

const outputs = new Set(); // open mixers, for outputDelay() and openMixers()

/**
 * The speakers as a consumer: every voice is added into the mix at its own time, two channels as left and right, any
 * other number as their mix on both. Follows the engine: off,
 * it takes messages and plays nothing. { handler, stop(), stats() (audioBlocks.js), ready() }
 */
export function openOutput() {
  let mixer = null, turn = 0;
  const close = () => {
    turn++;
    if (!mixer) return;
    outputs.delete(mixer);
    mixer.destroy();
    mixer = null;
  };
  const off = effect(() => {
    close();
    if (!engineOn.value) return;
    const mine = turn;
    createMixer(audioContext()).then(
      (m) => (mine === turn ? outputs.add((mixer = m)) : m.destroy()),
      (e) => console.warn('audio output:', e),
    );
  });
  return {
    handler(msg) {
      if (msg.kind === 'audio' && msg.channels?.length === 2) mixer?.push(msg.channels[0], msg.start, msg.channels[1]);
      else if (msg.kind === 'audio') mixer?.push(msg.data, msg.start);
      else if (msg.kind === 'flush') mixer?.flush();
    },
    stop: () => (off(), close()),
    stats: () => mixer?.stats() ?? null,
    ready: () => !!mixer,
  };
}

/** The mixers of the open outputs (audioBlocks.js createMixer). */
export const openMixers = () => [...outputs];

/** Seconds between a unit's `start` and when it is heard: the longest delay of the open outputs. */
export const outputDelay = () => Math.max(0, ...[...outputs].map((m) => m.stats()?.delay ?? m.delay ?? OUTPUT_DELAY)) / SAMPLE_RATE;
