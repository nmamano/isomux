import type { UsageReportWire } from "../../../shared/contract-shapes.ts";
import type { UserRecord } from "../../../shared/types.ts";
import {
  usageAudienceForToken,
  usageAudienceForUser,
} from "../../usage-report.ts";
import { tokenRooms } from "../../identity/index.ts";
import { ok, type RouteHandler } from "../executor.ts";

export interface UsageDeps {
  getUserById(id: string | null): UserRecord | undefined;
  getReport(
    audience: ReturnType<typeof usageAudienceForUser>,
    user: UserRecord | undefined,
  ): UsageReportWire;
}

export function usageHandlers(deps: UsageDeps): Record<string, RouteHandler> {
  return {
    "usage.read": (ctx) => {
      const user = deps.getUserById(ctx.identity.userId);
      return ok(
        deps.getReport(
          usageAudienceForToken(user, tokenRooms(ctx.identity)),
          user,
        ),
      );
    },
  };
}
