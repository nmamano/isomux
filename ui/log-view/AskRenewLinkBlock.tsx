// The Re-enable button of a sign-in-links page (task 1492af52): a guest asked
// to re-enable an expired sign-in link, and one click gives the same link
// another 3 days (POST /api/invites/:prefix/extend). The server closes the
// page once the link is extended, so the card goes away on success. It is a part
// of the card's button row: a failure takes a line of its own under the buttons.

import { useState } from "react";
import { apiFetch, ApiError } from "../api.ts";
import { useI18n } from "../i18n.tsx";

export function AskRenewLinkBlock({
  tokenPrefix,
  isMobile,
  padding,
}: {
  tokenPrefix: string;
  isMobile: boolean;
  /** Of the row's buttons. */
  padding: string;
}) {
  const { t } = useI18n();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function reEnable() {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      await apiFetch(
        "POST",
        `/api/invites/${encodeURIComponent(tokenPrefix)}/extend`,
      );
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : t("asks.renewLink.failed"),
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <button
        type="button"
        data-ask-renew-link=""
        disabled={pending}
        onClick={() => void reEnable()}
        style={{
          padding,
          borderRadius: 8,
          border: "none",
          background: "var(--accent-text)",
          color: "var(--bg-base)",
          fontSize: 12,
          fontWeight: 600,
          cursor: pending ? "default" : "pointer",
          opacity: pending ? 0.6 : 1,
        }}
      >
        {t("asks.renewLink.button")}
      </button>
      {error && (
        <div
          role="alert"
          style={{
            order: 1,
            flexBasis: "100%",
            color: "var(--red-text)",
            fontSize: isMobile ? 13 : 12,
          }}
        >
          {error}
        </div>
      )}
    </>
  );
}
