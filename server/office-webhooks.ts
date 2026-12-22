// The webhook wiring of this office: the ingress of one boot, and the reach
// rules of a hook's targets. New webhook code that needs the live office goes
// here, not in server/isomux-office.ts.
import type { BootStep } from "./boot-timing.ts";
import type { UserRecord } from "../shared/types.ts";
import type { PolicyFailure } from "./policy/core.ts";
import type { GuardDeps } from "./identity/guards.ts";
import { getUserById } from "./users.ts";
import {
  ownerMayRunCronjob,
  ownerReachesAgent,
  type TargetReachDeps,
} from "./identity/target-reach.ts";
import { webhookRegistry } from "./webhooks/registry.ts";
import {
  createWebhookIngress,
  type WebhookIngress,
  type WebhookIngressDeps,
} from "./webhooks/ingress.ts";
import { agentManager, cronjobManager } from "./office-managers.ts";

// The public webhook route's state (counters, limits, delivery logs). Built
// per boot in startServer, before the listener.
let webhookIngress: WebhookIngress | null = null;
export function currentWebhookIngress(): WebhookIngress {
  if (!webhookIngress) throw new Error("webhook ingress is not built yet");
  return webhookIngress;
}
export function startWebhookIngress({
  step,
  now,
  webhookAgentReachable,
  webhookCronjobRunnable,
}: {
  step: BootStep;
  now: (() => number) | undefined;
  webhookAgentReachable: WebhookIngressDeps["agentReachableByUser"];
  webhookCronjobRunnable: WebhookIngressDeps["cronjobRunnableByUser"];
}): void {
  // Before the listener: the delivery logs load (and a crash's `pending` rows
  // become retryable) before the first delivery can arrive.
  const ingress = step("createWebhookIngress", () =>
    createWebhookIngress({
      registry: webhookRegistry,
      now,
      agentReachableByUser: webhookAgentReachable,
      prepareAgent: (agentId) => agentManager.prepareEnqueue(agentId),
      // As sendAsApp: no steer, so a delivery never interrupts a turn.
      enqueueToAgent: (agentId, sender, text) => {
        const result = agentManager.enqueueMessage(agentId, { sender, text });
        return result.ok ? { ok: true } : { ok: false, code: result.error };
      },
      cronjobRunnableByUser: webhookCronjobRunnable,
      startCronjobRun: (cronjobId, webhook, block) => {
        const run = cronjobManager.runCronjobFromWebhook(
          cronjobId,
          webhook,
          block,
        );
        return run ? { runId: run.id } : null;
      },
    }),
  );
  webhookIngress = ingress;
  step("webhookIngress.recover", () => ingress.recover());
}

// What the webhook wiring reads from server/isomux-office.ts.
export interface OfficeWebhooksDeps {
  inAccessibleRooms: (user: UserRecord, roomId: string) => boolean;
  buildLiveGuardDeps: () => GuardDeps;
}

export function createOfficeWebhooks({
  inAccessibleRooms,
  buildLiveGuardDeps,
}: OfficeWebhooksDeps) {
  // The office's readers for server/identity/target-reach.ts.
  const targetReachDeps: TargetReachDeps = {
    userById: (userId) => getUserById(userId) ?? null,
    agentRoomId: (agentId) => agentManager.getAgent(agentId)?.roomId ?? null,
    inAccessibleRooms: (user, roomId) => inAccessibleRooms(user, roomId),
    guardDeps: () => buildLiveGuardDeps(),
  };

  // A webhook's agent target: the hook OWNER (not the calling agent) must reach
  // the agent's room, as messageTargetAgentId requires for apps, and an owner
  // with a permission pack must fit the agent (the messaging rule). Checked when
  // the target is set and again on each dispatch, with the live pack.
  function webhookAgentReachable(
    userId: string | null,
    agentId: string,
  ): "ok" | "invalid_id" | "unavailable" | PolicyFailure {
    return ownerReachesAgent(userId, agentId, targetReachDeps);
  }

  // A webhook's cronjob target: the hook OWNER must still exist and own the
  // cronjob or be an office owner. Checked when the target is set and again on
  // each dispatch. The existence check is the fix for an office that deleted a
  // member before their hooks passed to the heir (task 438900d2): their hook and
  // schedule still name the same deleted id.
  function webhookCronjobRunnable(
    userId: string | null,
    cronjobId: string,
  ): "ok" | "missing" | "forbidden" | PolicyFailure {
    return ownerMayRunCronjob(userId, cronjobId, {
      userById: (id) => getUserById(id) ?? null,
      listCronjobs: () => cronjobManager.listCronjobs(),
    });
  }

  return { targetReachDeps, webhookAgentReachable, webhookCronjobRunnable };
}
