// An unknown-email card's body (task 3be8a01f part 4): someone typed an
// address no member has on the sign-in page. The card reads the address from
// GET /api/unknown-email-cards/:askId (no ask wire carries it), through
// ui/unknown-email-addresses.ts, which reads it before the card shows (task
// cd72cecd), and shows it as plain text, never as a link. AskCard draws the address line in the body and
// Add to member and Create member in the card's own row, before Dismiss
// (tasks 1251e31d, d65799fb). Add to member opens a member's sign-in email
// field with the address, unsaved; Create member opens the New member form
// with only the email filled in. When the address is not read yet (a
// card that arrives live, or a read past the load's cap), all are drawn in
// place (a blank address, the controls disabled), so the card does not grow.
// A refused read (the card closed, or not this owner's) shows none; Dismiss
// stays.
//
// Selectors for tests: the address is in a Data span inside
// [data-unknown-email-address]; the picker is [data-unknown-email-add], the
// button [data-unknown-email-create].

import { useContext, useEffect, useState, type CSSProperties } from "react";
import { useI18n } from "../i18n.tsx";
import { Data } from "../components/Data.tsx";
import { MemberEmailOpener, NewMemberOpener } from "../new-member-opener.ts";
import { useAppState } from "../store.tsx";
import { isFullUserView } from "../user-merge.ts";
import {
  keptUnknownEmailAddress,
  readUnknownEmailAddress,
} from "../unknown-email-addresses.ts";

// The card's address: undefined while the read is out, null when it was
// refused. A null askId (not an unknown-email card) reads nothing and stays
// undefined; the caller draws nothing for it. A kept address (read before
// the card mounted, ui/unknown-email-addresses.ts) is drawn on the first
// render, so nothing changes width.
export function useUnknownEmailAddress(
  askId: string | null,
): string | null | undefined {
  // The answer of this card's own read, with the askId it is for.
  const [read, setRead] = useState<{
    askId: string;
    address: string | null;
  } | null>(null);
  const kept = askId === null ? undefined : keptUnknownEmailAddress(askId);

  useEffect(() => {
    if (askId === null || keptUnknownEmailAddress(askId) !== undefined) return;
    let live = true;
    void readUnknownEmailAddress(askId).then((address) => {
      if (live) setRead({ askId, address });
    });
    return () => {
      live = false;
    };
  }, [askId]);

  if (askId === null) return undefined;
  if (kept !== undefined) return kept;
  return read?.askId === askId ? read.address : undefined;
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

// Add to member, for the card's button row (task d65799fb): a picker of the
// members Settings can open, sorted by name as there. A pick writes nothing:
// it opens Settings on that member with the address in their sign-in email
// field, unsaved, and the picker goes back to its placeholder. `style` is
// Dismiss's.
export function UnknownEmailAddPicker({
  address,
  style,
}: {
  address: string | null | undefined;
  style: CSSProperties;
}) {
  const { t } = useI18n();
  const { users } = useAppState();
  const openMemberEmail = useContext(MemberEmailOpener);
  if (address === null || !openMemberEmail) return null;
  const loading = address === undefined;
  const members = [...users.values()]
    .filter(isFullUserView)
    .sort((a, b) => a.name.localeCompare(b.name));
  const label = t("asks.unknownEmail.add");
  return (
    <select
      data-unknown-email-add=""
      aria-label={label}
      value=""
      disabled={loading}
      onChange={(e) => {
        const id = e.target.value;
        if (id && address) openMemberEmail(id, address);
      }}
      style={{
        ...style,
        fontWeight: 600,
        cursor: loading ? "default" : "pointer",
        opacity: loading ? 0.6 : 1,
        maxWidth: 180,
      }}
    >
      <option value="" disabled>
        {label}
      </option>
      {members.map((u) => (
        <option key={u.id} value={u.id}>
          {u.name}
        </option>
      ))}
    </select>
  );
}

// Create member, for the card's button row. `style` is Dismiss's, so both
// buttons have the same size, fill and border.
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
