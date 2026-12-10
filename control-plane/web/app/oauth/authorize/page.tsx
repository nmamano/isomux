import { redirect } from "next/navigation";
import { auth } from "../../../auth";
import { DocumentLanguage } from "../../../lib/i18n/document-language";
import { languageForRequest } from "../../../lib/i18n/request.server";
import type { SupportedLanguageCode } from "../../../lib/i18n/languages";
import { translatorFor } from "../../../lib/i18n/translate";
import { checkAuthorizeRequest } from "../../../lib/oauth.server";
import { appAuthorizePageLimiter } from "../../../lib/rate-limit.server";
import { requestClientKey } from "../../../lib/request-address.server";
import { accountSettings } from "../../../lib/services.server";
import { ConsentForm, ConsentSignIn } from "./consent-form";

export const dynamic = "force-dynamic";

/**
 * The consent page of the Isomux Cloud MCP's OAuth (task 9889a8f9): an app
 * (Claude, ChatGPT, an agent) asks to use the account. The request is
 * checked first (lib/oauth.server.ts): a bad app or redirect shows here, any
 * other refusal goes back to the app. A signed-out visitor signs in and comes
 * back here (lib/consent-return.ts). The page shows the app's name and the
 * host of its client metadata document, which is what identifies it.
 */
export default async function AuthorizePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  // Before the app's document is fetched: this page answers anyone.
  const limit = appAuthorizePageLimiter.take(await requestClientKey());
  if (!limit.allowed) {
    const language = await languageForRequest();
    return (
      <ConsentRefusal
        language={language}
        message={translatorFor(language).t("errors.rateLimited")}
      />
    );
  }
  const checked = await checkAuthorizeRequest((name) => {
    const value = params[name];
    return typeof value === "string" ? value : null;
  });
  if (!checked.ok && checked.kind === "redirect") redirect(checked.location);

  const language = await languageForRequest();
  const { t } = translatorFor(language);
  if (!checked.ok)
    return (
      <ConsentRefusal language={language} message={t("consent.badRequest")} />
    );
  const { request } = checked;
  const app = { name: request.client.name, host: request.client.host };
  const session = await auth();
  const accountId = session?.accountId;
  if (!accountId) {
    const path = `/oauth/authorize?${new URLSearchParams(request.fields)}`;
    return <ConsentSignIn language={language} app={app} path={path} />;
  }
  const settings = await accountSettings(accountId);
  return (
    <ConsentForm
      language={language}
      app={app}
      email={settings?.email ?? session.user?.email ?? ""}
      scopes={request.scopes}
      fields={request.fields}
    />
  );
}

function ConsentRefusal({
  language,
  message,
}: {
  language: SupportedLanguageCode;
  message: string;
}) {
  return (
    <main className="auth-page" lang={language}>
      <DocumentLanguage language={language} />
      <div className="auth-card consent-card">
        <span className="brand-mark" />
        <p className="callout callout-danger" role="alert">
          {message}
        </p>
      </div>
    </main>
  );
}
