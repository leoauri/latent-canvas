// The modules window: browse the library, see what a module is made of, add it to the open session or
// take it out again. Where it overlaps with the session's code, an agent can be asked to work it out.
import { useState, useEffect } from 'preact/hooks';
import { vfs, vfsVersion, persist } from '@live/runtime';
import { registerWindowKind, FloatingWindow } from '../ui/FloatingWindow.jsx';
import { toggleWindow, findWindow } from '../ui/windows.js';
import * as modules from './modules.js';
import * as changes from './changes.js';
import * as session from './session.js';
import { startAgentTask } from '../chat/tasks.js';
import './net.css';

// Kept outside the components: adding a module re-renders the page from the root.
const busy = persist('net.modulesWindow.busy', null); // { id, verb }
const messages = persist('net.modulesWindow.messages', {}); // id -> { text, error? }
const query = persist('net.modulesWindow.query', '');
const say = (id, m) => (messages.value = { ...messages.peek(), [id]: m });

async function run(id, verb, fn) {
  busy.value = { id, verb };
  say(id, null);
  try {
    const r = await fn();
    if (r && !r.ok && !r.needsAgent) say(id, { error: true, text: r.message });
  } catch (e) {
    say(id, { error: true, text: String(e?.message || e) });
  } finally {
    busy.value = null;
  }
}

/** Hands a module that overlaps with the session's code to an agent, in a new chat. */
function resolveWithAgent(id) {
  const b = modules.blocked.peek()[id];
  if (!b) throw new Error('nothing to resolve');
  startAgentTask({ title: `${b.verb === 'add' ? 'Add' : 'Remove'} module ${modules.inLibrary(id)?.name ?? id}`, overlayId: b.overlayId, prompt: modules.brief(id) });
}

function Code({ m }) {
  return (
    <details class="net-codefold">
      <summary>
        Code · {m.files.length} file{m.files.length === 1 ? '' : 's'}
        {m.edits.length > 0 && `, edits ${m.edits.map((f) => f.path).join(', ')}`}
      </summary>
      <ul class="net-files">
        {m.files.map((f) => (
          <li key={f.path}>
            <details>
              <summary>{modules.rootOf(m.id)}{f.path}</summary>
              <pre class="net-code">{f.source}</pre>
            </details>
          </li>
        ))}
        {m.edits.map((f) => (
          <li key={`edit:${f.path}`}>
            <details>
              <summary>{f.path} (edits)</summary>
              <pre class="net-code">{changes.formatPatch([f])}</pre>
            </details>
          </li>
        ))}
      </ul>
    </details>
  );
}

function ModuleItem({ m, ready }) {
  vfsVersion.value;
  changes.published.value;
  const have = vfs.modules.get(m.id);
  const blocked = modules.blocked.value[m.id];
  const msg = messages.value[m.id];
  const working = busy.value?.id === m.id ? busy.value.verb : null;
  const off = !ready || !!busy.value || !!vfs.trial;
  const needs = have ? [] : (m.requires ?? []).filter((r) => !vfs.modules.has(r));
  const by = have ? modules.requiredBy(m.id) : [];
  return (
    <li class="net-change" data-module={m.id}>
      <div class="net-row">
        <strong class="net-grow" title={m.id}>{m.name}</strong>
        {have && <span class="net-tag net-tag-used">added</span>}
        {have && modules.isModified(have) && <span class="net-tag" title="Its code was changed in this session">modified</span>}
        {m.local && <span class="net-tag" title="Changes only your page; it isn't published to the session">only for you</span>}
      </div>
      <div class="net-muted">
        {have?.version ?? m.version}
        {have && m.files && have.version !== m.version && ` (library: ${m.version})`}
        {!m.files && ' · from a peer, not in your library'}
        {needs.length > 0 && ` · also adds ${needs.join(', ')}`}
        {by.length > 0 && ` · needed by ${by.join(', ')}`}
      </div>
      {m.description && <p class="net-intent">{m.description}</p>}
      {m.files && <Code m={m} />}
      {blocked && (
        <p class="net-warn">
          {blocked.error ? `It didn't run: ${blocked.error}` : `It overlaps with this session's code in ${[...new Set([...blocked.conflicts, ...blocked.failures].map((x) => x.path))].join(', ')}. Nothing was changed.`}
        </p>
      )}
      <div class="net-row net-actions">
        {blocked && (
          <button class="net-approve" disabled={off} onClick={() => run(m.id, 'resolve', () => resolveWithAgent(m.id))}>
            Resolve with agent
          </button>
        )}
        {have ? (
          <button disabled={off || by.length > 0} onClick={() => run(m.id, 'remove', () => modules.remove(m.id))} title={by.length ? `${by.join(', ')} needs it` : 'Takes its code out of this session, on this page'}>
            {working === 'remove' ? 'Removing…' : 'Remove'}
          </button>
        ) : (
          <button disabled={off} onClick={() => run(m.id, 'add', () => modules.add(m.id))} title={m.local ? 'Adds it on this page' : 'Adds it here and publishes it to the session'}>
            {working === 'add' ? 'Adding…' : blocked ? 'Try again' : 'Add'}
          </button>
        )}
      </div>
      {msg && <p class={msg.error ? 'net-error' : 'net-ok'}>{msg.text}</p>}
    </li>
  );
}

function ModulesBody() {
  vfsVersion.value;
  const [, tick] = useState(0);
  useEffect(() => vfs.onTrial(() => tick((n) => n + 1)), []);
  useEffect(() => void modules.refresh(), []);
  const ready = session.status.value === 'ready';
  const lib = modules.library.value;
  const q = query.value.trim().toLowerCase();
  const usable = (lib ?? []).filter((m) => !m.error);
  const foreign = [...vfs.modules.values()].filter((m) => !usable.some((l) => l.id === m.id)).map(({ id, name, version }) => ({ id, name, version }));
  const shown = [...usable, ...foreign].filter((m) => !q || `${m.id} ${m.name} ${m.description ?? ''}`.toLowerCase().includes(q));
  const broken = (lib ?? []).filter((m) => m.error);
  // What peers brought into this session that isn't here yet: applied from the Changes window.
  const offered = changes.incoming.value.filter((c) => c.module && !vfs.modules.has(c.module.id));
  return (
    <div class="net-body net-modules">
      {!ready && <p class="net-muted">No session open: modules are added to a session.</p>}
      {offered.length > 0 && (
        <section>
          <label class="net-label">Used in this session</label>
          <ul class="net-list">
            {offered.map((c) => (
              <li key={c.id}>
                <span class="net-grow" title={modules.moduleLabel(c)}>{c.name} <span class="net-muted">by {c.author}</span></span>
                <button class="net-small" onClick={() => findWindow('changes') || toggleWindow('changes', {}, { rect: { w: 420, h: 620 } })}>See in Changes</button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section>
        <label class="net-label">Library</label>
        {(usable.length > 5 || q) && <input class="net-search" value={query.value} placeholder="Search modules" onInput={(e) => (query.value = e.currentTarget.value)} />}
        {lib === null ? (
          <p class="net-muted">Loading…</p>
        ) : shown.length ? (
          <ul class="net-list net-change-list">{shown.map((m) => <ModuleItem key={m.id} m={m} ready={ready} />)}</ul>
        ) : (
          <p class="net-muted">{q ? 'No module matches.' : 'The library has no modules yet.'}</p>
        )}
        {broken.map((m) => <p key={m.id} class="net-error">{m.id}: {m.error}</p>)}
        {modules.libraryError.value && <p class="net-error">The library can't be read: {modules.libraryError.value}</p>}
      </section>
    </div>
  );
}

const RECT = { rect: { w: 400, h: 520 } };
const unregister = registerWindowKind('modules', {
  render: (win) => (
    <FloatingWindow win={win} title="Modules" class="net-window">
      <ModulesBody />
    </FloatingWindow>
  ),
});

export function ModulesPill() {
  return (
    <button class={`net-pill${findWindow('modules') ? ' net-pill-on' : ''}`} onClick={() => toggleWindow('modules', {}, RECT)} title="Modules: add features to this session">
      Modules
    </button>
  );
}

export function dispose() {
  unregister();
}
