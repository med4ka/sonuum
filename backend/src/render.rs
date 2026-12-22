use crate::{WavError, peak_dbfs, wav_reader};
use hound::{WavReader, WavWriter};
use std::{
    fmt,
    io::{Cursor, Read},
    ops::Range,
};

const MAX_GAIN_DB: f64 = 12.0;
const TARGET_RANGE_DBFS: std::ops::RangeInclusive<f64> = -12.0..=-0.5;

/// Errors that can prevent a WAV render.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RenderError {
    /// The source WAV could not be decoded.
    Source(WavError),
    /// The half-open frame range is empty, reversed, or beyond the source.
    InvalidFrameRange,
    /// The target is non-finite or outside the supported range.
    InvalidTargetPeak,
    /// The output WAV could not be encoded.
    Output,
}

impl fmt::Display for RenderError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Source(error) => fmt::Display::fmt(error, formatter),
            Self::InvalidFrameRange => {
                formatter.write_str("Select a nonempty range within the recording")
            }
            Self::InvalidTargetPeak => {
                formatter.write_str("Target sample peak must be between -12 and -0.5 dBFS")
            }
            Self::Output => formatter.write_str("Could not encode the output WAV"),
        }
    }
}

impl std::error::Error for RenderError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Source(error) => Some(error),
            _ => None,
        }
    }
}

/// PCM WAV output and the gain decision applied to all channels.
#[derive(Debug, PartialEq)]
pub struct RenderedWav {
    /// The complete encoded WAV. The source bytes are preserved.
    pub bytes: Vec<u8>,
    /// Applied gain in decibels. Digital silence receives zero gain.
    pub applied_gain_db: f64,
    /// Whether the requested gain exceeded +12 dB.
    pub gain_limited: bool,
    /// Measured output sample peak in dBFS, or `None` for digital silence.
    pub sample_peak_dbfs: Option<f64>,
}

/// Renders a separate 16-bit PCM WAV from a half-open source frame range.
///
/// Both channels receive the same gain based on the highest source sample in
/// the selection. Sample rate and channel count are preserved.
///
/// # Errors
///
/// Returns a typed error for invalid source bytes, invalid options, or a WAV
/// encoding failure.
pub fn render_wav(
    source: &[u8],
    frames: Range<u32>,
    target_peak_dbfs: f64,
) -> Result<RenderedWav, RenderError> {
    if !TARGET_RANGE_DBFS.contains(&target_peak_dbfs) {
        return Err(RenderError::InvalidTargetPeak);
    }

    let reader = wav_reader(source).map_err(RenderError::Source)?;
    let spec = reader.spec();
    if frames.is_empty() || frames.end > reader.duration() {
        return Err(RenderError::InvalidFrameRange);
    }

    let channels = usize::from(spec.channels);
    let selected = frames.start as usize * channels..frames.end as usize * channels;
    let peak = selected_samples(reader, selected.clone()).try_fold(0_u16, |peak, sample| {
        sample.map(|value| peak.max(value.unsigned_abs()))
    })?;
    let requested_gain_db = peak_dbfs(peak).map_or(0.0, |level| target_peak_dbfs - level);
    let applied_gain_db = requested_gain_db.min(MAX_GAIN_DB);
    let gain = 10_f64.powf(applied_gain_db / 20.0);

    // Peak measurement and encoding each stream the selected samples. This
    // avoids retaining the uncompressed selection alongside the output WAV.
    let reader = wav_reader(source).map_err(RenderError::Source)?;
    let mut output = Cursor::new(Vec::with_capacity(68 + selected.len() * 2));
    let mut writer = WavWriter::new(&mut output, spec).map_err(|_| RenderError::Output)?;
    let mut output_peak = 0;
    for sample in selected_samples(reader, selected) {
        let scaled = (f64::from(sample?) * gain)
            .round()
            .clamp(f64::from(i16::MIN), f64::from(i16::MAX)) as i16;
        output_peak = output_peak.max(scaled.unsigned_abs());
        writer
            .write_sample(scaled)
            .map_err(|_| RenderError::Output)?;
    }
    writer.finalize().map_err(|_| RenderError::Output)?;

    Ok(RenderedWav {
        bytes: output.into_inner(),
        applied_gain_db,
        gain_limited: requested_gain_db > MAX_GAIN_DB,
        sample_peak_dbfs: peak_dbfs(output_peak),
    })
}

fn selected_samples(
    reader: WavReader<impl Read>,
    range: Range<usize>,
) -> impl Iterator<Item = Result<i16, RenderError>> {
    reader
        .into_samples::<i16>()
        .skip(range.start)
        .take(range.len())
        .map(|sample| sample.map_err(|_| RenderError::Source(WavError::InvalidWav)))
}
