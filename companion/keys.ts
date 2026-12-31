// The keys an agent may press, and a text as key presses.
import type { KeyStroke } from "./windows-desktop";

// Keys the agent may press: named keys, and chords of Ctrl, Alt or Shift
// with one key. A key that types a character (a letter, a digit, Shift with
// one) is not a key press: text goes through `type`. No Win key: it
// reaches the shell, not the window. No paste
// (Ctrl+V; Shift+Insert is not a named key): it puts the member's clipboard
// in a field the agent can then read.
const NAMED_KEYS = new Set([
  "return",
  "tab",
  "escape",
  "space",
  "delete",
  "up",
  "down",
  "left",
  "right",
  "home",
  "end",
  "pageup",
  "pagedown",
  ...Array.from({ length: 12 }, (_, i) => `f${i + 1}`),
]);
const MODIFIERS = new Set(["ctrl", "alt", "shift"]);
const MAC_MODIFIERS = new Set(["ctrl", "alt", "shift", "cmd"]);

// platform: on win32 "cmd" is the Win key and is refused; on darwin "cmd"
// is the Command key (Mac shortcuts are Cmd+letter). Cua Driver posts a
// background key to the window's own process, so a system shortcut does not
// reach the system; the Mac rules below keep them out anyway: no paste in
// any form, no Cmd+Tab or Cmd+Space, no Cmd with Ctrl (lock) or with
// Alt+Shift (log out).
export function parseKeys(
  keys: unknown,
  platform: NodeJS.Platform,
): { key: string; modifiers: string[] } | undefined {
  if (typeof keys !== "string" || keys.length > 40) return undefined;
  const parts = keys.toLowerCase().split("+");
  const key = parts.pop()!;
  const modifiers = parts;
  const allowed = platform === "darwin" ? MAC_MODIFIERS : MODIFIERS;
  if (
    new Set(modifiers).size !== modifiers.length ||
    modifiers.some((m) => !allowed.has(m))
  )
    return undefined;
  const has = (m: string) => modifiers.includes(m);
  if (key === "v" && (has("ctrl") || has("cmd"))) return undefined;
  if (has("cmd")) {
    if (has("ctrl") || (has("alt") && has("shift"))) return undefined;
    if (key === "tab" || key === "space") return undefined;
  }
  if (NAMED_KEYS.has(key)) return { key, modifiers };
  // A letter or digit only with Ctrl, Alt or Cmd: a shortcut, not a
  // character.
  if (/^[a-z0-9]$/.test(key) && (has("ctrl") || has("alt") || has("cmd")))
    return { key, modifiers };
  return undefined;
}

// Windows. A posted key stays in the app, but a real one reaches Windows and
// other programs first: these switch the window, open a menu of Windows or
// start another program's shortcut.
export const isSystemChord = ({
  key,
  modifiers,
}: {
  key: string;
  modifiers: string[];
}) =>
  (modifiers.includes("alt") && ["tab", "escape", "space"].includes(key)) ||
  (modifiers.includes("ctrl") &&
    (key === "escape" || modifiers.includes("alt")));

// The text as key presses: a line break is Enter, a tab is Tab.
export const textStrokes = (text: string): KeyStroke[] =>
  Array.from(text.replace(/\r\n?/g, "\n"), (c) =>
    c === "\n" ? { key: "return" } : c === "\t" ? { key: "tab" } : { text: c },
  );
