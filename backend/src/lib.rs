//! WAV validation and measurements for the local audio workspace.

#![deny(missing_docs)]

pub mod api;
mod render;
pub mod storage;

pub use render::{RenderError, RenderedWav, render_wav};

use hound::{SampleFormat, WavReader};
use std::{
    fmt,
    io::{Cursor, Read},
    ops::Range,
};

/// Maximum size of a complete WAV upload in bytes (128 MiB).
pub const MAX_WAV_BYTES: usize = 128 * 1024 * 1024;

const MAX_DURATION_SECONDS: u32 = 600;
const NEAR_FULL_SCALE: u16 = 32_760;
// -45 dBFS falls between PCM magnitudes 184 and 185.
const QUIET_MAX_MAGNITUDE: u16 = 184;
const PCM_FULL_SCALE: f64 = 32_768.0;

/// Input errors the caller can turn into a recoverable message.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WavError {
    /// The complete input exceeds the upload limit.
    InputTooLarge,
    /// The RIFF structure, WAV metadata, or sample data is invalid.
    InvalidWav,
    /// The encoding, channel count, or sample rate is outside the supported set.
    UnsupportedFormat,
    /// The WAV contains no complete frames.
    EmptyAudio,
    /// The number of frames exceeds ten minutes at the declared sample rate.
    DurationTooLong,
}

impl fmt::Display for WavError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::InputTooLarge => "WAV exceeds the 128 MiB limit",
            Self::InvalidWav => "WAV header or sample data is invalid",
            Self::UnsupportedFormat => {
                "Use a 16-bit PCM WAV with one or two channels at 44.1 or 48 kHz"
            }
            Self::EmptyAudio => "WAV contains no audio frames",
            Self::DurationTooLong => "WAV exceeds the ten-minute duration limit",
        })
    }
}

impl std::error::Error for WavError {}

/// Measurements of the decoded PCM signal, before any trimming or gain.
#[derive(Debug, PartialEq)]
pub struct Analysis {
    /// Samples per channel per second.
    pub sample_rate: u32,
    /// Number of interleaved channels.
    pub channels: u16,
    /// Total number of complete frames.
    pub frame_count: u32,
    /// Maximum absolute sample amplitude in dBFS, or `None` for digital silence.
    pub sample_peak_dbfs: Option<f64>,
    /// Number of individual samples at or above the near-full-scale threshold.
    pub near_full_scale_samples: u32,
    /// Half-open range of frames to keep, when edge quiet suggests a trim.
    pub suggested_frames: Option<Range<u32>>,
}

impl Analysis {
    /// Returns the duration of the source audio in seconds.
    pub fn duration_seconds(&self) -> f64 {
        f64::from(self.frame_count) / f64::from(self.sample_rate)
    }
}

/// Validates and analyzes a complete mono or stereo 16-bit PCM WAV.
///
/// Audio samples are decoded incrementally. The function borrows the input
/// bytes and does not allocate a second buffer for the decoded recording.
///
/// # Errors
///
/// Returns a typed error for a malformed, unsupported, empty, or oversized WAV.
pub fn analyze_wav(bytes: &[u8]) -> Result<Analysis, WavError> {
    let reader = wav_reader(bytes)?;
    let spec = reader.spec();
    let frame_count = reader.duration();
    let channels = u32::from(spec.channels);
    let window_frames = spec.sample_rate / 50;
    let mut samples = reader.into_samples::<i16>();
    let mut sample_peak = 0;
    let mut near_full_scale_samples = 0;
    let mut first_active_frame = None;
    let mut last_active_end = 0;

    for start in (0..frame_count).step_by(window_frames as usize) {
        let end = (start + window_frames).min(frame_count);
        let mut window_peak = 0;

        for sample in samples.by_ref().take(((end - start) * channels) as usize) {
            let magnitude = sample.map_err(|_| WavError::InvalidWav)?.unsigned_abs();
            window_peak = window_peak.max(magnitude);
            near_full_scale_samples += u32::from(magnitude >= NEAR_FULL_SCALE);
        }

        sample_peak = sample_peak.max(window_peak);
        if window_peak > QUIET_MAX_MAGNITUDE {
            first_active_frame.get_or_insert(start);
            last_active_end = end;
        }
    }

    let suggested_frames = first_active_frame.and_then(|first| {
        let minimum_quiet = spec.sample_rate * 3 / 10;
        let padding = spec.sample_rate / 10;
        let start = if first >= minimum_quiet {
            first - padding
        } else {
            0
        };
        let end = if frame_count - last_active_end >= minimum_quiet {
            last_active_end + padding
        } else {
            frame_count
        };
        (start != 0 || end != frame_count).then_some(start..end)
    });

    Ok(Analysis {
        sample_rate: spec.sample_rate,
        channels: spec.channels,
        frame_count,
        sample_peak_dbfs: peak_dbfs(sample_peak),
        near_full_scale_samples,
        suggested_frames,
    })
}

fn wav_reader(bytes: &[u8]) -> Result<WavReader<impl Read + '_>, WavError> {
    if bytes.len() > MAX_WAV_BYTES {
        return Err(WavError::InputTooLarge);
    }

    let (header, chunks) = bytes.split_at_checked(12).ok_or(WavError::InvalidWav)?;
    let declared_size = u32::from_le_bytes([header[4], header[5], header[6], header[7]]);
    if &header[..4] != b"RIFF"
        || &header[8..] != b"WAVE"
        || declared_size as usize != bytes.len() - 8
    {
        return Err(WavError::InvalidWav);
    }

    let (format, data) = audio_chunks(chunks)?;
    let fields = format.get(8..24).ok_or(WavError::InvalidWav)?;
    let channels = u16::from_le_bytes([fields[2], fields[3]]);
    let block_align = u16::from_le_bytes([fields[12], fields[13]]);
    let bits_per_sample = u16::from_le_bytes([fields[14], fields[15]]);
    if channels == 0 {
        return Err(WavError::InvalidWav);
    }
    if !matches!(channels, 1 | 2) || bits_per_sample != 16 {
        return Err(WavError::UnsupportedFormat);
    }
    if block_align != channels * 2 {
        return Err(WavError::InvalidWav);
    }

    // The RIFF scan validates padding and chunk bounds. Pass only the two audio
    // chunks to Hound so odd-sized metadata does not affect its chunk reader.
    let mut audio_header = *b"RIFF\0\0\0\0WAVE";
    let audio_size = (4 + format.len() + data.len()) as u32;
    audio_header[4..8].copy_from_slice(&audio_size.to_le_bytes());
    let stream = Cursor::new(audio_header).chain(format).chain(data);
    let reader = WavReader::new(stream).map_err(|error| match error {
        hound::Error::Unsupported => WavError::UnsupportedFormat,
        _ => WavError::InvalidWav,
    })?;
    let spec = reader.spec();
    if !matches!(spec.sample_rate, 44_100 | 48_000)
        || spec.sample_format != SampleFormat::Int
        || spec.bits_per_sample != 16
    {
        return Err(WavError::UnsupportedFormat);
    }

    let frames = reader.duration();
    if frames == 0 {
        return Err(WavError::EmptyAudio);
    }
    if frames > spec.sample_rate * MAX_DURATION_SECONDS {
        return Err(WavError::DurationTooLong);
    }

    Ok(reader)
}

fn audio_chunks(mut bytes: &[u8]) -> Result<(&[u8], &[u8]), WavError> {
    let mut format = None;
    let mut data = None;

    while !bytes.is_empty() {
        let header = bytes.get(..8).ok_or(WavError::InvalidWav)?;
        let size = u32::from_le_bytes([header[4], header[5], header[6], header[7]]) as usize;
        let chunk_end = 8_usize.checked_add(size).ok_or(WavError::InvalidWav)?;
        let next = chunk_end
            .checked_add(size % 2)
            .ok_or(WavError::InvalidWav)?;
        let (chunk, remaining) = bytes.split_at_checked(next).ok_or(WavError::InvalidWav)?;
        match &header[..4] {
            b"fmt " if format.is_none() && data.is_none() => format = Some(&chunk[..chunk_end]),
            b"data" if format.is_some() && data.is_none() => data = Some(&chunk[..chunk_end]),
            b"fmt " | b"data" => return Err(WavError::InvalidWav),
            _ => {}
        }
        bytes = remaining;
    }

    format.zip(data).ok_or(WavError::InvalidWav)
}

fn peak_dbfs(magnitude: u16) -> Option<f64> {
    (magnitude != 0).then(|| 20.0 * (f64::from(magnitude) / PCM_FULL_SCALE).log10())
}

fn waveform_wav(bytes: &[u8]) -> Result<Vec<Vec<[i16; 2]>>, WavError> {
    let reader = wav_reader(bytes)?;
    let frames = reader.duration() as u64;
    let width = frames.min(1024);
    let channels = usize::from(reader.spec().channels);
    let mut buckets = vec![vec![[i16::MAX, i16::MIN]; width as usize]; channels];

    for (index, sample) in reader.into_samples::<i16>().enumerate() {
        let sample = sample.map_err(|_| WavError::InvalidWav)?;
        let frame = (index / channels) as u64;
        let bucket = (frame * width / frames) as usize;
        let peak = &mut buckets[index % channels][bucket];
        peak[0] = peak[0].min(sample);
        peak[1] = peak[1].max(sample);
    }

    Ok(buckets)
}
