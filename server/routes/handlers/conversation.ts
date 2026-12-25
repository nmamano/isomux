// Agents - conversation resource handlers. The
// send/edit/cancel/sendNow/newConversation/resume/listSessions surface moves off
// the WS command bus to REST. EXPAND+CUT in one slice (like slices 6/7): the rows
// were table-declared but never handler-registered, so this slice BUILDS the
// handlers AND deletes the WS cases (+ the legacy POST /agents/:id/message).
//
// STREAMING, not response-returning: send/edit/sendNow/newConversation/resume are
// FIRE-AND-FORGET on the turn - the handler returns only an ack; the log_entry /
// approval_request / clear_logs events STREAM over the WS as the turn runs (the
// double-signal: HTTP acks, WS streams). An awaited HTTP response would block on
// the whole turn, so a send awaits only its acceptance decision.
//
// sendMessage is UNIFIED + OVERLOADED across the two identity branches the
// messageSend guard authorizes:
//   - USER (cookie, agent:converse)      -> sendAsUser  (agentManager.sendMessage;
//     the user-chat path. The approval-reply OVERLOAD lives INSIDE sendMessage -
//     while a pendingPermission is set for :id, the next message is the allow/deny
//     reply, so calling the same core preserves it for free).
//   - AGENT (bearer, agent:send-as-self) -> sendAsAgent (enqueueMessage with a
//     server-derived structured sender; the inter-agent path the retired legacy
//     POST /agents/:id/message used). Both branches answer a refused send with
//     an explicit HTTP failure. On the USER path that covers only acceptance
//     (task 51de8814); errors later in the turn still surface as streamed log
//     entries.
//
// LEAF over the injected ConversationDeps (the EMIT/CALL-IN-DEP closures own every
// agent-manager touch; these handlers parse, branch on scope, and map outcomes).

import { ATTACHMENT_NOT_ALLOWED } from "../../../shared/agent-access.ts";
import {
  MAX_CALL_HEARD_CHARS,
  MAX_CALL_SAID_CHARS,
} from "../../../shared/voice.ts";
import {
  decisionRefusal,
  fail,
  type HandlerErrorStatus,
  type HandlerResult,
  limitsRefusalMessage,
  noContent,
  ok,
  type RouteHandler,
} from "../executor.ts";
import type { ApiTokenLimits } from "../../../shared/api-token-limits.ts";
import type { Identity } from "../../identity/index.ts";
import type {
  Attachment,
  ScheduledMessageEntry,
  SessionInfo,
  AgentBackendType,
  AskRef,
  QueuedMessage,
  QueuedMessageView,
} from "../../../shared/types.ts";
import type {
  AppView,
  SendMessageReq,
  EditMessageReq,
  ResumeReq,
  NewConversationReq,
  HandoffReq,
  RunCommandReq,
} from "../../../shared/contract-shapes.ts";
import type {
  SendNowResult,
  SteerDeclineReason,
  UserSendAcceptance,
} from "../../internal-types.ts";
// Pure format parser (no state) - safe for a leaf handler module to import.
import { parseDeliverAt } from "../../scheduled-messages.ts";
import { isSafeId } from "../../safe-id.ts";
import { USER_CLIENT_MESSAGE_ID_MAX } from "../../user-send-dedupe.ts";
import type { ScheduleResult, CancelResult } from "../../scheduled-messages.ts";
import {
  formatApiTokenDevice,
  memberReplyDevice,
} from "../../../shared/identity.ts";
import { formatAppViewLabel } from "../../app-view-label.ts";
import { appContextAllowed } from "../../policy/calls.ts";

// The AGENT (inter-agent) send outcome. The failure carries the status + stable
// code directly (self-send/unknown-sender from the dep's checks; otherwise
// enqueueMessage's own status + error code passed through verbatim), so the
// handler stays a thin mapper and the legacy POST /agents/:id/message contract
// (400 self/unknown, 404 unknown-receiver, 409 agent_stopped, 429 queue_full)
// is preserved bit-for-bit. An errored receiver no longer answers 409
// agent_error: the send resumes it, or starts a fresh session. 500
// persist_failed is new with durable queues: the durable write failed, the
// message was rolled back, and the sender should retry.
// `queued` is the enqueue outcome for THIS send: true = parked
// behind the receiver's in-flight turn, false = handed straight to a turn.
// Undefined when this call never learned the answer (a deduped retry acks the
// original send), and the ack then omits the field rather than guessing false.
// `steered` / `steerDeclined` answer the second question a
// steering sender has - was a turn actually interrupted, and if not, which guard
// rail refused. Both undefined unless this call asked to steer.
export type SendAsAgentResult =
  | {
      ok: true;
      messageId?: string;
      queued?: boolean;
      steered?: boolean;
      steerDeclined?: SteerDeclineReason;
      // A usage limit stopped the receiver, which continues after this reset
      // (ISO).
      limitResetsAt?: string;
    }
  | {
      ok: false;
      status: 400 | 403 | 404 | 409 | 429 | 500;
      code: string;
      message: string;
      // Machine-readable extras for the error body (usage_cap: retryAtMs).
      detail?: Record<string, unknown>;
    };

// The self-handoff outcome. Mirrors SendAsAgentResult's failure
// shape: the reset always runs, but the brief's transactional enqueue can fail
// (persist_failed 500 / agent_stopped 409 / queue_full 429 / agent-gone 404), so
// the handler maps a failure to a real HTTP error instead of a false {ok:true}.
export type HandoffResult =
  | { ok: true }
  | {
      ok: false;
      status: 400 | 404 | 409 | 429 | 500;
      code: string;
      message: string;
      detail?: Record<string, unknown>;
    };

// Who calls POST /api/agents/:id/command, from the token. The dependency
// turns an agent id into the queue's agent sender (name and room from the
// server, never the body).
export type CommandCaller =
  | { kind: "user"; username?: string; device?: string }
  | { kind: "agent"; agentId: string };

// The runCommand outcome (command-handlers RunCommandResult).
export type RunCommandOutcome =
  | { ok: true; ran: true }
  | { ok: true; queued: true; messageId: string }
  | {
      ok: false;
      status: 404 | 409 | 422 | 429 | 500;
      code: string;
      message: string;
      detail?: Record<string, unknown>;
    };

// What a token send carries, decided inside the token store lock
// (sendAsApi): the device with its data mark, and whether the text may answer
// a pending prompt, and the token's limits.
export type ApiSendDecision = {
  device: string;
  refusePromptAnswer: boolean;
  limits?: ApiTokenLimits;
};

export interface ConversationDeps {
  resolveAppContext(
    identity: Identity,
    agentId: string,
    context: { name: string; registration: number },
  ): { name: string } | { error: "app_unavailable" | "app_target_changed" };
  // Token-derived attribution (username from identity, NEVER the body) for the
  // USER chat + edit paths - the WS cases used session.username, not a body field.
  attributionFor(identity: Identity): {
    createdBy: string;
    username: string | undefined;
  };
  // USER chat send. Resolves at the acceptance decision, never at turn
  // completion: sendMessage owns the echo / queue / recovery / slash /
  // approval-reply overload and streams the turn over WS. A repeated
  // clientMessageId from the same member resolves without sending again.
  sendAsUser(
    agentId: string,
    text: string,
    username: string | undefined,
    device: string | undefined,
    attachments: Attachment[] | undefined,
    sendNow: boolean,
    clientMessageId: string | undefined,
    // The sender's limits: a command needs the area of its HTTP twin.
    limits: ApiTokenLimits | undefined,
    // The text must not answer a pending prompt (promptAnswerRefusal).
    refusePromptAnswer: boolean,
    // The member's own session: the zone its device reported (task 2f7ee072).
    deviceTimeZone?: string,
    // Spoken on a call with the agent (task d49f6630).
    call?: boolean,
    // With `call`: what they heard of an answer that they spoke over.
    callHeard?: string,
    // With `call`: the quick word of the voice after them.
    callSaid?: string,
  ): Promise<UserSendAcceptance>;
  // Stores the zone a member's own session reported (users.ts
  // noteUserTimeZone) and sends their record to their sessions on a change.
  noteUserTimeZone?(userId: string, timeZone: string): void;
  // Whether the sender's text must not answer the agent's pending prompt:
  // it came through MCP, it is marked as data, or a member with their own
  // OS user writes to an agent that is not theirs
  // (server/identity/member-reach.ts promptAnswerRefusal).
  promptAnswerRefusal(
    identity: Identity,
    agentId: string,
    how: { viaMcp: boolean; textIsData: boolean },
  ): boolean;
  // A member's own session had a message accepted for the agent: the agent
  // moves to the front of that member's Recent list (task 5dac6b9b).
  noteRecentAgent?(userId: string, agentId: string): void;
  // Whether text `identity` sends the agent reaches it with no data mark
  // (server/identity/agent-fit.ts textIsPlain): false for a replies-only
  // token, and for a message that passes only as a reply.
  textIsPlain?(identity: Identity, agentId: string): boolean;
  // API-token human send. Resolves at the queue-or-direct acceptance decision,
  // never at turn completion. `decide` runs inside the token store lock,
  // right before the send: it checks the send again and gives the device
  // (with its data mark) and the prompt rule, or null to send nothing (a
  // refusal; the handler keeps its answer).
  sendAsApi(
    agentId: string,
    text: string,
    username: string | undefined,
    tokenId: string,
    opts: { attachments?: Attachment[] },
    decide: () => ApiSendDecision | null,
  ): Promise<
    | Exclude<UserSendAcceptance, { ok: true }>
    | { ok: true; messageId: string; sentAt: number; sequence: number }
  >;
  // AGENT inter-agent send. Builds the structured sender server-side (blocks
  // prefix-injection / identity spoof) and enqueues; returns the discriminated
  // outcome above.
  sendAsAgent(
    receiverId: string,
    senderAgentId: string,
    text: string,
    clientMessageId: string | undefined,
    // Interrupt the receiver's in-flight turn so this message lands now.
    // Enqueue + interrupt happen inside one manager call.
    steer: boolean,
  ): SendAsAgentResult | Promise<SendAsAgentResult>;
  // CRON-RUN send. The dependency resolves the live job and constructs its
  // sender attribution; the request body cannot name or impersonate a sender.
  sendAsCron(
    receiverId: string,
    cronjobId: string,
    text: string,
    clientMessageId: string | undefined,
  ): SendAsAgentResult | Promise<SendAsAgentResult>;
  // AGENT send with deliverAt: store a durable scheduled entry instead of
  // enqueueing now (fired later by scheduled-messages.ts). Self-send IS
  // allowed here - a future self-message is the reminder/wake-up use case the
  // immediate path's self_send rejection exists to prevent looping on.
  scheduleMessage(
    receiverId: string,
    senderAgentId: string,
    text: string,
    deliverAt: number,
    clientMessageId: string | undefined,
  ): ScheduleResult;
  // The sender's pending scheduled-message outbox (soonest first).
  listScheduledMessages(senderAgentId: string): ScheduledMessageEntry[];
  cancelScheduledMessage(
    senderAgentId: string,
    scheduledId: string,
  ): CancelResult;
  // Edit a prior message. Void / streaming, same shape as sendAsUser.
  editMessage(
    agentId: string,
    logEntryId: string,
    newText: string,
    username: string | undefined,
    device: string | undefined,
    limits: ApiTokenLimits | undefined,
  ): void;
  // The removed item, null = nothing cancelled (see
  // agentManager.cancelQueued). With senderAgentId only an item that agent
  // sent is cancelled.
  cancelQueued(
    agentId: string,
    messageId: string,
    senderAgentId?: string,
  ): QueuedMessage | null;
  // A member's queued answer to an ask was taken back (task de3b773c): the
  // ask goes back to where it was before that answer.
  askAnswerTakenBack(ref: AskRef, identity: Identity): void;
  // queueCancelAny for this caller and receiver: may it cancel any item, or
  // only take back its own?
  mayCancelAnyQueued(identity: Identity, agentId: string): boolean;
  readQueue(agentId: string): QueuedMessageView[] | null;
  // Returns the outcome rather than void: "flush started" and "cannot flush"
  // are different answers and the caller has to be able to tell them apart.
  // Synchronous - it decides, then kicks the delivery off.
  sendNow(
    agentId: string,
    cause: "agent_steer" | "member_send_now",
  ): SendNowResult;
  // "engine_below_standard": the switch would put an agent below Standard on
  // an engine that cannot confine its stop yet; nothing happens.
  newConversation(
    agentId: string,
    agentType?: AgentBackendType,
  ): "engine_below_standard" | void;
  // Why the receiver's access stop cannot take `attachments`, else null.
  attachmentRefusal?(agentId: string, attachments: Attachment[]): string | null;
  // Self-handoff: reset the agent's session then deliver `text`
  // into the fresh session as a self-handoff brief. The manager guards to one
  // in-flight handoff per agent (a concurrent second is rejected). AWAITED (not
  // fire-and-forget) so the brief's transactional enqueue failure surfaces as a
  // real HTTP error rather than a false success.
  handoff(agentId: string, text: string): Promise<HandoffResult>;
  // Run "/<name> args" on the agent for `caller`: a skill or an engine
  // command, never an Isomux command.
  runCommand(
    agentId: string,
    text: string,
    caller: CommandCaller,
  ): Promise<RunCommandOutcome>;
  resume(agentId: string, sessionId: string): void;
  // Whether the session is one of this agent's.
  hasSession(agentId: string, sessionId: string): boolean;
  listSessions(agentId: string): {
    sessions: SessionInfo[];
    currentSessionId: string | null;
  };
  respondInteraction(
    agentId: string,
    interactionId: string,
    value: string,
    username: string | undefined,
    device: string | undefined,
    limits: ApiTokenLimits | undefined,
  ):
    | {
        ok: true;
        interactionId: string;
        status: "settled" | "canceled";
      }
    | {
        ok: false;
        status: 403 | 404 | 409 | 422;
        code: string;
        message: string;
        detail?: Record<string, unknown>;
      };
}

// One attachment spec, element-validated. The container check below is not
// enough on its own: the fields flow straight into resolveAttachmentNotices ->
// getFilePath(agentId, filename) (path.join throws on a non-string) and into the
// notice line's formatSize(size), so a hand-crafted element would throw or
// render garbage mid-turn, long after the request was acked. `size` must be a
// nonnegative safe integer - a byte count that is negative, fractional, or past
// 2^53 is not a real upload.
function malformedAttachmentSpec(a: unknown): boolean {
  if (typeof a !== "object" || a === null || Array.isArray(a)) return true;
  const spec = a as Record<string, unknown>;
  if (typeof spec.filename !== "string" || spec.filename.length === 0)
    return true;
  if (typeof spec.originalName !== "string") return true;
  if (typeof spec.mediaType !== "string") return true;
  if (!Number.isSafeInteger(spec.size) || (spec.size as number) < 0)
    return true;
  return false;
}

// Reject a present-but-wrong-typed optional field at the boundary. A direct REST
// caller can POST {text:"x", attachments:{}} - truthy but non-iterable - which the
// USER path would queue and flushQueue would later spread
// (allAttachments.push(...m.attachments)), throwing mid-turn; a non-string device
// / clientMessageId would corrupt log metadata / the dedupe key. Mirrors slice
// 7b's malformedAgentFields on the container TYPE, and additionally validates
// each attachment ELEMENT (the WS command never element-validated; the REST
// surface is the one a hand-crafted body reaches).

// appContext.view: a path string and an optional title string, nothing else
// checked here; the label bounds and quotes them.
function isAppView(view: unknown): view is AppView {
  if (!view || typeof view !== "object") return false;
  const { path, title } = view as Record<string, unknown>;
  return (
    typeof path === "string" &&
    (title === undefined || typeof title === "string")
  );
}

function malformedSendFields(b: Record<string, unknown>): boolean {
  if (b.device !== undefined && typeof b.device !== "string") return true;
  if (b.timeZone !== undefined && typeof b.timeZone !== "string") return true;
  if (b.clientMessageId !== undefined && typeof b.clientMessageId !== "string")
    return true;
  if (b.attachments !== undefined) {
    if (!Array.isArray(b.attachments)) return true;
    if (b.attachments.some(malformedAttachmentSpec)) return true;
  }
  // deliverAt must be a STRING (RFC3339): a bare epoch number is rejected here
  // rather than parsed, so a seconds-vs-ms confusion can never silently
  // schedule for 1970 (which would fire immediately and mask the bug).
  if (b.deliverAt !== undefined && typeof b.deliverAt !== "string") return true;
  if (b.sendNow !== undefined && typeof b.sendNow !== "boolean") return true;
  if (b.steer !== undefined && typeof b.steer !== "boolean") return true;
  if (b.call !== undefined && typeof b.call !== "boolean") return true;
  if (
    b.callHeard !== undefined &&
    (typeof b.callHeard !== "string" ||
      b.callHeard.length > MAX_CALL_HEARD_CHARS)
  )
    return true;
  if (
    b.callSaid !== undefined &&
    (typeof b.callSaid !== "string" || b.callSaid.length > MAX_CALL_SAID_CHARS)
  )
    return true;
  return false;
}

// A manager refusal as an HTTP error. A 403 for the sender's limits carries
// the route refusal's message and its {area, level}.
function refusal(
  identity: Identity,
  r: {
    status: HandlerErrorStatus;
    code: string;
    message: string;
    detail?: Record<string, unknown>;
  },
) {
  return r.code === "forbidden" && r.detail?.area !== undefined
    ? fail(r.status, r.code, limitsRefusalMessage(identity), r.detail)
    : fail(r.status, r.code, r.message);
}

export function conversationHandlers(
  deps: ConversationDeps,
): Record<string, RouteHandler> {
  return {
    "agents.respondInteraction": async (ctx) => {
      const value = (ctx.body as { value?: unknown } | undefined)?.value;
      if (typeof value !== "string" || value.length === 0) {
        return fail(422, "invalid_interaction_value", "value is required");
      }
      const interactionId = ctx.params.interactionId;
      if (!interactionId) {
        return fail(404, "interaction_not_found", "No such interaction.");
      }
      const attribution = deps.attributionFor(ctx.identity);
      const result = deps.respondInteraction(
        ctx.params.id,
        interactionId,
        value,
        attribution.username,
        undefined,
        ctx.identity.apiTokenLimits,
      );
      return result.ok
        ? ok({ interactionId: result.interactionId, status: result.status })
        : refusal(ctx.identity, result);
    },
    "agents.sendMessage": async (ctx) => {
      const b = (ctx.body ?? {}) as Partial<SendMessageReq>;
      // 400 (not 422) on the text checks + the AGENT-branch reasons below mirrors
      // the legacy POST /agents/:id/message status codes that queue.test.ts pins
      // as "today's status codes" - this route REPLACES that endpoint, so it must
      // not silently drift the agent-facing contract.
      if (typeof b.text !== "string") {
        return fail(400, "invalid_text", "text is required");
      }
      if (malformedSendFields(b)) {
        return fail(
          422,
          "invalid_request",
          "device, timeZone, clientMessageId, and deliverAt must be strings; attachments must be an array of {filename, originalName, mediaType} strings plus a nonnegative integer size; sendNow, steer and call must be booleans; callHeard and callSaid must be short strings",
        );
      }
      // An attachment the receiver's access stop cannot take, from any
      // sender.
      if (b.attachments && b.attachments.length > 0) {
        const refusal = deps.attachmentRefusal?.(ctx.params.id, b.attachments);
        if (refusal) return fail(422, ATTACHMENT_NOT_ALLOWED, refusal);
      }
      let appLabel: string | undefined;
      if (b.appContext !== undefined) {
        const refused = decisionRefusal(
          appContextAllowed(ctx.identity),
          "forbidden",
        );
        if (refused) return refused;
        const context = b.appContext;
        if (
          !context ||
          typeof context !== "object" ||
          typeof context.name !== "string" ||
          !Number.isSafeInteger(context.registration) ||
          context.registration < 0 ||
          (context.view !== undefined && !isAppView(context.view))
        )
          return fail(422, "invalid_app_context");
        const resolved = deps.resolveAppContext(
          ctx.identity,
          ctx.params.id,
          context,
        );
        if ("error" in resolved)
          return fail(
            resolved.error === "app_unavailable" ? 404 : 409,
            resolved.error,
          );
        appLabel = formatAppViewLabel(resolved.name, context.view);
      }
      const withAppDevice = (device?: string): string | undefined =>
        appLabel ? `${device ? device + "; " : ""}${appLabel}` : device;
      // sendNow is USER-branch only (the composer's Ctrl/Cmd+Enter). Rejected
      // loudly for agent senders - mirrors the deliverAt style below (never
      // silently ignore a delivery-affecting flag); agents pass steer instead
      // (POST /api/agents/:id/send-now is privileged-only, so it was never the
      // answer for an ordinary agent).
      if (b.sendNow !== undefined && ctx.identity.scope !== "user") {
        return fail(
          400,
          "send_now_not_supported",
          ctx.identity.scope === "agent"
            ? "sendNow is only supported for user senders; agents pass steer:true instead."
            : "sendNow is only supported for user senders.",
        );
      }
      // Only a member's own session speaks on a call.
      if (
        (b.call !== undefined &&
          (ctx.identity.scope !== "user" || !ctx.identity.userId)) ||
        ((b.callHeard !== undefined || b.callSaid !== undefined) &&
          b.call !== true)
      ) {
        return fail(
          400,
          "call_not_supported",
          "call is only supported for a member's own session.",
        );
      }
      // steer is the mirror image: AGENT-branch only. A user with the same
      // intent has sendNow, which is not rate-limited and not refused mid
      // multi-step flow - a person deciding to interrupt their own agent is not
      // the thing the steer guard rails protect against.
      if (b.steer !== undefined && ctx.identity.scope !== "agent") {
        return fail(
          400,
          "steer_not_supported",
          "steer is only supported for agent (bearer-token) senders; user senders pass sendNow.",
        );
      }
      // Scheduling is AGENT-branch only. A USER-scope deliverAt is REJECTED,
      // never silently sent immediately (review-pinned): a member who typed a
      // future time must not have the message land now without noticing.
      if (b.deliverAt !== undefined && ctx.identity.scope !== "agent") {
        return fail(
          400,
          "deliver_at_not_supported",
          "deliverAt is only supported for agent (bearer-token) senders.",
        );
      }
      if (ctx.identity.scope === "cron-run" && b.attachments !== undefined) {
        return fail(
          400,
          "attachments_not_supported",
          "attachments are not supported for schedule senders.",
        );
      }
      if (
        ctx.identity.scope === "api" &&
        (b.device !== undefined || b.senderAgentId !== undefined)
      ) {
        return fail(
          400,
          "api_attribution_not_supported",
          "device and senderAgentId are not supported for API token senders.",
        );
      }
      if (ctx.identity.scope === "api" && b.clientMessageId !== undefined) {
        return fail(
          400,
          "client_message_id_not_supported",
          "clientMessageId is not supported for API token senders. Use Idempotency-Key.",
        );
      }
      if (ctx.identity.scope === "cron-run" && b.senderAgentId !== undefined) {
        return fail(
          400,
          "sender_agent_not_supported",
          "senderAgentId is not supported for schedule senders.",
        );
      }
      if (ctx.identity.scope === "agent") {
        // messageSend's senderMustEqualTokenAgent branch already proved the
        // agent identity; agentId is a present non-empty string here.
        const senderAgentId = ctx.identity.agentId ?? "";
        if (b.text.length === 0) {
          return fail(400, "invalid_text", "text is required");
        }
        if (b.deliverAt !== undefined) {
          // A scheduled steer would have to decide, minutes or days later,
          // whether interrupting is still what the sender wanted. Out of this
          // slice, so the combination is refused rather than silently dropping
          // one of the two flags.
          if (b.steer !== undefined) {
            return fail(
              400,
              "steer_with_deliver_at",
              "steer cannot be combined with deliverAt; a scheduled message is always delivered as a plain queue.",
            );
          }
          const deliverAtMs = parseDeliverAt(b.deliverAt);
          if (deliverAtMs === null) {
            return fail(
              400,
              "invalid_deliver_at",
              "deliverAt must be RFC3339 with an explicit 'Z' or numeric UTC offset (e.g. 2026-07-12T09:30:00Z).",
            );
          }
          const r = deps.scheduleMessage(
            ctx.params.id,
            senderAgentId,
            b.text,
            deliverAtMs,
            b.clientMessageId,
          );
          if (!r.ok) return fail(r.status, r.code, r.message);
          // Normalized UTC echo (not the caller's original string) so the ack
          // is unambiguous regardless of the offset the caller used. A deduped
          // retry returns the ORIGINAL entry's id and time.
          return ok({
            scheduledId: r.entry.id,
            deliverAt: new Date(r.entry.deliverAt).toISOString(),
          });
        }
        const r = await deps.sendAsAgent(
          ctx.params.id,
          senderAgentId,
          b.text,
          b.clientMessageId,
          b.steer === true,
        );
        if (r.ok)
          return ok({
            messageId: r.messageId ?? "",
            ...(r.queued === undefined ? {} : { queued: r.queued }),
            ...(r.steered === undefined ? {} : { steered: r.steered }),
            ...(r.steerDeclined === undefined
              ? {}
              : { steerDeclined: r.steerDeclined }),
            ...(r.limitResetsAt === undefined
              ? {}
              : { limitResetsAt: r.limitResetsAt }),
          });
        return fail(r.status, r.code, r.message, r.detail);
      }
      if (ctx.identity.scope === "cron-run") {
        if (b.text.length === 0) {
          return fail(400, "invalid_text", "text is required");
        }
        const r = await deps.sendAsCron(
          ctx.params.id,
          ctx.identity.cronjobId ?? "",
          b.text,
          b.clientMessageId,
        );
        if (r.ok)
          return ok({
            messageId: r.messageId ?? "",
            ...(r.queued === undefined ? {} : { queued: r.queued }),
          });
        return fail(r.status, r.code, r.message, r.detail);
      }
      if (ctx.identity.scope === "api") {
        if (b.text.length === 0) {
          return fail(400, "invalid_text", "text is required");
        }
        // A personal token is the issuing human, not a separate machine
        // principal. Keeping the user sender kind preserves human-input
        // completion notifications; only the server-derived device differs.
        // A replies-only token's device carries the marker, so its message
        // reaches the agent as data; so does a reply from a token whose pack
        // the agent does not fit.
        // What the send carries, from the identity as it is at the send.
        const decideFor = (identity: Identity): ApiSendDecision => {
          const repliesOnly = !(
            deps.textIsPlain?.(identity, ctx.params.id) ??
            identity.apiTokenLimits?.repliesOnly !== true
          );
          return {
            device: withAppDevice(
              formatApiTokenDevice(
                identity.apiTokenName ?? "unknown",
                identity.apiTokenId ?? "reply unavailable: missing token id",
                repliesOnly,
              ),
            )!,
            // An outside model's message, or a replies-only token's, never
            // answers a pending prompt.
            refusePromptAnswer: deps.promptAnswerRefusal(
              identity,
              ctx.params.id,
              { viaMcp: ctx.via === "mcp", textIsData: repliesOnly },
            ),
            limits: identity.apiTokenLimits,
          };
        };
        // The send waits for the token store lock: the token is read again
        // there, and room access, fit and the mark are decided again, right
        // before it goes. A refusal there is the answer authorize would give
        // now, as it is.
        const kept: { refusal?: HandlerResult } = {};
        const r = await deps.sendAsApi(
          ctx.params.id,
          b.text,
          deps.attributionFor(ctx.identity).username,
          ctx.identity.apiTokenId ?? "",
          { attachments: b.attachments },
          () => {
            const again = ctx.authorizeAgain
              ? ctx.authorizeAgain()
              : { refusal: fail(500, "internal") };
            if ("refusal" in again) {
              kept.refusal = again.refusal;
              return null;
            }
            return decideFor(again.identity);
          },
        );
        if (kept.refusal) return kept.refusal;
        if (!r.ok) return refusal(ctx.identity, r);
        return ok({
          messageId: r.messageId,
          sentAt: r.sentAt,
          sequence: r.sequence,
        });
      }
      // USER path. Empty text is allowed when attachments carry the content (the
      // composer sends an image with no caption). The 200 means the server has
      // taken durable responsibility for the message (task 51de8814); every
      // refusal is an HTTP error with its code, so the composer can keep the
      // attempt. The ack body is "" - there is no single queued id (sendMessage
      // may echo, queue, or recover); the turn streams over WS.
      // The composer sends a UUID; the bound keeps the in-memory dedupe small.
      if (
        b.clientMessageId !== undefined &&
        b.clientMessageId.length > USER_CLIENT_MESSAGE_ID_MAX
      ) {
        return fail(
          422,
          "invalid_client_message_id",
          `clientMessageId must be at most ${USER_CLIENT_MESSAGE_ID_MAX} characters.`,
        );
      }
      // A member with a permission pack whose pack the agent does not fit
      // passed only as a reply: the device carries the marker, so the message
      // reaches the agent as data.
      const memberReply =
        ctx.identity.memberPack !== undefined &&
        deps.textIsPlain?.(ctx.identity, ctx.params.id) === false;
      const device = memberReply ? memberReplyDevice(b.device) : b.device;
      // Only a member's own session speaks for their device's zone; it is
      // stored before the send, so a session the send starts gets it.
      const ownSession = ctx.identity.scope === "user" && !!ctx.identity.userId;
      const deviceTimeZone = ownSession ? b.timeZone : undefined;
      if (deviceTimeZone !== undefined)
        deps.noteUserTimeZone?.(ctx.identity.userId!, deviceTimeZone);
      const r = await deps.sendAsUser(
        ctx.params.id,
        b.text,
        deps.attributionFor(ctx.identity).username,
        withAppDevice(device),
        b.attachments,
        b.sendNow === true,
        b.clientMessageId,
        ctx.identity.apiTokenLimits,
        // A call message is never read as an answer, so it is not refused.
        b.call !== true &&
          deps.promptAnswerRefusal(ctx.identity, ctx.params.id, {
            viaMcp: false,
            textIsData: false,
          }),
        deviceTimeZone,
        b.call === true,
        b.callHeard,
        b.callSaid,
      );
      if (!r.ok) return refusal(ctx.identity, r);
      // Only a member's own session counts for Recent: not their agents,
      // API tokens or schedules, which take the other branches above.
      if (ctx.identity.scope === "user" && ctx.identity.userId)
        deps.noteRecentAgent?.(ctx.identity.userId, ctx.params.id);
      return ok({ messageId: "" });
    },

    "agents.editMessage": (ctx) => {
      const b = (ctx.body ?? {}) as Partial<EditMessageReq>;
      if (typeof b.newText !== "string" || b.newText.length === 0) {
        return fail(422, "invalid_text", "newText is required");
      }
      if (b.device !== undefined && typeof b.device !== "string") {
        return fail(422, "invalid_request", "device must be a string");
      }
      // Streaming / fire-and-forget like sendMessage: the corrected turn streams
      // over WS, so the ack is empty and the UI ignores it.
      deps.editMessage(
        ctx.params.id,
        ctx.params.logEntryId,
        b.newText,
        deps.attributionFor(ctx.identity).username,
        b.device,
        ctx.identity.apiTokenLimits,
      );
      return ok({ messageId: "" });
    },

    // One 404 for every miss (gone, delivered, or another sender's item), so a
    // sender learns nothing about a queue it cannot read.
    "agents.cancelQueued": (ctx) => {
      const anyItem = deps.mayCancelAnyQueued(ctx.identity, ctx.params.id);
      const senderAgentId =
        anyItem || ctx.identity.scope !== "agent"
          ? undefined
          : ctx.identity.agentId;
      const cancelled =
        anyItem || !!senderAgentId
          ? deps.cancelQueued(
              ctx.params.id,
              ctx.params.messageId,
              senderAgentId,
            )
          : null;
      // A member's queued answer to an ask (task de3b773c): the ask goes back
      // to where it was. The answer routes queue the message and change the
      // ask with no macrotask between, so this x never lands in between; an
      // await added there would break that.
      if (cancelled?.ask && cancelled.sender.kind === "user")
        deps.askAnswerTakenBack(cancelled.ask, ctx.identity);
      return cancelled
        ? noContent()
        : fail(
            404,
            "not_queued",
            "No waiting message with that id that you can cancel. It may have been delivered already.",
          );
    },

    "agents.readQueue": (ctx) => {
      const queue = deps.readQueue(ctx.params.id);
      return queue
        ? ok({ queue })
        : fail(404, "agent_not_found", "No such agent.");
    },

    // Scheduled-message outbox. `:id` is the SENDER here; the
    // scheduledMessagesOwner guard already proved the caller may manage that
    // sender's outbox (the agent itself, or a user with room access to it).
    "agents.listScheduledMessages": (ctx) =>
      ok({ scheduled: deps.listScheduledMessages(ctx.params.id) }),

    "agents.cancelScheduledMessage": (ctx) => {
      const r = deps.cancelScheduledMessage(
        ctx.params.id,
        ctx.params.scheduledId,
      );
      if (!r.ok) return fail(r.status, r.code, r.message);
      return noContent();
    },

    // Reports refusals instead of swallowing them. The common
    // one is an agent in `error` after its backend died: every queue-flush
    // trigger is gated on an idle state, so the flush silently does nothing,
    // and the old unconditional 204 was indistinguishable from a delivery.
    "agents.sendNow": (ctx) => {
      // An agent's call or a member's (cookie or personal API token): the
      // flush names the cause.
      const r = deps.sendNow(
        ctx.params.id,
        ctx.identity.scope === "agent" ? "agent_steer" : "member_send_now",
      );
      if (!r.ok) return fail(r.status, r.code, r.message);
      return noContent();
    },

    "agents.newConversation": (ctx) => {
      const b = (ctx.body ?? {}) as Partial<NewConversationReq>;
      // Narrow to the known engines; ignore anything else so a stale/hand-crafted
      // client can't push an unknown agentType into the switch.
      const agentType =
        b.agentType === "claude" ||
        b.agentType === "codex" ||
        b.agentType === "opencode"
          ? b.agentType
          : undefined;
      if (
        deps.newConversation(ctx.params.id, agentType) ===
        "engine_below_standard"
      )
        return fail(
          422,
          "engine_below_standard",
          agentType === "codex"
            ? "A new conversation cannot move an agent below Standard to Codex. Change the engine in the agent's settings."
            : "This engine or model cannot run an agent at this access level yet.",
        );
      return noContent();
    },

    // Instant self-handoff: reset the session then deliver the
    // brief into the fresh session, in one call. Same auth split as
    // newConversation (conversationReset). 422 on empty/missing text - a handoff
    // with no brief is useless, and matches resume's required-field style. AWAITS
    // the reset+enqueue and maps an enqueue failure to a real HTTP error, so the
    // caller never gets a false {ok:true} when the brief was not
    // persisted/delivered. The caller's own turn is typically aborted by its
    // reset mid-request; the handler still runs to completion server-side.
    "agents.handoff": async (ctx) => {
      const b = (ctx.body ?? {}) as Partial<HandoffReq>;
      if (typeof b.text !== "string" || b.text.length === 0) {
        return fail(422, "invalid_text", "text is required");
      }
      const r = await deps.handoff(ctx.params.id, b.text);
      if (!r.ok) return fail(r.status, r.code, r.message, r.detail);
      return ok({ ok: true });
    },

    // Run a skill or an engine command on the agent. The guard
    // (conversationReset) decided who may; the token decides who the sender
    // is, never the body.
    "agents.runCommand": async (ctx) => {
      const b = (ctx.body ?? {}) as Partial<RunCommandReq>;
      if (typeof b.text !== "string" || !/^\/\S/.test(b.text)) {
        return fail(422, "invalid_text", "text must start with /<name>");
      }
      let caller: CommandCaller;
      if (ctx.identity.scope === "agent") {
        caller = { kind: "agent", agentId: ctx.identity.agentId ?? "" };
      } else {
        const username = deps.attributionFor(ctx.identity).username;
        caller =
          ctx.identity.scope === "api"
            ? {
                kind: "user",
                username,
                device: formatApiTokenDevice(
                  ctx.identity.apiTokenName ?? "unknown",
                  ctx.identity.apiTokenId ??
                    "reply unavailable: missing token id",
                  false,
                ),
              }
            : { kind: "user", username };
      }
      const r = await deps.runCommand(ctx.params.id, b.text, caller);
      if (!r.ok) return fail(r.status, r.code, r.message, r.detail);
      return ok(
        "queued" in r
          ? { queued: true, messageId: r.messageId }
          : { ran: true },
      );
    },

    "agents.resume": (ctx) => {
      const b = (ctx.body ?? {}) as Partial<ResumeReq>;
      if (typeof b.sessionId !== "string" || b.sessionId.length === 0) {
        return fail(422, "invalid_request", "sessionId is required");
      }
      // The id names files. An unknown id and another agent's get one answer.
      if (
        !isSafeId(b.sessionId) ||
        !deps.hasSession(ctx.params.id, b.sessionId)
      )
        return fail(404, "not_found", "no such session for this agent");
      deps.resume(ctx.params.id, b.sessionId);
      return noContent();
    },

    "agents.listSessions": (ctx) => ok(deps.listSessions(ctx.params.id)),
  };
}
