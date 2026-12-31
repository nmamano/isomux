// How many lines the owners' two list cards of company sign-in have now, so a
// card holds their place while it reads the list: the wire of the ask
// (AskMemberWire.companyLines), and a card sent again when it changed.

import { COMPANY_LINES_MAX } from "../../shared/company-sign-in.ts";
import type { AskEntry } from "../../shared/types.ts";
import { companyAccountsUnreadable } from "./accounts.ts";
import {
  isPausedCard,
  isWaitingCard,
  type CompanyListCard,
} from "./card-keys.ts";
import { pausedMembers } from "./paused.ts";
import { waitingPeople } from "./waiting.ts";

// One value per line, in the order of the card's list and at most
// COMPANY_LINES_MAX: whether the line has a button for a member (Remove,
// Connect, Restore), as such a line is higher on a phone. Undefined while the
// records cannot be read.
export function companyCardLines(card: CompanyListCard): boolean[] | undefined {
  if (card === "waiting")
    return waitingPeople()
      ?.slice(0, COMPANY_LINES_MAX)
      .map(
        ({ wire }) => wire.member !== null && (wire.connect || wire.restore),
      );
  if (companyAccountsUnreadable()) return undefined;
  return pausedMembers()
    .slice(0, COMPANY_LINES_MAX)
    .map(({ standing }) => standing === "refused");
}

export interface CardLinesDeps {
  lines(card: CompanyListCard): boolean[] | undefined;
  // The open asks of the office.
  openAsks(): readonly AskEntry[];
  // To the pages of the ask's member. Changes nothing in the ask.
  send(entry: AskEntry): void;
}

const CARDS = { paused: isPausedCard, waiting: isWaitingCard };

// After each turn of the check and each change of a standing (`settled`): a
// card whose lines are others than the last time goes out again. Never throws.
export function createCardLinesSender(deps: CardLinesDeps): {
  settle(): void;
} {
  const last: Partial<Record<CompanyListCard, string>> = {};
  const failed = (err: unknown) =>
    console.error("[company-sign-in] a card was not sent again:", err);
  function send(entry: AskEntry): void {
    try {
      deps.send(entry);
    } catch (err) {
      failed(err);
    }
  }
  function settle(card: CompanyListCard): void {
    const lines = deps.lines(card);
    if (!lines) return;
    const before = last[card];
    const now = (last[card] = JSON.stringify(lines));
    if (before === undefined || before === now) return;
    deps.openAsks().filter(CARDS[card]).forEach(send);
  }
  return {
    settle() {
      for (const card of ["paused", "waiting"] as const)
        try {
          settle(card);
        } catch (err) {
          failed(err);
        }
    },
  };
}
