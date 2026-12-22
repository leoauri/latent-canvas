#!/usr/bin/env node
// An always-on peer: serves the built app (dist/) and keeps it open in a headless browser joined to
// a session, so the session's document and files stay available to peers who join later, even when
// nobody else is online. Its storage (IndexedDB, OPFS) lives in a persistent browser profile.
//
//   npm run build
//   node scripts/peer.mjs '<invite link>'      or PEER_LINK='<invite link>'
//
// PEER_PORT (default 5180) is where it serves the app, on 127.0.0.1 only. PEER_PROFILE (default
// .peer/profile) is the browser profile; keep it, it is the peer's copy of the session. PEER_NAME is
// the name the others see (Session window, cursors, changes it publishes); unset, it keeps its own.
// PEER_ORIGIN_PORT (default PEER_PORT) is the port in the page's URL. The profile's storage belongs
// to that origin, so a second peer serving on another port can still open a profile made on 5180.
// Exits when the page or browser crashes, so a supervisor (systemd) restarts it.
// To keep many sessions, and let pages add them, run scripts/peers.mjs: it runs one of these for each
// (then the status also goes to it, every PEER_REPORT_MS (15000), and this exits when it goes away).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { preview } from 'vite';
import { chromium } from 'playwright';
import { parseLink, isLoopback } from '../live/net/link.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const link = process.argv[2] || process.env.PEER_LINK;
const port = Number(process.env.PEER_PORT) || 5180;
const originPort = Number(process.env.PEER_ORIGIN_PORT) || port;
const profile = path.resolve(ROOT, process.env.PEER_PROFILE || '.peer/profile');

const hash = link && link.slice(link.indexOf('#'));
if (!hash?.includes('doc=')) {
  console.error('usage: node scripts/peer.mjs <invite link with #doc=…&room=…&signal=…>');
  process.exit(2);
}

const log = (...a) => console.log(new Date().toISOString(), ...a);

const server = await preview({ root: ROOT, preview: { host: '127.0.0.1', port, strictPort: true } });
const ctx = await chromium.launchPersistentContext(profile, {
  headless: true,
  args: ['--autoplay-policy=no-user-gesture-required'],
});
// Chromium keeps pages from reaching this machine's own servers unless allowed to. Allowed only when the
// session's signaling server is one: otherwise a session has no business with what else runs here.
if (isLoopback(parseLink(hash)?.signal)) {
  for (const p of ['local-network-access', 'loopback-network']) await ctx.grantPermissions([p]).catch(() => {});
}
// The page lives at localhost:originPort; its requests are answered by this peer's server.
if (originPort !== port) {
  await ctx.route(`http://localhost:${originPort}/**`, async (route) => {
    const url = new URL(route.request().url());
    url.hostname = '127.0.0.1';
    url.port = String(port);
    await route.fulfill({ response: await route.fetch({ url: url.href }) });
  });
}
const exit = (code, why) => {
  log(why);
  process.exit(code);
};
let stopping = false;
ctx.on('close', () => stopping || exit(1, 'browser closed'));

// The name lives in the page's localStorage: set it before the page's code reads it.
if (process.env.PEER_NAME) await ctx.addInitScript((n) => localStorage.setItem('redaw.net.name', n), process.env.PEER_NAME);
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('console', (m) => log(`[${m.type()}]`, m.text()));
page.on('pageerror', (e) => log('[pageerror]', e.stack || e.message));
page.on('crash', () => exit(1, 'page crashed'));

// ?engine=off: sync the session and its files, but run no models and open no audio device.
// ?alwayson=1: tells other always-on peers what this is, so they don't keep each other awake.
await page.goto(`http://localhost:${originPort}/?engine=off&alwayson=1${hash}`);
log('joined', hash.replace(/room=[^&]+/, 'room=…'));

// What the peer is doing, once a minute: signaling connection, open and not-yet-open peers, session
// load state.
const readStatus = () =>
  page
    .evaluate(() => {
      const get = (p) => globalThis.__redaw?.runtime.loader.get(p);
      const room = get('net/room.js');
      const session = get('net/session.js');
      const blobs = get('net/blobs.js');
      const fetching = Object.values(blobs?.transfers.value ?? {}).filter((t) => t.state !== 'done');
      return {
        files: Object.keys(blobs?.index.value ?? {}).length,
        fetching: fetching.length,
        received: blobs?.stats.received,
        signal: room?.signalStatus.value,
        peers: room?.openPeers().length,
        connecting: Object.values(room?.peers.value ?? {}).filter((p) => p.state !== 'open').length,
        session: session?.status.value,
        name: session?.current.value?.name,
      };
    });
const status = () => readStatus().then((s) => log('status', JSON.stringify(s)), (e) => log('status failed', e.message));

// For scripts/peers.mjs: `peers` leaves out other always-on peers, and `heads` changes with the document.
if (process.send) {
  process.on('disconnect', () => exit(0, 'the service is gone'));
  const report = async () => {
    const s = await readStatus();
    const more = await page.evaluate(() => {
      const get = (p) => globalThis.__redaw?.runtime.loader.get(p);
      const others = get('net/presence.js')?.others.value ?? {};
      return {
        peers: (get('net/room.js')?.openPeers() ?? []).filter((id) => !others[id]?.state?.diag?.alwaysOn).length,
        heads: get('net/diag.js')?.report().heads.slice().sort().join(',') ?? '',
      };
    });
    if (process.connected) process.send({ type: 'status', status: { ...s, ...more } });
  };
  const every = Number(process.env.PEER_REPORT_MS) || 15000;
  const loop = () => report().catch((e) => log('report failed', e.message)).finally(() => setTimeout(loop, every));
  loop();
}

// Every peer's diagnostics (net/diag.js: do its edits reach the document, does it sync), and this
// page's own for comparison (heads that differ for long mean documents that don't converge).
const diag = () =>
  page
    .evaluate(() => {
      const get = (p) => globalThis.__redaw?.runtime.loader.get(p);
      const self = get('net/diag.js')?.report();
      const others = Object.entries(get('net/presence.js')?.others.value ?? {}).map(([id, p]) => ({ id: id.slice(0, 8), name: p.name, diag: p.state?.diag ?? null }));
      return { self, others };
    })
    .then(
      ({ self, others }) => {
        log('diag self', JSON.stringify(self));
        for (const p of others) log('diag', p.id, JSON.stringify(p.name), p.diag ? JSON.stringify(p.diag) : '(no report: older code or another client)');
      },
      (e) => log('diag failed', e.message),
    );
setTimeout(diag, 20000);
setInterval(diag, 60000);
setTimeout(status, 15000);
setInterval(status, 60000);

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    stopping = true;
    await ctx.close().catch(() => {});
    await server.close();
    process.exit(0);
  });
}
