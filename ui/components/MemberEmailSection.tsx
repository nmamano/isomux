// A member's sign-in email (task 3be8a01f): an office owner sets, changes or
// removes it; the member sees their own, read only. For a member who signed
// in before, a save mails a confirmation link to the address. Server side:
// the memberEmail.* routes; the state lives in useMemberEmail.
//
// Two places: in the member form (MemberEmailField) the form's one Save
// writes the email and an emptied field removes it (task 2f39f146); on the
// Sign-in links page (MemberEmailSection), which has no form Save, the
// section saves and removes on its own.

import { useState } from "react";
import { useI18n } from "../i18n.tsx";
import { useConfirmStep } from "../hooks/useConfirmStep.ts";
import {
  useMemberEmail,
  type MemberEmailEditor,
  type MemberEmailSaveResult,
} from "../hooks/useMemberEmail.ts";
import {
  armedConfirmLook,
  cardActionBtn,
  dialogHint,
  dialogInput,
  dialogSaveBtn,
  settingsSectionTitle,
} from "./dialog-styles.ts";

// The saved address's state line.
function useStateLine(editor: MemberEmailEditor): string {
  const { t } = useI18n();
  const { saved } = editor;
  // A non-breaking space holds the line's height until the email arrives.
  return !saved
    ? "\u00a0"
    : saved.email == null
      ? t("settings.memberEmail.none")
      : saved.confirmed
        ? t("settings.memberEmail.confirmed")
        : t("settings.memberEmail.unconfirmed");
}

function StatusLine({
  status,
}: {
  status: { ok: boolean; text: string } | null;
}) {
  if (!status) return null;
  return (
    <p
      role="status"
      style={{
        ...dialogHint,
        color: status.ok ? undefined : "var(--red-text)",
      }}
    >
      {status.text}
    </p>
  );
}

function EmailInput({
  editor,
  disabled,
}: {
  editor: MemberEmailEditor;
  disabled: boolean;
}) {
  const { t } = useI18n();
  return (
    <input
      type="email"
      value={editor.draft}
      onChange={(e) => editor.setDraft(e.target.value)}
      placeholder={t("settings.memberEmail.placeholder")}
      disabled={disabled}
      style={{ ...dialogInput, flex: "1 1 220px", width: "auto" }}
    />
  );
}

// One row, so the buttons that show after the load add no line. Dimmed
// while loading.
function Row({
  loading,
  children,
}: {
  loading: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      style={{
        display: "flex",
        gap: 8,
        flexWrap: "wrap",
        alignItems: "center",
        opacity: loading ? 0.5 : 1,
      }}
    >
      {children}
    </div>
  );
}

function ResendButton({ editor }: { editor: MemberEmailEditor }) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      data-member-email-resend=""
      disabled={editor.busy}
      onClick={() => void editor.resend()}
      style={cardActionBtn}
    >
      {t("settings.memberEmail.sendAgain")}
    </button>
  );
}

// The member form's Sign-in part (an owner on another member): the form's
// Save writes the editor (UserEditPanel).
export function MemberEmailField({
  editor,
  pendingSignIn,
  disabled,
}: {
  editor: MemberEmailEditor;
  // The member never signed in: a save mails nothing.
  pendingSignIn: boolean;
  // The form saves.
  disabled: boolean;
}) {
  const { t } = useI18n();
  const state = useStateLine(editor);
  const { saved } = editor;
  const loading = !saved;
  // Save mails a confirm link to a valid new address.
  const mails = !pendingSignIn && editor.dirty && editor.typed !== null;
  return (
    <div data-member-email="" style={{ marginTop: 18 }}>
      <h5 style={settingsSectionTitle}>{t("settings.memberEmail.title")}</h5>
      {editor.loadFailed ? (
        <p style={dialogHint}>{t("settings.memberEmail.loadFailed")}</p>
      ) : (
        <>
          <Row loading={loading}>
            <EmailInput
              editor={editor}
              disabled={disabled || editor.busy || loading}
            />
            {saved?.email &&
              !pendingSignIn &&
              !saved.confirmed &&
              !editor.dirty && <ResendButton editor={editor} />}
          </Row>
          <p style={dialogHint} data-member-email-state="">
            {mails && editor.typed
              ? t("settings.memberEmail.willSend", { email: editor.typed })
              : state}
          </p>
        </>
      )}
      <StatusLine status={editor.status} />
    </div>
  );
}

// The Sign-in links page: your own email. An owner edits it there, with
// its own Save and Remove; anyone else reads it.
export function MemberEmailSection({
  username,
  canEdit,
  pendingSignIn,
}: {
  username: string;
  // An office owner: edit. Anyone else reads their own.
  canEdit: boolean;
  // The member never signed in: a save mails nothing.
  pendingSignIn: boolean;
}) {
  const { t } = useI18n();
  const editor = useMemberEmail(username, true);
  const step = useConfirmStep();
  const state = useStateLine(editor);
  const [refusal, setRefusal] = useState<string | null>(null);
  const { saved, typed, busy } = editor;
  const changed = typed !== null && typed !== saved?.email;
  const mailsOnSave = !pendingSignIn;
  const loading = !saved;

  const run = async (work: () => Promise<MemberEmailSaveResult>) => {
    setRefusal(null);
    const r = await work();
    if (!r.ok) setRefusal(r.message);
  };

  return (
    <div data-member-email="" style={{ marginTop: 18 }}>
      <h5 style={settingsSectionTitle}>{t("settings.memberEmail.title")}</h5>
      {editor.loadFailed ? (
        <p style={dialogHint}>{t("settings.memberEmail.loadFailed")}</p>
      ) : !canEdit ? (
        <p style={dialogHint} data-member-email-state="">
          {saved?.email ? `${saved.email} · ${state}` : state}
        </p>
      ) : (
        <>
          <Row loading={loading}>
            <EmailInput editor={editor} disabled={busy || loading} />
            <button
              {...step.bind("save")}
              type="button"
              disabled={busy || loading || !changed}
              onClick={() => step.confirm("save", () => void run(editor.save))}
              style={{
                ...dialogSaveBtn,
                ...(step.armed === "save" ? armedConfirmLook : {}),
              }}
            >
              {step.armed === "save" && typed
                ? mailsOnSave
                  ? t("settings.memberEmail.confirmSend", { email: typed })
                  : t("settings.memberEmail.confirmSave", { email: typed })
                : t("common.save")}
            </button>
            {saved?.email && mailsOnSave && !saved.confirmed && (
              <ResendButton editor={editor} />
            )}
            {saved?.email && (
              <button
                {...step.bind("remove")}
                type="button"
                disabled={busy}
                onClick={() =>
                  step.confirm("remove", () => void run(editor.remove))
                }
                style={{
                  ...cardActionBtn,
                  ...(step.armed === "remove" ? armedConfirmLook : {}),
                }}
              >
                {t(
                  step.armed === "remove"
                    ? "common.confirmQuestion"
                    : "settings.memberEmail.remove",
                )}
              </button>
            )}
          </Row>
          <p style={dialogHint} data-member-email-state="">
            {state}
          </p>
        </>
      )}
      <StatusLine
        status={refusal ? { ok: false, text: refusal } : editor.status}
      />
    </div>
  );
}
