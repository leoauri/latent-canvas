// The vectors: making them, going between them, and how they are written in the session. Only numbers: this file
// imports nothing.

const uniform = (dim, lo, hi) => Array.from({ length: dim }, () => Math.fround(lo + Math.random() * (hi - lo)));
const distance = (a, b) => Math.sqrt(a.reduce((sum, v, i) => sum + (v - b[i]) ** 2, 0));

/** Anywhere in the cube from -1 to 1. */
export const randomVector = (dim) => uniform(dim, -1, 1);

/** Of many random vectors, the one whose nearest neighbour among `known` is furthest away. */
export function unexploredVector(dim, known, candidates = 500) {
  const others = known.filter((v) => v.length === dim);
  let best = randomVector(dim), gap = -1;
  if (!others.length) return best;
  for (let i = 0; i < candidates; i++) {
    const v = randomVector(dim), nearest = Math.min(...others.map((o) => distance(v, o)));
    if (nearest > gap) (best = v), (gap = nearest);
  }
  return best;
}

/** From a (t = 0) to b (t = 1), and beyond them on both sides. */
export const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

const MAX_FREQUENCY = 25;
/** A spiral is a frequency and a phase per dimension. Random ones share no common period, so it never repeats. */
export const randomSpiral = (dim) => ({ freqs: uniform(dim, 0, MAX_FREQUENCY), phases: uniform(dim, 0, 2 * Math.PI) });

/**
 * Where a spiral is at t, seen from its centre: every dimension swings on its own, and the result is put at a distance
 * that grows with t. At t = 1 that is what two random vectors are apart, sqrt(2 dim / 3). The phases make each spiral
 * leave the centre in a direction of its own.
 */
export function spiralOffset({ freqs, phases }, t) {
  const swing = freqs.map((f, i) => Math.cos(f * t + phases[i]));
  const length = Math.hypot(...swing) || 1, radius = t * Math.sqrt((2 * freqs.length) / 3);
  return swing.map((v) => (v * radius) / length);
}

// In the session's document a vector is one string (base64 of its float32s), not an entry per dimension.
export const pack = (v) => btoa(String.fromCharCode(...new Uint8Array(Float32Array.from(v).buffer)));

const unpacked = new Map();
/** The vector of a string, or null if it isn't one. The same array every time: don't change it. */
export function unpack(s) {
  if (typeof s !== 'string' || !s) return null;
  if (unpacked.has(s)) return unpacked.get(s);
  let v = null;
  try {
    const bytes = Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    v = Array.from(new Float32Array(bytes.buffer));
    if (!v.length || !v.every(Number.isFinite)) v = null;
  } catch {} // not base64, or not whole floats
  if (unpacked.size > 1000) unpacked.clear();
  unpacked.set(s, v);
  return v;
}
