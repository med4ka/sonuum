use jelas_audio::{MAX_WAV_BYTES, WavError, analyze_wav};
use std::{f64::consts::TAU, ops::Range};

fn wav(channels: u16, sample_rate: u32, samples: &[i16]) -> Vec<u8> {
    let sample_bytes = samples.len() as u32 * 2;
    let block_align = channels * 2;
    let mut bytes = Vec::new();
    bytes.extend(b"RIFF");
    bytes.extend((36 + sample_bytes).to_le_bytes());
    bytes.extend(b"WAVEfmt ");
    bytes.extend(16_u32.to_le_bytes());
    bytes.extend(1_u16.to_le_bytes());
    bytes.extend(channels.to_le_bytes());
    bytes.extend(sample_rate.to_le_bytes());
    bytes.extend((sample_rate * u32::from(block_align)).to_le_bytes());
    bytes.extend(block_align.to_le_bytes());
    bytes.extend(16_u16.to_le_bytes());
    bytes.extend(b"data");
    bytes.extend(sample_bytes.to_le_bytes());
    for sample in samples {
        bytes.extend(sample.to_le_bytes());
    }
    bytes
}

fn add_odd_metadata(bytes: &mut Vec<u8>) {
    bytes.splice(12..12, *b"JUNK\x01\x00\x00\x00x\x00");
    let riff_size = bytes.len() as u32 - 8;
    bytes[4..8].copy_from_slice(&riff_size.to_le_bytes());
}

#[test]
fn accepts_mono_44100_and_stereo_48000() {
    for (channels, rate) in [(1, 44_100), (2, 48_000)] {
        let result = analyze_wav(&wav(channels, rate, &[5, 6])).unwrap();
        assert_eq!(result.channels, channels);
        assert_eq!(result.sample_rate, rate);
        assert_eq!(result.frame_count, 2 / u32::from(channels));
    }
}

#[test]
fn accepts_odd_length_metadata_with_a_padding_byte() {
    let mut bytes = wav(1, 48_000, &[1]);
    add_odd_metadata(&mut bytes);
    assert_eq!(analyze_wav(&bytes).unwrap().frame_count, 1);
}

#[test]
fn rejects_non_wave_input() {
    assert_eq!(
        analyze_wav(b"not a wave file").unwrap_err(),
        WavError::InvalidWav
    );
}

#[test]
fn rejects_unsupported_channels_and_sample_rates() {
    for (channels, rate) in [(3, 48_000), (1, 32_000)] {
        let samples = vec![0; usize::from(channels)];
        assert_eq!(
            analyze_wav(&wav(channels, rate, &samples)).unwrap_err(),
            WavError::UnsupportedFormat
        );
    }
}

#[test]
fn rejects_a_header_with_no_channels() {
    let mut bytes = wav(1, 48_000, &[0]);
    bytes[22..24].copy_from_slice(&0_u16.to_le_bytes());
    assert_eq!(analyze_wav(&bytes).unwrap_err(), WavError::InvalidWav);
}

#[test]
fn rejects_a_non_pcm_encoding() {
    let mut bytes = wav(1, 48_000, &[0]);
    bytes[20..22].copy_from_slice(&6_u16.to_le_bytes());
    assert_eq!(
        analyze_wav(&bytes).unwrap_err(),
        WavError::UnsupportedFormat
    );
}

#[test]
fn rejects_a_truncated_data_chunk_even_when_the_riff_size_matches() {
    let mut bytes = wav(1, 48_000, &[1, 2]);
    bytes.pop();
    let riff_size = bytes.len() as u32 - 8;
    bytes[4..8].copy_from_slice(&riff_size.to_le_bytes());
    assert_eq!(analyze_wav(&bytes).unwrap_err(), WavError::InvalidWav);
}

#[test]
fn rejects_an_incomplete_stereo_frame() {
    assert_eq!(
        analyze_wav(&wav(2, 48_000, &[1, 2, 3])).unwrap_err(),
        WavError::InvalidWav
    );
}

#[test]
fn rejects_empty_audio() {
    assert_eq!(
        analyze_wav(&wav(1, 48_000, &[])).unwrap_err(),
        WavError::EmptyAudio
    );
}

#[test]
fn checks_the_file_limit_before_reading_the_header() {
    let oversized = vec![0; MAX_WAV_BYTES + 1];
    assert_eq!(
        analyze_wav(&oversized).unwrap_err(),
        WavError::InputTooLarge
    );
}

#[test]
fn rejects_audio_one_frame_over_ten_minutes() {
    let frames = 44_100 * 600 + 1;
    let samples = vec![0; frames];
    assert_eq!(
        analyze_wav(&wav(1, 44_100, &samples)).unwrap_err(),
        WavError::DurationTooLong
    );
}

#[test]
fn silence_has_no_peak_or_suggested_trim() {
    let result = analyze_wav(&wav(1, 48_000, &vec![0; 48_000])).unwrap();
    assert_eq!(result.sample_peak_dbfs, None);
    assert_eq!(result.suggested_frames, None);
}

#[test]
fn stereo_peak_uses_the_loudest_absolute_sample_across_both_channels() {
    let result = analyze_wav(&wav(2, 48_000, &[10, i16::MIN, 32_760, -32_759])).unwrap();
    assert_eq!(result.sample_peak_dbfs, Some(0.0));
    assert_eq!(result.near_full_scale_samples, 2);
}

#[test]
fn measures_the_reference_signal_and_only_trims_the_long_edge() {
    let samples: Vec<i16> = (0..48_000)
        .map(|frame| {
            if (19_200..38_400).contains(&frame) {
                (16_384.0 * (TAU * f64::from(frame) / 48.0).sin()).round() as i16
            } else {
                0
            }
        })
        .collect();
    let result = analyze_wav(&wav(1, 48_000, &samples)).unwrap();
    assert_eq!(result.duration_seconds(), 1.0);
    assert!((result.sample_peak_dbfs.unwrap() - (-6.020_335)).abs() < 0.001);
    assert_eq!(result.suggested_frames, Some(14_400..48_000));
}

#[test]
fn every_channel_must_be_quiet_for_an_edge_to_qualify() {
    let rate = 48_000;
    let active: Range<usize> = 14_400..33_600;
    let samples: Vec<i16> = (0..rate)
        .flat_map(|frame| [0, if active.contains(&frame) { 1_000 } else { 0 }])
        .collect();
    let result = analyze_wav(&wav(2, rate as u32, &samples)).unwrap();
    assert_eq!(result.suggested_frames, Some(9_600..38_400));
}

#[test]
fn preserves_quiet_gaps_inside_the_recording() {
    let mut samples = vec![0; 48_000];
    samples[0] = 1_000;
    samples[47_999] = 1_000;
    let result = analyze_wav(&wav(1, 48_000, &samples)).unwrap();
    assert_eq!(result.suggested_frames, None);
}
