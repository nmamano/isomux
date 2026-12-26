// Settings -> Office -> Sign-in -> Email sign-in (task 3be8a01f part 3): the
// office switch for the email field on the sign-in page. It turns on only
// with mail set up, a configured Public URL and the owner's own confirmed
// address; the server says which is missing. A change saves at once.
// Server side: the emailSignIn.* routes.

import { useEffect, useRef, useState } from "react";
import { apiFetch, ApiError } from "../api.ts";
import { useI18n } from "../i18n.tsx";
import type {
  EmailSignInBlockerWire,
  EmailSignInReq,
  EmailSignInWire,
} from "../../shared/contract-shapes.ts";
import { cardStyle, hint, subsectionHeader } from "./access-shared.tsx";
import { SavedMarkRow, useSavedMark } from "./SavedMark.tsx";

const BLOCKER_KEYS = {
  mail_not_set_up: "settings.emailSignIn.needsMail",
  public_url_needed: "settings.emailSignIn.needsPublicUrl",
  own_email_unconfirmed: "settings.emailSignIn.needsOwnEmail",
} as const satisfies Record<EmailSignInBlockerWire, string>;

function isEmailSignInWire(v: unknown): v is EmailSignInWire {
  if (!v || typeof v !== "object") return false;
  const s = v as Record<string, unknown>;
  return (
    typeof s.enabled === "boolean" &&
    typeof s.live === "boolean" &&
    Array.isArray(s.blockers) &&
    s.blockers.every((b) => typeof b === "string" && b in BLOCKER_KEYS)
  );
}

export function EmailSignInCard() {
  const { t } = useI18n();
  const [state, setState] = useState<EmailSignInWire | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const mark = useSavedMark();
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    apiFetch<unknown>("GET", "/api/email-sign-in")
      .then((s) => {
        if (!mounted.current) return;
        if (isEmailSignInWire(s)) setState(s);
        else setLoadFailed(true);
      })
      .catch(() => {
        if (mounted.current) setLoadFailed(true);
      });
    return () => {
      mounted.current = false;
    };
  }, []);

  async function save(change: EmailSignInReq) {
    setBusy(true);
    mark.clear();
    try {
      const next = await apiFetch<EmailSignInWire>(
        "PUT",
        "/api/email-sign-in",
        change,
      );
      if (mounted.current && isEmailSignInWire(next)) {
        setState(next);
        mark.saved();
      }
    } catch (e) {
      if (mounted.current)
        mark.failed(e instanceof ApiError ? e.message : t("common.saveFailed"));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  const loaded = !!state;
  // Off with something missing: it cannot turn on. Turning off always works.
  const blocked = !!state && !state.enabled && state.blockers.length > 0;
  // One line under the switch, always there, so nothing moves.
  const line = loadFailed
    ? t("settings.emailSignIn.loadFailed")
    : blocked
      ? t(BLOCKER_KEYS[state.blockers[0]])
      : state?.enabled && !state.live
        ? t("settings.emailSignIn.notLive")
        : "\u00a0";

  return (
    <div
      style={{ ...cardStyle, marginTop: 12 }}
      aria-busy={!loaded && !loadFailed}
      data-email-sign-in=""
    >
      <h5 style={{ ...subsectionHeader, margin: "0 0 6px" }}>
        {t("settings.emailSignIn.title")}
      </h5>
      <p style={hint}>{t("settings.emailSignIn.hint")}</p>
      <SavedMarkRow state={mark.state} style={{ marginTop: 8 }}>
        <label style={{ display: "flex", gap: 6, fontSize: 12 }}>
          <input
            type="checkbox"
            // Unknown until the setting arrives: never a real "off".
            ref={(box) => {
              if (box) box.indeterminate = !loaded;
            }}
            disabled={!loaded || busy || blocked}
            checked={!!state?.enabled}
            onChange={(e) => void save({ enabled: e.target.checked })}
          />
          <span style={{ opacity: !loaded || blocked ? 0.5 : 1 }}>
            {t("settings.emailSignIn.enable")}
          </span>
        </label>
      </SavedMarkRow>
      <p
        style={loadFailed ? { ...hint, color: "var(--red-text)" } : hint}
        data-email-sign-in-line=""
      >
        {line}
      </p>
    </div>
  );
}
