# Contributing to Modora

Thank you for your interest in contributing to Modora! Modora is a **Linux desktop app**. This document explains how to set up your environment, how work is done in the project, and what makes a PR get reviewed quickly.

## Getting Started

### Prerequisites

- Linux, with **CachyOS** as the primary distribution (other Linux distributions are supported when it requires no extra effort)
- Node.js 22 or higher
- pnpm
- [Rust toolchain](https://rustup.rs/) and Tauri's system dependencies for Linux: GTK 3, WebKitGTK 4.1 (`libwebkit2gtk-4.1-dev` on Debian/Ubuntu) and GStreamer 1.0 development packages. Modora's AppImage uses the host `libwebkit2gtk-4.1` runtime (and its helper processes) instead of bundling WebKitGTK.

**Memory-format note:** WebKitGTK 2.52.0 is the first stable release that reads and writes IndexedDB metadata format 2; older versions cannot open memory data written by a newer WebKit. This is documented context only, not the version-notice threshold.

### Development Setup

1. Fork the public [Modora repository](https://github.com/Jajanoce/modora) on GitHub and clone your fork:
   ```bash
   git clone https://github.com/<your-username>/modora.git
   cd modora
   ```
2. Install dependencies:
   ```bash
   pnpm install
   ```
3. Start the desktop app in development mode:
   ```bash
   pnpm tauri dev
   ```

Always test your changes in the Linux desktop app, not just in the frontend development server.

## Branches and Merges

- On GitHub, the default branch is **`main`**. Create your branch from `main` (`feat/...`, `fix/...`, `docs/...`) and open your pull request against `main`.
- PRs should be small and focused.
- Before a change is integrated, run `pnpm check` (0 errors and 0 warnings), `pnpm test`, and, if it touches Rust or Mod Host, `cargo test --lib --offline --locked` in `src-tauri/` locally. CI runs `pnpm check`, `pnpm test`, `pnpm build`, and `cargo check --manifest-path src-tauri/Cargo.toml`, plus the browser suite on pull requests; it does not run `cargo test`.

## What Gets Reviewed Quickly

A short list, learned from real PRs. Following it is the difference between one review round and three.

**One thing per PR.** A PR that bundles a feature, a refactor, and a settings change will be asked to split. Small focused PRs get reviewed fast; each piece moves at its own speed.

**Tests for pure logic.** The engine and helper modules are deliberately pure and testable, and CI runs the full suite on every PR. If you add or change a pure function (anything in `src/lib/engine/`, prompt building, parsing, budgets, truncation, dedup), add tests in the same PR. Pattern: `*.test.ts` next to the module, `node:test` runner, and relative imports need the `.ts` extension to run under `node --test`. Edge cases are first-class here: empty inputs, boundary values, and clock weirdness are exactly what the existing suites cover.

**Constraints live in the pipeline, not the UI.** Hiding a control for some providers does not scope the feature. If a setting should only apply to certain providers, enforce that where the value is consumed (the chat pipeline), not just where the checkbox renders. A hidden toggle that still fires is a bug.

**Don't change defaults out from under existing users.** If your change alters what happens for people who never touch your new setting (prompt composition, request parameters, truncation), call it out explicitly in the PR description, or better, make the old behavior the default.

**No personal configuration from your fork in the repository.** Personal ignore rules, editor and tool files, and your fork's housekeeping belong in your fork (or `.git/info/exclude`), not in the repository's `.gitignore`.

**Both provider surfaces, or neither.** Provider configuration currently renders in two places: onboarding (`ServicesStep`) and settings (`LlmSettings`, `TtsSettings`, `SttSettings`). Until they share components, a provider UI change should keep the two consistent. Say so in the PR if you deliberately did only one.

**Match the code around you.** TypeScript everywhere, Svelte 5 runes (`$state`, `$derived`, `$effect`), design tokens instead of hardcoded colors (`var(--accent)`, not hex), and minimal comments that explain why, not what.

Before pushing:

```bash
pnpm check   # svelte-check, must be 0 errors and 0 warnings
pnpm test    # full unit suite, must be green
cd src-tauri && cargo test --lib --offline --locked   # recommended local check for Rust or Mod Host; CI runs cargo check
```

A red check means no review until it's green. Say in the PR description how you tested your changes in the desktop app.

**Bump Tauri JS and Rust together.** The `@tauri-apps/*` packages in `package.json` and the `tauri*` crates in `src-tauri/Cargo.toml` must stay on the same minor versions, so update the npm and cargo dependencies together.

## Adding a Provider Integration

LLM, TTS, and STT providers follow an established pattern. If you're adding or extending one:

- Default base URLs live in one place: `src/lib/services/providers/provider-defaults.ts`. Never duplicate a URL into a component.
- Local servers need base-URL normalization, like the existing Ollama and local-TTS integrations. Read one of those first and mirror it.
- Cloud and local providers are called directly from the desktop app. Make sure your change works in the Linux desktop app, including auth headers when there is no API key.
- Fixed cloud providers always use their official endpoint. User-supplied base URLs are for local and custom providers only.

## Adding Strings (Translations)

Modora uses [Paraglide JS](https://paraglidejs.com) for translations.

- Messages live in `messages/{locale}.json`. `messages/en.json` is the source of truth: every new key goes there, and a key missing from it fails `pnpm check`.
- Other locales are allowed to lag behind. A key missing from a non-English file falls back to English, so a feature PR only needs `en.json`. Translations can come in the same PR or a follow-up.
- Machine-translated drafts are fine as a starting point, but a native speaker should read a locale before it ships.
- Everything sent to the model (system prompt, framing, tool descriptions) stays in English regardless of the UI language, so prompt behavior doesn't change with the locale.
- Use them in components as `m.key_name()` from `$lib/paraglide/messages`, with named parameters like `m.mod_host_screen_delete_prompt({ label })`.
- The code in `src/lib/paraglide/` is generated and ignored by git. `pnpm check` and `pnpm build` regenerate it. Run `pnpm check` after changing messages.

## Scope and Content Decisions

Some changes are product decisions, not code decisions: anything that changes what Modora ships in its prompts, how the project positions itself, or what the app transmits. Open an issue to discuss before writing code; it saves everyone time.

One standing decision, so nobody has to rediscover it: **Modora core does not ship content preambles or filter-override text.** The persona and the system prompt framing (Settings > Character) are fully user-editable, on the user's machine, in the user's words, and that is where tone and content boundaries belong. PRs that bundle preamble text into the app will be asked to convert to documentation instead.

## Review Expectations

- Reviews check correctness first (including edge cases and cross-file effects), then scoping, duplication, and consistency. Expect specific, actionable comments; expect to be asked for tests.
- Significant features should update the documentation in the same PR, starting with `README.md`.
- Security issues: please report them privately per [SECURITY.md](SECURITY.md), not in a public issue.

## How to Contribute

You don't need to write code to help. Bug reports, suggestions, and translations are all valuable contributions.

### Reporting Bugs

Found something that doesn't work? Please [open a bug report](https://github.com/Jajanoce/modora/issues/new?template=bug_report.md) and include:

- A clear, descriptive title
- Steps to reproduce the issue
- Expected vs. actual behavior
- Your environment (Linux distribution and version, Node version, app version)
- Screenshots if applicable

### Suggesting Features and Ideas

Feature requests, recommendations, and general suggestions are welcome! [Open a feature request or suggestion](https://github.com/Jajanoce/modora/issues/new?template=feature_request.md), or start a thread in [Discussions](https://github.com/Jajanoce/modora/discussions) if you'd like to talk an idea through first. Please include:

- A clear description of the feature
- The problem it solves or use case it addresses
- Any implementation ideas you have

For bigger changes, opening an issue or discussion before writing code helps make sure the idea fits the project.

### Translations

Modora's interface strings live in `messages/{locale}.json` (see [Adding Strings (Translations)](#adding-strings-translations)). Improving an existing translation or adding a new locale is a great first contribution. If you're not comfortable with Git, you can also share suggestions in an issue.

### Pull Requests

1. Fork the repository, then create a branch from `main`: `feat/your-feature-name`, `fix/description`, or `docs/description`
2. Make your changes, following the sections above
3. Run the checks:
   ```bash
   pnpm check
   pnpm test
   cd src-tauri && cargo test --lib --offline --locked   # recommended local check for Rust or Mod Host; CI runs cargo check
   ```
4. Use conventional commit style (`feat:`, `fix:`, `refactor:`, `docs:`, `chore:`)
5. Push to your fork and open a Pull Request against `main` with a description of what changed and how you tested it

## Project Structure

```
src/
├── lib/
│   ├── ai/            # LLM response parsing and prompt building
│   ├── components/    # Reusable Svelte components (includes mod-host/)
│   ├── config/        # App configuration
│   ├── data/          # Event definitions and static data
│   ├── db/            # IndexedDB database (Dexie)
│   ├── engine/        # Companion engine: state, memory, events (pure + tested)
│   ├── services/      # LLM, TTS, STT, and storage services
│   ├── stores/        # Svelte 5 rune stores
│   ├── styles/        # Shared CSS
│   ├── types/         # TypeScript type definitions
│   └── utils/         # Utility functions
└── routes/
    ├── app/           # Main application
    └── overlay/       # Desktop overlay window
src-tauri/              # Tauri desktop app (Rust)
└── src/mod_host/       # Mod Host: desktop mod manager and runtime
```

## Releases

Modora is released for Linux only. Alpha releases are published on [GitHub Releases](https://github.com/Jajanoce/modora/releases) with these packages:

- **Linux**: `.AppImage`, `.deb`, and `.rpm`

You can also build the app from source with `pnpm tauri build`.

### AppImage host WebKit and reference version

The Linux `.AppImage` is post-processed by `scripts/tauri.mjs` and `scripts/appimage-host-webkit.mjs` (invoked automatically through the `tauri` package script) to remove any bundled WebKitGTK/JavaScriptCore libraries and helpers plus the bundled GTK/GLib/libsoup/GStreamer host stack, while keeping Modora's own A2DP GStreamer plugin. Its `AppRun` executes Modora directly with the host stack, and the pre-exec hook reports a missing/unloadable library (including undefined symbols and symbol-version mismatches) before the binary starts. Modora also checks the installed WebKitGTK version against its explicit reference version before any webview opens. To reproduce the workflow's `ubuntu:22.04` AppImage build locally, run `scripts/build-appimage-ci-container.sh` (rootless podman, docker, or the bwrap backend with an SHA256-verified official Ubuntu 22.04 base rootfs; no publish); see `docs/linux-environment-workarounds.md`.

- `REFERENCE_WEBKIT_VERSION` in `src-tauri/src/webkit_env.rs` is the WebKitGTK 4.1 version the release was tested against (currently `2.54.4`). Update that constant explicitly for each release after testing against a PC with that version; **never derive it from the build or CI machine** (CI's older WebKitGTK would mislead users).
- `WEBKIT_NOTICE_FREQUENCY` in the same file controls the informational mismatch notice: `EveryLaunch` (default) shows it on every launch while the reference and installed versions differ; `OncePerVersionPair` shows it once per version pair and stores the seen pair in `$XDG_STATE_HOME/com.modora.app/webkit-version-notice.last` (or `~/.local/state/com.modora.app/webkit-version-notice.last`).
- The notice is informational in both directions and never blocks startup. It states both the reference and installed versions.

See `docs/linux-environment-workarounds.md` for the full behavior and diagnostic override.

## Questions?

If you have questions about contributing, feel free to ask in [Discussions](https://github.com/Jajanoce/modora/discussions) or open an issue.

## License

By contributing to Modora, you agree that your contributions are licensed under the AGPL-3.0-or-later, and you confirm you have the right to submit the work. You keep the copyright to your contribution.
