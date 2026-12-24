// The parts every provider's row on the Model providers card shares: the
// Claude and Codex sign-ins (ProviderSignInCard.tsx) and a picked member's
// OpenCode row (OpenCodeSection.tsx).

import type { CSSProperties, ReactNode } from "react";
import type { AgentBackendType } from "../../shared/types.ts";
import { hint } from "./access-shared.tsx";
import { ProviderMark } from "./ProviderMark.tsx";

type DataAttrs = { [data: `data-${string}`]: string | undefined };

// The provider's mark, its name and its status on one line.
export function ProviderRowHead({
  provider,
  title,
  status,
  checking,
  statusAttrs,
  ...data
}: {
  provider: AgentBackendType;
  title: string;
  status: ReactNode;
  // The status is not the answer yet.
  checking: boolean;
  statusAttrs?: DataAttrs & { title?: string };
} & DataAttrs) {
  return (
    <div {...data} style={{ display: "flex", alignItems: "center", gap: 8 }}>
      <h5
        style={{
          margin: 0,
          display: "flex",
          alignItems: "center",
          gap: 8,
          flexShrink: 0,
        }}
      >
        <ProviderMark provider={provider} />
        {title}
      </h5>
      {/* One line at any width, so an answer keeps the line's height. The
          key: the answer is a new value on the line, as the loading check
          reads it. */}
      <span
        key={checking ? "checking" : "known"}
        {...statusAttrs}
        style={{
          ...hint,
          margin: 0,
          flex: 1,
          minWidth: 0,
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
        }}
      >
        {status}
      </span>
    </div>
  );
}

// The row of buttons and the confirm step that can take its place, in one
// grid cell.
export const actionsStyle: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "minmax(0, 1fr)",
  margin: "10px 0 0",
};
export const actionRowStyle: CSSProperties = {
  gridArea: "1 / 1",
  display: "flex",
  flexWrap: "wrap",
  alignItems: "center",
  gap: 8,
};
