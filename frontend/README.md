# Sonuum browser workspace

The Next.js workspace inspects one local WAV. It displays Rust measurements, a seekable waveform, and the source audio. The demo generates a WAV on the device and runs it through the same API used for imported recordings.

Use Node.js 24 and stable Rust. Run the following from the repository root in PowerShell:

```powershell
Push-Location frontend
npm ci
npm run build
Pop-Location

Push-Location backend
cargo run --locked
Pop-Location
```

Open http://127.0.0.1:3000 and choose **Open WAV** or **Try demo**. The Rust process serves the exported UI and API from one origin. Set `SONUUM_FRONTEND_DIR` if the export lives elsewhere. An installed build can analyze recordings offline.

## Checks

From the root, run `cargo build --locked --manifest-path backend/Cargo.toml`. In `frontend/`, run `npm run build`, `npm run typecheck`, `npx playwright install chromium`, and `npm test`. The browser tests start the Rust executable on an ephemeral loopback port with a temporary SQLite database. Screenshots are saved under `frontend/test-artifacts/`.
