// Named extension points: base code asks a registry what modules put there, so a module can add to
// the canvas, the pill row, … without editing the files that render them (and without two modules
// conflicting in those files).
//
//   const pills = registry('pills');
//   const off = pills.add('metronome', { Pill, order: 10 });   // at import time
//   export const dispose = off;                                // when the module is replaced
//   pills.all()                                                // reactive: [{ id, ...value }]
//
// Per id the newest registration counts: a hot reload evaluates the new module before disposing the
// old one, and a rollback disposes the new one, which brings the old one back. What a module registered while it
// was evaluated doesn't count once it is replaced or deleted, also before that is final and it is disposed (a
// check, a trial), and counts again if the swap is taken back.
import { persist, loader } from '@live/runtime';

export function registry(name) {
  const entries = persist(`registry.${name}`, []); // [{ id, value, owner }], oldest first
  return {
    /** Registers `value` under `id`; returns the function that takes it out again. */
    add(id, value) {
      const entry = { id, value, owner: loader.evaluating ?? null };
      entries.value = [...entries.peek(), entry];
      return () => (entries.value = entries.peek().filter((e) => e !== entry));
    },
    /** What is registered, by `order` (default 0), then id. */
    all() {
      const leaving = loader.leaving?.value;
      const newest = new Map(entries.value.filter((e) => !leaving?.has(e.owner)).map((e) => [e.id, e.value]));
      return [...newest].map(([id, value]) => ({ ...value, id })).sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.id < b.id ? -1 : 1));
    },
  };
}
