<div align="center">
  <img src="frontend/src/app/sound.svg/sound.png" width="112" alt="">

  <h1>Sonuum</h1>

  <p>Trim a recording, turn a clip into a sample, and arrange a track on your own computer.</p>

  <p>
    <a href="#quickstart">Quickstart</a> &middot;
    <a href="#try-the-demo">Try the demo</a> &middot;
    <a href="frontend/README.md">Workspace guide</a> &middot;
    <a href="backend/README.md#loopback-http-api">API</a> &middot;
    <a href="https://github.com/med4ka/sonuum/actions/workflows/rust.yml">CI</a>
  </p>
</div>

<p align="center">
  <a href="docs/screenshots/studio.png"><img src="docs/screenshots/studio.png" width="62%" alt="Studio in light mode showing the demo waveform, peak level and suggested trim"></a>
  <a href="docs/screenshots/sequencer.png"><img src="docs/screenshots/sequencer.png" width="35%" alt="Create in dark mode playing a 16-step pattern with two sample pads"></a>
</p>

Sonuum runs in your browser with a local Rust server. Use **Studio** to trim a voice memo, adjust the five-band EQ or check the loudest peak before sharing a recording. In **Create**, you can load the selection onto a pad without exporting an intermediate file. Audio processing stays on your device.

## Quickstart

Install **Node.js 24** with npm, **stable Rust** with Cargo, and a C compiler for bundled SQLite. On Windows, the C++ build tools in Visual Studio Build Tools provide the compiler.

```sh
git clone https://github.com/med4ka/sonuum.git
cd sonuum/frontend
npm ci
npm run build
cd ../backend
cargo run --locked
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000) and leave the terminal running. Rust serves both the API and the static Next.js build from `frontend/out`. Run `npm run build` in `frontend/` again after changing the UI.

If port 3000 is busy, set `SONUUM_PORT` before starting Rust. In PowerShell, use `$env:SONUUM_PORT = "4174"`, then open the address printed in the terminal.

## Try the demo

You can try both workflows with the built-in 16-second demo. No microphone or audio file is required.

1. In **Studio**, choose **Try demo**. Under **Adjust recording**, set the trim start to `1` second, the end to `3` seconds and the target peak to `-3` dBFS.
2. Choose **Prepare preview**. Switch between **Original** and **Preview** to hear the difference. **Export WAV** downloads the two-second edit.
3. Open **Create** and choose **Use Studio trim** on the first pad. This copies the selected audio before Studio effects. Open **Effects** to try a filter, compressor or delay on that pad.
4. In **Sequencer**, enable step 1 and choose **Play pattern**. At 120 BPM, one bar lasts two seconds. Choose **Stop pattern** when you're done.

To build a longer track, [duplicate a pattern](frontend/README.md#sequence-your-samples), change a few steps and [arrange the patterns](frontend/README.md#arrange-a-timeline). In the [Mixer](frontend/README.md#mix-and-export-a-loop), set each pad's volume and pan, or use **Solo** to hear one part in isolation.

## What to export

| What you want | Where to go | What you get |
| --- | --- | --- |
| A finished recording | Studio → **Export WAV** | The selected range with peak adjustment, EQ, stereo width and reverb. Listening volume and playback speed do not affect the file. |
| A single loop | Create → Mixer → **Export WAV** | One stereo bar at 48 kHz, starting at step 1. |
| A full arrangement | Create → Timeline → **Export arrangement** | Up to 32 bars assembled from eight patterns, with the mix and pad effects applied. |
| An editable backup | **Save project** or **Save kit** | A portable `.sonuum` file. Reopen it from **Projects** on another device. |

**Share the WAV if you want someone to hear only the edit.** A `.sonuum` backup includes the full source recording or loaded samples, including audio outside the trim.

## Audio support

| Input | Limits |
| --- | --- |
| **Open WAV** | Mono or stereo, 16-bit PCM at 44.1 or 48 kHz. Up to 10 minutes and 128 MiB. |
| **Convert to WAV** | Audio-only MP3, M4A, FLAC, OGG, WebM and other formats your browser can decode. Same duration and size limits. Output is 48 kHz, 16-bit PCM. |
| **Sampler** | 16 pads, up to 30 seconds per pad. Load a mono or stereo file up to 128 MiB, record with a microphone or use a Studio trim. |

For speech, follow the [offline transcription setup](backend/README.md#optional-offline-speech-to-text). It uses FFmpeg and whisper.cpp with a local model. Choose a multilingual model for Indonesian. **Transcript** processes the original recording, so use a spoken clip for this step.

## Where your work lives

- **Projects** keeps recovery copies of audio and edits in the browser's private file system. Use the same browser profile, address and port to find them again. Download a backup before clearing site data.
- **History** shows measurements stored in SQLite alongside your presets. The database excludes source filenames and audio. Clearing History leaves your projects and presets intact.

## Development

| Component | Responsibility |
| --- | --- |
| [Frontend](frontend/README.md) | Next.js, React and TypeScript for the workspace. Web Audio handles conversion, monitoring, sample playback and mix export. |
| [Backend](backend/README.md) | Rust, Axum and Hound for local WAV analysis, trimming and peak adjustment. SQLite stores presets and measurements. |

From the repository root, run the Rust checks and build the server for the browser tests.

```sh
cd backend
cargo fmt --check
cargo test --locked
cargo clippy --all-targets --locked -- -D warnings
cargo build --locked
cd ../frontend
npm ci
npm run build
npm run typecheck
npx playwright install chromium
npm test
```

The [browser tests](frontend/tests/workspace.test.mjs) launch the server on a temporary port with an isolated database. To inspect a WAV from the command line, run `cargo run --locked --example analyze -- "recording.wav"` from `backend/`.

## License

Sonuum is available under the [MIT License](LICENSE). Third-party libraries and external tools retain their own licenses.
