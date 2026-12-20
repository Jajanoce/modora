# Tools

This directory contains helpers and integrations that support the main Modora
application and make self-hosting easier.

## Contents

- [`omnivoice/`](./omnivoice) — OpenAI-compatible FastAPI proxy for the local [OmniVoice](https://github.com/k2-fsa/OmniVoice) text-to-speech model. See the [Modora README](https://github.com/Jajanoce/modora#readme) for installation and usage instructions.
- [`linux-a2dp/`](./linux-a2dp) — GStreamer Bluetooth A2DP compatibility tracer shipped as part of the Linux app bundle. It is built by `src-tauri/build.rs`, bundled as a Tauri resource and enabled at startup only when the environment gate is eligible and the current default output is a verified Bluetooth A2DP sink. See its [README](./linux-a2dp/README.md) for the gates, packaging layout, build/self-test commands and restart caveat.
