// The sign-in to Gmail at Google, for the connect form, "New key" and "Sign in
// again" (task 1afcdfba). A web key leaves the page, and App brings the answer
// back (?gmailSignIn=<code>). A Desktop key opens Google beside the page: the
// browser there stops on an address that does not open, and the member pastes
// it here.

import { useState } from "react";
import { apiFetch, ApiError } from "../api.ts";
import { sentenceGap, useI18n } from "../i18n.tsx";
import { useAppState, useDispatch } from "../store.tsx";
import type { PlainMessageKey } from "../../shared/i18n/translate.ts";
import {
  GMAIL_SIGN_IN_ERRORS,
  type GmailKeyType,
  type GmailSignInError,
  type GmailSignInReq,
  type GmailSignInRes,
  type GmailStatus,
  type GmailWriteMode,
} from "../../shared/gmail.ts";
import {
  clearGmailNote,
  writeGmailNote,
  type GmailChoice,
  type GmailKey,
  type GmailNote,
} from "./gmail-setup.ts";
import { Btn, Field, errorText, hintText, input } from "./kit.tsx";

const SIGN_IN_ERROR: Record<GmailSignInError, PlainMessageKey> = {
  expired: "integrations.gmail.error.expired",
  refused: "integrations.gmail.error.refused",
  wrong_account: "integrations.gmail.error.wrongAccount",
  no_access: "integrations.gmail.error.noAccess",
  key_refused: "integrations.gmail.error.keyRefused",
  admin_policy: "integrations.gmail.error.adminPolicy",
  check_failed: "integrations.gmail.error.checkFailed",
};

// How a try failed: as Google's sign-in ended, or before or after it.
type Failure =
  | GmailSignInError
  // The values are no key, or the address is not the one of a sign-in.
  | "bad_key"
  | "bad_address"
  // The stored key needs an https address, and the office has none now.
  | "no_https"
  | "failed";

const OTHER_ERROR: Record<
  Exclude<Failure, GmailSignInError>,
  PlainMessageKey
> = {
  bad_key: "integrations.gmail.error.badKey",
  bad_address: "integrations.gmail.error.badAddress",
  no_https: "integrations.gmail.error.noHttps",
  failed: "integrations.whatsapp.error.failed",
};

const isSignInError = (error: Failure): error is GmailSignInError =>
  GMAIL_SIGN_IN_ERRORS.some((e) => e === error);

export function GmailSignInFailure({
  error,
  fileAgain,
}: {
  error: Failure;
  // The page is new after the trip to Google, and the key is gone with it.
  fileAgain?: boolean;
}) {
  const { t, language } = useI18n();
  const signIn = isSignInError(error);
  return (
    <p
      role="alert"
      {...(signIn ? { "data-gmail-sign-in-error": error } : {})}
      style={{ ...errorText, margin: "10px 0 0" }}
    >
      {t(signIn ? SIGN_IN_ERROR[error] : OTHER_ERROR[error])}
      {/* A key that Google refused is no use again. */}
      {fileAgain &&
        error !== "key_refused" &&
        `${sentenceGap(language)}${t("integrations.gmail.error.fileAgain")}`}
    </p>
  );
}

export type SignInStep =
  | { step: "idle" }
  | { step: "starting" }
  // Google is open in another tab, at `url`.
  | { step: "pasting"; url: string }
  | { step: "finishing"; url: string };

// What a sign-in is for, when it is for more than a mailbox that reads:
//   choice - step 3, for the page that comes back
//   route  - the permission of this mode, for one route. It saves the route and
//            gives its id, or null when that failed: then no sign-in starts.
export type SignInFor =
  | { choice: GmailChoice }
  | { route: () => Promise<string | null>; mode: GmailWriteMode };

export interface GmailSignIn {
  now: SignInStep;
  // It waits for the office.
  busy: boolean;
  error: Failure | null;
  // `key` null: with the stored one. To call in the click itself.
  start(
    keyType: GmailKeyType,
    key: GmailKey | null,
    wanted?: SignInFor,
  ): Promise<void>;
  // Sends the address. `connected` runs before the sign-in counts as ended.
  finish(
    address: string,
    connected: (gmail: GmailStatus) => Promise<void>,
  ): Promise<void>;
  // The form closed.
  reset(): void;
}

// `onStart`: a new try begins, and what the page says of an old one goes.
export function useGmailSignIn(onStart?: () => void): GmailSignIn {
  const { sessionContext } = useAppState();
  const dispatch = useDispatch();
  const [now, setNow] = useState<SignInStep>({ step: "idle" });
  const [error, setError] = useState<Failure | null>(null);

  return {
    now,
    busy: now.step === "starting" || now.step === "finishing",
    error,
    reset() {
      setNow({ step: "idle" });
      setError(null);
    },
    async start(keyType, key, wanted) {
      // A browser blocks a tab that opens after an await.
      const tab =
        keyType === "desktop" ? window.open("about:blank", "_blank") : null;
      onStart?.();
      setNow({ step: "starting" });
      setError(null);
      const note: GmailNote | null = !wanted
        ? null
        : "choice" in wanted
          ? wanted.choice
          : { replies: wanted.mode };
      try {
        const req: GmailSignInReq = { ...key };
        if (wanted && "route" in wanted) {
          const routeId = await wanted.route();
          if (routeId === null) {
            tab?.close();
            setNow({ step: "idle" });
            return;
          }
          req.replies = { mode: wanted.mode, routeId };
        } else if (note && note.replies !== "read")
          req.replies = { mode: note.replies };
        const { url } = await apiFetch<GmailSignInRes>(
          "POST",
          "/api/gmail/sign-in",
          req,
        );
        if (keyType === "desktop") {
          if (tab) {
            tab.location.href = url;
            tab.opener = null;
          }
          setNow({ step: "pasting", url });
          return;
        }
        if (note && sessionContext) writeGmailNote(sessionContext.userId, note);
        else clearGmailNote();
        setNow({ step: "idle" });
        window.location.assign(url);
      } catch (caught) {
        tab?.close();
        const code = caught instanceof ApiError ? caught.code : "";
        setNow({ step: "idle" });
        setError(
          code === "invalid_request"
            ? "bad_key"
            : code === "gmail_no_https"
              ? "no_https"
              : "failed",
        );
      }
    },
    async finish(address, connected) {
      if (now.step !== "pasting") return;
      const { url } = now;
      setNow({ step: "finishing", url });
      setError(null);
      try {
        const gmail = await apiFetch<GmailStatus>(
          "POST",
          "/api/gmail/sign-in/finish",
          { address },
        );
        dispatch({ type: "gmail_status", gmail });
        await connected(gmail);
        setNow({ step: "idle" });
      } catch (caught) {
        const reason =
          caught instanceof ApiError ? caught.detail?.reason : undefined;
        const ended = GMAIL_SIGN_IN_ERRORS.find((e) => e === reason);
        // Google's answer counts once: the next try starts again. An address
        // that is none leaves the sign-in open.
        setNow(ended ? { step: "idle" } : { step: "pasting", url });
        setError(
          ended ??
            (caught instanceof ApiError && caught.code === "invalid_request"
              ? "bad_address"
              : "failed"),
        );
      }
    },
  };
}

// What a Desktop key needs after Google opened: the link, for a browser that
// blocked the tab, and the field for the address.
export function GmailPasteAddress({
  signIn,
  connected,
}: {
  signIn: GmailSignIn;
  connected: (gmail: GmailStatus) => Promise<void>;
}) {
  const { t } = useI18n();
  const [address, setAddress] = useState("");
  const { now } = signIn;
  if (now.step !== "pasting" && now.step !== "finishing") return null;
  const busy = now.step === "finishing";
  const ready = address.trim() !== "" && !busy;
  const send = () => {
    // It holds Google's code: gone after each try.
    setAddress("");
    void signIn.finish(address.trim(), connected);
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) send();
      }}
      style={{ marginTop: 12 }}
    >
      <p style={{ ...hintText, margin: "0 0 8px" }}>
        {t("integrations.gmail.paste.steps")}
      </p>
      <Btn small href={now.url} data-gmail-sign-in-link="">
        {t("integrations.gmail.paste.open")}
      </Btn>
      <Field label={t("integrations.gmail.paste.address")}>
        <input
          name="gmailAddress"
          autoComplete="off"
          spellCheck={false}
          placeholder="http://127.0.0.1:…"
          value={address}
          disabled={busy}
          onChange={(e) => setAddress(e.target.value)}
          style={input}
        />
      </Field>
      <div
        style={{ display: "flex", justifyContent: "flex-end", marginTop: 10 }}
      >
        <Btn
          kind="primary"
          disabled={!ready}
          onClick={send}
          data-gmail-finish=""
        >
          {t("integrations.gmail.connect")}
        </Btn>
      </div>
    </form>
  );
}
