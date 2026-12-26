// Test support: an agent's posts, edits and deletes on a Discord or a
// Telegram route (task bf6e1771), one rig for both apps. Real routes, a real
// list of posted messages, a real sent ring and a real ask store on a temp
// STATE_ROOT, and the app's real API client (and Telegram's real supervisor,
// with no poll loop) over a fake fetch. The test reads what reached the app
// in `calls` and picks the answers with `answers`.

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { basename, join } from "path";
import type { AgentAccess } from "../../shared/agent-access.ts";
import type { DiscordGuildSeen } from "../../shared/discord.ts";
import type { AskEntry } from "../../shared/types.ts";
import { createAskStore } from "../asks.ts";
import type { DiscordBotView } from "../discord/inbound.ts";
import { createDiscordReplies } from "../discord/replies.ts";
import { createDiscordRest } from "../discord/rest.ts";
import { createDiscordRoutes } from "../discord/routes.ts";
import { discordMemberDir, openDiscordSentRing } from "../discord/store.ts";
import { createPostedStore, type PostedStore } from "../messaging/posted.ts";
import type {
  MessagingAnswerInput,
  MessagingAppChanges,
  MessagingAppReplies,
  MessagingChange,
} from "../messaging/replies.ts";
import { createSentIds } from "../messaging/sent-ids.ts";
import { createTelegramApi } from "../telegram/api.ts";
import { createTelegramReplies } from "../telegram/replies.ts";
import { createTelegramRoutes } from "../telegram/routes.ts";
import {
  SENT_FILE,
  openSeenRing,
  telegramMemberDir,
  writeBot,
} from "../telegram/store.ts";
import { createTelegramSupervisor } from "../telegram/supervisor.ts";

export type ChangeApp = "discord" | "telegram";

export const U = "u-alice";
export const BOT = "1100000000000000001";
export const GUILD = "1200000000000000001";
export const GENERAL = "1300000000000000002";
export const SIDE = "1300000000000000003";
export const THREAD = "1300000000000000009";
export const CHAT = "-1001234567890";
export const CHAT2 = "-1009876543210";

// One request that reached the app. `ids`: the messages it names; `text`:
// the content, the text or the caption.
export interface AppCall {
  op: "post" | "edit" | "delete" | "lookup";
  place: string;
  ids: string[];
  text?: string;
  method: string;
  body: Record<string, unknown>;
}

// How the app answers the next post, edit or delete.
export type AppAnswer =
  | "ok"
  // It refuses the change: rights or age.
  | "refused"
  // The message is not there.
  | "gone"
  // No answer; a 5xx.
  | "unknown"
  | "server"
  | "rate_limited"
  | "unauthorized"
  // A 404 that does not say what is missing.
  | "bare_404";

interface RigRoute {
  id: string;
}
interface RouteOver {
  name?: string;
  agentId?: string;
  replyMode?: "ask" | "bot" | "read";
  prefix?: string;
  // The second place of the rig: another channel or chat.
  second?: boolean;
  // Discord: a route on the whole server.
  scope?: "server";
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const GUILDS: DiscordGuildSeen[] = [
  {
    id: GUILD,
    name: "Isomux",
    channels: [
      { id: GENERAL, name: "general", kind: "text", parentId: null },
      { id: SIDE, name: "side", kind: "text", parentId: null },
    ],
  },
];

export function changeRig(app: ChangeApp) {
  const root = mkdtempSync(join(tmpdir(), "t-bf6e1771-change-"));
  const cwd = join(root, "work");
  mkdirSync(cwd);
  mkdirSync(join(root, "files"));
  const agents = new Map<
    string,
    { userId: string; access: AgentAccess; name: string }
  >([
    ["agent-a", { userId: U, access: "standard", name: "Helper" }],
    ["agent-b", { userId: U, access: "standard", name: "Other" }],
  ]);
  const asks = createAskStore({
    persistence: {
      load: () => ({ kind: "missing" }),
      save: () => {},
      quarantine: () => true,
    },
  });
  const h = {
    connected: true,
    // Whether the member reaches the agents' room: without it a route is dead.
    reaches: true,
    clock: 1_800_000_000_000,
    calls: [] as AppCall[],
    answers: [] as AppAnswer[],
    // Runs when a request reached the app, before its answer.
    during: null as null | ((call: AppCall) => void | Promise<void>),
    tokenRefused: 0,
  };
  // The threads the bot's view knows, and the ones Discord knows.
  const threads = new Map<string, string>();
  const archived = new Map<string, string>();
  let messageId = 1000;
  let copies = 0;

  const memberDir = (userId: string) =>
    app === "discord"
      ? discordMemberDir(root, userId)
      : telegramMemberDir(root, userId);

  // Files: a path of `cwd`, copied into the files dir.
  const files = {
    probeFile: async (_agentId: string, path: string) => ({
      ok: true as const,
      path: join(cwd, path),
      size: readFileSync(join(cwd, path)).length,
    }),
    copyFile: async (_agentId: string, path: string) => {
      const data = readFileSync(path);
      const filename = `copy-${++copies}-${basename(path)}`;
      writeFileSync(join(root, "files", filename), data);
      return {
        ok: true as const,
        attachment: {
          filename,
          originalName: basename(path),
          mediaType: "text/plain",
          size: data.length,
        },
      };
    },
    filePath: (_agentId: string, filename: string) =>
      join(root, "files", filename),
  };

  async function answered(
    call: AppCall,
    ok: () => Response,
    fails: Record<Exclude<AppAnswer, "ok" | "unknown">, () => Response>,
  ): Promise<Response> {
    h.calls.push(call);
    // The answer belongs to this request, also while `during` waits.
    const answer = h.answers.shift() ?? "ok";
    await h.during?.(call);
    if (answer === "unknown") throw new Error("socket hang up");
    return answer === "ok" ? ok() : fails[answer]();
  }

  // ---- Discord
  const discordFetch = (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    const path = new URL(String(input)).pathname;
    const method = init?.method ?? "GET";
    const m = /^\/api\/channels\/([^/]+)(?:\/messages(?:\/([^/]+))?)?$/.exec(
      path,
    );
    if (!m) throw new Error(`no such Discord path: ${method} ${path}`);
    const [, place, id] = m;
    const body =
      typeof init?.body === "string"
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : init?.body
          ? (JSON.parse(
              String(
                (
                  await new Response(init.body, {
                    headers: init.headers,
                  }).formData()
                ).get("payload_json"),
              ),
            ) as Record<string, unknown>)
          : {};
    if (method === "GET") {
      const call: AppCall = { op: "lookup", place, ids: [], method, body };
      h.calls.push(call);
      await h.during?.(call);
      const parent = archived.get(place);
      return parent
        ? json(200, { id: place, type: 11, guild_id: GUILD, parent_id: parent })
        : json(404, { code: 10003, message: "Unknown Channel" });
    }
    const op =
      method === "POST" ? "post" : method === "PATCH" ? "edit" : "delete";
    const made = op === "post" ? String(++messageId) : id;
    return answered(
      {
        op,
        place,
        ids: [made],
        ...(typeof body.content === "string" ? { text: body.content } : {}),
        method,
        body,
      },
      () =>
        op === "delete"
          ? new Response(null, { status: 204 })
          : json(200, { id: made }),
      {
        refused: () =>
          json(403, { code: 50013, message: "Missing Permissions" }),
        gone: () => json(404, { code: 10008, message: "Unknown Message" }),
        server: () => json(502, { message: "Bad Gateway" }),
        rate_limited: () => json(429, { retry_after: 3600 }),
        unauthorized: () => json(401, { message: "401: Unauthorized" }),
        bare_404: () => json(404, {}),
      },
    );
  }) as typeof fetch;

  // ---- Telegram
  const telegramFetch = (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    const method = new URL(String(input)).pathname.split("/").at(-1)!;
    const body: Record<string, unknown> =
      typeof init?.body === "string"
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : Object.fromEntries(
            (
              await new Response(init?.body, {
                headers: init?.headers,
              }).formData()
            ).entries(),
          );
    const op = method.startsWith("send")
      ? "post"
      : method.startsWith("edit")
        ? "edit"
        : "delete";
    const count =
      method === "sendMediaGroup"
        ? (JSON.parse(String(body.media)) as unknown[]).length
        : 1;
    const ids =
      op === "post"
        ? Array.from({ length: count }, () => String(++messageId))
        : (Array.isArray(body.message_ids)
            ? body.message_ids
            : [body.message_id]
          ).map(String);
    const text = body.text ?? body.caption;
    const refusal = (status: number, description: string) => () =>
      json(status, { ok: false, error_code: status, description });
    return answered(
      {
        op,
        place: String(body.chat_id),
        ids,
        ...(typeof text === "string" ? { text } : {}),
        method,
        body,
      },
      () =>
        json(200, {
          ok: true,
          result:
            op === "delete"
              ? true
              : method === "sendMediaGroup"
                ? ids.map((id) => ({ message_id: Number(id) }))
                : { message_id: Number(ids[0]) },
        }),
      {
        refused: refusal(
          400,
          op === "edit"
            ? "Bad Request: message can't be edited"
            : "Bad Request: message can't be deleted",
        ),
        gone: refusal(
          400,
          op === "edit"
            ? "Bad Request: message to edit not found"
            : "Bad Request: message to delete not found",
        ),
        server: refusal(502, "Bad Gateway"),
        rate_limited: refusal(429, "Too Many Requests: retry after 3600"),
        unauthorized: refusal(401, "Unauthorized"),
        bare_404: refusal(404, "Not Found"),
      },
    );
  }) as typeof fetch;

  const agentOf = (id: string) => {
    const a = agents.get(id);
    return a ? { userId: a.userId, name: a.name, access: a.access } : null;
  };

  // What the tests drive, the same for both apps.
  interface AppSide {
    replies: MessagingAppReplies & MessagingAppChanges;
    add(over?: RouteOver): RigRoute;
    update(
      routeId: string,
      set: { agentId?: string; replyMode?: "ask" | "bot" | "read" },
    ): void;
    setPrefix(routeId: string, prefix: string): void;
    remove(routeId: string): void;
    // The route's own place: the channel or the chat.
    place: string;
    // The text with a prefix as it goes out.
    prefixed(prefix: string, text: string): string;
    store: PostedStore;
    // The list as a server that starts now reads it.
    restarted(): PostedStore;
  }

  const must = <T extends { ok: boolean }>(r: T) => {
    if (!r.ok) throw new Error(`route refused: ${JSON.stringify(r)}`);
    return r as Extract<T, { ok: true }>;
  };

  function discord(): AppSide {
    let n = 0;
    const routes = createDiscordRoutes({
      stateRoot: root,
      now: () => h.clock,
      newId: () => `d_${(++n).toString(16).padStart(8, "0")}`,
      agent: (id) => agents.get(id) ?? null,
      botIds: () => [BOT],
      guilds: () => GUILDS,
      guildAwaited: () => false,
      isOfficeOwner: () => false,
      memberReachesAgentRoom: () => h.reaches,
      membersWithBots: () => [U],
      onChange: () => {},
    });
    side.removeDiscordBot = () => routes.removeBot(U, BOT);
    const makeStore = () =>
      createPostedStore({
        app: "discord",
        dir: memberDir,
        hasRoute: (userId, routeId) => routes.get(userId, routeId) !== null,
      });
    const store = makeStore();
    const view: DiscordBotView = {
      userId: U,
      botUserId: BOT,
      botName: "Office Bot",
      token: "fake-token",
      awaiting: () => false,
      roleIds: () => [],
      place(guildId, channelId) {
        const id = threads.get(channelId) ?? channelId;
        const c = GUILDS[0].channels.find((x) => x.id === id);
        if (guildId !== GUILD || !c) return null;
        return {
          botId: BOT,
          guildId,
          channelId: c.id,
          categoryId: c.parentId,
          channelName: c.name,
        };
      },
      kindOf: (_guildId, channelId) =>
        GUILDS[0].channels.find((c) => c.id === channelId)?.kind ?? null,
      textChannels: () => [],
      threads: () => [],
      addThread: (_guildId, id, parentId) => void threads.set(id, parentId),
    };
    const rest = createDiscordRest({
      baseUrl: "http://discord.test/api",
      fetch: discordFetch,
      sleep: async () => {},
      redact: (t) => t,
    });
    let nonce = 0;
    const replies = createDiscordReplies({
      routes,
      agent: agentOf,
      bot: (userId, botId) =>
        userId === U && botId === BOT && h.connected ? view : null,
      rest,
      asks,
      sent: createSentIds("discord", (userId) =>
        openDiscordSentRing(root, userId),
      ),
      posted: store,
      tokenRefused: () => void h.tokenRefused++,
      ...files,
      now: () => h.clock,
      newNonce: () => `nonce-${++nonce}`,
    });
    return {
      replies,
      store,
      restarted: makeStore,
      place: GENERAL,
      prefixed: (prefix, text) => `${prefix} ${text}`,
      add: ({ second, scope, ...over } = {}) =>
        must(
          routes.create(U, {
            botId: BOT,
            guildId: GUILD,
            scope: scope ?? "channel",
            targetId: scope ? GUILD : second ? SIDE : GENERAL,
            name: "general",
            agentId: "agent-a",
            replyMode: "bot",
            ...over,
          }),
        ).route,
      update: (routeId, set) => void must(routes.update(U, routeId, set)),
      setPrefix: (routeId, prefix) =>
        void must(routes.update(U, routeId, { prefix })),
      remove: (routeId) => void routes.remove(U, routeId),
    };
  }

  const tgBot = (id: string) => ({
    id,
    username: "office_bot",
    name: "Office",
    token: `${id}:AAHtest-token-value-that-is-long-enough`,
    addedAt: 1,
  });

  function telegram(): AppSide {
    let n = 0;
    const routes = createTelegramRoutes({
      stateRoot: root,
      now: () => h.clock,
      newId: () => `t_${(++n).toString(16).padStart(8, "0")}`,
      agent: (id) => agents.get(id) ?? null,
      isOfficeOwner: () => false,
      memberReachesAgentRoom: () => h.reaches,
      membersWithBots: () => [U],
      onChange: () => {},
    });
    writeBot(root, U, tgBot("555"));
    const makeStore = () =>
      createPostedStore({
        app: "telegram",
        dir: memberDir,
        hasRoute: (userId, routeId) => routes.get(userId, routeId) !== null,
      });
    const store = makeStore();
    const supervisor = createTelegramSupervisor({
      paused: () => false,
      stateRoot: root,
      clock: {
        now: () => h.clock,
        setTimeout: () => {
          throw new Error("no poll loop in this rig");
        },
        clearTimeout: () => {},
      },
      api: (token) => createTelegramApi(token, { fetch: telegramFetch }),
      deliver: () => true,
      routes: (userId) => routes.rows(userId),
      check: (userId, route) => routes.check(userId, route),
      saveFile: () => null,
      moveChat: () => {},
      now: () => h.clock,
    });
    side.moveChat = (from, to) => {
      if (!routes.moveChat(U, from, to)) throw new Error("chat not moved");
    };
    const replies = createTelegramReplies({
      routes,
      agent: agentOf,
      botLive: () => h.connected,
      supervisor,
      asks,
      sent: createSentIds("telegram", (userId) =>
        openSeenRing(root, userId, SENT_FILE),
      ),
      posted: store,
      ...files,
      now: () => h.clock,
    });
    return {
      replies,
      store,
      restarted: makeStore,
      place: CHAT,
      prefixed: (prefix, text) => `${prefix}\n${text}`,
      add: ({ second, scope: _, ...over } = {}) =>
        must(
          routes.create(U, {
            chat: second ? CHAT2 : CHAT,
            name: "talk",
            agentId: "agent-a",
            replyMode: "bot",
            ...over,
          }),
        ).route,
      update: (routeId, set) => void must(routes.update(U, routeId, set)),
      setPrefix: (routeId, prefix) =>
        void must(routes.update(U, routeId, { prefix })),
      remove: (routeId) => void routes.remove(U, routeId),
    };
  }

  // What only one app has.
  const side = {
    moveChat: (_from: string, _to: string): void => {
      throw new Error("Telegram only");
    },
    // Another bot takes the member's place.
    changeTelegramBot: (id: string) => writeBot(root, U, tgBot(id)),
    openThread: () => void threads.set(THREAD, GENERAL),
    archiveThread: () => {
      threads.delete(THREAD);
      archived.set(THREAD, GENERAL);
    },
    // The member removes the Discord bot, and its routes with it.
    removeDiscordBot: (): void => {
      throw new Error("Discord only");
    },
    writeFile: (name: string, text = name) =>
      writeFileSync(join(cwd, name), text),
  };

  const a = app === "discord" ? discord() : telegram();

  // A post by an agent at once; answers its message id.
  async function post(
    routeId: string,
    text: string,
    more: { agentId?: string; files?: string[]; channelId?: string } = {},
  ): Promise<string> {
    const { agentId = "agent-a", ...body } = more;
    const r = await a.replies.reply(agentId, routeId, { text, ...body });
    if (!r.ok || !("sent" in r) || !r.messageId)
      throw new Error(`not posted: ${JSON.stringify(r)}`);
    return r.messageId;
  }

  const change = (routeId: string, c: MessagingChange, agentId = "agent-a") =>
    a.replies.change(agentId, routeId, c);
  const edit = (
    routeId: string,
    messageId: string,
    text: unknown,
    agentId?: string,
  ) => change(routeId, { kind: "edit", messageId, text }, agentId);
  const del = (routeId: string, messageId: string, agentId?: string) =>
    change(routeId, { kind: "delete", messageId }, agentId);

  // The ask a change opened; fails when it opened none.
  async function asked(
    pending: ReturnType<typeof change>,
  ): Promise<AskEntry & { messaging: NonNullable<AskEntry["messaging"]> }> {
    const r = await pending;
    if (!r.ok || !("askId" in r))
      throw new Error(`no ask: ${JSON.stringify(r)}`);
    const entry = asks.get(r.askId);
    if (!entry?.messaging) throw new Error("no such messaging ask");
    return { ...entry, messaging: entry.messaging };
  }

  // The member's answer to an ask. `before`: how many requests had reached
  // the app at each beforeSend.
  async function press(entry: AskEntry, input: string | MessagingAnswerInput) {
    const before: number[] = [];
    const result = await a.replies.answer(
      entry,
      typeof input === "string" ? { dismissed: false, text: input } : input,
      () => void before.push(h.calls.length),
    );
    return { result, before };
  }

  // The changes that reached the app: [op, place, ids, text?].
  const changes = () =>
    h.calls
      .filter((c) => c.op === "edit" || c.op === "delete")
      .map((c) =>
        c.op === "edit"
          ? [c.op, c.place, c.ids, c.text]
          : [c.op, c.place, c.ids],
      );

  return {
    ...a,
    ...side,
    h,
    root,
    agents,
    asks,
    memberDir,
    listFile: (routeId: string) =>
      join(memberDir(U), "posted", `${routeId}.json`),
    post,
    edit,
    del,
    asked,
    press,
    changes,
  };
}

export type ChangeRig = ReturnType<typeof changeRig>;

// The status and code of a refusal, or "ok".
export const outcome = (r: { ok: boolean; status?: unknown; code?: string }) =>
  r.ok ? "ok" : `${r.status} ${r.code}`;
