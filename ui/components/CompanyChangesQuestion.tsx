// The question before a change of the groups that costs members their access or
// their role, or makes owners (409 "changes_access"): of the access section, or
// of the switch that brings the change. The click sends the numbers back.

import type { CompanyAccessChangeWire } from "../../shared/contract-shapes.ts";
import { ApiError } from "../api.ts";
import { useI18n } from "../i18n.tsx";
import { cardStyle, hint } from "./access-shared.tsx";
import { filledDangerBtn, filledSecondaryBtn } from "./dialog-styles.ts";

// Null for an error of another kind.
export function changesOf(e: unknown): CompanyAccessChangeWire | null {
  return e instanceof ApiError && e.code === "changes_access"
    ? ((e.detail?.changes as CompanyAccessChangeWire | undefined) ?? null)
    : null;
}

const KINDS = ["refused", "owners", "newOwners", "unknown"] as const;
// After which line the page says that the caller is one of them.
const YOU = {
  refused: "out",
  owners: "member",
  newOwners: null,
  unknown: "unknown",
} as const;

export function CompanyChangesQuestion({
  changes,
  busy,
  onConfirm,
  onCancel,
}: {
  changes: CompanyAccessChangeWire;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t, tn } = useI18n();
  return (
    <div
      role="group"
      data-company-access-changes=""
      style={{ ...cardStyle, marginTop: 10, background: "var(--bg-base)" }}
    >
      <p style={{ ...hint, margin: 0 }}>
        {t("settings.companySignIn.access.changes.title")}
      </p>
      <ul style={{ ...hint, margin: "4px 0 0", paddingLeft: 18 }}>
        {KINDS.filter((kind) => changes[kind] > 0).map((kind) => (
          <li key={kind} style={{ marginTop: 4 }}>
            {tn(`settings.companySignIn.access.changes.${kind}`, changes[kind])}
            {changes.you !== null && changes.you === YOU[kind] && (
              <strong>
                {" "}
                {t(`settings.companySignIn.access.changes.you.${changes.you}`)}
              </strong>
            )}
          </li>
        ))}
      </ul>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
        <button
          type="button"
          data-company-access-confirm=""
          disabled={busy}
          onClick={onConfirm}
          style={filledDangerBtn}
        >
          {t("settings.companySignIn.access.changes.confirm")}
        </button>
        <button
          type="button"
          data-company-access-cancel=""
          disabled={busy}
          onClick={onCancel}
          style={filledSecondaryBtn}
        >
          {t("common.cancel")}
        </button>
      </div>
    </div>
  );
}
