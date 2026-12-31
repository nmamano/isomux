// One Discord gateway child per connected bot (task 7fd44c30). The
// supervisor checks a token at connect, keeps the tokens, starts the
// children, follows their events, restarts them with a backoff, and keeps
// each bot's status and its servers and channels for the Integrations card.
//
//   exit after a fatal close (4004, 4014) - dead (token_invalid, intent_off),
//                 no restart until the member connects the bot again
//   any other exit - a failure: restart with a backoff; after
//                 DISCORD_MAX_FAILURES within DISCORD_FAILURE_WINDOW_MS, dead
//                 (crash_loop), and it keeps restarting every
//                 DISCORD_BACKOFF_MAX_MS; a ready heals it
// A child above DISCORD_RSS_LIMIT is killed, which counts as a failure.
// A 401 on a REST call (tokenRefused) is dead token_invalid too, and stops
// the child. Each dead state raises one page to the bot's member.
//
// While company sign-in pauses the member, no child runs and view() is null.
// The cursors stay, so the catch-up after it reads the messages of the pause.
//
// It runs from timers and child exits in the office server, where a throw
// ends the server: every callback has its own try/catch. Every text from a
// child, from REST or from an exception passes through redact() (each stored
// token in raw, URL-encoded and base64 form) before it reaches a log.

import { dirname } from "path";
import {
  DISCORD_BOTS_MAX,
  type DiscordBot,
  type DiscordBotReason,
  type DiscordConnectCode,
  type DiscordBotStatus,
  type DiscordChannelSeen,
  type DiscordGuildSeen,
  type DiscordRoute,
} from "../../shared/discord.ts";
import { assertMemberOpen, memberClosed } from "../member-removal.ts";
import { scrubPatterns, scrubText } from "../secret-proxy/scrub.ts";
import type { DiscordBotView } from "./inbound.ts";
import {
  GATEWAY_CLOSE,
  type DiscordMessage,
  type GatewayCommand,
  type GatewayEvent,
} from "./protocol.ts";
import type { DiscordRest } from "./rest.ts";
import {
  listDiscordMembers,
  readBots,
  removeCursors,
  removeDiscordMember,
  writeBots,
  type StoredBot,
} from "./store.ts";

export const DISCORD_RSS_LIMIT = 256 * 1024 * 1024;
export const DISCORD_RSS_SAMPLE_MS = 30_000;
export const DISCORD_MAX_FAILURES = 6;
export const DISCORD_FAILURE_WINDOW_MS = 30 * 60_000;
export const DISCORD_BACKOFF_FIRST_MS = 1_000;
export const DISCORD_BACKOFF_MAX_MS = 5 * 60_000;
export const DISCORD_GATEWAY_URL =
  "wss://gateway.discord.gg/?v=10&encoding=json";
// How long a stop waits for the child's exit before it kills it.
export const DISCORD_STOP_WAIT_MS = 5_000;
// The status pushes for a bot's new and removed servers go out as one.
export const DISCORD_GUILDS_PUSH_MS = 500;

export interface GatewayChild {
  readonly pid: number;
  send(cmd: GatewayCommand): void;
  kill(): void;
  onEvent(listener: (event: GatewayEvent) => void): void;
  onExit(listener: (code: number | null) => void): void;
}

// What the supervisor asks the spawner to start. The env is minimal (PATH,
// HOME, TZ, LANG): no office token, provider key or office variable.
export interface GatewaySpawnSpec {
  argv: string[];
  cwd: string;
  env: Record<string, string>;
}

export type GatewaySpawner = (spec: GatewaySpawnSpec) => GatewayChild;

export interface DiscordClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface DiscordHooks {
  onMessage(userId: string, botId: string, msg: DiscordMessage): void;
  // A fresh gateway session (not a resume): no server is known yet.
  onReady(userId: string, botId: string): void;
  // A server's channels and threads arrived: after each ready, after a
  // server outage, or when the bot joins one. The server's catch-up.
  onGuild(userId: string, botId: string, guildId: string): void;
  // An updated thread this session did not know: it came back from the
  // archive. The thread's catch-up.
  onThread(
    userId: string,
    botId: string,
    guildId: string,
    threadId: string,
  ): void;
  // The bot was disconnected or its member removed: its routes and pending
  // bursts go. The supervisor deletes its token and cursors itself.
  onBotRemoved(userId: string, botId: string): void;
  // The office stops, before the children are stopped.
  onShutdown(): void;
}

export interface DiscordSupervisorDeps {
  stateRoot: string;
  // The gateway entry (server/discord/gateway.ts) and the runtime that runs it.
  gatewayEntry: string;
  bunPath: string;
  // The server's environment; the child gets only its allowed keys.
  baseEnv: Record<string, string | undefined>;
  spawner: GatewaySpawner;
  clock: DiscordClock;
  readRss(pid: number): number | null;
  rest: Pick<DiscordRest, "me">;
  // The gateway URL a child connects to (DISCORD_GATEWAY_URL; a fake in tests).
  gatewayUrl: string;
  // The member's bots changed (status, a connect, a removal).
  emitStatus(userId: string, bots: DiscordBot[]): void;
  // A member's bot was disconnected, or all of them ended, and the stored
  // bots are written: DiscordHooks.onBotRemoved runs before that write.
  onBotsEnded?(userId: string): void;
  // A page to the bot's member when the bot goes dead (slice 2). The key is
  // stable per (member, bot, reason), so one dead state raises one page.
  pager?: DiscordPager;
  hooks?: DiscordHooks;
  // Company sign-in paused this member, now.
  paused(userId: string): boolean;
}

export interface DiscordPager {
  raise(userId: string, key: string, title: string, body: string): void;
}

export type DiscordConnectResult =
  | { ok: true; bot: DiscordBot }
  | { ok: false; status: 400 | 409; code: DiscordConnectCode; error: string };

export interface DiscordSupervisor {
  // Starts a child for each stored bot.
  boot(): Promise<void>;
  list(userId: string): DiscordBot[];
  // Checks the token (GET /users/@me): refused -> 400; not a bot -> 400; the
  // bot is another member's -> 409; DISCORD_BOTS_MAX -> 409. The same bot of
  // the same member: the token is replaced and the child restarted (it heals
  // a dead bot). A disconnect while the old child stops wins (409
  // disconnected); of two connects then, the last token wins. Throws
  // MemberClosedError for a member who is being removed.
  connect(userId: string, token: string): Promise<DiscordConnectResult>;
  // Stops the child and deletes the token. False when no such bot.
  disconnect(userId: string, botId: string): Promise<boolean>;
  // The member's pause begins: their children stop, and view() is null, so
  // nothing is delivered or sent. The tokens, routes and cursors stay. resume
  // starts them again. The last call wins, whatever a stop takes.
  pause(userId: string): void;
  resume(userId: string): void;
  // The operator signs the member out: all of their bots end now, in this
  // step, and a connect that waits does not land. The children stop after it.
  // `count`: what was stored, also when no record of it runs. `saved: false`:
  // the files stay, so it comes back at a restart. The member can connect
  // again at once. Never throws.
  endMember(userId: string): { count: number; saved: boolean };
  // The member was deleted: every bot stops and the directory goes.
  removeMember(userId: string): Promise<void>;
  shutdown(): Promise<void>;
  // The servers and channels the bot saw in this session. Null when the bot
  // is not the member's or has not connected yet, and while no server's list
  // came and one is awaited: [] says that the bot is in no server.
  guilds(userId: string, botId: string): DiscordGuildSeen[] | null;
  // The same for a bot whoever holds it (a bot is one member's).
  guildsOfBot(botId: string): DiscordGuildSeen[] | null;
  // Discord named the server at the session's start, and its list has not
  // come yet: the lists above do not have it.
  guildAwaited(botId: string, guildId: string): boolean;
  // The time (ms) of the newest message the bot saw in this run of the server,
  // in any channel. Undefined when none.
  lastMessageAt(userId: string, botId: string): number | undefined;
  // The live view of a bot for the inbound path.
  view(userId: string, botId: string): DiscordBotView | null;
  // The text with every stored token removed.
  redact(text: string): string;
  // Discord refused the bot's token on a REST call (401): the bot goes dead
  // token_invalid, its child stops with no restart, and one page is raised.
  // Idempotent with the gateway's own 4004 path.
  tokenRefused(userId: string, botId: string): void;
}

// The only environment keys a gateway child gets.
const CHILD_ENV_KEYS = ["PATH", "HOME", "TZ", "LANG"] as const;

interface ChildRecord {
  child: GatewayChild;
  // The code of the child's `closed` event; undefined when it exited
  // without one.
  closeCode: number | undefined;
  exited: boolean;
  // A pause or endMember stops it: its exit is no failure.
  ending: boolean;
  exitWaiters: (() => void)[];
  rssTimer: unknown;
}

interface GuildState {
  guild: DiscordGuildSeen;
  roleIds: string[];
  // Thread id -> the channel it belongs to.
  threads: Map<string, string>;
  // The threads the server listed, created or updated in this session. A
  // thread addThread put in `threads` alone was not read by the catch-up.
  known: Set<string>;
}

// What a bot record is for. Its child starts, and restarts after an exit,
// only while it runs.
type BotPhase =
  | { kind: "running" }
  // Dead with no restart until the member connects the bot again: Discord
  // refused the token on a REST call.
  | { kind: "halted" }
  // A connect of the same bot stops the old child to start one with this
  // token. `done`: that connect ended, or the bot was removed. A failed save is
  // a value: a rejection that no connect waits for would end the server.
  | {
      kind: "replacing";
      token: string;
      name: string;
      done: Promise<{ failed: unknown } | null>;
    }
  // A disconnect or the member's removal. Final: nothing brings it back.
  | { kind: "removed" };

interface BotRecord {
  userId: string;
  stored: StoredBot;
  status: DiscordBotStatus;
  // When the contact ended (DiscordBotStatus.since): from the first loss until
  // the bot is connected again. Null before the first contact, and after a
  // new token.
  lostAt: number | null;
  // The time of the newest message seen (lastMessageAt).
  newestMessageAt?: number;
  child: ChildRecord | null;
  restartTimer: unknown;
  // Failure times within DISCORD_FAILURE_WINDOW_MS.
  failures: number[];
  // The servers of the current session; null before its first ready.
  // "awaited": its ready named the server, and the server's list has not come.
  guilds: Map<string, GuildState | "awaited"> | null;
  // The status push that waits after a new or removed server.
  guildsPush: unknown;
  botUserId: string;
  phase: BotPhase;
}

// A server whose list came in this session.
function listedGuild(r: BotRecord, guildId: string): GuildState | undefined {
  const g = r.guilds?.get(guildId);
  return g === "awaited" ? undefined : g;
}

// Every such server; null before the session's ready, and while none came and
// one is awaited.
function seenGuilds(r: BotRecord): DiscordGuildSeen[] | null {
  if (!r.guilds) return null;
  const seen = [...r.guilds.values()].flatMap((g) =>
    g === "awaited" ? [] : [g.guild],
  );
  return seen.length === 0 && r.guilds.size > 0 ? null : seen;
}

const recordKey = (userId: string, botId: string) => `${userId}\n${botId}`;

const INTEGRATIONS_HINT = "To connect it again, open Integrations › Messages.";

// The page body's first sentence per reason, for the bot `name`.
const DEAD_TEXT: Record<DiscordBotReason, (name: string) => string> = {
  token_invalid: (name) => `Discord refused the token of the bot ${name}.`,
  intent_off: (name) =>
    `The bot ${name} needs the Message Content intent: turn it on in the Discord Developer Portal.`,
  crash_loop: (name) => `The connection of the bot ${name} kept failing.`,
};

export function createDiscordSupervisor(
  deps: DiscordSupervisorDeps,
): DiscordSupervisor {
  const { clock } = deps;
  const bots = new Map<string, BotRecord>();
  let patterns: string[] = [];
  let shuttingDown = false;
  // The members whose bridge does not run: from the boot, then from pause and
  // resume alone. What acts for a member asks isPaused, which is also right
  // before pause is called.
  const paused = new Set<string>();
  const isPaused = (userId: string) =>
    paused.has(userId) || deps.paused(userId);
  // Bumped by endMember: a connect that waits for the token check stops.
  const ends = new Map<string, number>();
  // The children that endMember stops, until each one ended: their records are
  // out of the map.
  const stopping = new Set<Promise<void>>();

  const redact = (text: string) => scrubText(text, patterns);

  function refreshPatterns(): void {
    patterns = scrubPatterns([...bots.values()].map((r) => r.stored.token));
  }

  // Every callback runs in the office server: a throw is logged, redacted.
  function guard(what: string, run: () => void): void {
    try {
      run();
    } catch (err) {
      console.error(`[discord] ${what} failed: ${redact(String(err))}`);
    }
  }

  const botOf = (r: BotRecord): DiscordBot => ({
    id: r.stored.id,
    name: r.stored.name,
    addedAt: r.stored.addedAt,
    status: r.status,
  });

  function membersBots(userId: string): BotRecord[] {
    return [...bots.values()].filter((r) => r.userId === userId);
  }

  function emit(userId: string): void {
    guard("a Discord status push", () =>
      deps.emitStatus(userId, membersBots(userId).map(botOf)),
    );
  }

  function botsEnded(userId: string): void {
    guard("the end of a member's bots", () => deps.onBotsEnded?.(userId));
  }

  // Adds `since` to a status that has it: the one place that keeps the time.
  function setStatus(r: BotRecord, status: DiscordBotStatus): void {
    if (status.state === "connected") r.lostAt = null;
    else if (r.status.state === "connected") r.lostAt = clock.now();
    r.status =
      status.state === "connected" || r.lostAt === null
        ? status
        : { ...status, since: r.lostAt };
    emit(r.userId);
  }

  // A server came or went: one push DISCORD_GUILDS_PUSH_MS after the first of
  // them, for the pages that show the servers.
  function pushGuilds(r: BotRecord): void {
    r.guildsPush ??= clock.setTimeout(() => {
      r.guildsPush = null;
      emit(r.userId);
    }, DISCORD_GUILDS_PUSH_MS);
  }

  function dropGuildsPush(r: BotRecord): void {
    clock.clearTimeout(r.guildsPush);
    r.guildsPush = null;
  }

  // The bot goes dead for `reason`, with one page per dead state: a bot
  // that is dead for this reason already raises none.
  function die(r: BotRecord, reason: DiscordBotReason): void {
    const again = r.status.state === "dead" && r.status.reason === reason;
    setStatus(r, { state: "dead", reason });
    if (again) return;
    const pager = deps.pager;
    if (!pager) return;
    try {
      pager.raise(
        r.userId,
        `discord:${r.userId}:${r.stored.id}:${reason}`,
        "Discord bot stopped",
        `${DEAD_TEXT[reason](JSON.stringify(r.stored.name))} ${INTEGRATIONS_HINT}`,
      );
    } catch {
      console.error("[discord] a Discord page was not raised");
    }
  }

  function hook(what: string, run: (hooks: DiscordHooks) => void): void {
    const hooks = deps.hooks;
    if (hooks) guard(what, () => run(hooks));
  }

  function childEnv(): Record<string, string> {
    const env: Record<string, string> = {};
    for (const key of CHILD_ENV_KEYS) {
      const value = deps.baseEnv[key];
      if (value !== undefined) env[key] = value;
    }
    return env;
  }

  function start(r: BotRecord): void {
    if (r.phase.kind !== "running" || shuttingDown || r.child) return;
    if (paused.has(r.userId)) return;
    let child: GatewayChild;
    try {
      child = deps.spawner({
        argv: [deps.bunPath, deps.gatewayEntry],
        cwd: dirname(deps.gatewayEntry),
        env: childEnv(),
      });
    } catch (err) {
      console.error(
        `[discord] a gateway child did not start: ${redact(String(err))}`,
      );
      fail(r);
      return;
    }
    const rec: ChildRecord = {
      child,
      closeCode: undefined,
      exited: false,
      ending: false,
      exitWaiters: [],
      rssTimer: null,
    };
    r.child = rec;
    r.guilds = null;
    dropGuildsPush(r);
    child.onEvent((event) =>
      guard("a gateway event", () => onEvent(r, rec, event)),
    );
    child.onExit((code) => guard("a gateway exit", () => onExit(r, rec, code)));
    child.send({ op: "start", token: r.stored.token, url: deps.gatewayUrl });
    sampleRss(r, rec);
  }

  function sampleRss(r: BotRecord, rec: ChildRecord): void {
    rec.rssTimer = clock.setTimeout(() => {
      guard("a memory check", () => {
        if (rec.exited) return;
        const rss = deps.readRss(rec.child.pid);
        if (rss !== null && rss > DISCORD_RSS_LIMIT) {
          console.warn("[discord] a gateway child used too much memory");
          rec.child.kill();
          return;
        }
        sampleRss(r, rec);
      });
    }, DISCORD_RSS_SAMPLE_MS);
  }

  function onEvent(r: BotRecord, rec: ChildRecord, event: GatewayEvent): void {
    if (r.child !== rec || rec.ending) return;
    switch (event.ev) {
      case "ready":
        r.botUserId = event.user.id;
        r.guilds = new Map(event.guildIds.map((id) => [id, "awaited"]));
        dropGuildsPush(r);
        r.failures = [];
        if (event.user.name !== r.stored.name) {
          r.stored = { ...r.stored, name: event.user.name };
          saveBot(r);
        }
        setStatus(r, { state: "connected" });
        hook("a new session", (h) => h.onReady(r.userId, r.stored.id));
        return;
      case "resumed":
        r.failures = [];
        if (r.status.state !== "connected")
          setStatus(r, { state: "connected" });
        return;
      case "lost":
        // The child tries again by itself. A dead bot stays dead.
        if (r.status.state === "connected")
          setStatus(r, { state: "connecting" });
        return;
      case "guild": {
        if (!r.guilds) return;
        // After a server outage the session already has the server.
        const had = listedGuild(r, event.guild.id);
        const threads = had?.threads ?? new Map<string, string>();
        const known = had?.known ?? new Set<string>();
        for (const t of event.threads) {
          threads.set(t.id, t.parentId);
          known.add(t.id);
        }
        r.guilds.set(event.guild.id, {
          guild: event.guild,
          roleIds: event.botRoleIds,
          threads,
          known,
        });
        if (!had) pushGuilds(r);
        hook("the catch-up", (h) =>
          h.onGuild(r.userId, r.stored.id, event.guild.id),
        );
        return;
      }
      case "guild-gone":
        if (r.guilds?.delete(event.guildId)) pushGuilds(r);
        return;
      case "channel": {
        const g = listedGuild(r, event.guildId);
        if (!g) return;
        const channels = g.guild.channels.filter(
          (c) => c.id !== event.channel.id,
        );
        const at = g.guild.channels.findIndex((c) => c.id === event.channel.id);
        if (at >= 0) channels.splice(at, 0, event.channel);
        else channels.push(event.channel);
        g.guild = { ...g.guild, channels };
        return;
      }
      case "channel-gone": {
        const g = listedGuild(r, event.guildId);
        if (!g) return;
        g.guild = {
          ...g.guild,
          channels: g.guild.channels.filter((c) => c.id !== event.channelId),
        };
        return;
      }
      case "thread": {
        const g = listedGuild(r, event.guildId);
        if (!g) return;
        g.threads.set(event.id, event.parentId);
        const back = event.updated === true && !g.known.has(event.id);
        g.known.add(event.id);
        if (back)
          hook("a thread's catch-up", (h) =>
            h.onThread(r.userId, r.stored.id, event.guildId, event.id),
          );
        return;
      }
      case "thread-gone": {
        const g = listedGuild(r, event.guildId);
        g?.threads.delete(event.id);
        g?.known.delete(event.id);
        return;
      }
      case "closed":
        rec.closeCode = event.code;
        return;
      case "log":
        console.log(`[discord] ${redact(event.text)}`);
        return;
      case "message":
        r.newestMessageAt = Math.max(event.ts, r.newestMessageAt ?? event.ts);
        hook("a Discord message", (h) =>
          h.onMessage(r.userId, r.stored.id, event),
        );
        return;
    }
  }

  function onExit(r: BotRecord, rec: ChildRecord, code: number | null): void {
    rec.exited = true;
    clock.clearTimeout(rec.rssTimer);
    for (const w of rec.exitWaiters.splice(0)) guard("a stop", w);
    if (r.child !== rec) return;
    r.child = null;
    if (r.phase.kind !== "running" || shuttingDown) return;
    void code;
    if (rec.ending) {
      // The pause can be over by now.
      start(r);
      return;
    }
    if (rec.closeCode === GATEWAY_CLOSE.authenticationFailed) {
      die(r, "token_invalid");
      return;
    }
    if (rec.closeCode === GATEWAY_CLOSE.disallowedIntents) {
      die(r, "intent_off");
      return;
    }
    fail(r);
  }

  // A failure: restart with a backoff; too many in the window is dead, and
  // it keeps trying at the longest backoff.
  function fail(r: BotRecord): void {
    if (r.phase.kind !== "running" || shuttingDown) return;
    const now = clock.now();
    r.failures = r.failures.filter((t) => now - t < DISCORD_FAILURE_WINDOW_MS);
    r.failures.push(now);
    let wait: number;
    if (r.failures.length >= DISCORD_MAX_FAILURES) {
      if (r.status.state !== "dead") die(r, "crash_loop");
      wait = DISCORD_BACKOFF_MAX_MS;
    } else {
      if (r.status.state !== "connecting")
        setStatus(r, { state: "connecting" });
      wait = Math.min(
        DISCORD_BACKOFF_MAX_MS,
        DISCORD_BACKOFF_FIRST_MS * 2 ** (r.failures.length - 1),
      );
    }
    clock.clearTimeout(r.restartTimer);
    r.restartTimer = clock.setTimeout(() => {
      r.restartTimer = null;
      guard("a gateway restart", () => start(r));
    }, wait);
  }

  // Asks the child to stop, and kills it after DISCORD_STOP_WAIT_MS.
  function stopChild(r: BotRecord): Promise<void> {
    clock.clearTimeout(r.restartTimer);
    r.restartTimer = null;
    dropGuildsPush(r);
    const rec = r.child;
    if (!rec || rec.exited) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const timer = clock.setTimeout(() => {
        guard("a kill", () => rec.child.kill());
      }, DISCORD_STOP_WAIT_MS);
      rec.exitWaiters.push(() => {
        clock.clearTimeout(timer);
        resolve();
      });
      try {
        rec.child.send({ op: "stop" });
      } catch {
        rec.child.kill();
      }
    });
  }

  function saveBot(r: BotRecord): void {
    const stored = readBots(deps.stateRoot, r.userId).filter(
      (b) => b.id !== r.stored.id,
    );
    writeBots(deps.stateRoot, r.userId, [...stored, r.stored]);
  }

  function track(userId: string, stored: StoredBot): BotRecord {
    const r: BotRecord = {
      userId,
      stored,
      status: { state: "connecting" },
      lostAt: null,
      child: null,
      restartTimer: null,
      failures: [],
      guilds: null,
      guildsPush: null,
      botUserId: stored.id,
      phase: { kind: "running" },
    };
    bots.set(recordKey(userId, stored.id), r);
    refreshPatterns();
    return r;
  }

  // Takes the bot out of the map. False when endMember did it already: the map
  // can hold a new record of the same bot by now.
  function dropRecord(r: BotRecord): boolean {
    const key = recordKey(r.userId, r.stored.id);
    if (bots.get(key) !== r) return false;
    bots.delete(key);
    refreshPatterns();
    hook("a bot removal", (h) => h.onBotRemoved(r.userId, r.stored.id));
    return true;
  }

  async function removeRecord(r: BotRecord): Promise<boolean> {
    r.phase = { kind: "removed" };
    await stopChild(r);
    return dropRecord(r);
  }

  function endRecord(r: BotRecord): void {
    r.phase = { kind: "removed" };
    if (r.child) r.child.ending = true;
    dropRecord(r);
    const stop = stopChild(r)
      .catch(() =>
        console.error("[discord] the child of an ended bot did not stop"),
      )
      .finally(() => stopping.delete(stop));
    stopping.add(stop);
  }

  // The same bot again: a new token, and a new child once the old one ended.
  // The first connect does it; one that comes meanwhile gives its token and
  // waits for it. Both throw when the save failed. The caller reads the phase
  // after it.
  async function replaceToken(
    r: BotRecord,
    token: string,
    name: string,
  ): Promise<void> {
    if (r.phase.kind === "replacing") {
      r.phase.token = token;
      r.phase.name = name;
      const outcome = await r.phase.done;
      if (outcome) throw outcome.failed;
      return;
    }
    const before = r.phase;
    // The old bot goes on as it was, with the old token.
    const goOn = () => {
      r.phase = before;
      if (before.kind === "running") setStatus(r, { state: "connecting" });
      start(r);
    };
    const done = Promise.withResolvers<{ failed: unknown } | null>();
    const phase: BotPhase = {
      kind: "replacing",
      token,
      name,
      done: done.promise,
    };
    r.phase = phase;
    try {
      await stopChild(r);
      // A disconnect or the member's removal took the bot meanwhile.
      if (r.phase !== phase) return;
      r.child = null;
      const old = r.stored;
      // The removal can still be refused before it comes to the bots.
      if (memberClosed(r.userId)) {
        goOn();
        return;
      }
      if (isPaused(r.userId)) {
        r.phase = before;
        // For a pause that ends before pause() is called: no resume comes.
        start(r);
        return;
      }
      try {
        r.stored = { ...old, token: phase.token, name: phase.name };
        saveBot(r);
      } catch (error) {
        r.stored = old;
        goOn();
        done.resolve({ failed: error });
        throw error;
      }
      r.phase = { kind: "running" };
      r.failures = [];
      refreshPatterns();
      r.status = { state: "connecting" };
      r.lostAt = null;
      setStatus(r, r.status);
      start(r);
    } finally {
      // After a failed save it is resolved already, and this does nothing.
      done.resolve(null);
    }
  }

  function textChannels(g: GuildState | undefined, route: DiscordRoute) {
    if (!g) return [];
    const text = g.guild.channels.filter((c) => c.kind === "text");
    if (route.scope === "server") return text.map((c) => c.id);
    if (route.scope === "category")
      return text.filter((c) => c.parentId === route.targetId).map((c) => c.id);
    return text.some((c) => c.id === route.targetId) ? [route.targetId] : [];
  }

  function makeView(r: BotRecord): DiscordBotView {
    const listed = (guildId: string) => listedGuild(r, guildId);
    return {
      userId: r.userId,
      botUserId: r.botUserId,
      botName: r.stored.name,
      token: r.stored.token,
      awaiting: (guildId) => r.guilds?.get(guildId) === "awaited",
      roleIds: (guildId) => listed(guildId)?.roleIds ?? [],
      place(guildId, channelId) {
        const g = listed(guildId);
        if (!g) return null;
        const find = (id: string): DiscordChannelSeen | undefined =>
          g.guild.channels.find((c) => c.id === id);
        const parent = g.threads.get(channelId);
        const channel = find(parent ?? channelId);
        if (!channel || channel.kind === "category") return null;
        return {
          botId: r.stored.id,
          guildId,
          channelId: channel.id,
          categoryId: channel.parentId,
          channelName: channel.name,
        };
      },
      textChannels: (route) => textChannels(listed(route.guildId), route),
      threads: (guildId) => [...(listed(guildId)?.threads.keys() ?? [])],
      addThread(guildId, threadId, parentId) {
        listed(guildId)?.threads.set(threadId, parentId);
      },
      kindOf: (guildId, channelId) =>
        listed(guildId)?.guild.channels.find((c) => c.id === channelId)?.kind ??
        null,
    };
  }

  // A connect that the pause of the member overtook: the stored bot stays.
  const PAUSED: DiscordConnectResult = {
    ok: false,
    status: 409,
    code: "disconnected",
    error: "company sign-in paused the member",
  };
  // One that a disconnect or endMember overtook.
  const DISCONNECTED: DiscordConnectResult = {
    ok: false,
    status: 409,
    code: "disconnected",
    error: "the bot was disconnected",
  };

  return {
    async boot() {
      for (const userId of listDiscordMembers(deps.stateRoot)) {
        if (deps.paused(userId)) paused.add(userId);
        for (const stored of readBots(deps.stateRoot, userId))
          if (!bots.has(recordKey(userId, stored.id))) track(userId, stored);
      }
      for (const r of bots.values()) guard("a gateway start", () => start(r));
    },

    list: (userId) => membersBots(userId).map(botOf),

    async connect(userId, token) {
      if (typeof token !== "string" || token.trim() === "")
        return {
          ok: false,
          status: 400,
          code: "token_refused",
          error: "token is required",
        };
      token = token.trim();
      const before = ends.get(userId);
      const me = await deps.rest.me(token);
      // The removal can have dropped the member's bots meanwhile.
      assertMemberOpen(userId);
      if (ends.get(userId) !== before) return DISCONNECTED;
      if (!me.ok)
        return {
          ok: false,
          status: 400,
          code: me.reason === "unauthorized" ? "token_refused" : "check_failed",
          error:
            me.reason === "unauthorized"
              ? "Discord refused this token"
              : "Discord could not check this token; try again",
        };
      if (!me.bot)
        return {
          ok: false,
          status: 400,
          code: "not_a_bot",
          error: "this is not a bot token",
        };
      if (isPaused(userId)) return PAUSED;
      const others = [...bots.values()].find(
        (r) => r.stored.id === me.id && r.userId !== userId,
      );
      if (others)
        return {
          ok: false,
          status: 409,
          code: "bot_taken",
          error: "another member has connected this bot",
        };
      const existing = bots.get(recordKey(userId, me.id));
      if (existing) {
        if (existing.phase.kind !== "removed")
          await replaceToken(existing, token, me.name);
        assertMemberOpen(userId);
        if (existing.phase.kind === "removed") return DISCONNECTED;
        if (isPaused(userId)) return PAUSED;
        return { ok: true, bot: botOf(existing) };
      }
      if (membersBots(userId).length >= DISCORD_BOTS_MAX)
        return {
          ok: false,
          status: 409,
          code: "bots_max",
          error: `at most ${DISCORD_BOTS_MAX} bots`,
        };
      const r = track(userId, {
        id: me.id,
        name: me.name,
        token,
        addedAt: clock.now(),
      });
      saveBot(r);
      emit(userId);
      start(r);
      return { ok: true, bot: botOf(r) };
    },

    async disconnect(userId, botId) {
      const r = bots.get(recordKey(userId, botId));
      if (!r) return false;
      // endMember came meanwhile: the files are gone, or a newer bot's.
      if (!(await removeRecord(r))) return true;
      writeBots(
        deps.stateRoot,
        userId,
        readBots(deps.stateRoot, userId).filter((b) => b.id !== botId),
      );
      removeCursors(deps.stateRoot, userId, botId);
      emit(userId);
      botsEnded(userId);
      return true;
    },

    pause(userId) {
      if (paused.has(userId)) return;
      paused.add(userId);
      for (const r of membersBots(userId)) {
        if (r.status.state === "connected")
          setStatus(r, { state: "connecting" });
        if (r.child) r.child.ending = true;
        stopChild(r).catch(() =>
          console.error("[discord] the child of a paused bot did not stop"),
        );
      }
    },

    resume(userId) {
      if (!paused.delete(userId)) return;
      for (const r of membersBots(userId)) {
        // Dead for a reason that only a new connect ends.
        if (r.status.state === "dead" && r.status.reason !== "crash_loop")
          continue;
        guard("a gateway start", () => start(r));
      }
    },

    endMember(userId) {
      ends.set(userId, (ends.get(userId) ?? 0) + 1);
      const count = readBots(deps.stateRoot, userId).length;
      for (const r of membersBots(userId))
        guard("the end of a bot", () => endRecord(r));
      let saved = true;
      try {
        removeDiscordMember(deps.stateRoot, userId);
      } catch {
        saved = false;
        console.error("[discord] a member's Discord directory was not removed");
      }
      emit(userId);
      botsEnded(userId);
      return { count, saved };
    },

    async removeMember(userId) {
      await Promise.all(membersBots(userId).map((r) => removeRecord(r)));
      try {
        removeDiscordMember(deps.stateRoot, userId);
      } catch {
        console.error("[discord] a member's Discord directory was not removed");
      }
    },

    async shutdown() {
      hook("the shutdown", (h) => h.onShutdown());
      shuttingDown = true;
      await Promise.all([
        ...stopping,
        ...[...bots.values()].map((r) => stopChild(r)),
      ]);
    },

    guilds(userId, botId) {
      const r = bots.get(recordKey(userId, botId));
      return r ? seenGuilds(r) : null;
    },

    guildsOfBot(botId) {
      const r = [...bots.values()].find((b) => b.stored.id === botId);
      return r ? seenGuilds(r) : null;
    },

    guildAwaited: (botId, guildId) =>
      [...bots.values()]
        .find((b) => b.stored.id === botId)
        ?.guilds?.get(guildId) === "awaited",

    lastMessageAt: (userId, botId) =>
      bots.get(recordKey(userId, botId))?.newestMessageAt,

    view(userId, botId) {
      const r = bots.get(recordKey(userId, botId));
      return r?.guilds && !isPaused(userId) ? makeView(r) : null;
    },

    redact,

    tokenRefused(userId, botId) {
      guard("a refused token", () => {
        const r = bots.get(recordKey(userId, botId));
        if (!r || shuttingDown) return;
        if (r.phase.kind === "removed" || r.phase.kind === "replacing") return;
        r.phase = { kind: "halted" };
        die(r, "token_invalid");
        void stopChild(r);
      });
    },
  };
}
