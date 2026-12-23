// Who answers an ask (row 18 of internal-docs/policy-core-design.md, task
// 00d83732 slice 18):
//
// - ask.see: who sees and answers an ask (askVisibleTo in server/ask-audience.ts);
//   use "sudo" adds the owner role (sudo-requests.ts answerable).
// - ask.ownerView: an office owner who sees and answers another member's
//   ask (askShownToOwnerAsOther). Its caller asks it only when ask.see
//   answered false, and a failure of ask.see is a failure here too: it never
//   shows an ask.
// - ask.name: who may open a sudo request (use "sudoOpener"), whom a sudo
//   request may name (use "sudo") and whom a secret request may name (use
//   "secret").
// - ask.answer: the pass-on card (use "passOn") and a copy of the member's
//   own value (use "copyFrom").
//
// server/ask-audience.ts, sudo-requests.ts and secret-requests.ts make the lookups
// and pass them here. Cedar decides the composition (rules/ask.cedar); the
// TS rules it replaced are frozen in server/test-support/asks-frozen.ts.

import {
  decide,
  POLICY_ENGINE_ERROR,
  POLICY_FACTS_INVALID,
  type DecisionAnswer,
  type PolicyFailure,
  type PolicyRequest,
} from "./core.ts";

export type AskSeeRequest = Extract<PolicyRequest, { action: "ask.see" }>;
export type AskOwnerViewRequest = Extract<
  PolicyRequest,
  { action: "ask.ownerView" }
>;
export type AskNameRequest = Extract<PolicyRequest, { action: "ask.name" }>;
export type AskAnswerRequest = Extract<PolicyRequest, { action: "ask.answer" }>;

// The kind of an ask's value request: "none" when it has none; a secret has
// no kind on disk; "other" is a kind of a later release, which loads by
// design (knownValueRequest, shared/types.ts) and no rule admits as a
// secret or a variable.
export type AskValueKind =
  | "none"
  | "secret"
  | "variable"
  | "mcp-server"
  | "discord-bot"
  | "pass-on"
  | "other";

const KNOWN_KINDS: ReadonlySet<string> = new Set([
  "variable",
  "mcp-server",
  "discord-bot",
  "pass-on",
]);

export function askValueKind(
  secret: { kind?: string } | undefined,
): AskValueKind {
  if (secret === undefined) return "none";
  if (secret.kind === undefined) return "secret";
  return KNOWN_KINDS.has(secret.kind) ? (secret.kind as AskValueKind) : "other";
}

// The ask as the rules read it (free: it is on the entry), and the lookups.
export interface AskSeeLookups {
  use: "see" | "sudo";
  userId: string | null;
  // askAgentId(entry) is not null.
  hasAgent: boolean;
  roomAsk: boolean;
  scope: "none" | "personal" | "office";
  kind: AskValueKind;
  answerUserId: string | undefined;
  ownerUserId: string | undefined;
  memberUserId: string | undefined;
  sudoAsk: boolean;
  app: boolean;
  // The audience's answer: false for a room-limited token.
  isOfficeOwner(userId: string): boolean;
  // The member's role (deps.isOfficeOwner), read only on "sudo".
  roleOwner(userId: string): boolean;
  // The agent's room, or null when the agent is gone.
  roomId(): string | null;
  canSeeRoom(userId: string, roomId: string): boolean;
  roomHidden(userId: string, roomId: string): boolean;
  // askMemberIds(entry) holds the user.
  isAskMember(userId: string): boolean;
  // The request's owner still manages the agent (task 8956535e).
  ownerManagesAgent(): boolean;
}

// The facts of ask.see and ask.ownerView. Lookup economy: no user reads
// nothing; no agent or no room reads no room answer; a room not seen reads
// nothing more; an office request reads only the owner and answer facts; a
// room ask reads only roomHidden; the member and manager facts only on the
// member path. isOfficeOwner is read whenever there is a user: ownerView
// needs it on every path. roleOwner only on "sudo".
export function loadAskSeeFacts(l: AskSeeLookups): AskSeeRequest {
  const userId = l.userId;
  const hasUser = userId !== null;
  const ownerSet = l.ownerUserId !== undefined;
  const answerUserSet = l.answerUserId !== undefined;
  const isSecretOwner = hasUser && ownerSet && l.ownerUserId === userId;
  const isRequestMember =
    hasUser && l.memberUserId !== undefined && l.memberUserId === userId;
  const isOfficeOwner = hasUser && l.isOfficeOwner(userId);
  const roomId = hasUser && l.hasAgent ? l.roomId() : null;
  const roomKnown = roomId !== null;
  const canSeeRoom = roomId !== null && l.canSeeRoom(userId!, roomId);
  const roomHidden =
    canSeeRoom && l.scope !== "office" && l.roomAsk
      ? l.roomHidden(userId!, roomId)
      : false;
  const memberPath = canSeeRoom && l.scope !== "office" && !l.roomAsk;
  const isAskMember = memberPath && l.isAskMember(userId!);
  const ownerManagesAgent =
    isAskMember &&
    ownerSet &&
    !isSecretOwner &&
    !isOfficeOwner &&
    (l.kind === "secret" || l.kind === "variable") &&
    isRequestMember &&
    l.ownerManagesAgent();
  return {
    action: "ask.see",
    principal: {
      hasUser,
      isOfficeOwner,
      roleOwner: l.use === "sudo" && hasUser && l.roleOwner(userId),
      isAskMember,
      isRequestMember,
      isSecretOwner,
    },
    resource: {
      use: l.use,
      hasAgent: l.hasAgent,
      roomKnown,
      canSeeRoom,
      roomAsk: l.roomAsk,
      roomHidden,
      scope: l.scope,
      answerUserSet,
      answerIsViewer: hasUser && answerUserSet && l.answerUserId === userId,
      ownerSet,
      kind: l.kind,
      ownerManagesAgent,
      sudoAsk: l.sudoAsk,
      isApp: !l.hasAgent && l.app,
    },
    context: {},
  };
}

function failureOf(answer: DecisionAnswer): PolicyFailure | null {
  return answer === POLICY_FACTS_INVALID || answer === POLICY_ENGINE_ERROR
    ? { failure: answer }
    : null;
}

function answerOf(answer: DecisionAnswer): boolean | PolicyFailure {
  return failureOf(answer) ?? answer === true;
}

// The answer of rules/ask.cedar: true, false or a failure of the policy
// core (policy_facts_invalid, policy_engine_error).
function allowed(
  req: AskSeeRequest | AskOwnerViewRequest | AskNameRequest | AskAnswerRequest,
): DecisionAnswer {
  const decision = decide(req);
  if (decision.allow) return true;
  if (
    decision.code === POLICY_FACTS_INVALID ||
    decision.code === POLICY_ENGINE_ERROR
  )
    return decision.code;
  return false;
}

// askVisibleTo's answer (use "see") or the sudo answerable's (use "sudo").
// A failure: the rules made no choice; a filter reads it as "not visible",
// an answer site answers it.
export function askSee(l: AskSeeLookups): boolean | PolicyFailure {
  return answerOf(allowed(loadAskSeeFacts(l)));
}

// How a viewer sees an ask, with one ask.see: "own" (ask.see admits it),
// "other" (ask.ownerView: an office owner's view of another member's) or
// "none". ask.ownerView runs only when ask.see said no, and a failure of
// either is the answer: a failure never shows an ask.
export function askView(
  l: Omit<AskSeeLookups, "use">,
): "own" | "other" | "none" | PolicyFailure {
  const facts = loadAskSeeFacts({ ...l, use: "see" });
  const seen = answerOf(allowed(facts));
  if (seen !== false) return seen === true ? "own" : seen;
  const shown = answerOf(allowed({ ...facts, action: "ask.ownerView" }));
  if (shown === false) return "none";
  return shown === true ? "other" : shown;
}

// askShownToOwnerAsOther's answer: askView's "other", or its failure.
export function askOwnerView(
  l: Omit<AskSeeLookups, "use">,
): boolean | PolicyFailure {
  const view = askView(l);
  return typeof view === "string" ? view === "other" : view;
}

// The facts of ask.name.
export type AskNameInput =
  | { use: "sudoOpener"; limited(): boolean }
  | { use: "sudo"; memberIsOfficeOwner(): boolean }
  | {
      use: "secret";
      answerSet: boolean;
      answerIsOwner: boolean;
      forManager: boolean;
      // Read only for a named answerer who is not the owner, when the
      // request is not for the manager (the old check's order).
      answerIsOfficeOwner(): boolean;
    };

export function loadAskNameFacts(input: AskNameInput): AskNameRequest {
  const none = {
    answerSet: false,
    answerIsOwner: false,
    isOfficeOwner: false,
    forManager: false,
  };
  if (input.use === "sudoOpener")
    return {
      action: "ask.name",
      principal: { limited: input.limited() },
      resource: { use: input.use, ...none },
      context: {},
    };
  if (input.use === "sudo")
    return {
      action: "ask.name",
      principal: { limited: false },
      resource: {
        use: input.use,
        ...none,
        isOfficeOwner: input.memberIsOfficeOwner(),
      },
      context: {},
    };
  const answerIsOwner = input.answerSet && input.answerIsOwner;
  return {
    action: "ask.name",
    principal: { limited: false },
    resource: {
      use: input.use,
      answerSet: input.answerSet,
      answerIsOwner,
      forManager: input.forManager,
      isOfficeOwner:
        input.answerSet &&
        !answerIsOwner &&
        !input.forManager &&
        input.answerIsOfficeOwner(),
    },
    context: {},
  };
}

// ask.name's answer: true, false (the old refusal of that site) or a
// failure (500 with the code).
export function askName(input: AskNameInput): boolean | PolicyFailure {
  return answerOf(allowed(loadAskNameFacts(input)));
}

// The facts of ask.answer.
export interface AskAnswerInput {
  use: "passOn" | "copyFrom";
  userId: string | null;
  human: boolean;
  // passOn: the request's owner; copyFrom: the scope's user.
  subjectUserId: string | null | undefined;
}

export function loadAskAnswerFacts(input: AskAnswerInput): AskAnswerRequest {
  const hasUser = input.userId !== null && input.userId !== "";
  const same =
    hasUser &&
    typeof input.subjectUserId === "string" &&
    input.subjectUserId !== "" &&
    input.subjectUserId === input.userId;
  return {
    action: "ask.answer",
    principal: { hasUser, human: input.human },
    resource: {
      use: input.use,
      isRequestOwner: input.use === "passOn" && same,
      isScopeUser: input.use === "copyFrom" && same,
    },
    context: {},
  };
}

// ask.answer's answer: true, false (403 forbidden at its site) or a
// failure (500 with the code).
export function askAnswer(input: AskAnswerInput): boolean | PolicyFailure {
  return answerOf(allowed(loadAskAnswerFacts(input)));
}
