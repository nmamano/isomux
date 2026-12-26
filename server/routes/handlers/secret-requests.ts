// Secret request handlers (secrets loop, slice B4; server/secret-requests.ts).
// agents.secretRequest is the agent's ask, on its own chat only (the route
// checks agentParamMustEqualTokenAgent). secretRequests.save and .decline are
// the member's answer: the core checks that the member may answer (askVisibleTo:
// the owner of the target, the member a request for the manager names, or an
// office owner). No answer carries a value, and no
// error echoes the input.

import { fail, ok, type RouteHandler } from "../executor.ts";
import type {
  SecretRequestFailure,
  SecretRequests,
} from "../../secret-requests.ts";
import { identityHasCapability, type Identity } from "../../identity/index.ts";
import type { AskAudienceDeps } from "../../ask-audience.ts";
import { MemberClosedError } from "../../member-removal.ts";

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function failed(result: SecretRequestFailure) {
  return fail(result.status, result.code, result.message, result.detail);
}

// `audienceFor`: the caller's ask audience (askAudienceFor), so a room-limited
// API token answers only in its rooms and never as an office owner.
export function secretRequestHandlers(
  requests: SecretRequests,
  audienceFor: (identity: Identity) => AskAudienceDeps,
): Record<string, RouteHandler> {
  return {
    "agents.secretRequest": (ctx) => {
      // A Discord or Telegram bot is for an agent that can then route it
      // (task c92d60f4): refused before the member types a token for
      // nothing.
      if (
        isObject(ctx.body) &&
        (ctx.body.kind === "discord-bot" || ctx.body.kind === "telegram-bot") &&
        !identityHasCapability(ctx.identity, "integration:manage")
      )
        return fail(
          403,
          "forbidden",
          ctx.body.kind === "discord-bot"
            ? "only a privileged agent can connect a Discord bot: it lists the bot's servers and adds its routes"
            : "only a privileged agent can connect a Telegram bot: it lists the bot's chats and adds its routes",
        );
      const result = requests.open(ctx.params.id, ctx.body);
      return result.ok ? ok({ requestId: result.requestId }) : failed(result);
    },
    "secretRequests.save": async (ctx) => {
      try {
        const result = await requests.save(
          ctx.identity.userId ?? null,
          ctx.params.id,
          ctx.params.requestId,
          ctx.body,
          audienceFor(ctx.identity),
          // A person, not an agent: only a person passes a secret on (task
          // 65bfe3a8), as only a person gives a secret to an app.
          ctx.identity.scope === "user" || ctx.identity.scope === "api",
        );
        return result.ok ? ok({ name: result.name }) : failed(result);
      } catch (err) {
        if (err instanceof MemberClosedError) throw err;
        console.error("[secret-requests] a save failed");
        return fail(500, "secrets_failed");
      }
    },
    "secretRequests.decline": (ctx) => {
      const result = requests.decline(
        ctx.identity.userId ?? null,
        ctx.params.id,
        ctx.params.requestId,
        audienceFor(ctx.identity),
      );
      return result.ok ? ok({ name: result.name }) : failed(result);
    },
  };
}
