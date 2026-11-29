// An unknown-email card's body (task 3be8a01f part 4): someone typed an
// address no member has on the sign-in page. The card reads the address from
// GET /api/unknown-email-cards/:askId (no ask wire carries it) and shows it as
// plain text, never as a link. Dismiss is the card's own answer (primary);
// Create member (secondary) opens the New member form with only the email
// filled in. Until the address arrives, both are drawn in place (a blank
// address, the button disabled), so the card does not grow. A refused read
// (the card closed, or not this owner's) shows neither.
//
// Selectors for tests: the address is in a Data span inside
// [data-unknown-email-address]; the button is [data-unknown-email-create].

import { useContext, useEffect, useState } from "react";
import { apiFetch } from "../api.ts";
import { useI18n } from "../i18n.tsx";
import { Data } from "../components/Data.tsx";
import { NewMemberOpener } from "../new-member-opener.ts";
import type { UnknownEmailCardRes } from "../../shared/contract-shapes.ts";

export function AskUnknownEmailBlock({
  askId,
  isMobile,
}: {
  askId: string;
  isMobile: boolean;
}) {
  const { rich, t } = useI18n();
  const openNewMember = useContext(NewMemberOpener);
  // undefined: the read is out; null: it was refused.
  const [address, setAddress] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    let live = true;
    apiFetch<UnknownEmailCardRes>(
      "GET",
      `/api/unknown-email-cards/${encodeURIComponent(askId)}`,
    )
      .then((res) => {
        if (live)
          setAddress(typeof res?.address === "string" ? res.address : null);
      })
      .catch(() => {
        // The card closed or is not this owner's: no address, no button.
        if (live) setAddress(null);
      });
    return () => {
      live = false;
    };
  }, [askId]);

  if (address === null) return null;
  const loading = address === undefined;
  return (
    <div style={{ marginTop: 6 }}>
      <p
        data-unknown-email-address=""
        style={{ margin: 0, fontSize: isMobile ? 13 : 12 }}
      >
        {rich("asks.unknownEmail.address", {
          email: (
            <Data>
              {loading ? (
                <span style={{ opacity: 0.4 }}>{"\u00a0".repeat(20)}</span>
              ) : (
                address
              )}
            </Data>
          ),
        })}
      </p>
      {openNewMember && (
        <button
          type="button"
          data-unknown-email-create=""
          disabled={loading}
          onClick={() => {
            if (address) openNewMember(address);
          }}
          style={{
            marginTop: 6,
            padding: isMobile ? "8px 14px" : "5px 14px",
            borderRadius: 8,
            border: "1px solid var(--border-subtle)",
            background: "transparent",
            color: "var(--text-primary)",
            fontSize: 12,
            fontWeight: 600,
            cursor: loading ? "default" : "pointer",
            opacity: loading ? 0.6 : 1,
          }}
        >
          {t("asks.unknownEmail.create")}
        </button>
      )}
    </div>
  );
}
