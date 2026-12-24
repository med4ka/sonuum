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

## Convert audio to WAV

Choose **Convert to WAV** or drop an audio file into Studio. Conversion runs locally in the browser. Common inputs include MP3, FLAC, OGG, M4A and audio-only WebM. Support varies with browser codecs. Use a mono or stereo file of up to 128 MiB and 10 minutes with a readable duration.

**Download WAV** saves a separate 48 kHz, 16-bit PCM file. **Open in Studio** sends the converted WAV to the local analyzer. Dropping a compatible WAV opens it directly. Choose **Convert to WAV** explicitly to resample an existing WAV.

## Equalizer

Open **Equalizer** below playback. Start with **Bass Boost** for low-end punch, **Vocal** for speech, **Warm** for more body or **Bright** for detail. Drag any of the five sliders from ?9 to +9 dB. **Bypass** disables the curve without discarding it. **Flat** resets the sliders.

**Live EQ** applies the curve to the original timeline during playback. Use **Prepare preview** to hear the trimmed, peak-adjusted result. Changing EQ invalidates the prepared preview. The browser applies the active filters to the local Rust render for both Preview and Export WAV, keeping the achieved sample peak and channel balance. Playback volume and mute are independent. The waveform and transcription still describe the original audio. EQ choices last for the current recording and are separate from saved trim and peak presets.

## Playback and room effects

Select **Spectrum** and press Play to see the frequencies in the current audio. The chart pauses when hidden. The speed menu runs from 0.5x to 2x and requests pitch preservation from the browser. Speed, mute and listening volume leave the exported WAV unchanged.

Open **Room & stereo** while listening. Start with 10% reverb for a subtle room sound. The range is 0 to 40%. Stereo width starts at 100%. Set it to 0% to center the sound or up to 150% to emphasize differences between channels. The width slider is disabled for mono files. **Reset effects** restores the room and width defaults and keeps your EQ.

**Live mix** plays the source with the selected effects. **Prepare preview** includes trim and peak adjustment. Reverb ends at the trim boundary. **Export WAV** downloads the exact prepared WAV when available or renders it directly. Changing trim, peak, EQ or room settings discards the prepared WAV. Room and width choices last for the current recording.

## Editing and transcription

Use **Adjust recording** for trim boundaries and target peak. **Prepare preview** renders the same settings used by **Export WAV**. The Original and Preview controls share the source timeline. A preset stores the peak and whether to use suggested quiet-edge trim.

Drag either waveform handle or focus it with Tab. Arrow keys move the handle by 10 ms. Hold Shift to adjust by one frame. Away from controls, Space toggles playback, M toggles mute and the left and right arrows seek five seconds. Playback volume has no effect on exported audio.

**Presets** and **Transcript** request their data the first time you expand them for a recording. The optional **Transcript** section uses a local Whisper model and FFmpeg. See [the backend setup](../backend/README.md#optional-offline-speech-to-text).
