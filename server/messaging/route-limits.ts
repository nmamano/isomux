// How much an agent may send on one Discord or Telegram route: the messages
// in a time window on a route without the Send step, and the drafts that
// wait for the member on one with it. An edit counts as a message, and a
// change that waits as a draft (task bf6e1771).

import type { AskStore } from "../asks.ts";
import type { MessagingReplyFailure } from "./replies.ts";

export interface RouteLimits {
  // A refusal when the route is at its limit now, else null.
  sends(userId: string, routeId: string): MessagingReplyFailure | null;
  drafts(agentId: string, routeId: string): MessagingReplyFailure | null;
  // One more message left for the app.
  count(userId: string, routeId: string): void;
}

// A refusal when `max` drafts of the agent wait on the route, else null.
export function draftsAtLimit(
  deps: { app: string; asks: Pick<AskStore, "listForAgent">; max: number },
  agentId: string,
  routeId: string,
): MessagingReplyFailure | null {
  const waiting = deps.asks
    .listForAgent(agentId)
    .filter(
      (e) => e.messaging?.app === deps.app && e.messaging.routeId === routeId,
    ).length;
  return waiting >= deps.max
    ? {
        ok: false,
        status: 429,
        code: "too_many_drafts",
        error: `at most ${deps.max} drafts for one route wait for the member`,
      }
    : null;
}

export function createRouteLimits(deps: {
  app: string;
  asks: Pick<AskStore, "listForAgent">;
  maxSends: number;
  windowMs: number;
  maxDrafts: number;
  now(): number;
}): RouteLimits {
  // The times of each route's recent messages, by member and route id.
  const times = new Map<string, number[]>();

  function recent(userId: string, routeId: string): number[] {
    const key = `${userId}\n${routeId}`;
    const now = deps.now();
    const kept = (times.get(key) ?? []).filter((t) => now - t < deps.windowMs);
    times.set(key, kept);
    return kept;
  }

  return {
    sends: (userId, routeId) =>
      recent(userId, routeId).length >= deps.maxSends
        ? {
            ok: false,
            status: 429,
            code: "too_many_sends",
            error: `at most ${deps.maxSends} messages to one route in ${deps.windowMs / 60_000} minutes; wait before you send again`,
          }
        : null,
    drafts: (agentId, routeId) =>
      draftsAtLimit({ ...deps, max: deps.maxDrafts }, agentId, routeId),
    count: (userId, routeId) => {
      recent(userId, routeId).push(deps.now());
    },
  };
}
