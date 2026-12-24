// Re-export everything from the real package, plus expose `Automerge` (the `next` namespace)
// which the repo package imports internally but does not re-export as a named binding in plain
// Node ESM (the app's bundler resolves it). shared.js uses Automerge.ImmutableString / Float64 /
// isImmutableString.
export { next as Automerge } from '@automerge/automerge/slim';
export * from '@automerge/automerge-repo';
