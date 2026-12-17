class CwMicrophone extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(2048);
    this.offset = 0;
    this.sequence = 0;
  }
  process(inputs, outputs) {
    for (const output of outputs) for (const channel of output) channel.fill(0);
    const input = inputs[0]?.[0];
    if (input)
      for (const sample of input) {
        this.buffer[this.offset++] = sample;
        if (this.offset === this.buffer.length) {
          this.port.postMessage(
            { samples: this.buffer, sequence: this.sequence++ },
            [this.buffer.buffer],
          );
          this.buffer = new Float32Array(2048);
          this.offset = 0;
        }
      }
    return true;
  }
}
registerProcessor("pota-cw-microphone", CwMicrophone);
