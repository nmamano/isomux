// Row 18 on a real office (task 00d83732 slice 18): askVisibleTo,
// askShownToOwnerAsOther and the sudo answer against the frozen TS, with
// the office's own users, rooms and agents: an owner's session and its
// room-limited API token (askAudienceFor), a second owner, a member, a
// member who hides the room, a removed member and no user; an agent in each
// room, a killed agent, an agent whose manager moved, and asks with no
// agent. The audience is built as isomux-office.ts builds askAudience. The
// unit grids are server/policy/asks.test.ts.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { startTestServer, type TestServer } from "./harness.ts";
import {
  askAudienceFor,
  askShownToOwnerAsOther,
  askVisibleTo,
  askVisibleToChecked,
  type AskAudienceDeps,
} from "../ask-audience.ts";
import {
  frozenAskShownToOwnerAsOther,
  frozenAskVisibleTo,
} from "./asks-frozen.ts";
import type { Identity } from "../identity/index.ts";
import {
  getUserById,
  getUserByName,
  listUsers,
  setUserRoleById,
  updateUserById,
} from "../users.ts";
import { takePolicyEvents } from "../policy/policy-events.ts";
import {
  LOBBY_ROOM_ID,
  type AskEntry,
  type UserRecord,
} from "../../shared/types.ts";

describe("ask.see and ask.ownerView on a real office", () => {
  let srv: TestServer;
  const ids: Record<string, string> = {};
  let roomA = "";
  let roomB = "";
  const GONE = "u-removed";

  beforeAll(async () => {
    srv = await startTestServer();
    const morgan = await srv.seedOwner("Morgan");
    roomA = srv.agentManager.getRooms()[0].id;
    roomB = srv.agentManager.createRoom("Room B");
    for (const name of ["Riley", "Casey", "Dana"]) await srv.seedMember(name);
    for (const name of ["Morgan", "Riley", "Casey", "Dana"])
      ids[name] = getUserByName(name)!.id;
    expect(setUserRoleById(ids.Riley, "owner")).toBe(true);
    expect(updateUserById(ids.Casey, { allowedRooms: [roomA] }).ok).toBe(true);
    expect(
      updateUserById(ids.Dana, { allowedRooms: [roomA], hidden: [roomA] }).ok,
    ).toBe(true);
    expect(getUserById(ids.Dana)?.hidden).toEqual([roomA]);
    const spawn = async (name: string, roomId: string, manager: string) => {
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
        manager,
        "claude",
        undefined,
        ids[manager],
      );
      if (!a) throw new Error(`spawn ${name} returned null`);
      return a.id;
    };
    ids.inA = await spawn("In A", roomA, "Casey");
    ids.inB = await spawn("In B", roomB, "Morgan");
    ids.moved = await spawn("Moved", roomA, "Casey");
    ids.gone = await spawn("Gone", roomA, "Casey");
    await srv.agentManager.kill(ids.gone);
    // The manager moves from Casey to Morgan: Casey's requests lose the
    // manager term (task 8956535e).
    const movedRes = await srv.http(`/api/agents/${ids.moved}/manager`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: ids.Morgan }),
      rawSessionId: morgan.rawSessionId,
    });
    expect(movedRes.status).toBe(200);
    expect(srv.agentManager.getAgent(ids.moved)?.userId).toBe(ids.Morgan);
  }, 60_000);

  afterAll(async () => {
    await srv?.stop();
  });

  // isomux-office.ts askAudience, on the same state: room access as
  // canAccess reads it, the lobby included.
  const canAccess = (user: UserRecord, roomId: string) =>
    roomId === LOBBY_ROOM_ID ||
    user.role === "owner" ||
    user.allowedRooms.includes(roomId);
  const base = (): AskAudienceDeps => ({
    isOfficeOwner: (userId) => getUserById(userId)?.role === "owner",
    agentRoomId: (agentId) =>
      srv.agentManager.getAgent(agentId)?.roomId ?? null,
    canSeeRoom: (userId, roomId) => {
      const user = getUserById(userId);
      return !!user && canAccess(user, roomId);
    },
    roomHidden: (userId, roomId) =>
      getUserById(userId)?.hidden.includes(roomId) ?? false,
    roomMemberIds: (roomId) =>
      listUsers()
        .filter((user) => canAccess(user, roomId))
        .map((user) => user.id),
    agentManagerId: (agentId) => {
      const agent = srv.agentManager.getAgent(agentId);
      return agent ? (agent.userId ?? null) : undefined;
    },
  });

  // The viewers: [name, user id, identity].
  const viewers = (): [string, string | null, Identity][] => {
    const user = (name: string): Identity =>
      ({
        scope: "user",
        userId: ids[name],
        role: getUserById(ids[name])!.role,
        capabilities: [],
      }) as unknown as Identity;
    return [
      ["Morgan", ids.Morgan, user("Morgan")],
      [
        "Morgan's token on room A",
        ids.Morgan,
        {
          ...user("Morgan"),
          scope: "api",
          apiTokenLimits: { rooms: [roomA] },
        } as unknown as Identity,
      ],
      ["Riley", ids.Riley, user("Riley")],
      ["Casey", ids.Casey, user("Casey")],
      ["Dana", ids.Dana, user("Dana")],
      [
        "a removed member",
        GONE,
        {
          scope: "user",
          userId: GONE,
          role: "member",
          capabilities: [],
        } as unknown as Identity,
      ],
      [
        "no user",
        null,
        {
          scope: "api",
          userId: null,
          role: "member",
          capabilities: [],
        } as unknown as Identity,
      ],
    ];
  };

  const entries = (): AskEntry[] => {
    const out: AskEntry[] = [];
    let n = 0;
    const add = (agentId: string, over: Partial<AskEntry>) =>
      out.push({
        id: `k${n++}`,
        agentId,
        prompt: "p",
        createdAt: 1,
        updatedAt: 1,
        ...over,
      } as AskEntry);
    const secret = (over: Record<string, unknown>) =>
      ({
        requestId: `q${n}`,
        name: "N",
        reason: "r",
        ...over,
      }) as unknown as AskEntry["secret"];
    for (const agentId of [ids.inA, ids.inB, ids.moved, ids.gone]) {
      add(agentId, { memberUserId: ids.Casey });
      add(agentId, { memberUserId: ids.Dana, otherMemberUserIds: [ids.Casey] });
      add(agentId, { memberUserId: ids.Morgan });
      add(agentId, { memberUserId: ids.Casey, room: true });
      add(agentId, {
        memberUserId: ids.Morgan,
        sudo: { requestId: "s", command: "c", cwd: "/" },
      });
      add(agentId, {
        memberUserId: ids.Casey,
        sudo: { requestId: "s", command: "c", cwd: "/" },
      });
      for (const kind of [
        undefined,
        "variable",
        "mcp-server",
        "discord-bot",
        "pass-on",
        "later-kind",
      ]) {
        const k = kind ? { kind } : {};
        // The manager's own request, named to them.
        add(agentId, {
          memberUserId: ids.Casey,
          secret: secret({ ...k, scope: "personal", ownerUserId: ids.Casey }),
        });
        // The manager's request, named to another member.
        add(agentId, {
          memberUserId: ids.Dana,
          secret: secret({ ...k, scope: "personal", ownerUserId: ids.Casey }),
        });
        // The manager's request, named to an owner.
        add(agentId, {
          memberUserId: ids.Riley,
          secret: secret({ ...k, scope: "personal", ownerUserId: ids.Casey }),
        });
        // An office request for every owner, and for one.
        add(agentId, { secret: secret({ ...k, scope: "office" }) });
        add(agentId, {
          secret: secret({ ...k, scope: "office", answerUserId: ids.Riley }),
        });
      }
    }
    // Asks with no agent: the office's page about a member's feature, and an
    // app's page.
    add("", { memberUserId: ids.Casey });
    add("", {
      memberUserId: ids.Casey,
      app: { name: "x" },
    } as Partial<AskEntry>);
    return out;
  };

  // MUTANT: in the wrapper, ask.see's lookups for a token's audience read
  // the base audience (the token sees room B and answers sudo), or the
  // manager term read from the agent's first manager (dies on the list).
  test("askVisibleTo, askShownToOwnerAsOther and the sudo answer match the frozen rules for every viewer and ask", () => {
    const wrong: string[] = [];
    const cells = new Set<string>();
    const all = entries();
    for (const [name, userId, identity] of viewers()) {
      const deps = askAudienceFor(base(), identity);
      const role = (id: string) => getUserById(id)?.role === "owner";
      for (const entry of all) {
        const see = frozenAskVisibleTo(entry, userId, deps);
        const other = frozenAskShownToOwnerAsOther(entry, userId, deps);
        const sudo =
          see && userId !== null && deps.isOfficeOwner(userId) && role(userId);
        const live = [
          askVisibleTo(entry, userId, deps),
          askShownToOwnerAsOther(entry, userId, deps),
          askVisibleToChecked(entry, userId, deps, { roleOwner: role }),
        ];
        cells.add(`${name} ${see} ${other} ${sudo}`);
        if (JSON.stringify(live) !== JSON.stringify([see, other, sudo]))
          wrong.push(
            `${name} ${JSON.stringify({ ...entry, prompt: undefined })}: frozen ${[see, other, sudo]}, live ${JSON.stringify(live)}`,
          );
      }
    }
    expect(wrong).toEqual([]);
    // The enabling cells: the token sees an ask and answers no sudo; an
    // owner answers sudo; an owner sees another member's ask; the member
    // who hides the room still sees an ask named to them.
    for (const cell of [
      "Morgan's token on room A true false false",
      "Morgan true false true",
      "Riley false true false",
      "Dana true false false",
      "Casey true false false",
    ])
      expect([cell, cells.has(cell)]).toEqual([cell, true]);
    expect(takePolicyEvents()).toEqual([]);
  }, 30_000);
});
