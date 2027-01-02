// The streaming resampler: flush emits the tail a streaming push withholds.
//   npm test -- --fast
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createResampler } from '../live/lib/resample.js';

const CTX = 48000;

const ideal = (L, inRate, outRate) => Math.ceil((L * outRate) / inRate);

/** Total output after pushing `data` in one call and flushing. */
function runFlush(inRate, outRate, data) {
  const rs = createResampler(inRate, outRate);
  return Float32Array.from([...rs.push(data), ...rs.flush()]);
}

/** Total output after pushing `data` in chunks of `chunk` and flushing. */
function runChunked(inRate, outRate, data, chunk) {
  const rs = createResampler(inRate, outRate);
  const out = [];
  for (let i = 0; i < data.length; i += chunk) {
    const x = rs.push(data.subarray(i, Math.min(i + chunk, data.length)));
    for (let j = 0; j < x.length; j++) out.push(x[j]);
  }
  const tail = rs.flush();
  for (let j = 0; j < tail.length; j++) out.push(tail[j]);
  return Float32Array.from(out);
}

test('flush produces the ideal output length for various rates and lengths', () => {
  const cases = [
    [48000, 16000, 48000], [48000, 16000, 144000], [48000, 16000, 168000],
    [16000, 48000, 1600], [16000, 48000, 48000], [44100, 48000, 44100],
    [48000, 44100, 48000], [22050, 48000, 22050], [48000, 24000, 48000],
  ];
  for (const [inRate, outRate, L] of cases) {
    const data = new Float32Array(L).fill(0.5);
    const out = runFlush(inRate, outRate, data);
    const expected = ideal(L, inRate, outRate);
    assert.equal(out.length, expected, `${inRate}->${outRate}, L=${L}: expected ${expected}, got ${out.length}`);
  }
});

test('without flush, output is shorter than ideal (tail withheld)', () => {
  for (const [inRate, outRate, L] of [[48000, 16000, 144000], [16000, 48000, 48000]]) {
    const data = new Float32Array(L).fill(0.5);
    const rs = createResampler(inRate, outRate);
    const noFlush = rs.push(data).length;
    const withFlush = runFlush(inRate, outRate, data).length;
    assert.ok(noFlush < withFlush, `${inRate}->${outRate}, L=${L}: no-flush (${noFlush}) should be < flush (${withFlush})`);
  }
});

test('chunked input matches single push (with flush)', () => {
  for (const [inRate, outRate, L, chunk] of [[48000, 16000, 144000, 1280], [16000, 48000, 48000, 1600]]) {
    const data = new Float32Array(L).fill(1);
    const single = runFlush(inRate, outRate, data);
    const chunked = runChunked(inRate, outRate, data, chunk);
    assert.equal(chunked.length, single.length);
    let maxDiff = 0;
    for (let i = 0; i < single.length; i++) maxDiff = Math.max(maxDiff, Math.abs(single[i] - chunked[i]));
    assert.ok(maxDiff < 1e-6, `max sample diff ${maxDiff} should be ~0`);
  }
});

test('audioIn simulation: 3.0 s through 16 kHz encoder yields 30 units (was 29)', () => {
  const input = { samples: 1600 };
  const ratio = CTX / 16000;
  const modelRate = 16000;
  const sampleRate = CTX;
  let rs = createResampler(sampleRate, modelRate);
  let unit = new Float32Array(input.samples), n = 0, outCount = 0;
  const units = [];
  const accumulate = (x) => {
    for (let i = 0; i < x.length; ) {
      const k = Math.min(input.samples - n, x.length - i);
      unit.set(x.subarray(i, i + k), n);
      (n += k), (i += k);
      if (n === input.samples) {
        units.push(unit);
        outCount += input.samples;
        (unit = new Float32Array(input.samples)), (n = 0);
      }
    }
  };
  accumulate(rs.push(new Float32Array(144000).fill(1)));
  assert.equal(units.length, 29, 'without flush: expected 29 units (the bug)');
  accumulate(rs.flush());
  if (n > 0) units.push(unit);
  assert.equal(units.length, 30, 'with flush: expected 30 units');
});

test('audioOut simulation: 30 units of 1600 -> 144000 context samples (was 143952)', () => {
  const unitFrames = 1600 * (CTX / 16000);
  let rs = createResampler(16000, CTX), count = 0;
  for (let i = 0; i < 30; i++) {
    const y = rs.push(new Float32Array(1600).fill(1));
    count += y.length;
  }
  assert.equal(count, 143952, 'without flush: expected 143952 (the bug)');
  count += rs.flush().length;
  assert.equal(count, 144000, 'with flush: expected 144000');
});
