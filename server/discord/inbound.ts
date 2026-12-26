// Discord messages from routed channels to agents (task 7fd44c30).
//
// A message goes to the most specific live route of the bot that saw it
// (routes.ts forPlace; a thread counts as its parent channel). It is dropped
// when it is the bot's own, when its type is not DEFAULT (0) or REPLY (19),
// when a bot or a webhook wrote it and the route has no includeBots, or when
// its id is not above the channel's cursor: the larger of the stored cursor,
// the route's creation time and DISCORD_MAX_AGE_MS ago (snowflakes compared
// as BigInt). On a route with trigger "mention", a message that neither
// mentions the bot (user or managed role) nor replies to it is context: it
// goes with the next delivery, never alone, at most DISCORD_CONTEXT_MAX.
//
// Messages that count, in one channel or thread, make one delivery
// DISCORD_BURST_QUIET_MS after the last, or DISCORD_BURST_MAX_MS after the
// first, sorted by id. A message already waiting is not added twice. At the
// delivery the cursor moves to the highest delivered id.
//
// Catch-up (onGuild): Discord sends "ready" first, and the channels and
// active threads of each server after it. When a server's list arrives, each
// text channel and thread a live route covers is read over REST, newest first,
// at most DISCORD_CATCHUP_PAGES pages, back to the cursor, and fed through the
// same path oldest first. A thread that comes back from the archive is read
// then (onThread). A message between "ready" and the list has no known place
// and is dropped live: the read finds it. While a channel's own catch-up runs
// its burst does not flush, also not at the office stop, so a live message
// cannot move the cursor past a message read late. A new session ends a
// catch-up that still runs: it feeds and reads nothing more. A 429 waits and
// tries again (rest.ts).
//
// The note: when a read failed, or the page cap or the age limit left out
// messages that count, the channel's next delivery says so. A delivery that is
// not made hands its note on, and a later complete read takes it away.
//
// Seen: messages that never go out (chatter on a "mention" route) must not be
// read again at each restart. take() records a channel's newest id once its
// place and a live route are found. A new session (onReady) and the office
// stop (flushAll) move the cursor up to it, or to just below the oldest line
// that still waits, in one write per bot. The cursor stays when the channel is
// held, has a note, or lost a line without a delivery since its last move.
//
// Slice 2: each line carries the channel or thread it was posted in and its
// id, which a reply names (channelId, replyTo). A route that is not a channel
// route on a text channel needs that channelId, and its head says so. On a
// route with react, after a delivery the agent took, the bot reacts 👀 to
// the newest DISCORD_REACTIONS_MAX lines that counted, one at a time; a
// failure stops them with one log line and never touches the delivery.

import type { PolicyFailure } from "../policy/core.ts";
import { authorAllowed, echoAllowed } from "../policy/senders.ts";
import { formatMessagingSenderPrefix } from "../../shared/identity.ts";
import {
  DISCORD_APP,
  compareSnowflakes,
  isSnowflake,
  maxSnowflake,
  snowflakeFromTime,
  type DiscordChannelKind,
  type DiscordRoute,
  type DiscordRouteDead,
} from "../../shared/discord.ts";
import { buildDiscordBlock, type DiscordBlockLine } from "./block.ts";
import type { DiscordMessage } from "./protocol.ts";
import type { DiscordRest } from "./rest.ts";
import type { DiscordMessagePlace } from "./routes.ts";
import type { DiscordClock } from "./supervisor.ts";

export const DISCORD_BURST_QUIET_MS = 5_000;
export const DISCORD_BURST_MAX_MS = 30_000;
export const DISCORD_CONTEXT_MAX = 10;
export const DISCORD_MAX_AGE_MS = 24 * 60 * 60_000;
export const DISCORD_CATCHUP_PAGES = 3;
export const DISCORD_CATCHUP_PAGE_SIZE = 100;
export const DISCORD_REACTIONS_MAX = 10;
export const DISCORD_REACTION = "👀";

// What the inbound path knows of a bot from its gateway session.
export interface DiscordBotView {
  userId: string;
  // The bot's Discord user id and name.
  botUserId: string;
  botName: string;
  token: string;
  // Discord named this server at the session's start, and its channels have
  // not come yet: place() and the lists below know nothing of it.
  awaiting(guildId: string): boolean;
  // The bot's managed roles in a guild.
  roleIds(guildId: string): string[];
  // Where a channel or thread sits: its channel (the parent for a thread),
  // that channel's category and name. Null when the bot does not know it.
  place(
    guildId: string,
    channelId: string,
  ): (DiscordMessagePlace & { channelName: string }) | null;
  // The kind of a channel the bot sees (not a thread); null when unknown.
  kindOf(guildId: string, channelId: string): DiscordChannelKind | null;
  // The text channels a route covers (a channel route: its channel when it
  // is text; a category: its text channels; a server: every text channel).
  textChannels(route: DiscordRoute): string[];
  // The threads of a server the bot knows, covered by a route or not.
  threads(guildId: string): string[];
  // Records a thread the gateway did not list (an archived one, looked up
  // over REST), as a thread event would. No-op for an unknown guild.
  addThread(guildId: string, threadId: string, parentId: string): void;
}

export interface DiscordInboundDeps {
  clock: DiscordClock;
  rest: DiscordRest;
  // The bot's view, or null when it is not connected (or not this member's).
  bot(userId: string, botId: string): DiscordBotView | null;
  forPlace(userId: string, place: DiscordMessagePlace): DiscordRoute | null;
  forBot(userId: string, botId: string): DiscordRoute[];
  // Not null (dead, or a failure of the policy core): the delivery is
  // skipped, and the pending burst, already taken, is dropped.
  check(
    userId: string,
    route: DiscordRoute,
  ): DiscordRouteDead | null | PolicyFailure;
  // Each bot's own cursors, by channel or thread id.
  readCursors(userId: string, botId: string): Record<string, string>;
  writeCursors(
    userId: string,
    botId: string,
    cursors: Record<string, string>,
  ): void;
  memberName(userId: string): string;
  // Queues the text to the route's agent; false when the agent refused it.
  deliver(userId: string, route: DiscordRoute, text: string): boolean;
}

export interface DiscordInbound {
  onMessage(userId: string, botId: string, msg: DiscordMessage): void;
  // A fresh gateway session: the catch-ups that run feed nothing more, and
  // the cursors move over what was seen live. Reads nothing.
  onReady(userId: string, botId: string): void;
  // A server's list arrived: catches up its covered text channels and
  // threads. The holds are taken before it returns. Never rejects.
  onGuild(userId: string, botId: string, guildId: string): Promise<void>;
  // A thread came back from the archive: catches it up when a live route
  // covers it. Never rejects.
  onThread(
    userId: string,
    botId: string,
    guildId: string,
    threadId: string,
  ): Promise<void>;
  // The office stops: every pending burst that no catch-up holds is
  // delivered now, and the cursors move over what was seen.
  flushAll(): void;
  // The bot is gone: its pending bursts are dropped.
  dropBot(userId: string, botId: string): void;
}

// Discord's message types that carry a member's text: DEFAULT and REPLY.
const TEXT_TYPES = new Set([0, 19]);

interface PendingLine {
  id: string;
  line: DiscordBlockLine;
}

// One channel's or thread's lines since its last delivery.
interface Pending {
  userId: string;
  botId: string;
  guildId: string;
  // The id the messages were posted in: the cursor key.
  channelId: string;
  lines: PendingLine[];
  ids: Set<string>;
  // Set from the first line that counts until the delivery.
  firstAt: number | null;
  quietTimer: unknown;
  maxTimer: unknown;
  // Catch-ups running for this channel: no delivery meanwhile.
  holds: number;
  // The next delivery says that messages went unread.
  gap: boolean;
}

export function createDiscordInbound(deps: DiscordInboundDeps): DiscordInbound {
  const { clock } = deps;
  const pending = new Map<string, Pending>();
  // Bumped by onReady and dropBot, so a catch-up that runs on stops.
  const gens = new Map<string, number>();
  // The newest id seen per channel in this session (the header, "Seen").
  const seen = new Map<
    string,
    { userId: string; botId: string; channelId: string; id: string }
  >();
  // Channels that lost a line without a delivery since their cursor moved.
  const undelivered = new Set<string>();
  const botKey = (userId: string, botId: string) => `${userId}\n${botId}`;
  const keyOf = (userId: string, botId: string, channelId: string) =>
    `${userId}\n${botId}\n${channelId}`;

  function pendingFor(
    userId: string,
    botId: string,
    guildId: string,
    channelId: string,
  ): Pending {
    const key = keyOf(userId, botId, channelId);
    let p = pending.get(key);
    if (!p) {
      p = {
        userId,
        botId,
        guildId,
        channelId,
        lines: [],
        ids: new Set(),
        firstAt: null,
        quietTimer: null,
        maxTimer: null,
        holds: 0,
        gap: false,
      };
      pending.set(key, p);
    }
    return p;
  }

  function clearTimers(p: Pending): void {
    clock.clearTimeout(p.quietTimer);
    clock.clearTimeout(p.maxTimer);
    p.quietTimer = null;
    p.maxTimer = null;
  }

  // The ids below the floors: the stored cursor of the channel, the route's
  // creation and the age limit. Each a snowflake compared as BigInt.
  function floors(
    userId: string,
    botId: string,
    channelId: string,
    route: DiscordRoute,
  ) {
    const stored = deps.readCursors(userId, botId)[channelId];
    const created = (snowflakeFromTime(route.createdAt) - 1n).toString();
    const aged = (
      snowflakeFromTime(clock.now() - DISCORD_MAX_AGE_MS) - 1n
    ).toString();
    const cursor =
      stored && isSnowflake(stored) ? maxSnowflake(stored, created) : created;
    return { cursor, all: maxSnowflake(cursor, aged) };
  }

  // One reaction at a time, after the delivery. The first failure ends
  // them with one log line that carries no error text (it may hold the
  // token).
  async function react(
    token: string,
    channelId: string,
    messageIds: string[],
  ): Promise<void> {
    for (const messageId of messageIds) {
      let failed: string | null = null;
      try {
        const res = await deps.rest.addReaction(
          token,
          channelId,
          messageId,
          DISCORD_REACTION,
        );
        if (!res.ok) failed = res.reason;
      } catch {
        failed = "error";
      }
      if (failed !== null) {
        console.warn(`[discord] a reaction was not added (${failed})`);
        return;
      }
    }
  }

  function schedule(key: string, p: Pending): void {
    if (p.firstAt === null) {
      p.firstAt = clock.now();
      p.maxTimer = clock.setTimeout(() => flush(key), DISCORD_BURST_MAX_MS);
    }
    clock.clearTimeout(p.quietTimer);
    p.quietTimer = clock.setTimeout(() => flush(key), DISCORD_BURST_QUIET_MS);
  }

  // Where a message goes: its live route, whether its author may reach it,
  // and whether it counts (wakes the agent). Null when it reaches no route.
  function judge(
    userId: string,
    botId: string,
    view: DiscordBotView,
    msg: DiscordMessage,
  ) {
    // sender.echo: the bot's own message never reaches the agent; a failure
    // of the policy core drops it too.
    if (echoAllowed(msg.author.id === view.botUserId) !== true) return null;
    if (!TEXT_TYPES.has(msg.type)) return null;
    if (!isSnowflake(msg.id)) return null;
    const where = view.place(msg.guildId, msg.channelId);
    if (!where) return null;
    const { channelName, ...place } = where;
    const route = deps.forPlace(userId, { ...place, botId });
    if (!route) return null;
    // sender.author: a bot or a webhook only on a route with includeBots.
    const allowed = authorAllowed(
      msg.author.bot || !!msg.webhook,
      route.includeBots === true,
    );
    const counted =
      allowed && (route.trigger === "all" || msg.mentionsBot || msg.replyToBot);
    return { route, channelName, allowed, counted };
  }

  function take(userId: string, botId: string, msg: DiscordMessage): void {
    const view = deps.bot(userId, botId);
    if (!view) return;
    const judged = judge(userId, botId, view, msg);
    if (!judged) return;
    const { route, channelName, allowed, counted } = judged;
    const key = keyOf(userId, botId, msg.channelId);
    const newest = seen.get(key)?.id;
    seen.set(key, {
      userId,
      botId,
      channelId: msg.channelId,
      id: newest ? maxSnowflake(newest, msg.id) : msg.id,
    });
    if (!allowed) return;
    if (
      compareSnowflakes(
        msg.id,
        floors(userId, botId, msg.channelId, route).all,
      ) <= 0
    )
      return;
    const p = pendingFor(userId, botId, msg.guildId, msg.channelId);
    if (p.ids.has(msg.id)) return;
    p.ids.add(msg.id);
    p.lines.push({
      id: msg.id,
      line: {
        from: msg.author.name,
        authorId: msg.author.id,
        channel: channelName,
        channelId: msg.channelId,
        messageId: msg.id,
        link: `https://discord.com/channels/${msg.guildId}/${msg.channelId}/${msg.id}`,
        text: msg.content,
        attachments: msg.attachments,
        ...(counted ? {} : { context: true as const }),
      },
    });
    if (!counted) {
      // Context alone waits for the next line that counts; the cap keeps
      // memory bounded meanwhile.
      const context = p.lines.filter((l) => l.line.context);
      if (context.length > DISCORD_CONTEXT_MAX) {
        const oldest = context.reduce((a, b) =>
          compareSnowflakes(a.id, b.id) <= 0 ? a : b,
        );
        p.lines.splice(p.lines.indexOf(oldest), 1);
        p.ids.delete(oldest.id);
      }
      return;
    }
    schedule(key, p);
  }

  function flush(key: string): void {
    const p = pending.get(key);
    if (!p) return;
    clearTimers(p);
    if (p.holds > 0) return;
    let delivered = false;
    try {
      if (!p.lines.some((l) => !l.line.context)) {
        // Nothing counts: the context waits for the next line that does.
        p.firstAt = null;
        if (p.lines.length === 0 && !p.gap) pending.delete(key);
        return;
      }
      pending.delete(key);
      undelivered.add(key);
      const view = deps.bot(p.userId, p.botId);
      const route = routeAt(p.userId, p.botId, view, p.guildId, p.channelId);
      if (!route || deps.check(p.userId, route) !== null) return;
      const sorted = [...p.lines].sort((a, b) => compareSnowflakes(a.id, b.id));
      // The context cap keeps the newest.
      const context = sorted.filter((l) => l.line.context);
      const drop = new Set(
        context.slice(0, Math.max(0, context.length - DISCORD_CONTEXT_MAX)),
      );
      const lines = sorted.filter((l) => !drop.has(l));
      const channelRequired = !(
        route.scope === "channel" &&
        view?.kindOf(route.guildId, route.targetId) === "text"
      );
      const text = buildDiscordBlock({
        routeId: route.id,
        routeName: route.name,
        memberName: deps.memberName(p.userId),
        replyMode: route.replyMode,
        ...(p.gap ? { gap: true } : {}),
        ...(channelRequired ? { channelRequired: true } : {}),
        lines: lines.map((l) => l.line),
        reservedChars:
          formatMessagingSenderPrefix(DISCORD_APP, route.name).length + 1,
      });
      if (!deps.deliver(p.userId, route, text)) {
        console.warn("[discord] an agent did not take a Discord delivery");
        return;
      }
      delivered = true;
      const cursors = deps.readCursors(p.userId, p.botId);
      const newest = lines[lines.length - 1].id;
      const stored = cursors[p.channelId];
      cursors[p.channelId] =
        stored && isSnowflake(stored) ? maxSnowflake(stored, newest) : newest;
      deps.writeCursors(p.userId, p.botId, cursors);
      undelivered.delete(key);
      if (route.react === true && view) {
        const counted = lines
          .filter((l) => !l.line.context)
          .slice(-DISCORD_REACTIONS_MAX)
          .map((l) => l.id);
        void react(view.token, p.channelId, counted);
      }
    } catch {
      console.error("[discord] a Discord delivery failed");
    } finally {
      // The channel's next delivery carries the note of one that was not made.
      if (p.gap && !delivered && pending.get(key) !== p)
        pendingFor(p.userId, p.botId, p.guildId, p.channelId).gap = true;
    }
  }

  // Moves a bot's cursors over what was seen (the header, "Seen").
  function settle(userId: string, botId: string): void {
    try {
      const cursors = deps.readCursors(userId, botId);
      let moved = false;
      for (const [key, s] of seen) {
        if (s.userId !== userId || s.botId !== botId) continue;
        const p = pending.get(key);
        if (undelivered.has(key) || (p && (p.holds > 0 || p.gap))) continue;
        const waiting = p?.lines.map((l) => l.id) ?? [];
        const to = waiting.length
          ? (
              waiting.map(BigInt).reduce((a, b) => (a < b ? a : b)) - 1n
            ).toString()
          : s.id;
        const stored = cursors[s.channelId];
        if (stored && isSnowflake(stored) && compareSnowflakes(to, stored) <= 0)
          continue;
        cursors[s.channelId] = to;
        moved = true;
      }
      if (moved) deps.writeCursors(userId, botId, cursors);
    } catch {
      console.error("[discord] the Discord cursors could not be written");
    }
  }

  function forgetSeen(userId: string, botId: string): void {
    for (const [key, s] of seen)
      if (s.userId === userId && s.botId === botId) seen.delete(key);
  }

  // The live route that takes a channel or thread now.
  function routeAt(
    userId: string,
    botId: string,
    view: DiscordBotView | null,
    guildId: string,
    channelId: string,
  ): DiscordRoute | null {
    const where = view?.place(guildId, channelId);
    if (!where) return null;
    const { channelName: _name, ...place } = where;
    void _name;
    return deps.forPlace(userId, { ...place, botId });
  }

  // Reads one channel or thread back to its floors, newest first, and feeds
  // what it finds oldest first. True when messages that count may be left
  // unread above the cursor (the page cap, the age limit or a failed read),
  // false after a complete read, null when no route takes the channel or a
  // newer session took over.
  async function catchUp(
    userId: string,
    botId: string,
    view: DiscordBotView,
    guildId: string,
    channelId: string,
    gen: number,
  ): Promise<boolean | null> {
    const stale = () => gens.get(botKey(userId, botId)) !== gen;
    if (stale()) return null;
    const route = routeAt(userId, botId, view, guildId, channelId);
    if (!route) return null;
    const { cursor, all } = floors(userId, botId, channelId, route);
    const found: DiscordMessage[] = [];
    let gap = false;
    let before: string | undefined;
    let reached = false;
    for (let page = 0; page < DISCORD_CATCHUP_PAGES && !reached; page++) {
      const res = await deps.rest.messages(view.token, {
        guildId,
        channelId,
        ...(before ? { before } : {}),
        limit: DISCORD_CATCHUP_PAGE_SIZE,
        botUserId: view.botUserId,
        botRoleIds: view.roleIds(guildId),
      });
      if (stale()) return null;
      if (!res.ok) return true;
      for (const m of res.messages) {
        if (!isSnowflake(m.id)) continue;
        if (compareSnowflakes(m.id, cursor) <= 0) {
          reached = true;
          continue;
        }
        if (!before || compareSnowflakes(m.id, before) < 0) before = m.id;
        if (compareSnowflakes(m.id, all) <= 0) {
          // Above the cursor and the route, but over the age limit: missed
          // when it counts; one that does not count hides none below it.
          if (judge(userId, botId, view, { ...m, channelId })?.counted) {
            gap = true;
            reached = true;
          }
          continue;
        }
        found.push(m);
      }
      if (res.messages.length < DISCORD_CATCHUP_PAGE_SIZE) reached = true;
    }
    if (!reached) gap = true;
    found.sort((a, b) => compareSnowflakes(a.id, b.id));
    for (const m of found) take(userId, botId, { ...m, channelId });
    return gap;
  }

  // Holds and reads the channels and threads a live route covers, one after
  // the other. The holds are taken before the first await.
  async function readAll(
    userId: string,
    botId: string,
    view: DiscordBotView,
    guildId: string,
    channelIds: string[],
  ): Promise<void> {
    const gen = gens.get(botKey(userId, botId)) ?? 0;
    gens.set(botKey(userId, botId), gen);
    // The holds not yet released: each one goes when its channel's own
    // catch-up ends, the rest in finally.
    const held = new Set<Pending>();
    const release = (p: Pending) => {
      if (!held.delete(p)) return;
      p.holds--;
      const key = keyOf(p.userId, p.botId, p.channelId);
      if (p.holds > 0 || pending.get(key) !== p) return;
      if (p.lines.some((l) => !l.line.context)) schedule(key, p);
      else if (p.lines.length === 0 && !p.gap) pending.delete(key);
    };
    try {
      for (const channelId of channelIds) {
        if (!routeAt(userId, botId, view, guildId, channelId)) continue;
        const p = pendingFor(userId, botId, guildId, channelId);
        p.holds++;
        held.add(p);
      }
      for (const p of [...held]) {
        let gap: boolean | null;
        try {
          gap = await catchUp(userId, botId, view, guildId, p.channelId, gen);
        } catch {
          gap = gens.get(botKey(userId, botId)) === gen ? true : null;
        }
        if (gap !== null) p.gap = gap;
        release(p);
      }
    } finally {
      for (const p of [...held]) release(p);
    }
  }

  return {
    onMessage(userId, botId, msg) {
      try {
        take(userId, botId, msg);
      } catch {
        console.error("[discord] a Discord message could not be read");
      }
    },

    onReady(userId, botId) {
      const k = botKey(userId, botId);
      gens.set(k, (gens.get(k) ?? 0) + 1);
      settle(userId, botId);
      forgetSeen(userId, botId);
    },

    async onGuild(userId, botId, guildId) {
      try {
        const view = deps.bot(userId, botId);
        const routes = deps
          .forBot(userId, botId)
          .filter((r) => r.guildId === guildId);
        if (!view || routes.length === 0) return;
        const ids = new Set(routes.flatMap((r) => view.textChannels(r)));
        for (const id of view.threads(guildId)) ids.add(id);
        await readAll(userId, botId, view, guildId, [...ids]);
      } catch {
        console.error("[discord] a Discord catch-up failed");
      }
    },

    async onThread(userId, botId, guildId, threadId) {
      try {
        const view = deps.bot(userId, botId);
        if (view) await readAll(userId, botId, view, guildId, [threadId]);
      } catch {
        console.error("[discord] a Discord catch-up failed");
      }
    },

    flushAll() {
      for (const key of [...pending.keys()]) flush(key);
      const bots = new Map(
        [...seen.values()].map((s) => [botKey(s.userId, s.botId), s]),
      );
      for (const s of bots.values()) settle(s.userId, s.botId);
    },

    dropBot(userId, botId) {
      const k = botKey(userId, botId);
      gens.set(k, (gens.get(k) ?? 0) + 1);
      for (const [key, p] of pending)
        if (p.userId === userId && p.botId === botId) {
          clearTimers(p);
          pending.delete(key);
        }
      forgetSeen(userId, botId);
      for (const key of undelivered)
        if (key.startsWith(`${k}\n`)) undelivered.delete(key);
    },
  };
}
