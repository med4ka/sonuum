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

The suite runs axe-core in Chromium on the empty workspace, a loaded recording, the zoomed dark editor and History. It also exercises keyboard focus, touch trimming, long preset names and export retries. For a manual check, open a WAV using only the keyboard. Confirm the recording title receives focus, adjust a trim handle, and switch from Preview to History and back. Check that audio pauses and the edit survives.

## Editing and transcription

Use **Adjust recording** for trim boundaries and target peak. **Prepare preview** renders the same settings used by **Export WAV**. The Original and Preview controls share the source timeline. A preset stores the peak and whether to use suggested quiet-edge trim.

Drag either waveform handle or focus it with Tab. Arrow keys move the handle by 10 ms. Hold Shift to adjust by one frame. Away from controls, Space toggles playback, M toggles mute and the left and right arrows seek five seconds. Playback volume has no effect on exported audio.

**Presets** and **Transcript** request their data the first time you expand them for a recording. The optional **Transcript** section uses a local Whisper model and FFmpeg. See [the backend setup](../backend/README.md#optional-offline-speech-to-text).
