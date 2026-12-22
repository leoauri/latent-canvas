// The always-on peer (scripts/peers.mjs) from this page's side: a peer link pasted once per browser,
// new sessions sent to it until it confirms them, and the requests behind Session › Always-on peer.
//
// session.create marks a session `alwaysOn: 'pending'` while a link is set and `auto` is on. That mark
// is the outbox: it is stored with the session, so sending goes on after a reload. It ends as 'added',
// or 'refused' with the peer's reason in `alwaysOnWhy`, which only a click tries again.
import { signal, computed, effect } from '@preact/signals';
import { persist } from '@live/runtime';
import * as db from '../lib/db.js';
import { connectSignaling } from './signaling.js';
import { parsePeerLink, peerTopic, sealRequest } from './peerLink.js';
import { sessions, update } from './session.js';

const ANSWER_MS = 12000; // no answer within this: the peer is offline
const IDLE_MS = 60000; // the connection closes after this long without requests
const RETRY_MS = [5000, 15000, 60000, 300000];

/** { link: PeerLink, auto: boolean }, or null while no peer is set up. session.js reads it too. */
export const config = persist('net.alwaysOn', null);
/** The peer's last answer to 'list' ({ sessions, free, minFree, sleepAfter, owner }), or null. */
export const listing = signal(null);
/** Why the last request failed, or null. */
export const problem = signal(null);

const unbind = db.sync(config, 'net.alwaysOn');

export class PeerError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// ---- requests ----------------------------------------------------------------------------------

let conn = null; // { link, sig, waiting: Map(id -> fn), opened: Promise }
let idleTimer = 0;

function disconnect() {
  clearTimeout(idleTimer);
  const c = conn;
  conn = null;
  c?.sig?.close();
}

async function connection(link) {
  if (conn && JSON.stringify(conn.link) !== JSON.stringify(link)) disconnect();
  clearTimeout(idleTimer);
  idleTimer = setTimeout(disconnect, IDLE_MS);
  if (!conn) {
    const c = (conn = { link, sig: null, waiting: new Map() });
    c.opened = peerTopic(link.key).then(
      (topic) =>
        new Promise((resolve) => {
          if (conn !== c) return;
          c.sig = connectSignaling(link.signal, topic, {
            onOpen: resolve,
            onMessage: (m) => m?.re && c.waiting.get(m.re)?.(m),
          });
        }),
    );
  }
  return conn;
}

/** Asks the always-on peer for something. Throws a PeerError ('offline' when nothing answers). */
export async function request(op, args = {}, link = config.peek()?.link) {
  if (!link) throw new PeerError('none', 'No always-on peer is set up.');
  const c = await connection(link);
  const { id, message, open } = await sealRequest(link, op, args);
  let timer;
  try {
    const answer = await Promise.race([
      new Promise((resolve) => {
        // Something that isn't the peer's answer can't be decrypted: keep waiting
        c.waiting.set(id, (m) => open(m).then(resolve, () => {}));
        c.opened.then(() => c.sig.publish(message));
      }),
      new Promise((_, reject) => (timer = setTimeout(() => reject(new PeerError('offline', 'The always-on peer does not answer.')), ANSWER_MS))),
    ]);
    if (!answer.ok) throw new PeerError(answer.code, answer.message);
    return answer.result;
  } finally {
    clearTimeout(timer);
    c.waiting.delete(id);
  }
}

// ---- setup and management ------------------------------------------------------------------------

/** Uses the peer a link names, once it has answered. */
export async function setUp(text) {
  const link = parsePeerLink(text);
  if (!link) throw new PeerError('bad', 'Not a peer link.');
  const list = await request('list', {}, link);
  config.value = { link, auto: config.peek()?.auto ?? true };
  listing.value = list;
  problem.value = null;
}

/** Stops using the peer. What it keeps, it keeps. */
export function remove() {
  config.value = null;
  listing.value = null;
  problem.value = null;
  for (const s of sessions.peek()) if (s.alwaysOn) update(s.doc, { alwaysOn: undefined, alwaysOnWhy: undefined });
  disconnect();
}

export async function refresh() {
  const link = config.peek()?.link;
  if (!link) return;
  try {
    const list = await request('list');
    if (config.peek()?.link !== link) return;
    listing.value = list;
    problem.value = null;
  } catch (e) {
    if (config.peek()?.link === link) problem.value = e.message;
  }
}

/** 'wake' | 'sleep' | 'purge' a session there. */
export async function manage(op, doc) {
  // The peer closes a browser first, which can take longer than it takes to call it offline
  const r = await request(op, { doc }).catch((e) => {
    if (e.code !== 'offline') throw e;
  });
  if (op === 'purge' && r) update(doc, { alwaysOn: undefined, alwaysOnWhy: undefined });
  await refresh();
}

/** Sends a session now, by hand: also one that was purged there. */
export async function add(doc) {
  const s = sessions.peek().find((x) => x.doc === doc);
  if (!s) return;
  await request('add', { session: { doc: s.doc, room: s.room, signal: s.signal, name: s.name }, again: true });
  update(doc, { alwaysOn: 'added', alwaysOnWhy: undefined });
  await refresh();
}

// ---- new sessions ----------------------------------------------------------------------------------

const pending = computed(() => (config.value ? sessions.value.filter((s) => s.alwaysOn === 'pending').map((s) => s.doc).join(' ') : ''));
let disposed = false;
let sending = false;
let tries = 0;
let retryTimer = 0;

async function send() {
  clearTimeout(retryTimer);
  if (sending || disposed) return;
  sending = true;
  let offline = false;
  try {
    for (const doc of pending.peek().split(' ').filter(Boolean)) {
      const s = sessions.peek().find((x) => x.doc === doc);
      if (!s) continue;
      const { signal: server } = s;
      try {
        await request('add', { session: { doc: s.doc, room: s.room, signal: server, name: s.name } });
        // Moved to another server meanwhile: it stays pending, and goes again
        if (sessions.peek().find((x) => x.doc === doc)?.signal === server) update(doc, { alwaysOn: 'added', alwaysOnWhy: undefined });
      } catch (e) {
        if (disposed) return;
        if (['offline', 'none', 'error'].includes(e.code)) {
          offline = true;
          break;
        }
        update(doc, { alwaysOn: 'refused', alwaysOnWhy: e.message });
      }
    }
  } catch (e) {
    offline = true;
    console.warn('always-on peer: sending failed', e);
  } finally {
    sending = false;
  }
  if (disposed || !pending.peek()) return void (tries = 0);
  tries = offline ? tries + 1 : 0;
  retryTimer = setTimeout(send, offline ? RETRY_MS[Math.min(tries, RETRY_MS.length) - 1] : 0);
}
const offPending = effect(() => {
  if (pending.value) queueMicrotask(send);
});

export function dispose() {
  disposed = true;
  offPending();
  clearTimeout(retryTimer);
  disconnect();
  unbind();
}
