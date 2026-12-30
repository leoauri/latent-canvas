// On a page that shows an exported session (env.view): what is still loading: assets, the app's own large files, and
// whatever else the page fetches (src/viewed.js counts). A pill of its own rather than a part of ViewPill,
// so that sessions with their own main.jsx have it too.
import { effect } from '@preact/signals';
import { env, persist } from '@live/runtime';
import { addPill } from '../ui/pills.jsx';
import { runtimes } from '../lib/models.js';
import './net.css';

const MB = (n) => (n / 1e6).toFixed(n < 1e7 ? 1 : 0);

function LoadingPill() {
  const { fetched, sizes, assetURL } = env.view, got = fetched.value;
  const models = Object.values(runtimes.value), loading = models.filter((m) => m.status === 'loading');
  // A model asks for its files one after another: all of them count from the start.
  const urls = new Set([...Object.keys(got), ...loading.flatMap((m) => Object.values(m.ref.hashes).map(assetURL)).filter((u) => sizes.has(u))]);
  let have = 0, size = 0, fetching = false; // size: null once one is unknown
  for (const u of urls) {
    const f = got[u], of = f?.done ? f.got : sizes.get(u) ?? f.size;
    have += f?.got ?? 0;
    size = size === null || of === null ? null : size + of;
    fetching ||= !f?.done;
  }
  if (!fetching && !loading.length) return null;
  const text = fetching ? `Loading ${MB(have)}${size === null ? '' : ` of ${MB(size)}`} MB` : `Preparing models: ${models.length - loading.length} of ${models.length}`;
  return (
    <span class="net-pill net-pill-view net-pill-loading" role="status" title={fetching ? 'Loading what this session needs: models, recordings and the code that runs them.' : 'The models are loaded and are being started.'}>
      <span class="net-dot net-connecting net-dot-pulse" />
      {text}
      {fetching && size !== null && <span class="net-progress"><div style={{ width: `${Math.min(100, (100 * have) / size)}%` }} /></span>}
    </span>
  );
}

// The threads that run models load ONNX Runtime's wasm themselves, where it can't be counted, after everything else. So the page
// gets it into the browser's cache for them, along with the first model.
const early = persist('view.runtimeFetched', false);
function fetchRuntime() {
  if (early.peek() || !Object.keys(runtimes.value).length) return;
  early.value = true;
  for (const url of env.view.sizes.keys())
    if (/\/ort-wasm[^/]*\.wasm$/.test(url)) fetch(url).then((r) => r.body.pipeTo(new WritableStream())).catch(() => {}); // then they load it as before
}

const offs = env.view ? [addPill('view.loading', { Pill: LoadingPill, order: -100 }), effect(fetchRuntime)] : [];
export const dispose = () => offs.forEach((off) => off());
