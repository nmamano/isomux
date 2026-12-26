// The notice of company sign-in for the member who is here (SessionContext.
// companyNotice): sign in again before the provider ends the sign-in, connect
// the account of a new provider, or, for an owner, what only they can mend. It
// stands where UiBuildNotice stands, and under it when both show. Closed, it
// stays away until the next load, or until there is a notice of another kind.
//
// Selectors for tests: [data-company-notice] is the notice, with its kind;
// [data-company-notice-open] its link (sign-in-again) or button, and
// [data-company-notice-close].

import { useState, type CSSProperties } from "react";
import type { CompanyNoticeWire } from "../../shared/contract-shapes.ts";
import { formatDateTime } from "../../shared/i18n/time.ts";
import { useI18n } from "../i18n.tsx";
import { PHONE_TOP } from "../safe-area.ts";
import { useAppState } from "../store.tsx";
import { ownUiBuild, showUiBuildNotice } from "../ui-build.ts";
import { NoticeCloseButton } from "./NoticeCloseButton.tsx";

const TEXT_KEYS = {
  "sign-in-again": "app.companyNotice.signInAgain",
  "connect-again": "app.companyNotice.connectAgain",
  "take-new-values": "app.companyNotice.takeNewValues",
} as const;

// The wall's address, and then this page again.
export function signInAgainHref(): string {
  const { pathname, search } = window.location;
  return `/auth/company?next=${encodeURIComponent(pathname + search)}`;
}

const actionStyle: CSSProperties = {
  padding: "4px 12px",
  borderRadius: 999,
  border: "none",
  background: "var(--accent-text)",
  color: "var(--bg-base)",
  fontSize: 12,
  fontWeight: 600,
  cursor: "pointer",
  flexShrink: 0,
  whiteSpace: "nowrap",
  textDecoration: "none",
};

export function CompanyNotice({
  onOpenSettings,
}: {
  // Settings > You > Sign-in, or Settings > Office > Sign-in.
  onOpenSettings: (page: "account" | "office") => void;
}): React.ReactElement | null {
  const {
    sessionContext,
    connected,
    isMobile,
    serverUiBuild,
    uiBuildDismissed,
  } = useAppState();
  const { t, language } = useI18n();
  const [closed, setClosed] = useState<CompanyNoticeWire["kind"] | null>(null);
  const notice = sessionContext?.companyNotice;
  if (!notice || notice.kind === closed) return null;
  const { kind } = notice;
  const underBuildNotice = showUiBuildNotice(
    ownUiBuild(),
    serverUiBuild,
    uiBuildDismissed,
  );
  // Below the reconnecting banner and UiBuildNotice while they show, and on a
  // phone below the buttons of the top bar: it is as wide as the screen there.
  const top = (connected ? 8 : 34) + (underBuildNotice || isMobile ? 50 : 0);
  return (
    <div
      role="status"
      data-company-notice={kind}
      style={{
        position: "fixed",
        top: `calc(${top}px + ${isMobile ? PHONE_TOP : "env(safe-area-inset-top, 0px)"})`,
        left: "50%",
        transform: "translateX(-50%)",
        zIndex: 8900,
        display: "flex",
        alignItems: "center",
        gap: 10,
        width: "max-content",
        maxWidth: "min(560px, calc(100vw - 24px))",
        boxSizing: "border-box",
        padding: "6px 6px 6px 14px",
        borderRadius: 18,
        background: "var(--bg-surface-solid)",
        border: "1px solid var(--border-medium)",
        boxShadow: "0 4px 16px rgba(0,0,0,0.25)",
        color: "var(--text-primary)",
        fontSize: 12,
        animation: "fadeIn 0.2s ease",
      }}
    >
      <span>
        {notice.kind === "records-damaged"
          ? t("app.companyNotice.recordsDamaged")
          : t(TEXT_KEYS[notice.kind], {
              time: formatDateTime(language, notice.at, "monthDayTime"),
            })}
      </span>
      {kind === "sign-in-again" ? (
        <a
          data-company-notice-open=""
          href={signInAgainHref()}
          style={actionStyle}
        >
          {t("app.companyNotice.again")}
        </a>
      ) : (
        <button
          type="button"
          data-company-notice-open=""
          onClick={() =>
            onOpenSettings(kind === "connect-again" ? "account" : "office")
          }
          style={actionStyle}
        >
          {t("app.companyNotice.settings")}
        </button>
      )}
      <NoticeCloseButton
        data-company-notice-close=""
        onClick={() => setClosed(kind)}
      />
    </div>
  );
}
