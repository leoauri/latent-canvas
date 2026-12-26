// Two Joy-Cons to test with: what a pair of copies answered to reads of their memory ("address/size"). They
// leave every other read unanswered.
export const MEMORY = {
  left: { '8010/22': 'b2a100087f000880000880b2a1000880000880000880', '6080/24': '50fd0000c60f0f30619630f3d41454411554c7799c333663', '8026/2': 'd824', '6020/24': 'a2003bff6401004000400040eeff0c001100e73be73be73b' },
  right: { '8010/22': 'b2a100087f000880000880b2a102c87f02c87ffd3780', '6098/16': '19d04cae40e1eee22eeee22eb44aab96', '8026/2': 'f711', '6020/24': 'b2ffcbff32010040004000400000f5ff2c00e73be73be73b' },
};
const bytes = (hex) => Uint8Array.from(hex.match(/../g), (h) => parseInt(h, 16));
export const reader = (memory) => async (address, size) => (memory[`${address.toString(16)}/${size}`] ? bytes(memory[`${address.toString(16)}/${size}`]) : null);

/**
 * The data of an input report 0x30, from raw values. It holds three motion samples, newest first: `before` is the
 * second one's { accel, gyro } if it differs. The third one's gyro comes without its high bytes, as copies send it.
 */
export function report({ left, x = 2048, y = 2048, buttons = [0, 0, 0], accel = [0, 0, 0], gyro = [0, 0, 0], before = {} }) {
  const d = new Uint8Array(48);
  d[1] = 0x80;
  d.set(buttons, 2);
  d.set([x & 255, (x >> 8) | ((y & 15) << 4), y >> 4], left ? 5 : 8);
  const older = { accel, gyro, ...before };
  const samples = [{ accel, gyro }, older, { ...older, gyro: older.gyro.map((v) => v & 255) }];
  samples.forEach((s, i) => d.set([...s.accel, ...s.gyro].flatMap((v) => [v & 255, (v >> 8) & 255]), 12 + i * 12));
  return d;
}

/**
 * Runs in a page: puts two such controllers behind navigator.hid. The user "chooses" them one by one;
 * window.joycons are the devices, with `silent` (answers nothing, sends nothing), `stuck`
 * (how many of the next writes fail) and `opens`.
 */
export function fakeHid({ memory, reports }) {
  const from = (hex) => hex.match(/../g).map((h) => parseInt(h, 16));
  class Device extends EventTarget {
    constructor(side, productId) {
      super();
      Object.assign(this, { side, productId, vendorId: 0x057e, productName: 'fake', opened: false, silent: false, stuck: 0, lose: 1, opens: 0, listeners: new Set() });
    }
    get listening() { return this.listeners.size; }
    addEventListener(type, fn) { this.listeners.add(fn); super.addEventListener(type, fn); }
    removeEventListener(type, fn) { this.listeners.delete(fn); super.removeEventListener(type, fn); }
    async open() { this.opened = true; this.opens++; }
    async close() { this.opened = false; clearInterval(this.timer); }
    send(reportId, data) {
      const d = new Uint8Array(48);
      d.set(data);
      this.dispatchEvent(Object.assign(new Event('inputreport'), { reportId, data: new DataView(d.buffer) }));
    }
    async sendReport(id, data) {
      if (!this.opened) throw new Error('not open');
      if (this.stuck > 0) {
        this.stuck--;
        throw new Error('Failed to write the report.');
      }
      const command = data[9], args = [...data.slice(10)];
      if (this.silent || this.lose-- > 0) return; // the first answer gets lost
      let body = [], ack = 0x80;
      if (command === 0x10) {
        const hex = memory[this.side][`${(args[0] | (args[1] << 8)).toString(16)}/${args[4]}`];
        if (!hex) return;
        ack = 0x90;
        body = [...args, ...from(hex)];
      } else if (command === 0x02) body = [4, 0x19, 1, 2, 2, 0, 0, 0, 0, this.side === 'left' ? 0x11 : 0x22];
      setTimeout(() => this.send(0x21, [...Array(12).fill(0), ack, command, ...body]), 2);
      if (command === 0x03) {
        clearInterval(this.timer);
        this.timer = setInterval(() => this.silent || this.send(0x30, reports[this.side]), 15);
      }
    }
  }
  const devices = [new Device('left', 0x2006), new Device('right', 0x2007)], allowed = [];
  const hid = Object.assign(new EventTarget(), {
    getDevices: async () => [...allowed],
    requestDevice: async () => {
      const d = devices.find((d) => !allowed.includes(d));
      if (d) allowed.push(d);
      return d ? [d] : [];
    },
  });
  Object.defineProperty(navigator, 'hid', { value: hid, configurable: true });
  window.joycons = devices;
}
