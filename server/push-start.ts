// How a member's notifications begin (internal-docs/notifications-design.md).
// The first device a member ever turns on takes the rooms on their tab bar to
// Push, one time, and sets agents' answers to "once". Who had a device or a
// room at Push before keeps what they have.
//
// LEAF: the records, the devices and the writes are injected.

import { errMessage } from "../shared/errors.ts";
import type { PushStart, UserRecord } from "../shared/types.ts";

export interface PushStartDeps {
  users(): readonly UserRecord[];
  user(userId: string): UserRecord | null;
  // Whether the push store knows a device of theirs, now or earlier. Throws
  // when the store cannot be read.
  hadDevice(userId: string): boolean;
  // The rooms on the member's tab bar, without the lobby.
  tabRooms(user: UserRecord): readonly string[];
  // Agents' answers ring "once". May throw.
  setAnswersOnce(userId: string): void;
  // One write of the record: the mark and, when given, the rooms at Push. False
  // or a throw when it is not saved.
  save(
    userId: string,
    change: { pushStart: PushStart; pushRooms?: readonly string[] },
  ): boolean;
}

export interface PushStartService {
  // At boot, before the office listens: marks who had a device before.
  markOld(): void;
  // A device or phone of the member is saved. Never throws.
  deviceOn(userId: string): void;
}

export function createPushStart(deps: PushStartDeps): PushStartService {
  const log = (what: string, err: unknown) =>
    console.error(`[push-start] ${what}: ${errMessage(err)}`);

  const save = (
    userId: string,
    change: { pushStart: PushStart; pushRooms?: readonly string[] },
  ) => {
    try {
      if (!deps.save(userId, change)) throw new Error("not saved");
    } catch (err) {
      log(`cannot mark member ${userId}`, err);
    }
  };

  return {
    markOld() {
      const old: string[] = [];
      try {
        for (const { id, pushStart, pushRooms } of deps.users())
          if (!pushStart && (deps.hadDevice(id) || pushRooms.length > 0))
            old.push(id);
      } catch (err) {
        // Nobody now: a guess would take a member's first time away.
        log("cannot read the devices", err);
        return;
      }
      for (const id of old) save(id, { pushStart: "kept" });
    },

    deviceOn(userId) {
      try {
        const user = deps.user(userId);
        if (!user || user.pushStart) return;
        if (user.pushRooms.length > 0) {
          save(userId, { pushStart: "kept" });
          return;
        }
        // First: with the rooms alone at Push, every answer would ring.
        deps.setAnswersOnce(userId);
        save(userId, { pushStart: "raised", pushRooms: deps.tabRooms(user) });
      } catch (err) {
        log(`cannot turn on the rooms of member ${userId}`, err);
      }
    },
  };
}

// The rooms that go to Push when what a member reaches grows from `before` to
// `after` (room ids, without the lobby). `user` is the record before. A member
// who turned every room off gets none.
export function newRoomsAtPush(
  user: Pick<UserRecord, "pushStart" | "pushRooms" | "hidden" | "tucked">,
  before: readonly string[],
  after: readonly string[],
): string[] {
  if (user.pushStart !== "raised") return [];
  if (user.pushRooms.length === 0 && before.length > 0) return [];
  const not = new Set([...before, ...user.hidden, ...user.tucked]);
  return after.filter((id) => !not.has(id));
}
