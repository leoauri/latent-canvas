// What Joy-Cons say and how to read it: no page, no device. The layouts and addresses follow pyjoycon,
// whose offsets are one higher (WebHID leaves the report id out of the data).
export const VENDOR = 0x057e, LEFT = 0x2006, RIGHT = 0x2007;

export const CMD = { info: 0x02, reportMode: 0x03, flash: 0x10, motion: 0x40 };
const RUMBLE_OFF = [0x00, 0x01, 0x40, 0x40, 0x00, 0x01, 0x40, 0x40];

/** The data of output report 0x01: a command. `packet` counts up. */
export const commandData = (packet, id, args) => new Uint8Array([packet & 0xf, ...RUMBLE_OFF, id, ...args]);
export const flashArgs = (address, size) => [address & 0xff, address >> 8, 0, 0, size];

/** Whether input report 0x21 answers this command. A flash reply repeats the address and size, so a late one isn't mistaken. */
export const answers = (d, id, args) => d[13] === id && (id !== CMD.flash || args.every((v, i) => d[14 + i] === v));
export const accepted = (d) => (d[12] & 0x80) !== 0;
export const flashBytes = (d) => d.slice(19, 19 + d[18]);
/** The controller's own address, from its answer to `info`. */
export const addressOf = (d) => Array.from(d.slice(18, 24), (b) => b.toString(16).padStart(2, '0')).join('');

// Bits of the three button bytes. A side only sets its own.
const BUTTONS = [
  ['y', 'x', 'b', 'a', 'sr', 'sl', 'r', 'zr'],
  ['minus', 'plus', 'stick', 'stick', 'home', 'capture', null, null],
  ['down', 'up', 'right', 'left', 'sr', 'sl', 'l', 'zl'],
];

const u12 = (b, i) => [b[i] | ((b[i + 1] & 0xf) << 8), (b[i + 1] >> 4) | (b[i + 2] << 4)];
const i16 = (b, i) => ((b[i] | (b[i + 1] << 8)) << 16) >> 16;
const i16s = (b) => Array.from({ length: b.length >> 1 }, (_, i) => i16(b, i * 2));
const isSet = (b, i) => b?.[i] === 0xb2 && b[i + 1] === 0xa1;
const clamp = (v) => Math.max(-1, Math.min(1, v));

/**
 * Reads a controller's calibration. read(address, size) resolves to its bytes, or null if it doesn't
 * answer: copies ignore reads at most addresses and answer only for certain blocks, which are the ones
 * asked for here. What isn't answered gets a usual value and is named in `missing`.
 */
export async function readCalibration(read, left) {
  const missing = [];
  const get = async (what, address, size) => {
    const b = await read(address, size);
    if (!b) missing.push(what);
    return b;
  };

  const at = left ? 0 : 11;
  const user = await get('user stick range', 0x8010, 22);
  const range = isSet(user, at) ? user.slice(at + 2, at + 11) : (await get('factory stick range', 0x603d, 18))?.slice(left ? 0 : 9);
  const pairs = range ? [u12(range, 0), u12(range, 3), u12(range, 6)] : Array(3).fill([2048, 2048]);
  const [max, center, min] = left ? pairs : [pairs[2], pairs[0], pairs[1]];
  const params = left ? (await get('stick deadzone', 0x6080, 24))?.slice(6) : await get('stick deadzone', 0x6098, 16);

  // Copies answer this read with bytes from the next address, so the flag isn't found and the factory
  // values are used. That is for the best: the user values in the copies looked at make no sense.
  const flag = await get('user motion flag', 0x8026, 2);
  const motion = isSet(flag, 0) ? await get('user motion calibration', 0x8028, 24) : await get('factory motion calibration', 0x6020, 24);
  const c = motion ? i16s(motion) : [0, 0, 0, 16384, 16384, 16384, 0, 0, 0, 13371, 13371, 13371];
  return {
    missing,
    stick: { max, center, min, deadzone: params ? u12(params, 3)[0] : 150 },
    accelScale: [0, 1, 2].map((i) => 4 / (c[3 + i] - c[i])),
    gyroOffset: c.slice(6, 9),
    gyroScale: [0, 1, 2].map((i) => 936 / (c[9 + i] - c[6 + i])),
  };
}

/** Input report 0x30: { buttons, stick: { x, y }, battery, charging, samples }. Its two motion samples are oldest first. */
export function decodeReport(d, cal, left) {
  const buttons = {};
  BUTTONS.forEach((names, i) => names.forEach((name, bit) => name && (d[2 + i] >> bit) & 1 && (buttons[name] = true)));
  const { max, center, min, deadzone } = cal.stick;
  const [x, y] = u12(d, left ? 5 : 8).map((v, i) => {
    const off = v - center[i];
    return Math.abs(off) < deadzone ? 0 : clamp(off / (off > 0 ? max[i] : min[i]));
  });
  // Reports hold three, newest first. The third is left out: copies send its gyro without the high bytes.
  const samples = [24, 12].map((at) => ({
    accel: [0, 1, 2].map((i) => i16(d, at + i * 2) * cal.accelScale[i]),
    gyro: [0, 1, 2].map((i) => (i16(d, at + 6 + i * 2) - cal.gyroOffset[i]) * cal.gyroScale[i]),
  }));
  return { buttons, stick: { x, y }, battery: d[1] >> 5, charging: !!((d[1] >> 4) & 1), samples };
}

/** What a controller reads while lying still: { gyro, accel (means), g (total acceleration), wander (largest deviation of a gyro axis) }. */
export function restOf(samples) {
  const mean = (kind) => [0, 1, 2].map((i) => samples.reduce((sum, s) => sum + s[kind][i], 0) / samples.length);
  const gyro = mean('gyro'), accel = mean('accel');
  const wander = Math.max(...[0, 1, 2].map((i) => Math.sqrt(samples.reduce((sum, s) => sum + (s.gyro[i] - gyro[i]) ** 2, 0) / samples.length)));
  return { gyro, accel, g: Math.hypot(...accel), wander };
}
