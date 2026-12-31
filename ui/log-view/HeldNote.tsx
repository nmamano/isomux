// A note on an ask action card that the read of the card decides (task
// cd2816ed). The note that most likely comes lays out unseen and holds its
// height: gray bars stand on its lines while the read is out, and the real note
// goes over it.
//
// Selector for tests: [data-ask-held-note] is the unseen copy, [data-held-bar]
// its bars.

import type { ReactNode } from "react";
import { HELD_GRAY } from "../components/HeldBar.tsx";

export function HeldNote({
  expected,
  loading,
  small,
  children,
}: {
  // Text, without marks for tests of its own. Null: nothing is held.
  expected: ReactNode;
  loading: boolean;
  // The font size of a note.
  small: number;
  // The note as the read decided it, or nothing.
  children: ReactNode;
}): ReactNode {
  if (!expected) return children;
  return (
    <div style={{ display: "grid" }}>
      <div
        aria-hidden="true"
        style={{ gridArea: "1 / 1", minWidth: 0, fontSize: small }}
      >
        <span
          // The background of a hidden text's parent still draws, on each of
          // its lines.
          {...(loading ? { "data-held-bar": "" } : {})}
          style={
            loading
              ? {
                  background: `linear-gradient(${HELD_GRAY}, ${HELD_GRAY}) center / 100% 10px no-repeat`,
                  WebkitBoxDecorationBreak: "clone",
                  boxDecorationBreak: "clone",
                }
              : undefined
          }
        >
          <span data-ask-held-note="" style={{ visibility: "hidden" }}>
            {expected}
          </span>
        </span>
      </div>
      <div style={{ gridArea: "1 / 1", minWidth: 0 }}>{children}</div>
    </div>
  );
}
