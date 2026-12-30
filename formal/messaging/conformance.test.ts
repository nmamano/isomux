// The conformance blocks of MessagingRoutes.tla, TelegramPoll.tla and
// DiscordServers.tla against the server.
//
// WHO_MAY is the model's table of which of the route member's own identities
// may change a route (turn the Send step off, set the prefix, move it to
// another agent, change the reply mode) and remove it, per app. The model's
// Send-step laws are about who can take the Send step away, so the table must
// EQUAL the server in both directions: an identity the table leaves out is an
// actor the model never lets act. The server's answer is authorizeRoute over
// the real route declarations (formal/guard-calls.ts). Another member's
// identities reach only their own routes: the handlers read the caller's own
// member (server/routes/handlers/whatsapp.ts and discord.ts memberIdOf,
// telegram.ts ctx.identity.userId).
//
// REPLIERS is the same for the reply route; the handler then narrows it to
// the route's own agent (pinned in server/whatsapp/replies.test.ts and
// server/discord/replies.test.ts, and for every app in REPLY_BY_MODE below).
//
// REPLY_BY_MODE, SEND_AFTER and SEND_ANSWERS are driven through the real
// reply() and answer() of each app (createWhatsAppReplies,
// createDiscordReplies, createTelegramReplies) over real routes, a real ask
// store and the real sent ring in a temp state root; only the bridge's send,
// Discord's post and the Bot API's sendMessage (under the real Telegram
// supervisor's send) are fakes that record what would go out. Each answer gets a beforeSend that
// records the early mark, so a send must come after its mark and a refusal
// must make none (the model's Marked). A change to an agent (a kill, another
// manager, Chat stop) runs checkAgent on the routes, as the office's
// onAgentFitChanged hook does (server/office-managers.ts).
//
// CATCH_UP is driven through the real Discord supervisor, routes, store and
// inbound path (server/test-support/discord-office.ts), one probe per event.
//
// SERVER_AT_SEND (DiscordServers.tla) is driven through the same real parts
// and the real replies: a draft made before a restart of the office, the
// gateway events of the row, then the member's Send.
//
// KEY_SCOPE (TelegramPoll.tla) is what the real updateKey makes of one chat
// and message id that two bots report, per chat type.
//
// Who may answer a draft (only the route's member, signed in) is a handler
// predicate (server/routes/handlers/asks-answer.ts draftAnswerer), pinned in
// server/routes/handlers/asks.test.ts "a WhatsApp reply draft". The block
// builders' handling of hostile outside text and sender names is pinned in
// server/whatsapp/block.test.ts and server/discord/block.test.ts.

import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AgentAccess } from "../../shared/agent-access.ts";
import type {
  DiscordChannelSeen,
  DiscordGuildSeen,
  DiscordReplyMode,
} from "../../shared/discord.ts";
import type { AskEntry } from "../../shared/types.ts";
import { createAskStore, type AskStore } from "../../server/asks.ts";
import {
  askHandlers,
  type AsksDeps,
} from "../../server/routes/handlers/asks.ts";
import { userCapabilities } from "../../server/policy/capabilities.ts";
import type {
  MessagingAnswerInput,
  MessagingAnswerResult,
} from "../../server/messaging/replies.ts";
import type { DiscordBotView } from "../../server/discord/inbound.ts";
import { createDiscordReplies } from "../../server/discord/replies.ts";
import { createDiscordRoutes } from "../../server/discord/routes.ts";
import {
  discordMemberDir,
  openDiscordSentRing,
} from "../../server/discord/store.ts";
import { createWhatsAppReplies } from "../../server/whatsapp/replies.ts";
import { createWhatsAppRoutes } from "../../server/whatsapp/routes.ts";
import { openIdRing, type IdRing } from "../../server/whatsapp/routes-store.ts";
import { openChatLog } from "../../server/whatsapp/chat-log.ts";
import type { TelegramReplyMode } from "../../shared/telegram.ts";
import type { TelegramApi } from "../../server/telegram/api.ts";
import { updateKey } from "../../server/telegram/inbound.ts";
import { createTelegramReplies } from "../../server/telegram/replies.ts";
import { createTelegramRoutes } from "../../server/telegram/routes.ts";
import { createTelegramSupervisor } from "../../server/telegram/supervisor.ts";
import {
  openSeenRing,
  SENT_FILE,
  telegramMemberDir,
  writeBot,
} from "../../server/telegram/store.ts";
import {
  GENERAL as CHANNEL,
  THREAD,
  AGENT as RIG_AGENT,
  discordRoute,
  discordWorld,
  settle,
  type DiscordOffice,
  type DiscordWorld,
} from "../../server/test-support/discord-office.ts";
import {
  executorAllows,
  worldDeps,
  type IdentSpec,
  type MemberSpec,
} from "../guard-calls.ts";
import { parseConformanceBlock, strings, stringSet } from "../tla-literal.ts";
import { createSentIds } from "../../server/messaging/sent-ids.ts";
import { createPostedStore } from "../../server/messaging/posted.ts";

const SPEC = readFileSync(join(import.meta.dir, "MessagingRoutes.tla"), "utf8");
const DEFS = parseConformanceBlock(SPEC);
const POLL_DEFS = parseConformanceBlock(
  readFileSync(join(import.meta.dir, "TelegramPoll.tla"), "utf8"),
);
const SERVER_DEFS = parseConformanceBlock(
  readFileSync(join(import.meta.dir, "DiscordServers.tla"), "utf8"),
);

function def(name: string, defs = DEFS) {
  const value = defs.get(name);
  if (!value) throw new Error(`${name} is not in the conformance block`);
  return value;
}

// A set of tuples of strings, each row joined by a space and sorted.
function rows(name: string, defs = DEFS): string[] {
  const table = def(name, defs);
  if (table.kind !== "set") throw new Error(`${name}: expected a set`);
  return table.items.map((row) => strings(row, name).join(" ")).sort();
}

const APPS = ["wa", "dc", "tg"] as const;
type App = (typeof APPS)[number];

// --- WHO_MAY and REPLIERS -----------------------------------------------------

// The route member: a member who is not an office owner, with room 1. Its
// agent 1 sits in room 1.
const MEMBER: MemberSpec = { id: 2, owner: false, rooms: [1], os: 0 };
const memberAgent = (stop: AgentAccess): IdentSpec => ({
  kind: "agent",
  m: MEMBER,
  id: 1,
  stop,
  room: 1,
});

const PRINCIPALS: Record<string, IdentSpec> = {
  memberSession: { kind: "user", m: MEMBER },
  memberToken: { kind: "token", m: MEMBER, lim: null },
  // A limited token with write on every area but the environment.
  memberTokenNoEnv: {
    kind: "token",
    m: MEMBER,
    lim: { areas: { agents: "write", tasks: "write", asks: "write" } },
  },
  memberPrivAgent: memberAgent("privileged"),
  memberOfficeAgent: memberAgent("office"),
  memberStdAgent: memberAgent("standard"),
  memberChatAgent: memberAgent("chat"),
  memberRun: { kind: "run", m: MEMBER, target: false },
  memberApp: {
    kind: "app",
    m: MEMBER,
    owner: null,
    ownerStop: null,
    target: null,
  },
  // An app made by the member's privileged agent: it has that agent's reach.
  memberAppPriv: {
    kind: "app",
    m: MEMBER,
    owner: 1,
    ownerStop: "privileged",
    target: 1,
  },
};

// The model's operation -> the route that decides it, per app.
const OPERATIONS: Record<App, Record<string, string>> = {
  wa: { update: "whatsappRoutes.update", remove: "whatsappRoutes.delete" },
  dc: { update: "discordRoutes.update", remove: "discordRoutes.delete" },
  tg: { update: "telegramRoutes.update", remove: "telegramRoutes.delete" },
};

const allows = (x: IdentSpec, opId: string) =>
  executorAllows(
    x,
    opId,
    { routeId: "r_00000001" },
    {},
    worldDeps(x, null, { killed: false, heard: false }),
  );

describe("MessagingRoutes.tla WHO_MAY", () => {
  const model = rows("WHO_MAY");

  it("names only the apps, principals and operations the test knows", () => {
    for (const row of model) {
      const [app, principal, op] = row.split(" ");
      expect({
        row,
        app: APPS.includes(app as App),
        principal: principal in PRINCIPALS,
        op: APPS.includes(app as App) && op in OPERATIONS[app as App],
      }).toEqual({ row, app: true, principal: true, op: true });
    }
  });

  it("equals the server's route guards, in both directions", () => {
    const server: string[] = [];
    for (const app of APPS)
      for (const [principal, x] of Object.entries(PRINCIPALS))
        for (const [op, opId] of Object.entries(OPERATIONS[app]))
          if (allows(x, opId)) server.push(`${app} ${principal} ${op}`);
    expect(model).toEqual(server.sort());
  });
});

describe("MessagingRoutes.tla REPLIERS", () => {
  it("equals the reply route's guard, in both directions", () => {
    const model = stringSet(def("REPLIERS"), "REPLIERS").sort();
    for (const p of model)
      expect({ p, known: p in PRINCIPALS }).toEqual({ p, known: true });
    const server = Object.entries(PRINCIPALS)
      .filter(([, x]) => allows(x, "messaging.reply"))
      .map(([p]) => p)
      .sort();
    expect(model).toEqual(server);
  });
});

// --- The two apps, real code with recording fakes ----------------------------

const U = "u-member";
const V = "u-other";
// The route's agent, another agent of the member, an agent of another member.
const A1 = "a1";
const A2 = "a2";
const T0 = 1_800_000_000_000;

interface FakeAgent {
  userId: string | null;
  access: AgentAccess;
  name: string;
}

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function office() {
  const root = mkdtempSync(join(tmpdir(), "t-e7548a11-conformance-"));
  roots.push(root);
  const agents = new Map<string, FakeAgent>([
    [A1, { userId: U, access: "office", name: "Helper" }],
    [A2, { userId: U, access: "office", name: "Other" }],
  ]);
  const asks = createAskStore({
    persistence: {
      load: () => ({ kind: "missing" }),
      save: () => {},
      quarantine: () => true,
    },
  });
  return { root, agents, asks, disk: { full: false, failed: 0 } };
}

// A sent ring whose writes fail while the disk is full.
const onDisk =
  (disk: Rig["disk"], open: (userId: string) => IdRing) =>
  (userId: string): IdRing => {
    const ring = open(userId);
    return {
      has: ring.has,
      add(id) {
        if (!disk.full) return ring.add(id);
        disk.failed++;
        throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
      },
    };
  };

// The office's list of posted messages; its writes fail on a full disk too.
// They do not count in disk.failed, which is about the sent ring.
const postedOnDisk = (
  app: string,
  disk: Rig["disk"],
  dir: (userId: string) => string,
  hasRoute: (userId: string, routeId: string) => boolean,
) =>
  createPostedStore({
    app,
    dir: (userId) => {
      if (disk.full)
        throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
      return dir(userId);
    },
    hasRoute,
  });

// What went out: the text and where (the chat, or the Discord channel), with
// the dedup key the transport got (request id or nonce).
interface Out {
  where: string;
  text: string;
  key: string;
}

// The route modes of each app as the model names them.
type Mode = "ask" | "direct" | "bot" | "read";

// One app over one office: a route of member U to agent A1, the draft and
// answer calls, and the changes SEND_AFTER names.
interface Rig {
  out: Out[];
  // The answer's calls in order: "mark" for its beforeSend (the early
  // may-have-gone-out mark, 9bc398c2), "send" for the transport's send.
  events: string[];
  routeId(): string;
  // The route's chat or the channel a draft names.
  target: string;
  // A reply on the route by agent A1, or by the agent given.
  reply(
    text: string,
    agentId?: string,
  ): Promise<{ ok: boolean; askId?: string; sent?: boolean; code?: string }>;
  answer(
    entry: AskEntry,
    input: MessagingAnswerInput,
  ): Promise<MessagingAnswerResult>;
  ask(id: string): AskEntry;
  setMode(mode: Mode): void;
  setPrefix(prefix: string): void;
  move(agentId: string): void;
  remove(): void;
  readd(): void;
  // Run the routes' own check over every route (a list, as the page does).
  checkAll(): void;
  // The office's onAgentFitChanged hook for an agent: checkAgent.
  agentChanged(agentId: string): void;
  // A channel route to A2 that covers the draft's channel (dc only).
  shadow?(): void;
  agents: Map<string, FakeAgent>;
  asks: AskStore;
  // The replies as the asks handler gets them.
  replies: NonNullable<AsksDeps["messaging"]>;
  // full: every write of the sent ring fails (failed counts them), and every
  // write of the list of posted messages.
  disk: { full: boolean; failed: number };
}

const MAIN_CHAT = "447700900123@s.whatsapp.net";

function waRig(): Rig {
  const { root, agents, asks, disk } = office();
  let n = 0;
  const routes = createWhatsAppRoutes({
    stateRoot: root,
    now: () => T0,
    newId: () => `r_${(++n).toString(16).padStart(8, "0")}`,
    agent: (id) => agents.get(id) ?? null,
    linkedPhone: (userId) => (userId === U ? "447700900111" : null),
    isOfficeOwner: () => false,
    // Room reach (b4fea02bf) is outside the model: the member reaches every
    // agent's room here.
    memberReachesAgentRoom: () => true,
    linkedMembers: () => [U],
    onChange: () => {},
  });
  const out: Out[] = [];
  const events: string[] = [];
  const replies = createWhatsAppReplies({
    routes,
    agent: (id) => {
      const a = agents.get(id);
      return a ? { userId: a.userId } : null;
    },
    asks,
    supervisor: {
      send: async (_userId, req) => {
        out.push({ where: req.chat, text: req.text, key: req.requestId });
        events.push("send");
        return { ok: true, id: `3EB0${out.length}` };
      },
    },
    sent: createSentIds(
      "whatsapp",
      onDisk(disk, (userId) => openIdRing(root, userId, "sent")),
    ),
    chatLog: (userId, chat) => openChatLog(root, userId, chat),
    // No case here sends files (the replies tests do).
    probeFile: () => Promise.reject(new Error("no files in this rig")),
    copyFile: () => Promise.reject(new Error("no files in this rig")),
    filePath: () => null,
    memberName: () => "Morgan",
    now: () => T0,
  });
  let id = "";
  const make = () => {
    const made = routes.create(U, {
      chat: MAIN_CHAT,
      name: "Mom",
      agentId: A1,
      sendDirect: false,
    });
    if (!made.ok) throw new Error(`row not made: ${made.error}`);
    id = made.route.id;
  };
  make();
  const update = (req: Parameters<typeof routes.update>[2]) => {
    const r = routes.update(U, id, req);
    if (!r.ok) throw new Error(`update refused: ${r.error}`);
  };
  return {
    out,
    events,
    agents,
    asks,
    replies,
    disk,
    target: MAIN_CHAT,
    routeId: () => id,
    reply: (text, agentId = A1) =>
      replies.reply(agentId, id, text) as ReturnType<Rig["reply"]>,
    answer: (entry, input) =>
      replies.answer(entry, input, () => void events.push("mark")),
    ask: (askId) => {
      const e = asks.get(askId);
      if (!e) throw new Error("no ask");
      return e;
    },
    setMode: (mode) => {
      if (mode === "bot") throw new Error(`wa has no mode ${mode}`);
      update(WA_RIGHTS[mode]);
    },
    setPrefix: (prefix) => update({ prefix }),
    move: (agentId) => update({ agentId }),
    remove: () => {
      if (!routes.remove(U, id)) throw new Error("not removed");
    },
    readd: make,
    checkAll: () => void routes.list(U),
    agentChanged: (agentId) => routes.checkAgent(agentId),
  };
}

// One guild: a category with two text channels.
const BOT = "1100000000000000001";
const GUILD = "1200000000000000001";
const CAT = "1300000000000000001";
const GENERAL = "1300000000000000002";
const SIDE = "1300000000000000003";
const channel = (
  id: string,
  name: string,
  kind: DiscordChannelSeen["kind"],
  parentId: string | null,
): DiscordChannelSeen => ({ id, name, kind, parentId });
const GUILDS: DiscordGuildSeen[] = [
  {
    id: GUILD,
    name: "Isomux",
    channels: [
      channel(CAT, "Talk", "category", null),
      channel(GENERAL, "general", "text", CAT),
      channel(SIDE, "side", "text", CAT),
    ],
  },
];

// The bot's view as the supervisor builds it (supervisor.ts makeView).
function viewOf(): DiscordBotView {
  const guild = (id: string) => GUILDS.find((g) => g.id === id);
  return {
    userId: U,
    botUserId: BOT,
    botName: "Office Bot",
    token: "fake-token",
    awaiting: () => false,
    roleIds: () => [],
    place(guildId, channelId) {
      const c = guild(guildId)?.channels.find((x) => x.id === channelId);
      if (!c || c.kind === "category") return null;
      return {
        botId: BOT,
        guildId,
        channelId: c.id,
        categoryId: c.parentId,
        channelName: c.name,
      };
    },
    kindOf: (guildId, channelId) =>
      guild(guildId)?.channels.find((c) => c.id === channelId)?.kind ?? null,
    textChannels: () => [],
    threads: () => [],
    addThread: () => {},
  };
}

function dcRig(): Rig {
  const { root, agents, asks, disk } = office();
  let n = 0;
  const routes = createDiscordRoutes({
    stateRoot: root,
    now: () => T0,
    newId: () => `d_${(++n).toString(16).padStart(8, "0")}`,
    agent: (id) => agents.get(id) ?? null,
    botIds: (userId) => (userId === U ? [BOT] : []),
    guilds: () => GUILDS,
    guildAwaited: () => false,
    isOfficeOwner: () => false,
    // Room reach is outside the model, as for WhatsApp.
    memberReachesAgentRoom: () => true,
    membersWithBots: () => [U],
    onChange: () => {},
  });
  const out: Out[] = [];
  const events: string[] = [];
  let nonces = 0;
  const replies = createDiscordReplies({
    routes,
    agent: (id) => {
      const a = agents.get(id);
      return a ? { userId: a.userId, name: a.name } : null;
    },
    bot: (userId, botId) => (userId === U && botId === BOT ? viewOf() : null),
    rest: {
      postMessage: async (_token, channelId, req) => {
        out.push({ where: channelId, text: req.content, key: req.nonce ?? "" });
        events.push("send");
        return {
          ok: true,
          id: `18000000000000000${String(out.length).padStart(2, "0")}`,
        };
      },
      channel: async () => ({ ok: false, reason: "missing", error: "" }),
      editMessage: async () => ({ ok: true }),
      deleteMessage: async () => ({ ok: true }),
    },
    asks,
    posted: postedOnDisk(
      "discord",
      disk,
      (userId) => discordMemberDir(root, userId),
      (userId, routeId) => routes.get(userId, routeId) !== null,
    ),
    sent: createSentIds(
      "discord",
      onDisk(disk, (userId) => openDiscordSentRing(root, userId)),
    ),
    tokenRefused: () => {},
    now: () => T0,
    newNonce: () => `nonce-${++nonces}`,
    // No case here sends files (replies-files.test.ts does).
    probeFile: () => Promise.reject(new Error("no files in this rig")),
    copyFile: () => Promise.reject(new Error("no files in this rig")),
    filePath: () => {
      throw new Error("no files in this rig");
    },
  });
  // A category route, so a reply names its channel (the draft keeps it).
  let id = "";
  let mode: DiscordReplyMode = "ask";
  const make = () => {
    const made = routes.create(U, {
      botId: BOT,
      guildId: GUILD,
      scope: "category",
      targetId: CAT,
      name: "talk",
      agentId: A1,
      replyMode: mode,
    });
    if (!made.ok) throw new Error(`route not made: ${made.error}`);
    id = made.route.id;
  };
  make();
  const update = (req: Parameters<typeof routes.update>[2]) => {
    const r = routes.update(U, id, req);
    if (!r.ok) throw new Error(`update refused: ${r.error}`);
  };
  return {
    out,
    events,
    agents,
    asks,
    replies,
    disk,
    target: GENERAL,
    routeId: () => id,
    reply: (text, agentId = A1) =>
      replies.reply(agentId, id, { text, channelId: GENERAL }) as ReturnType<
        Rig["reply"]
      >,
    answer: (entry, input) =>
      replies.answer(entry, input, () => void events.push("mark")),
    ask: (askId) => {
      const e = asks.get(askId);
      if (!e) throw new Error("no ask");
      return e;
    },
    setMode: (m) => {
      if (m !== "ask" && m !== "bot" && m !== "read")
        throw new Error(`dc has no mode ${m}`);
      mode = m;
      update({ replyMode: m });
    },
    setPrefix: (prefix) => update({ prefix }),
    move: (agentId) => update({ agentId }),
    remove: () => {
      if (!routes.remove(U, id)) throw new Error("not removed");
    },
    readd: make,
    checkAll: () => void routes.list(U),
    agentChanged: (agentId) => routes.checkAgent(agentId),
    shadow: () => {
      const made = routes.create(U, {
        botId: BOT,
        guildId: GUILD,
        scope: "channel",
        targetId: GENERAL,
        name: "general",
        agentId: A2,
        replyMode: "ask",
      });
      if (!made.ok) throw new Error(`shadow route not made: ${made.error}`);
    },
  };
}

// One routed Telegram group.
const TG_CHAT = "-1001234567890";

function tgRig(): Rig {
  const { root, agents, asks, disk } = office();
  let n = 0;
  const routes = createTelegramRoutes({
    stateRoot: root,
    now: () => T0,
    newId: () => `t_${(++n).toString(16).padStart(8, "0")}`,
    agent: (id) => agents.get(id) ?? null,
    isOfficeOwner: () => false,
    // Room reach is outside the model, as for WhatsApp.
    memberReachesAgentRoom: () => true,
    membersWithBots: () => [U],
    onChange: () => {},
  });
  const out: Out[] = [];
  const events: string[] = [];
  // Only the Bot API is a fake: the supervisor's send (the prefix line) is
  // the real one, on the member's stored bot with no poll loop.
  const sendMessage: TelegramApi["sendMessage"] = async (req) => {
    out.push({ where: req.chat, text: req.text, key: "" });
    events.push("send");
    return { messageId: out.length, messageIds: [out.length] };
  };
  const api = { sendMessage } as unknown as TelegramApi;
  writeBot(root, U, {
    id: "555",
    username: "office_bot",
    name: "Office",
    token: "555:AAHconformance-token-value-long-enough",
    addedAt: T0,
  });
  const supervisor = createTelegramSupervisor({
    paused: () => false,
    stateRoot: root,
    clock: {
      now: () => T0,
      setTimeout: () => {
        throw new Error("no poll loop in this rig");
      },
      clearTimeout: () => {},
    },
    api: () => api,
    deliver: () => true,
    routes: (userId) => routes.rows(userId),
    check: (userId, route) => routes.check(userId, route),
    saveFile: () => null,
    moveChat: () => {},
    now: () => T0,
  });
  const replies = createTelegramReplies({
    routes,
    agent: (id) => {
      const a = agents.get(id);
      return a ? { userId: a.userId, name: a.name } : null;
    },
    botLive: (userId) => supervisor.canSend(userId),
    supervisor,
    asks,
    posted: postedOnDisk(
      "telegram",
      disk,
      (userId) => telegramMemberDir(root, userId),
      (userId, routeId) => routes.get(userId, routeId) !== null,
    ),
    sent: createSentIds(
      "telegram",
      onDisk(disk, (userId) => openSeenRing(root, userId, SENT_FILE)),
    ),
    // No case here sends files (the replies tests do).
    probeFile: () => Promise.reject(new Error("no files in this rig")),
    copyFile: () => Promise.reject(new Error("no files in this rig")),
    filePath: () => {
      throw new Error("no files in this rig");
    },
    now: () => T0,
  });
  let id = "";
  let mode: TelegramReplyMode = "ask";
  const make = () => {
    const made = routes.create(U, {
      chat: TG_CHAT,
      name: "Family",
      agentId: A1,
      replyMode: mode,
    });
    if (!made.ok) throw new Error(`route not made: ${made.error}`);
    id = made.route.id;
  };
  make();
  const update = (req: Parameters<typeof routes.update>[2]) => {
    const r = routes.update(U, id, req);
    if (!r.ok) throw new Error(`update refused: ${r.error}`);
  };
  return {
    out,
    events,
    agents,
    asks,
    replies,
    disk,
    target: TG_CHAT,
    routeId: () => id,
    reply: (text, agentId = A1) =>
      replies.reply(agentId, id, { text }) as ReturnType<Rig["reply"]>,
    answer: (entry, input) =>
      replies.answer(entry, input, () => void events.push("mark")),
    ask: (askId) => {
      const e = asks.get(askId);
      if (!e) throw new Error("no ask");
      return e;
    },
    setMode: (m) => {
      if (m !== "ask" && m !== "bot" && m !== "read")
        throw new Error(`tg has no mode ${m}`);
      mode = m;
      update({ replyMode: m });
    },
    setPrefix: (prefix) => update({ prefix }),
    move: (agentId) => update({ agentId }),
    remove: () => {
      if (!routes.remove(U, id)) throw new Error("not removed");
    },
    readd: make,
    checkAll: () => void routes.list(U),
    agentChanged: (agentId) => routes.checkAgent(agentId),
  };
}

const RIGS: Record<App, () => Rig> = { wa: waRig, dc: dcRig, tg: tgRig };

// The modes of each app as the model names them, from the code's types: a
// new Discord reply mode fails the type check here until it is named.
const DC_MODES: Record<DiscordReplyMode, Mode> = {
  ask: "ask",
  bot: "bot",
  read: "read",
};
const TG_MODES: Record<TelegramReplyMode, Mode> = {
  ask: "ask",
  bot: "bot",
  read: "read",
};
// WhatsApp has two flags: neither one is the Send step.
const WA_RIGHTS: Record<
  Exclude<Mode, "bot">,
  { readOnly?: boolean; sendDirect?: boolean }
> = {
  ask: { readOnly: false, sendDirect: false },
  direct: { sendDirect: true },
  read: { readOnly: true },
};
const MODES: Record<App, Mode[]> = {
  wa: ["ask", "direct", "read"],
  dc: Object.values(DC_MODES),
  tg: Object.values(TG_MODES),
};

const sendAnswer: MessagingAnswerInput = { dismissed: false, text: "Send" };

// A draft by A1 on the rig's route, in ask mode.
async function drafted(rig: Rig, text = "see you at 5"): Promise<AskEntry> {
  const r = await rig.reply(text);
  if (!r.ok || !r.askId) throw new Error(`draft refused: ${JSON.stringify(r)}`);
  return rig.ask(r.askId);
}

// --- REPLY_BY_MODE -------------------------------------------------------------

describe("MessagingRoutes.tla REPLY_BY_MODE", () => {
  it("equals what the real reply() does in each mode of each app, in both directions", async () => {
    const model = rows("REPLY_BY_MODE");
    const server: string[] = [];
    for (const app of APPS)
      for (const mode of MODES[app]) {
        const rig = RIGS[app]();
        if (mode !== "ask") rig.setMode(mode);
        const r = await rig.reply("on my way");
        // draft: an ask, nothing out; send: one send, no ask; refuse: neither.
        const outcome =
          r.ok && r.askId !== undefined && rig.out.length === 0
            ? "draft"
            : r.ok && r.sent === true && rig.out.length === 1
              ? "send"
              : !r.ok && rig.out.length === 0
                ? "refuse"
                : `odd(${JSON.stringify(r)}, out=${rig.out.length})`;
        server.push(`${app} ${mode} ${outcome}`);
      }
    expect(model).toEqual(server.sort());
  });

  // REPLIERS names who may call the reply route; only the route's own agent
  // gets past the handler.
  it("another agent of the member, in every mode of each app, drafts and sends nothing on the route", async () => {
    const got: string[] = [];
    for (const app of APPS)
      for (const mode of MODES[app]) {
        const rig = RIGS[app]();
        if (mode !== "ask") rig.setMode(mode);
        const r = await rig.reply("on my way", A2);
        got.push(
          `${app} ${mode} ok=${r.ok} out=${rig.out.length} asks=${r.askId !== undefined}`,
        );
      }
    expect(got).toEqual(
      APPS.flatMap((app) =>
        MODES[app].map((mode) => `${app} ${mode} ok=false out=0 asks=false`),
      ),
    );
  });
});

// --- SEND_AFTER -----------------------------------------------------------------

// The changes between a draft and the member's Send that the model names, per
// app. Each one runs on a fresh rig after the draft.
const CHANGES: Record<string, { apps: readonly App[]; run(rig: Rig): void }> = {
  none: { apps: APPS, run: () => {} },
  removed: { apps: APPS, run: (rig) => rig.remove() },
  // Removed and added again for the same chat or place: a new route id.
  readded: {
    apps: APPS,
    run: (rig) => {
      rig.remove();
      rig.readd();
    },
  },
  moved: { apps: APPS, run: (rig) => rig.move(A2) },
  movedBack: {
    apps: APPS,
    run: (rig) => {
      rig.move(A2);
      rig.move(A1);
    },
  },
  agentKilled: {
    apps: APPS,
    run: (rig) => {
      rig.agents.delete(A1);
      rig.agentChanged(A1);
    },
  },
  // Killed and revived (same id). A revive runs no check.
  agentRevived: {
    apps: APPS,
    run: (rig) => {
      const a = rig.agents.get(A1)!;
      rig.agents.delete(A1);
      rig.agentChanged(A1);
      rig.agents.set(A1, a);
    },
  },
  // Killed, a list of the routes while it was gone, revived.
  agentRevivedChecked: {
    apps: APPS,
    run: (rig) => {
      const a = rig.agents.get(A1)!;
      rig.agents.delete(A1);
      rig.agentChanged(A1);
      rig.checkAll();
      rig.agents.set(A1, a);
    },
  },
  // The agent was given to another member (not an office owner).
  transferred: {
    apps: APPS,
    run: (rig) => {
      rig.agents.get(A1)!.userId = V;
      rig.agentChanged(A1);
    },
  },
  chatStop: {
    apps: APPS,
    run: (rig) => {
      rig.agents.get(A1)!.access = "chat";
      rig.agentChanged(A1);
    },
  },
  // The Send step turned off after the draft.
  sendStepOff: {
    apps: APPS,
    run: (rig) => rig.setMode(rig.target === MAIN_CHAT ? "direct" : "bot"),
  },
  readOnly: { apps: APPS, run: (rig) => rig.setMode("read") },
  prefixSet: { apps: APPS, run: (rig) => rig.setPrefix("[bot]") },
  // A channel route to another agent now covers the draft's channel.
  channelShadowed: { apps: ["dc"], run: (rig) => rig.shadow!() },
};

// The member's Send on the draft after the change, as the model sees it:
// send (the mark, then one send to the route's own chat or channel), refuse
// (no mark, nothing out, the agent is told it did not go, the member gets the
// 409), or another shape.
async function sendAfter(app: App, change: string): Promise<string> {
  const rig = RIGS[app]();
  const entry = await drafted(rig);
  CHANGES[change].run(rig);
  const res = await rig.answer(entry, sendAnswer);
  if (
    res.kind === "deliver" &&
    res.refusal === undefined &&
    rig.events.join() === "mark,send" &&
    rig.out[0].where === rig.target
  )
    return "send";
  if (
    res.kind === "deliver" &&
    res.refusal?.code === "messaging_route_gone" &&
    rig.events.length === 0
  )
    return "refuse";
  return `odd(${res.kind}, ${res.kind === "deliver" ? res.refusal?.code : res.code}, ${rig.events.join()})`;
}

describe("MessagingRoutes.tla SEND_AFTER", () => {
  const model = rows("SEND_AFTER");

  it("names only the apps and changes the test knows", () => {
    for (const row of model) {
      const [app, change] = row.split(" ");
      expect({
        row,
        known: change in CHANGES && CHANGES[change].apps.includes(app as App),
      }).toEqual({ row, known: true });
    }
  });

  it("equals what the real answer() does on a Send after each change, in both directions", async () => {
    const server: string[] = [];
    for (const [change, { apps }] of Object.entries(CHANGES))
      for (const app of apps)
        server.push(`${app} ${change} ${await sendAfter(app, change)}`);
    expect(model).toEqual(server.sort());
  });

  it("the text that goes out is the route's prefix at Send time and the draft's text, unchanged", async () => {
    // Telegram puts the prefix on its own line (supervisor.send).
    const joint: Record<App, string> = { wa: " ", dc: " ", tg: "\n" };
    for (const app of APPS) {
      const rig = RIGS[app]();
      const text = "line one\n> line two  ";
      const entry = await drafted(rig, text);
      rig.setPrefix("[bot]");
      await rig.answer(entry, sendAnswer);
      expect({ app, out: rig.out.map((o) => o.text) }).toEqual({
        app,
        out: [`[bot]${joint[app]}${text}`],
      });
    }
  });

  it("a second Send after one went out marks and sends nothing more and tells the agent it went out", async () => {
    for (const app of APPS) {
      const rig = RIGS[app]();
      const entry = await drafted(rig);
      const first = await rig.answer(entry, sendAnswer);
      const second = await rig.answer(entry, sendAnswer);
      expect({ app, events: rig.events.join(), first: first.kind }).toEqual({
        app,
        events: "mark,send",
        first: "deliver",
      });
      expect({ app, second }).toEqual({ app, second: first });
    }
  });
});

// --- A failed write after the send ---------------------------------------------

// The member's answers to one draft, in order, through the real asks handler.
// refused: the agent cannot be told this time (a usage cap).
async function throughHandler(
  app: App,
  full: boolean,
  answers: { text: string; refused?: true }[],
) {
  const rig = RIGS[app]();
  const { id } = await drafted(rig);
  rig.disk.full = full;
  const told: string[] = [];
  let refused = false;
  const handlers = askHandlers({
    store: rig.asks,
    history: {
      record: () => {},
      recordEvent: () => {},
    } as Partial<AsksDeps["history"]> as AsksDeps["history"],
    agent: () => ({ roomId: "r1", managerUserId: U }),
    app: () => null,
    memberByName: () => null,
    memberName: () => "Morgan",
    memberCanSeeRoom: () => true,
    memberRoomHidden: () => false,
    roomMemberIds: () => [],
    isOfficeOwner: () => false,
    canReadAgentLogs: () => false,
    messaging: rig.replies,
    deliver: async (_identity, _entry, text) => {
      if (refused)
        return { ok: false, status: 429, code: "usage_cap", message: "capped" };
      told.push(text);
      return { ok: true };
    },
  } as Partial<AsksDeps> as AsksDeps);
  const member: string[] = [];
  for (const answer of answers) {
    refused = answer.refused === true;
    const r = await handlers["asks.reply"]({
      identity: {
        scope: "user",
        userId: U,
        role: "member",
        capabilities: userCapabilities(),
      },
      params: { askId: id },
      body: { text: answer.text },
      rawBody: "",
      query: new URLSearchParams(),
      req: new Request("http://localhost/"),
    });
    member.push(r.kind === "error" ? `${r.status} ${r.code}` : r.kind);
  }
  return {
    // What the member and the agent read, what went out, and the ask.
    seen: {
      member,
      told,
      out: rig.out.length,
      open: rig.asks.get(id) !== null,
    },
    failed: rig.disk.failed,
  };
}

// The model's key in memory ("memory" in ring) against a key on disk.
describe("a failed write after the send (task e7402e43)", () => {
  let quiet: ReturnType<typeof spyOn>;
  beforeEach(() => {
    quiet = spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => quiet.mockRestore());

  const NOT_TOLD = "429 messaging_sent_not_told";
  // MUTANTS: the failed write throws (a Send that went out is an error, in
  // every case); the write is logged and the key forgotten (cases 2 and 3:
  // out is 2, or the agent reads that it may have gone out).
  const cases = {
    "a Send closes the ask and the agent is told": {
      answers: [{ text: "Send" }],
      member: ["noContent"],
    },
    "the agent could not be told, a second Send": {
      answers: [{ text: "Send", refused: true as const }, { text: "Send" }],
      member: [NOT_TOLD, "noContent"],
    },
    "the agent could not be told, then Don't send": {
      answers: [
        { text: "Send", refused: true as const },
        { text: "Don't send" },
      ],
      member: [NOT_TOLD, "noContent"],
    },
  };
  for (const app of APPS)
    for (const [name, { answers, member }] of Object.entries(cases))
      it(`${app}: ${name}; one post, and the member and the agent read the same as with a good disk`, async () => {
        const good = await throughHandler(app, false, answers);
        expect(good).toEqual({
          seen: { member, told: [expect.any(String)], out: 1, open: false },
          failed: 0,
        });
        const bad = await throughHandler(app, true, answers);
        // The message id is not compared: the list of posted messages is not
        // on the full disk, so a second Send does not know it, and the agent
        // cannot change that message.
        const words = ({ told, ...seen }: typeof good.seen) => ({
          ...seen,
          told: told.map((text) => text.replace(/ \([^()]*\d+\)/, "")),
        });
        expect(words(bad.seen)).toEqual(words(good.seen));
        // The enabling condition: a write did fail.
        expect(bad.failed).toBeGreaterThan(0);
      });
});

// --- SEND_ANSWERS -------------------------------------------------------------

// The member's answers to a draft as the model names them, each with the
// concrete answers that stand for it. Postpone, Rewrite and a dismiss carry
// the word Send too, so only the kind decides.
const ANSWERS: Record<string, MessagingAnswerInput[]> = {
  send: [
    { dismissed: false, text: "Send" },
    { dismissed: false, text: "  send  " },
    { dismissed: false, text: "SEND\nand say hi" },
  ],
  dontSend: [{ dismissed: false, text: "Don't send" }],
  words: [
    { dismissed: false, text: "Sendit" },
    { dismissed: false, text: "ok send" },
    { dismissed: false, text: "Yes" },
  ],
  dismiss: [
    { dismissed: true, text: undefined },
    { dismissed: true, text: "Send" },
  ],
  postpone: [
    { dismissed: false, text: "Send", tag: "postpone" },
    { dismissed: false, text: undefined, tag: "postpone" },
  ],
  rewrite: [
    { dismissed: false, text: "Send", tag: "rewrite" },
    { dismissed: false, text: undefined, tag: "rewrite" },
  ],
};

describe("MessagingRoutes.tla SEND_ANSWERS", () => {
  it("names only answers the test knows", () => {
    for (const a of stringSet(def("SEND_ANSWERS"), "SEND_ANSWERS"))
      expect({ a, known: a in ANSWERS }).toEqual({ a, known: true });
  });

  it("equals the answers whose every form marks and sends, in each app; every other answer marks and sends none and closes the draft", async () => {
    const model = stringSet(def("SEND_ANSWERS"), "SEND_ANSWERS").sort();
    for (const app of APPS) {
      const sending: string[] = [];
      for (const [kind, inputs] of Object.entries(ANSWERS)) {
        const results: string[] = [];
        for (const input of inputs) {
          const rig = RIGS[app]();
          const entry = await drafted(rig);
          const res = await rig.answer(entry, input);
          results.push(
            res.kind === "deliver" && res.refusal === undefined
              ? rig.events.join() === "mark,send"
                ? "sent"
                : rig.events.length === 0
                  ? "closed"
                  : `odd(${rig.events.join()})`
              : `odd(${res.kind})`,
          );
        }
        // Every form of a kind does the same.
        expect({ app, kind, results }).toEqual({
          app,
          kind,
          results: results.map(() => results[0]),
        });
        if (results[0] === "sent") sending.push(kind);
        else
          expect({ app, kind, result: results[0] }).toEqual({
            app,
            kind,
            result: "closed",
          });
      }
      expect({ app, sending: model }).toEqual({ app, sending: sending.sort() });
    }
  });
});

// --- CATCH_UP -----------------------------------------------------------------

// The real Discord supervisor and inbound path (test-support/discord-office.ts),
// one probe per event of the table: it makes the event and names what the
// office did, or "?" and what it saw.
describe("MessagingRoutes.tla CATCH_UP", () => {
  const saw = (outcome: string, is: boolean, w: DiscordWorld) =>
    is ? outcome : `? ${JSON.stringify([w.reads, w.got, w.cursors()])}`;

  // A thread or server event: "read" when each place in `places` is held (a
  // live message there waits) and read, and the missed message arrives.
  async function readsOf(
    w: DiscordWorld,
    o: DiscordOffice,
    places: string[],
    happen: () => void,
  ): Promise<string> {
    await w.quiet();
    w.take();
    w.reads.length = 0;
    for (const p of places) w.post(p, "missed");
    w.block = true;
    happen();
    for (const p of places) o.say(p, "live");
    await w.quiet();
    if (w.reads.length === 0)
      return saw(
        "none",
        w.got.every((d) => !d.said.includes("missed")),
        w,
      );
    const waited = w.got.length === 0;
    await w.endReads();
    await w.quiet();
    const said = new Map(w.got.map((d) => [d.in, d.said.join(" ")]));
    return saw(
      "read",
      waited && places.every((p) => said.get(p) === "missed live"),
      w,
    );
  }

  const PROBES: Record<
    string,
    (w: DiscordWorld, o: DiscordOffice) => Promise<string>
  > = {
    ready: async (w, o) => {
      w.post(CHANNEL, "missed");
      o.ready();
      await w.quiet();
      return saw("none", w.reads.length === 0 && w.got.length === 0, w);
    },
    readyInRead: async (w, o) => {
      w.post(CHANNEL, "missed");
      w.block = true;
      await o.connect();
      const old = w.held.shift();
      o.ready();
      old?.end();
      await w.quiet();
      const fedNothing = old !== undefined && w.got.length === 0;
      o.guild();
      await w.endReads();
      await w.quiet();
      return saw("restart", fedNothing && w.got.length === 1, w);
    },
    serverList: (w, o) =>
      readsOf(w, o, [CHANNEL, THREAD], () => {
        o.ready();
        o.guild([THREAD]);
      }),
    serverListAgain: async (w, o) => {
      await o.connect([THREAD]);
      return readsOf(w, o, [CHANNEL, THREAD], () => o.guild([THREAD]));
    },
    threadNew: async (w, o) => {
      await o.connect();
      return readsOf(w, o, [THREAD], () => o.thread(THREAD, "created"));
    },
    threadUnarchived: async (w, o) => {
      await o.connect();
      return readsOf(w, o, [THREAD], () => o.thread(THREAD, "updated"));
    },
    liveInRead: async (w, o) => {
      w.block = true;
      await o.connect();
      o.say(CHANNEL, "live");
      await w.quiet();
      const waited = w.held.length === 1 && w.got.length === 0;
      await w.endReads();
      await w.quiet();
      return saw("wait", waited && w.got.length === 1, w);
    },
    readFailed: async (w, o) => {
      w.failReads = true;
      await o.connect();
      o.say(CHANNEL, "live");
      await w.quiet();
      return saw("note", w.got.length === 1 && w.got[0].note, w);
    },
    refusedWithNote: async (w, o) => {
      w.failReads = true;
      await o.connect();
      w.agentTakes = "refuses";
      o.say(CHANNEL, "refused");
      await w.quiet();
      w.agentTakes = "yes";
      o.say(CHANNEL, "live");
      await w.quiet();
      return saw(
        "note",
        w.notTaken === 1 && w.got.length === 1 && w.got[0].note,
        w,
      );
    },
    stopInRead: async (w, o) => {
      w.block = true;
      await o.connect();
      o.say(CHANNEL, "live");
      await settle();
      const running = w.held.length === 1;
      await o.stop();
      return saw(
        "keep",
        running && w.got.length === 0 && !(CHANNEL in w.cursors()),
        w,
      );
    },
  };

  it("equals what the real supervisor and inbound path do at each event, in both directions", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const real: string[] = [];
    try {
      for (const [event, probe] of Object.entries(PROBES)) {
        const w = discordWorld();
        try {
          real.push(`${event} ${await probe(w, w.open())}`);
        } finally {
          w.remove();
        }
      }
    } finally {
      warn.mockRestore();
    }
    expect(rows("CATCH_UP")).toEqual(real.sort());
  });
});

// --- SERVER_AT_SEND -----------------------------------------------------------

describe("DiscordServers.tla SERVER_AT_SEND", () => {
  // The gateway events of each row, in the session of a new office.
  const EVENTS: Record<string, (o: DiscordOffice) => void> = {
    noReady: () => {},
    named: (o) => o.ready(),
    notNamed: (o) => o.ready([]),
    listed: (o) => (o.ready(), o.guild()),
    // The gateway passes on nothing of an outage (gateway.test.ts).
    listedOutage: (o) => (o.ready(), o.guild()),
    listedRemoved: (o) => (o.ready(), o.guild(), o.guildGone()),
    namedRemoved: (o) => (o.ready(), o.guildGone()),
    namedReadyNotNamed: (o) => (o.ready(), o.ready([])),
    listedReadyNamed: (o) => (o.ready(), o.guild(), o.ready()),
    listedReadyNotNamed: (o) => (o.ready(), o.guild(), o.ready([])),
  };

  it("equals what a Send does after each row's events, in both directions", async () => {
    const real: string[] = [];
    for (const [events, happen] of Object.entries(EVENTS)) {
      const w = discordWorld([discordRoute({ replyMode: "ask" })]);
      try {
        const before = w.open();
        await before.connect();
        const made = await before.replies.reply(RIG_AGENT, "d_general", {
          text: "hi",
        });
        if (!made.ok || !("askId" in made)) throw new Error("no draft");
        before.crash();
        const o = w.open();
        happen(o);
        await settle();
        let marks = 0;
        const res = await o.replies.answer(
          w.asks.get(made.askId)!,
          { dismissed: false, text: "Send" },
          () => void marks++,
        );
        const did =
          res.kind === "fail"
            ? res.code === "messaging_not_linked"
              ? "wait"
              : `? ${res.code}`
            : res.kind === "deliver" && res.refusal
              ? "refuse"
              : "send";
        real.push(`${events} ${did}`);
        // Only a send marks the draft and posts.
        const went = did === "send" ? 1 : 0;
        expect({ events, marks, posts: w.out.length }).toEqual({
          events,
          marks: went,
          posts: went,
        });
      } finally {
        w.remove();
      }
    }
    expect(rows("SERVER_AT_SEND", SERVER_DEFS)).toEqual(real.sort());
  });
});

// --- KEY_SCOPE ----------------------------------------------------------------

describe("TelegramPoll.tla KEY_SCOPE", () => {
  it("equals what the real updateKey names in each chat type of Telegram, for a message and for an edit", () => {
    // The Bot API's chat types.
    const types = ["private", "group", "supergroup", "channel"];
    for (const kind of ["message", "edited_message"] as const) {
      const keyOf = (botId: string, type: string) =>
        updateKey(botId, {
          update_id: 1,
          [kind]: { message_id: 5, date: 1, chat: { id: 77, type } },
        });
      const real = types.map((type) => {
        const [a, b] = [keyOf("111", type), keyOf("222", type)];
        expect([typeof a, typeof b]).toEqual(["string", "string"]);
        return `${type} ${a === b ? "chat" : "bot"}`;
      });
      expect({ kind, rows: rows("KEY_SCOPE", POLL_DEFS) }).toEqual({
        kind,
        rows: real.sort(),
      });
    }
  });
});
