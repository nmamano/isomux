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
import type { ChatLog, ChatLogLine } from "./chat-log.ts";
import { mediaFileName } from "./media.ts";
import type { Attachment } from "../../shared/types.ts";
import type { BridgeMessage, WhatsAppMediaRef } from "./protocol.ts";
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
  // The bytes of a message's file, or null (media.ts).
  download(ref: WhatsAppMediaRef): Promise<Uint8Array | null>;
  // Saves the bytes in the agent's files, or null when it could not.
  saveFile(agentId: string, name: string, bytes: Uint8Array): Attachment | null;
  // Queues the text and its files to the row's agent; false when the agent
  // refused it.
  deliver(
    userId: string,
    route: WhatsAppRoute,
    text: string,
    attachments: Attachment[],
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
  // The ids that counted since the chat's last delivery.
  counted: Set<string>;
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
}

// What a delivery takes now.
interface Due {
  log: ChatLog;
  lines: ChatLogLine[];
  route: WhatsAppRoute;
}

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

  // The row that takes the chat now, after its check, or null.
  function liveRoute(p: Pending): WhatsAppRoute | null {
    if (deps.paused(p.userId)) return null;
    const route = deps.route(p.userId, p.chat);
    return route && deps.check(p.userId, route) === null ? route : null;
  }

  // The lines to deliver and their row, or null when nothing goes.
  function dueOf(p: Pending): Due | null {
    const log = deps.chatLog(p.userId, p.chat);
    // An agent's own send whose id came after the message: never delivered
    // (sender.echo). A failure of the policy core skips the delivery and
    // marks nothing: the lines stay undelivered in the chat log.
    const sent = deps.sent(p.userId);
    const all = log.lines().filter((l) => !l.delivered && !l.agent);
    const answers = all.map((l) => echoAllowed(sent.has(l.id)));
    if (answers.some((a) => a !== true && a !== false)) return null;
    const echoes = all.filter((_, i) => answers[i] === false).map((l) => l.id);
    if (echoes.length > 0) log.mark(echoes, "agent");
    const lines = all.filter((_, i) => answers[i] === true);
    // Nothing counts: the context waits for the next line that does.
    if (!lines.some((l) => p.counted.has(l.id))) return null;
    const route = liveRoute(p);
    return route && { log, lines, route };
  }

  // The burst is over: the delivery goes, or waits for its files.
  function endBurst(p: Pending): void {
    clock.clearTimeout(p.quietTimer);
    clock.clearTimeout(p.maxTimer);
    try {
      const due = dueOf(p);
      if (due?.lines.some((l) => l.media)) {
        p.waiting = true;
        p.waitTimer = clock.setTimeout(() => flush(p), WHATSAPP_FILES_WAIT_MS);
        askFiles(p, due.lines);
        return;
      }
      end(p);
      if (due) deliver(p, due);
    } catch {
      end(p);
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
      // The row may have moved, or stopped, during the download.
      const route = bytes && !p.ended ? liveRoute(p) : null;
      if (bytes && route) {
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
      const due = dueOf(p);
      if (due) deliver(p, due);
    } catch {
      console.error("[whatsapp] a WhatsApp delivery failed");
    }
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
    if (!deps.deliver(p.userId, route, text, [...files.values()])) {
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
        if (!log.append({ ...line, agent: true })) log.mark([msg.id], "agent");
        return;
      }
      if (echo !== true) {
        // A failure of the policy core: a plain line that does not count, so
        // nothing wakes and nothing is lost. The flush's echo check marks it
        // as the agent's later when it is one.
        log.append(line);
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
      if (now - msg.ts > WHATSAPP_MAX_AGE_MS || !counts(userId, route, msg))
        return;
      if (!p) {
        const started: Pending = {
          userId,
          chat: msg.chat,
          counted: new Set(),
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
        };
        p = started;
        pending.set(key, p);
      }
      p.counted.add(msg.id);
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
      for (const p of [...pending.values()]) if (p.userId === userId) end(p);
    },
  };
}
