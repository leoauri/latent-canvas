// View mode: this page is an exported session put on a web server (live/net/transfer.js makes the export). Its index.html
// says where the session is: <meta name="redaw-session" content="session/">. Such a page runs normally, but on a copy: nothing it does
// is stored or sent, and everything it needs comes from the files next to it. Imported first by boot.js, since the rest of the
// page finds the browser's storage as it is left here.
//
// Storage is taken out of reach because an export may share its address with other exports, or with an instance someone
// works on. This keeps honest code apart; it is no protection from code that wants to get there.
const at = document.querySelector('meta[name="redaw-session"]')?.content;

/** Where the session's files are (an absolute URL, ending in /), or null on a normal page. */
export const viewURL = at ? new URL(at, document.baseURI).href : null;

if (viewURL) {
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
  return { manifest, state: new Uint8Array(state) };
}
