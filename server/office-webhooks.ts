// The webhook wiring of this office: the ingress of one boot, and the reach
// rules of a hook's targets. New webhook code that needs the live office goes
// here, not in server/isomux-office.ts.
import type { BootStep } from "./boot-timing.ts";
import type { UserRecord, WebhookRecord } from "../shared/types.ts";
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
import {
  createWebhookRefusals,
  type WebhookRefusals,
} from "./webhooks/refusals.ts";
import {
  routeNewSecretNotice,
  routeRefusalNotice,
  webhookPageKey,
  type WebhookNoticeDeps,
} from "./webhook-notice.ts";
import { translatorForUserId } from "./i18n.ts";
import { companyAllows } from "./company-sign-in/accounts.ts";
import {
  agentManager,
  cronjobManager,
  officePagers,
} from "./office-managers.ts";

// The public webhook route's state (counters, limits, delivery logs). Built
// per boot in startServer, before the listener.
let webhookIngress: WebhookIngress | null = null;
export function currentWebhookIngress(): WebhookIngress {
  if (!webhookIngress) throw new Error("webhook ingress is not built yet");
  return webhookIngress;
}

// The refused deliveries in a row of each hook, and who was told (task
// 5a0898d5). Built with the ingress.
let webhookRefusals: WebhookRefusals | null = null;

const noticeDeps: WebhookNoticeDeps = {
  agentManagerId: (agentId) => {
    const agent = agentManager.getAgent(agentId);
    return agent && (agent.userId ?? null);
  },
  noticeAgent: (agentId, hook, text) =>
    agentManager.enqueueMessage(agentId, {
      sender: { kind: "webhook", webhookId: hook.id, webhookName: hook.name },
      text,
      notice: true,
    }).ok,
  chatLine: (agentId, line) => {
    agentManager.addSystemNote(agentId, line);
  },
  pageMember: (userId, key, title, body) =>
    officePagers.webhooks.raise(userId, key, title, body),
  translator: (userId) => translatorForUserId(userId),
};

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
  const refusals = createWebhookRefusals({
    now,
    tell: (record, reason) => routeRefusalNotice(record, reason, noticeDeps),
    closeAsk: (userId, hookId) =>
      officePagers.webhooks.close(userId, webhookPageKey(hookId)),
  });
  webhookRefusals = refusals;
  // Before the listener: the delivery logs load (and a crash's `pending` rows
  // become retryable) before the first delivery can arrive.
  const ingress = step("createWebhookIngress", () =>
    createWebhookIngress({
      registry: webhookRegistry,
      now,
      ownerPaused: (userId) => !companyAllows(userId, "webhook"),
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
      onRefused: (record, reason) => refusals.refused(record, reason),
      onAccepted: (hookId) => refusals.settled(hookId),
    }),
  );
  webhookIngress = ingress;
  step("webhookIngress.recover", () => ingress.recover());
}

// The hook went off or passed to another owner: its row of refusals ends and
// its open ask closes (server/webhooks/refusals.ts).
export function settleWebhookRefusals(hookId: string): void {
  webhookRefusals?.settled(hookId);
}

export function forgetWebhookRefusals(hookId: string): void {
  webhookRefusals?.forget(hookId);
}

// A manager change: the hooks of `agentId` that `made` picks pass to `to`,
// each with a new secret, because the old manager could read the secret (task
// 37b2876b). Then the agent is told about those that are on, else the new
// owner. Returns the names of the hooks the agent was told about, for its chat
// line (managerMoveNote).
//
// Rotate before setOwner: a rotate that throws stops the loop before that hook
// moves, so the old manager keeps it with the secret they knew. A setOwner that
// throws leaves them the hook with a new secret: its refused deliveries tell
// them. The hooks that moved before a throw are told about all the same.
//
// The daily limit does not hold this notice back: no stranger can cause it, and
// the new secret undoes what an earlier notice made somebody fix.
export function moveAgentWebhooks(
  agentId: string,
  made: (hook: WebhookRecord) => boolean,
  to: { id: string; name: string },
): string[] {
  const hooks: WebhookRecord[] = [];
  try {
    for (const hook of webhookRegistry.list().filter(made)) {
      webhookRegistry.rotateSecret(hook.id);
      const moved = webhookRegistry.setOwner(hook.id, to.id, to.name);
      if (moved?.enabled) hooks.push(moved);
    }
  } catch (err) {
    console.error(`[manager] the webhooks of ${agentId} did not move:`, err);
  }
  if (hooks.length === 0) return [];
  const told = routeNewSecretNotice(agentId, to.id, hooks, noticeDeps);
  for (const hook of hooks)
    webhookRefusals?.secretChanged(hook.id, told === "agent" ? null : to.id);
  return told === "agent" ? hooks.map((hook) => hook.name) : [];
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
