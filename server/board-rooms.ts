// The rooms an identity reaches on the task board, as pure functions of the
// office's readers. server/office-access-policy.ts binds them to the live
// office; formal/guard-calls.ts to the offices of the formal models.

import type { UserRecord } from "../shared/types.ts";
import {
  actsForAgent,
  limitToTokenRooms,
  type Identity,
} from "./identity/index.ts";

export interface BoardRoomReaders {
  userById(userId: string): UserRecord | null;
  // Every live ordinary room for an owner (by rule), the grants for a member.
  accessibleRoomIdsFor(user: UserRecord): Set<string>;
  // A schedule's facts: its live ordinary room and the member who made it
  // (cronjob-visibility.ts; a job that is gone has neither).
  cronjobFacts(jobId: string): {
    liveRoomId: string | null;
    makerUserId: string | null;
  };
}

// The user whose rooms an identity reaches, or null for a scope that reaches
// none (a cron run, an ownerless app) and for a token whose user is gone.
export function roomAccessUserFor(
  identity: Identity,
  readers: BoardRoomReaders,
): UserRecord | null {
  // Humans, their agents, and their remote-member API tokens inherit the user's
  // rooms. Written as an allowlist
  // rather than "everything except cron-run": an APP identity also carries a
  // userId (the app's owner), so the fallthrough would have handed a registered
  // app every room its owner can reach - and with it every room-gated read.
  // A scope that should see no rooms must be the default, not an exception
  // somebody remembers to add.
  // An app with a live owner agent has that agent's rooms (its userId is the
  // agent's manager); an ownerless app has none.
  if (
    identity.scope !== "user" &&
    !actsForAgent(identity) &&
    identity.scope !== "api"
  ) {
    return null;
  }
  return identity.userId ? readers.userById(identity.userId) : null;
}

// The room ACCESS set for a caller identity (the board, the pager, skills).
// Resolves the acting user (a USER identity's own record, or an AGENT identity's
// SPAWNING user - "agents are bounded by their manager's room access") and
// returns accessibleRoomIdsFor(user): every live room for an owner (by rule),
// the granted rooms for a member. This is room ACCESS, never the hidden/order
// view filter - a hidden room is still accessible, so its tasks still show.
//
// A CRON-RUN identity gets the EMPTY set here, and so does a token whose user is
// gone. A run's board rooms come from boardRoomIdsForIdentity instead. This set
// is not the run's room access either: room-gated guards use hasRoomAccess,
// which keys on the run's userId and so gives a run its creator's rooms.
//
// A room-limited API token keeps only its rooms (tokenRooms).
export function accessibleRoomIdsForIdentity(
  identity: Identity,
  readers: BoardRoomReaders,
): Set<string> {
  const user = roomAccessUserFor(identity, readers);
  if (!user) return new Set<string>();
  return limitToTokenRooms(identity, readers.accessibleRoomIdsFor(user));
}

// A run's board room: its job's live room, while the run still acts for the
// job's creator and the creator can access that room. Read on each request, so
// a room change, a room close or a lost grant applies to the next call.
export function runBoardRoomId(
  identity: Identity,
  readers: BoardRoomReaders,
): string | null {
  if (!identity.cronjobId || !identity.userId) return null;
  const facts = readers.cronjobFacts(identity.cronjobId);
  if (!facts.liveRoomId || facts.makerUserId !== identity.userId) return null;
  const creator = readers.userById(identity.userId);
  return creator && readers.accessibleRoomIdsFor(creator).has(facts.liveRoomId)
    ? facts.liveRoomId
    : null;
}

// The rooms whose tasks a caller sees and files on the board. A CRON-RUN sees
// its job's room only (task 033fcb89), never its creator's other rooms: an
// owner-made job would otherwise reach every room. A job with no room, or one
// whose room is closed or out of its creator's access, leaves the run the
// office-global board. Every other scope: its room access.
export function boardRoomIdsForIdentity(
  identity: Identity,
  readers: BoardRoomReaders,
): Set<string> {
  if (identity.scope !== "cron-run")
    return accessibleRoomIdsForIdentity(identity, readers);
  const roomId = runBoardRoomId(identity, readers);
  return roomId ? new Set([roomId]) : new Set<string>();
}
