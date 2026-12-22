use jelas_audio::{MAX_WAV_BYTES, WavError, analyze_wav};
use std::{env, error::Error, fs::File, io::Read};

fn main() -> Result<(), Box<dyn Error>> {
    let path = env::args_os().nth(1).ok_or("Usage: analyze <input.wav>")?;
    let file = File::open(path)?;
    if file.metadata()?.len() > MAX_WAV_BYTES as u64 {
        return Err(WavError::InputTooLarge.into());
    }

    // Limit the read even if the file grows after the metadata check.
    let mut bytes = Vec::new();
    file.take(MAX_WAV_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    let result = analyze_wav(&bytes)?;
    println!("Duration: {:.6} s", result.duration_seconds());
    println!("Sample rate: {} Hz", result.sample_rate);
    println!("Channels: {}", result.channels);
    match result.sample_peak_dbfs {
        Some(peak) => println!("Sample peak: {peak:.6} dBFS"),
        None => println!("Sample peak: digital silence"),
    }
    println!(
        "Near-full-scale samples: {}",
        result.near_full_scale_samples
    );
    match result.suggested_frames {
        Some(frames) => println!("Suggested frame range: {}..{}", frames.start, frames.end),
        None => println!("Suggested frame range: full recording"),
    }
    Ok(())
}
