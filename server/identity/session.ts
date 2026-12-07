// A member's browser session as an identity. Outside server/identity/index.ts,
// which stays a leaf: the user set comes from the policy core
// (server/policy/capabilities.ts).

import { userCapabilities } from "../policy/capabilities.ts";
import type { Identity, UserSessionIdentity } from "./index.ts";

// Bridge a validated cookie session to the unified Identity model. The cookie
// path remains the user-auth path in 2.1 (no user bearer tokens are minted);
// this is what lets the dispatcher treat cookie and token callers uniformly.
export function identityFromSession(lookup: UserSessionIdentity): Identity {
  return {
    scope: "user",
    userId: lookup.userId,
    role: lookup.role,
    capabilities: userCapabilities(),
  };
}
