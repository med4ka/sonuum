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

## Loopback HTTP API

Run `cargo run --locked` from `backend/`. Open `http://127.0.0.1:3000` with an API client. Set `SONUUM_PORT` to change the port and `SONUUM_DATA_DIR` to change the SQLite directory. Browsers must use that exact loopback origin. The service does not enable cross-origin access.

| Request | Result |
| --- | --- |
| `POST /api/analyses` | Upload raw WAV bytes with `Content-Type: audio/wav`. Returns an ID, measurements, a suggested frame range, and at most 1,024 min/max pairs per channel. |
| `DELETE /api/analyses/{id}` | Releases the active recording. |
| `POST /api/analyses/{id}/preview` | Returns adjusted WAV bytes. |
| `POST /api/analyses/{id}/export` | Returns the same WAV bytes as an attachment. |
| `GET /api/presets`, `POST /api/presets`, `DELETE /api/presets/{id}` | Lists, saves, or deletes export presets. |
| `GET /api/history`, `DELETE /api/history` | Lists or clears the saved analysis summaries. |

Example upload from PowerShell:

```powershell
curl.exe --fail-with-body -H "Content-Type: audio/wav" --data-binary "@recording.wav" http://127.0.0.1:3000/api/analyses
```

Send preview and export settings as JSON with `start_frame`, `end_frame`, and `target_peak_dbfs`. Preset JSON uses `name`, `target_peak_dbfs`, and `trim_edges`. Errors contain an `error` object with a machine-readable `code` and an explanatory `message`.

The process keeps up to four active uploads or recordings in memory. Close previous sessions to release their audio. Restarting the service releases all audio. SQLite retains only presets and measurements.

## Optional offline speech-to-text

Install FFmpeg and the [whisper.cpp CLI](https://github.com/ggml-org/whisper.cpp/releases) locally. On Windows x64, download the [official CPU build](https://github.com/ggml-org/whisper.cpp/releases/tag/b5907), extract it, and keep the DLLs beside the executable. Download a [Whisper GGML model](https://huggingface.co/ggerganov/whisper.cpp) such as `ggml-base.bin`. Use a multilingual model for Indonesian or automatic language detection. Keep model files outside the source repository.

From `backend/` in PowerShell:

```powershell
$env:SONUUM_WHISPER_BIN = 'C:/tools/whisper/Release/whisper-cli.exe'
$env:SONUUM_WHISPER_MODEL = 'C:/tools/whisper/models/ggml-base.bin'
# If FFmpeg is not on PATH, set SONUUM_FFMPEG_BIN to its executable.
cargo run --locked
```

Open a spoken WAV, expand **Transcript**, choose a language, and select **Transcribe**. The original recording is transcribed. The synthetic demo contains no speech. Sonuum uses no cloud service and writes no transcript to SQLite. One transcription may run at a time. The service kills a stalled converter or model process and removes scratch files when the attempt ends.
