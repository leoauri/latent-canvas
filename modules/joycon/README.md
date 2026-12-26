# Joy-Cons

Reads Nintendo Switch Joy-Cons through WebHID: Chromium browsers on a computer, on https or localhost. Pair
them in the system's Bluetooth settings, add the module, and connect each once from the Joy-Cons window. Not at
the same time as `switch2osc`, which sends commands to the same controllers.

```js
import { controller, onReport } from '../joycon/controllers.js';

controller('left')?.state.value;    // the latest report; reactive
const off = onReport((state, c) => { … });    // every report, about 60 a second per controller
```

What a report has is in the prompt in `index.jsx`, which is also what the in-page agent is told. What a movement
does is not decided here: a session's own code connects it, for example to `goTo` of fulldim, `record` of clips, a block. Controllers belong to the page they are connected to; nothing is shared.

- `protocol.js`: the bytes. Its tests replay what real controllers answered (`test/joycon.test.mjs`).
- `controllers.js`: connecting, and handing the devices over when the module is reloaded.

**Copies** ignore reads at most calibration addresses and answer only for certain blocks. What stays unanswered
gets a usual value, and the window says so. Their sensors can be far off (one reads 1.7 g lying still): *Measure at
rest* corrects the gyro and is remembered per controller, by its Bluetooth address, in localStorage
(`redaw.joycon.rest`).
