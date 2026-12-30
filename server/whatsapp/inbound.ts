// WhatsApp messages from routed chats to agents (task d03a61d8, slice 2).
//
// A message is dropped when its chat has no live row, its id was delivered
// before, or it is older than the link. Every other message goes in the
// chat's log (chat-log.ts, task 682fd65a), an agent's own send too, marked as
// the agent's (also one whose id the bridge reports after the message
// itself: the delivery marks it). A message counts, and wakes the agent,
// unless it is the member's own phone text on a row without ownMessages, a
// message in a group with trigger "mention" that neither mentions the linked
// account nor answers an agent's message, or a message over
// WHATSAPP_MAX_AGE_MS old when it arrives. Messages that count, in one chat,
// make one delivery WHATSAPP_BURST_QUIET_MS after the last, or
// WHATSAPP_BURST_MAX_MS after the first. A delivery carries every logged
// line not yet delivered and not the agent's; the lines that did not count
// in this burst go as context. The log is on disk, so the context survives a
// restart, and a line that counted in a burst a crash cut goes as context
// with the next delivery. A delivered line is marked in the log and in the
// seen ring.
//
// A delivery whose lines have files waits for them after its burst, up to
// WHATSAPP_FILES_WAIT_MS: nothing is fetched for a message that does not
// reach an agent. What comes in meanwhile joins the delivery, its file too.
// A file is saved for the agent that has the row when the file comes; the
// line of a file that did not come goes without a saved name, and is not
// tried again.

import type { PolicyFailure } from "../policy/core.ts";
import { echoAllowed } from "../policy/senders.ts";
import { formatMessagingSenderPrefix } from "../../shared/identity.ts";
import {
  WHATSAPP_APP,
  type WhatsAppRoute,
  type WhatsAppRouteDead,
} from "../../shared/whatsapp.ts";
import { WHATSAPP_UNKNOWN_SENDER, buildWhatsAppBlock } from "./block.ts";
import type { InboundLog, MessageNote } from "../messaging/message-log.ts";
import type {
  RefusedReason,
  SkipReason,
  UnreadableReason,
} from "../../shared/message-log.ts";
import type { ChatLog, ChatLogLine } from "./chat-log.ts";
import { mediaFileName } from "./media.ts";
import type { Attachment } from "../../shared/types.ts";
import {
  hasSavedFile,
  type BridgeMessage,
  type WhatsAppMediaRef,
  type WhatsAppMessageKind,
} from "./protocol.ts";
import type { IdRing } from "./routes-store.ts";
import type { WhatsAppClock } from "./supervisor.ts";

export const WHATSAPP_BURST_QUIET_MS = 5_000;
export const WHATSAPP_BURST_MAX_MS = 30_000;
// How long a delivery waits for its files, from the end of its burst.
export const WHATSAPP_FILES_WAIT_MS = 60_000;
// Downloads at once, for the whole office: each one holds a file's encrypted
// and plain bytes, and outside senders choose how many come.
export const WHATSAPP_DOWNLOADS_MAX = 3;
export const WHATSAPP_MAX_AGE_MS = 24 * 60 * 60_000;

export interface WhatsAppInboundDeps {
  clock: WhatsAppClock;
  // The member's live row for a chat, or null.
  route(userId: string, chat: string): WhatsAppRoute | null;
  // When the member's current link was accepted, or null when not linked.
  linkedAt(userId: string): number | null;
  seen(userId: string): IdRing;
  sent(userId: string): Pick<IdRing, "has">;
  // The chat's log (chat-log.ts).
  chatLog(userId: string, chat: string): ChatLog;
  // Re-reads the row's agent; a reason marks the row dead and delivers
  // nothing.
  // Not null (dead, or a failure of the policy core): the delivery is
  // skipped, and the lines stay undelivered in the chat log.
  check(
    userId: string,
    route: WhatsAppRoute,
  ): WhatsAppRouteDead | null | PolicyFailure;
  // Company sign-in paused this member: nothing is delivered, and the lines
  // stay undelivered in the chat log.
  paused(userId: string): boolean;
  memberName(userId: string): string;
  // The bytes of a message's file, "too_large", or null (media.ts).
  download(ref: WhatsAppMediaRef): Promise<Uint8Array | "too_large" | null>;
  // Saves the bytes in the agent's files, or null when it could not.
  saveFile(agentId: string, name: string, bytes: Uint8Array): Attachment | null;
  // The message log, bound to the member.
  log?(userId: string): InboundLog<WhatsAppRoute>;
  // Queues the text and its files to the row's agent; false when the agent
  // refused it. notes: the lines of the delivery, for the message log.
  deliver(
    userId: string,
    route: WhatsAppRoute,
    text: string,
    attachments: Attachment[],
    notes: MessageNote[],
  ): boolean;
}

export interface WhatsAppInbound {
  onMessage(userId: string, msg: BridgeMessage): void;
  // The office stops: every pending burst is delivered now, with the files
  // that are there.
  flushAll(): void;
  // The member's link is gone: their pending bursts are dropped.
  dropMember(userId: string): void;
}

// One chat's burst, and then the wait for its files. A download holds this
// object, so one that ends late never touches the chat's next burst.
interface Pending {
  userId: string;
  chat: string;
  // The messages that counted since the chat's last delivery, by id: the note
  // and the row that their message log row was written for.
  counted: Map<string, { note: MessageNote; route: WhatsAppRoute }>;
  quietTimer: unknown;
  maxTimer: unknown;
  // Set while it waits for its files.
  waitTimer: unknown;
  waiting: boolean;
  // Delivered or dropped: nothing more is fetched, saved or delivered for it.
  ended: boolean;
  // The files with no answer yet.
  open: number;
  // The saved files by message id, each with the agent that has it.
  files: Map<string, { agentId: string; file: Attachment }>;
  // The messages whose file is over the limit.
  tooLarge: Set<string>;
}

// Kinds with no file and nothing that the agent could read, unless they came
// with a text.
const UNSUPPORTED_KINDS: ReadonlySet<unknown> = new Set<WhatsAppMessageKind>([
  "contact",
  "location",
  "poll",
  "event",
  "other",
]);

// What a delivery takes now, or why nothing goes: every message that counted
// was an agent's own send (null), or a refusal.
interface Due {
  log: ChatLog;
  lines: ChatLogLine[];
  route: WhatsAppRoute;
}
type NotDue = { refused: RefusedReason } | null;

export function createWhatsAppInbound(
  deps: WhatsAppInboundDeps,
): WhatsAppInbound {
  const { clock } = deps;
  const pending = new Map<string, Pending>();
  // The files not yet asked for, and the downloads that run, of every chat.
  const queue: { p: Pending; line: ChatLogLine; media: WhatsAppMediaRef }[] =
    [];
  let downloads = 0;
  const keyOf = (userId: string, chat: string) => `${userId}\n${chat}`;

  function senderOf(
    userId: string,
    route: WhatsAppRoute,
    msg: BridgeMessage,
  ): string {
    if (msg.fromMe) return deps.memberName(userId);
    if (!msg.group) return route.name;
    // Never the contact's own WhatsApp name, and never a LID as a number.
    if (msg.senderName) return msg.senderName;
    return msg.senderPhone ? `+${msg.senderPhone}` : WHATSAPP_UNKNOWN_SENDER;
  }

  // Why the agent gets a message without its content, or null when it reads
  // it. saved: its file is in the agent's files.
  function unreadable(
    p: Pending,
    line: ChatLogLine,
    saved: boolean,
  ): UnreadableReason | null {
    if (line.kind?.startsWith("view-once")) return "view_once";
    if (hasSavedFile(line.kind) && !saved)
      return p.tooLarge.has(line.id) ? "too_large" : "download_failed";
    if (UNSUPPORTED_KINDS.has(line.kind) && line.text === "")
      return "unsupported";
    return null;
  }

  const noteOf = (
    route: WhatsAppRoute,
    line: Pick<ChatLogLine, "id" | "ts">,
    role: MessageNote["role"] = "message",
    reason?: SkipReason | UnreadableReason,
  ): MessageNote => ({
    place: route.id,
    key: line.id,
    messageId: line.id,
    at: line.ts,
    role,
    ...(reason ? { reason } : {}),
  });

  // The rows of the burst's messages that no delivery took. `except`: the ids
  // that one did.
  function refuseRest(
    p: Pending,
    reason: RefusedReason,
    except: ReadonlySet<string> = new Set(),
  ): void {
    const log = deps.log?.(p.userId);
    for (const [id, { note, route }] of p.counted)
      if (!except.has(id)) log?.refused(route, [note], reason);
  }

  function counts(
    userId: string,
    route: WhatsAppRoute,
    msg: BridgeMessage,
  ): boolean {
    // The member opted in per row: the group trigger is for the others.
    if (msg.fromMe) return route.ownMessages === true;
    if (!msg.group || route.trigger === "all") return true;
    return (
      msg.mentionsMe ||
      (msg.quotedId !== null && deps.sent(userId).has(msg.quotedId))
    );
  }

  function end(p: Pending): void {
    p.ended = true;
    clock.clearTimeout(p.quietTimer);
    clock.clearTimeout(p.maxTimer);
    clock.clearTimeout(p.waitTimer);
    const key = keyOf(p.userId, p.chat);
    if (pending.get(key) === p) pending.delete(key);
  }

  // The row that takes the chat now, after its check, or why none does.
  function rowNow(p: Pending): WhatsAppRoute | RefusedReason {
    if (deps.paused(p.userId)) return "paused";
    const route = deps.route(p.userId, p.chat);
    if (!route) return "route_gone";
    const problem = deps.check(p.userId, route);
    if (problem === null) return route;
    return typeof problem === "string" ? "route_gone" : "error";
  }

  function liveRoute(p: Pending): WhatsAppRoute | null {
    const row = rowNow(p);
    return typeof row === "string" ? null : row;
  }

  // The lines to deliver and their row, or why nothing goes.
  function dueOf(p: Pending): Due | NotDue {
    const log = deps.chatLog(p.userId, p.chat);
    // An agent's own send whose id came after the message: never delivered
    // (sender.echo). A failure of the policy core skips the delivery and
    // marks nothing: the lines stay undelivered in the chat log.
    const sent = deps.sent(p.userId);
    const all = log.lines().filter((l) => !l.delivered && !l.agent);
    const answers = all.map((l) => echoAllowed(sent.has(l.id)));
    if (answers.some((a) => a !== true && a !== false))
      return { refused: "error" };
    const echoes = all.filter((_, i) => answers[i] === false).map((l) => l.id);
    if (echoes.length > 0) log.mark(echoes, "agent");
    for (const id of echoes) {
      const row = p.counted.get(id);
      if (row) deps.log?.(p.userId).forget(row.route, [row.note]);
      p.counted.delete(id);
    }
    const lines = all.filter((_, i) => answers[i] === true);
    // Nothing counts: the context waits for the next line that does.
    if (!lines.some((l) => p.counted.has(l.id)))
      return p.counted.size > 0 ? { refused: "error" } : null;
    const route = rowNow(p);
    return typeof route === "string"
      ? { refused: route }
      : { log, lines, route };
  }

  // Delivers what is due, or ends the rows of what does not go.
  function finish(p: Pending, due: Due | NotDue): void {
    if (due === null) return;
    if ("refused" in due) refuseRest(p, due.refused);
    else deliver(p, due);
  }

  // The burst is over: the delivery goes, or waits for its files.
  function endBurst(p: Pending): void {
    clock.clearTimeout(p.quietTimer);
    clock.clearTimeout(p.maxTimer);
    try {
      const due = dueOf(p);
      if (due && "lines" in due && due.lines.some((l) => l.media)) {
        p.waiting = true;
        p.waitTimer = clock.setTimeout(() => flush(p), WHATSAPP_FILES_WAIT_MS);
        askFiles(p, due.lines);
        return;
      }
      end(p);
      finish(p, due);
    } catch {
      end(p);
      refuseRest(p, "error");
      console.error("[whatsapp] a WhatsApp delivery failed");
    }
  }

  function askFiles(p: Pending, lines: readonly ChatLogLine[]): void {
    for (const line of lines)
      if (line.media) {
        p.open++;
        queue.push({ p, line, media: line.media });
      }
    startDownloads();
  }

  function startDownloads(): void {
    while (downloads < WHATSAPP_DOWNLOADS_MAX) {
      const next = queue.shift();
      if (!next) return;
      if (next.p.ended) continue;
      downloads++;
      void fetchFile(next.p, next.line, next.media);
    }
  }

  // Never rejects.
  async function fetchFile(
    p: Pending,
    line: ChatLogLine,
    media: WhatsAppMediaRef,
  ): Promise<void> {
    try {
      const bytes = liveRoute(p) ? await deps.download(media) : null;
      if (bytes === "too_large") p.tooLarge.add(line.id);
      // The row may have moved, or stopped, during the download.
      const route = bytes && !p.ended ? liveRoute(p) : null;
      if (bytes && bytes !== "too_large" && route) {
        const name = mediaFileName(
          line.kind ?? "file",
          media.mediaType,
          line.fileName,
        );
        const file = deps.saveFile(route.agentId, name, bytes);
        if (file) p.files.set(line.id, { agentId: route.agentId, file });
      }
    } catch {
      console.warn("[whatsapp] a message's file was not saved");
    }
    downloads--;
    if (--p.open === 0 && !p.ended) flush(p);
    startDownloads();
  }

  // Delivers now, with the files that are there.
  function flush(p: Pending): void {
    end(p);
    try {
      finish(p, dueOf(p));
    } catch {
      refuseRest(p, "error");
      console.error("[whatsapp] a WhatsApp delivery failed");
    }
  }

  // The delivery's lines for the message log. A member's own line that only
  // rides along has no row. A message that counted for another row, which no
  // longer has the chat, leaves that row's log.
  function notesOf(
    p: Pending,
    route: WhatsAppRoute,
    lines: readonly ChatLogLine[],
    files: ReadonlyMap<string, Attachment>,
  ): MessageNote[] {
    const notes: MessageNote[] = [];
    for (const line of lines) {
      const row = p.counted.get(line.id);
      if (row) {
        if (row.route.id !== route.id)
          deps.log?.(p.userId).forget(row.route, [row.note]);
        const why = unreadable(p, line, files.has(line.id));
        notes.push(
          why
            ? noteOf(route, line, "unreadable", why)
            : noteOf(route, line, "message"),
        );
      } else if (!line.fromMe || route.ownMessages === true)
        notes.push(noteOf(route, line, "context"));
    }
    refuseRest(p, "error", new Set(lines.map((l) => l.id)));
    return notes;
  }

  function deliver(p: Pending, { log, lines, route }: Due): void {
    // Not a file that another agent has: the row moved during the wait.
    const files = new Map<string, Attachment>();
    for (const { id } of lines) {
      const saved = p.files.get(id);
      if (saved?.agentId === route.agentId) files.set(id, saved.file);
    }
    const text = buildWhatsAppBlock({
      routeId: route.id,
      routeName: route.name,
      memberName: deps.memberName(p.userId),
      direct: route.sendDirect === true,
      readOnly: route.readOnly === true,
      lines: lines.map((l) => ({
        from: l.from,
        text: l.text,
        kind: l.kind,
        fileName: l.fileName,
        savedAs: files.get(l.id)?.filename,
        ...(p.counted.has(l.id) ? {} : { context: true as const }),
      })),
      reservedChars:
        formatMessagingSenderPrefix(WHATSAPP_APP, route.name).length + 1,
    });
    const notes = notesOf(p, route, lines, files);
    // From here the delivery's own outcome settles the rows.
    p.counted.clear();
    if (!deps.deliver(p.userId, route, text, [...files.values()], notes)) {
      console.warn("[whatsapp] an agent did not take a WhatsApp delivery");
      return;
    }
    // The lines the block left out for space are delivered too: the agent
    // reads them with messaging_read.
    const ids = lines.map((l) => l.id);
    const saved = [...files].map(
      ([id, f]) => [id, { agentId: route.agentId, name: f.filename }] as const,
    );
    log.mark(ids, "delivered", new Map(saved));
    const seen = deps.seen(p.userId);
    for (const id of ids) seen.add(id);
  }

  return {
    onMessage(userId, msg) {
      const route = deps.route(userId, msg.chat);
      if (!route) return;
      const linkedAt = deps.linkedAt(userId);
      const now = clock.now();
      if (linkedAt === null || msg.ts < linkedAt) return;
      if (deps.seen(userId).has(msg.id)) return;
      const log = deps.chatLog(userId, msg.chat);
      const messages = deps.log?.(userId);
      const line: ChatLogLine = {
        id: msg.id,
        ts: msg.ts,
        from: senderOf(userId, route, msg),
        fromMe: msg.fromMe,
        text: msg.text,
        ...(msg.kind ? { kind: msg.kind } : {}),
        ...(msg.fileName ? { fileName: msg.fileName } : {}),
        ...(msg.media ? { media: msg.media } : {}),
      };
      const echo = echoAllowed(
        msg.ownSend === true || deps.sent(userId).has(msg.id),
      );
      if (echo === false) {
        // An agent's own send: logged as the agent's, never delivered.
        if (!log.append({ ...line, agent: true })) {
          log.mark([msg.id], "agent");
          messages?.forget(route, [noteOf(route, line)]);
        }
        return;
      }
      const counted = counts(userId, route, msg);
      const tooOld = now - msg.ts > WHATSAPP_MAX_AGE_MS;
      // The member's own line that only rides along has no row.
      const hasRow = !msg.fromMe || counted;
      const skip = tooOld ? "too_old" : counted ? null : "no_mention";
      const skipped = () => {
        if (hasRow && skip)
          messages?.skipped(route, [noteOf(route, line, "context", skip)]);
      };
      if (echo !== true) {
        // A failure of the policy core: a plain line that does not count, so
        // nothing wakes and nothing is lost. The flush's echo check marks it
        // as the agent's later when it is one.
        if (!log.append(line)) return;
        if (skip) skipped();
        else messages?.refused(route, [noteOf(route, line)], "error");
        return;
      }
      // A redelivery of a line already logged.
      if (!log.append(line)) return;
      const key = keyOf(userId, msg.chat);
      let p = pending.get(key);
      // A delivery that waits for its files takes this line too, as logged.
      if (p?.waiting)
        askFiles(
          p,
          log.lines().filter((l) => l.id === msg.id),
        );
      // A message over the age limit rides along as context only.
      if (skip) {
        skipped();
        return;
      }
      if (!p) {
        const started: Pending = {
          userId,
          chat: msg.chat,
          counted: new Map(),
          quietTimer: null,
          maxTimer: clock.setTimeout(
            () => endBurst(started),
            WHATSAPP_BURST_MAX_MS,
          ),
          waitTimer: null,
          waiting: false,
          ended: false,
          open: 0,
          files: new Map(),
          tooLarge: new Set(),
        };
        p = started;
        pending.set(key, p);
      }
      const note = noteOf(route, line);
      p.counted.set(msg.id, { note, route });
      messages?.waiting(route, [note]);
      if (p.waiting) return;
      const burst = p;
      clock.clearTimeout(p.quietTimer);
      p.quietTimer = clock.setTimeout(
        () => endBurst(burst),
        WHATSAPP_BURST_QUIET_MS,
      );
    },

    flushAll() {
      for (const p of [...pending.values()]) flush(p);
    },

    dropMember(userId) {
      for (const p of [...pending.values()])
        if (p.userId === userId) {
          end(p);
          refuseRest(p, "route_gone");
        }
    },
  };
}
