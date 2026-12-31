// What a line shows while it is still read, in an aria-hidden parent: its own
// words lay out unseen, so they give the size, and gray stands in their place.
//
// Selector for tests: [data-held-bar].

import type { CSSProperties, ReactNode } from "react";

const unseen = { visibility: "hidden" } as const;

// One row of text. Not held, it is the children alone.
export function HeldBar({
  held,
  width,
  children,
}: {
  held: boolean;
  width: string;
  children: ReactNode;
}) {
  if (!held) return children;
  return (
    <div style={{ display: "grid", alignItems: "center" }}>
      <div style={{ ...unseen, gridArea: "1 / 1", minWidth: 0 }}>
        {children}
      </div>
      <div
        data-held-bar=""
        style={{
          gridArea: "1 / 1",
          width,
          // Lower than the smallest row, so it never sets the height.
          height: 10,
          borderRadius: 4,
          // It shows on an Inbox card and on a Settings card, also in a form
          // that is dimmed.
          background: "color-mix(in srgb, var(--text-muted) 28%, transparent)",
        }}
      />
    </div>
  );
}

// A button, in the style that it will have. Disabled, it is gray by the office's
// own rule (disabledButtonCss).
export function HeldButton({
  style,
  children,
}: {
  style: CSSProperties;
  children: ReactNode;
}) {
  return (
    <button type="button" disabled style={style}>
      <span style={unseen}>{children}</span>
    </button>
  );
}
