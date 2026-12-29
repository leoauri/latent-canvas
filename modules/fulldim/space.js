// The vectors: making them, going between them, and how they are written in the session. Only numbers: this file
// imports nothing.

const uniform = (dim, lo, hi) => Array.from({ length: dim }, () => Math.fround(lo + Math.random() * (hi - lo)));
const distance = (a, b) => Math.sqrt(a.reduce((sum, v, i) => sum + (v - b[i]) ** 2, 0));

/** Anywhere in the cube from -1 to 1. */
export const randomVector = (dim) => uniform(dim, -1, 1);

/**
 * A vector away from the `known` ones, as the Godot version finds it. Candidates are drawn around their mean, up to their
 * spread (one for all dimensions) in each dimension; the one with the widest gap to its nearest neighbour is taken, where
 * a gap counts a little less the further out it is. Fewer than three vectors, or all in one place, have no spread to go
 * by: then the candidates are anywhere in the cube.
 */
export function unexploredVector(dim, known, candidates = 500) {
  const others = known.filter((v) => v.length === dim), n = others.length;
  if (!n) return randomVector(dim);
  const mean = Array.from({ length: dim }, (_, i) => others.reduce((sum, v) => sum + v[i], 0) / n);
  const variance = n < 3 ? 0 : others.reduce((sum, v) => sum + distance(v, mean) ** 2, 0) / (n - 1) / dim;
  const spread = variance > 1e-6, sigma = Math.sqrt(variance + 1e-6);
  const candidate = () => (spread ? randomVector(dim).map((x, i) => Math.fround(x * sigma + mean[i])) : randomVector(dim));
  const weight = (v) => (spread ? Math.exp(-0.5 * (2 / dim) * (distance(v, mean) / (sigma * Math.sqrt(dim))) ** 2) : 1);
  let best = null, most = -1;
  for (let i = 0; i < candidates; i++) {
    const v = candidate(), score = weight(v) * Math.min(...others.map((o) => distance(v, o)));
    if (score > most) (best = v), (most = score);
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
