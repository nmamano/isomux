// The texts of a refused write between an API token and an agent. Each names
// the next step, and never a wider token (task 4e85b97d).

import { belowStandard, type AgentAccess } from "../shared/agent-access.ts";
import type { ApiTokenRefusalCase } from "./api-tokens.ts";

export const API_TOKEN_UNAVAILABLE = "api_token_unavailable";

// An agent's write to a token that it may not write to. One text for each
// kind of agent, whatever the reason: an agent does not learn which tokens
// exist.
export function apiTokenUnavailableText(access: AgentAccess): string {
  return belowStandard(access)
    ? "You cannot write to this API token. You can write to a token of your manager after it writes to you, or when it is limited to rooms and your room is one of them. Ask your manager for a token limited to your room, with only Agents and messages."
    : "You cannot write to this API token. It must be a live token of your manager, and if it is limited to rooms, your room must be one of them. Ask your manager for the ID on the token's card.";
}

export const API_TOKEN_LIST_REFUSED =
  "Only an agent at Office, Folder or Web access lists API tokens. Ask your manager for the ID on the token's card.";

// `tokenId`: the caller's own token, for the agent's write.
const nextStep = (refusal: ApiTokenRefusalCase, tokenId: string): string =>
  refusal === "writeFirst"
    ? `Ask the agent to write to this token first (ID ${tokenId}).`
    : OTHER_STEP[refusal];
const OTHER_STEP: Readonly<
  Record<Exclude<ApiTokenRefusalCase, "writeFirst">, string>
> = {
  newToken:
    "Make a token limited to the agent's room, with only Agents and messages at Read and write. Then ask the agent to write to that token first. For that, the agent needs Office access or higher.",
  otherManager:
    "The token's member does not manage this agent, so it cannot write to the token. Ask the agent's manager for a token, or use an agent that the token's member manages.",
};

// A token's write to an agent that can do more than the token.
export function agentOutsideTokenText(
  refusal: ApiTokenRefusalCase,
  tokenId: string,
): string {
  return `This agent can do more than this API token allows, so the token can only reply to it. ${nextStep(refusal, tokenId)}`;
}

// A replies-only token's write to an agent that did not write to it.
export function repliesOnlyTokenText(
  refusal: ApiTokenRefusalCase,
  tokenId: string,
): string {
  return `This API token can only reply to an agent that wrote to it first. ${nextStep(refusal, tokenId)}`;
}
