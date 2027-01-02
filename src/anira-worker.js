// anira's worker module: every inference Worker of the page's anira context imports it before its
// loop. It defines the ONNX Runtime Web engine with several intra-op threads per inference, so a
// stateful model (whose inferences run one after another) gets more than one core. Bundled by Vite
// into one self-contained file; live/lib/anira.js gets its URL from the vendor registry.
//
// anira has one engine per Worker, and its ONNX Runtime engine holds one session: with several models at work, it would
// load the model again whenever a Worker goes from one to another. It also knows a loaded model by an address, which
// a new model can get after an old one is gone, and would then run the old one. So here a Worker has several of
// those engines, each keeping its session, and goes by the mark that live/lib/streamModel.js (modelMark) writes at the end
// of a model's file. A file without one (from a page whose live code is older) is loaded when the address changes, as anira does.
// Beside what the mark points to, each run adds how long it took, for the model's stats().
import { defineEngine, engineModel, heap } from '@anira-project/anira/scope';
import { ONNXRUNTIME_WEB_ENGINE_ID, onnxRuntimeWeb } from '@anira-project/anira/engines/onnxruntime-web';

export const ORT_THREADS = 2;
const SESSIONS = 16; // models a Worker keeps loaded; past that, the one not used for longest gives way
const MARK = /redaw-model:(\d{12})$/;
const MARK_LENGTH = 24;

defineEngine(ONNXRUNTIME_WEB_ENGINE_ID, (env) => {
  const make = onnxRuntimeWeb({ numThreads: ORT_THREADS, warmup: 2 });
  const slots = Array.from({ length: SESSIONS }, () => ({ engine: make(env), key: null, cell: 0, used: 0 }));
  let clock = 0;
  const free = (slot) => {
    if (slot.engine.session) slot.engine.releaseSession?.();
    slot.key = null;
  };
  return {
    async init() {
      for (const { engine } of slots) await engine.init();
    },
    process(ctx, prepared) {
      const t0 = performance.now();
      const model = engineModel(env, prepared);
      const cell = Number(MARK.exec(String.fromCharCode(...(model.bytes?.subarray(-MARK_LENGTH) ?? [])))?.[1] ?? 0);
      const key = cell || `at ${prepared}`;
      let slot = slots.find((s) => s.key === key);
      if (!slot) {
        // A model's cell is 0 once it was closed. One without a mark doesn't stay beside another: it can't be told when it goes.
        for (const s of slots) if (s.key !== null && (s.cell ? !heap(env.module).HEAP32[s.cell >> 2] : !cell)) free(s);
        slot = slots.find((s) => s.key === null) ?? slots.reduce((a, b) => (a.used < b.used ? a : b));
        free(slot);
        try {
          slot.engine.load(model);
        } catch {
          for (const s of slots) free(s); // out of memory, perhaps
          slot.engine.load(model);
        }
        Object.assign(slot, { key, cell });
      }
      slot.used = ++clock;
      const status = slot.engine.process(ctx, prepared);
      const { HEAP32 } = heap(env.module), at = cell >> 2;
      if (cell && HEAP32[at] === 2) {
        const us = Math.round((performance.now() - t0) * 1000);
        Atomics.add(HEAP32, at + 1, 1);
        Atomics.add(HEAP32, at + 2, us);
        if (us > HEAP32[at + 3]) HEAP32[at + 3] = us;
      }
      return status;
    },
  };
});
