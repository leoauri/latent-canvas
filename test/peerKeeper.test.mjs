// The always-on peer service without browsers: real signaling and encryption, fake peers.
//   npm test -- --fast
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { attachSignaling } from '../vite/signal.js';
import { connectSignaling } from '../live/net/signaling.js';
import { roomCrypto } from '../live/net/roomCrypto.js';
import { parsePeerLink, peerTopic, sealRequest } from '../live/net/peerLink.js';
import { Keeper, parseEnvFile } from '../scripts/peerKeeper.mjs';

let server, detach, url, dir, keeper, started, clients, free;

const until = async (fn, what = 'condition', ms = 3000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 10))) {
    const v = await fn();
    if (v) return v;
  }
  assert.fail(`timed out: ${what}`);
};

const startPeer = (session, profile, on) => {
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(path.join(profile, 'data'), 'x'.repeat(5000));
  const p = { doc: session.doc, on, stopped: false, async stop() { p.stopped = true; on.exit(0); } };
  started.push(p);
  return p;
};
const make = (o = {}) => new Keeper({ dir, signal: url, startPeer, freeBytes: () => free, ...o }).init();

beforeEach(async () => {
  server = http.createServer();
  detach = attachSignaling(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  url = `ws://127.0.0.1:${server.address().port}/__live/signal`;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keeper-'));
  started = [];
  clients = [];
  free = 1e12;
  keeper = await make();
});
afterEach(async () => {
  for (const c of clients) c.close();
  await keeper.close();
  detach();
  await new Promise((r) => server.close(r));
  fs.rmSync(dir, { recursive: true, force: true });
});

let n = 0;
const session = (o = {}) => ({ doc: `automerge:doc${'abcdefghjk'[n % 10]}${'abcdefghjk'[Math.floor(n++ / 10)]}`, room: 'roomsecret0123456789', signal: url, name: 'Jam', ...o });

/** A page holding a peer link: ask(op, args) → the answer, and everything it saw on the topic. */
async function page(linkText) {
  const link = parsePeerLink(linkText);
  const waiting = new Map();
  const seen = [];
  const topic = await peerTopic(link.key);
  let sig;
  await new Promise((resolve) => {
    sig = connectSignaling(link.signal, topic, { onOpen: resolve, onMessage: (m) => (seen.push(m), waiting.get(m.re)?.(m)) });
  });
  clients.push(sig);
  const send = (r) => new Promise((resolve) => (waiting.set(r.id, (m) => resolve(r.open(m))), sig.publish(r.message)));
  return { link, seen, sig, send, ask: async (op, args) => send(await sealRequest(link, op, args)) };
}

test('a page adds a session, and its peer starts', async () => {
  await keeper.listen();
  const a = await page(keeper.invite('leo', { owner: true }));
  const s = session();
  const r = await a.ask('add', { session: s });
  assert.equal(r.ok, true);
  assert.equal(r.result.state, 'starting');
  assert.equal(started.length, 1);
  assert.equal((await a.ask('add', { session: s })).ok, true);
  assert.equal(keeper.state.sessions.length, 1, 'adding twice keeps one');
  started[0].on.status({ session: 'ready', peers: 1, heads: 'h1', name: 'Renamed' });
  const [listed] = (await a.ask('list')).result.sessions;
  assert.deepEqual([listed.state, listed.synced, listed.name, listed.peers], ['active', true, 'Renamed', 1]);
  assert.ok(!JSON.stringify(listed).includes(s.room), 'room secrets are not listed');
});

test('nothing readable crosses the signaling server, and others with a link cannot read it', async () => {
  await keeper.listen();
  const a = await page(keeper.invite('a'));
  const b = await page(keeper.invite('b'));
  const s = session({ name: 'Secret name' });
  const r = await sealRequest(a.link, 'add', { session: s });
  assert.equal((await a.send(r)).ok, true);
  await until(() => b.seen.length >= 2, 'b sees both messages');
  const wire = JSON.stringify(b.seen);
  for (const secret of [s.room, s.doc, a.link.token, 'Secret name']) assert.ok(!wire.includes(secret));
  const other = await sealRequest(b.link, 'list');
  await assert.rejects(other.open(b.seen.find((m) => m.re)));
});

test('replayed, outdated and revoked requests are refused', async () => {
  await keeper.listen();
  const a = await page(keeper.invite('a'));
  const r = await sealRequest(a.link, 'list');
  assert.equal((await a.send(r)).ok, true);
  assert.equal((await a.send(r)).code, 'replay');
  await assert.rejects(keeper.handle({ token: a.link.token, at: Date.now() - 6 * 60_000, op: 'list' }, 'x'), { code: 'clock' });
  await assert.rejects(keeper.handle({ token: a.link.token, at: Date.now(), op: 'constructor' }, 'y'), { code: 'bad' });
  keeper.revoke('a');
  assert.equal((await a.ask('list')).code, 'denied');
});

test('people see and manage only their own sessions; an owner all', async () => {
  await keeper.listen();
  const [o, a, b] = [await page(keeper.invite('o', { owner: true })), await page(keeper.invite('a')), await page(keeper.invite('b'))];
  const s = session();
  await a.ask('add', { session: s });
  assert.equal((await b.ask('list')).result.sessions.length, 0);
  for (const op of ['wake', 'sleep', 'purge']) assert.equal((await b.ask(op, { doc: s.doc })).code, 'unknown');
  assert.deepEqual((await o.ask('list')).result.sessions[0].by, ['a']);
  // Knowing the document isn't enough to get in on it
  assert.equal((await b.ask('add', { session: { ...s, room: 'anotherroom0123456789' } })).code, 'bad');
  // Two people keep it: one purging only leaves
  await b.ask('add', { session: s });
  assert.deepEqual((await a.ask('purge', { doc: s.doc })).result, { doc: s.doc, purged: false });
  assert.equal(keeper.state.sessions.length, 1);
  assert.equal((await b.ask('purge', { doc: s.doc })).result.purged, true);
  assert.equal(keeper.state.sessions.length, 0);
});

test('limits: sessions per person and free disk', async () => {
  await keeper.listen();
  const a = await page(keeper.invite('a', { maxSessions: 1 }));
  await a.ask('add', { session: session() });
  assert.equal((await a.ask('add', { session: session() })).code, 'limit');
  free = 1000;
  await assert.rejects(keeper.add({ session: session() }, null), { code: 'disk' });
});

test('alone long enough, a session sleeps; an arrival wakes it, another always-on peer does not', async () => {
  keeper.limits.sleepAfter = 50;
  await keeper.listen();
  const s = session();
  await keeper.add({ session: s }, null);
  started[0].on.status({ session: 'ready', peers: 1, heads: 'h' });
  await new Promise((r) => setTimeout(r, 80));
  keeper.tick();
  await until(() => started[0].stopped, 'peer stops');
  await until(() => keeper.stateOf(keeper.state.sessions[0]) === 'asleep', 'asleep');
  await new Promise((r) => setTimeout(r, 100)); // the watcher subscribes
  keeper.limits.sleepAfter = 1e9;

  const { topic, seal } = await roomCrypto(s.room);
  let sig;
  await new Promise((resolve) => (sig = connectSignaling(url, topic, { onOpen: resolve, onMessage() {} })));
  clients.push(sig);
  sig.publish(await seal({ from: 'x', kind: 'announce', body: { alwaysOn: true } }));
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(started.length, 1);
  sig.publish(await seal({ from: 'y', kind: 'announce', body: null }));
  await until(() => started.length === 2, 'woken');
});

test('someone there keeps it awake', async () => {
  keeper.limits.sleepAfter = 50;
  await keeper.listen();
  await keeper.add({ session: session() }, null);
  for (let i = 0; i < 5; i++) {
    started[0].on.status({ session: 'ready', peers: 1, heads: 'h' });
    keeper.tick();
    await new Promise((r) => setTimeout(r, 30));
  }
  assert.equal(started[0].stopped, false);
});

test('put to sleep by hand, it ignores arrivals until woken by hand', async () => {
  await keeper.listen();
  const s = session();
  await keeper.add({ session: s }, null);
  assert.equal((await keeper.sleep({ doc: s.doc }, null)).state, 'paused');
  assert.equal(started[0].stopped, true);
  assert.equal(keeper.watching.size, 0);
  keeper.tick();
  assert.equal(keeper.watching.size, 0);
  assert.equal((await keeper.wake({ doc: s.doc }, null)).state, 'starting');
});

test('purging deletes the files, and only adding by hand brings it back', async () => {
  await keeper.listen();
  const s = session();
  await keeper.add({ session: s }, null);
  const profile = keeper.profileOf(keeper.state.sessions[0]);
  assert.ok(fs.existsSync(profile));
  await keeper.purge({ doc: s.doc }, null);
  assert.ok(!fs.existsSync(profile));
  assert.equal(started[0].stopped, true);
  await assert.rejects(keeper.add({ session: s }, null), { code: 'purged' });
  await keeper.add({ session: s, again: true }, null);
  assert.equal(keeper.state.sessions.length, 1);
});

test('only so many run at once: the longest idle gives way, busy ones do not', async () => {
  keeper.limits.maxAwake = 2;
  await keeper.listen();
  const [a, b, c, d] = [session(), session(), session(), session()];
  await keeper.add({ session: a }, null);
  await keeper.add({ session: b }, null);
  started[0].on.status({ session: 'ready', peers: 1, heads: 'h' }); // a is busy
  await new Promise((r) => setTimeout(r, 5));
  await keeper.add({ session: c }, null);
  await until(() => started.length === 3, 'c starts');
  assert.deepEqual(started.map((p) => p.stopped), [false, true, false]);
  started[2].on.status({ session: 'ready', peers: 1, heads: 'h' });
  assert.equal((await keeper.add({ session: d }, null)).state, 'queued');
  assert.equal(started.length, 3);
});

test('a crashed peer is started again after a pause', async () => {
  await keeper.listen();
  await keeper.add({ session: session() }, null);
  started[0].on.exit(1);
  assert.equal(keeper.stateOf(keeper.state.sessions[0]), 'failing');
  keeper.tick();
  assert.equal(started.length, 1);
  [...keeper.retries.values()][0].at = 0;
  keeper.tick();
  assert.equal(started.length, 2);
});

test('state survives a restart: same link, sessions and pauses', async () => {
  await keeper.listen();
  const link = keeper.invite('a');
  const [s, p] = [session(), session()];
  await keeper.add({ session: s }, null);
  await keeper.add({ session: p }, null);
  await keeper.sleep({ doc: p.doc }, null);
  await keeper.close();
  assert.equal(fs.statSync(keeper.file).mode & 0o777, 0o600);
  started = [];
  keeper = await make();
  await keeper.listen();
  assert.deepEqual(started.map((x) => x.doc), [s.doc]);
  assert.equal((await (await page(link)).ask('list')).ok, true);
});

test('a changed document with nobody seen since is reported as such', async () => {
  await keeper.listen();
  await keeper.add({ session: session() }, null);
  const { on } = started[0];
  on.status({ session: 'ready', peers: 1, heads: 'h1' });
  await new Promise((r) => setTimeout(r, 5));
  on.status({ session: 'ready', peers: 0, heads: 'h2' });
  const [s] = (await keeper.list({}, null)).sessions;
  assert.ok(s.lastPeer < s.lastChange);
});

test('a peer that ran on its own is taken over with its profile', async () => {
  const profile = path.join(dir, 'old');
  fs.mkdirSync(profile);
  await keeper.listen();
  const s = session();
  const link = `https://x/#doc=${s.doc}&room=${s.room}&signal=${encodeURIComponent(url)}`;
  await assert.rejects(keeper.adopt({ link, profile: os.tmpdir() }), { code: 'bad' });
  await assert.rejects(keeper.adopt({ link, profile: dir }), { code: 'bad' });
  const r = await keeper.adopt({ link, profile, originPort: 5180, name: 'Old' });
  assert.equal(r.name, 'Old');
  assert.equal(keeper.profileOf(keeper.state.sessions[0]), profile);
});

test('env files read as systemd reads them: a link keeps its fragment', () => {
  const env = parseEnvFile('# a comment\nPEER_LINK=https://x/#doc=1&room=2\nQUOTED="a #b"\n\n#OFF=1\nPEER_PORT=5181\n');
  assert.deepEqual(env, { PEER_LINK: 'https://x/#doc=1&room=2', QUOTED: 'a #b', PEER_PORT: '5181' });
});

test('an owner list reply with many sessions does not crash (sealed payload past the spread limit)', async () => {
  // The sealed reply must travel through b64url, whose old single-spread form threw RangeError
  // above ~125 KB. Seed enough paused sessions that the owner's list reply clears that bar (and
  // stays under the signaling server's 256 KiB maxPayload), then confirm it is answered.
  await keeper.listen();
  const owner = await page(keeper.invite('owner', { owner: true }));
  const now = Date.now();
  for (let i = 0; i < 800; i++) {
    keeper.state.sessions.push({
      doc: `automerge:big${i}`,
      room: 'roomsecret0123456789',
      signal: url,
      name: `Kept ${i}`,
      by: [],
      added: now,
      awake: false,
      paused: true,
      woken: now,
      lastPeer: now - i,
      lastChange: 0,
      synced: false,
    });
  }
  keeper.save();
  // Fail fast if the bug returns: without the fix the keeper throws inside seal()/b64url() and
  // never publishes a reply, so the request would otherwise hang until the runner kills it.
  const reply = await Promise.race([
    owner.ask('list'),
    new Promise((_, rej) => setTimeout(() => rej(new Error('owner list never answered (large reply crashed seal/b64url)')), 10_000)),
  ]);
  assert.equal(reply.ok, true);
  assert.equal(reply.result.sessions.length, 800, 'every session is returned to the owner');
  assert.equal(reply.result.owner, true);
  assert.ok(!keeper.state.sessions.some((s) => s.awake), 'no seeded session was started or watched');
  assert.equal(started.length, 0, 'no fake peer was launched');
});
