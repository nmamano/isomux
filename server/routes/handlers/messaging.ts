// The routes of the messaging apps (opIds messaging.reply and
// messaging.read): an agent answers on its own route, in WhatsApp or Discord,
// and reads a WhatsApp route's chat (server/messaging/replies.ts dispatches
// by app).
//
// LEAF over the executor and the replies.

import { agentIdOf, fail, ok, type RouteHandler } from "../executor.ts";
import type {
  MessagingChangeResult,
  MessagingRoutesApi,
} from "../../messaging/replies.ts";

export interface MessagingDeps {
  replies: Pick<
    MessagingRoutesApi,
    "reply" | "change" | "read" | "routes" | "passOn"
  >;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

// A change that waits for the member (202), or one that is done (200).
const changed = (res: MessagingChangeResult) =>
  !res.ok
    ? fail(res.status, res.code, res.error)
    : "askId" in res
      ? ok({ askId: res.askId, status: "waiting_for_member" }, 202)
      : ok({ status: res.status, messageId: res.messageId });

export function messagingHandlers(
  deps: MessagingDeps,
): Record<string, RouteHandler> {
  return {
    // The agent's own live routes, in every app.
    "messaging.routes": (ctx) => {
      const agentId = agentIdOf(ctx);
      return ok({ routes: deps.replies.routes(agentId) });
    },

    // The last messages of the agent's own route (WhatsApp only).
    "messaging.read": (ctx) => {
      const agentId = agentIdOf(ctx);
      const res = deps.replies.read(
        agentId,
        ctx.params.routeId,
        ctx.query.get("limit") ?? undefined,
      );
      if (!res.ok) return fail(res.status, res.code, res.error);
      return ok({ messages: res.messages });
    },

    // A draft that waits for the member (202), or the message sent (200).
    "messaging.reply": async (ctx) => {
      const agentId = agentIdOf(ctx);
      const body = isObject(ctx.body) ? ctx.body : {};
      // A draft waits for the route's member only (task 9461c464).
      if (Array.isArray(body.member) || body.room !== undefined)
        return fail(
          422,
          "invalid_members",
          "a reply draft is for the route's member only",
        );
      const res = await deps.replies.reply(agentId, ctx.params.routeId, {
        text: body.text,
        channelId: body.channelId,
        replyTo: body.replyTo,
        files: body.files,
      });
      if (!res.ok) return fail(res.status, res.code, res.error);
      if ("sent" in res)
        return ok({
          status: "sent",
          ...(res.messageId ? { messageId: res.messageId } : {}),
        });
      return ok({ askId: res.askId, status: "waiting_for_member" }, 202);
    },

    "messaging.passOn": async (ctx) => {
      const body = isObject(ctx.body) ? ctx.body : {};
      const res = await deps.replies.passOn(
        agentIdOf(ctx),
        ctx.params.routeId,
        { messageId: body.messageId, agentId: body.agentId },
      );
      if (!res.ok) return fail(res.status, res.code, res.error);
      return ok({ status: "passed_on", agentName: res.agentName });
    },

    "messaging.edit": async (ctx) =>
      changed(
        await deps.replies.change(agentIdOf(ctx), ctx.params.routeId, {
          kind: "edit",
          messageId: ctx.params.messageId,
          text: isObject(ctx.body) ? ctx.body.text : undefined,
        }),
      ),

    "messaging.delete": async (ctx) =>
      changed(
        await deps.replies.change(agentIdOf(ctx), ctx.params.routeId, {
          kind: "delete",
          messageId: ctx.params.messageId,
        }),
      ),
  };
}
