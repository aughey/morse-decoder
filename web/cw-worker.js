// DeepCW inference and posterior stitching: e04, MIT (vendor/LICENSE-DEEPCW.txt).
// Uses the morse-copy integration as a reference, with bounded continuous capture.
importScripts("vendor/ort/ort.wasm.min.js", "deepcw-core.js");
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = new URL("vendor/ort/", self.location.href).href;
let session,
  metadata,
  Resampler,
  turn,
  busy = false;

async function pump() {
  if (busy || !turn) return;
  busy = true;
  const active = turn;
  try {
    while (
      turn === active &&
      active.total - active.processed >= metadata.sample_rate &&
      active.total >= metadata.sample_rate * 2
    ) {
      const end = active.total;
      const decoder = active.decoder;
      const startFrame = decoder.stitcher.getWindowStartFrame(end);
      const offset = startFrame * decoder.stitcher.hopLength - active.base;
      if (offset < 0)
        throw new Error("Decoder fell behind the audio; restart listening");
      const input = active.audio.slice(offset);
      const tensor = audioToSpectrogram(input, metadata);
      const outputs = await session.run({ [metadata.onnx_input_name]: tensor });
      if (turn !== active) return;
      const scores = outputs[metadata.onnx_output_name];
      decoder.stitcher.addWindow(
        startFrame,
        scores.data,
        scores.dims[1],
        false,
      );
      const { committed, pending } = decoder.stitcher.take(false);
      if (committed?.text)
        active.text = (
          active.text +
          (committed.prependSpace && active.text ? " " : "") +
          committed.text
        ).slice(-32000);
      active.processed = end;
      postMessage({
        type: "text",
        id: active.id,
        epoch: active.epoch,
        text: active.text,
        pending: pending?.text || "",
      });
      // Keep the newest 16 seconds. All frame/sample offsets remain absolute.
      const trim = Math.max(0, active.audio.length - metadata.sample_rate * 16);
      if (trim) {
        active.audio = active.audio.slice(trim);
        active.base += trim;
      }
    }
  } catch (e) {
    if (turn === active) {
      turn = null;
      postMessage({ type: "error", message: e.message || String(e) });
    }
  } finally {
    busy = false;
    if (turn && turn !== active) pump();
  }
}

self.onmessage = async ({ data }) => {
  try {
    if (data.type === "load") {
      Resampler = (await import("./audio-core.js")).LinearResampler;
      const response = await fetch("models/deepcw.onnx.json");
      if (!response.ok) throw new Error("Cannot load DeepCW metadata");
      metadata = await response.json();
      session = await ort.InferenceSession.create("models/deepcw.onnx", {
        executionProviders: ["wasm"],
      });
      postMessage({ type: "ready" });
    } else if (data.type === "start") {
      if (!session) throw new Error("Load the CW model first");
      turn = {
        id: data.id,
        epoch: data.epoch,
        audio: new Float32Array(0),
        base: 0,
        total: 0,
        processed: 0,
        sequence: data.sequence ?? 0,
        decoder: new Decoder(session, metadata),
        resampler: new Resampler(data.rate, metadata.sample_rate),
        text: "",
      };
    } else if (data.type === "stop") {
      turn = null;
    } else if (data.type === "samples" && turn && data.id === turn.id) {
      if (data.sequence !== turn.sequence++)
        throw new Error("Audio discontinuity; restart listening");
      const samples = turn.resampler.push(data.samples);
      const audio = new Float32Array(turn.audio.length + samples.length);
      audio.set(turn.audio);
      audio.set(samples, turn.audio.length);
      turn.audio = audio;
      turn.total += samples.length;
      if (turn.total - turn.processed > metadata.sample_rate * 8)
        throw new Error(
          "CW inference cannot keep up with the audio; restart listening",
        );
      if (audio.length > metadata.sample_rate * 25)
        throw new Error("CW audio buffer exceeded its limit");
      pump();
    }
  } catch (e) {
    turn = null;
    postMessage({ type: "error", message: e.message || String(e) });
  }
};
