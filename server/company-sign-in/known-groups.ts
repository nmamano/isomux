// The groups of the connected members, as the office last heard them.

import { listUsers } from "../users.ts";
import { getCompanyAccount } from "./accounts.ts";
import type { Groups } from "./rules.ts";

// The last groups that a provider named for each connected account, in memory:
// of a sign-in, a Connect, a test, or a check that read them. `groupsKey`:
// settings.ts groupsKeyOf.
const known = new Map<string, { groupsKey: string; groups: Groups }>();

// Keeps nothing of groups that were not read (`groupsKey` null), and nothing of
// an account that no member has: the click that connects it brings them again.
export function noteGroups(
  account: string,
  groupsKey: string | null,
  groups: Groups,
): void {
  const held = new Set(
    listUsers().map(({ id }) => getCompanyAccount(id)?.account),
  );
  for (const key of known.keys()) if (!held.has(key)) known.delete(key);
  if (groupsKey !== null && held.has(account))
    known.set(account, { groupsKey, groups });
}

// Null: not known, or read from another claim.
export function knownGroupsOf(
  userId: string,
  groupsKey: string,
): Groups | null {
  const account = getCompanyAccount(userId)?.account;
  const last = account ? known.get(account) : undefined;
  return last?.groupsKey === groupsKey ? last.groups : null;
}

export function _testResetGroupsKnown(): void {
  known.clear();
}
