// A member's sign-in email (task 3be8a01f), a field of the member form: the
// form's one Save writes it and an emptied field removes it (task 2f39f146).
// An office owner edits it, in another member's Sign-in part or in their own
// General part; a member reads their own in General (task 3afe972e). For a
// member who signed in before, a save mails a confirmation link to the
// address. Server side: the memberEmail.* routes; the state lives in
// useMemberEmail.

import { useI18n } from "../i18n.tsx";
import type { MemberEmailEditor } from "../hooks/useMemberEmail.ts";
import { Data } from "./Data.tsx";
import {
  filledSecondaryBtn,
  dialogHint,
  dialogInput,
  dialogLabel,
  settingsSectionTitle,
} from "./dialog-styles.ts";

const lineStyle = { ...dialogHint, margin: "6px 0 0" } as const;

export function MemberEmailField({
  editor,
  pendingSignIn,
  disabled,
  readOnly = false,
  asField = false,
}: {
  editor: MemberEmailEditor;
  // The member never signed in: a save mails nothing.
  pendingSignIn: boolean;
  // The form saves.
  disabled: boolean;
  // A member on their own record: the address and its state, no input.
  readOnly?: boolean;
  // A field among the form's fields (You > General): the label, hint and
  // input width of Display name, not a section heading.
  asField?: boolean;
}) {
  const { t, rich } = useI18n();
  const { saved } = editor;
  const loading = !saved;
  // A non-breaking space holds the line's height until the email arrives.
  const state = !saved
    ? "\u00a0"
    : saved.email == null
      ? t("settings.memberEmail.none")
      : saved.confirmed
        ? t("settings.memberEmail.confirmed")
        : t("settings.memberEmail.unconfirmed");
  // Save mails a confirm link to a valid new address.
  const mails = !pendingSignIn && editor.dirty && editor.typed !== null;
  // The state stands out: orange until the member confirms, then green.
  const stateColor =
    saved?.email == null
      ? undefined
      : saved.confirmed
        ? "var(--green-text)"
        : "var(--orange-text)";
  // Shown always (no layout jump), live only for a clean, unconfirmed,
  // saved address.
  const canResend =
    !!saved?.email && !saved.confirmed && !editor.dirty && !editor.busy;
  return (
    <div data-member-email="" style={asField ? undefined : { marginTop: 18 }}>
      {asField ? (
        <label style={{ ...dialogLabel, marginTop: 12 }}>
          {t("settings.memberEmail.title")}{" "}
          <span style={dialogHint}>{t("settings.memberEmail.hint")}</span>
        </label>
      ) : (
        <>
          <h5 style={settingsSectionTitle}>
            {t("settings.memberEmail.title")}
          </h5>
          <p style={{ ...dialogHint, margin: "0 0 8px" }}>
            {t("settings.memberEmail.hint")}
          </p>
        </>
      )}
      {editor.loadFailed ? (
        <p style={{ ...dialogHint, margin: 0 }}>
          {t("settings.memberEmail.loadFailed")}
        </p>
      ) : readOnly ? (
        <p style={{ ...dialogHint, margin: 0 }} data-member-email-state="">
          {saved?.email ? `${saved.email} · ${state}` : state}
        </p>
      ) : (
        <>
          {/* Top to bottom: the address, its state, the last outcome, then
              "Send confirmation again" as the secondary action. Every line
              and the button always draw, so nothing moves while the email
              loads, on a keystroke or on a click. Dimmed while loading. */}
          <div style={{ opacity: loading ? 0.5 : 1 }}>
            <input
              type="email"
              value={editor.draft}
              onChange={(e) => editor.setDraft(e.target.value)}
              placeholder={t("settings.memberEmail.placeholder")}
              disabled={disabled || editor.busy || loading}
              style={{
                ...dialogInput,
                ...(asField && { maxWidth: 340 }),
              }}
            />
          </div>
          <p
            style={{
              ...lineStyle,
              ...(!mails && stateColor && { color: stateColor }),
            }}
            data-member-email-state=""
          >
            {mails && editor.typed
              ? rich("settings.memberEmail.willSend", {
                  email: <Data>{editor.typed}</Data>,
                })
              : state}
          </p>
          <p
            role="status"
            style={{
              ...lineStyle,
              // 13 px also when empty, so the first outcome moves nothing.
              fontSize: 13,
              color:
                editor.status?.ok === false
                  ? "var(--red-text)"
                  : "var(--text-primary)",
            }}
          >
            {!editor.status
              ? "\u00a0"
              : editor.status.sentTo
                ? rich("settings.memberEmail.sent", {
                    email: <Data>{editor.status.sentTo}</Data>,
                  })
                : editor.status.text}
          </p>
          {!pendingSignIn && (
            <button
              type="button"
              data-member-email-resend=""
              disabled={!canResend}
              onClick={() => void editor.resend()}
              style={{ ...filledSecondaryBtn, marginTop: 8 }}
            >
              {t("settings.memberEmail.sendAgain")}
            </button>
          )}
        </>
      )}
      {(editor.loadFailed || readOnly) && editor.status && (
        <p
          role="status"
          style={{
            ...lineStyle,
            color: editor.status.ok ? undefined : "var(--red-text)",
          }}
        >
          {editor.status.text}
        </p>
      )}
    </div>
  );
}
