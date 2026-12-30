// Export and import of sessions, in the Session window. What there is to decide (missing files, something that looks like a
// key, someone else's code) is shown before the file is saved, or before the import runs.
import { persist } from '@live/runtime';
import * as session from './session.js';
import { exportSession, readExport, importSession } from './transfer.js';

// Opening a session can swap this module: what is under way outlives that.
const job = persist('net.transfer', null); // { busy } | { error } | { ready: an export to confirm } | { review: an import to confirm }

const size = (n) => (n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} kB` : n < 1e9 ? `${(n / 1e6).toFixed(1)} MB` : `${(n / 1e9).toFixed(2)} GB`);
const count = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;
const names = (list) => list.slice(0, 8).join(', ') + (list.length > 8 ? ` and ${list.length - 8} more` : '');

function download({ blob, filename }) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  job.value = null;
}

async function run(busy, fn) {
  job.value = { busy };
  try {
    await fn();
  } catch (e) {
    job.value = { error: String(e?.message || e) };
  }
}

const doExport = () =>
  run('Exporting…', async () => {
    const r = await exportSession();
    if (r.missing.length || r.secrets.length || r.noPage) job.value = { ready: r };
    else download(r);
  });

const pick = () => {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.zip,application/zip';
  input.onchange = () => {
    const file = input.files[0];
    if (file) run('Reading…', async () => (job.value = { review: await readExport(file) }));
  };
  input.click();
};

const doImport = (x) =>
  run('Importing…', async () => {
    await importSession(x, { onProgress: (done, of) => (job.value = { busy: of ? `Importing… ${done} of ${count(of, 'asset')}` : 'Importing…' }) });
    job.value = null;
  });

export function Transfer() {
  const { busy, error, ready, review } = job.value ?? {};
  const cancel = <button onClick={() => (job.value = null)}>Cancel</button>;
  return (
    <section class="net-transfer">
      <label class="net-label">Export and import</label>
      {ready ? (
        <>
          {ready.secrets.length > 0 && (
            <p class="net-error">This looks like it holds a key or an invite link, which anyone with the file could read: {names(ready.secrets)}</p>
          )}
          {ready.missing.length > 0 && <p class="net-error">Not in this browser, so not in the export: {names(ready.missing)}</p>}
          {ready.noPage && <p class="net-error">It can be imported, but not put on a web server: {ready.noPage}</p>}
          <div class="net-row net-actions">
            <button onClick={() => download(ready)}>Save anyway</button>
            {cancel}
          </div>
        </>
      ) : review ? (
        <>
          <p class="net-hint">
            “{review.name}”{Number.isFinite(review.exported) ? `, exported ${new Date(review.exported).toLocaleDateString()}` : ''}: {count(review.assets, 'asset')}{review.assets ? ` (${size(review.bytes)})` : ''}
            {review.modules.length ? `, modules: ${review.modules.join(', ')}` : ''}.
          </p>
          {review.missing.length > 0 && <p class="net-error">Missing from the file: {names(review.missing)}</p>}
          {review.files.length > 0 && (
            <>
              <p class="net-error">
                It brings code ({count(review.files.length, 'file')}) that will run in this page, where it can read your sessions and your LLM key. Import it only if you
                trust where it comes from.
              </p>
              <div class="net-transfer-code">
                {review.files.map((f) => (
                  <details key={f.path}>
                    <summary>{f.path} <span class="net-muted">{f.kind}</span></summary>
                    {f.source != null && <pre>{f.source}</pre>}
                  </details>
                ))}
              </div>
            </>
          )}
          <div class="net-row net-actions">
            <button onClick={() => doImport(review)}>Import as a new session</button>
            {cancel}
          </div>
        </>
      ) : (
        <div class="net-row">
          <button onClick={doExport} disabled={!!busy || session.status.value !== 'ready'} title="Save the open session, with its code and assets, as a file">Export</button>
          <button onClick={pick} disabled={!!busy} title="Open an exported session as a new one">Import…</button>
          {busy && <span class="net-muted">{busy}</span>}
        </div>
      )}
      {!ready && !review && <p class="net-hint">Import the file here, or unpack it on a web server (https) for a page that shows the session.</p>}
      {error && <p class="net-error">{error}</p>}
    </section>
  );
}
