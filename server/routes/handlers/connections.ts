import { fail, memberIdOf, ok, type RouteHandler } from "../executor.ts";
import type {
  AgentConnectionWire,
  ConnectionsListRes,
} from "../../../shared/contract-shapes.ts";
import { isOfficeOwnerIdentity } from "../../identity/guards.ts";

export interface ConnectionsDeps {
  // officeOwner decides whether office variable names are included, by the
  // same rule as officeEnv.get.
  list(userId: string, officeOwner: boolean): Promise<ConnectionsListRes>;
  // The connections an agent of this member gets (null: no member, office
  // rows only). Never throws: an unreadable source drops its rows.
  forAgent(userId: string | null): AgentConnectionWire[];
  userIdForUsername(username: string): string | null;
}

export function connectionsHandlers(
  deps: ConnectionsDeps,
): Record<string, RouteHandler> {
  return {
    "connections.list": async (ctx) => {
      return ok(
        await deps.list(memberIdOf(ctx), isOfficeOwnerIdentity(ctx.identity)),
      );
    },
    // The route admits an owner's browser session only. The member's list,
    // built as the member reads it (so office variable names follow the
    // member's rule, not the owner's).
    "memberConnections.list": async (ctx) => {
      const memberId = ctx.params.username
        ? deps.userIdForUsername(ctx.params.username)
        : null;
      if (!memberId) return fail(404, "not_found");
      return ok(await deps.list(memberId, false));
    },
    // An agent route (the executor checks the caller is an agent); the
    // scope is the token's member.
    "agentConnections.list": (ctx) => {
      return ok({ connections: deps.forAgent(ctx.identity.userId) });
    },
  };
}
