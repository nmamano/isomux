// The asks file, ~/.isomux/asks.json: its load, its save, and the check of each
// entry it holds. The store is in asks.ts.

import { DRAFT_OPTIONS } from "./messaging/replies.ts";
import { readFileSync, renameSync } from "fs";
import { isAbsolute } from "path";
import { atomicWriteFileSync } from "./persistence.ts";
import { errMessage } from "../shared/errors.ts";
import {
  ASK_OUTCOMES,
  isValidPriority,
  type AskEntry,
  type AskOutcome,
  type SecretAskRequest,
  type SudoAskRequest,
} from "../shared/types.ts";

export type AskLoadResult =
  | { kind: "missing" }
  | { kind: "data"; value: unknown }
  | { kind: "corrupt" }
  | { kind: "unreadable" };

export interface AskPersistence {
  load(): AskLoadResult;
  // Durable write. MUST THROW on failure.
  save(entries: AskEntry[]): void;
  // Move a corrupt file aside. False when it could not be moved.
  quarantine(): boolean;
}

export function createAskFilePersistence(path: string): AskPersistence {
  return {
    load() {
      let text: string;
      try {
        text = readFileSync(path, "utf-8");
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT")
          return { kind: "missing" };
        console.error(`[asks] cannot read ${path}: ${errMessage(err)}`);
        return { kind: "unreadable" };
      }
      try {
        return { kind: "data", value: JSON.parse(text) };
      } catch {
        return { kind: "corrupt" };
      }
    },
    save(entries) {
      atomicWriteFileSync(path, JSON.stringify(entries, null, 2));
    },
    quarantine() {
      const aside = `${path}.corrupt-${Date.now()}`;
      try {
        renameSync(path, aside);
        console.error(`[asks] ${path} is corrupt; moved it to ${aside}`);
        return true;
      } catch (err) {
        console.error(
          `[asks] ${path} is corrupt and could not be moved aside: ${errMessage(err)}`,
        );
        return false;
      }
    },
  };
}

export class AsksUnavailableError extends Error {
  constructor() {
    super("The asks store is unavailable.");
  }
}

function isSudoAskRequest(v: unknown): v is SudoAskRequest {
  return (
    isObject(v) &&
    typeof v.requestId === "string" &&
    v.requestId !== "" &&
    typeof v.command === "string" &&
    v.command !== "" &&
    typeof v.cwd === "string"
  );
}

function isSecretAskRequest(v: unknown): v is SecretAskRequest {
  if (typeof v !== "object" || v === null) return false;
  const r = v as Record<string, unknown>;
  const form = r.form as Record<string, unknown> | null;
  return (
    typeof r.requestId === "string" &&
    r.requestId.length > 0 &&
    (r.scope === "personal" || r.scope === "office") &&
    typeof r.name === "string" &&
    Array.isArray(r.hosts) &&
    r.hosts.every((h) => typeof h === "string") &&
    typeof form === "object" &&
    form !== null &&
    typeof form.kind === "string" &&
    typeof r.reason === "string" &&
    (r.app === undefined ||
      (isObject(r.app) &&
        typeof r.app.name === "string" &&
        typeof r.app.createdAt === "number")) &&
    (r.ownerUserId === undefined || typeof r.ownerUserId === "string") &&
    (r.answerUserId === undefined || typeof r.answerUserId === "string") &&
    // Any non-empty string, as an ask's link: checked on write only.
    (r.link === undefined || (typeof r.link === "string" && r.link !== "")) &&
    // A Discord bot request's application (task f242899f): any string,
    // checked on write only.
    (r.applicationId === undefined || typeof r.applicationId === "string") &&
    // The kind (task c71cb60f; discord-bot, task c92d60f4): absent for a
    // secret. Only a secret and a pass-on (task 65bfe3a8) name an app; only an MCP server request
    // proposes a URL and a sign-in. Any other
    // non-empty kind loads, as a link does: a kind from a later release
    // cannot fail the file after a rollback (the request cannot be saved
    // here, only declined).
    (r.kind === undefined
      ? r.url === undefined && r.secret === undefined
      : r.kind === "variable" ||
          r.kind === "discord-bot" ||
          r.kind === "telegram-bot"
        ? r.app === undefined && r.url === undefined && r.secret === undefined
        : r.kind === "pass-on"
          ? // A previous manager's consent (task 65bfe3a8): for one app,
            // paired with the new manager's request.
            r.app !== undefined &&
            typeof r.toUserId === "string" &&
            r.toUserId !== "" &&
            typeof r.pairRequestId === "string" &&
            r.pairRequestId !== "" &&
            r.url === undefined &&
            r.secret === undefined
          : r.kind === "mcp-server"
            ? r.app === undefined &&
              (r.url === undefined || typeof r.url === "string") &&
              (r.secret === undefined || typeof r.secret === "string") &&
              (r.oauth === undefined || r.oauth === true)
            : typeof r.kind === "string" && r.kind !== "")
  );
}

// A non-empty list whose every element passes `item`.
function isListOf<T>(v: unknown, item: (x: unknown) => boolean): v is T[] {
  return Array.isArray(v) && v.length > 0 && v.every(item);
}
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null;
const isFilePayload = (v: unknown) =>
  isObject(v) && typeof v.cwd === "string" && typeof v.path === "string";
const isAttachment = (v: unknown) =>
  isObject(v) &&
  typeof v.filename === "string" &&
  v.filename !== "" &&
  typeof v.originalName === "string" &&
  typeof v.mediaType === "string" &&
  typeof v.size === "number";
// A copy, or a reference: the route serves whatever `path` names, so only an
// absolute path loads.
// The closes a member's answer makes: a reply (also a command run's), a
// dismiss (also a rule declined) and a postpone. Only these are taken back.
export const ANSWER_CLOSES: ReadonlySet<AskOutcome> = new Set<AskOutcome>([
  "replied",
  "dismissed",
  "postponed",
]);

const RUN_STATES: readonly string[] = ["running", "done", "lost"];
const isAskCommandRun = (v: unknown) =>
  isObject(v) &&
  typeof v.command === "string" &&
  typeof v.by === "string" &&
  typeof v.startedAt === "number" &&
  typeof v.state === "string" &&
  RUN_STATES.includes(v.state) &&
  (v.exitCode === undefined ||
    v.exitCode === null ||
    typeof v.exitCode === "number") &&
  (v.signal === undefined ||
    v.signal === null ||
    typeof v.signal === "string") &&
  (v.timedOut === undefined || v.timedOut === true) &&
  (v.durationMs === undefined || typeof v.durationMs === "number") &&
  (v.output === undefined || typeof v.output === "string");

const isAskReadFile = (v: unknown) =>
  isAttachment(v) &&
  isObject(v) &&
  (v.path === undefined || (typeof v.path === "string" && isAbsolute(v.path)));

const isComputerAskPrompt = (v: unknown) =>
  isObject(v) &&
  typeof v.promptId === "string" &&
  v.promptId !== "" &&
  typeof v.computerId === "string" &&
  v.computerId !== "" &&
  typeof v.computerName === "string" &&
  typeof v.app === "string" &&
  typeof v.whole === "boolean";

// Four shapes: a plain ask, a personal secret request and a sudo request are
// for one member; an office secret request is for every office owner and
// names no member. A secret or sudo request has no link and no options.
const PAGE_DELIVERY_STATES: readonly string[] = [
  "not_delivered",
  "delivered",
  "failed",
];
// One recipient's send record: the pager's PagerDelivery shape.
const isPageDelivery = (v: unknown) =>
  isObject(v) &&
  typeof v.state === "string" &&
  PAGE_DELIVERY_STATES.includes(v.state) &&
  typeof v.sends === "number" &&
  (v.lastAttemptAt === undefined || typeof v.lastAttemptAt === "number") &&
  (v.lastFailure === undefined || typeof v.lastFailure === "string") &&
  (v.resolvedNotice === undefined ||
    v.resolvedNotice === "pending" ||
    v.resolvedNotice === "done");
// Who acked and when, only on an acked page.
function isAskPage(v: unknown): boolean {
  if (!isObject(v) || !isObject(v.delivery)) return false;
  if (v.key !== undefined && typeof v.key !== "string") return false;
  if (
    v.pageId !== undefined &&
    (typeof v.pageId !== "string" || v.pageId.length === 0)
  )
    return false;
  if (v.raiseCount !== undefined && typeof v.raiseCount !== "number")
    return false;
  if (v.lastRaisedAt !== undefined && typeof v.lastRaisedAt !== "number")
    return false;
  if (!Object.values(v.delivery).every(isPageDelivery)) return false;
  if (v.state === "ringing")
    return v.ackedByUserId === undefined && v.ackedAt === undefined;
  return (
    v.state === "acked" &&
    typeof v.ackedByUserId === "string" &&
    typeof v.ackedAt === "number"
  );
}

// An automate request (task 1b4dfa91). A malformed one fails the file, as
// any bad field does: it never loads as a plain ask the member could answer
// a second time.
function isAutomateRequest(v: unknown): boolean {
  if (!isObject(v)) return false;
  if (
    typeof v.at !== "number" ||
    typeof v.words !== "string" ||
    (v.byUserId !== undefined && typeof v.byUserId !== "string")
  )
    return false;
  if (v.answer === undefined) return true;
  const a = v.answer;
  return (
    isObject(a) &&
    (a.outcome === "replied" ||
      a.outcome === "dismissed" ||
      a.outcome === "postponed") &&
    typeof a.at === "number" &&
    (a.text === undefined || typeof a.text === "string")
  );
}

// A change to a posted message that a draft waits on (task bf6e1771). A kind
// that this release does not know loads, as an unknown app does.
const isMessagingChange = (v: unknown) =>
  isObject(v) &&
  typeof v.kind === "string" &&
  ((v.kind !== "edit" && v.kind !== "delete") ||
    (typeof v.messageId === "string" &&
      typeof v.oldText === "string" &&
      (v.oldPending === undefined ||
        isListOf(v.oldPending, (t) => typeof t === "string"))));

const isOptString = (v: unknown) => v === undefined || typeof v === "string";

// An answer's close as the mark keeps it (AskCloseInput).
function isAskCloseInput(v: unknown): boolean {
  return (
    isObject(v) &&
    (ASK_OUTCOMES as readonly unknown[]).includes(v.outcome) &&
    isOptString(v.byUserId) &&
    isOptString(v.answer) &&
    isOptString(v.app) &&
    isOptString(v.automate) &&
    isOptString(v.rule)
  );
}

// An answer's mark (task 3d7c839e). A step whose kind this release does not
// know loads, so a file a later release wrote is not moved aside on a
// downgrade; its boot drops it. A known kind must be whole.
function isAskAnswering(v: unknown): boolean {
  if (
    !isObject(v) ||
    typeof v.id !== "string" ||
    v.id === "" ||
    typeof v.at !== "number" ||
    !isOptTryId(v.sentAs) ||
    !isObject(v.then) ||
    typeof v.then.kind !== "string"
  )
    return false;
  const then = v.then;
  switch (then.kind) {
    case "close":
      return isAskCloseInput(then.how);
    case "automate":
      return (
        isOptString(then.byUserId) &&
        typeof then.words === "string" &&
        (then.answer === undefined ||
          (isObject(then.answer) &&
            (then.answer.outcome === "replied" ||
              then.answer.outcome === "dismissed" ||
              then.answer.outcome === "postponed") &&
            isOptString(then.answer.text)))
      );
    case "simplify":
      return (
        isOptString(then.byUserId) &&
        isOptString(then.words) &&
        isOptString(then.automate)
      );
    case "simplifyUndo":
      return isOptString(then.byUserId);
    default:
      return true;
  }
}

export const KNOWN_ANSWER_STEPS: ReadonlySet<string> = new Set([
  "close",
  "automate",
  "simplify",
  "simplifyUndo",
]);

// The entry without its answer's mark: what a close records and a reopen
// brings back, and the entry once its answer is settled or dropped.
export function withoutMark({
  answering: _mark,
  ...entry
}: AskEntry): AskEntry {
  return entry;
}

// One try of an answer (AskAnswerTryId), or none.
const isOptTryId = (v: unknown): boolean =>
  v === undefined ||
  (isObject(v) &&
    typeof v.clientMessageId === "string" &&
    typeof v.byUserId === "string");

const isGmailAnswer = (v: unknown) =>
  isObject(v) &&
  typeof v.connectedAt === "number" &&
  isObject(v.args) &&
  (v.mode === undefined
    ? typeof v.args.messageId === "string"
    : v.mode === "draft" &&
      typeof v.threadId === "string" &&
      typeof v.args.replyToMessageId === "string" &&
      typeof v.args.subject === "string") &&
  typeof v.args.body === "string" &&
  typeof v.args.htmlBody === "string" &&
  isListOf(v.args.to, (to) => typeof to === "string") &&
  v.args.to.length === 1;

const isMessagingQuestion = (v: unknown) =>
  isObject(v) &&
  typeof v.title === "string" &&
  typeof v.text === "string" &&
  typeof v.state === "string" &&
  isOptString(v.tryId) &&
  isListOf(
    v.choices,
    (c) =>
      isObject(c) && typeof c.value === "string" && typeof c.label === "string",
  );

// A stored draft without a part that this release cannot read: one bad draft
// must not set the whole asks file aside. Without its email it is refused at
// the Send; without its question it is at Send and Don't send again.
export function withSoundDraft(entry: AskEntry): AskEntry {
  if (!entry.messaging) return entry;
  const { email, question, memberAdded, ...messaging } = entry.messaging;
  const asks = question !== undefined && isMessagingQuestion(question);
  return {
    ...entry,
    ...(question !== undefined && !asks ? { options: DRAFT_OPTIONS } : {}),
    messaging: {
      ...messaging,
      ...(isGmailAnswer(email) ? { email } : {}),
      ...(asks ? { question } : {}),
      ...(typeof memberAdded === "string" ? { memberAdded } : {}),
    },
  };
}

export function isAskEntry(v: unknown): v is AskEntry {
  if (typeof v !== "object" || v === null) return false;
  const r = v as Record<string, unknown>;
  if (!(
    typeof r.id === "string" &&
    r.id.length > 0 &&
    typeof r.agentId === "string" &&
    typeof r.prompt === "string" &&
    typeof r.createdAt === "number" &&
    typeof r.updatedAt === "number"
  ))
    return false;
  const hasMember =
    typeof r.memberUserId === "string" && r.memberUserId.length > 0;
  if (
    r.office !== undefined &&
    !(
      isObject(r.office) &&
      typeof r.office.feature === "string" &&
      r.office.feature !== "" &&
      typeof r.office.name === "string"
    )
  )
    return false;
  // An ask with no agent (task 74e8fc07): a page from the office or an app,
  // for one member, with nothing that needs an agent to read an answer. An
  // agent's ask never has the office source.
  if (r.agentId === "") {
    if (
      !hasMember ||
      r.page === undefined ||
      (r.office === undefined) === (r.app === undefined) ||
      r.room !== undefined ||
      r.otherMemberUserIds !== undefined ||
      r.options !== undefined ||
      r.recommended !== undefined ||
      r.link !== undefined ||
      r.commands !== undefined ||
      r.editFiles !== undefined ||
      r.readFiles !== undefined ||
      r.step !== undefined ||
      r.secret !== undefined ||
      r.sudo !== undefined ||
      r.messaging !== undefined
    )
      return false;
  } else if (r.office !== undefined) return false;
  // A shared ask (task 9461c464): named members or the room, never both, on
  // a plain ask only, and always with memberUserId for an older server.
  if (r.otherMemberUserIds !== undefined || r.room !== undefined) {
    if (
      !hasMember ||
      (r.otherMemberUserIds !== undefined && r.room !== undefined) ||
      (r.room !== undefined && r.room !== true) ||
      (r.otherMemberUserIds !== undefined &&
        !isListOf(
          r.otherMemberUserIds,
          (u) => typeof u === "string" && u !== "",
        )) ||
      r.secret !== undefined ||
      r.sudo !== undefined ||
      r.step !== undefined ||
      r.messaging !== undefined
    )
      return false;
  }
  // Any non-empty string: the handlers check a link against the office pages on write,
  // and the card draws only one it knows, so a page a later release drops
  // cannot fail the file.
  if (r.link !== undefined && (typeof r.link !== "string" || r.link === ""))
    return false;
  if (r.sessionId !== undefined && typeof r.sessionId !== "string")
    return false;
  if (
    r.app !== undefined &&
    !(
      isObject(r.app) &&
      typeof r.app.name === "string" &&
      r.app.name !== "" &&
      typeof r.app.createdAt === "number"
    )
  )
    return false;
  // A step (task c71cb60f): any non-empty kind, as for a link, so a step a
  // later release adds cannot fail the file; this release never closes it.
  if (
    r.step !== undefined &&
    !(isObject(r.step) && typeof r.step.kind === "string" && r.step.kind !== "")
  )
    return false;
  if (r.stepAt !== undefined && typeof r.stepAt !== "number") return false;
  // The bounds are checked on write only, as for a link.
  if (
    r.options !== undefined &&
    !(
      Array.isArray(r.options) &&
      r.options.length > 0 &&
      r.options.every((o) => typeof o === "string" && o !== "")
    )
  )
    return false;
  // A mark needs options; that it names one of them is a write check only.
  if (
    r.recommended !== undefined &&
    !(
      typeof r.recommended === "string" &&
      r.recommended !== "" &&
      r.options !== undefined
    )
  )
    return false;
  // A recommended tag (task 1466ea8b): any non-empty name, as for a link,
  // so a tag a later release adds cannot fail the file.
  if (
    (r.recommendedTag !== undefined &&
      !(typeof r.recommendedTag === "string" && r.recommendedTag !== "")) ||
    (r.recommendedText !== undefined &&
      typeof r.recommendedText !== "string") ||
    (r.automateText !== undefined && typeof r.automateText !== "string") ||
    // Task 4898c572: any non-empty name, as for the tag; askAutomateRule
    // offers no rule for a scope it does not know.
    (r.automateScope !== undefined &&
      !(typeof r.automateScope === "string" && r.automateScope !== ""))
  )
    return false;
  if (r.priority !== undefined && !isValidPriority(r.priority)) return false;
  // Chat affordances: the shape only, as for options.
  if (
    (r.commands !== undefined &&
      !isListOf(r.commands, (c) => typeof c === "string" && c !== "")) ||
    (r.editFiles !== undefined && !isListOf(r.editFiles, isFilePayload)) ||
    (r.readFiles !== undefined && !isListOf(r.readFiles, isAskReadFile))
  )
    return false;
  if (r.runs !== undefined && !isListOf(r.runs, isAskCommandRun)) return false;
  if (r.automateRequest !== undefined && !isAutomateRequest(r.automateRequest))
    return false;
  if (r.answering !== undefined && !isAskAnswering(r.answering)) return false;
  if (!isOptTryId(r.lastAnswer)) return false;
  if (
    (r.simplifyRequestedAt !== undefined &&
      typeof r.simplifyRequestedAt !== "number") ||
    (r.originalPrompt !== undefined && typeof r.originalPrompt !== "string")
  )
    return false;
  // A reply draft to a messaging contact (task d03a61d8): on a plain ask
  // only. Any app id loads, as an unknown link does: a file that a later
  // release wrote with another app must not move the asks file aside on a
  // downgrade. Sending serves only the apps this release knows.
  if (
    r.messaging !== undefined &&
    !(
      isObject(r.messaging) &&
      typeof r.messaging.app === "string" &&
      r.messaging.app !== "" &&
      typeof r.messaging.routeId === "string" &&
      r.messaging.routeId !== "" &&
      typeof r.messaging.text === "string" &&
      (r.messaging.mayHaveGoneOut === undefined ||
        r.messaging.mayHaveGoneOut === true) &&
      isOptString(r.messaging.sendTryId) &&
      (r.messaging.change === undefined ||
        isMessagingChange(r.messaging.change))
    )
  )
    return false;
  // A paged ask (task 74e8fc07): never a secret or sudo request or a reply
  // draft.
  if (
    r.page !== undefined &&
    !(
      isAskPage(r.page) &&
      r.secret === undefined &&
      r.sudo === undefined &&
      r.messaging === undefined
    )
  )
    return false;
  // A computer prompt card (task 1557fc23) is for one member, the
  // computer's, and has only its prompt and its prompt record.
  if (r.computer !== undefined)
    return (
      hasMember &&
      r.agentId !== "" &&
      r.otherMemberUserIds === undefined &&
      r.room === undefined &&
      r.secret === undefined &&
      r.sudo === undefined &&
      r.link === undefined &&
      r.options === undefined &&
      r.commands === undefined &&
      r.editFiles === undefined &&
      r.readFiles === undefined &&
      r.step === undefined &&
      r.app === undefined &&
      r.messaging === undefined &&
      r.page === undefined &&
      isComputerAskPrompt(r.computer)
    );
  // A sudo request (task 43a28eed) is for one office owner and has only its
  // prompt (the reason) and its request.
  if (r.sudo !== undefined)
    return (
      hasMember &&
      r.secret === undefined &&
      r.link === undefined &&
      r.options === undefined &&
      r.priority === undefined &&
      r.commands === undefined &&
      r.editFiles === undefined &&
      r.readFiles === undefined &&
      r.step === undefined &&
      r.app === undefined &&
      r.messaging === undefined &&
      isSudoAskRequest(r.sudo)
    );
  if (r.secret === undefined) return hasMember;
  if (r.messaging !== undefined) return false;
  if (
    r.link !== undefined ||
    r.options !== undefined ||
    r.commands !== undefined ||
    r.editFiles !== undefined ||
    r.readFiles !== undefined
  )
    return false;
  if (!isSecretAskRequest(r.secret)) return false;
  return r.secret.scope === "office" ? r.memberUserId === undefined : hasMember;
}
