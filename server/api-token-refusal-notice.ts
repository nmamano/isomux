// Who hears that an agent refused an API token's message, and the text (task
// f02fee1f): the sender alone sees the 403, often a phone shortcut. So the
// token's member gets an ask that rings nobody, at most once a day for each
// token (claimApiTokenRefusalNotice). The agent needs no message.
//
// This module holds the pure parts; server/isomux-office.ts passes the
// office's readers.

import type { Translator } from "../shared/i18n/translate.ts";
import type { ApiTokenRefusalCase } from "./api-tokens.ts";
import { AGENT_DOES_NOT_FIT } from "./identity/agent-fit.ts";
import type { RefusedCall } from "./routes/executor.ts";

export interface ApiTokenRefusalNoticeDeps {
  // Takes the token's notice of the day, or null when none is due.
  claim: (tokenId: string) => { userId: string; name: string } | null;
  // The next step the refusal leaves.
  refusalCase: (tokenId: string, agentId: string) => ApiTokenRefusalCase;
  agentName: (agentId: string) => string | null;
  // Opens or re-raises the member's ask with this key.
  pageMember: (
    userId: string,
    key: string,
    title: string,
    body: string,
  ) => void;
  // The member's language.
  translator: (userId: string) => Translator;
}

// The dedupe key of a token's ask.
export function apiTokenPageKey(tokenId: string): string {
  return `api-token:${tokenId}`;
}

const BODY = {
  writeFirst: "apiTokenAsk.refused.writeFirst",
  newToken: "apiTokenAsk.refused.newToken",
  otherManager: "apiTokenAsk.refused.otherManager",
} as const satisfies Record<ApiTokenRefusalCase, string>;

// Tells the token's member, when `call` is a message that the messaging rule
// refused.
export function noticeApiTokenRefusal(
  { route, identity, params, refusal }: RefusedCall,
  deps: ApiTokenRefusalNoticeDeps,
): void {
  if (
    route.opId !== "agents.sendMessage" ||
    refusal.kind !== "error" ||
    refusal.code !== AGENT_DOES_NOT_FIT ||
    identity.scope !== "api" ||
    !identity.apiTokenId
  )
    return;
  const agent = deps.agentName(params.id ?? "");
  if (agent === null) return;
  const token = deps.claim(identity.apiTokenId);
  if (!token) return;
  const { t } = deps.translator(token.userId);
  deps.pageMember(
    token.userId,
    apiTokenPageKey(identity.apiTokenId),
    t("apiTokenAsk.refused.title", { token: token.name, agent }),
    t(BODY[deps.refusalCase(identity.apiTokenId, params.id ?? "")], {
      agent,
      id: identity.apiTokenId,
    }),
  );
}
