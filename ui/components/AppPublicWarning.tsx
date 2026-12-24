// What an office owner reads before an app becomes public (task 505d8d4f): the
// same text in the dialog of the Apps page and on an agent's ask card.
import { useI18n } from "../i18n.tsx";
import type { PlainMessageKey } from "../../shared/i18n/translate.ts";
import type { AppOsUserReach } from "../../shared/types.ts";
import { LoadingDots } from "./LoadingDots.tsx";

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
] as const satisfies readonly PlainMessageKey[];

const REACH = {
  own: "apps.public.reach.own",
  shared: "apps.public.reach.shared",
  root: "apps.public.reach.root",
} as const satisfies Record<AppOsUserReach, PlainMessageKey>;

// `reach`: AppWire.osUser. "loading": not known yet.
export function AppPublicWarning({
  reach,
}: {
  reach: AppOsUserReach | "loading" | undefined;
}) {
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
      <div style={muted}>
        {t("apps.public.sandbox")}
        {reach === "loading" ? (
          <LoadingDots />
        ) : (
          reach && (
            <>
              {" "}
              <span
                data-app-public-reach={reach}
                style={{ color: "var(--red-text)" }}
              >
                {t(REACH[reach])}
              </span>
            </>
          )
        )}
      </div>
      <div style={muted}>
        {t("apps.public.cannot")}
        {list(CANNOT)}
      </div>
      <div style={muted}>{t("apps.public.poweredBy")}</div>
    </div>
  );
}
