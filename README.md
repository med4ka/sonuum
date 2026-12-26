# Sonuum

Sonuum is a local workspace for checking spoken recordings before sharing them. The Rust backend validates WAV files, measures sample peaks and quiet edges, and renders a separate WAV from a chosen frame range. The Next.js workspace displays the waveform and findings, lets you trim and compare original and adjusted audio, and exports a separate WAV. Optional local transcription uses whisper.cpp.

## Create

Build a 16-pad sampler kit with your own audio. Load a clip, record up to 30 seconds or bring in the current Studio trim. Switch to **Sequencer** to place samples on a repeating 16-step grid and adjust tempo. Open **Effects** in Pads or Mixer to filter, compress or delay a sample. In **Mixer**, balance the pads, then choose **Export WAV** for one stereo bar. Use **Timeline** to arrange up to 32 bars from eight patterns, then choose **Export arrangement** to download the full stereo WAV. **Save kit** keeps an editable .sonuum backup of the samples, patterns, mix and sections. See [the sampler guide](frontend/README.md#create-a-sampler-kit).

## Projects

Use **Save project** in Studio to download an editable .sonuum file containing the source WAV and settings. **Projects** opens these files and lists recent work. Editing a recording saves a recovery copy, including audio, in the browser's private file system. Clear a copy from Projects after closing it. Keep downloaded backups for recordings you want to retain. See [project storage and recovery](frontend/README.md#projects-and-recovery).

## Rust backend

Use stable Rust with Cargo. From this repository, run:

```powershell
cargo test --locked --manifest-path backend/Cargo.toml
cargo run --locked --manifest-path backend/Cargo.toml --example analyze -- "recording.wav"
```

SQLite stores export presets and measurement summaries locally. Recordings and source filenames are never written to the database. See [backend/README.md](backend/README.md) for the audio and storage APIs. The local API handles WAV upload, preview, export, presets, and history. See [frontend/README.md](frontend/README.md) for the integrated build and browser checks.
