// An unknown-email card's body (task 3be8a01f part 4): someone typed an
// address no member has on the sign-in page. The card reads the address from
// GET /api/unknown-email-cards/:askId (no ask wire carries it) and shows it as
// plain text, never as a link. AskCard draws the address line in the body and
// Create member in the card's own row, before Dismiss (task 1251e31d). Create
// member opens the New member form with only the email filled in. Until the
// address arrives, both are drawn in place (a blank address, the button
// disabled), so the card does not grow. A refused read (the card closed, or
// not this owner's) shows neither; Dismiss stays.
//
// Selectors for tests: the address is in a Data span inside
// [data-unknown-email-address]; the button is [data-unknown-email-create].

import { useContext, useEffect, useState, type CSSProperties } from "react";
import { apiFetch } from "../api.ts";
import { useI18n } from "../i18n.tsx";
import { Data } from "../components/Data.tsx";
import { NewMemberOpener } from "../new-member-opener.ts";
import type { UnknownEmailCardRes } from "../../shared/contract-shapes.ts";

// The card's address: undefined while the read is out, null when it was
// refused. A null askId (not an unknown-email card) reads nothing and stays
// undefined; the caller draws nothing for it.
export function useUnknownEmailAddress(
  askId: string | null,
): string | null | undefined {
  const [address, setAddress] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    if (askId === null) return;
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

  return address;
}

export function UnknownEmailAddressLine({
  address,
  isMobile,
}: {
  address: string | null | undefined;
  isMobile: boolean;
}) {
  const { rich } = useI18n();
  if (address === null) return null;
  return (
    <p
      data-unknown-email-address=""
      style={{ margin: "6px 0 0", fontSize: isMobile ? 13 : 12 }}
    >
      {rich("asks.unknownEmail.address", {
        email: (
          <Data>
            {address === undefined ? (
              <span style={{ opacity: 0.4 }}>{"\u00a0".repeat(20)}</span>
            ) : (
              address
            )}
          </Data>
        ),
      })}
    </p>
  );
}

// Create member, for the card's button row. `style` takes the row's button
// size, so it lines up with Dismiss; it stays outlined, Dismiss filled.
export function UnknownEmailCreateButton({
  address,
  style,
}: {
  address: string | null | undefined;
  style: CSSProperties;
}) {
  const { t } = useI18n();
  const openNewMember = useContext(NewMemberOpener);
  if (address === null || !openNewMember) return null;
  const loading = address === undefined;
  return (
    <button
      type="button"
      data-unknown-email-create=""
      disabled={loading}
      onClick={() => {
        if (address) openNewMember(address);
      }}
      style={{
        ...style,
        fontWeight: 600,
        cursor: loading ? "default" : "pointer",
        opacity: loading ? 0.6 : 1,
      }}
    >
      {t("asks.unknownEmail.create")}
    </button>
  );
}
