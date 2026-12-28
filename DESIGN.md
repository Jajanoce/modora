# Modora · Definitiva · C · Señal

Modora is a companion, not a control panel. Keep her close, keep the conversation readable, and use orange to mark what is live. The approved V3 design takes precedence over the kit’s base palette where they differ.

## Día / Noche

| Role | Token | Día | Noche |
| --- | --- | --- | --- |
| Canvas / stage | `--l0` | `#F3F2EE` | `#1A1A18` |
| Rail / chat panel | `--l1` | `#EDEBE5` | `#1F1F1D` |
| Card / icon button | `--l2` | `#FFFFFF` | `#2A2A27` |
| Input / select / segment | `--l3` | `#F3F2EE` | `#353530` |
| Control hover | `--l4` | `#E4E1D8` | `#45443F` |
| Primary text | `--ink` | `#161615` | `#ECEAE4` |
| Secondary text | `--ink-2` | `#55524B` | `#A8A59B` |
| Tertiary ink | `--ink-3` | `#7F7B72` | `#7C796F` |
| Card edge | `--edge` | `#161615` | `#3C3B36` |
| Internal edge | `--in-edge` | `#161615` | `rgba(236,234,228,.16)` |
| Hairline | `--hairline` | `rgba(22,22,21,.16)` | `rgba(236,234,228,.09)` |
| Relief plate | `--plate` | `#B8B3A4` | `#3A3933` |
| Relief seam | `--seam` | `#161615` | `#0A0A09` |
| Signal fill | `--color-signal` | `#FF5A1F` | `#FF5A1F` |
| Signal text | `--color-signal-text` | `#C03A07` | `#FF7A47` |
| Text on signal | `--color-on-signal` | `#161615` | `#111110` |
| Success | `--ok` | `#0A8F5B` | `#34D399` |
| Success text | `--ok-text` | `#06684A` | `#34D399` |
| Danger | `--danger` | `#D93829` | `#D93829` |
| Danger edge | `--danger-edge` | `#161615` | `#8E2018` |
| Text on danger | `--on-danger` | `#FFFFFF` | `#FFFFFF` |
| Focus | `--color-focus` | `#161615` | `#FF6E38` |

Use signal as a fill with dark text, and use the dedicated signal text token on neutral surfaces. Anthony approved two deviations from the V3 brief on 2026-12-21 for AA contrast: text on danger is white (`#FFFFFF`), replacing `#FFF6F2` on the unchanged `#D93829` fill (4.62:1); signal text is `#C03A07` in Día (was `#C83D08`, now 4.58:1 on L1) and `#FF7A47` in Noche (was `#FF6E38`, now 4.77:1 on L3). The signal fill remains `#FF5A1F`. Use at most one strong orange focal point per area. An indicator that conveys state needs a word and a mark (● active / ○ inactive), not color alone. Orange against light paper needs an ink outline or a separate readable indicator when it conveys information. Text must meet at least 4.5:1 contrast and meaningful graphics at least 3:1. Error, success, chart categories and authored media are separate from the brand palette. Derive decorative translucent ink from `--color-text`; use ordinary CSS fills and borders, not the canvas viewer’s gradient workaround.

`app-theme.css` defines the palette on `html:has(.app, .overlay-app)` and switches it through the existing `html.dark` selector. It includes portaled menus in both windows. Keep Light, Dark and System selection, persistence, live system changes and cross-window synchronization intact. Overlay remains transparent.

Components consume semantic tokens, not per-component hex. Existing `--t3-*`, `--bg-*`, `--text-*` and `--accent*` names remain compatibility aliases. In particular, `--accent` is a fill, `--accent-text` is foreground on neutral surfaces and `--accent-contrast` is foreground on signal.

## Shape and type

- Use square UI corners. Cards have a 5 px plate and 6 px seam plus an inset highlight; reserve 5 px on the right and bottom. Buttons use a 3 px plate and 4 px seam, and move 3 px down/right with no shadow on press. Selected segments use a 2 px plate and 3 px seam. Circles are decorative SVG artwork.
- Use a visible 3 px solid keyboard focus ring in `--color-focus`, offset by 3 px. Composite inputs keep a single focus treatment on their container. Preserve native keyboard interactions, touch targets and reduced motion.
- Use Rubik 400–700 for reading, conversation, buttons and settings. Screen titles use Rubik 34/700. Use JetBrains Mono 600–800 for display headings, short labels, values, IDs and timestamps, never for paragraphs. Use local OFL fonts, not a CDN. Existing font stacks stay in place until the separate font delivery.
- Spacing scale: 4, 8, 12, 16, 24, 32, 48, 64 px. Screen layouts migrate separately from these shared tokens.

## Screens and assets

Companion pairs the live VRM scene and ink-framed stage with a dedicated chat panel. Use a paper bubble for Modora and signal with dark text for the user. Keep real chat, microphone and mood behavior, including draft, IME and focus handling. Settings → Mods uses numbered cards, a segmented arc and a cut-corner state stamp where existing data and controls support them. Keep real values, controls, ordering, validations and confirmation flows. Use existing translated labels or the existing translation API for new copy.

Use the kit’s unmodified Día seal on light backgrounds and Noche on dark. Keep clear space of one eighth of the seal height; use a favicon below 64 px. Horizontal lockups need 32 px height (48 px with katakana), and stacked lockups 96 px width. The wordmark is an SVG, not typed text. Never recolor, distort, round or shadow the seal.

Changes to this identity are strictly presentational. Do not introduce state, handlers, navigation, timers, data, IPC or backend behavior to match a mockup. Verify both themes, including open menus, keyboard focus and the transparent overlay.
