// The TS room access rules as they decided before the switch (task
// 00d83732, slice 19), copied verbatim from main 7eb1fa49 apart from names
// and the live lookups, which come in `world`: canAccess,
// sessionHasFullRoomAccess, roomAllowedForSession, accessibleRoomIdsFor and
// the guard reader hasRoomAccessForUser of server/isomux-office.ts, the
// token cut of guard-deps hasRoomAccess (server/identity/guard-deps.ts with
// withinTokenRooms of server/identity/index.ts), and the room chats of a
// record (office-session-projection.ts roomChatIdsOfRecord, without its
// pack check). TEST ONLY: no production file imports it, and it imports
// types only. It is the oracle of the room access grids. A later change to
// a room access rule edits rules/room.cedar and this copy in the same
// commit.

export interface FrozenRoomUser {
  role: "owner" | "member";
  allowedRooms: readonly string[];
}

export interface FrozenRoomWorld {
  getUserById(userId: string): FrozenRoomUser | null;
  // Every live room, the lobby included (agentManager.getRooms).
  rooms: readonly string[];
  // The live rooms but the lobby (agentManager.getOrdinaryRooms).
  ordinaryRooms: readonly string[];
  isLobbyRoom(roomId: string): boolean;
}

export function frozenCanAccess(
  w: FrozenRoomWorld,
  user: FrozenRoomUser,
  roomId: string,
): boolean {
  // Lobby access is universal; task scopes and room memory use ordinary rooms.
  if (w.isLobbyRoom(roomId)) return true;
  return user.role === "owner" || user.allowedRooms.includes(roomId);
}

export function frozenSessionHasFullRoomAccess(
  w: FrozenRoomWorld,
  userId: string,
): boolean {
  const user = w.getUserById(userId);
  if (!user) return false;
  if (user.role === "owner") return true; // rule: owners can access every room
  for (const r of w.rooms) {
    if (!frozenCanAccess(w, user, r)) return false;
  }
  return true;
}

export function frozenRoomAllowedForSession(
  w: FrozenRoomWorld,
  userId: string,
  roomId: string,
): boolean {
  const user = w.getUserById(userId);
  if (!user) return false;
  return frozenCanAccess(w, user, roomId);
}

export function frozenAccessibleRoomIdsFor(
  w: FrozenRoomWorld,
  user: FrozenRoomUser,
  allowedRoomsOverride?: readonly string[],
): Set<string> {
  if (user.role === "owner") {
    return new Set(w.ordinaryRooms);
  }
  return new Set(allowedRoomsOverride ?? user.allowedRooms);
}

// The guard reader (buildLiveGuardDeps hasRoomAccessForUser).
export function frozenHasRoomAccessForUser(
  w: FrozenRoomWorld,
  userId: string,
  roomId: string,
): boolean {
  return (
    frozenSessionHasFullRoomAccess(w, userId) ||
    frozenRoomAllowedForSession(w, userId, roomId)
  );
}

// guard-deps hasRoomAccess. tokenRooms: identity.apiTokenLimits?.rooms.
export function frozenHasRoomAccess(
  w: FrozenRoomWorld,
  userId: string | null,
  tokenRooms: readonly string[] | undefined,
  roomId: string,
): boolean {
  // A null userId (an identity with no owning user) has access to nothing.
  if (!userId) return false;
  // A room-limited API token reaches a room only while its member does too.
  if (!(tokenRooms?.includes(roomId) ?? true)) return false;
  return frozenHasRoomAccessForUser(w, userId, roomId);
}

// The room chats a record reaches, past the pack check.
export function frozenRoomChatIds(
  w: FrozenRoomWorld,
  record: FrozenRoomUser,
  lobbyId: string,
): Set<string> {
  const ids = new Set<string>();
  ids.add(lobbyId);
  for (const room of w.rooms) {
    if (w.isLobbyRoom(room)) continue;
    if (record.role === "owner" || record.allowedRooms.includes(room))
      ids.add(room);
  }
  return ids;
}
