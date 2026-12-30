// Telegram through the real route table and server (task efd4f9dd): who may
// call the Telegram routes, a route's reply mode, the chats the bot has seen,
// a telegram-bot request, an agent's reply in each reply mode, and the
// telegram-route and messaging-route steps. The rules of what arrives are in
// server/telegram/supervisor.test.ts.
//
// Seam: startTestServer(). Bots and routes are written to the store after
// boot, so no poll loop runs and nothing reaches Telegram; a connect or a
// send is stubbed on the office's telegramSupervisor.

import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { TelegramBot, TelegramRoute } from "../../shared/telegram.ts";
import type { AgentInfo, AskEntry } from "../../shared/types.ts";
import { mintApiToken } from "../api-tokens.ts";
import { getAgentTokenRaw, mintAgentToken } from "../identity/tokens.ts";
import { askStore, telegramSupervisor } from "../office-managers.ts";
import { takePolicyEvents } from "../policy/policy-events.ts";
import { plantFactsInvalid, restorePlantedPolicies } from "./policy-plant.ts";
import { fakeTelegramApi, type FakeTelegramApi } from "./telegram-fake-api.ts";
import type { TelegramUpdate } from "../telegram/api.ts";
import { TelegramApiError } from "../telegram/api.ts";
import {
  openSeenRing,
  readRoutes,
  rememberChatSeen,
  writeBot,
  writeRoutes,
} from "../telegram/store.ts";
import { getUserById, getUserByName } from "../users.ts";
import { startTestServer, type TestServer } from "./harness.ts";

let server: TestServer | null = null;
const folders: string[] = [];
const spies: { mockRestore(): void }[] = [];
let telegramApi: FakeTelegramApi | null = null;
afterEach(async () => {
  for (const spy of spies.splice(0)) spy.mockRestore();
  await server?.stop();
  server = null;
  telegramApi?.restore();
  telegramApi = null;
  restorePlantedPolicies();
  takePolicyEvents();
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true });
});

const TOKEN = "555000111:AAHtelegram-test-token-value-long-enough";
const GROUP = "-1001234567890";
const DM = "783915467";

interface Res {
  status: number;
  body: unknown;
}

async function read(res: Response): Promise<Res> {
  return { status: res.status, body: await res.json().catch(() => null) };
}

function call(
  srv: TestServer,
  method: string,
  path: string,
  who: { session?: string; bearer?: string | null },
  body?: unknown,
): Promise<Res> {
  return srv
    .http(path, {
      method,
      headers: {
        ...(who.bearer ? { Authorization: `Bearer ${who.bearer}` } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(who.session ? { rawSessionId: who.session } : {}),
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    .then(read);
}

const codeOf = (res: Res) =>
  (res.body as { error?: { code?: string } } | null)?.error?.code;
const outcome = (res: Res) => ({ status: res.status, code: codeOf(res) });

const route = (
  id: string,
  chat: string,
  agentId: string,
  extra: Partial<TelegramRoute> = {},
): TelegramRoute => ({
  id,
  chat,
  name: `Chat ${id}`,
  agentId,
  createdAt: 1,
  replyMode: "ask",
  ...extra,
});

// The member's stored bot (no loop runs) and routes.
function connected(
  srv: TestServer,
  userId: string,
  routes: TelegramRoute[] = [],
) {
  writeBot(srv.stateRoot, userId, {
    id: "555000111",
    username: "office_bot",
    name: "Office",
    token: TOKEN,
    addedAt: 1,
  });
  writeRoutes(srv.stateRoot, userId, routes);
}

// Morgan owns the office; Mia and Ned are members who see its first room.
async function office() {
  const srv = (server = await startTestServer());
  const morgan = await srv.seedOwner("Morgan");
  const mia = await srv.seedMember("Mia");
  const ned = await srv.seedMember("Ned");
  const room = srv.agentManager.getRooms()[0].id;
  const ids = {
    morgan: getUserByName(morgan.username)!.id,
    mia: getUserByName(mia.username)!.id,
    ned: getUserByName(ned.username)!.id,
  };
  for (const name of [mia.username, ned.username])
    expect(
      (
        await call(
          srv,
          "PUT",
          `/api/users/${name}/access`,
          {
            session: morgan.rawSessionId,
          },
          { allowedRooms: [room] },
        )
      ).status,
    ).toBe(200);
  const spawn = async (
    name: string,
    who: "morgan" | "mia" | "ned",
  ): Promise<AgentInfo> => {
    const cwd = mkdtempSync(join(tmpdir(), "telegram-routes-"));
    folders.push(cwd);
    const username = { morgan, mia, ned }[who].username;
    const agent = await srv.agentManager.spawn(
      name,
      cwd,
      "default",
      undefined,
      undefined,
      room,
      undefined,
      undefined,
      undefined,
      username,
      "claude",
      undefined,
      ids[who],
    );
    if (!agent) throw new Error(`spawn failed: ${name}`);
    return agent;
  };
  return {
    srv,
    morgan: morgan.rawSessionId,
    mia: mia.rawSessionId,
    ned: ned.rawSessionId,
    ids,
    spawn,
  };
}
type Office = Awaited<ReturnType<typeof office>>;

const routesOf = (o: Office, userId: string) =>
  readRoutes(o.srv.stateRoot, userId).map((r) => [r.id, r.name, r.agentId]);

describe("telegram routes: who may call them", () => {
  async function setup() {
    const o = await office();
    const helper = await o.spawn("Helper", "mia");
    const plain = await o.spawn("Plain", "mia");
    const nedBot = await o.spawn("NedBot", "ned");
    connected(o.srv, o.ids.mia, [route("t_mia", GROUP, helper.id)]);
    connected(o.srv, o.ids.ned, [route("t_ned", DM, nedBot.id)]);
    return {
      ...o,
      helper,
      plain,
      nedBot,
      miaAgent: mintAgentToken(helper.id, o.ids.mia, true),
      miaStandard: mintAgentToken(plain.id, o.ids.mia, false),
      ownerAgent: mintAgentToken("morgan-privileged", o.ids.morgan, true),
      miaApi: (
        await mintApiToken({
          userId: o.ids.mia,
          name: "Mia API",
          expiresInDays: null,
        })
      ).token,
    };
  }

  // Every Telegram route, with a body the handler refuses or answers with
  // no call to Telegram.
  const CALLS = [
    ["GET", "/api/telegram", undefined],
    ["POST", "/api/telegram", {}],
    ["GET", "/api/telegram/chats", undefined],
    ["GET", "/api/telegram/routes", undefined],
    ["POST", "/api/telegram/routes", { name: "x" }],
    ["PATCH", "/api/telegram/routes/t_mia", { name: "renamed" }],
    ["DELETE", "/api/telegram/routes/t_none", undefined],
  ] as const;

  it("the member's privileged agent lists, changes and removes its manager's routes and reads the bot and chats; a connect with a raw token stays the member's", async () => {
    const o = await setup();
    const as = (method: string, path: string, body?: unknown) =>
      call(o.srv, method, path, { bearer: o.miaAgent }, body);

    expect((await as("GET", "/api/telegram")).status).toBe(200);
    expect((await as("GET", "/api/telegram/chats")).status).toBe(200);
    const listed = await as("GET", "/api/telegram/routes");
    expect(listed.status).toBe(200);
    expect((listed.body as TelegramRoute[]).map((r) => r.id)).toEqual([
      "t_mia",
    ]);
    const renamed = await as("PATCH", "/api/telegram/routes/t_mia", {
      name: "renamed",
      agentId: o.plain.id,
    });
    expect(renamed.status).toBe(200);
    expect(routesOf(o, o.ids.mia)).toEqual([["t_mia", "renamed", o.plain.id]]);
    // An agent its manager does not manage: refused, as for the member.
    expect(
      (
        await as("PATCH", "/api/telegram/routes/t_mia", {
          agentId: o.nedBot.id,
        })
      ).status,
    ).toBe(400);
    // Ned's route is not Mia's: not found, and untouched.
    for (const method of ["PATCH", "DELETE"])
      expect({
        method,
        status: (
          await as(
            method,
            "/api/telegram/routes/t_ned",
            method === "PATCH" ? { name: "taken" } : undefined,
          )
        ).status,
      }).toEqual({ method, status: 404 });
    expect(routesOf(o, o.ids.ned)).toEqual([
      ["t_ned", "Chat t_ned", o.nedBot.id],
    ]);
    expect((await as("DELETE", "/api/telegram/routes/t_mia")).status).toBe(204);
    expect(routesOf(o, o.ids.mia)).toEqual([]);

    // The raw-token connect: the guard refuses it before the body check;
    // the member's own call reaches the body check.
    expect((await as("POST", "/api/telegram", { token: TOKEN })).status).toBe(
      403,
    );
    expect(
      (await call(o.srv, "POST", "/api/telegram", { session: o.mia }, {}))
        .status,
    ).toBe(400);
  });

  it("a standard agent and an API token get 403 on every Telegram route, and change nothing", async () => {
    const o = await setup();
    for (const bearer of [o.miaStandard, o.miaApi]) {
      const got = [];
      for (const [method, path, body] of CALLS)
        got.push([
          method,
          path,
          (await call(o.srv, method, path, { bearer }, body)).status,
        ]);
      expect(got).toEqual(CALLS.map(([method, path]) => [method, path, 403]));
    }
    expect(routesOf(o, o.ids.mia)).toEqual([
      ["t_mia", "Chat t_mia", o.helper.id],
    ]);
  });

  it("an office owner's privileged agent sees its owner's routes only, and does not reach a member's", async () => {
    const o = await setup();
    const as = (method: string, path: string, body?: unknown) =>
      call(o.srv, method, path, { bearer: o.ownerAgent }, body);
    expect(await as("GET", "/api/telegram/routes")).toEqual({
      status: 200,
      body: [],
    });
    for (const method of ["PATCH", "DELETE"])
      expect({
        method,
        status: (
          await as(
            method,
            "/api/telegram/routes/t_mia",
            method === "PATCH" ? { name: "taken" } : undefined,
          )
        ).status,
      }).toEqual({ method, status: 404 });
    expect(routesOf(o, o.ids.mia)).toEqual([
      ["t_mia", "Chat t_mia", o.helper.id],
    ]);
  });
});

describe("telegram routes: connect, reply mode and chats seen", () => {
  it("a connect refusal keeps its reason: a bot another member holds is 409 telegram_bot_taken, a refused token 400 telegram_token_refused; no answer carries the token", async () => {
    const o = await office();
    const refusals: unknown[] = [
      Object.assign(new Error("taken"), { code: "bot_taken" }),
      new TelegramApiError("unauthorized", "Unauthorized"),
    ];
    spies.push(
      spyOn(telegramSupervisor, "connect").mockImplementation(async () => {
        throw refusals.shift();
      }),
    );
    const got = [];
    for (let i = 0; i < 2; i += 1) {
      const res = await call(
        o.srv,
        "POST",
        "/api/telegram",
        { session: o.mia },
        {
          token: TOKEN,
        },
      );
      got.push(outcome(res));
      expect(JSON.stringify(res.body).includes(TOKEN.split(":")[1])).toBe(
        false,
      );
    }
    expect(got).toEqual([
      { status: 409, code: "telegram_bot_taken" },
      { status: 400, code: "telegram_token_refused" },
    ]);
  });

  it("a new route is Read only unless it names a reply mode; a bad mode is 400; a change sets it", async () => {
    const o = await office();
    const helper = await o.spawn("Helper", "mia");
    connected(o.srv, o.ids.mia);
    const create = (chat: string, extra: Record<string, unknown> = {}) =>
      call(
        o.srv,
        "POST",
        "/api/telegram/routes",
        { session: o.mia },
        {
          chat,
          name: `Chat ${chat}`,
          agentId: helper.id,
          ...extra,
        },
      );
    const plain = await create(GROUP);
    expect(plain.status).toBe(200);
    expect((plain.body as TelegramRoute).replyMode).toBe("read");
    const asks = await create(DM, { replyMode: "ask" });
    expect(asks.status).toBe(200);
    expect((asks.body as TelegramRoute).replyMode).toBe("ask");
    expect(outcome(await create("-1009999", { replyMode: "loud" }))).toEqual({
      status: 400,
      code: "invalid_request",
    });

    const id = (plain.body as TelegramRoute).id;
    const patch = (body: unknown) =>
      call(
        o.srv,
        "PATCH",
        `/api/telegram/routes/${id}`,
        { session: o.mia },
        body,
      );
    expect((await patch({ replyMode: "bot" })).status).toBe(200);
    expect((await patch({ replyMode: "loud" })).status).toBe(400);
    expect(
      readRoutes(o.srv.stateRoot, o.ids.mia).map((r) => [r.chat, r.replyMode]),
    ).toEqual([
      [GROUP, "bot"],
      [DM, "ask"],
    ]);
  });

  it("lists the chats the bot has seen from the member's store, and not another member's", async () => {
    const o = await office();
    connected(o.srv, o.ids.mia);
    connected(o.srv, o.ids.ned);
    rememberChatSeen(o.srv.stateRoot, o.ids.mia, {
      chat: GROUP,
      type: "supergroup",
      title: "Family",
      lastAt: 5,
    });
    const mia = await call(o.srv, "GET", "/api/telegram/chats", {
      session: o.mia,
    });
    expect(mia).toEqual({
      status: 200,
      body: [{ chat: GROUP, type: "supergroup", title: "Family", lastAt: 5 }],
    });
    const ned = await call(o.srv, "GET", "/api/telegram/chats", {
      session: o.ned,
    });
    expect(ned).toEqual({ status: 200, body: [] });
  });
});

describe("a telegram-bot request", () => {
  const BOT_VIEW: TelegramBot = {
    id: "555000111",
    username: "office_bot",
    name: "Office",
    addedAt: 1,
    status: { state: "connecting" },
  };

  it("a privileged agent opens one for its manager and a standard agent is refused; the member's token connects the bot, and a bot another member holds leaves the ask open", async () => {
    const o = await office();
    const helper = await o.spawn("Helper", "mia");
    const plain = await o.spawn("Plain", "mia");
    const open = (agent: AgentInfo, privileged: boolean) =>
      call(
        o.srv,
        "POST",
        `/api/agents/${agent.id}/secret-requests`,
        { bearer: mintAgentToken(agent.id, o.ids.mia, privileged) },
        { kind: "telegram-bot", reason: "To answer on Telegram." },
      );
    expect(outcome(await open(plain, false))).toEqual({
      status: 403,
      code: "forbidden",
    });
    const made = await open(helper, true);
    expect(made.status).toBeLessThan(300);
    const requestId = (made.body as { requestId: string }).requestId;
    const asks = await call(o.srv, "GET", "/api/asks", { session: o.mia });
    expect(JSON.stringify(asks.body)).toContain('"kind":"telegram-bot"');

    const connects: unknown[][] = [];
    let taken = true;
    spies.push(
      spyOn(telegramSupervisor, "connect").mockImplementation(
        async (...args: unknown[]) => {
          connects.push(args);
          if (taken)
            throw Object.assign(new Error("taken"), { code: "bot_taken" });
          return BOT_VIEW;
        },
      ),
    );
    const save = () =>
      call(
        o.srv,
        "POST",
        `/api/agents/${helper.id}/secret-requests/${requestId}/save`,
        { session: o.mia },
        { value: TOKEN },
      );
    expect(outcome(await save())).toEqual({
      status: 409,
      code: "telegram_bot_taken",
    });
    const still = await call(o.srv, "GET", "/api/asks", { session: o.mia });
    expect(JSON.stringify(still.body)).toContain(requestId);

    taken = false;
    expect((await save()).status).toBeLessThan(300);
    expect(connects).toEqual([
      [o.ids.mia, TOKEN],
      [o.ids.mia, TOKEN],
    ]);
    const after = await call(o.srv, "GET", "/api/asks", { session: o.mia });
    expect(JSON.stringify(after.body).includes(requestId)).toBe(false);
    // The agent never sees the token.
    const log = JSON.stringify(o.srv.agentManager.getAgentLogs(helper.id));
    expect(log.includes(TOKEN.split(":")[1])).toBe(false);
  });
});

describe("an agent's reply on a Telegram route", () => {
  async function setup(replyMode: TelegramRoute["replyMode"]) {
    const o = await office();
    const helper = await o.spawn("Helper", "morgan");
    const other = await o.spawn("Other", "morgan");
    connected(o.srv, o.ids.morgan, [
      route("t_1", GROUP, helper.id, { replyMode, name: "Family" }),
    ]);
    const sends: unknown[][] = [];
    spies.push(
      spyOn(telegramSupervisor, "send").mockImplementation(
        async (...args: unknown[]) => {
          sends.push(args);
          // Telegram takes a moment: a second Send can arrive meanwhile.
          await Bun.sleep(30);
          return { messageId: 77, messageIds: [77], botId: "555" };
        },
      ),
    );
    const post = (agent: AgentInfo, body: unknown) =>
      call(
        o.srv,
        "POST",
        "/api/messaging/routes/t_1/messages",
        { bearer: getAgentTokenRaw(agent.id) },
        body,
      );
    const asks = async () =>
      (
        (await call(o.srv, "GET", "/api/asks", { session: o.morgan }))
          .body as AskEntry[]
      ).filter((e) => e.messaging);
    const reply = (askId: string, text: string) =>
      call(
        o.srv,
        "POST",
        `/api/asks/${askId}/reply`,
        { session: o.morgan },
        {
          text,
        },
      );
    return { ...o, helper, other, sends, post, asks, reply };
  }

  it("on an ask route, a reply is a draft in the member's Inbox; nothing goes to Telegram until Send, and a second Send while the first is on its way sends nothing more", async () => {
    const o = await setup("ask");
    expect((await o.post(o.other, { text: "hi" })).status).toBe(404);

    const drafted = await o.post(o.helper, { text: "see you at 5" });
    expect(drafted.status).toBe(202);
    const askId = (drafted.body as { askId: string }).askId;
    expect(o.sends).toEqual([]);
    expect((await o.asks()).map((e) => [e.id, e.messaging?.app])).toEqual([
      [askId, "telegram"],
    ]);

    // Two Sends at once (a double click, two devices): Telegram has no
    // nonce, and the asks handler takes one answer at a time, so the
    // second is 409 ask_busy and the server sends once.
    const answers = await Promise.all([
      o.reply(askId, "Send"),
      o.reply(askId, "Send"),
    ]);
    expect(
      answers
        .map((r) => (r.status < 300 ? "ok" : `${r.status} ${codeOf(r)}`))
        .sort(),
    ).toEqual(["409 ask_busy", "ok"]);
    expect(o.sends.length).toBe(1);
    expect(JSON.stringify(o.sends[0])).toContain("see you at 5");
    expect(await o.asks()).toEqual([]);
  });

  it("on an ask route, Don't send sends nothing and closes the draft", async () => {
    const o = await setup("ask");
    const drafted = await o.post(o.helper, { text: "not this" });
    const askId = (drafted.body as { askId: string }).askId;
    expect((await o.reply(askId, "Don't send")).status).toBeLessThan(300);
    expect(o.sends).toEqual([]);
    expect(await o.asks()).toEqual([]);
  });

  it("on a read-only route, a reply is refused and nothing is sent or drafted", async () => {
    const o = await setup("read");
    expect(outcome(await o.post(o.helper, { text: "hi" }))).toEqual({
      status: 409,
      code: "messaging_read_only",
    });
    expect(o.sends).toEqual([]);
    expect(await o.asks()).toEqual([]);
  });

  it("on a bot route, a reply goes out at once with the message it answers; a replyTo that is not a message id is 400", async () => {
    const o = await setup("bot");
    const sent = await o.post(o.helper, { text: "on it", replyTo: "41" });
    expect(sent).toEqual({
      status: 200,
      body: { status: "sent", messageId: "77" },
    });
    expect(o.sends.length).toBe(1);
    const args = JSON.stringify(o.sends[0]);
    expect([args.includes("on it"), /\b41\b/.test(args)]).toEqual([true, true]);
    expect(
      outcome(await o.post(o.helper, { text: "x", replyTo: "forty-one" })),
    ).toEqual({ status: 400, code: "invalid_reply_to" });
    expect(o.sends.length).toBe(1);
    expect(await o.asks()).toEqual([]);
  });
});

// The office's delivery (task efd4f9dd): each update reads the member's
// stored routes and checks the chat's route again (sender.route), so a route
// whose agent stopped fitting is marked dead and drops the message before
// any file is saved; a dead mark stays when the agent fits again; a failure
// of the policy core drops the message and marks nothing. The office's own
// loop runs on a fake Telegram API.
describe("a message on a Telegram route", () => {
  const LIVE = "-1001111";
  const OTHER = "-1002222";
  const STICKY = "-1003333";

  let nextId = 100;
  const update = (chat: string, fileId: string): TelegramUpdate => {
    const id = nextId++;
    return {
      update_id: id,
      message: {
        message_id: id,
        date: 1,
        chat: { id: Number(chat), type: "supergroup", title: "Chat" },
        from: { id: 7, is_bot: false, first_name: "Dmitri" },
        caption: "a file",
        document: { file_id: fileId, file_name: `${fileId}.txt` },
      },
    };
  };
  const keyOf = (u: TelegramUpdate) =>
    `m:${u.message!.chat.id}:${u.message!.message_id}:0`;

  async function setup(
    routes: (helper: string, nedBot: string) => TelegramRoute[],
  ) {
    const o = await office();
    const helper = await o.spawn("Helper", "mia");
    const nedBot = await o.spawn("NedBot", "ned");
    connected(o.srv, o.ids.mia, routes(helper.id, nedBot.id));
    const delivered: string[] = [];
    spies.push(
      spyOn(o.srv.agentManager, "enqueueMessage").mockImplementation(
        (_agentId, msg) => {
          const sender = msg.sender as { routeId?: string } | undefined;
          delivered.push(sender?.routeId ?? "?");
          return { ok: true } as never;
        },
      ),
    );
    const api = (telegramApi = fakeTelegramApi());
    // The office's loop starts at the first batch; a poll after the batch
    // means it is handled.
    const handled = async (updates: TelegramUpdate[]) => {
      const first = api.polls() === 0;
      api.queue(updates);
      if (first) telegramSupervisor.boot();
      const deadline = Date.now() + 3000;
      while (!api.handled() && Date.now() < deadline) await Bun.sleep(10);
      expect(api.handled()).toBe(true);
    };
    const marks = () =>
      readRoutes(o.srv.stateRoot, o.ids.mia).map((r) => [r.id, r.dead ?? null]);
    const seen = (u: TelegramUpdate) =>
      openSeenRing(o.srv.stateRoot, o.ids.mia).has(keyOf(u));
    return { ...o, helper, nedBot, delivered, api, handled, marks, seen };
  }

  // MUTANT: the office's routes dep without the check (the other member's
  // agent delivers and its file is saved: dies on `delivered`). The dead
  // mark is read twice, in the supervisor's routeOf and in inbound.one();
  // without both reads the sticky route delivers (dies on `delivered`).
  it("a route whose agent stopped fitting is marked dead and saves no file; a dead mark drops the message after the agent fits again; the live route delivers; each update is seen", async () => {
    const o = await setup((helper, nedBot) => [
      route("t_other", OTHER, nedBot),
      route("t_sticky", STICKY, helper, { dead: "agent_out_of_rooms" }),
      route("t_live", LIVE, helper),
    ]);
    const updates = [
      update(OTHER, "f_other"),
      update(STICKY, "f_sticky"),
      update(LIVE, "f_live"),
    ];
    await o.handled(updates);
    expect(o.delivered).toEqual(["t_live"]);
    expect(o.api.files).toEqual(["f_live"]);
    expect(o.marks()).toEqual([
      ["t_other", "agent_not_yours"],
      ["t_sticky", "agent_out_of_rooms"],
      ["t_live", null],
    ]);
    expect(updates.map(o.seen)).toEqual([true, true, true]);
  });

  // MUTANT: a failure read as a live route (delivers, saves the file) or
  // marked as a dead kind (dies on marks).
  it("a failure of the policy core drops the message, saves no file and marks nothing; with the rules back the route delivers", async () => {
    const o = await setup((helper) => [route("t_live", LIVE, helper)]);
    plantFactsInvalid("sender-facts-invalid");
    const dropped = update(LIVE, "f_dropped");
    await o.handled([dropped]);
    expect([o.delivered, o.api.files, o.marks(), o.seen(dropped)]).toEqual([
      [],
      [],
      [["t_live", null]],
      true,
    ]);
    expect(takePolicyEvents().map((e) => e.action)).toContain("sender.route");
    restorePlantedPolicies();
    await o.handled([update(LIVE, "f_after")]);
    expect([o.delivered, o.api.files]).toEqual([["t_live"], ["f_after"]]);
  });
});

describe("a telegram-route ask", () => {
  async function setup() {
    const o = await office();
    const asker = await o.spawn("Asker", "morgan");
    const helper = await o.spawn("Helper", "morgan");
    const ask = (step: Record<string, unknown>) =>
      call(
        o.srv,
        "POST",
        `/api/agents/${asker.id}/asks`,
        { bearer: getAgentTokenRaw(asker.id) },
        { text: "Please route this chat.", step },
      );
    const apply = (askId: string, body?: unknown) =>
      call(
        o.srv,
        "POST",
        `/api/asks/${askId}/action`,
        { session: o.morgan },
        body,
      );
    const status = async (askId: string) => {
      const res = await call(
        o.srv,
        "GET",
        `/api/agents/${asker.id}/asks/${askId}`,
        { bearer: getAgentTokenRaw(asker.id) },
      );
      return (
        (res.body as { closed?: { outcome: string } }).closed?.outcome ?? "open"
      );
    };
    const closesDone = async (askId: string) => {
      const deadline = Date.now() + 3000;
      while ((await status(askId)) !== "done") {
        if (Date.now() > deadline) throw new Error("the ask stays open");
        await Bun.sleep(10);
      }
    };
    const seen = () => {
      for (const [chat, title, type] of [
        [GROUP, "Family chat", "supergroup"],
        [DM, "Dmitri", "private"],
      ])
        rememberChatSeen(o.srv.stateRoot, o.ids.morgan, {
          chat,
          type,
          title,
          lastAt: 1,
        });
    };
    return { ...o, asker, helper, ask, apply, status, closesDone, seen };
  }
  const step = (agentId: string, chatName: string, extra = {}) => ({
    kind: "telegram-route",
    chatName,
    agentId,
    ...extra,
  });

  it("is refused while the member has no bot, and when a route with those settings exists", async () => {
    const o = await setup();
    expect(outcome(await o.ask(step(o.helper.id, "family")))).toEqual({
      status: 409,
      code: "telegram_not_connected",
    });
    connected(o.srv, o.ids.morgan, [
      route("t_1", GROUP, o.helper.id, { name: "Family chat" }),
    ]);
    o.seen();
    expect(outcome(await o.ask(step(o.helper.id, "FAMILY")))).toEqual({
      status: 409,
      code: "step_done",
    });
  });

  it("routes the chat the member picks with the step's settings, named by the chat's title, and closes as done; a chat that does not match or was not seen is 409 and writes nothing", async () => {
    const o = await setup();
    connected(o.srv, o.ids.morgan);
    o.seen();
    const opened = await o.ask(
      step(o.helper.id, "family", { replyMode: "bot", prefix: "[bot]" }),
    );
    expect(opened.status).toBe(201);
    const askId = (opened.body as AskEntry).id;

    for (const [why, chat] of [
      ["seen, but not a match", DM],
      ["not seen", "-1009999999"],
    ] as const)
      expect({ why, ...outcome(await o.apply(askId, { chat })) }).toEqual({
        why,
        status: 409,
        code: "chat_not_matching",
      });
    expect(readRoutes(o.srv.stateRoot, o.ids.morgan)).toEqual([]);

    expect((await o.apply(askId, { chat: GROUP })).status).toBeLessThan(300);
    const routes = readRoutes(o.srv.stateRoot, o.ids.morgan);
    expect(
      routes.map((r) => [r.chat, r.name, r.agentId, r.replyMode, r.prefix]),
    ).toEqual([[GROUP, "Family chat", o.helper.id, "bot", "[bot]"]]);
    await o.closesDone(askId);
  });

  // Task eea114cc.
  it("the reply mode it names is set; with none, a route keeps its own and a new one is Read only; an ask from before Read only, with no mark, means the member's Send; the mark is the server's alone", async () => {
    const o = await setup();
    const before = await o.spawn("Before", "morgan");
    o.seen();
    for (const [name, { old, ...named }, from, want] of [
      ["none, a new route", {}, null, "read"],
      ["none, on a bot route", {}, "bot", "bot"],
      ["none, on a Read only route", {}, "read", "read"],
      ["ask, a new route", { replyMode: "ask" }, null, "ask"],
      ["ask, on a Read only route", { replyMode: "ask" }, "read", "ask"],
      ["before Read only, a new route", { old: true }, null, "ask"],
      ["before Read only, on a bot route", { old: true }, "bot", "ask"],
    ] as [
      string,
      Record<string, unknown>,
      TelegramRoute["replyMode"] | null,
      string,
    ][]) {
      connected(
        o.srv,
        o.ids.morgan,
        from ? [route("t_1", GROUP, before.id, { replyMode: from })] : [],
      );
      const opened = await o.ask(step(o.helper.id, "family", named));
      expect([name, opened.status]).toEqual([name, 201]);
      const askId = (opened.body as AskEntry).id;
      if (old) {
        // As the release before stored it. The store shares the step.
        const stored = askStore!.get(askId)!.step as { keepRight?: true };
        expect(stored.keepRight).toBe(true);
        delete stored.keepRight;
      }
      const ran = await o.apply(askId, { chat: GROUP });
      expect([name, ran.status < 300]).toEqual([name, true]);
      expect([
        name,
        readRoutes(o.srv.stateRoot, o.ids.morgan).map((r) => [
          r.agentId,
          r.replyMode,
        ]),
      ]).toEqual([name, [[o.helper.id, want]]]);
      await o.closesDone(askId);
    }
    expect(
      outcome(await o.ask(step(o.helper.id, "family", { keepRight: true }))),
    ).toEqual({ status: 400, code: "invalid_request" });
  });

  // An agent below Standard has only /mcp, and zod strips a key that its
  // schema lacks (task eea114cc).
  it("opens from /mcp with every field of the step", async () => {
    const o = await setup();
    connected(o.srv, o.ids.morgan);
    o.seen();
    const lowered = await call(
      o.srv,
      "PUT",
      `/api/agents/${o.asker.id}/access`,
      { session: o.morgan },
      { access: "office" },
    );
    expect(lowered.status).toBe(200);
    const client = new Client({ name: "tg-route-ask-test", version: "0.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${o.srv.baseUrl}/mcp`), {
        requestInit: {
          headers: { Authorization: `Bearer ${getAgentTokenRaw(o.asker.id)}` },
        },
      }),
    );
    try {
      const sent = step(o.helper.id, "family", {
        replyMode: "bot",
        prefix: "[bot]",
      });
      const result = (await client.callTool({
        name: "open_ask",
        arguments: { prompt: "Please route this chat.", step: sent },
      })) as { isError?: boolean; content?: Array<{ text?: string }> };
      expect(result.isError ?? false).toBe(false);
      const entry = JSON.parse(result.content?.[0]?.text ?? "{}") as AskEntry;
      expect(entry.step as unknown).toEqual(sent);
    } finally {
      await client.close();
    }
  });

  it("closes when the member adds the route on the Integrations page", async () => {
    const o = await setup();
    connected(o.srv, o.ids.morgan);
    o.seen();
    const opened = await o.ask(step(o.helper.id, "family"));
    const askId = (opened.body as AskEntry).id;
    const added = await call(
      o.srv,
      "POST",
      "/api/telegram/routes",
      {
        session: o.morgan,
      },
      { chat: GROUP, name: "Family", agentId: o.helper.id },
    );
    expect(added.status).toBe(200);
    await o.closesDone(askId);
  });

  // The agent check of the step (task efd4f9dd): the member's own agent in
  // a room they cannot access, and a failure of the policy core. MUTANT: the
  // switch's default answers null (both cases open the ask: dies on the
  // statuses).
  it("is refused for the member's own agent in a room they cannot access, and answers 500 with the code on a failure of the policy core", async () => {
    const o = await setup();
    const roomB = o.srv.agentManager.createRoom("Beta");
    const far = await o.spawn("Far", "mia");
    const moved = await call(
      o.srv,
      "POST",
      `/api/agents/${far.id}/move`,
      { session: o.morgan },
      { targetRoomId: roomB },
    );
    expect(moved.status).toBe(200);
    connected(o.srv, o.ids.mia);
    connected(o.srv, o.ids.morgan);
    const miaName = getUserById(o.ids.mia)!.name;
    expect(
      outcome(
        await call(
          o.srv,
          "POST",
          `/api/agents/${o.asker.id}/asks`,
          { bearer: getAgentTokenRaw(o.asker.id) },
          {
            text: "Please route this chat.",
            member: miaName,
            step: step(far.id, "family"),
          },
        ),
      ),
    ).toEqual({ status: 422, code: "agent_out_of_rooms" });
    plantFactsInvalid("sender-facts-invalid");
    expect(outcome(await o.ask(step(o.helper.id, "family")))).toEqual({
      status: 500,
      code: "policy_facts_invalid",
    });
    restorePlantedPolicies();
    takePolicyEvents();
    // The enabling condition: with the rules back, the ask opens.
    expect((await o.ask(step(o.helper.id, "family"))).status).toBe(201);
  });

  // The read-only head points the agent at this step (block.test.ts).
  it("a messaging-route step changes a Telegram route's reply mode", async () => {
    const o = await setup();
    connected(o.srv, o.ids.morgan, [
      route("t_1", GROUP, o.helper.id, { replyMode: "read" }),
    ]);
    const opened = await o.ask({
      kind: "messaging-route",
      routeId: "t_1",
      set: { replyMode: "ask" },
    });
    expect(opened.status).toBe(201);
    const askId = (opened.body as AskEntry).id;
    expect((await o.apply(askId)).status).toBeLessThan(300);
    expect(
      readRoutes(o.srv.stateRoot, o.ids.morgan).map((r) => r.replyMode),
    ).toEqual(["ask"]);
    await o.closesDone(askId);
  });
});
