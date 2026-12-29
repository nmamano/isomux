// On an owner's view of a member who has not signed in yet, in the place of the
// link buttons (PendingMemberSignInLink) while no link or code signs them in
// (task ab6183d8): how they come in instead. Also holds that place until the
// office answered. UserEditPanel draws it.

import type { CompanyAccountRes } from "../../shared/contract-shapes.ts";
import type { UserRecord } from "../../shared/types.ts";
import type { MemberEmailEditor } from "../hooks/useMemberEmail.ts";
import { useI18n } from "../i18n.tsx";
import { useAppState } from "../store.tsx";
import { hint } from "./access-shared.tsx";
import { Data } from "./Data.tsx";
import { LoadingDots } from "./LoadingDots.tsx";

const WAY_KEYS = {
  paused: "settings.companyAccount.way.paused",
  owner: "settings.companyAccount.way.owner",
  account: "settings.invites.companyAccountOnly",
  email: "settings.companyAccount.way.email",
  "no-email": "settings.companyAccount.way.noEmail",
} as const;

function wayOf(
  user: UserRecord,
  company: CompanyAccountRes,
  email: MemberEmailEditor,
): keyof typeof WAY_KEYS | "loading" {
  if (company.refused) return "paused";
  if (company.connected) return "account";
  // No address and no card connects an owner.
  if (user.role === "owner") return "owner";
  if (email.loadFailed) return "account";
  if (!email.saved) return "loading";
  return email.saved.email ? "email" : "no-email";
}

export function CompanyWayIn({
  user,
  company,
  email,
}: {
  user: UserRecord;
  // Undefined: not read yet. Null: it could not be read.
  company: CompanyAccountRes | null | undefined;
  email: MemberEmailEditor;
}) {
  const { rich } = useI18n();
  const { isMobile } = useAppState();
  // CompanyAccountSection says that it could not be read.
  if (company === null) return null;
  const way = company ? wayOf(user, company, email) : "loading";
  return (
    <div
      data-member-sign-in-company={way}
      aria-busy={way === "loading"}
      // The height of the buttons: one line of them, two on a phone.
      style={{ marginTop: 14, minHeight: isMobile ? 66 : 29 }}
    >
      <p style={{ ...hint, margin: 0 }}>
        {way === "loading" ? (
          <LoadingDots />
        ) : (
          rich(WAY_KEYS[way], {
            name: <Data>{user.name}</Data>,
            email: <Data>{email.saved?.email ?? ""}</Data>,
          })
        )}
      </p>
    </div>
  );
}
