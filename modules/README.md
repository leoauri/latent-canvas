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
- `requires`: modules that have to be there too. They are added along with it.
- `local`: only changes the page of whoever adds it (a view, a tool). It is never published to the session.

In a session the files are at `modules/<id>/…` of the live root, so base files are imported as
`../../net/shared.js`. `index` is loaded by itself; nothing has to import it.

## Adding without editing

Prefer the places made for it, so that modules don't conflict with each other or with a session's own code:

| to add | use |
| --- | --- |
| something on the canvas: drawing, HTML, presses, drops, the overview | `addCanvasItem` (`app/canvas/items.js`) |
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
