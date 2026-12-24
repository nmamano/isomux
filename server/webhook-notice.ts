// Who hears that a webhook's sender needs a secret, and the text (task
// 5a0898d5): after a few refused deliveries in a row, or at once when a
// manager change gave the hook a new secret. As for a failing schedule
// (cronjob-failure-notice.ts), one receiver: the agent that made the hook,
// else the hook's owner, with an ask that rings nobody.
//
// This module holds the pure parts; office-webhooks.ts wires the delivery.

import type { WebhookRecord } from "../shared/types.ts";
import { msg, type LogMessage } from "../shared/i18n/log-message.ts";
import type { Translator } from "../shared/i18n/translate.ts";
import {
  REFUSALS_BEFORE_NOTICE,
  type WebhookRefusalReason,
} from "./webhooks/refusals.ts";

export interface WebhookNoticeDeps {
  // The agent's manager; undefined when no live agent has the id.
  agentManagerId: (agentId: string) => string | null | undefined;
  // Queues `text` for the agent as an office notice (QueuedMessage.notice).
  // False when the agent does not take it.
  noticeAgent: (agentId: string, hook: WebhookRecord, text: string) => boolean;
  // The chat line that stands for a refusal notice the agent took.
  chatLine: (agentId: string, line: LogMessage) => void;
  // Opens or re-raises the member's ask with this key.
  pageMember: (
    userId: string,
    key: string,
    title: string,
    body: string,
  ) => void;
  // The member's language.
  translator: (userId: string) => Translator;
}

// The dedupe key of a hook's ask.
export function webhookPageKey(hookId: string): string {
  return `webhook:${hookId}`;
}

// What to do about it, by who sends the deliveries. `route` gives a new
// secret; an agent cannot read the current one.
const fix = (route: string, memberDoes: string) => [
  `If your own job sends the deliveries, make a new secret with POST ${route} and save it for the job (page \`webhooks\`).`,
  `If an outside service such as GitHub sends them, ask your member to ${memberDoes}. If you have your own access to the service, you can make a new secret and save it there yourself.`,
];
const TAB = "the Webhooks tab of the Automations page";

const named = (hook: WebhookRecord) => `"${hook.name}" (${hook.id})`;

function refusalAgentText(
  hook: WebhookRecord,
  reason: WebhookRefusalReason,
): string {
  const route = `/api/webhooks/${hook.id}/secret`;
  const lines =
    reason === "secret_missing"
      ? [
          `Isomux: webhook ${named(hook)} has no secret, so it refused at least ${REFUSALS_BEFORE_NOTICE} deliveries in a row.`,
          ...fix(
            route,
            `rotate the secret on ${TAB} and save the new one at the service`,
          ),
        ]
      : [
          `Isomux: webhook ${named(hook)} refused at least ${REFUSALS_BEFORE_NOTICE} deliveries in a row, because their signature was missing or wrong. The sender may have an old secret. Anyone who knows the address can also cause this.`,
          ...fix(route, `save the secret from ${TAB} at the service`),
          "If you know no such sender, do nothing.",
        ];
  return lines.join("\n");
}

// `agentId` when it is live and its manager owns the hook, else null. The
// rotate route also lets an office owner's agent rotate a hook it made that
// another member owns now, but the hook's owner is the one it concerns.
function agentToTell(
  agentId: string | undefined,
  ownerId: string,
  deps: WebhookNoticeDeps,
): string | null {
  return agentId !== undefined && deps.agentManagerId(agentId) === ownerId
    ? agentId
    : null;
}

function noticeTaken(
  agentId: string,
  hook: WebhookRecord,
  text: string,
  deps: WebhookNoticeDeps,
): boolean {
  try {
    return deps.noticeAgent(agentId, hook, text);
  } catch {
    return false;
  }
}

// Tells one receiver that `hook` refuses its deliveries. The member whose ask
// it opened, or null when the agent took the notice.
export function routeRefusalNotice(
  hook: WebhookRecord,
  reason: WebhookRefusalReason,
  deps: WebhookNoticeDeps,
): string | null {
  const agentId = agentToTell(hook.createdByAgentId, hook.userId, deps);
  if (
    agentId !== null &&
    noticeTaken(agentId, hook, refusalAgentText(hook, reason), deps)
  ) {
    deps.chatLine(
      agentId,
      msg(
        reason === "secret_missing"
          ? "systemEntries.webhookRefused.noSecret"
          : "systemEntries.webhookRefused.signature",
        { name: hook.name },
      ),
    );
    return null;
  }
  const { t } = deps.translator(hook.userId);
  const { name } = hook;
  const [title, body] =
    reason === "secret_missing"
      ? [
          t("webhookAsk.noSecret.title", { name }),
          t("webhookAsk.noSecret.body"),
        ]
      : [
          t("webhookAsk.signature.title", { name }),
          t("webhookAsk.signature.body"),
        ];
  deps.pageMember(hook.userId, webhookPageKey(hook.id), title, body);
  return hook.userId;
}

// Tells one receiver that `hooks`, which `agentId` made and `ownerId` owns
// now, have new secrets: one notice to the agent for all of them, or one ask
// per hook. The agent's chat line is the caller's (managerMoveNote).
export function routeNewSecretNotice(
  agentId: string,
  ownerId: string,
  hooks: readonly WebhookRecord[],
  deps: WebhookNoticeDeps,
): "agent" | "member" {
  const text = [
    `Isomux: your manager changed, so these webhooks that you made have new secrets: ${hooks.map(named).join(", ")}. A delivery signed with an old secret gets 401.`,
    ...fix(
      "/api/webhooks/<id>/secret",
      `save the new secret from ${TAB} at the service`,
    ),
  ].join("\n");
  if (
    hooks.length > 0 &&
    agentToTell(agentId, ownerId, deps) !== null &&
    noticeTaken(agentId, hooks[0], text, deps)
  )
    return "agent";
  const { t } = deps.translator(ownerId);
  for (const { id, name } of hooks)
    deps.pageMember(
      ownerId,
      webhookPageKey(id),
      t("webhookAsk.newSecret.title", { name }),
      t("webhookAsk.newSecret.body"),
    );
  return "member";
}
