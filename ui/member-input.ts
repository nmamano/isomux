// When the member last did something on this page. The office hears it with
// each presence_update and ping (server/presence.ts), and keeps a phone silent
// by it. A page that is hidden tells its last input once more, in the
// presence_update, and then nothing.

import { useSyncExternalStore } from "react";
import { SEEN_ACTIVE_MS } from "../shared/member-input.ts";
import { resetBetweenTestFiles } from "./test-file-resets.ts";

// Any of these says that the member is at the page.
export const INPUT_EVENTS = [
  "pointerdown",
  "pointermove",
  "keydown",
  "wheel",
  "touchstart",
] as const;

// What the page before an automatic reload left: its last input. A reload that
// nobody pressed is no input.
const KEPT_KEY = "isomux-last-input";

// 0: none yet, on a page that opened hidden.
let lastInput = 0;
// Counts the inputs that came after SEEN_ACTIVE_MS with none.
let woke = 0;
// The listeners are on this document's window.
let listening: Document | null = null;
const listeners = new Set<() => void>();

function onInput(): void {
  const now = Date.now();
  const quiet = now - lastInput > SEEN_ACTIVE_MS;
  lastInput = now;
  if (!quiet) return;
  woke++;
  for (const listener of listeners) listener();
}

function onVisibility(): void {
  if (document.visibilityState !== "hidden") onInput();
}

function takeKept(): number | null {
  try {
    const kept = Number(sessionStorage.getItem(KEPT_KEY) ?? NaN);
    sessionStorage.removeItem(KEPT_KEY);
    return Number.isFinite(kept) ? kept : null;
  } catch {
    return null;
  }
}

// Called where the page connects. Opening the page is an input, unless it
// opens hidden.
export function watchMemberInput(): void {
  if (typeof document === "undefined" || listening === document) return;
  listening = document;
  lastInput =
    takeKept() ?? (document.visibilityState === "hidden" ? 0 : Date.now());
  // Captured, so a handler that stops the event hides nothing.
  for (const type of INPUT_EVENTS)
    window.addEventListener(type, onInput, { capture: true, passive: true });
  document.addEventListener("visibilitychange", onVisibility);
}

// Before a reload that the member did not press.
export function keepLastInput(): void {
  try {
    sessionStorage.setItem(KEPT_KEY, String(lastInput));
  } catch {
    // The reload then counts as an input.
  }
}

// How long ago the last input was, or undefined on a hidden page.
export function inputAgoMs(): number | undefined {
  watchMemberInput();
  return typeof document === "undefined" ||
    document.visibilityState === "hidden"
    ? undefined
    : Math.max(0, Date.now() - lastInput);
}

// How long ago the last input on a hidden page was, before it was hidden.
// Undefined on a visible page, and on one that was hidden since it opened.
export function hiddenInputAgoMs(): number | undefined {
  watchMemberInput();
  return typeof document === "undefined" ||
    document.visibilityState !== "hidden" ||
    lastInput === 0
    ? undefined
    : Math.max(0, Date.now() - lastInput);
}

// Changes when the member is back at the page after SEEN_ACTIVE_MS.
export function useInputWoke(): number {
  return useSyncExternalStore(
    (listener) => {
      watchMemberInput();
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => woke,
    () => 0,
  );
}

resetBetweenTestFiles(() => {
  listening = null;
  lastInput = 0;
  woke = 0;
  listeners.clear();
});
