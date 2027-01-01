// The office's wiring of server/push-start.ts: the records, the push devices
// and the rooms, and the two ways a room comes to a member (a write of their
// access, and a new room that an owner reaches by rule).

import {
  agentManager,
  pagerSettings,
  webPushStore,
} from "./office-managers.ts";
import {
  createPushStart,
  newRoomsAtPush,
  type PushStartService,
} from "./push-start.ts";
import {
  getUserById,
  listUsers,
  setRoomsToPushAtAccess,
  updateUserById,
} from "./users.ts";
import type { PushStart, UserRecord } from "../shared/types.ts";

interface OfficePushStartDeps {
  accessibleRoomIdsFor(user: UserRecord): Set<string>;
  isLobbyRoom(roomId: string): boolean;
  applyViewChange(
    userId: string,
    change: { pushRooms: readonly string[]; pushStart?: PushStart },
  ): boolean;
}

let office: OfficePushStartDeps | null = null;
let service: PushStartService | null = null;

// The live rooms that the member reaches, without the lobby.
function reach(user: UserRecord): string[] {
  const live = new Set(agentManager.getOrdinaryRooms().map((room) => room.id));
  return [...office!.accessibleRoomIdsFor(user)].filter(
    (id) => live.has(id) && !office!.isLobbyRoom(id),
  );
}

// At each start of the office, before it listens.
export function startPushStart(deps: OfficePushStartDeps): void {
  office = deps;
  service = createPushStart({
    users: listUsers,
    user: (userId) => getUserById(userId) ?? null,
    hadDevice: (userId) =>
      webPushStore.ring(userId) !== null ||
      webPushStore.memberIds().includes(userId),
    tabRooms: (user) => {
      const off = new Set([...user.hidden, ...user.tucked]);
      return reach(user).filter((id) => !off.has(id));
    },
    setAnswersOnce: (userId) =>
      void pagerSettings.update(userId, { answerRings: "once" }),
    save: (userId, { pushStart, pushRooms }) =>
      pushRooms
        ? deps.applyViewChange(userId, { pushRooms, pushStart })
        : updateUserById(userId, { pushStart }).ok,
  });
  // In the same write as the access, so every reader of that write's record
  // sees the room where it starts.
  setRoomsToPushAtAccess((before, after) =>
    newRoomsAtPush(before, reach(before), reach(after)),
  );
  service.markOld();
}

// A device or phone of the member is saved.
export function pushDeviceOn(userId: string): void {
  service?.deviceOn(userId);
}

// A room was created: an owner reaches it by rule, with no write of their
// record.
export function pushNewRoomOfOwners(roomId: string): void {
  for (const user of listUsers()) {
    if (user.role !== "owner") continue;
    const after = reach(user);
    const before = after.filter((id) => id !== roomId);
    const add = newRoomsAtPush(user, before, after);
    if (add.length > 0)
      office!.applyViewChange(user.id, {
        pushRooms: [...user.pushRooms, ...add],
      });
  }
}
