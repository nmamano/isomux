"use client";

import { useEffect, useState } from "react";
import { DocumentLanguage } from "../../../lib/i18n/document-language";
import type { SupportedLanguageCode } from "../../../lib/i18n/languages";
import { translatorFor } from "../../../lib/i18n/translate";
import {
  clearConsentReturn,
  recordConsentReturn,
} from "../../../lib/consent-return";

interface App {
  name: string;
  host: string;
}

/**
 * Allow or Deny. The form posts the authorization request back to
 * /api/oauth/authorize, which checks it again. It posts with fetch and then
 * navigates to the answer itself: the site's CSP form-action does not let a
 * form land on the app's host, and a plain form post would stop there.
 */
export function ConsentForm({
  language,
  app,
  email,
  scopes,
  fields,
}: {
  language: SupportedLanguageCode;
  app: App;
  email: string;
  scopes: readonly string[];
  fields: Record<string, string>;
}) {
  const { t } = translatorFor(language);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => clearConsentReturn(), []);

  async function decide(decision: "allow" | "deny") {
    setBusy(true);
    setFailed(false);
    try {
      const response = await fetch("/api/oauth/authorize", {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ ...fields, decision }),
      });
      if (response.status === 401) {
        recordConsentReturn(window.location.pathname + window.location.search);
        window.location.assign("/signin");
        return;
      }
      const answer = response.ok
        ? ((await response.json()) as { location?: unknown })
        : null;
      if (typeof answer?.location === "string") {
        window.location.assign(answer.location);
        return;
      }
      setFailed(true);
    } catch {
      setFailed(true);
    }
    setBusy(false);
  }

  return (
    <main className="auth-page" lang={language}>
      <DocumentLanguage language={language} />
      <div className="auth-card consent-card" data-testid="consent">
        <span className="brand-mark" />
        <h1>{t("consent.heading", { app: app.name })}</h1>
        <p className="auth-sub" data-testid="consent-host">
          {t("consent.from", { host: app.host })}
        </p>
        <p>{t("consent.asks", { app: app.name, email })}</p>
        <ul data-testid="consent-scopes">
          {scopes.includes("read") && <li>{t("consent.scopeRead")}</li>}
          {scopes.includes("offices") && <li>{t("consent.scopeOffices")}</li>}
          {scopes.includes("license") && <li>{t("consent.scopeLicense")}</li>}
        </ul>
        <p className="note" data-testid="consent-limits">
          {scopes.includes("offices") || scopes.includes("license")
            ? t("consent.cannotMore")
            : t("consent.cannot")}
        </p>
        {failed && (
          <p className="callout callout-danger" role="alert">
            {t("consent.failed")}
          </p>
        )}
        <form
          action="/api/oauth/authorize"
          method="post"
          onSubmit={(event) => event.preventDefault()}
        >
          {Object.entries(fields).map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          <div className="consent-actions">
            <button
              className="btn-primary btn-block"
              type="button"
              data-testid="consent-allow"
              disabled={busy}
              onClick={() => void decide("allow")}
            >
              {t("consent.allow")}
            </button>
            <button
              className="btn-block"
              type="button"
              data-testid="consent-deny"
              disabled={busy}
              onClick={() => void decide("deny")}
            >
              {t("consent.deny")}
            </button>
          </div>
        </form>
      </div>
    </main>
  );
}

/** A signed-out visitor: sign in, then come back to this request. */
export function ConsentSignIn({
  language,
  app,
  path,
}: {
  language: SupportedLanguageCode;
  app: App;
  path: string;
}) {
  const { t } = translatorFor(language);
  return (
    <main className="auth-page" lang={language}>
      <DocumentLanguage language={language} />
      <div className="auth-card consent-card">
        <span className="brand-mark" />
        <h1>{t("consent.heading", { app: app.name })}</h1>
        <p className="auth-sub">{t("consent.from", { host: app.host })}</p>
        <p>{t("consent.signIn", { app: app.name })}</p>
        <a
          className="btn btn-primary btn-block"
          href="/signin"
          data-testid="consent-signin"
          onClick={() => recordConsentReturn(path)}
        >
          {t("consent.signInButton")}
        </a>
      </div>
    </main>
  );
}
