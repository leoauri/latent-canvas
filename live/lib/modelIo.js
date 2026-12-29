// What goes in and out of a model, read from its config alone: no engine, no weights. So everyone in a session knows
// a model's inputs and outputs, also with the engine off, and the runner (streamModel.js) sees them the same way.
//
// A model runs unit by unit: each inference takes one unit from every streamed input and gives one on every streamed
// output. What a unit is depends on the tensor's kind:
//   audio    `samples` samples of `channels` channels
//   latent   `samples` frames (mostly one), each `dim` wide
// The config gives shapes, not kinds. The meta file can say (`tensors`, below); where it doesn't:
//   one time step per inference       -> latents
//   several, one channel              -> audio
//   several, more than one channel    -> audio if it advances about as fast as the model's fastest tensor (32 steps an
//                                        inference or more, and an eighth of the fastest at least), else latents
// Tensors that are read whole at each inference (anira's Static role) are parameters (in) and values (out). States are
// carried by anira and don't show.
//
// The meta contract (every key optional; the rest is kept on `model.meta` and not read here):
// - `sample_rate`: the model's own audio rate (audio is resampled to and from the context's). With several audio tensors
//   that advance differently, it is the rate of the first audio input, or else the first audio output.
// - `frame_rate`: inferences per second of a model without audio, or `sample_rate` and `quantum` (samples per frame).
//   Without them it has no rate of its own and makes one step for every frame it gets.
// - `quantum`: also the steps per inference of a tensor whose time axis is "dynamic" (default 1024, within its window).
// - `model`: a display name.
// - `tensors`: { <tensor name>: 'audio' | 'latent' }, what a streamed tensor carries.
// - `optional`: [<input names>] that may stay unconnected (not the first streamed one: its voices are the model's). The model takes zeros there for "nothing", which only its maker
//   can know: any other input has to have a stream for the model to run.
// - `defaults`: { <parameter name>: number | number[] }, its value while nothing sets it (default 0, as in anira).
// - `control`: an array naming the channels of a streamed input, in order, when that input is a
//   control tensor (channels x samples per unit) rather than audio. Its length must equal the
//   input's channel extent. Channels named `time_s` are filled by the host (seconds since the
//   voice's first unit, per sample); every other channel is fed from the latent frame reaching the
//   model, in order, held over the unit's samples. The model then takes latents of `input.dim`
//   (the fed channels) at one frame per unit, beside `input.channels` (the tensor's width).

const roleOf = (spec) => spec.role ?? 'streamed';
const extent = (spec, tag) => spec.axes?.find(([t]) => t === tag)?.[1];
const product = (list) => list.reduce((a, n) => a * n, 1);

/** A 2.x document as the parts of a 3.x one that are read here, named as anira's own upgrade names them. */
function fromV2(doc) {
  const c = doc.inference_config, shape = [c.tensor_shape].flat()[0], spec = c.processing_spec ?? {};
  const pairs = doc.state_config?.state_pairs ?? [];
  const side = (which, shapes, channels, sizes, state) =>
    (Array.isArray(shapes?.[0]) ? shapes : [shapes]).map((s, i) => {
      const n = channels?.[i] ?? 1, hop = sizes?.[i] ?? product(s) / n, name = `${which}_${i}`;
      if (state.has(i)) return { name, role: 'state' };
      if (!hop) return { name, role: 'static', axes: s.map((e) => ['any', e]) };
      return { name, axes: [['channel', n], ['time', hop]] };
    });
  return {
    inputs: side('input', shape.input_shape, spec.preprocess_input_channels, spec.preprocess_input_size, new Set(pairs.map((p) => p.input_tensor))),
    outputs: side('output', shape.output_shape, spec.postprocess_output_channels, spec.postprocess_output_size, new Set(pairs.map((p) => p.output_tensor))),
  };
}

/** Gives "dynamic" time axes the extent they will run at (changes `v3`): meta.quantum steps, within the tensor's window. */
export function fixDynamic(v3, meta) {
  for (const s of [...(v3.inputs ?? []), ...(v3.outputs ?? [])]) {
    const axis = s.axes?.find(([t, n]) => t === 'time' && !Number.isInteger(n));
    if (!axis) continue;
    const [num, den] = s.time_ratio?.[1] > 0 ? s.time_ratio : [1, 1], overlap = s.overlap ?? 0, { min = 1, max } = s.window ?? {};
    axis[1] = Math.max(min, Math.min(Number.isInteger(max) ? max : Infinity, Math.round(((meta.quantum || 1024) * num) / den) + overlap));
    if (s.window) s.window = { min: axis[1], max: axis[1] };
  }
  return v3;
}

/**
 * { inputs, outputs, params, values, unitRate } of a config in v3 spelling. inputs and outputs are the streamed tensors:
 * { name, slot, kind, channels, samples, dim (latents), control?, optional? }. params: { name, slot, size, value }, values:
 * { name, slot, size }. unitRate: inferences per second, given the rate audio has where meta doesn't say it; null: as
 * many as frames come. `hop`: samples per inference of the audio that sample_rate is about (0 without audio).
 */
export function describeIo(v3, meta, defaultRate) {
  const { inputs = [], outputs = [] } = fixDynamic(v3, meta);
  for (const s of [...inputs, ...outputs]) if (roleOf(s) === 'buffer') throw new Error(`${s.name}: anira can't run a model on a stream if a tensor has the role buffer (a whole file or picture at once)`);
  const hopOf = (s) => (s.window?.max ?? extent(s, 'time')) - (s.overlap ?? 0);
  const streams = [...inputs, ...outputs].filter((s) => roleOf(s) === 'streamed');
  for (const s of streams) if (!(hopOf(s) > 0)) throw new Error(`${s.name}: a streamed tensor needs a time axis that advances`);
  const fastest = Math.max(0, ...streams.map(hopOf));
  const control = Array.isArray(meta.control) ? meta.control : null;
  const controlled = control && inputs.find((s) => roleOf(s) === 'streamed' && (extent(s, 'channel') ?? 1) === control.length && hopOf(s) > 1);
  if (control && !controlled) throw new Error(`meta.control names ${control.length} channels, the model's inputs have ${inputs.filter((s) => roleOf(s) === 'streamed').map((s) => extent(s, 'channel') ?? 1).join(', ') || 'none'}`);
  const stream = (s) => {
    const channels = extent(s, 'channel') ?? 1, samples = hopOf(s), t = { name: s.name, slot: (inputs.includes(s) ? inputs : outputs).indexOf(s) };
    if (inputs.includes(s) && s !== streams[0] && meta.optional?.includes?.(s.name)) t.optional = true;
    if (s === controlled) {
      const dim = control.filter((n) => n !== 'time_s').length;
      if (!dim) throw new Error('meta.control names no channel the latents feed (every one is time_s)');
      return { ...t, kind: 'latent', channels, samples, control, dim };
    }
    const said = meta.tensors?.[s.name];
    if (said !== undefined && said !== 'audio' && said !== 'latent') throw new Error(`meta.tensors: ${s.name} is “${said}”, neither audio nor latent`);
    const audio = said ? said === 'audio' : samples > 1 && (channels === 1 || (samples >= 32 && samples * 8 >= fastest));
    return audio ? { ...t, kind: 'audio', channels, samples } : { ...t, kind: 'latent', channels, samples, dim: channels };
  };
  const pick = (list, role) => list.filter((s) => roleOf(s) === role);
  const whole = (list) => (s) => ({ name: s.name, slot: list.indexOf(s), size: product((s.axes ?? []).map(([, n]) => n)) });
  const params = pick(inputs, 'static').map(whole(inputs)).map((p) => {
    const v = [meta.defaults?.[p.name] ?? 0].flat();
    if (v.length !== 1 && v.length !== p.size) throw new Error(`meta.defaults: ${p.name} has ${p.size} values, not ${v.length}`);
    return { ...p, value: v.length === p.size ? v : Array(p.size).fill(v[0]) };
  });
  const io = { inputs: pick(inputs, 'streamed').map(stream), outputs: pick(outputs, 'streamed').map(stream), params, values: pick(outputs, 'static').map(whole(outputs)) };
  if (!io.inputs.length && !io.outputs.length) throw new Error('the model has no streamed input or output, so nothing says when it runs');
  const clock = [...io.inputs, ...io.outputs].find((t) => t.kind === 'audio' || t.control);
  io.hop = clock?.samples ?? 0;
  io.unitRate = clock ? (meta.sample_rate || defaultRate) / clock.samples : meta.frame_rate || (meta.sample_rate && meta.quantum ? meta.sample_rate / meta.quantum : null);
  return io;
}

/** The same from the text of a config file, 2.x or 3.x. */
export function readIo(configText, meta, defaultRate) {
  const doc = JSON.parse(configText);
  return describeIo(doc.inference_config ? fromV2(doc) : doc, meta, defaultRate);
}

/** Frames per unit that travel as frames of their own: a control input takes one and holds it. */
export const framesOf = (t) => (t.control ? 1 : t.samples ?? 1);
