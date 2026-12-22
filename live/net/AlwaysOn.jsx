// Session › Always-on peer: set one up, see which sessions it keeps, wake, put to sleep or purge them.
import { useEffect, useState } from 'preact/hooks';
import * as session from './session.js';
import * as alwaysOn from './alwaysOn.js';

const REFRESH_MS = 5000;

const STATES = {
  active: ['open', 'Active', 'Its peer is running and syncs this session'],
  starting: ['connecting', 'Starting', 'Its peer is starting'],
  queued: ['connecting', 'Waiting', 'Waiting for another session to fall asleep: only so many run at once'],
  failing: ['closed', 'Failing', 'Its peer keeps stopping; it is tried again'],
  asleep: ['idle', 'Asleep', 'Not running. It wakes when someone opens the session'],
  paused: ['idle', 'Paused', 'Put to sleep by hand. It stays asleep until you wake it'],
};

const bytes = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`);
const ago = (t) => {
  if (!t) return 'never';
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m}m ago` : m < 2880 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
};
const hours = (ms) => (ms >= 5400000 ? `${Math.round(ms / 3600000)} hours` : `${Math.max(1, Math.round(ms / 60000))} minutes`);

export function AlwaysOn() {
  const config = alwaysOn.config.value;
  return config ? <Peer config={config} /> : <SetUp />;
}

function SetUp() {
  const [text, setText] = useState('');
  const [state, setState] = useState(null); // 'busy' | { error }
  const use = async () => {
    setState('busy');
    try {
      await alwaysOn.setUp(text);
    } catch (e) {
      setState({ error: e.message });
    }
  };
  return (
    <section class="net-always-on">
      <label class="net-label">Always-on peer</label>
      <p class="net-hint">
        A machine that stays in your sessions, so others can open them while you are offline. Paste the peer link its owner gave you. New
        sessions you create are then added to it. Its owner can open and edit every session it keeps.
      </p>
      <div class="net-row">
        <input placeholder="Paste a peer link" value={text} onInput={(e) => setText(e.currentTarget.value)} onKeyDown={(e) => e.key === 'Enter' && use()} />
        <button onClick={use} disabled={!text.trim() || state === 'busy'}>{state === 'busy' ? 'Connecting…' : 'Use'}</button>
      </div>
      {state?.error && <p class="net-error">{state.error}</p>}
    </section>
  );
}

function Peer({ config }) {
  const [error, setError] = useState(null);
  useEffect(() => {
    let timer = 0;
    let stopped = false;
    const loop = () => alwaysOn.refresh().finally(() => !stopped && (timer = setTimeout(loop, REFRESH_MS)));
    loop();
    return () => ((stopped = true), clearTimeout(timer));
  }, [config.link]);
  const run = async (fn) => {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e.message);
    }
  };
  const list = alwaysOn.listing.value;
  const problem = alwaysOn.problem.value;
  const cur = session.current.value;
  const kept = list?.sessions.some((s) => s.doc === cur?.doc);
  return (
    <section class="net-always-on">
      <div class="net-label">
        Always-on peer <span class={`net-dot net-${problem ? 'closed' : list ? 'open' : 'connecting'}`} title={problem ?? (list ? 'connected' : 'connecting')} />
        <span class="net-fill" />
        <label class="net-check" title="Send every session you create in this browser to the always-on peer">
          <input type="checkbox" checked={config.auto} onChange={(e) => (alwaysOn.config.value = { ...config, auto: e.currentTarget.checked })} />
          Add new sessions
        </label>
      </div>
      {problem && <p class="net-error">{problem}</p>}
      {cur && list && !kept && (
        <div class="net-row">
          <span class="net-grow net-muted">
            {cur.alwaysOn === 'pending' ? 'Adding this session…' : cur.alwaysOn === 'refused' ? cur.alwaysOnWhy : 'It does not keep this session.'}
          </span>
          {cur.alwaysOn !== 'pending' && <button class="net-small" onClick={() => run(() => alwaysOn.add(cur.doc))}>Keep this session online</button>}
        </div>
      )}
      {cur?.alwaysOn === 'pending' && !list && <p class="net-hint">This session is added as soon as the always-on peer answers.</p>}
      {list && (
        <ul class="net-list">
          {list.sessions.map((s) => (
            <Kept key={s.doc} s={s} run={run} />
          ))}
        </ul>
      )}
      {error && <p class="net-error">{error}</p>}
      {list && (
        <p class="net-hint">
          Sessions fall asleep after {hours(list.sleepAfter)} with nobody else there, and wake when someone opens them. {bytes(list.free)} free on
          its disk{list.free < list.minFree ? ': too little to take new sessions. Purge some to make room' : ''}.
        </p>
      )}
      <div class="net-row">
        <button class="net-small" onClick={() => confirm('Stop using this always-on peer in this browser? The sessions it keeps stay there.') && alwaysOn.remove()}>
          Stop using it
        </button>
      </div>
    </section>
  );
}

function Kept({ s, run }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(null);
  const act = async (op) => {
    setAsking(false);
    setBusy(op);
    await run(() => alwaysOn.manage(op, s.doc));
    setBusy(null);
  };
  const [dot, label, title] = STATES[s.state] ?? ['idle', s.state, ''];
  const awake = ['active', 'starting', 'queued', 'failing'].includes(s.state);
  const details = [
    s.peers ? `${s.peers} other${s.peers === 1 ? '' : 's'} there now` : `others last there: ${ago(s.lastPeer)}`,
    bytes(s.size),
    !s.synced && 'no copy yet',
    s.fetching > 0 && `getting ${s.fetching} file${s.fetching === 1 ? '' : 's'}`,
    s.by?.length && `added by ${s.by.join(', ')}`,
  ].filter(Boolean);
  return (
    <li class="net-session" data-always-on={s.doc}>
      <div class="net-row">
        <span class={`net-dot net-${dot}`} title={title} />
        <span class="net-grow">{s.name}</span>
        <span class="net-muted" title={title}>{busy ? { wake: 'Waking…', sleep: 'Stopping…', purge: 'Purging…' }[busy] : label}</span>
        {!busy && !asking && (
          <>
            <button class="net-small" onClick={() => act(awake ? 'sleep' : 'wake')} title={awake ? 'Stop its peer until you wake it' : 'Start its peer'}>
              {awake ? 'Sleep' : 'Wake'}
            </button>
            <button class="net-small" onClick={() => setAsking(true)} title="Delete its files from the always-on peer">
              Purge
            </button>
          </>
        )}
      </div>
      <div class="net-muted net-kept-details">{details.join(' · ')}</div>
      {asking && (
        <div class="net-forget">
          <p class="net-hint">
            Delete “{s.name}” from the always-on peer? Copies in people's browsers stay.{' '}
            {!s.synced
              ? 'It never got a copy.'
              : s.peers
                ? `${s.peers} other${s.peers === 1 ? ' is' : 's are'} connected to it now, but may not have every file.`
                : `Someone else was last connected: ${ago(s.lastPeer)}.`}
          </p>
          {s.synced && s.lastPeer < s.lastChange && (
            <p class="net-error">Nobody has been connected since its last change, so this may be the only full copy.</p>
          )}
          <div class="net-row net-actions">
            <button class="net-small net-danger-btn" onClick={() => act('purge')}>Purge</button>
            <button class="net-small" onClick={() => setAsking(false)}>Cancel</button>
          </div>
        </div>
      )}
    </li>
  );
}
