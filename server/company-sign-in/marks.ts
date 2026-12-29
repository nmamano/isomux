// Who signs in without a company account: the members with the mark, and the
// ones whom the second switch, "Only company accounts", waits for. In the order
// of listUsers(), by name.

import type { CompanySignInWire } from "../../shared/contract-shapes.ts";
import type { UserRecord } from "../../shared/types.ts";
import { listUsers } from "../users.ts";
import { companyStanding, getCompanyAccount } from "./accounts.ts";
import { onlyCompanyShutsOut } from "./rules.ts";

const shown = ({ name, role }: UserRecord) => ({
  username: name,
  owner: role === "owner",
});

// The open members with neither an account nor the mark. Empty while the
// records cannot be read: the caller asks that first.
export function membersWithoutAccount(): CompanySignInWire["withoutAccount"] {
  return listUsers()
    .filter(({ id }) =>
      onlyCompanyShutsOut({
        standing: companyStanding(id),
        record: getCompanyAccount(id) ?? undefined,
      }),
    )
    .map(shown);
}

export function markedMembers(): CompanySignInWire["marked"] {
  return listUsers().flatMap((user) => {
    const record = getCompanyAccount(user.id);
    return record?.exempt ? [{ ...shown(user), refused: record.refused }] : [];
  });
}
