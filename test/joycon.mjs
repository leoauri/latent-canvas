#!/usr/bin/env node
// The Joy-Con module in a real browser with made-up controllers (test/fixtures/joycon.mjs): connecting from
// the window, what other code gets, measuring at rest, reloads of the module, controllers that go or don't answer.
//
//   npm test, or on its own: node test/joycon.mjs        (its own rig on port 5307)
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { MEMORY, report, fakeHid } from './fixtures/joycon.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = { ...process.env, E2E_PORT: '5307', REDAW_SIGNAL_URL: '', REDAW_MODULE_DIRS: 'modules' };
const rig = async (...a) => (await promisify(execFile)(process.execPath, [path.join(ROOT, 'scripts/e2e.mjs'), ...a], { env, cwd: ROOT, maxBuffer: 1e8 })).stdout.trim();
const t0 = Date.now();
const step = (s) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(3)}s] ${s}`);
const fail = (what, got) => {
  throw new Error(`${what}; got: ${JSON.stringify(got)}`);
};
const PRELUDE = `
  const { vfs, loader } = __redaw.runtime, L = (p) => loader.get(p), J = L('modules/joycon/controllers.js');
  const tool = async (name, input = {}) => { const r = await L('chat/tools.js').runTool({ id: 't', name, input }, {}); if (r.is_error) throw new Error(r.content); return r.content; };
  const until = async (fn, ms = 10000) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 30))) { const v = await fn(); if (v) return v; } throw new Error('timed out: ' + fn); };
  const live = () => L('modules/joycon/controllers.js').controllers.value.filter((c) => c.status.value.state === 'live');
`;
async function run(body) {
  const r = JSON.parse(await rig('A', 'eval', `async () => { ${PRELUDE} try { return JSON.stringify({ value: await (async () => { ${body} })() }) } catch (e) { return JSON.stringify({ error: String(e?.stack || e) }) } }`));
  if (r.error) throw new Error(r.error);
  return r.value;
}

const REPORTS = {
  left: [...report({ left: true, x: 3072, y: 1024, buttons: [0, 0, 0x02], accel: [2023, 3724, 5599], gyro: [541, -458, 194] })], // as the biased one read, lying still
  right: [...report({ left: false, buttons: [0x08, 0, 0], accel: [311, -61, -3875] })],
};

async function main() {
  await rig('A', 'goto');
  const ready = JSON.parse(await rig('A', 'wait', `() => { const L = (p) => __redaw.runtime.loader.get(p); return L('net/session.js')?.status.value === 'ready' && L('net/modules.js').library.value?.length > 0; }`, '20000'));
  if (!ready.ok) fail('the page is not ready', ready);
  await run(`(${fakeHid})(${JSON.stringify({ memory: MEMORY, reports: REPORTS })}); localStorage.removeItem('redaw.joycon.rest'); await tool('add_module', { id: 'joycon' }); await tool('apply_changes', { label: 'joycon' });`);
  await rig('A', 'click', '.joycon-pill');
  await rig('A', 'click', 'text=Connect a controller');
  await rig('A', 'click', 'text=Connect a controller');
  const got = await run(`
    await until(() => live().length === 2);
    const l = J.controller('left'), r = J.controller('right');
    await until(() => l.state.value && r.state.value);
    let n = 0;
    const off = J.onReport(() => n++);
    await until(() => n > 10);
    off();
    const at = n;
    await new Promise((r) => setTimeout(r, 100));
    return { ids: [l.id, r.id], missing: [l.missing, r.missing].flat(), left: l.state.value, right: r.state.value, stopped: n === at, pill: document.querySelector('.joycon-pill').textContent };`);
  if (got.ids.join() !== 'left-000011,right-000022' || got.missing.length || !got.stopped || got.pill !== 'Joy-Cons 2') fail('connecting', got);
  if (Math.abs(got.left.stick.x - 0.5) > 0.01 || !got.left.buttons.up || !got.right.buttons.a || got.left.samples.length !== 2 || got.left.accelFromRest) fail('the reports', got);
  step('two controllers connected from the window');

  await rig('A', 'click', '[data-joycon="left-000011"] button:text("Measure at rest")');
  const rest = await run(`
    const l = J.controller('left');
    await until(() => l.rest.value && l.state.value.accelFromRest);
    await until(() => document.querySelector('[data-joycon="left-000011"] .net-warn'));
    return { state: l.state.value, g: l.rest.value.g, warning: document.querySelector('[data-joycon="left-000011"] .net-warn').textContent };`);
  if (Math.hypot(...rest.state.gyro) > 0.01 || Math.hypot(...rest.state.accelFromRest) > 0.001 || Math.abs(rest.g - 1.71) > 0.03 || !/tilt/.test(rest.warning)) fail('measuring at rest', rest);
  console.log(await rig('A', 'screenshot'));
  step('measured at rest: drift gone, biased accelerometer pointed out');

  const reloaded = await run(`
    const old = J.controller('left'), src = vfs.readCommitted('modules/joycon/controllers.js');
    vfs.overlay().write('modules/joycon/controllers.js', src + '\\n// changed\\n');
    await tool('apply_changes', { label: 'edit' });
    await until(() => live().length === 2 && !live().includes(old));
    const kept = !!L('modules/joycon/controllers.js').controller('left').rest.value;
    const after = joycons.map((d) => [d.opens, d.listening, d.opened]);
    await tool('revert_applied');
    await until(() => live().length === 2);
    return { kept, after, reverted: joycons.map((d) => [d.opens, d.listening, d.opened]) };`);
  const once = JSON.stringify([[1, 1, true], [1, 1, true]]);
  if (!reloaded.kept || JSON.stringify(reloaded.after) !== once || JSON.stringify(reloaded.reverted) !== once) fail('a reload hands the devices over', reloaded);
  step('a reload of the module keeps the controllers, and their rest');

  const lost = await run(`
    const l = J.controller('left'), [device] = joycons;
    const event = (type) => navigator.hid.dispatchEvent(Object.assign(new Event(type), { device }));
    event('disconnect');
    const gone = J.controller('left') === null && l.state.value === null;
    device.silent = true;
    event('connect');
    const c = await until(() => J.controllers.value.find((c) => c.side === 'left' && c.status.value.state === 'error'));
    const error = c.status.value.message, right = !!J.controller('right')?.state.value;
    device.silent = false;
    await until(() => [...document.querySelectorAll('[data-window-kind=joycon] button')].find((b) => b.textContent === 'Try again')).then((b) => b.click());
    await until(() => J.controller('left')?.state.value);
    return { gone, error, right };`);
  if (!lost.gone || !/wake/.test(lost.error) || !lost.right) fail('a controller that goes, and one that does not answer', lost);
  step('one that goes is gone, one that does not answer says so, and can be tried again');

  const stuck = await run(`
    const [device] = joycons;
    const event = (type) => navigator.hid.dispatchEvent(Object.assign(new Event(type), { device }));
    event('disconnect');
    device.stuck = 2;
    event('connect');
    const missing = (await until(() => J.controller('left'))).missing;
    event('disconnect');
    device.stuck = Infinity;
    event('connect');
    const error = (await until(() => J.controllers.value.find((c) => c.side === 'left' && c.status.value.state === 'error'))).status.value.message;
    device.stuck = 0;
    await until(() => [...document.querySelectorAll('[data-window-kind=joycon] button')].find((b) => b.textContent === 'Try again')).then((b) => b.click());
    await until(() => J.controller('left')?.state.value);
    return { missing, error };`);
  if (stuck.missing.length || !/stuck \(Failed to write the report\)/.test(stuck.error)) fail('a stalled link', stuck);
  step('writes that fail are tried again, and a link that stays stuck says so');

  const removed = await run(`
    await tool('remove_module', { id: 'joycon' });
    await tool('apply_changes', { label: 'remove' });
    await until(() => !document.querySelector('.joycon-pill') && joycons.every((d) => !d.opened));
    return joycons.map((d) => d.listening);`);
  if (removed.some(Boolean)) fail('removing lets go of the devices', removed);
  const errors = JSON.parse(await rig('A', 'console')).filter((l) => /\[(pageerror|error)\]/.test(l));
  if (errors.length) fail('errors in the page', errors);
  step('removing the module closes them');
}

let failed = false;
try {
  await rig('down');
  await rig('up');
  await main();
  step('PASS');
} catch (e) {
  failed = true;
  console.error(`FAIL: ${e.stack}`);
} finally {
  await rig('down').catch(() => {});
}
process.exit(failed ? 1 : 0);
