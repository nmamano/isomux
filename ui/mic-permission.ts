// What the member reads when the browser gives no microphone, and which
// browsers keep a refusal (task 609977b1).

import type { PlainMessageKey } from "../shared/i18n/translate.ts";
import { isIsomuxApp } from "../shared/in-app-view.ts";
import { resetBetweenTestFiles } from "./test-file-resets.ts";

// refused: the next press asks again. blocked and blockedInTab: only the
// site's setting brings the mic back; in a tab, the way there is beside the
// address. refusedInApp: refused in our phone app, by its own dialog or by the
// phone; the page cannot tell which.
export type MicProblem =
  | "refused"
  | "refusedInApp"
  | "blocked"
  | "blockedInTab"
  | "noMicrophone"
  | "failed";

const MIC_PROBLEM_KEYS: Record<MicProblem, PlainMessageKey> = {
  refused: "logView.voice.refused",
  refusedInApp: "logView.voice.refusedInApp",
  blocked: "logView.voice.blocked",
  blockedInTab: "logView.voice.blockedInTab",
  noMicrophone: "logView.voice.noMicrophone",
  failed: "logView.voice.failed",
};

export function micProblemMessage(problem: MicProblem): PlainMessageKey {
  return MIC_PROBLEM_KEYS[problem];
}

// Safari, and every browser on an iPhone or iPad. The vendor also holds when a
// phone browser asks for the desktop site.
export function isWebKit(vendor: string): boolean {
  return vendor === "Apple Computer, Inc.";
}

// WebKit's recognizer keeps a refusal until the page loads again: a later start
// fails with no question. getUserMedia asks at every press, and its grant
// covers the recognizer too, so there the page asks through it first, until the
// recognizer has listened once.
let recognizerAllowed = false;

export function setRecognizerAllowed(allowed: boolean): void {
  recognizerAllowed = allowed;
}

resetBetweenTestFiles(() => setRecognizerAllowed(false));

export function recognizerNeedsGrant(): boolean {
  return (
    isWebKit(navigator.vendor) &&
    !recognizerAllowed &&
    // Absent in some in-app web views, whatever its type says.
    Boolean(navigator.mediaDevices)
  );
}

// The problem behind a failed getUserMedia, by its error's name.
export async function micProblemOf(errorName: string): Promise<MicProblem> {
  if (errorName === "NotFoundError") return "noMicrophone";
  if (errorName !== "NotAllowedError" && errorName !== "SecurityError")
    return "failed";
  if (isIsomuxApp(navigator.userAgent)) return "refusedInApp";
  // Safari can report "denied" where a press asks again.
  if (isWebKit(navigator.vendor) || !(await deniedForSite())) return "refused";
  const inTab =
    window.top === window &&
    window.matchMedia("(display-mode: browser)").matches;
  return inTab ? "blockedInTab" : "blocked";
}

async function deniedForSite(): Promise<boolean> {
  try {
    const status = await navigator.permissions.query({ name: "microphone" });
    return status.state === "denied";
  } catch {
    // A browser that cannot say.
    return false;
  }
}
