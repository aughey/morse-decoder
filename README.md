# morse-decoder

Reusable DeepCW computation and continuous browser decoding, extracted from
[Field Station](https://github.com/aughey/pota-radio). No Leptos dependency.
GPL-3.0-or-later, with MIT DeepCW and ONNX Runtime notices retained.

```toml
[dependencies]
morse-decoder = { git = "https://github.com/aughey/morse-decoder", tag = "v0.1.0" }
```

## Rust computation (native or WASM)

Defaults have no dependencies. `LinearResampler` converts streaming mono PCM to
3200 Hz without resetting phase at chunk boundaries. `spectrogram(&pcm)` returns
the DeepCW float32 tensor in `[1, 1, time, 65]` order. `decode_ctc(&scores)`
decodes `[time, 42]` model logits or log probabilities into text, collapsing
repeats and recovering spaces across long blank runs.

`decode_with(&pcm, inference_callback)` combines preprocessing and decoding.
The callback runs the bundled `vendor/cw-engine/models/deepcw.onnx` model using
your application's chosen inference runtime. Input name is `spectrogram`, output
is `log_probs`; `MODEL_METADATA` contains all tensor/model metadata. No inference
runtime or microphone driver is linked by default. Native consumers supply
those; this API processes complete windows and does not implement the browser's
overlapping posterior stitching. Use bounded windows (the browser uses up to 12
seconds), not an entire recording at once. The model expects a 400–1200 Hz tone.

## Complete browser decoder

Enable `features = ["web"]` on wasm32. `browser` supplies microphone selection,
continuous capture, ONNX worker inference, bounded history, posterior stitching,
and lifecycle cleanup. Browser inference retains the existing DeepCW JS core.
The Rust and JS APIs can also be used independently of any UI framework.

1. Export static assets: `node scripts/export-web.mjs <site-output>/web/cw`.
   This verifies all model/runtime hashes and copies worker, worklet, core,
   model, ONNX runtime and licenses. Keep the relative directory layout intact.
2. Call `browser::init_decoder(&callback)` with a JS Function receiving JSON
   events (`devices`, `status`, `listening`, `stopped`, `text`, `error`). Keep the
   Rust Closure alive. Text events contain committed `text` and provisional
   `pending` fields; device events contain `{id, label}` objects.
3. Call `mount_decoder().await`, then `start_audio(device_id).await` after a user
   gesture. An empty device ID selects system default.
4. Call `stop_audio().await` to release capture or `stop_decoder()` to terminate
   the worker too. `clear_decoder()` resets copy while capture continues.

The default asset URL is `web/cw/` relative to document.baseURI, which works
under repository subpaths. Call `configure_decoder_assets(url)` before mounting
to override it (include the trailing slash). HTTPS/localhost and microphone
permission are required. One decoder session is owned per page. Audio remains
local. Inference adds several seconds of latency; stopping can omit provisional
characters. Hidden tabs continue capturing until explicitly stopped/page exit.

JavaScript applications can import `web/cw-audio.js` directly and call the
camelCase equivalents. No npm runtime dependencies are needed.

## Verify

```sh
cargo test --all-features
cargo check --target wasm32-unknown-unknown --features web
npm test
node scripts/export-web.mjs /tmp/cw-assets
```

Rust spectrogram tests compare against a fixture from the original JS DeepCW
implementation; other tests exercise CTC repetition/spacing, resampling and audio
lifecycle cleanup. See THIRD_PARTY.md for upstream revisions and licenses.
