import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VFS } from '../src/vfs.js';
import { hasConflictMarkers } from '../src/merge.js';

// Minimal VFS that never touches IndexedDB or the loader. rebase()/preview()/_plan()/_mergeFile()
// operate entirely on the in-memory base/committed/overlay maps, so no browser is needed.
function makeVfs() {
  const vfs = new VFS({ loader: {}, disk: false, bundle: null, runCheck: () => {} });
  vfs._touch = () => {}; // skip the (already-swallowed) IndexedDB overlay write
  vfs.layerId = 'session'; // a session is open; not required for rebase/preview, set for completeness
  return vfs;
}

// Put a file into the base + committed slots and return the path.
function putFile(vfs, path, source) {
  vfs.base.set(path, { source, mtime: 0, diskMtime: 0 });
  vfs.committed.set(path, { source });
  return path;
}

// Drive an overlay entry into the "marked conflict" state exactly like try_changes does:
// overlay edits a file based on `base`, then the committed file changes in an overlapping
// region and rebase({ markConflicts: true }) writes the diff3 markers with conflicted: true.
function markConflict(vfs, id, path, { committed: committedNow }) {
  vfs.committed.set(path, { source: committedNow });
  return vfs.rebase(id, { markConflicts: true });
}

// ---- the bug: stale conflicted (marker-bearing) entry, second NON-overlapping committed change --

test('rebase of a stale conflicted entry keeps the conflicted flag (markConflicts: false)', () => {
  const vfs = makeVfs();
  const path = putFile(vfs, 'f.txt', 'a\nb\nc');
  vfs.createOverlay({ id: 't', files: [{ path, source: 'a\nB\nc' }] }); // edit line 2, based on a/b/c
  // committed changes the same line 2 -> conflict
  assert.equal(markConflict(vfs, 't', path, { committed: 'a\nX\nc' }).ok, false);
  const marked = vfs._ov('t').files.get(path);
  assert.equal(marked.conflicted, true, 'precondition: markers written with conflicted flag');
  assert.equal(hasConflictMarkers(marked.source), true, 'precondition: source has diff3 markers');

  // now committed changes a NON-overlapping region (append a line) and rebase() runs again
  vfs.committed.set(path, { source: 'a\nX\nc\nd' });
  const r = vfs.rebase('t', { markConflicts: false });
  assert.equal(r.ok, true, 'clean merge: no fresh conflict');
  assert.deepEqual(r.rebased, [path]);

  const after = vfs._ov('t').files.get(path);
  // THE FIX: the conflicted flag must survive the clean rebase.
  assert.equal(after.conflicted, true, 'conflicted flag preserved across clean rebase');
  assert.equal(hasConflictMarkers(after.source), true, 'markers still present');
  assert.equal(after.base, vfs.readCommitted(path), 'base updated to current committed');
});

test('rebase of a stale conflicted entry keeps the conflicted flag (markConflicts: true)', () => {
  const vfs = makeVfs();
  const path = putFile(vfs, 'f.txt', 'a\nb\nc');
  vfs.createOverlay({ id: 't', files: [{ path, source: 'a\nB\nc' }] });
  assert.equal(markConflict(vfs, 't', path, { committed: 'a\nX\nc' }).ok, false);

  vfs.committed.set(path, { source: 'a\nX\nc\nd' });
  const r = vfs.rebase('t', { markConflicts: true });
  const after = vfs._ov('t').files.get(path);
  assert.equal(after.conflicted, true, 'conflicted flag preserved with markConflicts: true');
  assert.equal(hasConflictMarkers(after.source), true);
  assert.equal(r.ok, true);
});

// ---- the promotion-time backstop: marker text must NOT be a promotable "clean change" ----------

test('preview/promote treat the marker entry as unresolved, not as a clean change', async () => {
  const vfs = makeVfs();
  const path = putFile(vfs, 'f.txt', 'a\nb\nc');
  vfs.createOverlay({ id: 't', files: [{ path, source: 'a\nB\nc' }] });
  assert.equal(markConflict(vfs, 't', path, { committed: 'a\nX\nc' }).ok, false);
  vfs.committed.set(path, { source: 'a\nX\nc\nd' });
  vfs.rebase('t', { markConflicts: false });

  const plan = vfs._plan(vfs._ov('t'));
  assert.equal(plan.changes.has(path), false, 'markers not offered as a change');
  assert.deepEqual(plan.unresolved, [path], 'flagged unresolved at plan time');

  const pv = vfs.preview('t');
  assert.deepEqual(pv.changes, []);
  assert.deepEqual(pv.unresolved, [path]);

  const r = await vfs.promote('t', { markConflicts: true });
  assert.equal(r.ok, false, 'promote refused');
  assert.equal(r.phase, 'conflict');
  assert.ok(r.errors.some((e) => /conflict markers/.test(e.message)), 'reports unresolved markers');
});

// ---- regression: a genuinely clean (non-marker) merge must not gain a spurious conflicted flag ---

test('a clean merge of a normal (non-conflicted) edit stays unflagged and promotable', () => {
  const vfs = makeVfs();
  const path = putFile(vfs, 'f.txt', 'a\nb\nc');
  // overlay edits line 1 (top), committed changes line 3 (bottom): non-overlapping -> clean merge
  vfs.createOverlay({ id: 'u', files: [{ path, source: 'A\nb\nc' }] });
  vfs.committed.set(path, { source: 'a\nb\nC' });
  const r = vfs.rebase('u');
  assert.equal(r.ok, true);
  assert.equal(r.conflicts.length, 0);

  const after = vfs._ov('u').files.get(path);
  assert.equal(after.conflicted, undefined, 'no spurious conflicted flag on a clean merge');
  assert.equal(hasConflictMarkers(after.source), false);
  assert.equal(after.source, 'A\nb\nC');
  assert.equal(after.base, vfs.readCommitted(path));

  const pv = vfs.preview('u');
  assert.deepEqual(pv.changes, [path], 'normal edit remains a promotable change');
  assert.deepEqual(pv.unresolved, []);
});

// ---- regression: the overlapping control case still conflicts and keeps the flag ---------------

test('second committed change that overlaps the conflict region still conflicts', () => {
  const vfs = makeVfs();
  const path = putFile(vfs, 'f.txt', 'a\nb\nc');
  vfs.createOverlay({ id: 't', files: [{ path, source: 'a\nB\nc' }] });
  assert.equal(markConflict(vfs, 't', path, { committed: 'a\nX\nc' }).ok, false);

  // another change in the SAME region -> re-merge conflicts, flag + markers survive
  vfs.committed.set(path, { source: 'a\nY\nc' });
  const r = vfs.rebase('t', { markConflicts: true });
  assert.equal(r.ok, false, 'overlapping change still conflicts');
  assert.equal(r.conflicts.length, 1);
  const after = vfs._ov('t').files.get(path);
  assert.equal(after.conflicted, true, 'flag survives overlapping conflict');
  assert.equal(hasConflictMarkers(after.source), true);
});

// ---- regression: resolve() / rebase({ resolved }) still throw on marker-bearing resolutions --

test('resolve and rebase({ resolved }) reject resolutions that still contain markers', () => {
  const vfs = makeVfs();
  const path = putFile(vfs, 'f.txt', 'a\nb\nc');
  vfs.createOverlay({ id: 't', files: [{ path, source: 'a\nB\nc' }] });
  assert.equal(markConflict(vfs, 't', path, { committed: 'a\nX\nc' }).ok, false);
  const marked = vfs._ov('t').files.get(path).source;

  assert.throws(() => vfs.resolve('t', path, marked), /still has conflict markers/);
  assert.throws(() => vfs.rebase('t', { resolved: [path] }), /still has conflict markers/);
});

// ---- regression: a genuine resolution clears the flag and becomes promotable ------------------

test('editing the markers out clears conflicted and makes the file promotable', async () => {
  const vfs = makeVfs();
  const path = putFile(vfs, 'f.txt', 'a\nb\nc');
  vfs.createOverlay({ id: 't', files: [{ path, source: 'a\nB\nc' }] });
  assert.equal(markConflict(vfs, 't', path, { committed: 'a\nX\nc' }).ok, false);

  // a second non-overlapping committed change lands while the entry is still marked
  vfs.committed.set(path, { source: 'a\nX\nc\nd' });
  vfs.rebase('t', { markConflicts: false });
  assert.equal(vfs._ov('t').files.get(path).conflicted, true, 'precondition: flag preserved');

  // the agent resolves the markers by hand via write(), keeping the appended line
  vfs.overlay('t').write(path, 'a\nB\nc\nd');
  const after = vfs._ov('t').files.get(path);
  assert.equal(after.conflicted, undefined, 'write clears conflicted once markers are gone');
  assert.equal(hasConflictMarkers(after.source), false);

  const pv = vfs.preview('t');
  assert.deepEqual(pv.changes, [path], 'resolution is a promotable change');
  assert.deepEqual(pv.unresolved, []);
});
