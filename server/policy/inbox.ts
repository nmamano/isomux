// An agent and the inboxes of its manager's API tokens (task 4e85b97d):
//
// - token.write: the agent writes to a token (apiTokenInboxSenderOf in
//   server/api-tokens.ts makes the lookups).
// - token.list: the agent lists the tokens it may write to, by name.
//
// The rules are in rules/inbox.cedar.

import type { AgentAccess } from "../../shared/agent-access.ts";
import { decide, type PolicyRequest, type TokenInboxFacts } from "./core.ts";
import { stopRank } from "./facts.ts";

export type TokenWriteRequest = Extract<
  PolicyRequest,
  { action: "token.write" }
>;

// `access`: the agent's live stop. `rooms`: the token's own room limit, null
// for none.
export function tokenWriteRequest(
  access: AgentAccess,
  token: Omit<TokenInboxFacts, "roomLimited" | "roomInToken"> & {
    rooms: readonly string[] | null;
    agentRoomId: string;
  },
): TokenWriteRequest {
  const { rooms, agentRoomId, ...facts } = token;
  return {
    action: "token.write",
    principal: { stopRank: stopRank(access) },
    resource: {
      ...facts,
      roomLimited: rooms !== null,
      roomInToken: rooms !== null && rooms.includes(agentRoomId),
    },
    context: {},
  };
}

// A failure of the policy core refuses, as a deny does.
export function mayWriteToToken(request: TokenWriteRequest): boolean {
  return decide(request).allow;
}

export function mayListTokenInboxes(access: AgentAccess): boolean {
  return decide({
    action: "token.list",
    principal: { stopRank: stopRank(access) },
    resource: {},
    context: {},
  }).allow;
}
