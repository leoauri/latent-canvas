import { signal } from '@preact/signals';
import { EventEmitter } from 'node:events';
import { next as A } from '@automerge/automerge/slim';

/**
 * Minimal DocHandle wrapper around an Automerge doc, exposing only what shared.js uses:
 *   on/off('change', ({ doc }) => …), doc(), heads(), change(fn, opts)
 * `change` applies a mutation and emits 'change' synchronously (shared.js's onChange reads d.doc()).
 */
export class TestHandle extends EventEmitter {
  constructor(doc) {
    super();
    this._doc = doc ?? A.init();
  }
  doc() {
    return this._doc;
  }
  heads() {
    return A.getHeads(this._doc);
  }
  change(fn, opts) {
    const before = A.getHeads(this._doc);
    this._doc = A.change(this._doc, opts, fn);
    const after = A.getHeads(this._doc);
    if (JSON.stringify(before) !== JSON.stringify(after)) this.emit('change', { doc: this._doc });
    return this._doc;
  }
}

/** Preact signal holding the current TestHandle (mirrors session.js's `handle`). */
export const handle = signal(null);
