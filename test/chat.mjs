#!/usr/bin/env node
// The agent window in a real browser, with the real mouse: its header when the window is narrow, and assets and folders
// dragged onto it from the Assets window.
//
//   npm test, or on its own: node test/chat.mjs        (its own rig on port 5387)
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = { ...process.env, E2E_PORT: '5387', REDAW_SIGNAL_URL: '', REDAW_MODULE_DIRS: 'modules' };
const rig = async (...a) => (await promisify(execFile)(process.execPath, [path.join(ROOT, 'scripts/e2e.mjs'), ...a.map(String)], { env, cwd: ROOT, maxBuffer: 1e8 })).stdout.trim();
const t0 = Date.now();
const step = (s) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(3)}s] ${s}`);
const fail = (what, got) => {
  throw new Error(`${what}; got: ${JSON.stringify(got)}`);
};
const PRELUDE = `
  const L = (p) => __redaw.runtime.loader.get(p);
  const V = L('app/canvas/view.js'), I = L('app/canvas/items.js'), W = L('ui/windows.js'), C = L('chat/store.js'), blobs = L('net/blobs.js');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const win = () => W.findWindow('chat'), chatEl = () => document.querySelector('.chat'), row = () => document.querySelector('.chat-header-row');
  const session = () => C.getSession(win().sessionId), area = () => document.querySelector('.chat-composer textarea');
  const center = (el) => { const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; };
  const button = (text) => [...row().querySelectorAll('button')].find((b) => b.textContent === text);
  const hit = (el) => { const at = document.elementFromPoint(...center(el)); return !!at && el.contains(at); };
`;
const run = async (body) => {
  const r = JSON.parse(await rig('A', 'eval', `async () => { ${PRELUDE} try { return JSON.stringify({ value: await (async () => { ${body} })() }) } catch (e) { return JSON.stringify({ error: String(e?.stack || e) }) } }`));
  if (r.error) throw new Error(r.error);
  return r.value;
};
const all = (what, got) => {
  const wrong = Object.keys(got).filter((k) => got[k] !== true);
  if (wrong.length) fail(`${what}: ${wrong.join(', ')}`, got);
};
const mouse = (...a) => rig('A', 'mouse', ...a);
const shot = async (what) => step(`${what}: ${await rig('A', 'screenshot')}`);

/** Drags with the mouse between two points; `over` runs before it is let go. */
async function drag(from, to, over) {
  await mouse('move', ...from);
  await mouse('down');
  await mouse('move', (from[0] + to[0]) / 2, (from[1] + to[1]) / 2);
  await mouse('move', ...to);
  await over?.();
  await mouse('up');
  await run('await sleep(100);');
}

async function header() {
  const at = await run(`
    W.updateWindow(win().id, { rect: { x: 700, y: 60, w: 280, h: 500 } });
    await sleep(100);
    globalThis.viewBefore = JSON.stringify(V.view.value);
    return { row: center(row()), hidden: !hit(button('New')), fade: row().className };`);
  if (!at.hidden || !at.fade.includes('chat-more-right') || at.fade.includes('chat-more-left')) fail('a narrow header has more at its right', at);
  await shot('the narrow header');
  await mouse('move', ...at.row);
  await mouse('wheel', 0, 60);
  const between = await run(`await sleep(100); return row().className;`);
  if (!between.includes('chat-more-left') || !between.includes('chat-more-right')) fail('scrolled halfway', between);
  await shot('scrolled halfway');
  await mouse('wheel', 0, 1000); // a mouse wheel
  all('the end of the header', await run(`
    await sleep(100);
    return {
      history: hit(button('History')),
      last: hit(button('New')),
      fade: row().classList.contains('chat-more-left') && !row().classList.contains('chat-more-right'),
      canvasStays: JSON.stringify(V.view.value) === viewBefore,
      pageStays: scrollX === 0 && scrollY === 0 && visualViewport.scale === 1,
    };`));
  await shot('scrolled to the end');
  await mouse('wheel', -1000, 0); // a trackpad
  const back = await run(`await sleep(100); return row().scrollLeft;`);
  if (back !== 0) fail('a trackpad scrolls back', back);
  await mouse('wheel', 0, 1000);
  const history = await run(`await sleep(100); return center(button('History'));`);
  await mouse('move', ...history);
  await mouse('down');
  await mouse('up');
  all('History', await run(`
    await sleep(100);
    const list = document.querySelector('.chat-history'), r = { opens: !!list };
    r.whole = list.getBoundingClientRect().width > 240 && !row().contains(list);
    button('History').click();
    await sleep(50);
    W.updateWindow(win().id, { rect: { x: 700, y: 60, w: 600, h: 500 } });
    await sleep(100);
    r.noFadeWhenWide = row().className === 'chat-header-row';
    W.updateWindow(win().id, { rect: { x: 700, y: 60, w: 280, h: 500 } });
    await sleep(100);
    r.fadeAgain = row().classList.contains('chat-more-right');
    row().scrollLeft = 0;
    return r;`));
  step('a narrow header scrolls with wheel and trackpad, and History opens from it');

  await run(`C.chat.model.value = 'some-model'; W.updateWindow(win().id, { rect: { x: 600, y: 60, w: 500, h: 500 } }); await sleep(100);`);
  for (const [what, el] of [['title', '.chat .window-title'], ['model name', '.chat-model']]) {
    const from = await run(`return center(document.querySelector('${el}'));`);
    const was = await run(`return win().rect;`);
    await drag(from, [from[0] - 80, from[1] + 40]);
    const is = await run(`return win().rect;`);
    if (is.x !== was.x - 80 || is.y !== was.y + 40) fail(`dragging the window by the ${what}`, { was, is });
  }
  step('the header still drags the window');
}

async function references() {
  await run(`
    globalThis.drops = [];
    I.addCanvasItem('catcher', { bounds: () => [], onDrop: (d) => (drops.push(d.asset), true) });
    for (const [text, name, folder] of [['one', '1.wav', 'drums/kicks'], ['two', '1.wav', 'drums/snares'], ['odd', 'a "b".wav']]) await blobs.put(new Blob([text]), { name, folder });
    W.updateWindow(win().id, { rect: { x: 700, y: 60, w: 380, h: 500 } });
    W.openWindow('assets', {}, { rect: { x: 40, y: 60, w: 420, h: 640 } });
    area().focus();
    area().value = 'make  louder';
    area().dispatchEvent(new Event('input', { bubbles: true }));
    area().setSelectionRange(5, 5);
    await sleep(300);`);
  const idOf = (name, folder) => run(`return Object.entries(blobs.index.value).find(([, e]) => e.name === ${JSON.stringify(name)} && e.folder === ${JSON.stringify(folder)})[0].slice(0, 15);`);
  const snare = await idOf('1.wav', 'drums/snares'), odd = await idOf('a "b".wav', null);
  const rowOf = (id) => run(`return center([...document.querySelectorAll('.net-asset')].find((li) => li.textContent.includes('${id.slice(7)}')).querySelector('.net-asset-name'));`);
  const folderRow = () => run(`return center([...document.querySelectorAll('.net-asset-folder > button')].find((b) => b.textContent.includes('drums/kicks')));`);
  const chat = () => run(`return center(document.querySelector('.chat-list'));`);
  const text = () => run(`return area().value === session().composerText.value ? area().value : { shown: area().value, kept: session().composerText.value };`);

  await drag(await rowOf(snare), await chat(), async () => {
    if (!(await run(`await sleep(50); return chatEl().classList.contains('chat-drop');`))) fail('no highlight while dragging over the window');
    await shot('an asset over the agent window');
  });
  const one = `make [asset "drums/snares/1.wav" ${snare}] louder`;
  if ((await text()) !== one) fail('an asset at the caret', await text());
  all('after the drop', await run(`return {
    highlightGone: !chatEl().classList.contains('chat-drop'),
    focus: document.activeElement === area(),
    caret: area().selectionStart === ${one.length - ' louder'.length},
  };`));

  await drag(await folderRow(), await chat());
  const two = one.replace(' louder', ' [asset folder "drums/kicks"] louder');
  if ((await text()) !== two) fail('a folder after it', await text());
  if (!(await run(`return !!document.querySelector('.net-asset-folder > button[aria-expanded=true]');`))) fail('dragging a folder closed it');

  await run(`area().setSelectionRange(1e4, 1e4); area().blur(); W.updateWindow(win().id, { collapsed: true }); await sleep(100);`);
  await drag(await rowOf(odd), await run(`return center(document.querySelector('.chat .window-title'));`));
  const three = `${two} [asset "a \\"b\\".wav" ${odd}] `;
  if ((await text()) !== three) fail('an asset on the collapsed window', await text());
  step('assets and folders dragged onto the agent window are referred to at the caret');

  all('elsewhere', await run(`return { nothingOnTheCanvas: drops.length === 0 };`));
  await drag(await folderRow(), [600, 750], async () => {
    if (await run(`return !!document.querySelector('.chat-drop');`)) fail('highlight without being over the window');
  });
  await drag(await folderRow(), await run(`return center(document.querySelector('.net-assets'));`));
  all('a folder elsewhere', await run(`return { canvas: drops.length === 0, noMessage: !document.body.innerText.includes('Nothing on the canvas takes'), assets: Object.keys(blobs.index.value).length === 3 && !document.querySelector('.net-error') };`));
  await drag(await rowOf(snare), [600, 750]);
  all('an asset on the canvas', await run(`return { taken: drops.length === 1 && drops[0].name === '1.wav' && drops[0].hash.startsWith('${snare}') };`));
  step('the canvas gets assets dropped on it, and nothing from drops on the window or of folders');

  all('queued', await run(`
    session().running.value = true;
    await sleep(50);
    document.querySelector('.chat-composer').requestSubmit();
    await sleep(50);
    const r = { whole: C.queueOf(session()).value[0] === ${JSON.stringify(three.trim())}, emptied: area().value === '' };
    C.queueOf(session()).value = [];
    session().running.value = false;
    return r;`));
  step('a queued message keeps its references');
}

let failed = false;
try {
  await rig('down');
  await rig('up');
  await rig('A', 'goto');
  const r = JSON.parse(await rig('A', 'wait', `() => __redaw.runtime.loader.get('net/session.js')?.status.value === 'ready' && !!document.querySelector('.chat-header-row')`, '20000'));
  if (!r.ok) fail('the page is not ready', r);
  await header();
  await references();
  const errors = JSON.parse(await rig('A', 'console')).filter((l) => /\[(pageerror|error)\]|canvas item/.test(l));
  if (errors.length) fail('errors', errors);
  step('PASS');
} catch (e) {
  failed = true;
  console.error(`FAIL: ${e.stack}`);
  await shot('at the failure').catch(() => {});
} finally {
  await rig('down').catch(() => {});
}
process.exit(failed ? 1 : 0);
