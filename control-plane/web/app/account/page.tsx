import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "../../auth";
import { accountSettings, appGrantsFor } from "../../lib/services.server";
import { DocumentLanguage } from "../../lib/i18n/document-language";
import { languageForRequest } from "../../lib/i18n/request.server";
import { translatorFor } from "../../lib/i18n/translate";
import { AccountView } from "./account-view";

export const dynamic = "force-dynamic";

/**
 * The account page: the account's address, the email change, the Google
 * sign-in when one is bound, and the apps that may use the Isomux Cloud MCP
 * for the account. Server-rendered like the office page, so the
 * address is the account row's and not the session's.
 */
export default async function Account() {
  const session = await auth();
  const accountId = session?.accountId;
  if (!accountId) redirect("/signin");
  const [settings, apps] = await Promise.all([
    accountSettings(accountId),
    appGrantsFor(accountId),
  ]);
  if (!settings) redirect("/signin");

  const language = await languageForRequest();
  const { t } = translatorFor(language);
  return (
    <>
      <DocumentLanguage language={language} />
      <nav
        className="page-back"
        lang={language}
        aria-label={t("office.navLabel")}
      >
        <Link href="/">&larr; {t("common.backToOffices")}</Link>
      </nav>
      <AccountView
        language={language}
        email={settings.email}
        google={settings.google}
        apps={apps}
      />
    </>
  );
}
