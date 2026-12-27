// The box for what stands above a chat's message row: asks, queued messages,
// errors, staged files. On a phone the keyboard leaves little height, so the
// box gives way and scrolls, and the message row stays whole (task 80903e4b).
// A desktop lays its parts out as if the box were not there. One element for
// both, so a change of width does not mount the parts again.
import type { CSSProperties } from "react";

export function composerAboveStyle(isMobile: boolean): CSSProperties {
  return isMobile
    ? {
        display: "flex",
        flexDirection: "column",
        minHeight: 0,
        overflowY: "auto",
      }
    : { display: "contents" };
}
