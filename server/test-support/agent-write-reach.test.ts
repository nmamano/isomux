// What the page of a member with a permission pack knows about each agent
// (task 68ca98ce), through the real HTTP and WS server: full_state.agentReach
// and the agent_reach push say, for the agents the member sees, what the send
// routes would answer. The rule itself is member-pack.test.ts and
// pack-fit-rule.test.ts; what the chat draws from the map is
// ui/log-view/LogView.no-write.dom.test.tsx.

import { afterEach, describe, expect, it } from "bun:test";
import { join } from "node:path";
import {
  startTestServer,
  type TestServer,
  type TestSocket,
} from "./harness.ts";
import { FakeBackend } from "./fake-backend.ts";
import { removeStateDir } from "./temp-state.ts";
import { STATE_ROOT } from "../config.ts";
import {
  deleteUserById,
  getUserByName,
  listUsers,
  setUserRoleById,
} from "../users.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { MEMBER_PACK_PRESETS, type MemberPack } from "../../shared/pack-fit.ts";
import type { AgentReach } from "../../shared/types.ts";

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
  // Both outlive the office in this process, and later files count on none.
  for (const user of listUsers()) deleteUserById(user.id);
  removeStateDir(join(STATE_ROOT, "opencode", "profile-keys.json"));
});

const { readOnly: READ, workWithAgents: WORK } = MEMBER_PACK_PRESETS;

// Morgan owns the office. A seeded member reaches Home and Side, not Far.
async function office() {
  const srv = (server = await startTestServer({
    fakeBackend: new FakeBackend({
      storedSessionState: "durable",
      session: { onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }) },
    }),
  }));
  const owner = await srv.seedOwner("Morgan");
  const home = srv.agentManager.getRooms()[0].id;
  const side = srv.agentManager.createRoom("Side");
  const far = srv.agentManager.createRoom("Far");

  async function call(
    as: { session?: string; agent?: string },
    method: string,
    path: string,
    body?: unknown,
  ) {
    const res = await srv.http(path, {
      method,
      headers: {
        ...(as.agent
          ? { Authorization: `Bearer ${getAgentTokenRaw(as.agent)}` }
          : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      rawSessionId: as.session,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const json = (await res.json().catch(() => null)) as {
      error?: { code?: string };
    } | null;
    return { status: res.status, code: json?.error?.code };
  }
  const asOwner = async (method: string, path: string, body?: unknown) => {
    const res = await call({ session: owner.rawSessionId }, method, path, body);
    expect({ method, path, ok: res.status < 300, code: res.code }).toEqual({
      method,
      path,
      ok: true,
      code: undefined,
    });
  };
  const setAccess = (name: string, allowedRooms: string[], pack?: MemberPack) =>
    asOwner("PUT", `/api/users/${name}/access`, {
      allowedRooms,
      ...(pack ? { pack } : {}),
    });

  return {
    srv,
    owner: owner.rawSessionId,
    ownerName: owner.username,
    home,
    side,
    far,
    call,
    asOwner,
    setAccess,
    async member(name: string, pack?: MemberPack) {
      const seeded = await srv.seedMember(name);
      await setAccess(seeded.username, [home, side], pack);
      return {
        name: seeded.username,
        id: getUserByName(seeded.username)!.id,
        session: seeded.rawSessionId,
      };
    },
    // An agent of Morgan, or of this member, at this access.
    async agent(
      name: string,
      access: "chat" | "office" | "standard",
      { room = home, manager = owner.username } = {},
    ) {
      const agent = await srv.agentManager.spawn(
        name,
        srv.workDir,
        "default",
        undefined,
        undefined,
        room,
        undefined,
        undefined,
        undefined,
        manager,
        "claude",
        undefined,
        getUserByName(manager)!.id,
      );
      if (!agent) throw new Error(`spawn failed: ${name}`);
      if (access !== "standard")
        await asOwner("PUT", `/api/agents/${agent.id}/access`, { access });
      return agent.id;
    },
    async ask(agentId: string, to: { member: string } | { room: true }) {
      const res = await call(
        { agent: agentId },
        "POST",
        `/api/agents/${agentId}/asks`,
        { prompt: "Which one?", ...to },
      );
      expect(res.status).toBe(201);
    },
  };
}
type Office = Awaited<ReturnType<typeof office>>;

interface Frame {
  type: string;
  agentReach?: AgentReach;
  reach?: AgentReach;
}
const framesOf = (tab: TestSocket) => tab.messages as Frame[];
const pushes = (tab: TestSocket) =>
  framesOf(tab).filter((m) => m.type === "agent_reach").length;

// What the page holds now: a full_state replaces it, and so does a push.
function held(tab: TestSocket): AgentReach | undefined {
  let map: AgentReach | undefined;
  for (const m of framesOf(tab)) {
    if (m.type === "full_state") map = m.agentReach ?? {};
    if (m.type === "agent_reach") map = m.reach;
  }
  return map;
}

// Everything the server sent this tab before now has arrived.
async function caughtUp(tab: TestSocket): Promise<void> {
  const before = framesOf(tab).filter((m) => m.type === "pong").length;
  tab.send({ type: "ping" });
  const deadline = Date.now() + 2_000;
  while (framesOf(tab).filter((m) => m.type === "pong").length === before) {
    if (Date.now() > deadline) throw new Error("no pong");
    await Bun.sleep(5);
  }
}

// The change was made over HTTP, and its push is on the way or never comes.
async function expectHeld(
  after: string,
  tabs: TestSocket[],
  map: AgentReach,
): Promise<void> {
  for (const tab of tabs) await caughtUp(tab);
  expect({ after, maps: tabs.map(held) }).toEqual({
    after,
    maps: tabs.map(() => map),
  });
}

async function open(o: Office, session: string): Promise<TestSocket> {
  const tab = await o.srv.connectWs(session);
  await tab.waitFor("full_state");
  return tab;
}

describe("the agents a member with a pack may not write to", () => {
  it("come with the first data, only those the member sees, and say what each route answers", async () => {
    const o = await office();
    const casey = await o.member("Casey", WORK);
    const above = await o.agent("Above", "standard");
    const asked = await o.agent("Asked", "standard");
    // At Office like Mine, but its manager reaches rooms that Casey does not.
    const everywhere = await o.agent("Everywhere", "office");
    const mine = await o.agent("Mine", "office", { manager: casey.name });
    const talker = await o.agent("Talker", "chat");
    await o.agent("Distant", "standard", { room: o.far });
    await o.ask(asked, { member: casey.name });

    const map = held(await open(o, casey.session));
    expect(map).toEqual({
      [above]: "none",
      [asked]: "reply",
      [everywhere]: "none",
    });

    const routes = {
      sendNow: ["POST", "send-now", {}],
      edit: ["PATCH", "messages/e1", { newText: "x" }],
      upload: ["POST", "uploads", {}],
      newConversation: ["POST", "new-conversation", {}],
      cancelQueued: ["DELETE", "queue/m1", undefined],
      abort: ["POST", "abort", {}],
      send: ["POST", "messages", { text: "hello" }],
    } as const;
    const refused = {
      none: Object.keys(routes),
      reply: ["sendNow", "edit", "upload", "newConversation"],
      all: [],
    };
    for (const id of [above, asked, everywhere, mine, talker]) {
      const answers: string[] = [];
      for (const [name, [method, path, body]] of Object.entries(routes)) {
        const res = await o.call(
          { session: casey.session },
          method,
          `/api/agents/${id}/${path}`,
          body,
        );
        if (res.code === "agent_does_not_fit") answers.push(name);
      }
      const said = map?.[id] ?? "all";
      expect({ id, said, answers }).toEqual({
        id,
        said,
        answers: refused[said],
      });
    }
  });

  it("are not sent to an owner, a member with full access, or one who may write to no agent, also after an ask", async () => {
    const o = await office();
    const full = await o.member("Drew");
    const reader = await o.member("Robin", READ);
    const agent = await o.agent("Above", "standard");
    for (const [who, session, name] of [
      ["owner", o.owner, o.ownerName],
      ["full access", full.session, full.name],
      ["read only", reader.session, reader.name],
    ] as const) {
      const tab = await open(o, session);
      await o.ask(agent, { member: name });
      await caughtUp(tab);
      const state = framesOf(tab).find((m) => m.type === "full_state")!;
      expect({
        who,
        asked: framesOf(tab).some((m) => m.type === "ask_upserted"),
        first: state.agentReach,
        pushes: pushes(tab),
      }).toEqual({ who, asked: true, first: undefined, pushes: 0 });
    }
  });
});

describe("the page hears with no reload", () => {
  it("of an ask, and of the agent's access, its end and its return, in every tab of the member", async () => {
    const o = await office();
    const casey = await o.member("Casey", WORK);
    const agent = await o.agent("Helper", "standard");
    const access = (stop: string) =>
      o.asOwner("PUT", `/api/agents/${agent}/access`, { access: stop });
    const tabs = [await open(o, casey.session), await open(o, casey.session)];
    await expectHeld("the start", tabs, { [agent]: "none" });
    await o.ask(agent, { member: casey.name });
    await expectHeld("an ask", tabs, { [agent]: "reply" });
    await access("chat");
    await expectHeld("down to Chat", tabs, {});
    // The ask still counts.
    await access("standard");
    await expectHeld("up again", tabs, { [agent]: "reply" });
    await o.asOwner("DELETE", `/api/agents/${agent}`);
    await expectHeld("the kill", tabs, {});
    await o.asOwner("POST", `/api/agents/${agent}/revive`, { roomId: o.home });
    await expectHeld("the return, where the ask counts no more", tabs, {
      [agent]: "none",
    });
    // No reconnect, and no second set of first data, stood in for a push.
    for (const tab of tabs)
      expect(framesOf(tab).filter((m) => m.type === "full_state")).toHaveLength(
        1,
      );
  });

  it("of an ask to others only when it is to them too", async () => {
    const o = await office();
    const casey = await o.member("Casey", WORK);
    const robin = await o.member("Robin", WORK);
    const agent = await o.agent("Helper", "standard");
    const his = await open(o, casey.session);
    const theirs = await open(o, robin.session);
    await o.ask(agent, { member: casey.name });
    await expectHeld("an ask to Casey", [his], { [agent]: "reply" });
    await expectHeld("an ask to Casey", [theirs], { [agent]: "none" });
    await o.ask(agent, { room: true });
    await expectHeld("an ask to the room", [his, theirs], {
      [agent]: "reply",
    });
  });

  it("of another manager, and of the manager's rooms and role", async () => {
    const o = await office();
    const casey = await o.member("Casey", WORK);
    const drew = await o.member("Drew");
    const agent = await o.agent("Helper", "office");
    const tab = await open(o, casey.session);
    await expectHeld("the owner's", [tab], { [agent]: "none" });
    await o.asOwner("PUT", `/api/agents/${agent}/manager`, {
      userId: drew.id,
    });
    await expectHeld("Drew's, in the same rooms as Casey", [tab], {});
    await o.setAccess(drew.name, [o.home, o.side, o.far]);
    await expectHeld("Drew reaches one room more", [tab], {
      [agent]: "none",
    });
    await o.setAccess(drew.name, [o.home]);
    await expectHeld("Drew reaches one room", [tab], {});
    setUserRoleById(drew.id, "owner");
    await expectHeld("Drew is an owner", [tab], { [agent]: "none" });
  });

  it("of an agent that comes into a room they see, and one that leaves it", async () => {
    const o = await office();
    const casey = await o.member("Casey", WORK);
    const agent = await o.agent("Mover", "standard", { room: o.far });
    const tab = await open(o, casey.session);
    const move = (targetRoomId: string) =>
      o.asOwner("POST", `/api/agents/${agent}/move`, { targetRoomId });
    await expectHeld("the start", [tab], {});
    await move(o.home);
    await expectHeld("the move in", [tab], { [agent]: "none" });
    await move(o.far);
    await expectHeld("the move out", [tab], {});
  });

  // A room shown again sends full_state, with no agent changed. The next push
  // must be measured against that one, not against the last push.
  it("of a change that takes the map back to the last one pushed", async () => {
    const o = await office();
    const casey = await o.member("Casey", WORK);
    const show = async (shown: string[]) => {
      const res = await o.call(
        { session: casey.session },
        "PUT",
        "/api/me/view/shown",
        { shown },
      );
      expect(res.status).toBeLessThan(300);
    };
    const first = await o.agent("First", "chat");
    const second = await o.agent("Second", "standard", { room: o.side });
    await show([o.home]);
    const tab = await open(o, casey.session);
    await expectHeld("the start, with Side hidden", [tab], {});
    await o.asOwner("PUT", `/api/agents/${first}/access`, {
      access: "standard",
    });
    await expectHeld("a push", [tab], { [first]: "none" });
    await show([o.home, o.side]);
    await expectHeld("Side shown", [tab], {
      [first]: "none",
      [second]: "none",
    });
    await o.asOwner("PUT", `/api/agents/${second}/access`, {
      access: "chat",
    });
    await expectHeld("the same map as the push", [tab], { [first]: "none" });
  });

  it("nothing when the answers stay as they are", async () => {
    const o = await office();
    const casey = await o.member("Casey", WORK);
    const agent = await o.agent("Helper", "standard");
    await o.ask(agent, { member: casey.name });
    const tab = await open(o, casey.session);
    await o.ask(agent, { member: casey.name });
    await o.asOwner("PUT", `/api/agents/${agent}/privileged`, {
      privileged: true,
    });
    await o.agent("Talker", "chat");
    await o.member("Drew");
    await expectHeld("no answer changed", [tab], { [agent]: "reply" });
    // Talker starts at Standard and goes down to Chat: one push each.
    expect(pushes(tab)).toBe(2);
  });
});
