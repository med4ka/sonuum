# Sonuum

Sonuum is a local workspace for checking spoken recordings before sharing them. The Rust backend validates WAV files, measures sample peaks and quiet edges, and renders a separate WAV from a chosen frame range. The browser workspace is planned with Next.js.

## Rust backend

Use stable Rust with Cargo. From this repository, run:

```powershell
cargo test --locked --manifest-path backend/Cargo.toml
cargo run --locked --manifest-path backend/Cargo.toml --example analyze -- "recording.wav"
```

SQLite stores export presets and measurement summaries locally. Recordings and source filenames are never written to the database. See [backend/README.md](backend/README.md) for the audio and storage APIs. The local API handles WAV upload, preview, export, presets, and history. The browser workspace is planned.
