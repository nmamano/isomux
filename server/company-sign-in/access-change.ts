// What a change of the groups does to the members who are here, asked before it
// is saved: a wrong name in the allowed groups would refuse everybody at the
// next check, owners too, and the users group as the owners group would give
// everybody the office.

import type { CompanyAccessChangeWire } from "../../shared/contract-shapes.ts";
import { listUsers } from "../users.ts";
import { getCompanyAccount } from "./accounts.ts";
import { isJson } from "./files.ts";
import { isOwnerWhoCanComeIn } from "./group-roles.ts";
import { knownGroupsOf } from "./known-groups.ts";
import { entryOf, roleAfter, type CompanyRules, type Groups } from "./rules.ts";
import { entraTenant } from "./settings.ts";

interface Person {
  id: string;
  role: "owner" | "member";
  // Has an account of this provider and is not refused.
  counts: boolean;
  // Null: not known, or read from another claim.
  groups: Groups | null;
}
function peopleOf({ issuer, groupsKey }: CompanyRules): Person[] {
  return listUsers().map(({ id, role }) => {
    const record = getCompanyAccount(id);
    return {
      id,
      role,
      counts: !!record?.account && !record.refused && record.issuer === issuer,
      groups: knownGroupsOf(id, groupsKey),
    };
  });
}

// What the rules make of a person whose groups are known. No order of the
// checks is known, so an owner counts as the last one only when no other owner
// can come in now and nobody else becomes one.
function placeOf(
  person: Person,
  groups: Groups,
  people: readonly Person[],
  rules: CompanyRules,
): "out" | "owner" | "member" {
  const entry = entryOf(groups, rules);
  if (!entry.ok) return "out";
  const isOwner = ({ id, counts, groups }: Person) => {
    if (isOwnerWhoCanComeIn(id, rules)) return true;
    const other = counts && groups && entryOf(groups, rules);
    return !!other && other.ok && other.inOwnersGroup;
  };
  return roleAfter({
    role: person.role,
    inOwnersGroup: entry.inOwnersGroup,
    rules,
    otherOpenOwner: people.some((p) => p.id !== person.id && isOwner(p)),
  }).role;
}

// Whether the change can take the office, or the role, from a person whose
// groups nobody knows.
function canCost(
  person: Person,
  before: CompanyRules,
  { allowedGroups, ownersGroup, issuer }: CompanyRules,
): boolean {
  const cuts =
    allowedGroups !== null &&
    (before.allowedGroups?.some((g) => !allowedGroups.includes(g)) ?? true);
  const newOwnersGroup =
    ownersGroup !== null && ownersGroup !== before.ownersGroup;
  return (
    cuts ||
    (newOwnersGroup && person.role === "owner") ||
    // Too many groups to name stop a person only once a group counts.
    (newOwnersGroup &&
      before.ownersGroup === null &&
      before.allowedGroups === null &&
      entraTenant(issuer) !== null)
  );
}

// What `next` does to the connected members who are not refused, and what
// `before` did not do already; null when nothing. `before` is null when the
// switch brings `next`: then a member whose groups nobody knows does not count.
export function accessChange(input: {
  before: CompanyRules | null;
  next: CompanyRules;
  callerId: string;
}): CompanyAccessChangeWire | null {
  const { before, next, callerId } = input;
  const all = { refused: 0, owners: 0, newOwners: 0, unknown: 0 };
  let you: CompanyAccessChangeWire["you"] = null;
  const people = peopleOf(next);
  for (const person of people) {
    const { id, role, counts, groups } = person;
    if (!counts) continue;
    const mine = (what: typeof you) => {
      if (id === callerId) you = what;
    };
    if (!groups) {
      if (!before || !canCost(person, before, next)) continue;
      all.unknown++;
      mine("unknown");
      continue;
    }
    const was = before ? placeOf(person, groups, people, before) : role;
    const will = placeOf(person, groups, people, next);
    if (will === was) continue;
    if (will === "out") {
      all.refused++;
      mine("out");
    } else if (will === "owner" && role === "member") all.newOwners++;
    else if (will === "member" && was === "owner" && role === "owner") {
      all.owners++;
      mine("member");
    }
  }
  return Object.values(all).some((n) => n > 0) ? { ...all, you } : null;
}

// Whether the page showed all of it: false when a number, or what happens to
// the caller, is worse by now.
export function wasShown(
  now: CompanyAccessChangeWire,
  shown: unknown,
): boolean {
  if (!isJson(shown)) return false;
  const { you, ...numbers } = now;
  return (
    (you === null || you === shown.you) &&
    Object.entries(numbers).every(([key, n]) => {
      const seen = shown[key];
      return typeof seen === "number" && n <= seen;
    })
  );
}
