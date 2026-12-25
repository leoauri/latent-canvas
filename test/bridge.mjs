#!/usr/bin/env node
// The debug bridge (/__live/db, /__live/ls, /__live/tabs) with two tabs open: listing them, and asking one.
//
//   npm test, or on its own: node test/bridge.mjs        (a few seconds; its own rig on port 5309)
import { execFile } from 'node:child_process';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = { ...process.env, E2E_PORT: '5309', REDAW_SIGNAL_URL: '' };
const rig = async (...a) => (await promisify(execFile)(process.execPath, [path.join(ROOT, 'scripts/e2e.mjs'), ...a], { env, cwd: ROOT, maxBuffer: 1e8 })).stdout.trim();
const get = async (p) => {
  const r = await fetch(`http://localhost:5309/__live/${p}`, { headers: { 'x-redaw': '1' } });
  return { status: r.status, tab: r.headers.get('x-redaw-tab'), body: await r.json() };
};

let failed = false;
try {
  await rig('down');
  await rig('up');
  for (const tab of ['A', 'B']) {
    await rig(tab, 'goto');
    const r = JSON.parse(await rig(tab, 'wait', `() => __redaw.runtime.loader.get('net/session.js')?.status.value === 'ready' && location.hash.includes('doc=')`, '20000'));
    assert.ok(r.ok, `${tab} is ready`);
    await rig(tab, 'eval', `() => new Promise((done, fail) => {
      localStorage.setItem('bridge.test', '"${tab}"');
      const open = indexedDB.open('redaw');
      open.onerror = () => fail(open.error);
      open.onsuccess = () => {
        const t = open.result.transaction('kv', 'readwrite');
        t.objectStore('kv').put('${tab}', 'bridge.test');
        t.oncomplete = () => (open.result.close(), done('ok'));
        t.onerror = () => fail(t.error);
      };
    })`);
  }
  const { body: tabs } = await get('tabs');
  assert.equal(tabs.length, 2);
  assert.notEqual(tabs[0].tab, tabs[1].tab);
  assert.ok(tabs.every((t) => t.doc?.startsWith('automerge:') && !JSON.stringify(t).includes('room=')), 'the document, without the room secret');
  console.log('lists the tabs');

  const seen = [];
  for (const t of tabs) {
    for (const want of [t.tab, t.doc, t.doc.replace('automerge:', '')]) {
      const r = await get(`ls/bridge.test?tab=${encodeURIComponent(want)}`);
      assert.equal(r.status, 200);
      assert.equal(r.tab, t.tab);
      if (want === t.tab) seen.push(r.body);
    }
    const doc = await get(`db/redaw/kv/bridge.test?tab=${t.tab}`);
    assert.deepEqual([doc.status, doc.tab, doc.body], [200, t.tab, seen.at(-1)]);
  }
  assert.deepEqual(seen.sort(), ['A', 'B']);
  console.log('each tab answers for itself, by id and by document');

  const both = await get(`ls?tab=${tabs[0].browser}`);
  assert.deepEqual([both.status, both.body.tabs.length], [409, 2]);
  const none = await get('ls?tab=nosuch');
  assert.deepEqual([none.status, none.body.tabs.length], [404, 2]);
  assert.equal((await get('ls/bridge.test')).status, 200);
  console.log('an ambiguous or unknown tab is refused with the list; without one, any tab answers\nPASS');
} catch (e) {
  failed = true;
  console.error(`FAIL: ${e.stack}`);
} finally {
  await rig('down').catch(() => {});
}
process.exit(failed ? 1 : 0);
