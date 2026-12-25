"use client";

import { useEffect, useRef, useState } from "react";
import type { ServerKeyView } from "../../customer-key-state";
import type { SupportedLanguageCode } from "../lib/i18n/languages";
import type { PlainMessageKey } from "../lib/i18n/translate";
import { refusalText } from "../lib/i18n/refusal-text";
import { webTranslatorFor } from "../lib/i18n/rich";
import { SUPPORT_EMAIL } from "../lib/support-email";
import {
  generateServerAdministratorKey,
  type ServerAdministratorKey,
} from "./server-administrator-key";
import { ServerKeyBox } from "./server-key-box";

type CardError =
  | { kind: "key"; key: PlainMessageKey }
  | { kind: "refusal"; code: unknown; reason: string };

/** Whose key the office has, as far as this page knows. */
type Owner = "unknown" | "this-page" | "another-page";

/** What the customer has done with this page's key. A reload makes a new key,
 * so "I saved it" stays off until they have taken this one. */
type KeyStep = "untaken" | "taken" | "confirmed";

/**
 * The office page's step for the server administrator key.
 *
 * The browser makes the pair once, when the page first needs a key, and keeps
 * it: a poll or a failed send never makes a second one, because the customer
 * may already have downloaded the first. A page whose own pair is not the
 * saved one says that its file does not work.
 */
export function ServerKeyCard({
  language,
  instanceId,
  officeName,
  serverKey,
  onSaved,
}: {
  language: SupportedLanguageCode;
  instanceId: string;
  officeName: string;
  serverKey: ServerKeyView;
  /** The save is confirmed: read the office again now. */
  onSaved: () => void;
}): React.ReactNode {
  const i18n = webTranslatorFor(language);
  const { t, rich } = i18n;
  const [pair, setPair] = useState<ServerAdministratorKey | null>(null);
  const [keyStep, setKeyStep] = useState<KeyStep>("untaken");
  const [sending, setSending] = useState(false);
  /** A send that got no clear answer: the key may be saved. */
  const [unsure, setUnsure] = useState(false);
  const [owner, setOwner] = useState<Owner>("unknown");
  const [error, setError] = useState<CardError | null>(null);
  const making = useRef(false);

  const { state } = serverKey;
  const officeHasKey = state === "installing" || state === "installed";

  useEffect(() => {
    if (state !== "needed" || making.current) return;
    making.current = true;
    void Promise.resolve().then(async () => {
      try {
        if (!window.isSecureContext || !globalThis.crypto?.subtle)
          throw new Error("this page cannot make a key");
        setPair(await generateServerAdministratorKey());
      } catch {
        setError({ kind: "key", key: "signup.cryptoError" });
      }
    });
  }, [state]);

  async function send(key: ServerAdministratorKey): Promise<void> {
    setSending(true);
    setError(null);
    try {
      const response = await fetch("/api/server-key", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ instanceId, publicKey: key.publicKey }),
      });
      const answer = (await response.json().catch(() => null)) as {
        ok?: unknown;
        code?: unknown;
        reason?: unknown;
      } | null;
      if (answer?.ok === true) {
        setUnsure(false);
        setOwner("this-page");
        onSaved();
      } else if (answer?.code === "key_already_saved") {
        setUnsure(false);
        setOwner("another-page");
        onSaved();
      } else if (typeof answer?.reason === "string") {
        setUnsure(false);
        setError({
          kind: "refusal",
          code: answer.code,
          reason: answer.reason,
        });
      } else {
        setUnsure(true);
        setError({ kind: "key", key: "serverKey.failed" });
      }
    } catch {
      setUnsure(true);
      setError({ kind: "key", key: "serverKey.failed" });
    } finally {
      setSending(false);
    }
  }

  // The office has a key and this page does not know whether its own send
  // landed. The same key again is safe, and its answer says so. Each poll
  // brings a new view, so an unanswered question is asked again.
  useEffect(() => {
    if (!officeHasKey || !pair || !unsure || sending || owner !== "unknown")
      return;
    void Promise.resolve().then(() => send(pair));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverKey]);

  if (state === "none") return null;

  const foreign =
    owner === "another-page" ||
    (officeHasKey &&
      owner === "unknown" &&
      pair !== null &&
      !unsure &&
      !sending);
  const shown =
    state === "needed" && owner !== "unknown" ? "installing" : state;
  // The date format the rest of the office page uses.
  const deadline =
    serverKey.deadline === null
      ? null
      : new Date(serverKey.deadline).toISOString().slice(0, 10);

  return (
    <section
      className="card server-key-card"
      data-testid="server-key"
      data-key-state={state}
    >
      <h2>{t(shown === "needed" ? "signup.keyLabel" : "serverKey.heading")}</h2>
      {foreign && (
        <p className="callout callout-danger" data-testid="server-key-foreign">
          {t("serverKey.foreign")}
        </p>
      )}
      {shown === "needed" && (
        <>
          <p className="note">{t("signup.keyNote")}</p>
          <p className="note">
            {rich("signup.keyHowTo", {
              label: (chunk) => <strong>{chunk}</strong>,
            })}
          </p>
          <ServerKeyBox
            language={language}
            officeName={officeName}
            privateKey={pair?.privateKey ?? null}
            taken={keyStep !== "untaken"}
            onTaken={() =>
              setKeyStep((step) => (step === "untaken" ? "taken" : step))
            }
            saved={keyStep === "confirmed"}
            onSavedChange={(saved) => setKeyStep(saved ? "confirmed" : "taken")}
            onCopyFailed={() =>
              setError({ kind: "key", key: "signup.clipboardError" })
            }
          />
          {error && (
            <p
              className="callout callout-danger"
              data-testid="server-key-error"
              role="alert"
            >
              {error.kind === "key"
                ? t(error.key)
                : refusalText(i18n, "request", error.code, error.reason)}
            </p>
          )}
          <p className="action">
            <button
              className="btn-primary"
              type="button"
              data-testid="server-key-save"
              disabled={!pair || keyStep !== "confirmed" || sending}
              // Without it, Firefox keeps the button active after a reload. A
              // spread, because React's button type does not have it.
              {...{ autoComplete: "off" }}
              onClick={() => pair && void send(pair)}
            >
              {t(sending ? "serverKey.saving" : "serverKey.save")}
            </button>
            <span>{t("serverKey.once")}</span>
          </p>
          {deadline && (
            <p className="note" data-testid="server-key-deadline">
              {t("serverKey.deadline", { date: deadline })}
            </p>
          )}
        </>
      )}
      {!foreign && shown === "installing" && <p>{t("serverKey.installing")}</p>}
      {!foreign && shown === "installed" && <p>{t("serverKey.installed")}</p>}
      {shown === "missed" && (
        <p>
          {rich("serverKey.missed", {
            address: SUPPORT_EMAIL,
            mail: (chunk) => <a href={`mailto:${SUPPORT_EMAIL}`}>{chunk}</a>,
          })}
        </p>
      )}
    </section>
  );
}
