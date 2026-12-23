#!/usr/bin/env node
// The always-on peer end to end, with real browsers: a page sets it up and creates a session; its
// creator leaves and somebody else gets the session from the always-on peer alone; it falls asleep,
// wakes for the next arrival, is paused and purged from the Session window. Takes under a minute.
//
//   npm test, or on its own: npm run build && node test/alwayson.mjs
//
// Uses its own rig (port 5299) and a temporary folder for the service.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const run = promisify(execFile);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alwayson-e2e-'));
const env = { ...process.env, E2E_PORT: '5299', REDAW_SIGNAL_URL: '', PEERS_DIR: dir, PEERS_SIGNAL: 'ws://localhost:5299/__live/signal', PEERS_SLEEP_AFTER_MIN: '0.15', PEER_REPORT_MS: '500', PEERS_MIN_FREE_MB: '100' };
const node = async (script, ...args) => (await run(process.execPath, [path.join(ROOT, script), ...args], { env, cwd: ROOT })).stdout.trim();
const rig = (...a) => node('scripts/e2e.mjs', ...a);
const peers = (...a) => node('scripts/peers.mjs', ...a);
const t0 = Date.now();
const step = (s) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(3)}s] ${s}`);

async function wait(tab, js, ms = 30000) {
  const r = JSON.parse(await rig(tab, 'wait', js, String(ms)));
  if (!r.ok) throw new Error(`${tab}: timed out on ${js}; last: ${JSON.stringify(r.last)}`);
  return r.value;
}
const L = (p) => `__redaw.runtime.loader.get('${p}')`;
const S = L('net/session.js');
const kept = async () => JSON.parse(await peers('list', '--json')).sessions;
async function until(what, fn, ms = 60000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 300))) if (await fn()) return step(what);
  throw new Error(`timed out: ${what}; sessions: ${JSON.stringify(await kept())}`);
}
const ready = `() => ${S}?.status.value === 'ready'`;
const change = `() => ${S}.handle.value?.doc()?.state?.probe?.n === 1`; // something in the document, whatever the page does with it
const openWindow = async (tab) => {
  await rig(tab, 'click', 'button[title^=Session]');
  await wait(tab, `() => !!document.querySelector('.net-always-on')`);
};

let service;
let failed = false;
const log = fs.openSync(path.join(dir, 'service.log'), 'a');
try {
  await rig('down'); // one left by an interrupted run would serve an old copy of live/
  step(JSON.parse(await rig('up')).url);
  service = spawn(process.execPath, [path.join(ROOT, 'scripts/peers.mjs'), 'serve'], { env, cwd: ROOT, stdio: ['ignore', log, log] });
  await until('service is up', () => peers('list').then(() => true, () => false), 15000);

  await rig('A', 'goto');
  await wait('A', ready);
  await openWindow('A');
  await rig('A', 'fill', 'input[placeholder="Paste a peer link"]', await peers('invite', 'tester', '--owner'));
  await rig('A', 'click', '.net-always-on button');
  await wait('A', `() => !!${L('net/alwaysOn.js')}.listing.value`);
  step('A set up the always-on peer');
  if ((await kept()).length) throw new Error('sessions from before the setup must not be added');

  await rig('A', 'eval', `() => ${S}.create({ name: 'Kept' }).then(() => true)`);
  await wait('A', `() => ${S}.current.value.alwaysOn === 'added'`);
  await until('A new session was added by itself and synced', async () => (await kept()).some((s) => s.name === 'Kept' && s.state === 'active' && s.synced));
  await rig('A', 'eval', `() => { ${S}.handle.value.change((d) => { d.state.probe = { n: 1 }; }); return true; }`);
  await wait('A', change);
  const hash = JSON.parse(JSON.stringify(await rig('A', 'eval', '() => location.hash')));
  await until('its change was seen', async () => (await kept())[0].lastChange > 0);
  await new Promise((r) => setTimeout(r, 3000));
  console.log(await rig('A', 'screenshot'));
  await rig('A', 'close');

  await rig('B', 'goto', hash);
  await wait('B', ready);
  await wait('B', change);
  step('B got the session with A gone');
  await rig('B', 'close');

  await until('it fell asleep', async () => (await kept())[0].state === 'asleep', 40000);
  await rig('C', 'goto', hash);
  await wait('C', ready, 60000);
  await wait('C', change);
  step('C woke it and got the session');

  await openWindow('C');
  await rig('C', 'fill', 'input[placeholder="Paste a peer link"]', await peers('invite', 'other owner', '--owner'));
  await rig('C', 'click', '.net-always-on button');
  await wait('C', `() => !!document.querySelector('[data-always-on]')`);
  await rig('C', 'click', '[data-always-on] button:text("Sleep")');
  await until('C put it to sleep by hand', async () => (await kept())[0].state === 'paused');
  await wait('C', `() => /Paused/.test(document.querySelector('[data-always-on]').innerText)`);
  await rig('C', 'click', '[data-always-on] button:text("Purge")');
  console.log(await rig('C', 'screenshot'));
  await rig('C', 'click', '[data-always-on] .net-danger-btn');
  await until('C purged it', async () => !(await kept()).length);
  if (fs.readdirSync(path.join(dir, 'profiles')).length) throw new Error('the profile is still on disk');

  const errors = (await rig('C', 'console')).split('\n').filter((l) => /\[(pageerror|error)\]/.test(l));
  if (errors.length) throw new Error(`errors in C: ${errors.join('\n')}`);
  step('PASS');
} catch (e) {
  failed = true;
  console.error(`FAIL: ${e.message}\nservice log: ${path.join(dir, 'service.log')}`);
} finally {
  if (service) {
    const gone = new Promise((r) => service.once('exit', r));
    service.kill('SIGTERM');
    await gone;
  }
  await rig('down').catch(() => {});
  if (!failed) fs.rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
