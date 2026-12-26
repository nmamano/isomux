// The members whom company sign-in pauses now, for the owners' card, the
// settings page and the audit log. From the members in the office, never from
// the records: the record of a removed member stays.

import type {
  CompanyOnHoldWire,
  CompanyPauseCause,
} from "../../shared/contract-shapes.ts";
import { listUsers } from "../users.ts";
import {
  companyAccountsUnreadable,
  companyStanding,
  getCompanyAccount,
  getCompanyToken,
} from "./accounts.ts";
import { failureOf } from "./check.ts";
import { HOLD_AFTER_MS, standingOf, type Standing } from "./rules.ts";
import { clientKeyWithSwitchOn, companyRules } from "./settings.ts";

export interface PausedMember {
  userId: string;
  standing: Exclude<Standing, "open">;
  // Null for a member without a refresh token: nobody knows since when.
  since: number | null;
  cause: CompanyPauseCause;
  // The provider's text, at most 300 characters.
  detail: string | null;
  // Refused only: a card of the owners listed them (CompanyPause.told).
  told: boolean;
}

// Refused first, then by time. Empty while the records cannot be read: then
// everybody is on hold, and no owner can read a list.
export function pausedMembers(): PausedMember[] {
  if (companyAccountsUnreadable()) return [];
  const order = (m: PausedMember) =>
    (m.standing === "refused" ? 0 : 1e15) + (m.since ?? 9e14);
  return listUsers()
    .flatMap(({ id }) => pauseOf(id) ?? [])
    .sort((a, b) => order(a) - order(b));
}

// Null for a member who is open. The records can be read.
export function pauseOf(userId: string): PausedMember | null {
  const standing = companyStanding(userId);
  const record = getCompanyAccount(userId);
  if (standing === "open" || !record) return null;
  if (standing === "refused") {
    const { at, by, detail, told } = record.pause ?? NOT_KNOWN;
    return { userId, standing, since: at, cause: by, detail, told };
  }
  const helps = tokenCounts(userId, clientKeyWithSwitchOn());
  const failure = failureOf(userId);
  return {
    userId,
    standing,
    since:
      getCompanyToken(userId)?.account === record.account
        ? record.lastGoodAt + HOLD_AFTER_MS
        : null,
    cause: helps ? "not_checked" : "sign_in_again",
    detail: failure?.detail ?? null,
    told: false,
  };
}
// A refusal always writes `pause`; a record that lacks it brings no card.
const NOT_KNOWN = {
  at: null,
  by: "provider",
  detail: null,
  told: true,
} as const;

// Whether a check can ask about the member with the token that is stored.
function tokenCounts(userId: string, clientKey: string): boolean {
  const stored = getCompanyToken(userId);
  return (
    !!stored &&
    stored.account === getCompanyAccount(userId)?.account &&
    stored.clientKey === clientKey
  );
}

// `callerId`: whom the answer calls "you".
export function onHoldWithSwitchOn(callerId: string | null): CompanyOnHoldWire {
  const answer: CompanyOnHoldWire = { members: 0, signInAgain: 0, you: null };
  const rules = companyRules();
  if (rules === "unreadable" || companyAccountsUnreadable()) return answer;
  const clientKey = clientKeyWithSwitchOn();
  for (const { id } of listUsers()) {
    const standing = standingOf({
      record: getCompanyAccount(id) ?? undefined,
      stored: getCompanyToken(id),
      rules: { ...rules, on: true, clientKey },
      unreadable: false,
      now: Date.now(),
    });
    if (standing !== "hold") continue;
    const checked = tokenCounts(id, clientKey);
    answer.members++;
    if (!checked) answer.signInAgain++;
    if (id === callerId) answer.you = checked ? "check" : "sign-in";
  }
  return answer;
}
