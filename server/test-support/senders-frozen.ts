// The TS outside-sender rules as they decided before the switch (task
// 00d83732, slice 16), copied verbatim from main 6d5d6d42 apart from names:
// agentProblem (the same rule in server/discord/routes.ts and
// server/whatsapp/routes.ts; Discord's takes an unknown-typed id) and the
// bot-or-webhook drop of server/discord/inbound.ts take. TEST ONLY: no
// production file imports it, and it imports types only. It is the oracle
// of the sender grid. A later change to a sender rule edits
// rules/sender.cedar and this copy in the same commit.
//
// The switch adds a room condition (Isomux PM, 2026-12-06: a route acts
// with its member's reach): the grid expects "agent_out_of_rooms" on
// exactly the cells where this copy answers null and the member's own
// agent is in a room the member cannot reach.

import type { AgentAccess } from "../../shared/agent-access.ts";

export type FrozenRouteDead =
  "agent_gone" | "agent_not_yours" | "agent_chat_only";

export interface FrozenRouteDeps {
  agent(agentId: string): { userId: string | null; access: AgentAccess } | null;
  isOfficeOwner(userId: string): boolean;
}

export function frozenAgentProblem(
  userId: string,
  agentId: unknown,
  deps: FrozenRouteDeps,
): FrozenRouteDead | null {
  const agent = typeof agentId === "string" ? deps.agent(agentId) : null;
  if (!agent) return "agent_gone";
  if (agent.userId !== userId && !deps.isOfficeOwner(userId))
    return "agent_not_yours";
  if (agent.access === "chat") return "agent_chat_only";
  return null;
}

// take's drop, as a keep answer: true when the message goes on.
export function frozenAuthorKept(
  author: { bot: boolean },
  webhook: boolean,
  includeBots: boolean | undefined,
): boolean {
  return !((author.bot || webhook) && includeBots !== true);
}

// Slice 24 (task 00d83732): the Discord route match and the two loop
// guards, copied verbatim from main 01d1f024 apart from names. forPlace of
// server/discord/routes.ts, over the member's live routes (live(userId) in
// the original); take's own-bot drop of server/discord/inbound.ts; and the
// WhatsApp agent's own send of server/whatsapp/inbound.ts (onMessage, and
// the late echo in the flush).

export interface FrozenMatchRoute {
  botId: string;
  guildId: string;
  scope: "channel" | "category" | "server";
  targetId: string;
}

export interface FrozenMatchPlace {
  botId: string;
  guildId: string;
  channelId: string;
  categoryId: string | null;
}

export function frozenForPlace<R extends FrozenMatchRoute>(
  live: readonly R[],
  place: FrozenMatchPlace,
): R | null {
  const mine = live.filter(
    (r) => r.botId === place.botId && r.guildId === place.guildId,
  );
  return (
    mine.find((r) => r.scope === "channel" && r.targetId === place.channelId) ??
    (place.categoryId === null
      ? undefined
      : mine.find(
          (r) => r.scope === "category" && r.targetId === place.categoryId,
        )) ??
    mine.find((r) => r.scope === "server" && r.targetId === place.guildId) ??
    null
  );
}

// take: `if (msg.author.id === view.botUserId) return;` as a drop answer.
export function frozenDiscordOwnDropped(
  authorId: string,
  botUserId: string,
): boolean {
  return authorId === botUserId;
}

// onMessage `deps.sent(userId).has(msg.id)` and the flush's
// `sent.has(l.id)`: the agent's own send, never delivered.
export function frozenWhatsAppOwnSend(
  sent: { has(id: string): boolean },
  id: string,
): boolean {
  return sent.has(id);
}
