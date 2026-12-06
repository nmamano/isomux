// Room access (row 9 of internal-docs/policy-core-design.md, task 00d83732
// slice 19): room.access, in three uses.
//
// - "room": the lobby, an office owner, or a granted room (canAccess,
//   roomAllowedForSession, the set form accessibleRoomIdsFor, the room
//   chats of a record).
// - "all": an office owner, or a member granted every live room but the
//   lobby (sessionHasFullRoomAccess).
// - "guard": the route guards' room answer (guard-deps hasRoomAccess, on
//   the readers' roomUser and isLobbyRoom): within a room-limited token's
//   rooms, then "all" or "room".
//
// server/isomux-office.ts, office-session-projection.ts and
// identity/guard-deps.ts make the lookups and pass them here. The token cut
// itself (withinTokenRooms, limitToTokenRooms in identity/index.ts) stays
// the lookup behind inTokenRooms. Cedar decides (rules/room.cedar); the TS
// rules it replaced are frozen in server/test-support/rooms-frozen.ts. A
// failure reads as no access: the room drops out, and a guard answers as
// for a room the caller does not reach.

import {
  decide,
  POLICY_ENGINE_ERROR,
  POLICY_FACTS_INVALID,
  type DecisionAnswer,
  type PolicyRequest,
} from "./core.ts";

export type RoomAccessRequest = Extract<
  PolicyRequest,
  { action: "room.access" }
>;

export type RoomUse = "room" | "all" | "guard";

// The lookups of room.access. user: the member's record (null or
// undefined: no user, so no room). grants: the grant list to read, when it
// is not the record's own (update_user's new grants). isLobby and roomId:
// "room" and "guard". liveRoomIds: "all" and "guard", every live room, the
// lobby included. tokenRooms: "guard" only, the rooms of a room-limited API
// token, or null.
export interface RoomAccessInput {
  use: RoomUse;
  user:
    | { role: "owner" | "member"; allowedRooms: readonly string[] }
    | null
    | undefined;
  roomId?: string;
  grants?: readonly string[];
  isLobby?(roomId: string): boolean;
  liveRoomIds?(): readonly string[];
  tokenRooms?: readonly string[] | null;
}

// Every live room but the lobby is in the grants.
function grantsAll(input: RoomAccessInput, grants: readonly string[]): boolean {
  const live = input.liveRoomIds?.() ?? [];
  return live.every(
    (id) => input.isLobby?.(id) === true || grants.includes(id),
  );
}

// The facts, read in the rules' order: a fact the answer no longer needs
// is not read and is false. "guard" reads grantedAll last (the loop over
// the live rooms), only when owner, lobby and granted are all false.
export function loadRoomAccessFacts(input: RoomAccessInput): RoomAccessRequest {
  const principal = {
    hasUser: false,
    owner: false,
    granted: false,
    grantedAll: false,
    tokenLimited: false,
    inTokenRooms: false,
  };
  const resource = { use: input.use, lobby: false };
  const req: RoomAccessRequest = {
    action: "room.access",
    principal,
    resource,
    context: {},
  };
  const user = input.user;
  if (!user) return req;
  principal.hasUser = true;
  const grants = input.grants ?? user.allowedRooms;
  const roomId = input.roomId ?? "";
  if (input.use === "guard" && input.tokenRooms) {
    principal.tokenLimited = true;
    principal.inTokenRooms = input.tokenRooms.includes(roomId);
    if (!principal.inTokenRooms) return req;
  }
  if (input.use === "all") {
    principal.owner = user.role === "owner";
    if (!principal.owner) principal.grantedAll = grantsAll(input, grants);
    return req;
  }
  resource.lobby = input.isLobby?.(roomId) === true;
  if (resource.lobby) return req;
  principal.owner = user.role === "owner";
  if (principal.owner) return req;
  principal.granted = grants.includes(roomId);
  if (principal.granted || input.use === "room") return req;
  principal.grantedAll = grantsAll(input, grants);
  return req;
}

// The answer of rules/room.cedar: true, false or a failure of the policy
// core (policy_facts_invalid, policy_engine_error).
function accessAllowed(req: RoomAccessRequest): DecisionAnswer {
  const decision = decide(req);
  if (decision.allow) return true;
  if (
    decision.code === POLICY_FACTS_INVALID ||
    decision.code === POLICY_ENGINE_ERROR
  )
    return decision.code;
  return false;
}

// The answers of one batch (one set build), by fact set: the answer is a
// function of the facts, and a set's candidates share at most two fact
// sets, so a set of N rooms makes at most two decisions, not N.
export type RoomAccessMemo = Map<string, boolean>;

function factsKey(req: RoomAccessRequest): string {
  const { principal: p, resource: r } = req;
  return [
    r.use,
    r.lobby,
    p.hasUser,
    p.owner,
    p.granted,
    p.grantedAll,
    p.tokenLimited,
    p.inTokenRooms,
  ]
    .map(String)
    .join(",");
}

// room.access's answer. A failure of the policy core (policy_facts_invalid,
// policy_engine_error) reads as no access; decide() records the event.
// memo: the answers of the batch this call is part of (a set build).
export function roomAccess(
  input: RoomAccessInput,
  memo?: RoomAccessMemo,
): boolean {
  const req = loadRoomAccessFacts(input);
  const key = memo ? factsKey(req) : "";
  const known = memo?.get(key);
  if (known !== undefined) return known;
  const answer = accessAllowed(req);
  const allowed =
    answer !== POLICY_FACTS_INVALID &&
    answer !== POLICY_ENGINE_ERROR &&
    answer === true;
  memo?.set(key, allowed);
  return allowed;
}

// A member's record as the set form reads it.
export interface RoomSetUser {
  role: "owner" | "member";
  allowedRooms: readonly string[];
}

// Whether roomId is in accessibleRoomSet(user, grants), with one
// room.access decision: the candidate test (an owner: a live ordinary
// room, never the lobby; a member: grants ?? allowedRooms, stale and
// unknown ids included), then use "room" with the grants. The set is built
// from this test, so the two cannot drift.
export function roomInAccessibleSet(
  input: {
    user: RoomSetUser;
    roomId: string;
    grants?: readonly string[];
    isOrdinaryRoom(roomId: string): boolean;
    isLobby(roomId: string): boolean;
  },
  memo?: RoomAccessMemo,
): boolean {
  const { user, roomId } = input;
  const owner = user.role === "owner";
  const candidate = owner
    ? input.isOrdinaryRoom(roomId)
    : (input.grants ?? user.allowedRooms).includes(roomId);
  return (
    candidate &&
    roomAccess(
      {
        use: "room",
        user,
        roomId,
        grants: owner ? undefined : input.grants,
        isLobby: (id) => input.isLobby(id),
      },
      memo,
    )
  );
}

// The rooms a member reaches, as a set: an owner's live ordinary rooms
// (never the lobby), a member's grants ?? allowedRooms (stale ids
// included), each through roomInAccessibleSet. One memo per build, so a
// set makes one decision per distinct fact set, not one per room.
export function accessibleRoomSet(input: {
  user: RoomSetUser;
  grants?: readonly string[];
  ordinaryRoomIds(): readonly string[];
  isLobby(roomId: string): boolean;
}): Set<string> {
  const { user } = input;
  const ordinary = user.role === "owner" ? input.ordinaryRoomIds() : null;
  const ordinarySet = ordinary ? new Set(ordinary) : null;
  const candidates = ordinary ?? input.grants ?? user.allowedRooms;
  const memo: RoomAccessMemo = new Map();
  return new Set(
    candidates.filter((roomId) =>
      roomInAccessibleSet(
        {
          user,
          roomId,
          grants: input.grants,
          isOrdinaryRoom: (id) => ordinarySet?.has(id) === true,
          isLobby: (id) => input.isLobby(id),
        },
        memo,
      ),
    ),
  );
}
