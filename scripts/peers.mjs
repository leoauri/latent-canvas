#!/usr/bin/env node
// Always-on peers for many sessions: a service that keeps sessions online for whoever you give a peer
// link to, and the commands to manage it on the machine it runs on. See README › Always-on peer.
//
//   npm run build
//   node scripts/peers.mjs serve                 run the service (e.g. from systemd)
//   node scripts/peers.mjs invite <name>         a peer link, to paste into Session › Always-on peer
//        [--owner]                               its holder sees and manages everyone's sessions
//        [--max <n>]                             how many sessions they may add (default 10)
//   node scripts/peers.mjs people                who has a link
//   node scripts/peers.mjs revoke <name>         stop accepting someone's link (their sessions stay)
//
//   node scripts/peers.mjs list [--json]         sessions: state, size, last activity
//   node scripts/peers.mjs wake <session>        by name, or the start of its id
//   node scripts/peers.mjs sleep <session>       until it is woken by hand
//   node scripts/peers.mjs purge <session> [--yes]    delete its files from this machine
//   node scripts/peers.mjs adopt --env-file <file>    take over a session kept by scripts/peer.mjs on
//        [--name <name>]                         its own: its PEER_LINK, PEER_PROFILE, PEER_PORT and
//                                                PEER_ORIGIN_PORT. Stop that peer first.
//
// Environment (serve): PEERS_SIGNAL, the signaling server it is reached on (default: REDAW_SIGNAL_URL
// from .env); PEERS_DIR, its state and new profiles (default .peer/keeper; every command needs the
// same); PEERS_NAME, the name others see (default "always-on"); PEERS_SLEEP_AFTER_MIN (1440);
// PEERS_MAX_AWAKE (4); PEERS_MIN_FREE_MB (1024); PEERS_MAX_SESSIONS per person (10).
import { fork } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Keeper, Refusal, parseEnvFile } from './peerKeeper.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.resolve(ROOT, process.env.PEERS_DIR || '.peer/keeper');
const DAEMON = path.join(DIR, 'daemon.json');
const STOP_MS = 15000; // a peer that hasn't closed its browser by then is killed

const readEnv = (file) => (fs.existsSync(file) ? parseEnvFile(fs.readFileSync(file, 'utf8')) : {});
const num = (name, scale = 1) => (process.env[name] ? { value: Number(process.env[name]) * scale } : null);

// ---- service -----------------------------------------------------------------------------------

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = net.createServer().once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

/** Runs scripts/peer.mjs for one session. */
function startPeer(session, profile, on) {
  let child = null;
  let exited = false;
  let stopping = false;
  const exit = (code) => {
    if (exited) return;
    exited = true;
    on.exit(code);
  };
  const ready = (async () => {
    const port = await freePort();
    if (stopping) return exit(0);
    const { fragment } = await import('../live/net/link.js');
    child = fork(path.join(ROOT, 'scripts/peer.mjs'), [], {
      cwd: ROOT,
      // The link goes in the environment: arguments show in ps
      env: {
        ...process.env,
        PEER_LINK: '#' + fragment(session),
        PEER_PROFILE: profile,
        PEER_PORT: String(port),
        PEER_ORIGIN_PORT: String(session.originPort || 5180),
        PEER_NAME: process.env.PEERS_NAME || 'always-on',
      },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    const tag = `[${session.doc.slice(10, 16)}]`;
    for (const stream of [child.stdout, child.stderr]) {
      readline.createInterface({ input: stream }).on('line', (l) => console.log(tag, l));
    }
    child.on('message', (m) => m?.type === 'status' && on.status(m.status));
    child.on('error', () => exit(-1));
    child.on('exit', exit);
  })().catch((e) => {
    console.error('could not start a peer:', e.message);
    exit(-1);
  });
  return {
    async stop() {
      stopping = true;
      await ready;
      if (exited || !child) return;
      const gone = new Promise((resolve) => child.once('exit', resolve));
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), STOP_MS);
      await gone;
      clearTimeout(timer);
    },
  };
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function serve() {
  const old = fs.existsSync(DAEMON) && JSON.parse(fs.readFileSync(DAEMON, 'utf8'));
  if (old && alive(old.pid) && (await call('ping').catch(() => null))) throw new Refusal('running', `already running (pid ${old.pid})`);
  if (!fs.existsSync(path.join(ROOT, 'dist/index.html'))) throw new Refusal('build', 'no build to serve: run npm run build first');

  const log = (...a) => console.log(new Date().toISOString(), ...a);
  const limits = Object.fromEntries(
    Object.entries({
      sleepAfter: num('PEERS_SLEEP_AFTER_MIN', 60_000),
      maxAwake: num('PEERS_MAX_AWAKE'),
      minFree: num('PEERS_MIN_FREE_MB', 1024 ** 2),
      maxSessions: num('PEERS_MAX_SESSIONS'),
    })
      .filter(([, v]) => v)
      .map(([k, v]) => [k, v.value]),
  );
  if (Object.values(limits).some((v) => !(v >= 0))) throw new Refusal('bad', 'a PEERS_… limit is not a number');
  const signal = process.env.PEERS_SIGNAL || process.env.REDAW_SIGNAL_URL || readEnv(path.join(ROOT, '.env')).REDAW_SIGNAL_URL;
  const keeper = await new Keeper({ dir: DIR, profileRoot: path.join(ROOT, '.peer'), signal, startPeer, log, ...limits }).init();

  // Commands on this machine come in on a socket only this user can open. It lives in a short path:
  // socket paths are limited to ~100 characters.
  const sockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-peers-'));
  const sock = path.join(sockDir, 'sock');
  const ops = {
    ping: () => true,
    invite: ({ name, ...o }) => keeper.invite(name, o),
    revoke: ({ name }) => keeper.revoke(name),
    people: () => keeper.state.people.map(({ token, ...p }) => ({ ...p, sessions: keeper.state.sessions.filter((s) => s.by.includes(p.id)).length })),
    ...Object.fromEntries(['list', 'wake', 'sleep', 'purge', 'adopt'].map((op) => [op, (args) => keeper[op](args, null)])),
  };
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    try {
      const { op, args = {} } = JSON.parse(body);
      if (!Object.hasOwn(ops, op)) throw new Refusal('bad', `unknown command ${op}`);
      res.end(JSON.stringify({ result: (await ops[op](args)) ?? null }));
    } catch (e) {
      if (!(e instanceof Refusal)) log(e.stack);
      res.end(JSON.stringify({ error: e.message }));
    }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(sock, resolve));
  fs.writeFileSync(DAEMON, JSON.stringify({ pid: process.pid, sock }), { mode: 0o600 });

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    log('stopping');
    server.close();
    await keeper.close();
    fs.rmSync(sockDir, { recursive: true, force: true });
    fs.rmSync(DAEMON, { force: true });
    process.exit(0);
  };
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, stop);
  await keeper.listen();
  log(`keeping ${keeper.state.sessions.length} session(s) for ${keeper.state.people.filter((p) => !p.revoked).length} people`);
}

// ---- commands ----------------------------------------------------------------------------------

function call(op, args) {
  return new Promise((resolve, reject) => {
    const down = () => reject(new Refusal('down', `the service is not running (node scripts/peers.mjs serve; PEERS_DIR=${DIR})`));
    if (!fs.existsSync(DAEMON)) return down();
    const { sock } = JSON.parse(fs.readFileSync(DAEMON, 'utf8'));
    const req = http.request({ socketPath: sock, method: 'POST' }, async (res) => {
      let body = '';
      for await (const c of res) body += c;
      const { result, error } = JSON.parse(body);
      error ? reject(new Refusal('failed', error)) : resolve(result);
    });
    req.on('error', down);
    req.end(JSON.stringify({ op, args }));
  });
}

const size = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`);
const ago = (t) => {
  if (!t) return 'never';
  const m = Math.round((Date.now() - t) / 60_000);
  return m < 1 ? 'now' : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};

function table(rows) {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i]).length)));
  for (const r of rows) console.log(r.map((c, i) => String(c).padEnd(widths[i])).join('  ').trimEnd());
}

/** The one session a name or the start of an id means. */
async function pick(ref) {
  if (!ref) throw new Refusal('bad', 'which session? Give its name or the start of its id.');
  const { sessions } = await call('list');
  const id = ref.replace(/^automerge:/, '');
  const byName = sessions.filter((s) => s.name === ref);
  const hits = byName.length ? byName : sessions.filter((s) => s.doc.slice(10).startsWith(id));
  if (hits.length !== 1) throw new Refusal('bad', hits.length ? `several sessions match ${ref}; use the id` : `no session matches ${ref}`);
  return hits[0];
}

async function main() {
  const { values: o, positionals } = parseArgs({
    allowPositionals: true,
    options: { owner: { type: 'boolean' }, max: { type: 'string' }, json: { type: 'boolean' }, yes: { type: 'boolean' }, name: { type: 'string' }, 'env-file': { type: 'string' } },
  });
  const [cmd, ref] = positionals;
  switch (cmd) {
    case 'serve':
      return serve();
    case 'invite': {
      const maxSessions = o.max === undefined ? undefined : Number(o.max);
      if (maxSessions !== undefined && !(Number.isInteger(maxSessions) && maxSessions > 0)) throw new Refusal('bad', '--max takes a whole number');
      console.log(await call('invite', { name: ref, owner: !!o.owner, maxSessions }));
      console.error('Shown only once. Paste it into Session › Always-on peer. Whoever has it can add sessions here in this name.');
      return;
    }
    case 'revoke':
      await call('revoke', { name: ref });
      return console.log(`${ref}'s link no longer works.`);
    case 'people': {
      const people = await call('people');
      return table([['NAME', 'SESSIONS', 'MAX', 'LINK'], ...people.map((p) => [p.name, p.sessions, p.owner ? 'owner' : p.maxSessions ?? 'default', p.revoked ? 'revoked' : 'valid'])]);
    }
    case 'list': {
      const l = await call('list');
      if (o.json) return console.log(JSON.stringify(l, null, 2));
      table([
        ['ID', 'NAME', 'STATE', 'OTHERS', 'LAST SEEN', 'SIZE', 'ADDED BY'],
        ...l.sessions.map((s) => [s.doc.slice(10, 18), s.name, s.state + (s.synced ? '' : ' (no copy yet)'), s.peers, ago(s.lastPeer), size(s.size), s.by.join(', ') || '-']),
      ]);
      return console.log(`\n${size(l.free)} free on disk${l.free < l.minFree ? `: too little to take new sessions (needs ${size(l.minFree)})` : ''}`);
    }
    case 'wake':
    case 'sleep': {
      const s = await pick(ref);
      const r = await call(cmd, { doc: s.doc });
      return console.log(`${s.name}: ${r.state}`);
    }
    case 'purge': {
      const s = await pick(ref);
      if (!o.yes) {
        console.log(`This deletes ${s.name} (${size(s.size)}) from this machine. Someone else was last connected: ${ago(s.lastPeer)}.`);
        if (s.synced && s.lastPeer < s.lastChange) console.log('Nobody has been connected since its last change: this may be the only full copy.');
        if (!process.stdin.isTTY) throw new Refusal('bad', 'add --yes to purge it');
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
        const answer = await rl.question('Purge it? [y/N] ');
        rl.close();
        if (!/^y(es)?$/i.test(answer.trim())) return console.log('Kept.');
      }
      await call('purge', { doc: s.doc });
      return console.log(`${s.name} is purged.`);
    }
    case 'adopt': {
      if (!o['env-file'] || !fs.existsSync(o['env-file'])) throw new Refusal('bad', 'give the peer\'s --env-file');
      const env = readEnv(o['env-file']);
      const r = await call('adopt', {
        link: env.PEER_LINK,
        profile: path.resolve(ROOT, env.PEER_PROFILE || '.peer/profile'),
        originPort: Number(env.PEER_ORIGIN_PORT || env.PEER_PORT) || 5180,
        name: o.name,
      });
      return console.log(`${r.name}: ${r.state}`);
    }
    default:
      console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\nimport ')[0].replace(/^#!.*\n/, '').replace(/^\/\/ ?/gm, ''));
      process.exitCode = cmd ? 2 : 0;
  }
}

main().catch((e) => {
  console.error(e instanceof Refusal ? e.message : e);
  process.exit(1);
});
