// The member's answer to an ask, and its way to the agent. The store and the
// route map: asks.ts.

import {
  GMAIL_DRAFT_UNKNOWN,
  GMAIL_PUT_OPTION,
} from "../../gmail/draft-answers.ts";
import {
  DRAFT_OPTIONS,
  DRAFT_SEND_OPTION,
  type MessagingAnswerInput,
  type MessagingAnswerResult,
} from "../../messaging/replies.ts";
import {
  ok,
  fail,
  noContent,
  type HandlerErrorStatus,
  type RouteHandler,
  type RouteHandlerContext,
} from "../executor.ts";
import type { Identity } from "../../identity/index.ts";
import {
  ASK_DISMISSED_TEXT,
  ASK_POSTPONED_TEXT,
  ASK_SIMPLIFY_TEXT,
  automateOffered,
  ASK_SIMPLIFY_UNDO_TEXT,
  isValidPriority,
  type AskCloseInput,
  type AskAnswerStep,
  type AskAnswerTryId,
  type AskEntry,
  type AskRuleSave,
  type AskStep,
} from "../../../shared/types.ts";
import type { AskDraftedRes } from "../../../shared/contract-shapes.ts";
import type { UserSendAcceptance } from "../../internal-types.ts";
import { isPolicyFailure } from "../../policy/schedules.ts";
import { askAgentId, ASK_PROMPT_MAX, ringsNobody } from "../../asks.ts";
import { AsksUnavailableError } from "../../ask-persistence.ts";
import { askAutomateRule } from "../../ask-audience.ts";
import { askMemberWire } from "../../ask-wire.ts";
import { languageFromAcceptLanguage } from "../../../shared/languages.ts";
import { USER_CLIENT_MESSAGE_ID_MAX } from "../../user-send-dedupe.ts";
import type { AsksDeps } from "./asks.ts";
import type { HandlerResult, AskHandlerContext } from "./asks-context.ts";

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

// Stops the page's own copy of a Send that may have gone out, right before it
// would leave (answerDraft).
class CopyOfASend extends Error {}
// The ask stays open with a question of the messaging app.
const ASKS_BACK = { status: "question" } as const;
const SENT_BEFORE: MessagingAnswerResult = {
  kind: "fail",
  status: 504,
  code: "messaging_send_unknown",
  error:
    "Your reply may have gone out. Check the chat before you send it again.",
};
const IN_GMAIL_BEFORE: MessagingAnswerResult = {
  ...SENT_BEFORE,
  error: GMAIL_DRAFT_UNKNOWN,
};
const toGmail = ({ messaging }: AskEntry) => messaging?.email?.mode === "draft";

// What a member does with an ask: a reply, a dismiss, a postpone, a rewrite, an
// ack and a priority, and the one way an answer reaches the agent (sendAnswer).
export function askAnswers(deps: AsksDeps, context: AskHandlerContext) {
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

  // The tries that run now, by ask, member and id: the outcome each gets.
  const tries = new Map<string, Promise<HandlerResult>>();
  // The same try again (task c7fadbcf): a page that got no answer from the
  // office posts the same body again, with the same clientMessageId. The first
  // one may have arrived, and only its reply was lost. So a copy of a try that
  // still runs gets that one's outcome, and a copy of an answer the agent has
  // is done, whatever became of the ask since. A refused try is not kept. An
  // id is a browser's only.
  const oncePerTry =
    (
      run: (
        ctx: RouteHandlerContext,
        sentAs: AskAnswerTryId | undefined,
      ) => Promise<HandlerResult>,
    ): RouteHandler =>
    async (ctx) => {
      const { clientMessageId } = (ctx.body ?? {}) as Record<string, unknown>;
      if (clientMessageId === undefined) return run(ctx, undefined);
      const { scope, userId } = ctx.identity;
      if (scope !== "user" || userId === null)
        return fail(
          400,
          "client_message_id_not_supported",
          "clientMessageId is supported only for browser senders.",
        );
      if (
        typeof clientMessageId !== "string" ||
        clientMessageId === "" ||
        clientMessageId.length > USER_CLIENT_MESSAGE_ID_MAX
      )
        return fail(
          400,
          "invalid_client_message_id",
          `clientMessageId must be a string of 1 to ${USER_CLIENT_MESSAGE_ID_MAX} characters.`,
        );
      const { askId } = ctx.params;
      const sentAs = { clientMessageId, byUserId: userId };
      const key = JSON.stringify([askId, userId, clientMessageId]);
      const first = tries.get(key);
      if (first) return first;
      if (alreadyTaken(askId, sentAs)) return noContent();
      const outcome = run(ctx, sentAs);
      tries.set(key, outcome);
      try {
        return await outcome;
      } finally {
        tries.delete(key);
      }
    };
  // Whether the agent has the answer of this try: the last answer of the open
  // ask, or of the closed one's record. A mark that its settle could not clear
  // is looked up as the boot does it.
  const alreadyTaken = (askId: string, sentAs: AskAnswerTryId): boolean => {
    const same = (other: AskAnswerTryId | undefined) =>
      other?.clientMessageId === sentAs.clientMessageId &&
      other.byUserId === sentAs.byUserId;
    const open = store.get(askId);
    if (open)
      return (
        same(open.lastAnswer) ||
        (same(open.answering?.sentAs) &&
          deps.askAnswerReached?.(open.agentId, askId, open.answering!.id) ===
            true)
      );
    try {
      return same(deps.history.getById(askId)?.entry.lastAnswer);
    } catch (err) {
      console.error(`[asks] ${askId}: could not read the history:`, err);
      return false;
    }
  };

  // Close an answered ask with no agent: no message goes, so there is no
  // mark (sendAnswer). A failed write is logged and the entry stays open.
  const close = (
    entry: AskEntry,
    how: AskCloseInput,
    sentAs: AskAnswerTryId | undefined,
  ) => {
    try {
      store.remove(entry.id, how, sentAs);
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
    sentAs?: AskAnswerTryId,
  ): Promise<UserSendAcceptance> => {
    let answerId: string | null;
    try {
      answerId = store.sendingAnswer(entry.id, then, sentAs);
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
    entry: AskEntry,
    status: HandlerErrorStatus,
    reason?: string,
  ): HandlerResult => {
    const { id, messaging, options } = entry;
    const [done, button, again] = messaging?.change
      ? ["The change is done", options?.[0], "Nothing changes twice."]
      : toGmail(entry)
        ? ["The draft is in Gmail", GMAIL_PUT_OPTION, "No second one is made."]
        : [
            "Your reply went out",
            DRAFT_SEND_OPTION,
            "The reply will not go out twice.",
          ];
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
      `${done}, but the agent was not told.` +
        (why ? ` ${why}` : "") +
        (!resend
          ? ""
          : ` Press ${button ?? "the button"} again to tell the agent. ${again}`),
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
    sentAs: AskAnswerTryId | undefined,
  ): Promise<HandlerResult> => {
    if (!deps.messaging)
      return messagingDraft(
        "Replies to messaging contacts are not available in this office.",
      );
    delivering.add(entry.id);
    // The mark goes on before the reply leaves, so a restart mid-send leaves
    // the draft marked (task 9bc398c2). A failed write stops the send.
    // The mark names its try, so the page's own copy of a Send that may have
    // gone out stops here (task c7fadbcf): only a new tap sends again. A draft
    // whose reply is known to be out never comes to this point, and its copy
    // tells the agent. An edit or a delete of a message is safe to repeat.
    const markedBefore = entry.messaging?.mayHaveGoneOut === true;
    const tryId = sentAs?.clientMessageId;
    const isCopy =
      markedBefore &&
      entry.messaging?.change === undefined &&
      tryId !== undefined &&
      entry.messaging?.sendTryId === tryId;
    let markedNow = false;
    const asksNow = entry.messaging?.question !== undefined;
    // The app's question is over: Send and Don't send are back.
    const endQuestion = () => {
      if (!asksNow) return;
      try {
        store.endMessagingQuestion(entry.id, DRAFT_OPTIONS);
      } catch (err) {
        console.error(
          `[asks] ${entry.id}: the question could not be taken off:`,
          err,
        );
      }
    };
    const acceptLanguage = ctx.req.headers.get("accept-language");
    try {
      // The page's own copy of the answer that brought the question.
      if (tryId !== undefined && entry.messaging?.question?.tryId === tryId)
        return ok(ASKS_BACK);
      const withLanguage =
        acceptLanguage === null
          ? input
          : { ...input, language: languageFromAcceptLanguage(acceptLanguage) };
      const res = await deps.messaging
        .answer(entry, withLanguage, () => {
          if (isCopy) throw new CopyOfASend();
          if (markedBefore && tryId === undefined) return;
          store.markSendUnknown(entry.id, tryId);
          markedNow = !markedBefore;
        })
        .catch((err: unknown) => {
          if (err instanceof CopyOfASend)
            return toGmail(entry) ? IN_GMAIL_BEFORE : SENT_BEFORE;
          throw err;
        });
      if (res.kind === "question") {
        const asked = store.askMessagingQuestion(
          entry.id,
          { ...res.question, ...(tryId !== undefined ? { tryId } : {}) },
          { mayHaveGoneOut: markedBefore, memberAdded: res.memberAdded },
        );
        // The agent took the draft back meanwhile.
        return asked
          ? ok(ASKS_BACK)
          : closedOrNotFound(ctx.identity, ctx.params.askId);
      }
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
            store.markSendUnknown(entry.id, tryId);
          } catch (err) {
            console.error(
              `[asks] ${entry.id} may have gone out, but the mark could not be saved:`,
              err,
            );
          }
        if (res.questionEnds) endQuestion();
        return fail(res.status, res.code, res.error);
      }
      // The reply is out, or in Gmail.
      const done = res.sent || res.drafted !== undefined;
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
          sentAs,
        );
      } catch (err) {
        if (!done) throw err;
        console.error(
          `[asks] ${entry.id}: the reply went out, but the agent could not be told:`,
          err,
        );
        endQuestion();
        return sentNotTold(entry, 500);
      }
      if (!result.ok) {
        if (!done) return fail(result.status, result.code, result.message);
        endQuestion();
        return sentNotTold(entry, result.status, result.message);
      }
      if (res.drafted)
        return ok({
          status: "drafted",
          ...res.drafted,
        } satisfies AskDraftedRes);
      return res.refusal
        ? fail(res.refusal.status, res.refusal.code, res.refusal.error)
        : noContent();
    } finally {
      delivering.delete(entry.id);
    }
  };

  const answer = (dismissed: boolean): RouteHandler =>
    oncePerTry(async (ctx, sentAs) => {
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
        close(
          entry,
          {
            outcome: "dismissed",
            ...answeredBy(ctx.identity, checked.text),
          },
          sentAs,
        );
        return noContent();
      }
      if (entry.messaging)
        return answerDraft(
          ctx,
          entry,
          { dismissed, text: checked.text },
          device,
          sentAs,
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
          sentAs,
        );
        if (!result.ok) return fail(result.status, result.code, result.message);
        return noContent();
      } finally {
        delivering.delete(entry.id);
      }
    });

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
        userId,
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
        userId,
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
    sentAs?: AskAnswerTryId,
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
        sentAs,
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
        sentAs,
      );
      if (!result.ok) return fail(result.status, result.code, result.message);
      return noContent();
    } finally {
      delivering.delete(entry.id);
    }
  };

  const simplify: RouteHandler = (ctx) => requestRewrite(ctx, "none");
  const rewrite = oncePerTry((ctx, sentAs) =>
    requestRewrite(ctx, "rewrite", sentAs),
  );

  // Put the ask off (task 1466ea8b): it closes as postponed, and the agent
  // reads the member's note, for example when to ask again, or "Not now".
  const postpone = oncePerTry(async (ctx, sentAs) => {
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
        sentAs,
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
        sentAs,
      );
      if (!result.ok) return fail(result.status, result.code, result.message);
      return noContent();
    } finally {
      delivering.delete(entry.id);
    }
  });

  // Withdraw a simplify request the agent has not acted on yet: the agent is
  // told, and the mark goes once it has the message.
  // The agent's rewrite can land while the message is on its way: then the
  // store leaves the entry as the rewrite made it.
  const simplifyUndo: RouteHandler = async (ctx) => {
    const checked = answerable(ctx, "none");
    if (!checked.ok) return checked.result;
    const { entry, device } = checked;
    if (entry.messaging)
      return messagingDraft(
        `Answer ${(entry.options ?? []).join(" or ") || "the draft"}.`,
      );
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
