// The owners group and the roles in the office. What a check or a sign-in
// decides is rules.ts roleAfter; here are its facts, the write, and what
// follows it.

import { recordAudit } from "../audit-store.ts";
import { listActiveSessionsForUserId } from "../auth.ts";
import { getUserById, listUsers } from "../users.ts";
import {
  companyAccountsUnreadable,
  companyStanding,
  getCompanyAccount,
} from "./accounts.ts";
import { COMPANY_SIGN_IN_ACTOR } from "./card-keys.ts";
import { knownGroupsOf } from "./known-groups.ts";
import {
  entryOf,
  groupDecidesRole,
  ownerCanComeIn,
  roleAfter,
  type CompanyRules,
  type Groups,
} from "./rules.ts";
import { companyRules } from "./settings.ts";

type Role = "owner" | "member";

// Whether this member is an owner who can come in: the one answer to "is there
// another owner", for a check, a sign-in and the question before a change.
export function isOwnerWhoCanComeIn(
  userId: string,
  rules: CompanyRules,
): boolean {
  return (
    getUserById(userId)?.role === "owner" &&
    ownerCanComeIn({
      standing: companyStanding(userId),
      signedIn: listActiveSessionsForUserId(userId).length > 0,
      record: getCompanyAccount(userId) ?? undefined,
      rules,
    })
  );
}

// What roleAfter makes of this member now.
function roleNow(userId: string, inOwnersGroup: boolean, rules: CompanyRules) {
  return roleAfter({
    role: getUserById(userId)?.role ?? "member",
    inOwnersGroup,
    rules,
    otherOpenOwner: listUsers().some(
      ({ id }) => id !== userId && isOwnerWhoCanComeIn(id, rules),
    ),
  });
}

// Writes a role exactly as a change by hand does, in the step of the caller,
// and returns what follows the write. office-users-routes.ts gives it.
export type RoleWriter = (userId: string, role: Role) => () => void;
let writeRole: RoleWriter | null = null;
export function setRoleWriter(writer: RoleWriter): void {
  writeRole = writer;
}

// After a good check or a sign-in, in the same step (the auth mutex): decides
// and writes the role. The caller runs the answer after the step; it never
// throws. Throws when the role could not be saved.
export function applyGroupRole(
  userId: string,
  inOwnersGroup: boolean,
): () => void {
  const nothing = () => {};
  const rules = companyRules();
  if (rules === "unreadable") return nothing;
  const { role } = roleNow(userId, inOwnersGroup, rules);
  if (role === getUserById(userId)?.role) return nothing;
  if (!writeRole) throw new Error("no role writer");
  const follow = writeRole(userId, role);
  recordAudit({
    actor: COMPANY_SIGN_IN_ACTOR,
    operation: "companyAccount.role",
    targets: [userId],
    fields: [],
    companyRole: role,
  });
  return () => {
    try {
      follow();
    } catch (err) {
      console.error("[company-sign-in] what follows a role failed:", err);
    }
  };
}

// Whether an owner who connects an account with these groups is a member at
// the check after it.
export function losesOwnerRole(
  userId: string,
  groups: Groups,
  rules: CompanyRules,
): boolean {
  const entry = entryOf(groups, rules);
  return (
    getUserById(userId)?.role === "owner" &&
    entry.ok &&
    roleNow(userId, entry.inOwnersGroup, rules).role === "member"
  );
}

// The 409 "role_by_group" of users.update and of an agent's proposal.
export const ROLE_BY_GROUP_REASON =
  "The owners group of company sign-in decides who is an owner. Change the group at your provider.";

// Whether nobody may change this member's role by hand now (rules.ts
// groupDecidesRole). While the files cannot be read no check decides either.
export function isRoleByGroup(userId: string): boolean {
  const rules = companyRules();
  return (
    rules !== "unreadable" &&
    !companyAccountsUnreadable() &&
    groupDecidesRole({ record: getCompanyAccount(userId) ?? undefined, rules })
  );
}

// The owner who is out of the owners group and stays one only because no other
// owner can come in: roleAfter().tellOwners, by the groups that the office
// knows. Null: none. Undefined: an owner can be one, and the office did not
// read their groups since the start.
export function keptOwner(): string | null | undefined {
  const rules = companyRules();
  if (rules === "unreadable" || companyAccountsUnreadable()) return undefined;
  const [owner, another] = listUsers().filter(({ id }) =>
    isOwnerWhoCanComeIn(id, rules),
  );
  if (!owner || another || !isRoleByGroup(owner.id)) return null;
  const groups = knownGroupsOf(owner.id, rules.groupsKey);
  if (!groups) return undefined;
  const entry = entryOf(groups, rules);
  return entry.ok && roleNow(owner.id, entry.inOwnersGroup, rules).tellOwners
    ? owner.id
    : null;
}
