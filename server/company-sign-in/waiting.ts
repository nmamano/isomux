// The people who wait for an owner: the provider and the groups let them in, and
// rules.ts decideNewcomer() asks the owners. In links.json (accounts.ts), so an
// entry and the account that it becomes are one write.

import { randomUUID } from "crypto";
import type {
  CompanyWaitingPersonWire,
  CompanyWaitingWhy,
} from "../../shared/contract-shapes.ts";
import { getRemovedMember } from "../removed-members.ts";
import { getUserById, memberNameRefusal } from "../users.ts";
import {
  accountKeyOf,
  companyAccountsUnreadable,
  isKept,
  noteAllTold,
  peopleNow,
  saveWaiting,
  waitingEntries,
  type WaitingEntry,
} from "./accounts.ts";
import { noteStandings } from "./check.ts";
import { memberNameOf, newcomer } from "./new-member.ts";
import type { CompanyIdentity } from "./provider.ts";
import {
  alikeOf,
  entryOf,
  type CompanyRules,
  type Groups,
  type Who,
} from "./rules.ts";
import { companyRules } from "./settings.ts";

export const MAX_WAITING = 200;
// Of what a provider sends. The name of a group in the rules is no longer.
const MAX_TEXT = 256;
const MAX_GROUPS = 50;

// The last new person found no place. In memory only.
let turnedAway = false;

const isDismissed = (entry: WaitingEntry) =>
  entry.dismissedAt !== null && entry.at <= entry.dismissedAt;

const cut = (text: string | null) =>
  text && text.length > MAX_TEXT
    ? text.slice(0, MAX_TEXT).toWellFormed()
    : text;
// The groups that the rules name come first: one of them lets the person in.
function cutGroups(groups: Groups, rules: CompanyRules): Groups {
  if (groups === "too-many") return groups;
  const named = new Set([...(rules.allowedGroups ?? []), rules.ownersGroup]);
  return [
    ...groups.filter((group) => named.has(group)),
    ...groups.filter((group) => !named.has(group)),
  ]
    .slice(0, MAX_GROUPS)
    .map((group) => cut(group)!);
}

// A sign-in of theirs ended here. True: the owners hear of them. False: the list
// is full or cannot be written, or an owner dismissed them before.
export function noteWaiting(identity: CompanyIdentity): boolean {
  const rules = companyRules();
  if (rules === "unreadable" || companyAccountsUnreadable()) return false;
  const account = accountKeyOf(identity);
  // Of an earlier provider none can sign in.
  const kept = waitingEntries().filter(
    (entry) => isKept(entry) && entry.issuer === identity.issuer,
  );
  const before = kept.find((entry) => accountKeyOf(entry) === account);
  let others = kept.filter((entry) => entry !== before);
  if (!before) {
    if (others.length >= MAX_WAITING) {
      const oldest = others.findLast(isDismissed);
      others = others.filter((entry) => entry !== oldest);
    }
    turnedAway = others.length >= MAX_WAITING;
    if (turnedAway) return false;
  }
  const email = cut(identity.email);
  const entry: WaitingEntry = {
    issuer: identity.issuer,
    accountId: identity.accountId,
    name: cut(identity.name),
    email,
    // A cut address is another one.
    emailVerified: identity.emailVerified && email === identity.email,
    groups: cutGroups(identity.groups, rules),
    groupsKey: rules.groupsKey,
    at: Date.now(),
    id: before?.id ?? randomUUID(),
    told: before?.told ?? false,
    dismissedAt: before?.dismissedAt ?? null,
  };
  try {
    saveWaiting([entry, ...others]);
  } catch {
    // No error text: it can name a file.
    console.error("[company-sign-in] who waits for an owner was not saved");
    return false;
  }
  noteStandings();
  return entry.dismissedAt === null;
}

// Their groups do not let them in any more.
export function forgetWaiting(identity: CompanyIdentity): void {
  const account = accountKeyOf(identity);
  const before = waitingEntries();
  const waiting = before.filter((entry) => accountKeyOf(entry) !== account);
  if (waiting.length === before.length) return;
  try {
    saveWaiting(waiting);
  } catch {
    console.error("[company-sign-in] who waits for an owner was not saved");
    return;
  }
  noteStandings();
}

export function dismissWaiting(id: string): void {
  saveWaiting(
    waitingEntries().map((entry) =>
      entry.id === id
        ? { ...entry, dismissedAt: Math.max(Date.now(), entry.at) }
        : entry,
    ),
  );
  noteStandings();
}

// ---- Who is on the list now ----

// A person on the list, as the page shows them, and what a click needs.
export interface WaitingPerson {
  wire: CompanyWaitingPersonWire;
  entry: WaitingEntry;
  // The one whom `wire.member` names.
  memberId: string | null;
  inOwnersGroup: boolean;
}

// Only who could come in if an owner lets them, and who cannot by themselves.
// Empty while company sign-in is off, undefined while the files cannot be read.
export function waitingPeople(): WaitingPerson[] | undefined {
  const rules = companyRules();
  if (rules === "unreadable" || companyAccountsUnreadable()) return undefined;
  if (!rules.on) return [];
  const entries = waitingEntries().filter(
    (entry) =>
      entry.issuer === rules.issuer && isKept(entry) && !isDismissed(entry),
  );
  if (entries.length === 0) return [];
  const people = peopleNow();
  return entries.flatMap((entry) => {
    const who = people.who(entry);
    if (who.kind === "member") return [];
    if (newcomer({ identity: entry, who, rules }).do === "make") return [];
    // The groups of another claim say nothing: the sign-in asks again.
    const entered =
      entry.groupsKey === rules.groupsKey ? entryOf(entry.groups, rules) : null;
    if (entered && !entered.ok) return [];
    const memberId =
      who.kind === "removed" ? (who.id ?? alikeOf(who)) : alikeOf(who);
    const { groups } = entry;
    return {
      entry,
      memberId,
      inOwnersGroup: !!entered?.inOwnersGroup,
      wire: {
        id: entry.id,
        name: entry.name,
        email: entry.email,
        groups: groups === "too-many" ? groups : [...groups],
        at: entry.at,
        why: whyOf(who),
        member: memberId && nameOf(memberId),
        connect: people.mayConnect(who, entry.issuer),
        restore: people.mayRestore(who),
        newName: freeNameOf(entry),
      },
    };
  });
}
const whyOf = ({ kind }: Exclude<Who, { kind: "member" }>): CompanyWaitingWhy =>
  kind;
const nameOf = (id: string): string | null =>
  getUserById(id)?.name ?? getRemovedMember(id)?.user.name ?? null;
function freeNameOf(identity: CompanyIdentity): string {
  const name = memberNameOf(identity);
  return name !== null && !memberNameRefusal(name) ? name : "";
}

// More people came than the list has places, and it has none yet.
export function moreWait(): boolean {
  const rules = companyRules();
  if (!turnedAway || rules === "unreadable" || !rules.on) return false;
  const kept = waitingEntries().filter(isKept);
  return kept.length >= MAX_WAITING && !kept.some(isDismissed);
}

// For the owners' card. `any`: somebody waits. `news`: of one of them no card
// told, and no owner dismissed them. Undefined while the files cannot be read.
export function waitingNow(): { any: boolean; news: boolean } | undefined {
  const people = waitingPeople();
  return (
    people && {
      any: people.length > 0,
      news: people.some(
        ({ entry }) => !entry.told && entry.dismissedAt === null,
      ),
    }
  );
}
export function noteWaitingTold(): void {
  const ids = (waitingPeople() ?? []).map(({ entry }) => entry.id);
  noteAllTold(new Set(ids));
}

export function _testResetWaiting(): void {
  turnedAway = false;
}
