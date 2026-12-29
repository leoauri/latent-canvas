// The vectors of the fulldim module: modules/fulldim/space.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomVector, unexploredVector, randomSpiral, spiralOffset, mix, pack, unpack } from '../modules/fulldim/space.js';

const size = (v) => Math.hypot(...v);
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
const gap = (v, others) => Math.min(...others.map((o) => size(v.map((x, i) => x - o[i]))));

test('a packed vector comes back exactly', () => {
  const v = randomVector(128);
  assert.deepEqual(unpack(pack(v)), v);
  for (const bad of [undefined, '', '%%', 'AAA=', pack([NaN])]) assert.equal(unpack(bad), null);
});

test('mix goes through both ends and beyond', () => {
  assert.deepEqual(mix([0, 1], [2, 1], 0), [0, 1]);
  assert.deepEqual(mix([0, 1], [2, 1], 1), [2, 1]);
  assert.deepEqual(mix([0, 1], [2, 1], -1), [-2, 1]);
});

test('unexplored stays within the spread of the others, and keeps away from them', () => {
  const dim = 8, center = Array(dim).fill(5), known = Array.from({ length: 20 }, () => randomVector(dim).map((x) => 5 + 0.1 * x));
  const mean = center.map((_, i) => known.reduce((s, v) => s + v[i], 0) / known.length);
  const sigma = Math.sqrt(known.reduce((s, v) => s + size(v.map((x, i) => x - mean[i])) ** 2, 0) / 19 / dim + 1e-6);
  const average = (make) => Array.from({ length: 30 }, () => gap(make(), known)).reduce((a, b) => a + b) / 30;
  for (let i = 0; i < 20; i++) assert.ok(unexploredVector(dim, known).every((x, i) => Math.abs(x - mean[i]) <= sigma + 1e-6));
  assert.ok(average(() => unexploredVector(dim, known)) > average(() => randomVector(dim).map((x, i) => x * sigma + mean[i])) * 1.1);
});

test('without a spread to go by, unexplored is the farthest in the cube', () => {
  const inCube = (v) => v.length === 8 && v.every((x) => Math.abs(x) <= 1);
  assert.ok(inCube(unexploredVector(8, [])));
  assert.ok(inCube(unexploredVector(8, [[1, 2], [3, 4], [5, 6]]))); // others of another width don't count
  for (const known of [[Array(8).fill(0.9)], [Array(8).fill(0.9), Array(8).fill(0.8)], Array(5).fill(Array(8).fill(0.9))]) {
    const v = unexploredVector(8, known);
    assert.ok(inCube(v) && gap(v, known) > 2, `${gap(v, known)}`);
  }
});

test('a spiral starts at its centre, winds out evenly, and each in its own direction', () => {
  const dim = 128, s = randomSpiral(dim);
  assert.equal(size(spiralOffset(s, 0)), 0);
  assert.ok(Math.abs(size(spiralOffset(s, 1)) - Math.sqrt((2 * dim) / 3)) < 1e-6);
  const a = spiralOffset(s, 0.001), b = spiralOffset(randomSpiral(dim), 0.001);
  assert.ok(Math.abs(dot(a, b) / (size(a) * size(b))) < 0.5);
});
