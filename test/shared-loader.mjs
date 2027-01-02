// Loader that lets test/shared.test.mjs import the REAL live/net/shared.js by redirecting only its
// four imports (session.js, db.js, history.js, @automerge/automerge-repo) to test stubs.
import { pathToFileURL } from 'node:url';
import { resolve as pathResolve } from 'node:path';

const ROOT = pathResolve(import.meta.dirname, '..');

const SHARED = pathToFileURL(pathResolve(ROOT, 'live/net/shared.js')).href;
const redirects = {
  [pathToFileURL(pathResolve(ROOT, 'live/net/session.js')).href]: pathToFileURL(pathResolve(ROOT, 'test/stubs/session.shim.mjs')).href,
  [pathToFileURL(pathResolve(ROOT, 'live/lib/db.js')).href]: pathToFileURL(pathResolve(ROOT, 'test/stubs/db.shim.mjs')).href,
  [pathToFileURL(pathResolve(ROOT, 'live/net/history.js')).href]: pathToFileURL(pathResolve(ROOT, 'test/stubs/history.shim.mjs')).href,
};
const shimUrl = pathToFileURL(pathResolve(ROOT, 'test/stubs/automerge-repo.shim.mjs')).href;

// Only redirect @automerge/automerge-repo when imported by shared.js itself (so it gets `Automerge`).
// The shim re-exports the real package and must reach it, not itself.
function wantsShim(parentURL) {
  if (!parentURL) return false;
  return parentURL === SHARED;
}

export async function resolve(specifier, context, nextResolve) {
  if (specifier === '@automerge/automerge-repo' && wantsShim(context.parentURL)) {
    return { url: shimUrl, shortCircuit: true };
  }
  const r = await nextResolve(specifier, context);
  if (redirects[r.url]) return { url: redirects[r.url], shortCircuit: true };
  return r;
}
