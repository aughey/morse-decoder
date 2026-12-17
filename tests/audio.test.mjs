import test from "node:test";
import assert from "node:assert/strict";
import { LinearResampler } from "../web/audio-core.js";

test("continuous conversion preserves phase across arbitrary 44.1kHz chunks", () => {
  const signal = Float32Array.from({ length: 44100 * 3 }, (_, i) =>
    Math.sin((2 * Math.PI * 700 * i) / 44100),
  );
  const batch = new LinearResampler(44100, 3200).push(signal);
  const streaming = new LinearResampler(44100, 3200);
  const result = [];
  for (let i = 0; i < signal.length; i += 2048)
    result.push(...streaming.push(signal.subarray(i, i + 2048)));
  assert.equal(result.length, batch.length);
  assert.ok(Math.abs(result.length - 9600) <= 1);
  assert.ok(result.every((value, i) => Math.abs(value - batch[i]) < 1e-6));
});

test("one-sample chunks and large downsampling steps keep interpolation continuity", () => {
  const converter = new LinearResampler(48000, 3200);
  const output = [];
  for (let i = 0; i < 48000; i++)
    output.push(...converter.push(new Float32Array([i])));
  assert.equal(output.length, 3200);
  output.forEach((value, i) => assert.equal(value, i * 15));
});
