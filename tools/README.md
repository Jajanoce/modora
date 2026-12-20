# Tools

This directory contains helpers and integrations that support the main Modora
application and make self-hosting easier.

## Contents

- [`omnivoice/`](./omnivoice) — OpenAI-compatible FastAPI proxy for the local [OmniVoice](https://github.com/k2-fsa/OmniVoice) text-to-speech model. See the [Modora README](https://github.com/Jajanoce/modora#readme) for installation and usage instructions.
- [`linux-a2dp/`](./linux-a2dp) — GStreamer Bluetooth A2DP compatibility tracer shipped as part of the Linux app bundle. It is built by `src-tauri/build.rs`, bundled as a Tauri resource and enabled at startup only when the environment gate is eligible and the current default output is a verified Bluetooth A2DP sink. See its [README](./linux-a2dp/README.md) for the gates, packaging layout, build/self-test commands and restart caveat.
- [`linux-smoke/`](./linux-smoke) — Linux/CachyOS regression smoke test for built binaries or extracted AppImage `AppRun` files. It runs the real WebKitGTK app on an invisible Xvfb display with isolated profile state and local mock LLM/TTS servers, covering Settings stability, overlay ghosting, Bluetooth A2DP, Developer FPS, mic click stall and first-message stall, with a JSON summary and a lightweight non-GUI self-test. See its [README](./linux-smoke/README.md) for prerequisites, thresholds, what each case proves and CI/release usage.
