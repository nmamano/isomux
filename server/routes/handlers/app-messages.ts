// POST /api/app/messages: an app reports its messages and how it is, for the
// Messages page of its owner (task eea114cc).

import type { MessageLog } from "../../messaging/message-log.ts";
import {
  parseAppReport,
  type AppReportLimiter,
} from "../../messaging/app-report.ts";
import { appSourceId } from "../../../shared/message-log.ts";
import { scrubText } from "../../secret-proxy/scrub.ts";
import { fail, noContent, type RouteHandler } from "../executor.ts";

export interface AppMessagesDeps {
  // The app as it is now, or null when it is gone.
  app(name: string): { createdAt: number; ownerUserId: string | null } | null;
  // A live agent, or null.
  agent(agentId: string): { name: string; managerUserId: string | null } | null;
  // The values that an app must not put before an agent (scrubPatterns).
  secretScrubPatterns(): readonly string[];
  limiter: Pick<AppReportLimiter, "take">;
  log: Pick<MessageLog, "appReported">;
  now(): number;
}

export function appMessagesHandlers(
  deps: AppMessagesDeps,
): Record<string, RouteHandler> {
  return {
    "apps.reportMessages": (ctx) => {
      const parsed = parseAppReport(ctx.body, deps.now());
      if (!parsed.ok) return fail(400, "invalid_request", parsed.message);
      const { problem, everySeconds, items = [] } = parsed.report;

      const name = ctx.identity.appName ?? "";
      const app = deps.app(name);
      if (!app) return fail(404, "not_found", "the app is gone");
      const userId = app.ownerUserId;
      if (userId === null)
        return fail(409, "no_owner", "the app has no owner to report to");
      if (userId !== ctx.identity.userId)
        return fail(
          409,
          "owner_changed",
          "the app has a new owner: send the report again",
        );

      const source = appSourceId({ name, createdAt: app.createdAt });
      const limit = deps.limiter.take(source);
      if (!limit.ok)
        return fail(
          429,
          "rate_limited",
          `too many reports: retry in ${limit.retryAfterSec}s`,
          { retryAfterSec: limit.retryAfterSec },
        );

      // One answer for an agent that is gone and for one of another member.
      const agents = new Map<string, { id: string; name: string }>();
      for (const [i, { agentId }] of items.entries()) {
        if (agentId === undefined || agents.has(agentId)) continue;
        const agent = deps.agent(agentId);
        if (agent?.managerUserId !== userId)
          return fail(
            400,
            "invalid_agent",
            `items[${i}].agentId is not an agent of the app's owner`,
          );
        agents.set(agentId, { id: agentId, name: agent.name });
      }

      const patterns = deps.secretScrubPatterns();
      const clean = (text: string | undefined) =>
        text === undefined ? null : scrubText(text, patterns);
      const written = deps.log.appReported({
        userId,
        source,
        at: deps.now(),
        problem: clean(problem),
        everySeconds: everySeconds ?? null,
        items: items.map((item) => ({
          id: item.id,
          chat: scrubText(item.chat, patterns),
          at: item.at,
          result: item.result,
          reason: clean(item.reason),
          agent: agents.get(item.agentId ?? "") ?? null,
        })),
      });
      return written
        ? noContent()
        : fail(500, "not_saved", "the report was not saved: send it again");
    },
  };
}
