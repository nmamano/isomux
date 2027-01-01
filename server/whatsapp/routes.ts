// A member's WhatsApp contact rows (task d03a61d8, slice 2): the rules for
// adding, changing and removing a row, and the live checks on its agent.
// A row's agent is one the member manages, or any agent when the member is an
// office owner (task 0b53ff37: an owner can already give any agent another
// manager), and not at Chat stop (it could not reply). The chat cannot
// change: delete the row and add another.

import type { PolicyFailure } from "../policy/core.ts";
import { isPolicyFailure } from "../policy/schedules.ts";
import { routeAgentProblem } from "../policy/senders.ts";
import type { AgentAccess } from "../../shared/agent-access.ts";
import {
  WHATSAPP_PREFIX_MAX,
  WHATSAPP_ROUTES_MAX,
  normaliseWhatsAppPhone,
  normaliseWhatsAppPrefix,
  normaliseWhatsAppRouteName,
  type WhatsAppRoute,
  type WhatsAppRouteCreateReq,
  type WhatsAppRouteDead,
  type WhatsAppRouteTrigger,
  type WhatsAppRouteUpdateReq,
} from "../../shared/whatsapp.ts";
import { WHATSAPP_CHAT_RE, removeChatLog } from "./chat-log.ts";
import { readRoutes, writeRoutes, type RoutesFile } from "./routes-store.ts";
import { listMemberDirs } from "./store.ts";

export interface WhatsAppRoutesDeps {
  stateRoot: string;
  now(): number;
  newId(): string;
  agent(
    agentId: string,
  ): { userId: string | null; access: AgentAccess; name: string } | null;
  // The linked phone, or null when the member is not linked.
  linkedPhone(userId: string): string | null;
  // False while the boot still restores the agents: until then a missing agent
  // may only not be back yet, so check() marks nothing. Absent: always true.
  agentsRestored?(): boolean;
  isOfficeOwner(userId: string): boolean;
  // The member reaches the agent's room as its direct message to the agent
  // would (row 2's room check): a route acts with the member's reach.
  memberReachesAgentRoom(userId: string, agentId: string): boolean;
  // Every member with a linked WhatsApp.
  linkedMembers(): string[];
  // The rows changed: the bridge gets the new allowlist.
  onChange(userId: string): void;
}

export type WhatsAppRouteResult =
  | { ok: true; route: WhatsAppRoute }
  | { ok: false; status: 400 | 404 | 409 | 500; error: string };

export interface WhatsAppRoutes {
  list(userId: string): WhatsAppRoute[];
  create(userId: string, req: WhatsAppRouteCreateReq): WhatsAppRouteResult;
  update(
    userId: string,
    routeId: string,
    req: WhatsAppRouteUpdateReq,
  ): WhatsAppRouteResult;
  remove(userId: string, routeId: string): boolean;
  get(userId: string, routeId: string): WhatsAppRoute | null;
  // The member whose row `routeId` reaches agent `agentId`, or null: the
  // agent's manager first, then each office owner with a link. A reply finds
  // its row through this, since the row's member need not manage the agent.
  rowMember(agentId: string, routeId: string): string | null;
  // The live rows that reach agent `agentId`, of the members rowMember
  // looks at: the ones a reply from the agent can use (task 682fd65a).
  // readOnly: also the Read only rows, which take no reply.
  routesOf(
    agentId: string,
    opts?: { readOnly?: boolean },
  ): { id: string; name: string }[];
  // The member's rows as stored, with no check of their agents: a read that
  // never writes, for the step-ask predicate.
  rows(userId: string): WhatsAppRoute[];
  // Why this agent cannot be a row's agent for this member now, or null.
  // A PolicyFailure: the rules made no choice; each caller answers it on
  // purpose and nothing is marked dead.
  agentProblem(
    userId: string,
    agentId: string,
  ): WhatsAppRouteDead | null | PolicyFailure;
  // The live row for a chat (a dead row delivers nothing).
  forChat(userId: string, chat: string): WhatsAppRoute | null;
  // The chats of the live rows: the bridge's allowlist.
  allowlist(userId: string): string[];
  // Re-reads the row's agent; marks the row dead and returns the reason.
  check(
    userId: string,
    route: WhatsAppRoute,
  ): WhatsAppRouteDead | null | PolicyFailure;
  // The agent was killed or got another manager or access stop: every row of
  // any member to it is checked, so a row that stops fitting is dead at once
  // and a revive does not bring it back.
  checkAgent(agentId: string): void;
  // Checks each row of the member (after they lose the office owner role or
  // a room grant).
  checkMember(userId: string): void;
  // Checks every row of every member with a rows file, one member at a time
  // (a member whose file fails is logged and skipped): the boot sweep, after
  // the agents and rooms are restored.
  checkAll(): void;
  // A link was accepted: rows made for another phone are dropped.
  onLinked(userId: string, phone: string): void;
}

const isTrigger = (v: unknown): v is WhatsAppRouteTrigger =>
  v === "mention" || v === "all";

type Refusal = { ok: false; status: 400 | 404 | 409 | 500; error: string };

const refuse = (status: 400 | 404 | 409 | 500, error: string): Refusal => ({
  ok: false,
  status,
  error,
});

type SettingKey = "sendDirect" | "readOnly" | "prefix" | "ownMessages";

// The reply settings of a create or an update, checked: the keys to set and
// the keys to delete (false and a blank prefix are stored as no key), or a
// refusal. A right that is turned on turns the other one off.
export function replySettings(req: {
  sendDirect?: unknown;
  readOnly?: unknown;
  prefix?: unknown;
  ownMessages?: unknown;
}):
  | {
      ok: true;
      set: Partial<WhatsAppRoute>;
      clear: SettingKey[];
    }
  | Refusal {
  const set: Partial<WhatsAppRoute> = {};
  const clear: SettingKey[] = [];
  if (req.sendDirect === true && req.readOnly === true)
    return refuse(400, "sendDirect and readOnly cannot both be true");
  for (const key of ["sendDirect", "readOnly", "ownMessages"] as const) {
    if (req[key] === undefined) continue;
    if (typeof req[key] !== "boolean")
      return refuse(400, `${key} must be true or false`);
    if (req[key]) set[key] = true;
    else clear.push(key);
  }
  if (set.sendDirect) clear.push("readOnly");
  if (set.readOnly) clear.push("sendDirect");
  if (req.prefix !== undefined) {
    const prefix =
      typeof req.prefix === "string"
        ? normaliseWhatsAppPrefix(req.prefix)
        : null;
    if (prefix === null)
      return refuse(
        400,
        `prefix must be at most ${WHATSAPP_PREFIX_MAX} characters on one line`,
      );
    if (prefix) set.prefix = prefix;
    else clear.push("prefix");
  }
  return { ok: true, set, clear };
}

// The rows are read from disk at each call: the files are small, and an
// unlink deletes the directory under any cache.
export function createWhatsAppRoutes(deps: WhatsAppRoutesDeps): WhatsAppRoutes {
  const read = (userId: string): RoutesFile =>
    readRoutes(deps.stateRoot, userId);
  const write = (userId: string, file: RoutesFile) =>
    writeRoutes(deps.stateRoot, userId, file);

  // Why this agent cannot be a row's agent for this member, or null.
  // sender.route (server/policy/senders.ts): the agent exists, is the
  // member's own or the member is an office owner, is not at Chat, and is in
  // a room the member reaches (Isomux PM, 2026-12-06).
  function agentProblem(
    userId: string,
    agentId: string,
  ): WhatsAppRouteDead | null | PolicyFailure {
    const agent = typeof agentId === "string" ? deps.agent(agentId) : null;
    return routeAgentProblem(userId, {
      agent,
      isOfficeOwner: () => deps.isOfficeOwner(userId),
      roomAccess: () =>
        typeof agentId === "string" &&
        deps.memberReachesAgentRoom(userId, agentId),
    });
  }

  const AGENT_ERRORS: Record<WhatsAppRouteDead, string> = {
    agent_gone: "no such agent",
    agent_not_yours:
      "the agent must be one you manage; an office owner may pick any agent",
    agent_chat_only: "an agent at Chat stop cannot reply",
    agent_out_of_rooms:
      "the agent is in a room you cannot access; ask an office owner to move it to one of your rooms or to give you access to its room",
  };

  const routes: WhatsAppRoutes = {
    // Each row's agent is checked again, so a dead row shows as dead.
    list(userId) {
      routes.checkMember(userId);
      return read(userId).routes;
    },

    create(userId, req) {
      const phone = deps.linkedPhone(userId);
      if (phone === null) return refuse(400, "link WhatsApp first");
      const name =
        typeof req.name === "string"
          ? normaliseWhatsAppRouteName(req.name)
          : null;
      if (name === null)
        return refuse(400, "name must be 1 to 60 characters on one line");
      let chat: string;
      if ("phone" in req) {
        const digits =
          typeof req.phone === "string"
            ? normaliseWhatsAppPhone(req.phone)
            : null;
        if (digits === null)
          return refuse(
            400,
            "phone must be the full number, starting with + and the country code",
          );
        chat = `${digits}@s.whatsapp.net`;
      } else {
        if (typeof req.chat !== "string" || !WHATSAPP_CHAT_RE.test(req.chat))
          return refuse(400, "not a WhatsApp chat");
        chat = req.chat;
      }
      const group = chat.endsWith("@g.us");
      const trigger = "trigger" in req ? req.trigger : undefined;
      if (trigger !== undefined && (!group || !isTrigger(trigger)))
        return refuse(400, "a trigger is for a group only: mention or all");
      const settings = replySettings(req);
      if (!settings.ok) return settings;
      const problem = agentProblem(userId, req.agentId);
      if (isPolicyFailure(problem)) return refuse(500, problem.failure);
      if (problem) return refuse(400, AGENT_ERRORS[problem]);
      const file = read(userId);
      if (file.routes.some((r) => r.chat === chat))
        return refuse(409, "this chat already has a row");
      if (file.routes.length >= WHATSAPP_ROUTES_MAX)
        return refuse(409, `at most ${WHATSAPP_ROUTES_MAX} rows`);
      const route: WhatsAppRoute = {
        id: deps.newId(),
        chat,
        group,
        name,
        agentId: req.agentId,
        ...(group ? { trigger: trigger ?? "mention" } : {}),
        createdAt: deps.now(),
        ...(req.sendDirect === undefined && req.readOnly === undefined
          ? { readOnly: true as const }
          : {}),
        ...settings.set,
      };
      write(userId, { phone, routes: [...file.routes, route] });
      deps.onChange(userId);
      return { ok: true, route };
    },

    update(userId, routeId, req) {
      const file = read(userId);
      const index = file.routes.findIndex((r) => r.id === routeId);
      if (index < 0) return refuse(404, "no such row");
      const next: WhatsAppRoute = { ...file.routes[index] };
      if (req.name !== undefined) {
        const name =
          typeof req.name === "string"
            ? normaliseWhatsAppRouteName(req.name)
            : null;
        if (name === null)
          return refuse(400, "name must be 1 to 60 characters on one line");
        next.name = name;
      }
      if (req.trigger !== undefined) {
        if (!next.group || !isTrigger(req.trigger))
          return refuse(400, "a trigger is for a group only: mention or all");
        next.trigger = req.trigger;
      }
      if (req.agentId !== undefined) {
        if (typeof req.agentId !== "string")
          return refuse(400, "no such agent");
        next.agentId = req.agentId;
      }
      const settings = replySettings(req);
      if (!settings.ok) return settings;
      Object.assign(next, settings.set);
      for (const key of settings.clear) delete next[key];
      const problem = agentProblem(userId, next.agentId);
      if (isPolicyFailure(problem)) return refuse(500, problem.failure);
      if (problem) return refuse(400, AGENT_ERRORS[problem]);
      // A row that passes the checks again is live again.
      delete next.dead;
      file.routes[index] = next;
      write(userId, file);
      deps.onChange(userId);
      return { ok: true, route: next };
    },

    remove(userId, routeId) {
      const file = read(userId);
      const routes = file.routes.filter((r) => r.id !== routeId);
      if (routes.length === file.routes.length) return false;
      write(userId, { ...file, routes });
      // The chat's log goes with its row.
      for (const r of file.routes)
        if (r.id === routeId) removeChatLog(deps.stateRoot, userId, r.chat);
      deps.onChange(userId);
      return true;
    },

    get: (userId, routeId) =>
      read(userId).routes.find((r) => r.id === routeId) ?? null,

    routesOf(agentId, opts) {
      const manager = deps.agent(agentId)?.userId ?? null;
      const owners = deps
        .linkedMembers()
        .filter((userId) => userId !== manager && deps.isOfficeOwner(userId));
      return (manager ? [manager, ...owners] : owners).flatMap((userId) =>
        read(userId)
          .routes.filter(
            (r) =>
              r.agentId === agentId &&
              !r.dead &&
              (opts?.readOnly || !r.readOnly) &&
              routes.check(userId, r) === null,
          )
          .map((r) => ({ id: r.id, name: r.name })),
      );
    },

    rowMember(agentId, routeId) {
      const manager = deps.agent(agentId)?.userId ?? null;
      const owners = deps
        .linkedMembers()
        .filter((userId) => userId !== manager && deps.isOfficeOwner(userId));
      for (const userId of manager ? [manager, ...owners] : owners) {
        if (routes.get(userId, routeId)?.agentId === agentId) return userId;
      }
      return null;
    },

    rows: (userId) => read(userId).routes,

    agentProblem,

    forChat: (userId, chat) =>
      read(userId).routes.find((r) => r.chat === chat && !r.dead) ?? null,

    allowlist: (userId) =>
      read(userId)
        .routes.filter((r) => !r.dead)
        .map((r) => r.chat),

    check(userId, route) {
      const problem = agentProblem(userId, route.agentId);
      if (!problem) return null;
      // A failure marks nothing dead: the caller answers it.
      if (isPolicyFailure(problem)) return problem;
      if (deps.agentsRestored?.() === false) return problem;
      const file = read(userId);
      const stored = file.routes.find((r) => r.id === route.id);
      if (stored && stored.dead !== problem) {
        stored.dead = problem;
        write(userId, file);
        deps.onChange(userId);
      }
      return problem;
    },

    // Every member with a rows file, linked or not: a link to the same
    // phone again keeps the rows.
    checkAgent(agentId) {
      for (const { userId } of listMemberDirs(deps.stateRoot)) {
        try {
          for (const route of read(userId).routes)
            if (route.agentId === agentId) routes.check(userId, route);
        } catch (err) {
          console.error(`[whatsapp] rows of ${userId} not checked:`, err);
        }
      }
    },

    checkMember(userId) {
      for (const route of read(userId).routes) routes.check(userId, route);
    },

    checkAll() {
      for (const { userId } of listMemberDirs(deps.stateRoot)) {
        try {
          routes.checkMember(userId);
        } catch (err) {
          console.error(`[whatsapp] rows of ${userId} not checked:`, err);
        }
      }
    },

    onLinked(userId, phone) {
      const file = read(userId);
      if (file.phone === phone) return;
      const dropped = file.phone !== null && file.routes.length > 0;
      write(userId, { phone, routes: file.phone === null ? file.routes : [] });
      if (dropped)
        for (const r of file.routes)
          removeChatLog(deps.stateRoot, userId, r.chat);
      if (dropped) deps.onChange(userId);
    },
  };
  return routes;
}
