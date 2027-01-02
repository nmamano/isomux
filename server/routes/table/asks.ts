// Asks, and the secret and sudo requests that wait as asks. The asks of an app:
// apps.ts.

import {
  ASK_CREATE_PLAIN_TEXT_PARAMS,
  ASK_EDIT_PLAIN_TEXT_PARAMS,
  ASK_REPLY_PLAIN_TEXT_PARAMS,
} from "../../../shared/plain-text-form.ts";
import { resourceTargets, namedResource } from "../audit.ts";
import type {
  AskMemberWire,
  AskCommandRun,
  WhatsAppRouteStepRun,
  DiscordRouteStepRun,
  MemberOsUserStepRun,
} from "../../../shared/types.ts";
import type { TelegramRouteStepRun } from "../../../shared/action-steps.ts";
import type {
  SecretRequestReq,
  AskCreateReq,
  AskEditReq,
  AskReplyReq,
  AskQuestionRes,
  AskRunCommandReq,
  AskComputerAnswerReq,
  AskDismissReq,
  AskSetPriorityReq,
  AskSimplifyReq,
  AskRewriteReq,
  AskPostponeReq,
  AskAgentWire,
  AskClosedWire,
  AskHistoryRes,
  AskEventsRes,
  SecretRequestRes,
  SecretRequestSaveReq,
  SecretRequestAnswerRes,
  SudoRequestReq,
  SudoRequestRes,
  SudoRequestRunReq,
  SudoRequestAnswerRes,
} from "../../../shared/contract-shapes.ts";
import {
  type RouteDef,
  defineRoute,
  cap,
  member,
  type NoContent,
} from "../route-def.ts";

export const ASK_ROUTES: readonly RouteDef[] = [
  // Secret requests (secrets loop, B4): the agent asks for itself, and the
  // request waits as an ask; the member answers in the ask's masked form.
  // The core checks who may answer (askVisibleTo): the agent's manager for a
  // personal secret, an office owner for an office one. Audit rows name the
  // agent, the request and the secret, never a value.
  defineRoute<SecretRequestReq, SecretRequestRes>({
    opId: "agents.secretRequest",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/agents/:id/secret-requests",
    auth: cap("self:affordance", "agentParamMustEqualTokenAgent"),
    tokenArea: { area: "environment", level: "write" },
    emits: ["ask_upserted"],
  }),
  defineRoute<SecretRequestSaveReq, SecretRequestAnswerRes>({
    opId: "secretRequests.save",
    audit: { owner: "executor", targets: namedResource },
    method: "POST",
    path: "/api/agents/:id/secret-requests/:requestId/save",
    auth: cap("user:env", "memberScope"),
    tokenArea: { area: "environment", level: "write" },
    // discord_status and telegram_status: a discord-bot or telegram-bot
    // request's save connects the bot.
    emits: ["log_entry", "ask_removed", "discord_status", "telegram_status"],
  }),
  defineRoute<void, SecretRequestAnswerRes>({
    opId: "secretRequests.decline",
    audit: { owner: "executor", targets: namedResource },
    method: "POST",
    path: "/api/agents/:id/secret-requests/:requestId/decline",
    auth: cap("user:env", "memberScope"),
    tokenArea: { area: "environment", level: "write" },
    emits: ["log_entry", "ask_removed"],
  }),
  // Sudo requests (task 43a28eed): the agent asks for itself, and the
  // request waits as an ask for the office owner it names, who types the
  // box account's password to run the command. user:admin admits browser
  // sessions only: no API token or agent answers. Audit rows name the body's
  // fields, never the password.
  defineRoute<SudoRequestReq, SudoRequestRes>({
    opId: "agents.sudoRequest",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/agents/:id/sudo-requests",
    auth: cap("self:affordance", "agentParamMustEqualTokenAgent"),
    tokenArea: { area: "files", level: "write" },
    emits: ["ask_upserted"],
  }),
  defineRoute<SudoRequestRunReq, SudoRequestAnswerRes>({
    opId: "sudoRequests.run",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/agents/:id/sudo-requests/:requestId/run",
    auth: cap("user:admin", "officeOwner"),
    tokenArea: { area: "files", level: "write" },
    emits: ["log_entry", "ask_removed"],
  }),
  defineRoute<void, SudoRequestAnswerRes>({
    opId: "sudoRequests.decline",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/agents/:id/sudo-requests/:requestId/decline",
    auth: cap("user:admin", "officeOwner"),
    tokenArea: { area: "files", level: "write" },
    emits: ["log_entry", "ask_removed"],
  }),
  // Asks (internal-docs/asks-design.md): the agent manages its
  // own list (self:affordance, :id must be the token's agent); the member the
  // ask is for answers it. The handlers check that member and its room
  // access against live state, the same 404 for anyone else.
  defineRoute<AskCreateReq, AskAgentWire>({
    opId: "agents.createAsk",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/agents/:id/asks",
    auth: cap("self:affordance", "agentParamMustEqualTokenAgent"),
    plainText: { params: ASK_CREATE_PLAIN_TEXT_PARAMS },
    tokenArea: { area: "asks", level: "write" },
    emits: ["ask_upserted", "others_ask_upserted"],
  }),
  defineRoute<void, AskAgentWire[]>({
    opId: "agents.listAsks",
    method: "GET",
    path: "/api/agents/:id/asks",
    auth: cap("self:affordance", "agentParamMustEqualTokenAgent"),
    tokenArea: { area: "asks", level: "write" },
    emits: [],
  }),
  defineRoute<void, AskAgentWire>({
    opId: "agents.getAsk",
    method: "GET",
    path: "/api/agents/:id/asks/:askId",
    auth: cap("self:affordance", "agentParamMustEqualTokenAgent"),
    tokenArea: { area: "asks", level: "write" },
    emits: [],
  }),
  // A file of the agent's own ask, open or closed (task a5fb19fa): a copy
  // or a file referenced in place, only a filename the ask lists.
  defineRoute<void, unknown>({
    opId: "agents.getAskFile",
    method: "GET",
    path: "/api/agents/:id/asks/:askId/files/:filename",
    query: ["download"],
    auth: cap("self:affordance", "agentParamMustEqualTokenAgent"),
    tokenArea: { area: "asks", level: "write" },
    emits: [],
  }),
  // An agent's closed asks (task ff590b5e), with the reach of its logs: every
  // field of a closed ask - the prompt, the options, the member's answer - is
  // already in that agent's log (the create call and the member's reply
  // message), so this reach shows nothing a log reader cannot read; it only
  // makes the calls queryable. logSearchAccess also admits a killed agent's
  // owner, so the handler needs no live agent. A read by id with this reach is
  // asks.get.
  defineRoute<void, AskHistoryRes>({
    opId: "agents.askHistory",
    method: "GET",
    path: "/api/agents/:id/asks/history",
    query: ["member", "before", "limit"],
    auth: cap("log:read", "logSearchAccess"),
    tokenArea: { area: "logs", level: "read" },
    emits: [],
  }),
  // An agent's ask log (task 302e7ea4): each create, edit, simplify request
  // and close of its asks, open or closed, as they happen. The history's
  // reach, for the same reason: every event is in the agent's log.
  defineRoute<void, AskEventsRes>({
    opId: "agents.askEvents",
    method: "GET",
    path: "/api/agents/:id/asks/events",
    query: ["askId", "before", "limit"],
    auth: cap("log:read", "logSearchAccess"),
    tokenArea: { area: "logs", level: "read" },
    emits: [],
  }),
  // The rule of an answered ask closes it when the line is saved already.
  defineRoute<AskEditReq, AskAgentWire | AskClosedWire>({
    opId: "agents.editAsk",
    audit: { owner: "executor", targets: resourceTargets },
    method: "PATCH",
    path: "/api/agents/:id/asks/:askId",
    auth: cap("self:affordance", "agentParamMustEqualTokenAgent"),
    plainText: { params: ASK_EDIT_PLAIN_TEXT_PARAMS },
    tokenArea: { area: "asks", level: "write" },
    emits: [
      "ask_upserted",
      "others_ask_upserted",
      "ask_removed",
      "others_ask_removed",
    ],
  }),
  defineRoute<void, NoContent>({
    opId: "agents.deleteAsk",
    audit: { owner: "executor", targets: resourceTargets },
    method: "DELETE",
    path: "/api/agents/:id/asks/:askId",
    auth: cap("self:affordance", "agentParamMustEqualTokenAgent"),
    tokenArea: { area: "asks", level: "write" },
    emits: ["ask_removed", "others_ask_removed"],
  }),
  defineRoute<void, AskMemberWire[]>({
    opId: "asks.list",
    method: "GET",
    path: "/api/asks",
    auth: cap(["agent:converse", "api:send-message"], "memberScope"),
    tokenArea: { area: "asks", level: "read" },
    emits: [],
  }),
  // Other members' open asks, for an office owner (askShownToOwnerAsOther);
  // 403 for anyone else. The answer routes admit the owner too.
  defineRoute<void, AskAgentWire[]>({
    opId: "asks.listOthers",
    method: "GET",
    path: "/api/asks/others",
    auth: cap(["agent:converse", "api:send-message"], "memberScope"),
    tokenArea: { area: "asks", level: "read" },
    emits: [],
  }),
  // Any agent's ask by its id, open or closed, for a caller with the reach of
  // that agent's logs (task 03f5c534): the id is on the ask card, so a member
  // can point another agent at an ask. The handler checks the reach against
  // the ask's agent, the same 404 as an unknown id.
  defineRoute<void, AskAgentWire | AskClosedWire>({
    opId: "asks.get",
    method: "GET",
    path: "/api/asks/:askId",
    auth: cap("log:read", "operationalAuthenticated"),
    tokenArea: { area: "logs", level: "read" },
    emits: [],
  }),
  // 200 with a question: a Gmail draft stays open, and Google asks the member.
  defineRoute<AskReplyReq, NoContent | AskQuestionRes>({
    opId: "asks.reply",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/asks/:askId/reply",
    auth: cap(["agent:converse", "api:send-message"], "memberScope"),
    plainText: { params: ASK_REPLY_PLAIN_TEXT_PARAMS },
    tokenArea: { area: "asks", level: "write" },
    emits: [
      "ask_upserted",
      "ask_removed",
      "others_ask_removed",
      "log_entry",
      "interaction_added",
      "agent_updated",
    ],
    preconditions: ["officeNotEnterpriseLocked"],
  }),
  defineRoute<AskDismissReq, NoContent>({
    opId: "asks.dismiss",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/asks/:askId/dismiss",
    auth: cap(["agent:converse", "api:send-message"], "memberScope"),
    tokenArea: { area: "asks", level: "write" },
    emits: [
      "ask_removed",
      "others_ask_removed",
      "log_entry",
      "interaction_added",
      "agent_updated",
    ],
    preconditions: ["officeNotEnterpriseLocked"],
  }),
  // The member asks the agent to rewrite the ask in plain words; the ask
  // stays open.
  defineRoute<AskSimplifyReq, NoContent>({
    opId: "asks.simplify",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/asks/:askId/simplify",
    auth: cap(["agent:converse", "api:send-message"], "memberScope"),
    tokenArea: { area: "asks", level: "write" },
    emits: [
      "ask_upserted",
      "others_ask_upserted",
      "log_entry",
      "interaction_added",
      "agent_updated",
    ],
    preconditions: ["officeNotEnterpriseLocked"],
  }),
  // The member asks the agent to rewrite the ask as they say (task
  // 1466ea8b); the ask stays open. /simplify is the same with no text.
  defineRoute<AskRewriteReq, NoContent>({
    opId: "asks.rewrite",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/asks/:askId/rewrite",
    auth: cap(["agent:converse", "api:send-message"], "memberScope"),
    tokenArea: { area: "asks", level: "write" },
    emits: [
      "ask_upserted",
      "others_ask_upserted",
      "log_entry",
      "interaction_added",
      "agent_updated",
    ],
    preconditions: ["officeNotEnterpriseLocked"],
  }),
  // The member puts the ask off (task 1466ea8b): it closes, and the agent
  // asks again later.
  defineRoute<AskPostponeReq, NoContent>({
    opId: "asks.postpone",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/asks/:askId/postpone",
    auth: cap(["agent:converse", "api:send-message"], "memberScope"),
    tokenArea: { area: "asks", level: "write" },
    emits: [
      "ask_removed",
      "others_ask_removed",
      "log_entry",
      "interaction_added",
      "agent_updated",
    ],
    preconditions: ["officeNotEnterpriseLocked"],
  }),
  // The member acks a paged ask (task 74e8fc07): its alarm stops, and it
  // stays open.
  defineRoute<void, AskMemberWire>({
    opId: "asks.ack",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/asks/:askId/ack",
    auth: cap(["agent:converse", "api:send-message"], "memberScope"),
    tokenArea: { area: "asks", level: "write" },
    emits: ["ask_upserted", "others_ask_upserted"],
  }),
  // The member picks the ask's priority on its card (task a3c2da07); the ask
  // stays open and the agent is not told.
  defineRoute<AskSetPriorityReq, AskMemberWire>({
    opId: "asks.setPriority",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/asks/:askId/priority",
    auth: cap(["agent:converse", "api:send-message"], "memberScope"),
    tokenArea: { area: "asks", level: "write" },
    emits: ["ask_upserted", "others_ask_upserted"],
    preconditions: ["officeNotEnterpriseLocked"],
  }),
  // The member withdraws a simplify request the agent has not acted on yet;
  // the ask stays open.
  defineRoute<AskSimplifyReq, NoContent>({
    opId: "asks.simplifyUndo",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/asks/:askId/simplify/undo",
    auth: cap(["agent:converse", "api:send-message"], "memberScope"),
    tokenArea: { area: "asks", level: "write" },
    emits: [
      "ask_upserted",
      "others_ask_upserted",
      "log_entry",
      "interaction_added",
      "agent_updated",
    ],
    preconditions: ["officeNotEnterpriseLocked"],
  }),
  // The member the ask is for runs its action step (task e3d1bc63) through
  // the step's own route, as the caller. The click is the authorization.
  // A whatsapp-route or telegram-route step takes the picked chat as the
  // body, a discord-route step the picked place, a
  // member-os-user step the box account's password, or `seen` to close the
  // ask with no run once the member saw how the command ended; the other
  // kinds take none.
  defineRoute<
    | WhatsAppRouteStepRun
    | DiscordRouteStepRun
    | TelegramRouteStepRun
    | MemberOsUserStepRun
    | void,
    unknown
  >({
    opId: "asks.runAction",
    audit: {
      owner: "none",
      reason:
        "The dispatched route writes the audit row, with the ask id. A seen body dispatches nothing: it only closes the ask, which the ask history records.",
    },
    method: "POST",
    path: "/api/asks/:askId/action",
    auth: cap("agent:converse", "userScope"),
    tokenArea: { area: "asks", level: "write" },
    emits: ["agent_updated", "ask_removed", "others_ask_removed", "log_entry"],
  }),
  // The member runs one of the ask's commands (task c3b91695) in the agent's
  // terminal environment. The tap is the authorization: a signed-in member
  // only, who may use that agent's terminal panel. Answers 202 at the start;
  // the run's end comes as an ask_upserted, and a success of every command
  // closes the ask.
  defineRoute<AskRunCommandReq, AskCommandRun>({
    opId: "asks.runCommand",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/asks/:askId/run",
    auth: cap("terminal:use", "userScope"),
    tokenArea: { area: "asks", level: "write" },
    emits: ["ask_upserted", "others_ask_upserted"],
    preconditions: ["officeNotEnterpriseLocked"],
  }),
  // The member's answer to a computer prompt card (task 1557fc23,
  // server/computer-prompts.ts): it grants or denies an app on their own
  // computer, so user:self in user scope, a member's browser session only:
  // no agent, app, cron run or API token answers. Only the member the card
  // is for (404 for anyone else, an office owner included). 202: the card
  // closes when the companion says the prompt settled.
  defineRoute<AskComputerAnswerReq, NoContent>({
    opId: "asks.computerAnswer",
    audit: { owner: "executor", targets: resourceTargets },
    method: "POST",
    path: "/api/asks/:askId/computer-answer",
    auth: member(cap("user:self", "userScope")),
    tokenArea: { area: "asks", level: "write" },
    emits: [],
  }),
  // A file an ask references in place (a video or audio file), for the
  // member the ask is for.
  defineRoute<void, unknown>({
    opId: "asks.getFile",
    method: "GET",
    path: "/api/asks/:askId/files/:filename",
    query: ["download"],
    auth: cap(["agent:converse", "api:send-message"], "memberScope"),
    tokenArea: { area: "asks", level: "read" },
    emits: [],
  }),
];
