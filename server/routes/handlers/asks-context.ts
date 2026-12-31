// What the ask handler files share (asks.ts, asks-answer.ts, asks-write.ts,
// asks-runs.ts).

import type { AskHistoryRecord, AskLogRecord } from "../../ask-history.ts";
import {
  fail,
  type HandlerErrorStatus,
  type RouteHandler,
} from "../executor.ts";
import { downloadHeader } from "../../mime-types.ts";
import type { Identity } from "../../identity/index.ts";
import type {
  AskClosure,
  AskEntry,
  AskEvent,
  AskReadFile,
} from "../../../shared/types.ts";
import type {
  AskAgentWire,
  AskClosedWire,
  AskEventWire,
  AskLogEventWire,
} from "../../../shared/contract-shapes.ts";
import type { PolicyFailure } from "../../policy/core.ts";
import { isPolicyFailure } from "../../policy/schedules.ts";
import {
  askAudienceFor,
  askViewFor,
  type AskAudienceDeps,
} from "../../ask-audience.ts";
import { askAgentWire } from "../../ask-wire.ts";
import type { AsksDeps } from "./asks.ts";

export type HandlerResult = Awaited<ReturnType<RouteHandler>>;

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
export function askHandlerContext(deps: AsksDeps) {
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
    ...(deps.appOsUser ? { appOsUser: deps.appOsUser } : {}),
    ...(deps.mcpSignInsOf ? { mcpSignInsOf: deps.mcpSignInsOf } : {}),
    ...(deps.companyLines ? { companyLines: deps.companyLines } : {}),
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

  const messagingDraft = (message: string) =>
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

export type AskHandlerContext = ReturnType<typeof askHandlerContext>;
