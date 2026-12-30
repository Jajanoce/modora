<p align="center">
  <img alt="Modora, an open-source AI companion you can see and talk to" src="static/brand-assets/banner-light.avif" width="100%">
</p>

**Modora is a modified version (fork) of [Utsuwa](https://github.com/JuiceBoxxGames/utsuwa) by Juice Boxx Games, licensed under AGPL-3.0-or-later.** Modora is not affiliated with or endorsed by the original authors.

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-blue.svg" alt="License: AGPL-3.0"></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-22+-green.svg" alt="Node.js 22+"></a>
  <img src="https://img.shields.io/badge/Linux-desktop-blue.svg" alt="Linux: desktop app">
  <a href="CONTRIBUTING.md"><img src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg" alt="PRs welcome"></a>
</p>

<p align="center">
  <img alt="Download Modora for Linux" src="static/brand-assets/download-buttons/linux-light.avif" width="31%">
</p>

<p align="center">
  <sub>Download the latest Linux build (<code>.AppImage</code>, <code>.deb</code>, or <code>.rpm</code>) from <a href="https://github.com/Jajanoce/modora/releases">GitHub Releases</a>.</sub>
</p>

---

**In its base form, Modora works essentially like Utsuwa: an open-source AI companion with 3D VRM avatars, voice, memory, and optional mechanics inspired by Japanese [dating sims](https://en.wikipedia.org/wiki/Dating_sim).**

Although Utsuwa is used as the base, the main purpose of this project is to prioritize the mod ecosystem: offering a specialized **mod core and manager (`Mod Host`)** so that anyone can create, develop, and manage modifications on top of that base with ease. Your data and settings are stored locally on your computer, and you can choose between cloud providers or fully local services for LLM, voice (TTS), and transcription (STT).

Modora is developed for Linux, with **CachyOS** as the primary platform and support for other Linux distributions when it requires no extra effort. Windows, macOS, the web version, and the mobile version are not among its goals.

There are also plans to integrate future updates from the original Utsuwa project, though infrequently and only when the author considers it necessary or finds something useful in those newer releases.

**Development with AI agents:** Modora's technical development is executed by AI agents, while the author handles full project management, sets the direction, roadmap, priorities, and asks that no mistakes be made.

<p align="center">
  <img alt="The Modora app: a 3D VRM companion with chat, mood, and voice" src="static/brand-assets/thumbnail.jpg" width="100%">
</p>

## Features

- **VRM Model Viewer**: Load and display VRM 3D avatar models with orbit controls, automatic camera framing per model, and live camera settings (zoom, height, horizontal pan, field of view)
- **Developer Tools**: Test VRM facial expressions and animations, or upload a temporary `.vrm` file for a non-persistent preview that reverts when you leave the page
- **Photo Mode**: Pose her from a pose library, set her expression, pick a background, add a color filter, vignette, or frame, drop draggable stickers on the shot, and capture in high resolution with a quick snap or self-timer. Head tracking keeps her eyes on your camera while she holds the pose
- **Touch Reactions**: Tap her and she reacts with an expression and a physics ripple through hair and clothes. Reactions depend on where you tap and how close the two of you are
- **Mood Expressions**: Her face follows her tracked mood, from a soft smile when she's content to a frown when she's frustrated, scaled by how strongly she feels it, and she can flash a brief reaction when a moment calls for it, like smiling when you ask her to. Toggle in Settings > Display
- **Animation Library**: Upload your own `.vrma` motions, describe them, and let her use them. She can trigger one gesture per reply when it fits, and the built-in emotes come described out of the box. Pick which idle motions she cycles through and give her a thinking motion for the wait before a reply
- **Scene Backgrounds**: Swap the backdrop behind her for pastel gradients or cute patterns (dots, hearts, sparkles, stripes, gingham), or upload your own image, right from the Controls panel; your pick persists
- **Physics Intensity**: A Movement slider from Subtle to Lively scales how much her hair and outfit respond to motion, respecting each model's own rig tuning
- **Model-Centric UI**: Full-screen 3D model with unobtrusive overlay controls
- **3D Speech Bubbles**: Chat responses appear as bubbles that track the model's head in 3D space, revealed word by word at a configurable speed
- **Chat Window**: A docked panel with conversation history, message copying, and an input. It stays open in Chat window mode, beside the avatar on wide screens. The full scene continues behind the panel. Choose Immersive for the standalone input bar in Settings > Display
- **Keep Screen Awake**: Opt in under Settings > Display to keep the screen on while Modora is visible. The indicator reports the actual lock state; unsupported webviews show a clear unavailable state
- **Thinking Status**: A shimmer label narrates what she is actually doing (Remembering, Looking at your photo, Thinking), with a configurable delay and an optional soft audio ping
- **Chat Interface**: Floating input bar (left, center, or right aligned) with streaming responses
- **Voice Input**: Speech-to-text via a local Whisper server (Speaches, faster-whisper-server, whisper.cpp), Groq (Whisper), or OpenAI (Whisper), with real-time audio visualization
- **Show Her Photos**: Show your companion an image via the attach (paperclip) button in the chat bar or drag-and-drop. Vision-capable models (GPT-4o, Claude, Gemini, or local ones like LLaVA) actually see it and can remember the moment, and kept photos live on a scrapbook-style board. Images stay on your device and only ever reach vision-capable models. A text-only chat model can still react to photos through an optional separate vision model (cloud or local) that describes them
- **LLM Integration**: Support for 8 LLM providers: OpenAI, Anthropic, Google, xAI, DeepSeek, Ollama, LM Studio, and any OpenAI-compatible endpoint (OpenRouter, Together, vLLM, ...)
- **Local Model Discovery**: Ollama and LM Studio discover installed local models directly from your device
- **MCP Tools**: Connect Model Context Protocol servers, such as Home Assistant's official MCP integration or web search via SearXNG, and let the companion call their tools during chat. Per-server HTTP/stdio transports and bearer-token authentication
- **Text-to-Speech**: Support for ElevenLabs, OpenAI TTS, and Fish Audio, local voices via any OpenAI-compatible server (Kokoro-FastAPI, openedai-speech), and local OmniVoice. OmniVoice streams: speech starts while the model is still writing, and foreign words can be spoken per word in their own language and voice. With OmniVoice + Alternative Voice, the model controls its spoken reply via native `speak_segment` / `pause_segment` / `gesture_segment` tool calls (when tool calling is enabled); otherwise the documented inline `speak()` / `pause()` / `gesture()` syntax is used
- **Fully Local Option**: Run the whole stack offline: local LLM (Ollama/LM Studio), local TTS, and local Whisper STT, so nothing leaves your device
- **Lip-sync**: Audio-driven mouth animation synced to TTS playback, with a Mouth movement slider in Settings > Display for models whose mouth opens too wide or too little
- **Animations**: VRMA-based idle and talking animations with automatic blinking
- **Character Customization**: Customize your companion's name and personality, or replace the built-in system prompt framing with your own. `{{char}}` and `{{user}}` macros work in both
- **Avatar Tasks & Timers**: Your companion can schedule reminders for itself, e.g. to check back with you later. Fired and missed timers appear in the reminder dropdown (bell icon) so you can see what happened and dismiss them. Reminders persist across restarts and stay in sync between the main app and the desktop overlay
- **Companion System**: Multi-axis relationship tracking with mood, events, and semantic memory
- **Semantic Memory**: Local AI-powered memory search using Transformers.js; finds memories by meaning, not just keywords
- **Memory Inspector**: View, search, add, and delete facts in Settings > Memory. Inspect saved turns, session summaries, character state, and sample response parsing without changing engine behavior
- **Memory Graph**: Interactive visualization showing how memories connect semantically
- **Data Export/Import**: Download your data as a save file, restore anytime
- **Theming**: Light and dark mode support with system preference detection
- **Mod Host**: Built-in mod manager for installing, configuring, and managing Modora mods, including process mods on Linux
- **Desktop App** *(beta)*: Native desktop app for Linux with transparent overlay mode, so your companion floats on your desktop

### Local-First Storage

All your data is stored locally on your device using IndexedDB:
- No database setup required
- Works offline after initial load
- Export/import save files to back up or transfer your data
- Settings > Data to manage your save files

### Companion System

Build a meaningful relationship with your AI companion through a dating sim-inspired progression system:

- **Multi-axis Relationships**: Track affection, trust, intimacy, comfort, and respect separately
- **8 Relationship Stages**: Progress from Stranger → Acquaintance → Friend → Close Friend → Romantic Interest → Dating → Committed → Soulmate
- **Dynamic Mood**: Real-time emotions with causality tracking (she remembers *why* she feels a certain way)
- **Visual Novel Events**: Milestone moments, romantic scenes, and choices that matter, with custom dialogue and branching responses. With a chat provider configured, she writes each scene herself from what you have shared, in the language you write in; the built-in scenes are the fallback
- **Semantic Memory**: Facts are indexed with vector embeddings for meaning-based retrieval: "outdoor activities" finds memories about hiking. Runs locally using Transformers.js, no API calls
- **Natural Progression**: Hybrid system combining app heuristics + LLM suggestions for believable relationship growth
- **Time-Aware**: Your companion notices when you've been away and reacts accordingly
- **Scheduled Tasks**: The companion can set timers or reminders for itself. Timers that fired while the app was closed are marked as missed and shown in the reminder dropdown for you to review and dismiss. The list survives a restart and is kept in sync across the main app and overlay windows

The companion system manages state, memory, events, and relationship progression based on the conversation.

### Desktop Application (Beta)

A native desktop app built with Tauri for Linux, which includes:

- **Overlay Mode**: Your companion floats on your desktop with a transparent background
- **Always-on-Top**: The overlay stays visible over all other windows
- **Draggable Positioning**: Click and drag the character to reposition anywhere on screen, or lock her in place
- **Resizable Overlay**: Hover to reveal a soft frame and drag the corner tab to resize; your size is remembered
- **Overlay Camera**: A separate camera profile (zoom, height, FOV) tuned independently from the main app
- **Floating Chat**: Expandable chat input that appears when you click the chat icon, with replies in a readable docked bubble
- **Window Switching**: Seamlessly switch between the full app and overlay mode
- **Global Hotkeys**: Push-to-talk, toggle the overlay, and focus chat with keyboard shortcuts

## Supported Providers

### LLM Providers (8)

Modora supports popular cloud and local LLMs. For endpoints that speak the OpenAI API (OpenRouter, Together, vLLM, LiteLLM, etc.), use the **OpenAI-Compatible** provider:
- Set the **Base URL** to the endpoint root (e.g. `https://api.openai.com/v1/`).
- **API Key** is optional; leave it empty for local servers that don't require one.
- Enter a model manually or fetch available models after providing a base URL.
- **Advanced Parameters** (temperature, top-p, max tokens, presence/frequency penalties) are passed to the endpoint when set.

| Category | Providers |
|----------|-----------|
| **Cloud** | OpenAI, Anthropic, Google Gemini, DeepSeek, xAI (Grok) |
| **Local** | Ollama, LM Studio |
| **OpenAI-Compatible** | OpenRouter, Together, vLLM, LiteLLM, etc. |

#### Context Window and Memory Budget

The **Context Window** setting is available for every LLM provider. When enabled, it tells Modora how many tokens the selected model can process. The app then:
- Retrieves the matching number of recent conversation turns from working memory.
- Scales the amount of injected memory (recent conversation turns and relevant facts) to match the window size.
- Truncates older chat history before sending, always keeping the system prompt and the user's newest message.

If the setting is left off, Modora keeps the historical defaults (10 retrieved turns, 6 injected turns, 5 facts) and does not truncate history. This is useful when you want the provider to handle its own context.

### TTS Providers (5)

| Category | Providers |
|----------|-----------|
| **Cloud** | ElevenLabs, OpenAI TTS, Fish Audio |
| **Local** | Local TTS (Kokoro-FastAPI, openedai-speech, any OpenAI-compatible server), OmniVoice |

OmniVoice is a fully local text-to-speech option that runs on your own GPU or CPU. It supports both built-in synthetic voices and custom voice clones, covers many languages, and can switch between two voices **per word**: when you are learning a language, foreign words and phrases are spoken in their own language and dialect (with an optional second voice), while the surrounding explanation stays in the primary voice. Speech starts while the model is still writing: complete sentences are synthesised as soon as they arrive. OmniVoice runs as a local TTS proxy included in `tools/omnivoice/`.

With OmniVoice and **Alternative Voice** enabled, the speech layer mandates native tool calling: the model delivers its spoken reply as `speak_segment` tool calls (plus `pause_segment` for silent pauses and `gesture_segment` for small gestures). These calls arrive whole, so they cannot be broken up by streaming chunk boundaries. Tool calling is **on by default** and can be disabled in the speech settings; when it is disabled (or the provider does not support it), the model uses the inline `speak()` / `pause()` / `gesture()` syntax instead. That inline path remains the documented fallback and its output is sanitised defensively.

Language switching has two layers. The model declares the language per segment via `speak_segment`; the speech orchestrator then validates and splits every segment against the session's language pair using the embedded language detector ([eld](https://www.npmjs.com/package/eld)), which is restricted to exactly the primary and the alternative language. Mixed sentences are additionally carved into language runs (anchored on articles, function words, diacritics, and infinitive endings) so both halves keep their own voice. Every secondary language the proxy offers can be selected, but the signal tables are fleshed out for German, English, and Spanish in every pair direction; other languages fall back to whole-segment detection only.

### STT Providers (4)

| Category | Providers |
|----------|-----------|
| **Local** | Local STT (Speaches, faster-whisper-server, whisper.cpp, any OpenAI-compatible `/v1/audio/transcriptions` server) |
| **Cloud** | Groq (Whisper), OpenAI (Whisper) |

Voice input is accessed via the microphone button in the chat bar. Selection is automatic by priority: a configured local Whisper server first, then Groq, then OpenAI. To use a local Whisper server, simply set its URL in the STT settings.

## Getting Started

> [!NOTE]
> Modora is in its very early development stages. If you're using the app, **save your data often**. Early versions may not have backwards-compatible save states and could require manual reformatting.

### Download the Desktop App

Prebuilt Linux packages are published on [GitHub Releases](https://github.com/Jajanoce/modora/releases). You don't need to build Modora from source to use it; pick the package that fits your distribution:

- **`.AppImage`**: portable build that runs on most Linux distributions. Make it executable and run it:

  ```bash
  chmod +x Modora_*.AppImage
  ./Modora_*.AppImage
  ```

  The AppImage uses the host system's WebKitGTK 4.1 (`libwebkit2gtk-4.1` and its helper processes) instead of bundling its own copy. If WebKitGTK 4.1 is missing or fails to load, Modora shows a native message before opening. At startup Modora compares the installed WebKitGTK version with the explicit reference version this release was tested against (currently **2.54.4**, stored in `src-tauri/src/webkit_env.rs`) and shows a non-blocking informational notice if they differ in either direction, stating both versions.

  **Memory-format note:** WebKitGTK **2.52.0** is the first stable release that reads and writes IndexedDB metadata format 2; older versions cannot open existing memory data written by a newer WebKit. The version notice compares against the tested reference version above, not against 2.52.0 as a threshold.

  **`.deb`** builds and source runs also use the host WebKitGTK 4.1 runtime package.
- **`.deb`**: for Debian, Ubuntu, and other Debian-based distributions:

  ```bash
  sudo apt install ./Modora_*_amd64.deb
  ```

- **`.rpm`**: for Fedora, RHEL, openSUSE, and other RPM-based distributions:

  ```bash
  sudo dnf install ./Modora-*.x86_64.rpm
  ```

If you prefer to build Modora yourself or want to work on its code, see [Build from Source](#build-from-source).

### Build from Source

This section is for developers. If you want to build or run Modora locally:

#### Prerequisites

- Linux (CachyOS as the primary distribution)
- Node.js 22+
- pnpm (recommended) or npm
- The [Rust toolchain](https://rustup.rs/) and Tauri's system dependencies for Linux: GTK 3, WebKitGTK 4.1 (`libwebkit2gtk-4.1-dev` on Debian/Ubuntu) and GStreamer 1.0 development packages. The `.AppImage` uses the host `libwebkit2gtk-4.1` runtime; it does not bundle WebKitGTK 4.1 or its helper processes.

#### Installation

> [!NOTE]
> The Modora source is public at the [Modora repository](https://github.com/Jajanoce/modora). Clone it and run the following commands from the repository root. Pull requests, bug reports, and ideas are welcome; see [Contributing](#contributing).

```bash
# Install dependencies
pnpm install

# Run the desktop app in development mode
pnpm tauri dev
```

#### Running the Desktop App (Beta)

To run the desktop app from source, you'll need the [Rust toolchain](https://rustup.rs/) in addition to Node.js and pnpm:

```bash
# Install Rust (if not already installed)
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh

# Run the desktop app
pnpm tauri dev
```

To build the desktop packages:

```bash
pnpm tauri build
```

#### Configuration

1. Click the **Settings** (gear icon) in the sidebar
2. Navigate to **Settings > LLM Model** to configure your chat provider:
   - Enable Chat (LLM)
   - Select a cloud provider and enter your API key
   - Or select a local server like Ollama or LM Studio and choose an installed model from the discovered model dropdown
   - Optional: enable **Context Window** to scale memory injection and history truncation to your model's token limit
3. Configure text-to-speech in **Settings > TTS** (optional):
   - Select a TTS provider
   - Enter your API key
   - Configure voice settings
    - For **OmniVoice**, design a synthetic voice (gender, age, pitch, accent), preview it, regenerate the persistent profile, or clone a new voice from a short audio sample. Optionally enable the **Alternative Voice** so foreign words are spoken in their own language with a second voice. Language switches are model-declared per segment and then validated per sentence and even mid-sentence by the embedded detector (quoted Spanish or English phrases, accents, characteristic word patterns), so each part keeps its own voice
4. Configure voice input in **Settings > STT** (optional):
   - Enter your Groq or OpenAI API key, or set a local Whisper server URL

All API keys are stored locally on your device and are never sent to any server except the respective API providers.

#### Loading a VRM Model

1. Go to **Settings > Character** and find the **Avatar** gallery
2. Pick one of the bundled models, or click **Add Custom** to upload your own `.vrm` file

#### Data Management

Your companion data is stored locally on your device. To back up or transfer your data:

1. Go to **Settings > Data**
2. Click **Export Save** to download a JSON file with all your data
3. To restore, click **Import Save** and select your save file
4. Choose **Replace** (wipe and restore) or **Merge** (add to existing)

## Project Structure

```
modora/
├── src/
│   ├── lib/
│   │   ├── ai/             # LLM response parsing and prompt building
│   │   ├── assets/         # Static assets
│   │   ├── components/     # Svelte components
│   │   ├── config/         # App and docs configuration
│   │   ├── data/           # Event definitions and static data
│   │   ├── db/             # IndexedDB database (Dexie)
│   │   ├── engine/         # Companion engine (state, memory, events)
│   │   ├── services/       # LLM, TTS, STT, storage services
│   │   ├── stores/         # Svelte 5 stores (state management)
│   │   ├── styles/         # Shared CSS (prose, etc.)
│   │   ├── types/          # TypeScript types
│   │   └── utils/          # Utility functions
│   └── routes/
│       ├── app/            # Main application routes
│       ├── api/            # API routes
│       └── overlay/        # Desktop overlay route
├── src-tauri/               # Tauri desktop app (Rust), including Mod Host
├── static/
│   └── models/             # Bundled VRM models
├── tools/                   # Helper tools and optional integrations
│   └── omnivoice/          # Local OmniVoice TTS proxy
└── package.json
```

## Scripts

```bash
pnpm dev          # Start the frontend development server
pnpm test         # Run the unit suite and AppImage script tests
pnpm build        # Build the frontend for production
pnpm preview      # Preview the production build
pnpm lint         # Type-check the project (svelte-check)
pnpm check        # Same as lint (alias)
pnpm check:watch  # Type-check in watch mode
pnpm tauri dev    # Run the desktop app in development mode
pnpm tauri build  # Build the desktop app packages
```

## Roadmap

### Completed

- [x] Companion app with VRM models: chat, voice, memory, and relationship system
- [x] Transparent desktop overlay on Linux
- [x] Mod Host v1: mod manager built into the desktop app
- [x] Mod Host v2 on Linux: mod runtime in isolated processes
- [x] Rebrand to Modora and repository documentation cleanup
- [x] **Linux packaging and releases**: alpha releases (`.AppImage`, `.deb`, `.rpm`) are published on [GitHub Releases](https://github.com/Jajanoce/modora/releases)

### In Progress / Planned

- [ ] **Final cleanup of web and cross-platform leftovers**: keep the project focused solely on the Linux desktop app
- [ ] **Own mods on top of Mod Host**: Profile Manager, Bubble Control, and Wake Word

## Official Mods

These mods are maintained alongside Modora and extend it through Mod Host:

- [Wake Word](https://github.com/Jajanoce/wake-word): wake-word detection and local voice transcription.
- [Bubble Control](https://github.com/Jajanoce/bubble-control): controls whether the companion's speech bubble is shown.

Each mod has its own repository for issues and pull requests.

## Contributing

This repository is public, and contributions are welcome: pull requests, bug reports, and ideas alike. Please read our [Contributing Guide](CONTRIBUTING.md) for details on how to submit pull requests, report issues, suggest improvements, and contribute in other ways. You can also start a conversation in [Discussions](https://github.com/Jajanoce/modora/discussions).

## Security

For information about security considerations and how to report vulnerabilities, please see our [Security Policy](SECURITY.md).

## Acknowledgments

Modora is built on the shoulders of these excellent projects:

### Inspiration

- **[Amica](https://github.com/semperai/amica)**: Open-source AI companion with VRM support and emotional expressions.
- **[Riko Project](https://github.com/rayenfeng/riko_project)** by [JustRyan](https://www.youtube.com/@JustRayen): AI waifu project showcasing VRM avatar interactions.

### Core Technologies

- **[@pixiv/three-vrm](https://github.com/pixiv/three-vrm)**: VRM model loading and rendering for Three.js
- **[xsAI](https://github.com/moeru-ai/xsai)**: `@xsai/stream-text` streams cloud LLM responses
- **[Three.js](https://github.com/mrdoob/three.js)**: 3D graphics engine
- **[Threlte](https://github.com/threlte/threlte)**: Svelte components for Three.js
- **[SvelteKit](https://github.com/sveltejs/kit)**: Web application framework
- **[Tauri](https://github.com/tauri-apps/tauri)**: Desktop application framework
- **[Tailwind CSS](https://github.com/tailwindlabs/tailwindcss)**: Utility-first CSS framework
- **[Transformers.js](https://github.com/huggingface/transformers.js)**: In-browser ML for semantic memory embeddings

### UI & Data

- **[bits-ui](https://github.com/huntabyte/bits-ui)**: Headless UI components for Svelte
- **[Dexie.js](https://github.com/dexie/Dexie.js)**: IndexedDB wrapper for local storage
- **[force-graph](https://github.com/vasturiano/force-graph)**: Force-directed graph visualization for the memory graph
- **[simple-icons](https://github.com/simple-icons/simple-icons)**: SVG icons for provider logos

### AI Models and Services Used in Development

- **OpenAI**: ChatGPT, Codex, and GPT models (`gpt-6.1-terra`, `gpt-6.2-sol`)
- **Anthropic**: Claude Code and Claude models (`claude-sonnet-5-5`, `claude-opus-5-5`)
- **xAI**: Grok Bot and Grok models (`grok-4.7`)
- **DeepSeek** (via OpenCode): `deepseek-v4.1-flash`
- **Gentle Shell / Gentle AI** (with **Engram**): multi-agent orchestration and project memory

## License

Modora is licensed under the [GNU AGPL-3.0-or-later](LICENSE). In plain terms: you can use, modify, self-host, and redistribute it freely, and if you offer a modified version to others, including over a network, you share your changes under the same license.

Releases up to and including 0.12.0 were published under the MIT License and remain so. Code contributed under MIT is carried forward with its attribution intact.
