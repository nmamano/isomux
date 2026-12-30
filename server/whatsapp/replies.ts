// WhatsApp replies (task d03a61d8, slice 2b): an agent replies to a contact
// row. The row's right decides: with neither flag the reply is a draft, an ask
// to the row's member, and only the member's Send answer sends it; with
// sendDirect (task 70fae82c) it goes out at once; with readOnly (task
// eea114cc) it is 409 messaging_read_only.
//
// Files (task 7ba3ea5d): at most WHATSAPP_FILES_MAX paths and
// WHATSAPP_FILES_MAX_BYTES together, taken as server/messaging/reply-files.ts
// says, after the field checks and the send or draft cap. Then every check
// and the cap run again, with no wait before the draft or the count of the
// try. The bridge sends the text, then each copy from disk as its own
// message.

import type { PolicyFailure } from "../policy/core.ts";
import { isPolicyFailure } from "../policy/schedules.ts";
import { uncheckedAnswer } from "../messaging/replies.ts";
import type { MessagingReadResult } from "../../shared/messaging.ts";
import type { AskEntry, Attachment } from "../../shared/types.ts";
import { WHATSAPP_APP, type WhatsAppRoute } from "../../shared/whatsapp.ts";
import { randomUUID } from "crypto";
import type { AskStore } from "../asks.ts";
import {
  notSentAnswer,
  quoteDraft,
  refusedSendAnswer,
  taggedDraftAnswer,
  type MessagingAnswerInput,
  type SentEarlier,
} from "../messaging/replies.ts";
import { kindFields } from "./block.ts";
import { WHATSAPP_CHAT_LOG_MAX, type ChatLog } from "./chat-log.ts";
import type { WhatsAppRoutes } from "./routes.ts";
import type { WhatsAppSupervisor } from "./supervisor.ts";
import type { AgentAccess } from "../../shared/agent-access.ts";
import type { SentIds } from "../messaging/sent-ids.ts";
import {
  filesNotAllowed,
  replyFilesField,
  takeReplyFiles,
  type ReplyFilePath,
  type ReplyFilesDeps,
  type ReplyFilesLimits,
} from "../messaging/reply-files.ts";
import type { BridgeSendFile } from "./protocol.ts";

export const WHATSAPP_REPLY_MAX_CHARS = 4000;
// Open drafts per row: a sixth gets 429 until the member answers one.
export const WHATSAPP_DRAFTS_PER_ROUTE_MAX = 5;
// Direct sends per row (sendDirect): at most this many in the window, so a
// reply loop with a bot cannot flood the member's number. In memory only.
export const WHATSAPP_DIRECT_SENDS_MAX = 20;
export const WHATSAPP_DIRECT_SENDS_WINDOW_MS = 10 * 60_000;
// The files of one reply (task 7ba3ea5d): the bridge streams them from
// disk, so the cap is WhatsApp's document limit on older clients. JPEG and
// PNG up to WHATSAPP_IMAGE_MAX_BYTES go as images, WhatsApp's image limit.
export const WHATSAPP_FILES_MAX = 10;
export const WHATSAPP_FILES_MAX_BYTES = 100 * 1000 * 1000;
export const WHATSAPP_IMAGE_MAX_BYTES = 16 * 1000 * 1000;
const WHATSAPP_FILES: ReplyFilesLimits = {
  app: "WhatsApp",
  maxFiles: WHATSAPP_FILES_MAX,
  maxBytes: WHATSAPP_FILES_MAX_BYTES,
  limit: "100 MB",
};
export const WHATSAPP_SEND_OPTION = "Send";
export const WHATSAPP_DONT_SEND_OPTION = "Don't send";

export interface WhatsAppRepliesDeps {
  routes: Pick<WhatsAppRoutes, "get" | "check" | "rowMember">;
  // The agent as it is now, or null when it is gone. `access` and
  // `privileged` as on the agent's record (agentAccessOf).
  agent(agentId: string): {
    userId: string | null;
    access?: AgentAccess;
    privileged?: boolean;
  } | null;
  asks: Pick<AskStore, "create" | "listForAgent">;
  supervisor: Pick<WhatsAppSupervisor, "send">;
  // The ids the agents sent, per member (the own-send filter and the quote
  // trigger of inbound.ts).
  sent: SentIds;
  // The chat's log (chat-log.ts): an agent's send goes in it, and a read
  // reads it.
  chatLog(userId: string, chat: string): ChatLog;
  memberName(userId: string): string;
  // A reply's files (server/messaging/reply-files.ts). The bridge reads the
  // copies from disk, so a Send looks up their paths, never their bytes.
  probeFile: ReplyFilesDeps["probeFile"];
  copyFile: ReplyFilesDeps["copyFile"];
  filePath: ReplyFilePath;
  now(): number;
}

export const WHATSAPP_READ_DEFAULT = 50;

export type WhatsAppReadResult =
  | ({ ok: true } & MessagingReadResult)
  | { ok: false; status: 400 | 404 | 409 | 500; code: string; error: string };

// A draft that waits for the member (askId), or a direct send that went out.
type WhatsAppReplyFailure = {
  ok: false;
  status: 400 | 403 | 404 | 409 | 422 | 429 | 500 | 502 | 504;
  code: string;
  error: string;
};

export type WhatsAppReplyResult =
  { ok: true; askId: string } | { ok: true; sent: true } | WhatsAppReplyFailure;

// What the asks handler does with a member's answer to a draft.
//   deliver: tell the agent `text` as the answer and close the ask with
//     `outcome`. `refusal`, when present, is what the member gets back (the
//     row was gone at Send time, so nothing went out).
//   fail: nothing is delivered and the ask stays open (a send failure, or
//     no answer from WhatsApp in time).
export type WhatsAppAnswerResult =
  | {
      kind: "deliver";
      text: string;
      outcome: "replied" | "dismissed" | "postponed";
      refusal?: { status: 409; code: string; error: string };
    }
  | {
      kind: "fail";
      status: 409 | 500 | 502 | 504;
      code: string;
      error: string;
    };

export interface WhatsAppReplies {
  // POST /api/messaging/routes/:routeId/messages by agent `agentId`. The
  // route id space is shared by every messaging app of a member: today it
  // holds WhatsApp rows only, so the id names a WhatsApp row. A second app
  // either keeps its ids unique per member or the path gains the app.
  // files: the paths of files to attach (task 7ba3ea5d), unchecked.
  reply(
    agentId: string,
    routeId: string,
    text: unknown,
    files?: unknown,
  ): Promise<WhatsAppReplyResult>;
  // GET /api/messaging/routes/:routeId/messages by agent `agentId`: the
  // last `limit` lines of the row's chat log (1 to WHATSAPP_CHAT_LOG_MAX,
  // default WHATSAPP_READ_DEFAULT), oldest first. Marks nothing.
  read(agentId: string, routeId: string, limit: unknown): WhatsAppReadResult;
  // The row's member answered the draft `entry` (entry.messaging is set).
  // beforeSend runs right before the reply leaves for the app, after every
  // check that can refuse; never for an answer that sends nothing. A throw
  // stops the send (task 9bc398c2).
  answer(
    entry: AskEntry,
    input: MessagingAnswerInput,
    beforeSend: () => void,
  ): Promise<WhatsAppAnswerResult>;
}

// A2: the first line of the answer, trimmed, is "Send" in any case. A prefix
// does not count.
export function isWhatsAppSendAnswer(text: string): boolean {
  const first = text.split(/\r?\n/, 1)[0] ?? "";
  return first.trim().toLowerCase() === WHATSAPP_SEND_OPTION.toLowerCase();
}

// A6: the message as it goes out: the row's prefix and one space, then the
// text. With no prefix, the text as the agent wrote it.
function whatsappOutgoingText(text: string, prefix?: string): string {
  return prefix ? `${prefix} ${text}` : text;
}

// The draft as the member reads it: the text as a quote, which the card
// draws as WhatsApp will show it.
function draftPrompt(routeName: string, text: string): string {
  return `WhatsApp reply to ${JSON.stringify(routeName)}:\n\n${quoteDraft(text)}`;
}

// The words after the answer's first line: a note the member added to Send.
const noteAfterFirstLine = (text: string) =>
  text.split(/\r?\n/).slice(1).join("\n").trim();

// The key in the sent ring that records an ask whose reply went out, so a
// later Send (after a refused notice, or a restart) sends nothing more.
const sentAskKey = (askId: string) => `ask:${askId}`;

type SendFailure = { ok: false; reason: "not_linked" | "failed" | "unknown" };

// A failed send as the route answers it.
function sendError(
  reason: SendFailure["reason"],
  what: "reply" | "message",
): { status: 502 | 504; code: string; error: string } {
  if (reason === "unknown")
    return {
      status: 504,
      code: "messaging_send_unknown",
      error:
        what === "reply"
          ? "WhatsApp did not answer in time, so the reply may have gone out. Check your phone before you send it again."
          : "WhatsApp did not answer in time, so the message may have gone out. Do not send it again.",
    };
  if (reason === "not_linked")
    return {
      status: 502,
      code: "messaging_not_linked",
      error:
        what === "reply"
          ? "WhatsApp is not connected. Check Integrations › Messages, then send again."
          : "WhatsApp is not connected right now. Try again in a few minutes, and tell the member if it still fails.",
    };
  return {
    status: 502,
    code: "messaging_send_failed",
    error:
      what === "reply"
        ? "WhatsApp did not send the reply. Try again."
        : "WhatsApp did not send the message. Try again.",
  };
}

export function createWhatsAppReplies(
  deps: WhatsAppRepliesDeps,
): WhatsAppReplies {
  // One answer for every agent that is not the row's: no agent learns which
  // rows exist.
  const notFound = {
    ok: false as const,
    status: 404 as const,
    code: "not_found",
    error: "no such row",
  };
  const routeDead = {
    status: 409 as const,
    code: "messaging_route_dead",
    error:
      "this row no longer delivers; the member must fix it on the Integrations page",
  };
  // A failure of the policy core on the row's agent: the rules made no
  // choice, so the answer names the code instead of calling the row dead.
  const uncheckedRoute = (problem: PolicyFailure) => ({
    ok: false as const,
    status: 500 as const,
    code: problem.failure,
    error: "Isomux could not check the row",
  });
  // The times of each row's recent direct sends, by member and row id.
  const directSends = new Map<string, number[]>();

  // The copies as the bridge reads them: each one's path in the agent's
  // files dir, never its bytes. Null when one is gone.
  function bridgeFiles(
    agentId: string,
    files: Attachment[],
  ): BridgeSendFile[] | null {
    const out: BridgeSendFile[] = [];
    for (const f of files) {
      const path = deps.filePath(agentId, f.filename);
      if (!path) return null;
      out.push({ path, name: f.originalName, mediaType: f.mediaType });
    }
    return out;
  }

  // Every part's id of a send that went out: the own-send filter and the
  // quote trigger (A7).
  function markSent(userId: string, result: { id: string; ids?: string[] }) {
    deps.sent.add(userId, result.ids ?? [result.id]);
  }

  // An agent's send in the chat log, or its echo, logged first, marked as
  // the agent's.
  // The message already went out: a log that cannot be written never fails
  // the send.
  function logSend(userId: string, chat: string, id: string, text: string) {
    try {
      logSendOrThrow(userId, chat, id, text);
    } catch {
      console.error("[whatsapp] a sent message was not saved in the chat log");
    }
  }
  function logSendOrThrow(
    userId: string,
    chat: string,
    id: string,
    text: string,
  ) {
    const log = deps.chatLog(userId, chat);
    const line = {
      id,
      ts: deps.now(),
      from: deps.memberName(userId),
      fromMe: true,
      text,
      agent: true as const,
    };
    if (!log.append(line)) log.mark([id], "agent");
  }

  return {
    read(agentId, routeId, limit) {
      const userId = deps.routes.rowMember(agentId, routeId);
      const route = userId ? deps.routes.get(userId, routeId) : null;
      if (
        !deps.agent(agentId) ||
        !userId ||
        !route ||
        route.agentId !== agentId
      )
        return notFound;
      let count = WHATSAPP_READ_DEFAULT;
      if (limit !== undefined) {
        const n =
          typeof limit === "string" && /^[0-9]+$/.test(limit)
            ? Number(limit)
            : NaN;
        if (!(n >= 1 && n <= WHATSAPP_CHAT_LOG_MAX))
          return {
            ok: false,
            status: 400,
            code: "invalid_limit",
            error: `limit must be a whole number from 1 to ${WHATSAPP_CHAT_LOG_MAX}`,
          };
        count = n;
      }
      const problem = route.dead ?? deps.routes.check(userId, route);
      // A failure of the policy core is a 500 with its code, never "dead".
      if (isPolicyFailure(problem)) return uncheckedRoute(problem);
      if (problem) return { ok: false, ...routeDead };
      const sentIds = deps.sent.of(userId);
      const messages = deps
        .chatLog(userId, route.chat)
        .lines()
        .slice(-count)
        .map((l) => ({
          from: l.from,
          text: l.text,
          ...kindFields({
            kind: l.kind,
            fileName: l.fileName,
            // The log stays when the row moves: only this agent's own files.
            savedAs: l.saved?.agentId === agentId ? l.saved.name : undefined,
          }),
          at: new Date(l.ts).toISOString(),
          ...(l.agent || sentIds.has(l.id) ? { agent: true as const } : {}),
        }));
      return { ok: true, messages };
    },

    async reply(agentId, routeId, text, files) {
      // The checks up to the cap, in order. Run again after the files are
      // copied: the row, the agent and the cap as they are then decide.
      const gate = ():
        | WhatsAppReplyFailure
        | {
            ok: true;
            userId: string;
            route: WhatsAppRoute;
            text: string;
            paths: string[];
          } => {
        const agent = deps.agent(agentId);
        // The row's member: the agent's manager, or an office owner who
        // routed a chat to it (task 0b53ff37).
        const userId = deps.routes.rowMember(agentId, routeId);
        const route = userId ? deps.routes.get(userId, routeId) : null;
        if (!agent || !userId || !route || route.agentId !== agentId)
          return notFound;
        if (
          typeof text !== "string" ||
          text.trim() === "" ||
          text.length > WHATSAPP_REPLY_MAX_CHARS
        )
          return {
            ok: false,
            status: 400,
            code: "invalid_text",
            error: `text must be 1 to ${WHATSAPP_REPLY_MAX_CHARS} characters`,
          };
        const field = replyFilesField(files, WHATSAPP_FILES);
        if (!field.ok) return field;
        const notAllowed = filesNotAllowed(agent, field.paths);
        if (notAllowed) return notAllowed;
        const problem = route.dead ?? deps.routes.check(userId, route);
        // A failure of the policy core is a 500 with its code, never "dead".
        if (isPolicyFailure(problem)) return uncheckedRoute(problem);
        if (problem) return { ok: false, ...routeDead };
        if (route.readOnly)
          return {
            ok: false,
            status: 409,
            code: "messaging_read_only",
            error: "this route is read only: you cannot answer in WhatsApp",
          };
        const capped = overCap(userId, route);
        if (capped) return capped;
        return { ok: true, userId, route, text, paths: field.paths };
      };

      // The cap of the row's mode, read now: a draft cap or a send cap.
      const recentSends = (userId: string) => {
        const key = `${userId}\n${routeId}`;
        const now = deps.now();
        const recent = (directSends.get(key) ?? []).filter(
          (t) => now - t < WHATSAPP_DIRECT_SENDS_WINDOW_MS,
        );
        directSends.set(key, recent);
        return recent;
      };
      const overCap = (
        userId: string,
        route: WhatsAppRoute,
      ): WhatsAppReplyFailure | null => {
        if (route.sendDirect === true)
          return recentSends(userId).length >= WHATSAPP_DIRECT_SENDS_MAX
            ? {
                ok: false,
                status: 429,
                code: "too_many_sends",
                error: `at most ${WHATSAPP_DIRECT_SENDS_MAX} messages to one row in ${WHATSAPP_DIRECT_SENDS_WINDOW_MS / 60_000} minutes; wait before you send again`,
              }
            : null;
        const open = deps.asks
          .listForAgent(agentId)
          .filter(
            (e) =>
              e.messaging?.app === WHATSAPP_APP &&
              e.messaging.routeId === routeId,
          ).length;
        return open >= WHATSAPP_DRAFTS_PER_ROUTE_MAX
          ? {
              ok: false,
              status: 429,
              code: "too_many_drafts",
              error: `at most ${WHATSAPP_DRAFTS_PER_ROUTE_MAX} replies to one row wait for the member`,
            }
          : null;
      };

      let checked = gate();
      if (!checked.ok) return checked;
      let attachments: Attachment[] = [];
      if (checked.paths.length > 0) {
        const taken = await takeReplyFiles(
          deps,
          agentId,
          checked.paths,
          WHATSAPP_FILES,
          notFound,
        );
        if (!taken.ok) return taken;
        attachments = taken.files;
        // The copy took time: every check and the cap as they are now
        // decide, with no wait from here to the draft or the count of the
        // try.
        checked = gate();
        if (!checked.ok) return checked;
      }
      const { userId, route } = checked;

      if (route.sendDirect === true) {
        const key = `${userId}\n${routeId}`;
        // A try counts: one that failed may still have gone out. Not linked
        // is the exception: that answer comes before the bridge.
        const now = deps.now();
        recentSends(userId).push(now);
        const sendFiles = bridgeFiles(agentId, attachments);
        if (!sendFiles)
          return {
            ok: false,
            status: 502,
            code: "messaging_send_failed",
            error:
              "Isomux could not read the copy of a file, so nothing went out. Try again.",
          };
        const outgoing = whatsappOutgoingText(checked.text, route.prefix);
        const result = await deps.supervisor.send(userId, {
          requestId: randomUUID(),
          chat: route.chat,
          text: outgoing,
          ...(sendFiles.length > 0 ? { files: sendFiles } : {}),
        });
        if (!result.ok) {
          // The map's list: another call may have pruned it meanwhile.
          const times = directSends.get(key) ?? [];
          const at = times.lastIndexOf(now);
          if (result.reason === "not_linked" && at >= 0) times.splice(at, 1);
          return { ok: false, ...sendError(result.reason, "message") };
        }
        // The own-send filter and the quote trigger (A7).
        markSent(userId, result);
        logSend(userId, route.chat, result.id, outgoing);
        return { ok: true, sent: true };
      }
      const made = deps.asks.create({
        agentId,
        memberUserId: userId,
        prompt: draftPrompt(route.name, checked.text),
        options: [WHATSAPP_SEND_OPTION, WHATSAPP_DONT_SEND_OPTION],
        // The card shows the copies, and the Send sends them.
        ...(attachments.length > 0
          ? { affordances: { readFiles: attachments } }
          : {}),
        messaging: { app: WHATSAPP_APP, routeId, text: checked.text },
      });
      if (!made.ok)
        return {
          ok: false,
          status: 429,
          code: "too_many_asks",
          error: "you have too many open asks",
        };
      return { ok: true, askId: made.entry.id };
    },

    async answer(entry, input, beforeSend) {
      const draft = entry.messaging;
      const userId = entry.memberUserId;
      if (!draft || !userId) throw new Error("not a messaging reply draft");
      // A draft that a later release made for another app (its route id is
      // not a WhatsApp row), or of a change to a message: this release cannot
      // send it.
      const known = draft.app === WHATSAPP_APP && !draft.change;
      const route = known ? deps.routes.get(userId, draft.routeId) : null;
      const label = JSON.stringify(route?.name ?? "the contact");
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
        "WhatsApp",
        label,
        draft.routeId,
        input,
        earlier,
      );
      if (tagged) return tagged;

      if (input.dismissed || !isWhatsAppSendAnswer(input.text ?? ""))
        return notSentAnswer("WhatsApp", label, input, earlier);

      if (!known)
        return {
          kind: "fail",
          status: 409,
          code: "messaging_app_unknown",
          error:
            "This version of Isomux cannot send this reply. Update Isomux, or answer Don't send.",
        };

      const note = noteAfterFirstLine(input.text ?? "");
      const sentText =
        `Sent: your WhatsApp reply to ${label} went out.` +
        (note ? ` The member added: ${note}` : "");
      // A5 does not apply to a reply that went out already: say so again.
      if (sentIds.has(sentAskKey(entry.id)))
        return {
          kind: "deliver",
          outcome: "replied",
          text: sentText,
          sent: true,
        };

      // A5: the row as it is now decides.
      const agent = deps.agent(entry.agentId);
      const problem =
        route && !route.dead ? deps.routes.check(userId, route) : null;
      // A failure of the policy core: a refusal with its code, never "that
      // row no longer reaches you".
      if (isPolicyFailure(problem)) return uncheckedAnswer(problem);
      if (
        !route ||
        route.agentId !== entry.agentId ||
        route.dead ||
        problem ||
        route.readOnly ||
        !agent
      )
        return refusedSendAnswer(
          "WhatsApp",
          label,
          "that row no longer reaches you",
          {
            code: "messaging_route_gone",
            reason:
              "this chat no longer goes to the agent that wrote the reply.",
          },
          maybeOut,
        );

      // The files the card showed: the copies made with the draft.
      const sendFiles = bridgeFiles(entry.agentId, entry.readFiles ?? []);
      if (!sendFiles)
        return refusedSendAnswer(
          "WhatsApp",
          label,
          "one of its files is gone from the office",
          {
            code: "messaging_files_gone",
            reason: "one of the reply's files is gone from the office.",
          },
          maybeOut,
        );

      // A4: the ask id is the request id, so the bridge sends a retry once
      // (with files, each part once).
      const outgoing = whatsappOutgoingText(draft.text, route.prefix);
      beforeSend();
      const result = await deps.supervisor.send(userId, {
        requestId: entry.id,
        chat: route.chat,
        text: outgoing,
        ...(sendFiles.length > 0 ? { files: sendFiles } : {}),
      });
      if (!result.ok)
        return { kind: "fail", ...sendError(result.reason, "reply") };
      // The ask key first: it is the guard against a second send. The
      // message ids feed the own-send filter and the quote trigger (A7).
      deps.sent.add(userId, [
        sentAskKey(entry.id),
        ...(result.ids ?? [result.id]),
      ]);
      logSend(userId, route.chat, result.id, outgoing);
      return {
        kind: "deliver",
        outcome: "replied",
        text: sentText,
        sent: true,
      };
    },
  };
}
