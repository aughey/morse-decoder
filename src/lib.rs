//! Runtime-independent DeepCW preprocessing and CTC decoding.
//! Feed mono PCM at 3200 Hz; run the returned tensor through the bundled ONNX
//! model using your inference runtime. The optional `web` module supplies the
//! complete continuous microphone/worker/ONNX Runtime Web implementation.
//!
//! DSP adapted from e04/deepcw-engine (MIT); see THIRD_PARTY.md.
use std::{f64::consts::PI, fmt};

#[cfg(all(feature = "web", target_arch = "wasm32"))]
pub mod browser;

pub const SAMPLE_RATE: u32 = 3200;
pub const CLASS_COUNT: usize = 42;
pub const BLANK_INDEX: usize = 41;
pub const CHARS: &str = ",./0123456789?ABCDEFGHIJKLMNOPQRSTUVWXYZ ";
pub const MODEL_METADATA: &str = include_str!("../vendor/cw-engine/models/deepcw.onnx.json");

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Error(pub &'static str);
impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.0)
    }
}
impl std::error::Error for Error {}

/// Row-major float32 input with ONNX shape [1, 1, time, 65].
#[derive(Debug)]
pub struct Spectrogram {
    pub data: Vec<f32>,
    pub shape: [usize; 4],
}

/// DeepCW's reflected padding, periodic Hann window, selected DFT bins and
/// noise-q90-log1p normalization. Input must already be mono at SAMPLE_RATE.
pub fn spectrogram(audio: &[f32]) -> Result<Spectrogram, Error> {
    const FFT: usize = 256;
    const HOP: usize = 48;
    const BINS: usize = 65;
    if audio.len() < FFT || audio.iter().any(|x| !x.is_finite()) {
        return Err(Error("Expected at least 256 finite PCM samples at 3200 Hz"));
    }
    let pad = FFT / 2;
    let mut padded = vec![0.0; audio.len() + FFT];
    padded[pad..pad + audio.len()].copy_from_slice(audio);
    for i in 0..pad {
        padded[i] = audio[pad - i];
        padded[pad + audio.len() + i] = audio[audio.len() - 2 - i];
    }
    let frames = 1 + audio.len() / HOP;
    let window: Vec<f32> = (0..FFT)
        .map(|i| (0.5 - 0.5 * (2.0 * PI * i as f64 / FFT as f64).cos()) as f32)
        .collect();
    let table: Vec<_> = (32..=96)
        .map(|bin| {
            (0..FFT)
                .map(|n| {
                    let angle = -2.0 * PI * bin as f64 * n as f64 / FFT as f64;
                    (angle.cos(), angle.sin())
                })
                .collect::<Vec<_>>()
        })
        .collect();
    let mut data = Vec::with_capacity(frames * BINS);
    for frame in 0..frames {
        let samples: Vec<f32> = (0..FFT)
            .map(|i| padded[frame * HOP + i] * window[i])
            .collect();
        for bin in &table {
            let (real, imaginary) = samples
                .iter()
                .zip(bin)
                .fold((0.0, 0.0), |(r, j), (&x, &(c, s))| {
                    (r + f64::from(x) * c, j + f64::from(x) * s)
                });
            data.push(real.hypot(imaginary) as f32);
        }
    }
    let mut sorted = data.clone();
    sorted.sort_by(f32::total_cmp);
    let noise = (f64::from(sorted[((sorted.len() - 1) as f64 * 0.9) as usize])
        / (-2.0 * 0.1_f64.ln()).sqrt())
    .max(f64::from(*sorted.last().unwrap()) * 1e-3)
    .max(1e-5);
    for x in &mut data {
        *x = (f64::from(*x) / noise).ln_1p() as f32;
    }
    Ok(Spectrogram {
        data,
        shape: [1, 1, frames, BINS],
    })
}

/// Greedy CTC for a complete inference window: collapse repeats, remove blanks,
/// and recover word spaces from blank runs >= ceil(134 / output_time_stride).
/// Input is [time, 42] logits or log probabilities from DeepCW, without dilation.
/// The browser's additional overlap/stitching remains in the web worker.
pub fn decode_ctc(scores: &[f32]) -> Result<String, Error> {
    if !scores.len().is_multiple_of(CLASS_COUNT) || scores.iter().any(|x| !x.is_finite()) {
        return Err(Error(
            "Expected finite DeepCW scores with 42 classes per frame",
        ));
    }
    let mut indices: Vec<usize> = scores
        .chunks_exact(CLASS_COUNT)
        .map(|row| (1..CLASS_COUNT).fold(0, |best, i| if row[i] > row[best] { i } else { best }))
        .collect();
    let space = CLASS_COUNT - 2;
    let mut frame = 0;
    let mut previous = None;
    while frame < indices.len() {
        if indices[frame] != BLANK_INDEX {
            previous = Some(indices[frame]);
            frame += 1;
            continue;
        }
        let start = frame;
        while frame < indices.len() && indices[frame] == BLANK_INDEX {
            frame += 1;
        }
        if frame - start >= 67
            && previous.is_some_and(|i| i != space)
            && indices.get(frame).is_some_and(|&i| i != space)
        {
            indices[start..frame].fill(space);
        }
    }
    let chars: Vec<_> = CHARS.chars().collect();
    let mut text = String::new();
    let mut previous = None;
    for index in indices {
        if index != BLANK_INDEX && previous != Some(index) {
            text.push(chars[index]);
        }
        previous = Some(index);
    }
    Ok(text.split_whitespace().collect::<Vec<_>>().join(" "))
}

/// Decode a complete PCM window with a caller-supplied ONNX inference function.
/// The callback receives [1,1,time,65] and returns flattened [1,time,42].
/// This keeps native applications free to choose their runtime and hardware.
pub fn decode_with<E: From<Error>>(
    audio: &[f32],
    infer: impl FnOnce(&Spectrogram) -> Result<Vec<f32>, E>,
) -> Result<String, E> {
    let input = spectrogram(audio).map_err(E::from)?;
    decode_ctc(&infer(&input)?).map_err(E::from)
}

/// Stateful linear resampling; preserves phase across arbitrary PCM chunks.
pub struct LinearResampler {
    ratio: f64,
    position: f64,
    tail: Vec<f32>,
}
impl LinearResampler {
    pub fn new(source_rate: u32, target_rate: u32) -> Result<Self, Error> {
        if source_rate == 0 || target_rate == 0 {
            return Err(Error("Sample rates must be positive"));
        }
        Ok(Self {
            ratio: f64::from(source_rate) / f64::from(target_rate),
            position: 0.0,
            tail: Vec::new(),
        })
    }
    pub fn push(&mut self, input: &[f32]) -> Vec<f32> {
        self.tail.extend_from_slice(input);
        let mut output = Vec::new();
        while self.position + 1.0 < self.tail.len() as f64 {
            let left = self.position.floor() as usize;
            let mix = self.position - left as f64;
            output.push(
                (f64::from(self.tail[left]) * (1.0 - mix) + f64::from(self.tail[left + 1]) * mix)
                    as f32,
            );
            self.position += self.ratio;
        }
        let consumed = (self.position.floor() as usize).min(self.tail.len());
        self.tail.drain(..consumed);
        self.position -= consumed as f64;
        output
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ctc_repeats_blank_separation_and_word_gaps() {
        let mut symbols = vec![14, 14, BLANK_INDEX, 14]; // AA, not A
        symbols.extend([BLANK_INDEX; 67]);
        symbols.extend([15, 15]);
        let scores: Vec<f32> = symbols
            .iter()
            .flat_map(|&symbol| {
                (0..CLASS_COUNT).map(move |i| if i == symbol { 0.0 } else { -10.0 })
            })
            .collect();
        assert_eq!(decode_ctc(&scores).unwrap(), "AA B");
        assert!(decode_ctc(&[f32::NAN; CLASS_COUNT]).is_err());
        assert!(decode_ctc(&[0.0; 3]).is_err());
    }
    #[test]
    fn streaming_matches_single_batch() {
        let input: Vec<f32> = (0..44100).map(|i| (i as f64 * 0.1).sin() as f32).collect();
        let batch = LinearResampler::new(44100, SAMPLE_RATE)
            .unwrap()
            .push(&input);
        let mut converter = LinearResampler::new(44100, SAMPLE_RATE).unwrap();
        let stream: Vec<_> = input
            .chunks(137)
            .flat_map(|chunk| converter.push(chunk))
            .collect();
        assert_eq!(batch.len(), stream.len());
        assert!(batch.iter().zip(stream).all(|(a, b)| (*a - b).abs() < 1e-6));
    }
    #[test]
    fn spectrogram_matches_original_deepcw() {
        let expected: Vec<f32> = include_str!("../tests/spectrogram.csv")
            .trim()
            .split(',')
            .map(|s| s.parse().unwrap())
            .collect();
        let audio: Vec<f32> = (0..512)
            .map(|i| (2.0 * PI * 700.0 * i as f64 / 3200.0).sin() as f32 * 0.5)
            .collect();
        let actual = spectrogram(&audio).unwrap();
        assert_eq!(actual.shape, [1, 1, 11, 65]);
        assert_eq!(actual.data.len(), expected.len());
        assert!(
            actual
                .data
                .iter()
                .zip(expected)
                .all(|(a, b)| (*a - b).abs() < 2e-5)
        );
        assert!(spectrogram(&[0.0; 20]).is_err());
        assert!(spectrogram(&[f32::INFINITY; 256]).is_err());
        assert!(
            spectrogram(&[0.0; 256])
                .unwrap()
                .data
                .iter()
                .all(|&v| v == 0.0)
        );
    }
}
