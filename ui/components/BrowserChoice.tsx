// The member's choice of Safari or Chrome for the links that leave the iPhone
// Home Screen app. The elevator and Settings > You > This device show it.

import { useId, useSyncExternalStore } from "react";
import {
  readFloorBrowser,
  saveFloorBrowser,
  subscribeFloorBrowser,
} from "../elevator-panel-store.ts";
import {
  floorBrowserApplies,
  readSafariEnv,
  type FloorBrowser,
  type SafariEnv,
} from "../safari-link.ts";
import { useI18n } from "../i18n.tsx";
import { noTranslate } from "../no-translate.ts";
import {
  dialogLabel,
  secondaryBorder,
  secondaryFill,
} from "./dialog-styles.ts";

// Brand names, the same in every language.
export const BROWSERS: readonly { id: FloorBrowser; name: string }[] = [
  { id: "chrome", name: "Chrome" },
  { id: "safari", name: "Safari" },
];

export function BrowserChoice({
  env = readSafariEnv(),
  labelAbove = false,
  style,
}: {
  env?: SafariEnv;
  // The label of a settings field, above the buttons; else small, beside them.
  labelAbove?: boolean;
  style?: React.CSSProperties;
}): React.ReactElement | null {
  const { t } = useI18n();
  const labelId = useId();
  // Live: a pick on the sheet (OpenLinksSheet) shows here too. Neither is
  // pressed until the member chose one.
  const browser = useSyncExternalStore(
    subscribeFloorBrowser,
    readFloorBrowser,
    () => null,
  );
  if (!floorBrowserApplies(env)) return null;
  return (
    <div
      role="group"
      aria-labelledby={labelId}
      data-floor-browser
      style={{
        display: "flex",
        alignItems: "center",
        flexWrap: "wrap",
        gap: 8,
        ...style,
      }}
    >
      <span
        id={labelId}
        style={
          labelAbove
            ? { ...dialogLabel, width: "100%", marginBottom: 0 }
            : { fontSize: 11, fontWeight: 600, color: "var(--text-muted)" }
        }
      >
        {t("links.openIn")}
      </span>
      {BROWSERS.map(({ id, name }) => {
        const chosen = browser === id;
        return (
          <button
            key={id}
            type="button"
            data-floor-browser-option={id}
            aria-pressed={chosen ? "true" : "false"}
            onClick={() => saveFloorBrowser(id)}
            {...noTranslate()}
            style={{
              padding: "5px 12px",
              borderRadius: 8,
              border: chosen ? "1px solid var(--accent-text)" : secondaryBorder,
              background: chosen ? "var(--accent-text)" : secondaryFill,
              color: chosen ? "var(--bg-base)" : "var(--text-dim)",
              fontSize: 12,
              fontWeight: chosen ? 600 : 400,
              cursor: "pointer",
            }}
          >
            {name}
          </button>
        );
      })}
    </div>
  );
}
