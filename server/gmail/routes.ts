// A member's Gmail routes: which emails reach which agent. The checks of the
// agent are those of the Telegram routes (server/telegram/routes.ts).

import type { PolicyFailure } from "../policy/core.ts";
import { isPolicyFailure } from "../policy/schedules.ts";
import { routeAgentProblem } from "../policy/senders.ts";
import type { AgentAccess } from "../../shared/agent-access.ts";
import {
  GMAIL_REPLY_MODES,
  GMAIL_ROUTE_NAME_MAX,
  GMAIL_ROUTES_MAX,
  GMAIL_TABS,
  gmailMatchKey,
  normaliseGmailSender,
  type GmailLabel,
  type GmailMatch,
  type GmailRoute,
  type GmailRouteCreateReq,
  type GmailRouteProblem,
  type GmailRouteUpdateReq,
  type GmailWriteMode,
} from "../../shared/gmail.ts";
import { normaliseWhatsAppRouteName } from "../../shared/whatsapp.ts";
import {
  listGmailMembers,
  readGmailRoutes,
  writeGmailRoutes,
} from "./store.ts";

export interface GmailRoutesDeps {
  stateRoot: string;
  now(): number;
  newId(): string;
  agent(
    agentId: string,
  ): { userId: string | null; access: AgentAccess; name: string } | null;
  // False while the boot still restores the agents. Absent: always true.
  agentsRestored?(): boolean;
  isOfficeOwner(userId: string): boolean;
  memberReachesAgentRoom(userId: string, agentId: string): boolean;
  // Whether Google gave the permission of this mode for the member's mailbox.
  allows(userId: string, mode: GmailWriteMode): boolean;
  onChange(userId: string): void;
}

export type GmailRouteResult =
  | { ok: true; route: GmailRoute }
  | {
      ok: false;
      status: 400 | 404 | 409 | 500;
      error: string;
      // A mode without Google's permission for it.
      noPermission?: true;
    };

export interface GmailRoutes {
  list(userId: string): GmailRoute[];
  // As stored, with no check of the agents.
  rows(userId: string): GmailRoute[];
  // 409 for a match that another route has, for a member with no mailbox, and
  // for a mode without Google's permission for it.
  create(userId: string, req: GmailRouteCreateReq): GmailRouteResult;
  update(
    userId: string,
    routeId: string,
    req: GmailRouteUpdateReq,
  ): GmailRouteResult;
  remove(userId: string, routeId: string): boolean;
  rowMember(agentId: string, routeId: string): string | null;
  // The live routes of this agent, with readOnly also those that take no reply.
  routesOf(
    agentId: string,
    opts?: { readOnly?: boolean },
  ): { id: string; name: string }[];
  check(
    userId: string,
    route: GmailRoute,
  ): GmailRouteProblem | null | PolicyFailure;
  // Sets the route to this mode after a sign-in that gave the permission. A
  // route that is gone or dead stays as it is.
  allowReplies(userId: string, routeId: string, mode: GmailWriteMode): void;
  checkAgent(agentId: string): void;
  checkMember(userId: string): void;
  checkAll(): void;
  // Gmail's labels as they are now: a renamed label gives its route the new
  // name, and a route whose label is gone is dead (label_gone). Null: the
  // mailbox is another one, and a label there with the same id is another label.
  labelsNow(userId: string, labels: readonly GmailLabel[] | null): void;
}

const PROBLEM_TEXT: Record<Exclude<GmailRouteProblem, "label_gone">, string> = {
  agent_gone: "that agent does not exist",
  agent_not_yours: "that agent belongs to another member",
  agent_chat_only: "that agent is limited to Chat",
  agent_out_of_rooms:
    "the agent is in a room you cannot access; ask an office owner to move it to one of your rooms or to give you access to its room",
};

// A label's name goes into the search between quotes, so it may hold none.
const searchable = (name: string) => name !== "" && !/["\p{Cc}]/u.test(name);

// A match from a request as it is stored, or null when it is none.
function matchOf(value: unknown): GmailMatch | null {
  if (typeof value !== "object" || value === null) return null;
  const match = value as Record<string, unknown>;
  switch (match.kind) {
    case "sender": {
      const sender =
        typeof match.value === "string"
          ? normaliseGmailSender(match.value)
          : null;
      return sender === null ? null : { kind: "sender", value: sender };
    }
    case "label": {
      const { labelId, name } = match;
      return typeof labelId === "string" &&
        /^[\w-]{1,200}$/.test(labelId) &&
        typeof name === "string" &&
        searchable(name)
        ? { kind: "label", labelId, name }
        : null;
    }
    case "tab": {
      const tab = GMAIL_TABS.find((t) => t === match.tab);
      return tab ? { kind: "tab", tab } : null;
    }
    default:
      return null;
  }
}

export function createGmailRoutes(deps: GmailRoutesDeps): GmailRoutes {
  const rows = (userId: string) => readGmailRoutes(deps.stateRoot, userId);
  const members = () => listGmailMembers(deps.stateRoot);

  function save(userId: string, next: GmailRoute[]): void {
    writeGmailRoutes(deps.stateRoot, userId, next);
    deps.onChange(userId);
  }

  const agentProblem = (userId: string, agentId: string) =>
    routeAgentProblem(userId, {
      agent: typeof agentId === "string" ? deps.agent(agentId) : null,
      isOfficeOwner: () => deps.isOfficeOwner(userId),
      roomAccess: () =>
        typeof agentId === "string" &&
        deps.memberReachesAgentRoom(userId, agentId),
    });

  // Saves the route as the member set it now: among `others`, with a match
  // of its own and an agent that may have it.
  function put(
    userId: string,
    route: GmailRoute,
    others: readonly GmailRoute[],
    save: () => void,
  ): GmailRouteResult {
    const key = gmailMatchKey(route.match);
    if (others.some((r) => gmailMatchKey(r.match) === key))
      return {
        ok: false,
        status: 409,
        error: "another route takes these emails",
      };
    const problem = agentProblem(userId, route.agentId);
    if (isPolicyFailure(problem))
      return { ok: false, status: 500, error: problem.failure };
    if (problem)
      return { ok: false, status: 400, error: PROBLEM_TEXT[problem] };
    save();
    return { ok: true, route };
  }

  const badName = {
    ok: false,
    status: 400,
    error: `a name is required, up to ${GMAIL_ROUTE_NAME_MAX} characters`,
  } as const;
  const badMatch = {
    ok: false,
    status: 400,
    error:
      "match must be a sender (an address or a domain), a label (labelId and name) or a tab",
  } as const;

  const badReplyMode = {
    ok: false,
    status: 400,
    error: `replyMode must be one of: ${GMAIL_REPLY_MODES.join(", ")}`,
  } as const;
  const noPermission = {
    ok: false,
    status: 409,
    error:
      "Google has not given the permission for this replyMode: the member signs in with Google for it in the route's form",
    noPermission: true,
  } as const;

  // The route with another reply mode, or why it cannot have it. "read" is
  // stored as no field. A route keeps the mode that it has without the
  // permission.
  function withReplyMode(
    userId: string,
    { replyMode: now, ...route }: GmailRoute,
    wanted: unknown,
  ): GmailRoute | typeof badReplyMode | typeof noPermission {
    const mode = GMAIL_REPLY_MODES.find((m) => m === wanted);
    if (!mode) return badReplyMode;
    if (mode === "read") return route;
    if (mode !== now && !deps.allows(userId, mode)) return noPermission;
    return { ...route, replyMode: mode };
  }

  const routes: GmailRoutes = {
    list(userId) {
      routes.checkMember(userId);
      return rows(userId);
    },

    rows,

    create(userId, req) {
      if (!members().includes(userId))
        return {
          ok: false,
          status: 409,
          error: "no Gmail mailbox is connected",
        };
      const name = normaliseWhatsAppRouteName(req.name);
      if (!name) return badName;
      const match = matchOf(req.match);
      if (!match) return badMatch;
      const existing = rows(userId);
      if (existing.length >= GMAIL_ROUTES_MAX)
        return {
          ok: false,
          status: 409,
          error: `at most ${GMAIL_ROUTES_MAX} routes`,
        };
      const route = withReplyMode(
        userId,
        {
          id: deps.newId(),
          name,
          agentId: req.agentId,
          match,
          createdAt: deps.now(),
        },
        req.replyMode === undefined ? "read" : req.replyMode,
      );
      if ("ok" in route) return route;
      return put(userId, route, existing, () =>
        save(userId, [...existing, route]),
      );
    },

    update(userId, routeId, req) {
      const existing = rows(userId);
      const current = existing.find((r) => r.id === routeId);
      if (!current) return { ok: false, status: 404, error: "no such route" };
      let next: GmailRoute = { ...current };
      if (req.name !== undefined) {
        const name = normaliseWhatsAppRouteName(req.name);
        if (!name) return badName;
        next.name = name;
      }
      if (req.agentId !== undefined) next.agentId = req.agentId;
      if (req.match !== undefined) {
        const match = matchOf(req.match);
        if (!match) return badMatch;
        next.match = match;
      }
      if (req.replyMode !== undefined) {
        const changed = withReplyMode(userId, next, req.replyMode);
        if ("ok" in changed) return changed;
        next = changed;
      }
      // An update that passes the check makes the route live again, but the
      // same label is still gone.
      if (
        current.dead !== "label_gone" ||
        gmailMatchKey(next.match) !== gmailMatchKey(current.match)
      )
        delete next.dead;
      return put(
        userId,
        next,
        existing.filter((r) => r !== current),
        () =>
          save(
            userId,
            existing.map((r) => (r === current ? next : r)),
          ),
      );
    },

    remove(userId, routeId) {
      const existing = rows(userId);
      const next = existing.filter((r) => r.id !== routeId);
      if (next.length === existing.length) return false;
      save(userId, next);
      return true;
    },

    rowMember(agentId, routeId) {
      for (const userId of members())
        if (rows(userId).some((r) => r.id === routeId && r.agentId === agentId))
          return userId;
      return null;
    },

    routesOf(agentId, opts) {
      return members().flatMap((userId) =>
        rows(userId)
          .filter(
            (r) =>
              r.agentId === agentId &&
              (opts?.readOnly || (r.replyMode ?? "read") !== "read") &&
              !r.dead &&
              routes.check(userId, r) === null,
          )
          .map(({ id, name }) => ({ id, name })),
      );
    },

    check(userId, route) {
      const problem = agentProblem(userId, route.agentId);
      if (!problem) return route.dead === "label_gone" ? route.dead : null;
      // A failure marks nothing dead: the caller answers it.
      if (isPolicyFailure(problem)) return problem;
      if (deps.agentsRestored?.() === false) return problem;
      const all = rows(userId);
      const stored = all.find((r) => r.id === route.id);
      if (stored && stored.dead !== problem) {
        stored.dead = problem;
        save(userId, all);
      }
      return problem;
    },

    allowReplies(userId, routeId, mode) {
      const all = rows(userId);
      const route = all.find((r) => r.id === routeId);
      if (!route || route.dead || routes.check(userId, route) !== null) return;
      const next = withReplyMode(userId, route, mode);
      if ("ok" in next) return;
      save(
        userId,
        all.map((r) => (r === route ? next : r)),
      );
    },

    checkAgent(agentId) {
      eachMember((userId) => {
        for (const route of rows(userId))
          if (route.agentId === agentId) routes.check(userId, route);
      });
    },

    checkMember(userId) {
      for (const route of rows(userId)) routes.check(userId, route);
    },

    checkAll() {
      eachMember((userId) => routes.checkMember(userId));
    },

    labelsNow(userId, labels) {
      const names = new Map(labels?.map((l) => [l.id, l.name]));
      let changed = false;
      const next = rows(userId).map((route): GmailRoute => {
        const { match, dead, ...rest } = route;
        if (match.kind !== "label") return route;
        // No label has this id, and no request can name it.
        const labelId = labels ? match.labelId : `gone:${route.id}`;
        const name = names.get(labelId) ?? "";
        const gone = !searchable(name);
        const nextName = gone ? match.name : name;
        const nextDead = gone
          ? (dead ?? "label_gone")
          : dead === "label_gone"
            ? undefined
            : dead;
        if (
          labelId === match.labelId &&
          nextName === match.name &&
          nextDead === dead
        )
          return route;
        changed = true;
        return {
          ...rest,
          match: { ...match, labelId, name: nextName },
          ...(nextDead ? { dead: nextDead } : {}),
        };
      });
      if (changed) save(userId, next);
    },
  };

  // One member whose file fails does not stop the others.
  function eachMember(work: (userId: string) => void): void {
    for (const userId of members())
      try {
        work(userId);
      } catch (err) {
        console.error(`[gmail] routes of ${userId} not checked:`, err);
      }
  }
  return routes;
}
