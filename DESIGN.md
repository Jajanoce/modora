# Modora · Definitiva · C · Señal

Modora is a companion, not a control panel. Keep her close, keep the conversation readable, and use orange to mark what is live. The approved Definitiva design takes precedence over the kit’s base palette where they differ.

## Día / Noche

| Role | Token | Día | Noche |
| --- | --- | --- | --- |
| Window canvas | `--color-bg` | `#F4F2ED` | `#131312` |
| Paper / card | `--color-surface`, `--z-paper` | `#FAF9F6` | `#1D1D1B` |
| Screen | `--color-screen` | `#FAF9F6` | `#232321` |
| Companion stage | `--z-stage` | `#FAF9F6` | `#1D1D1B` |
| Highlight / field | `--z-hi` | `#F4F2ED` | `#232321` |
| Side rail / avatar plate | `--z-side`, `--z-plate` | `#EAE7E0` | `#1D1D1B` |
| Flap / subtle line | `--z-flap`, `--color-line` | `#DAD8D1` | `#2C2C29` |
| Body text | `--color-text` | `#161615` | `#ECEAE4` |
| Secondary text | `--color-text-muted` | `#55534E` | `#9A9891` |
| Structural ink / hard shadow | `--z-ink` / `--z-shadow` | `#161615` / `#161615` | `#CFCBC2` / `#050505` |
| Signal fill / text on signal | `--color-signal` / `--color-on-signal` | `#FF5A1F` / `#161615` | `#FF5A1F` / `#131312` |
| Signal as text | `--color-signal-text` | `#A82D04` | `#FF6E38` |
| Signal key edge | `--color-key-signal-edge` | `#A82D04` | `#A82D04` |
| Ink action / text on action | `--color-action` / `--color-on-action` | `#161615` / `#FAF9F6` | `#ECEAE4` / `#131312` |
| Focus | `--color-focus` | `#161615` | `#FF6E38` |

Use signal as a fill, never as Día text or under white text. Use at most one strong orange focal point per area. An indicator that conveys state needs a word and a mark (● active / ○ inactive), not color alone. Orange against light paper needs an ink outline or a separate readable indicator when it conveys information. Text must meet at least 4.5:1 contrast and meaningful graphics at least 3:1. Error, success, chart categories and authored media are separate from the brand palette. Derive decorative translucent ink from `--color-text`; use ordinary CSS fills and borders, not the canvas viewer’s gradient workaround.

`app-theme.css` defines the palette on `html:has(.app, .overlay-app)` and switches it through the existing `html.dark` selector. It includes portaled menus in both windows. Keep Light, Dark and System selection, persistence, live system changes and cross-window synchronization intact. Overlay remains transparent.

Components consume semantic tokens, not per-component hex. Existing `--t3-*`, `--bg-*`, `--text-*` and `--accent*` names remain compatibility aliases. In particular, `--accent` is a fill, `--accent-text` is foreground on neutral surfaces and `--accent-contrast` is foreground on signal.

## Shape and type

- Use square corners, a 2 px ink stroke and hard shadows, not soft glows. Typical raised surfaces use a 3 px offset; chips use 2 px and a window 6 px. Cut corners diagonally where called for. Save circles for artwork, rings and state dots.
- New buttons use paper, signal or ink tones. Pressing a raised button moves it 2 px down and right and reduces the shadow to 1 px in 80 ms. The kit’s rounded raised key style applies only to the three numbered brand keys if used.
- Use a visible 3 px solid keyboard focus ring in `--color-focus`, offset by 3 px. Composite inputs keep a single focus treatment on their container. Preserve native keyboard interactions, touch targets and reduced motion.
- Use Rubik 400–700 for reading, conversation, buttons and settings. Screen titles use Rubik 34/700. Use JetBrains Mono 600–800 for display headings, short labels, values, IDs and timestamps, never for paragraphs. Use local OFL fonts, not a CDN. Existing font stacks stay in place until the separate font delivery.
- Spacing scale: 4, 8, 12, 16, 24, 32, 48, 64 px. Definitiva recipe tokens are additive: existing menu geometry, component recipes and layouts migrate separately from the palette foundation.

## Screens and assets

Companion pairs the live VRM scene and ink-framed stage with a dedicated chat panel. Use a paper bubble for Modora and signal with dark text for the user. Keep real chat, microphone and mood behavior, including draft, IME and focus handling. Settings → Mods uses numbered cards, a segmented arc and a cut-corner state stamp where existing data and controls support them. Keep real values, controls, ordering, validations and confirmation flows. Use existing translated labels or the existing translation API for new copy.

Use the kit’s unmodified Día seal on light backgrounds and Noche on dark. Keep clear space of one eighth of the seal height; use a favicon below 64 px. Horizontal lockups need 32 px height (48 px with katakana), and stacked lockups 96 px width. The wordmark is an SVG, not typed text. Never recolor, distort, round or shadow the seal.

Changes to this identity are strictly presentational. Do not introduce state, handlers, navigation, timers, data, IPC or backend behavior to match a mockup. Verify both themes, including open menus, keyboard focus and the transparent overlay.
