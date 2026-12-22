import { useI18n } from "../i18n.tsx";
import { disabledFieldLook } from "../components/dialog-styles.ts";
import { input } from "./kit.tsx";
import type { Role, Target } from "./target.ts";

// Whose personal items the page shows. A member gets it disabled on You, with
// the same options, so the line it is on keeps its size.
export function MemberPicker({
  target,
  role,
  others,
  onPick,
}: {
  target: Target;
  role: Role;
  others: string[];
  onPick: (member: string | null) => void;
}) {
  const { t } = useI18n();
  return (
    <select
      data-integrations-picker
      aria-label={t("integrations.picker")}
      disabled={role !== "owner"}
      value={target.kind === "member" ? target.username : ""}
      onChange={(e) => onPick(e.target.value || null)}
      style={{
        ...input,
        width: "auto",
        maxWidth: "12em",
        padding: "4px 8px",
        fontSize: 12,
        fontWeight: 500,
        color: "var(--text-primary)",
        ...(role === "owner" ? null : disabledFieldLook),
      }}
    >
      <option value="">{t("common.you")}</option>
      {others.map((name) => (
        <option key={name} value={name}>
          {name}
        </option>
      ))}
    </select>
  );
}
