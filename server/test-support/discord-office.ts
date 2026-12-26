// A Discord office for tests (task babd3421): the real supervisor, routes,
// store, inbound path and replies, wired as server/office-managers.ts wires
// them, over
// a fake clock, a fake gateway child and a fake Discord that keeps every
// message (REST pages through it). An office can stop or crash, and a new one
// opens on the same files.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DISCORD_EPOCH_MS,
  type DiscordGuildSeen,
  type DiscordRoute,
} from "../../shared/discord.ts";
import { buildDiscordBlock } from "../discord/block.ts";
import {
  DISCORD_BURST_MAX_MS,
  createDiscordInbound,
} from "../discord/inbound.ts";
import { DISCORD_GATEWAY_ENTRY, spawnGateway } from "../discord/process.ts";
import type {
  DiscordMessage,
  GatewayCommand,
  GatewayEvent,
} from "../discord/protocol.ts";
import type { DiscordMessagesPage, DiscordRest } from "../discord/rest.ts";
import { createDiscordReplies } from "../discord/replies.ts";
import { createDiscordRoutes } from "../discord/routes.ts";
import {
  discordMemberDir,
  openDiscordSentRing,
  readBots,
  readCursors,
  writeBots,
  writeCursors,
  writeDiscordRoutes,
} from "../discord/store.ts";
import {
  createDiscordSupervisor,
  type DiscordSupervisor,
  type GatewayChild,
} from "../discord/supervisor.ts";
import { createAskStore } from "../asks.ts";
import { createPostedStore } from "../messaging/posted.ts";
import { createSentIds } from "../messaging/sent-ids.ts";
import { bootPolicy } from "../policy/core.ts";

// At load, as the server does at boot: the first policy question compiles the
// rules, which costs seconds of CPU and would fall on the first test.
const policyError = bootPolicy();
if (policyError !== null) throw new Error(policyError);

export const MEMBER = "u-alice";
export const AGENT = "agent-a";
export const BOT = "1100000000000000001";
export const GUILD = "1200000000000000001";
export const GENERAL = "1300000000000000002";
export const OTHER = "1300000000000000004";
export const THREAD = "1300000000000000009";
export const T0 = 1_800_000_000_000;
export const HOUR = 60 * 60_000;

// The server as GUILD_CREATE lists it.
export const SERVER: DiscordGuildSeen = {
  id: GUILD,
  name: "Isomux",
  channels: [
    { id: GENERAL, name: "general", kind: "text", parentId: null },
    { id: OTHER, name: "other", kind: "text", parentId: null },
  ],
};

export const discordRoute = (
  over: Partial<DiscordRoute> = {},
): DiscordRoute => ({
  id: "d_general",
  botId: BOT,
  guildId: GUILD,
  scope: "channel",
  targetId: GENERAL,
  name: "general",
  agentId: AGENT,
  trigger: "all",
  replyMode: "bot",
  createdAt: T0 - HOUR,
  ...over,
});

const OPEN = "<messaging-data>";

// The line of the head that says messages are missing.
const NOTE = (() => {
  const head = (gap: boolean) =>
    buildDiscordBlock({
      routeId: "r",
      routeName: "r",
      memberName: "m",
      replyMode: "bot",
      gap,
      lines: [],
      reservedChars: 0,
    })
      .split(OPEN)[0]
      .split("\n");
  const plain = head(false);
  const extra = head(true).filter((l) => !plain.includes(l));
  if (extra.length !== 1) throw new Error("the gap note is not one line");
  return extra[0];
})();

// Synchronous timers; promises settle between steps.
class Clock {
  t = T0;
  private seq = 0;
  private timers = new Map<number, { at: number; fn: () => void }>();
  now = () => this.t;
  setTimeout = (fn: () => void, ms: number): unknown => {
    const id = ++this.seq;
    this.timers.set(id, { at: this.t + ms, fn });
    return id;
  };
  clearTimeout = (h: unknown) => {
    this.timers.delete(h as number);
  };
  // The process is gone.
  clear(): void {
    this.timers.clear();
  }
  advance(ms: number): void {
    const end = this.t + ms;
    for (;;) {
      let next: [number, { at: number; fn: () => void }] | null = null;
      for (const e of this.timers)
        if (e[1].at <= end && (!next || e[1].at < next[1].at)) next = e;
      if (!next) break;
      this.timers.delete(next[0]);
      this.t = next[1].at;
      next[1].fn();
    }
    this.t = end;
  }
}

export async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
}

class FakeChild implements GatewayChild {
  readonly pid = 5001;
  exited = false;
  private onEvents: ((event: GatewayEvent) => void)[] = [];
  private onExits: ((code: number | null) => void)[] = [];
  send(cmd: GatewayCommand): void {
    if (cmd.op === "stop") queueMicrotask(() => this.exit(0));
  }
  kill(): void {
    queueMicrotask(() => this.exit(null));
  }
  onEvent(listener: (event: GatewayEvent) => void): void {
    this.onEvents.push(listener);
  }
  onExit(listener: (code: number | null) => void): void {
    this.onExits.push(listener);
  }
  emit(event: GatewayEvent): void {
    if (this.exited) throw new Error("the gateway child is gone");
    for (const l of this.onEvents) l(event);
  }
  private exit(code: number | null): void {
    if (this.exited) return;
    this.exited = true;
    for (const l of this.onExits) l(code);
  }
}

export interface PostOptions extends Partial<DiscordMessage> {
  // When it was posted (default: now).
  at?: number;
}

// What the agent got: where, the lines (a context line in parentheses), and
// whether the head says that messages are missing.
export interface Got {
  in: string;
  said: string[];
  note: boolean;
}

export interface HeldRead {
  channelId: string;
  end(how?: "ok" | "failed"): void;
}

export function discordWorld(routes: DiscordRoute[] = [discordRoute()]) {
  const root = mkdtempSync(join(tmpdir(), "t-discord-office-"));
  const clock = new Clock();
  writeBots(root, MEMBER, [
    { id: BOT, name: "Office Bot", token: "fake-token", addedAt: T0 },
  ]);
  writeDiscordRoutes(root, MEMBER, routes);

  let n = 0;
  const history = new Map<string, DiscordMessage[]>();
  const w = {
    clock,
    got: [] as Got[],
    // Every page asked for over REST.
    reads: [] as { channelId: string; before?: string }[],
    // Reads that wait for end(), while block is on.
    block: false,
    held: [] as HeldRead[],
    failReads: false,
    // How the agent takes a delivery, and how often it did not.
    agentTakes: "yes" as "yes" | "refuses" | "throws",
    notTaken: 0,
    agentLives: true,
    // Company sign-in paused the member, now.
    paused: false,
    cursorsFail: false,
    // What the bot posted, edited and deleted.
    out: [] as string[],
    // The channels looked up over REST. Discord knows the threads of
    // `archived`, under GENERAL. duringLookup runs once, before its answer.
    lookups: [] as string[],
    archived: [] as string[],
    duringLookup: null as (() => void) | null,
    // The member's asks. They stay over a restart of the office.
    asks: createAskStore({
      persistence: {
        load: () => ({ kind: "missing" }),
        save: () => {},
        quarantine: () => true,
      },
    }),
    cursors: () => readCursors(root, MEMBER, BOT),
    setRoutes: (rows: DiscordRoute[]) => writeDiscordRoutes(root, MEMBER, rows),
    // Somebody posts: Discord keeps it, and no gateway event goes out.
    post(channelId: string, content: string, over: PostOptions = {}) {
      n++;
      const { at = clock.now(), ...rest } = over;
      const msg: DiscordMessage = {
        ev: "message",
        id: ((BigInt(at - DISCORD_EPOCH_MS) << 22n) + BigInt(n)).toString(),
        guildId: GUILD,
        channelId,
        author: { id: "1600000000000000001", name: "Nelly", bot: false },
        webhook: false,
        type: 0,
        content,
        mentionsBot: false,
        replyToBot: false,
        attachments: [],
        ts: at,
        ...rest,
      };
      history.set(channelId, [...(history.get(channelId) ?? []), msg]);
      return msg;
    },
    // Ends every read that waits, also the ones that start meanwhile.
    async endReads() {
      w.block = false;
      await settle();
      while (w.held.length > 0) {
        w.held.shift()!.end();
        await settle();
      }
    },
    // The longest wait passes: every burst that may flush does.
    async quiet() {
      await settle();
      clock.advance(DISCORD_BURST_MAX_MS);
      await settle();
    },
    // What the agent got since the last call.
    take: () => w.got.splice(0),
    open: (gatewayUrl?: string) => openOffice(gatewayUrl),
    remove: () => rmSync(root, { recursive: true, force: true }),
  };

  function page(channelId: string, limit: number, before?: string) {
    const messages = (history.get(channelId) ?? [])
      .filter((m) => !before || BigInt(m.id) < BigInt(before))
      .sort((a, b) => (BigInt(b.id) > BigInt(a.id) ? 1 : -1))
      .slice(0, limit);
    return { ok: true as const, messages };
  }
  const failed: DiscordMessagesPage = {
    ok: false,
    reason: "failed",
    error: "Discord answered 500",
  };
  const rest: DiscordRest = {
    me: async () => ({ ok: true, id: BOT, name: "Office Bot", bot: true }),
    messages: (_token, req) => {
      w.reads.push({
        channelId: req.channelId,
        ...(req.before ? { before: req.before } : {}),
      });
      if (w.failReads) return Promise.resolve(failed);
      const answer = page(req.channelId, req.limit, req.before);
      if (!w.block) return Promise.resolve(answer);
      return new Promise((resolve) =>
        w.held.push({
          channelId: req.channelId,
          end: (how = "ok") => resolve(how === "ok" ? answer : failed),
        }),
      );
    },
    postMessage: async (_token, channelId, req) => {
      w.out.push(`post ${channelId} ${req.content}`);
      return { ok: true, id: `17000000000000000${String(w.out.length + 10)}` };
    },
    channel: async (_token, id) => {
      w.lookups.push(id);
      const during = w.duringLookup;
      w.duringLookup = null;
      during?.();
      return w.archived.includes(id)
        ? {
            ok: true,
            channel: { id, guildId: GUILD, parentId: GENERAL, isThread: true },
          }
        : { ok: false, reason: "missing", error: "" };
    },
    editMessage: async (_token, channelId, _id, content) => {
      w.out.push(`edit ${channelId} ${content}`);
      return { ok: true };
    },
    deleteMessage: async (_token, channelId) => {
      w.out.push(`delete ${channelId}`);
      return { ok: true };
    },
    addReaction: async () => ({ ok: true }),
  };

  // gatewayUrl: a real gateway child connects there; else a fake child, driven
  // with ready, guild, guildGone, thread, live and say.
  function openOffice(gatewayUrl?: string) {
    let child: FakeChild | null = null;
    // After a crash nothing of the old process reaches the files or the agent.
    let gone = false;
    const discordRoutes = createDiscordRoutes({
      stateRoot: root,
      now: clock.now,
      newId: () => "d_new",
      agent: (id) =>
        id === AGENT && w.agentLives
          ? { userId: MEMBER, access: "standard", name: "Helper" }
          : null,
      botIds: (userId) => readBots(root, userId).map((b) => b.id),
      guilds: (botId) => sup.guildsOfBot(botId),
      guildAwaited: (botId, guildId) => sup.guildAwaited(botId, guildId),
      isOfficeOwner: () => false,
      memberReachesAgentRoom: () => true,
      membersWithBots: () => [MEMBER],
      onChange: () => {},
    });
    const inbound = createDiscordInbound({
      clock,
      rest,
      bot: (userId, botId) => sup.view(userId, botId),
      forPlace: (userId, place) => discordRoutes.forPlace(userId, place),
      forBot: (userId, botId) => discordRoutes.forBot(userId, botId),
      check: (userId, route) => discordRoutes.check(userId, route),
      readCursors: (userId, botId) => readCursors(root, userId, botId),
      writeCursors: (userId, botId, cursors) => {
        if (gone) return;
        if (w.cursorsFail) throw new Error("the disk is full");
        writeCursors(root, userId, botId, cursors);
      },
      memberName: () => "Alice",
      deliver: (_userId, _route, text) => {
        if (gone) return false;
        if (w.agentTakes !== "yes") {
          w.notTaken++;
          if (w.agentTakes === "throws") throw new Error("queue full");
          return false;
        }
        const [head, body] = text.split(`${OPEN}\n`);
        const { messages } = JSON.parse(
          body.split("\n</messaging-data>")[0],
        ) as {
          messages: { channelId: string; text: string; context?: true }[];
        };
        w.got.push({
          in: messages[0].channelId,
          said: messages.map((m) => (m.context ? `(${m.text})` : m.text)),
          note: head.split("\n").includes(NOTE),
        });
        return true;
      },
    });
    const sup: DiscordSupervisor = createDiscordSupervisor({
      stateRoot: root,
      gatewayEntry: DISCORD_GATEWAY_ENTRY,
      bunPath: process.execPath,
      baseEnv: process.env,
      spawner: (spec) =>
        gatewayUrl ? spawnGateway(spec) : (child = new FakeChild()),
      clock,
      readRss: () => null,
      rest,
      gatewayUrl: gatewayUrl ?? "ws://127.0.0.1:9/",
      paused: () => w.paused,
      emitStatus: () => {},
      hooks: {
        onMessage: (userId, botId, msg) =>
          inbound.onMessage(userId, botId, msg),
        onReady: (userId, botId) => inbound.onReady(userId, botId),
        onGuild: (userId, botId, guildId) =>
          void inbound.onGuild(userId, botId, guildId),
        onThread: (userId, botId, guildId, threadId) =>
          void inbound.onThread(userId, botId, guildId, threadId),
        onBotRemoved: (userId, botId) => {
          inbound.dropBot(userId, botId);
          discordRoutes.removeBot(userId, botId);
        },
        onShutdown: () => inbound.flushAll(),
      },
    });
    let nonces = 0;
    const replies = createDiscordReplies({
      routes: discordRoutes,
      agent: (id) =>
        id === AGENT && w.agentLives
          ? { userId: MEMBER, name: "Helper" }
          : null,
      bot: (userId, botId) => sup.view(userId, botId),
      rest,
      asks: w.asks,
      sent: createSentIds("discord", (userId) =>
        openDiscordSentRing(root, userId),
      ),
      posted: createPostedStore({
        app: "discord",
        dir: (userId) => discordMemberDir(root, userId),
        hasRoute: (userId, routeId) =>
          discordRoutes.get(userId, routeId) !== null,
      }),
      tokenRefused: (userId, botId) => sup.tokenRefused(userId, botId),
      // No case here sends files (replies-files.test.ts does).
      probeFile: () => Promise.reject(new Error("no files in this rig")),
      copyFile: () => Promise.reject(new Error("no files in this rig")),
      filePath: () => {
        throw new Error("no files in this rig");
      },
      now: clock.now,
      newNonce: () => `nonce-${++nonces}`,
    });
    void sup.boot();
    const emit = (event: GatewayEvent) => {
      if (!child) throw new Error("no fake gateway child");
      child.emit(event);
    };
    const o = {
      sup,
      emit,
      // Discord's READY: a fresh session, with the servers that the bot is in
      // named and none of their lists here yet.
      ready: (guildIds: string[] = [GUILD]) =>
        emit({ ev: "ready", user: { id: BOT, name: "Office Bot" }, guildIds }),
      // The bot left the server.
      guildGone: () => emit({ ev: "guild-gone", guildId: GUILD }),
      // The agent's replies and changes, and the member's answers.
      replies,
      // Discord's GUILD_CREATE, with the active threads of GENERAL.
      guild: (threads: string[] = [], guild: DiscordGuildSeen = SERVER) =>
        emit({
          ev: "guild",
          guild,
          botRoleIds: [],
          threads: threads.map((id) => ({ id, parentId: GENERAL })),
        }),
      // A thread event; updated: THREAD_UPDATE.
      thread: (
        id: string,
        kind: "created" | "updated",
        parentId: string = GENERAL,
      ) =>
        emit({
          ev: "thread",
          guildId: GUILD,
          id,
          parentId,
          ...(kind === "updated" ? { updated: true as const } : {}),
        }),
      // The gateway event of a message.
      live: (msg: DiscordMessage) => emit(msg),
      // Somebody posts and the bot sees it live.
      say: (channelId: string, content: string, over: PostOptions = {}) => {
        const msg = w.post(channelId, content, over);
        emit(msg);
        return msg;
      },
      // READY, the server list, and the end of every read.
      async connect(threads: string[] = []) {
        o.ready();
        o.guild(threads);
        await settle();
      },
      async stop() {
        await sup.shutdown();
        gone = true;
        clock.clear();
      },
      crash() {
        gone = true;
        clock.clear();
      },
    };
    return o;
  }
  return w;
}

export type DiscordWorld = ReturnType<typeof discordWorld>;
export type DiscordOffice = ReturnType<DiscordWorld["open"]>;
