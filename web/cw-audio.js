// Call before mountDecoder when hosting assets somewhere other than web/cw/.
let assetBase;
export function configureDecoderAssets(url) { assetBase = new URL(url, document.baseURI); }
const assetUrl = name => new URL(name, assetBase || new URL("web/cw/", document.baseURI));
let worker,
  callback,
  loading,
  session,
  generation = 0,
  loadReject;
const emit = (data) => callback?.(JSON.stringify(data));
const contextClosures = new WeakMap();
function closeContext(context) {
  if (contextClosures.has(context)) return contextClosures.get(context);
  const closing = (async () => {
    if (context.state === "closed") return;
    try {
      await context.close();
    } catch (error) {
      if (context.state !== "closed") throw error;
    }
  })();
  contextClosures.set(context, closing);
  return closing;
}
export function initDecoder(handler) {
  callback = handler;
}
export async function mountDecoder() {
  if (loading) return loading;
  const instance = new Worker(assetUrl("cw-worker.js"));
  worker = instance;
  loading = new Promise((resolve, reject) => {
    loadReject = reject;
    const timeout = setTimeout(
      () => fail("CW model loading timed out. Close and reopen the decoder."),
      90000,
    );
    function fail(message) {
      clearTimeout(timeout);
      reject(new Error(message));
      void stopAudio(false).catch(() => {});
      emit({ type: "error", message });
    }
    instance.onerror = (event) =>
      fail(event.message || "CW worker could not start");
    instance.onmessage = ({ data }) => {
      if (worker !== instance) return;
      if (data.type === "ready") {
        clearTimeout(timeout);
        resolve();
        emit({
          type: "status",
          message:
            "Model ready · select your radio audio input and start listening",
        });
      } else if (data.type === "error") fail(data.message);
      else if (
        data.type === "text" && session &&
        data.id === session.id && data.epoch === session.epoch
      )
        emit(data);
    };
    instance.postMessage({ type: "load" });
  });
  await loading;
  await devices();
}
async function devices() {
  if (!navigator.mediaDevices)
    throw new Error("Audio input requires HTTPS or localhost");
  const list = await navigator.mediaDevices.enumerateDevices();
  emit({
    type: "devices",
    devices: list
      .filter((d) => d.kind === "audioinput")
      .map((d, i) => ({
        id: d.deviceId,
        label: d.label || `Audio input ${i + 1}`,
      })),
  });
}
export async function startAudio(device) {
  if (!worker || !loading) throw new Error("Open the decoder first");
  await stopAudio();
  const id = ++generation;
  const context = new AudioContext();
  let stream;
  try {
    await context.resume();
    await context.audioWorklet.addModule(assetUrl("mic-worklet.js"));
    if (id !== generation) {
      await closeContext(context);
      return;
    }
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: device ? { exact: device } : undefined,
        channelCount: 1,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
    if (id !== generation) {
      stream.getTracks().forEach((t) => t.stop());
      await closeContext(context);
      return;
    }
    const source = context.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(context, "pota-cw-microphone");
    session = { id, context, stream, source, node, epoch: 0, nextSequence: 0 };
    worker.postMessage({ type: "start", id, epoch: 0, rate: context.sampleRate });
    node.port.onmessage = ({ data }) => {
      if (session?.id === id) {
        session.nextSequence = data.sequence + 1;
        worker?.postMessage({ type: "samples", id, ...data }, [
          data.samples.buffer,
        ]);
      }
    };
    source.connect(node);
    node.connect(context.destination);
    for (const track of stream.getTracks())
      track.onended = () => {
        if (session?.id === id) {
          void stopAudio(false).catch(() => {});
          emit({ type: "error", message: "Audio input disconnected" });
        }
      };
    emit({
      type: "listening",
      message:
        "Listening · DeepCW 400–1200 Hz · decoding runs a few seconds behind audio",
    });
    await devices();
  } catch (error) {
    // A published session owns its cleanup. Closing it here as well used to
    // replace the startup failure with "Cannot close a closed AudioContext".
    if (session?.id === id) await stopAudio(false).catch(() => {});
    else {
      stream?.getTracks().forEach((t) => {
        t.onended = null;
        t.stop();
      });
      await closeContext(context).catch(() => {});
    }
    throw error;
  }
}
export function clearDecoder() {
  if (session) {
    // Reject inference already in flight for the previous station. Keep the
    // microphone running and resume at its next absolute chunk sequence.
    session.epoch++;
    worker?.postMessage({
      type: "start",
      id: session.id,
      epoch: session.epoch,
      rate: session.context.sampleRate,
      sequence: session.nextSequence,
    });
  }
  emit({ type: "text", text: "", pending: "" });
}
export async function stopAudio(notify = true) {
  generation++;
  const active = session;
  session = null;
  worker?.postMessage({ type: "stop" });
  if (active) {
    active.node.port.onmessage = null;
    active.source.disconnect();
    active.node.disconnect();
    active.node.port.close();
    active.stream.getTracks().forEach((t) => {
      t.onended = null;
      t.stop();
    });
    await closeContext(active.context);
  }
  if (notify)
    emit({
      type: "stopped",
      message:
        "Audio stopped · pending final characters may not have committed",
    });
}
export function stopDecoder() {
  void stopAudio().catch((error) =>
    emit({ type: "error", message: error.message || String(error) }),
  );
  loadReject?.(new Error("Decoder closed"));
  loadReject = null;
  worker?.terminate();
  worker = null;
  loading = null;
}
globalThis.addEventListener("pagehide", stopDecoder);
