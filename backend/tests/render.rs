use hound::{SampleFormat, WavReader, WavSpec, WavWriter};
use jelas_audio::{RenderError, WavError, analyze_wav, render_wav};
use std::io::Cursor;

fn fixture(channels: u16, sample_rate: u32, samples: &[i16]) -> Vec<u8> {
    let spec = WavSpec {
        channels,
        sample_rate,
        bits_per_sample: 16,
        sample_format: SampleFormat::Int,
    };
    let mut bytes = Cursor::new(Vec::new());
    let mut writer = WavWriter::new(&mut bytes, spec).unwrap();
    for &sample in samples {
        writer.write_sample(sample).unwrap();
    }
    writer.finalize().unwrap();
    bytes.into_inner()
}

#[test]
fn output_preserves_format_and_reaches_the_selected_peak() {
    let source = fixture(2, 44_100, &[32_000, 31_000, 8_192, -4_096, -16_384, 8_192]);
    let original = source.clone();
    let result = render_wav(&source, 1..3, -1.0).unwrap();
    let decoded = analyze_wav(&result.bytes).unwrap();

    assert_eq!(source, original);
    assert_eq!(decoded.channels, 2);
    assert_eq!(decoded.sample_rate, 44_100);
    assert_eq!(decoded.frame_count, 2);
    let peak = decoded.sample_peak_dbfs.unwrap();
    assert!((peak - (-1.0)).abs() < 0.1);
    assert_eq!(result.sample_peak_dbfs, Some(peak));
}

#[test]
fn stereo_gain_preserves_the_ratio_between_channels() {
    let source = fixture(2, 48_000, &[8_192, -4_096]);
    let result = render_wav(&source, 0..1, -3.0).unwrap();
    let output = WavReader::new(result.bytes.as_slice()).unwrap();
    let samples = output
        .into_samples::<i16>()
        .collect::<Result<Vec<_>, _>>()
        .unwrap();
    assert!((i32::from(samples[0]) + 2 * i32::from(samples[1])).abs() <= 1);
}

#[test]
fn caps_positive_gain_at_twelve_decibels() {
    let source = fixture(1, 48_000, &[100]);
    let result = render_wav(&source, 0..1, -1.0).unwrap();
    assert_eq!(result.applied_gain_db, 12.0);
    assert!(result.gain_limited);
    assert!(result.sample_peak_dbfs.unwrap() < -1.0);
}

#[test]
fn digital_silence_stays_silent() {
    let source = fixture(1, 48_000, &[0, 0]);
    let result = render_wav(&source, 0..2, -1.0).unwrap();
    assert_eq!(result.applied_gain_db, 0.0);
    assert!(!result.gain_limited);
    assert_eq!(analyze_wav(&result.bytes).unwrap().sample_peak_dbfs, None);
}

#[test]
fn rejects_empty_reversed_and_out_of_bounds_ranges() {
    let source = fixture(1, 48_000, &[0, 100]);
    for range in [0..0, std::ops::Range { start: 2, end: 1 }, 0..3] {
        assert_eq!(
            render_wav(&source, range, -1.0).unwrap_err(),
            RenderError::InvalidFrameRange
        );
    }
}

#[test]
fn rejects_nonfinite_and_unsupported_targets() {
    let source = fixture(1, 48_000, &[0, 100]);
    for target in [f64::NAN, f64::INFINITY, -12.1, 0.0] {
        assert_eq!(
            render_wav(&source, 0..1, target).unwrap_err(),
            RenderError::InvalidTargetPeak
        );
    }
}

#[test]
fn attenuation_handles_negative_full_scale() {
    let source = fixture(1, 48_000, &[i16::MIN]);
    let result = render_wav(&source, 0..1, -6.0).unwrap();
    assert_eq!(result.applied_gain_db, -6.0);
    assert!((result.sample_peak_dbfs.unwrap() - (-6.0)).abs() < 0.1);
}

#[test]
fn reports_malformed_source() {
    assert_eq!(
        render_wav(b"bad wav", 0..1, -1.0).unwrap_err(),
        RenderError::Source(WavError::InvalidWav)
    );
}
