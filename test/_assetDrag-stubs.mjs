// Stubs for assetDrag.js's browser-only imports, so the real clipMetaFor can be tested in Node.
// The loader redirects each of assetDrag.js's four imports to a *separate* stub module that
// exports exactly what that import expects (assetDrag does `import * as blobs`, `import * as session`,
// `import * as history`, `import { repo }`).
//
// All stubs share the same live signal instances (created once here, re-exported by the others
// via a shared global), so the test can control them by importing this file.
import { signal } from '@preact/signals';

const g = (globalThis.__adStubs ||= {
  session: { handle: signal(null), sessions: signal([]), currentDoc: signal(null) },
  history: { entries: signal([]) },
  blobs: { index: signal({}), get: async (hash) => g.blobStore.get(hash) ?? null, has: (hash) => g.blobStore.has(hash) },
  blobStore: new Map(),
  repo: { find: async () => { throw new Error('no other sessions in unit test'); } },
});
g.blobs.get = async (hash) => g.blobStore.get(hash) ?? null;

export const session = g.session;
export const history = g.history;
export const blobs = g.blobs;
export const blobStore = g.blobStore;
export const repo = g.repo;
