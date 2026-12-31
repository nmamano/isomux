// The cards a member answers: the permission requests of an agent's tools, and
// the choices of /resume, /model and /effort. createAgentManager
// (server/agent-manager.ts) wires it. A typed answer to a permission card is
// read there, in sendMessage, with resolvePermissionReply.
import type { ApiTokenLimits } from "../shared/api-token-limits.ts";
import {
  choiceCardFields,
  joinLogText,
  msg,
  type ChoiceInput,
  type LogMessage,
  type LogPart,
  type LogText,
} from "../shared/i18n/log-message.ts";
import type { OfficeState } from "../shared/office-state.ts";
import type {
  AgentChoiceInteraction,
  AgentChoiceInteractionKind,
  AgentState,
} from "../shared/types.ts";
import type { ApprovalDecision } from "./backends/types.ts";
import { areaRefusal, interactionAreaRefused } from "./command-areas.ts";
import {
  pendingPromptOf,
  type AgentEvent,
  type ManagedAgent,
} from "./internal-types.ts";
import { errorText } from "./localized-error.ts";
import { redactLogEntry } from "./log-redaction.ts";
import { permissionCardInput } from "./permission-audit.ts";

type PermissionOption = {
  kind: ApprovalDecision["kind"];
  label: string | LogMessage;
};

export function permissionOptions(
  allowPersistentLabel?: string,
  allowPrefixLabel?: string,
): PermissionOption[] {
  // Keep the broad prefix allow after Deny. A habitual reply must not become
  // the broadest permission when a backend offers a different set of choices.
  // Building this list once also lets requests without a persistent choice
  // start at 1 without giving render and resolution separate number tables.
  const options: PermissionOption[] = [];
  if (allowPersistentLabel)
    options.push({ kind: "allow_persistent", label: allowPersistentLabel });
  options.push({
    kind: "allow_once",
    label: msg("choices.permission.allowOnce"),
  });
  options.push({ kind: "deny", label: msg("choices.permission.deny") });
  if (allowPrefixLabel)
    options.push({
      kind: "allow_prefix",
      label: msg("choices.permission.allowPrefix", {
        prefix: allowPrefixLabel,
      }),
    });
  return options;
}

export function permissionInteractionChoices(
  allowPersistentLabel?: string,
  allowPrefixLabel?: string,
): ChoiceInput[] {
  return permissionOptions(allowPersistentLabel, allowPrefixLabel).map(
    (option, index) => ({
      value: String(index + 1),
      label: option.label,
    }),
  );
}

export function resolvePermissionReply(
  trimmed: string,
  options: PermissionOption[],
): ApprovalDecision | null {
  const match = /^([1-9]\d*)(?:\s+(\S.*))?$/.exec(trimmed);
  if (!match) return null;
  const option = options[Number(match[1]) - 1];
  if (!option) return null;
  if (option.kind === "allow_prefix") {
    return {
      kind: "allow_prefix",
      ...(match[2] ? { prefixText: match[2].trim() } : {}),
    };
  }
  if (match[2]) return null;
  return { kind: option.kind };
}

// The typed-reply fallback of a permission card, as one text with a line per
// row.
export function permissionPromptLines(request: {
  toolName: string;
  title?: string;
  description?: string;
  allowPersistentLabel?: string;
  allowPrefixLabel?: string;
  allowPrefixExample?: string;
}): LogPart[] {
  // A title and a description supplied by the backend stay as delivered; only
  // the fallback and the wrapper are Isomux's own words.
  const title: LogText =
    request.title ??
    msg("choices.permission.title", { tool: request.toolName });
  const lines: LogText[] = [joinLogText(["**", title, "**"])];
  if (request.description) lines.push(request.description);
  lines.push("", msg("choices.permission.reply"));
  const options = permissionOptions(
    request.allowPersistentLabel,
    request.allowPrefixLabel,
  );
  for (const [index, option] of options.entries()) {
    lines.push(joinLogText([`  ${index + 1}. `, option.label]));
    if (option.kind === "allow_prefix" && request.allowPrefixExample) {
      lines.push(
        joinLogText([
          "     ",
          msg("choices.permission.prefixHint", {
            // `<prefix>` is a code fragment: inside a catalog value it would
            // parse as an unclosed rich-text tag (ruling 19).
            replySpec: `${index + 1} <prefix>`,
            index: index + 1,
            example: request.allowPrefixExample,
          }),
        ]),
      );
    }
  }
  lines.push("", msg("choices.permission.denyByMessage"));
  return joinLogText(lines, "\n");
}

export type ClaimedChoiceInteraction = {
  interaction: AgentChoiceInteraction;
  value: string | null;
};

export interface AgentChoiceCardsDeps {
  agents: Map<string, ManagedAgent>;
  officeState: OfficeState;
  emit: (event: AgentEvent) => void;
  addLogEntry: (
    agentId: string,
    kind: "system" | "error",
    content: LogText,
    metadata?: Record<string, unknown>,
  ) => unknown;
  emitEphemeralLog: (
    agentId: string,
    kind: "system",
    content: LogText,
    metadata: Record<string, unknown>,
  ) => void;
  buildUserMeta: (
    username?: string,
    device?: string,
  ) => Record<string, unknown> | undefined;
  updateState: (agentId: string, state: AgentState) => void;
  // Applies a choice a member clicked, as a message with its label.
  sendMessage: (
    agentId: string,
    text: string,
    username: string | undefined,
    device: string | undefined,
    attachments: undefined,
    opts: { claimedChoice: ClaimedChoiceInteraction; limits?: ApiTokenLimits },
  ) => Promise<unknown>;
}

export function createAgentChoiceCards(deps: AgentChoiceCardsDeps) {
  const {
    agents,
    officeState,
    emit,
    addLogEntry,
    emitEphemeralLog,
    buildUserMeta,
    updateState,
    sendMessage,
  } = deps;

  // Push AgentInfo.pendingPrompt to match the four pending-* flags, emitting
  // agent_updated only on an actual change.
  //
  // getAllAgents() DERIVES the same value, so full_state is correct even if a
  // call site here is ever missed; this exists for the incremental event that
  // keeps an already-connected client live. Idempotent and change-gated, so
  // calling it more often than strictly needed costs nothing.
  function syncPendingPrompt(agentId: string, managed: ManagedAgent) {
    const next = pendingPromptOf(managed);
    if ((managed.info.pendingPrompt ?? null) === next) return;
    for (const event of officeState.updateAgent(agentId, {
      pendingPrompt: next,
    }))
      emit(event);
  }

  type SettledChoiceInteraction = {
    interaction: AgentChoiceInteraction;
    status: "settled" | "canceled";
  };
  const settledChoiceInteractions = new Map<string, SettledChoiceInteraction>();

  function dropSettledChoiceInteractions(agentId: string) {
    for (const [interactionId, settled] of settledChoiceInteractions) {
      if (settled.interaction.agentId === agentId) {
        settledChoiceInteractions.delete(interactionId);
      }
    }
  }

  function openChoiceInteraction(
    agentId: string,
    kind: AgentChoiceInteractionKind,
    title: LogText,
    instruction: LogText,
    choices: readonly ChoiceInput[],
    extra?: Pick<AgentChoiceInteraction, "permission">,
  ) {
    const managed = agents.get(agentId);
    if (!managed) return;
    // One retry record per agent is enough: opening a new interaction proves
    // the previous response is no longer the interaction a client can answer.
    dropSettledChoiceInteractions(agentId);
    const interaction: AgentChoiceInteraction = {
      id: crypto.randomUUID(),
      agentId,
      kind,
      ...choiceCardFields(title, instruction, choices),
      ...(extra?.permission ? { permission: extra.permission } : {}),
    };
    // A client holds the cards it was sent until it hears they are gone, so
    // a replaced interaction must be removed out loud. Otherwise the client
    // keeps showing a card that no click can answer.
    const replaced = managed.pendingInteraction;
    if (replaced) {
      managed.pendingInteractionRemoved = {
        interactionId: replaced.id,
        agentId: replaced.agentId,
      };
    }
    managed.pendingResume = kind === "resume";
    managed.pendingModelPick = kind === "model";
    managed.pendingEffortPick = kind === "effort";
    managed.pendingInteraction = interaction;
    managed.pendingInteractionAdded = interaction;
    // updateState is the one funnel that synchronizes the legacy badge and
    // publishes the structured lifecycle event.
    updateState(agentId, managed.info.state);
  }

  function settleChoiceInteraction(
    managed: ManagedAgent,
    interaction: AgentChoiceInteraction,
    value: string | null,
  ): ClaimedChoiceInteraction | null {
    if (managed.pendingInteraction?.id !== interaction.id) {
      return null;
    }
    managed.pendingResume = false;
    managed.pendingModelPick = false;
    managed.pendingEffortPick = false;
    managed.pendingInteraction = null;
    managed.pendingInteractionRemoved = {
      interactionId: interaction.id,
      agentId: interaction.agentId,
    };
    settledChoiceInteractions.set(interaction.id, {
      interaction,
      status: value === null ? "canceled" : "settled",
    });
    // The click and typed paths both settle through updateState, which clears
    // the compatibility badge and emits removal without an intervening await.
    updateState(interaction.agentId, managed.info.state);
    return { interaction, value };
  }

  function clearPermissionPrompt(agentId: string, managed: ManagedAgent) {
    managed.pendingPermission = null;
    const interaction = managed.pendingInteraction;
    if (interaction?.kind === "permission") {
      settleChoiceInteraction(managed, interaction, null);
    } else {
      syncPendingPrompt(agentId, managed);
    }
  }

  type QueuedPermission = ManagedAgent["queuedPermissions"][number];

  function queuedAsPending({
    event,
    inputSummary,
  }: Omit<QueuedPermission, "session">): NonNullable<
    ManagedAgent["pendingPermission"]
  > {
    return {
      approvalId: event.approvalId,
      toolName: event.toolName,
      inputSummary,
      allowPersistent: Boolean(event.allowPersistentLabel),
      allowPrefixLabel: event.allowPrefixLabel,
    };
  }

  // What a permission card shows besides its title (the Inbox card has no
  // chat above it): the backend's reason and the tool input, redacted as
  // log text is. A redaction that throws leaves them out, never unredacted:
  // the card still opens, so the agent never parks with nothing to answer.
  function cardFacts(
    ev: QueuedPermission["event"],
  ): Pick<AgentChoiceInteraction, "permission"> {
    try {
      return {
        permission: redactLogEntry({
          ...(ev.description ? { description: ev.description } : {}),
          input: permissionCardInput(ev.toolName, ev.input),
        }),
      };
    } catch {
      console.error("Permission card redaction failed; facts left out.");
      return {};
    }
  }

  // Open the card for one permission request and park the agent on it.
  function showPermissionPrompt(
    agentId: string,
    managed: ManagedAgent,
    ev: QueuedPermission["event"],
    inputSummary: Record<string, string>,
  ) {
    // Build the /resolve prompt. The backend owns the SDK resolver and
    // states per request which persistent choices it can represent.
    emitEphemeralLog(agentId, "system", permissionPromptLines(ev), {
      interactionFallback: true,
    });
    managed.pendingPermission = queuedAsPending({ event: ev, inputSummary });
    openChoiceInteraction(
      agentId,
      "permission",
      ev.title ?? msg("choices.permission.title", { tool: ev.toolName }),
      msg("choices.permission.instruction"),
      permissionInteractionChoices(
        ev.allowPersistentLabel,
        ev.allowPrefixLabel,
      ),
      cardFacts(ev),
    );
    managed.pendingPermission.interactionId = managed.pendingInteraction?.id;
    updateState(agentId, "waiting_for_response");
  }

  // After an answer, open the oldest waiting request. A request from a
  // session that is no longer current has no resolver left to answer.
  function showNextPermission(agentId: string, managed: ManagedAgent) {
    if (managed.pendingPermission) return;
    for (;;) {
      const next = managed.queuedPermissions.shift();
      if (!next) return;
      if (next.session === managed.sessionManager.session) {
        showPermissionPrompt(agentId, managed, next.event, next.inputSummary);
        return;
      }
      recordPermissionOutcome(
        agentId,
        queuedAsPending(next),
        "canceled",
        msg("systemEntries.permissionOutcome.sessionChanged"),
      );
    }
  }

  // Settle the open request and every waiting one without a backend answer:
  // their session is closing or gone, and the backend's close() denies them.
  function cancelPermissionRequests(
    agentId: string,
    managed: ManagedAgent,
    outcome: "canceled" | "session_gone",
    label: string | LogMessage,
    username?: string,
    device?: string,
  ) {
    const open = managed.pendingPermission;
    const queued = managed.queuedPermissions.splice(0);
    if (open)
      recordPermissionOutcome(agentId, open, outcome, label, username, device);
    if (open || managed.pendingInteraction?.kind === "permission")
      clearPermissionPrompt(agentId, managed);
    for (const request of queued) {
      recordPermissionOutcome(
        agentId,
        queuedAsPending(request),
        outcome,
        label,
        username,
        device,
      );
    }
  }

  function recordPermissionOutcome(
    agentId: string,
    pending: NonNullable<ManagedAgent["pendingPermission"]>,
    outcome: ApprovalDecision["kind"] | "session_gone" | "canceled" | "failed",
    label: string | LogMessage,
    username?: string,
    device?: string,
  ): void {
    const actor = buildUserMeta(username, device);
    addLogEntry(
      agentId,
      "system",
      msg("systemEntries.permissionChoice", { label }),
      {
        permissionAudit: {
          event: "outcome",
          toolName: pending.toolName,
          inputSummary: pending.inputSummary,
          outcome,
          ...(actor ? { actor } : {}),
        },
      },
    );
  }

  function claimTypedChoiceInteraction(
    managed: ManagedAgent,
    text: string,
  ): ClaimedChoiceInteraction | null {
    const interaction = managed.pendingInteraction;
    if (!interaction) return null;
    // Permission replies can carry a prefix after the option number, or be
    // free-text denial reasons. Keep the raw typed text for that resolver; the
    // permission branch dismisses its card after it has read the reply.
    if (interaction.kind === "permission") return null;
    const num = parseInt(text.trim(), 10);
    const choice =
      !isNaN(num) && num >= 1 && num <= interaction.choices.length
        ? interaction.choices[num - 1]
        : null;
    return settleChoiceInteraction(managed, interaction, choice?.value ?? null);
  }

  function cancelChoiceInteraction(agentId: string) {
    const managed = agents.get(agentId);
    const interaction = managed?.pendingInteraction;
    if (!managed || !interaction) return;
    settleChoiceInteraction(managed, interaction, null);
  }

  function respondToChoiceInteraction(
    agentId: string,
    interactionId: string,
    value: string,
    username?: string,
    device?: string,
    limits?: ApiTokenLimits,
  ):
    | { ok: true; interactionId: string; status: "settled" | "canceled" }
    | {
        ok: false;
        status: 403 | 404 | 409 | 422;
        code: string;
        message: string;
        detail?: Record<string, unknown>;
      } {
    const settled = settledChoiceInteractions.get(interactionId);
    if (settled?.interaction.agentId === agentId)
      return { ok: true, interactionId, status: settled.status };
    const managed = agents.get(agentId);
    if (!managed) {
      return {
        ok: false,
        status: 404,
        code: "interaction_not_found",
        message: "No such interaction.",
      };
    }
    const interaction = managed.pendingInteraction;
    if (!interaction || interaction.id !== interactionId) {
      return {
        ok: false,
        status: 404,
        code: "interaction_not_found",
        message: "No such interaction.",
      };
    }
    const choice = interaction.choices.find((item) => item.value === value);
    if (!choice) {
      return {
        ok: false,
        status: 422,
        code: "invalid_interaction_value",
        message: "That choice is not available.",
      };
    }
    // Checked before the claim, so a refused click leaves the picker open.
    const area = interactionAreaRefused(limits, interaction.kind);
    if (area) return areaRefusal(area);
    const claimed = settleChoiceInteraction(managed, interaction, value);
    if (!claimed) {
      const current = settledChoiceInteractions.get(interactionId);
      if (current?.interaction.agentId === agentId)
        return { ok: true, interactionId, status: current.status };
      return {
        ok: false,
        status: 409,
        code: "interaction_settled",
        message: "This interaction is already settled.",
      };
    }
    // The HTTP 200 acknowledges settlement. Applying the choice continues on
    // the normal message path, which reports any later failure in the chat.
    void sendMessage(agentId, choice.label, username, device, undefined, {
      claimedChoice: claimed,
      limits,
    });
    return { ok: true, interactionId, status: "settled" };
  }

  function getPendingInteractions(): AgentChoiceInteraction[] {
    return [...agents.values()]
      .map((managed) => managed.pendingInteraction)
      .filter(
        (interaction): interaction is AgentChoiceInteraction => !!interaction,
      );
  }

  // Upper bound on a Stop's denial of open permission prompts. A backend that
  // takes the denial and never answers (OpenCode's reply is a fetch with no
  // timeout) would hold abortPromise, and every turn starter behind it,
  // forever. A denial past this bound counts as failed: the session is
  // replaced, which ends the prompt.
  const ABORT_DENY_TIMEOUT_MS = 5000;
  let abortDenyTimeoutMs = ABORT_DENY_TIMEOUT_MS;

  // Deny reason handed to the backend when a Stop lands on an agent parked at a
  // permission prompt. The model reads it as the tool result,
  // so it has to explain the refusal in the model's terms.
  const ABORT_DENY_REASON = "The operator stopped the agent." as const;

  // What denyPendingPermission actually managed to do. Distinguished because
  // the three outcomes need different follow-up, and collapsing them to a
  // boolean produced exactly the false success these tasks exist to remove:
  //
  //   "none"     - there was no prompt. Nothing happened.
  //   "denied"   - the backend accepted the denial. The agent is genuinely
  //                unparked and its turn resumes to handle the refusal.
  //   "gone"     - there is no session. The backend already died, and its
  //                close() resolved the SDK callback with a denial on the way
  //                out, so clearing our pointer is the whole job. Honest to
  //                report as resolved.
  //   "failed"   - approve() threw. Our pointer is clear, but the BACKEND may
  //                still be sitting inside canUseTool, so the agent is NOT
  //                unparked. The caller must not report success on this.
  type DenyOutcome = "none" | "denied" | "gone" | "failed";

  // Resolve a parked permission prompt, and every request waiting behind it,
  // as a denial, so a Stop actually ENDS the wait instead of leaving the SDK's
  // canUseTool promises hanging forever.
  //
  // Ordering mirrors the human-reply path in sendMessage: clear the
  // orchestrator pointers FIRST so an inbound message can't be read as a
  // second answer to the same prompt, then resolve the backend callbacks.
  async function denyPendingPermission(
    agentId: string,
    managed: ManagedAgent,
  ): Promise<DenyOutcome> {
    const open = managed.pendingPermission;
    const queued = managed.queuedPermissions.splice(0);
    if (!open && queued.length === 0) return "none";
    clearPermissionPrompt(agentId, managed);
    // Explicit: the main abort path flips state BEFORE calling us, so the sync
    // inside updateState has already run against the still-parked flag.
    syncPendingPrompt(agentId, managed);
    const session = managed.sessionManager.session;
    const requests = open ? [open] : [];
    for (const request of queued) {
      if (request.session === session) {
        requests.push(queuedAsPending(request));
        continue;
      }
      // Asked by a session that is already gone; its close() denied it.
      recordPermissionOutcome(
        agentId,
        queuedAsPending(request),
        "canceled",
        msg("systemEntries.permissionOutcome.sessionChanged"),
      );
    }
    if (requests.length === 0) return "gone";
    if (!session) {
      for (const pending of requests) {
        recordPermissionOutcome(
          agentId,
          pending,
          "session_gone",
          msg("systemEntries.permissionOutcome.sessionEnded"),
        );
      }
      return "gone";
    }
    let failed = false;
    // One deadline for all the denials. A denial still open at the deadline
    // counts as failed, and its late answer is ignored: the caller replaces
    // the session, and the chat line it writes then says why.
    const deadline = Date.now() + abortDenyTimeoutMs;
    for (const pending of requests) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const answer = await Promise.race([
          session
            .approve(pending.approvalId, {
              kind: "deny",
              reason: ABORT_DENY_REASON,
            })
            .then(() => null),
          new Promise<"timeout">((res) => {
            timer = setTimeout(
              () => res("timeout"),
              Math.max(0, deadline - Date.now()),
            );
          }),
        ]);
        if (answer === "timeout") {
          failed = true;
          console.warn(
            `[abort] ${managed.info.name} (${agentId}): the backend did not answer the denial of permission request ${pending.approvalId} within ${abortDenyTimeoutMs}ms; the session is replaced`,
          );
          recordPermissionOutcome(
            agentId,
            pending,
            "failed",
            msg("systemEntries.permissionOutcome.failed"),
          );
          continue;
        }
        recordPermissionOutcome(
          agentId,
          pending,
          "deny",
          msg("systemEntries.permissionOutcome.denyWhenStopped"),
        );
      } catch (err) {
        failed = true;
        recordPermissionOutcome(
          agentId,
          pending,
          "failed",
          msg("systemEntries.permissionOutcome.failed"),
        );
        addLogEntry(
          agentId,
          "error",
          msg("systemEntries.permissionResolveFailed", {
            error: errorText(err),
          }),
        );
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    return failed ? "failed" : "denied";
  }

  // Test-only: set the bound on a Stop's permission denial; returns the
  // previous value.
  function _testSetAbortDenyTimeout(ms: number): number {
    const prev = abortDenyTimeoutMs;
    abortDenyTimeoutMs = ms;
    return prev;
  }

  return {
    syncPendingPrompt,
    openChoiceInteraction,
    settleChoiceInteraction,
    dropSettledChoiceInteractions,
    claimTypedChoiceInteraction,
    cancelChoiceInteraction,
    clearPermissionPrompt,
    showPermissionPrompt,
    showNextPermission,
    cancelPermissionRequests,
    recordPermissionOutcome,
    respondToChoiceInteraction,
    getPendingInteractions,
    denyPendingPermission,
    _testSetAbortDenyTimeout,
  };
}
