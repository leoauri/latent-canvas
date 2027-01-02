// In-page stress agent. The driver (e2e/stress.mjs) evaluates this file's function in every tab:
//   (AGENT)(config) → installs window.__stress
// It reaches the app through the module loader (fresh module instances on every call, since code
// can be swapped under it) and reports through the console, which the rig writes to the central
// event log (events.jsonl): lines starting with '[stress:metrics]' / '[stress:event]' carry JSON.
(cfg) => {
  if (window.__stress) window.__stress.stop();
  const L = __redaw.runtime.loader;
  const AM = __redaw.vendor['@automerge/automerge-repo']?.Automerge;
  const m = {
    shapes: () => L.get('modules/shapes/store.js'), // the fixture modules the driver adds
    drawings: () => L.get('modules/drawings/store.js'),
    history: () => L.get('net/history.js'),
    shared: () => L.get('net/shared.js'),
    session: () => L.get('net/session.js'),
    room: () => L.get('net/room.js'),
    changes: () => L.get('net/changes.js'),
    presence: () => L.get('net/presence.js'),
    tools: () => L.get('chat/tools.js'),
  };
  const name = cfg.name;
  const rnd = (n) => Math.floor(Math.random() * n);
  const pick = (a, hot = 0.6) => (a.length ? a[Math.random() < hot ? rnd(Math.min(3, a.length)) : rnd(a.length)] : undefined);
  const noBig = (_k, x) => (typeof x === 'bigint' ? Number(x) : x);
  const stable = (v) => {
    if (v === undefined) return 'null';
    if (v === null || typeof v !== 'object') return JSON.stringify(v, noBig);
    if (Array.isArray(v) || ArrayBuffer.isView(v)) return `[${Array.from(v, stable).join(',')}]`;
    return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
  };
  const fnv = (s) => {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return (h >>> 0).toString(16).padStart(8, '0');
  };
  const say = (kind, data) => console.debug(`[stress:${kind}] ${JSON.stringify(data, noBig)}`);

  // ---- counters ------------------------------------------------------------------------------
  const st = {
    acts: {}, // type -> count
    actErrors: {}, // type -> { n, last }
    errors: 0, // uncaught errors + rejections + console.error in this page
    lag: [], // propagation lag samples (ms) of other peers' probe stamps, since the last report
    loopMax: 0, // worst event-loop delay (ms) since the last report
    longtasks: 0,
    longMs: 0,
  };
  const act = (type, fn) => {
    try {
      const r = fn();
      st.acts[type] = (st.acts[type] ?? 0) + 1;
      if (r && typeof r.then === 'function') r.catch((e) => actError(type, e));
      return r;
    } catch (e) {
      actError(type, e);
    }
  };
  const actError = (type, e) => {
    const a = (st.actErrors[type] ??= { n: 0, last: '' });
    a.n++;
    a.last = String(e?.message || e).slice(0, 300);
    if (a.n <= 3) say('event', { kind: 'act-error', type, message: a.last });
  };
  const onErr = () => st.errors++;
  addEventListener('error', onErr);
  addEventListener('unhandledrejection', onErr);
  const origError = console.error;
  console.error = (...a) => (st.errors++, origError.apply(console, a));

  let po;
  try {
    po = new PerformanceObserver((l) => l.getEntries().forEach((e) => (st.longtasks++, (st.longMs += e.duration))));
    po.observe({ type: 'longtask', buffered: false });
  } catch {}
  let loopLast = performance.now();
  const loopTimer = setInterval(() => {
    const now = performance.now();
    st.loopMax = Math.max(st.loopMax, now - loopLast - 100);
    loopLast = now;
  }, 100);

  // ---- probe: everyone stamps the document; others measure how long a stamp takes to arrive -----
  let n = 0;
  const seen = {};
  const handle = () => m.session().handle.value;
  // One top-level key per peer: a map several peers create concurrently would lose all but one's stamps.
  const stamp = () => handle()?.change((d) => {
    d[`stress:${name}`] = { n: ++n, at: Date.now() };
  });
  let watched = null;
  const onDoc = ({ doc }) => {
    if (!doc) return;
    const now = Date.now();
    for (const key of Object.keys(doc)) {
      if (!key.startsWith('stress:') || key === `stress:${name}`) continue;
      const peer = key.slice(7);
      const { n: pn, at } = doc[key];
      if (seen[peer] !== undefined && pn > seen[peer]) st.lag.push(now - Number(at));
      seen[peer] = Number(pn);
    }
  };
  const watch = () => {
    const h = handle();
    if (h === watched) return;
    watched?.off('change', onDoc);
    watched = h;
    h?.on('change', onDoc);
  };
  let probeTimer = 0;
  const probe = () => {
    clearInterval(probeTimer);
    probeTimer = setInterval(() => (watch(), stamp()), cfg.probeMs ?? 1000);
  };
  probe();

  // ---- state ---------------------------------------------------------------------------------
  /** The document without the probe key, as a digest; plus the local view of each shared key. */
  function snapshot({ bytes = false } = {}) {
    const h = handle();
    const doc = h?.doc();
    const rest = doc ? JSON.parse(JSON.stringify(doc, noBig)) : {};
    for (const k of Object.keys(rest)) if (k.startsWith('stress')) delete rest[k];
    const heads = doc && AM ? AM.getHeads(doc) : [];
    const sig = {
      shapes: m.shapes().shapes.value.map(({ mic, ...s }) => s),
      tags: m.shapes().tags.value,
      starred: m.shapes().starred.value,
      drawings: m.drawings().drawings.value.map(({ points, ...d }) => ({ ...d, n: points?.length })),
    };
    const out = {
      heads: fnv(heads.slice().sort().join(',')),
      doc: fnv(stable(rest)),
      view: Object.fromEntries(Object.entries(sig).map(([k, v]) => [k, fnv(stable(v))])),
      counts: { shapes: sig.shapes.length, tags: sig.tags.length, drawings: sig.drawings.length, published: m.changes().published.value.length, history: m.history().entries.value.length },
      peers: m.room().openPeers().length,
      presence: Object.keys(m.presence().others.value).length,
      status: m.session().status.value,
      recovery: document.querySelector('[data-recovery]')?.dataset.recovery ?? null,
      app: !!document.querySelector('.canvas'),
      invariants: invariants(rest),
    };
    if (bytes && doc && AM) {
      const t0 = performance.now();
      const bin = AM.save(doc);
      const t1 = performance.now();
      AM.load(bin);
      out.docBytes = bin.byteLength;
      out.saveMs = Math.round(t1 - t0);
      out.loadMs = Math.round(performance.now() - t1);
      out.changes = AM.getAllChanges ? AM.getAllChanges(doc).length : undefined;
    }
    return out;
  }

  /** Breaches of what the app assumes about shared state, local view and document. */
  function invariants(doc) {
    const bad = [];
    const add = (s) => bad.length < 20 && bad.push(s);
    const fin = (x) => typeof x === 'number' && Number.isFinite(x);
    const ids = new Set();
    for (const x of m.shapes().shapes.value) {
      if (!x || typeof x.id !== 'string') add('shapes: shape without id');
      else if (ids.has(x.id)) add(`shapes: duplicate ${x.id}`);
      ids.add(x?.id);
      if (x && !['x', 'y', 'w', 'h'].every((f) => fin(x[f]))) add(`shape ${x.id}: non-finite geometry`);
      if (x && typeof x.label !== 'string') add(`shape ${x.id}: no label`);
    }
    for (const k of Object.keys(m.shapes().starred.value)) if (!ids.has(k)) add(`starred: orphan ${k}`);
    for (const t of m.shapes().tags.value) if (!ids.has(t.shape)) add(`tag ${t.id}: orphan of ${t.shape}`);
    for (const d of m.drawings().drawings.value) {
      if (!['x', 'y', 'length'].every((f) => fin(d[f]))) add(`drawing ${d.id}: non-finite fields`);
      else if (d.points?.length !== d.length) add(`drawing ${d.id}: ${d.points?.length} points, not ${d.length}`);
    }
    // Document: list keys' order and items agree.
    for (const [key, v] of Object.entries(doc?.state ?? {})) {
      if (!v || typeof v !== 'object' || !v.items || !Array.isArray(v.order)) continue;
      const order = v.order;
      if (new Set(order).size !== order.length) add(`doc ${key}: duplicate ids in order`);
      for (const id of Object.keys(v.items)) if (!order.includes(id)) add(`doc ${key}: item ${id} not in order`);
      for (const [id, e] of Object.entries(v.items)) if (!e || typeof e !== 'object' || e.id !== id) add(`doc ${key}: item ${id} malformed`);
    }
    return bad;
  }

  const pct = (a, p) => (a.length ? a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))] : null);
  let reports = 0;
  function report() {
    const snap = snapshot({ bytes: ++reports % (cfg.bytesEvery ?? 5) === 0 });
    const lag = st.lag.splice(0);
    say('metrics', {
      ...snap,
      lag: { n: lag.length, p50: pct(lag, 0.5), p95: pct(lag, 0.95), max: lag.length ? Math.max(...lag) : null },
      loopMax: Math.round(st.loopMax),
      longtasks: st.longtasks,
      longMs: Math.round(st.longMs),
      heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1e6) : null,
      errors: st.errors,
      acts: st.acts,
      actErrors: Object.fromEntries(Object.entries(st.actErrors).map(([k, v]) => [k, v.n])),
    });
    st.loopMax = 0;
  }
  const reportTimer = setInterval(report, cfg.reportMs ?? 2000);

  // ---- chaos ---------------------------------------------------------------------------------
  const randRect = () => ({ x: Math.random() * 800, y: Math.random() * 600, w: 10 + Math.random() * 80, h: 10 + Math.random() * 80 });
  const randPoints = () => new Float32Array(16 + 2 * rnd(24)).map(() => Math.random() * 50);
  const drags = new Set();
  /** Moves a drawing 25 times a second for ms, like a pointer drag. */
  function drag(id, ms = 1000) {
    const d = m.drawings().drawings.value.find((x) => x.id === id);
    if (!d) return;
    let k = 0;
    const iv = setInterval(() => {
      if (++k * 40 > ms) return void (clearInterval(iv), drags.delete(iv));
      m.drawings().updateDrawing(id, { x: d.x + k * 2, y: d.y + Math.sin(k) * 5 });
    }, 40);
    drags.add(iv);
  }

  const shape = () => pick(m.shapes().shapes.value);
  const drawing = () => pick(m.drawings().drawings.value);
  /** An action on a random shape or drawing, if there is one. */
  const on = (get, fn) => () => {
    const x = get();
    return x && fn(x);
  };
  const actions = {
    'shape.add': () => m.shapes().shapes.value.length < 12 && m.shapes().addShape(randRect()),
    'shape.remove': () => m.shapes().shapes.value.length > 2 && m.shapes().removeShape(shape().id),
    'shape.rename': on(shape, (s) => m.shapes().updateShape(s.id, { label: `${name} ${rnd(1000)}` })),
    'shape.hue': on(shape, (s) => m.shapes().updateShape(s.id, { hue: rnd(360) })),
    'shape.reorder': on(shape, (s) => m.shapes().moveShape(s.id, rnd(m.shapes().shapes.value.length + 1))),
    'shape.star': on(shape, (s) => m.shapes().toggleStar(s.id)),
    'tag.add': on(shape, (s) => m.shapes().addTag(s.id, `${name} ${rnd(1000)}`)),
    'tag.clear': on(shape, (s) => m.shapes().clearTags(s.id)),
    'drawing.add': () => m.drawings().drawings.value.length < 30 && m.drawings().addDrawing({ ...randRect(), points: randPoints() }),
    'drawing.remove': on(drawing, (d) => m.drawings().removeDrawing(d.id)),
    'drawing.move': on(drawing, (d) => m.drawings().updateDrawing(d.id, { x: Math.random() * 800, y: Math.random() * 600 })),
    'drawing.drag': on(drawing, (d) => drag(d.id)),
    'drawing.redraw': on(drawing, (d) => {
      const points = randPoints();
      m.drawings().updateDrawing(d.id, { points, length: points.length });
    }),
    cursor: () => {
      const el = document.querySelector('.canvas');
      el?.dispatchEvent(new PointerEvent('pointermove', { clientX: 50 + rnd(700), clientY: 50 + rnd(600), bubbles: true }));
    },
    undo: () => m.history().undoLast(),
    restore: () => {
      const list = m.history().list({ limit: 30 });
      const e = pick(list, 0);
      if (e) m.history().restore(`${Math.random() < 0.5 ? 'before:' : ''}${e.id}`, Math.random() < 0.5 ? { key: pick(e.keys, 0) } : {});
    },
  };
  const DEFAULT_WEIGHTS = {
    'shape.add': 3, 'shape.remove': 2, 'shape.rename': 4, 'shape.hue': 3, 'shape.reorder': 3, 'shape.star': 2,
    'tag.add': 4, 'tag.clear': 1,
    'drawing.add': 3, 'drawing.remove': 2, 'drawing.move': 4, 'drawing.drag': 1, 'drawing.redraw': 1,
    cursor: 6, undo: 2, restore: 0.3,
  };

  let chaosTimer = 0;
  function chaos({ rate = 5, weights = {} } = {}) {
    clearInterval(chaosTimer);
    probe();
    if (!rate) return;
    const w = Object.entries({ ...DEFAULT_WEIGHTS, ...weights }).filter(([, x]) => x > 0);
    const total = w.reduce((a, [, x]) => a + x, 0);
    chaosTimer = setInterval(() => {
      let r = Math.random() * total;
      const [type] = w.find(([, x]) => (r -= x) < 0) ?? w[0];
      act(type, actions[type]);
    }, 1000 / rate);
  }

  // ---- targeted scenarios ---------------------------------------------------------------------
  /** Everyone calls this at the same moment with the same target: edit vs remove races. */
  function race({ role, shapeId, drawingId }) {
    const S = m.shapes(), D = m.drawings();
    if (role === 'remove') {
      act('race.removeShape', () => S.removeShape(shapeId));
      act('race.removeDrawing', () => D.removeDrawing(drawingId));
    } else {
      act('race.editShape', () => S.updateShape(shapeId, { label: `${name} race`, hue: rnd(360) }));
      act('race.tagShape', () => S.addTag(shapeId, name));
      act('race.editDrawing', () => D.updateDrawing(drawingId, { x: Math.random() * 800 }));
    }
  }

  /** Writes malformed values straight into the document, as buggy or hostile peer code could. */
  function poison(kind) {
    const h = handle();
    const edit = (key, fn) => (d) => {
      const id = d.state?.[key]?.order?.[0];
      if (id) fn(d.state[key].items, String(id));
    };
    const push = (key, fields) => (d) => {
      const id = crypto.randomUUID();
      d.state[key].items[id] = { id, ...fields };
      d.state[key].order.push(id);
    };
    const P = {
      'bad-type': edit('shapes', (items, id) => (items[id].w = 'wide')),
      'no-fields': push('shapes', {}),
      'label-object': edit('shapes', (items, id) => (items[id].label = { evil: true })),
      'order-unknown-id': (d) => d.state.shapes.order.push('no-such-shape'),
      'item-null': edit('shapes.tags', (items, id) => (items[id] = null)),
      'bad-length': edit('drawings', (items, id) => (items[id].length = -5)),
      'missing-file': push('drawings', { x: 1, y: 0, length: 4, hash: `sha256-${'f'.repeat(64)}` }),
      'map-string': (d) => (d.state['shapes.starred'] = 'nope'),
      'masked-bad-entry': (d) => { d.state['shapes.starred'] ??= {}; d.state['shapes.starred'].poison = false; },
      'state-key-array': (d) => (d.state.shapes = []),
      'huge-string': edit('shapes', (items, id) => (items[id].label = 'x'.repeat(2_000_000))),
      'change-bad': (d) => {
        d.code ??= {};
        d.code.changes ??= {};
        d.code.changes.poison = { id: 'poison', name: 42, files: 'nope', at: 'later' };
      },
    };
    if (!P[kind]) throw new Error(`unknown poison ${kind}; have ${Object.keys(P).join(', ')}`);
    const d0 = JSON.parse(JSON.stringify(h.doc(), noBig));
    beforePoison = { state: d0.state, code: d0.code };
    h.change((d) => {
      d.state ??= {};
      P[kind](d);
    });
    say('event', { kind: 'poisoned', poison: kind });
    return Object.keys(P);
  }

  let beforePoison = null;
  /** Puts state and code back as they were before the last poison (writers must be quiet). */
  function unpoison() {
    if (!beforePoison) return false;
    const b = beforePoison;
    beforePoison = null;
    handle().change((d) => {
      d.state = b.state ?? {};
      d.code = b.code ?? { changes: {}, incorporated: {} };
    });
    say('event', { kind: 'unpoisoned' });
    return true;
  }

  /** Leaves the room (keeps editing locally) or rejoins it. */
  let parked = null;
  function partition(on) {
    const R = m.room();
    if (on) {
      parked = R.current.value;
      R.leave();
    } else if (parked) {
      R.join(parked);
      parked = null;
    }
    say('event', { kind: on ? 'partitioned' : 'rejoined' });
  }

  // ---- code changes ----------------------------------------------------------------------------
  const tool = (tname, input) => m.tools().runTool({ id: `stress-${Math.random()}`, name: tname, input }, {});
  /** A code change through the agent's tools, then published. shared: one file everyone edits. */
  async function codeChange({ file = `stress/${name}.js`, follows } = {}) {
    const path = file;
    const cur = __redaw.runtime.vfs.readCommitted(`live/${path}`) ?? __redaw.runtime.vfs.readCommitted(path);
    const line = `export const v_${name.replace(/\W/g, '_')}_${rnd(1e6)} = ${rnd(1000)};\n`;
    const r1 = await tool('str_replace_based_edit_tool', cur == null ? { command: 'create', path, file_text: line } : { command: 'create', path, file_text: cur + line });
    const r2 = await tool('apply_changes', { label: `${name} edits ${path}`, observe_ms: 100 });
    const entry = r2.content.match(/committed as (\S+):/)?.[1];
    const id = entry ? m.changes().publish({ name: `${name} edits ${path}`, from: { entries: [entry] }, follows }).id : null;
    say('event', { kind: 'code-change', path, ok: !r2.is_error, published: id, result: String(r2.content).slice(0, 300), edit: String(r1.content).slice(0, 120) });
    return id;
  }
  /** Tries to incorporate every incoming change: apply if clean, else record why not. */
  async function incorporate() {
    const C = m.changes();
    const out = [];
    for (const c of C.incoming.value.slice().reverse()) {
      try {
        if (C.isApplied(c)) {
          C.markApplied(c.id);
          out.push([c.id, 'same']);
          continue;
        }
        const p = C.plan(c.id);
        if (!p.clean) {
          out.push([c.id, p.missing.length ? 'missing' : 'stale']);
          continue;
        }
        const r = await C.apply(c.id, { observeMs: 100 });
        out.push([c.id, r.ok ? 'applied' : `failed: ${r.message || r.phase}`]);
      } catch (e) {
        out.push([c.id, `error: ${e.message}`]);
      }
    }
    say('event', { kind: 'incorporate', results: out });
    return out;
  }

  // ---- control ---------------------------------------------------------------------------------
  function stop() {
    clearInterval(chaosTimer);
    clearInterval(probeTimer);
    clearInterval(reportTimer);
    clearInterval(loopTimer);
    drags.forEach(clearInterval);
    po?.disconnect();
    watched?.off('change', onDoc);
    removeEventListener('error', onErr);
    removeEventListener('unhandledrejection', onErr);
    console.error = origError;
    delete window.__stress;
  }
  /** Stops writes (chaos, drags, probe) so the session can settle. */
  function quiet() {
    clearInterval(chaosTimer);
    clearInterval(probeTimer);
    drags.forEach(clearInterval);
    drags.clear();
  }

  m.changes().myName.value = name;
  window.__stress = { chaos, quiet, stop, snapshot, report, race, poison, unpoison, partition, codeChange, incorporate, st, actions };
  say('event', { kind: 'installed', name });
  return true;
};
