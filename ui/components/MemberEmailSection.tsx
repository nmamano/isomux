// A member's sign-in email (task 3be8a01f): an office owner sets, changes or
// removes it; the member sees their own, read only. For a member who signed
// in before, a save mails a confirmation link to the address, so the save
// shows the address back first. Server side: the memberEmail.* routes.

import { useEffect, useRef, useState } from "react";
import { apiFetch, ApiError } from "../api.ts";
import { useI18n } from "../i18n.tsx";
import { useConfirmStep } from "../hooks/useConfirmStep.ts";
import type {
  MemberEmailRes,
  MemberEmailSetRes,
} from "../../shared/contract-shapes.ts";
import { normalizeEmail } from "../../shared/member-email.ts";
import {
  armedConfirmLook,
  cardActionBtn,
  dialogHint,
  dialogInput,
  dialogSaveBtn,
  settingsSectionTitle,
} from "./dialog-styles.ts";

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
  const path = `/api/users/${encodeURIComponent(username)}/email`;
  const [saved, setSaved] = useState<MemberEmailRes | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(
    null,
  );
  const mounted = useRef(true);
  const step = useConfirmStep();

  useEffect(() => {
    mounted.current = true;
    apiFetch<MemberEmailRes>("GET", path)
      .then((res) => {
        if (!mounted.current) return;
        setSaved(res);
        setDraft(res.email ?? "");
      })
      .catch(() => {
        if (mounted.current) setLoadFailed(true);
      });
    return () => {
      mounted.current = false;
    };
  }, [path]);

  async function run(work: () => Promise<string>) {
    setBusy(true);
    setStatus(null);
    try {
      const text = await work();
      if (mounted.current) setStatus({ ok: true, text });
    } catch (e) {
      if (mounted.current)
        setStatus({
          ok: false,
          text: e instanceof ApiError ? e.message : t("common.saveFailed"),
        });
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  const put = (email: string) =>
    run(async () => {
      const res = await apiFetch<MemberEmailSetRes>("PUT", path, { email });
      if (mounted.current) {
        setSaved(res);
        setDraft(res.email ?? "");
      }
      return res.mailed === "confirm"
        ? t("settings.memberEmail.sent", { email: res.email ?? email })
        : t("settings.memberEmail.saved");
    });

  const remove = () =>
    run(async () => {
      await apiFetch<void>("DELETE", path);
      if (mounted.current) {
        setSaved({ email: null, confirmed: false });
        setDraft("");
      }
      return t("settings.memberEmail.removed");
    });

  const typed = normalizeEmail(draft);
  const changed = typed !== null && typed !== saved?.email;
  const mailsOnSave = !pendingSignIn;

  const loading = !saved;
  // A non-breaking space holds the line's height until the email arrives.
  const state = !saved
    ? "\u00a0"
    : saved.email == null
      ? t("settings.memberEmail.none")
      : saved.confirmed
        ? t("settings.memberEmail.confirmed")
        : t("settings.memberEmail.unconfirmed");

  return (
    <div data-member-email="" style={{ marginTop: 18 }}>
      <h5 style={settingsSectionTitle}>{t("settings.memberEmail.title")}</h5>
      {loadFailed ? (
        <p style={dialogHint}>{t("settings.memberEmail.loadFailed")}</p>
      ) : !canEdit ? (
        <p style={dialogHint} data-member-email-state="">
          {saved?.email ? `${saved.email} · ${state}` : state}
        </p>
      ) : (
        <>
          {/* One row, so the Remove and Send again buttons that show after
              the load add no line. Disabled and dimmed while loading. */}
          <div
            style={{
              display: "flex",
              gap: 8,
              flexWrap: "wrap",
              alignItems: "center",
              opacity: loading ? 0.5 : 1,
            }}
          >
            <input
              type="email"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={t("settings.memberEmail.placeholder")}
              disabled={busy || loading}
              style={{ ...dialogInput, flex: "1 1 220px", width: "auto" }}
            />
            <button
              {...step.bind("save")}
              type="button"
              disabled={busy || loading || !changed}
              onClick={() =>
                step.confirm("save", () => typed && void put(typed))
              }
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
              <button
                type="button"
                data-member-email-resend=""
                disabled={busy}
                onClick={() => saved.email && void put(saved.email)}
                style={cardActionBtn}
              >
                {t("settings.memberEmail.sendAgain")}
              </button>
            )}
            {saved?.email && (
              <button
                {...step.bind("remove")}
                type="button"
                disabled={busy}
                onClick={() => step.confirm("remove", () => void remove())}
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
          </div>
          <p style={dialogHint} data-member-email-state="">
            {state}
          </p>
        </>
      )}
      {status && (
        <p
          role="status"
          style={{
            ...dialogHint,
            color: status.ok ? undefined : "var(--red-text)",
          }}
        >
          {status.text}
        </p>
      )}
    </div>
  );
}
