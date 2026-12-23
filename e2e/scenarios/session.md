# Two peers edit one session: shared state, local fields, undo, restore

The base has nothing to edit, so this uses two fixture modules (`test/fixtures/modules`): start the rig with
`REDAW_MODULE_DIRS=modules:test/fixtures/modules node scripts/e2e.mjs up`.

`L(p)` stands for `__redaw.runtime.loader.get(p)`; `S` = `L('net/session.js')`, `Mo` = `L('net/modules.js')`,
`St` = `L('modules/shapes/store.js')`, `D` = `L('modules/drawings/store.js')`, `Sh` = `L('net/shared.js')`,
`H` = `L('net/history.js')`, `R` = `L('net/room.js')`.
Use fresh tab names (e.g. `P1`, `P2`) so profiles start empty. Allow ~1 s for changes to reach the other tab (use `wait`).

1. `P1 goto`; wait (20 s) for `S.status.value === 'ready'`; read `location.hash`. Then `await Mo.add('shapes')` and `await Mo.add('drawings')`: both return `ok: true`.
2. `P2 goto '<hash>'`; wait (20 s) for `S.status.value === 'ready'`; wait (20 s) for `R.openPeers().length === 1` in both.
3. P2: wait until `L('net/changes.js').incoming.value.length === 2` (adding published them), then `await L('net/changes.js').apply(id)` for each. P1: `St.addShape({ x: 300, y: 200, label: 'Box' })`. P2: wait until `St.shapes.value.length === 1`.
4. P1: `Sh.act('rename', () => St.shapes.value = St.shapes.value.map(s => ({ ...s, label: 'From P1' })))`.
   P2: `Sh.act('hue', () => St.shapes.value = St.shapes.value.map(s => ({ ...s, hue: 42, mic: 'mic-P2' })))`.
   Then in both, wait until the shape has `label === 'From P1'` and `hue === 42`. `mic` must be `'mic-P2'` in P2 and absent in P1 (it's per machine).
5. P1: `St.addTag(St.shapes.value[0].id, 'loud')`. P2: wait until `St.tags.value.length === 1`.
6. P1: `H.undo(H.list().find(e => e.label === 'rename').id).skipped` is `[]`; both tabs: wait until the label is `'Box'` and hue is still `42` (only P1's own change was reverted).
7. P2: `H.undoLast()` (reverts P2's 'hue'); both: wait until `hue` is undefined/null.
8. P1: `H.undo(H.list().find(e => e.label === 'tag shape').id)`; both: wait until `St.tags.value.length === 0`. Then P1: `H.restore(H.list().find(e => e.label === 'tag shape').id, { key: 'shapes.tags' })`; both: wait until `St.tags.value.length === 1`.
9. `P2 reload`; wait for `S.status.value === 'ready'` and for `St` to be loaded; `St.shapes.value[0].mic === 'mic-P2'` and `St.tags.value.length === 1`.
10. P1: `await S.create({ name: 'Second' })`; then no shapes module (`!L('modules/shapes/store.js')`: a new session runs the bare base) and `S.sessions.value.length === 2`. P2 is unaffected (still 1 shape). P1: `await S.open(S.sessions.value[1].doc)`; wait until `St.shapes.value.length === 1` and `R.openPeers().length === 1`.
11. P1: click `button[title^=Session]` (the session pill; other pills share `.net-pill`), then `text` (whole page) must contain `Invite link` and the session name. `screenshot`.
12. Both tabs' `console`: no `[pageerror]` / `[error]` lines.

## Large data (in the asset store)

13. In P1: `() => { const d = new Float32Array(12800); for (let i=0;i<d.length;i++) d[i]=Math.sin(i); return D.addDrawing({ id: 'd1', x: 1, y: 20, points: d }) }`.
    In P2 wait until drawing d1 exists with `points.length === 12800` and `points[5]` equal to `Math.fround(Math.sin(5))`.
14. In P2: `Sh.act('move drawing', () => D.updateDrawing('d1', { x: 4 }))`. P1 sees `x === 4`.
15. The document holds `hash` (sha256-…) for d1 and no points: check
    `JSON.stringify(S.handle.value.doc().state.drawings).length < 2000`.
16. Reload P2; d1 is back with its points (from P2's own asset store).
17. In P1 `D.removeDrawing('d1')`; P2 no longer has it.

## Presence (cursors)

18. P1: `L('net/changes.js').myName.value = 'Alice'`. P2: wait until
    `Object.values(L('net/presence.js').others.value)[0]?.name === 'Alice'`.
19. P1: `document.querySelector('.canvas').dispatchEvent(new PointerEvent('pointermove', { clientX: 400, clientY: 300, bubbles: true }))`.
    P2: wait until `.presence-cursor` is displayed with transform `translate(400px, 300px)` (same view
    in both tabs) and text `Alice`.
20. P2: `L('net/presence.js').show.value = false` → no `.presence-cursor` elements.
