// What an office owner reads before an app becomes public (task 505d8d4f): the
// same text in the dialog of the Apps page and on an agent's ask card.
import { useI18n } from "../i18n.tsx";
import type { PlainMessageKey } from "../../shared/i18n/translate.ts";

const RISKS = [
  "apps.public.risk.data",
  "apps.public.risk.secrets",
  "apps.public.risk.traffic",
  "apps.public.risk.slow",
] as const satisfies readonly PlainMessageKey[];

const CANNOT = [
  "apps.public.cannot.write",
  "apps.public.cannot.office",
  "apps.public.cannot.network",
  "apps.public.cannot.programs",
] as const satisfies readonly PlainMessageKey[];

export function AppPublicWarning() {
  const { t } = useI18n();
  const list = (keys: readonly PlainMessageKey[]) => (
    <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
      {keys.map((key) => (
        <li key={key}>{t(key)}</li>
      ))}
    </ul>
  );
  const muted = { marginTop: 8, color: "var(--text-secondary)" };
  return (
    <div data-app-public-warning="" style={{ marginTop: 6 }}>
      <div style={{ fontWeight: 600 }}>{t("apps.public.anyone")}</div>
      <div style={{ marginTop: 8, color: "var(--red-text)" }}>
        <span style={{ fontWeight: 600 }}>{t("apps.public.warning")}</span>
        {list(RISKS)}
      </div>
      <div style={muted}>{t("apps.public.sandbox")}</div>
      <div style={muted}>
        {t("apps.public.cannot")}
        {list(CANNOT)}
      </div>
      <div style={muted}>{t("apps.public.stops")}</div>
      <div style={muted}>{t("apps.public.members")}</div>
      <div style={muted}>{t("apps.public.poweredBy")}</div>
    </div>
  );
}
