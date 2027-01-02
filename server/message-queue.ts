// The message queue: accepting a message (enqueueMessage), its durable
// mirror in message-queues.json, the sender labels the receiver reads, and the
// delivery of steers at tool boundaries. Moved out of createAgentManager
// (server/agent-manager.ts), which wires it and keeps the flush.
import type { SafeId } from "./safe-id.ts";
import { agentSplitTracker } from "./agent-usage-split.ts";
import { formatZonedTime } from "../shared/time-zone.ts";
import type {
  AgentState,
  AskRef,
  Attachment,
  LogEntry,
  QueuedMessage,
} from "../shared/types.ts";
import { accessGrantOf } from "../shared/agent-access.ts";
import { errMessage } from "../shared/errors.ts";
import { msg, type LogText } from "../shared/i18n/log-message.ts";
import {
  defuseFileMentions,
  defuseSenderLabels,
  formatAgentSenderPrefix,
  formatAppSenderPrefix,
  formatCronjobSenderPrefix,
  formatPrefix,
  formatWebhookSenderPrefix,
  formatMessagingSenderPrefix,
  isRepliesOnlyDevice,
  type AgentSenderTrust,
} from "../shared/identity.ts";
import type { ManagerDeps } from "./agent-manager.ts";
import { askReplyNote } from "./ask-wire.ts";
import { sentTimeStamp } from "./sent-time.ts";
import {
  formatAttachmentLines,
  resolveAttachmentNotices,
} from "./attachment-prompt.ts";
import type { BackendSession } from "./backends/types.ts";
import { getAgentTokenIdentity } from "./identity/tokens.ts";
import { AGENT_DOES_NOT_FIT, agentPackSender } from "./identity/agent-fit.ts";
import { settleSend, type UntakenSend } from "./untaken-send.ts";
import { openAttempt, type DeliveryAttempt } from "./delivery-attempt.ts";
import { agentSenderLabel, decide } from "./policy/core.ts";
import {
  agentSenderFacts,
  messageRequest,
  receiverFacts,
  senderFacts,
  targetFacts,
} from "./policy/facts.ts";
import {
  inMultiStepFlow,
  type AgentEvent,
  SwappedBeforeSendError,
  type EnqueueResult,
  type ManagedAgent,
  type SendNowResult,
  type UnsavedSend,
} from "./internal-types.ts";
import { loadMessageQueuesRaw, saveMessageQueues } from "./persistence.ts";
import { continuesTurn, queueHeld } from "./queue-flush.ts";
import { engineTurnAwaited } from "./idle-release.ts";
import {
  cleanedForReconcile,
  cleanedForSendAgain,
  closeUnsavedConversation,
  unsavedItems,
  unsavedItemsToSendAgain,
  type PersistedUnsavedDelivery,
} from "./unsaved-delivery.ts";
import type { DeliveryTracker } from "./messaging/delivery-tracker.ts";
import type { MemberPack } from "../shared/pack-fit.ts";

export const TOOL_BOUNDARY_NOTE =
  "[Isomux: delivered during your turn; nothing was interrupted.]";

// After the sender label of an agent's or an app's message when the sender's
// member cannot reach the receiver's room (task 9d6ea9e9).
export const OUTSIDE_ROOMS_NOTICE =
  "[Isomux: this sender's manager cannot see your room. Share with this sender only what you would share with its manager.]";

// A direct send (member message, command, edited message) as it goes back in
// the queue.
export interface DirectSend {
  text: string;
  sdkText?: string;
  native?: boolean;
  attachments?: Attachment[];
  ask?: AskRef;
  sender: QueuedMessage["sender"];
  // QueuedMessage.clientMessageId.
  memberAttemptId?: string;
  // QueuedMessage.sentAt.
  sentAt?: number;
}

// Why items leave the queue for good. "accepted": the engine took them.
// "failed": the send again of a refused model's batch did not go out.
// "dropped": continues of a turn that is over, which no contact sent.
export type DrainOutcome = "accepted" | "failed" | "usage_cap" | "dropped";

// The message log's refs of messaging deliveries among the items.
export function logRefsOf(items: Iterable<{ logRef?: string }>): string[] {
  return [...items].flatMap((m) => (m.logRef ? [m.logRef] : []));
}

export interface MessageQueueDeps {
  agents: Map<string, ManagedAgent>;
  deliveries: Pick<
    DeliveryTracker,
    "accepted" | "failed" | "removed" | "requeued" | "check"
  >;
  getBackend: ManagerDeps["resolveBackend"];
  emit: (event: AgentEvent) => void;
  addLogEntry: (
    agentId: string,
    kind: LogEntry["kind"],
    content: LogText,
    metadata?: Record<string, unknown>,
    attachments?: Attachment[],
  ) => unknown;
  buildUserMeta: (
    username?: string,
    device?: string,
    call?: boolean,
    callHeard?: string,
    timeZone?: string,
  ) => Record<string, unknown> | undefined;
  getCurrentSessionId: (agentId: string) => string | null;
  // The zone the agent's session runs in (task 2f7ee072), for the times the
  // office states to it.
  timeZoneOf: (agentId: string) => string;
  maybeFillTopic: (agentId: string, managed: ManagedAgent) => void;
  // The session id a new session resumes, or null after the office dropped
  // a session the engine never saved (agent-manager resumeIdOrDrop).
  resumeIdOrDrop: (agentId: string, managed: ManagedAgent) => SafeId | null;
  enqueueCapRefusal: (
    managed: ManagedAgent,
    sender: QueuedMessage["sender"],
  ) => EnqueueResult | null;
  requestFlush: (agentId: string, label: string) => void;
  sendNow: (
    agentId: string,
    cause: NonNullable<QueuedMessage["interruptCause"]>,
  ) => SendNowResult;
  releaseBackendHold: (agentId: string, managed: ManagedAgent) => void;
  // Null: start a fresh session (the dropped one held no conversation).
  claimAutoResume: (
    agentId: string,
    managed: ManagedAgent,
    sessionId: SafeId | null,
  ) => void;
  // The live pack and rooms of member `userId` (server/identity/member-pack.ts).
  memberPackOf: (
    userId: string | null | undefined,
  ) => { pack: MemberPack; rooms?: readonly string[] } | undefined;
  // What a killed agent's token carried, from its settings when it was
  // killed, or null for a live agent or one with no record
  // (office-persistence.ts killedAgentTokenIdentity).
  killedSenderIdentity: (
    agentId: string,
  ) => ReturnType<typeof getAgentTokenIdentity>;
  // The rooms the agents of manager `userId` reach (shared/pack-fit.ts).
  managerRoomsOf: (
    userId: string | null | undefined,
  ) => readonly string[] | undefined;
  // An agent's message reached another agent: the receiver may reply to it
  // under the pack rule.
  recordHeardFrom: (receiverId: string, writerId: string) => void;
  // Whether the member behind an agent or app sender (the agent's manager,
  // also of a killed agent; the app's owner) reaches room `roomId` now.
  // False when there is no such member.
  senderMemberReachesRoom: (
    sender:
      { kind: "agent"; agentId: string } | { kind: "app"; appName: string },
    roomId: string,
  ) => boolean;
  // The clock that bounds the engine's answer in reconcileUnsavedDelivery
  // (the restart-wake clock; tests inject it).
  settleClock: () => {
    setTimeout(fn: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
  };
}

export function createMessageQueue(deps: MessageQueueDeps) {
  const {
    agents,
    deliveries,
    getBackend,
    emit,
    addLogEntry,
    buildUserMeta,
    getCurrentSessionId,
    timeZoneOf,
    maybeFillTopic,
    resumeIdOrDrop,
    enqueueCapRefusal,
    requestFlush,
    sendNow,
    releaseBackendHold,
    claimAutoResume,
    recordHeardFrom,
    memberPackOf,
    killedSenderIdentity,
    managerRoomsOf,
    senderMemberReachesRoom,
    settleClock,
  } = deps;

  const QUEUE_MAX = 50;
  // How long a reconcile waits for the engine's answer (settleInputs).
  const SETTLE_TIMEOUT_MS = 30_000;
  const QUEUE_DEDUPE_TTL_MS = 5 * 60_000;
  // Agent-initiated steering: how many times other agents may
  // interrupt one receiver's turns within a rolling window before further
  // steers degrade to a plain queue. Three per minute leaves room for a
  // correction and a follow-up while stopping a pair of agents from steering
  // each other in a loop, where every abort throws away in-flight work. The
  // message is still accepted either way, so the limit only ever delays it to
  // the receiver's next turn boundary.
  const STEER_RATE_LIMIT = 3;
  const STEER_RATE_WINDOW_MS = 60_000;

  function senderMeta(
    sender: QueuedMessage["sender"],
  ): Record<string, unknown> | undefined {
    switch (sender.kind) {
      case "user":
        return buildUserMeta(
          sender.username,
          sender.device,
          sender.call,
          sender.callHeard,
          sender.timeZone,
        );
      case "agent":
        return {
          sender_agent_id: sender.agentId,
          sender_agent_name: sender.agentName,
          sender_agent_room: sender.roomName,
        };
      case "cronjob":
        return {
          sender_cronjob_id: sender.cronjobId,
          sender_cronjob_name: sender.cronjobName,
        };
      case "app":
        return { sender_app_name: sender.appName };
      case "webhook":
        return {
          sender_webhook_id: sender.webhookId,
          sender_webhook_name: sender.webhookName,
        };
      case "messaging":
        return {
          sender_messaging_app: sender.app,
          sender_messaging_route_id: sender.routeId,
          sender_messaging_route_name: sender.routeName,
        };
      default: {
        const _exhaustive: never = sender;
        throw new Error(
          `unhandled sender kind: ${JSON.stringify(_exhaustive)}`,
        );
      }
    }
  }

  // The label of an agent's message to another agent at delivery
  // (server/policy/rules/label.cedar): from the sender's live token and the
  // receiver's manager, never from the text. A killed sender below Standard
  // keeps the limited label; one at Standard or above, and a side with no
  // manager, get none.
  function agentSenderTrust(
    senderAgentId: string,
    receiverAgentId: string,
  ): AgentSenderTrust | undefined {
    const token = getAgentTokenIdentity(senderAgentId);
    return agentSenderLabel(
      agentSenderFacts(
        token,
        token ? null : killedSenderIdentity(senderAgentId),
      ),
      receiverFacts(agents.get(receiverAgentId)?.info.userId),
    );
  }

  // Whether the message rule (agent.message of server/policy/rules/fit.cedar)
  // refuses an agent sender's message to `receiverId`. A sender killed before its
  // scheduled message fired is held to its settings when it was killed and
  // its member's pack now (task 9bfc25df); a kill drops its reply right. A
  // sender with neither a live token nor a record writes only to itself.
  function agentSendDoesNotFit(senderId: string, receiverId: string): boolean {
    const self = senderId === receiverId;
    const token =
      getAgentTokenIdentity(senderId) ?? killedSenderIdentity(senderId);
    if (!token) return !self;
    const sender = agentPackSender(
      token.access,
      token.limits,
      memberPackOf(token.userId),
      false,
    );
    const receiver = agents.get(receiverId)?.info;
    const managerRooms = receiver ? managerRoomsOf(receiver.userId) : undefined;
    return !decide(
      messageRequest(
        senderFacts(sender),
        targetFacts(
          receiver
            ? {
                ...accessGrantOf(receiver),
                roomId: receiver.roomId,
                ...(managerRooms ? { managerRooms } : {}),
              }
            : null,
        ),
        {
          self,
          // Every agent message may answer: one to an agent that wrote first
          // passes.
          reply: true,
          heardFrom: agents.get(senderId)?.heardFrom?.has(receiverId) ?? false,
          roomReached:
            receiver !== undefined &&
            senderMemberReachesRoom(
              { kind: "agent", agentId: senderId },
              receiver.roomId,
            ),
        },
      ),
    ).allow;
  }

  // An agent's or an app's message reaches an agent in any room. When the
  // sender's member cannot reach the receiver's room, the receiver is told,
  // read at delivery (and at enqueue for a steer). Not for an agent's message
  // to itself. Room-mates are not exempt: after a move or a manager change a
  // room-mate's member may not reach the room.
  function outsideSenderRooms(
    sender: QueuedMessage["sender"],
    receiverAgentId: string,
  ): boolean {
    if (sender.kind !== "agent" && sender.kind !== "app") return false;
    if (sender.kind === "agent" && sender.agentId === receiverAgentId)
      return false;
    const roomId = agents.get(receiverAgentId)?.info.roomId;
    if (!roomId) return false;
    return !senderMemberReachesRoom(sender, roomId);
  }

  // The sender's label and the time stamp (server/sent-time.ts).
  function senderPrefixText(
    sender: QueuedMessage["sender"],
    receiverAgentId: string,
    sentStamp: string,
  ): string {
    const label =
      sender.kind === "user"
        ? formatPrefix({
            username: sender.username,
            device: sender.device,
            timeZone: sender.timeZone,
            sentStamp,
            call: sender.call,
            callHeard: sender.callHeard,
          })
        : `${senderLabelText(sender, receiverAgentId)}${sentStamp}`;
    return outsideSenderRooms(sender, receiverAgentId)
      ? `${label}${OUTSIDE_ROOMS_NOTICE} `
      : label;
  }

  function senderLabelText(
    sender: Exclude<QueuedMessage["sender"], { kind: "user" }>,
    receiverAgentId: string,
  ): string {
    switch (sender.kind) {
      case "agent":
        return `${formatAgentSenderPrefix(
          sender.agentId,
          sender.agentName,
          sender.roomName,
          agentSenderTrust(sender.agentId, receiverAgentId),
        )} `;
      case "cronjob":
        return `${formatCronjobSenderPrefix(sender.cronjobName)} `;
      // An app the receiving agent registered, speaking with its own token. The
      // name is all the label needs: the system prompt carries the rule about
      // what an app's message is worth, exactly where it carries the same rule
      // for agent-to-agent messages.
      case "app":
        return `${formatAppSenderPrefix(sender.appName)} `;
      // A delivery from outside the office. The data block in the text says
      // what the JSON is worth; the label says where it came from.
      case "webhook":
        return `${formatWebhookSenderPrefix(sender.webhookName)} `;
      // A member's messaging contact: the row's name, never the contact's own.
      case "messaging":
        return `${formatMessagingSenderPrefix(sender.app, sender.routeName)} `;
      default: {
        const _exhaustive: never = sender;
        throw new Error(
          `unhandled sender kind: ${JSON.stringify(_exhaustive)}`,
        );
      }
    }
  }

  // Per-item flush prefix, with the time the message was sent, first when no
  // label comes before it. Plain messages get the bare sender prefix; a
  // SCHEDULED message (scheduledFor set by scheduled-messages.ts at fire time)
  // is explicitly marked so the receiver doesn't read it as a live
  // conversational turn: a self-addressed one reads as coming from the agent's
  // own past self (no reply expected), and a gone sender is called out because
  // scheduled messages always deliver - the
  // receiver decides what the sender's absence means.
  function queuedItemPrefix(m: QueuedMessage, receiverAgentId: string): string {
    const stamp = sentTimeStamp(
      m.sentAt ?? m.queuedAt,
      timeZoneOf(receiverAgentId),
    );
    // A self-handoff brief (POST /api/agents/:id/handoff):
    // injected into the agent's OWN freshly-reset session, so mark it as coming
    // from its previous session. The fresh copy reads it as its own brief and
    // carries the work forward instead of replying to a sender.
    if (
      m.handoff &&
      m.sender.kind === "agent" &&
      m.sender.agentId === receiverAgentId
    ) {
      return `${stamp}[Handoff from your previous session] `;
    }
    // The resume after a usage limit, and the wake after a server restart,
    // are whole messages of their own.
    if (
      continuesTurn(m) &&
      m.sender.kind === "agent" &&
      m.sender.agentId === receiverAgentId
    ) {
      return stamp;
    }
    // An office notice is a whole message too, from no one the agent talks to.
    if (m.notice) return stamp;
    if (m.ask && m.sender.kind === "user") {
      return `${senderPrefixText(m.sender, receiverAgentId, stamp)}${askReplyNote(m.ask, getCurrentSessionId(receiverAgentId))}`;
    }
    if (m.scheduledFor === undefined || m.sender.kind !== "agent") {
      return senderPrefixText(m.sender, receiverAgentId, stamp);
    }
    const when = formatZonedTime(m.scheduledFor, timeZoneOf(receiverAgentId));
    if (m.sender.agentId === receiverAgentId) {
      return `${stamp}[Scheduled message from your own past self, scheduled for delivery at ${when}] `;
    }
    const gone = m.scheduledSenderGone
      ? " The sender agent no longer exists, so it will not see a reply."
      : "";
    return `${senderPrefixText(m.sender, receiverAgentId, stamp)}[This message was scheduled by the sender for delivery at ${when}.${gone}] `;
  }

  // What the receiver's model reads for one queued item. Shared by the flush
  // and the tool-boundary delivery so the two cannot drift.
  function queuedItemText(m: QueuedMessage, receiverAgentId: string): string {
    // sdkText is set for pre-expanded slash commands (e.g. an /subagent-review
    // queued while the agent was mid-turn): chat shows m.text "/subagent-review",
    // but the SDK needs the full skill prompt. A body from anyone but a member
    // or the receiver itself is defused, so no line of it reads as a
    // server-written agent or member label. A member already has member
    // authority, and keeps the bytes the immediate path sends; the receiver's
    // own handoff brief or scheduled note is its own text. A replies-only API
    // token does not have member authority.
    //
    // Only a body a member typed keeps its file mentions (defuseFileMentions);
    // the prefix may quote names and ask text, which no member typed here.
    const body = m.sdkText ?? m.text;
    const memberTyped =
      m.sender.kind === "user" &&
      !isRepliesOnlyDevice(m.sender.device) &&
      !m.notice;
    const own =
      (m.sender.kind === "user" && !isRepliesOnlyDevice(m.sender.device)) ||
      (m.sender.kind === "agent" && m.sender.agentId === receiverAgentId);
    const labelSafe = own ? body : defuseSenderLabels(body);
    return (
      defuseFileMentions(queuedItemPrefix(m, receiverAgentId)) +
      (memberTyped ? labelSafe : defuseFileMentions(labelSafe))
    );
  }

  // Delivered items become chat entries. Shared by the flush (after the backend
  // accepts the send) and the tool-boundary delivery (when its hook returns).
  function logDeliveredItems(
    agentId: string,
    managed: ManagedAgent,
    items: readonly QueuedMessage[],
    extraMeta?: Record<string, unknown>,
  ): void {
    for (const m of items) {
      agentSplitTracker(managed).noteIncoming(m);
      if (m.sender.kind === "agent" && m.sender.agentId !== agentId)
        recordHeardFrom(agentId, m.sender.agentId);
      // Carry sdkText into the log metadata so editMessage can match
      // this entry against the SDK session (the SDK saw the expanded
      // prompt, not m.text). Same shape executeSkill uses on the
      // immediate path.
      let meta = senderMeta(m.sender);
      if (m.sdkText) meta = { ...(meta ?? {}), sdkText: m.sdkText };
      // Scheduled-delivery provenance (see scheduled-messages.ts):
      // mirrors the flush-prefix marker into the persisted log entry.
      if (m.scheduledFor !== undefined) {
        meta = {
          ...(meta ?? {}),
          scheduled_for: m.scheduledFor,
          ...(m.scheduledSenderGone ? { scheduled_sender_gone: true } : {}),
        };
      }
      // Self-handoff provenance: mirror the flush-prefix
      // marker into the persisted log entry, matching the scheduled path.
      if (m.handoff) meta = { ...(meta ?? {}), handoff: true };
      // The chat's link back to the ask this message answers.
      if (m.ask) meta = { ...(meta ?? {}), ask: m.ask };
      // The member's outbox attempt this entry delivers.
      if (m.clientMessageId)
        meta = { ...(meta ?? {}), clientMessageId: m.clientMessageId };
      if (m.native) meta = { ...(meta ?? {}), starts: "engineCommand" };
      if (extraMeta) meta = { ...(meta ?? {}), ...extraMeta };
      // The chat already shows a direct send that a swap cut and that was
      // queued again.
      if (m.echoed) continue;
      // The resume after a usage limit: the member reads a system line, not
      // a message from the agent to itself.
      if (m.limitResume) {
        addLogEntry(
          agentId,
          "system",
          msg("systemEntries.limitResume.resumed"),
        );
        continue;
      }
      // The turn that takes it has the line that names the ended work: from
      // the wake of its process, or from noteUntakenBackground.
      if (m.restartWake === "background") continue;
      if (m.restartWake) {
        addLogEntry(
          agentId,
          "system",
          msg("systemEntries.restartWake.resumed"),
        );
        continue;
      }
      // The continue on the office sign-in: the switch line already says it.
      // An office notice: its system line is already in the chat.
      if (m.fallbackContinue || m.notice) {
        continue;
      }
      addLogEntry(agentId, "user_message", m.text, meta, m.attachments);
    }
    // Trigger topic generation only after the user_message log entries
    // land in logCache. generateTopic reads the first user message
    // synchronously before its first await - running it earlier (e.g.
    // before the send) on a fresh conversation finds an empty cache
    // and bails out, leaving topic null. Matches the sendMessage path
    // which also logs before triggering.
    maybeFillTopic(agentId, managed);
  }

  // Remove items from the live queue and from disk, with what became of them.
  function drainQueueItems(
    agentId: string,
    managed: ManagedAgent,
    items: ReadonlySet<QueuedMessage>,
    outcome: DrainOutcome,
  ): void {
    managed.messageQueue = managed.messageQueue.filter((m) => !items.has(m));
    emitQueueUpdate(agentId, managed);
    // Best-effort durable removal. A crash between the
    // backend accepting the send and this write replays the items on
    // next boot - at-least-once, mirroring scheduled-messages'
    // enqueue-then-persist-removal decision.
    persistQueueState(agentId, managed);
    const refs = logRefsOf(items);
    if (outcome === "accepted") {
      deliveries.accepted(agentId, refs);
      return;
    }
    if (outcome === "failed") deliveries.failed(agentId, refs);
    else if (outcome === "usage_cap")
      deliveries.removed(agentId, refs, "usage_cap");
    deliveries.check(agentId);
  }

  // The turn these items continue is over: its conversation ended, or the
  // agent works again in a turn that did not come from the queue.
  function dropQueuedContinues(agentId: string, managed: ManagedAgent): void {
    const continues = managed.messageQueue.filter(continuesTurn);
    if (continues.length > 0)
      drainQueueItems(agentId, managed, new Set(continues), "dropped");
  }

  const NO_CLAIM: ReadonlySet<QueuedMessage> = new Set();

  // Items the INSTALLED session delivered at a tool boundary. A claim whose
  // session was closed, swapped or released is stale: its items are ordinary
  // queued items again and the next flush redelivers them (at-least-once).
  function liveClaimed(managed: ManagedAgent): ReadonlySet<QueuedMessage> {
    const claim = managed.boundaryClaim;
    if (!claim) return NO_CLAIM;
    if (claim.session !== managed.sessionManager.session) {
      managed.boundaryClaim = undefined;
      return NO_CLAIM;
    }
    return claim.items;
  }

  // The queue minus items already delivered inside the running turn: what the
  // UI shows, what a flush sends, and what a boundary delivery may take.
  function unclaimedQueue(managed: ManagedAgent): QueuedMessage[] {
    const claimed = liveClaimed(managed);
    return claimed.size === 0
      ? [...managed.messageQueue]
      : managed.messageQueue.filter((m) => !claimed.has(m));
  }

  // Machine traffic that the flush would send as plain prefixed text. A member
  // message, an expanded skill, a handoff or a resume after a usage limit
  // keeps the whole queue on the flush path, where it becomes a backend user
  // message (edit/fork map onto those).
  function boundaryEligible(m: QueuedMessage): boolean {
    return (
      // A member's words only when they were spoken into their own running
      // call turn: never into a turn of someone else.
      (m.sender.kind !== "user" ||
        (m.sender.call === true && m.steer === true)) &&
      !m.sdkText &&
      !m.handoff &&
      !m.limitResume &&
      !m.restartWake &&
      !m.fallbackContinue &&
      !m.native
    );
  }

  // Whether `session` may take the queue inside its running turn now: it is
  // the installed session, a turn is running and nothing is switching it.
  function boundaryTakeable(
    managed: ManagedAgent,
    session: BackendSession,
  ): boolean {
    const sm = managed.sessionManager;
    return !(
      sm.session !== session ||
      !sm.pendingTurn ||
      sm.aborting ||
      sm.abortPromise ||
      managed.info.sessionSwapping ||
      (managed.info.state !== "thinking" &&
        managed.info.state !== "tool_executing") ||
      inMultiStepFlow(managed) ||
      // The brief turn must not take the queue the fresh session gets.
      managed.autoHandoffPhase ||
      // Nor the old session's last tool batch a held queue.
      queueHeld(managed)
    );
  }

  // The unclaimed queue when a boundary delivery may take it: it holds a
  // steer and every item is eligible. Null otherwise.
  function boundaryBatch(managed: ManagedAgent): QueuedMessage[] | null {
    const items = unclaimedQueue(managed);
    if (!items.some((m) => m.steer) || !items.every(boundaryEligible))
      return null;
    return items;
  }

  // What the model reads for a boundary delivery, from either path.
  function boundaryText(agentId: string, items: QueuedMessage[]): string {
    const parts = [TOOL_BOUNDARY_NOTE];
    for (const m of items) {
      const lines = m.attachments
        ? formatAttachmentLines(
            resolveAttachmentNotices(agentId, m.attachments),
          )
        : [];
      parts.push([queuedItemText(m, agentId), ...lines].join("\n"));
    }
    return parts.join("\n\n");
  }

  // The claim of `session`, created when the installed claim belongs to
  // another session or there is none.
  function claimFor(
    managed: ManagedAgent,
    session: BackendSession,
  ): NonNullable<ManagedAgent["boundaryClaim"]> {
    return managed.boundaryClaim?.session === session
      ? managed.boundaryClaim
      : { session, items: new Set<QueuedMessage>() };
  }

  // The PostToolBatch callback (backends/claude.ts toolBoundaryHooks), bound to
  // the session it was created with. When the queue holds a steer and the whole
  // queue is eligible, it claims the queue, logs the items, and returns the text
  // the model reads before its next request. The items stay queued (and on
  // disk) until that session's turn_completed drains them. Must not throw: a
  // failure releases what it claimed and delivers nothing.
  function takeToolBoundaryMessage(
    agentId: string,
    session: BackendSession | null,
  ): string | null {
    const managed = agents.get(agentId);
    if (!managed || !session || !boundaryTakeable(managed, session))
      return null;
    const items = boundaryBatch(managed);
    if (!items) return null;
    const claim = claimFor(managed, session);
    try {
      const text = boundaryText(agentId, items);
      for (const m of items) claim.items.add(m);
      managed.boundaryClaim = claim;
      logDeliveredItems(agentId, managed, items, { delivery: "tool_boundary" });
      emitQueueUpdate(agentId, managed);
      return text;
    } catch (err) {
      for (const m of items) claim.items.delete(m);
      console.error(
        `Tool-boundary delivery failed for ${agentId}; the queue waits for the turn to end:`,
        errMessage(err),
      );
      return null;
    }
  }

  // Push sessions (BackendSession.steer, Codex): offer the eligible queue to
  // the running turn. The items are claimed as pending under a fresh steer id
  // and logged only when the engine records them (onSteerDelivered); a
  // refusal releases them for the turn-end flush. Called when a steer is
  // queued and at each main-thread tool call, so a steer the engine could not
  // take yet (no turn id) is offered again. Must not throw.
  function pushBoundarySteer(agentId: string): void {
    const managed = agents.get(agentId);
    const session = managed?.sessionManager.session;
    if (
      !managed ||
      !session ||
      typeof session.steer !== "function" ||
      !boundaryTakeable(managed, session)
    )
      return;
    const items = boundaryBatch(managed);
    if (!items) return;
    const claim = claimFor(managed, session);
    const steerId = `isomux-steer-${crypto.randomUUID()}`;
    let sent: Promise<boolean>;
    try {
      const text = boundaryText(agentId, items);
      for (const m of items) claim.items.add(m);
      (claim.pending ??= new Map()).set(steerId, items);
      managed.boundaryClaim = claim;
      emitQueueUpdate(agentId, managed);
      sent = session.steer(text, steerId);
    } catch (err) {
      releasePendingSteer(agentId, managed, claim, steerId);
      console.error(
        `Steer push failed for ${agentId}; the queue waits for the turn to end:`,
        errMessage(err),
      );
      return;
    }
    void sent.then(
      (ok) => {
        if (!ok) releasePendingSteer(agentId, managed, claim, steerId);
      },
      () => releasePendingSteer(agentId, managed, claim, steerId),
    );
  }

  // The engine refused a pushed steer: its items are ordinary queued items
  // again. A no-op once the claim was drained or replaced (the turn ended, the
  // session changed) or the steer was recorded: the answer came too late to
  // touch items a flush or a later push now holds.
  function releasePendingSteer(
    agentId: string,
    managed: ManagedAgent,
    claim: NonNullable<ManagedAgent["boundaryClaim"]>,
    steerId: string,
  ): void {
    const items = claim.pending?.get(steerId);
    if (!items || managed.boundaryClaim !== claim) return;
    claim.pending!.delete(steerId);
    for (const m of items) claim.items.delete(m);
    emitQueueUpdate(agentId, managed);
  }

  // The engine recorded the pending steer `steerId` in the running turn: log
  // its items as the hook path does. No busy-turn gate: an interrupt can
  // already have moved the state while the engine still recorded the text.
  // Only the installed session's claim counts; an unknown or released steer
  // id logs nothing.
  function onSteerDelivered(
    agentId: string,
    managed: ManagedAgent,
    steerId: string,
  ): void {
    if (liveClaimed(managed).size === 0) return;
    const claim = managed.boundaryClaim!;
    const items = claim.pending?.get(steerId);
    if (!items) return;
    claim.pending!.delete(steerId);
    logDeliveredItems(agentId, managed, items, { delivery: "tool_boundary" });
  }

  // turn_completed of the installed session: its boundary deliveries are done.
  // Pushed steers the engine never recorded were dropped with the turn: they
  // are released, and the flush that follows delivers them.
  function drainBoundaryClaim(agentId: string, managed: ManagedAgent): void {
    const claimed = new Set(liveClaimed(managed));
    const pending = managed.boundaryClaim?.pending;
    managed.boundaryClaim = undefined;
    let released = false;
    for (const items of pending?.values() ?? [])
      for (const m of items) released = claimed.delete(m) || released;
    if (claimed.size > 0)
      drainQueueItems(agentId, managed, claimed, "accepted");
    else if (released) emitQueueUpdate(agentId, managed);
  }

  function emitQueueUpdate(agentId: string, managed: ManagedAgent) {
    emit({
      type: "agent_updated",
      agentId,
      changes: { queue: unclaimedQueue(managed) },
    });
  }

  // The live queue + dedupe window are mirrored to ~/.isomux/message-queues.json
  // and replayed at boot so a restart no longer drops queued messages.
  // Acceptance (enqueueMessage) persists TRANSACTIONALLY (throw → roll back →
  // 500 persist_failed, so the sender knows to retry), and so does a cancel
  // (cancelQueued: the item stays queued), since a restart would deliver what
  // its sender read as cancelled. Every other post-accept mutation persists
  // best-effort via persistQueueState - the backend already accepted, so stale
  // disk merely widens at-least-once replay. emitQueueUpdate stays free of
  // disk I/O on purpose; each mutation site calls the persist helper
  // explicitly.
  //
  // Each manager writes the whole file from its own cache, so a stopped
  // manager's late write would drop the records of the office booted after it
  // in the same process. stopQueuePersisting ends every write of this module:
  // an acceptance then fails, and the other writes do nothing.

  let queueStoreCache: Record<string, unknown> | null = null;
  let queuePersistingStopped = false;
  function stopQueuePersisting(): void {
    queuePersistingStopped = true;
  }
  function queueStore(): Record<string, unknown> {
    if (!queueStoreCache) queueStoreCache = loadMessageQueuesRaw();
    return queueStoreCache;
  }

  // A bad `sentAt` is dropped, not the message: `queuedAt` stands in for it.
  function readQueuedMessage(v: unknown): QueuedMessage | null {
    if (!isValidQueuedMessage(v)) return null;
    if (v.sentAt === undefined || Number.isFinite(v.sentAt)) return v;
    const { sentAt: _bad, ...rest } = v;
    return rest;
  }

  // Narrow an unknown loaded item to a QueuedMessage. Strict on the fields the
  // flush path reads (id/text/queuedAt/sender shape); parity-loose on optional
  // extras (sdkText/attachments/scheduledFor), matching the boundary style of
  // malformedSendFields.
  function isValidQueuedMessage(v: unknown): v is QueuedMessage {
    if (typeof v !== "object" || v === null) return false;
    const r = v as Record<string, unknown>;
    if (
      typeof r.id !== "string" ||
      typeof r.text !== "string" ||
      typeof r.queuedAt !== "number"
    )
      return false;
    // The flush prefix reads an ask's id and prompt.
    if (r.ask !== undefined) {
      const a = r.ask as Record<string, unknown> | null;
      if (
        typeof a !== "object" ||
        a === null ||
        typeof a.id !== "string" ||
        typeof a.prompt !== "string"
      )
        return false;
    }
    const s = r.sender as Record<string, unknown> | null | undefined;
    if (typeof s !== "object" || s === null) return false;
    if (s.kind === "user") return true;
    if (s.kind === "agent")
      return (
        typeof s.agentId === "string" &&
        typeof s.agentName === "string" &&
        typeof s.roomName === "string"
      );
    if (s.kind === "cronjob")
      return (
        typeof s.cronjobId === "string" && typeof s.cronjobName === "string"
      );
    // An app's message survives a restart like any other queued item. This arm
    // is the persistence boundary: without it a queued app message would be
    // dropped as malformed on boot replay, silently, which is why it is tested
    // through a real reload rather than only against the live queue.
    if (s.kind === "app") return typeof s.appName === "string";
    if (s.kind === "webhook")
      return (
        typeof s.webhookId === "string" && typeof s.webhookName === "string"
      );
    // Any app id loads: a message a later release queued for an app this
    // one does not know still reaches the agent after a downgrade.
    if (s.kind === "messaging")
      return (
        typeof s.app === "string" &&
        s.app !== "" &&
        typeof s.routeId === "string" &&
        typeof s.routeName === "string"
      );
    return false;
  }

  // Snapshot the agent's durable record, or null when there is nothing worth
  // keeping (empty queue, no unexpired dedupe keys).
  function buildQueueRecord(managed: ManagedAgent): {
    queue: QueuedMessage[];
    dedupe: Record<string, number>;
    unsaved?: PersistedUnsavedDelivery;
  } | null {
    const now = Date.now();
    const dedupe: Record<string, number> = {};
    for (const [k, v] of managed.queueDedupe) if (v > now) dedupe[k] = v;
    const unsaved = managed.unsavedDelivery;
    if (
      managed.messageQueue.length === 0 &&
      Object.keys(dedupe).length === 0 &&
      !unsaved
    )
      return null;
    return {
      queue: [...managed.messageQueue],
      dedupe,
      ...(unsaved
        ? {
            unsaved: {
              sessionId: unsaved.sessionId,
              items: unsavedItems(unsaved),
              groups: unsaved.groups.map((g) => ({
                inputId: g.inputId,
                items: [...g.items],
              })),
              ...(unsaved.open ? { open: true as const } : {}),
            },
          }
        : {}),
    };
  }

  // THROWS - the transactional acceptance path in enqueueMessage.
  // COPY-ON-SUCCESS (review-pinned): mutate a copy, write it, and only commit
  // the copy to the cache after the write succeeds. Mutating the live cache
  // before a failed save would leave a phantom record that the NEXT successful
  // save (for any agent) silently resurrects - a message whose sender was told
  // 500 would come back from the dead on the following restart. The cache must
  // always mirror the last successfully-persisted disk state.
  function persistQueueStateThrow(agentId: string, managed: ManagedAgent) {
    if (queuePersistingStopped) throw new Error("message queue stopped");
    const next = { ...queueStore() };
    const rec = buildQueueRecord(managed);
    if (rec === null) delete next[agentId];
    else next[agentId] = rec;
    saveMessageQueues(next);
    queueStoreCache = next;
  }

  // Best-effort - every post-accept mutation site but a cancel.
  function persistQueueState(agentId: string, managed: ManagedAgent) {
    if (queuePersistingStopped) return;
    try {
      persistQueueStateThrow(agentId, managed);
    } catch (err) {
      console.error(
        `Failed to persist message queue for ${agentId} (durability degraded; live delivery unaffected):`,
        errMessage(err),
      );
    }
  }

  // Best-effort removal - kill(). Copy-on-success, same rationale as above.
  function removeQueueRecord(agentId: string) {
    if (queuePersistingStopped) return;
    try {
      if (!(agentId in queueStore())) return;
      const next = { ...queueStore() };
      delete next[agentId];
      saveMessageQueues(next);
      queueStoreCache = next;
    } catch (err) {
      console.error(
        `Failed to remove persisted message queue for ${agentId}:`,
        errMessage(err),
      );
    }
  }

  // True when `key` is an unexpired dedupe key of the agent's record in the
  // last successful write of message-queues.json (the cache), not the live
  // map: the HTTP server answers before restoreAgents fills the live maps.
  function queueKeyDelivered(agentId: string, key: string): boolean {
    const rec = queueStore()[agentId];
    if (typeof rec !== "object" || rec === null) return false;
    const dedupe = (rec as Record<string, unknown>).dedupe;
    if (typeof dedupe !== "object" || dedupe === null) return false;
    const expiresAt = (dedupe as Record<string, unknown>)[key];
    return typeof expiresAt === "number" && expiresAt > Date.now();
  }

  // Boot-replay read: validate one persisted record. Invalid items are dropped
  // with a log line; expired dedupe keys are dropped silently.
  function readPersistedQueueRecord(agentId: string): {
    queue: QueuedMessage[];
    dedupe: Map<string, number>;
    unsaved: PersistedUnsavedDelivery | null;
  } | null {
    const raw = queueStore()[agentId];
    if (typeof raw !== "object" || raw === null) return null;
    const r = raw as Record<string, unknown>;
    const queue: QueuedMessage[] = [];
    if (Array.isArray(r.queue)) {
      for (const item of r.queue) {
        const read = readQueuedMessage(item);
        if (read) queue.push(read);
        else
          console.error(
            `Dropping invalid persisted queued message for ${agentId}:`,
            JSON.stringify(item)?.slice(0, 200),
          );
      }
    }
    const dedupe = new Map<string, number>();
    const now = Date.now();
    if (
      typeof r.dedupe === "object" &&
      r.dedupe !== null &&
      !Array.isArray(r.dedupe)
    ) {
      for (const [k, v] of Object.entries(
        r.dedupe as Record<string, unknown>,
      )) {
        if (typeof v === "number" && Number.isFinite(v) && v > now)
          dedupe.set(k, v);
      }
    }
    let unsaved: PersistedUnsavedDelivery | null = null;
    if (typeof r.unsaved === "object" && r.unsaved !== null) {
      const u = r.unsaved as Record<string, unknown>;
      const items = Array.isArray(u.items)
        ? u.items.flatMap((item) => readQueuedMessage(item) ?? [])
        : [];
      if (
        items.length > 0 &&
        (u.sessionId === null || typeof u.sessionId === "string")
      ) {
        const groups = readPersistedGroups(u.groups);
        unsaved = {
          sessionId: u.sessionId,
          items,
          ...(groups ? { groups } : {}),
          ...(u.open === true ? { open: true as const } : {}),
        };
      }
    }
    if (queue.length === 0 && dedupe.size === 0 && !unsaved) return null;
    return { queue, dedupe, unsaved };
  }

  // The `groups` of a persisted record, or null when any group is invalid:
  // the record then reads as one group with no input id.
  function readPersistedGroups(raw: unknown): UnsavedSend[] | null {
    if (!Array.isArray(raw) || raw.length === 0) return null;
    const groups: UnsavedSend[] = [];
    for (const g of raw) {
      if (typeof g !== "object" || g === null) return null;
      const r = g as Record<string, unknown>;
      if (r.inputId !== null && typeof r.inputId !== "string") return null;
      if (!Array.isArray(r.items) || r.items.length === 0) return null;
      const items = r.items.map(readQueuedMessage);
      if (!items.every((item) => item !== null)) return null;
      groups.push({ inputId: r.inputId, items });
    }
    return groups;
  }

  // The items of ManagedAgent.unsavedDelivery for `droppedId` go back to the
  // head of the queue (server/unsaved-delivery.ts), and the record is
  // cleared, in ONE store write, so a crash cannot lose or double them.
  // QUEUE_MAX does not apply: the items were accepted once already.
  // `echoed`: the chat still shows them. Returns how many went back.
  function requeueUnsavedDelivery(
    agentId: string,
    managed: ManagedAgent,
    droppedId: string | null,
    echoed: boolean,
  ): number {
    const items = unsavedItemsToSendAgain(managed, droppedId);
    if (!items) return 0;
    // The process never reported a session, so its turn never ran.
    if (managed.unsavedDelivery?.sessionId === null)
      for (const g of managed.unsavedDelivery.groups) g.undoInterrupt?.();
    managed.unsavedDelivery = null;
    const back: QueuedMessage[] = [];
    for (const item of cleanedForSendAgain(items, echoed)) {
      back.push({
        ...item,
        id: generateQueuedId([...managed.messageQueue, ...back]),
        sentAt: item.sentAt ?? item.queuedAt,
        queuedAt: Date.now(),
      });
    }
    managed.messageQueue.unshift(...back);
    emitQueueUpdate(agentId, managed);
    persistQueueState(agentId, managed);
    deliveries.requeued(agentId, logRefsOf(back));
    return back.length;
  }

  // A conversation change: the record is closed on disk before agents.json
  // gets the new conversation. When this write fails and the server restarts
  // before the next write of the queue, the old conversation comes back.
  function endUnsavedConversation(agentId: string, managed: ManagedAgent) {
    if (closeUnsavedConversation(managed)) persistQueueState(agentId, managed);
  }

  // The record of the installed session, left by a turn that ended without
  // turn_completed (its process is gone, or the turn failed) or that was
  // interrupted: the groups the engine saved are dropped, the others go back to
  // the head of the queue, in one store write (server/unsaved-delivery.ts).
  // Groups the engine cannot tell about are marked and stay until the next turn
  // end. One run per agent: a second caller waits for the running one. The
  // caller calls it only after the process that took the record closed or its
  // turn ended. Returns how many items went back.
  function reconcileUnsavedDelivery(
    agentId: string,
    managed: ManagedAgent,
  ): Promise<number> {
    if (managed.unsavedReconcile) return managed.unsavedReconcile;
    const run = reconcileOnce(agentId, managed).finally(() => {
      if (managed.unsavedReconcile === run) managed.unsavedReconcile = null;
    });
    managed.unsavedReconcile = run;
    return run;
  }

  async function reconcileOnce(
    agentId: string,
    managed: ManagedAgent,
  ): Promise<number> {
    const record = managed.unsavedDelivery;
    const session = managed.sessionManager.session;
    const sessionId = managed.sessionManager.sessionId;
    if (!record || !session || !sessionId || record.sessionId !== sessionId)
      return 0;
    const asked = record.groups.filter(
      (g): g is UnsavedSend & { inputId: string } =>
        g.inputId !== null && !g.unknown,
    );
    if (asked.length === 0) return 0;
    const contextGen = managed.contextGen;
    const saved = await settleWithin(
      session,
      asked.map((g) => g.inputId),
    );
    // The answer is about the conversation and record it was asked for: a
    // swap, a conversation change, a Stop, a drop or a kill during the wait
    // makes it stale.
    if (
      agents.get(agentId) !== managed ||
      managed.unsavedDelivery !== record ||
      managed.sessionManager.session !== session ||
      managed.sessionManager.sessionId !== sessionId ||
      managed.contextGen !== contextGen
    )
      return 0;
    const live = asked.filter((g) => record.groups.includes(g));
    if (saved === null) {
      for (const g of live) g.unknown = true;
      return 0;
    }
    const settled = new Set<UnsavedSend>(live);
    record.groups = record.groups.filter((g) => !settled.has(g));
    if (record.groups.length === 0) managed.unsavedDelivery = null;
    const unsaved = live.filter((g) => !saved.has(g.inputId));
    for (const g of unsaved) g.undoInterrupt?.();
    const items = unsaved.flatMap((g) => g.items);
    const back: QueuedMessage[] = [];
    for (const item of cleanedForReconcile(items, managed.messageQueue)) {
      back.push({
        ...item,
        id: generateQueuedId([...managed.messageQueue, ...back]),
        sentAt: item.sentAt ?? item.queuedAt,
        queuedAt: Date.now(),
      });
    }
    managed.messageQueue.unshift(...back);
    if (back.length > 0) emitQueueUpdate(agentId, managed);
    persistQueueState(agentId, managed);
    deliveries.requeued(agentId, logRefsOf(back));
    if (back.length > 0) {
      console.log(
        `[resume] agent ${agentId}: the engine never saved ${back.length} message(s) its last process took; sending them again`,
      );
    }
    return back.length;
  }

  // The engine's answer, or null when it cannot tell, throws, or does not
  // answer within SETTLE_TIMEOUT_MS.
  function settleWithin(
    session: BackendSession,
    inputIds: string[],
  ): Promise<Set<string> | null> {
    if (!session.settleInputs) return Promise.resolve(null);
    const clock = settleClock();
    return new Promise((resolve) => {
      const timer = clock.setTimeout(() => {
        console.error(
          `settleInputs did not answer within ${SETTLE_TIMEOUT_MS} ms; the messages are not sent again`,
        );
        resolve(null);
      }, SETTLE_TIMEOUT_MS);
      session.settleInputs!(inputIds).then(
        (answer) => {
          clock.clearTimeout(timer);
          resolve(answer);
        },
        (err: unknown) => {
          clock.clearTimeout(timer);
          console.error("settleInputs failed:", errMessage(err));
          resolve(null);
        },
      );
    });
  }

  function generateQueuedId(existing: QueuedMessage[]): string {
    const ids = new Set(existing.map((m) => m.id));
    for (;;) {
      const bytes = new Uint8Array(4);
      crypto.getRandomValues(bytes);
      const id = Array.from(bytes)
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
      if (!ids.has(id)) return id;
    }
  }

  function isQueueIdleState(s: AgentState): boolean {
    return s === "idle" || s === "waiting_for_response";
  }

  // Steer rate limit. Prunes the receiver's window in place and
  // reports whether another interruption fits. Called only on the path that is
  // about to interrupt, so the pruning cost is bounded by the limit itself.
  function steerRateLimited(managed: ManagedAgent): boolean {
    const cutoff = Date.now() - STEER_RATE_WINDOW_MS;
    managed.recentSteers = managed.recentSteers.filter((t) => t > cutoff);
    return managed.recentSteers.length >= STEER_RATE_LIMIT;
  }

  function recordDedupe(
    managed: ManagedAgent,
    clientMessageId: string,
    ttlMs = QUEUE_DEDUPE_TTL_MS,
  ) {
    const now = Date.now();
    // Lazy prune only when the map has grown past a small threshold so the
    // common (small) case stays O(1). Drops expired entries to bound steady-
    // state memory; the queue cap of QUEUE_MAX provides the true upper bound
    // on accepted distinct ids per minute.
    if (managed.queueDedupe.size > 100) {
      for (const [k, v] of managed.queueDedupe) {
        if (v < now) managed.queueDedupe.delete(k);
      }
    }
    managed.queueDedupe.set(clientMessageId, now + ttlMs);
  }

  // Single entry point for human (via sendMessage) and agent (via HTTP) senders.
  // Decides whether to queue, send-immediately, or reject based on agent state.
  // `state === "stopped"` is rejected with 409. An inbound message to an
  // errored agent is accepted into the durable queue and resumes the current
  // session once; the error -> waiting transition flushes every queued item.
  function enqueueMessage(
    agentId: string,
    msg: {
      sender: QueuedMessage["sender"];
      text: string;
      sdkText?: string;
      // QueuedMessage.native.
      native?: boolean;
      attachments?: Attachment[];
      clientMessageId?: string;
      // How long the clientMessageId key is kept (default
      // QUEUE_DEDUPE_TTL_MS). A timer's key outlives its retries
      // (TIMER_DEDUPE_TTL_MS, server/queue-dedupe-keys.ts).
      dedupeTtlMs?: number;
      // A member send's outbox attempt id, copied onto the item
      // (QueuedMessage.clientMessageId). Not a dedupe key: member sends are
      // deduped per sender in user-send-dedupe.ts, and the item's id reaches
      // every viewer of the agent.
      memberAttemptId?: string;
      // Set by the scheduled-message scheduler at fire time (see
      // scheduled-messages.ts). Copied onto the queued item below - dropping
      // the copy would silently lose the scheduled marker in the flush prefix.
      scheduledFor?: number;
      scheduledSenderGone?: boolean;
      // Set by the self-handoff dep when injecting a brief into
      // the sender's own freshly-reset session. Copied below so the flush prefix
      // marks it as a handoff from the previous session (no reply-to-self).
      handoff?: boolean;
      // A direct send the backend did not take (requeueDirectSend). Not
      // marked as queued during a busy turn: it was sent before that turn.
      // `echoed`: the chat already shows it. `queuedBefore`: what was in the
      // queue when it was sent.
      resend?: {
        echoed: boolean;
        queuedBefore: UntakenSend["queuedBefore"];
      };
      // QueuedMessage.ask.
      ask?: AskRef;
      // QueuedMessage.limitResume.
      limitResume?: boolean;
      // QueuedMessage.limitResumeMemberIds.
      limitResumeMemberIds?: string[];
      // QueuedMessage.restartWake.
      restartWake?: QueuedMessage["restartWake"];
      // QueuedMessage.fallbackContinue.
      fallbackContinue?: boolean;
      // QueuedMessage.notice.
      notice?: boolean;
      // QueuedMessage.logRef.
      logRef?: string;
      // QueuedMessage.sentAt.
      sentAt?: number;
    },
    // Agent-initiated steering. Set by the inter-agent send
    // route when the sender passed "steer":true. Deliberately an option on THIS
    // call rather than a second request: the decision uses the same `state` read
    // that picks flush-vs-queue below, in the same synchronous block as the
    // queue push, so the receiver cannot go idle (and swallow the message into
    // an ordinary flush) between the enqueue and the interrupt.
    // callWords: a member's spoken words for their own running call turn. They
    // take the next tool boundary, or wait for the turn's end; they never
    // interrupt.
    opts?: { steer?: boolean; callWords?: boolean },
  ): EnqueueResult {
    const managed = agents.get(agentId);
    if (!managed) return { ok: false, error: "agent not found", status: 404 };
    // Inbound traffic counts as activity so a dormant agent that just woke (or a
    // busy one mid-conversation) isn't demoted out from under the next message.
    managed.lastActiveAt = Date.now();

    // Idempotency check first, before any refusal: a retry of an accepted
    // send answers as the send did. Recorded only after a successful accept
    // below, so a 429-rejected retry doesn't poison the dedup map.
    if (msg.clientMessageId && managed.queueDedupe.has(msg.clientMessageId)) {
      return { ok: true, queued: false, deduped: true };
    }
    const state = managed.info.state;
    // After the queue watchdog gave up, only a member's message starts the
    // agent again. Messages of agents and apps would each start a round of
    // recoveries, and a message that the closed session gives back is not new.
    const onlyQueues =
      state === "error" &&
      managed.stall.kind === "gave_up" &&
      (msg.sender.kind !== "user" || !!msg.resend);
    const recovers = state === "error" && !onlyQueues;
    if (state === "stopped") {
      return { ok: false, error: `agent_${state}`, status: 409 };
    }

    if (managed.messageQueue.length >= QUEUE_MAX) {
      return { ok: false, error: "queue_full", status: 429 };
    }

    const capRefusal = enqueueCapRefusal(managed, msg.sender);
    if (capRefusal) return capRefusal;

    if (
      msg.sender.kind === "agent" &&
      agentSendDoesNotFit(msg.sender.agentId, agentId)
    ) {
      return { ok: false, error: AGENT_DOES_NOT_FIT, status: 403 };
    }

    // An errored agent resumes its session; one the engine never saved is
    // dropped (its accepted messages go back to the queue first), and a fresh
    // session starts. After every refusal, so a refused send changes
    // nothing; before the push, because a drop clears the chat, a direct
    // send's own entry included.
    const genBeforeResume = managed.contextGen;
    const autoResumeSessionId = recovers
      ? resumeIdOrDrop(agentId, managed)
      : null;
    const echoed =
      msg.resend?.echoed === true && managed.contextGen === genBeforeResume;
    // A continue of a conversation that is gone (a resume after a usage limit
    // or a restart, a continue on the office sign-in) does not go to the
    // fresh session, as the requeue leaves such items out. The fresh session
    // starts only for what else waits.
    if (recovers && autoResumeSessionId === null && continuesTurn(msg)) {
      console.log(
        `[resume] agent ${agentId}: its conversation is gone; the continue is not sent to a fresh session`,
      );
      if (managed.messageQueue.length > 0) {
        // A new message starts a new failure streak.
        managed.failedTurnRecovery = { kind: "none" };
        claimAutoResume(agentId, managed, null);
      }
      return { ok: true, queued: false };
    }

    const id = generateQueuedId(managed.messageQueue);
    // The continue on the office sign-in is queued by the stopped turn's
    // own end, so no reply came before it.
    const queuedDuringBusyTurn =
      state !== "error" &&
      !isQueueIdleState(state) &&
      !msg.resend &&
      !msg.fallbackContinue &&
      !msg.notice;
    // A steer at a busy receiver whose backend delivers at tool boundaries
    // waits for the running tool batch instead of aborting the turn
    // (internal-docs/steer-delivery-design.md). Decided here, against the same
    // state read as the rest of this call, and marked on the item itself so a
    // cancelled item takes its steer with it.
    const boundarySteer =
      (opts?.steer === true || opts?.callWords === true) &&
      queuedDuringBusyTurn &&
      !inMultiStepFlow(managed) &&
      !managed.autoHandoffPhase &&
      !queueHeld(managed) &&
      getBackend(managed.info.agentType).toolBoundaryDelivery === true;
    const item: QueuedMessage = {
      id,
      sender: msg.sender,
      text: msg.text,
      ...(msg.sdkText ? { sdkText: msg.sdkText } : {}),
      ...(msg.native ? { native: true } : {}),
      ...(queuedDuringBusyTurn
        ? { queuedDuringBusyTurn: opts?.callWords ? "own_call" : true }
        : {}),
      ...(msg.scheduledFor !== undefined
        ? { scheduledFor: msg.scheduledFor }
        : {}),
      ...(msg.scheduledSenderGone ? { scheduledSenderGone: true } : {}),
      ...(msg.handoff ? { handoff: true } : {}),
      ...(msg.limitResume ? { limitResume: true } : {}),
      ...(msg.restartWake ? { restartWake: msg.restartWake } : {}),
      ...(msg.fallbackContinue ? { fallbackContinue: true } : {}),
      ...(msg.notice ? { notice: true } : {}),
      ...(msg.logRef ? { logRef: msg.logRef } : {}),
      ...(msg.limitResumeMemberIds?.length
        ? { limitResumeMemberIds: msg.limitResumeMemberIds }
        : {}),
      ...(msg.ask ? { ask: msg.ask } : {}),
      ...(msg.memberAttemptId ? { clientMessageId: msg.memberAttemptId } : {}),
      ...(echoed ? { echoed: true } : {}),
      ...(boundarySteer ? { steer: true } : {}),
      ...(msg.sentAt !== undefined ? { sentAt: msg.sentAt } : {}),
      attachments: msg.attachments,
      queuedAt: Date.now(),
    };
    // A resend goes ahead of what came after it, but not of a handoff brief,
    // which opens the fresh session.
    const before = msg.resend?.queuedBefore;
    const firstNewer = before
      ? managed.messageQueue.findIndex((m) => !before.has(m) && !m.handoff)
      : -1;
    if (firstNewer >= 0) managed.messageQueue.splice(firstNewer, 0, item);
    else managed.messageQueue.push(item);
    // Transactional acceptance: item + dedupe key land in
    // memory, then ONE combined durable write. On failure both are rolled back
    // and the request fails - acking a message the disk never saw would be
    // silent loss on restart, hiding the retry signal from the sender.
    // (recordDedupe's lazy pruning of OTHER expired keys needn't roll back;
    // only the submitted key must.) Emit/flush happen only after the persist.
    if (msg.clientMessageId)
      recordDedupe(managed, msg.clientMessageId, msg.dedupeTtlMs);
    try {
      persistQueueStateThrow(agentId, managed);
    } catch (err) {
      managed.messageQueue.splice(managed.messageQueue.indexOf(item), 1);
      if (msg.clientMessageId) managed.queueDedupe.delete(msg.clientMessageId);
      console.error(
        `Failed to persist queued message for ${agentId}; rejecting the send:`,
        errMessage(err),
      );
      return { ok: false, error: "persist_failed", status: 500 };
    }
    emitQueueUpdate(agentId, managed);
    // A new message retries a queue kept after a backend failure.
    releaseBackendHold(agentId, managed);

    if (boundarySteer && opts?.callWords) pushBoundarySteer(agentId);

    const steerRequested = opts?.steer === true;

    if (onlyQueues)
      return {
        ok: true,
        queued: true,
        messageId: id,
        ...(steerRequested ? { steered: false } : {}),
      };

    // Claim the recovery synchronously with acceptance. The state remains
    // `error` until replaceSession completes, so a second send in the same
    // tick only joins the queue.
    if (recovers) {
      // A new message starts a new failure streak.
      managed.failedTurnRecovery = { kind: "none" };
      claimAutoResume(agentId, managed, autoResumeSessionId);
      return {
        ok: true,
        queued: true,
        messageId: id,
        ...(steerRequested ? { steered: false } : {}),
      };
    }

    // Idle/waiting_for_response with no multi-step in flight: kick off a flush
    // immediately.
    if (isQueueIdleState(state) && !inMultiStepFlow(managed)) {
      requestFlush(agentId, "idle");
      // A steer at a receiver that wasn't running a turn interrupts nothing -
      // reported as steered:false rather than declined, since no guard rail
      // refused it and the message is being delivered now either way. While
      // the engine is about to start a turn of its own, the message waits for
      // it (awaitEngineTurn in agent-manager.ts).
      return {
        ok: true,
        queued: engineTurnAwaited(managed, Date.now()),
        messageId: id,
        ...(steerRequested ? { steered: false } : {}),
      };
    }
    if (steerRequested) {
      // Guard rails, in refusal order. Both leave the message queued (the
      // sender is told which one fired) rather than failing the send.
      // Multi-step first: aborting an agent that is answering a pick would end
      // its turn and still not deliver, since flushQueue declines to run there.
      if (inMultiStepFlow(managed)) {
        return {
          ok: true,
          queued: true,
          messageId: id,
          steered: false,
          steerDeclined: "multi_step_flow",
        };
      }
      // A conversation change is under way: it ends the running turn itself,
      // and the message goes to the next session when the hold is released.
      if (queueHeld(managed)) {
        return { ok: true, queued: true, messageId: id, steered: false };
      }
      // A handoff is under way: the message goes to the fresh session, and
      // interrupting the brief turn would only cancel it.
      if (managed.autoHandoffPhase) {
        return {
          ok: true,
          queued: true,
          messageId: id,
          steered: false,
          steerDeclined:
            managed.autoHandoffPhase.kind === "manual"
              ? "handoff"
              : "auto_handoff",
        };
      }
      // Nothing is interrupted, so the rate limit (which protects the
      // receiver's ability to finish a turn) neither applies nor counts it.
      // The next main-thread tool batch delivers it, or the turn-end flush.
      if (boundarySteer) {
        pushBoundarySteer(agentId);
        return { ok: true, queued: false, messageId: id, steered: true };
      }
      // A stop stays in the sender's manager's rooms (agents.abort): from
      // outside them, the steer waits for the turn end, before the notice
      // could reach the receiver.
      if (outsideSenderRooms(msg.sender, agentId)) {
        return {
          ok: true,
          queued: true,
          messageId: id,
          steered: false,
          steerDeclined: "outside_rooms",
        };
      }
      if (steerRateLimited(managed)) {
        return {
          ok: true,
          queued: true,
          messageId: id,
          steered: false,
          steerDeclined: "rate_limited",
        };
      }
      managed.recentSteers.push(Date.now());
      // Same call the composer's Ctrl/Cmd+Enter makes (sendMessage's sendNow
      // branch): abort the in-flight turn, then flush. Fire-and-forget, like
      // both existing call sites - sendNow owns its own state handling, and the
      // ack must not wait on a session replacement. The queue is non-empty (we
      // just pushed), so sendNow's empty-queue no-op cannot fire.
      void sendNow(agentId, "agent_steer");
      // queued:false: the receiver's current turn is being cut short precisely
      // so this message does NOT wait for it, which is what queued reports.
      return { ok: true, queued: false, messageId: id, steered: true };
    }
    return { ok: true, queued: true, messageId: id };
  }

  // A direct send whose session ended or changed before the backend took it
  // goes back in the queue, and the post-swap flush (or enqueue's own idle
  // flush) delivers it to the next session. Returns whether `err` was that
  // case. When the chat was emptied meanwhile, the delivery writes its entry.
  function requeueSwappedSend(
    agentId: string,
    err: unknown,
    direct: DirectSend,
    send: UntakenSend,
  ): boolean {
    if (!(err instanceof SwappedBeforeSendError)) return false;
    if (!agents.has(agentId)) return true;
    requeueDirectSend(agentId, direct, send, { echoed: err.chatKept });
    return true;
  }

  // A direct send the backend did not take goes back in the queue, ahead of
  // what came after it. `echoed`: the chat still shows it.
  function requeueDirectSend(
    agentId: string,
    direct: DirectSend,
    send: Pick<UntakenSend, "queuedBefore">,
    { echoed }: { echoed: boolean },
  ): void {
    const result = enqueueMessage(agentId, {
      ...direct,
      resend: { echoed, queuedBefore: send.queuedBefore },
    });
    if (!result.ok) {
      addLogEntry(
        agentId,
        "system",
        msg("systemEntries.queueFailed", { error: result.error }),
      );
    }
  }

  // The delivery attempt of a direct send (delivery-attempt.ts). Its caller
  // sets its send and ends it. When the queue watchdog lets go of it, the
  // message goes back in the queue, once. `echoed`: the chat shows it now.
  function openDirectAttempt(
    agentId: string,
    managed: ManagedAgent,
    direct: DirectSend,
    echoed: () => boolean,
  ): DeliveryAttempt {
    const { contextGen } = managed;
    const queuedBefore = new Set(managed.messageQueue);
    const attempt: DeliveryAttempt = openAttempt(managed, "direct", () =>
      requeueDirectSend(agentId, direct, attempt.send ?? { queuedBefore }, {
        echoed: echoed() && managed.contextGen === contextGen,
      }),
    );
    return attempt;
  }

  // The caller of runAgentTurn is done with its send, and has put back the
  // message the engine did not take.
  function closeSend(
    agentId: string,
    managed: ManagedAgent,
    send: UntakenSend,
  ): void {
    if (settleSend(managed, send, false) && agents.get(agentId) === managed)
      persistQueueState(agentId, managed);
  }

  // Restore's hygiene: drop the records of agents that no longer exist (e.g.
  // killed while the store write failed, or removed from agents.json by hand).
  // Copy-on-success like every store write.
  function pruneQueueRecords(keep: (agentId: string) => boolean): void {
    if (queuePersistingStopped) return;
    const stale = Object.keys(queueStore()).filter((k) => !keep(k));
    if (stale.length === 0) return;
    const next = { ...queueStore() };
    for (const key of stale) delete next[key];
    try {
      saveMessageQueues(next);
      queueStoreCache = next;
    } catch (err) {
      console.error(
        "Failed to prune stale message-queue records:",
        errMessage(err),
      );
    }
  }

  return {
    queuedItemText,
    senderMeta,
    logDeliveredItems,
    drainQueueItems,
    dropQueuedContinues,
    liveClaimed,
    unclaimedQueue,
    takeToolBoundaryMessage,
    pushBoundarySteer,
    onSteerDelivered,
    drainBoundaryClaim,
    emitQueueUpdate,
    pruneQueueRecords,
    stopQueuePersisting,
    persistQueueStateThrow,
    persistQueueState,
    removeQueueRecord,
    readPersistedQueueRecord,
    queueKeyDelivered,
    requeueUnsavedDelivery,
    endUnsavedConversation,
    requeueSwappedSend,
    requeueDirectSend,
    openDirectAttempt,
    closeSend,
    reconcileUnsavedDelivery,
    generateQueuedId,
    isQueueIdleState,
    steerRateLimited,
    enqueueMessage,
  };
}
