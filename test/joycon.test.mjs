// The Joy-Con module's decoding, with what two controllers (copies) really answered.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readCalibration, decodeReport, restOf, answers, flashArgs, addressOf } from '../modules/joycon/protocol.js';
import { MEMORY, reader, report } from './fixtures/joycon.mjs';

const near = (got, want, by = 0.01) => got.forEach((v, i) => assert.ok(Math.abs(v - want[i]) < by, `${got} is not ${want}`));

test('copies: the blocks they answer are enough, and the stick is centred at rest', async () => {
  for (const side of ['left', 'right']) {
    const left = side === 'left';
    const cal = await readCalibration(reader(MEMORY[side]), left);
    assert.deepEqual(cal.missing, []);
    assert.deepEqual(decodeReport(report({ left, x: 2048, y: 2047 }), cal, left).stick, { x: 0, y: 0 });
    const s = decodeReport(report({ left, x: 4095, y: 0, buttons: left ? [0, 0x20, 0x82] : [0x08, 0x10, 0] }), cal, left);
    near([s.stick.x, s.stick.y], [1, -1]);
    assert.deepEqual(Object.keys(s.buttons), left ? ['capture', 'up', 'zl'] : ['a', 'home']);
    assert.equal(s.battery, 4);
  }
});

test('nothing answered: usual values, and it says what is missing', async () => {
  const cal = await readCalibration(async () => null, true);
  assert.equal(cal.missing.length, 5);
  const s = decodeReport(report({ left: true, x: 3072, y: 1024, accel: [4096, -2048, 0], gyro: [13371, 0, -13371] }), cal, true);
  near([s.stick.x, s.stick.y], [0.5, -0.5]);
  near(s.samples.at(-1).accel, [1, -0.5, 0]);
  near(s.samples.at(-1).gyro, [936, 0, -936]);
});

test('motion samples: oldest first, without the third, whose gyro has no high bytes', async () => {
  const cal = await readCalibration(async () => null, true);
  const { samples } = decodeReport(report({ left: true, accel: [4096, 0, 0], gyro: [-13371, 0, 0], before: { accel: [2048, 0, 0], gyro: [-6685, 0, 0] } }), cal, true);
  assert.equal(samples.length, 2);
  near(samples.map((s) => s.accel[0]), [0.5, 1]);
  near(samples.map((s) => s.gyro[0]), [-468, -936], 0.1);
});

test('the stick falls back to the factory range, of its own side', async () => {
  // As on an original: no user range, and one factory block for both sticks (left: max, centre, min; right: centre, min, max).
  const factory = 'e8530084188058a56000088000500005a0000'.padEnd(36, '0').slice(0, 36);
  const read = async (a, size) => (a === 0x8010 ? new Uint8Array(size).fill(255) : a === 0x603d ? Uint8Array.from(factory.match(/../g), (h) => parseInt(h, 16)) : null);
  const b = Uint8Array.from(factory.match(/../g), (h) => parseInt(h, 16));
  const x = (i) => b[i] | ((b[i + 1] & 15) << 8);
  const l = (await readCalibration(read, true)).stick, r = (await readCalibration(read, false)).stick;
  assert.deepEqual([l.max[0], l.center[0], l.min[0]], [x(0), x(3), x(6)]);
  assert.deepEqual([r.center[0], r.min[0], r.max[0]], [x(9), x(12), x(15)]);
});

test('an answer to another flash read is not mistaken for this one', () => {
  const d = new Uint8Array(48);
  d.set([0x90, 0x10, ...flashArgs(0x8010, 22)], 12);
  assert.ok(answers(d, 0x10, flashArgs(0x8010, 22)));
  assert.ok(!answers(d, 0x10, flashArgs(0x6020, 24)));
  assert.ok(!answers(d, 0x40, [1]));
  d.set([0x82, 0x02, 4, 0x19, 1, 2, 0xaa, 0xbb, 0xcc, 1, 2, 3], 12);
  assert.equal(addressOf(d), 'aabbcc010203');
});

test('rest: the means, the total acceleration and how much the gyro wanders', () => {
  const r = restOf([{ accel: [0, 0.6, 0.8], gyro: [10, 0, 0] }, { accel: [0, 0.6, 0.8], gyro: [14, 0, 0] }]);
  near([r.g, r.wander, r.gyro[0]], [1, 2, 12]);
});
