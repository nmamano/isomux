// The turn-end push through the real server (tasks 1eda8af8, 0c3fa26f): a
// turn that a member started and the agent finished pushes to the devices of
// that member when they ticked the room's Devices box, the same turns that
// sound the browser's turn-end sound (task 10d7ead6: only the member who
// started the turn).
//
// Pins: a member's message whose turn ends pushes once to that member with the
// room in their push rooms, and not to another member who sees and pushes the
// room; a turn started by another agent, nothing; a member
// who cannot see the room gets nothing even with the room in a stale
// pushRooms; the rooms save through PUT /api/me/view/push-rooms. A later
// member turn is the fence: a push that should not happen would land before
// its push does.
//
// Seam: startTestServer() with an auto-completing FakeBackend and a stub
// webPushFetch. Zero LLM, no push service.

import { describe, it, expect, afterEach } from "bun:test";
import { startTestServer, type TestServer } from "./harness.ts";
import { FakeBackend } from "./fake-backend.ts";
import { getAgentTokenRaw } from "../identity/tokens.ts";
import { getUserByName, updateUserById } from "../users.ts";

const ENDPOINT = "https://web.push.apple.com/turn-end-phone";
const P256DH =
  "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";
const AUTH = "BTBZMqHH6r4Tts7J_aSIgg";

let server: TestServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitUntil(cond: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await sleep(10);
  }
}

async function office() {
  const pushed: string[] = [];
  const srv = await startTestServer({
    fakeBackend: new FakeBackend({
      session: { onSend: (_t, _a, s) => s.completeTurn({ text: "ok" }) },
    }),
    startServer: {
      webPushFetch: async (url) => {
        pushed.push(url);
        return new Response(null, { status: 201 });
      },
    },
  });
  server = srv;
  const morgan = await srv.seedOwner("Morgan");
  const morganId = getUserByName("Morgan")!.id;
  const roomA = srv.agentManager.getRooms()[0].id;
  const spawn = async (name: string) => {
    const agent = await srv.agentManager.spawn(
      name,
      srv.workDir,
      "default",
      undefined,
      undefined,
      roomA,
      undefined,
      undefined,
      undefined,
      "Morgan",
      "claude",
      undefined,
      morganId,
    );
    if (!agent) throw new Error("spawn returned null");
    return agent;
  };
  const bot = await spawn("Bot");
  const http = (
    path: string,
    method: string,
    body?: unknown,
    bearer?: string,
  ) =>
    srv.http(path, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      },
      rawSessionId: bearer ? undefined : morgan.rawSessionId,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const everyAnswer = async (m: { username: string; rawSessionId: string }) => {
    const r = await srv.http(`/api/users/${m.username}/pager-settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      rawSessionId: m.rawSessionId,
      body: JSON.stringify({ answerRings: "every" }),
    });
    expect(r.status).toBe(200);
  };
  const added = await http(
    `/api/users/${morgan.username}/push-devices`,
    "POST",
    {
      endpoint: ENDPOINT,
      keys: { p256dh: P256DH, auth: AUTH },
    },
  );
  expect(added.status).toBe(200);
  // The first device sets the answers to "once" (server/push-start.ts).
  await everyAnswer(morgan);
  const saved = await http("/api/me/view/push-rooms", "PUT", {
    pushRooms: [roomA],
  });
  expect(saved.status).toBe(204);
  expect(getUserByName("Morgan")!.pushRooms).toContain(roomA);
  expect(getUserByName("Morgan")!.notifRooms).toContain(roomA);
  const stateOf = (id: string) =>
    srv.agentManager.getAgent(id)?.state ?? "missing";
  // A member message to the bot; resolves once its turn has ended and pushed.
  const memberTurn = async (text: string) => {
    const before = pushed.length;
    const res = await http(`/api/agents/${bot.id}/messages`, "POST", { text });
    expect(res.status).toBeLessThan(300);
    await waitUntil(
      () =>
        pushed.length > before && stateOf(bot.id) === "waiting_for_response",
    );
  };
  return {
    srv,
    morgan,
    bot,
    spawn,
    http,
    pushed,
    stateOf,
    memberTurn,
    roomA,
    everyAnswer,
  };
}

describe("turn-end push", () => {
  it("a member's turn that ends pushes once to a member with the room in their push rooms", async () => {
    const { pushed, memberTurn } = await office();
    await memberTurn("hello");
    await memberTurn("again");
    expect(pushed).toEqual([ENDPOINT, ENDPOINT]);
  });

  it("a member who cannot see the room gets nothing, even with it in a stale pushRooms", async () => {
    const { srv, pushed, memberTurn, roomA } = await office();
    const mia = await srv.seedMember("Mia");
    const miaHttp = (path: string, method: string, body: unknown) =>
      srv.http(path, {
        method,
        headers: { "Content-Type": "application/json" },
        rawSessionId: mia.rawSessionId,
        body: JSON.stringify(body),
      });
    const miaEndpoint = "https://web.push.apple.com/mia-phone";
    expect(
      (
        await miaHttp(`/api/users/${mia.username}/push-devices`, "POST", {
          endpoint: miaEndpoint,
          keys: { p256dh: P256DH, auth: AUTH },
        })
      ).status,
    ).toBe(200);
    // Around the clamp, like a stale users.json: the room is in her
    // push rooms, but she has no access to it.
    const miaRecord = getUserByName("Mia")!;
    updateUserById(miaRecord.id, { pushRooms: [roomA] });
    expect(getUserByName("Mia")!.pushRooms).toContain(roomA);
    expect(getUserByName("Mia")!.allowedRooms).not.toContain(roomA);

    await memberTurn("hello");
    await memberTurn("again");
    expect(pushed).toEqual([ENDPOINT, ENDPOINT]);
  });

  it("a turn another agent started pushes nothing", async () => {
    const { srv, bot, spawn, http, pushed, stateOf, memberTurn } =
      await office();
    const sender = await spawn("Sender");
    const res = await http(
      `/api/agents/${bot.id}/messages`,
      "POST",
      { text: "ping" },
      getAgentTokenRaw(sender.id)!,
    );
    expect(res.status).toBeLessThan(300);
    // The agent-started turn ran to its end, with no members.
    await waitUntil(
      () =>
        stateOf(bot.id) === "waiting_for_response" &&
        srv.fakeBackend.sessionForAgent(bot.id)?.sent.length === 1,
    );
    expect(srv.agentManager.getAgent(bot.id)?.turnMemberIds).toEqual([]);
    await memberTurn("hello");
    expect(pushed).toEqual([ENDPOINT]);
  });

  it("a member's turn pushes to that member only, not to another member who sees and pushes the room", async () => {
    const { srv, bot, pushed, stateOf, memberTurn, roomA, everyAnswer } =
      await office();
    const mia = await srv.seedMember("Mia");
    const miaId = getUserByName("Mia")!.id;
    updateUserById(miaId, { allowedRooms: [roomA] });
    const miaHttp = (path: string, method: string, body: unknown) =>
      srv.http(path, {
        method,
        headers: { "Content-Type": "application/json" },
        rawSessionId: mia.rawSessionId,
        body: JSON.stringify(body),
      });
    const miaEndpoint = "https://web.push.apple.com/mia-phone";
    expect(
      (
        await miaHttp(`/api/users/${mia.username}/push-devices`, "POST", {
          endpoint: miaEndpoint,
          keys: { p256dh: P256DH, auth: AUTH },
        })
      ).status,
    ).toBe(200);
    expect(
      (await miaHttp("/api/me/view/push-rooms", "PUT", { pushRooms: [roomA] }))
        .status,
    ).toBe(204);
    expect(getUserByName("Mia")!.pushRooms).toContain(roomA);
    await everyAnswer(mia);

    // Morgan's turn: Morgan's phone only.
    await memberTurn("hello");
    // Mia's turn: Mia's phone only. Morgan's next turn is the fence for a
    // push to Morgan that should not happen.
    const before = pushed.length;
    const res = await miaHttp(`/api/agents/${bot.id}/messages`, "POST", {
      text: "from mia",
    });
    expect(res.status).toBeLessThan(300);
    await waitUntil(
      () =>
        pushed.length > before && stateOf(bot.id) === "waiting_for_response",
    );
    await memberTurn("again");
    expect(pushed).toEqual([ENDPOINT, miaEndpoint, ENDPOINT]);
  });

  // Task 04db1d0c: the page says where the member is, the setting decides.
  it('is silent for the member who uses that chat, and with "only the first" for one who was not back since', async () => {
    const { srv, morgan, bot, http, pushed, memberTurn, roomA, everyAnswer } =
      await office();
    const silentTurn = async () => {
      const sent = () => srv.fakeBackend.sessionForAgent(bot.id)!.sent.length;
      const turns = sent();
      const r = await http(`/api/agents/${bot.id}/messages`, "POST", {
        text: "quiet?",
      });
      expect(r.status).toBeLessThan(300);
      await waitUntil(
        () =>
          sent() > turns &&
          srv.agentManager.getAgent(bot.id)?.state === "waiting_for_response",
      );
    };
    await memberTurn("the first");
    const page = await srv.connectWs(morgan.rawSessionId);
    await page.waitFor("presence_list");
    // The pong says that the server read the frames before it.
    const say = async (...frames: object[]) => {
      const pongs = () =>
        (page.messages as { type: string }[]).filter((m) => m.type === "pong")
          .length;
      const before = pongs();
      for (const frame of frames) page.send(frame as never);
      await waitUntil(() => pongs() > before);
    };
    const inChat = {
      type: "presence_update",
      currentRoomId: roomA,
      focusedAgentId: bot.id,
      viewMode: "log",
    };
    const ping = { type: "ping" };
    await say({ ...inChat, inputAgoMs: 0 }, ping);
    await silentTurn();
    // The laptop is left open, and the chat stays in view.
    await say({ ...inChat, inputAgoMs: 6 * 60_000 }, ping);
    await memberTurn("the second");
    // The member is back, and a ping alone says it.
    await say({ ...ping, inputAgoMs: 0 });
    await silentTurn();
    // Put away. Only the first rings from now on.
    await say({ ...inChat, currentRoomId: null, focusedAgentId: null }, ping);
    const once = await http(
      `/api/users/${morgan.username}/pager-settings`,
      "PATCH",
      { answerRings: "once" },
    );
    expect(once.status).toBe(200);
    await memberTurn("the third");
    await silentTurn();
    // The fence for a push that should not happen.
    await everyAnswer(morgan);
    await memberTurn("the fourth");
    expect(pushed).toHaveLength(4);
  });
});
