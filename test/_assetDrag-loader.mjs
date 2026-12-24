// Node module loader that redirects assetDrag.js's browser-only imports to in-process stubs,
// so the real clipMetaFor can be tested against a live Automerge handle in Node.
//
// assetDrag.js (at .../live/app/assetDrag.js) imports:
//   import * as blobs   from '../net/blobs.js';
//   import * as session from '../net/session.js';
//   import * as history from '../net/history.js';
//   import { repo }     from '../net/docs.js';
// When the importer is assetDrag.js, we rewrite each specifier to a distinct stub URL; the load
// hook returns a virtual module exporting the live signals/objects from globalThis.__adStubs.
import { pathToFileURL } from 'node:url';

const PARENT = /\/live\/app\/assetDrag\.js$/;
const STUB_BASE = 'stub:assetdrag:';
const MAP = {
  '../net/blobs.js': 'blobs',
  '../net/session.js': 'session',
  '../net/history.js': 'history',
  '../net/docs.js': 'repo',
};

export function resolve(specifier, context, nextResolve) {
  if (MAP[specifier] && PARENT.test(context.parentURL || '')) {
    return { url: STUB_BASE + MAP[specifier], shortCircuit: true };
  }
  return nextResolve(specifier, context);
}

export function load(url, context, nextLoad) {
  if (!url.startsWith(STUB_BASE)) return nextLoad(url, context);
  const which = url.slice(STUB_BASE.length);
  // Export exactly what that import expects, from the shared live stubs on globalThis.
  let src;
  if (which === 'repo') {
    src = `export const repo = globalThis.__adStubs.repo;`;
  } else if (which === 'blobs') {
    src = `const s = globalThis.__adStubs.blobs;\nexport const index = s.index;\nexport const get = s.get;\nexport const has = s.has;`;
  } else if (which === 'session') {
    src = `const s = globalThis.__adStubs.session;\nexport const handle = s.handle;\nexport const sessions = s.sessions;\nexport const currentDoc = s.currentDoc;`;
  } else if (which === 'history') {
    src = `const s = globalThis.__adStubs.history;\nexport const entries = s.entries;`;
  } else {
    return nextLoad(url, context);
  }
  return { format: 'module', source: src, shortCircuit: true };
}
