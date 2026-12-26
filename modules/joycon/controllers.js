// The connected controllers, for this page only: nothing here is shared with the session. README.md
// says how to use them from other code.
import { signal } from '@preact/signals';
import { persist } from '@live/runtime';
import { VENDOR, LEFT, RIGHT, CMD, commandData, flashArgs, answers, accepted, flashBytes, addressOf, readCalibration, decodeReport, restOf } from './protocol.js';

const FILTERS = [LEFT, RIGHT].map((productId) => ({ vendorId: VENDOR, productId }));
const HISTORY = 400;
const REST_KEY = 'redaw.joycon.rest';

export const supported = 'hid' in navigator;

/** Every controller found, also those starting or failing. A new array on each change. */
export const controllers = persist('joycon.controllers', []);
/** The first live controller of a side ('left' | 'right'), or null. Reactive. */
export const controller = (side) => controllers.value.find((c) => c.side === side && c.status.value.state === 'live') ?? null;

const listeners = persist('joycon.listeners', () => new Set()).value;
/** Calls fn(state, controller) for every report, about 60 a second per controller. Returns the function that stops it. */
export function onReport(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// Rest measurements, by the controller's own address: each unit is off in its own way.
const savedRest = () => {
  try {
    return JSON.parse(localStorage.getItem(REST_KEY)) ?? {};
  } catch {
    return {};
  }
};

class Controller {
  constructor(device) {
    this.device = device;
    this.side = device.productId === LEFT ? 'left' : 'right';
    this.id = this.side; // made unique once the controller has said its address
    this.address = null;
    this.status = signal({ state: 'starting' }); // state: starting | live | error (with a message)
    this.state = signal(null); // the latest report; null while there is none
    this.rest = signal(null);
    this.missing = [];
    this.history = []; // recent motion samples, for the window's graphs
    this.times = []; // when recent reports arrived
    this.packet = 0;
    this.pending = null;
    this.cal = null;
    this.stopped = false;
    this.onInput = (e) => this.input(e);
  }

  async start() {
    try {
      if (!this.device.opened) await this.device.open();
      if (this.stopped) return;
      this.device.addEventListener('inputreport', this.onInput);
      const info = await this.command(CMD.info);
      const motion = await this.command(CMD.motion, [0x01]);
      const mode = await this.command(CMD.reportMode, [0x30]);
      if (!info && !motion && !mode && !this.heard) throw new Error("it doesn't answer. Press a button on it to wake it, and try again.");
      if (info) {
        this.address = addressOf(info);
        this.id = `${this.side}-${this.address.slice(-6)}`;
        this.rest.value = savedRest()[this.address] ?? null;
      }
      const cal = await readCalibration(async (address, size) => {
        const d = await this.command(CMD.flash, flashArgs(address, size));
        return d && flashBytes(d);
      }, this.side === 'left');
      if (this.stopped) return;
      this.missing = [...(info ? [] : ['identity']), ...(motion ? [] : ['motion sensors']), ...(mode ? [] : ['report mode']), ...cal.missing];
      this.cal = cal;
      this.status.value = { state: 'live' };
    } catch (e) {
      if (this.stopped) return;
      this.device.removeEventListener('inputreport', this.onInput);
      this.status.value = { state: 'error', message: String(e?.message || e) };
    }
  }

  /** Lets go of the device, without closing it: a newer instance of this module may be using it. */
  stop() {
    this.stopped = true;
    this.device.removeEventListener('inputreport', this.onInput);
    this.pending?.done(null);
    this.measuring?.done(null);
    this.state.value = null;
  }

  /**
   * Sends a command; resolves to the answer, or null if there is none or it is refused. Answers get lost, and
   * the Bluetooth link can stall for seconds after pairing, so it asks again. Throws if nothing could be sent.
   */
  async command(id, args = []) {
    let sent = false, failure;
    for (let attempt = 0; attempt < 3 && !this.stopped; attempt++) {
      let timer;
      const reply = new Promise((resolve) => {
        const done = (d) => (clearTimeout(timer), (this.pending = null), resolve(d));
        this.pending = { id, args, done };
      });
      const { done } = this.pending;
      try {
        await this.device.sendReport(0x01, commandData(this.packet++, id, args));
        sent = true;
      } catch (e) {
        failure = e;
      }
      // Counted from here: on a stalled link the sending alone takes seconds. After a failure, a pause.
      if (this.pending?.done === done) timer = setTimeout(() => done(null), 500);
      const d = await reply;
      if (d) return accepted(d) ? d : null;
    }
    if (!sent && failure && !this.stopped) {
      throw new Error(`its Bluetooth connection is stuck (${String(failure.message || failure).replace(/\.$/, '')}). Hold it close to the computer, press a button on it, and try again. If that doesn't help, charge it or pair it again.`);
    }
    return null;
  }

  input({ reportId, data }) {
    const d = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    this.heard = true;
    if (reportId === 0x21 && this.pending && answers(d, this.pending.id, this.pending.args)) return this.pending.done(d);
    if (reportId !== 0x30 || d.length < 48 || !this.cal) return;

    const time = performance.now();
    this.times.push(time);
    if (this.times.length > 200) this.times.shift();
    const { samples: raw, ...rest } = decodeReport(d, this.cal, this.side === 'left');
    this.measuring?.take(raw);
    const still = this.rest.peek();
    const samples = raw.map(({ accel, gyro }) => ({
      accel,
      gyro: still ? gyro.map((v, i) => v - still.gyro[i]) : gyro,
      accelFromRest: still ? accel.map((v, i) => v - still.accel[i]) : null,
    }));
    this.history.push(...samples);
    if (this.history.length > HISTORY) this.history.splice(0, this.history.length - HISTORY);
    const state = { ...rest, ...samples.at(-1), samples, time };
    this.state.value = state;
    for (const fn of [...listeners]) {
      try {
        fn(state, this);
      } catch (e) {
        console.error('joycon: a report listener failed:', e);
      }
    }
  }

  /**
   * Takes what the controller reads now as rest: gyro is corrected by it, and accelFromRest counts from
   * it. Resolves to the measurement, or null if the controller sent nothing or went away.
   */
  measureRest(ms = 2000) {
    this.measuring?.done(null);
    return new Promise((resolve) => {
      const taken = [];
      const done = (r) => (clearTimeout(timer), (this.measuring = null), resolve(r));
      const timer = setTimeout(() => {
        if (!taken.length) return done(null);
        const r = restOf(taken);
        this.rest.value = r;
        if (this.address) localStorage.setItem(REST_KEY, JSON.stringify({ ...savedRest(), [this.address]: r }));
        done(r);
      }, ms);
      this.measuring = { take: (samples) => taken.push(...samples), done };
    });
  }
}

// ---- finding them ----------------------------------------------------------------------------

const mine = new Map(); // HIDDevice -> Controller
let active = false;
const publish = () => (controllers.value = [...mine.values()]);

function drop(device) {
  mine.get(device)?.stop();
  if (mine.delete(device)) publish();
}

async function add(device) {
  if (!active || !FILTERS.some((f) => f.vendorId === device.vendorId && f.productId === device.productId)) return;
  if (mine.has(device) && mine.get(device).status.peek().state !== 'error') return;
  mine.get(device)?.stop();
  const c = new Controller(device);
  mine.set(device, c);
  publish();
  await c.start();
  if (mine.get(device) === c) publish(); // its id is known now
}

/** Asks the user for a controller (the browser's own dialog, so only from a click). Resolves to how many were chosen. */
export async function connect() {
  const devices = await navigator.hid.requestDevice({ filters: FILTERS });
  devices.forEach(add);
  return devices.length;
}
export const retry = (c) => add(c.device);

const onConnect = (e) => add(e.device);
const onDisconnect = (e) => drop(e.device);

function resume() {
  if (!supported || active) return;
  active = true;
  navigator.hid.addEventListener('connect', onConnect);
  navigator.hid.addEventListener('disconnect', onDisconnect);
  navigator.hid.getDevices().then((devices) => devices.forEach(add)); // allowed earlier
}

function suspend() {
  if (!active) return;
  active = false;
  navigator.hid.removeEventListener('connect', onConnect);
  navigator.hid.removeEventListener('disconnect', onDisconnect);
  for (const c of mine.values()) c.stop();
  mine.clear();
  publish();
}

// A hot reload evaluates the new module before disposing the old one, and a rollback disposes the new
// one: the newest instance has the devices, and gives them back to the one before when it goes.
const instances = persist('joycon.instances', () => []).value;
const me = { resume, suspend };
instances.at(-1)?.suspend();
instances.push(me);
resume();

export function dispose() {
  const wasNewest = instances.at(-1) === me;
  const devices = [...mine.keys()];
  instances.splice(instances.indexOf(me), 1);
  suspend();
  if (!instances.length) for (const d of devices) d.close().catch(() => {});
  else if (wasNewest) instances.at(-1).resume();
}
