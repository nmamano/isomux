// A messaging delivery on its way from an app's inbound path to its agent's
// queue, with its rows in the message log: one path for every app.

import type { RefusedReason } from "../../shared/message-log.ts";
import type { Attachment, QueuedMessage } from "../../shared/types.ts";
import type { EnqueueResult } from "../internal-types.ts";
import type {
  GapLog,
  InboundLog,
  LogChat,
  MessageLog,
  MessageNote,
} from "./message-log.ts";

interface RouteLike {
  id: string;
  name: string;
  agentId: string;
}

export interface MessagingDeliveryDeps {
  log: MessageLog;
  enqueue(
    agentId: string,
    message: {
      sender: QueuedMessage["sender"];
      text: string;
      attachments?: Attachment[];
      logRef: string;
    },
  ): EnqueueResult;
  agentName(agentId: string): string;
}

// What a refusal of the agent's queue says in the log.
function refusedReason(
  result: Extract<EnqueueResult, { ok: false }>,
): RefusedReason {
  if (result.error === "queue_full" || result.error === "usage_cap")
    return result.error;
  if (result.error === "agent_stopped") return "stopped";
  return result.status === 404 ? "agent_gone" : "error";
}

export function createMessagingDelivery(deps: MessagingDeliveryDeps) {
  const { log } = deps;
  const chatOf = (
    userId: string,
    source: string,
    route: RouteLike,
  ): LogChat => ({
    userId,
    source,
    routeId: route.id,
    chat: route.name,
    agentId: route.agentId,
    agentName: deps.agentName(route.agentId),
  });

  // The log as an inbound module writes it, for one member and source.
  function inboundLog<R extends RouteLike>(
    userId: string,
    source: string,
  ): InboundLog<R> & GapLog<R> {
    const chat = (route: R) => chatOf(userId, source, route);
    return {
      waiting: (route, notes) => log.waiting(chat(route), notes),
      skipped: (route, notes) => log.skipped(chat(route), notes),
      refused: (route, notes, reason) =>
        log.refused(chat(route), notes, reason),
      forget: (route, notes) => log.forget(chat(route), notes),
      missed: (route, place, reason) => log.missed(chat(route), place, reason),
      missedClosed: (route, place, by) =>
        log.missedClosed(chat(route), place, by),
    };
  }

  // Queues one delivery; false when the agent refused it.
  function deliverMessages(
    app: string,
    source: string,
    delivery: {
      userId: string;
      route: RouteLike;
      text: string;
      attachments?: Attachment[];
      notes: readonly MessageNote[];
    },
  ): boolean {
    const { userId, route, text, attachments, notes } = delivery;
    const logRef = log.handOver(chatOf(userId, source, route), notes);
    // Final also while the server stops: nothing delivers it after the boot.
    const refused = (reason: RefusedReason) =>
      log.settle([logRef], { to: "refused", reason });
    let result: EnqueueResult;
    try {
      result = deps.enqueue(route.agentId, {
        sender: {
          kind: "messaging",
          app,
          routeId: route.id,
          routeName: route.name,
        },
        text,
        ...(attachments?.length ? { attachments } : {}),
        logRef,
      });
    } catch (err) {
      refused("error");
      throw err;
    }
    if (!result.ok) refused(refusedReason(result));
    return result.ok;
  }

  return { inboundLog, deliverMessages };
}
