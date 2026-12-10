"use client";

import { useState } from "react";
import type { SupportedLanguageCode } from "../../lib/i18n/languages";
import { translatorFor, type Translator } from "../../lib/i18n/translate";
import { SIGNIN_LINK_TTL_MS } from "../../lib/signin-link-payload";
import type { AppGrantView } from "../../../app-access";

/** The account page's body. The routes it posts to are in
 * lib/account-email-request.server.ts. */
export function AccountView({
  language,
  email,
  google,
  apps = [],
}: {
  language: SupportedLanguageCode;
  email: string;
  google: boolean;
  apps?: AppGrantView[];
}) {
  const { t } = translatorFor(language);
  return (
    <main lang={language}>
      <h1>{t("account.heading")}</h1>
      <ChangeEmail t={t} email={email} />
      {google && <GoogleSignIn t={t} email={email} />}
      {apps.length > 0 && (
        <AppsWithAccess t={t} language={language} apps={apps} />
      )}
    </main>
  );
}

function ChangeEmail({ t, email }: { t: Translator["t"]; email: string }) {
  const [newEmail, setNewEmail] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function request() {
    setBusy(true);
    setRefusal(null);
    try {
      const response = await fetch("/api/account/email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: newEmail }),
      });
      if (response.status === 401) {
        window.location.assign("/signin");
        return;
      }
      if (response.ok) setSentTo(newEmail.trim());
      // The server words its refusals in the customer's language.
      else setRefusal((await response.text()) || t("signIn.emailFailed"));
    } catch {
      setRefusal(t("signIn.emailFailed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card card-narrow">
      <h2>{t("account.email")}</h2>
      <p>
        <span className="address" data-testid="account-email">
          {email}
        </span>
      </p>
      {sentTo !== null ? (
        <p data-testid="email-change-status" role="status">
          {t("account.changeEmailSent", {
            email: sentTo,
            minutes: SIGNIN_LINK_TTL_MS / 60_000,
          })}
        </p>
      ) : (
        <form
          className="form"
          data-testid="email-change-form"
          onSubmit={(event) => {
            event.preventDefault();
            void request();
          }}
        >
          <p>
            <label>
              {t("account.newEmailLabel")}{" "}
              <input
                name="email"
                type="email"
                autoComplete="email"
                required
                data-testid="email-change-address"
                value={newEmail}
                onChange={(event) => setNewEmail(event.target.value)}
              />
            </label>
          </p>
          {refusal && (
            <p className="callout callout-danger" role="alert">
              {refusal}
            </p>
          )}
          <button className="btn-primary" type="submit" disabled={busy}>
            {t("account.changeEmailSubmit")}
          </button>
        </form>
      )}
    </div>
  );
}

function GoogleSignIn({ t, email }: { t: Translator["t"]; email: string }) {
  const [state, setState] = useState<"bound" | "busy" | "removed" | "failed">(
    "bound",
  );

  async function remove() {
    setState("busy");
    try {
      const response = await fetch("/api/account/google/remove", {
        method: "POST",
      });
      if (response.status === 401) {
        window.location.assign("/signin");
        return;
      }
      // 404: nothing was bound any more, which is what was asked for.
      setState(response.ok || response.status === 404 ? "removed" : "failed");
    } catch {
      setState("failed");
    }
  }

  return (
    <div className="card card-narrow">
      <h2>{t("account.googleHeading")}</h2>
      {state === "removed" ? (
        <p data-testid="google-status" role="status">
          {t("account.googleRemoved")}
        </p>
      ) : (
        <>
          <p>{t("account.googleOn")}</p>
          {state === "failed" && (
            <p className="callout callout-danger" role="alert">
              {t("account.googleRemoveFailed")}
            </p>
          )}
          <p className="note">{t("account.googleRemoveNote", { email })}</p>
          <button
            type="button"
            data-testid="google-remove"
            disabled={state === "busy"}
            onClick={() => void remove()}
          >
            {t("account.googleRemove")}
          </button>
        </>
      )}
    </div>
  );
}

/** The apps that may use the Isomux Cloud MCP for this account, each with
 * its Revoke (POST /api/apps/revoke). Shown only when there is one. */
function AppsWithAccess({
  t,
  language,
  apps,
}: {
  t: Translator["t"];
  language: SupportedLanguageCode;
  apps: AppGrantView[];
}) {
  const [revoked, setRevoked] = useState<string[]>([]);
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const day = (at: number) =>
    new Intl.DateTimeFormat(language, { dateStyle: "medium" }).format(at);

  async function revoke(grantId: string) {
    setBusy(grantId);
    setFailed(false);
    try {
      const response = await fetch("/api/apps/revoke", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ grantId }),
      });
      if (response.status === 401) {
        window.location.assign("/signin");
        return;
      }
      // 404: the grant had already ended, which is what was asked for.
      if (response.ok || response.status === 404)
        setRevoked((done) => [...done, grantId]);
      else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setBusy(null);
      setAsking(null);
    }
  }

  const shown = apps.filter((app) => !revoked.includes(app.grantId));
  if (shown.length === 0) return null;
  return (
    <div className="card card-narrow" data-testid="apps-with-access">
      <h2>{t("apps.heading")}</h2>
      {failed && (
        <p className="callout callout-danger" role="alert">
          {t("apps.revokeFailed")}
        </p>
      )}
      <ul className="app-grants">
        {shown.map((app) => (
          <li key={app.grantId} data-testid="app-grant">
            <div className="app-grant-name">
              <strong>{app.clientName}</strong>{" "}
              <span className="note">{app.clientHost}</span>
            </div>
            <div className="app-grant-note note">
              {app.scopes.includes("read") && `${t("apps.scopeRead")} · `}
              {app.scopes.includes("offices") && `${t("apps.scopeOffices")} · `}
              {app.scopes.includes("license") && `${t("apps.scopeLicense")} · `}
              {t("apps.connected", { date: day(app.createdAt) })}
              {app.lastUsedAt !== null &&
                ` · ${t("apps.lastUsed", { date: day(app.lastUsedAt) })}`}
            </div>
            {/* The CSS shows the actions at the end of the name's line. The
                first click asks and the second revokes. Asking shows Cancel
                to the left of Revoke, which does not move. */}
            <div className="app-grant-actions">
              <button
                type="button"
                data-testid="app-revoke-cancel"
                className={
                  asking === app.grantId ? undefined : "app-grant-idle"
                }
                aria-hidden={asking !== app.grantId}
                tabIndex={asking === app.grantId ? 0 : -1}
                disabled={asking !== app.grantId || busy === app.grantId}
                onClick={() => setAsking(null)}
              >
                {t("apps.revokeCancel")}
              </button>
              <button
                type="button"
                className="app-grant-revoke"
                data-testid="app-revoke"
                data-idle={t("apps.revoke")}
                data-asking={t("apps.revokeConfirm")}
                disabled={busy === app.grantId}
                onClick={() =>
                  asking === app.grantId
                    ? void revoke(app.grantId)
                    : setAsking(app.grantId)
                }
              >
                <span>
                  {asking === app.grantId
                    ? t("apps.revokeConfirm")
                    : t("apps.revoke")}
                </span>
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
