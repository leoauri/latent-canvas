// The always-on peer service: keeps sessions online for the people it gave a peer link to. Each awake
// session is one scripts/peer.mjs process (a headless browser with a profile of its own). Run it, and
// manage it by hand, with scripts/peers.mjs; pages talk to it over the signaling server
// (live/net/peerLink.js).
//
// A session is awake (its peer runs) or asleep (only its files on disk). Awake ones fall asleep once
// nobody else has been there for `sleepAfter`; the keeper then listens on the session's room and
// wakes it when someone arrives. Paused sessions were put to sleep by hand and wake only by hand.
// Purging deletes the files and leaves a note, so that a page can't add the session back by itself.
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { connectSignaling } from '../live/net/signaling.js';
import { roomCrypto } from '../live/net/roomCrypto.js';
import { fragment, parseLink, isLoopback } from '../live/net/link.js';
import { b64url, importPeerKey, makePeerLink, newPeerKeys, openRequest, peerTopic } from '../live/net/peerLink.js';

const MIN = 60_000;
const MAX_CLOCK_SKEW = 5 * MIN; // a request older (or newer) than this is refused: it may be a replay
const TICK_MS = 5000;
const SAVE_MS = 60_000; // how often activity times go to disk (everything else is saved at once)
const RETRY_MAX = 5 * MIN;

export const DEFAULTS = {
  sleepAfter: 24 * 60 * MIN, // ms without anyone else before a session falls asleep
  maxAwake: 4, // peers running at once: each is a headless browser (~0.9 GB of memory)
  minFree: 1024 ** 3, // bytes that must be free on disk to take a new session
  maxSessions: 10, // sessions per person, unless their link says otherwise
};

/** An error whose code and message go back to whoever asked. */
export class Refusal extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const hashToken = (t) => createHash('sha256').update(t).digest('hex');
const cleanName = (s, fallback = 'Untitled session') => String(s ?? '').trim().slice(0, 80) || fallback;

/** An env file as systemd reads it: a # inside a value is not a comment (invite links have one). */
export function parseEnvFile(text) {
  const env = {};
  for (const line of text.split('\n')) {
    const m = /^\s*([A-Za-z_]\w*)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, '$2');
  }
  return env;
}

function writeAtomic(file, text) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** Bytes used by a folder (0 when it doesn't exist; files may vanish while a browser runs). */
async function folderSize(dir) {
  let total = 0;
  const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += await folderSize(p);
    else if (e.isFile()) total += (await fs.promises.stat(p).catch(() => null))?.blocks * 512 || 0;
  }
  return total;
}

/**
 * @param {object} o
 * @param {string} o.dir            where the state and new profiles live
 * @param {string} [o.profileRoot]  adopted profiles must be inside this folder (default: dir)
 * @param {(session, profile, on: { status, exit }) => { stop(): Promise<void> }} o.startPeer
 */
export class Keeper {
  constructor({ dir, profileRoot = dir, signal, startPeer, log = () => {}, freeBytes, ...limits }) {
    this.dir = path.resolve(dir);
    this.profileRoot = path.resolve(profileRoot);
    this.file = path.join(this.dir, 'state.json');
    this.limits = { ...DEFAULTS, ...limits };
    this.startPeer = startPeer;
    this.log = log;
    this.freeBytes = freeBytes ?? (() => { const s = fs.statfsSync(this.dir); return s.bavail * s.bsize; });
    this.running = new Map(); // doc -> { proc, status, statusAt }
    this.watching = new Map(); // doc -> { close }
    this.retries = new Map(); // doc -> { n, at } after a peer exited by itself
    this.sizes = new Map(); // doc -> { bytes, at }
    this.seen = new Map(); // request id -> when, against replays
    this.busy = new Map(); // doc -> promise: stops and purges of a session happen one at a time
    this.closing = false;
    this.savedAt = 0;
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.state = fs.existsSync(this.file)
      ? JSON.parse(fs.readFileSync(this.file, 'utf8'))
      : { v: 1, keys: null, signal: null, people: [], sessions: [], purged: [] };
    if (signal) this.state.signal = signal;
  }

  save() {
    this.savedAt = Date.now();
    writeAtomic(this.file, JSON.stringify(this.state, null, 1));
  }

  /** Creates the keys on first use; needs a signaling server by then. */
  async init() {
    if (!this.state.signal) throw new Error('no signaling server: set PEERS_SIGNAL (or REDAW_SIGNAL_URL in .env)');
    this.state.keys ??= await newPeerKeys();
    this.privateKey = await importPeerKey(this.state.keys.jwk);
    this.save();
    return this;
  }

  async listen() {
    this.topic = await peerTopic(this.state.keys.publicKey);
    this.sig = connectSignaling(this.state.signal, this.topic, {
      onMessage: (m) => this.onMessage(m).catch((e) => this.log('request failed:', e.message)),
      onStatus: (s) => s !== 'connecting' && this.log('signaling', s),
    });
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.tick();
  }

  async close() {
    this.closing = true;
    clearInterval(this.timer);
    this.sig?.close();
    for (const doc of [...this.watching.keys()]) this.unwatch(doc);
    await Promise.all([...this.running.keys()].map((doc) => this.stopPeer(doc)));
    this.save();
  }

  // ---- people --------------------------------------------------------------------------------

  /** A new peer link for someone. Only its token's hash is kept, so it can't be shown again. */
  invite(name, { owner = false, maxSessions } = {}) {
    name = cleanName(name, '');
    if (!name) throw new Refusal('bad', 'give a name');
    if (this.state.people.some((p) => p.name === name && !p.revoked)) throw new Refusal('exists', `${name} already has a link; revoke it first to make a new one`);
    const token = b64url(randomBytes(24));
    // Someone who had a link before gets their sessions back with the new one.
    const old = this.state.people.find((p) => p.name === name);
    const person = { id: old?.id ?? b64url(randomBytes(6)), name, token: hashToken(token), owner, maxSessions: maxSessions ?? null, created: Date.now(), revoked: null };
    this.state.people = [...this.state.people.filter((p) => p !== old), person];
    this.save();
    return makePeerLink({ key: this.state.keys.publicKey, token, signal: this.state.signal });
  }

  revoke(name) {
    const p = this.state.people.find((x) => x.name === name && !x.revoked);
    if (!p) throw new Refusal('unknown', `nobody called ${name} has a link`);
    p.revoked = Date.now();
    this.save();
  }

  // ---- requests from pages ---------------------------------------------------------------------

  async onMessage(message) {
    if (!message || message.v !== 1 || !message.eph) return; // responses share the topic
    let opened;
    try {
      opened = await openRequest(this.privateKey, message);
    } catch {
      return; // not for us, or garbled
    }
    const { request, reply } = opened;
    let content;
    try {
      content = { ok: true, result: await this.handle(request, message.id) };
    } catch (e) {
      if (!(e instanceof Refusal)) this.log('request failed:', e.stack || e.message);
      content = { ok: false, code: e.code && e instanceof Refusal ? e.code : 'error', message: e instanceof Refusal ? e.message : 'Something went wrong on the always-on peer.' };
    }
    this.sig?.publish(await reply(content));
  }

  async handle({ token, at, op, args }, id) {
    const now = Date.now();
    const person = this.state.people.find((p) => p.token === hashToken(String(token)));
    if (!person || person.revoked) throw new Refusal('denied', 'This peer link is no longer valid.');
    if (!(Math.abs(now - at) < MAX_CLOCK_SKEW)) throw new Refusal('clock', "This machine's clock and the always-on peer's differ by more than 5 minutes.");
    for (const [k, t] of this.seen) if (now - t > 2 * MAX_CLOCK_SKEW) this.seen.delete(k);
    if (this.seen.has(id)) throw new Refusal('replay', 'This request was already handled.');
    this.seen.set(id, now);
    if (!['list', 'add', 'wake', 'sleep', 'purge'].includes(op)) throw new Refusal('bad', `unknown request ${op}`);
    return this[op](args ?? {}, person);
  }

  // ---- operations (person: who asks; null = by hand on this machine, which may do anything) ------

  mayManage(s, person) {
    return !person || person.owner || s.by.includes(person.id);
  }

  find(doc, person) {
    const s = this.state.sessions.find((x) => x.doc === doc);
    if (!s || !this.mayManage(s, person)) throw new Refusal('unknown', 'The always-on peer does not have this session.');
    return s;
  }

  async list(_, person) {
    const mine = this.state.sessions.filter((s) => this.mayManage(s, person));
    const sessions = await Promise.all(mine.map((s) => this.describe(s, person)));
    return {
      sessions: sessions.sort((a, b) => b.lastPeer - a.lastPeer),
      free: this.freeBytes(),
      minFree: this.limits.minFree,
      sleepAfter: this.limits.sleepAfter,
      owner: !person || person.owner,
    };
  }

  stateOf(s) {
    if (this.running.has(s.doc)) return this.running.get(s.doc).status ? 'active' : 'starting';
    if (s.awake) return this.retries.has(s.doc) ? 'failing' : 'queued';
    return s.paused ? 'paused' : 'asleep';
  }

  async describe(s, person) {
    const status = this.running.get(s.doc)?.status;
    return {
      doc: s.doc,
      name: s.name,
      state: this.stateOf(s),
      synced: !!s.synced, // it has had the session's document at least once
      fetching: status?.fetching ?? 0, // files it is still getting
      peers: status?.peers ?? 0,
      lastPeer: s.lastPeer ?? 0,
      lastChange: s.lastChange ?? 0,
      added: s.added,
      size: await this.size(s),
      by: !person || person.owner ? s.by.map((id) => this.state.people.find((p) => p.id === id)?.name ?? '?') : undefined,
    };
  }

  async size(s) {
    const known = this.sizes.get(s.doc);
    if (known && Date.now() - known.at < MIN) return known.bytes;
    const bytes = await folderSize(this.profileOf(s));
    this.sizes.set(s.doc, { bytes, at: Date.now() });
    return bytes;
  }

  profileOf(s) {
    return s.profile ? path.resolve(this.profileRoot, s.profile) : path.join(this.dir, 'profiles', s.doc.replace(/^automerge:/, ''));
  }

  /** Takes a session. `again`: also when it was purged before. */
  async add({ session, again = false }, person) {
    const link = parseLink(fragment({ doc: '', room: '', signal: '', ...session }));
    if (!link) throw new Refusal('bad', 'This is not a valid session.');
    await this.busy.get(link.doc);
    const have = this.state.sessions.find((s) => s.doc === link.doc);
    if (have) {
      if (have.room !== link.room) throw new Refusal('bad', 'The session is known here with another room.');
      if (person && !have.by.includes(person.id)) have.by.push(person.id);
      if (have.signal !== link.signal) {
        this.checkSignal(link.signal);
        have.signal = link.signal; // it moved to another signaling server
        this.unwatch(have.doc);
        await this.stopPeer(have.doc);
      }
      this.save();
      this.tick();
      return this.describe(have, person);
    }
    if (!again && this.state.purged.some((p) => p.doc === link.doc)) throw new Refusal('purged', 'This session was purged from the always-on peer.');
    this.checkSignal(link.signal);
    const free = this.freeBytes();
    if (free < this.limits.minFree) throw new Refusal('disk', `The always-on peer's disk is nearly full (${Math.round(free / 1e6)} MB free). Purge sessions there to make room.`);
    if (person && !person.owner) {
      const max = person.maxSessions ?? this.limits.maxSessions;
      if (this.state.sessions.filter((s) => s.by.includes(person.id)).length >= max) throw new Refusal('limit', `The always-on peer keeps at most ${max} sessions for you. Purge one first.`);
    }
    const now = Date.now();
    const s = { ...link, name: cleanName(session.name), by: person ? [person.id] : [], added: now, awake: true, paused: false, woken: now, lastPeer: 0, lastChange: 0, synced: false };
    this.state.sessions.push(s);
    this.state.purged = this.state.purged.filter((p) => p.doc !== s.doc);
    this.save();
    this.log('added', s.name);
    this.tick();
    return this.describe(s, person);
  }

  checkSignal(signal) {
    // A server on the asker's own machine can't be reached from here (unless this is that machine).
    if (isLoopback(signal) && !isLoopback(this.state.signal)) throw new Refusal('signal', "The session's signaling server is only reachable on your own machine.");
  }

  /** Takes over a session with the profile of a peer that ran on its own (by hand only). */
  async adopt({ link, profile, originPort, name }) {
    const parsed = parseLink(link);
    if (!parsed) throw new Refusal('bad', 'not an invite link');
    if (this.state.sessions.some((s) => s.doc === parsed.doc)) throw new Refusal('exists', 'the session is already here');
    const full = path.resolve(this.profileRoot, profile);
    const rel = path.relative(this.profileRoot, full);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Refusal('bad', `the profile must be a folder inside ${this.profileRoot}`);
    if (!fs.existsSync(full)) throw new Refusal('bad', `no profile at ${full}`);
    if (this.state.sessions.some((s) => this.profileOf(s) === full)) throw new Refusal('exists', 'another session uses this profile');
    const now = Date.now();
    const s = { ...parsed, name: cleanName(name), profile: rel, originPort: originPort || undefined, by: [], added: now, awake: true, paused: false, woken: now, lastPeer: 0, lastChange: 0, synced: true };
    this.state.sessions.push(s);
    this.state.purged = this.state.purged.filter((p) => p.doc !== s.doc);
    this.save();
    this.tick();
    return this.describe(s, null);
  }

  async wake({ doc }, person) {
    const s = this.find(doc, person);
    await this.busy.get(doc);
    this.retries.delete(doc);
    Object.assign(s, { awake: true, paused: false, woken: Date.now() });
    this.save();
    this.tick();
    return this.describe(s, person);
  }

  /** Puts a session to sleep until someone wakes it by hand. */
  async sleep({ doc }, person) {
    const s = this.find(doc, person);
    Object.assign(s, { awake: false, paused: true });
    this.save();
    this.unwatch(doc);
    await this.stopPeer(doc);
    this.tick();
    return this.describe(s, person);
  }

  /** Deletes a session's files here. When other people added it too, it only leaves the asker's list. */
  async purge({ doc }, person) {
    const s = this.find(doc, person);
    if (person && !person.owner && s.by.some((id) => id !== person.id)) {
      s.by = s.by.filter((id) => id !== person.id);
      this.save();
      return { doc, purged: false };
    }
    Object.assign(s, { awake: false, paused: true });
    this.save();
    this.unwatch(doc);
    await this.stopPeer(doc);
    await this.exclusive(doc, async () => {
      await fs.promises.rm(this.profileOf(s), { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
      this.state.sessions = this.state.sessions.filter((x) => x !== s);
      this.state.purged = [...this.state.purged.filter((p) => p.doc !== doc), { doc, name: s.name, at: Date.now() }];
      this.sizes.delete(doc);
      this.retries.delete(doc);
      this.save();
    });
    this.log('purged', s.name);
    this.tick();
    return { doc, purged: true };
  }

  // ---- peers -----------------------------------------------------------------------------------

  /** Starts, stops and watches what the sessions' states ask for. */
  tick() {
    if (this.closing) return;
    const now = Date.now();
    for (const s of this.state.sessions) {
      if (s.awake && now - this.lastActive(s) > this.limits.sleepAfter) {
        this.log('asleep', s.name);
        s.awake = false;
        this.save();
      }
      if (s.awake) this.unwatch(s.doc);
      else {
        if (this.running.has(s.doc)) this.stopPeer(s.doc).then(() => this.tick());
        if (!s.paused) this.watch(s);
      }
    }
    const waiting = this.state.sessions
      .filter((s) => s.awake && !this.running.has(s.doc) && !this.busy.has(s.doc) && now >= (this.retries.get(s.doc)?.at ?? 0))
      .sort((a, b) => b.woken - a.woken);
    for (const s of waiting) {
      if (this.running.size >= this.limits.maxAwake) {
        // Make room: the one that has been alone longest gives way, but never to one woken earlier.
        const idle = this.state.sessions
          .filter((x) => this.running.has(x.doc) && x.awake && !this.running.get(x.doc).status?.peers && this.lastActive(x) < s.woken)
          .sort((a, b) => this.lastActive(a) - this.lastActive(b))[0];
        if (!idle) break;
        this.log('asleep', idle.name, `(to make room for ${s.name})`);
        idle.awake = false;
        this.save();
        this.watch(idle);
        this.stopPeer(idle.doc).then(() => this.tick());
        break; // the next tick starts it, once there is room
      }
      this.start(s);
    }
    if (now - this.savedAt > SAVE_MS) this.save();
  }

  lastActive(s) {
    return Math.max(s.woken ?? 0, s.lastPeer ?? 0);
  }

  start(s) {
    const run = { proc: null, status: null };
    this.running.set(s.doc, run);
    this.log('starting', s.name);
    run.proc = this.startPeer(s, this.profileOf(s), {
      status: (st) => this.running.get(s.doc) === run && this.onStatus(s, run, st),
      exit: (code) => {
        if (this.running.get(s.doc) !== run) return;
        this.running.delete(s.doc);
        if (run.stopping || this.closing) return;
        const n = (this.retries.get(s.doc)?.n ?? 0) + 1;
        this.retries.set(s.doc, { n, at: Date.now() + Math.min(RETRY_MAX, 5000 * 2 ** (n - 1)) });
        this.log('peer exited', s.name, `(code ${code}, try ${n})`);
      },
    });
  }

  onStatus(s, run, status) {
    const now = Date.now();
    run.status = status;
    this.retries.delete(s.doc);
    if (status.peers) s.lastPeer = now;
    if (status.session === 'ready') {
      // The first heads after a start aren't a change
      if (status.heads && s.heads !== undefined && s.heads !== status.heads) s.lastChange = now;
      if (status.heads) s.heads = status.heads;
      const name = status.name && cleanName(status.name);
      if (!s.synced || (name && name !== s.name)) {
        s.synced = true;
        if (name) s.name = name;
        this.save();
      }
    }
  }

  stopPeer(doc) {
    const run = this.running.get(doc);
    if (!run) return this.busy.get(doc) ?? Promise.resolve();
    if (run.stopping) return run.stopping;
    run.stopping = this.exclusive(doc, async () => {
      await run.proc.stop();
      if (this.running.get(doc) === run) this.running.delete(doc);
    });
    return run.stopping;
  }

  exclusive(doc, fn) {
    const p = (this.busy.get(doc) ?? Promise.resolve()).then(fn).finally(() => this.busy.get(doc) === p && this.busy.delete(doc));
    this.busy.set(doc, p);
    return p;
  }

  // ---- sleeping sessions -------------------------------------------------------------------------

  /** Listens on a sleeping session's room, to wake it when somebody arrives. */
  watch(s) {
    if (this.watching.has(s.doc)) return;
    const w = { closed: false, sig: null, close: () => ((w.closed = true), w.sig?.close()) };
    this.watching.set(s.doc, w);
    roomCrypto(s.room)
      .then(({ topic, open }) => {
        if (w.closed) return;
        w.sig = connectSignaling(s.signal, topic, {
          onMessage: async (data) => {
            const msg = await open(data).catch(() => null);
            if (w.closed || msg?.kind !== 'announce' || msg.body?.alwaysOn) return;
            this.log('waking', s.name);
            await this.wake({ doc: s.doc }, null).catch(() => {});
          },
        });
      })
      .catch((e) => this.log('cannot watch', s.name, e.message));
  }

  unwatch(doc) {
    this.watching.get(doc)?.close();
    this.watching.delete(doc);
  }
}
