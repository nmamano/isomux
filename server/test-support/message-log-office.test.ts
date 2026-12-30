// The message log through the real server (task eea114cc): a Telegram message
// from its poll to the two routes that read the log, what a reply does to its
// row, who reads which rows, a restart, and the removal of a member. The rules
// of the rows are in server/messaging/message-log.test.ts, a turn's outcomes
// in message-log-turns.di.test.ts.
//
// Seam: startTestServer() with a fake Telegram API. Where a test is about who
// reads what, its rows go straight into the office's database.

import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { grantAt, type AgentAccess } from "../../shared/agent-access.ts";
import type {
  MessageLogPage,
  MessageSourcesResult,
} from "../../shared/message-log.ts";
import type { TelegramRoute } from "../../shared/telegram.ts";
import type { AgentInfo } from "../../shared/types.ts";
import { mintApiToken } from "../api-tokens.ts";
import { officeAuditStore } from "../audit-store.ts";
import { mintAgentToken } from "../identity/tokens.ts";
import {
  setMemberUsageCapForTests,
  type MemberUsageCap,
} from "../member-usage-cap.ts";
import { createMessageLog } from "../messaging/message-log.ts";
import { telegramSupervisor } from "../office-managers.ts";
import { takePolicyEvents } from "../policy/policy-events.ts";
import {
  TelegramApiError,
  type TelegramMessage,
  type TelegramUpdate,
} from "../telegram/api.ts";
import { writeBot, writeRoutes } from "../telegram/store.ts";
import { getUserByName } from "../users.ts";
import { writeDiscordRoutes } from "../discord/store.ts";
import { writeRoutes as writeWhatsAppRoutes } from "../whatsapp/routes-store.ts";
import { startTestServer, type TestServer } from "./harness.ts";
import { CHAT, note } from "./message-log-fixture.ts";
import { plantFactsInvalid, restorePlantedPolicies } from "./policy-plant.ts";
import { fakeTelegramApi, type FakeTelegramApi } from "./telegram-fake-api.ts";

let server: TestServer | null = null;
let telegram: FakeTelegramApi | null = null;
const spies: { mockRestore(): void }[] = [];
afterEach(async () => {
  for (const spy of spies.splice(0)) spy.mockRestore();
  setMemberUsageCapForTests(null);
  await server?.stop();
  server = null;
  telegram?.restore();
  telegram = null;
  restorePlantedPolicies();
  takePolicyEvents();
});

const GROUP = "-1001234567890";
const BOT = "555000111";
const MEMBER_LOG = "/api/messages/log";
const AGENT_LOG = "/api/messaging/log";
const SOURCES = "/api/messages/sources";

interface Who {
  session?: string;
  bearer?: string;
}
async function call(
  srv: TestServer,
  method: string,
  path: string,
  who: Who,
  body?: unknown,
): Promise<{ status: number; body: unknown }> {
  const res = await srv.http(path, {
    method,
    headers: {
      ...(who.bearer ? { Authorization: `Bearer ${who.bearer}` } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(who.session ? { rawSessionId: who.session } : {}),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

const route = (
  agentId: string,
  over: Partial<TelegramRoute> = {},
): TelegramRoute => ({
  id: "t_1",
  chat: GROUP,
  name: "Family",
  agentId,
  createdAt: 1,
  replyMode: "ask",
  ...over,
});

// Morgan owns the office; Mia and Ned are members who see its first room.
async function office() {
  const srv = (server = await startTestServer());
  const people = {
    morgan: await srv.seedOwner("Morgan"),
    mia: await srv.seedMember("Mia"),
    ned: await srv.seedMember("Ned"),
  };
  const morgan = { session: people.morgan.rawSessionId };
  const room = srv.agentManager.getRooms()[0].id;
  for (const { username } of [people.mia, people.ned])
    expect(
      (
        await call(srv, "PUT", `/api/users/${username}/access`, morgan, {
          allowedRooms: [room],
        })
      ).status,
    ).toBe(200);
  const idOf = (who: keyof typeof people) =>
    getUserByName(people[who].username)!.id;
  const ids = { morgan: idOf("morgan"), mia: idOf("mia"), ned: idOf("ned") };
  const spawn = async (name: string, who: keyof typeof people) => {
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
      people[who].username,
      "claude",
      undefined,
      ids[who],
    );
    if (!agent) throw new Error(`spawn failed: ${name}`);
    return agent;
  };
  return {
    srv,
    ids,
    spawn,
    morgan,
    mia: { session: people.mia.rawSessionId },
    ned: { session: people.ned.rawSessionId },
    miaName: people.mia.username,
  };
}

function connect(srv: TestServer, userId: string, routes: TelegramRoute[]) {
  writeBot(srv.stateRoot, userId, {
    id: BOT,
    username: "office_bot",
    name: "Office",
    token: `${BOT}:AAHtelegram-test-token-value-long-enough`,
    addedAt: 1,
  });
  writeRoutes(srv.stateRoot, userId, routes);
}

async function page(
  srv: TestServer,
  path: string,
  who: Who,
): Promise<MessageLogPage> {
  const res = await call(srv, "GET", path, who);
  expect([path, res.status]).toEqual([path, 200]);
  return res.body as MessageLogPage;
}
const ids = (p: MessageLogPage) => p.items.map((r) => r.messageId).sort();

let updates = 0;
const update = (
  id: number,
  over: Partial<TelegramMessage> = {},
): TelegramUpdate => ({
  update_id: ++updates,
  message: {
    message_id: id,
    date: 1_800_000_000 + id,
    chat: { id: Number(GROUP), type: "supergroup", title: "Chat" },
    from: { id: 7, is_bot: false, first_name: "Dmitri" },
    text: `line ${id}`,
    ...over,
  },
});

async function until(what: string, done: () => boolean): Promise<void> {
  const deadline = Date.now() + 1500;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await Bun.sleep(10);
  }
}

// Mia's chat with her agent on the office's own bot loop.
async function chat(over: Partial<TelegramRoute> = {}) {
  const o = await office();
  const helper = await o.spawn("Helper", "mia");
  connect(o.srv, o.ids.mia, [route(helper.id, over)]);
  const api = (telegram = fakeTelegramApi());
  telegramSupervisor.boot();
  const say = async (...batch: TelegramUpdate[]) => {
    api.queue(batch);
    await until("the batch is handled", () => api.handled());
  };
  const rows = async () =>
    (await page(o.srv, MEMBER_LOG, o.mia)).items
      .reverse()
      .map((r) =>
        [`${r.messageId}:`, r.result, r.reason, r.answer]
          .filter(Boolean)
          .join(" "),
      );
  const settled = async (want: string[]) => {
    const deadline = Date.now() + 1500;
    while (Date.now() < deadline && String(await rows()) !== String(want))
      await Bun.sleep(10);
    expect(await rows()).toEqual(want);
  };
  const bearer = mintAgentToken(helper.id, o.ids.mia);
  return { ...o, helper, bearer, api, say, rows, settled };
}

describe("message log: a Telegram message through the office", () => {
  it("shows in its member's log and their agent's with what happened, and in no other member's, an office owner's included", async () => {
    const o = await chat();
    await o.say(update(1), update(2, { text: undefined, sticker: {} }));
    await o.settled(["1: delivered", "2: unreadable unsupported"]);
    const mine = await page(o.srv, MEMBER_LOG, o.mia);
    expect(mine.items.at(-1)).toMatchObject({
      source: `telegram:${BOT}`,
      app: "telegram",
      chat: "Family",
      routeId: "t_1",
      agentId: o.helper.id,
      agentName: "Helper",
      at: 1_800_000_001_000,
    });
    // The links are the member's alone.
    expect(await page(o.srv, AGENT_LOG, { bearer: o.bearer })).toEqual({
      ...mine,
      items: mine.items.map(({ url: _, ...item }) => item),
    });
    for (const who of [o.morgan, o.ned])
      expect(await page(o.srv, MEMBER_LOG, who)).toEqual({
        items: [],
        nextBefore: null,
      });
  });

  it("a refusal of the agent's queue is the row's result", async () => {
    const o = await chat();
    const answers = [
      [{ ok: false, error: "queue_full", status: 429 }, "queue_full"],
      [{ ok: false, error: "agent_stopped", status: 409 }, "stopped"],
      [{ ok: false, error: "agent not found", status: 404 }, "agent_gone"],
      [{ ok: false, error: "persist_failed", status: 500 }, "error"],
    ] as const;
    let n = 0;
    const spy = spyOn(o.srv.agentManager, "enqueueMessage");
    spies.push(spy);
    for (const [answer] of answers) {
      spy.mockImplementation(() => answer as never);
      await o.say(update(++n));
    }
    expect(await o.rows()).toEqual(
      answers.map(([, reason], i) => `${i + 1}: refused ${reason}`),
    );
  });

  // The cap has no reading when the message comes, so the queue takes it.
  it("a message that the member's usage cap refuses when its turn would start is refused for the cap", async () => {
    const o = await chat();
    setMemberUsageCapForTests({
      isEnabled: () => true,
      peek: () => null,
      admit: async () => ({ kind: "refused", retryAtMs: Date.now() + 1 }),
      close() {},
    } as unknown as MemberUsageCap);
    await o.say(update(1));
    await o.settled(["1: refused usage_cap"]);
  });
});

describe("message log: the answer to a message", () => {
  function sends(answer: () => Promise<unknown>) {
    spies.push(
      spyOn(telegramSupervisor, "send").mockImplementation(answer as never),
    );
  }
  const out = async () => ({ messageId: 77, messageIds: [77], botId: BOT });

  it("a draft that the member sends is approved; one that they do not send, postpone, want rewritten or dismiss leaves none", async () => {
    const o = await chat();
    sends(out);
    const draft = async (replyTo: string) => {
      const res = await call(
        o.srv,
        "POST",
        "/api/messaging/routes/t_1/messages",
        { bearer: o.bearer },
        { text: "see you at 5", replyTo },
      );
      expect(res.status).toBe(202);
      return (res.body as { askId: string }).askId;
    };
    const answer = async (askId: string, action: string, body: unknown) => {
      const res = await call(
        o.srv,
        "POST",
        `/api/asks/${askId}/${action}`,
        o.mia,
        body,
      );
      expect([action, res.status < 300, res.body]).toEqual([
        action,
        true,
        null,
      ]);
    };
    await o.say(update(1), update(2), update(3), update(4), update(5));
    await o.settled([1, 2, 3, 4, 5].map((n) => `${n}: delivered`));
    const asks: string[] = [];
    for (const n of ["1", "2", "3", "4", "5"]) asks.push(await draft(n));
    await o.settled([1, 2, 3, 4, 5].map((n) => `${n}: delivered draft`));
    await answer(asks[0], "reply", { text: "Send" });
    await answer(asks[1], "reply", { text: "Don't send" });
    await answer(asks[2], "postpone", {});
    await answer(asks[3], "rewrite", { text: "shorter" });
    await answer(asks[4], "dismiss", {});
    await o.settled([
      "1: delivered approved",
      "2: delivered",
      "3: delivered",
      "4: delivered",
      "5: delivered",
    ]);
  });

  it("a Send that Telegram does not confirm is unknown, and approved once a later Send goes out", async () => {
    const o = await chat();
    await o.say(update(1));
    const drafted = await call(
      o.srv,
      "POST",
      "/api/messaging/routes/t_1/messages",
      { bearer: o.bearer },
      { text: "see you at 5" },
    );
    const { askId } = drafted.body as { askId: string };
    const send = () =>
      call(o.srv, "POST", `/api/asks/${askId}/reply`, o.mia, { text: "Send" });
    sends(async () => {
      throw new TelegramApiError("network", "no answer in time");
    });
    const first = await send();
    expect([
      first.status,
      (first.body as { error?: { code?: string } }).error?.code,
    ]).toEqual([504, "messaging_send_unknown"]);
    await o.settled(["1: delivered unknown"]);
    sends(out);
    expect((await send()).status).toBeLessThan(300);
    await o.settled(["1: delivered approved"]);
  });

  it("a reply that goes out at once is sent; one that is refused, and an edit of it, change nothing", async () => {
    const o = await chat({ replyMode: "bot" });
    await o.say(update(1), update(2));
    const post = (body: unknown) =>
      call(
        o.srv,
        "POST",
        "/api/messaging/routes/t_1/messages",
        { bearer: o.bearer },
        body,
      );
    sends(out);
    expect((await post({ text: "x", replyTo: "no id" })).status).toBe(400);
    await o.settled(["1: delivered", "2: delivered"]);
    expect((await post({ text: "on it", replyTo: "1" })).status).toBe(200);
    await o.settled(["1: delivered sent", "2: delivered"]);
    spies.push(
      spyOn(telegramSupervisor, "edit").mockImplementation(
        (async () => {}) as never,
      ),
    );
    await call(
      o.srv,
      "PATCH",
      "/api/messaging/routes/t_1/messages/77",
      { bearer: o.bearer },
      { text: "on it now" },
    );
    await o.settled(["1: delivered sent", "2: delivered"]);
  });
});

describe("message log: what the member's page reads and nobody else", () => {
  it("a row opens its draft's ask and its message in Telegram, from the live route; the agent's own read has neither", async () => {
    const o = await chat();
    await o.say(update(1), update(2));
    await o.settled(["1: delivered", "2: delivered"]);
    const drafted = await call(
      o.srv,
      "POST",
      "/api/messaging/routes/t_1/messages",
      { bearer: o.bearer },
      { text: "see you at 5", replyTo: "1" },
    );
    const { askId } = drafted.body as { askId: string };
    const shown = async () =>
      (await page(o.srv, MEMBER_LOG, o.mia)).items
        .reverse()
        .map((r) => [r.messageId, r.askId, r.url]);
    const at = (id: number) => `https://t.me/c/1234567890/${id}`;
    expect(await shown()).toEqual([
      ["1", askId, at(1)],
      ["2", undefined, at(2)],
    ]);
    expect(
      JSON.stringify(await page(o.srv, AGENT_LOG, { bearer: o.bearer })),
    ).not.toMatch(/askId|url|t\.me/);
    // The address is not in the database: a WhatsApp one holds a number.
    connect(o.srv, o.ids.mia, []);
    expect(await shown()).toEqual([
      ["1", askId, undefined],
      ["2", undefined, undefined],
    ]);
  });

  it("a WhatsApp row opens its contact's chat and a Discord row its message, from the live route; a route marked dead gives none", async () => {
    const o = await office();
    const helper = await o.spawn("Helper", "mia");
    const log = createMessageLog({
      db: () => officeAuditStore().db,
      run: "test",
      queueWait: () => ({ reason: "busy" }),
    });
    const agent = { agentId: helper.id, agentName: "Helper" };
    const of = (source: string, routeId: string) => ({
      ...CHAT,
      ...agent,
      userId: o.ids.mia,
      source,
      routeId,
    });
    log.refused(of("whatsapp", "r_1"), [note("wa")], "queue_full");
    log.refused(
      of("discord:10", "d_1"),
      [note("300", { place: "200" })],
      "queue_full",
    );
    const connectBoth = (dead: { dead?: "agent_gone" }) => {
      const shared = {
        name: "Chat",
        agentId: helper.id,
        createdAt: 1,
        ...dead,
      };
      writeWhatsAppRoutes(o.srv.stateRoot, o.ids.mia, {
        phone: "447700900111",
        routes: [
          {
            ...shared,
            id: "r_1",
            chat: "447700900123@s.whatsapp.net",
            group: false,
          },
        ],
      });
      writeDiscordRoutes(o.srv.stateRoot, o.ids.mia, [
        {
          ...shared,
          id: "d_1",
          botId: "10",
          guildId: "100",
          scope: "server",
          targetId: "100",
          trigger: "all",
          replyMode: "read",
        },
      ]);
    };
    const urls = async () =>
      Object.fromEntries(
        (await page(o.srv, MEMBER_LOG, o.mia)).items.map((r) => [
          r.messageId,
          r.url,
        ]),
      );
    connectBoth({});
    expect(await urls()).toEqual({
      wa: "https://wa.me/447700900123",
      "300": "https://discord.com/channels/100/200/300",
    });
    connectBoth({ dead: "agent_gone" });
    expect(await urls()).toEqual({ wa: undefined, "300": undefined });
  });

  it("the sources are the member's own: the bot with its newest message and the chats with no route, an agent that cannot run, and what got lost", async () => {
    const o = await chat();
    const read = async (who: Who) => {
      const res = await call(o.srv, "GET", SOURCES, who);
      expect(res.status).toBe(200);
      return res.body as MessageSourcesResult;
    };
    // The two messages of the log are an hour old; the bot saw the stranger's
    // chat now.
    const now = Date.now();
    const hourAgo = Math.floor(now / 1000) - 3600;
    await o.say(
      update(1, { date: hourAgo }),
      update(2, { date: hourAgo, text: undefined, sticker: {} }),
      update(3, {
        date: hourAgo,
        chat: { id: 42, type: "private", first_name: "Stranger" },
      }),
    );
    await o.settled(["1: delivered", "2: unreadable unsupported"]);
    expect(await read(o.mia)).toEqual({
      paused: false,
      sources: [
        { id: `telegram:${BOT}`, lastAt: expect.any(Number), others: 1 },
      ],
      agents: [],
      lost: { refused: 0, unreadable: 1 },
    });
    const [source] = (await read(o.mia)).sources;
    expect(source.lastAt).toBeGreaterThanOrEqual(now);
    const spy = spyOn(o.srv.agentManager, "cannotRun").mockImplementation(
      () => ({ reason: "signed_out" }),
    );
    spies.push(spy);
    expect((await read(o.mia)).agents).toEqual([
      { agentId: o.helper.id, reason: "signed_out", waiting: 0 },
    ]);
    for (const who of [o.morgan, o.ned])
      expect(await read(who)).toEqual({
        paused: false,
        sources: [],
        agents: [],
        lost: { refused: 0, unreadable: 0 },
      });
  });

  it("no agent, not even a privileged one, and no API token reads the sources", async () => {
    const o = await office();
    const helper = await o.spawn("Helper", "mia");
    const { token } = await mintApiToken({
      userId: o.ids.mia,
      name: "Mia API",
      expiresInDays: null,
    });
    const got: number[] = [];
    for (const who of [
      { bearer: mintAgentToken(helper.id, o.ids.mia, true) },
      { bearer: token },
      {},
    ])
      got.push((await call(o.srv, "GET", SOURCES, who)).status);
    expect(got).toEqual([403, 403, 401]);
  });

  it("a message tells the member's open pages to read again, and no other member's", async () => {
    const o = await chat();
    const sockets = {
      mia: await o.srv.connectWs(o.mia.session),
      ned: await o.srv.connectWs(o.ned.session),
      morgan: await o.srv.connectWs(o.morgan.session),
    };
    for (const ws of Object.values(sockets)) await ws.waitFor("full_state");
    const told = (who: keyof typeof sockets) =>
      sockets[who].messages.filter(
        (m) => (m as { type?: string }).type === "messages_changed",
      );
    await o.say(update(1));
    await o.settled(["1: delivered"]);
    await until("the event", () => told("mia").length > 0);
    // It carries nothing of the message.
    expect(told("mia")[0]).toEqual({ type: "messages_changed" });
    expect([told("ned"), told("morgan")]).toEqual([[], []]);
  });
});

describe("message log: who reads which rows", () => {
  // Rows of three members' chats. Mia's agents: helper (now on t_mia) and
  // former (on it before). Morgan, an office owner, has a chat with helper too
  // (t_owner). Ned's chat is with Ned's own agent.
  async function setup() {
    const o = await office();
    const helper = await o.spawn("Helper", "mia");
    const former = await o.spawn("Former", "mia");
    const nedBot = await o.spawn("NedBot", "ned");
    connect(o.srv, o.ids.mia, [route(helper.id, { id: "t_mia" })]);
    connect(o.srv, o.ids.morgan, [route(helper.id, { id: "t_owner" })]);
    connect(o.srv, o.ids.ned, [route(nedBot.id, { id: "t_ned" })]);
    const log = createMessageLog({
      db: () => officeAuditStore().db,
      run: "test",
      queueWait: () => ({ reason: "busy" }),
    });
    const row = (
      id: string,
      userId: string,
      routeId: string,
      agent: AgentInfo,
    ) =>
      log.refused(
        { ...CHAT, userId, routeId, agentId: agent.id, agentName: agent.name },
        [note(id)],
        "queue_full",
      );
    row("mia-now", o.ids.mia, "t_mia", helper);
    row("mia-before", o.ids.mia, "t_mia", former);
    row("mia-gone-route", o.ids.mia, "t_gone", helper);
    row("owner-now", o.ids.morgan, "t_owner", helper);
    row("owner-before", o.ids.morgan, "t_owner", former);
    row("ned-now", o.ids.ned, "t_ned", nedBot);
    const as = async (
      agent: AgentInfo,
      userId: string,
      access: AgentAccess,
      query = "",
    ) =>
      ids(
        await page(o.srv, `${AGENT_LOG}${query}`, {
          bearer: mintAgentToken(agent.id, userId, grantAt(access)),
        }),
      );
    return { ...o, helper, former, nedBot, as, log };
  }
  const ALL_MIA = ["mia-before", "mia-gone-route", "mia-now"];

  it("a member reads all of their own rows, and no office owner reads them", async () => {
    const o = await setup();
    expect(ids(await page(o.srv, MEMBER_LOG, o.mia))).toEqual(ALL_MIA);
    expect(ids(await page(o.srv, MEMBER_LOG, o.morgan))).toEqual([
      "owner-before",
      "owner-now",
    ]);
  });

  it("an agent at Standard or above reads all of its manager's rows and its own of another member's live route; one below Standard reads only its own of live routes", async () => {
    const o = await setup();
    const mia = o.ids.mia;
    const own = ["mia-now", "owner-now"];
    for (const [access, want] of [
      ["privileged", [...ALL_MIA, "owner-now"]],
      ["standard", [...ALL_MIA, "owner-now"]],
      ["web", own],
      ["folder", own],
      ["office", own],
    ] as const)
      expect([access, await o.as(o.helper, mia, access)]).toEqual([
        access,
        [...want],
      ]);
    // The former agent of both routes.
    expect(await o.as(o.former, mia, "standard")).toEqual(ALL_MIA);
    expect(await o.as(o.former, mia, "folder")).toEqual([]);
    expect(await o.as(o.nedBot, o.ids.ned, "standard")).toEqual(["ned-now"]);
  });

  it("a route that is dead, or that another agent has now, gives its old agent nothing", async () => {
    const o = await setup();
    const read = () => o.as(o.helper, o.ids.mia, "folder");
    connect(o.srv, o.ids.mia, [
      route(o.helper.id, { id: "t_mia", dead: "agent_out_of_rooms" }),
    ]);
    expect(await read()).toEqual(["owner-now"]);
    connect(o.srv, o.ids.morgan, [route(o.former.id, { id: "t_owner" })]);
    expect(await read()).toEqual([]);
  });

  // It cannot answer there, and messaging.read gives it the chat.
  it("an agent below Standard reads its rows of a Read only route, though its list of routes leaves that out", async () => {
    const o = await setup();
    connect(o.srv, o.ids.mia, [
      route(o.helper.id, { id: "t_mia", replyMode: "read" }),
    ]);
    const bearer = mintAgentToken(o.helper.id, o.ids.mia, grantAt("folder"));
    expect(ids(await page(o.srv, AGENT_LOG, { bearer }))).toEqual([
      "mia-now",
      "owner-now",
    ]);
    const listed = await call(o.srv, "GET", "/api/messaging/routes", {
      bearer,
    });
    expect(JSON.stringify(listed.body)).toContain("t_owner");
    expect(JSON.stringify(listed.body)).not.toContain("t_mia");
  });

  it("an API token on either route, an agent on the member's and a member on the agent's are refused", async () => {
    const o = await setup();
    const apiToken = (
      await mintApiToken({
        userId: o.ids.mia,
        name: "Mia API",
        expiresInDays: null,
      })
    ).token;
    const agent = mintAgentToken(o.helper.id, o.ids.mia, true);
    const got: Record<string, number> = {};
    for (const [name, path, who] of [
      ["token on the member's", MEMBER_LOG, { bearer: apiToken }],
      ["token on the agent's", AGENT_LOG, { bearer: apiToken }],
      ["agent on the member's", MEMBER_LOG, { bearer: agent }],
      ["member on the agent's", AGENT_LOG, o.mia],
      [
        "agent with no office tools on the agent's",
        AGENT_LOG,
        {
          // Its own token: a second mint for the helper would end that one.
          bearer: mintAgentToken(o.former.id, o.ids.mia, grantAt("chat")),
        },
      ],
      ["nobody on the member's", MEMBER_LOG, {}],
      ["nobody on the agent's", AGENT_LOG, {}],
    ] as [string, string, Who][])
      got[name] = (await call(o.srv, "GET", path, who)).status;
    expect(got).toEqual({
      "token on the member's": 403,
      "token on the agent's": 403,
      "agent on the member's": 403,
      "member on the agent's": 403,
      "agent with no office tools on the agent's": 403,
      "nobody on the member's": 401,
      "nobody on the agent's": 401,
    });
  });

  it("a failure of the policy core is a 500 with no rows, never the narrow or the wide list", async () => {
    const o = await setup();
    const bearer = mintAgentToken(o.helper.id, o.ids.mia);
    plantFactsInvalid("record-facts-invalid");
    const res = await call(o.srv, "GET", AGENT_LOG, { bearer });
    expect([res.status, JSON.stringify(res.body).includes("mia-")]).toEqual([
      500,
      false,
    ]);
    expect(takePolicyEvents().length).toBeGreaterThan(0);
  });

  it("both routes page, filter by problem and source, and refuse a query that they do not understand", async () => {
    const o = await setup();
    const bearer = mintAgentToken(o.helper.id, o.ids.mia);
    o.log.waiting(
      { ...CHAT, userId: o.ids.mia, source: "whatsapp", routeId: "r_1" },
      [note("waits")],
    );
    for (const [path, who, all] of [
      [MEMBER_LOG, o.mia, [...ALL_MIA, "waits"]],
      [AGENT_LOG, { bearer }, [...ALL_MIA, "owner-now", "waits"]],
    ] as [string, Who, string[]][]) {
      const got: (string | undefined)[] = [];
      let before: string | null = "";
      while (before !== null) {
        const next: MessageLogPage = await page(
          o.srv,
          `${path}?limit=2${before ? `&before=${encodeURIComponent(before)}` : ""}`,
          who,
        );
        expect(next.items.length).toBeLessThanOrEqual(2);
        got.push(...next.items.map((r) => r.messageId));
        before = next.nextBefore;
        if (got.length > 20) throw new Error("the pages do not end");
      }
      expect([path, [...got].sort()]).toEqual([path, all]);
      expect(ids(await page(o.srv, `${path}?problems=1`, who))).toEqual(
        all.filter((id) => id !== "waits"),
      );
      expect(ids(await page(o.srv, `${path}?source=whatsapp`, who))).toEqual([
        "waits",
      ]);
      expect(ids(await page(o.srv, `${path}?source=nothing`, who))).toEqual([]);
      for (const bad of [
        "limit=0",
        "limit=201",
        "limit=x",
        "problems=yes",
        "before=x",
      ])
        expect([
          bad,
          (await call(o.srv, "GET", `${path}?${bad}`, who)).status,
        ]).toEqual([bad, 422]);
    }
  });
});

describe("message log: the office's life", () => {
  it("a restart refuses a message that had reached no queue, and keeps the rest", async () => {
    const o = await chat();
    await o.say(update(1));
    await o.settled(["1: delivered"]);
    // Its file is on its way when the server stops.
    o.api.holdDownloads();
    o.api.queue([
      update(2, {
        text: undefined,
        document: { file_id: "f", file_name: "a" },
      }),
    ]);
    await o.settled(["1: delivered", "2: waiting gathering"]);
    const next = (server = await o.srv.restart());
    const after = await page(next, MEMBER_LOG, o.mia);
    expect(
      after.items.reverse().map((r) => [r.messageId, r.result, r.reason]),
    ).toEqual([
      ["1", "delivered", undefined],
      ["2", "refused", "restart"],
    ]);
  });

  it("a removed member's rows stay while the member can come back, and go when the member is deleted", async () => {
    const o = await office();
    const log = createMessageLog({
      db: () => officeAuditStore().db,
      run: "test",
      queueWait: () => ({ reason: "busy" }),
    });
    for (const [id, userId] of [
      ["mia", o.ids.mia],
      ["ned", o.ids.ned],
    ])
      log.refused({ ...CHAT, userId }, [note(id)], "queue_full");
    const count = (userId: string) =>
      log.list({ scopes: [{ kind: "member", userId }], limit: 10 }).items
        .length;
    const removed = await call(
      o.srv,
      "DELETE",
      `/api/users/${o.miaName}`,
      o.morgan,
    );
    expect(removed.status).toBeLessThan(300);
    expect([count(o.ids.mia), count(o.ids.ned)]).toEqual([1, 1]);
    const purged = await call(
      o.srv,
      "DELETE",
      `/api/removed-members/${o.ids.mia}`,
      o.morgan,
    );
    expect(purged.status).toBe(204);
    expect([count(o.ids.mia), count(o.ids.ned)]).toEqual([0, 1]);
  });
});
