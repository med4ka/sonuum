# Sonuum Windows test build

Extract the entire download and double-click **Start Sonuum.cmd**. Keep its window open while testing. Open http://127.0.0.1:3000 in your browser.

- Open a 16-bit mono or stereo WAV at 44.1 or 48 kHz, or choose **Try demo**.
- Try trim, Original/Preview, presets, and **Export WAV**.
- For **Transcript**, FFmpeg must be available on PATH. The local multilingual Whisper model is included. Open a real spoken recording and select Indonesian or automatic detection. The demo contains tones only.
- Close the command window to stop Sonuum. SQLite data stays in the extracted `data` directory.

If port 3000 is occupied, start the launcher from a shell with a different `SONUUM_PORT`. This is a Windows x64 test build from commit `05d0571`.
