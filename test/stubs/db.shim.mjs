// No-op db stub (shared.js only hits kv for `local` fields; the map tests use none).
export function get() { return Promise.resolve(null); }
export function put() { return Promise.resolve(); }
export function sync() { return () => {}; }
