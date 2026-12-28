// Presence: ephemeral per-peer state (where someone's cursor is, what they have selected) sent over
// the room's mesh channel. Never stored, never in the document or history.
//
//   publish(key, signal)   share a local signal under a key (null = nothing to show); returns unbind
//   others                 signal: { [peerId]: { name, color, client, state: { key: value }, at } }
//   show                   signal: whether this page draws others' presence (persisted locally)
//
// Updates are throttled per key (THROTTLE_MS); a peer that joins gets everything at once. A peer that
// goes quiet for STALE_MS (no heartbeat) or leaves the room is dropped.
import { signal, effect } from '@preact/signals';
import { persist } from '@live/runtime';
import * as room from './room.js';
import { myName } from './changes.js';

const THROTTLE_MS = 50;
const HEARTBEAT_MS = 4000;
const STALE_MS = 12000;

/** A stable id for this browser profile (room peer ids change with every module reload). */
const clientId = (() => {
  try {
    let id = localStorage.getItem('redaw.net.client');
    if (!id) localStorage.setItem('redaw.net.client', (id = crypto.randomUUID()));
    return id;
  } catch {
    return crypto.randomUUID();
  }
})();

/** A peer's colour, from its client id: the same person keeps their colour across reloads. */
export function colorOf(client) {
  let h = 0;
  for (const ch of String(client)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `oklch(0.62 0.19 ${h % 360})`;
}
export const myColor = colorOf(clientId);

export const show = persist('net.presence.show', () => {
  try {
    return localStorage.getItem('redaw.net.showPresence') !== 'false';
  } catch {
    return true;
  }
});
const offShow = show.subscribe((v) => {
  try {
    localStorage.setItem('redaw.net.showPresence', String(v));
  } catch {}
});

export const others = signal({});
const mine = new Map(); // key -> current value

const header = () => ({ type: 'presence', client: clientId, name: myName.value, color: myColor });

function sendAll(to) {
  const msg = { ...header(), state: Object.fromEntries(mine) };
  to ? room.sendTo(to, msg) : room.broadcast(msg);
}

// ---- publishing --------------------------------------------------------------------------------

const timers = new Set(); // { timer, last } per live binding

function flushKey(key, t) {
  t.timer = 0;
  t.last = performance.now();
  room.broadcast({ ...header(), state: { [key]: mine.get(key) ?? null } });
}

/** Shares `sig`'s value with the room's peers under `key` while bound. */
export function publish(key, sig) {
  // Per binding: on re-render the old binding's cleanup can run after the new one started.
  const t = { timer: 0, last: 0 };
  timers.add(t);
  const off = effect(() => {
    const v = sig.value ?? null;
    mine.set(key, v);
    if (t.timer) return;
    const wait = THROTTLE_MS - (performance.now() - t.last);
    if (wait <= 0) flushKey(key, t);
    else t.timer = setTimeout(() => flushKey(key, t), wait);
  });
  return () => {
    off();
    clearTimeout(t.timer);
    timers.delete(t);
    mine.delete(key);
    room.broadcast({ ...header(), state: { [key]: null } });
  };
}

// ---- receiving ---------------------------------------------------------------------------------

function setPeer(id, fn) {
  const next = { ...others.peek() };
  const p = fn(next[id]);
  if (p) next[id] = p;
  else delete next[id];
  others.value = next;
}

const offMsg = room.onMessage((from, msg) => {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type !== 'presence' || typeof msg.client !== 'string') return;
  const state = msg.state && typeof msg.state === 'object' ? msg.state : {};
  setPeer(from, (p) => {
    const merged = { ...(p?.state ?? {}) };
    for (const k in state) state[k] == null ? delete merged[k] : (merged[k] = state[k]);
    return {
      client: msg.client,
      name: typeof msg.name === 'string' ? msg.name.slice(0, 80) : 'peer',
      color: colorOf(msg.client), // computed here: never a peer-supplied CSS string
      state: merged,
      at: Date.now(),
    };
  });
});

const offPeer = room.onPeer((id, state) => {
  if (state === 'open') {
    sendAll(id);
  } else {
    setPeer(id, () => null);
  }
});

const beat = setInterval(() => {
  if (mine.size) sendAll();
  const now = Date.now();
  for (const [id, p] of Object.entries(others.peek())) if (now - p.at > STALE_MS || !room.peers.peek()[id]) setPeer(id, () => null);
}, HEARTBEAT_MS);

// A new name or colour reaches everyone at once, not with the next heartbeat.
let named = false;
const offName = effect(() => {
  myName.value;
  if (named && mine.size) sendAll();
  named = true;
});

// Peers already open when this module (re)loads.
for (const id of room.openPeers()) {
  sendAll(id);
}

export function dispose() {
  offMsg();
  offPeer();
  offShow();
  offName();
  clearInterval(beat);
  for (const t of timers.values()) clearTimeout(t.timer);
}
