import type { Metadata } from "next";
import { redirect } from "next/navigation";
import {
  AGREEMENT,
  MAX_OFFICE_NAME_LENGTH,
  MAX_SEATS,
} from "../../../enterprise";
import { auth } from "../../auth";
import { ENTERPRISE_TITLE } from "../../lib/signin-product";
import {
  EnterpriseAccount,
  EnterpriseSetup,
} from "../../components/enterprise-view";
import { DocumentLanguage } from "../../lib/i18n/document-language";
import { languageForRequest } from "../../lib/i18n/request.server";
import {
  accountSettings,
  enterpriseAccountFor,
} from "../../lib/services.server";

export const dynamic = "force-dynamic";

/** Private: next.config.ts also sends noindex, no-referrer and no-store for
 * every /enterprise path, because the page shows the account's secret. */
export const metadata: Metadata = {
  title: ENTERPRISE_TITLE,
  robots: { index: false, follow: false },
};

/**
 * A company's enterprise account (control-plane/enterprise.ts): the set-up
 * form when the signed-in account has none, the agreement until a standard
 * account is signed, then the one account page.
 */
/** An integer query value, or undefined. */
function integerParam(
  value: string | string[] | undefined,
): number | undefined {
  if (typeof value !== "string" || !/^\d{1,9}$/.test(value)) return undefined;
  return Number(value);
}

export default async function Enterprise({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
} = {}) {
  const session = await auth();
  const accountId = session?.accountId;
  if (!accountId) redirect("/enterprise/signin");
  const { view, now } = await enterpriseAccountFor(accountId);
  const language = await languageForRequest();
  // An app's link (lib/cloud-mcp.server.ts): a filled-in set-up form, or a
  // change on the account page for the person to confirm.
  const query = (await searchParams) ?? {};
  const company = typeof query.company === "string" ? query.company : undefined;
  const plan =
    query.plan === "monthly" || query.plan === "yearly"
      ? query.plan
      : undefined;
  const seats = integerParam(query.seats);
  const confirm = typeof query.confirm === "string" ? query.confirm : undefined;
  const from = integerParam(query.from);
  const to = integerParam(query.to);
  if (!view) {
    const settings = await accountSettings(accountId);
    // Not the enterprise sign-in page: its guard sees the session and sends
    // it back here, a loop. Hosted's guard sends it to /.
    if (!settings) redirect("/signin");
    return (
      <>
        <DocumentLanguage language={language} />
        <EnterpriseSetup
          language={language}
          email={settings.email}
          maxSeats={MAX_SEATS}
          {...(company === undefined ? {} : { initialCompany: company })}
          {...(plan === undefined ? {} : { initialPlan: plan })}
          {...(seats === undefined ? {} : { initialSeats: seats })}
        />
      </>
    );
  }
  if (view.kind === "standard" && !view.signature)
    redirect("/enterprise/agreement");
  return (
    <>
      <DocumentLanguage language={language} />
      <EnterpriseAccount
        language={language}
        view={view}
        now={now}
        pdfPath={AGREEMENT.publicPath}
        maxSeats={MAX_SEATS}
        maxOfficeName={MAX_OFFICE_NAME_LENGTH}
        {...(confirm === undefined ? {} : { confirm })}
        {...(from === undefined ? {} : { confirmFrom: from })}
        {...(to === undefined ? {} : { confirmTo: to })}
      />
    </>
  );
}
