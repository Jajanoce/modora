# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in Modora, please report it privately through GitHub's **Private Vulnerability Reporting**:

1. Open the [**Security** tab](https://github.com/Jajanoce/modora/security) of this repository.
2. Click **Report a vulnerability**.
3. Describe the issue and submit the report.

This opens a private advisory that only you and the maintainers can see. Please **do not** open a public issue for security problems.

You can also open the report directly at <https://github.com/Jajanoce/modora/security/advisories/new>.

Please include:
- A description of the vulnerability
- Steps to reproduce it
- Potential impact
- Any suggested fixes (if applicable)

## Security Considerations

Modora is a Linux desktop app. All your data is stored locally on your computer, and there is no Modora server that receives or processes it.

### API Key Storage

Modora stores API keys for LLM and TTS providers locally on your device. This means:

- Keys are stored locally on your device only
- Keys are not sent to any server other than the respective API providers
- Keys persist until you remove them in Settings or clear the app's data

**Recommendations:**
- Use Modora on trusted devices only
- Consider using API keys with usage limits when possible
- Remove API keys in Settings if using a shared device

### Desktop File Access

The desktop app has no standing read access to your files. It reads only files you drag into the window (the file system plugin adds dropped paths to its scope), and writes only to your Downloads folder.

On Linux, WebKitGTK has no microphone prompt of its own, so the desktop app grants microphone access to its own windows without asking. Recording only starts when you press the mic button or the push-to-talk shortcut. Camera and other permissions keep the webview's defaults.

### Desktop Network Requests

The desktop app sends provider requests (chat, model lists, speech, transcription) through the Tauri HTTP plugin, which runs in the app's native core, so a provider's CORS policy does not apply. These requests carry no `Origin` header, like any native client. Dropping it needs the plugin's `unsafe-headers` feature, which also lets the app's own scripts set other normally forbidden headers on these requests; the desktop Content-Security-Policy blocks inline and remote scripts, which is what keeps that capability out of reach. The plugin's scope allows any `http`/`https` URL because providers and MCP servers are configured at runtime.

### MCP Tools

MCP servers are configured locally in the desktop app (stdio or HTTP transports). By default, the app asks before each tool call and tells the model that tool results are untrusted data. Only connect MCP servers you trust.

### Third-Party Services

When you configure API keys, Modora communicates directly with:
- LLM providers (OpenAI, Anthropic, Google, etc.)
- TTS providers (ElevenLabs, OpenAI, etc.)

Please review the privacy policies and terms of service of any providers you choose to use.

## Supported Versions

| Version | Supported          |
| ------- | ------------------ |
| 0.x.x   | :white_check_mark: |

## Updates

Security updates do not follow a frequent or recurring schedule; they will be released occasionally, depending on availability and the project's priorities. You can watch the repository to find out when there are relevant changes.
