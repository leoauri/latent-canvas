# Module library

Each folder here is a module: a feature that can be added to a session (Modules window, or the agent's
`add_module`). The folder's name is its id (lower-case letters, digits, dashes).

```
modules/<id>/
  module.json    { "name", "description", "version", "requires"?: [ids], "local"?: true }
  index.js(x)    runs when the module is loaded: registers what it adds
  …              more files (.js .jsx .ts .tsx .css .json .md .txt .html .svg), folders too
  edits.json     optional: edits to files outside this folder
  README.md, test/   not part of what is added
```

- `description` is what people and agents choose by: say what it does for them, and what it needs.
- `requires`: modules that have to be there too. They are added along with it. Only for what makes no sense without them
  (see below).
- `local`: only changes the page of whoever adds it (a view, a tool). It is never published to the session.

In a session the files are at `modules/<id>/…` of the live root, so base files are imported as
`../../net/shared.js`. `index` is loaded by itself; nothing has to import it.

## Hooks, not wiring

A module does its own thing and leaves open what it is connected to. Someone may want something quite different with it, without
the other modules here. So:

- Need only the base. `requires` is for the really obvious (clips lie on a timeline), never for being heard or being useful.
- Offer hooks where things could be connected: signals to read (`activeVector` of fulldim), functions to call (`goTo`, `record`
  of clips), streams (`clips`), a registry where others say what they need (`widths` of fulldim).
- Don't ask the user in the interface what only the wiring knows, such as a model's number of dimensions: make it a hook.
- Say what the hooks are in the README and in the prompt (`registerExtension`), and that nothing is connected yet. The agent
  writes the wiring in the session's own code, for what the user is after.

So there are no modules that only join others. Where a combination is wanted again and again, show the wiring as an example to
start from, in a file the agent can read (`modules/blocks/examples.md`).

## Things on the canvas

What is added to the canvas has its usual size on the screen at the zoom it is added at, and scales with the canvas from then on:
the canvas zooms from 0.01 to 500, and a fixed size in world units would be a speck or fill the view. So keep a size or a scale
(`1 / view.peek().zoom`, world units per px) with each thing, shared like its place, and multiply everything about it by that: line
widths, spacing, how near a press has to be. Clips (`h`), blocks and fulldim (`scale`) do.

## Adding without editing

Prefer the places made for it, so that modules don't conflict with each other or with a session's own code:

| to add | use |
| --- | --- |
| something on the canvas: drawing, HTML, presses, drops, the overview, what guides can point at (`locate`) | `addCanvasItem` (`app/canvas/items.js`) |
| things on the canvas that can be selected, moved, copied and deleted along with those of other modules | `selection`, `select`, `touching`, … of a canvas item (`app/canvas/items.js`) |
| a button in the bottom row | `addPill` (`ui/pills.jsx`) |
| a floating window | `registerWindowKind` (`ui/FloatingWindow.jsx`) |
| state everyone in the session has | `shared`, `act` (`net/shared.js`) |
| tools and instructions for the agent | `registerExtension` (`chat/extensions.js`) |
| a moment not to swap code in (recording, playing) | `addBusyReason` (`lib/busy.js`) |
| sound and models | `lib/streams.js`, `lib/models.js`, `lib/audioIO.js` |
| a place where other modules can add things | `registry` (`lib/registry.js`) |

Every one of these returns a function that takes the registration out again: call it from `dispose()`.
Prefix ids, shared keys and CSS classes with the module's id. Import cycles are an error: things that several
of the module's files need go in a file that imports none of them.

Where that isn't enough, `edits.json` changes other files, in the format of published changes:

```json
[{ "path": "app/Workspace.jsx", "edits": [{ "old_str": "exact text, found once", "new_str": "its replacement" }] }]
```

(or `{ "path", "create": "full text" }`, `{ "path", "delete": true }`). The edits must apply to the base as it is
in this repo; in a session they are merged with its own changes.

## Testing

`npm test` checks that every module here can be read and goes onto the bare base without conflicts. To test what
a module does, add it to a page as `test/modules.mjs` does with the ones in `test/fixtures/modules`. The dev server
reads the library from the folders in `REDAW_MODULE_DIRS` (separated like `PATH`, default `modules`).
