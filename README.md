# redaw

A page that is live-programmed from inside itself: an in-page LLM agent (any OpenAI-compatible API) edits the
page's own modules through a chat panel, and the chat is one of those modules.

```sh
npm install
cp .env.example .env   # set OPENAI_API_KEY (only the dev proxy reads it), optionally OPENAI_BASE_URL / OPENAI_MODEL
npm run dev
```

Without a key in `.env`, the page calls the endpoint directly with a key from the chat
settings, stored in the browser (or none, for local servers like Ollama). The chat settings
can also override the endpoint per browser, which bypasses the dev proxy. That is also
how a static `npm run build` works.

`npm test` runs the test suite in `test/`: unit tests, then a build and browser tests of modules and the
always-on peer. `npm test -- --fast` runs only the unit tests. `e2e/` is for agent-driven and exploratory testing in
the browser: scenarios for a test agent, and a stress test (`npm run stress`).

## Inspecting the page's IndexedDB

The dev server relays read-only queries to an open tab (`src/db-bridge.js`), so agents and
scripts outside the browser can debug page state, e.g. page-chat transcripts with their tool calls:

```sh
H='x-redaw: 1'; DB=http://localhost:5173/__live/db
curl -sH "$H" $DB                                  # databases, stores, counts
curl -sH "$H" $DB/redaw/kv/chat.index              # chat sessions, newest first
curl -sH "$H" $DB/redaw/chats/<id>                 # one transcript (messages incl. tool_use/tool_result)
curl -sH "$H" "$DB/redaw/kv?values"                # every key and value in a store
```

Typed arrays come back as `{ $type, length, head }` unless you add `?full`. Use `?jkey=<json>` for
keys that are not strings. With several tabs open, the first one to answer wins; the response headers
`x-redaw-tab` and `x-redaw-page` name the tab that did. To choose one, add `?tab=` with its id, or with a
browser or session document that only one tab has (this goes for `/__live/ls` below too):

```sh
curl -sH "$H" http://localhost:5173/__live/tabs    # open tabs: id, browser, title, doc, visible, focused, frame
curl -sH "$H" "$DB/redaw/kv/net.sessions?tab=firefox"
```

Ids change when a tab reloads. A chat that ended in an error (bad key, rate limit, …) keeps
it as `error`, in its record and in `chat.index`.

IndexedDB lives only in the browser, so clearing site data loses it. In dev, every chat save is
also mirrored to `.redaw/chats/<id>.json` (gitignored): the same record plus its `chat.index`
entry, tool calls included. Those files outlive cleared storage and other browser profiles. Each line of
`.redaw/chat.jsonl` names its `chat` id (and `session`, the doc), so you can go from a prompt
to its full transcript:

```sh
grep -l 'clip fades' .redaw/chats/*.json
```

The page's localStorage goes through the same door at `/__live/ls` (API keys and tokens redacted):

```sh
curl -sH "$H" http://localhost:5173/__live/ls                             # every key and value
curl -sH "$H" http://localhost:5173/__live/ls/redaw.net.autoMerge.jobs    # auto-merge jobs: state, note, tries, retryAt
```

## Commit messages

Hooks append the human prompts behind each commit to its message, verbatim. Sonnet picks the
prompts that contributed to the staged diff from:

- Claude Code transcripts of this repo, and of sessions started in a parent folder that edited a file
  or ran a command in it since the last commit;
- the page chat, which the dev server logs to `.redaw/chat.jsonl` (gitignored).

Prompts whose work is still uncommitted are carried over in `.git/commit-prompts/` and
offered again at the next commit. Agent decisions are summarised only when the prompts alone
don't explain a change. `npm install` and `npm run dev` turn the hooks on (unless the clone
already has a `core.hooksPath`); by hand:

```sh
git config core.hooksPath .githooks
```

They need `claude` and Python 3.11+ (`python3`) on the PATH. If the hook can't run (either is missing, or the
Sonnet call fails), the commit is aborted with the reason; `SKIP_PROMPT_HOOK=1` skips it for
one commit. Rebases, cherry-picks and reverts keep their messages untouched.

## Layout

```
src/            bootstrap — the only code the agent cannot edit
  boot.js       starts everything; root error boundary + recovery panel (Ctrl+Alt+Z reverts)
  viewed.js     pages that show an exported session: where it is, storage in memory
  ownership.js  which lines of a file an added module brought; replacing only inside or outside them
  loader.js     in-page ES module loader: sucrase (JSX/TS) → blob URLs, staged swaps, module graph
  vfs.js        virtual file system: base (IndexedDB ↔ disk) + per-session layers + overlays + history
  errors.js     error bus: console, window errors, rejections, render errors
  runtime.js    what modules get from '@live/runtime' (persist, vfs, loader, logs, runScript)
  vendor.js     bundled packages that live modules may import by name
vite/live-plugin.js   dev-only disk API (/__live/files), watcher → page, build-time bundle
vite/signal.js  dev-only y-webrtc-compatible signaling relay at ws /__live/signal
live/           the live modules (entry: main.jsx)
  chat/         the chat UI + agent loop + tools + system prompt
  app/          the workspace you build in: a blank canvas (app/canvas/)
  lib/          audio, streams, neural models (anira), storage
  net/          multiplayer: sessions, sync, blobs (see Multiplayer)
  ui/           shared UI: floating windows, scroll memory
modules/        the module library: features to add to a session (modules/README.md)
scripts/peers.mjs the always-on peer service and its commands (peerKeeper.mjs, peer.mjs)
scripts/e2e.mjs end-to-end rig: dev server + headless tabs with separate profiles (e2e/README.md)
```

## Sessions and code

A **session** (see Multiplayer) is shared *data*: whatever its modules share, and the changes
peers published. *Code* is never shared directly. What runs on your page is built from three levels:

```
what runs = base             live/ on disk (git): the instrument, the same for every session
          + session layer    what was committed in the page while this session was open
          [+ an overlay]     only while it runs on trial: a chat's buffer or a peer's change
```

- **Base**: changed by your editor, an agent outside the browser, or git, never by the page
  (with no session open, nothing can be committed). Every session gets it;
  where a session has its own version of a file, the base change is merged under it, and the
  Changes window asks you to resolve overlaps.
- **Session layer**: per session, on this machine only. Opening another session swaps it; a new
  or joined session starts empty, on the base. Forgetting a session asks whether to keep it.
- **Overlays**: unapplied edits. Each chat has one; a peer's change is staged in one to preview,
  try, apply or adapt. Applying one commits it to the open session's layer.
- **Between peers**, code travels only as **published changes** in the session document. Nothing
  runs automatically: each peer applies (or adapts) them, one by one or by catching up on all of
  them at once. Each change records what its author had (`after`), which orders them.
- **Into the base**, code moves by promotion: an agent outside the browser reads a session's
  layer and writes it to `live/` (step 6 below).
- **Chats** belong to the page, not to a session. A chat that continues in another session is told
  that the code changed under it.

## Modules

The base is only an instrument to build on: code management, the agent, sessions, assets, a blank canvas, and
the audio and model framework. Features on top of it are **modules**, kept in `modules/` and added to a
session when wanted. `modules/README.md` describes the format and how to write one.

- Adding a module merges its code into the open session's layer. From then on it is ordinary session code:
  chats change it, `revert_applied` undoes it, and later changes to the library don't reach it. A record of
  what the module brought stays with the layer (`vfs.modules`), so that its code can be told from the rest.
- **You** add them in the Modules window. If one overlaps with the session's own code nothing is changed, and
  **Resolve with agent** hands it to an agent. Once it runs, it is published to the session (unless the module
  is only for your page).
- **Agents** have `module_library`, `add_module`, `remove_module` and `replace_in_code` (which can be limited to
  code inside or outside a module). The code doesn't pass through the conversation; they see what overlaps. They
  share one with `propose_bundle`, which you approve.
- **Peers** get a module as a published change that carries its code, so they don't need the same library. With
  Auto-merge on, one that is exactly as their own library has it and applies cleanly is applied without a review
  by an agent; anything else is reviewed like every change. Of a module they have in some version (in the session, else
  in their library), the agent gets only the difference, found by comparing the code; of an unknown one, all of it. A module changed before it was published is
  labelled as modified.

Before modules, the base had a timeline with clips, masks and a layer stack (git tag `pre-modules`). Sessions
from then keep their data but open on the bare canvas, and nothing is auto-merged in them: their code was
written for that base. New sessions are stamped with the generation of the base (`meta.base`, `live/net/base.js`).

## How a change happens

1. Edits from the agent go into its chat's own overlay (`chat:<chat id>`, a buffer other chats don't see; a chat started on a change works in that change's overlay). Nothing runs yet. `try_changes` runs them live without committing, until kept or discarded.
2. `apply_changes` is a transaction:
   - stage: compile and evaluate the changed modules plus everything that imports them, next to the old instances;
   - swap them in and re-render from the root;
   - optionally run a check script;
   - watch the whole page for errors for `observe_ms`.
3. Any error, from any module, rolls back to the old instances. The buffer is kept, and the errors go back to the agent.
4. On success the change is committed to the open session's own code (its **layer**):
   - saved to IndexedDB, with the session (store `redaw-layers`, one record per session);
   - not written to `live/`: code adapted to one session doesn't leak into others;
   - recorded in the session's history, so `revert_applied` can undo it.
5. `live/` on disk is the **base**, the code every session starts from. Edits there (your editor, an
   agent outside the browser, git) are pushed to the page by the watcher and applied without
   rollback. If the open session has its own version of the file, the edit is three-way merged
   under it. On conflict the session's version keeps running, and the Changes window (badge on its
   pill) lists the file with both diffs: use the base's version, keep the session's, or have an
   agent merge them (it gets the file with conflict markers in an overlay; applying it resolves them).
   With Auto-merge on, that agent runs in the background once the base holds still, and applies
   when you pause; what it can't decide stays in the Changes window with its reason.
   A burst of disk writes (a checkout, a merge) arrives as one batch and is applied at once. Base
   files that fail to load (e.g. they need a new export of a file the session conflicts on) keep
   their old version running, are listed in the Changes window, tried again with every later disk
   change, and land with the base merge. If the page can't boot because the session's conflicting
   files don't fit the new base, they are set aside: the base's version runs until you merge them,
   and the session's versions stay in its layer.
6. Opening another session swaps its layer in; a new or joined session starts from the base. To
   move a feature from a session into the base, have an agent read the layer
   (`curl -sH 'x-redaw: 1' localhost:5173/__live/db/redaw-layers/layers/<doc url>`) and write it to
   `live/`, then commit with a trailer `Promotes-session: <doc url>` so the commit hook quotes the
   in-app prompts behind it (page-chat turns are logged with their session and wait until then).
   Peers get a session's code only as published changes.
7. At boot, IndexedDB and disk are reconciled per file for the base: the newer mtime wins, and deletions are tracked as tombstones.

## Conventions for live modules

- Preact with JSX, using the automatic runtime. Use `@preact/signals` for shared state.
- Import live modules by relative path, and bundled packages by name. To add a package, `npm i` it and add it to `src/vendor.js`.
- Re-evaluation resets component state. `persist(key, init)` from `@live/runtime` keeps state across code swaps, not page reloads, and only on this page: what belongs to the piece goes through `shared` (below).
- Export `dispose()` to clean up timers and listeners when a module is replaced.
- Importing a `.css` file injects it, and the style is swapped with the module.
- Stacking order uses the z-index tiers in `live/main.css` (`--z-canvas`, `--z-hud`, `--z-panel`, `--z-window`, …).
  Things pinned to the canvas use `--z-canvas`, so the fixed UI (hint bar, pills, docked panels, windows)
  stays on top of them.
- To add something to the canvas or the pill row, register it instead of editing the file that renders it:
  `addCanvasItem` (`live/app/canvas/items.js`), `addPill` (`live/ui/pills.jsx`). `addBusyReason` (`live/lib/busy.js`)
  keeps auto-merge from swapping code in while something runs. `live/lib/registry.js` makes more such points.
- Audio and latent frames travel as streams: the contract is at the top of `live/lib/streams.js`.
  `live/lib/models.js` runs models on them, `live/lib/audioIO.js` has the live inputs and the speakers. What is
  connected to what is up to modules.
- Floating windows (draggable, resizable, collapsible, persisted, scroll positions inside them included) are shared: register a kind with `registerWindowKind(kind, { render })` from `live/ui/FloatingWindow.jsx` at import time, export the returned function as (or call it from) `dispose()`, and open windows with `openWindow(kind, props)` from `live/ui/windows.js`. See the comment at the top of `windows.js`.
- To point users at something new, use the guide library in `live/ui/guide/guide.js`
  (`showGuide`, `checkGuide`; the comment at its top describes steps and navigation). It points at elements,
  and at things drawn on the canvas whose item has `locate` (`live/app/canvas/items.js`). Mark
  view-only controls (tabs, disclosures) `data-inert` so a guide may click them to navigate.
- State that everyone in a session should see goes through `shared(key, signal, opts)` from `live/net/shared.js` instead of `db.sync`; name user-level changes with `act(label, fn)` so they show up as one undoable action. See Multiplayer.

## Multiplayer

A **session** is one [Automerge](https://automerge.org) document plus a room of peers editing it. The
session pill (bottom right) opens the Session window: rename it, copy the invite link, see who's
connected, undo recent actions, switch between sessions or join one from a link.

- **Invite link**: `…/#doc=automerge:<id>&room=<secret>&signal=<ws(s) URL>`. The room secret is the
  only credential: whoever has the link can join and edit, so share it like a password. It never
  reaches an HTTP server (it's in the fragment). The link names its signaling server, so everyone
  meets on the same one. It points at this page unless `REDAW_PUBLIC_URL` names another instance
  (e.g. a public static build) for people to open it on.
- **Transport** (`net/room.js`): a full WebRTC mesh (meant for up to ~20 trusted peers). The
  signaling server only relays connection setup between peers who know the room's topic (a hash of
  the secret), and that traffic is encrypted with a key derived from the secret. After that, data
  goes peer to peer.
- **What's shared** is decided per signal by the code that owns it (`net/shared.js`): in the base,
  nothing: modules share their own. Per-machine fields (an input device) stay local, and everything else (selection,
  windows, chats, your code) is local unless a module shares it. Since everyone may run different
  code, writes are per entity and field, and fields that your code doesn't know about are kept.
  A module that starts sharing a new key just writes it; peers without that code ignore it.
  Entities that fail the owning module's `valid` check (a buggy or newer peer's values) are skipped
  on read, not rendered, so they can't crash your page.
- **Export and import** (`net/transfer.js`, in the Session window): a zip with the shared state, the session's code and the
  base it ran on, and the assets they name. Without history, chats, or what modules keep only on a page. An import is a
  new, independent session; its code is shown first, is merged onto this instance's base, and is published in the new session
  as one change, so that peers can get it.
- **Exports as web pages** (`src/viewed.js`; `env.view` in live code): the same zip, unpacked into any folder of a web server, is
  a page that shows the session. It carries the built app (in dev, built for the export without the settings in `.env`). Visitors can
  play with it, on a copy in memory: nothing is stored or sent, there is no agent and there are no peers. It needs https, and for
  models and loading speed the headers that the `.htaccess` in it sets on Apache (`mod_headers`, `AllowOverride FileInfo`); elsewhere set them
  yourself: `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: require-corp`, and the `Cache-Control` it gives the
  files named after their contents (`no-cache` overall, `public, max-age=31536000, immutable` for `sha256-…` and content-hashed
  `*.js`/`*.wasm`), or each visit fetches the wasm the model threads share again. It opens on the part of the
  canvas that was in view, with the playhead where it was, and a pill shows how far loading is (whatever the page fetches counts).
- **Code changes** (`net/changes.js`, the Changes pill): what an agent commits waits in its chat as
  "Ready", and can be published only to the session it was made in. You can keep asking for changes, which join it. **Approve & publish** hides its
  onboarding guide and publishes everything as one change. The agent marks a follow-up to an
  earlier change with that change's id (`follows`). A bubble over the pill announces new changes.
  Each change shows what it follows or builds on and who has incorporated it.
  The Changes window lists only these named bundles, each with its guide: the ones waiting for
  approval, your own (`net/bundles.js`) and your peers' (new ones listed; the ones you merged or
  dismissed in a folded section under them). There is no manual publishing. Your
  bundles remember on this machine whether you publish them. A published bundle lives in the
  session document, so every peer has it, including peers who join later. **Unpublish**
  removes it from the session; peers who applied it keep it. **Publish again** restores it under
  the same id.
- **Onboarding guides** (`ui/guide/`): when an agent finishes a feature it attaches a small "this is
  new" guide: arrows with a few words, pointing at what it built. The guide shows when the agent's
  turn ends and travels with the published change, so peers who preview it see it too.
- **Previews**: while code runs on trial (not committed; session edits stay local), a frame around
  the screen names it, with Revert and Apply. It turns violet while an agent is still working on
  its preview, so nobody edits underneath it. One preview runs at a time; others asked for
  meanwhile queue up (`net/trials.js`), are listed in the frame, and start in turn.
- **Presence** (`net/presence.js`): others' cursors (interpolated)
  show on the canvas in their colour, with their name. It's never stored. Toggle it in the Session
  window or with Alt+P. Other modules share more with `presence.publish(key, signal)`.
- **History** (`net/history.js`): every change you make is an action in your local history. Undo
  reverts an action wherever nobody has changed the value since. Restore sets one entity, one key or
  everything back to how it was after any action. Both write a new change; nobody's history is
  rewound.
- **Files** (`net/blobs.js`): large data (models, audio, latents) is stored by content hash in the
  browser's private file system (OPFS) and fetched from peers that have it, in chunks that are
  verified and resumable. A dropped folder is read with its subfolders (hidden files are skipped); each file keeps
  its own name, and the folder it came from next to it, by which the Assets window groups.

`npm run stress` (`e2e/stress.mjs`) runs many peers through edit storms, races, partitions, reloads, concurrent code
changes and malformed writes. `e2e/stress/README.md` lists what each phase tries to break.

### Signaling server

`npm run dev` and `vite preview` serve one at `ws(s)://<host>/__live/signal`, and new sessions use it
by default. That works for tabs on this machine, or on your LAN if you start Vite with `--host`. To
join with people elsewhere, run a public one: any [y-webrtc](https://github.com/yjs/y-webrtc)
signaling server works. For example, on a small VPS:

```sh
PORT=4444 npx -y -p y-webrtc y-webrtc-signaling
```

Put it behind TLS (browsers on https pages need `wss://`), e.g. with Caddy:

```
signal.example.org {
  reverse_proxy localhost:4444
}
```

Then set `REDAW_SIGNAL_URL=wss://signal.example.org` in `.env` so new sessions use it, or switch an
existing session under Session › Signaling server (everyone then needs the new link). The server
sees only encrypted connection offers and peers' IP addresses, never session data.

Peers behind strict NATs may fail to connect with STUN alone; add a TURN server to `ICE_SERVERS` in
`live/net/room.js` if that happens.

### Always-on peer

A session is only available while someone who has it is online. An always-on peer is a machine that
stays in your sessions, e.g. a Raspberry Pi. Anyone can run one, and give others access to it:

```sh
npm ci && npm run build
node scripts/peers.mjs serve              # needs REDAW_SIGNAL_URL in .env, or PEERS_SIGNAL
node scripts/peers.mjs invite leo --owner # prints a peer link, once
```

Paste the link under Session › Always-on peer, once per browser. Every session you create there is then
added to the peer; it is sent again until the peer confirms it. For a session you already had, click
**Keep this session online**.

- **States**: an *active* session has a peer running (a headless browser, ~0.9 GB of memory). After 24 h
  with nobody else there it falls *asleep*: only its files stay, and it wakes when someone opens it. One
  you put to sleep by hand is *paused* until you wake it by hand. At most 4 run at once; the one idle
  longest gives way, and if all are in use the next one waits.
- **Purge** deletes a session's files from the peer. Sleeping frees memory, only purging frees disk
  space. Nothing is purged automatically: below 1 GB of free disk the peer refuses new sessions. A purged
  session comes back only if someone clicks **Keep this session online**.
- **People**: `invite <name>` makes a link for someone else. They see and manage only the sessions they
  added (10 at most, or `--max`); `--owner` links see all. `revoke <name>` ends a link.
- **Trust**: whoever runs the peer can open and edit every session it keeps. Join links are encrypted to
  the peer's key, so neither the signaling server nor others with a peer link can read them.

On the machine itself, `list`, `wake`, `sleep`, `purge` and `people` do the same from the command line.
`node scripts/peers.mjs` lists all commands and settings. State is in `.peer/keeper/`: it holds the
sessions' secrets, and losing `state.json` invalidates every peer link.

As a systemd user service (`~/.config/systemd/user/latent-canvas-peers.service`):

```ini
[Unit]
Description=latent-canvas always-on peers
After=network-online.target

[Service]
WorkingDirectory=%h/latent-canvas
ExecStart=/usr/bin/node scripts/peers.mjs serve
Restart=always
RestartSec=10
KillMode=mixed

[Install]
WantedBy=default.target
```

`scripts/peer-update.sh`, run from a timer with `PEER_SERVICE=latent-canvas-peers.service`, keeps it up to
date. To move a session from a peer that ran on its own (`scripts/peer.mjs`), stop and disable that peer,
then run `node scripts/peers.mjs adopt --env-file <its env file> --name <name>`: its profile is kept in place.
