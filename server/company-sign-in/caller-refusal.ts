// The answer to a caller who may not act for their member any more (auth.ts
// callerLive), at a step that makes a credential.

import {
  fail,
  type HandlerResult,
  type RouteHandler,
} from "../routes/executor.ts";
import { getUserById } from "../users.ts";
import { companyStanding } from "./accounts.ts";

// An agent of a paused member stays at work, and "unauthenticated" would read
// as a broken token. A browser's own session is no reason to say more.
export function callerRefusal(ctx: Parameters<RouteHandler>[0]): HandlerResult {
  const { userId } = ctx.identity;
  return !ctx.callerSessionIdHash &&
    userId &&
    getUserById(userId) &&
    companyStanding(userId) !== "open"
    ? fail(
        403,
        "member_paused",
        "Company sign-in paused your manager. This works again after they sign in.",
      )
    : fail(401, "unauthenticated", "unauthenticated");
}
