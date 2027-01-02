// Phase 3c slice 4 - Presence projection, id-keyed wire.
//
// Presence is its own connectionId-keyed map (server/presence.ts). An inbound
// presence_update carries the sender's GLOBAL currentRoomId, which the server
// validates directly against the sender's room access (live room + canAccess,
// else null) and stores as-is. presence_list re-emits that stable id to every
// recipient, filtered to the rooms each recipient can see. There is no dense
// per-recipient remap anymore - the id is identical across recipients; only
// membership (is the room visible to this recipient?) is per-recipient.
//
// Determinism: a presence_update that changes visible state triggers a
// synchronous pushPresenceListToEachWs; value-based waiters (or a count-based
// wait when asserting an omission / a no-op-on-the-id change) settle without
// arbitrary sleeps.

import { sessionCookieName } from "../auth.ts";
import { describe, it, expect, afterEach } from "bun:test";
import {
  startTestServer,
  type TestServer,
  type TestSocket,
} from "./harness.ts";
import type { PresenceInfo } from "../../shared/types.ts";
import { getUserByName } from "../users.ts";
import { sweepStaleGhosts } from "../isomux-office.ts";
import { PRESENCE_STALE_MS, atOffice, inChat, lastUse } from "../presence.ts";

let server: TestServer | null = null;

afterEach(async () => {
  await server?.stop();
  server = null;
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Msg = Record<string, unknown>;
const bag = (sock: TestSocket): Msg[] => sock.messages as Msg[];

async function waitForMessageWhere(
  sock: TestSocket,
  pred: (m: Msg) => boolean,
  timeoutMs = 2000,
): Promise<Msg> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = bag(sock).find(pred);
    if (found) return found;
    if (Date.now() > deadline) {
      throw new Error(
        `waitForMessageWhere timed out; saw types: [${bag(sock)
          .map((m) => m.type)
          .join(", ")}]`,
      );
    }
    await sleep(5);
  }
}

function connectionIdOf(sock: TestSocket): string {
  const ctx = bag(sock).find((m) => m.type === "session_context");
  if (!ctx) throw new Error("no session_context on socket");
  return (ctx.context as { connectionId: string }).connectionId;
}

async function connectSettled(
  srv: TestServer,
  rawSessionId: string,
): Promise<TestSocket> {
  const sock = await srv.connectWs(rawSessionId);
  await sock.waitFor("presence_list");
  return sock;
}

async function setAccess(
  srv: TestServer,
  ownerRawSessionId: string,
  username: string,
  roomIds: string[],
): Promise<void> {
  // 3d.9b: the real REST users.setAccess route (owner-gated allowedRooms +
  // notif/default prune-clamp) replaces the retired WS update_user arm.
  const res = await srv.http(
    `/api/users/${encodeURIComponent(username)}/access`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ allowedRooms: roomIds }),
      rawSessionId: ownerRawSessionId,
    },
  );
  if (res.status >= 400) {
    throw new Error(`setAccess failed: ${res.status}`);
  }
}

function makeRoomsBeforeOwner(srv: TestServer, names: string[]): string[] {
  return names.map((n) => srv.agentManager.createRoom(n));
}

function presenceEntry(m: Msg, connectionId: string): PresenceInfo | undefined {
  return (m.entries as PresenceInfo[]).find(
    (e) => e.connectionId === connectionId,
  );
}

function presenceUpdate(sock: TestSocket, currentRoomId: string | null): void {
  sock.send({
    type: "presence_update",
    currentRoomId,
    focusedAgentId: null,
    viewMode: "office",
  });
}

// Count of presence_list messages a socket has received so far - for count-based
// waits when asserting an omission or an id-stable (value-unchanged) rebroadcast.
const presenceCount = (sock: TestSocket): number =>
  bag(sock).filter((m) => m.type === "presence_list").length;

async function waitForPresenceAfter(
  sock: TestSocket,
  before: number,
  label: string,
): Promise<void> {
  const deadline = Date.now() + 2000;
  while (presenceCount(sock) <= before) {
    if (Date.now() > deadline)
      throw new Error(`no presence rebroadcast: ${label}`);
    await sleep(5);
  }
}

describe("presence - id-keyed wire (Phase 3c slice 4)", () => {
  it("currentRoomId is the stable global id, identical across recipients", async () => {
    server = await startTestServer();
    const [r2, r3] = makeRoomsBeforeOwner(server, ["R2", "R3"]);
    const owner = await server.seedOwner("Morgan");
    const member = await server.seedMember("Mia");

    const ownerSock = await connectSettled(server, owner.rawSessionId);
    await setAccess(server, owner.rawSessionId, member.username, [r2, r3]);
    const memberSock = await connectSettled(server, member.rawSessionId);
    const memberCid = connectionIdOf(memberSock);

    presenceUpdate(memberSock, r3);

    // Both the owner (full access) and the member see the SAME stable id - no
    // per-recipient remap. R3 is visible to both, so both render the ghost.
    const ownerView = await waitForMessageWhere(
      ownerSock,
      (m) =>
        m.type === "presence_list" &&
        presenceEntry(m, memberCid)?.currentRoomId === r3,
    );
    const memberView = await waitForMessageWhere(
      memberSock,
      (m) =>
        m.type === "presence_list" &&
        presenceEntry(m, memberCid)?.currentRoomId === r3,
    );
    expect(presenceEntry(ownerView, memberCid)!.currentRoomId).toBe(r3);
    expect(presenceEntry(memberView, memberCid)!.currentRoomId).toBe(r3);
  });

  it("an inaccessible or unknown currentRoomId is clamped to null and the ghost is omitted; so is a focus outside the room", async () => {
    server = await startTestServer();
    const r1 = server.agentManager.getRooms()[0].id;
    const [r2, r3] = makeRoomsBeforeOwner(server, ["R2", "R3"]);
    const owner = await server.seedOwner("Morgan");
    const member = await server.seedMember("Mia");

    const ownerSock = await connectSettled(server, owner.rawSessionId);
    await setAccess(server, owner.rawSessionId, member.username, [r2, r3]);
    const memberSock = await connectSettled(server, member.rawSessionId);
    const memberCid = connectionIdOf(memberSock);

    // A valid ghost first, so we can observe it being dropped.
    presenceUpdate(memberSock, r2);
    await waitForMessageWhere(
      ownerSock,
      (m) => m.type === "presence_list" && !!presenceEntry(m, memberCid),
    );

    // A focus claim on an agent outside the ghost's room (here a room the
    // member cannot see) is clamped to null; one in the room is kept.
    const spawnIn = async (name: string, roomId: string) =>
      (await server!.agentManager.spawn(
        name,
        server!.workDir,
        "default",
        undefined,
        undefined,
        roomId,
      ))!.id;
    const hiddenAgent = await spawnIn("Hidden", r1);
    const roomAgent = await spawnIn("Here", r2);
    for (const [focusedAgentId, expected] of [
      [hiddenAgent, null],
      [roomAgent, roomAgent],
    ] as const) {
      memberSock.send({
        type: "presence_update",
        currentRoomId: r2,
        focusedAgentId,
        viewMode: "log",
      });
      const view = await waitForMessageWhere(
        ownerSock,
        (m) =>
          m.type === "presence_list" &&
          presenceEntry(m, memberCid)?.viewMode === "log" &&
          presenceEntry(m, memberCid)?.focusedAgentId === expected,
      );
      expect(presenceEntry(view, memberCid)!.currentRoomId).toBe(r2);
    }

    // R1 is a real room but NOT in the member's access → canAccess fails →
    // clamped to null → ghost omitted entirely. (An unknown id fails the
    // live-room check the same way.) The flip from r2 to null is a change, so
    // it rebroadcasts.
    const before = presenceCount(ownerSock);
    presenceUpdate(memberSock, r1);
    await waitForPresenceAfter(ownerSock, before, "inaccessible update");
    const lists = bag(ownerSock).filter((m) => m.type === "presence_list");
    expect(presenceEntry(lists[lists.length - 1], memberCid)).toBeUndefined();
  });

  it("a ghost in a room the recipient can't see is omitted for that recipient", async () => {
    server = await startTestServer();
    const r1 = server.agentManager.getRooms()[0].id;
    const [r2, r3] = makeRoomsBeforeOwner(server, ["R2", "R3"]);
    const owner = await server.seedOwner("Morgan");
    const member = await server.seedMember("Mia");

    const ownerSock = await connectSettled(server, owner.rawSessionId);
    await setAccess(server, owner.rawSessionId, member.username, [r2, r3]);
    const memberSock = await connectSettled(server, member.rawSessionId);
    const ownerCid = connectionIdOf(ownerSock);

    // Owner parks their ghost in R1 - a room the member has no access to. The
    // id is recipient-independent, but VISIBILITY is per-recipient: buildPresence
    // ListFor filters the owner's ghost out of the member's list.
    const before = presenceCount(memberSock);
    presenceUpdate(ownerSock, r1);
    await waitForMessageWhere(
      ownerSock,
      (m) =>
        m.type === "presence_list" &&
        presenceEntry(m, ownerCid)?.currentRoomId === r1,
    );
    await waitForPresenceAfter(memberSock, before, "owner parked in R1");
    const memberLists = bag(memberSock).filter(
      (m) => m.type === "presence_list",
    );
    expect(
      presenceEntry(memberLists[memberLists.length - 1], ownerCid),
    ).toBeUndefined();
  });
});

describe("presence - onlineUserIds roster aggregate (users-page follow-up 8e882cd4)", () => {
  it("every recipient gets the SAME onlineUserIds (with totalOnlineUsers = its size), including users whose ghosts are filtered from their entries", async () => {
    server = await startTestServer();
    const r1 = server.agentManager.getRooms()[0].id;
    const [r2] = makeRoomsBeforeOwner(server, ["R2"]);
    const owner = await server.seedOwner("Morgan");
    const member = await server.seedMember("Mia");

    const ownerSock = await connectSettled(server, owner.rawSessionId);
    await setAccess(server, owner.rawSessionId, member.username, [r2]);
    const memberSock = await connectSettled(server, member.rawSessionId);
    const ownerCid = connectionIdOf(ownerSock);
    const memberCid = connectionIdOf(memberSock);

    const ownerId = getUserByName("Morgan")!.id;
    const memberId = getUserByName("Mia")!.id;
    const want = [ownerId, memberId].sort();

    // Owner parks in R1 - a room the member can't see, so the owner's ghost is
    // filtered from the member's `entries`. The member goes off-scene
    // (currentRoomId null), so their ghost appears in NO ONE's entries. Both
    // must still count as online in the roster aggregate.
    presenceUpdate(ownerSock, r1);
    presenceUpdate(memberSock, null);

    const matchesWant = (m: Msg) =>
      m.type === "presence_list" &&
      JSON.stringify(m.onlineUserIds) === JSON.stringify(want);
    const memberView = await waitForMessageWhere(memberSock, matchesWant);
    const ownerView = await waitForMessageWhere(ownerSock, matchesWant);

    // Same aggregate for both recipients; the count is derived from it.
    expect(memberView.totalOnlineUsers).toBe(2);
    expect(ownerView.totalOnlineUsers).toBe(2);

    // The per-recipient entry filters are unchanged: the member's list carries
    // NEITHER ghost (owner's is room-filtered, their own is off-scene) even
    // though both users ride its onlineUserIds.
    expect(presenceEntry(memberView, ownerCid)).toBeUndefined();
    expect(presenceEntry(memberView, memberCid)).toBeUndefined();
  });

  it("a disconnect drops the user from onlineUserIds on the next broadcast", async () => {
    server = await startTestServer();
    const r1 = server.agentManager.getRooms()[0].id;
    const owner = await server.seedOwner("Morgan");
    const member = await server.seedMember("Mia");
    await setAccess(server, owner.rawSessionId, member.username, [r1]);

    const ownerSock = await connectSettled(server, owner.rawSessionId);
    const memberSock = await connectSettled(server, member.rawSessionId);

    const ownerId = getUserByName("Morgan")!.id;
    const memberId = getUserByName("Mia")!.id;
    const both = [ownerId, memberId].sort();

    presenceUpdate(ownerSock, r1);
    presenceUpdate(memberSock, r1);
    await waitForMessageWhere(
      ownerSock,
      (m) =>
        m.type === "presence_list" &&
        JSON.stringify(m.onlineUserIds) === JSON.stringify(both),
    );

    // Close the member's only connection: removePresence fires a rebroadcast
    // whose aggregate no longer carries the member.
    memberSock.close();
    const after = await waitForMessageWhere(
      ownerSock,
      (m) =>
        m.type === "presence_list" &&
        JSON.stringify(m.onlineUserIds) === JSON.stringify([ownerId]),
    );
    expect(after.totalOnlineUsers).toBe(1);
  });
});

describe("lobby presence", () => {
  it("shows lobby occupants across viewers, moves only the caller, and rejects stale picks", async () => {
    const { LOBBY_SPOT_IDS } = await import("../../shared/types.ts");
    const lobbySpotIds: readonly string[] = LOBBY_SPOT_IDS;
    server = await startTestServer();
    const owner = await server.seedOwner("Morgan");
    const member = await server.seedMember("Mia");
    const a = await connectSettled(server, owner.rawSessionId);
    const b = await connectSettled(server, member.rawSessionId);
    const aid = connectionIdOf(a),
      bid = connectionIdOf(b);
    presenceUpdate(a, "lobby");
    presenceUpdate(b, "lobby");
    const hasBoth = (m: Msg) =>
      m.type === "presence_list" &&
      !!presenceEntry(m, aid) &&
      !!presenceEntry(m, bid);
    const av = await waitForMessageWhere(a, hasBoth);
    const bv = await waitForMessageWhere(b, hasBoth);
    expect(av.entries).toEqual(bv.entries);
    const ap = presenceEntry(av, aid)!,
      bp = presenceEntry(av, bid)!;
    expect(ap.currentRoomId).toBe("lobby");
    expect(bp.currentRoomId).toBe("lobby");
    expect(lobbySpotIds).toContain(ap.lobbySpotId!);
    expect(lobbySpotIds).toContain(bp.lobbySpotId!);
    expect(ap.lobbySpotId).not.toBe(bp.lobbySpotId);
    const free = LOBBY_SPOT_IDS.find(
      (s) => s !== ap.lobbySpotId && s !== bp.lobbySpotId,
    )!;
    a.send({ type: "lobby_move", spotId: free });
    const moved = await waitForMessageWhere(
      b,
      (m) =>
        m.type === "presence_list" &&
        presenceEntry(m, aid)?.lobbySpotId === free,
    );
    expect(presenceEntry(moved, bid)).toEqual(bp);
    // Ping fences socket command processing; a refusal must emit no move.
    const fence = async (sock: TestSocket) => {
      bag(sock).splice(0);
      sock.send({ type: "ping" });
      await sock.waitFor("pong");
    };
    await fence(b);
    b.send({ type: "lobby_move", spotId: free });
    b.send({ type: "lobby_move", spotId: "unknown-seat" });
    b.send({ type: "ping" });
    await waitForMessageWhere(
      b,
      (m) =>
        m.type === "pong" &&
        bag(b).filter((x) => x.type === "pong").length === 2,
    );
    expect(bag(b).filter((m) => m.type === "presence_list")).toHaveLength(0);
  });

  it("keeps a focus on the receptionist in the lobby", async () => {
    server = await startTestServer();
    const claim = await server.http("/auth/claim", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `name=Morgan&key=${encodeURIComponent(server.setupKey())}`,
      redirect: "manual",
    });
    expect(claim.status).toBe(302);
    const cookie = claim.headers
      .get("set-cookie")!
      .match(new RegExp(`${sessionCookieName()}=([^;]+)`))![1];
    const sock = await connectSettled(server, cookie);
    const cid = connectionIdOf(sock);
    const receptionist = server.agentManager
      .getAllAgents()
      .find((a) => a.roomId === "lobby")!;
    expect(receptionist).toBeDefined();
    sock.send({
      type: "presence_update",
      currentRoomId: "lobby",
      focusedAgentId: receptionist.id,
      viewMode: "log",
    });
    const first = await waitForMessageWhere(
      sock,
      (m) =>
        m.type === "presence_list" &&
        presenceEntry(m, cid)?.currentRoomId === "lobby",
    );
    expect(presenceEntry(first, cid)!.focusedAgentId).toBe(receptionist.id);
  });
});

describe("presence - the open page (task 35bdee4d)", () => {
  it("passes a known page through only with viewMode away, and a change of page alone rebroadcasts", async () => {
    server = await startTestServer();
    const r1 = server.agentManager.getRooms()[0].id;
    const owner = await server.seedOwner("Morgan");
    const member = await server.seedMember("Mia");
    await setAccess(server, owner.rawSessionId, member.username, [r1]);
    const ownerSock = await connectSettled(server, owner.rawSessionId);
    const memberSock = await connectSettled(server, member.rawSessionId);
    const memberCid = connectionIdOf(memberSock);

    // Send one update and return the member's entry from the first
    // presence_list the owner receives after it, or "no rebroadcast".
    const step = async (
      viewMode: string,
      page: unknown,
    ): Promise<PresenceInfo | "no rebroadcast"> => {
      const before = presenceCount(ownerSock);
      memberSock.send({
        type: "presence_update",
        currentRoomId: r1,
        focusedAgentId: null,
        viewMode,
        ...(page === undefined ? {} : { page }),
      });
      try {
        await waitForPresenceAfter(ownerSock, before, `${viewMode}/${page}`);
      } catch {
        return "no rebroadcast";
      }
      const lists = bag(ownerSock).filter((m) => m.type === "presence_list");
      return presenceEntry(lists[before], memberCid)!;
    };

    const seen: [string, unknown][] = [];
    const take = async (label: string, viewMode: string, page: unknown) => {
      const e = await step(viewMode, page);
      seen.push([label, e === "no rebroadcast" ? e : [e.viewMode, e.page]]);
    };
    await take("tasks", "away", "tasks");
    // Only the page changes: setPresence must count it as a change.
    await take("apps", "away", "apps");
    await take("inbox", "away", "inbox");
    await take("settings", "away", "settings");
    await take("with log", "log", "inbox");
    await take("unknown", "away", "corkboard");
    await take("valid again", "away", "tasks");
    // Only the page changes again, to a field an older client leaves out.
    await take("absent", "away", undefined);
    expect(seen).toEqual([
      ["tasks", ["away", "tasks"]],
      ["apps", ["away", "apps"]],
      ["inbox", ["away", "inbox"]],
      ["settings", ["away", "settings"]],
      ["with log", ["log", null]],
      ["unknown", ["away", null]],
      ["valid again", ["away", "tasks"]],
      ["absent", ["away", null]],
    ]);
    // A red run waits out up to three silent steps of 2 s each; green takes
    // milliseconds.
  }, 15_000);
});

describe("presence - a reloaded tab replaces its old ghost (task 38121b5a)", () => {
  // The page sends a per-tab id that survives a reload (ui/presence-tab.ts).
  // When a new connection of the same member sends the same id, the server
  // drops the old connection's ghost in the same broadcast that adds the new
  // one, without waiting for the old socket's close (late or missing behind a
  // proxy, or on a frozen phone page).
  const update = (sock: TestSocket, roomId: string, tab: unknown): void =>
    sock.send({
      type: "presence_update",
      currentRoomId: roomId,
      focusedAgentId: null,
      viewMode: "office",
      ...(tab === undefined ? {} : { tab }),
    });
  // The first presence_list the observer gets that carries cid.
  const firstListWith = (obs: TestSocket, cid: string) =>
    waitForMessageWhere(
      obs,
      (m) => m.type === "presence_list" && !!presenceEntry(m, cid),
    );
  const lists = (sock: TestSocket): Msg[] =>
    bag(sock).filter((m) => m.type === "presence_list");
  // A pong on sock proves the server handled every frame sock sent before.
  const drained = async (sock: TestSocket): Promise<void> => {
    const before = bag(sock).filter((m) => m.type === "pong").length;
    sock.send({ type: "ping" });
    const deadline = Date.now() + 2000;
    while (bag(sock).filter((m) => m.type === "pong").length <= before) {
      if (Date.now() > deadline) throw new Error("no pong");
      await sleep(5);
    }
  };

  it("drops the old ghost in the broadcast that adds the new one, and a late update from the old connection does not bring it back", async () => {
    server = await startTestServer();
    const [r1, r2] = makeRoomsBeforeOwner(server, ["R1", "R2"]);
    const owner = await server.seedOwner("Morgan");
    const observer = await connectSettled(server, owner.rawSessionId);
    const oldSock = await connectSettled(server, owner.rawSessionId);
    const oldCid = connectionIdOf(oldSock);
    const tab = "tab-7f3a";

    update(oldSock, r1, tab);
    await firstListWith(observer, oldCid);

    // The reload: a new connection, same tab id. The old socket stays open.
    const newSock = await connectSettled(server, owner.rawSessionId);
    const newCid = connectionIdOf(newSock);
    update(newSock, r1, tab);
    const replaced = await firstListWith(observer, newCid);
    expect(presenceEntry(replaced, oldCid)).toBeUndefined();
    // The tab id stays on the server: it is not on the wire to any viewer.
    expect(JSON.stringify(replaced)).not.toContain(tab);

    // The other order: a frame from the old connection that the server
    // handles after the replacement. It must not re-create the old ghost nor
    // delete the new one. The pong proves the server handled it; the
    // observer's own update then queues a list behind any list it caused.
    update(oldSock, r2, tab);
    await drained(oldSock);
    update(observer, r1, undefined);
    const after = await firstListWith(observer, connectionIdOf(observer));
    expect(presenceEntry(after, newCid)?.currentRoomId).toBe(r1);
    expect(presenceEntry(after, oldCid)).toBeUndefined();
  });

  it("replaces only for the same member and the same valid tab id", async () => {
    server = await startTestServer();
    const r1 = server.agentManager.getRooms()[0].id;
    const owner = await server.seedOwner("Morgan");
    const member = await server.seedMember("Mia");
    await setAccess(server, owner.rawSessionId, member.username, [r1]);
    const observer = await connectSettled(server, owner.rawSessionId);
    const x64 = "x".repeat(64);
    const x65 = "x".repeat(65);
    const cases: [string, "member" | "owner", unknown, unknown][] = [
      ["same member, same tab", "owner", "t1", "t1"],
      ["64 chars is valid", "owner", x64, x64],
      ["other tab", "owner", "t1", "t2"],
      ["no tab", "owner", undefined, undefined],
      ["empty tab", "owner", "", ""],
      ["over 64 chars", "owner", x65, x65],
      ["not a string", "owner", 42, 42],
      ["other member, same tab", "member", "t1", "t1"],
    ];
    const seen: [string, string][] = [];
    for (const [label, secondUser, tabA, tabB] of cases) {
      const a = await connectSettled(server, owner.rawSessionId);
      const b = await connectSettled(
        server,
        secondUser === "owner" ? owner.rawSessionId : member.rawSessionId,
      );
      const aCid = connectionIdOf(a);
      const bCid = connectionIdOf(b);
      update(a, r1, tabA);
      await firstListWith(observer, aCid);
      update(b, r1, tabB);
      const list = await firstListWith(observer, bCid);
      seen.push([label, presenceEntry(list, aCid) ? "kept" : "replaced"]);
      // Close both and wait until both ghosts are gone before the next case.
      a.close();
      b.close();
      await waitForMessageWhere(
        observer,
        (m) =>
          m.type === "presence_list" &&
          !presenceEntry(m, aCid) &&
          !presenceEntry(m, bCid) &&
          lists(observer).indexOf(m) > lists(observer).indexOf(list),
      );
    }
    expect(seen).toEqual([
      ["same member, same tab", "replaced"],
      ["64 chars is valid", "replaced"],
      ["other tab", "kept"],
      ["no tab", "kept"],
      ["empty tab", "kept"],
      ["over 64 chars", "kept"],
      ["not a string", "kept"],
      ["other member, same tab", "kept"],
    ]);
  });
});

describe("presence - a page that stopped sending leaves the floor (task f8129cd7)", () => {
  // A suspended phone page can keep its socket open while its script sends
  // nothing. The sweep takes such ghosts off every member's floor; the next
  // frame on the socket (the page's heartbeat ping) brings the ghost back.
  it("the sweep drops silent ghosts in one broadcast, the member stays online, and a ping brings back only that ghost", async () => {
    server = await startTestServer();
    const r1 = server.agentManager.getRooms()[0].id;
    const owner = await server.seedOwner("Morgan");
    const ownerId = getUserByName("Morgan")!.id;
    const observer = await connectSettled(server, owner.rawSessionId);
    const a = await connectSettled(server, owner.rawSessionId);
    const b = await connectSettled(server, owner.rawSessionId);
    const aCid = connectionIdOf(a);
    const bCid = connectionIdOf(b);
    presenceUpdate(a, r1);
    presenceUpdate(b, r1);
    await waitForMessageWhere(
      observer,
      (m) =>
        m.type === "presence_list" &&
        !!presenceEntry(m, aCid) &&
        !!presenceEntry(m, bCid),
    );

    // Nobody is silent yet: no broadcast. The observer's own update then
    // queues the next list, so exactly one new list proves the sweep sent none.
    const beforeFresh = presenceCount(observer);
    sweepStaleGhosts(Date.now());
    presenceUpdate(observer, r1);
    await waitForMessageWhere(
      observer,
      (m) =>
        m.type === "presence_list" &&
        !!presenceEntry(m, connectionIdOf(observer)),
    );
    expect(presenceCount(observer)).toBe(beforeFresh + 1);

    // Past the limit every ghost is silent, the observer's too.
    const beforeSweep = presenceCount(observer);
    sweepStaleGhosts(Date.now() + PRESENCE_STALE_MS + 1);
    await waitForPresenceAfter(observer, beforeSweep, "sweep");
    const lists = () => bag(observer).filter((m) => m.type === "presence_list");
    const swept = lists()[beforeSweep];
    expect(swept.entries as PresenceInfo[]).toHaveLength(0);
    expect(swept.onlineUserIds).toEqual([ownerId]);

    // A's heartbeat: the next list has a's ghost back, b's stays off.
    a.send({ type: "ping" });
    await waitForPresenceAfter(observer, beforeSweep + 1, "ping");
    const back = lists()[beforeSweep + 1];
    expect(presenceEntry(back, aCid)?.currentRoomId).toBe(r1);
    expect(presenceEntry(back, bCid)).toBeUndefined();
  });
});

// Task 04db1d0c: when a member last did something, whom they write to and whom
// they call is theirs alone.
describe("presence - what a member does on the page", () => {
  it("is used by the office and told to nobody", async () => {
    server = await startTestServer();
    const [room] = makeRoomsBeforeOwner(server, ["R2"]);
    const owner = await server.seedOwner("Morgan");
    const member = await server.seedMember("Mia");
    await setAccess(server, owner.rawSessionId, member.username, [room]);
    const mine = await connectSettled(server, owner.rawSessionId);
    const theirs = await connectSettled(server, member.rawSessionId);
    const id = getUserByName("Morgan")!.id;
    const peer = getUserByName("Mia")!.id;
    mine.send({
      type: "presence_update",
      currentRoomId: room,
      focusedAgentId: null,
      viewMode: "office",
      inputAgoMs: 1234,
      chatMemberId: peer,
      callAgentId: "agent-on-the-phone",
    });
    for (const sock of [mine, theirs]) {
      const list = await waitForMessageWhere(
        sock,
        (m) =>
          m.type === "presence_list" &&
          presenceEntry(m, connectionIdOf(mine))?.currentRoomId === room,
      );
      expect(
        Object.keys(presenceEntry(list, connectionIdOf(mine))!).filter((key) =>
          /input|chat|call/i.test(key),
        ),
      ).toEqual([]);
    }
    const now = Date.now();
    expect(atOffice(id, now)).toBe(true);
    expect(inChat(id, { memberId: peer }, now)).toBe(true);
    expect(inChat(id, { agentId: "agent-on-the-phone" }, now)).toBe(true);
  });

  // Task 6ecb3e7b: the page's pings say nothing once it is hidden, so an input
  // since the last one comes with the hide.
  it("keeps the last input before a hide, and the member is away at once", async () => {
    server = await startTestServer();
    const owner = await server.seedOwner("Morgan");
    const mine = await connectSettled(server, owner.rawSessionId);
    const id = getUserByName("Morgan")!.id;
    // The pong says that the server read the frame before the ping.
    const say = async (frame: object) => {
      const seen = new Set(bag(mine));
      mine.send({
        type: "presence_update",
        currentRoomId: null,
        focusedAgentId: null,
        viewMode: "office",
        ...frame,
      } as never);
      mine.send({ type: "ping" } as never);
      await waitForMessageWhere(mine, (m) => m.type === "pong" && !seen.has(m));
    };
    const start = Date.now();
    await say({ inputAgoMs: 60_000 });
    expect(atOffice(id, Date.now())).toBe(true);
    expect(lastUse(id)).toBeLessThan(start);
    await say({ hiddenInputAgoMs: 0 });
    expect(lastUse(id)).toBeGreaterThanOrEqual(start);
    expect(atOffice(id, Date.now())).toBe(false);
    // An older one, or none, moves nothing back.
    const last = lastUse(id);
    await say({ hiddenInputAgoMs: 30_000 });
    await say({});
    expect(lastUse(id)).toBe(last);
  });
});
