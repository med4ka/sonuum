# Browser Workspace

This directory owns the waveform, playback controls, trim form, presets, and export flow. The interface design is maintained with the local working documents. Initialize the Next.js App Router and TypeScript app in the frontend session. Run Node package commands from this directory, which will contain `package.json`, the package lock, and local `node_modules/`.

Build the static export into `out/` and test it through the local Rust server. Use relative `/api/` paths and the backend response contracts. Test loading, invalid input, empty history, keyboard-only controls, and export errors while building the relevant views.
