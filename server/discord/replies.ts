// Discord replies (task 7fd44c30, slice 2): an agent answers on its route,
// by the route's reply mode.
//   bot  - posts at once as the bot (DISCORD_SENDS_MAX per route in
//          DISCORD_SENDS_WINDOW_MS), and answers the message id
//   read - 409 messaging_read_only
//   ask  - an Inbox ask with Send and Don't send, as WhatsApp; the member's
//          Send re-checks the route, the bot and the channel, then posts
// Checks run in this order: the route is the caller's (else 404, as a
// miss), it is live (409 messaging_route_dead), then the fields (400). A
// channelId is a text channel or a thread the route covers; a channel route
// on a text channel defaults to it, every other route needs one (400
// messaging_channel_required). The text with the prefix is at most
// DISCORD_REPLY_MAX_CHARS UTF-16 units.
// The gateway lists only active threads, so a thread archived before the
// session is unknown to the bot's view. A reply or a Send that names one
// looks it up over REST first and adds it to the view when it is a thread of
// the route's server (task 93e10bbb); every check then runs on the route,
// the agent and the bot as they are after the lookup. Discord reopens an
// archived thread when the bot posts in it, unless it is locked.
// After a connect Discord names the bot's servers first, and sends the channels
// of each one later. Until then the bot counts as not connected for a route of
// that server: a Send keeps the draft open (task b917b72b).
// Files (task cf48e9d0): at most DISCORD_FILES_MAX paths and
// DISCORD_FILES_MAX_BYTES together, taken as server/messaging/reply-files.ts
// says, after the checks above and the send or draft cap. Then every check
// and the cap run again, with no wait before the draft or the count of the
// try. A refused file uses no try.
// An agent's edit or delete of its own message (task bf6e1771):
// server/messaging/changes.ts, with Discord's checks and calls from here.

import { isPolicyFailure } from "../policy/schedules.ts";
import { uncheckedAnswer } from "../messaging/replies.ts";
import { createHash } from "crypto";
import {
  DISCORD_APP,
  isSnowflake,
  type DiscordRoute,
} from "../../shared/discord.ts";
import type { AskEntry, Attachment } from "../../shared/types.ts";
import type { AgentAccess } from "../../shared/agent-access.ts";
import type { SentIds } from "../messaging/sent-ids.ts";
import type { AskStore } from "../asks.ts";
import {
  mayHaveGoneOutOpening,
  notSentAnswer,
  quoteDraft,
  refusalText,
  refusedSendAnswer,
  sentOpening,
  taggedDraftAnswer,
  type MessagingAnswerInput,
  type SentEarlier,
  type MessagingAnswerResult,
  type MessagingReplyFailure,
  type MessagingAppChanges,
  type MessagingAppReplies,
  type MessagingReplyBody,
  type MessagingReplyResult,
} from "../messaging/replies.ts";
import {
  createMessageChanges,
  type ChangeEnd,
  type ChangeFailure,
} from "../messaging/changes.ts";
import type { PostedStore } from "../messaging/posted.ts";
import { createRouteLimits } from "../messaging/route-limits.ts";
import type { DiscordBotView } from "./inbound.ts";
import type {
  DiscordChangeResult,
  DiscordRest,
  DiscordRestFailure,
  DiscordWriteFailure,
} from "./rest.ts";
import type { DiscordRoutes } from "./routes.ts";
import {
  filesNotAllowed,
  readReplyCopies,
  replyFilesField,
  takeReplyFiles,
  type ReplyFilePath,
  type ReplyFilesDeps,
  type ReplyFilesLimits,
} from "../messaging/reply-files.ts";

export const DISCORD_REPLY_MAX_CHARS = 2000;
export const DISCORD_DRAFTS_PER_ROUTE_MAX = 5;
export const DISCORD_SENDS_MAX = 20;
export const DISCORD_SENDS_WINDOW_MS = 10 * 60_000;
// Discord refuses a longer nonce.
export const DISCORD_NONCE_MAX = 25;
// The files of one reply: Discord's per-message limit, and its upload limit
// on a server with no boosts, for all the files together.
export const DISCORD_FILES_MAX = 10;
export const DISCORD_FILES_MAX_BYTES = 10 * 1024 * 1024;
const DISCORD_FILES: ReplyFilesLimits = {
  app: "Discord",
  maxFiles: DISCORD_FILES_MAX,
  maxBytes: DISCORD_FILES_MAX_BYTES,
  limit: "10 MiB",
};
export const DISCORD_SEND_OPTION = "Send";
export const DISCORD_DONT_SEND_OPTION = "Don't send";

export interface DiscordRepliesDeps {
  routes: Pick<DiscordRoutes, "get" | "check" | "forPlace" | "rowMember">;
  // The agent as it is now, or null when it is gone. `access` and
  // `privileged` as on the agent's record (agentAccessOf).
  agent(agentId: string): {
    userId: string | null;
    name: string;
    access?: AgentAccess;
    privileged?: boolean;
  } | null;
  // The bot's live view, or null when it is not connected.
  bot(userId: string, botId: string): DiscordBotView | null;
  rest: Pick<
    DiscordRest,
    "postMessage" | "channel" | "editMessage" | "deleteMessage"
  >;
  asks: Pick<AskStore, "create" | "listForAgent">;
  // The ask ids whose reply went out, per member.
  sent: SentIds;
  // The messages that agents posted.
  posted: PostedStore;
  // A 401 on a post: the supervisor marks the bot dead and pages once.
  tokenRefused(userId: string, botId: string): void;
  // A reply's files (server/messaging/reply-files.ts).
  probeFile: ReplyFilesDeps["probeFile"];
  copyFile: ReplyFilesDeps["copyFile"];
  filePath: ReplyFilePath;
  now(): number;
  // A random nonce of at most DISCORD_NONCE_MAX characters.
  newNonce(): string;
}

// The nonce of a Send, from the ask id: a second Send posts once.
export function nonceForAsk(askId: string): string {
  return createHash("sha256")
    .update(askId)
    .digest("hex")
    .slice(0, DISCORD_NONCE_MAX);
}

export interface DiscordReplies
  extends MessagingAppReplies, MessagingAppChanges {
  reply(
    agentId: string,
    routeId: string,
    body: MessagingReplyBody,
  ): Promise<MessagingReplyResult>;
  // beforeSend runs right before the reply leaves for the app, after every
  // check that can refuse; never for an answer that sends nothing. A throw
  // stops the send (task 9bc398c2).
  answer(
    entry: AskEntry,
    input: MessagingAnswerInput,
    beforeSend: () => void,
  ): Promise<MessagingAnswerResult>;
}

// The first line of the answer, trimmed, is "Send" in any case.
function isSendAnswer(text: string): boolean {
  const first = text.split(/\r?\n/, 1)[0] ?? "";
  return first.trim().toLowerCase() === DISCORD_SEND_OPTION.toLowerCase();
}

// The words after the answer's first line: a note the member added to Send.
const noteAfterFirstLine = (text: string) =>
  text.split(/\r?\n/).slice(1).join("\n").trim();

// The post as it goes out: the route's prefix, if any, then the text.
const outgoing = (route: DiscordRoute, text: string) =>
  route.prefix ? `${route.prefix} ${text}` : text;

// The most characters a text may have, with the route's prefix taken off.
const textRoom = (route: DiscordRoute) =>
  DISCORD_REPLY_MAX_CHARS - (route.prefix ? route.prefix.length + 1 : 0);

// The draft as the member reads it: the text as a quote, which the card
// draws as Discord will show it.
function draftPrompt(routeName: string, channelName: string, text: string) {
  return `Discord reply to ${JSON.stringify(routeName)}, in #${channelName}:\n\n${quoteDraft(text)}`;
}

// The key in the sent ring that records an ask whose reply went out.
const sentAskKey = (askId: string) => `ask:${askId}`;

const fail = (
  status: MessagingReplyFailure["status"],
  code: string,
  error: string,
): MessagingReplyFailure => ({ ok: false, status, code, error });

// Why Discord refused a post, by its JSON error code; null when the code
// says nothing more than the HTTP status.
// withFiles: the post carried files.
function refusedWhy(
  code: number | undefined,
  withFiles: boolean,
): string | null {
  if (code === 160005)
    return "the thread is locked, and the bot needs Manage Threads to post in it";
  if (code === 50083)
    return "the thread is archived, and the bot may not reopen it";
  if (code === 40005) return "the files are over this server's upload limit";
  if ((code === 50001 || code === 50013) && withFiles)
    return "the bot may not post files there (it needs Attach Files, and in a thread Send Messages in Threads)";
  if (code === 50001 || code === 50013)
    return "the bot may not post there (in a thread it needs Send Messages in Threads)";
  return null;
}

// A failed post as the route answers it. code: Discord's JSON error code;
// withFiles: the post carried files.
function postError(
  reason: DiscordWriteFailure["reason"] | "not_linked",
  what: "reply" | "message",
  code?: number,
  withFiles = false,
): { status: 429 | 502 | 504; code: string; error: string } {
  if (reason === "rate_limited")
    return {
      status: 429,
      code: "too_many_sends",
      error:
        "Discord is limiting this bot's messages. Wait a minute, then try again.",
    };
  if (reason === "unknown")
    return {
      status: 504,
      code: "messaging_send_unknown",
      error:
        what === "reply"
          ? "Discord did not answer in time, so the reply may have gone out. Check the channel before you send it again."
          : "Discord did not answer in time, so the message may have gone out. Do not send it again.",
    };
  if (reason === "not_linked")
    return {
      status: 502,
      code: "messaging_not_linked",
      error:
        what === "reply"
          ? "The Discord bot is not connected. Check Integrations › Messaging, then send again."
          : "The Discord bot is not connected right now. Try again in a few minutes, and tell the member if it still fails.",
    };
  if (reason === "unauthorized")
    return {
      status: 502,
      code: "messaging_not_linked",
      error:
        what === "reply"
          ? "Discord refused the bot's token. Check Integrations › Messaging, then send again."
          : "Discord refused the bot's token. Tell the member to check Integrations › Messaging.",
    };
  // Discord refused the post (no permission, the channel or message is
  // gone, an archived or locked thread): the same post fails again.
  const why =
    reason === "forbidden" || reason === "rejected"
      ? refusedWhy(code, withFiles)
      : null;
  if (why)
    return {
      status: 502,
      code: "messaging_send_failed",
      error:
        what === "reply"
          ? `Discord refused the reply: ${why}. Sending it again fails too.`
          : `Discord refused the message: ${why}. Sending it again fails too. Tell the member.`,
    };
  if (reason === "forbidden" || reason === "not_found" || reason === "rejected")
    return {
      status: 502,
      code: "messaging_send_failed",
      error:
        what === "reply"
          ? `Discord refused the reply (${reason}), so sending it again fails too.`
          : `Discord refused the message (${reason}), so sending it again fails too. Tell the member.`,
    };
  return {
    status: 502,
    code: "messaging_send_failed",
    error:
      what === "reply"
        ? `Discord did not post the reply (${reason}). Try again.`
        : `Discord did not post the message (${reason}). Try again.`,
  };
}

// A failed post of a Send answer. An answer fails with 502 at most, so a
// 429 keeps its code too_many_sends and becomes a 502.
function answerFailure(
  reason: Parameters<typeof postError>[0],
  code?: number,
  withFiles = false,
): MessagingAnswerResult {
  const failure = postError(reason, "reply", code, withFiles);
  return {
    kind: "fail",
    ...failure,
    status: failure.status === 429 ? 502 : failure.status,
  };
}

// A thread lookup that failed, as the route answers it.
function lookupError(
  reason: DiscordRestFailure["reason"],
  what: "reply" | "message",
): { status: 429 | 502 | 504; code: string; error: string } {
  if (reason !== "failed") return postError(reason, what);
  return {
    status: 502,
    code: "messaging_send_failed",
    error:
      what === "reply"
        ? "Isomux could not look up the reply's thread on Discord, so nothing went out. Try again."
        : "Isomux could not look up channelId on Discord, so nothing went out. Try again.",
  };
}

// How an edit or a delete ended. Codes 10008 and 10003: the message, or its
// channel, is gone. A 404 with no code says neither, so the message stays on
// the list. A 5xx may have gone through, as no answer.
function changeEnd(result: DiscordChangeResult): ChangeEnd {
  if (result.ok) return { end: "done" };
  const { reason, code } = result;
  if (code === 10008 || code === 10003) return { end: "gone" };
  if (reason === "unauthorized" || reason === "rate_limited")
    return { end: reason };
  if (reason === "unknown" || reason === "failed") return { end: "unknown" };
  return {
    end: "refused",
    why:
      code === 50083
        ? "the thread is archived. A new message in the thread reopens it"
        : code === 160005
          ? "the thread is locked"
          : code === 50001 || code === 50013
            ? "the bot may not do that there"
            : result.error.replace(/^Discord /, "it ").trim(),
  };
}

// channelId is not a channel the bot can see.
const MISSING_CHANNEL =
  "the bot cannot see channelId: it does not exist, or the bot may not view it (a private thread needs the bot added)";

// Where a reply on `route` goes: the channelId when it is a text channel or
// a thread that the route covers now, else the route's own channel when the
// route is a channel route on a text channel. A refusal names why.
function placeOf(
  deps: DiscordRepliesDeps,
  userId: string,
  route: DiscordRoute,
  view: DiscordBotView,
  channelId: string | undefined,
):
  | { ok: true; channelId: string; channelName: string }
  | { ok: false; code: string; error: string } {
  if (channelId === undefined) {
    const own =
      route.scope === "channel" &&
      view.kindOf(route.guildId, route.targetId) === "text";
    if (!own)
      return {
        ok: false,
        code: "messaging_channel_required",
        error:
          "this route covers more than one channel: give channelId, the channelId of the message you answer",
      };
    channelId = route.targetId;
  }
  const refused = {
    ok: false as const,
    code: "invalid_channel",
    error: "channelId must be a text channel or a thread this route covers",
  };
  const where = view.place(route.guildId, channelId);
  if (!where) return refused;
  // A channel itself, not a thread under it, must be a text channel: a
  // forum takes posts only.
  if (
    where.channelId === channelId &&
    view.kindOf(route.guildId, channelId) !== "text"
  )
    return refused;
  const { channelName, ...place } = where;
  if (
    deps.routes.forPlace(userId, { ...place, botId: route.botId })?.id !==
    route.id
  )
    return refused;
  return { ok: true, channelId, channelName };
}

export function createDiscordReplies(deps: DiscordRepliesDeps): DiscordReplies {
  // One answer for every agent that is not the route's: no agent learns
  // which routes exist.
  const notFound = fail(404, "not_found", "no such route");
  const limits = createRouteLimits({
    app: DISCORD_APP,
    asks: deps.asks,
    maxSends: DISCORD_SENDS_MAX,
    windowMs: DISCORD_SENDS_WINDOW_MS,
    maxDrafts: DISCORD_DRAFTS_PER_ROUTE_MAX,
    now: () => deps.now(),
  });

  // The view of the route's bot, or null while it cannot act there: it is not
  // connected, or the channels of the route's server have not come yet.
  function botFor(userId: string, route: DiscordRoute): DiscordBotView | null {
    const view = deps.bot(userId, route.botId);
    return view?.awaiting(route.guildId) ? null : view;
  }

  // The body's fields once they passed their checks.
  interface ReplyFields {
    text: string;
    channelId: string | undefined;
    replyTo: string | undefined;
    files: string[];
  }

  // The route when it is the agent's, live and not read only.
  function routeGate(agentId: string, routeId: string) {
    const agent = deps.agent(agentId);
    // The route's member: the agent's manager, or an office owner who
    // routed a place to it (task 386ec4d6).
    const userId = deps.routes.rowMember(agentId, routeId);
    const route = userId ? deps.routes.get(userId, routeId) : null;
    if (!agent || !userId || !route || route.agentId !== agentId)
      return notFound;
    const problem = route.dead ?? deps.routes.check(userId, route);
    // A failure of the policy core is a 500 with its code, never "dead".
    if (isPolicyFailure(problem))
      return fail(500, problem.failure, "Isomux could not check the route");
    if (problem)
      return fail(
        409,
        "messaging_route_dead",
        "this route no longer delivers; the member must fix it on the Integrations page",
      );
    if (route.replyMode === "read")
      return fail(
        409,
        "messaging_read_only",
        "this route is read only: you cannot answer in Discord",
      );
    return { ok: true as const, agent, userId, route };
  }

  // The checks of reply() in order, up to the place. "place": every check
  // passed but placeOf refused.
  function replyGate(
    agentId: string,
    routeId: string,
    body: MessagingReplyBody,
  ):
    | { kind: "refused"; failure: MessagingReplyFailure }
    | {
        kind: "place";
        userId: string;
        route: DiscordRoute;
        view: DiscordBotView;
        fields: ReplyFields;
        code: string;
        error: string;
      }
    | {
        kind: "ok";
        userId: string;
        route: DiscordRoute;
        view: DiscordBotView;
        fields: ReplyFields;
        where: { channelId: string; channelName: string };
      } {
    const refused = (failure: MessagingReplyFailure) =>
      ({ kind: "refused", failure }) as const;
    const gated = routeGate(agentId, routeId);
    if (!gated.ok) return refused(gated);
    const { agent, userId, route } = gated;
    const { text, channelId, replyTo } = body;
    const room = textRoom(route);
    if (typeof text !== "string" || text.trim() === "" || text.length > room)
      return refused(
        fail(400, "invalid_text", `text must be 1 to ${room} characters`),
      );
    if (channelId !== undefined && !isSnowflake(channelId))
      return refused(
        fail(400, "invalid_channel", "channelId must be a Discord id"),
      );
    if (replyTo !== undefined && !isSnowflake(replyTo))
      return refused(
        fail(400, "invalid_reply_to", "replyTo must be a Discord message id"),
      );
    const field = replyFilesField(body.files, DISCORD_FILES);
    if (!field.ok) return refused(field);
    const files = field.paths;
    const notAllowed = filesNotAllowed(agent, files);
    if (notAllowed) return refused(notAllowed);
    const view = botFor(userId, route);
    if (!view)
      return refused({ ok: false, ...postError("not_linked", "message") });
    const fields = { text, channelId, replyTo, files };
    const where = placeOf(deps, userId, route, view, channelId);
    if (!where.ok)
      return { kind: "place", userId, route, view, fields, ...where };
    return { kind: "ok", userId, route, view, fields, where };
  }

  // Looks up a thread the bot's view does not know (the gateway lists only
  // active threads) and adds it to the view when it is a thread of the
  // route's server. "missing": the bot cannot see channelId. The caller
  // reads the route, the agent and the bot again after it.
  async function learnThread(
    route: DiscordRoute,
    view: DiscordBotView,
    channelId: string,
  ): Promise<"done" | "missing" | DiscordRestFailure> {
    const found = await deps.rest.channel(view.token, channelId);
    if (!found.ok) return found.reason === "missing" ? "missing" : found;
    const c = found.channel;
    if (c.isThread && c.guildId === route.guildId && c.parentId !== null)
      view.addThread(route.guildId, channelId, c.parentId);
    return "done";
  }

  const changes = createMessageChanges<DiscordRoute>({
    app: DISCORD_APP,
    name: "Discord",
    posted: deps.posted,
    asks: deps.asks,
    sent: deps.sent,
    limits,
    gate: routeGate,
    routeName: (userId, routeId) => deps.routes.get(userId, routeId)?.name,
    bot: (_userId, route) => ({ botId: route.botId }),
    live: (userId, route) => botFor(userId, route) !== null,
    room: textRoom,
    place(userId, route, message) {
      const view = botFor(userId, route);
      const where = view && placeOf(deps, userId, route, view, message.place);
      return where?.ok
        ? `${JSON.stringify(route.name)}, in #${where.channelName}`
        : null;
    },
    async lookup(userId, route, message): Promise<ChangeFailure | null> {
      const view = botFor(userId, route);
      if (!view || view.place(route.guildId, message.place)) return null;
      const learned = await learnThread(route, view, message.place);
      if (learned === "done" || learned === "missing") return null;
      if (learned.reason === "unauthorized")
        deps.tokenRefused(userId, route.botId);
      return learned.reason === "failed"
        ? {
            end: "failed",
            error:
              "Isomux could not look up the message's thread on Discord, so nothing went out. Try again.",
          }
        : { end: learned.reason };
    },
    edit: (userId, route, message, text) =>
      changeCall(userId, route, (token) =>
        deps.rest.editMessage(
          token,
          message.place,
          message.ids[0],
          outgoing(route, text),
        ),
      ),
    remove: (userId, route, message) =>
      changeCall(userId, route, (token) =>
        deps.rest.deleteMessage(token, message.place, message.ids[0]),
      ),
  });

  // One edit or delete as the route's bot.
  async function changeCall(
    userId: string,
    route: DiscordRoute,
    call: (token: string) => Promise<DiscordChangeResult>,
  ): Promise<ChangeEnd> {
    const view = botFor(userId, route);
    if (!view) return { end: "not_linked" };
    const result = await call(view.token);
    if (!result.ok && result.reason === "unauthorized")
      deps.tokenRefused(userId, route.botId);
    return changeEnd(result);
  }

  return {
    async reply(agentId, routeId, body) {
      let gate = replyGate(agentId, routeId, body);
      let missing = false;
      // A thread the view does not know: look it up, then check it all again.
      const asked = gate.kind === "place" ? gate.fields.channelId : undefined;
      if (
        gate.kind === "place" &&
        asked !== undefined &&
        !gate.view.place(gate.route.guildId, asked)
      ) {
        const learned = await learnThread(gate.route, gate.view, asked);
        if (learned !== "done" && learned !== "missing") {
          if (learned.reason === "unauthorized")
            deps.tokenRefused(gate.userId, gate.route.botId);
          return { ok: false, ...lookupError(learned.reason, "message") };
        }
        missing = learned === "missing";
        gate = replyGate(agentId, routeId, body);
      }
      if (gate.kind === "refused") return gate.failure;
      if (gate.kind === "place")
        return fail(
          400,
          gate.code,
          missing && gate.code === "invalid_channel"
            ? MISSING_CHANNEL
            : gate.error,
        );
      const paths = gate.fields.files;

      // The cap of the route's mode, read now: a draft cap or a send cap.
      // A reply over it reads no file.
      const overCap = (userId: string, route: DiscordRoute) =>
        route.replyMode === "ask"
          ? limits.drafts(agentId, routeId)
          : limits.sends(userId, routeId);
      const capped = overCap(gate.userId, gate.route);
      if (capped) return capped;

      let attachments: Attachment[] = [];
      if (paths.length > 0) {
        const taken = await takeReplyFiles(
          deps,
          agentId,
          paths,
          DISCORD_FILES,
          notFound,
        );
        if (!taken.ok) return taken;
        attachments = taken.files;
        // The copy took time: the route, the agent, the place and the cap
        // as they are now decide, with no wait from here to the draft or
        // the count of the try.
        const again = replyGate(agentId, routeId, body);
        if (again.kind === "refused") return again.failure;
        if (again.kind === "place") return fail(400, again.code, again.error);
        gate = again;
        const cappedNow = overCap(gate.userId, gate.route);
        if (cappedNow) return cappedNow;
      }
      const { userId, route, view, where } = gate;
      const { text, channelId, replyTo } = gate.fields;

      if (route.replyMode === "ask") {
        const made = deps.asks.create({
          agentId,
          memberUserId: userId,
          prompt: draftPrompt(route.name, where.channelName, text),
          options: [DISCORD_SEND_OPTION, DISCORD_DONT_SEND_OPTION],
          // The card shows the copies, and the Send posts them.
          ...(attachments.length > 0
            ? { affordances: { readFiles: attachments } }
            : {}),
          messaging: {
            app: DISCORD_APP,
            routeId,
            text,
            ...(channelId !== undefined ? { channelId } : {}),
            ...(replyTo !== undefined ? { replyTo } : {}),
          },
        });
        if (!made.ok)
          return fail(429, "too_many_asks", "you have too many open asks");
        return { ok: true, askId: made.entry.id };
      }

      // A try counts: one that failed may still have gone out.
      limits.count(userId, routeId);
      const files = readReplyCopies(deps.filePath, agentId, attachments);
      if (!files)
        return fail(
          502,
          "messaging_send_failed",
          "Isomux could not read the copy of a file, so nothing went out. Try again.",
        );
      const result = await deps.rest.postMessage(view.token, where.channelId, {
        content: outgoing(route, text),
        ...(replyTo !== undefined ? { replyTo } : {}),
        nonce: deps.newNonce(),
        ...(files.length > 0 ? { files } : {}),
      });
      if (!result.ok) {
        if (result.reason === "unauthorized")
          deps.tokenRefused(userId, route.botId);
        return {
          ok: false,
          ...postError(result.reason, "message", result.code, files.length > 0),
        };
      }
      deps.posted.add(userId, {
        routeId,
        agentId,
        botId: route.botId,
        place: where.channelId,
        ids: [result.id],
        text,
        ...(files.length > 0 ? { files: true } : {}),
        at: deps.now(),
      });
      return { ok: true, sent: true, messageId: result.id };
    },

    change: (agentId, routeId, change) =>
      changes.change(agentId, routeId, change),

    async answer(entry, input, beforeSend) {
      const draft = entry.messaging;
      const userId = entry.memberUserId;
      if (!draft || !userId) throw new Error("not a messaging reply draft");
      if (draft.change) return changes.answer(entry, input, beforeSend);
      let route = deps.routes.get(userId, draft.routeId);
      const label = JSON.stringify(route?.name ?? "the route");
      // An earlier Send may have gone out (tasks 6f8bf5b4, 9bc398c2).
      const maybeOut = draft.mayHaveGoneOut === true;
      // Among the sent ids, it went out for sure (task 8f46c893).
      const sentIds = deps.sent.of(userId);
      const earlier: SentEarlier = sentIds.has(sentAskKey(entry.id))
        ? "out"
        : maybeOut
          ? "maybe"
          : "no";

      const tagged = taggedDraftAnswer(
        "Discord",
        label,
        draft.routeId,
        input,
        earlier,
      );
      if (tagged) return tagged;

      if (input.dismissed || !isSendAnswer(input.text ?? ""))
        return notSentAnswer("Discord", label, input, earlier);

      const note = noteAfterFirstLine(input.text ?? "");
      // With the message id, when it is known, for an edit or a delete.
      const sentText = (messageId: string | undefined) =>
        sentOpening("Discord", label, messageId) +
        (note ? ` The member added: ${note}` : "");
      // A reply that went out already: say so again.
      if (sentIds.has(sentAskKey(entry.id)))
        return {
          kind: "deliver",
          outcome: "replied",
          text: sentText(
            deps.posted.byAsk(userId, draft.routeId, entry.id)?.ids[0],
          ),
          sent: true,
        };

      const gone = (why: string): MessagingAnswerResult =>
        refusedSendAnswer(
          "Discord",
          label,
          why,
          {
            code: "messaging_route_gone",
            reason:
              "this channel no longer goes to the agent that wrote the reply.",
          },
          maybeOut,
        );
      const channelId =
        typeof draft.channelId === "string" ? draft.channelId : undefined;
      // A thread the view does not know: look it up, then read the route
      // again, so the checks below see it as it is after the lookup.
      let missing = false;
      if (
        channelId !== undefined &&
        route &&
        route.agentId === entry.agentId &&
        !route.dead
      ) {
        const view = botFor(userId, route);
        if (view && !view.place(route.guildId, channelId)) {
          const learned = await learnThread(route, view, channelId);
          if (learned !== "done" && learned !== "missing") {
            if (learned.reason === "unauthorized")
              deps.tokenRefused(userId, route.botId);
            return {
              kind: "fail",
              ...lookupError(learned.reason, "reply"),
              status: 502,
            };
          }
          missing = learned === "missing";
          route = deps.routes.get(userId, draft.routeId);
        }
      }
      // The route, the agent and the channel as they are now decide.
      const problem =
        route && !route.dead ? deps.routes.check(userId, route) : null;
      // A failure of the policy core: a refusal with its code, never "that
      // route no longer reaches you".
      if (isPolicyFailure(problem)) return uncheckedAnswer(problem);
      if (
        !route ||
        route.agentId !== entry.agentId ||
        route.dead ||
        problem ||
        route.replyMode === "read" ||
        !deps.agent(entry.agentId)
      )
        return gone("that route no longer reaches you");
      const view = botFor(userId, route);
      if (!view) return answerFailure("not_linked");
      const where = placeOf(deps, userId, route, view, channelId);
      if (!where.ok)
        return gone(
          missing
            ? "the bot cannot see its thread (it was deleted, or the bot may not view it)"
            : "its channel no longer goes to that route",
        );
      const content = outgoing(route, draft.text);
      if (content.length > DISCORD_REPLY_MAX_CHARS)
        return {
          kind: "deliver",
          outcome: "replied",
          text: maybeOut
            ? `${mayHaveGoneOutOpening("Discord", label)} It cannot go out again, because with the route's prefix it is now over ${DISCORD_REPLY_MAX_CHARS} characters.`
            : `Not sent: with the route's prefix, your Discord reply to ${label} is over ${DISCORD_REPLY_MAX_CHARS} characters.`,
          refusal: {
            status: 409,
            code: "messaging_text_too_long",
            error: refusalText(
              `with the route's prefix, the reply is over ${DISCORD_REPLY_MAX_CHARS} characters.`,
              maybeOut,
            ),
          },
        };

      // The files the card showed: the copies made with the draft.
      const files = readReplyCopies(
        deps.filePath,
        entry.agentId,
        entry.readFiles ?? [],
      );
      if (!files)
        return refusedSendAnswer(
          "Discord",
          label,
          "one of its files is gone from the office",
          {
            code: "messaging_files_gone",
            reason: "one of the reply's files is gone from the office.",
          },
          maybeOut,
        );

      // The nonce comes from the ask id, so a retry posts once.
      beforeSend();
      const result = await deps.rest.postMessage(view.token, where.channelId, {
        content,
        ...(typeof draft.replyTo === "string"
          ? { replyTo: draft.replyTo }
          : {}),
        nonce: nonceForAsk(entry.id),
        ...(files.length > 0 ? { files } : {}),
      });
      if (!result.ok) {
        if (result.reason === "unauthorized")
          deps.tokenRefused(userId, route.botId);
        return answerFailure(result.reason, result.code, files.length > 0);
      }
      deps.sent.add(userId, [sentAskKey(entry.id)]);
      deps.posted.add(userId, {
        routeId: draft.routeId,
        agentId: entry.agentId,
        botId: route.botId,
        place: where.channelId,
        ids: [result.id],
        text: draft.text,
        ...(files.length > 0 ? { files: true } : {}),
        askId: entry.id,
        at: deps.now(),
      });
      return {
        kind: "deliver",
        outcome: "replied",
        text: sentText(result.id),
        sent: true,
      };
    },
  };
}
