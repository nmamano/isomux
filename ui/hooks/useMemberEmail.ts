// A member's sign-in email as a field of the member form (task 2f39f146):
// loads GET /api/users/<name>/email, holds the draft, and the form's Save
// writes it (PUT, or DELETE for an empty field). Server side: the
// memberEmail.* routes.

import { useEffect, useRef, useState } from "react";
import { apiFetch, ApiError } from "../api.ts";
import { useI18n } from "../i18n.tsx";
import type {
  MemberEmailRes,
  MemberEmailSetRes,
} from "../../shared/contract-shapes.ts";
import { normalizeEmail } from "../../shared/member-email.ts";
import { takeMemberEmailNotice } from "../member-email-notice.ts";

export type MemberEmailSaveResult =
  { ok: true } | { ok: false; message: string };

export interface MemberEmailEditor {
  saved: MemberEmailRes | null;
  loadFailed: boolean;
  draft: string;
  setDraft: (v: string) => void;
  dirty: boolean;
  // The draft as an address, or null when it is empty or not one address.
  typed: string | null;
  // The draft back to the saved address.
  reset: () => void;
  // Write the draft when loaded and dirty; a no-op success otherwise. Never
  // throws. On a refusal the saved state is read again (a mail failure
  // comes after the server stored the address); the draft stays.
  save: () => Promise<MemberEmailSaveResult>;
  // Mail the confirm link to the saved address again. Never writes the
  // draft.
  resend: () => Promise<void>;
  busy: boolean;
  // The last save's or resend's outcome, for the section's status line. A
  // refused save is the caller's to show.
  status: { ok: boolean; text: string } | null;
}

export function useMemberEmail(
  username: string,
  enabled: boolean,
): MemberEmailEditor {
  const { t } = useI18n();
  const path = `/api/users/${encodeURIComponent(username)}/email`;
  const [saved, setSaved] = useState<MemberEmailRes | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(
    null,
  );
  // The path the answers belong to: an answer for another path (a rename
  // moved the member, or the panel left) is dropped.
  const live = useRef<string | null>(null);
  // The saved address as of the last answer, for reset() right after a save
  // in the same event.
  const savedRef = useRef<MemberEmailRes | null>(null);

  function take(res: MemberEmailRes, alsoDraft: boolean) {
    savedRef.current = res;
    setSaved(res);
    if (alsoDraft) setDraft(res.email ?? "");
  }

  useEffect(() => {
    // Reset first, so a rename never shows the old name's address.
    /* eslint-disable react-hooks/set-state-in-effect */
    savedRef.current = null;
    setSaved(null);
    setDraft("");
    setLoadFailed(false);
    setStatus(null);
    /* eslint-enable react-hooks/set-state-in-effect */
    if (!enabled) {
      live.current = null;
      return;
    }
    live.current = path;
    // The New member form created this member but could not save the email
    // (task 3be8a01f part 3): the field opens with the typed address, unsaved,
    // and the reason under it. Or it saved the email but the sign-in mail was
    // refused (part 4): the saved address and the reason. Or it was sent
    // (task bf9d3b4c): the saved address and a success line naming it.
    const notice = takeMemberEmailNotice(username);
    apiFetch<MemberEmailRes>("GET", path)
      .then((res) => {
        if (live.current !== path) return;
        const unsaved = notice?.kind === "unsaved" ? notice : null;
        take(res, !unsaved);
        if (unsaved) setDraft(unsaved.email);
        if (notice?.kind === "mailed")
          setStatus({ ok: true, text: notice.text });
        // Saved, but the sign-in mail was refused (part 4): the reason only.
        else if (notice) setStatus({ ok: false, text: notice.error });
      })
      .catch(() => {
        if (live.current === path) setLoadFailed(true);
      });
    return () => {
      live.current = null;
    };
  }, [path, username, enabled]);

  const typed = normalizeEmail(draft);
  const savedEmail = saved?.email ?? "";
  const dirty =
    saved !== null &&
    (typed !== null ? typed !== savedEmail : draft.trim() !== savedEmail);

  async function reread(at: string) {
    try {
      const res = await apiFetch<MemberEmailRes>("GET", at);
      if (live.current === at) take(res, false);
    } catch {
      // The shown state stays; the next load reads it.
    }
  }

  // Write `next`: an empty one removes the address.
  async function write(next: string): Promise<MemberEmailSaveResult> {
    const at = path;
    setBusy(true);
    setStatus(null);
    try {
      if (next === "") {
        await apiFetch<void>("DELETE", at);
        if (live.current === at) {
          take({ email: null, confirmed: false }, true);
          setStatus({ ok: true, text: t("settings.memberEmail.removed") });
        }
      } else {
        const res = await apiFetch<MemberEmailSetRes>("PUT", at, {
          email: next,
        });
        if (live.current === at) {
          take({ email: res.email, confirmed: res.confirmed }, true);
          setStatus({
            ok: true,
            text:
              res.mailed === "confirm"
                ? t("settings.memberEmail.sent", {
                    email: res.email ?? next,
                  })
                : t("settings.memberEmail.saved"),
          });
        }
      }
      return { ok: true };
    } catch (e) {
      await reread(at);
      return {
        ok: false,
        message: e instanceof ApiError ? e.message : t("common.saveFailed"),
      };
    } finally {
      setBusy(false);
    }
  }

  const save = () =>
    dirty ? write(draft.trim()) : Promise.resolve({ ok: true } as const);

  async function resend() {
    const email = saved?.email;
    if (!email) return;
    const at = path;
    setBusy(true);
    setStatus(null);
    try {
      const res = await apiFetch<MemberEmailSetRes>("PUT", at, { email });
      if (live.current !== at) return;
      take({ email: res.email, confirmed: res.confirmed }, false);
      setStatus({
        ok: true,
        text:
          res.mailed === "confirm"
            ? t("settings.memberEmail.sent", { email: res.email ?? email })
            : t("settings.memberEmail.saved"),
      });
    } catch (e) {
      if (live.current === at)
        setStatus({
          ok: false,
          text: e instanceof ApiError ? e.message : t("common.saveFailed"),
        });
    } finally {
      setBusy(false);
    }
  }

  return {
    saved,
    loadFailed,
    draft,
    setDraft,
    dirty,
    typed,
    reset: () => setDraft(savedRef.current?.email ?? ""),
    save,
    resend,
    busy,
    status,
  };
}
