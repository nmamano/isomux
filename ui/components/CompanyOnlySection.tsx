// "Only company accounts" in Settings -> Office -> Sign-in -> Company sign-in
// (task ab6183d8): the second switch, the members it waits for, and the ones
// who sign in without a company account. CompanySignInCard draws it while
// company sign-in is on.
//
// Selectors for tests:
//   [data-company-only]                the switch;
//   [data-company-only-owner-out]      an owner with neither, while it is on;
//   [data-company-without]             the list of members with neither;
//   [data-company-without-member=X]    a line, with [data-company-allow];
//   [data-company-marked]              the list of members with the mark;
//   [data-company-marked-member=X]     a line, with [data-company-stop], which
//                                      has data-confirm after the first click;
//   [data-company-mark-note="refused" | "only"]  what the second click does;
//   [data-company-advice]              no owner could sign in on the day the
//                                      provider does not answer.
// Server side: companySignIn.setOnlyCompany, companyAccount.mark and .unmark.

import { useState, type ReactNode } from "react";
import type {
  CompanyMemberWire,
  CompanyOnlyCompanyReq,
  CompanySignInWire,
} from "../../shared/contract-shapes.ts";
import { apiFetch, ApiError } from "../api.ts";
import { useConfirmStep } from "../hooks/useConfirmStep.ts";
import { useI18n } from "../i18n.tsx";
import { useAppState } from "../store.tsx";
import {
  companyOwnerComesIn,
  type CompanySignInLayout,
} from "../device-settings.ts";
import { hint, subLabel } from "./access-shared.tsx";
import { Data } from "./Data.tsx";
import { armedConfirmLook, filledSecondaryBtn } from "./dialog-styles.ts";
import { SavedMarkRow, useSavedMark } from "./SavedMark.tsx";

export function CompanyOnlySection({
  state,
  held,
  onSaved,
}: {
  // Null: not here yet, and `held` says which parts to draw.
  state: CompanySignInWire | null;
  held: CompanySignInLayout;
  // The settings as the office has them after a click here.
  onSaved: (next: CompanySignInWire) => void;
}) {
  const { t } = useI18n();
  const caller = useAppState().sessionContext?.username;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ username: string; text: string } | null>(
    null,
  );
  const mark = useSavedMark();
  const step = useConfirmStep();
  const { onlyCompany, withoutAccount, marked } = state ?? {
    onlyCompany: held.onlyCompany,
    withoutAccount: noNames(held.without),
    marked: noNames(held.marked),
  };
  const blocked = !onlyCompany && withoutAccount.length > 0;
  const advice = state ? !companyOwnerComesIn(state) : held.advice;

  const textOf = (e: unknown) =>
    e instanceof ApiError ? e.message : t("common.saveFailed");
  const read = async () =>
    onSaved(await apiFetch<CompanySignInWire>("GET", "/api/company-sign-in"));

  async function turn(on: boolean) {
    setBusy(true);
    mark.clear();
    try {
      onSaved(
        await apiFetch<CompanySignInWire>(
          "PUT",
          "/api/company-sign-in/only-company",
          { on } satisfies CompanyOnlyCompanyReq,
        ),
      );
      mark.saved();
    } catch (e) {
      mark.failed(textOf(e));
      // A member can have come without an account since.
      await read().catch(() => {});
    } finally {
      setBusy(false);
    }
  }

  async function setMark(username: string, method: "PUT" | "DELETE") {
    setBusy(true);
    setError(null);
    let failed: string | null = null;
    try {
      await apiFetch<void>(
        method,
        `/api/users/${encodeURIComponent(username)}/company-account/mark`,
      );
    } catch (e) {
      failed = textOf(e);
    }
    // Also after a refusal: the lists can be old.
    await read().catch(() => {
      failed ??= t("settings.companySignIn.loadFailed");
    });
    if (failed !== null) setError({ username, text: failed });
    setBusy(false);
  }

  const errorOf = (username: string) =>
    error?.username === username && (
      <p
        role="status"
        data-company-mark-error=""
        style={{ ...noteStyle, color: "var(--red-text)" }}
      >
        {error.text}
      </p>
    );

  return (
    <div style={{ marginTop: 14 }}>
      <SavedMarkRow state={mark.state}>
        <label style={{ display: "flex", gap: 6, fontSize: 12 }}>
          <input
            type="checkbox"
            data-company-only=""
            // Unknown until the settings arrive.
            ref={(box) => {
              if (box) box.indeterminate = !state;
            }}
            disabled={busy || blocked}
            checked={!!state && onlyCompany}
            onChange={(e) => void turn(e.target.checked)}
          />
          <span style={{ opacity: blocked ? 0.5 : 1 }}>
            {t("settings.companySignIn.only.enable")}
          </span>
        </label>
      </SavedMarkRow>
      <p style={{ ...hint, margin: "4px 0 0" }}>
        {t("settings.companySignIn.only.hint")}
      </p>

      {withoutAccount.length > 0 && (
        <>
          <div style={{ ...subLabel, marginTop: 14 }}>
            {t("settings.companySignIn.only.without")}
          </div>
          <p style={{ ...hint, margin: "4px 0 0" }}>
            {t(
              onlyCompany
                ? "settings.companySignIn.only.withoutOn"
                : "settings.companySignIn.only.withoutOff",
            )}
          </p>
          {onlyCompany && withoutAccount.some(({ owner }) => owner) && (
            <p
              style={{ ...hint, margin: "4px 0 0" }}
              data-company-only-owner-out=""
            >
              {t("settings.companySignIn.only.ownerOut")}
            </p>
          )}
          <ul
            data-company-without=""
            aria-label={t("settings.companySignIn.only.without")}
            style={listStyle}
          >
            {withoutAccount.map((member, i) => (
              <li
                key={member.username || i}
                data-company-without-member={member.username}
                style={lineStyle}
              >
                <Name member={member} />
                <button
                  type="button"
                  data-company-allow=""
                  disabled={busy}
                  onClick={() => void setMark(member.username, "PUT")}
                  style={filledSecondaryBtn}
                >
                  {t("settings.companyAccount.allow")}
                </button>
                {errorOf(member.username)}
              </li>
            ))}
          </ul>
        </>
      )}

      {marked.length > 0 && (
        <>
          <div style={{ ...subLabel, marginTop: 14 }}>
            {t("settings.companySignIn.only.marked")}
          </div>
          <ul
            data-company-marked=""
            aria-label={t("settings.companySignIn.only.marked")}
            style={listStyle}
          >
            {marked.map((member, i) => {
              const { username, refused } = member;
              const note = stopNoteOf({ refused, onlyCompany });
              const armed = step.armed === username;
              const stop = () => void setMark(username, "DELETE");
              return (
                <li
                  key={username || i}
                  data-company-marked-member={username}
                  style={lineStyle}
                >
                  <Name member={member} />
                  <button
                    type="button"
                    data-company-stop=""
                    {...(armed ? { "data-confirm": "" } : {})}
                    {...step.bind(username)}
                    disabled={busy}
                    onClick={() =>
                      note ? step.confirm(username, stop) : stop()
                    }
                    style={{
                      ...filledSecondaryBtn,
                      ...(armed ? armedConfirmLook : {}),
                    }}
                  >
                    {t(
                      armed
                        ? "common.confirmQuestion"
                        : "settings.companyAccount.stop",
                    )}
                  </button>
                  {armed && note && (
                    <p style={noteStyle} data-company-mark-note={note}>
                      <StopNote
                        note={note}
                        username={username}
                        isMe={username === caller}
                      />
                    </p>
                  )}
                  {errorOf(username)}
                </li>
              );
            })}
          </ul>
        </>
      )}

      {advice && (
        <p style={hint} data-company-advice="">
          {t("settings.companySignIn.only.advice")}
        </p>
      )}
    </div>
  );
}

// The lines of a list whose names are not here yet.
const noNames = (count: number) =>
  Array.from({ length: count }, () => ({
    username: "",
    owner: false,
    refused: false,
  }));

const listStyle = {
  listStyle: "none",
  margin: "8px 0 0",
  padding: 0,
  maxHeight: 360,
  overflowY: "auto",
} as const;
const lineStyle = {
  borderTop: "1px solid var(--border)",
  padding: "8px 0",
  display: "flex",
  flexWrap: "wrap",
  alignItems: "center",
  gap: 8,
} as const;
const noteStyle = { ...hint, margin: 0, flexBasis: "100%" };

function Name({ member }: { member: CompanyMemberWire }): ReactNode {
  const { t } = useI18n();
  return (
    <div
      style={{
        flex: "1 1 160px",
        minWidth: 0,
        fontSize: 12,
        fontWeight: 600,
        overflowWrap: "anywhere",
      }}
    >
      <Data>{member.username || "\u00a0"}</Data>
      {member.owner && (
        <span style={{ ...hint, fontWeight: 400 }}>
          {" "}
          · {t("settings.memberAccess.owner")}
        </span>
      )}
    </div>
  );
}

// What the end of the mark does to the member; null: nothing they notice now.
export type StopNoteKind = "refused" | "only";
export const stopNoteOf = (of: {
  refused: boolean;
  onlyCompany: boolean;
}): StopNoteKind | null =>
  of.refused ? "refused" : of.onlyCompany ? "only" : null;

export function StopNote({
  note,
  username,
  isMe,
}: {
  note: StopNoteKind;
  username: string;
  isMe: boolean;
}): ReactNode {
  const { t, rich } = useI18n();
  if (isMe)
    return t(
      note === "refused"
        ? "settings.companyAccount.stopRefusedYou"
        : "settings.companyAccount.stopOnlyYou",
    );
  return rich(
    note === "refused"
      ? "settings.companyAccount.stopRefused"
      : "settings.companyAccount.stopOnly",
    { name: <Data>{username}</Data> },
  );
}
