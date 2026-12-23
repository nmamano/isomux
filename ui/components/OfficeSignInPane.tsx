// Settings > Office > Sign-in, owners only: how members get into this office.
// The email sign-in switch, then the sign-in links an owner makes.

import { EmailSignInCard } from "./EmailSignInCard.tsx";
import { InvitesPane } from "./InvitesPane.tsx";
import { useI18n } from "../i18n.tsx";

export function OfficeSignInPane() {
  const { t } = useI18n();
  return (
    <>
      <h4 className="agent-settings-group-title">
        {t("settings.part.signIn")}
      </h4>
      <EmailSignInCard />
      <InvitesPane />
    </>
  );
}
