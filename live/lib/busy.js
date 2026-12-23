// Whether this is a good moment to swap code in. Auto-merge waits until nothing here objects.
//   addBusyReason('recorder', () => recording.value && 'recording')   returns the function that removes it
import { registry } from './registry.js';

const reasons = registry('busy');

/** `reason()` returns what the user is in the middle of (a short phrase, "recording"), or something falsy. */
export const addBusyReason = (id, reason) => reasons.add(id, { reason });

/** The first reason not to interrupt the user now, or null. */
export function busyNow() {
  for (const { id, reason } of reasons.all()) {
    try {
      const r = reason();
      if (r) return String(r);
    } catch (e) {
      console.warn(`busy reason ${id}:`, e);
    }
  }
  return null;
}
