import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

let moduleId = 0;
async function setup({ failDeviceRefresh = false } = {}) {
  const contexts = [];
  const workers = [];
  const nodes = [];
  const events = [];
  const documentListeners = new Map();
  const windowListeners = new Map();
  const track = {
    stopped: false,
    onended: null,
    stop() {
      this.stopped = true;
    },
  };
  let enumerations = 0;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      mediaDevices: {
        enumerateDevices: async () => {
          if (++enumerations > 1 && failDeviceRefresh)
            throw new Error("Device enumeration failed");
          return [];
        },
        getUserMedia: async () => ({ getTracks: () => [track] }),
      },
    },
  });
  globalThis.document = {
    baseURI: "http://localhost/",
    hidden: false,
    addEventListener(type, listener) { documentListeners.set(type, listener); },
  };
  globalThis.addEventListener = (type, listener) => windowListeners.set(type, listener);
  globalThis.Worker = class {
    constructor() {
      this.messages = [];
      workers.push(this);
    }
    postMessage(message) {
      this.messages.push(message);
      if (message.type === "load")
        queueMicrotask(() => this.onmessage({ data: { type: "ready" } }));
    }
    terminate() { this.terminated = true; }
  };
  globalThis.AudioContext = class {
    constructor() {
      this.state = "suspended";
      this.closeCalls = 0;
      this.sampleRate = 48000;
      this.audioWorklet = { addModule: async () => {} };
      this.destination = {};
      contexts.push(this);
    }
    async resume() {
      this.state = "running";
    }
    createMediaStreamSource() {
      return { connect() {}, disconnect() {} };
    }
    async close() {
      this.closeCalls++;
      if (this.state === "closed")
        throw new Error("Cannot close a closed AudioContext");
      this.state = "closed";
    }
  };
  globalThis.AudioWorkletNode = class {
    constructor() {
      this.port = { close() {} };
      nodes.push(this);
    }
    connect() {}
    disconnect() {}
  };
  const source = await readFile(
    new URL("../web/cw-audio.js", import.meta.url),
    "utf8",
  );
  const api = await import(
    `data:text/javascript;base64,${Buffer.from(source).toString("base64")}#${moduleId++}`
  );
  api.initDecoder((event) => events.push(JSON.parse(event)));
  await api.mountDecoder();
  return { api, contexts, track, workers, nodes, events, documentListeners, windowListeners };
}

test("hidden page keeps capturing and decoding until stopped or navigated away", async () => {
  const { api, contexts, track, workers, nodes, events, documentListeners, windowListeners } = await setup();
  try {
    await api.startAudio("");
    const worker = workers[0];
    const start = worker.messages.find(message => message.type === "start");
    for (const hidden of [true, false, true]) {
      document.hidden = hidden;
      documentListeners.get("visibilitychange")?.();
      await Promise.resolve();
      assert.equal(contexts[0].state, "running");
      assert.equal(track.stopped, false);
      nodes[0].port.onmessage({ data: { sequence: 0, samples: new Float32Array(8) } });
      assert.equal(worker.messages.at(-1).type, "samples");
      worker.onmessage({ data: { type: "text", id: start.id, epoch: 0, text: "CQ K1ABC", pending: "DE" } });
      assert.equal(events.at(-1).text, "CQ K1ABC");
    }
    await api.stopAudio();
    assert.equal(track.stopped, true);
    assert.equal(contexts[0].closeCalls, 1);
    await api.startAudio("");
    windowListeners.get("pagehide")();
    await Promise.resolve();
    assert.equal(contexts[1].closeCalls, 1);
    assert.equal(worker.terminated, true);
  } finally {
    api.stopDecoder();
  }
});

test("startup failure keeps the original error and closes its context only once", async () => {
  const { api, contexts, track } = await setup({ failDeviceRefresh: true });
  try {
    await assert.rejects(api.startAudio(""), /Device enumeration failed/);
    assert.equal(contexts[0].closeCalls, 1);
    assert.equal(track.stopped, true);
    await api.stopAudio();
    assert.equal(contexts[0].closeCalls, 1);
  } finally {
    api.stopDecoder();
  }
});

test("changing station clears committed and pending copy without reopening audio or accepting stale results", async () => {
  const { api, contexts, track, workers, nodes, events } = await setup();
  try {
    await api.startAudio("");
    const worker = workers[0];
    const start = worker.messages.find((message) => message.type === "start");
    const publish = (epoch, text, pending = "") => worker.onmessage({
      data: { type: "text", id: start.id, epoch, text, pending },
    });
    publish(0, "OLD CALL", "CQ");
    nodes[0].port.onmessage({ data: { sequence: 12, samples: new Float32Array(8) } });
    api.clearDecoder();
    assert.deepEqual(events.at(-1), { type: "text", text: "", pending: "" });
    const reset = worker.messages.at(-1);
    assert.equal(reset.epoch, 1);
    assert.equal(reset.sequence, 13);
    assert.equal(reset.rate, 48000);
    const count = events.length;
    publish(0, "STALE OLD CALL");
    assert.equal(events.length, count);
    publish(1, "NEW CALL", "DE");
    assert.equal(events.at(-1).text, "NEW CALL");
    assert.equal(events.at(-1).pending, "DE");
    assert.equal(contexts.length, 1);
    assert.equal(contexts[0].closeCalls, 0);
    assert.equal(track.stopped, false);
  } finally {
    api.stopDecoder();
  }
});

test("stop handles an already closed context and can start another session", async () => {
  const { api, contexts, track } = await setup();
  try {
    await api.startAudio("");
    contexts[0].state = "closed"; // The browser/device already released this context.
    await Promise.all([api.stopAudio(), api.stopAudio()]);
    assert.equal(contexts[0].closeCalls, 0);
    assert.equal(track.stopped, true);
    await api.startAudio("");
    await api.stopAudio();
    assert.equal(contexts[1].closeCalls, 1);
  } finally {
    api.stopDecoder();
  }
});
