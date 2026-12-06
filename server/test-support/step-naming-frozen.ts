// The TS step-ask naming rules as they decided before the switch (task
// 00d83732, slice 18b), copied verbatim from main 1063d5d3 apart from names:
// the owner checks of complete() in server/step-asks-links.ts and
// server/step-asks-credentials.ts (`owner` was the eager
// deps.isOfficeOwner(memberUserId) of server/step-asks.ts), the manager
// checks of the personal sign-ins and the browser pairing, and the
// owner-or-self checks of actionRefusal in server/step-asks-credentials.ts
// and server/step-asks-members.ts (without the authorizeAs that follows
// them). TEST ONLY: no production file imports it, and it imports types
// only. It is the oracle of the step naming grids. A later change to a
// naming rule edits rules/step.cedar and this copy in the same commit.

import type { StepFailure } from "../step-asks.ts";

export type FrozenNamingKind =
  | "sign-in-link-extend"
  | "member-email"
  | "provider-sign-in"
  | "mcp-sign-in"
  | "browser-pairing"
  | "github-link"
  | "member-sessions"
  | "sign-in-links-revoke"
  | "session-revoke"
  | "api-token-revoke"
  | "member-role";

export interface FrozenNamingInput {
  kind: FrozenNamingKind;
  // provider-sign-in and mcp-sign-in.
  scope?: "personal" | "office";
  memberUserId: string;
  managerUserId: string | null;
  // The step's member (the token's member for api-token-revoke).
  targetUserId?: string;
  isOfficeOwner: (userId: string) => boolean;
}

const invalid = (message: string): StepFailure => ({
  ok: false,
  status: 400,
  code: "invalid_request",
  message,
});
const notAllowed = (message: string): StepFailure => ({
  ok: false,
  status: 403,
  code: "member_not_allowed",
  message,
});
const unknownToken = (): StepFailure => ({
  ok: false,
  status: 422,
  code: "unknown_token",
  message: "no live API token with this id that this member can revoke",
});

// The site's old refusal, or null when the old rule let the member be
// named. A personal MCP sign-in with no manager never got here (the 409
// no_manager came first).
export function frozenStepNaming(input: FrozenNamingInput): StepFailure | null {
  const { kind, scope, memberUserId, managerUserId } = input;
  const owner = input.isOfficeOwner(memberUserId);
  switch (kind) {
    case "sign-in-link-extend":
      if (!owner)
        return notAllowed("only an office owner can extend a sign-in link");
      return null;
    case "member-email":
      if (!owner)
        return notAllowed(
          "only an office owner can set a member's sign-in email",
        );
      return null;
    case "provider-sign-in":
      if (scope === "personal") {
        // The agent runs on its manager's own sign-in.
        if (memberUserId !== managerUserId)
          return invalid(
            "a personal sign-in is the manager's own: ask your manager",
          );
      } else if (!owner)
        return notAllowed("only an office owner can sign in the office");
      return null;
    case "mcp-sign-in":
      if (scope === "office") {
        if (!owner)
          return notAllowed(
            "only an office owner can sign in to an office MCP server",
          );
        return null;
      }
      if (memberUserId !== managerUserId && !owner)
        return notAllowed(
          "only the manager or an office owner can sign in to the manager's MCP server",
        );
      return null;
    case "browser-pairing":
      // The agent uses its manager's paired Chrome.
      if (memberUserId !== managerUserId)
        return invalid("the browser is the manager's: ask your manager");
      return null;
    case "github-link":
      if (!owner)
        return notAllowed("only an office owner can link a room to GitHub");
      return null;
    case "member-sessions":
    case "sign-in-links-revoke":
      if (input.targetUserId !== memberUserId && !owner)
        return notAllowed(
          kind === "member-sessions"
            ? "only an office owner can sign out another member"
            : "only an office owner can take back another member's links",
        );
      return null;
    case "session-revoke":
      if (input.targetUserId !== memberUserId && !owner)
        return notAllowed("only an office owner can sign out another member");
      return null;
    case "api-token-revoke":
      if (input.targetUserId !== memberUserId && !owner) return unknownToken();
      return null;
    case "member-role":
      if (!owner)
        return notAllowed("only an office owner can change a member's role");
      return null;
  }
}
