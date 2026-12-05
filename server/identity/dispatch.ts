// Stage 1 of a route's authorization: the route's `requiredCapability` against
// the identity's capability set. The Cedar rules decide stage 1 and the route's
// guard together for a request (server/policy/route-guard.ts); this TS copy
// stays for the OpenCode broker, which asks stage 1 for a ceiling identity
// with no request. The route-guard tests keep the two equal.

import type { RouteAuth } from "../routes/table.ts";
import { identityHasCapability, type Identity } from "./index.ts";

export function passesRouteStageOne(
  auth: RouteAuth,
  identity: Identity | null,
): boolean {
  if (!identity || auth.kind === "public") return false;
  if (auth.kind === "authenticated") return true;
  const required =
    typeof auth.requiredCapability === "string"
      ? [auth.requiredCapability]
      : auth.requiredCapability;
  return required.some((cap) => identityHasCapability(identity, cap));
}
