// Row 9 on a real office (task 00d83732 slice 19): room.access through the
// office's own users, rooms and tokens, against the frozen TS of
// server/test-support/rooms-frozen.ts: the route guards' room answer (a
// room memory read, as a browser session and as API tokens with and
// without a room limit) and the WebSocket room filter (the rooms of a
// full_state). Then a failure of the policy core: the office's paths read
// it as no access. The unit grids are server/policy/rooms.test.ts.

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { startTestServer, type TestServer } from "./harness.ts";
import { mintApiToken } from "../api-tokens.ts";
import {
  getUserById,
  getUserByName,
  setUserRoleById,
  updateUserById,
} from "../users.ts";
import { isLobbyRoomId } from "../office-managers.ts";
import { onDecision } from "../policy/core.ts";
import { takePolicyEvents } from "../policy/policy-events.ts";
import { plantFactsInvalid, restorePlantedPolicies } from "./policy-plant.ts";
import {
  frozenHasRoomAccess,
  frozenRoomAllowedForSession,
  type FrozenRoomWorld,
} from "./rooms-frozen.ts";

describe("room.access on a real office", () => {
  let srv: TestServer;
  const ids: Record<string, string> = {};
  const sessions: Record<string, string> = {};
  let roomA = "";
  let roomB = "";
  // Each caller: a session, or an API token with its room limit.
  const callers: {
    name: string;
    user: string;
    auth: { rawSessionId?: string; bearer?: string };
    tokenRooms?: string[];
  }[] = [];

  beforeAll(async () => {
    srv = await startTestServer();
    sessions.Morgan = (await srv.seedOwner("Morgan")).rawSessionId;
    roomA = srv.agentManager.getRooms().find((r) => !isLobbyRoomId(r.id))!.id;
    roomB = srv.agentManager.createRoom("Room B");
    for (const name of ["Casey", "Dana", "Eve"])
      sessions[name] = (await srv.seedMember(name)).rawSessionId;
    for (const name of ["Morgan", "Casey", "Dana", "Eve"])
      ids[name] = getUserByName(name)!.id;
    // Casey holds one room, Dana every live room, Eve none.
    expect(updateUserById(ids.Casey, { allowedRooms: [roomA] }).ok).toBe(true);
    expect(updateUserById(ids.Dana, { allowedRooms: [roomA, roomB] }).ok).toBe(
      true,
    );
    const token = async (name: string, rooms?: string[]) =>
      (
        await mintApiToken({
          userId: ids[name],
          name: `${name} ${rooms ? rooms.length : "all"}`,
          expiresInDays: null,
          ...(rooms ? { limits: { rooms } } : {}),
        })
      ).token;
    for (const name of ["Morgan", "Casey", "Dana", "Eve"]) {
      callers.push({
        name: `${name} session`,
        user: name,
        auth: { rawSessionId: sessions[name] },
      });
      callers.push({
        name: `${name} token`,
        user: name,
        auth: { bearer: await token(name) },
      });
    }
    callers.push({
      name: "Morgan token in B",
      user: "Morgan",
      auth: { bearer: await token("Morgan", [roomB]) },
      tokenRooms: [roomB],
    });
    callers.push({
      name: "Dana token in A",
      user: "Dana",
      auth: { bearer: await token("Dana", [roomA]) },
      tokenRooms: [roomA],
    });
  }, 60_000);

  afterAll(async () => {
    await srv?.stop();
  });

  afterEach(() => {
    restorePlantedPolicies();
    takePolicyEvents();
  });

  const world = (): FrozenRoomWorld => ({
    getUserById: (id) => getUserById(id) ?? null,
    rooms: srv.agentManager.getRooms().map((r) => r.id),
    ordinaryRooms: srv.agentManager
      .getRooms()
      .map((r) => r.id)
      .filter((id) => !isLobbyRoomId(id)),
    isLobbyRoom: isLobbyRoomId,
  });

  const read = (
    roomId: string,
    auth: { rawSessionId?: string; bearer?: string },
  ) =>
    srv.http(`/api/memory?scope=room&scopeId=${roomId}`, {
      ...(auth.rawSessionId ? { rawSessionId: auth.rawSessionId } : {}),
      headers: auth.bearer ? { Authorization: `Bearer ${auth.bearer}` } : {},
    });

  const fullStateRooms = async (rawSessionId: string): Promise<string[]> => {
    const ws = await srv.connectWs(rawSessionId);
    try {
      const frame = await ws.waitFor("full_state");
      return ((frame.rooms as { id: string }[]) ?? []).map((r) => r.id).sort();
    } finally {
      ws.close();
    }
  };

  // MUTANT: guard-deps' token cut dropped, or the guard's use "guard"
  // answered as use "room" for an owner token (dies on the limited tokens).
  // An owner session reads every room memory through its owner reach, so
  // the cells that tell the rule apart are the members' and the tokens'.
  test("a room memory read is served exactly where the frozen guard grants the room, through room.access", async () => {
    const wrong: string[] = [];
    let decisions = 0;
    const off = onDecision((req) => {
      if (req.action === "room.access") decisions++;
    });
    try {
      for (const c of callers)
        for (const roomId of [roomA, roomB]) {
          const res = await read(roomId, c.auth);
          const want = frozenHasRoomAccess(
            world(),
            ids[c.user],
            c.tokenRooms,
            roomId,
          );
          const owned = c.user === "Morgan" && !c.tokenRooms;
          if ((res.status === 200) !== (want || owned))
            wrong.push(`${c.name} ${roomId}: ${res.status}, frozen ${want}`);
        }
    } finally {
      off();
    }
    expect(wrong).toEqual([]);
    // The enabling condition: the office's guard decided through Cedar.
    expect(decisions).toBeGreaterThan(0);
  });

  // MUTANT: the WebSocket filter (roomAllowedForSession) answered as the
  // guard (dies: nothing here), or a member's grant read from the wrong
  // list (dies on Casey or Dana).
  test("each session's full_state holds exactly the rooms the frozen filter grants", async () => {
    for (const name of ["Morgan", "Casey", "Dana", "Eve"]) {
      const w = world();
      const want = w.rooms
        .filter((r) => frozenRoomAllowedForSession(w, ids[name], r))
        .sort();
      expect([name, await fullStateRooms(sessions[name])]).toEqual([
        name,
        want,
      ]);
    }
  });

  // The set form with update_user's new grants (the override): an owner
  // demoted with grants keeps the notification rooms the new grants reach,
  // in the same write (office-users-routes.ts, the atomic clamp).
  // MUTANT: accessibleRoomIdsFor filters with the record's stored grants
  // and not the incoming ones (dies: the notification rooms are emptied).
  test("an owner demoted with new grants keeps the notification rooms those grants reach", async () => {
    const riley = (await srv.seedMember("Riley")).rawSessionId;
    expect(riley.length).toBeGreaterThan(0);
    ids.Riley = getUserByName("Riley")!.id;
    expect(setUserRoleById(ids.Riley, "owner")).toBe(true);
    expect(updateUserById(ids.Riley, { notifRooms: [roomA, roomB] }).ok).toBe(
      true,
    );
    // The enabling condition: the stored record grants neither room.
    expect(getUserById(ids.Riley)?.allowedRooms ?? []).not.toContain(roomA);
    const res = await srv.http(`/api/users/Riley`, {
      method: "PATCH",
      rawSessionId: sessions.Morgan,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: "member", allowedRooms: [roomA] }),
    });
    expect(res.status).toBe(200);
    const after = getUserById(ids.Riley)!;
    expect([after.role, after.notifRooms]).toEqual(["member", [roomA]]);
  });

  // The office's lookup behind the predicate (inAccessibleRooms, the
  // webhook and schedule targets): an owner's set never holds the lobby,
  // so an owner's webhook may not target a lobby agent, as before. The
  // candidate test refuses it before room.access is asked.
  // MUTANT: isOrdinaryRoom of inAccessibleRooms lets the lobby in (dies:
  // the lobby target is accepted).
  test("an owner's webhook targets an agent in an ordinary room and not one in the lobby", async () => {
    srv.agentManager.ensureLobby();
    const lobby = srv.agentManager.getRooms().find((r) => isLobbyRoomId(r.id));
    expect(lobby).toBeDefined();
    const spawn = async (name: string, roomId: string) => {
      const a = await srv.agentManager.spawn(
        name,
        srv.workDir,
        "default",
        undefined,
        undefined,
        roomId,
        undefined,
        undefined,
        undefined,
        "Morgan",
        "claude",
        undefined,
        ids.Morgan,
      );
      if (!a) throw new Error(`spawn ${name} returned null`);
      expect(a.roomId).toBe(roomId);
      return a.id;
    };
    const hook = async (name: string, agentId: string) =>
      (
        await srv.http("/api/webhooks", {
          method: "POST",
          rawSessionId: sessions.Morgan,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name,
            scheme: "github-hmac-sha256",
            rules: [{ event: "push" }],
            target: { kind: "agent", agentId },
          }),
        })
      ).status;
    // The target.reach decisions' room term, by hook.
    let roomTerms: unknown[] = [];
    const off = onDecision((req) => {
      if (req.action === "target.reach")
        roomTerms.push(req.resource.roomAccess);
    });
    try {
      const inA = await hook("hook-a", await spawn("Hook A", roomA));
      const termsA = roomTerms;
      roomTerms = [];
      const inLobby = await hook(
        "hook-lobby",
        await spawn("Hook Lobby", lobby!.id),
      );
      // The enabling condition: the target rule decided each hook, and the
      // room term alone tells them apart.
      expect([
        inA,
        inLobby === 201,
        [...new Set(termsA)],
        [...new Set(roomTerms)],
      ]).toEqual([201, false, [true], [false]]);
    } finally {
      off();
    }
  });

  // A failure reads as no access on the office's own paths: the guard
  // refuses the member's room, the WebSocket filter drops every room, and
  // each failure is recorded.
  // MUTANT: a site that reads a failure as access (dies: 200, or a room in
  // the full_state).
  test("room-facts-invalid fires: the member's read is refused and the full_state holds no room", async () => {
    // The enabling condition: before the plant, Casey reads room A and sees
    // rooms.
    expect((await read(roomA, { rawSessionId: sessions.Casey })).status).toBe(
      200,
    );
    expect((await fullStateRooms(sessions.Casey)).length).toBeGreaterThan(0);
    plantFactsInvalid("room-facts-invalid");
    takePolicyEvents();
    expect(
      (await read(roomA, { rawSessionId: sessions.Casey })).status,
    ).not.toBe(200);
    expect(await fullStateRooms(sessions.Casey)).toEqual([]);
    const events = takePolicyEvents();
    expect(events.length).toBeGreaterThan(0);
    expect(
      events.every(
        (e) => String(e.kind) === "facts-invalid" && e.action === "room.access",
      ),
    ).toBe(true);
  });
});
