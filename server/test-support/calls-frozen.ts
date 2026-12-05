// The TS request decisions as they decided before the switch (task
// 00d83732, slice 12), copied verbatim from main 5ff7aadfd apart from names:
// officeDenied (providerAccounts handlers, with isOfficeOwnerIdentity of
// identity/guards.ts inlined), the appContext check (agents.sendMessage),
// the users.update block for a caller that is not a session, the killed
// roster refusal (agents.discovery) and the thumbnail-path check
// (thumbnailFromPath). TEST ONLY: no production file imports it, and it
// imports types only, so the oracle does not move with the live code. It is
// the oracle of the call grid (server/policy/calls.test.ts). A later change
// to a call rule edits rules/call.cedar and this copy in the same commit.

import type { ProviderAccountScope } from "../../shared/types.ts";
import type { Identity } from "../identity/index.ts";
import type { HandlerErrorStatus, HandlerResult } from "../routes/executor.ts";

// executor.ts fail, copied: the error result's shape.
const fail = (
  status: HandlerErrorStatus,
  code: string,
  message?: string,
  detail?: Record<string, unknown>,
): HandlerResult => ({ kind: "error", status, code, message, detail });

const AGENT_NAME_ONLY_MESSAGE = "An agent can change only a member's name.";

// providerAccounts.start, callback, disconnect: true when officeDenied
// refused (the handler's 403).
export function frozenOfficeDenied(
  identity: Identity,
  selected: ProviderAccountScope,
): boolean {
  return (
    selected === "office" &&
    !(identity.scope === "user" && identity.role === "owner")
  );
}

// agents.sendMessage with an appContext: true when refused.
export function frozenAppContextRefused(identity: Identity): boolean {
  return identity.scope !== "user" && identity.scope !== "api";
}

// users.update: the block for a caller that is not a session, whole.
export function frozenNonSessionUpdateRefusal(
  identity: Identity,
  raw: unknown,
): HandlerResult | null {
  if (identity.scope !== "user") {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw))
      return fail(422, "invalid_request", "name is required");
    if (Object.keys(raw).some((key) => key !== "name"))
      return fail(403, "forbidden", AGENT_NAME_ONLY_MESSAGE);
    if (!("name" in raw))
      return fail(422, "invalid_request", "name is required");
  }
  return null;
}

// agents.discovery?killed=1: true when refused.
export function frozenKilledRosterRefused(identity: Identity): boolean {
  return identity.scope === "cron-run";
}

// apps.setThumbnail by path: true when refused.
export function frozenThumbnailPathRefused(identity: Identity): boolean {
  const agentId = identity.scope === "agent" ? identity.agentId : undefined;
  return !agentId;
}
