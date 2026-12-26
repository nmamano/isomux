// The conformance block of ChatFiles.tla against the server: each answer is
// read off the behavior of the chat stores (READ_ANSWER, READS_AFTER_APPEND,
// FAILED_APPEND_FORGETS) and of a running office (CONTAINED: a connect and an
// access change go on past a chat that cannot be read).
//
// A read fails because the file's read bit is off (makeUnreadable).

import { afterEach, describe, expect, it, spyOn } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  startTestServer,
  type SeededIdentity,
  type TestServer,
  type TestSocket,
} from "../../server/test-support/harness.ts";
import {
  makeUnreadable,
  outcome,
  whileUnreadable,
} from "../../server/test-support/unreadable.ts";
import { createMemberDms } from "../../server/member-dms.ts";
import { createMembersChatStore } from "../../server/members-chat.ts";
import { getUserByName } from "../../server/users.ts";
import {
  LOBBY_ROOM_ID,
  type MemberDmSummary,
  type MembersChatMessage,
  type MembersChatSummary,
  type RoomWire,
} from "../../shared/types.ts";
import {
  parseConformanceBlock,
  str,
  stringSet,
  type TlaValue,
} from "../tla-literal.ts";

const DEFS = parseConformanceBlock(
  fs.readFileSync(join(import.meta.dir, "ChatFiles.tla"), "utf8"),
);
const def = (name: string): TlaValue => {
  const value = DEFS.get(name);
  if (!value) throw new Error(`${name} is not in the conformance block`);
  return value;
};
const flag = (name: string): string => str(def(name), name);
const TF = (b: boolean) => (b ? "T" : "F");

const undos: (() => void)[] = [];
let server: TestServer | null = null;
afterEach(async () => {
  // Last in, first out: a file is readable again before its folder goes.
  for (const undo of undos.splice(0).reverse()) undo();
  await server?.stop();
  server = null;
});
const breakRead = (path: string) => {
  const undo = makeUnreadable(path);
  undos.push(undo);
  return undo;
};

const author = { userId: "ana", userName: "Ana" };

describe("ChatFiles.tla conformance block: the stores", () => {
  let dir: string;
  const fresh = () => {
    const made = fs.mkdtempSync(join(tmpdir(), "chat-files-"));
    undos.push(() => fs.rmSync(made, { recursive: true, force: true }));
    dir = made;
    return made;
  };
  const monthFile = () =>
    join(
      dir,
      fs.readdirSync(dir).find((n) => n.endsWith(".jsonl"))!,
    );

  it("READ_ANSWER: what each read gives for a missing file and for a failed read", () => {
    // Each kind: a chat on disk, the file, and a read of it by a store that
    // holds nothing yet. The read's "nothing" is the empty answer.
    const kinds: Record<
      string,
      () => { path: string; read: () => unknown; nothing: unknown }
    > = {
      month: () => {
        const m = createMembersChatStore(fresh()).post({
          ...author,
          content: "x",
        });
        return {
          path: monthFile(),
          read: () => createMembersChatStore(dir).get(m.id),
          nothing: null,
        };
      },
      reads: () => {
        const store = createMembersChatStore(fresh());
        store.setReadPointer("ana", store.post({ ...author, content: "x" }).id);
        return {
          path: join(dir, "reads.json"),
          read: () => createMembersChatStore(dir).getReadPointer("ana"),
          nothing: null,
        };
      },
      folder: () => {
        createMembersChatStore(fresh()).post({ ...author, content: "x" });
        return {
          path: dir,
          read: () => createMembersChatStore(dir).page().messages.length,
          nothing: 0,
        };
      },
      meta: () => {
        createMemberDms(fresh()).open(
          { id: "ana", name: "Ana" },
          { id: "ben", name: "Ben" },
        );
        return {
          path: join(dir, "ana-ben", "meta.json"),
          read: () => createMemberDms(dir).existing("ana", "ben"),
          nothing: null,
        };
      },
    };
    const rows: string[] = [];
    for (const [kind, make] of Object.entries(kinds)) {
      const { path, read, nothing } = make();
      const answer = () => {
        const got = outcome(read);
        if (got === "throws") return "fail";
        return got.value === nothing ? "empty" : "read";
      };
      // The enabling condition: the file holds something.
      expect({ kind, whole: answer() }).toEqual({ kind, whole: "read" });
      rows.push(`${kind} error ${whileUnreadable(path, answer)}`);
      fs.rmSync(path, { recursive: true });
      rows.push(`${kind} missing ${answer()}`);
    }
    const table = def("READ_ANSWER");
    if (table.kind !== "set") throw new Error("READ_ANSWER is not a set");
    expect(rows.sort()).toEqual(
      table.items
        .map((row) => {
          if (row.kind !== "seq") throw new Error("READ_ANSWER: not a row");
          return row.items.map((x) => str(x, "READ_ANSWER")).join(" ");
        })
        .sort(),
    );
  });

  it("READS_AFTER_APPEND: whether a post needs a read after its line is written", () => {
    const store = createMembersChatStore(fresh());
    // The month is in memory.
    store.post({ ...author, content: "one" });
    const posted = whileUnreadable(monthFile(), () =>
      outcome(() => store.post({ ...author, content: "two" })),
    );
    // The enabling condition: the line is on disk.
    expect(
      createMembersChatStore(dir)
        .page()
        .messages.map((m) => m.content),
    ).toEqual(["one", "two"]);
    const answered = posted !== "throws" && posted.value?.content === "two";
    expect(TF(!answered)).toBe(flag("READS_AFTER_APPEND"));
  });

  it("FAILED_APPEND_FORGETS: after a failed write memory takes what the disk holds", () => {
    const store = createMembersChatStore(fresh());
    const m = store.post({ ...author, content: "one" });
    const real = fs.appendFileSync;
    const append = spyOn(fs, "appendFileSync").mockImplementation(((
      path: string,
      line: string,
    ) => {
      real(path, line.slice(0, -1));
      throw Object.assign(new Error("no space left"), { code: "ENOSPC" });
    }) as typeof fs.appendFileSync);
    try {
      expect(outcome(() => store.delete(m.id))).toBe("throws");
    } finally {
      append.mockRestore();
    }
    // The enabling condition: the delete is on disk.
    expect(createMembersChatStore(dir).get(m.id)).toBeNull();
    expect(TF(store.get(m.id) === null)).toBe(flag("FAILED_APPEND_FORGETS"));
  });
});

// ---------------------------------------------------------------------------

interface Member {
  session: string;
  id: string;
}

// Nil owns the office; Mia and Pau are members with no room.
async function office() {
  const srv = await startTestServer();
  server = srv;
  srv.agentManager.ensureLobby();
  const m = (s: SeededIdentity): Member => ({
    session: s.rawSessionId,
    id: getUserByName(s.username)!.id,
  });
  return {
    srv,
    nil: m(await srv.seedOwner("Nil")),
    mia: m(await srv.seedMember("Mia")),
    pau: m(await srv.seedMember("Pau")),
    room: (name: string) => srv.agentManager.createRoom(name),
  };
}

async function call(
  srv: TestServer,
  who: Member,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: unknown }> {
  const res = await srv.http(path, {
    method,
    rawSessionId: who.session,
    ...(body !== undefined
      ? {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function say(srv: TestServer, who: Member, base: string, text: string) {
  const res = await call(srv, who, "POST", base, { text });
  expect({ base, status: res.status }).toEqual({ base, status: 201 });
  return res.body as MembersChatMessage;
}

async function markRead(
  srv: TestServer,
  who: Member,
  base: string,
  lastReadId: string,
) {
  const res = await call(srv, who, "POST", `${base}/read`, { lastReadId });
  expect({ base, status: res.status }).toEqual({ base, status: 200 });
}

const roomChat = (roomId: string) => `/api/rooms/${roomId}/chat`;
const dmChat = (peerId: string) => `/api/users/${peerId}/chat`;

async function grant(srv: TestServer, nil: Member, rooms: string[]) {
  const res = await call(srv, nil, "PUT", "/api/users/Mia/access", {
    allowedRooms: rooms,
  });
  expect(res.status).toBe(200);
}

interface FullState {
  rooms: RoomWire[];
  roomChats?: Record<string, MembersChatSummary>;
  memberDms?: MemberDmSummary[];
}

// The next full_state after `mark`, or null when none comes.
async function fullStateAfter(
  ws: TestSocket,
  mark: number,
): Promise<FullState | null> {
  const deadline = Date.now() + 1500;
  for (;;) {
    const found = (ws.messages.slice(mark) as { type?: string }[]).find(
      (m) => m.type === "full_state",
    );
    if (found) return found as unknown as FullState;
    if (Date.now() > deadline) return null;
    await Bun.sleep(10);
  }
}

// What the office logs while the step runs.
async function logged<T>(
  step: () => Promise<T>,
): Promise<{ value: T; log: string }> {
  const lines: unknown[] = [];
  const spies = (["error", "warn"] as const).map((level) =>
    spyOn(console, level).mockImplementation((...args: unknown[]) => {
      lines.push(...args);
    }),
  );
  try {
    return { value: await step(), log: lines.map(String).join("\n") };
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

const connectState = (srv: TestServer, who: Member) =>
  logged(async () => fullStateAfter(await srv.connectWs(who.session), 0));

describe("ChatFiles.tla conformance block: CONTAINED", () => {
  const contained = stringSet(def("CONTAINED"), "CONTAINED");

  it("names the two callers tested below", () => {
    expect([...contained].sort()).toEqual(["accessChange", "snapshot"]);
  });

  it("snapshot: a connect sends full_state with the true counts of every chat it can read", async () => {
    const { srv, nil, mia, pau, room } = await office();
    const [good, badMarks, badOld] = ["Good", "Marks", "Old"].map(room);
    // badOld has a month from before the office, which only the pins need.
    const badOldDir = join(srv.stateRoot, "room-chats", badOld);
    const january = Date.UTC(2026, 0, 5);
    createMembersChatStore(badOldDir, { now: () => january }).post({
      ...author,
      content: "january",
    });
    const rooms = [good, badMarks, badOld];
    for (const id of rooms) await say(srv, nil, roomChat(id), "before");
    // The grant marks each room read for Mia.
    await grant(srv, nil, rooms);
    for (const id of rooms) await say(srv, nil, roomChat(id), "after");
    const first = await say(srv, nil, dmChat(mia.id), "hi Mia");
    await say(srv, pau, dmChat(mia.id), "hello Mia");
    // Mia's mark in the 1:1 chat with Nil makes its reads.json.
    await markRead(srv, mia, dmChat(nil.id), first.id);
    await say(srv, nil, dmChat(mia.id), "one more");
    const nilDm = [nil.id, mia.id].sort().join("-");

    breakRead(join(srv.stateRoot, "room-chats", badMarks, "reads.json"));
    breakRead(join(badOldDir, "2026-01.jsonl"));
    breakRead(join(srv.stateRoot, "member-dms", nilDm, "reads.json"));
    const { value: state, log } = await connectState(srv, mia);
    expect(state !== null).toBe(contained.includes("snapshot"));
    const chats = state!.roomChats!;
    expect({
      good: [chats[good]?.unread, chats[good]?.pins],
      badMarks: chats[badMarks],
      badOld: [chats[badOld]?.unread, "pins" in chats[badOld]],
      lobby: chats[LOBBY_ROOM_ID]?.unread,
    }).toEqual({
      good: [1, 0],
      // The row stays, and the pins, which can be read, are true.
      badMarks: { readPointer: null, unread: 0, pins: 0 },
      // The unread count does not need the month that fails.
      badOld: [1, false],
      lobby: 0,
    });
    const dm = (peerId: string) =>
      state!.memberDms?.find((d) => d.peerId === peerId);
    expect([dm(nil.id)?.unread, dm(pau.id)?.unread]).toEqual([0, 1]);
    for (const id of [badMarks, badOld, nilDm]) expect(log).toContain(id);
  });

  it("snapshot: with an unreadable 1:1 folder the office comes without a 1:1 list, never with an empty one", async () => {
    const { srv, nil, mia } = await office();
    await say(srv, nil, dmChat(mia.id), "hi Mia");
    const undo = breakRead(join(srv.stateRoot, "member-dms"));
    const { value: state } = await connectState(srv, mia);
    expect(state !== null).toBe(contained.includes("snapshot"));
    expect({
      roomChats: "roomChats" in state!,
      memberDms: "memberDms" in state!,
    }).toEqual({ roomChats: true, memberDms: false });
    // The list route fails, and works again after.
    const list = () => call(srv, mia, "GET", "/api/member-chats");
    const { value: during } = await logged(list);
    expect(during.status).toBe(500);
    undo();
    const after = await list();
    expect({
      status: after.status,
      chats: (after.body as { chats: MemberDmSummary[] }).chats.length,
    }).toEqual({ status: 200, chats: 1 });
  });

  it("accessChange: the member's sockets get their new rooms, and the other new chats open read", async () => {
    const { srv, nil, mia, room } = await office();
    const [lost, bad, good] = ["Lost", "Bad", "Good"].map(room);
    await grant(srv, nil, [lost]);
    const inBad = await say(srv, nil, roomChat(bad), "old post");
    await say(srv, nil, roomChat(good), "old post");
    // The owner's mark makes bad's reads.json.
    await markRead(srv, nil, roomChat(bad), inBad.id);
    const reads = join(srv.stateRoot, "room-chats", bad, "reads.json");
    const before = fs.readFileSync(reads, "utf8");
    const ws = await srv.connectWs(mia.session);
    await ws.waitFor("full_state");
    const from = ws.messages.length;

    const undo = breakRead(reads);
    const { value: state, log } = await logged(async () => {
      await grant(srv, nil, [bad, good]);
      return fullStateAfter(ws, from);
    });
    undo();
    expect(state !== null).toBe(contained.includes("accessChange"));
    const ids = state!.rooms.map((r) => r.id);
    expect(
      [lost, bad, good].map((id) => [
        ids.includes(id),
        id in state!.roomChats!,
      ]),
    ).toEqual([
      [false, false],
      [true, true],
      [true, true],
    ]);
    expect({
      bad: fs.readFileSync(reads, "utf8"),
      good: state!.roomChats![good].unread,
      goodMarked: state!.roomChats![good].readPointer !== null,
    }).toEqual({ bad: before, good: 0, goodMarked: true });
    expect(log).toContain(bad);
  });
});
