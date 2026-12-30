// View mode: this page is an exported session put on a web server (live/net/transfer.js makes the export). Its index.html
// says where the session is: <meta name="redaw-session" content="session/">. Such a page runs normally, but on a copy: nothing it does
// is stored or sent, and everything it needs comes from the files next to it. Imported first by boot.js, since the rest of the
// page finds the browser's storage as it is left here.
//
// Storage is taken out of reach because an export may share its address with other exports, or with an instance someone
// works on. This keeps honest code apart; it is no protection from code that wants to get there.
import { signal } from '@preact/signals';

const at = document.querySelector('meta[name="redaw-session"]')?.content;

/** Where the session's files are (an absolute URL, ending in /), or null on a normal page. */
export const viewURL = at ? new URL(at, document.baseURI).href : null;

/** What the page has fetched, for showing progress: url -> { got: bytes, size: bytes or null if unknown, done }. */
export const fetched = signal({});
const NOTABLE = 1e5; // bytes; shorter answers only count once they are there

/** The response, counted in `fetched` as it is read. */
function counted(res) {
  const { url, headers } = res;
  if (!res.ok || !res.body || !/^https?:/.test(url) || /event-stream/.test(headers.get('content-type') ?? '')) return res;
  const size = headers.get('content-encoding') ? null : Number(headers.get('content-length')) || null; // compressed: the length is not that of what we read
  const reader = res.body.getReader();
  let got = 0, shown = 0;
  const show = (entry) => {
    const { [url]: _, ...rest } = fetched.peek();
    fetched.value = entry ? { ...rest, [url]: entry } : rest;
  };
  const body = new ReadableStream({
    async pull(out) {
      try {
        const { done, value } = await reader.read();
        if (done) return show({ got, size: got, done: true }), out.close();
        got += value.length;
        if (got >= NOTABLE && performance.now() - shown > 100) (shown = performance.now()), show({ got, size, done: false });
        out.enqueue(value);
      } catch (e) {
        show(null);
        out.error(e);
      }
    },
    cancel: (why) => (show(null), reader.cancel(why)),
  });
  const { status, statusText } = res;
  return Object.defineProperty(new Response(body, { status, statusText, headers }), 'url', { value: url });
}

if (viewURL) {
  const { fetch } = window;
  window.fetch = async (...args) => counted(await fetch(...args));

  const memoryStorage = () => {
    const items = new Map();
    const api = {
      getItem: (k) => items.get(String(k)) ?? null,
      setItem: (k, v) => void items.set(String(k), String(v)),
      removeItem: (k) => void items.delete(String(k)),
      clear: () => items.clear(),
      key: (i) => [...items.keys()][i] ?? null,
    };
    // Also as properties (localStorage.x = 1, Object.keys(localStorage)), as the real one.
    return new Proxy(api, {
      get: (t, k) => (k === 'length' ? items.size : Object.hasOwn(t, k) ? t[k] : items.get(k)),
      set: (t, k, v) => (items.set(k, String(v)), true),
      has: (t, k) => k in t || items.has(k),
      deleteProperty: (t, k) => (items.delete(k), true),
      ownKeys: () => [...items.keys()],
      getOwnPropertyDescriptor: (t, k) => (items.has(k) ? { value: items.get(k), enumerable: true, configurable: true, writable: true } : undefined),
      defineProperty: (t, k, d) => (items.set(k, String(d.value)), true),
    });
  };
  for (const name of ['localStorage', 'sessionStorage']) Object.defineProperty(window, name, { value: memoryStorage(), configurable: true });
  // The page's own code keeps its data in memory (kv.js, live/lib/db.js, live/net/docs.js). What a session's code opens
  // itself gets a name of its own.
  const { open, deleteDatabase } = IDBFactory.prototype;
  const own = (name) => `view ${viewURL} ${name}`;
  IDBFactory.prototype.open = function (name, ...rest) { return open.call(this, own(name), ...rest); };
  IDBFactory.prototype.deleteDatabase = function (name) { return deleteDatabase.call(this, own(name)); };
  // blobs.js then keeps files in memory, as where a browser has no such folder.
  if (globalThis.StorageManager) StorageManager.prototype.getDirectory = () => Promise.reject(new DOMException('not in an exported session', 'SecurityError'));
}

async function load(name) {
  const res = await fetch(viewURL + name);
  if (!res.ok) throw new Error(`${viewURL}${name} can't be loaded (${res.status}). Were all files of the export uploaded?`);
  return res;
}

/** { manifest: session.json, state: the document's bytes } of the session shown. */
export async function loadView() {
  const [manifest, state] = await Promise.all([load('session.json').then((r) => r.json()), load('state.automerge').then((r) => r.arrayBuffer())]);
  // Sizes by url, also of what isn't asked for yet.
  const sizes = new Map(Object.entries(manifest.app ?? {}).map(([path, size]) => [new URL(path, document.baseURI).href, size]));
  for (const [id, a] of Object.entries(manifest.assets)) sizes.set(`${viewURL}assets/${id}`, a.size);
  return { manifest, sizes, state: new Uint8Array(state) };
}
