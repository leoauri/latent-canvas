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
// old one, and a rollback disposes the new one, which brings the old one back.
import { persist } from '@live/runtime';

export function registry(name) {
  const entries = persist(`registry.${name}`, []); // [{ id, value }], oldest first
  return {
    /** Registers `value` under `id`; returns the function that takes it out again. */
    add(id, value) {
      const entry = { id, value };
      entries.value = [...entries.peek(), entry];
      return () => (entries.value = entries.peek().filter((e) => e !== entry));
    },
    /** What is registered, by `order` (default 0), then id. */
    all() {
      const newest = new Map(entries.value.map((e) => [e.id, e.value]));
      return [...newest].map(([id, value]) => ({ ...value, id })).sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.id < b.id ? -1 : 1));
    },
  };
}
