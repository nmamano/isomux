// The parts every provider's row on the Model providers card shares: the
// Claude and Codex sign-ins (ProviderSignInCard.tsx) and a picked member's
// OpenCode row (OpenCodeSection.tsx). A row has the same lines in every
// settled state and while it loads, so an answer moves no row under it (task
// 6f4b6fd9).

import type { CSSProperties, ReactNode } from "react";
import type { AgentBackendType } from "../../shared/types.ts";
import { hint } from "./access-shared.tsx";
import { HelpTip } from "../integrations/kit.tsx";
import { useConfirmStep } from "../hooks/useConfirmStep.ts";
import { useI18n } from "../i18n.tsx";
import { armedConfirmLook, filledSecondaryBtn } from "./dialog-styles.ts";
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

// The label of a button that can say something else: as wide as its longest
// label, so the buttons wrap the same in every state.
export function PairLabel({
  now,
  others,
}: {
  now: string;
  others: readonly string[];
}) {
  return (
    <span style={{ display: "grid" }}>
      <span style={{ gridArea: "1 / 1" }}>{now}</span>
      {others.map((other) => (
        <span
          key={other}
          aria-hidden
          style={{ gridArea: "1 / 1", visibility: "hidden" }}
        >
          {other}
        </span>
      ))}
    </span>
  );
}

// Removes a stored key or cloud entry, which cannot be read back, so it asks
// first. The confirm ends with the button: draw it only for an entry the
// viewer can remove now, and key it by the entry where another can take its
// place.
export function ConfirmRemoveButton({
  label,
  others = [],
  onRemove,
  disabled,
  style,
  ...data
}: {
  label: string;
  // What else the button in this place can say.
  others?: readonly string[];
  onRemove: () => void;
  disabled: boolean;
  style?: CSSProperties;
} & DataAttrs) {
  const { t } = useI18n();
  const step = useConfirmStep();
  const armed = step.armed === "remove";
  const question = t("common.confirmQuestion");
  return (
    <button
      {...data}
      {...step.bind("remove")}
      style={{
        ...filledSecondaryBtn,
        color: "var(--red-text)",
        ...style,
        ...(armed ? armedConfirmLook : null),
      }}
      onClick={() => step.confirm("remove", onRemove)}
      disabled={disabled}
    >
      <PairLabel
        now={armed ? question : label}
        others={[armed ? label : question, ...others]}
      />
    </button>
  );
}
