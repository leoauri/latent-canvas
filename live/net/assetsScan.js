// Pure helpers for the assets window: scanning a document for the blob hashes it references, and
// computing which stored blobs are unused. Extracted to a .js module (separate from the .jsx
// component) so they can be unit-tested with node:test.
const HASH_RE = /^sha256-[0-9a-f]{64}$/;

// Where a string sits in the document, readably: 'state' dropped, list items' ids dropped
// ('notes.items.<id>.image' -> 'notes.image'), deep paths cut to their first and last key.
export function where(path) {
  let segs = path[0] === 'state' ? path.slice(1) : path;
  segs = segs.filter((s, i) => s !== 'items' && segs[i - 1] !== 'items');
  if (segs[0] === 'code' && segs[1] === 'changes') return 'code.changes';
  return segs.length > 2 ? `${segs[0]}.${segs.at(-1)}` : segs.join('.') || '(root)';
}

/** hash -> Set of places (see where()) for every blob id in a document. */
export function scanDoc(doc, out = new Map()) {
  const walk = (v, path) => {
    if (typeof v === 'string' || (v && typeof v === 'object' && typeof v.val === 'string' && !Array.isArray(v))) {
      const s = typeof v === 'string' ? v : v.val;
      if (s.length === 71 && HASH_RE.test(s)) {
        if (!out.has(s)) out.set(s, new Set());
        out.get(s).add(where(path));
      }
      return;
    }
    if (!v || typeof v !== 'object' || ArrayBuffer.isView(v) || v instanceof Date) return;
    if (Array.isArray(v)) for (const x of v) walk(x, path);
    else for (const k of Object.keys(v)) walk(v[k], [...path, k]);
  };
  walk(doc, []);
  return out;
}

/** The file-hash lists of the model refs (lib/models.js) in a document's shared state, wherever they are. */
export function modelGroups(doc) {
  const out = [];
  const walk = (v) => {
    if (!v || typeof v !== 'object' || ArrayBuffer.isView(v) || v instanceof Date) return;
    if (Array.isArray(v.files) && v.hashes && typeof v.hashes === 'object') {
      const g = Object.values(v.hashes).map((h) => h?.val ?? h).filter((h) => typeof h === 'string' && HASH_RE.test(h));
      if (g.length) out.push(g);
    } else for (const x of Object.values(v)) walk(x);
  };
  walk(doc?.state);
  return out;
}

const isActive = (t) => t && (t.state === 'fetching' || t.state === 'waiting');

/**
 * Blobs in the index that nothing references: not the open session (once scanned), its recent
 * history, other sessions, nor active transfers. Empty until both the other-session scan is done
 * and the open session's document has been scanned — so a loading session's blobs are never offered
 * for deletion.
 */
export function unusedBlobs(idx, tr, used, recent, others, scanned) {
  if (!others.done || !scanned) return [];
  return Object.keys(idx).filter((h) => !used.has(h) && !recent.set.has(h) && !others.byHash.has(h) && !isActive(tr[h]));
}
