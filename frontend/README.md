# Sonuum browser workspace

In **Studio**, inspect a waveform, compare edits and export a WAV. In **Create**, record or load samples, sequence patterns and mix an arrangement. **Projects** reopens editable work, while **History** lists measurements. The built-in demo generates a WAV on the device and uses the same local API as an imported recording.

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

## Create a sampler kit

1. Open **Create** and select a pad. Choose **Load file** for a browser-supported mono or stereo clip up to 30 seconds and 128 MiB. To use part of a longer recording, trim it in Studio first and choose **Use Studio trim**. This copies the selected source before effects.
2. To capture a take, select **Record**, allow microphone access and choose **Stop recording**. Recording ends automatically after 30 seconds. **Cancel** discards the take. Leaving Create releases the microphone. Recording requires a supported browser on localhost, loopback or HTTPS.
3. Drag the waveform handles or enter seconds. Set pitch from -12 to +12 semitones and volume from 0 to 100 percent. Pitch also changes playback speed. **Reverse** plays the selection backwards. **Loop** repeats it.
4. Tap pads or use **1234**, **QWER**, **ASDF** and **ZXCV**. Trigger a loop again to stop it. The play button beside the pad title previews that pad. Press **Esc** or choose **Stop all** to stop playback.
5. Name the kit and wait for **Saved locally**. Use **Save kit** to download a portable .sonuum copy, including each full loaded sample and its settings. This includes audio outside the pad trim. **Close kit** leaves the saved copy in **Projects**, where you can reopen or remove it. If local storage is unavailable, download before closing.

## Shape a pad with effects

Open **Create**, load a clip and choose **Effects** in the pad editor. To listen in context, start a pattern in **Mixer** and open **Effects** on a pad row. A dot marks a pad with active effects.

- **Filter** lets you soften high frequencies with Low-pass or remove low rumble with High-pass. Adjust Cutoff in Hz.
- **Compressor** controls peaks. Lower Threshold to affect more of the sound. A higher Ratio applies stronger compression above that level.
- **Delay** adds one to three fading echoes. Time sets their spacing in milliseconds. Mix adjusts the share of the echoes in the output.

Choose **Bypass effects** to hear the dry pad and press it again to restore your settings. **Reset effects** switches off all three processors on this pad and resets their controls. Each pad has its own settings across patterns. Loading a replacement sample starts with the effects off.

Settings save in the kit and affect both WAV export options. Echoes can continue across steps and arrangement bars. The end of a WAV cuts off any remaining tail. Use an empty section at the end of Timeline if you want the echoes to decay. The scheduled player and exports compensate for compressor lookahead. A manually triggered pad with compression has a small additional delay.

## Sequence your samples

Open **Create**, load at least one sample in **Pads** and choose **Sequencer**. Each loaded pad has a row of 16 steps. Click a step to toggle it, or focus the row with Tab and move with the arrow keys. Space toggles the focused step. Small screens wrap each row after step eight.

Choose **Play pattern** to repeat one bar of four beats. Set the tempo from 40 to 240 BPM. Edit steps or mute individual rows during playback. The outlined step marks the current position. Each trigger plays the trimmed sample once with its pitch, volume and reverse settings. A new hit on the same row ends the previous one. The pad's Loop switch is for manual playback.

Press **Esc** or choose **Stop pattern** to stop. The loop keeps playing between Sequencer and Mixer. Changing patterns, switching to Pads or Timeline, leaving Create or hiding the browser tab stops it. **Clear pattern** asks for confirmation, clears only the current pattern and keeps the shared mix. Clearing a pad removes its steps from every pattern. Replacing a sample keeps those steps.

Choose a slot from **A** through **H** to edit its steps. A dot marks a slot with steps. **Duplicate pattern** copies the active pattern into the first empty slot that is absent from the timeline. You can then edit the copy independently. Samples, tempo and mixer settings apply to all eight slots.

## Arrange a timeline

1. Open **Create** and choose **Timeline**. Select **Add section** to place the current pattern. Give the section a name such as Intro or Verse, choose its pattern and set a length of one to eight bars.
2. Add more sections and move them with the up and down arrows. **Undo removal** restores the most recently removed section until you edit the arrangement again or leave Timeline. You can use 16 sections and 32 bars in total.
3. Choose **Edit pattern** to change every use of the linked slot. Empty patterns trigger no new sounds. A sample from an earlier bar can continue until its next trigger or the end of the arrangement.
4. **Play arrangement** plays once and highlights the current bar. Stop playback or press Esc before editing. **Export arrangement** renders the full order to a 48 kHz, 16-bit stereo WAV. For a single bar, use **Export WAV** in Mixer.

Autosave and **Save kit** include all patterns, sections and the mix. A kit saved before Timeline opens with its original pattern in A and no sections. A kit from before Sequencer opens with blank steps at 120 BPM.

## Mix and export a loop

Load samples in **Create** and enable steps in **Sequencer**. Open **Mixer** and choose **Play pattern**. Adjust volume and pan while listening. The volume of each pad is shared with **Pads**. Drag pan toward L or R to place the sound in the stereo field. Double-click a pan control to center it.

Use **Solo** to hear one or several pads together. **Mute** silences a pad even if it is soloed. Check both controls and **Master volume** if playback or export is unavailable. Mute, solo, pan and master apply to all patterns. Manual pad previews remain available independently.

**Export WAV** renders one bar from step 1, ending at the next bar boundary. At 120 BPM this is exactly two seconds. Long sounds are cut at that boundary. The download is a 48 kHz, 16-bit stereo PCM WAV. If a peak would exceed the 16-bit range, Sonuum lowers both channels by the same amount and reports the reduction. Quiet mixes keep their original levels.

**Save kit** includes the mix settings for future editing. Kits without mixer settings start at full master volume with centered pan and solo off.

## Projects and recovery

- Open a WAV or converted recording. The first valid edit starts local autosave. Wait for **Autosaved** before leaving. If a trim or target is invalid, the last valid copy stays available.
- Choose **Save project** or press Ctrl+S (Cmd+S on Mac). Name the project and choose **Download project**. The .sonuum file includes the complete source WAV, including any audio outside the trim. **Export WAV** produces the selected audio for listening or sharing.
- Open **Projects** to recover a draft, reopen a saved copy or choose **Open project**. You can also drop a .sonuum file on the empty Studio. Each file import creates a separate local project. Downloading a project does not overwrite earlier downloads.
- Project settings include trim, target sample peak, EQ, bypass, stereo width, reverb and playback speed. Undo and redo cover the last 50 edits in the current session. Use Ctrl+Z, Ctrl+Shift+Z or Ctrl+Y, or the corresponding Command shortcuts. A continuous drag is one edit. Volume, mute, timeline position, preview audio, transcript, undo history and panel state are session-only.
- The browser stores the WAV and settings in the origin-private file system for the current browser profile, address and port. These copies stay separate from the Rust measurement history. Close a recording, then choose **Remove** in Projects to delete its local copy. Clearing site data, changing browser profiles or using private browsing can remove or hide previous work. If local storage is unavailable, download a project before leaving.

## Convert audio to WAV

Choose **Convert to WAV** or drop an audio file into Studio. Conversion runs locally in the browser. Common inputs include MP3, FLAC, OGG, M4A and audio-only WebM. Support varies with browser codecs. Use a mono or stereo file of up to 128 MiB and 10 minutes with a readable duration.

**Download WAV** saves a separate 48 kHz, 16-bit PCM file. **Open in Studio** sends the converted WAV to the local analyzer. Dropping a compatible WAV opens it directly. Choose **Convert to WAV** explicitly to resample an existing WAV.

## Equalizer

Open **Equalizer** below playback. Start with **Bass Boost** for low-end punch, **Vocal** for speech, **Warm** for more body or **Bright** for detail. Drag any of the five sliders from -9 to +9 dB. **Bypass** disables the curve without discarding it. **Flat** resets the sliders.

**Live EQ** applies the curve to the original timeline during playback. Use **Prepare preview** to hear the trimmed, peak-adjusted result. Changing EQ invalidates the prepared preview. The browser applies the active filters to the local Rust render for both Preview and Export WAV, keeping the achieved sample peak and channel balance. Playback volume and mute are independent. The waveform and transcription still describe the original audio. EQ choices last for the current recording and are separate from saved trim and peak presets.

## Playback and room effects

Select **Spectrum** and press Play to see the frequencies in the current audio. The chart pauses when hidden. Open the speed gauge beside Spectrum. Drag the ruler or use the arrow keys to move from 0.5x to 2x in 0.05x steps. Choose 1x to return to normal speed. Escape closes the panel. Sonuum requests pitch preservation from the browser. Speed, mute and listening volume leave the exported WAV unchanged.

Open **Room & stereo** while listening. Start with 10% reverb for a subtle room sound. The range is 0 to 40%. Stereo width starts at 100%. Set it to 0% to center the sound or up to 150% to emphasize differences between channels. The width slider is disabled for mono files. **Reset effects** restores the room and width defaults and keeps your EQ.

**Live mix** plays the source with the selected effects. **Prepare preview** includes trim and peak adjustment. Reverb ends at the trim boundary. **Export WAV** downloads the exact prepared WAV when available or renders it directly. Changing trim, peak, EQ or room settings discards the prepared WAV. Room and width choices last for the current recording.

## Staying on the waveform

Choose **Focus** beside the recording name for a larger waveform. Findings, preset and transcript panels stay mounted while hidden, so you can return with **Exit focus** or Escape. When the speed panel is open, Escape closes it first. Trim, EQ, preview and export remain available.

The stronger waveform color marks the portion already played. In Preview the highlight starts at the selected trim point. Scroll past the main playback controls to reveal the mini player. Play, pause or drag its slider to seek within the active clip. Use the up arrow on the mini player to return to the waveform. Opening History still pauses playback.

## Editing and transcription

Use **Adjust recording** for trim boundaries and target peak. **Prepare preview** renders the same settings used by **Export WAV**. The Original and Preview controls share the source timeline. A preset stores the peak and whether to use suggested quiet-edge trim.

Drag either waveform handle or focus it with Tab. Arrow keys move the handle by 10 ms. Hold Shift to adjust by one frame. Away from controls, Space toggles playback, M toggles mute and the left and right arrows seek five seconds. Playback volume has no effect on exported audio.

**Presets** and **Transcript** request their data the first time you expand them for a recording. The optional **Transcript** section uses a local Whisper model and FFmpeg. See [the backend setup](../backend/README.md#optional-offline-speech-to-text).
