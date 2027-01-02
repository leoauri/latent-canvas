# The tiny models test/models.mjs runs: every shape of model the runner has to take, with sums you can do in your head.
#
#   uv run --with onnx python test/fixtures/models/make.py        (writes <name>.onnx, .model.json / .anira.json, .meta.json here)
import json
import pathlib

import numpy as np
from onnx import TensorProto, checker, helper, numpy_helper, save

HERE = pathlib.Path(__file__).parent
N = 512  # samples per inference


def model(name, nodes, inputs, outputs, consts={}, dtype=TensorProto.FLOAT):
    info = lambda ts: [helper.make_tensor_value_info(n, dtype, s) for n, s in ts.items()]
    init = [numpy_helper.from_array(np.asarray(v), k) for k, v in consts.items()]
    m = helper.make_model(helper.make_graph(nodes, name, info(inputs), info(outputs), init), opset_imports=[helper.make_opsetid("", 13)], ir_version=8)
    checker.check_model(m)
    save(m, HERE / f"{name}.onnx")


def spec(name, shape, role="streamed", **more):
    tags = ["batch", "channel", "time"] if role != "static" else ["any"] * len(shape)
    return {"name": name, "role": role, "axes": [[t, n] for t, n in zip(tags, shape)], **more}


def config(name, inputs, outputs, meta=None):
    doc = {"models": [{"engine": "onnxruntime", "path": f"{name}.onnx"}], "inputs": inputs, "outputs": outputs}
    (HERE / f"{name}.model.json").write_text(json.dumps(doc) + "\n")
    if meta:
        (HERE / f"{name}.meta.json").write_text(json.dumps(meta) + "\n")


def config2(name, inputs, outputs, channels_in, channels_out, sizes_in, sizes_out, pairs=(), meta=None):
    """A 2.x document, as today's exports write them."""
    doc = {
        "inference_config": {
            "model_data": [{"model_path": f"{name}.onnx", "inference_backend": "ONNX"}],
            "tensor_shape": [{"input_shape": inputs, "output_shape": outputs}],
            "processing_spec": {"preprocess_input_channels": channels_in, "postprocess_output_channels": channels_out, "preprocess_input_size": sizes_in, "postprocess_output_size": sizes_out},
            "max_inference_time": 5.0,
        }
    }
    if pairs:
        doc["state_config"] = {"state_pairs": [{"output_tensor": o, "input_tensor": i} for i, o in pairs]}
    (HERE / f"{name}.anira.json").write_text(json.dumps(doc) + "\n")
    if meta:
        (HERE / f"{name}.meta.json").write_text(json.dumps(meta) + "\n")


node = helper.make_node
mono, stereo, lat = [1, 1, N], [1, 2, N], [1, 4, 1]
f32 = lambda *v: np.array(v, dtype=np.float32)

# audio -> audio, with a parameter that is 1 unless something says otherwise
model("gain", [node("Mul", ["audio", "gain"], ["louder"])], {"audio": mono, "gain": [1]}, {"louder": mono})
config("gain", [spec("audio", mono), spec("gain", [1], "static")], [spec("louder", mono)], {"defaults": {"gain": 1}})

# a stereo stream: left and right change places
model("swap", [node("Gather", ["audio", "order"], ["swapped"], axis=1)], {"audio": stereo}, {"swapped": stereo}, {"order": np.array([1, 0])})
config("swap", [spec("audio", stereo)], [spec("swapped", stereo)])

# two inputs of audio -> their difference (so that it shows which is which)
model("minus", [node("Sub", ["a", "b"], ["difference"])], {"a": mono, "b": mono}, {"difference": mono})
config("minus", [spec("a", mono), spec("b", mono)], [spec("difference", mono)])

# audio and latents in -> audio: scaled by the latent's first channel
model("scale", [node("Gather", ["z", "first"], ["k"], axis=1), node("Mul", ["audio", "k"], ["scaled"])], {"audio": mono, "z": lat}, {"scaled": mono}, {"first": np.array([0])})
config("scale", [spec("audio", mono), spec("z", lat)], [spec("scaled", mono)])

# audio in -> twice it, its mean as 4 latents, and its peak as a value that is read whole
model(
    "split",
    [node("Add", ["audio", "audio"], ["twice"]), node("ReduceMean", ["audio"], ["m"], axes=[2]), node("Expand", ["m", "four"], ["means"]), node("ReduceMax", ["audio"], ["top"], axes=[0, 1, 2], keepdims=0), node("Reshape", ["top", "one"], ["peak"])],
    {"audio": mono},
    {"twice": mono, "means": lat, "peak": [1]},
    {"four": np.array([1, 4, 1]), "one": np.array([1])},
)
config("split", [spec("audio", mono)], [spec("twice", mono), spec("means", lat), spec("peak", [1], "static")])

# latents -> latents, one frame for each
model("turn", [node("Neg", ["z"], ["turned"])], {"z": lat}, {"turned": lat})
config("turn", [spec("z", lat)], [spec("turned", lat)])

# an encoder and a decoder as 2.x documents: 4 latents a block at 24 kHz (the decoder counts its blocks, in a state)
meta = {"sample_rate": 24000, "latent_channels": 4, "quantum": N}
model("encode", [node("ReduceMean", ["audio"], ["m"], axes=[2]), node("Expand", ["m", "four"], ["z"])], {"audio": mono}, {"z": lat}, {"four": np.array([1, 4, 1])})
config2("encode", [mono], [lat], [1], [4], [N], [1], meta=meta)
model(
    "decode",
    [node("ReduceMean", ["z"], ["m"], axes=[1]), node("Expand", ["m", "block"], ["held"]), node("Add", ["count", "one"], ["next"]), node("Mul", ["next", "none"], ["nothing"]), node("Add", ["held", "nothing"], ["audio"])],
    {"z": lat, "count": [1, 1, 1]},
    {"audio": mono, "next": [1, 1, 1]},
    {"block": np.array(mono), "one": f32(1), "none": f32(0)},
)
config2("decode", [lat, [1, 1, 1]], [mono, [1, 1, 1]], [4, 1], [1, 1], [1, 0], [N, 0], pairs=[(1, 1)], meta=meta)

# no stream in: a constant as loud as its parameter; and no stream out: only a value to read
model("make", [node("Expand", ["level", "block"], ["made"])], {"level": [1]}, {"made": mono}, {"block": np.array(mono)})
config("make", [spec("level", [1], "static")], [spec("made", mono)], {"defaults": {"level": 0.25}})
model("meter", [node("ReduceMax", ["audio"], ["top"], axes=[0, 1, 2], keepdims=0), node("Reshape", ["top", "one"], ["peak"])], {"audio": mono}, {"peak": [1]}, {"one": np.array([1])})
config("meter", [spec("audio", mono)], [spec("peak", [1], "static")])

# In a folder of its own, for test/audiohealth.mjs: what comes in, after multiplying matrices for longer than it lasts
HERE = HERE / "slow"
HERE.mkdir(exist_ok=True)
model(
    "slow",
    [node("ReduceMean", ["audio"], ["m"], axes=[1, 2], keepdims=0), node("Expand", ["m", "big"], ["x0"]), *[node("MatMul", [f"x{i}", "x0"], [f"x{i + 1}"]) for i in range(4)], node("ReduceMean", ["x4"], ["y"], keepdims=0), node("Mul", ["y", "none"], ["nothing"]), node("Add", ["audio", "nothing"], ["out"])],
    {"audio": mono},
    {"out": mono},
    {"big": np.array([1024, 1024]), "none": f32(0)},
)
config("slow", [spec("audio", mono)], [spec("out", mono)])
