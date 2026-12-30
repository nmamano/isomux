// The two reads of the message log (opIds messages.log and messaging.log): a
// member's own rows, and what an agent may see of them
// (server/messaging/message-log.ts).
//
// LEAF over the executor and the log.

import {
  MESSAGE_LOG_LIMIT_DEFAULT,
  MESSAGE_LOG_LIMIT_MAX,
  type MessageSourcesResult,
} from "../../../shared/message-log.ts";
import type { Identity } from "../../identity/index.ts";
import {
  isLogCursor,
  type LinkRow,
  type LogScope,
  type MessageLog,
  type MessageLogQuery,
} from "../../messaging/message-log.ts";
import type { DecisionAnswer } from "../../policy/core.ts";
import { agentIdOf, fail, ok, type RouteHandler } from "../executor.ts";

export interface MessageLogDeps {
  list: MessageLog["list"];
  // The live routes that are the agent's own now, each with its member.
  routesOf(agentId: string): { routeId: string; userId: string }[];
  // messageLogReadAllowed: the whole log of the agent's manager.
  allOf(identity: Identity, userId: string): DecisionAnswer;
  // The links of one read of the member's own rows (server/messaging/links.ts).
  linksOf(userId: string): (row: LinkRow) => string | undefined;
  sources(userId: string): MessageSourcesResult;
}

type LogQuery = Omit<MessageLogQuery, "scopes">;
const LOG_QUERY_KEYS = ["problems", "source", "before", "limit"];

// The query of both log routes, or null when it is not understood.
function logQueryOf(query: URLSearchParams): LogQuery | null {
  for (const key of query.keys())
    if (!LOG_QUERY_KEYS.includes(key) || query.getAll(key).length > 1)
      return null;
  const problems = query.get("problems");
  const source = query.get("source");
  const before = query.get("before");
  const limit = query.get("limit") ?? String(MESSAGE_LOG_LIMIT_DEFAULT);
  if (problems !== null && problems !== "1") return null;
  if (before !== null && !isLogCursor(before)) return null;
  if (!/^\d{1,3}$/.test(limit)) return null;
  const count = Number(limit);
  if (count < 1 || count > MESSAGE_LOG_LIMIT_MAX) return null;
  return {
    limit: count,
    ...(problems !== null ? { problems: true } : {}),
    ...(source !== null ? { source } : {}),
    ...(before !== null ? { before } : {}),
  };
}

const badLogQuery = () =>
  fail(
    422,
    "invalid_request",
    `the query takes problems=1, source, before (a nextBefore) and limit (1 to ${MESSAGE_LOG_LIMIT_MAX})`,
  );

export function messageLogHandlers(
  deps: MessageLogDeps,
): Record<string, RouteHandler> {
  return {
    // The caller's own rows.
    "messages.log": (ctx) => {
      const { userId } = ctx.identity;
      const query = logQueryOf(ctx.query);
      if (!query) return badLogQuery();
      if (!userId) return ok(deps.list({ ...query, scopes: [] }));
      return ok(
        deps.list({
          ...query,
          scopes: [{ kind: "member", userId }],
          linkOf: deps.linksOf(userId),
        }),
      );
    },

    // The caller's sources, their agents and what got lost.
    "messages.sources": (ctx) => {
      const { userId } = ctx.identity;
      return userId
        ? ok(deps.sources(userId))
        : fail(403, "forbidden", "this caller has no messages of its own");
    },

    // The agent's rows on its own live routes, and all of its manager's when
    // the policy core allows it. A failure of the core gives no rows.
    "messaging.log": (ctx) => {
      const agentId = agentIdOf(ctx);
      const query = logQueryOf(ctx.query);
      if (!query) return badLogQuery();
      const { userId } = ctx.identity;
      const all = userId ? deps.allOf(ctx.identity, userId) : false;
      if (typeof all === "string") return fail(500, all);
      const scopes: LogScope[] =
        all && userId ? [{ kind: "member", userId }] : [];
      for (const route of deps.routesOf(agentId))
        if (!all || route.userId !== userId)
          scopes.push({ kind: "route", agentId, ...route });
      return ok(deps.list({ ...query, scopes }));
    },
  };
}
