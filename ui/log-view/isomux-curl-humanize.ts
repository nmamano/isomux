// The curl card's sentence for a parsed request, from its query and its body.

import { shorten } from "../shorten.ts";
import type { Translator } from "../../shared/i18n/translate.ts";
import type { IsomuxCurlRequest } from "./isomux-curl.ts";
import type { RouteLabelKey } from "./isomux-curl-labels.ts";

// Cut on the text recording mode shows (ui/shorten.ts).
function truncateLabel(s: string, max: number): string {
  return shorten(s, max);
}

// One whole sentence per scope, never a scope word glued into a frame: word
// order and article differ per language (ruling 16). "boss" is the member
// scope's name before task f41c93e9, kept for curl cards in old transcripts.
const MEMORY_READ_KEYS: Record<string, RouteLabelKey> = {
  agent: "apiCall.memory.readAgent",
  room: "apiCall.memory.readRoom",
  office: "apiCall.memory.readOffice",
  member: "apiCall.memory.readMember",
  boss: "apiCall.memory.readMember",
};
const MEMORY_SAVE_KEYS: Record<string, RouteLabelKey> = {
  agent: "apiCall.memory.saveAgent",
  room: "apiCall.memory.saveRoom",
  office: "apiCall.memory.saveOffice",
  member: "apiCall.memory.saveMember",
  boss: "apiCall.memory.saveMember",
};
const MEMORY_REWRITE_KEYS: Record<string, RouteLabelKey> = {
  agent: "apiCall.memory.rewriteAgent",
  room: "apiCall.memory.rewriteRoom",
  office: "apiCall.memory.rewriteOffice",
  member: "apiCall.memory.rewriteMember",
  boss: "apiCall.memory.rewriteMember",
};

/**
 * Plain-language, parameter-aware description of a parsed request, e.g.
 * "Read memories for this agent" or "Send a message to Isomuxer4". Uses query
 * params, body fields, and (when available) an agent-id -> display-name
 * resolver. Returns null when the route has no specific phrasing; callers
 * fall back to `actionKey` (the static route label) or method + path.
 *
 * The translator is the first argument: this runs inside the card's render and
 * is not a component (internal-docs/i18n-loop.md, ruling 18).
 */
export function humanizeIsomuxRequest(
  i18n: Translator,
  req: IsomuxCurlRequest,
  resolveAgentName?: (id: string) => string | null,
): string | null {
  const t = i18n.t;
  const [pathOnly, queryStr] = req.path.split(/[?#]/);
  const segs = (pathOnly ?? "/").split("/").filter(Boolean);
  if (segs[0] === "api") segs.shift();
  let query: URLSearchParams;
  try {
    query = new URLSearchParams(queryStr ?? "");
  } catch {
    query = new URLSearchParams();
  }
  const field = (key: string): string | null =>
    req.bodyFields?.find((f) => f.key === key)?.value ?? null;
  const agentName = (id: string): string =>
    resolveAgentName?.(id) ?? truncateLabel(id, 18);
  const m = req.method;

  if (segs.length === 1 && segs[0] === "memory") {
    const scope = query.get("scope") ?? field("scope") ?? "";
    const known = Object.hasOwn(MEMORY_READ_KEYS, scope);
    if (m === "GET")
      return t(known ? MEMORY_READ_KEYS[scope] : "apiCall.memory.readAny");
    if (m === "POST")
      return t(known ? MEMORY_SAVE_KEYS[scope] : "apiCall.memory.save");
    if (m === "PUT")
      return t(
        known ? MEMORY_REWRITE_KEYS[scope] : "apiCall.memory.rewriteAny",
      );
  }

  // Task board (/api/tasks; the leading `api` segment was shifted off above)
  if (segs[0] === "tasks") {
    if (segs.length === 1) {
      if (m === "GET") {
        if (query.get("ids") !== null) return t("apiCall.tasks.listByIds");
        const status = query.get("status")?.split(",").join(", ");
        // ?roomId= narrows the board to one room ("" = office-global only). It
        // composes with ?status=, so it qualifies the same phrase rather than
        // replacing it - as a whole sentence per combination, because a
        // suffix glued onto a sentence does not survive translation.
        const room = query.get("roomId");
        const scope = room === null ? "any" : room === "" ? "global" : "room";
        if (status === "all")
          return t(
            scope === "any"
              ? "apiCall.tasks.listAll"
              : scope === "global"
                ? "apiCall.tasks.listAllGlobal"
                : "apiCall.tasks.listAllInRoom",
          );
        if (status)
          return t(
            scope === "any"
              ? "apiCall.tasks.listStatus"
              : scope === "global"
                ? "apiCall.tasks.listStatusGlobal"
                : "apiCall.tasks.listStatusInRoom",
            { status },
          );
        return t(
          scope === "any"
            ? "apiCall.tasks.listOpen"
            : scope === "global"
              ? "apiCall.tasks.listOpenGlobal"
              : "apiCall.tasks.listOpenInRoom",
        );
      }
      if (m === "POST") {
        const title = field("title");
        return title
          ? t("apiCall.tasks.createTitled", {
              title: truncateLabel(title, 40),
            })
          : t("apiCall.tasks.createPlain");
      }
    }
    if (segs.length === 2) {
      if (m === "PATCH") return t("apiCall.tasks.updateOne", { task: segs[1] });
      if (m === "DELETE")
        return t("apiCall.tasks.deleteOne", { task: segs[1] });
      if (m === "GET") return t("apiCall.tasks.readOne", { task: segs[1] });
    }
    if (segs.length === 3 && m === "POST") {
      if (segs[2] === "claim") {
        const assignee = field("assignee");
        return assignee
          ? t("apiCall.tasks.claimFor", { task: segs[1], assignee })
          : t("apiCall.tasks.claimOne", { task: segs[1] });
      }
      if (segs[2] === "done")
        return t("apiCall.tasks.markDone", { task: segs[1] });
    }
  }

  if (segs[0] === "agents") {
    // ?killed=1 flips the roster the route answers with, so it gets its own
    // phrase rather than the live-agent one. The card mirrors the server's
    // exact-value contract: a present non-"1" value is a 400 there, so it must
    // not be labelled as listing EITHER roster - "List office agents" would be
    // just as wrong as "List killed agents", since neither came back.
    if (segs.length === 1 && m === "GET") {
      const killed = query.get("killed");
      // ?back=1 lists back room agents one by one; like killed, only the
      // exact value is a list, and back is never combined with killed.
      const back = query.get("back");
      if (back !== null)
        return back === "1" && killed === null
          ? t("apiCall.agents.listWithBackRooms")
          : t("apiCall.agents.listInvalidBack");
      if (killed === null) return t("apiCall.agents.list");
      return killed === "1"
        ? t("apiCall.agents.listKilled")
        : t("apiCall.agents.listInvalidFilter");
    }
    if (segs.length === 1 && m === "POST") {
      const name = field("name");
      return name
        ? t("apiCall.agents.spawnNamed", { name: truncateLabel(name, 24) })
        : t("apiCall.agents.spawn");
    }
    if (segs.length === 2) {
      const who = agentName(segs[1]);
      if (m === "PATCH") return t("apiCall.agents.editSettings", { who });
      if (m === "DELETE") return t("apiCall.agents.remove", { who });
    }
    if (segs.length >= 3) {
      const who = agentName(segs[1]);
      const sub = segs[2];
      if (segs.length === 3) {
        if (sub === "messages" && m === "POST") {
          if (field("deliverAt"))
            return t("apiCall.agents.scheduleMessage", { who });
          // steer:true reaches the receiver during its current turn, which is
          // a different action to a reader watching the card - and "true" is matched
          // exactly so an explicit steer:false reads as the plain send it is.
          return field("steer") === "true"
            ? t("apiCall.agents.steerMessage", { who })
            : t("apiCall.agents.sendMessageTo", { who });
        }
        if (sub === "scheduled-messages" && m === "GET")
          return t("apiCall.agents.scheduledListFor", { who });
        if (sub === "read-file" && m === "POST")
          return t("apiCall.agents.shareFileDetail");
        if (sub === "preview-url" && m === "POST")
          return t("apiCall.agents.previewUrlDetail");
        if (sub === "browser" && m === "POST")
          return t("apiCall.agents.browserDetail");
        if (sub === "computer" && m === "POST")
          return t("apiCall.agents.computerDetail");
        if (sub === "diff" && m === "POST")
          return t("apiCall.agents.showDiffDetail");
        if (sub === "edit-file" && m === "POST")
          return t("apiCall.agents.offerFileDetail");
        if (sub === "terminal-command" && m === "POST")
          return t("apiCall.agents.suggestCommandDetail");
        if (sub === "secret-requests" && m === "POST")
          return t("apiCall.agents.requestSecret");
        if (sub === "sudo-requests" && m === "POST")
          return t("apiCall.agents.requestSudo");
        if (sub === "new-conversation" && m === "POST")
          return t("apiCall.agents.clearConversation", { who });
        if (sub === "handoff" && m === "POST")
          return t("apiCall.agents.handoffFor", { who });
        if (sub === "command" && m === "POST") {
          const command = field("text")?.trim().split(/\s+/)[0];
          return command
            ? t("apiCall.agents.runCommandOn", {
                command: truncateLabel(command, 32),
                who,
              })
            : t("apiCall.agents.runCommand");
        }
        if (sub === "send-now" && m === "POST")
          return t("apiCall.agents.flushQueue", { who });
        if (sub === "abort" && m === "POST")
          return t("apiCall.agents.interrupt", { who });
        if (sub === "resume" && m === "POST")
          return t("apiCall.agents.resume", { who });
        if (sub === "sessions" && m === "GET")
          return t("apiCall.agents.sessions", { who });
        if (sub === "queue" && m === "GET")
          return t("apiCall.agents.readQueue", { who });
        if (sub === "terminal" && m === "GET")
          return t("apiCall.agents.terminalFor", { who });
        // /logs is one route with three modes, so the label is chosen from the
        // query rather than the path - "Search" would be wrong two thirds of
        // the time.
        if (sub === "logs" && m === "GET") {
          const q = query.get("q");
          if (q)
            return t("apiCall.agents.logsSearchFor", {
              who,
              query: truncateLabel(q, 32),
            });
          if (query.get("around"))
            return t("apiCall.agents.logsAround", { who });
          if (query.get("session"))
            return t("apiCall.agents.logsSession", { who });
          return t("apiCall.agents.logsList", { who });
        }
        if (sub === "move" && m === "POST")
          return t("apiCall.agents.move", { who });
        if (sub === "manager" && m === "PUT")
          return t("apiCall.agents.setManager", { who });
        if (sub === "revive" && m === "POST")
          return t("apiCall.agents.revive", { who });
      }
      if (segs.length === 4) {
        if (sub === "scheduled-messages" && m === "DELETE")
          return t("apiCall.agents.scheduledCancelFor", { who });
        if (sub === "queue" && m === "DELETE")
          return t("apiCall.agents.cancelQueued", { who });
        if (sub === "messages" && m === "PATCH")
          return t("apiCall.agents.editMessage", { who });
      }
    }
  }

  if (segs[0] === "users" && segs.length === 2 && m === "PATCH") {
    const name = field("name");
    if (name)
      return t("apiCall.users.renameNamed", { name: truncateLabel(name, 24) });
    // Before task 744fa64a this route also wrote the member's instructions:
    // cards in old transcripts.
    if (field("memberPrompt") !== null) return t("apiCall.users.updatePrompt");
  }

  if (segs[0] === "users" && segs.length === 1 && m === "POST") {
    const name = field("name");
    return name
      ? t("apiCall.users.createNamed", { name: truncateLabel(name, 24) })
      : t("apiCall.users.create");
  }

  if (segs[0] === "rooms") {
    if (segs.length === 1 && m === "POST") {
      const name = field("name");
      return name
        ? t("apiCall.rooms.createNamed", { name: truncateLabel(name, 24) })
        : t("apiCall.rooms.create");
    }
    if (segs.length === 2) {
      if (m === "PATCH") {
        const name = field("name");
        if (name)
          return t("apiCall.rooms.rename", { name: truncateLabel(name, 24) });
        if (req.bodyFields?.some((f) => f.key === "pet"))
          return t("apiCall.rooms.setPet");
        if (req.bodyFields?.some((f) => f.key === "skin" || f.key === "decor"))
          return t("apiCall.rooms.setSkin");
        return t("apiCall.rooms.update");
      }
      if (m === "DELETE") return t("apiCall.rooms.close");
    }
    if (segs.length === 3) {
      // An old route, gone in task 744fa64a: cards in old transcripts.
      if (segs[2] === "settings" && m === "PUT")
        return t("apiCall.rooms.updateSettings");
      if (segs[2] === "swap-desks" && m === "POST")
        return t("apiCall.rooms.swapDesks");
    }
  }

  if (segs[0] === "cronjobs") {
    if (segs.length === 1) {
      if (m === "GET") return t("apiCall.cronjobs.list");
      if (m === "POST") return t("apiCall.cronjobs.create");
    }
    if (segs.length === 2) {
      if (m === "GET") return t("apiCall.cronjobs.read");
      if (m === "PATCH") return t("apiCall.cronjobs.update");
      if (m === "DELETE") return t("apiCall.cronjobs.delete");
    }
    if (segs.length === 3 && segs[2] === "runs") {
      if (m === "GET") return t("apiCall.cronjobs.listRuns");
      if (m === "POST") return t("apiCall.cronjobs.triggerRun");
    }
    if (segs.length === 4 && segs[2] === "runs" && m === "GET")
      return t("apiCall.cronjobs.readRun");
  }
  if (segs.length === 1 && segs[0] === "cron-runs" && m === "GET")
    return t("apiCall.cronjobs.listRecentRuns");

  // The index keeps the static label; a page read names the page.
  if (segs.length === 2 && segs[0] === "agent-reference" && m === "GET")
    return t("apiCall.agentReference.readPage", {
      page: truncateLabel(segs[1], 32),
    });

  return null;
}
