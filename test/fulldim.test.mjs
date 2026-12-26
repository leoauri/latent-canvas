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

test('unexplored is further from the others than random, and stays as spread out', () => {
  const known = [];
  for (let i = 0; i < 60; i++) known.push(unexploredVector(8, known, 200));
  const rms = (vs) => Math.sqrt(vs.flat().reduce((s, x) => s + x * x, 0) / vs.flat().length);
  assert.ok(rms(known.slice(-20)) > 0.5, `spread ${rms(known.slice(-20))}`); // random ones have 0.58
  const mean = (make) => Array.from({ length: 30 }, () => gap(make(), known)).reduce((a, b) => a + b) / 30;
  assert.ok(mean(() => unexploredVector(8, known)) > mean(() => randomVector(8)) * 1.1);
  assert.equal(unexploredVector(8, [[1, 2]]).length, 8); // others of another width don't count
});

test('a spiral starts at its centre, winds out evenly, and each in its own direction', () => {
  const dim = 128, s = randomSpiral(dim);
  assert.equal(size(spiralOffset(s, 0)), 0);
  assert.ok(Math.abs(size(spiralOffset(s, 1)) - Math.sqrt((2 * dim) / 3)) < 1e-6);
  const a = spiralOffset(s, 0.001), b = spiralOffset(randomSpiral(dim), 0.001);
  assert.ok(Math.abs(dot(a, b) / (size(a) * size(b))) < 0.5);
});
