// Ask handlers (internal-docs/asks-design.md).
//
// Agent routes (/api/agents/:id/asks...): the route guard proves the
// token's agent is :id, so an agent reaches only its own list. App routes
// (/api/app/asks...): an app opens asks in the name of its message target
// agent, and reaches only the asks its own registration opened. Member routes
// (/api/asks...): only a member askVisibleTo admits (the member the ask is
// for, or an owner for an office secret request), while that member can
// still reach the agent's room; anyone else gets the same 404 as an unknown
// id. An office owner also reads and answers other members' open asks
// (askShownToOwnerAsOther). A secret request is answered on its own routes
// (secret-requests.ts), never with a reply, a dismiss or a postpone.
//
// A reply, a dismiss or a postpone is a member message to the agent through
// the path a typed message takes, so it wakes or resumes the agent the same
// way and is refused only where a typed message would be. The ask closes after
// the message is accepted; a refused message leaves it open.
//
// The store emits the per-recipient events on commit, so these handlers never
// emit directly. LEAF over the executor, the store and shared types.

import type { ComputerPrompts } from "../../computer-prompts.ts";
import type {
  StepAsks,
  StepCheck,
  StepRoute,
  StepRun,
} from "../../step-asks.ts";
import type {
  MessagingAnswerInput,
  MessagingAppReplies,
} from "../../messaging/replies.ts";
import type { LogMessage } from "../../../shared/i18n/log-message.ts";
import {
  askRunLine,
  askRunNotice,
  askRunReply,
  type AskRunResult,
} from "../../ask-command-runner.ts";
import {
  isRunnableCommand,
  runSucceeded,
} from "../../../shared/runnable-command.ts";
import {
  ASK_HISTORY_LIMIT_DEFAULT,
  ASK_HISTORY_LIMIT_MAX,
  type AskHistory,
  type AskHistoryRecord,
  type AskLogRecord,
} from "../../ask-history.ts";
import {
  ok,
  created,
  fail,
  noContent,
  file,
  type HandlerErrorStatus,
  type RouteHandler,
  type RouteHandlerContext,
} from "../executor.ts";
import { randomUUID } from "crypto";
import { basename, extname } from "path";
import { downloadHeader, mimeTypeForFilename } from "../../mime-types.ts";
import { actsForAgent, type Identity } from "../../identity/index.ts";
import {
  RUN_NOT_YOURS,
  type CommandRunRefusal,
} from "../../identity/member-reach.ts";
import {
  ASK_DISMISSED_TEXT,
  ASK_POSTPONED_TEXT,
  ASK_SIMPLIFY_TEXT,
  ASK_TAGS,
  automateOffered,
  ASK_SIMPLIFY_UNDO_TEXT,
  isValidPriority,
  type AskCloseInput,
  type AskClosure,
  type AskCommandRun,
  type AskAnswerStep,
  type AskEntry,
  type AskEvent,
  type AskReadFile,
  type AskRuleSave,
  type AskStep,
  type InstructionsScope,
  type TaskPriority,
} from "../../../shared/types.ts";
import {
  MAX_READ_FILE_BYTES,
  readFileRefusal,
  TERMINAL_COMMAND_MAX_LEN,
  type CommandCheck,
  type EditFileCheck,
  type PathRefusal,
  type ReadFileCheck,
} from "../../affordance-checks.ts";
import type { AskReadFileCopy } from "../../agent-affordances.ts";
import type {
  AskAgentWire,
  AskClosedWire,
  AskEventWire,
  AskLogEventWire,
} from "../../../shared/contract-shapes.ts";
import type { UserSendAcceptance } from "../../internal-types.ts";
import type { PolicyFailure } from "../../policy/core.ts";
import { isPolicyFailure } from "../../policy/schedules.ts";
import {
  askAgentId,
  ASK_AFFORDANCE_KEYS,
  ASK_AFFORDANCES_MAX,
  ASK_MAX_OPEN_PER_AGENT,
  ASK_PAGES_MAX_OPEN_PER_SOURCE,
  ASK_PROMPT_MAX,
  ASK_RULE_LINE_MAX,
  type AskAffordanceEdit,
  type AskAffordances,
  checkOptions,
  checkRecommended,
  checkPromptField,
  type AskStore,
  ringsNobody,
} from "../../asks.ts";
import { AsksUnavailableError } from "../../ask-persistence.ts";
import {
  askAudienceFor,
  askMemberIds,
  askRoomAudience,
  askShownToOwnerAsOther,
  askVisibleTo,
  askVisibleToChecked,
  askViewFor,
  ASK_MEMBERS_MAX,
  askAutomateRule,
  instructionsLineFault,
  type AskAudienceDeps,
} from "../../ask-audience.ts";
import { askAgentWire, askMemberWire } from "../../ask-wire.ts";
import {
  AGENT_LINK_PREFIX,
  OFFICE_LINK_PATHS,
  ASK_LINK_PREFIX,
  askLinkFor,
  outsideLinkFor,
} from "../../../shared/office-links.ts";

export interface AsksDeps {
  store: AskStore;
  // Whether a sudo run of the agent holds its sudo requests (task
  // 43a28eed): from sudo's password check to the run's end, and a row a stop
  // left holds its own request until the boot's recover (task 5cb34bef).
  // The agent's withdraw of a sudo request waits for it.
  sudoRunInProgress?(agentId: string, requestId: string): boolean;
  // Computer prompt cards (task 1557fc23, server/computer-prompts.ts): the
  // member's answer. Absent: the route answers 404.
  computerPrompts?: Pick<ComputerPrompts, "answer">;
  // The agent withdrew a secret request (task 65bfe3a8): its pass-on cards
  // close with it.
  onSecretWithdrawn?(entry: AskEntry): void;
  // An ask an agent opened to a member is the agent writing first: a member
  // with a permission pack may then reply to it (agentManager.recordMemberHeardFrom).
  recordMemberHeardFrom?(userId: string, agentId: string): void;
  // The closed asks (task ff590b5e): getAsk falls back to them, and the
  // history route lists them.
  history: AskHistory;
  // The agent as it is now, or null when it is gone.
  agent(agentId: string): {
    roomId: string;
    managerUserId: string | null;
    sessionId?: string | null;
  } | null;
  // The calling app as it is now: its registration time, its owner and the
  // agent its messages go to (the configured target, else its creator; null
  // when it has neither). Null when the app is gone.
  app(appName: string): {
    createdAt: number;
    ownerUserId: string | null;
    targetAgentId: string | null;
  } | null;
  // A member by username (case-insensitive), or null.
  memberByName(name: string): { id: string; name: string } | null;
  // A member's username, or null when the record is gone.
  memberName(userId: string): string | null;
  // Whether a member can reach a room.
  memberCanSeeRoom(userId: string, roomId: string): boolean;
  // Whether a member hides a room from their view (task 9461c464).
  memberRoomHidden(userId: string, roomId: string): boolean;
  // Who may save an ask's suggested rule (task 4898c572), for the member
  // wire (AskAudienceDeps.canWriteInstructions). Absent: nobody.
  canWriteInstructions?: AskAudienceDeps["canWriteInstructions"];
  // Every member who reaches a room.
  roomMemberIds(roomId: string): string[];
  isOfficeOwner(userId: string): boolean;
  // Whether the caller can read the agent's logs (logSearchAccess): the reach
  // of asks.get, a read of any agent's ask by its id.
  canReadAgentLogs(identity: Identity, agentId: string): boolean;
  // Step asks (task c71cb60f): the check of a create's or an edit's `step`,
  // and whether an open ask's step is done.
  steps: Pick<StepAsks, "check" | "isStepDone">;
  // The action of a step the member runs from the card (task e3d1bc63): the
  // step's route now (or why it cannot run: its target is gone), null for a
  // step with a link, and its in-process run through the executor as the
  // caller. Absent in leaf tests: no step runs.
  stepRuns?: {
    // `memberUserId`: the member the ask is for, who runs it;
    // `callerSessionIdHash` their session, which a sign-out ends last;
    // `pick` the body of the Apply (the chat of a whatsapp-route step).
    routeOf(
      step: AskStep,
      memberUserId: string,
      callerSessionIdHash?: string,
      pick?: unknown,
    ): StepRun | null;
    // Closes the ask of a done step whose result the member saw (task
    // 34574d6e), or why not. Absent in leaf tests: no ask is held.
    closeSeen?: StepAsks["closeSeen"];
    dispatch(
      identity: Identity,
      route: StepRoute,
      // `resolveAgain` the Run request's credential read again, so a
      // sign-out while the route waits applies.
      opts: {
        askId: string;
        callerSessionIdHash?: string;
        resolveAgain: () => Identity | null;
      },
    ): Promise<{ status: number; body: unknown }>;
  };
  // The member's Run of an ask's command (task c3b91695). Absent in leaf
  // tests that do not run commands: the route answers 409 not_runnable.
  commandRuns?: {
    // Why the caller may not run the agent's commands now, or null:
    // terminal_forbidden where the terminal panel would refuse the caller
    // (a member pack, an agent the caller cannot see), member_reach for a
    // member with their own OS user on an agent that is not theirs
    // (server/identity/member-reach.ts), agent_limited for an
    // agent below Standard access.
    refusal(identity: Identity, agentId: string): CommandRunRefusal | null;
    // Starts the command in the agent's terminal environment; rejects when
    // it cannot start.
    start(
      agentId: string,
      command: string,
    ): Promise<{ done: Promise<AskRunResult> }>;
    // An office notice to the agent from the member who ran the command, as
    // a sudo run's result is told, and `line` in the agent's chat.
    notify(
      agentId: string,
      text: string,
      from: { askId: string; memberUserId: string; line: LogMessage },
    ): void;
    now(): number;
  };
  // An ask's chat affordances: the chat's checks, paths against the agent's
  // cwd, and the copy of a read file. Null when the agent is gone.
  affordances: {
    checkCommand(raw: string): CommandCheck;
    probeEditFile(
      agentId: string,
      rawPath: string,
    ): Promise<EditFileCheck | null>;
    probeReadFile(
      agentId: string,
      rawPath: string,
      opts?: { capped?: boolean },
    ): Promise<ReadFileCheck | null>;
    copyReadFile(
      agentId: string,
      absPath: string,
    ): Promise<AskReadFileCopy | null>;
    // A file the ask references in place, served as the host of the
    // agent's manager reads it: the office's file response for an office
    // agent, the runner's stream for an isolated member's. Null when the
    // agent is gone.
    serveInPlace(
      agentId: string,
      path: string,
      contentType: string,
      headers: Record<string, string>,
      req: Request,
    ): Promise<HandlerResult | null>;
  };
  // A file in the agent's files dir (an ask's copy), or null when it is
  // gone. getFilePath owns path traversal.
  filePath(agentId: string, filename: string): string | null;
  // The served file's headers, as agents.getFile sends them.
  contentTypeFor(filename: string): string;
  untrustedFileHeaders(): Record<string, string>;
  // Deliver the member's message to the agent, carrying the ask. Resolves
  // at the acceptance decision, as a typed member message does.
  deliver(
    identity: Identity,
    entry: AskEntry,
    text: string,
    opts: {
      dismissed: boolean;
      // A simplify request: the ask stays open.
      simplify?: boolean;
      // The member withdrew a simplify request: the ask stays open.
      simplifyUndone?: boolean;
      // The member put the ask off (task 1466ea8b): it closes.
      postponed?: boolean;
      device: string | undefined;
      // "... and automate" (task 33891b5b): the member's words for the rule.
      automate?: string;
      // The rule stage (task 1b4dfa91): a rewrite request for a change of
      // this proposed line, or a dismiss that does not want the rule.
      ruleChange?: string;
      ruleDeclined?: boolean;
      // The agent's suggested rule, saved before this answer (task 4898c572).
      ruleSaved?: { scope: InstructionsScope; line: string };
      // The ask's answering mark (task 3d7c839e): rides on the AskRef.
      answerId?: string;
      // The answerer as they are now (the request's credential read again,
      // when there is a request), or the refusal when they may no longer
      // answer the ask (its audience, read live). A token's answer waits for
      // the token store lock: it is read there, right before the send.
      answererNow: () =>
        | { ok: true; identity: Identity }
        | Extract<UserSendAcceptance, { ok: false }>;
    },
  ): Promise<UserSendAcceptance>;
  // Whether the answer `answerId` to the ask reached the agent: its chat or
  // queue carries it (agentManager.askAnswerReached, task 3d7c839e). Read
  // when a delivery throws. Stub signature from the reviewer; the worker
  // owns the wiring.
  askAnswerReached?(agentId: string, askId: string, answerId: string): boolean;
  // Messaging reply drafts (WhatsApp, task d03a61d8; Discord, task
  // 7fd44c30): only the route's member, signed in, answers one, and a Send
  // answer sends it before the agent is told. Absent in leaf tests.
  messaging?: Pick<MessagingAppReplies, "answer">;
}

type HandlerResult = Awaited<ReturnType<RouteHandler>>;

const COMMAND_REFUSALS: Record<
  Exclude<CommandCheck, { ok: true }>["kind"],
  string
> = {
  empty: "a command must not be empty",
  too_long: `a command must be at most ${TERMINAL_COMMAND_MAX_LEN} characters`,
  multi_line: "a command must be one line; join steps with && or ;",
  control_byte: "a command must not contain control characters other than Tab",
};

// A video or audio file in an ask is referenced where it is, not copied, and
// has no size cap; any other read file is copied.
const referencedInPlace = (path: string) =>
  /^(video|audio)\//.test(mimeTypeForFilename(basename(path)));

// An ask's refused path as an HTTP error (readFileRefusal).
function pathRefused(
  refusal: Pick<PathRefusal, "kind" | "path" | "size" | "message">,
  code: "invalid_edit_file" | "invalid_read_file",
): HandlerResult {
  const r = readFileRefusal(refusal, code, "ask");
  return fail(r.status, r.code, r.error);
}

// The query of the history route (filter `member`) or the log route (filter
// `askId`), or null when it is refused: only that filter, before and limit,
// the numbers as whole numbers, limit 1 to ASK_HISTORY_LIMIT_MAX.
function parsePageQuery(
  query: URLSearchParams,
  filterKey: "member" | "askId",
): { filter?: string; before?: number; limit: number } | null {
  const out: { filter?: string; before?: number; limit: number } = {
    limit: ASK_HISTORY_LIMIT_DEFAULT,
  };
  for (const key of query.keys())
    if (key !== filterKey && key !== "before" && key !== "limit") return null;
  const filter = query.get(filterKey);
  if (filter !== null) out.filter = filter;
  for (const key of ["before", "limit"] as const) {
    const value = query.get(key);
    if (value === null) continue;
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))
      return null;
    out[key] = Number(value);
  }
  if (out.limit < 1 || out.limit > ASK_HISTORY_LIMIT_MAX) return null;
  return out;
}

function guarded(handler: RouteHandler): RouteHandler {
  return async (ctx) => {
    try {
      return await handler(ctx);
    } catch (err) {
      if (err instanceof AsksUnavailableError)
        return fail(500, "asks_unavailable", err.message);
      throw err;
    }
  };
}

// The refusals of a token's ask answer inside the token store lock
// (answererNow).
const NO_OPEN_ASK = {
  ok: false,
  status: 404,
  code: "not_found",
  message: "No such open ask.",
} as const satisfies UserSendAcceptance;

const internalSendRefusal = {
  ok: false,
  status: 500,
  code: "internal",
  message: "internal",
} as const satisfies UserSendAcceptance;

// A route refusal as a send's refusal, its status, code and message kept.
function sendRefusalOf(
  refusal: HandlerResult,
): Extract<UserSendAcceptance, { ok: false }> {
  if (refusal.kind !== "error") return internalSendRefusal;
  switch (refusal.status) {
    case 401:
    case 403:
    case 404:
    case 409:
    case 429:
    case 500:
      return {
        ok: false,
        status: refusal.status,
        code: refusal.code,
        message: refusal.message ?? "",
        ...(refusal.detail ? { detail: refusal.detail } : {}),
      };
    default:
      return internalSendRefusal;
  }
}

// Who reads an ask_busy refusal of a change to an ask (task 41d23a98).
export type AnswerOnItsWayReader = "agent" | "app" | "member";

// A change to an ask (an edit, a delete, a page's resolve) while a member's
// answer is on its way: the answer reaches the agent and closes the ask.
export function askBusyRefusal(reader: AnswerOnItsWayReader): HandlerResult {
  return fail(
    409,
    "ask_busy",
    reader === "agent"
      ? "A member's answer to this ask is on its way to you. Read it before you change the ask."
      : reader === "app"
        ? "A member's answer to this ask is being sent to its agent."
        : "An answer to this ask is being sent.",
  );
}

// What the ask routes share, made once per askHandlers call: the reads of an
// ask as each caller may see it, its wire rows, the refusals, and the two sets
// that hold what is in flight (`delivering`, `running`).
function askHandlerContext(deps: AsksDeps) {
  const { store } = deps;
  // Answers in flight, so a second click (or a second browser) cannot send
  // the message twice. The store keeps the set: the pager's raise and
  // resolve read it too (task 41d23a98).
  const delivering = {
    has: (id: string) => store.answering(id),
    add: (id: string) => void store.beginAnswer(id),
    delete: (id: string) => store.endAnswer(id),
  };

  const wire = (entry: AskEntry): AskAgentWire =>
    askAgentWire(entry, (userId) => deps.memberName(userId), audience);
  // A member named as they are now, null when there is none or they are gone.
  const byName = (userId: string | undefined) =>
    userId === undefined ? null : deps.memberName(userId);
  // A member's edit names them; an agent's or an app's has no `by`.
  const editedWire = ({
    byUserId,
    ...rest
  }: Extract<AskEvent, { kind: "edited" }>): AskEventWire =>
    byUserId === undefined ? rest : { ...rest, by: byName(byUserId) };
  const eventWire = (event: AskEvent): AskEventWire =>
    event.kind === "answered"
      ? {
          kind: event.kind,
          at: event.at,
          by: byName(event.byUserId),
          outcome: event.outcome,
          ...(event.answer !== undefined ? { answer: event.answer } : {}),
          automate: event.automate,
        }
      : event.kind === "edited"
        ? editedWire(event)
        : event.kind === "simplify_requested" ||
            event.kind === "simplify_withdrawn" ||
            event.kind === "acked" ||
            event.kind === "reopened"
          ? {
              kind: event.kind,
              at: event.at,
              by: byName(event.byUserId),
              ...(event.kind === "simplify_requested" &&
              event.text !== undefined
                ? { text: event.text }
                : {}),
              ...(event.kind === "simplify_requested" &&
              event.automate !== undefined
                ? { automate: event.automate }
                : {}),
            }
          : event;
  // A closed ask: who answered is named as they are now, null when gone.
  const closedWire = ({
    entry,
    closure,
    events,
  }: AskHistoryRecord): AskClosedWire => {
    const { byUserId, ...rest } = closure;
    return {
      ...wire(entry),
      closed: { ...rest, by: byName(byUserId) },
      events: events.map(eventWire),
    };
  };
  // An entry of the agent's ask log, its members named as closedWire does.
  const logWire = ({ seq, askId, event }: AskLogRecord): AskLogEventWire => {
    if (event.kind !== "closed") return { seq, askId, ...eventWire(event) };
    const { byUserId, ...rest } = event;
    return { seq, askId, ...rest, by: byName(byUserId) };
  };

  const audience: AskAudienceDeps = {
    isOfficeOwner: (userId) => deps.isOfficeOwner(userId),
    agentRoomId: (agentId) => deps.agent(agentId)?.roomId ?? null,
    canSeeRoom: (userId, roomId) => deps.memberCanSeeRoom(userId, roomId),
    roomHidden: (userId, roomId) => deps.memberRoomHidden(userId, roomId),
    roomMemberIds: (roomId) => deps.roomMemberIds(roomId),
    agentManagerId: (agentId) => {
      const agent = deps.agent(agentId);
      return agent ? agent.managerUserId : undefined;
    },
    ...(deps.canWriteInstructions
      ? { canWriteInstructions: deps.canWriteInstructions }
      : {}),
  };
  const audienceFor = (identity: Identity) =>
    askAudienceFor(audience, identity);

  // The agent's own open entry, or null.
  const own = (agentId: string, id: string): AskEntry | null => {
    const entry = store.get(id);
    return entry && entry.agentId === agentId ? entry : null;
  };

  // An ask by its id, open or else closed (task ff590b5e), as agents.getAsk
  // and asks.get return it. With agentId, only that agent's.
  const read = (
    id: string,
    agentId?: string,
  ): AskAgentWire | AskClosedWire | null => {
    const entry = agentId === undefined ? store.get(id) : own(agentId, id);
    if (entry) return wire(entry);
    const closed =
      agentId === undefined
        ? deps.history.getById(id)
        : deps.history.get(agentId, id);
    return closed ? closedWire(closed) : null;
  };

  // An open entry the caller may read and answer: their own while they can
  // still reach the agent (askVisibleTo), or another member's for an office
  // owner (askShownToOwnerAsOther). A failure of the policy core is its own
  // answer: each caller answers it with a 500 (task 00d83732 slice 18).
  const readableBy = (
    identity: Identity,
    id: string,
  ): AskEntry | null | PolicyFailure => {
    const entry = store.get(id);
    if (!entry) return null;
    const view = askViewFor(entry, identity.userId, audienceFor(identity));
    if (isPolicyFailure(view)) return view;
    return view === "none" ? null : entry;
  };

  // A failure of the policy core at an answer site.
  const unchecked = (f: PolicyFailure) =>
    fail(500, f.failure, "Isomux could not check the ask");

  // A read file the ask references in place, probed again: it can be gone or
  // replaced since the ask was made. Served as agents.getFile serves a copy.
  // Null when the probe refuses it.
  const serveReference = async (
    entry: AskEntry,
    ref: AskReadFile,
    query: URLSearchParams,
    req: Request,
  ): Promise<HandlerResult | null> => {
    if (ref.path === undefined) return null;
    const probe = await deps.affordances.probeReadFile(
      entry.agentId,
      ref.path,
      { capped: false },
    );
    if (!probe?.ok) return null;
    return deps.affordances.serveInPlace(
      entry.agentId,
      probe.path,
      deps.contentTypeFor(ref.filename),
      {
        ...deps.untrustedFileHeaders(),
        ...downloadHeader(query, ref.filename),
      },
      req,
    );
  };

  // "... and automate" in the same ask (task 1b4dfa91). At the rule stage
  // the member has answered and only the rule is open.
  const atRuleStage = (entry: AskEntry) =>
    entry.automateRequest?.answer !== undefined;
  // After the agent has the answer: the ask stays open for its rule. A
  // failed write is logged, as in close: a retry would send it twice.
  // Who answered and their words, for the closed ask's record. A bare
  // dismiss or postpone has no words.
  const answeredBy = (identity: Identity, text: string | undefined) => ({
    ...(identity.userId ? { byUserId: identity.userId } : {}),
    ...(text !== undefined ? { answer: text } : {}),
  });

  const notFound = () => fail(404, "not_found", "No such open ask.");
  // An answer to an ask that is gone: a member it was for, whom another
  // member's answer beat, hears who answered (409 ask_closed); anyone else,
  // and the member who closed it, gets the 404 of an unknown id.
  const closedOrNotFound = (identity: Identity, askId: string) => {
    const userId = identity.userId;
    if (!userId) return notFound();
    let closure: AskClosure | null = null;
    try {
      const record = deps.history.getById(askId);
      if (record && deps.history.members(askId).includes(userId))
        closure = record.closure;
    } catch (err) {
      console.error(`[asks] ${askId}: could not read the history:`, err);
    }
    if (!closure?.byUserId || closure.byUserId === userId) return notFound();
    const by = byName(closure.byUserId);
    return by === null
      ? notFound()
      : fail(409, "ask_closed", `${by} answered this ask first.`, { by });
  };
  const invalidPriority = () =>
    fail(422, "invalid_priority", "priority must be one of P0, P1, P2, P3, P4");
  const secretRequest = (message: string) =>
    fail(409, "secret_request", message);
  const sudoRequest = (message: string) => fail(409, "sudo_request", message);
  // A computer prompt card (task 1557fc23): only its own answer route
  // answers it, and only the office changes or closes it.
  const computerPrompt = () =>
    fail(
      409,
      "computer_prompt",
      "This ask is a computer prompt card: only its member answers it, with its own buttons.",
    );
  const AUTOMATE_SCOPES: readonly string[] = ["agent", "room", "member"];
  // A refused step route, answered as its own route answered.
  const dispatchFailure = (res: { status: number; body: unknown }) => {
    const error =
      (res.body as { error?: Record<string, unknown> } | null)?.error ?? {};
    const { code, message, ...detail } = error;
    return fail(
      res.status as HandlerErrorStatus,
      typeof code === "string" ? code : "action_failed",
      typeof message === "string" ? message : undefined,
      Object.keys(detail).length > 0 ? detail : undefined,
    );
  };

  // An edit or delete while a member's answer is being sent (task
  // 41d23a98): the answer reaches the agent, and closes the ask.
  const answerOnItsWay = (reader: AnswerOnItsWayReader = "agent") =>
    askBusyRefusal(reader);

  const messagingDraft = (message = "Answer Send or Don't send.") =>
    fail(409, "messaging_draft", message);

  // Action steps in flight, so a second Apply (or a second browser) cannot
  // run the change twice, and an edit cannot replace the step under a run.
  const running = new Set<string>();

  return {
    delivering,
    wire,
    closedWire,
    logWire,
    audience,
    audienceFor,
    own,
    read,
    readableBy,
    unchecked,
    serveReference,
    atRuleStage,
    answeredBy,
    notFound,
    closedOrNotFound,
    invalidPriority,
    secretRequest,
    sudoRequest,
    computerPrompt,
    AUTOMATE_SCOPES,
    dispatchFailure,
    answerOnItsWay,
    messagingDraft,
    running,
  };
}

type AskHandlerContext = ReturnType<typeof askHandlerContext>;

// What a member does with an ask: a reply, a dismiss, a postpone, a rewrite, an
// ack and a priority, and the one way an answer reaches the agent (sendAnswer).
function askAnswers(deps: AsksDeps, context: AskHandlerContext) {
  const { store } = deps;
  const {
    delivering,
    audience,
    audienceFor,
    readableBy,
    unchecked,
    atRuleStage,
    answeredBy,
    notFound,
    closedOrNotFound,
    invalidPriority,
    secretRequest,
    sudoRequest,
    computerPrompt,
    AUTOMATE_SCOPES,
    dispatchFailure,
    messagingDraft,
  } = context;

  // The member's automate words, for the message and the record, when sent.
  const automateOf = (automate: string | undefined) =>
    automate !== undefined ? { automate } : {};
  // The saved suggested rule, for the message (task 4898c572).
  const ruleSavedOf = (rule: AskRuleSave | undefined) =>
    rule ? { ruleSaved: { scope: rule.scope, line: rule.line } } : {};
  const answered = () =>
    fail(409, "answered", "This ask is answered; only its rule is open.");
  // The words an answer goes with: sent now, or kept from a "Rewrite and
  // automate" that waited for this answer.
  const automateFor = (entry: AskEntry, sent: string | undefined) =>
    sent ?? entry.automateRequest?.words;
  const byUser = (identity: Identity) =>
    identity.userId ? { byUserId: identity.userId } : {};

  // A reply, dismiss or postpone closes the ask once the agent has it; with
  // "... and automate" (`words`) the ask stays open at its rule stage.
  const answerStep = (
    identity: Identity,
    outcome: "replied" | "dismissed" | "postponed",
    text: string | undefined,
    words: string | undefined,
    // The suggested rule saved with the answer (task 4898c572).
    rule?: string,
  ): AskAnswerStep =>
    words !== undefined
      ? {
          kind: "automate",
          ...byUser(identity),
          words,
          answer: { outcome, ...(text !== undefined ? { text } : {}) },
        }
      : {
          kind: "close",
          how: {
            outcome,
            ...answeredBy(identity, text),
            ...(rule !== undefined ? { rule } : {}),
          },
        };

  // The checks every answer shares: the body's device and text, the open
  // ask the caller may answer, not a secret request, not already being
  // answered. A reply needs text; a dismiss or a postpone may
  // carry the member's note, and a blank one counts as none; a rewrite
  // request may carry what to change, as a note but bounded; a bare simplify
  // request takes none.
  const answerable = (
    ctx: Parameters<RouteHandler>[0],
    textRule: "required" | "note" | "rewrite" | "none",
    // A dismiss: the one answer an ask with no agent takes.
    dismiss = false,
  ):
    | {
        ok: true;
        entry: AskEntry;
        text?: string;
        device?: string;
        automate?: string;
        rule?: AskRuleSave;
      }
    | { ok: false; result: HandlerResult } => {
    const refuse = (result: HandlerResult) => ({ ok: false as const, result });
    const body = (ctx.body ?? {}) as Record<string, unknown>;
    if (body.device !== undefined && typeof body.device !== "string")
      return refuse(fail(422, "invalid_request", "device must be a string"));
    if (body.updatedAt !== undefined && typeof body.updatedAt !== "number")
      return refuse(
        fail(400, "invalid_updated_at", "updatedAt must be a number"),
      );
    if (body.device !== undefined && ctx.identity.scope !== "user")
      return refuse(
        fail(
          400,
          "api_attribution_not_supported",
          "device is supported only for browser senders.",
        ),
      );
    let text: string | undefined;
    if (textRule === "none") {
      if (body.text !== undefined)
        return refuse(fail(400, "invalid_text", "simplify takes no text"));
    } else if (textRule === "required") {
      if (typeof body.text !== "string" || body.text.trim().length === 0)
        return refuse(fail(400, "invalid_text", "text is required"));
      text = body.text;
    } else if (body.text !== undefined) {
      if (typeof body.text !== "string")
        return refuse(fail(400, "invalid_text", "text must be a string"));
      if (textRule === "rewrite" && body.text.length > ASK_PROMPT_MAX)
        return refuse(
          fail(
            400,
            "invalid_text",
            `text must be at most ${ASK_PROMPT_MAX} characters`,
          ),
        );
      if (body.text.trim().length > 0) text = body.text;
    }
    // "... and automate" (task 33891b5b): the member's words for the rule,
    // "" for the agent to propose it.
    const automate = body.automate;
    if (
      automate !== undefined &&
      (typeof automate !== "string" || automate.length > ASK_PROMPT_MAX)
    )
      return refuse(
        fail(
          400,
          "invalid_automate",
          `automate must be a string of at most ${ASK_PROMPT_MAX} characters`,
        ),
      );
    // A bare simplify request and its withdrawal answer nothing to automate.
    if (textRule === "none" && automate !== undefined)
      return refuse(
        fail(400, "invalid_automate", "simplify takes no automate"),
      );
    // The agent's suggested rule, saved with a reply, dismiss or postpone
    // (task 4898c572): never with a rewrite or automate's own rule.
    const rule = body.rule;
    if (rule !== undefined) {
      if (textRule === "rewrite" || textRule === "none")
        return refuse(
          fail(
            400,
            "invalid_rule",
            "only a reply, dismiss or postpone saves a rule",
          ),
        );
      if (automate !== undefined)
        return refuse(
          fail(400, "invalid_rule", "send rule or automate, not both"),
        );
      if (!isRuleSave(rule))
        return refuse(
          fail(
            400,
            "invalid_rule",
            "rule is {scope, targetId, line} as the card showed it",
          ),
        );
    }
    const entry = readableBy(ctx.identity, ctx.params.askId);
    if (isPolicyFailure(entry)) return refuse(unchecked(entry));
    if (!entry) return refuse(closedOrNotFound(ctx.identity, ctx.params.askId));
    if (entry.computer) return refuse(computerPrompt());
    // Before any other refusal of the ask, so every route answers it alike.
    // A draft the caller may not answer stays a 404 below.
    if (
      automate !== undefined &&
      !automateOffered(entry) &&
      !(entry.messaging && !draftAnswerer(ctx.identity, entry))
    )
      return refuse(
        fail(
          409,
          "automate_not_offered",
          "The agent cannot decide asks like this one alone: answer without automate.",
        ),
      );
    // A suggested rule goes only where automate may (task 4898c572).
    if (
      rule !== undefined &&
      (!automateOffered(entry) || atRuleStage(entry)) &&
      !(entry.messaging && !draftAnswerer(ctx.identity, entry))
    )
      return refuse(
        fail(
          409,
          "automate_not_offered",
          "This ask takes no rule: answer without it.",
        ),
      );
    // The rule stage (task 1b4dfa91) asks for no second rule.
    if (automate !== undefined && atRuleStage(entry))
      return refuse(
        fail(
          409,
          "automate_not_offered",
          "This ask is answered; only its rule is open.",
        ),
      );
    // A secret request is answered with its masked form only: a reply would
    // carry what the member typed into the chat and to the agent.
    if (entry.secret)
      return refuse(
        secretRequest(
          "This ask is a secret request. Save or decline it instead.",
        ),
      );
    if (entry.sudo)
      return refuse(
        sudoRequest("This ask is a sudo request. Run or decline it instead."),
      );
    // A reply draft to a messaging contact (task d03a61d8): only the row's
    // member, from the office, answers it. No agent, owner, app, schedule or API token
    // can make the tap that sends a message from the member's phone.
    if (entry.messaging && !draftAnswerer(ctx.identity, entry))
      return refuse(notFound());
    // An ask with no agent (task 74e8fc07): nobody reads an answer.
    if (askAgentId(entry) === null && !dismiss)
      return refuse(
        fail(
          409,
          "no_agent",
          "No agent reads answers to this ask. Ack or dismiss it.",
        ),
      );
    // The version the member's card showed (task 41d23a98): an answer to an
    // older text never goes with the new one. The Inbox holds an answer
    // before it posts it, and its Undo line hides the card meanwhile.
    if (body.updatedAt !== undefined && body.updatedAt !== entry.updatedAt)
      return refuse(
        fail(
          409,
          "ask_changed",
          "This ask changed before your answer was sent. Read it again.",
        ),
      );
    if (delivering.has(entry.id))
      return refuse(
        fail(409, "ask_busy", "An answer to this ask is being sent."),
      );
    return {
      ok: true,
      entry,
      text,
      device: body.device,
      ...(typeof automate === "string" ? { automate } : {}),
      ...(rule !== undefined ? { rule } : {}),
    };
  };
  const isRuleSave = (rule: unknown): rule is AskRuleSave => {
    if (typeof rule !== "object" || rule === null || Array.isArray(rule))
      return false;
    const r = rule as Record<string, unknown>;
    return (
      AUTOMATE_SCOPES.includes(r.scope as string) &&
      typeof r.targetId === "string" &&
      r.targetId !== "" &&
      typeof r.line === "string"
    );
  };

  // The suggested rule of an answer (task 4898c572), checked against the
  // ask now: the card's must be askAutomateRule's, else 409 rule_changed and
  // the ask goes out again, so the card redraws (its target or savers read
  // live state no push follows).
  const ruleNow = (entry: AskEntry, rule: AskRuleSave | undefined) => {
    if (rule === undefined) return null;
    const now = askAutomateRule(entry, audience);
    if (
      now !== null &&
      now.scope === rule.scope &&
      now.targetId === rule.targetId &&
      now.line === rule.line
    )
      return null;
    store.republish(entry.id);
    return fail(
      409,
      "rule_changed",
      "The suggested rule changed. Read the ask again.",
    );
  };

  // Save the suggested rule as the member (task 4898c572), through the
  // instructions-line step's own path: no write when the instructions hold
  // the line; else the step's PUT, run as the caller as the card's Apply
  // runs it. The refusal, or null once the line is in the instructions.
  const saveRule = async (
    ctx: Parameters<RouteHandler>[0],
    entry: AskEntry,
    rule: AskRuleSave,
  ): Promise<HandlerResult | null> => {
    const step: AskStep = {
      kind: "instructions-line",
      scope: rule.scope,
      line: rule.line,
      targetId: rule.targetId,
    };
    if (await deps.steps.isStepDone({ ...entry, step })) return null;
    const runs = deps.stepRuns;
    const run = runs?.routeOf(
      step,
      ctx.identity.userId ?? entry.memberUserId ?? "",
      ctx.callerSessionIdHash,
      { scope: rule.scope, line: rule.line },
    );
    if (!runs || !run)
      return fail(409, "not_runnable", "This office cannot save the rule.");
    if (!run.ok) return fail(run.status, run.code, run.message);
    for (const route of run.routes) {
      const res = await runs.dispatch(ctx.identity, route, {
        askId: entry.id,
        callerSessionIdHash: ctx.callerSessionIdHash,
        resolveAgain: ctx.resolveAgain ?? (() => null),
      });
      if (res.status >= 400) return dispatchFailure(res);
    }
    return null;
  };
  // Whether the caller answers a messaging draft: the row's member, signed
  // in.
  const draftAnswerer = (identity: Identity, entry: AskEntry) =>
    identity.scope === "user" &&
    identity.userId !== null &&
    identity.userId === entry.memberUserId;

  // Close an answered ask with no agent: no message goes, so there is no
  // mark (sendAnswer). A failed write is logged and the entry stays open.
  const close = (entry: AskEntry, how: AskCloseInput) => {
    try {
      store.remove(entry.id, how);
    } catch (err) {
      console.error(
        `[asks] ${entry.id} was answered but could not be closed:`,
        err,
      );
    }
  };

  // Deliver an answer with its mark (task 3d7c839e). The store writes the
  // mark before the delivery, with `then`, the change the answer makes once
  // the agent has it; a server stop in between leaves the mark for the
  // boot to settle from the agent's chat and queue. Accepted: the store
  // runs `then`. Refused: the mark goes. A failed write of the mark sends
  // nothing; a failed write after the delivery is logged and the ask stays
  // busy until the boot (a retry would send the answer twice). A delivery
  // that throws is settled from what the agent has now.
  const sendAnswer = async (
    identity: Identity,
    entry: AskEntry,
    text: string,
    opts: Omit<Parameters<AsksDeps["deliver"]>[3], "answerId" | "answererNow">,
    then: AskAnswerStep,
    // The answering request's authorizeAgain; none for an answer made after
    // the request (a command run's reply).
    again?: RouteHandlerContext["authorizeAgain"],
  ): Promise<UserSendAcceptance> => {
    let answerId: string | null;
    try {
      answerId = store.sendingAnswer(entry.id, then);
    } catch (err) {
      console.error(
        `[asks] ${entry.id}: the answer was not sent, its mark could not be written:`,
        err,
      );
      return {
        ok: false,
        status: 500,
        code: "asks_unavailable",
        message: new AsksUnavailableError().message,
      };
    }
    if (answerId === null) return NO_OPEN_ASK;
    const settle = (reached: boolean) => {
      try {
        if (reached) store.settleAnswer(entry.id, answerId);
        else store.dropAnswer(entry.id, answerId);
      } catch (err) {
        console.error(
          reached
            ? `[asks] ${entry.id} was answered but could not be closed:`
            : `[asks] ${entry.id}: a refused answer's mark could not be cleared:`,
          err,
        );
      }
    };
    let result: UserSendAcceptance;
    try {
      result = await deps.deliver(identity, entry, text, {
        ...opts,
        answerId,
        answererNow: () => {
          let answerer = identity;
          if (again) {
            const now = again();
            if ("refusal" in now) return sendRefusalOf(now.refusal);
            answerer = now.identity;
          }
          // A policy core failure is its own answer, as at every answer site.
          const readable = readableBy(answerer, entry.id);
          if (isPolicyFailure(readable))
            return sendRefusalOf(unchecked(readable));
          if (readable === null) return NO_OPEN_ASK;
          return { ok: true, identity: answerer };
        },
      });
    } catch (err) {
      // Without a way to look, the mark waits for the boot.
      const reached = deps.askAnswerReached?.(
        entry.agentId,
        entry.id,
        answerId,
      );
      if (reached !== undefined) settle(reached);
      throw err;
    }
    settle(result.ok);
    return result;
  };

  // A Send whose reply went out, but whose agent could not be told (task
  // 8f46c893): the member hears that the reply went out. The ask as it is
  // now decides the rest: gone means the agent has the answer; open with no
  // answering mark takes a second Send, which tells the agent and sends
  // nothing more; a mark left behind (or a store that cannot be read) waits
  // for the boot, so the member is not told to Send again.
  const sentNotTold = (
    id: string,
    status: HandlerErrorStatus,
    reason?: string,
  ): HandlerResult => {
    let resend = false;
    try {
      const now = store.get(id);
      if (!now) return noContent();
      resend = now.answering === undefined;
    } catch (err) {
      console.error(`[asks] ${id}: the ask could not be read again:`, err);
    }
    const why = reason?.trim().replace(/([^.!?])$/, "$1.");
    return fail(
      status,
      "messaging_sent_not_told",
      "Your reply went out, but the agent was not told." +
        (why ? ` ${why}` : "") +
        (resend
          ? " Press Send again to tell the agent. The reply will not go out twice."
          : ""),
    );
  };

  // A messaging reply draft: the replies module sends it (or not) first, and
  // the agent then gets its words. A failed send tells nobody and leaves the
  // ask open for another Send. Every answer to a draft comes here, a
  // Postpone and a Rewrite too (task 0962b9d2), so one at a time holds.
  const answerDraft = async (
    ctx: Parameters<RouteHandler>[0],
    entry: AskEntry,
    input: MessagingAnswerInput,
    device: string | undefined,
  ): Promise<HandlerResult> => {
    if (!deps.messaging)
      return messagingDraft(
        "Replies to messaging contacts are not available in this office.",
      );
    delivering.add(entry.id);
    // The mark goes on before the reply leaves, so a restart mid-send leaves
    // the draft marked (task 9bc398c2). A failed write stops the send.
    const markedBefore = entry.messaging?.mayHaveGoneOut === true;
    let markedNow = false;
    try {
      const res = await deps.messaging.answer(entry, input, () => {
        if (markedBefore) return;
        store.markSendUnknown(entry.id);
        markedNow = true;
      });
      // A known failure: nothing went out, so this answer's mark goes.
      if (
        res.kind === "fail" &&
        res.code !== "messaging_send_unknown" &&
        markedNow
      )
        try {
          store.unmarkSendUnknown(entry.id);
        } catch (err) {
          console.error(
            `[asks] ${entry.id} did not go out, but the mark could not be cleared:`,
            err,
          );
        }
      if (res.kind === "fail") {
        // The reply may have gone out: a later answer must not tell the
        // agent "Not sent" (task 6f8bf5b4). The member gets the 504 even
        // when the mark cannot be written.
        if (res.code === "messaging_send_unknown")
          try {
            store.markSendUnknown(entry.id);
          } catch (err) {
            console.error(
              `[asks] ${entry.id} may have gone out, but the mark could not be saved:`,
              err,
            );
          }
        return fail(res.status, res.code, res.error);
      }
      let result: UserSendAcceptance;
      try {
        result = await sendAnswer(
          ctx.identity,
          entry,
          res.text,
          {
            dismissed: res.outcome === "dismissed",
            ...(res.outcome === "postponed" ? { postponed: true } : {}),
            device,
          },
          {
            kind: "close",
            how: {
              outcome: res.outcome,
              ...answeredBy(ctx.identity, input.text),
            },
          },
          ctx.authorizeAgain,
        );
      } catch (err) {
        if (!res.sent) throw err;
        console.error(
          `[asks] ${entry.id}: the reply went out, but the agent could not be told:`,
          err,
        );
        return sentNotTold(entry.id, 500);
      }
      if (!result.ok)
        return res.sent
          ? sentNotTold(entry.id, result.status, result.message)
          : fail(result.status, result.code, result.message);
      return res.refusal
        ? fail(res.refusal.status, res.refusal.code, res.refusal.error)
        : noContent();
    } finally {
      delivering.delete(entry.id);
    }
  };

  const answer =
    (dismissed: boolean): RouteHandler =>
    async (ctx) => {
      const checked = answerable(
        ctx,
        dismissed ? "note" : "required",
        dismissed,
      );
      if (!checked.ok) return checked.result;
      const { entry, device, rule } = checked;
      const changed = ruleNow(entry, rule);
      if (changed) return changed;
      // An ask with no agent closes with no message to anyone.
      if (askAgentId(entry) === null) {
        close(entry, {
          outcome: "dismissed",
          ...answeredBy(ctx.identity, checked.text),
        });
        return noContent();
      }
      if (entry.messaging)
        return answerDraft(
          ctx,
          entry,
          { dismissed, text: checked.text },
          device,
        );
      const text = checked.text ?? ASK_DISMISSED_TEXT;
      // The rule stage (task 1b4dfa91): a dismiss does not want the rule and
      // closes the ask; a reply is refused.
      const ruleStage = atRuleStage(entry);
      if (ruleStage && !dismissed) return answered();
      const words = ruleStage
        ? undefined
        : automateFor(entry, checked.automate);
      const outcome = dismissed ? "dismissed" : "replied";
      delivering.add(entry.id);
      try {
        const refused = rule ? await saveRule(ctx, entry, rule) : null;
        if (refused) return refused;
        const result = await sendAnswer(
          ctx.identity,
          entry,
          text,
          {
            dismissed,
            device,
            ...automateOf(words),
            ...(ruleStage ? { ruleDeclined: true } : {}),
            ...ruleSavedOf(rule),
          },
          answerStep(ctx.identity, outcome, checked.text, words, rule?.line),
          ctx.authorizeAgain,
        );
        if (!result.ok) return fail(result.status, result.code, result.message);
        return noContent();
      } finally {
        delivering.delete(entry.id);
      }
    };

  // Ack a paged ask (task 74e8fc07): its alarm stops for every member it is
  // for, and it stays open. Whoever may answer it may ack it.
  const ackPage: RouteHandler = (ctx) => {
    const userId = ctx.identity.userId;
    const entry = readableBy(ctx.identity, ctx.params.askId);
    if (isPolicyFailure(entry)) return unchecked(entry);
    if (!entry || !userId)
      return closedOrNotFound(ctx.identity, ctx.params.askId);
    if (!entry.page || ringsNobody(entry))
      return fail(409, "not_paged", "This ask is not paged.");
    const acked = store.ack(entry.id, userId);
    if (!acked) return closedOrNotFound(ctx.identity, ctx.params.askId);
    return ok(
      askMemberWire(
        acked.entry,
        (id) => deps.memberName(id),
        audienceFor(ctx.identity),
      ),
    );
  };

  // The member picks the ask's priority on its card (task a3c2da07). Whoever
  // may answer it may change it; the ask stays open and the agent is not
  // told. A secret or sudo request has no priority on its card.
  const setPriority: RouteHandler = (ctx) => {
    const userId = ctx.identity.userId;
    const priority = (ctx.body as { priority?: unknown } | null)?.priority;
    if (!isValidPriority(priority)) return invalidPriority();
    const entry = readableBy(ctx.identity, ctx.params.askId);
    if (isPolicyFailure(entry)) return unchecked(entry);
    if (!entry || !userId)
      return closedOrNotFound(ctx.identity, ctx.params.askId);
    if (entry.secret)
      return secretRequest("A secret request has no priority to change.");
    if (entry.sudo)
      return sudoRequest("A sudo request has no priority to change.");
    if (entry.computer) return computerPrompt();
    const set = store.setPriority(entry.id, priority, userId);
    if (!set) return closedOrNotFound(ctx.identity, ctx.params.askId);
    return ok(
      askMemberWire(
        set.entry,
        (id) => deps.memberName(id),
        audienceFor(ctx.identity),
      ),
    );
  };

  // Ask the agent to rewrite the ask: as the member's words say (rewrite,
  // task 1466ea8b), or in plain words when there are none (simplify, and a
  // blank rewrite). The ask stays open and is marked once the agent has the
  // message, so the card shows the rewrite is coming. A refused message
  // leaves it unmarked. One request at a time: the agent's next change of
  // the ask clears the mark. Both carry the simplify ref, so a server that
  // knows no rewrite frames a queued one as a rewrite request too.
  const requestRewrite = async (
    ctx: Parameters<RouteHandler>[0],
    textRule: "rewrite" | "none",
  ): Promise<HandlerResult> => {
    const checked = answerable(ctx, textRule);
    if (!checked.ok) return checked.result;
    const { entry, device, text: words } = checked;
    // A draft cannot be edited: it closes, and the agent drafts again.
    if (entry.messaging)
      return answerDraft(
        ctx,
        entry,
        { dismissed: false, text: words, tag: "rewrite" },
        device,
      );
    // The rule stage (task 1b4dfa91): a rewrite with words is a change of
    // the proposed rule; with no words, or before the rule, it is refused.
    const ruleChange =
      atRuleStage(entry) && entry.step?.kind === "instructions-line"
        ? entry.step.line
        : undefined;
    if (atRuleStage(entry) && (ruleChange === undefined || words === undefined))
      return answered();
    if (entry.simplifyRequestedAt !== undefined)
      return fail(
        409,
        "simplify_pending",
        "The agent has not rewritten this ask yet.",
      );
    delivering.add(entry.id);
    try {
      // Once the agent has it, the ask is marked for a rewrite, and with
      // "Rewrite and automate" the words wait for the member's answer.
      const result = await sendAnswer(
        ctx.identity,
        entry,
        words ?? ASK_SIMPLIFY_TEXT,
        {
          dismissed: false,
          simplify: true,
          device,
          ...automateOf(checked.automate),
          ...(ruleChange !== undefined ? { ruleChange } : {}),
        },
        {
          kind: "simplify",
          ...byUser(ctx.identity),
          ...(words !== undefined ? { words } : {}),
          ...(checked.automate !== undefined
            ? { automate: checked.automate }
            : {}),
        },
        ctx.authorizeAgain,
      );
      if (!result.ok) return fail(result.status, result.code, result.message);
      return noContent();
    } finally {
      delivering.delete(entry.id);
    }
  };

  const simplify: RouteHandler = (ctx) => requestRewrite(ctx, "none");
  const rewrite: RouteHandler = (ctx) => requestRewrite(ctx, "rewrite");

  // Put the ask off (task 1466ea8b): it closes as postponed, and the agent
  // reads the member's note, for example when to ask again, or "Not now".
  const postpone: RouteHandler = async (ctx) => {
    const checked = answerable(ctx, "note");
    if (!checked.ok) return checked.result;
    const { entry, text: note, device, rule } = checked;
    const changed = ruleNow(entry, rule);
    if (changed) return changed;
    if (entry.messaging)
      return answerDraft(
        ctx,
        entry,
        { dismissed: false, text: note, tag: "postpone" },
        device,
      );
    if (atRuleStage(entry)) return answered();
    const words = automateFor(entry, checked.automate);
    delivering.add(entry.id);
    try {
      const refused = rule ? await saveRule(ctx, entry, rule) : null;
      if (refused) return refused;
      const result = await sendAnswer(
        ctx.identity,
        entry,
        note ?? ASK_POSTPONED_TEXT,
        {
          dismissed: false,
          postponed: true,
          device,
          ...automateOf(words),
          ...ruleSavedOf(rule),
        },
        answerStep(ctx.identity, "postponed", note, words, rule?.line),
        ctx.authorizeAgain,
      );
      if (!result.ok) return fail(result.status, result.code, result.message);
      return noContent();
    } finally {
      delivering.delete(entry.id);
    }
  };

  // Withdraw a simplify request the agent has not acted on yet: the agent is
  // told, and the mark goes once it has the message.
  // The agent's rewrite can land while the message is on its way: then the
  // store leaves the entry as the rewrite made it.
  const simplifyUndo: RouteHandler = async (ctx) => {
    const checked = answerable(ctx, "none");
    if (!checked.ok) return checked.result;
    const { entry, device } = checked;
    if (entry.messaging) return messagingDraft();
    if (entry.simplifyRequestedAt === undefined)
      return fail(
        409,
        "simplify_not_pending",
        "No rewrite of this ask is waiting.",
      );
    delivering.add(entry.id);
    try {
      const result = await sendAnswer(
        ctx.identity,
        entry,
        ASK_SIMPLIFY_UNDO_TEXT,
        { dismissed: false, simplifyUndone: true, device },
        { kind: "simplifyUndo", ...byUser(ctx.identity) },
        ctx.authorizeAgain,
      );
      if (!result.ok) return fail(result.status, result.code, result.message);
      return noContent();
    } finally {
      delivering.delete(entry.id);
    }
  };

  return {
    sendAnswer,
    answer,
    ackPage,
    setPriority,
    simplify,
    rewrite,
    postpone,
    simplifyUndo,
  };
}

// An agent's or an app's create and edit of an ask, and the checks of its
// fields.
function askWrites(deps: AsksDeps, context: AskHandlerContext) {
  const { store } = deps;
  const {
    delivering,
    wire,
    audience,
    atRuleStage,
    notFound,
    invalidPriority,
    secretRequest,
    sudoRequest,
    computerPrompt,
    AUTOMATE_SCOPES,
    answerOnItsWay,
    messagingDraft,
    running,
  } = context;

  const invalidLink = () =>
    fail(
      422,
      "invalid_link",
      `link must be one of: ${OFFICE_LINK_PATHS.join(", ")}, ${ASK_LINK_PREFIX}<askId> for one ask, ${AGENT_LINK_PREFIX}<agentId> for an agent the member can reach, or an https URL of a page outside the office`,
    );
  // An office page or agent, or an outside https page (task 0355f4b7).
  const linkValid = (link: unknown) =>
    askLinkFor(link) !== null || outsideLinkFor(link) !== null;
  // A link to an agent's chat names an agent every member of the ask can
  // reach; a page link needs no check past its form.
  const linkReachable = (link: unknown, memberUserIds: readonly string[]) => {
    const parsed = askLinkFor(link);
    if (!parsed || !("agentId" in parsed)) return true;
    const target = deps.agent(parsed.agentId);
    return (
      !!target &&
      memberUserIds.length > 0 &&
      memberUserIds.every((userId) =>
        deps.memberCanSeeRoom(userId, target.roomId),
      )
    );
  };
  const invalidMembers = (message: string) =>
    fail(422, "invalid_members", message);
  const invalidOptions = (message: string) =>
    fail(422, "invalid_options", message);
  const tooManyPages = () =>
    fail(
      429,
      "too_many_pages",
      `At most ${ASK_PAGES_MAX_OPEN_PER_SOURCE} open paged asks per agent or app. Delete one first.`,
    );
  const tooManyAsks = () =>
    fail(
      429,
      "too_many_asks",
      `At most ${ASK_MAX_OPEN_PER_AGENT} open asks per agent. Delete one first.`,
    );

  const invalidAffordances = (message: string) =>
    fail(422, "invalid_affordances", message);

  // The lists a create or edit sends, before any path is looked at: each a
  // list of strings, an empty list only on an edit (it removes the list), and
  // at most ASK_AFFORDANCES_MAX in total with the lists an edit keeps.
  function affordanceLists(
    body: Record<string, unknown>,
    prev: AskEntry | null,
  ):
    | { ok: true; lists: { [K in keyof AskAffordances]?: string[] } }
    | { ok: false; result: HandlerResult } {
    const lists: { [K in keyof AskAffordances]?: string[] } = {};
    let total = 0;
    for (const key of ASK_AFFORDANCE_KEYS) {
      const value = body[key];
      if (value === undefined) {
        total += prev?.[key]?.length ?? 0;
        continue;
      }
      if (!Array.isArray(value) || !value.every((v) => typeof v === "string"))
        return {
          ok: false,
          result: invalidAffordances(`${key} must be a list of strings`),
        };
      if (value.length === 0 && !prev)
        return {
          ok: false,
          result: invalidAffordances(`${key} must not be empty`),
        };
      lists[key] = value;
      total += value.length;
    }
    if (total > ASK_AFFORDANCES_MAX)
      return {
        ok: false,
        result: invalidAffordances(
          `an ask takes at most ${ASK_AFFORDANCES_MAX} commands and files in total`,
        ),
      };
    return { ok: true, lists };
  }

  // The chat's checks on every sent item, then the copies of the read
  // files and the references: a refusal before the copies leaves the files
  // dir as it was. A sent empty list becomes null (remove).
  async function resolveAffordances(
    agentId: string,
    lists: { [K in keyof AskAffordances]?: string[] },
  ): Promise<
    | { ok: true; affordances: AskAffordanceEdit }
    | { ok: false; result: HandlerResult }
  > {
    const gone = {
      ok: false as const,
      result: fail(404, "not_found", "No such agent."),
    };
    const out: AskAffordanceEdit = {};
    const commands: string[] = [];
    for (const raw of lists.commands ?? []) {
      const checked = deps.affordances.checkCommand(raw);
      if (!checked.ok)
        return {
          ok: false,
          result: fail(422, "invalid_command", COMMAND_REFUSALS[checked.kind]),
        };
      commands.push(checked.command);
    }
    const editFiles = [];
    for (const raw of lists.editFiles ?? []) {
      const probe = await deps.affordances.probeEditFile(agentId, raw);
      if (!probe) return gone;
      if (!probe.ok)
        return { ok: false, result: pathRefused(probe, "invalid_edit_file") };
      editFiles.push(probe.file);
    }
    const readPaths: { path: string; size: number }[] = [];
    for (const raw of lists.readFiles ?? []) {
      const probe = await deps.affordances.probeReadFile(agentId, raw, {
        capped: false,
      });
      if (!probe) return gone;
      if (!probe.ok)
        return { ok: false, result: pathRefused(probe, "invalid_read_file") };
      if (!referencedInPlace(probe.path) && probe.size > MAX_READ_FILE_BYTES)
        return {
          ok: false,
          result: pathRefused(
            { kind: "too_large", path: probe.path, size: probe.size },
            "invalid_read_file",
          ),
        };
      readPaths.push(probe);
    }
    const readFiles: AskReadFile[] = [];
    for (const { path, size } of readPaths) {
      if (referencedInPlace(path)) {
        const originalName = basename(path);
        readFiles.push({
          // A fresh name: an edit that sends the file again gets a new URL.
          filename: `${randomUUID()}${extname(path)}`,
          originalName,
          mediaType: mimeTypeForFilename(originalName),
          size,
          path,
        });
        continue;
      }
      const copied = await deps.affordances.copyReadFile(agentId, path);
      if (!copied) return gone;
      if (!copied.ok)
        return {
          ok: false,
          result:
            copied.kind === "save_failed"
              ? fail(
                  422,
                  "invalid_read_file",
                  `could not save a copy of ${path}`,
                )
              : pathRefused(copied, "invalid_read_file"),
        };
      readFiles.push(copied.attachment);
    }
    if (lists.commands) out.commands = commands.length > 0 ? commands : null;
    if (lists.editFiles)
      out.editFiles = editFiles.length > 0 ? editFiles : null;
    if (lists.readFiles)
      out.readFiles = readFiles.length > 0 ? readFiles : null;
    return { ok: true, affordances: out };
  }

  // The tag the agent recommends and its text (task 1466ea8b), as sent. On
  // a create, absent is none; on an edit, absent keeps and "" removes (the
  // tag's "" removes its text too). The text needs a tag; on an edit the
  // caller checks the kept one.
  const tagWithOption =
    "recommendedTag and recommended are two picks; send one";
  const textWithoutTag = "recommendedText goes with a recommendedTag";
  const tagRefused = "this ask takes no recommendedTag";
  const checkTagFields = (
    body: Record<string, unknown>,
    mode: "create" | "edit",
  ):
    | {
        ok: true;
        recommendedTag?: string | null;
        recommendedText?: string | null;
      }
    | { ok: false; message: string } => {
    const { recommendedTag: tag, recommendedText: text } = body;
    let recommendedTag: string | null | undefined;
    if (tag !== undefined) {
      if (mode === "edit" && tag === "") recommendedTag = null;
      else if (
        typeof tag !== "string" ||
        !(ASK_TAGS as readonly string[]).includes(tag)
      )
        return {
          ok: false,
          message: `recommendedTag must be one of: ${ASK_TAGS.join(", ")}`,
        };
      else recommendedTag = tag;
    }
    let recommendedText: string | null | undefined;
    if (text !== undefined) {
      if (typeof text !== "string")
        return { ok: false, message: "recommendedText must be a string" };
      if (text.length > ASK_PROMPT_MAX)
        return {
          ok: false,
          message: `recommendedText must be at most ${ASK_PROMPT_MAX} characters`,
        };
      recommendedText = mode === "edit" && text === "" ? null : text;
      if (mode === "create" && recommendedTag === undefined)
        return { ok: false, message: textWithoutTag };
    }
    return { ok: true, recommendedTag, recommendedText };
  };

  // The agent's suggested rule (task 33891b5b; task 4898c572): automateText,
  // the instructions line as it would be saved, and automateScope, where.
  // Absent keeps (none on a create), automateText "" removes both on an
  // edit. A scope needs the line, sent or kept; member scope needs the
  // agent's manager. Only on an ask the agent could decide alone next time
  // (automateOffered). Every refusal is 422 invalid_automate, as the tag's
  // are 422.
  const invalidAutomate = (message: string) =>
    fail(422, "invalid_automate", message);
  const checkAutomateText = (
    body: Record<string, unknown>,
    mode: "create" | "edit",
    offered: boolean,
    agentId: string,
    prev: AskEntry | null = null,
  ):
    | {
        ok: true;
        automateText?: string | null;
        automateScope?: InstructionsScope;
      }
    | { ok: false; result: HandlerResult } => {
    const refuse = (message: string) => ({
      ok: false as const,
      result: invalidAutomate(message),
    });
    const text = body.automateText;
    const scope = body.automateScope;
    if (text === undefined && scope === undefined) return { ok: true };
    if (text !== undefined && typeof text !== "string")
      return refuse("automateText must be a string");
    if (scope !== undefined && !AUTOMATE_SCOPES.includes(scope as string))
      return refuse("automateScope is one of agent, room, member");
    if (typeof text === "string" && text !== "")
      switch (instructionsLineFault(text)) {
        case "blank":
          return refuse("automateText is the line to save, or empty");
        case "lines":
          return refuse("automateText is one line");
        case "long":
          return refuse(
            `automateText must be at most ${ASK_RULE_LINE_MAX} characters`,
          );
        case "hidden":
          return refuse("automateText has characters that do not show");
        default:
          break;
      }
    const removed = mode === "edit" && text === "";
    // The line the ask holds after this create or edit.
    const line =
      typeof text === "string" && text !== ""
        ? text
        : removed || mode === "create"
          ? undefined
          : prev?.automateText;
    if (scope !== undefined && line === undefined)
      return refuse("automateScope needs automateText");
    if (removed && scope === undefined) return { ok: true, automateText: null };
    if (!offered)
      return refuse(
        "this ask takes no automateText: the agent cannot decide asks like it alone",
      );
    if (scope === "member" && !audience.agentManagerId?.(agentId))
      return refuse("automateScope member needs an agent with a manager");
    return {
      ok: true,
      ...(typeof text === "string" && text !== ""
        ? { automateText: text }
        : {}),
      ...(scope !== undefined
        ? { automateScope: scope as InstructionsScope }
        : {}),
    };
  };

  type Asker =
    | {
        ok: true;
        agentId: string;
        agent: NonNullable<ReturnType<AsksDeps["agent"]>>;
        // The default member: the agent's manager, or the app's owner.
        manager: string | null;
        app?: { name: string; createdAt: number };
      }
    | { ok: false; result: HandlerResult };

  // A create, from an agent or an app: the body's own checks, then the agent
  // the ask is for (resolve), then the checks that need that agent.
  const create = async (
    body: Record<string, unknown>,
    resolve: (body: Record<string, unknown>) => Asker,
    // The body came from the text/plain form: member and room are lists.
    fromText: boolean,
  ): Promise<HandlerResult> => {
    const checked = checkPromptField(body);
    if (!checked.ok) return fail(400, "invalid_text", checked.message);
    // Who it is for (task 9461c464): the manager, named members or the room.
    const room = body.room !== undefined;
    if (
      room &&
      (body.member !== undefined ||
        !(fromText ? body.room === "1" : body.room === true))
    )
      return invalidMembers(
        fromText
          ? "use room=1, and no member with it"
          : "room must be true, and no member with it",
      );
    let names: string[] | undefined;
    if (typeof body.member === "string") names = [body.member];
    else if (Array.isArray(body.member)) {
      const list: unknown[] = body.member;
      if (
        list.length === 0 ||
        list.length > ASK_MEMBERS_MAX ||
        !list.every((n): n is string => typeof n === "string" && n !== "")
      )
        return invalidMembers(
          `member must list 1 to ${ASK_MEMBERS_MAX} usernames`,
        );
      if (new Set(list.map((n) => n.toLowerCase())).size !== list.length)
        return invalidMembers("member names the same member twice");
      names = list;
    } else if (body.member !== undefined)
      return fail(
        422,
        "invalid_request",
        "member must be a username or a list of usernames",
      );
    const shared = room || (names !== undefined && names.length > 1);
    if (shared && body.step !== undefined)
      return invalidMembers("a step ask is for one member");
    if (body.link !== undefined && !linkValid(body.link)) return invalidLink();
    let options: string[] | undefined;
    if (body.options !== undefined) {
      const checkedOptions = checkOptions(body.options);
      if (!checkedOptions.ok) return invalidOptions(checkedOptions.message);
      options = checkedOptions.options;
    }
    let recommended: string | undefined;
    if (body.recommended !== undefined) {
      const checkedMark = checkRecommended(body.recommended, options);
      if (!checkedMark.ok) return invalidOptions(checkedMark.message);
      recommended = checkedMark.recommended;
    }
    const tag = checkTagFields(body, "create");
    if (!tag.ok) return invalidOptions(tag.message);
    if (tag.recommendedTag !== undefined && recommended !== undefined)
      return invalidOptions(tagWithOption);

    if (body.priority !== undefined && !isValidPriority(body.priority))
      return invalidPriority();
    // A paged ask (task 74e8fc07): it rings until a member acks or answers it.
    const page = body.page !== undefined;
    if (page && !(fromText ? body.page === "1" : body.page === true))
      return fail(
        400,
        "invalid_request",
        fromText ? "use page=1 to page" : "page must be true",
      );
    const lists = affordanceLists(body, null);
    if (!lists.ok) return lists.result;
    const asker = resolve(body);
    if (!asker.ok) return asker.result;
    const { agentId, agent } = asker;
    // An app's ask and a step ask are never automated (automateOffered).
    const automateText = checkAutomateText(
      body,
      "create",
      body.step === undefined && !asker.app,
      agentId,
    );
    if (!automateText.ok) return automateText.result;
    // Everyone it is for, the stored member first.
    let memberUserIds: string[];
    if (room) {
      const everyone = askRoomAudience(agent.roomId, audience);
      if (everyone.length === 0)
        return fail(
          422,
          "no_audience",
          "Every member who can reach this room hides it. Name members with member= instead.",
        );
      // The stored member, for an older server: the manager when they are
      // in the audience, else the first by id.
      const first =
        asker.manager && everyone.includes(asker.manager)
          ? asker.manager
          : [...everyone].sort()[0];
      memberUserIds = [first, ...everyone.filter((id) => id !== first)];
    } else if (names !== undefined) {
      memberUserIds = [];
      for (const name of names) {
        const member = deps.memberByName(name);
        if (!member)
          return fail(422, "unknown_member", `No member named ${name}.`);
        if (!deps.memberCanSeeRoom(member.id, agent.roomId))
          return fail(
            422,
            "member_no_access",
            `${member.name} cannot reach this agent's room.`,
          );
        memberUserIds.push(member.id);
      }
    } else {
      if (!asker.manager)
        return fail(
          409,
          "no_manager",
          "This agent has no manager. Name a member with member=<username>.",
        );
      if (!deps.memberCanSeeRoom(asker.manager, agent.roomId))
        return fail(
          422,
          "member_no_access",
          "That member cannot reach this agent's room.",
        );
      memberUserIds = [asker.manager];
    }
    const memberUserId = memberUserIds[0];
    if (body.link !== undefined && !linkReachable(body.link, memberUserIds))
      return invalidLink();
    // A step ask's link is the step's tab, set here.
    let step: Extract<StepCheck, { ok: true }> | undefined;
    if (body.step !== undefined) {
      if (body.link !== undefined)
        return fail(
          400,
          "invalid_request",
          "a step ask takes no link: Isomux sets it",
        );
      const checkedStep = await deps.steps.check({
        step: body.step,
        agentId,
        roomId: agent.roomId,
        managerUserId: agent.managerUserId,
        memberUserId,
        memberNamed: names !== undefined,
      });
      if (!checkedStep.ok)
        return fail(checkedStep.status, checkedStep.code, checkedStep.message);
      step = checkedStep;
    }
    if (store.listForAgent(agentId).length >= ASK_MAX_OPEN_PER_AGENT)
      return tooManyAsks();
    const resolved = await resolveAffordances(agentId, lists.lists);
    if (!resolved.ok) return resolved.result;
    // Again after the reads: another ask may have come meanwhile.
    if (store.listForAgent(agentId).length >= ASK_MAX_OPEN_PER_AGENT)
      return tooManyAsks();
    const result = store.create({
      agentId,
      memberUserId,
      ...(room ? { room: true as const } : {}),
      ...(!room && memberUserIds.length > 1
        ? { otherMemberUserIds: memberUserIds.slice(1) }
        : {}),
      prompt: checked.prompt,
      ...(body.link !== undefined ? { link: body.link as string } : {}),
      ...(step?.link !== undefined ? { link: step.link } : {}),
      ...(step ? { step: step.step } : {}),
      ...(options ? { options } : {}),
      ...(recommended !== undefined ? { recommended } : {}),
      ...(tag.recommendedTag ? { recommendedTag: tag.recommendedTag } : {}),
      ...(tag.recommendedText ? { recommendedText: tag.recommendedText } : {}),
      ...(automateText.automateText
        ? { automateText: automateText.automateText }
        : {}),
      ...(automateText.automateScope
        ? { automateScope: automateText.automateScope }
        : {}),
      ...(body.priority !== undefined
        ? { priority: body.priority }
        : page
          ? { priority: "P1" as const }
          : {}),
      ...(page ? { page: { recipients: memberUserIds } } : {}),
      // On a create every sent list is non-empty, so none is null.
      affordances: resolved.affordances as AskAffordances,
      // An app's ask has no opening session: the agent did not ask it.
      ...(asker.app
        ? { app: asker.app }
        : agent.sessionId
          ? { sessionId: agent.sessionId }
          : {}),
    });
    if (!result.ok)
      return result.code === "too_many_pages" ? tooManyPages() : tooManyAsks();
    for (const userId of memberUserIds)
      deps.recordMemberHeardFrom?.(userId, agentId);
    return created(wire(result.entry));
  };

  // An edit, from an agent or an app: find gives the caller's own entry.
  const edit = async (
    body: Record<string, unknown>,
    askId: string,
    find: () => AskEntry | null,
    // The editing app, for the edit's event; absent when the agent edits.
    actor?: { app: string },
  ): Promise<HandlerResult> => {
    // An absent or empty prompt keeps it: an empty text/plain body is "".
    const sent = body.text !== undefined ? body.text : body.prompt;
    let prompt: string | undefined;
    if (
      (body.text !== undefined && body.prompt !== undefined) ||
      (sent !== undefined && sent !== "")
    ) {
      const checked = checkPromptField(body);
      if (!checked.ok) return fail(400, "invalid_text", checked.message);
      prompt = checked.prompt;
    }
    // Absent keeps the link and "" removes it.
    if (body.link !== undefined && body.link !== "" && !linkValid(body.link))
      return invalidLink();
    // Absent keeps the options and [] removes them.
    let options: string[] | null | undefined;
    if (Array.isArray(body.options) && body.options.length === 0)
      options = null;
    else if (body.options !== undefined) {
      const checkedOptions = checkOptions(body.options);
      if (!checkedOptions.ok) return invalidOptions(checkedOptions.message);
      options = checkedOptions.options;
    }
    // Absent keeps the priority; null and "" remove it.
    let priority: TaskPriority | null | undefined;
    if (body.priority === null || body.priority === "") priority = null;
    else if (body.priority !== undefined) {
      if (!isValidPriority(body.priority)) return invalidPriority();
      priority = body.priority;
    }
    // Who it is for is fixed at create (task 9461c464).
    if (body.member !== undefined || body.room !== undefined)
      return invalidMembers("an ask's members cannot be edited");
    // So is the alarm (task 74e8fc07).
    if (body.page !== undefined)
      return fail(
        400,
        "invalid_request",
        "page is set at create only. Delete the ask and open a new one.",
      );
    const prev = find();
    if (!prev) return notFound();
    // A reply draft is fixed once the member can see it.
    if (prev.messaging)
      return messagingDraft(
        "A reply draft cannot be edited. Delete it and draft a new one.",
      );
    if (prev.secret)
      return secretRequest(
        "A secret request cannot be edited. Delete it to withdraw it.",
      );
    if (prev.sudo)
      return sudoRequest(
        "A sudo request cannot be edited. Delete it to withdraw it.",
      );
    if (prev.computer) return computerPrompt();
    // The rule stage (task 1b4dfa91): the prompt is what the member
    // answered, so the edit takes the rule only.
    if (
      atRuleStage(prev) &&
      Object.entries(body).some(
        ([key, value]) =>
          key !== "step" &&
          value !== undefined &&
          !((key === "text" || key === "prompt") && value === ""),
      )
    )
      return fail(
        409,
        "answered",
        "This ask is answered. Send only step: an instructions-line step with the rule.",
      );
    // The agent's edit replaces a step ask's step with one of the same kind
    // (task 9e392b0a), checked as at create; the link goes with the kind, so
    // it stays. A rule ask's line and scope are such an edit (task 33891b5b).
    // The rule of "... and automate" goes into the answered ask itself (task
    // 1b4dfa91), never before the answer: the one step an edit adds.
    let step: AskStep | undefined;
    if (body.step !== undefined) {
      const sent = body.step;
      const ruleStage = atRuleStage(prev) && prev.step === undefined;
      if (prev.automateRequest !== undefined && !ruleStage && !prev.step)
        return fail(
          409,
          "not_answered",
          "Add the rule after the member answers the ask.",
        );
      if (!prev.step && !ruleStage)
        return fail(
          400,
          "invalid_request",
          "an ask with no step cannot get one. Delete it and open a step ask.",
        );
      const kind = prev.step?.kind ?? "instructions-line";
      if (
        typeof sent !== "object" ||
        sent === null ||
        !("kind" in sent) ||
        sent.kind !== kind
      )
        return fail(
          400,
          "invalid_request",
          ruleStage
            ? "the rule takes only an instructions-line step"
            : `the step's kind cannot change: send a ${kind} step, or delete the ask and open a new one`,
        );
      // A step the member did before this edit closes the ask as done:
      // the new step's done check would count only what comes after.
      if (
        prev.step &&
        (await deps.steps.isStepDone({ ...prev, step: prev.step }))
      )
        return fail(409, "step_done", "this step is done");
      const agent = deps.agent(prev.agentId);
      if (!agent || !prev.memberUserId) return notFound();
      const checkedStep = await deps.steps.check({
        step: body.step,
        agentId: prev.agentId,
        roomId: agent.roomId,
        managerUserId: agent.managerUserId,
        memberUserId: prev.memberUserId,
        memberNamed: true,
      });
      if (!checkedStep.ok)
        return fail(checkedStep.status, checkedStep.code, checkedStep.message);
      step = checkedStep.step;
    }
    if (prev.step && body.link !== undefined)
      return fail(400, "invalid_request", "a step ask's link cannot be edited");
    if (
      body.link !== undefined &&
      body.link !== "" &&
      !linkReachable(body.link, askMemberIds(prev, audience))
    )
      return invalidLink();
    // The mark goes with the options: sent options without one clear it,
    // and "" removes it.
    let recommended: string | null | undefined;
    if (body.recommended === undefined)
      recommended = options === undefined ? undefined : null;
    else if (body.recommended === "") recommended = null;
    else {
      const checkedMark = checkRecommended(
        body.recommended,
        options === undefined ? prev.options : (options ?? undefined),
      );
      if (!checkedMark.ok) return invalidOptions(checkedMark.message);
      recommended = checkedMark.recommended;
    }
    // A new pick replaces the old one (task 1466ea8b): an option mark
    // removes the tag and its text, a tag removes the mark; both is refused.
    const tag = checkTagFields(body, "edit");
    if (!tag.ok) return invalidOptions(tag.message);
    if (
      typeof tag.recommendedTag === "string" &&
      typeof recommended === "string"
    )
      return invalidOptions(tagWithOption);
    if (
      typeof tag.recommendedText === "string" &&
      (tag.recommendedTag === null ||
        (tag.recommendedTag === undefined && prev.recommendedTag === undefined))
    )
      return invalidOptions(textWithoutTag);
    if (typeof recommended === "string") {
      tag.recommendedTag = null;
      tag.recommendedText = null;
    } else if (typeof tag.recommendedTag === "string") recommended = null;
    // An ask with no agent takes no answer but a dismiss.
    if (typeof tag.recommendedTag === "string" && askAgentId(prev) === null)
      return invalidOptions(tagRefused);
    const automateText = checkAutomateText(
      body,
      "edit",
      automateOffered(prev),
      prev.agentId,
      prev,
    );
    if (!automateText.ok) return automateText.result;
    const lists = affordanceLists(body, prev);
    if (!lists.ok) return lists.result;
    // Paths resolve for the agent that holds the ask.
    const resolved = await resolveAffordances(prev.agentId, lists.lists);
    if (!resolved.ok) return resolved.result;
    // After the last await: an Apply that started while the edit waited
    // runs the step as it was.
    if (step && running.has(askId))
      return fail(409, "action_in_flight", "This action is running.");
    // An answer on its way closes the ask by its id: an edit now would take
    // the answer to the text before it (task 41d23a98).
    if (delivering.has(askId)) return answerOnItsWay(actor ? "app" : "agent");
    const entry = store.edit(
      askId,
      prompt ?? prev.prompt,
      body.link === "" ? null : (body.link as string | undefined),
      options,
      resolved.affordances,
      recommended,
      priority,
      actor,
      {
        recommendedTag: tag.recommendedTag,
        recommendedText: tag.recommendedText,
        automateText: automateText.automateText,
        automateScope: automateText.automateScope,
        ...(step ? { step } : {}),
      },
    );
    return entry ? ok(wire(entry)) : notFound();
  };

  return { create, edit };
}

// The runs a member starts from an ask's card: its action step, its commands and
// the answer to a computer prompt.
function askRuns(
  deps: AsksDeps,
  context: AskHandlerContext,
  { sendAnswer }: Pick<ReturnType<typeof askAnswers>, "sendAnswer">,
) {
  const { store } = deps;
  const {
    delivering,
    audienceFor,
    readableBy,
    unchecked,
    answeredBy,
    notFound,
    computerPrompt,
    dispatchFailure,
    running,
  } = context;

  // Asks with a command run in flight (task c3b91695): one at a time.
  const commandRunning = new Set<string>();

  // POST /api/asks/:askId/computer-answer: the route admits a member's
  // browser session only; computer-prompts.ts checks the card and the member.
  const computerAnswer: RouteHandler = (ctx) => {
    const prompts = deps.computerPrompts;
    if (!prompts) return notFound();
    // A member's browser session only, also past the route guard: an
    // agent, an app or an API token never grants an app on a computer.
    const userId = ctx.identity.userId;
    if (ctx.identity.scope !== "user" || !userId) return notFound();
    const body = (ctx.body ?? {}) as Record<string, unknown>;
    const result = prompts.answer(
      ctx.params.askId,
      userId,
      body.answer,
      body.updatedAt,
    );
    return result.ok
      ? ok(undefined, 202)
      : fail(result.status, result.code, result.error);
  };

  // The member the ask is for runs its action step (task e3d1bc63): the
  // step's own route, dispatched as the caller, answers. The run does not
  // close the ask; the change does, through reconcile. A body with `seen`
  // runs nothing: it closes an ask that waits for the member to see how the
  // command ended (task 34574d6e).
  const runAction: RouteHandler = async (ctx) => {
    const id = ctx.params.askId;
    const entry = store.get(id);
    if (!entry?.memberUserId) return notFound();
    const seen = askVisibleToChecked(
      entry,
      ctx.identity.userId,
      audienceFor(ctx.identity),
    );
    if (isPolicyFailure(seen)) return unchecked(seen);
    if (!seen) return notFound();
    if (entry.computer) return computerPrompt();
    const runs = deps.stepRuns;
    const pick = ctx.body as { seen?: unknown } | null | undefined;
    if (typeof pick === "object" && pick !== null && "seen" in pick) {
      const { step } = entry;
      if (!step || !runs?.closeSeen)
        return fail(409, "not_runnable", "This ask has no result to close.");
      const refused = await runs.closeSeen({ ...entry, step }, pick.seen);
      return refused
        ? fail(refused.status, refused.code, refused.message)
        : noContent();
    }
    const run =
      entry.step && runs
        ? runs.routeOf(
            entry.step,
            entry.memberUserId,
            ctx.callerSessionIdHash,
            ctx.body,
          )
        : null;
    if (!runs || !run)
      return fail(409, "not_runnable", "This ask has no action to run.");
    if (!run.ok) return fail(run.status, run.code, run.message);
    // Claimed before the first await.
    if (running.has(id))
      return fail(409, "action_in_flight", "This action is running.");
    running.add(id);
    try {
      // The routes in order, to the end of the list even when the change
      // closes the ask on the way; the first refusal stops the run and
      // answers. The last route's answer is the run's.
      let res: { status: number; body: unknown } = { status: 204, body: null };
      for (const route of run.routes) {
        res = await runs.dispatch(ctx.identity, route, {
          askId: id,
          callerSessionIdHash: ctx.callerSessionIdHash,
          // None only on a hand-built context: refuse, never a frozen identity.
          resolveAgain: ctx.resolveAgain ?? (() => null),
        });
        if (res.status >= 400) break;
      }
      if (res.status < 400)
        return res.status === 204 ? noContent() : ok(res.body, res.status);
      return dispatchFailure(res);
    } finally {
      running.delete(id);
    }
  };

  // The member's Run of one of the ask's commands (task c3b91695). The run
  // starts here and ends in finishRun; the route answers at the start.
  const runCommand: RouteHandler = async (ctx) => {
    const runs = deps.commandRuns;
    const entry = readableBy(ctx.identity, ctx.params.askId);
    if (isPolicyFailure(entry)) return unchecked(entry);
    if (!entry || !deps.agent(entry.agentId) || !ctx.identity.userId)
      return notFound();
    if (entry.computer) return computerPrompt();
    if (!runs || entry.secret || entry.sudo || entry.messaging)
      return fail(409, "not_runnable", "This ask has no command to run.");
    const refusal = runs.refusal(ctx.identity, entry.agentId);
    if (refusal === "terminal_forbidden")
      return fail(
        403,
        refusal,
        "You cannot use this agent's terminal, so you cannot run its commands.",
      );
    if (refusal === "member_reach") return fail(403, refusal, RUN_NOT_YOURS);
    // A failure of the policy core: a bug, not a refusal (core.ts).
    if (refusal === "policy_facts_invalid" || refusal === "policy_engine_error")
      return fail(500, refusal);
    if (refusal === "agent_limited")
      return fail(403, refusal, "Run is off for agents below Standard access.");
    const command = (ctx.body as { command?: unknown } | null)?.command;
    if (typeof command !== "string" || !entry.commands?.includes(command))
      return fail(
        409,
        "command_changed",
        "The ask no longer has this command. Read it again.",
      );
    if (!isRunnableCommand(command))
      return fail(
        409,
        "command_not_runnable",
        "This command has characters that do not show, so it has no Run.",
      );
    // Claimed before the first await, until the run's end is handled.
    if (commandRunning.has(entry.id))
      return fail(409, "run_in_progress", "A command of this ask is running.");
    commandRunning.add(entry.id);
    const run: AskCommandRun = {
      command,
      by: ctx.identity.userId,
      startedAt: runs.now(),
      state: "running",
    };
    let started: { done: Promise<AskRunResult> };
    try {
      store.setRun(entry.id, command, run);
      started = await runs.start(entry.agentId, command);
    } catch (err) {
      commandRunning.delete(entry.id);
      try {
        store.setRun(entry.id, command, null);
      } catch (cleanup) {
        console.error(
          `[asks] ${entry.id}: a failed run stays running:`,
          cleanup,
        );
      }
      if (err instanceof AsksUnavailableError) throw err;
      console.error(`[asks] ${entry.id}: the command could not start:`, err);
      return fail(500, "run_failed", "The command could not start.");
    }
    const identity = ctx.identity;
    void started.done
      .then(
        (result) => finishRun(entry.id, entry.agentId, identity, run, result),
        (err: unknown) =>
          finishRun(entry.id, entry.agentId, identity, run, {
            exitCode: null,
            signal: null,
            timedOut: false,
            durationMs: runs.now() - run.startedAt,
            output: `The run failed: ${err instanceof Error ? err.message : String(err)}`,
          }),
      )
      .catch((err: unknown) =>
        console.error(`[asks] ${entry.id}: the end of a run failed:`, err),
      )
      .finally(() => commandRunning.delete(entry.id));
    return ok(run, 202);
  };

  // The end of a run. The store is read again: the ask can have closed, or
  // the agent can have dropped the command, while it ran. Then the agent
  // hears it: the ask's answer when every command of the ask has now
  // succeeded, else a notice.
  const finishRun = async (
    askId: string,
    agentId: string,
    identity: Identity,
    run: AskCommandRun,
    result: AskRunResult,
  ) => {
    const runs = deps.commandRuns!;
    const done: AskCommandRun = {
      ...run,
      state: "done",
      exitCode: result.exitCode,
      signal: result.signal,
      ...(result.timedOut ? { timedOut: true as const } : {}),
      durationMs: result.durationMs,
      output: result.output,
    };
    const member = deps.memberName(identity.userId ?? "") ?? "A member";
    const notice = () =>
      runs.notify(agentId, askRunNotice(askId, member, done), {
        askId,
        memberUserId: run.by,
        line: askRunLine(done),
      });
    const entry = store.get(askId);
    const written =
      entry && entry.commands?.includes(run.command)
        ? store.setRun(askId, run.command, done)
        : null;
    if (!written) return notice();
    const allSucceeded = (written.commands ?? []).every((command) =>
      written.runs?.some((r) => r.command === command && runSucceeded(r)),
    );
    // A failure of the policy core answers nothing for the member: the run's
    // notice goes to the agent, as for an ask the member no longer reads.
    const readable = readableBy(identity, askId);
    if (
      !allSucceeded ||
      delivering.has(askId) ||
      !readable ||
      isPolicyFailure(readable)
    )
      return notice();
    const text = askRunReply(written);
    delivering.add(askId);
    try {
      const accepted = await sendAnswer(
        identity,
        written,
        text,
        { dismissed: false, device: undefined },
        {
          kind: "close",
          how: { outcome: "replied", ...answeredBy(identity, text) },
        },
      );
      if (!accepted.ok) {
        console.warn(
          `[asks] ${askId}: the run's answer was refused (${accepted.code}); the ask stays open`,
        );
        return;
      }
    } finally {
      delivering.delete(askId);
    }
  };

  return { computerAnswer, runAction, runCommand };
}

export function askHandlers(deps: AsksDeps): Record<string, RouteHandler> {
  const { store } = deps;
  const context = askHandlerContext(deps);
  const {
    delivering,
    wire,
    closedWire,
    logWire,
    audienceFor,
    own,
    read,
    readableBy,
    unchecked,
    serveReference,
    notFound,
    computerPrompt,
    answerOnItsWay,
  } = context;
  const answers = askAnswers(deps, context);
  const {
    answer,
    ackPage,
    setPriority,
    simplify,
    rewrite,
    postpone,
    simplifyUndo,
  } = answers;
  const { create, edit } = askWrites(deps, context);
  const { computerAnswer, runAction, runCommand } = askRuns(
    deps,
    context,
    answers,
  );

  // The calling app as it is now, or null when it is gone (the token outlived
  // the record by a moment).
  const callerApp = (identity: Identity) => {
    const appName = identity.appName;
    if (identity.scope !== "app" || !appName) return null;
    const app = deps.app(appName);
    return app ? { appName, ...app } : null;
  };
  const appGone = () =>
    fail(404, "not_found", "this app is no longer registered");
  // The name AND the registration: a later app with a reused name never
  // reaches an earlier one's asks, which stay open on their agent.
  const openedBy = (
    entry: AskEntry,
    app: { appName: string; createdAt: number },
  ): boolean =>
    entry.app?.name === app.appName && entry.app.createdAt === app.createdAt;
  const appOwn = (
    app: { appName: string; createdAt: number },
    id: string,
  ): AskEntry | null => {
    const entry = store.get(id);
    return entry && openedBy(entry, app) ? entry : null;
  };

  return {
    "asks.runAction": guarded(runAction),
    "asks.computerAnswer": guarded(computerAnswer),
    "asks.runCommand": guarded(runCommand),
    "agents.createAsk": guarded((ctx) =>
      create(
        (ctx.body ?? {}) as Record<string, unknown>,
        () => {
          const agent = deps.agent(ctx.params.id);
          return agent
            ? {
                ok: true,
                agentId: ctx.params.id,
                agent,
                manager: agent.managerUserId,
              }
            : { ok: false, result: fail(404, "not_found", "No such agent.") };
        },
        ctx.form === "text",
      ),
    ),

    "agents.listAsks": guarded((ctx) =>
      ok(store.listForAgent(ctx.params.id).map(wire)),
    ),

    "agents.getAsk": guarded((ctx) => {
      const ask = read(ctx.params.askId, ctx.params.id);
      return ask ? ok(ask) : notFound();
    }),

    // A read file of the agent's own ask, open or closed (task a5fb19fa):
    // only a filename the ask lists. A copy is served from the agent's files
    // dir, a reference as asks.getFile serves it. The prune does not keep a
    // closed ask's copies, so they can be gone.
    "agents.getAskFile": guarded(async (ctx) => {
      const { id: agentId, askId, filename } = ctx.params;
      const entry =
        own(agentId, askId) ?? deps.history.get(agentId, askId)?.entry ?? null;
      const ref = entry?.readFiles?.find((f) => f.filename === filename);
      const noFile = () => fail(404, "not_found", "No such file in this ask.");
      if (!entry || !ref) return noFile();
      if (ref.path !== undefined)
        return (
          (await serveReference(entry, ref, ctx.query, ctx.req)) ?? noFile()
        );
      const path = deps.filePath(agentId, filename);
      if (!path) return noFile();
      return file(path, deps.contentTypeFor(filename), {
        ...deps.untrustedFileHeaders(),
        ...downloadHeader(ctx.query, filename),
      });
    }),

    // Any agent's ask by its id, open or closed, for a caller with the reach
    // of that agent's logs.
    "asks.get": guarded((ctx) => {
      const ask = read(ctx.params.askId);
      if (!ask) return notFound();
      // An ask with no agent has no logs: whoever may answer it reads it,
      // open or closed.
      if (askAgentId(ask) === null) {
        const entry =
          store.get(ask.id) ?? deps.history.getById(ask.id)?.entry ?? null;
        const seen = audienceFor(ctx.identity);
        return entry &&
          (askVisibleTo(entry, ctx.identity.userId, seen) ||
            askShownToOwnerAsOther(entry, ctx.identity.userId, seen))
          ? ok(ask)
          : notFound();
      }
      return deps.canReadAgentLogs(ctx.identity, ask.agentId)
        ? ok(ask)
        : notFound();
    }),

    "agents.editAsk": guarded((ctx) =>
      edit((ctx.body ?? {}) as Record<string, unknown>, ctx.params.askId, () =>
        own(ctx.params.id, ctx.params.askId),
      ),
    ),

    "agents.deleteAsk": guarded((ctx) => {
      const entry = own(ctx.params.id, ctx.params.askId);
      if (!entry) return notFound();
      if (entry.computer) return computerPrompt();
      if (delivering.has(entry.id)) return answerOnItsWay();
      if (
        entry.sudo &&
        deps.sudoRunInProgress?.(entry.agentId, entry.sudo.requestId)
      )
        return fail(
          409,
          "run_in_progress",
          "A sudo command of this agent is running. Try again when it ends.",
        );
      if (!store.remove(ctx.params.askId, { outcome: "withdrawn" }))
        return notFound();
      if (entry.secret) deps.onSecretWithdrawn?.(entry);
      return noContent();
    }),

    // The agent's closed asks, for any caller with the reach of its logs
    // (task ff590b5e). The agent may be killed: no live agent is required.
    "agents.askHistory": guarded((ctx) => {
      const query = parsePageQuery(ctx.query, "member");
      if (!query)
        return fail(
          400,
          "invalid_query",
          `the query takes member, before (a nextBefore) and limit (1 to ${ASK_HISTORY_LIMIT_MAX})`,
        );
      let memberUserId: string | undefined;
      if (query.filter !== undefined) {
        const member = deps.memberByName(query.filter);
        if (!member)
          return fail(
            422,
            "unknown_member",
            `No member named ${query.filter}.`,
          );
        memberUserId = member.id;
      }
      const page = deps.history.list(ctx.params.id, {
        limit: query.limit,
        ...(memberUserId !== undefined ? { memberUserId } : {}),
        ...(query.before !== undefined ? { before: query.before } : {}),
      });
      return ok({
        asks: page.items.map(closedWire),
        nextBefore: page.nextBefore,
      });
    }),

    // The agent's ask log (task 302e7ea4), with the history's reach: every
    // event of its asks, open or closed, newest first.
    "agents.askEvents": guarded((ctx) => {
      const query = parsePageQuery(ctx.query, "askId");
      if (!query)
        return fail(
          400,
          "invalid_query",
          `the query takes askId, before (a nextBefore) and limit (1 to ${ASK_HISTORY_LIMIT_MAX})`,
        );
      const page = deps.history.listEvents(ctx.params.id, {
        limit: query.limit,
        ...(query.filter !== undefined ? { askId: query.filter } : {}),
        ...(query.before !== undefined ? { before: query.before } : {}),
      });
      return ok({
        events: page.items.map(logWire),
        nextBefore: page.nextBefore,
      });
    }),

    "asks.appCreate": guarded((ctx) => {
      const app = callerApp(ctx.identity);
      if (!app) return appGone();
      return create(
        (ctx.body ?? {}) as Record<string, unknown>,
        (body) => {
          // A step is an agent's flow: the agent completes it.
          if (body.step !== undefined)
            return {
              ok: false,
              result: fail(
                400,
                "invalid_request",
                "an app cannot open a step ask",
              ),
            };
          if (!app.targetAgentId)
            return {
              ok: false,
              result: fail(
                409,
                "no_target",
                "this app was not registered by an agent, so no agent can receive the answer",
              ),
            };
          const agent = deps.agent(app.targetAgentId);
          if (!agent)
            return {
              ok: false,
              result: fail(
                404,
                "target_gone",
                "this app's message target no longer exists; its owner must point it at a live agent",
              ),
            };
          // As a chosen message target: only with a live owner agent.
          if (
            (body.member !== undefined || body.room !== undefined) &&
            !actsForAgent(ctx.identity)
          )
            return {
              ok: false,
              result: fail(
                403,
                "forbidden",
                "this app has no live owner agent, so its asks go to its owner only",
              ),
            };
          if (
            body.member === undefined &&
            body.room === undefined &&
            !app.ownerUserId
          )
            return {
              ok: false,
              result: fail(
                409,
                "no_owner",
                "this app has no owner to receive the ask",
              ),
            };
          return {
            ok: true,
            agentId: app.targetAgentId,
            agent,
            manager: app.ownerUserId,
            app: { name: app.appName, createdAt: app.createdAt },
          };
        },
        ctx.form === "text",
      );
    }),

    "asks.appList": guarded((ctx) => {
      const app = callerApp(ctx.identity);
      if (!app) return appGone();
      return ok(
        store
          .listAll()
          .filter((entry) => openedBy(entry, app))
          .map(wire),
      );
    }),

    "asks.appGet": guarded((ctx) => {
      const app = callerApp(ctx.identity);
      if (!app) return appGone();
      const entry = appOwn(app, ctx.params.askId);
      return entry ? ok(wire(entry)) : notFound();
    }),

    "asks.appEdit": guarded((ctx) => {
      const app = callerApp(ctx.identity);
      if (!app) return appGone();
      return edit(
        (ctx.body ?? {}) as Record<string, unknown>,
        ctx.params.askId,
        () => appOwn(app, ctx.params.askId),
        { app: app.appName },
      );
    }),

    "asks.appDelete": guarded((ctx) => {
      const app = callerApp(ctx.identity);
      if (!app) return appGone();
      if (!appOwn(app, ctx.params.askId)) return notFound();
      if (delivering.has(ctx.params.askId)) return answerOnItsWay("app");
      return store.remove(ctx.params.askId, {
        outcome: "withdrawn",
        app: app.appName,
      })
        ? noContent()
        : notFound();
    }),

    "asks.list": guarded((ctx) => {
      const userId = ctx.identity.userId;
      if (!userId) return ok([]);
      const seen = audienceFor(ctx.identity);
      return ok(
        store
          .listAll()
          .filter((entry) => askVisibleTo(entry, userId, seen))
          .map((entry) =>
            askMemberWire(entry, (id) => deps.memberName(id), seen),
          ),
      );
    }),

    "asks.listOthers": guarded((ctx) => {
      const userId = ctx.identity.userId;
      const seen = audienceFor(ctx.identity);
      if (!userId || !seen.isOfficeOwner(userId))
        return fail(
          403,
          "forbidden",
          "Only an office owner can list other members' asks.",
        );
      return ok(
        store
          .listAll()
          .filter((entry) => askShownToOwnerAsOther(entry, userId, seen))
          .map(wire),
      );
    }),

    "asks.reply": guarded(answer(false)),
    "asks.dismiss": guarded(answer(true)),
    "asks.simplify": guarded(simplify),
    "asks.rewrite": guarded(rewrite),
    "asks.postpone": guarded(postpone),
    "asks.ack": guarded(ackPage),
    "asks.setPriority": guarded(setPriority),
    "asks.simplifyUndo": guarded(simplifyUndo),
    // A file the ask references where it is, for the ask's member. An office
    // owner gets the file of another member's ask too.
    "asks.getFile": guarded(async (ctx) => {
      const entry = readableBy(ctx.identity, ctx.params.askId);
      if (isPolicyFailure(entry)) return unchecked(entry);
      const ref = entry?.readFiles?.find(
        (f) => f.filename === ctx.params.filename && f.path !== undefined,
      );
      return (
        (entry &&
          ref &&
          (await serveReference(entry, ref, ctx.query, ctx.req))) ??
        fail(404, "not_found", "No such file in an open ask.")
      );
    }),
  };
}
