// Streams: how audio and latent frames travel between whatever makes them and whatever takes them.
// This is the contract modules share. It says nothing about who is connected to whom: a module (a node
// graph, a stack, a switchboard) decides that, and several can do so on the same bus at once.
//
// A producer emits messages under an id of its own; anything can subscribe to that id. A stream may
// carry several voices at once, each processed on its own (a model keeps a separate state per voice);
// an output sums them.
//
//   { kind: 'audio', data: Float32Array (mono, context rate), channels?: [Float32Array], start, voice, meta? }
//   { kind: 'latent', data: Float32Array (dim), dim, rate, start, voice, missed?, meta? }
//   { kind: 'end', voice, start, meta? }
//   { kind: 'flush', voices: [voice] }
//
//   channels of audio with more than one: each on its own, as long as `data`, which is then their mix (mixOf). So
//            what only knows mono reads `data` and is right
//   start    the audio context frame this unit belongs to
//   voice    which of the stream's parallel voices it belongs to
//   rate     latent frames per second: a frame holds from its start for 1 / rate seconds
//   missed   the inference came too late: the data is zeros standing in for it
//   end      the voice ended at `start`. What is on its way still plays out, and whoever processes the
//            stream passes the end on after its own last frame of the voice. Frames after a voice's end
//            start it again.
//   flush    those voices were cut off (a stop, a seek): drop what is still on its way for them
//   meta     anything a module wants to travel along (a position, say). Nothing here reads it; what
//            processes a voice passes its latest meta on. Since outputs come later than inputs, keep
//            it valid for the whole voice (an offset from `start`, not the time of one frame).
//
// Principle: streams carry only real frames. A frame is data that something produced; absence is never
// encoded as a value. Nothing invents frames to stand for "no input": a zero vector (or any "silence"
// vector) is a point in latent space that a decoder will render, and what is silence differs per model.
// The start and end of a voice are events (its first frame; `end`), not values. What wants to sound on
// after its input ended (an echo ringing out) produces those frames itself, on its own clock, and decides
// when it is done. A frame that arrives late is only late: it never means the stream ended.
import { persist } from '@live/runtime';
import { SAMPLE_RATE } from './audio.js';

const listeners = persist('streams.listeners', () => new Map()).value; // producer id -> Set<fn>

/** Subscribes to what `producerId` emits: fn(message). Returns the function that unsubscribes. */
export function subscribe(producerId, fn) {
  if (!listeners.has(producerId)) listeners.set(producerId, new Set());
  listeners.get(producerId).add(fn);
  return () => {
    const fns = listeners.get(producerId);
    fns?.delete(fn);
    if (!fns?.size) listeners.delete(producerId);
  };
}

/** Sends a message to everyone subscribed to `producerId`. */
export function emit(producerId, msg) {
  for (const fn of [...(listeners.get(producerId) ?? [])]) fn(msg);
}

/** The channels of a piece of audio as one: their mean. */
export function mixOf(channels) {
  if (channels.length === 1) return channels[0];
  const mix = new Float32Array(channels[0].length);
  for (const c of channels) for (let i = 0; i < mix.length; i++) mix[i] += c[i] / channels.length;
  return mix;
}

/** The context frame right after a unit: where the next one of its voice belongs. */
export const endOf = (msg) => msg.start + (msg.kind === 'audio' ? msg.data.length : SAMPLE_RATE / msg.rate);

/**
 * Connects a producer to a consumer: `to` is fn(message) or { handler } (runModel, openOutput). Returns
 * the function that disconnects, which first ends the voices still open, so the consumer lets them play
 * out (it doesn't stop the consumer).
 * `tag`: prefixes voice ids, "tag/voice". Give each connection its own when one consumer takes several
 * producers, so that their voices stay apart even if they have the same ids.
 */
export function connect(from, to, { tag } = {}) {
  const handler = typeof to === 'function' ? to : to.handler;
  const name = (voice) => (tag === undefined ? voice : `${tag}/${voice}`);
  const open = new Map(); // voice (as passed on) -> its last unit
  const off = subscribe(from, (msg) => {
    if (msg.kind === 'flush') {
      const voices = msg.voices.map(name);
      for (const v of voices) open.delete(v);
      return handler({ ...msg, voices });
    }
    const m = tag === undefined ? msg : { ...msg, voice: name(msg.voice) };
    if (m.kind === 'end') open.delete(m.voice);
    else open.set(m.voice, m);
    handler(m);
  });
  return () => {
    off();
    for (const [voice, last] of open) handler({ kind: 'end', voice, start: endOf(last), ...(last.meta !== undefined && { meta: last.meta }) });
    open.clear();
  };
}
