// The parts every provider's row on the Model providers card shares: the
// Claude and Codex sign-ins (ProviderSignInCard.tsx) and a picked member's
// OpenCode row (OpenCodeSection.tsx). A row has the same lines in every
// settled state and while it loads, so an answer moves no row under it (task
// 6f4b6fd9).

import type { CSSProperties, ReactNode } from "react";
import type { AgentBackendType } from "../../shared/types.ts";
import { hint } from "./access-shared.tsx";
import { HelpTip } from "../integrations/kit.tsx";
import { ProviderMark } from "./ProviderMark.tsx";

type DataAttrs = { [data: `data-${string}`]: string | undefined };

// The provider's mark, its name and its status on one line. `account`: the
// buttons of the sign-in, at the line's right end, or on one line under it on
// a narrow card. The card's width picks (.provider-row-head in styles.ts),
// never the state.
export function ProviderRowHead({
  provider,
  title,
  status,
  checking,
  statusAttrs,
  tip,
  account,
  ...data
}: {
  provider: AgentBackendType;
  title: string;
  status: ReactNode;
  // The status is not the answer yet.
  checking: boolean;
  statusAttrs?: DataAttrs & { title?: string };
  // The full sentences behind a status that says them short.
  tip?: ReactNode;
  account?: ReactNode;
} & DataAttrs) {
  return (
    <div className="provider-row-head">
      <div
        {...data}
        className="provider-row-name"
        style={{ display: "flex", alignItems: "center", gap: 8 }}
      >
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
            flex: "0 1 auto",
            minWidth: 0,
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {status}
        </span>
        {tip && <HelpTip text={tip} />}
      </div>
      {account}
    </div>
  );
}

// The set-up buttons and what can take their place, in one grid cell.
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

// The label of a button that does one of two things: as wide as the longer
// one, so the buttons wrap the same in both states.
export function PairLabel({ now, other }: { now: string; other: string }) {
  return (
    <span style={{ display: "grid" }}>
      <span style={{ gridArea: "1 / 1" }}>{now}</span>
      <span aria-hidden style={{ gridArea: "1 / 1", visibility: "hidden" }}>
        {other}
      </span>
    </span>
  );
}
