# Provenance

## DeepCW

`vendor/cw-engine/deepcw-core.js`, model, metadata, runtime and manifest were
obtained from `aughey/morse-copy`, revision
`906653f0a486266598f7740927da9d0f0b0af9f6`, directory `dist/`.

The core, model and metadata originate from e04/deepcw-engine revision
`79104fbe1ea0abd09eb27c6ebf9c6bab364d0d7f`, MIT.
`vendor/cw-engine/vendor/LICENSE-DEEPCW.txt` retains the license.
The core is unchanged. `morse-copy`'s worker and AudioWorklet integration were
used as an architectural reference; this app supplies its own bounded continuous
capture worker, audio lifecycle and Leptos controls.

ONNX Runtime Web 1.22.0 is vendored under `vendor/cw-engine/vendor/ort` with its
license and third-party notices. Model, metadata and runtime SHA-256 hashes are
verified against `models/deepcw-manifest.json` on every web build. The assets
retain their original bytes, including LF endings required for integrity checks.

References:
- https://github.com/aughey/morse-copy
- https://github.com/e04/deepcw-engine
- https://github.com/e04/web-deep-cw-decoder


Extracted browser audio/worker integration from aughey/pota-radio revision
4d464e7 (GPL-3.0-or-later). The Rust spectrogram and CTC implementation adapts
the MIT DeepCW JS core; original MIT notice is retained in vendor/.
The bundled model and runtime are unchanged. See LICENSE and vendor notices.
