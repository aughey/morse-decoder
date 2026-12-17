// Stateful conversion preserves sample positions across arbitrary worklet chunks.
export class LinearResampler {
  constructor(sourceRate, targetRate) {
    this.ratio = sourceRate / targetRate;
    this.position = 0;
    this.tail = new Float32Array(0);
  }
  push(input) {
    const data = new Float32Array(this.tail.length + input.length);
    data.set(this.tail);
    data.set(input, this.tail.length);
    const output = [];
    while (this.position + 1 < data.length) {
      const left = Math.floor(this.position),
        mix = this.position - left;
      output.push(data[left] * (1 - mix) + data[left + 1] * mix);
      this.position += this.ratio;
    }
    const consumed = Math.min(Math.floor(this.position), data.length);
    this.tail = data.slice(consumed);
    this.position -= consumed;
    return new Float32Array(output);
  }
}
