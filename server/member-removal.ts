// The one gate for a member whose removal runs or is done (task 8c96f4bc).
// The removal waits several times (agent transfers, WhatsApp, Discord, the
// sign-outs), and the member's browser, agents and earlier requests still work
// then. From the start of the removal nothing new is written for the member:
// each write point asks here in the same synchronous step as its write, so a
// request that waited since before the removal is refused too, also when it
// ends after the record went. A refused or failed removal opens the member.
//
// In memory only: after a restart no request waits any more.

// The 409s of this module.
export const MEMBER_BEING_REMOVED = "member_being_removed";
export const REMOVAL_IN_PROGRESS = "removal_in_progress";

// A write for a member who is closed. The executor answers it with 409
// member_being_removed.
export class MemberClosedError extends Error {
  readonly code = MEMBER_BEING_REMOVED;
  constructor() {
    super("This member is being removed from the office.");
    this.name = "MemberClosedError";
  }
}

// One running removal. Both calls change the state only while it is still
// this removal's: a restore can open the member before the removal ended.
export interface MemberRemoval {
  // In the same synchronous step as the record's delete. The member stays
  // closed until reopenMember.
  removed(): void;
  // The removal ended, in every outcome: opens the member when it did not
  // reach removed().
  end(): void;
}

type RemovalState =
  | { kind: "removing"; heirId: string }
  // The record went. A request that still waits stays refused.
  | { kind: "removed" };

// A member who is not in here is open.
const states = new Map<string, RemovalState>();

// A removal of the member runs. False once their record went.
export function memberRemovalRunning(
  userId: string | null | undefined,
): boolean {
  return userId != null && states.get(userId)?.kind === "removing";
}

// A removal of the member runs, or a running removal passes another member's
// things to them.
export function removalInvolves(userId: string): boolean {
  if (memberRemovalRunning(userId)) return true;
  for (const state of states.values())
    if (state.kind === "removing" && state.heirId === userId) return true;
  return false;
}

// Closes the member. ok false: a removal of the member runs or is done, or
// the member is the heir of a running removal, or the heir is closed.
export function beginMemberRemoval(
  userId: string,
  heirId: string,
): { ok: true; removal: MemberRemoval } | { ok: false } {
  if (memberClosed(userId) || removalInvolves(userId) || memberClosed(heirId))
    return { ok: false };
  const mine: RemovalState = { kind: "removing", heirId };
  states.set(userId, mine);
  return {
    ok: true,
    removal: {
      removed() {
        if (states.get(userId) === mine)
          states.set(userId, { kind: "removed" });
      },
      end() {
        if (states.get(userId) === mine) states.delete(userId);
      },
    },
  };
}

// The restore, in the same synchronous step as the record's return.
export function reopenMember(userId: string): void {
  states.delete(userId);
}

export function memberClosed(userId: string | null | undefined): boolean {
  return userId != null && states.has(userId);
}

// The closed members.
export function closedMembers(): string[] {
  return [...states.keys()];
}

// Throws MemberClosedError for a closed member.
export function assertMemberOpen(userId: string | null | undefined): void {
  if (memberClosed(userId)) throw new MemberClosedError();
}
