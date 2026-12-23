// Theme registry. Each theme is a `data-theme="<id>"` attribute value on
// <html>, plus a `data-theme-mode` ('dark'|'light') for the few CSS rules
// that must branch on mode rather than on a specific theme (lamp glow,
// window day/night, neon sign, diff2html palette).
//
// All CSS variables are defined per theme. Nord, Dracula and Solarized
// supply the same shape as Dark; office-scene props are picked to fit each
// palette rather than hand-tuned pixel-by-pixel.
//
// Every colour drawn as text (--text-*, --<hue>-text, --hljs-*) measures at
// least 4.5:1 against the lightest (dark themes) or darkest (light themes)
// panel, input, code or tint background it can sit on. --text-faint, -ghost
// and -hint share that floor; the lower tiers keep their order but no longer
// fade below it.

import type { MessageKey } from "../shared/i18n/translate.ts";
import type { ThemeId } from "../shared/theme-ids.ts";

export type ThemeMode = "dark" | "light";

// The Dark theme acts as the canonical variable schema: every other theme
// must define the same keys. (Enforced by the `ThemeVars` type below.)
const DARK_VARS = {
  "--bg-base": "#0a0e16",
  "--bg-surface": "rgba(15,20,32,0.95)",
  "--bg-surface-solid": "#0f1420",
  "--bg-overlay": "rgba(14,20,35,0.96)",
  "--bg-overlay-solid": "#0e1423",
  "--bg-input": "rgba(0,0,0,0.3)",
  "--bg-hover": "rgba(255,255,255,0.04)",
  "--bg-subtle": "rgba(255,255,255,0.02)",
  "--bg-code": "rgba(255,255,255,0.06)",
  "--bg-code-block": "rgba(0,0,0,0.3)",
  "--bg-hud": "rgba(10,14,22,0.7)",
  // --bg-hud over --bg-base, opaque: the phone top bar (PhoneTopBar.tsx).
  "--bg-hud-solid": "#0a0e16",
  "--bg-tag": "rgba(10,14,25,0.88)",
  "--bg-tooltip": "rgba(10,14,25,0.94)",

  "--text-primary": "#e0e8f5",
  "--text-secondary": "#c0c8d8",
  "--text-dim": "#a3afc7",
  "--text-muted": "#8e9fb8",
  "--text-faint": "#7c8db0",
  "--text-ghost": "#768bb4",
  "--text-hint": "#7489b2",

  "--border": "rgba(255,255,255,0.06)",
  "--border-subtle": "rgba(255,255,255,0.03)",
  "--border-medium": "rgba(255,255,255,0.07)",
  "--border-light": "rgba(255,255,255,0.08)",
  "--border-strong": "rgba(255,255,255,0.05)",

  "--accent": "#7eb8ff",
  "--accent-bg": "rgba(126,184,255,0.08)",
  "--accent-hover": "rgba(126,184,255,0.06)",
  "--accent-glow": "rgba(126,184,255,0.15)",
  "--green": "#50B86C",
  "--green-bg": "rgba(80,184,108,0.04)",
  "--green-border": "rgba(80,184,108,0.15)",
  "--orange": "#F5A623",
  "--orange-bg": "rgba(245,166,35,0.15)",
  "--orange-border": "rgba(245,166,35,0.3)",
  "--red": "#E85D75",
  "--red-bg": "rgba(232,93,117,0.08)",
  "--purple": "#9B6DFF",
  // Each status hue at text strength: at least 4.5:1 as text on every panel
  // and tint, and as a fill under a --bg-base label. The plain hue stays for
  // dots, borders and unlabelled fills.
  "--accent-text": "#7eb8ff",
  "--green-text": "#50b86c",
  "--orange-text": "#f5a623",
  "--red-text": "#ea6980",
  "--purple-text": "#a47bff",
  // The ask card's tags (Rewrite, Postpone, Dismiss): a hue each, which
  // the suggestions and the chip of that tag take too. Never red (it reads
  // as an error) and apart from --accent, which the agent's options take.
  // Text strength as the status hues above.
  "--ask-rewrite": "#3fbfad",
  "--ask-rewrite-text": "#45c7b5",
  "--ask-postpone": "#e0b03a",
  "--ask-postpone-text": "#e8b84a",
  "--ask-dismiss": "#9b6dff",
  "--ask-dismiss-text": "#a47bff",

  "--user-msg-bg": "rgba(126,184,255,0.08)",
  "--tool-result-bg": "rgba(0,0,0,0.15)",
  "--tool-call-bg": "rgba(80,184,108,0.04)",
  // Isomux API tool-call cards (see LogEntryCard). Dedicated so light themes
  // can tint them distinctly from ordinary (green) tool calls - on white the
  // plain --accent-bg tint is too faint to tell apart. Dark themes keep the
  // accent tint + neutral border (matches --accent-bg / --border here).
  "--isomux-card-bg": "rgba(126,184,255,0.08)",
  "--isomux-card-border": "rgba(255,255,255,0.06)",
  "--tool-open-bg": "rgba(0,0,0,0.2)",
  "--thinking-bg": "rgba(255,255,255,0.015)",
  "--thinking-border": "rgba(255,255,255,0.05)",
  "--shadow": "rgba(0,0,0,0.4)",
  "--shadow-heavy": "rgba(0,0,0,0.5)",
  "--vignette": "rgba(0,0,0,0.4)",
  "--monitor-text": "rgba(160,200,255,0.5)",
  "--desk-shadow": "rgba(0,0,0,0.2)",

  "--floor-light": "#181e2e",
  "--floor-dark": "#151b28",
  // Thickness faces (wall caps, wall end cuts, floor slab sides). One rule:
  // each face takes the base colour of the material directly above it, then
  // one of three orientation shades - caps face up, the left end cut and the
  // left slab sides face lower-left, their right counterparts face lower-right.
  // Up is the brightest, lower-right the darkest. Dark themes take the whole
  // ladder toward white, because a face mixed toward black sinks into the
  // page; light themes lift only the caps and take the two lower orientations
  // toward black. The slab sides come in a light and a dark pair, so the floor
  // checkerboard continues over the thickness.
  "--floor-edge-light-left":
    "color-mix(in srgb, var(--floor-light) 86%, white)",
  "--floor-edge-dark-left": "color-mix(in srgb, var(--floor-dark) 90%, white)",
  "--floor-edge-light-right":
    "color-mix(in srgb, var(--floor-light) 90%, white)",
  "--floor-edge-dark-right": "color-mix(in srgb, var(--floor-dark) 94%, white)",
  "--floor-stroke": "rgba(255,255,255,0.018)",
  "--wall-left": "#111825",
  "--wall-right": "#0f1520",
  "--wall-top-left": "color-mix(in srgb, var(--wall-left) 84%, white)",
  "--wall-top-right": "color-mix(in srgb, var(--wall-right) 84%, white)",
  "--wall-end-left": "color-mix(in srgb, var(--wall-left) 90%, white)",
  "--wall-end-right": "color-mix(in srgb, var(--wall-right) 94%, white)",
  "--wall-stroke": "rgba(255,255,255,0.025)",
  "--whiteboard-outer": "#1a2236",
  "--whiteboard-inner": "#1e2840",
  "--wall-decor": "#1a2236",
  "--wall-decor-inner": "#151d2c",
  "--wall-decor-stroke": "rgba(255,255,255,0.06)",
  "--clock-hand": "rgba(255,255,255,0.4)",
  "--room-prop-body": "#2a3548",
  "--room-prop-accent": "#3a5070",
  "--room-prop-base": "#222d3a",

  "--ambient-1": "rgba(126,184,255,0.025)",
  "--ambient-2": "rgba(80,184,108,0.015)",
  "--ambient-3": "rgba(245,166,35,0.01)",

  "--btn-surface": "rgba(255,255,255,0.03)",
  "--expand-btn": "rgba(255,255,255,0.04)",

  "--hljs-keyword": "#c678dd",
  "--hljs-string": "#98c379",
  "--hljs-comment": "#838b99",
  "--hljs-number": "#d19a66",
  "--hljs-function": "#61afef",
  "--hljs-type": "#e5c07b",
  "--hljs-variable": "#e06c75",
  "--hljs-regexp": "#56b6c2",
  "--hljs-symbol": "#56b6c2",
  "--hljs-meta": "#abb2bf",
  "--hljs-deletion": "#e06c75",
} as const;

export type ThemeVars = Record<keyof typeof DARK_VARS, string>;

const LIGHT_VARS: ThemeVars = {
  "--bg-base": "#f0f2f6",
  "--bg-surface": "rgba(255,255,255,0.92)",
  "--bg-surface-solid": "#ffffff",
  "--bg-overlay": "rgba(255,255,255,0.96)",
  "--bg-overlay-solid": "#ffffff",
  "--bg-input": "rgba(0,0,0,0.04)",
  "--bg-hover": "rgba(0,0,0,0.04)",
  "--bg-subtle": "rgba(0,0,0,0.02)",
  "--bg-code": "rgba(0,0,0,0.05)",
  "--bg-code-block": "rgba(0,0,0,0.04)",
  "--bg-hud": "rgba(255,255,255,0.85)",
  "--bg-hud-solid": "#fdfdfe",
  "--bg-tag": "rgba(255,255,255,0.92)",
  "--bg-tooltip": "rgba(255,255,255,0.96)",

  "--text-primary": "#1a2030",
  "--text-secondary": "#2c394a",
  "--text-dim": "#3f4a5a",
  "--text-muted": "#4b5763",
  "--text-faint": "#586377",
  "--text-ghost": "#596577",
  "--text-hint": "#5a677b",

  "--border": "rgba(0,0,0,0.08)",
  "--border-subtle": "rgba(0,0,0,0.04)",
  "--border-medium": "rgba(0,0,0,0.10)",
  "--border-light": "rgba(0,0,0,0.10)",
  "--border-strong": "rgba(0,0,0,0.08)",

  "--accent": "#3b82f6",
  "--accent-bg": "rgba(59,130,246,0.08)",
  "--accent-hover": "rgba(59,130,246,0.06)",
  "--accent-glow": "rgba(59,130,246,0.12)",
  "--green": "#16a34a",
  "--green-bg": "rgba(22,163,74,0.06)",
  "--green-border": "rgba(22,163,74,0.2)",
  "--orange": "#d97706",
  "--orange-bg": "rgba(217,119,6,0.1)",
  "--orange-border": "rgba(217,119,6,0.25)",
  "--red": "#dc2626",
  "--red-bg": "rgba(220,38,38,0.06)",
  "--purple": "#7c3aed",
  "--accent-text": "#0a5bdf",
  "--green-text": "#107435",
  "--orange-text": "#985304",
  "--red-text": "#c42020",
  "--purple-text": "#7a36ed",
  "--ask-rewrite": "#0d9488",
  "--ask-rewrite-text": "#0b6e65",
  "--ask-postpone": "#ca8a04",
  "--ask-postpone-text": "#855700",
  "--ask-dismiss": "#7c3aed",
  "--ask-dismiss-text": "#6d28d9",

  "--user-msg-bg": "rgba(59,130,246,0.07)",
  "--tool-result-bg": "rgba(0,0,0,0.03)",
  "--tool-call-bg": "rgba(22,163,74,0.05)",
  // Stronger than --accent-bg (0.08) + an accent-colored border so isomux
  // cards read as clearly blue against the green tool calls in light mode.
  "--isomux-card-bg": "rgba(59,130,246,0.12)",
  "--isomux-card-border": "rgba(59,130,246,0.28)",
  "--tool-open-bg": "rgba(0,0,0,0.04)",
  "--thinking-bg": "rgba(0,0,0,0.02)",
  "--thinking-border": "rgba(0,0,0,0.06)",
  "--shadow": "rgba(0,0,0,0.08)",
  "--shadow-heavy": "rgba(0,0,0,0.12)",
  "--vignette": "rgba(0,0,0,0.06)",
  "--monitor-text": "rgba(30,60,120,0.4)",
  "--desk-shadow": "rgba(0,0,0,0.08)",

  "--floor-light": "#d8dce8",
  "--floor-dark": "#cdd2de",
  "--floor-edge-light-left":
    "color-mix(in srgb, var(--floor-light) 92%, black)",
  "--floor-edge-dark-left": "color-mix(in srgb, var(--floor-dark) 92%, black)",
  "--floor-edge-light-right":
    "color-mix(in srgb, var(--floor-light) 84%, black)",
  "--floor-edge-dark-right": "color-mix(in srgb, var(--floor-dark) 84%, black)",
  "--floor-stroke": "rgba(0,0,0,0.04)",
  "--wall-left": "#c5cad8",
  "--wall-right": "#bcc2d0",
  "--wall-top-left": "color-mix(in srgb, var(--wall-left) 88%, white)",
  "--wall-top-right": "color-mix(in srgb, var(--wall-right) 88%, white)",
  "--wall-end-left": "color-mix(in srgb, var(--wall-left) 92%, black)",
  "--wall-end-right": "color-mix(in srgb, var(--wall-right) 84%, black)",
  "--wall-stroke": "rgba(0,0,0,0.06)",
  "--whiteboard-outer": "#e8ecf4",
  "--whiteboard-inner": "#f0f4fc",
  "--wall-decor": "#e0e4ee",
  "--wall-decor-inner": "#eaecf4",
  "--wall-decor-stroke": "rgba(0,0,0,0.08)",
  "--clock-hand": "rgba(0,0,0,0.5)",
  "--room-prop-body": "#c8d0e0",
  "--room-prop-accent": "#a0b0c8",
  "--room-prop-base": "#b8c0d0",

  "--ambient-1": "rgba(59,130,246,0.03)",
  "--ambient-2": "rgba(22,163,74,0.02)",
  "--ambient-3": "rgba(217,119,6,0.015)",

  "--btn-surface": "rgba(0,0,0,0.03)",
  "--expand-btn": "rgba(0,0,0,0.04)",

  "--hljs-keyword": "#a626a4",
  "--hljs-string": "#387037",
  "--hljs-comment": "#63646b",
  "--hljs-number": "#875c01",
  "--hljs-function": "#1056ed",
  "--hljs-type": "#875c01",
  "--hljs-variable": "#bf2a1c",
  "--hljs-regexp": "#016b99",
  "--hljs-symbol": "#016b99",
  "--hljs-meta": "#62646f",
  "--hljs-deletion": "#bf2a1c",
};

// Nord - Polar Night background, Frost accents.
// Palette ref: https://www.nordtheme.com/
const NORD_VARS: ThemeVars = {
  "--bg-base": "#2e3440",
  "--bg-surface": "rgba(59,66,82,0.95)",
  "--bg-surface-solid": "#3b4252",
  "--bg-overlay": "rgba(46,52,64,0.96)",
  "--bg-overlay-solid": "#2e3440",
  "--bg-input": "rgba(0,0,0,0.3)",
  "--bg-hover": "rgba(255,255,255,0.04)",
  "--bg-subtle": "rgba(255,255,255,0.02)",
  "--bg-code": "rgba(255,255,255,0.06)",
  "--bg-code-block": "rgba(0,0,0,0.3)",
  "--bg-hud": "rgba(46,52,64,0.7)",
  "--bg-hud-solid": "#2e3440",
  "--bg-tag": "rgba(46,52,64,0.88)",
  "--bg-tooltip": "rgba(46,52,64,0.94)",

  "--text-primary": "#eceff4",
  "--text-secondary": "#d9dfe9",
  "--text-dim": "#ccd4df",
  "--text-muted": "#c6ccd6",
  "--text-faint": "#bec3cc",
  "--text-ghost": "#bbc0ca",
  "--text-hint": "#b8bec7",

  "--border": "rgba(255,255,255,0.06)",
  "--border-subtle": "rgba(255,255,255,0.03)",
  "--border-medium": "rgba(255,255,255,0.07)",
  "--border-light": "rgba(255,255,255,0.08)",
  "--border-strong": "rgba(255,255,255,0.05)",

  "--accent": "#88c0d0",
  "--accent-bg": "rgba(136,192,208,0.08)",
  "--accent-hover": "rgba(136,192,208,0.06)",
  "--accent-glow": "rgba(136,192,208,0.15)",
  "--green": "#a3be8c",
  "--green-bg": "rgba(163,190,140,0.04)",
  "--green-border": "rgba(163,190,140,0.15)",
  "--orange": "#d08770",
  "--orange-bg": "rgba(208,135,112,0.15)",
  "--orange-border": "rgba(208,135,112,0.3)",
  "--red": "#bf616a",
  "--red-bg": "rgba(191,97,106,0.08)",
  "--purple": "#b48ead",
  "--accent-text": "#98c9d6",
  "--green-text": "#b2c89f",
  "--orange-text": "#e3b8aa",
  "--red-text": "#e2b7bb",
  "--purple-text": "#d2bbcd",
  "--ask-rewrite": "#a3be8c",
  "--ask-rewrite-text": "#bfd3ae",
  "--ask-postpone": "#ebcb8b",
  "--ask-postpone-text": "#ebcb8b",
  "--ask-dismiss": "#9a8fcf",
  "--ask-dismiss-text": "#c3bce6",

  "--user-msg-bg": "rgba(136,192,208,0.08)",
  "--tool-result-bg": "rgba(0,0,0,0.15)",
  "--tool-call-bg": "rgba(163,190,140,0.04)",
  "--isomux-card-bg": "rgba(136,192,208,0.08)",
  "--isomux-card-border": "rgba(255,255,255,0.06)",
  "--tool-open-bg": "rgba(0,0,0,0.2)",
  "--thinking-bg": "rgba(255,255,255,0.015)",
  "--thinking-border": "rgba(255,255,255,0.05)",
  "--shadow": "rgba(0,0,0,0.4)",
  "--shadow-heavy": "rgba(0,0,0,0.5)",
  "--vignette": "rgba(0,0,0,0.4)",
  "--monitor-text": "rgba(136,192,208,0.5)",
  "--desk-shadow": "rgba(0,0,0,0.2)",

  "--floor-light": "#393f4e",
  "--floor-dark": "#353a48",
  "--floor-edge-light-left":
    "color-mix(in srgb, var(--floor-light) 86%, white)",
  "--floor-edge-dark-left": "color-mix(in srgb, var(--floor-dark) 90%, white)",
  "--floor-edge-light-right":
    "color-mix(in srgb, var(--floor-light) 90%, white)",
  "--floor-edge-dark-right": "color-mix(in srgb, var(--floor-dark) 94%, white)",
  "--floor-stroke": "rgba(255,255,255,0.018)",
  "--wall-left": "#2a313e",
  "--wall-right": "#283040",
  "--wall-top-left": "color-mix(in srgb, var(--wall-left) 84%, white)",
  "--wall-top-right": "color-mix(in srgb, var(--wall-right) 84%, white)",
  "--wall-end-left": "color-mix(in srgb, var(--wall-left) 90%, white)",
  "--wall-end-right": "color-mix(in srgb, var(--wall-right) 94%, white)",
  "--wall-stroke": "rgba(255,255,255,0.025)",
  "--whiteboard-outer": "#3b4458",
  "--whiteboard-inner": "#424d65",
  "--wall-decor": "#3b4458",
  "--wall-decor-inner": "#353d50",
  "--wall-decor-stroke": "rgba(255,255,255,0.06)",
  "--clock-hand": "rgba(255,255,255,0.4)",
  "--room-prop-body": "#4c566a",
  "--room-prop-accent": "#5e81ac",
  "--room-prop-base": "#434c5e",

  "--ambient-1": "rgba(136,192,208,0.025)",
  "--ambient-2": "rgba(163,190,140,0.015)",
  "--ambient-3": "rgba(208,135,112,0.01)",

  "--btn-surface": "rgba(255,255,255,0.03)",
  "--expand-btn": "rgba(255,255,255,0.04)",

  "--hljs-keyword": "#adc2d7",
  "--hljs-string": "#afc79c",
  "--hljs-comment": "#b9c0cd",
  "--hljs-number": "#d0b9cc",
  "--hljs-function": "#96c8d6",
  "--hljs-type": "#ebcb8b",
  "--hljs-variable": "#e2b6a7",
  "--hljs-regexp": "#ebcb8b",
  "--hljs-symbol": "#ebcb8b",
  "--hljs-meta": "#d8dee9",
  "--hljs-deletion": "#e1b5b9",
};

// Dracula - purple/pink accents on a near-black background.
// Palette ref: https://draculatheme.com/contribute
const DRACULA_VARS: ThemeVars = {
  "--bg-base": "#282a36",
  "--bg-surface": "rgba(40,42,54,0.95)",
  "--bg-surface-solid": "#2c2e3a",
  "--bg-overlay": "rgba(40,42,54,0.96)",
  "--bg-overlay-solid": "#282a36",
  "--bg-input": "rgba(0,0,0,0.3)",
  "--bg-hover": "rgba(255,255,255,0.04)",
  "--bg-subtle": "rgba(255,255,255,0.02)",
  "--bg-code": "rgba(255,255,255,0.06)",
  "--bg-code-block": "rgba(0,0,0,0.3)",
  "--bg-hud": "rgba(30,32,42,0.7)",
  "--bg-hud-solid": "#21232e",
  "--bg-tag": "rgba(30,32,42,0.88)",
  "--bg-tooltip": "rgba(30,32,42,0.94)",

  "--text-primary": "#f8f8f2",
  "--text-secondary": "#dcdcd6",
  "--text-dim": "#c6c6c9",
  "--text-muted": "#b8b8c0",
  "--text-faint": "#9fa9c7",
  "--text-ghost": "#9da6c0",
  "--text-hint": "#9ba4bf",

  "--border": "rgba(255,255,255,0.06)",
  "--border-subtle": "rgba(255,255,255,0.03)",
  "--border-medium": "rgba(255,255,255,0.07)",
  "--border-light": "rgba(255,255,255,0.08)",
  "--border-strong": "rgba(255,255,255,0.05)",

  "--accent": "#bd93f9",
  "--accent-bg": "rgba(189,147,249,0.08)",
  "--accent-hover": "rgba(189,147,249,0.06)",
  "--accent-glow": "rgba(189,147,249,0.15)",
  "--green": "#50fa7b",
  "--green-bg": "rgba(80,250,123,0.04)",
  "--green-border": "rgba(80,250,123,0.15)",
  "--orange": "#ffb86c",
  "--orange-bg": "rgba(255,184,108,0.15)",
  "--orange-border": "rgba(255,184,108,0.3)",
  "--red": "#ff5555",
  "--red-bg": "rgba(255,85,85,0.08)",
  "--purple": "#ff79c6",
  "--accent-text": "#c6a3fa",
  "--green-text": "#50fa7b",
  "--orange-text": "#ffb86c",
  "--red-text": "#ff9696",
  "--purple-text": "#ff8ecf",
  "--ask-rewrite": "#8be9fd",
  "--ask-rewrite-text": "#8be9fd",
  "--ask-postpone": "#f1fa8c",
  "--ask-postpone-text": "#f1fa8c",
  "--ask-dismiss": "#50fa7b",
  "--ask-dismiss-text": "#50fa7b",

  "--user-msg-bg": "rgba(189,147,249,0.08)",
  "--tool-result-bg": "rgba(0,0,0,0.15)",
  "--tool-call-bg": "rgba(80,250,123,0.04)",
  "--isomux-card-bg": "rgba(189,147,249,0.08)",
  "--isomux-card-border": "rgba(255,255,255,0.06)",
  "--tool-open-bg": "rgba(0,0,0,0.2)",
  "--thinking-bg": "rgba(255,255,255,0.015)",
  "--thinking-border": "rgba(255,255,255,0.05)",
  "--shadow": "rgba(0,0,0,0.4)",
  "--shadow-heavy": "rgba(0,0,0,0.5)",
  "--vignette": "rgba(0,0,0,0.4)",
  "--monitor-text": "rgba(189,147,249,0.5)",
  "--desk-shadow": "rgba(0,0,0,0.2)",

  "--floor-light": "#353846",
  "--floor-dark": "#2f323e",
  "--floor-edge-light-left":
    "color-mix(in srgb, var(--floor-light) 86%, white)",
  "--floor-edge-dark-left": "color-mix(in srgb, var(--floor-dark) 90%, white)",
  "--floor-edge-light-right":
    "color-mix(in srgb, var(--floor-light) 90%, white)",
  "--floor-edge-dark-right": "color-mix(in srgb, var(--floor-dark) 94%, white)",
  "--floor-stroke": "rgba(255,255,255,0.018)",
  "--wall-left": "#232532",
  "--wall-right": "#1f2230",
  "--wall-top-left": "color-mix(in srgb, var(--wall-left) 84%, white)",
  "--wall-top-right": "color-mix(in srgb, var(--wall-right) 84%, white)",
  "--wall-end-left": "color-mix(in srgb, var(--wall-left) 90%, white)",
  "--wall-end-right": "color-mix(in srgb, var(--wall-right) 94%, white)",
  "--wall-stroke": "rgba(255,255,255,0.025)",
  "--whiteboard-outer": "#383b4c",
  "--whiteboard-inner": "#424659",
  "--wall-decor": "#383b4c",
  "--wall-decor-inner": "#2e3140",
  "--wall-decor-stroke": "rgba(255,255,255,0.06)",
  "--clock-hand": "rgba(255,255,255,0.4)",
  "--room-prop-body": "#44475a",
  "--room-prop-accent": "#6272a4",
  "--room-prop-base": "#383a4a",

  "--ambient-1": "rgba(189,147,249,0.025)",
  "--ambient-2": "rgba(80,250,123,0.015)",
  "--ambient-3": "rgba(255,184,108,0.01)",

  "--btn-surface": "rgba(255,255,255,0.03)",
  "--expand-btn": "rgba(255,255,255,0.04)",

  "--hljs-keyword": "#ff79c6",
  "--hljs-string": "#f1fa8c",
  "--hljs-comment": "#9ba6c5",
  "--hljs-number": "#bd93f9",
  "--hljs-function": "#50fa7b",
  "--hljs-type": "#8be9fd",
  "--hljs-variable": "#ffb86c",
  "--hljs-regexp": "#ff8080",
  "--hljs-symbol": "#8be9fd",
  "--hljs-meta": "#f8f8f2",
  "--hljs-deletion": "#ff8080",
};

// Solarized Dark - Ethan Schoonover's palette.
// Palette ref: https://ethanschoonover.com/solarized/
const SOLARIZED_DARK_VARS: ThemeVars = {
  "--bg-base": "#002b36",
  "--bg-surface": "rgba(0,43,54,0.95)",
  "--bg-surface-solid": "#073642",
  "--bg-overlay": "rgba(0,43,54,0.96)",
  "--bg-overlay-solid": "#002b36",
  "--bg-input": "rgba(0,0,0,0.3)",
  "--bg-hover": "rgba(255,255,255,0.04)",
  "--bg-subtle": "rgba(255,255,255,0.02)",
  "--bg-code": "rgba(255,255,255,0.06)",
  "--bg-code-block": "rgba(0,0,0,0.3)",
  "--bg-hud": "rgba(0,43,54,0.7)",
  "--bg-hud-solid": "#002b36",
  "--bg-tag": "rgba(0,43,54,0.88)",
  "--bg-tooltip": "rgba(0,43,54,0.94)",

  "--text-primary": "#fdf6e3",
  "--text-secondary": "#eee8d5",
  "--text-dim": "#c8d0d0",
  "--text-muted": "#b4bfc0",
  "--text-faint": "#9daeb3",
  "--text-ghost": "#98acb2",
  "--text-hint": "#93abb1",

  "--border": "rgba(255,255,255,0.06)",
  "--border-subtle": "rgba(255,255,255,0.03)",
  "--border-medium": "rgba(255,255,255,0.07)",
  "--border-light": "rgba(255,255,255,0.08)",
  "--border-strong": "rgba(255,255,255,0.05)",

  "--accent": "#268bd2",
  "--accent-bg": "rgba(38,139,210,0.08)",
  "--accent-hover": "rgba(38,139,210,0.06)",
  "--accent-glow": "rgba(38,139,210,0.15)",
  "--green": "#859900",
  "--green-bg": "rgba(133,153,0,0.04)",
  "--green-border": "rgba(133,153,0,0.15)",
  "--orange": "#cb4b16",
  "--orange-bg": "rgba(203,75,22,0.15)",
  "--orange-border": "rgba(203,75,22,0.3)",
  "--red": "#dc322f",
  "--red-bg": "rgba(220,50,47,0.08)",
  "--purple": "#6c71c4",
  "--accent-text": "#66b0e3",
  "--green-text": "#9cb300",
  "--orange-text": "#ef9068",
  "--red-text": "#ec8f8d",
  "--purple-text": "#a1a5d9",
  "--ask-rewrite": "#2aa198",
  "--ask-rewrite-text": "#3dbdb2",
  "--ask-postpone": "#b58900",
  "--ask-postpone-text": "#d4a520",
  "--ask-dismiss": "#6c71c4",
  "--ask-dismiss-text": "#a1a5d9",

  "--user-msg-bg": "rgba(38,139,210,0.08)",
  "--tool-result-bg": "rgba(0,0,0,0.15)",
  "--tool-call-bg": "rgba(133,153,0,0.04)",
  "--isomux-card-bg": "rgba(38,139,210,0.08)",
  "--isomux-card-border": "rgba(255,255,255,0.06)",
  "--tool-open-bg": "rgba(0,0,0,0.2)",
  "--thinking-bg": "rgba(255,255,255,0.015)",
  "--thinking-border": "rgba(255,255,255,0.05)",
  "--shadow": "rgba(0,0,0,0.4)",
  "--shadow-heavy": "rgba(0,0,0,0.5)",
  "--vignette": "rgba(0,0,0,0.4)",
  "--monitor-text": "rgba(38,139,210,0.5)",
  "--desk-shadow": "rgba(0,0,0,0.2)",

  "--floor-light": "#0c4250",
  "--floor-dark": "#073642",
  "--floor-edge-light-left":
    "color-mix(in srgb, var(--floor-light) 86%, white)",
  "--floor-edge-dark-left": "color-mix(in srgb, var(--floor-dark) 90%, white)",
  "--floor-edge-light-right":
    "color-mix(in srgb, var(--floor-light) 90%, white)",
  "--floor-edge-dark-right": "color-mix(in srgb, var(--floor-dark) 94%, white)",
  "--floor-stroke": "rgba(255,255,255,0.018)",
  "--wall-left": "#052a32",
  "--wall-right": "#03252c",
  "--wall-top-left": "color-mix(in srgb, var(--wall-left) 84%, white)",
  "--wall-top-right": "color-mix(in srgb, var(--wall-right) 84%, white)",
  "--wall-end-left": "color-mix(in srgb, var(--wall-left) 90%, white)",
  "--wall-end-right": "color-mix(in srgb, var(--wall-right) 94%, white)",
  "--wall-stroke": "rgba(255,255,255,0.025)",
  "--whiteboard-outer": "#0c4250",
  "--whiteboard-inner": "#0e4a58",
  "--wall-decor": "#0c4250",
  "--wall-decor-inner": "#073744",
  "--wall-decor-stroke": "rgba(255,255,255,0.06)",
  "--clock-hand": "rgba(255,255,255,0.4)",
  "--room-prop-body": "#586e75",
  "--room-prop-accent": "#6c71c4",
  "--room-prop-base": "#4a6066",

  "--ambient-1": "rgba(38,139,210,0.025)",
  "--ambient-2": "rgba(133,153,0,0.015)",
  "--ambient-3": "rgba(203,75,22,0.01)",

  "--btn-surface": "rgba(255,255,255,0.03)",
  "--expand-btn": "rgba(255,255,255,0.04)",

  "--hljs-keyword": "#9cb300",
  "--hljs-string": "#31bbb0",
  "--hljs-comment": "#98acb2",
  "--hljs-number": "#e68db8",
  "--hljs-function": "#66b0e3",
  "--hljs-type": "#d4a100",
  "--hljs-variable": "#ef9068",
  "--hljs-regexp": "#31bbb0",
  "--hljs-symbol": "#e68db8",
  "--hljs-meta": "#9eabab",
  "--hljs-deletion": "#ec8f8d",
};

// Solarized Light - same accent palette as Solarized Dark, light base.
const SOLARIZED_LIGHT_VARS: ThemeVars = {
  "--bg-base": "#fdf6e3",
  "--bg-surface": "rgba(238,232,213,0.92)",
  "--bg-surface-solid": "#eee8d5",
  "--bg-overlay": "rgba(253,246,227,0.96)",
  "--bg-overlay-solid": "#fdf6e3",
  "--bg-input": "rgba(0,0,0,0.04)",
  "--bg-hover": "rgba(0,0,0,0.04)",
  "--bg-subtle": "rgba(0,0,0,0.02)",
  "--bg-code": "rgba(0,0,0,0.05)",
  "--bg-code-block": "rgba(0,0,0,0.04)",
  "--bg-hud": "rgba(253,246,227,0.85)",
  "--bg-hud-solid": "#fdf6e3",
  "--bg-tag": "rgba(253,246,227,0.92)",
  "--bg-tooltip": "rgba(253,246,227,0.96)",

  "--text-primary": "#073642",
  "--text-secondary": "#364348",
  "--text-dim": "#404e54",
  "--text-muted": "#4a5658",
  "--text-faint": "#535f5f",
  "--text-ghost": "#556161",
  "--text-hint": "#556363",

  "--border": "rgba(0,0,0,0.08)",
  "--border-subtle": "rgba(0,0,0,0.04)",
  "--border-medium": "rgba(0,0,0,0.10)",
  "--border-light": "rgba(0,0,0,0.10)",
  "--border-strong": "rgba(0,0,0,0.08)",

  "--accent": "#268bd2",
  "--accent-bg": "rgba(38,139,210,0.08)",
  "--accent-hover": "rgba(38,139,210,0.06)",
  "--accent-glow": "rgba(38,139,210,0.12)",
  "--green": "#859900",
  "--green-bg": "rgba(133,153,0,0.06)",
  "--green-border": "rgba(133,153,0,0.2)",
  "--orange": "#cb4b16",
  "--orange-bg": "rgba(203,75,22,0.1)",
  "--orange-border": "rgba(203,75,22,0.25)",
  "--red": "#dc322f",
  "--red-bg": "rgba(220,50,47,0.06)",
  "--purple": "#6c71c4",
  "--accent-text": "#1b6396",
  "--green-text": "#586500",
  "--orange-text": "#a53d12",
  "--red-text": "#b8221f",
  "--purple-text": "#4e54b8",
  "--ask-rewrite": "#2aa198",
  "--ask-rewrite-text": "#145e58",
  "--ask-postpone": "#b58900",
  "--ask-postpone-text": "#755800",
  "--ask-dismiss": "#6c71c4",
  "--ask-dismiss-text": "#454bab",

  "--user-msg-bg": "rgba(38,139,210,0.07)",
  "--tool-result-bg": "rgba(0,0,0,0.03)",
  "--tool-call-bg": "rgba(133,153,0,0.05)",
  // Light theme: stronger accent tint + accent border (see LIGHT_VARS).
  "--isomux-card-bg": "rgba(38,139,210,0.12)",
  "--isomux-card-border": "rgba(38,139,210,0.28)",
  "--tool-open-bg": "rgba(0,0,0,0.04)",
  "--thinking-bg": "rgba(0,0,0,0.02)",
  "--thinking-border": "rgba(0,0,0,0.06)",
  "--shadow": "rgba(0,0,0,0.08)",
  "--shadow-heavy": "rgba(0,0,0,0.12)",
  "--vignette": "rgba(0,0,0,0.06)",
  "--monitor-text": "rgba(38,139,210,0.4)",
  "--desk-shadow": "rgba(0,0,0,0.08)",

  "--floor-light": "#ebe4d0",
  "--floor-dark": "#e0d9c5",
  "--floor-edge-light-left":
    "color-mix(in srgb, var(--floor-light) 92%, black)",
  "--floor-edge-dark-left": "color-mix(in srgb, var(--floor-dark) 92%, black)",
  "--floor-edge-light-right":
    "color-mix(in srgb, var(--floor-light) 84%, black)",
  "--floor-edge-dark-right": "color-mix(in srgb, var(--floor-dark) 84%, black)",
  "--floor-stroke": "rgba(0,0,0,0.04)",
  "--wall-left": "#d4ccb8",
  "--wall-right": "#cac2ae",
  "--wall-top-left": "color-mix(in srgb, var(--wall-left) 88%, white)",
  "--wall-top-right": "color-mix(in srgb, var(--wall-right) 88%, white)",
  "--wall-end-left": "color-mix(in srgb, var(--wall-left) 92%, black)",
  "--wall-end-right": "color-mix(in srgb, var(--wall-right) 84%, black)",
  "--wall-stroke": "rgba(0,0,0,0.06)",
  "--whiteboard-outer": "#f6efdb",
  "--whiteboard-inner": "#fdf6e3",
  "--wall-decor": "#ede5d1",
  "--wall-decor-inner": "#f3eddb",
  "--wall-decor-stroke": "rgba(0,0,0,0.08)",
  "--clock-hand": "rgba(0,0,0,0.5)",
  "--room-prop-body": "#d4ccb8",
  "--room-prop-accent": "#a8a085",
  "--room-prop-base": "#bfb8a3",

  "--ambient-1": "rgba(38,139,210,0.03)",
  "--ambient-2": "rgba(133,153,0,0.02)",
  "--ambient-3": "rgba(203,75,22,0.015)",

  "--btn-surface": "rgba(0,0,0,0.03)",
  "--expand-btn": "rgba(0,0,0,0.04)",

  "--hljs-keyword": "#586500",
  "--hljs-string": "#1c6964",
  "--hljs-comment": "#556161",
  "--hljs-number": "#ae2668",
  "--hljs-function": "#1b6396",
  "--hljs-type": "#785a00",
  "--hljs-variable": "#a53d12",
  "--hljs-regexp": "#1c6964",
  "--hljs-symbol": "#ae2668",
  "--hljs-meta": "#4f6269",
  "--hljs-deletion": "#b8221f",
};

export interface Theme {
  id: ThemeId;
  /**
   * The name as a comment in the emitted stylesheet, which no reader sees and
   * no language changes. Kept beside the key because emitThemesCss runs with
   * no translator.
   */
  displayName: string;
  /**
   * The name a reader sees, as a KEY: a table of finished text would freeze the
   * language it was built in (internal-docs/i18n-loop.md, the S5 id-to-key
   * pattern). The theme picker and the ask card render it. The palettes named
   * after their author's work - Nord, Dracula, Solarized - read the same in
   * every language (ruling 11); only Dark and Light are words.
   */
  displayNameKey: Extract<MessageKey, `themes.${string}`>;
  mode: ThemeMode;
  vars: ThemeVars;
}

export const THEMES: readonly Theme[] = [
  {
    id: "dark",
    displayName: "Dark",
    displayNameKey: "themes.dark",
    mode: "dark",
    vars: DARK_VARS,
  },
  {
    id: "light",
    displayName: "Light",
    displayNameKey: "themes.light",
    mode: "light",
    vars: LIGHT_VARS,
  },
  {
    id: "nord",
    displayName: "Nord",
    displayNameKey: "themes.nord",
    mode: "dark",
    vars: NORD_VARS,
  },
  {
    id: "dracula",
    displayName: "Dracula",
    displayNameKey: "themes.dracula",
    mode: "dark",
    vars: DRACULA_VARS,
  },
  {
    id: "solarized-dark",
    displayName: "Solarized Dark",
    displayNameKey: "themes.solarizedDark",
    mode: "dark",
    vars: SOLARIZED_DARK_VARS,
  },
  {
    id: "solarized-light",
    displayName: "Solarized Light",
    displayNameKey: "themes.solarizedLight",
    mode: "light",
    vars: SOLARIZED_LIGHT_VARS,
  },
];

// The dark default for a member with no stored pick (an OS light preference
// still gets "light"; see ui/theme-provider.tsx). A stored pick always wins.
export const DEFAULT_THEME_ID: ThemeId = "dark";

export function getThemeById(id: string): Theme {
  return (
    THEMES.find((t) => t.id === id) ??
    THEMES.find((t) => t.id === DEFAULT_THEME_ID)!
  );
}

// Emit the per-theme CSS blocks. The default theme doubles as `:root` so the
// page renders correctly before any `data-theme` attribute is applied. It goes
// first: `:root` and `[data-theme=...]` have the same specificity, so a later
// `:root` block would override the theme a member picked.
export function emitThemesCss(): string {
  const ordered = [
    getThemeById(DEFAULT_THEME_ID),
    ...THEMES.filter((t) => t.id !== DEFAULT_THEME_ID),
  ];
  return ordered
    .map((theme, index) => {
      const selector =
        index === 0
          ? `:root, [data-theme="${theme.id}"]`
          : `[data-theme="${theme.id}"]`;
      const declarations = Object.entries(theme.vars)
        .map(([name, value]) => `    ${name}: ${value};`)
        .join("\n");
      return `  /* Theme: ${theme.displayName} */\n  ${selector} {\n${declarations}\n    color-scheme: ${theme.mode};\n  }`;
    })
    .join("\n\n");
}
