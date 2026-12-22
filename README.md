# Sonuum

Sonuum is a local workspace for checking spoken recordings before sharing them. The Rust backend validates WAV files, measures sample peaks and quiet edges, and renders a separate WAV from a chosen frame range. The Next.js workspace displays the waveform and findings, lets you trim and compare original and adjusted audio, and exports a separate WAV. Optional local transcription uses whisper.cpp.

## Rust backend

Use stable Rust with Cargo. From this repository, run:

```powershell
cargo test --locked --manifest-path backend/Cargo.toml
cargo run --locked --manifest-path backend/Cargo.toml --example analyze -- "recording.wav"
```

SQLite stores export presets and measurement summaries locally. Recordings and source filenames are never written to the database. See [backend/README.md](backend/README.md) for the audio and storage APIs. The local API handles WAV upload, preview, export, presets, and history. See [frontend/README.md](frontend/README.md) for the integrated build and browser checks.
