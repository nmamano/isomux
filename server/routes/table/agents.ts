// Agents: the roster, spawn and edit, conversations, chat affordances, logs,
// and the agent reference.

import { MESSAGE_PLAIN_TEXT_PARAMS } from "../../../shared/plain-text-form.ts";
import { resourceTargets, createdResource, selectedTargets } from "../audit.ts";
import type {
  AgentInfo,
  ScheduledMessageEntry,
  QueuedMessageView,
  SessionInfo,
  Attachment,
  AskCommandRun,
} from "../../../shared/types.ts";
import type {
  SpawnReq,
  AgentSystemPromptPreviewReq,
  EditAgentReq,
  SetPrivilegedReq,
  SetAgentAccessReq,
  SetManagerReq,
  ReviveReq,
  MoveAgentReq,
  SwapDesksReq,
  SendMessageReq,
  EditMessageReq,
  ResumeReq,
  NewConversationReq,
  HandoffReq,
  RunCommandReq,
  RunCommandRes,
  TopicReq,
  AffordanceReadFileReq,
  AffordanceEditFileReq,
  AffordanceDiffReq,
  AffordanceTerminalCmdReq,
  AffordanceEndCallResp,
  AffordancePreviewUrlReq,
  AffordancePreviewUrlResp,
  AffordanceBrowserReq,
  AffordanceBrowserResp,
  AffordanceComputerReq,
  AffordanceComputerResp,
  AgentContextUsageResp,
  AgentSubscriptionUsageResp,
  LogsResp,
  EditorSaveReq,
  DeniedCommandRunReq,
  InstructionsReq,
  InstructionsRes,
  TerminalReadRes,
} from "../../../shared/contract-shapes.ts";
import type {
  AgentCallReq,
  AgentCallRes,
  CallReportReq,
} from "../../../shared/voice.ts";
import {
  type RouteDef,
  defineRoute,
  cap,
  authn,
  type NoContent,
  type MessageAck,
  type AgentMessageAck,
  type OkTrue,
  type UploadForm,
} from "../route-def.ts";

// Schedule-branch ack (agents.sendMessage with deliverAt): the scheduled-entry
// handle plus the normalized (UTC RFC3339) delivery time - never a fake empty
// messageId.
type ScheduledAck = { scheduledId: string; deliverAt: string };
type ScheduledMessagesListRes = { scheduled: ScheduledMessageEntry[] };
type QueueReadRes = { queue: QueuedMessageView[] };
type AgentEnvelope = { agent: AgentInfo };
// agents.readInstructions: the agent's instructions + their concurrency token -
// the read half of the read-then-write flow that agents.setInstructions and
// agents.update's version guard expect.
type AgentInstructionsRes = InstructionsRes;
type AgentSystemPromptRes = { prompt: string };
type InteractionResponseReq = { value: string };
type InteractionResponseRes = {
  interactionId: string;
  status: "settled" | "canceled";
};

export const AGENT_ROUTES: readonly RouteDef[] = [
  defineRoute<
    void,
    { version: string; topics: { topic: string; description: string }[] }
  >({
    opId: "agentReference.list",
    method: "GET",
    path: "/api/agent-reference",
    auth: authn("agentReferenceReader"),
    tokenArea: "always",
    emits: [],
  }),
  defineRoute<void, { version: string; topic: string; markdown: string }>({
    opId: "agentReference.get",
    method: "GET",
    path: "/api/agent-reference/:topic",
    auth: authn("agentReferenceReader"),
    tokenArea: "always",
    emits: [],
  }),
  // The office directory. Path outside /api on purpose: every agent, skill
  // and prompt calls /agents.
  defineRoute<void, unknown>({
    opId: "agents.discovery",
    method: "GET",
    path: "/agents",
    query: ["back", "killed", "limit", "before"],
    auth: authn("agentDirectoryReader"),
    tokenArea: { area: "agents", level: "read" },
    emits: [],
  }),
  // An agent's face as an image, for apps and any page that shows agents. The
  // identities GET /agents serves, for an agent in a room they reach.
  defineRoute<void, Uint8Array>({
    opId: "agents.avatar",
    method: "GET",
    path: "/api/agents/:id/avatar.svg",
    auth: authn(
      "and(agentDirectoryReader,requiresRoomAccess(paramAgentId:id))",
    ),
    tokenArea: { area: "agents", level: "read" },
    emits: [],
  }),
  defineRoute<SpawnReq, AgentEnvelope>({
    opId: "agents.spawn",
    audit: { owner: "executor", targets: createdResource("agent") },
    method: "POST",
    path: "/api/agents",
    // Every agent spawns (agent:spawn), into its manager's rooms; the handler
    // applies the spawn limits to an agent without agent:manage.
    auth: cap(
      ["agent:manage", "agent:spawn"],
      "requiresRoomAccess(bodyRoomId:roomId)",
    ),
    tokenArea: { area: "agentManagement", level: "write" },
    emits: ["agent_added"],
  }),
  defineRoute<void, NoContent>({
    opId: "agents.kill",
    audit: { owner: "executor", targets: resourceTargets },
    method: "DELETE",
    path: "/api/agents/:id",
    // agent:spawn kills only an agent this agent spawned (agentKill).
    auth: cap(["agent:manage", "agent:spawn"], "and(agentParam(id),agentKill)"),
    tokenArea: { area: "agentManagement", level: "write" },
    emits: ["agent_removed", "killed_agent_added"],
  }),
  defineRoute<ReviveReq, AgentEnvelope>({
    opId: "agents.revive",
    audit: { owner: "executor", targets: createdResource("agent") },
    method: "POST",
    path: "/api/agents/:id/revive",
    // Guard: access to the TARGET room (body.roomId). The ∧ lastRoomId access
    // check is a typed precondition (killed-agent last room is live-state).
    auth: cap("agent:manage", "requiresRoomAccess(bodyRoomId:roomId)"),
    tokenArea: { area: "agentManagement", level: "write" },
    emits: ["agent_added", "killed_agent_removed"],
    preconditions: ["reviveLastRoomAccess"],
  }),
  defineRoute<void, NoContent>({
    opId: "agents.abort",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/agents/:id/abort",
    // An operator stops any agent it can reach; an agent stops only agents in
    // its manager's rooms, though it messages any agent (see agentAbort).
    auth: cap(["agent:manage", "agent:send-as-self"], "agentAbort"),
    tokenArea: { area: "agents", level: "write", reply: true },
    emits: [],
  }),
  defineRoute<EditAgentReq, AgentEnvelope>({
    opId: "agents.update",
    audit: { owner: "executor", targets: resourceTargets },
    method: "PATCH",
    path: "/api/agents/:id",
    auth: cap("agent:manage", "agentParam(id)"),
    tokenArea: { area: "agentManagement", level: "write" },
    emits: ["agent_updated"],
  }),
  // Read an agent's customInstructions blob + version token.
  // `authenticated` (no capability): EVERY agent may read any agent
  // it can see - privilege gates the WRITE (agents.update), and the version
  // token is a lost-update/race guard, NOT an authorization mechanism. The
  // agentParam guard matches the roster's room-access VISIBILITY (who you can
  // read; the payload is deliberately narrower than the roster's): an
  // inaccessible or nonexistent :id is a uniform 403 (no existence oracle).
  defineRoute<void, AgentInstructionsRes>({
    opId: "agents.readInstructions",
    method: "GET",
    path: "/api/agents/:id/instructions",
    auth: authn("agentParam(id)"),
    tokenArea: { area: "agents", level: "read" },
    emits: [],
  }),
  // The write half: same auth as agents.update, which also takes the text.
  defineRoute<InstructionsReq, InstructionsRes>({
    opId: "agents.setInstructions",
    audit: { owner: "executor", targets: resourceTargets },
    method: "PUT",
    path: "/api/agents/:id/instructions",
    auth: cap("agent:manage", "agentParam(id)"),
    tokenArea: { area: "agentManagement", level: "write" },
    emits: ["agent_updated"],
  }),
  defineRoute<void, AgentSystemPromptRes>({
    opId: "agents.readSystemPrompt",
    method: "GET",
    path: "/api/agents/:id/system-prompt",
    auth: authn("agentParam(id)"),
    tokenArea: { area: "logs", level: "read" },
    emits: [],
  }),
  defineRoute<AgentSystemPromptPreviewReq, AgentSystemPromptRes>({
    opId: "agents.previewSystemPrompt",
    audit: {
      owner: "none",
      reason: "Computes a preview without changing state.",
    },
    method: "POST",
    path: "/api/agents/system-prompt-preview",
    auth: authn("requiresRoomAccess(bodyRoomId:roomId)"),
    tokenArea: { area: "logs", level: "read" },
    emits: [],
  }),
  // Owner-administrative privilege toggle. Its OWN route (not a field on
  // agents.update), mirroring users.setAccess vs users.update: editing normal
  // props is agent:manage, but conferring privilege needs higher authority and a
  // heavy side effect (token re-mint + session-swap) that earns its own handler.
  // DOUBLE-GATED so no agent - privileged or not - can ever flip the flag:
  // stage-1 cap `agent:privilege` is absent from both the AGENT and the
  // privileged-agent capability sets (only USER scope holds it), and stage-2
  // `userScope` blocks any non-user scope. CONFERRAL SCOPE:
  // an office owner toggles any agent; a member toggles ONLY agents they manage
  // (manager-match on AgentInfo.userId) - NOT mere room co-membership, which
  // would let a member elevate another member's agent (cross-user confused
  // deputy). `userScope` stays OUTERMOST so an agent whose userId coincides with
  // the target's manager still can't pass the manager-match branch.
  defineRoute<SetPrivilegedReq, AgentEnvelope>({
    opId: "agents.setPrivileged",
    tokenArea: { area: "agentManagement", level: "write" },
    audit: { owner: "executor", targets: resourceTargets },
    method: "PUT",
    path: "/api/agents/:id/privileged",
    auth: cap(
      "agent:privilege",
      "and(userScope,or(officeOwner,agentManagerMatch(id)))",
    ),
    emits: ["agent_updated"],
  }),
  // The access slider (shared/agent-access.ts): the same double gate as
  // agents.setPrivileged, which stays as the Standard/Privileged switch. This
  // route is the one way to a stop below Standard and back up from one.
  defineRoute<SetAgentAccessReq, AgentEnvelope>({
    opId: "agents.setAccess",
    tokenArea: { area: "agentManagement", level: "write" },
    audit: { owner: "executor", targets: resourceTargets },
    method: "PUT",
    path: "/api/agents/:id/access",
    auth: cap(
      "agent:privilege",
      "and(userScope,or(officeOwner,agentManagerMatch(id)))",
    ),
    emits: ["agent_updated"],
  }),
  // Manager transfer (task 6a9deaba). An office owner's reach (Nil,
  // 2026-10-26): an owner by cookie session, a privileged agent whose manager
  // is an office owner (or its app), or an owner's API token. A transfer makes
  // the agent run on the new manager's credentials, so a caller with this
  // reach can put an agent on any member's credentials. No manager-match
  // branch: a member cannot give an agent away.
  defineRoute<SetManagerReq, AgentEnvelope>({
    opId: "agents.setManager",
    audit: {
      owner: "executor",
      targets: selectedTargets({ body: ["userId"] }),
    },
    method: "PUT",
    path: "/api/agents/:id/manager",
    auth: cap("agent:manage", "agentManagerOwner"),
    tokenArea: { area: "agentManagement", level: "write" },
    emits: [
      "agent_updated",
      "clear_logs",
      "app_upserted",
      "cronjob_updated",
      "webhook_upserted",
    ],
  }),
  defineRoute<MoveAgentReq, AgentEnvelope>({
    opId: "agents.move",
    audit: {
      owner: "executor",
      targets: selectedTargets({ body: ["targetRoomId"] }),
    },
    method: "POST",
    path: "/api/agents/:id/move",
    auth: cap(
      "agent:manage",
      "and(agentParam(id),requiresRoomAccess(bodyRoomId:targetRoomId))",
    ),
    tokenArea: { area: "agentManagement", level: "write" },
    emits: ["agent_updated"],
  }),
  defineRoute<TopicReq, NoContent>({
    opId: "agents.setTopic",
    audit: { owner: "executor", targets: resourceTargets },
    method: "PUT",
    path: "/api/agents/:id/topic",
    auth: cap("agent:manage", "agentParam(id)"),
    tokenArea: { area: "agentManagement", level: "write" },
    emits: ["agent_updated"],
  }),
  // DELETE regenerates the topic from the conversation (the LogView refresh
  // button); the current topic stays until the new one replaces it. A PUT with
  // a blank topic clears it.
  defineRoute<void, NoContent>({
    opId: "agents.regenerateTopic",
    audit: { owner: "executor", targets: resourceTargets },
    method: "DELETE",
    path: "/api/agents/:id/topic",
    auth: cap("agent:manage", "agentParam(id)"),
    tokenArea: { area: "agentManagement", level: "write" },
    emits: ["agent_updated"],
  }),
  defineRoute<SwapDesksReq, NoContent>({
    opId: "rooms.swapDesks",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/rooms/:roomId/swap-desks",
    auth: cap("agent:manage", "requiresRoomAccess(paramRoomId:roomId)"),
    tokenArea: { area: "agentManagement", level: "write" },
    emits: ["agent_updated"], // ×2 at runtime; one registry id
  }),

  defineRoute<SendMessageReq, AgentMessageAck | ScheduledAck>({
    opId: "agents.sendMessage",
    audit: {
      owner: "executor",
      targets: selectedTargets({ result: ["messageId", "scheduledId"] }),
    },
    method: "POST",
    path: "/api/agents/:id/messages",
    // any-of so a USER (converse) and an AGENT (send-as-self) both clear stage 1
    // and reach messageSend's scope-specific stage-2 branch.
    // With body.deliverAt (AGENT branch only) the send becomes a SCHEDULED
    // message: stored durably, fired later by scheduled-messages.ts; the ack is
    // ScheduledAck instead of MessageAck. Same route on purpose - one send
    // surface, one new field.
    auth: cap(
      [
        "agent:converse",
        "agent:send-as-self",
        "agent:send-as-cron",
        "api:send-message",
      ],
      "messageSend",
    ),
    plainText: { params: MESSAGE_PLAIN_TEXT_PARAMS },
    tokenArea: { area: "agents", level: "write", reply: true },
    // The two user frames: a member's own send moves their Recent list.
    emits: [
      "log_entry",
      "interaction_added",
      "agent_updated",
      "user_admin_updated",
      "user_self_updated",
    ],
    preconditions: [
      "messageRecipientExists",
      "messagePendingPermissionBindsParam",
      "officeNotEnterpriseLockedOrPermissionAnswer",
    ],
  }),
  defineRoute<InteractionResponseReq, InteractionResponseRes>({
    opId: "agents.respondInteraction",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/agents/:id/interactions/:interactionId/respond",
    // The same operator-vs-self policy as conversation reset. It allows a
    // human operator (or a privileged agent with agent:converse) to answer a
    // reachable agent, while an ordinary agent cannot use its spawning user's
    // room grants as a confused deputy.
    auth: cap(
      ["agent:converse", "self:affordance"],
      "and(notApp,conversationReset)",
    ),
    tokenArea: { area: "agents", level: "write" },
    emits: ["interaction_removed", "agent_updated", "log_entry", "clear_logs"],
  }),
  // `:id` is the SENDER here (the outbox being managed) - the deliberate
  // asymmetry with the send route above, where `:id` is the recipient. See
  // scheduledMessagesOwner for the scope-switched authority rules.
  defineRoute<void, ScheduledMessagesListRes>({
    opId: "agents.listScheduledMessages",
    method: "GET",
    path: "/api/agents/:id/scheduled-messages",
    auth: cap(
      ["agent:converse", "agent:send-as-self"],
      "scheduledMessagesOwner",
    ),
    tokenArea: { area: "agents", level: "read" },
    emits: [],
  }),
  defineRoute<void, NoContent>({
    opId: "agents.cancelScheduledMessage",
    audit: { owner: "executor", targets: resourceTargets },
    method: "DELETE",
    path: "/api/agents/:id/scheduled-messages/:scheduledId",
    auth: cap(
      ["agent:converse", "agent:send-as-self"],
      "scheduledMessagesOwner",
    ),
    tokenArea: { area: "agents", level: "write" },
    emits: [],
  }),
  defineRoute<EditMessageReq, MessageAck>({
    opId: "agents.editMessage",
    audit: { owner: "executor", targets: resourceTargets },
    method: "PATCH",
    path: "/api/agents/:id/messages/:logEntryId",
    auth: cap("agent:converse", "and(notApp,agentParam(id))"),
    tokenArea: { area: "agents", level: "write" },
    emits: ["log_entry"],
    preconditions: ["officeNotEnterpriseLocked"],
  }),
  defineRoute<void, NoContent>({
    opId: "agents.cancelQueued",
    audit: { owner: "executor", targets: resourceTargets },
    method: "DELETE",
    path: "/api/agents/:id/queue/:messageId",
    // Every agent may take back a message it sent; cancelling anything else
    // needs queueCancelAny's reach, which the handler checks.
    auth: cap(["agent:converse", "agent:send-as-self"], "queueCancelAccess"),
    tokenArea: { area: "agents", level: "write", reply: true },
    emits: [],
  }),
  // The receiver's waiting messages, as the chat's queue chips show them. Same
  // reach as the session list.
  defineRoute<void, QueueReadRes>({
    opId: "agents.readQueue",
    method: "GET",
    path: "/api/agents/:id/queue",
    auth: cap("log:read", "liveAgentReadAccess"),
    tokenArea: { area: "agents", level: "read" },
    emits: [],
  }),
  defineRoute<void, NoContent>({
    opId: "agents.sendNow",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/agents/:id/send-now",
    auth: cap("agent:converse", "and(notApp,agentParam(id))"),
    tokenArea: { area: "agents", level: "write" },
    emits: ["log_entry"],
  }),
  // One WebRTC session of a member's call with the agent (task d49f6630), on
  // the member's Google key. The guard checks the room; the handler takes a
  // member's own session only. What they say goes through agents.sendMessage.
  // A released agent starts beside it (server/session-wake.ts): its events come
  // after the answer or before it.
  defineRoute<AgentCallReq, AgentCallRes>({
    opId: "agents.call",
    audit: {
      owner: "none",
      reason:
        "Opens a voice session. The agent's own session can start with it, as its next message would start it.",
    },
    method: "POST",
    path: "/api/agents/:id/call",
    auth: cap("agent:converse", "and(notApp,agentParam(id))"),
    tokenArea: { area: "voice", level: "write" },
    emits: ["log_entry", "agent_updated"],
    preconditions: ["officeNotEnterpriseLocked"],
  }),
  // What happened in that call, for the server log (task cfa90da8): names from
  // a closed set, and no words. Same callers as agents.call.
  defineRoute<CallReportReq, Record<string, never>>({
    opId: "agents.callReport",
    audit: {
      owner: "none",
      reason: "Writes a line to the server log without changing state.",
    },
    method: "POST",
    path: "/api/agents/:id/call-report",
    auth: cap("agent:converse", "and(notApp,agentParam(id))"),
    tokenArea: { area: "voice", level: "write" },
    emits: [],
    preconditions: ["officeNotEnterpriseLocked"],
  }),
  // Clear the session and start a fresh conversation. Operators (users +
  // privileged agents holding agent:converse) clear any agent in an accessible
  // room; an ordinary agent may clear ITSELF (self:affordance), so it can reset
  // its own session. conversationReset enforces the operator-vs-self split.
  defineRoute<NewConversationReq, NoContent>({
    opId: "agents.newConversation",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/agents/:id/new-conversation",
    auth: cap(["agent:converse", "self:affordance"], "conversationReset"),
    tokenArea: { area: "agents", level: "write" },
    emits: ["clear_logs"],
  }),
  // Instant self-handoff: reset the session (like
  // new-conversation) AND deliver {text} into the fresh session as the agent's
  // own brief, in one call - an agent's self-handoff (a member's /handoff runs
  // the same reset server-side, agent-manager handoffBody). One handoff at a time per agent
  // (a concurrent second gets 409 handoff_in_progress, so the running one can't
  // be clobbered into a false success); the enqueue is transactional, so a
  // delivery failure surfaces as an HTTP error, not a false ack. Same auth split
  // as new-conversation (conversationReset): an operator
  // hands off any reachable agent, an ordinary agent only itself. Emits
  // clear_logs (the reset) then the fresh turn's log_entry (the injected brief).
  defineRoute<HandoffReq, { ok: true }>({
    opId: "agents.handoff",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/agents/:id/handoff",
    auth: cap(
      ["agent:converse", "self:affordance"],
      "and(notApp,conversationReset)",
    ),
    tokenArea: { area: "agents", level: "write" },
    emits: ["clear_logs", "log_entry"],
    preconditions: ["officeNotEnterpriseLocked"],
  }),
  // Run a skill or an engine command on an agent ("/<name> args"), as if a
  // member typed it. An Isomux command (one with its own route, or none) is
  // refused. Same auth split as new-conversation (conversationReset): an
  // operator runs one on any reachable agent, an ordinary agent only on itself.
  defineRoute<RunCommandReq, RunCommandRes>({
    opId: "agents.runCommand",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/agents/:id/command",
    auth: cap(
      ["agent:converse", "self:affordance"],
      "and(notApp,conversationReset)",
    ),
    tokenArea: { area: "agents", level: "write" },
    emits: ["log_entry"],
    preconditions: ["officeNotEnterpriseLocked"],
  }),
  defineRoute<ResumeReq, NoContent>({
    opId: "agents.resume",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/agents/:id/resume",
    safeIds: {
      sessionId: {
        in: "body",
        unknown: {
          code: "not_found",
          message: "no such session for this agent",
        },
      },
    },
    auth: cap("agent:converse", "agentParam(id)"),
    tokenArea: { area: "agents", level: "write" },
    emits: ["log_entry"],
  }),
  defineRoute<
    void,
    { sessions: SessionInfo[]; currentSessionId: string | null }
  >({
    opId: "agents.listSessions",
    method: "GET",
    path: "/api/agents/:id/sessions",
    auth: cap("log:read", "liveAgentReadAccess"),
    tokenArea: { area: "logs", level: "read" },
    emits: [],
  }),
  defineRoute<void, TerminalReadRes>({
    opId: "agents.terminal",
    method: "GET",
    path: "/api/agents/:id/terminal",
    query: ["lines"],
    auth: cap("log:read", "liveAgentReadAccess"),
    tokenArea: { area: "logs", level: "read" },
    emits: [],
  }),

  defineRoute<AffordanceReadFileReq, OkTrue>({
    opId: "agents.readFile",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/agents/:id/read-file",
    auth: cap("self:affordance", "agentParamMustEqualTokenAgent"),
    tokenArea: { area: "files", level: "write" },
    emits: ["log_entry"],
  }),
  defineRoute<AffordanceDiffReq, OkTrue>({
    opId: "agents.diff",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/agents/:id/diff",
    auth: cap("self:affordance", "agentParamMustEqualTokenAgent"),
    tokenArea: { area: "files", level: "write" },
    emits: ["log_entry"],
  }),
  defineRoute<AffordanceEditFileReq, OkTrue>({
    opId: "agents.editFile",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/agents/:id/edit-file",
    auth: cap("self:affordance", "agentParamMustEqualTokenAgent"),
    tokenArea: { area: "files", level: "write" },
    emits: ["log_entry"],
  }),
  defineRoute<AffordanceTerminalCmdReq, OkTrue>({
    opId: "agents.terminalCommand",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/agents/:id/terminal-command",
    auth: cap("self:affordance", "agentParamMustEqualTokenAgent"),
    tokenArea: { area: "files", level: "write" },
    emits: ["log_entry"],
  }),
  // The agent ends a member's voice call with it (task c34d333c). The page
  // that holds the call reads the log entry.
  defineRoute<void, AffordanceEndCallResp>({
    opId: "agents.endCall",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/agents/:id/end-call",
    auth: cap("self:affordance", "agentParamMustEqualTokenAgent"),
    tokenArea: { area: "agents", level: "write" },
    emits: ["log_entry"],
  }),
  // The member runs a command the agent's tool call was refused (task
  // 0faacc4e), from the refused card, in the agent's terminal environment.
  // The same gate as asks.runCommand: a signed-in member only, who may use
  // that agent's terminal panel. Answers 202 at the start; the run's end
  // comes as a log_entry in the agent's chat.
  defineRoute<DeniedCommandRunReq, AskCommandRun>({
    opId: "agents.runDeniedCommand",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/agents/:id/denied-command-runs",
    auth: cap("terminal:use", "userScope"),
    tokenArea: { area: "asks", level: "write" },
    emits: ["log_entry"],
    preconditions: ["officeNotEnterpriseLocked"],
  }),
  defineRoute<AffordancePreviewUrlReq, AffordancePreviewUrlResp>({
    opId: "agents.previewUrl",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/agents/:id/preview-url",
    auth: cap("self:affordance", "agentParamMustEqualTokenAgent"),
    tokenArea: { area: "files", level: "write" },
    emits: ["log_entry"],
  }),
  // Drive a page in the manager's desktop Chrome (internal-docs/
  // browser-extension.md). Same self:affordance gate as preview-url. It
  // emits only for the screenshot action, which puts a card in the chat; the
  // read and interaction actions answer the caller and leave the chat alone.
  defineRoute<AffordanceBrowserReq, AffordanceBrowserResp>({
    opId: "agents.browser",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/agents/:id/browser",
    auth: cap("self:affordance", "agentParamMustEqualTokenAgent"),
    tokenArea: { area: "files", level: "write" },
    emits: ["log_entry"],
  }),
  // Use an app on the manager's paired computer (internal-docs/
  // computer-use.md). Same self:affordance gate as browser; it emits only for
  // a screenshot, which puts a card in the chat.
  defineRoute<AffordanceComputerReq, AffordanceComputerResp>({
    opId: "agents.computer",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/agents/:id/computer",
    auth: cap("self:affordance", "agentParamMustEqualTokenAgent"),
    tokenArea: { area: "files", level: "write" },
    emits: ["log_entry"],
  }),
  // Context-window fullness check (internal-docs/
  // context-fullness-visibility.md): the target agent's latest fullness sample.
  // Read-only - nothing lands in chat, so no log_entry emit.
  defineRoute<void, AgentContextUsageResp>({
    opId: "agents.contextUsage",
    method: "GET",
    path: "/api/agents/:id/context",
    auth: cap("log:read", "logSearchAccess"),
    tokenArea: { area: "logs", level: "read" },
    emits: [],
  }),

  defineRoute<void, AgentSubscriptionUsageResp>({
    opId: "agents.subscriptionUsage",
    method: "GET",
    path: "/api/agents/:id/subscription",
    auth: cap("log:read", "logSearchAccess"),
    tokenArea: { area: "logs", level: "read" },
    emits: [],
  }),

  // Conversation-log search + retrieval. ONE route
  // with three modes, chosen by the query: ?q= searches, ?session= retrieves,
  // neither lists the agent's sessions. Read-only, so nothing is emitted.
  //
  // Its OWN capability (`log:read`) rather than office:read, which plain agent
  // tokens do not carry - see the Capability union in identity/index.ts. The
  // guard widens an AGENT's reach past its own chat to any agent in a room its
  // member can access; logSearchAccess documents why that is sound for a read.
  defineRoute<void, LogsResp>({
    opId: "agents.logs",
    method: "GET",
    path: "/api/agents/:id/logs",
    query: [
      "q",
      "session",
      "around",
      "regex",
      "tier",
      "kind",
      "limit",
      "window",
      "before",
      "after",
    ],
    safeIds: {
      // Only an office owner meets this 404: the guard lets them read any id,
      // a killed agent's too, and refuses anyone else an unknown one.
      id: {
        in: "path",
        unknown: { code: "agent_not_found", message: "no such agent" },
      },
      session: {
        in: "query",
        optional: true,
        unknown: {
          code: "unknown_session",
          message: "no such session for this agent",
        },
      },
    },
    auth: cap("log:read", "logSearchAccess"),
    tokenArea: { area: "logs", level: "read" },
    emits: [],
  }),

  defineRoute<
    void,
    // `path` is the RESOLVED absolute path (the client opens by a possibly-relative
    // path but keys the tab + matches editor_external_change by the resolved one,
    // exactly as the retired editor_content event echoed it back).
    {
      path: string;
      content: string;
      mtime: number;
      language: string;
      size: number;
    }
  >({
    opId: "agents.openFile",
    method: "GET",
    path: "/api/agents/:id/file",
    query: ["path"],
    auth: cap("editor:use", "agentParam(id)"),
    tokenArea: { area: "files", level: "read" },
    emits: ["editor_external_change"], // pushed async to the watching session
  }),
  defineRoute<EditorSaveReq, { ok: true; mtime: number }>({
    opId: "agents.saveFile",
    audit: { owner: "executor", targets: selectedTargets({ body: ["path"] }) },
    method: "PUT",
    path: "/api/agents/:id/file",
    auth: cap("editor:use", "agentParam(id)"),
    tokenArea: { area: "files", level: "write" },
    emits: [],
  }),
  defineRoute<void, NoContent>({
    opId: "agents.closeFile",
    audit: { owner: "executor", targets: selectedTargets({ body: ["path"] }) },
    method: "DELETE",
    path: "/api/agents/:id/file/watch",
    query: ["path"],
    auth: cap("editor:use", "agentParam(id)"),
    tokenArea: { area: "files", level: "write" },
    emits: [],
  }),

  defineRoute<UploadForm, { attachments: Attachment[] }>({
    opId: "agents.upload",
    audit: { owner: "store" },
    method: "POST",
    path: "/api/agents/:id/uploads",
    auth: cap("file:upload", "agentParam(id)"),
    tokenArea: { area: "agents", level: "write" },
    emits: [],
  }),
  defineRoute<void, unknown>({
    opId: "agents.getFile",
    method: "GET",
    path: "/api/agents/:id/files/:filename",
    query: ["download"],
    auth: cap("office:read", "agentParam(id)"),
    tokenArea: { area: "logs", level: "read" },
    emits: [],
  }),
];
