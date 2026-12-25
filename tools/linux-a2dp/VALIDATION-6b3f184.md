# Linux Bluetooth and USB validation — 6b3f184

Validated locally on 2026-11-19. Candidate: `6b3f184cd39f233f4bc4647d817873f7accf9ea6`, integrated into `stabilization/linux-core-0.21.4`. The original annotated `c5-baseline-0.21.4` tag remains at `1b3d6ea74c7c2bb30fb63742e7c01c8fed7280b0`.

## Project status

**INC-AUDIO-BT-001: closed in the validated scope.** The project owner accepted `6b3f184` as the new stable Linux baseline on 2026-11-19. The local annotated tag `c5-baseline-0.21.4-bt` designates the tested commit, not the documentation-only follow-up. This is a local baseline, not a published release.

## Results

| Check | Result |
| --- | --- |
| Tauri release build (`--no-bundle`) | Passed with Node 22.16.0 |
| JavaScript / Rust / Chromium desktop / A2DP self-test | 1349/1349, 7/7, 57/57, 7/7 |
| Manual checks | Bluetooth A2DP and USB, STT, TTS, settings, overlay, resizing, and window transitions passed |
| Tracer | Two activations and six `slave-method: 1 -> 2` changes on `pulsesink` across two WebKit processes; the log does not attribute each change to a physical output |
| Quit | Operator quit via the UI; launcher exit code `0` after 8m 9s; no residual Utsuwa or WebKit processes from the isolated run |
| Coredumps | `coredumpctl` returned `No coredumps found.` for 17:19:59–17:28:21 local time (UTC−03:00), covering launch, Quit, and the post-exit check |

The first isolated launch exposed only the Pulse plugin. WebKit could not find `autoaudiosink` or `deinterleave`. Relaunching the **same binary and isolated profile** with C5's `gst/filtered` directory restored audio, without changing the app or global configuration. The successful run did not log missing audio factories.

## Remaining limits

- The workaround is a process-local opt-in, not an upstream root-cause fix. It requires the C5 GStreamer plugin set (or equivalent factories) and an explicitly selected, verified A2DP route. The tracer does not detect the actual profile or reclassify outputs while running, and its adjustment covers every `pulsesink` in that process.
- Manual coverage is limited to the tested Linux host, Bluetooth A2DP and USB outputs, and local STT/TTS stack. Other profiles or hardware, mobile browser tests, and packaged or installed builds were not validated for this candidate. The workaround is not enabled by default.

## Reproduce the launch

From the `core-stabilization` worktree at the candidate commit, use GStreamer 1.28.9 and the existing C5 bundle at `../.c5-env/gst/filtered`. Start the local voice and LLM services first (see below), and quit any open test instance. In the desktop audio settings, confirm the Bluetooth output is in A2DP mode, then set `SINK` to its local Pulse sink name. A `bluez_output.*` prefix alone does not verify the profile.

If the candidate binary is missing, build it with the pinned pnpm version and Node 22: `pnpm install --frozen-lockfile` and `pnpm tauri build --no-bundle`. The observed SHA-256 values below identify the **tested artifacts**, not the expected output of a new build.

```bash
set -euo pipefail
umask 077
test "$(git rev-parse HEAD)" = 6b3f184cd39f233f4bc4647d817873f7accf9ea6
: "${SINK:?Set SINK to the verified local Bluetooth output}"
C5=$(realpath ../.c5-env/gst/filtered)
mkdir -p src-tauri/target
RUN=$(mktemp -d "$PWD/src-tauri/target/audio-validation.XXXXXX")
mkdir "$RUN"/{data,config,cache,state,tracer}
cc -O2 -fPIC -shared -o "$RUN/tracer/libgstutsuwaa2dp.so" \
  tools/linux-a2dp/gstutsuwaa2dp.c \
  $(pkg-config --cflags --libs gstreamer-1.0 gstreamer-audio-1.0)
PLUGINS="$RUN/tracer:$C5"
for factory in autoaudiosink deinterleave pulsesink; do
  env -u GST_TRACERS GST_PLUGIN_PATH_1_0="$PLUGINS" \
    GST_REGISTRY_1_0="$RUN/gst-registry.bin" \
    gst-inspect-1.0 "$factory" >"$RUN/$factory.inspect" 2>&1
  grep -Fq "$C5/" "$RUN/$factory.inspect"
done
printf 'Private run data and log: %s\n' "$RUN"
env -u GST_DEBUG_FILE \
  XDG_DATA_HOME="$RUN/data" XDG_CONFIG_HOME="$RUN/config" \
  XDG_CACHE_HOME="$RUN/cache" XDG_STATE_HOME="$RUN/state" \
  PULSE_SINK="$SINK" GST_PLUGIN_PATH_1_0="$PLUGINS" \
  GST_REGISTRY_1_0="$RUN/gst-registry.bin" \
  GST_TRACERS=utsuwaa2dp UTSUWA_GST_A2DP_COMPAT=1 \
  GST_DEBUG=utsuwa-a2dp-compat:4 GST_DEBUG_NO_COLOR=1 \
  ./src-tauri/target/release/utsuwa >"$RUN/app.log" 2>&1
```

Configure the local services in this fresh profile. Do not copy the regular user profile or publish raw logs, profile data, or sink identifiers.

| Service | Endpoint | Selection |
| --- | --- | --- |
| Ollama | `http://127.0.0.1:11434` | `llama3.2:3b`, directly (no logging proxy) |
| Local STT | `http://127.0.0.1:8000/v1` | `Systran/faster-whisper-small` |
| Local TTS | `http://127.0.0.1:8880/v1` | `kokoro`, Spanish `ef_dora`, alternate English `af_bella` |

Check `/api/tags` on Ollama and `/health` on both voice services. Repeat the same phrase in the main window and overlay, first over Bluetooth and then over USB. Switching outputs in the same process does not reclassify the tracer's opt-in. For a separate USB negative control, quit first and rerun only the final `env` launch command with the same `RUN` and the verified USB sink as `SINK`; the tracer should report inactive. Quit from the UI and check the exit status, process list, and `coredumpctl` over the run interval.

### SHA-256 of the tested artifacts

| Artifact | SHA-256 |
| --- | --- |
| `utsuwa` release binary | `11504ef996f8fafd6e523a88c396aae09b429bc3569ee2c2ce3ef0f8d665925c` |
| `libgstutsuwaa2dp.so` | `536e2e989c8848e1653701d5a2bdf805c9f462cb2a7257b46cda81391558758a` |
| `libgstautodetect.so` | `04e22f29006c9b338e0c13223f5ccfc6d751753ea4a78b1b0a69e7f59a430ce6` |
| `libgstinterleave.so` | `e0ffd129de2f7e2322ce25cc81cd267acf2b34020e079da5363b564927fbf19a` |
| `libgstpulseaudio.so` | `db3345f7416989a206960c662102a73f4cc979d24f4df3b761efed804ec59a7c` |
