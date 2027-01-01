// How a member's notifications begin (server/push-start.ts, task 04db1d0c).
//
// Pins: the first device ever takes the rooms on the tab bar to Push and
// agents' answers to "once", one time; who had a device or a room at Push
// before keeps everything; a failed write leaves no mark, so the next device
// tries again, and the device itself is never refused. A later room of a
// raised member starts at Push, unless they turned every room off.
//
// Seam: the records and the writes are in memory. The real office is in
// server/test-support/push-start-office.test.ts.

import { afterEach, describe, expect, it } from "bun:test";
import {
  createPushStart,
  newRoomsAtPush,
  type PushStartDeps,
} from "./push-start.ts";
import type { UserRecord } from "../shared/types.ts";
import {
  captureConsole,
  restoreConsole,
} from "./test-support/console-lines.ts";

afterEach(() => restoreConsole());

type Rec = Pick<UserRecord, "id" | "pushRooms" | "pushStart">;

function world(members: Partial<Rec>[], over: Partial<PushStartDeps> = {}) {
  const users = new Map<string, Rec>(
    members.map((m, n) => {
      const id = m.id ?? `u${n + 1}`;
      return [id, { pushRooms: [], ...m, id }];
    }),
  );
  // In the order of the writes.
  const wrote: string[] = [];
  const had = new Set<string>();
  const service = createPushStart({
    users: () => [...users.values()] as UserRecord[],
    user: (id) => (users.get(id) as UserRecord | undefined) ?? null,
    hadDevice: (id) => had.has(id),
    tabRooms: () => ["r1", "r2"],
    setAnswersOnce: (id) => void wrote.push(`${id} once`),
    save: (id, change) => {
      wrote.push(
        `${id} ${change.pushStart} ${(change.pushRooms ?? ["as before"]).join("+")}`,
      );
      users.set(id, {
        ...users.get(id)!,
        pushStart: change.pushStart,
        ...(change.pushRooms ? { pushRooms: [...change.pushRooms] } : {}),
      });
      return true;
    },
    ...over,
  });
  return { users, wrote, had, service };
}

describe("push start: the first device", () => {
  it("takes the tab bar's rooms to Push with the mark in one write, after the answers; the next device changes nothing", () => {
    const w = world([{}]);
    w.service.deviceOn("u1");
    expect(w.wrote).toEqual(["u1 once", "u1 raised r1+r2"]);
    // The member turns every room off, then adds a device.
    w.users.get("u1")!.pushRooms = [];
    w.service.deviceOn("u1");
    expect(w.wrote).toHaveLength(2);
  });

  it("keeps the rooms of a member who chose some already", () => {
    const w = world([{ pushRooms: ["r2"] }]);
    w.service.deviceOn("u1");
    expect(w.wrote).toEqual(["u1 kept as before"]);
  });

  it("marks a member with no room on the tab bar too: the first room that comes starts at Push", () => {
    const w = world([{}], { tabRooms: () => [] });
    w.service.deviceOn("u1");
    expect(w.users.get("u1")!.pushStart).toBe("raised");
    expect(w.users.get("u1")!.pushRooms).toEqual([]);
  });

  it("does nothing for a member who kept theirs, or who is gone", () => {
    const w = world([{ pushStart: "kept" }]);
    w.service.deviceOn("u1");
    w.service.deviceOn("nobody");
    expect(w.wrote).toEqual([]);
  });

  it("a write that fails leaves no mark and does not throw, and the next device does it", () => {
    captureConsole();
    for (const [what, fail] of [
      [
        "the answers",
        {
          setAnswersOnce: () => {
            throw new Error("disk full");
          },
        },
      ],
      ["the record is not saved", { save: () => false }],
      [
        "the record throws",
        {
          save: () => {
            throw new Error("disk full");
          },
        },
      ],
    ] as [string, Partial<PushStartDeps>][]) {
      const w = world([{}], fail);
      w.service.deviceOn("u1");
      expect([what, w.users.get("u1")!.pushStart]).toEqual([what, undefined]);
      // Without its answers set to "once", no room may go to Push.
      expect([what, w.users.get("u1")!.pushRooms]).toEqual([what, []]);
      expect([what, w.wrote.some((line) => line.includes("raised"))]).toEqual([
        what,
        false,
      ]);
    }
  });
});

describe("push start: at the boot", () => {
  it("marks who has or had a device, or a room at Push, and nobody else; no mark changes", () => {
    const w = world([
      { id: "device" },
      { id: "rooms", pushRooms: ["r1"] },
      { id: "new" },
      { id: "raised", pushStart: "raised", pushRooms: ["r1"] },
      { id: "kept", pushStart: "kept" },
    ]);
    for (const id of ["device", "raised", "kept"]) w.had.add(id);
    w.service.markOld();
    expect(w.wrote.sort()).toEqual([
      "device kept as before",
      "rooms kept as before",
    ]);
    w.service.markOld();
    expect(w.wrote).toHaveLength(2);
  });

  it("marks nobody when the devices cannot be read, and does it at the next boot", () => {
    captureConsole();
    let readable = false;
    const w = world([{ id: "rooms", pushRooms: ["r1"] }, { id: "device" }], {
      hadDevice: (id) => {
        if (!readable) throw new Error("EACCES");
        return id === "device";
      },
    });
    w.service.markOld();
    expect(w.wrote).toEqual([]);
    readable = true;
    w.service.markOld();
    expect(w.wrote).toHaveLength(2);
  });

  it("one record that is not saved stops neither the others nor the boot", () => {
    captureConsole();
    const tried: string[] = [];
    const w = world(
      [
        { id: "a", pushRooms: ["r1"] },
        { id: "b", pushRooms: ["r1"] },
        { id: "c", pushRooms: ["r1"] },
      ],
      {
        save: (id) => {
          tried.push(id);
          if (id === "a") throw new Error("disk full");
          return id !== "b";
        },
      },
    );
    w.service.markOld();
    expect(tried).toEqual(["a", "b", "c"]);
  });
});

describe("push start: a room that comes later", () => {
  const user = (over: Partial<UserRecord> = {}) => ({
    pushStart: "raised" as const,
    pushRooms: ["r1"],
    hidden: [] as string[],
    tucked: [] as string[],
    ...over,
  });

  it("starts at Push for a raised member with a room at Push, or with no room before", () => {
    expect(newRoomsAtPush(user(), ["r1", "r2"], ["r1", "r2", "r3"])).toEqual([
      "r3",
    ]);
    expect(newRoomsAtPush(user({ pushRooms: [] }), [], ["r1", "r2"])).toEqual([
      "r1",
      "r2",
    ]);
  });

  it("does not for anybody else, and a room that goes takes none to Push", () => {
    for (const [who, u, before, after] of [
      ["turned every room off", user({ pushRooms: [] }), ["r1"], ["r1", "r2"]],
      ["kept theirs", user({ pushStart: "kept" }), ["r1"], ["r1", "r2"]],
      ["no device yet", user({ pushStart: undefined }), ["r1"], ["r1", "r2"]],
      ["no device, no room", user({ pushStart: undefined }), [], ["r1"]],
      ["lost a room", user(), ["r1", "r2"], ["r1"]],
      ["nothing new", user(), ["r1", "r2"], ["r2", "r1"]],
    ] as const)
      expect([who, newRoomsAtPush(u, before, after)]).toEqual([who, []]);
  });

  it("leaves a room that the member had hidden or tucked before as it is", () => {
    expect(
      newRoomsAtPush(
        user({ hidden: ["r3"], tucked: ["r4"] }),
        ["r1"],
        ["r1", "r3", "r4", "r5"],
      ),
    ).toEqual(["r5"]);
  });
});
