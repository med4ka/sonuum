# Rust Backend

This directory owns the audio engine, local HTTP API, and SQLite migrations. Use stable Rust with Cargo, rustfmt, Clippy, and a C compiler for bundled SQLite. The first crate exposes `analyze_wav`, which uses Hound to decode PCM samples without retaining a second copy of the recording. The analyzer accepts mono or stereo 16-bit PCM WAV at 44.1 or 48 kHz. Inputs are limited to 128 MiB and ten minutes.

Run from `backend/`:

```powershell
cargo fmt --check
cargo test --locked
cargo clippy --all-targets --locked -- -D warnings
cargo run --locked --example analyze -- "C:\path\recording.wav"
```

## Independent reference

Generate a one-second mono reference recording with 0.4 seconds of leading silence, 0.4 seconds of 1 kHz tone at half full scale, and 0.2 seconds of trailing silence.

```powershell
$reference = Join-Path ([System.IO.Path]::GetTempPath()) ("jelas-reference-" + [guid]::NewGuid() + ".wav")
ffmpeg -n -hide_banner -f lavfi -i "aevalsrc=if(between(t\,0.4\,0.8)\,0.5*sin(2*PI*1000*t)\,0):s=48000:d=1" -c:a pcm_s16le $reference
ffmpeg -hide_banner -i $reference -af 'silencedetect=noise=-45dB:d=0.3,astats=reset=0' -f null -
cargo run --locked --example analyze -- $reference
```

Expect a peak near -6.02 dBFS and a leading quiet interval near 0.4 seconds. The last quiet interval is shorter than the 300 ms minimum. The expected Rust suggestion is `14400..48000`, which keeps 100 ms before the first active window. FFmpeg is a development reference. The Rust runtime processes WAV directly.

## Export API

Call `render_wav(source, start_frame..end_frame, target_peak_dbfs)` to create a separate PCM WAV. The target range is -12 to -0.5 dBFS. The result includes the applied gain, whether it reached the +12 dB cap, and the measured output peak. The frame range is half-open and uses source frames. Tests decode the output to verify the format, channel balance, and peak.

## SQLite storage

`storage::Storage::open(path)` applies migrations before returning a connection. The caller supplies the path and creates its parent directory. The database holds preset names and preferences and successful analysis summaries. History deletion leaves presets intact.
