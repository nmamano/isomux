// Settings > Office > Sign-in, owners only: how members get into this office.
// Company sign-in, the email sign-in switch, then the sign-in links an owner
// makes: the order of the sign-in page.

import { CompanySignInCard } from "./CompanySignInCard.tsx";
import { EmailSignInCard } from "./EmailSignInCard.tsx";
import { InvitesPane } from "./InvitesPane.tsx";
import { useI18n } from "../i18n.tsx";
import { companySignInReady } from "../../shared/company-sign-in.ts";

export function OfficeSignInPane({
  fromCompanyTest = false,
  closeRef,
}: {
  // The browser came back from Test sign-in.
  fromCompanyTest?: boolean;
  closeRef?: React.MutableRefObject<((after?: () => void) => void) | null>;
} = {}) {
  const { t } = useI18n();
  return (
    <>
      <h4 className="agent-settings-group-title">
        {t("settings.part.signIn")}
      </h4>
      {companySignInReady() && (
        <CompanySignInCard fromTest={fromCompanyTest} closeRef={closeRef} />
      )}
      <EmailSignInCard />
      <InvitesPane />
    </>
  );
}
