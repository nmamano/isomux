// The seats of the Enterprise Contract, for the members that a first sign-in
// makes, and the last refusal of one, for the owners' card.

import type {
  EnterpriseOutcome,
  EnterpriseSeats,
} from "../enterprise-seats.ts";

export type CompanySeats = Pick<
  EnterpriseSeats,
  "takeSeat" | "release" | "view"
>;
let office: () => CompanySeats | null = () => null;
// isomux-office.ts gives the office's at its start. Null: no seats are counted.
export function setCompanySeats(
  seats: (() => CompanySeats | null) | null,
): void {
  office = seats ?? (() => null);
  last = { kind: "unknown", at: Date.now() };
}

export interface SeatRefusal {
  // "full": no seat is free. "other": the seat service refuses the office.
  kind: "full" | "other";
  at: number;
}

// The last refusal, null when it is over. "unknown": before this start there can
// have been one.
let last: SeatRefusal | { kind: "unknown"; at: number } | null = null;

// Runs `add` with a seat, and notes a refusal. The seat goes back when `add`
// makes nobody (`made` false) or throws.
export async function withSeat<T extends { made: boolean }>(
  add: () => Promise<T>,
): Promise<EnterpriseOutcome<T>> {
  const seats = office();
  if (!seats) return { ok: true, value: await add() };
  const outcome = await seats.takeSeat(add);
  if (!outcome.ok)
    last = {
      kind: outcome.reason === "seats_full" ? "full" : "other",
      at: Date.now(),
    };
  else if (outcome.value.made) last = null;
  else seats.release();
  return outcome;
}

// The last refusal, while it lasts: until a new person got a seat, a later good
// answer of the service (with a free seat, when it was full), or the setting is
// off. Undefined after a start, until one of these says that none lasts.
export function seatRefusal(): SeatRefusal | null | undefined {
  if (last && isOver(last)) last = null;
  return last?.kind === "unknown" ? undefined : last;
}
function isOver({ kind, at }: NonNullable<typeof last>): boolean {
  const view = office()?.view();
  if (!view?.available || !view.enabled) return true;
  const answer = view.connected;
  return (
    !!answer &&
    answer.checkedAt > at &&
    (kind === "other" || answer.seats > answer.inUse)
  );
}

// The settings page names the contract: the office can have one, and its
// setting is off.
export function enterpriseHint(): boolean {
  const view = office()?.view();
  return !!view?.available && !view.enabled;
}

export function _testResetCompanySeats(): void {
  last = null;
}
