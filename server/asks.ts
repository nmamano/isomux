// Asks: a prompt from an agent to one member, for what the agent needs
// from them to get unblocked (internal-docs/asks-design.md). The store
// holds open entries only, in ~/.isomux/asks.json; a reply, a dismiss or
// the agent's delete removes the entry, and the store records the closed ask
// in office.sqlite (server/ask-history.ts), with each create and edit before
// it.
//
// Load posture (the pager store's):
//   - no file                 → no asks (a new or older install)
//   - unparsable / bad shape  → the file is moved aside and the store starts
//                               empty; if it cannot be moved aside, the store
//                               refuses every operation
//   - unreadable (EACCES...)  → the store refuses every operation
//
// Every mutation writes the file first and changes memory after, so a failed
// write leaves both as they were.
//
// LEAF: imports only shared types, the atomic writer and the history's type.

import { defuseFileMentions } from "../shared/identity.ts";
import { readFileSync, renameSync } from "fs";
import { isAbsolute } from "path";
import { atomicWriteFileSync } from "./persistence.ts";
import { CLAUDE_SIGN_IN_OFFICE } from "./claude-sign-in-end.ts";
import { renewalPrefixOf } from "./sign-in-link-key.ts";
import { unknownEmailCardKeyOf } from "./unknown-email-key.ts";
import { errMessage } from "../shared/errors.ts";
import {
  tokenRooms,
  withinTokenRooms,
  type Identity,
} from "./identity/index.ts";
import type { AskHistory } from "./ask-history.ts";
import {
  askOwnerView,
  askSee,
  askView,
  askValueKind,
  type AskSeeLookups,
} from "./policy/asks.ts";
import type { PolicyFailure } from "./policy/core.ts";
import {
  ASK_EDITABLE_KEYS,
  ASK_OUTCOMES,
  automateOffered,
  generateAskId,
  generatePagerId,
  isValidPriority,
  type AskAutomateAnswer,
  type AskAnswerStep,
  type AskCloseInput,
  type AskCommandRun,
  type AskEditableKey,
  type AskEntry,
  type AskEvent,
  type AskMemberWire,
  type AskOutcome,
  type AskRef,
  type AskRuleSave,
  type AskAutomateRuleWire,
  type InstructionsScope,
  type AskReadFile,
  type FilePayload,
  type SecretAskRequest,
  type SudoAskRequest,
  type ComputerAskPrompt,
  type AskOfficeSource,
  type AskPage,
  type AskPageWire,
  type AskStep,
  type PagerDelivery,
  type TaskPriority,
} from "../shared/types.ts";
import type { AskAgentWire } from "../shared/contract-shapes.ts";
import { isRunnableCommand } from "../shared/runnable-command.ts";

// Sanity bounds only.
export const ASK_PROMPT_MAX = 4000;
// The longest line an instructions-line step adds (task 33891b5b).
export const ASK_RULE_LINE_MAX = 500;
export const ASK_MAX_OPEN_PER_AGENT = 500;
// Open paged asks one source (an agent, or an app) may hold, apart from
// ASK_MAX_OPEN_PER_AGENT (task 74e8fc07).
export const ASK_PAGES_MAX_OPEN_PER_SOURCE = 50;
export const ASK_OPTIONS_MIN = 1;
export const ASK_OPTIONS_MAX = 10;
export const ASK_OPTION_MAX_CHARS = 80;
// Commands, editor files and read files together.
export const ASK_AFFORDANCES_MAX = 10;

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
const ANSWER_CLOSES: ReadonlySet<AskOutcome> = new Set<AskOutcome>([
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

const KNOWN_ANSWER_STEPS: ReadonlySet<string> = new Set([
  "close",
  "automate",
  "simplify",
  "simplifyUndo",
]);

// The entry without its answer's mark: what a close records and a reopen
// brings back, and the entry once its answer is settled or dropped.
function withoutMark({ answering: _mark, ...entry }: AskEntry): AskEntry {
  return entry;
}

function isAskEntry(v: unknown): v is AskEntry {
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
        r.messaging.mayHaveGoneOut === true)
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

export interface AskAudienceDeps {
  isOfficeOwner: (userId: string) => boolean;
  // The agent's room, or null when the agent is gone.
  agentRoomId: (agentId: string) => string | null;
  canSeeRoom: (userId: string, roomId: string) => boolean;
  // Whether the member hides the room from their view (room view level
  // "hidden"). Only a room ask reads it.
  roomHidden: (userId: string, roomId: string) => boolean;
  // Every member who reaches the room, hidden or not.
  roomMemberIds: (roomId: string) => string[];
  // The agent's manager: a user id, null for an unowned agent, undefined
  // when there is no such agent (task 8956535e). Absent: no member other
  // than the owner answers a personal secret request (fail-closed).
  agentManagerId?: (agentId: string) => string | null | undefined;
  // Whether the member may change these instructions (task 4898c572): the
  // PUT route's own authorization, as the instructions-line step's Apply
  // checks it. Absent: nobody may save an ask's suggested rule.
  canWriteInstructions?: (
    userId: string,
    scope: InstructionsScope,
    targetId: string,
  ) => boolean;
}

// The agent's suggested rule an answer may save (task 4898c572), or null:
// the line (automateText, one instructions line), its scope and its target
// resolved now. The wire and the answer routes both read it here.
export function askAutomateRule(
  entry: AskEntry,
  audience: AskAudienceDeps,
): AskRuleSave | null {
  const line = entry.automateText;
  // An ask from before the line was checked can hold free text for the box.
  if (line === undefined || instructionsLineFault(line) !== null) return null;
  if (!automateOffered(entry) || entry.automateRequest !== undefined)
    return null;
  const scope = entry.automateScope ?? "agent";
  const targetId =
    scope === "agent"
      ? entry.agentId
      : scope === "room"
        ? audience.agentRoomId(entry.agentId)
        : scope === "member"
          ? audience.agentManagerId?.(entry.agentId)
          : null;
  return targetId ? { scope, targetId, line } : null;
}

// Why a text cannot be one instructions line (task 33891b5b), or null: it
// goes verbatim into a system prompt, so one line that shows all it holds.
// The instructions-line step and automateText (task 4898c572) share it.
export function instructionsLineFault(
  line: unknown,
): "blank" | "lines" | "long" | "hidden" | null {
  if (typeof line !== "string" || line.trim() === "") return "blank";
  if (line.includes("\n")) return "lines";
  if (line.length > ASK_RULE_LINE_MAX) return "long";
  if (!isRunnableCommand(line)) return "hidden";
  return null;
}

// The audience as one caller reaches it: a room-limited API token sees only
// its rooms and has no office-owner reach. Every other caller gets `base`.
export function askAudienceFor(
  base: AskAudienceDeps,
  identity: Identity,
): AskAudienceDeps {
  if (tokenRooms(identity) === null) return base;
  return {
    isOfficeOwner: () => false,
    agentRoomId: base.agentRoomId,
    canSeeRoom: (userId, roomId) =>
      withinTokenRooms(identity, roomId) && base.canSeeRoom(userId, roomId),
    roomHidden: base.roomHidden,
    roomMemberIds: (roomId) =>
      withinTokenRooms(identity, roomId) ? base.roomMemberIds(roomId) : [],
    ...(base.agentManagerId ? { agentManagerId: base.agentManagerId } : {}),
  };
}

// The members a plain ask is for now (task 9461c464): for a room ask,
// every member who reaches the agent's room and does not hide it; else the
// named members, memberUserId first. Every read of a plain ask's audience
// goes through here.
export function askMemberIds(entry: AskEntry, deps: AskAudienceDeps): string[] {
  if (entry.room) {
    const roomId = deps.agentRoomId(entry.agentId);
    return roomId === null ? [] : askRoomAudience(roomId, deps);
  }
  if (entry.memberUserId === undefined) return [];
  return [entry.memberUserId, ...(entry.otherMemberUserIds ?? [])];
}

// Everyone a room ask in this room is for now: who reaches the room and does
// not hide it.
export function askRoomAudience(
  roomId: string,
  deps: AskAudienceDeps,
): string[] {
  return deps
    .roomMemberIds(roomId)
    .filter(
      (userId) =>
        deps.canSeeRoom(userId, roomId) && !deps.roomHidden(userId, roomId),
    );
}

// Most members one ask names (task 9461c464). A sanity bound.
export const ASK_MEMBERS_MAX = 20;

// Whether a member sees an ask and may answer it, decided live: the member
// it names, or for an office secret request any office owner (or the one
// owner the request names), and in both
// cases only while the member can reach the agent's room. Every list and push
// of the member's own asks goes through here; an office owner's view of
// other members' asks is askShownToOwnerAsOther. ask.see in the policy core
// decides (server/policy/asks.ts, task 00d83732 slice 18). This is the
// filter form: a failure of the policy core reads as "not visible". An
// answer site uses askVisibleToChecked and answers the failure.
export function askVisibleTo(
  entry: AskEntry,
  userId: string | null,
  deps: AskAudienceDeps,
): boolean {
  return askVisibleToChecked(entry, userId, deps) === true;
}

// askVisibleTo with the failure of the policy core as its own answer. use
// "sudo" adds the owner role (sudo-requests.ts): roleOwner is the member's
// role, not the audience's.
export function askVisibleToChecked(
  entry: AskEntry,
  userId: string | null,
  deps: AskAudienceDeps,
  sudo?: { roleOwner(userId: string): boolean },
): boolean | PolicyFailure {
  const lookups = askSeeLookups(entry, userId, deps);
  if (!sudo) return askSee(lookups);
  return askSee({
    ...lookups,
    use: "sudo",
    roleOwner: (id) => sudo.roleOwner(id),
  });
}

// The lookups of ask.see for one entry and viewer.
function askSeeLookups(
  entry: AskEntry,
  userId: string | null,
  deps: AskAudienceDeps,
): AskSeeLookups {
  const agentId = askAgentId(entry);
  const secret = entry.secret;
  return {
    use: "see",
    userId,
    // A computer prompt card is about the member's own computer: like an
    // ask with no agent, only its member sees it, room or not, and no
    // office owner as another member's.
    hasAgent: agentId !== null && entry.computer === undefined,
    roomAsk: entry.room === true,
    scope: secret === undefined ? "none" : secret.scope,
    kind: askValueKind(secret),
    answerUserId: secret?.scope === "office" ? secret.answerUserId : undefined,
    ownerUserId: secret?.ownerUserId,
    memberUserId: entry.memberUserId,
    sudoAsk: entry.sudo !== undefined,
    app: entry.app !== undefined,
    isOfficeOwner: (id) => deps.isOfficeOwner(id),
    roleOwner: () => false,
    roomId: () => (agentId === null ? null : deps.agentRoomId(agentId)),
    canSeeRoom: (id, roomId) => deps.canSeeRoom(id, roomId),
    roomHidden: (id, roomId) => deps.roomHidden(id, roomId),
    isAskMember: (id) => askMemberIds(entry, deps).includes(id),
    ownerManagesAgent: () =>
      agentId !== null &&
      deps.agentManagerId !== undefined &&
      deps.agentManagerId(agentId) === secret?.ownerUserId,
  };
}

// Whether an office owner sees and may answer an ask as another member's: an
// ask askVisibleTo does not admit for them, not a secret or sudo request, whose agent is
// in a room they can reach. ask.see first, then ask.ownerView; a failure of
// either reads as "not shown" here.
export function askShownToOwnerAsOther(
  entry: AskEntry,
  userId: string | null,
  deps: AskAudienceDeps,
): boolean {
  return askShownToOwnerAsOtherChecked(entry, userId, deps) === true;
}

export function askShownToOwnerAsOtherChecked(
  entry: AskEntry,
  userId: string | null,
  deps: AskAudienceDeps,
): boolean | PolicyFailure {
  const { use: _use, ...lookups } = askSeeLookups(entry, userId, deps);
  return askOwnerView(lookups);
}

// askVisibleTo and askShownToOwnerAsOther in one, with one ask.see: "own",
// "other" or "none", or the failure. For a site that asks both (the push,
// readableBy, the pager), so the common "none" decides ask.see once.
export function askViewFor(
  entry: AskEntry,
  userId: string | null,
  deps: AskAudienceDeps,
): "own" | "other" | "none" | PolicyFailure {
  const { use: _use, ...lookups } = askSeeLookups(entry, userId, deps);
  return askView(lookups);
}

// The prompt as the agent sent it, or the reason it is refused. `field` is
// the body field it came from, for the message.
function checkPrompt(
  text: unknown,
  field: "text" | "prompt" = "text",
): { ok: true; prompt: string } | { ok: false; message: string } {
  if (typeof text !== "string")
    return { ok: false, message: `${field} is required` };
  if (text.trim().length === 0)
    return { ok: false, message: `${field} must not be empty` };
  if (text.length > ASK_PROMPT_MAX)
    return {
      ok: false,
      message: `${field} must be at most ${ASK_PROMPT_MAX} characters`,
    };
  return { ok: true, prompt: text };
}

// The prompt of a JSON or plain-text body: `text`, or its alias `prompt`.
// Both sent is refused, whatever the values.
export function checkPromptField(
  body: Record<string, unknown>,
): { ok: true; prompt: string } | { ok: false; message: string } {
  if (body.text !== undefined && body.prompt !== undefined)
    return { ok: false, message: "send text or prompt, not both" };
  return body.prompt !== undefined
    ? checkPrompt(body.prompt, "prompt")
    : checkPrompt(body.text);
}

// The options as they are stored (each trimmed), or the reason they are
// refused.
export function checkOptions(
  value: unknown,
): { ok: true; options: string[] } | { ok: false; message: string } {
  if (!Array.isArray(value) || !value.every((o) => typeof o === "string"))
    return { ok: false, message: "options must be a list of strings" };
  const options = value.map((o: string) => o.trim());
  if (options.length < ASK_OPTIONS_MIN || options.length > ASK_OPTIONS_MAX)
    return {
      ok: false,
      message: `give ${ASK_OPTIONS_MIN} to ${ASK_OPTIONS_MAX} options`,
    };
  if (options.some((o) => o === ""))
    return { ok: false, message: "an option must not be empty" };
  if (options.some((o) => o.length > ASK_OPTION_MAX_CHARS))
    return {
      ok: false,
      message: `an option must be at most ${ASK_OPTION_MAX_CHARS} characters`,
    };
  if (new Set(options).size !== options.length)
    return { ok: false, message: "options must not repeat" };
  return { ok: true, options };
}

// The recommended option as it is stored (trimmed like an option), or the
// reason it is refused: it must be one of the ask's options.
export function checkRecommended(
  value: unknown,
  options: string[] | undefined,
): { ok: true; recommended: string } | { ok: false; message: string } {
  const recommended = typeof value === "string" ? value.trim() : null;
  if (recommended === null || !options?.includes(recommended))
    return { ok: false, message: "recommended must be one of the options" };
  return { ok: true, recommended };
}

// An ask's chat affordances as they are stored. On an edit, an absent list
// keeps the ask's list and null removes it.
export interface AskAffordances {
  commands?: string[];
  editFiles?: FilePayload[];
  readFiles?: AskReadFile[];
}
export type AskAffordanceEdit = {
  [K in keyof AskAffordances]?: AskAffordances[K] | null;
};
export const ASK_AFFORDANCE_KEYS = [
  "commands",
  "editFiles",
  "readFiles",
] as const satisfies readonly (keyof AskAffordances)[];

export type AskChange =
  | { kind: "upserted"; entry: AskEntry }
  // byUserId: the member whose answer closed it, when one did.
  | { kind: "removed"; entry: AskEntry; byUserId?: string };

export interface AskStoreDeps {
  persistence: AskPersistence;
  now?: () => number;
  // After a committed change. A throw is logged and swallowed.
  onChange?(change: AskChange): void;
  // Where each removed entry is recorded, with how it closed, after the
  // removal is committed (server/ask-history.ts), and each create and edit
  // as an event, after it is committed. A throw is logged and swallowed: the
  // change stands either way. Absent in leaf tests.
  history?: AskHistory;
  // The members an entry is for at its close, for the history.
  audienceIds?: (entry: AskEntry) => string[];
  // A paged ask was created, acked or closed (a remove or removeAgent), after
  // the commit, for the pager delivery engines. A throw is logged and
  // swallowed.
  onPage?(entry: AskEntry, event: "created" | "acked" | "closed"): void;
}

export interface AskStore {
  get(id: string): AskEntry | null;
  // Every open entry, for a scan across agents (secret requests).
  listAll(): AskEntry[];
  listForAgent(agentId: string): AskEntry[];
  // Throws on an entry that is none of the four shapes.
  create(input: {
    agentId: string;
    memberUserId?: string;
    otherMemberUserIds?: string[];
    room?: true;
    prompt: string;
    secret?: SecretAskRequest;
    sudo?: SudoAskRequest;
    // A computer prompt card (server/computer-prompts.ts only): not in the
    // agent's cap.
    computer?: ComputerAskPrompt;
    link?: string;
    options?: string[];
    recommended?: string;
    recommendedTag?: string;
    recommendedText?: string;
    automateText?: string;
    automateScope?: InstructionsScope;
    priority?: TaskPriority;
    affordances?: AskAffordances;
    sessionId?: string;
    step?: AskStep;
    app?: { name: string; createdAt: number };
    // A reply draft to a messaging contact (task d03a61d8).
    messaging?: { app: string; routeId: string; text: string };
    // A paged ask (task 74e8fc07): it rings for these members. `key` is the
    // source's dedupe key (openPaged).
    page?: { recipients: string[]; key?: string };
    // The office feature that opens an ask with no agent (agentId "").
    office?: AskOfficeSource;
    // For the pager migration only (server/pager-migration.ts), with page:
    // the old page's own id, times, raise count, send record and ack. The
    // caps do not apply.
    migrated?: {
      pageId: string;
      createdAt: number;
      raiseCount: number;
      lastRaisedAt: number;
      delivery: PagerDelivery;
      acked?: { byUserId: string; at: number };
    };
  }):
    | { ok: true; entry: AskEntry }
    | { ok: false; code: "too_many" | "too_many_pages" };
  // link, options, recommended, each affordance list and priority: undefined
  // keeps the ask's value, null removes it. Removing the options removes the
  // mark.
  edit(
    id: string,
    prompt: string,
    link?: string | null,
    options?: string[] | null,
    affordances?: AskAffordanceEdit,
    recommended?: string | null,
    priority?: TaskPriority | null,
    // Who edited, for the edit's event: an app by name; absent = the agent.
    actor?: { app: string },
    // The recommended tag and its text (task 1466ea8b), as link: undefined
    // keeps, null removes. Removing the tag removes its text. The caller
    // keeps the tag and the option mark apart.
    // The automate rule's prefill (task 33891b5b), as link; and a new step:
    // one of the same kind on a step ask (task 9e392b0a), or a rule at the
    // rule stage of "... and automate" (task 1b4dfa91). The caller checks it.
    tag?: {
      recommendedTag?: string | null;
      recommendedText?: string | null;
      automateText?: string | null;
      // Task 4898c572: as link; removing automateText removes it too.
      automateScope?: InstructionsScope | null;
      step?: AskStep;
    },
  ): AskEntry | null;
  // The member's pick of the open entry's priority on its card (task
  // a3c2da07). Like an ack, it keeps updatedAt: the question is the same, so
  // an answer in flight stays good and a rewrite request stays open. A change
  // is an "edited" event with the member; the same priority writes nothing
  // and is "unchanged". Null when the entry is gone.
  setPriority(
    id: string,
    priority: TaskPriority,
    byUserId: string,
  ): { outcome: "changed" | "unchanged"; entry: AskEntry } | null;
  // Sends the open entry again as it is (an "upserted" change, no write, no
  // event), so cards redraw what is derived from live state (task 4898c572:
  // the suggested rule's target and savers). False when the entry is gone.
  republish(id: string): boolean;
  // Marks the open entry as waiting for a simpler rewrite and records the
  // member who asked; null when the entry is gone.
  // `text` is the rewrite the member asked for, absent on a bare request.
  // `automate`: a "Rewrite and automate" (task 33891b5b), on the event.
  requestSimplify(
    id: string,
    byUserId?: string,
    text?: string,
    automate?: string,
  ): AskEntry | null;
  // "... and automate" (task 1b4dfa91), after the agent has the message:
  // the open entry keeps its automate request. With `answer`, the member's
  // answer (the rule stage, with an "answered" event and a stop of a ringing
  // page's alarm); without, a "Rewrite and automate". Null when the entry
  // is gone.
  markAutomate(
    id: string,
    byUserId: string | undefined,
    words: string,
    answer?: Omit<AskAutomateAnswer, "at">,
  ): AskEntry | null;
  // Clears the simplify mark of the open entry and records the member who
  // withdrew it. Null, with nothing written, when the entry is gone or has no
  // mark (the agent's rewrite cleared it first).
  cancelSimplify(id: string, byUserId?: string): AskEntry | null;
  // Writes the run of `command` (task c3b91695), in place of the command's
  // earlier run; null removes it. Null, with nothing written, when the entry
  // is gone or no longer lists the command.
  setRun(
    id: string,
    command: string,
    run: AskCommandRun | null,
  ): AskEntry | null;
  // A Send of the messaging draft is about to leave, or got no answer in
  // time (tasks 6f8bf5b4, 9bc398c2): sets messaging.mayHaveGoneOut on the
  // open entry, so a restart mid-send keeps it. Null, with nothing
  // written, when the entry is gone or is not a messaging draft.
  markSendUnknown(id: string): AskEntry | null;
  // A Send this answer marked failed for a known reason, so nothing went out
  // (task 9bc398c2): clears messaging.mayHaveGoneOut. updatedAt stays. Null,
  // with nothing written, when the entry is gone or is not a messaging draft.
  unmarkSendUnknown(id: string): AskEntry | null;
  // At boot: every run still "running" becomes "lost" (the server's restart
  // ended it). Returns each entry it changed, with the run.
  markLostRuns(): { entry: AskEntry; run: AskCommandRun }[];
  // The open paged ask of this source with this key, or null. With
  // `memberUserId`, only an ask for that member (the compat agent raise: its
  // manager now).
  openPaged(
    source: AskPageSource,
    key: string,
    memberUserId?: string,
  ): AskEntry | null;
  // The open paged ask with this page id, or null.
  findPaged(pageId: string): AskEntry | null;
  // A re-raise of an open paged ask: its prompt becomes `prompt`, its raise
  // count goes up by one and lastRaisedAt is now, and it is saved. When the
  // prompt changes, also one "edited" event naming the actor (absent = the
  // agent) and "changed"; else "unchanged", with no event. Never re-rings
  // it. Null when the entry is gone or not paged.
  reraise(
    id: string,
    prompt: string,
    actor?: { office: string } | { app: string },
  ): { outcome: "changed" | "unchanged"; entry: AskEntry } | null;
  // At boot, before any create: gives a page id to each open paged ask that
  // has none (one save), and writes the page index row of each open paged
  // ask that has none. A row write failure is logged.
  backfillPages(): void;
  // Acks a ringing paged ask: its alarm stops, the ask stays open.
  // "unchanged" when it was acked already; null when the entry is gone, not
  // paged, or rings nobody.
  ack(
    id: string,
    byUserId: string,
  ): { outcome: "changed" | "unchanged"; entry: AskEntry } | null;
  // Replaces one recipient's send record of a paged ask. Null when the entry
  // is gone, not paged, or does not ring for that member.
  recordPageDelivery(
    id: string,
    userId: string,
    delivery: PagerDelivery,
  ): AskEntry | null;
  // Closes the entry and records how (`close`).
  remove(id: string, close: AskCloseInput): AskEntry | null;
  // The member took back the queued message `ref` (task de3b773c). By the
  // ref: a reply, dismiss or postpone reopens the closed ask; an answer with
  // "... and automate" takes back the rule stage's answer; a rewrite request
  // clears its mark. Null, with nothing written, when the ask is not in the
  // state the ref left it in.
  takeBackAnswer(id: string, ref: AskRef, byUserId?: string): AskEntry | null;
  // The asks whose answer is on its way to the agent (task 41d23a98), in
  // memory only: every writer that changes or closes an ask (an edit, a
  // delete, a page's raise or resolve) looks here first, so the answer
  // closes the text it answered. beginAnswer is false when one already is.
  beginAnswer(id: string): boolean;
  endAnswer(id: string): void;
  // True while beginAnswer holds the ask, and while its entry carries an
  // `answering` mark (task 3d7c839e): one that waits for its boot settle,
  // or whose settle could not be written.
  answering(id: string): boolean;
  // The answer is about to be delivered (task 3d7c839e): writes the
  // entry's `answering` mark with `then`, and returns its answer id for the
  // message's AskRef. Null, with nothing written, when the entry is gone.
  // Throws when the write fails: nothing may be sent then.
  sendingAnswer(id: string, then: AskAnswerStep): string | null;
  // The agent has the answer: applies the mark's `then` and drops the mark,
  // in one write, as the close, markAutomate, requestSimplify or
  // cancelSimplify do it. Null when the entry is gone or carries another
  // answer's mark. Throws when the write fails; the mark then stays.
  settleAnswer(id: string, answerId: string): AskEntry | null;
  // The delivery was refused: the mark goes and the ask is as it was.
  // Throws when the write fails; the mark then stays.
  dropAnswer(id: string, answerId: string): void;
  // At boot, before any message is delivered: each mark is settled when
  // `reached` finds its answer in the agent's chat or queue, and dropped
  // otherwise. One write. Returns the entries it settled or dropped, as
  // they are now (a closed one as it was closed).
  settleAtBoot(reached: (entry: AskEntry) => boolean): AskEntry[];
  // Every entry of a removed agent, each recorded as agent_removed, except
  // an app's paged ask: it stays open with no agent. Returns how many went.
  removeAgent(agentId: string): number;
}

// A paged ask with no recipients rings nobody (task 323bc273): it keeps the
// page's dedupe key and close, so every release loads it, but no reader
// treats it as a page (no wire page, no ack, no pager list or page id).
export function ringsNobody(entry: Pick<AskEntry, "page">): boolean {
  return (
    entry.page !== undefined && Object.keys(entry.page.delivery).length === 0
  );
}

// Who opened a paged ask, for its dedupe key and its cap: an agent on its
// own, an app by registration, or an office feature for one member.
export type AskPageSource =
  | { kind: "agent"; agentId: string }
  | { kind: "app"; name: string; createdAt: number }
  | { kind: "office"; feature: string; memberUserId: string };

// The source of an ask, as a paged ask counts it: an app's asks by its
// registration, whatever its target agent; an agent's own asks without an
// app; an office feature's asks per member.
function askPageSource(
  entry: Pick<AskEntry, "agentId" | "app" | "office" | "memberUserId">,
): AskPageSource {
  if (entry.app)
    return {
      kind: "app",
      name: entry.app.name,
      createdAt: entry.app.createdAt,
    };
  if (entry.office)
    return {
      kind: "office",
      feature: entry.office.feature,
      memberUserId: entry.memberUserId ?? "",
    };
  return { kind: "agent", agentId: entry.agentId };
}

function samePageSource(a: AskPageSource, b: AskPageSource): boolean {
  switch (a.kind) {
    case "agent":
      return b.kind === "agent" && a.agentId === b.agentId;
    case "app":
      return (
        b.kind === "app" && a.name === b.name && a.createdAt === b.createdAt
      );
    case "office":
      return (
        b.kind === "office" &&
        a.feature === b.feature &&
        a.memberUserId === b.memberUserId
      );
  }
}

// The ask's agent, or null for an ask with no agent (agentId "").
export function askAgentId(entry: Pick<AskEntry, "agentId">): string | null {
  return entry.agentId === "" ? null : entry.agentId;
}

// The closure of an entry (task 1b4dfa91): at the rule stage, whatever
// closes it, the member's answer, with the saved line when its step is done.
export function askClosureFor(
  entry: AskEntry,
  close: AskCloseInput,
): AskCloseInput {
  const request = entry.automateRequest;
  const answer = request?.answer;
  if (!request || !answer) return close;
  const saved =
    close.outcome === "done" && entry.step?.kind === "instructions-line"
      ? { rule: entry.step.line }
      : {};
  return {
    outcome: answer.outcome,
    ...(request.byUserId !== undefined ? { byUserId: request.byUserId } : {}),
    ...(answer.text !== undefined ? { answer: answer.text } : {}),
    automate: request.words,
    ...saved,
  };
}

export function createAskStore(deps: AskStoreDeps): AskStore {
  const now = deps.now ?? Date.now;
  let entries: AskEntry[] = [];
  const inFlight = new Set<string>();
  let available = true;

  const loaded = deps.persistence.load();
  if (loaded.kind === "unreadable") {
    available = false;
  } else if (loaded.kind === "corrupt") {
    available = deps.persistence.quarantine();
  } else if (loaded.kind === "data") {
    if (
      Array.isArray(loaded.value) &&
      loaded.value.every((v) => isAskEntry(v))
    ) {
      entries = loaded.value;
    } else {
      available = deps.persistence.quarantine();
    }
  }

  function check(): void {
    if (!available) throw new AsksUnavailableError();
  }

  // Records closed entries, after their removal is committed. A failure is
  // logged: the ask is closed, and a throw would make the caller retry a
  // close whose answer the agent already has.
  function recordClosed(closed: AskEntry[], close: AskCloseInput): void {
    if (!deps.history) return;
    const at = now();
    for (const entry of closed) {
      try {
        deps.history.record(
          withoutMark(entry),
          { ...askClosureFor(entry, close), at },
          deps.audienceIds?.(entry),
        );
      } catch (err) {
        console.error(
          `[asks] ${entry.id} closed but could not be recorded: ${errMessage(err)}`,
        );
      }
    }
  }

  // Records an event of an open entry, after its change is committed. A
  // failure is logged, as in recordClosed: the change stands.
  function recordEvent(entry: AskEntry, event: AskEvent): void {
    if (!deps.history) return;
    try {
      deps.history.recordEvent(entry.agentId, entry.id, event);
    } catch (err) {
      console.error(
        `[asks] ${entry.id} changed but its ${event.kind} event could not be recorded: ${errMessage(err)}`,
      );
    }
  }

  // An id no open entry has and the history does not hold, so an id names
  // one ask forever. A history that cannot answer is logged and passed over.
  function freshId(): string {
    const open = entries.map((e) => e.id);
    for (;;) {
      const id = generateAskId(open);
      try {
        if (!deps.history?.has(id)) return id;
      } catch (err) {
        console.error(
          `[asks] could not check ${id} against the history: ${errMessage(err)}`,
        );
        return id;
      }
    }
  }

  // A page id no open ask holds and the history's page index does not hold.
  // A history that cannot answer is logged and passed over, as in freshId.
  function freshPageId(held: AskEntry[] = entries): string {
    const open = held.flatMap((e) =>
      e.page?.pageId !== undefined ? [e.page.pageId] : [],
    );
    for (;;) {
      const id = generatePagerId(open);
      try {
        if (!deps.history || deps.history.pageAskId(id) === null) return id;
      } catch (err) {
        console.error(
          `[asks] could not check page id ${id} against the history: ${errMessage(err)}`,
        );
        return id;
      }
    }
  }

  // Writes the page index row of a paged ask, after its commit. A failure is
  // logged: the boot backfill writes it later.
  function recordPageRow(entry: AskEntry): void {
    const pageId = entry.page?.pageId;
    if (!deps.history || pageId === undefined) return;
    try {
      deps.history.recordPage(pageId, entry.id);
    } catch (err) {
      console.error(
        `[asks] ${entry.id} could not be indexed by its page id: ${errMessage(err)}`,
      );
    }
  }

  // Tells the delivery engines of a paged ask's create, ack or close, after
  // the commit. A throw is logged: the change stands.
  function tellPage(
    entry: AskEntry,
    event: "created" | "acked" | "closed",
  ): void {
    if (ringsNobody(entry)) return;
    try {
      deps.onPage?.({ ...entry }, event);
    } catch (err) {
      console.error(`[asks] a page listener threw: ${errMessage(err)}`);
    }
  }

  // An ask's updatedAt is its version (task 41d23a98): an answer names the
  // one its card showed. Each change makes it larger, also two changes in
  // one millisecond or after the clock stepped back.
  const nextVersion = (prev: AskEntry, at: number): number =>
    Math.max(at, prev.updatedAt + 1);

  function commit(next: AskEntry[], changes: AskChange[]): void {
    deps.persistence.save(next);
    entries = next;
    for (const change of changes) {
      try {
        deps.onChange?.({ ...change, entry: { ...change.entry } });
      } catch (err) {
        console.error(`[asks] a change listener threw: ${errMessage(err)}`);
      }
    }
  }

  // A change of one entry, worked out before its commit: the entry after
  // it (null when it closes) and what runs once it is written (events, the
  // history row, the page engines). An answer's settle runs its change and
  // drops the mark in one commit (task 3d7c839e).
  interface Planned {
    entry: AskEntry | null;
    byUserId?: string;
    after(): void;
  }
  const unchanged = (entry: AskEntry): Planned => ({ entry, after() {} });

  function planClose(prev: AskEntry, close: AskCloseInput): Planned {
    return {
      entry: null,
      ...(close.byUserId ? { byUserId: close.byUserId } : {}),
      after() {
        recordClosed([prev], close);
        if (prev.page) tellPage(prev, "closed");
      },
    };
  }

  function planRequestSimplify(
    prev: AskEntry,
    byUserId: string | undefined,
    text: string | undefined,
    automate: string | undefined,
  ): Planned {
    const at = now();
    const entry: AskEntry = {
      ...prev,
      simplifyRequestedAt: at,
      updatedAt: nextVersion(prev, at),
    };
    return {
      entry,
      after: () =>
        recordEvent(entry, {
          kind: "simplify_requested",
          at,
          ...(byUserId !== undefined ? { byUserId } : {}),
          ...(text !== undefined ? { text } : {}),
          ...(automate !== undefined ? { automate } : {}),
        }),
    };
  }

  function planMarkAutomate(
    prev: AskEntry,
    byUserId: string | undefined,
    words: string,
    answer: Omit<AskAutomateAnswer, "at"> | undefined,
  ): Planned & { entry: AskEntry } {
    const at = now();
    // The answer stops a ringing page's alarm, as an ack would.
    const acks =
      answer !== undefined &&
      byUserId !== undefined &&
      prev.page?.state === "ringing" &&
      !ringsNobody(prev);
    const entry: AskEntry = {
      ...prev,
      ...(acks && prev.page
        ? {
            page: {
              ...prev.page,
              state: "acked" as const,
              ackedByUserId: byUserId,
              ackedAt: at,
            },
          }
        : {}),
      automateRequest: {
        at,
        ...(byUserId !== undefined ? { byUserId } : {}),
        words,
        ...(answer ? { answer: { ...answer, at } } : {}),
      },
      updatedAt: nextVersion(prev, at),
    };
    return {
      entry,
      after() {
        if (answer) {
          recordEvent(entry, {
            kind: "answered",
            at,
            ...(byUserId !== undefined ? { byUserId } : {}),
            outcome: answer.outcome,
            ...(answer.text !== undefined ? { answer: answer.text } : {}),
            automate: words,
          });
        }
        if (acks && byUserId !== undefined) {
          recordEvent(entry, { kind: "acked", at, byUserId });
          tellPage(entry, "acked");
        }
      },
    };
  }

  // Null when the entry has no simplify mark (the agent's rewrite cleared
  // it first).
  function planCancelSimplify(
    prev: AskEntry,
    byUserId: string | undefined,
  ): Planned | null {
    if (prev.simplifyRequestedAt === undefined) return null;
    const at = now();
    const entry: AskEntry = { ...prev, updatedAt: nextVersion(prev, at) };
    delete entry.simplifyRequestedAt;
    // A "Rewrite and automate" withdrawn before the rewrite takes back
    // its automate request too (task 1b4dfa91); an answered one stays.
    if (entry.automateRequest && entry.automateRequest.answer === undefined)
      delete entry.automateRequest;
    return {
      entry,
      after: () =>
        recordEvent(entry, {
          kind: "simplify_withdrawn",
          at,
          ...(byUserId !== undefined ? { byUserId } : {}),
        }),
    };
  }

  // What an answer the agent has does to its ask (AskAnswerStep), on the
  // entry without its mark. A step this release does not know changes
  // nothing.
  function planStep(prev: AskEntry, then: AskAnswerStep): Planned {
    switch (then.kind) {
      case "close":
        return planClose(prev, then.how);
      case "automate":
        return planMarkAutomate(prev, then.byUserId, then.words, then.answer);
      case "simplify": {
        const marked = planRequestSimplify(
          prev,
          then.byUserId,
          then.words,
          then.automate,
        );
        // "Rewrite and automate": the words wait for the member's answer.
        if (then.automate === undefined || marked.entry === null) return marked;
        const kept = planMarkAutomate(
          marked.entry,
          then.byUserId,
          then.automate,
          undefined,
        );
        return {
          entry: kept.entry,
          after() {
            marked.after();
            kept.after();
          },
        };
      }
      case "simplifyUndo":
        return planCancelSimplify(prev, then.byUserId) ?? unchanged(prev);
      default:
        return unchanged(prev);
    }
  }

  // Commits the planned changes of several entries in one write, then runs
  // what each runs after it. `prev` is the entry as a close records it.
  function commitPlanned(items: { prev: AskEntry; planned: Planned }[]): void {
    const byId = new Map(items.map((item) => [item.prev.id, item]));
    const next = entries.flatMap((e) => {
      const item = byId.get(e.id);
      if (!item) return [e];
      return item.planned.entry === null ? [] : [item.planned.entry];
    });
    commit(
      next,
      items.map(({ prev, planned }) =>
        planned.entry === null
          ? {
              kind: "removed" as const,
              entry: prev,
              ...(planned.byUserId ? { byUserId: planned.byUserId } : {}),
            }
          : { kind: "upserted" as const, entry: planned.entry },
      ),
    );
    for (const { planned } of items) planned.after();
  }

  // The store's cancelSimplify, also a rewrite request's take-back.
  function cancelSimplify(
    id: string,
    byUserId: string | undefined,
  ): AskEntry | null {
    check();
    const prev = entries.find((e) => e.id === id);
    if (!prev) return null;
    const planned = planCancelSimplify(prev, byUserId);
    if (!planned?.entry) return null;
    commitPlanned([{ prev, planned }]);
    return { ...planned.entry };
  }

  // The open entry with this answer's mark, or null.
  const markedBy = (id: string, answerId: string) =>
    entries.find((e) => e.id === id && e.answering?.id === answerId) ?? null;

  return {
    // The mark is the server's: no client sees it, so no change goes out,
    // and the ask's version stays (a refused answer is sent again as the
    // card showed it).
    sendingAnswer(id, then) {
      check();
      const prev = entries.find((e) => e.id === id);
      if (!prev) return null;
      const answerId = crypto.randomUUID();
      const entry: AskEntry = {
        ...prev,
        answering: { id: answerId, at: now(), then },
      };
      commit(
        entries.map((e) => (e.id === id ? entry : e)),
        [],
      );
      return answerId;
    },
    settleAnswer(id, answerId) {
      check();
      const marked = markedBy(id, answerId);
      if (!marked?.answering) return null;
      const prev = withoutMark(marked);
      const planned = planStep(prev, marked.answering.then);
      commitPlanned([{ prev, planned }]);
      return { ...(planned.entry ?? prev) };
    },
    dropAnswer(id, answerId) {
      check();
      const marked = markedBy(id, answerId);
      if (!marked) return;
      const entry = withoutMark(marked);
      commit(
        entries.map((e) => (e.id === id ? entry : e)),
        [],
      );
    },
    settleAtBoot(reached) {
      check();
      const items = entries.flatMap((marked) => {
        if (!marked.answering) return [];
        const prev = withoutMark(marked);
        const { then } = marked.answering;
        const planned =
          KNOWN_ANSWER_STEPS.has(then.kind) && reached({ ...marked })
            ? planStep(prev, then)
            : unchanged(prev);
        return [{ prev, planned }];
      });
      if (items.length === 0) return [];
      commitPlanned(items);
      return items.map(({ prev, planned }) => ({ ...(planned.entry ?? prev) }));
    },
    beginAnswer(id) {
      if (inFlight.has(id)) return false;
      inFlight.add(id);
      return true;
    },
    endAnswer(id) {
      inFlight.delete(id);
    },
    answering(id) {
      return (
        inFlight.has(id) ||
        entries.some((e) => e.id === id && e.answering !== undefined)
      );
    },
    get(id) {
      check();
      const entry = entries.find((e) => e.id === id);
      return entry ? { ...entry } : null;
    },
    listAll() {
      check();
      return entries.map((e) => ({ ...e }));
    },
    listForAgent(agentId) {
      check();
      return entries
        .filter((e) => e.agentId === agentId)
        .map((e) => ({ ...e }));
    },
    create({
      agentId,
      memberUserId,
      otherMemberUserIds,
      room,
      prompt,
      secret,
      sudo,
      computer,
      link,
      options,
      recommended,
      recommendedTag,
      recommendedText,
      automateText,
      automateScope,
      priority,
      affordances,
      sessionId,
      step,
      app,
      messaging,
      page,
      office,
      migrated,
    }) {
      check();
      // An ask with no agent counts toward no agent's cap. A migrated page
      // counts toward none. A computer prompt card neither counts nor is
      // refused: the agent cannot hold one back by filling its cap.
      const open = entries.filter(
        (e) => agentId !== "" && e.agentId === agentId && !e.computer,
      ).length;
      if (!migrated && !computer && open >= ASK_MAX_OPEN_PER_AGENT)
        return { ok: false, code: "too_many" };
      const source = askPageSource({ agentId, app, office, memberUserId });
      if (
        page &&
        !migrated &&
        entries.filter(
          (e) => e.page && samePageSource(askPageSource(e), source),
        ).length >= ASK_PAGES_MAX_OPEN_PER_SOURCE
      )
        return { ok: false, code: "too_many_pages" };
      const at = migrated?.createdAt ?? now();
      const entry: AskEntry = {
        id: freshId(),
        agentId,
        ...(memberUserId !== undefined ? { memberUserId } : {}),
        ...(otherMemberUserIds?.length ? { otherMemberUserIds } : {}),
        ...(room ? { room } : {}),
        prompt,
        createdAt: at,
        updatedAt: at,
        ...(secret ? { secret } : {}),
        ...(sudo ? { sudo } : {}),
        ...(computer ? { computer } : {}),
        ...(link !== undefined ? { link } : {}),
        ...(options !== undefined ? { options } : {}),
        ...(recommended !== undefined ? { recommended } : {}),
        ...(recommendedTag !== undefined ? { recommendedTag } : {}),
        ...(recommendedText !== undefined ? { recommendedText } : {}),
        ...(automateText !== undefined ? { automateText } : {}),
        ...(automateScope !== undefined ? { automateScope } : {}),
        ...(priority !== undefined ? { priority } : {}),
        ...affordances,
        ...(sessionId ? { sessionId } : {}),
        ...(step ? { step } : {}),
        ...(app ? { app } : {}),
        ...(messaging ? { messaging } : {}),
        ...(office ? { office } : {}),
        ...(page
          ? {
              page: {
                ...(migrated?.acked
                  ? {
                      state: "acked" as const,
                      ackedByUserId: migrated.acked.byUserId,
                      ackedAt: migrated.acked.at,
                    }
                  : { state: "ringing" as const }),
                // No page id for one that rings nobody: no pager route
                // finds it.
                ...(migrated || page.recipients.length > 0
                  ? { pageId: migrated?.pageId ?? freshPageId() }
                  : {}),
                ...(page.key !== undefined ? { key: page.key } : {}),
                ...(migrated
                  ? {
                      raiseCount: migrated.raiseCount,
                      lastRaisedAt: migrated.lastRaisedAt,
                    }
                  : {}),
                delivery: Object.fromEntries(
                  page.recipients.map((userId) => [
                    userId,
                    migrated
                      ? { ...migrated.delivery }
                      : { state: "not_delivered" as const, sends: 0 },
                  ]),
                ),
              },
            }
          : {}),
      };
      if (!isAskEntry(entry)) throw new Error("not a valid ask");
      commit([...entries, entry], [{ kind: "upserted", entry }]);
      recordPageRow(entry);
      // A migrated page keeps its send schedule: the delivery engines arm it
      // from its send record when they start.
      if (entry.page && !migrated) tellPage(entry, "created");
      const ask: Partial<Pick<AskEntry, AskEditableKey>> = {};
      for (const key of ASK_EDITABLE_KEYS)
        if (entry[key] !== undefined) Object.assign(ask, { [key]: entry[key] });
      recordEvent(entry, {
        kind: "created",
        at,
        ask: ask as Pick<AskEntry, AskEditableKey>,
      });
      return { ok: true, entry: { ...entry } };
    },
    edit(
      id,
      prompt,
      link,
      options,
      affordances = {},
      recommended,
      priority,
      actor,
      tag = {},
    ) {
      check();
      const prev = entries.find((e) => e.id === id);
      if (!prev) return null;
      const entry: AskEntry = {
        ...prev,
        prompt,
        updatedAt: nextVersion(prev, now()),
      };
      if (link === null) delete entry.link;
      else if (link !== undefined) entry.link = link;
      if (options === null) delete entry.options;
      else if (options !== undefined) entry.options = options;
      if (recommended === null || options === null) delete entry.recommended;
      else if (recommended !== undefined) entry.recommended = recommended;
      const { recommendedTag, recommendedText } = tag;
      if (recommendedTag === null) {
        delete entry.recommendedTag;
        delete entry.recommendedText;
      } else if (recommendedTag !== undefined)
        entry.recommendedTag = recommendedTag;
      if (recommendedText === null) delete entry.recommendedText;
      else if (recommendedText !== undefined)
        entry.recommendedText = recommendedText;
      if (tag.automateText === null) {
        delete entry.automateText;
        delete entry.automateScope;
      } else if (tag.automateText !== undefined)
        entry.automateText = tag.automateText;
      if (tag.automateScope === null) delete entry.automateScope;
      else if (
        tag.automateScope !== undefined &&
        entry.automateText !== undefined
      )
        entry.automateScope = tag.automateScope;
      if (tag.step !== undefined) entry.step = tag.step;
      if (priority === null) delete entry.priority;
      else if (priority !== undefined) entry.priority = priority;
      const { commands, editFiles, readFiles } = affordances;
      if (commands === null) delete entry.commands;
      else if (commands !== undefined) entry.commands = commands;
      // A run goes with its command.
      if (entry.runs) {
        const runs = entry.runs.filter((r) =>
          entry.commands?.includes(r.command),
        );
        if (runs.length > 0) entry.runs = runs;
        else delete entry.runs;
      }
      if (editFiles === null) delete entry.editFiles;
      else if (editFiles !== undefined) entry.editFiles = editFiles;
      if (readFiles === null) delete entry.readFiles;
      else if (readFiles !== undefined) entry.readFiles = readFiles;
      // Each changed field as it was; an edit that changed none is no event.
      const before: Extract<AskEvent, { kind: "edited" }>["before"] = {};
      for (const key of ASK_EDITABLE_KEYS)
        if (JSON.stringify(prev[key]) !== JSON.stringify(entry[key]))
          Object.assign(before, { [key]: prev[key] ?? null });
      // A step the edit adds (a rule, task 33891b5b) or replaces (task
      // 9e392b0a). A new step counts its done check from now.
      if (JSON.stringify(prev.step) !== JSON.stringify(entry.step)) {
        before.step = prev.step ?? null;
        entry.stepAt = entry.updatedAt;
      }
      // The rewrite a rewrite request asked for: any change answers it, as
      // a request can be for new options or files, not new words (task
      // 1466ea8b). The card keeps the prompt as it was before the first
      // change of the prompt.
      if (
        prev.simplifyRequestedAt !== undefined &&
        Object.keys(before).length > 0
      ) {
        delete entry.simplifyRequestedAt;
        if (prompt !== prev.prompt) entry.originalPrompt ??= prev.prompt;
      }
      if (!isAskEntry(entry)) throw new Error("not a valid ask");
      commit(
        entries.map((e) => (e.id === id ? entry : e)),
        [{ kind: "upserted", entry }],
      );
      if (Object.keys(before).length > 0)
        recordEvent(entry, {
          kind: "edited",
          at: entry.updatedAt,
          ...(actor ? { app: actor.app } : {}),
          before,
        });
      return { ...entry };
    },
    republish(id) {
      check();
      const entry = entries.find((e) => e.id === id);
      if (!entry) return false;
      try {
        deps.onChange?.({ kind: "upserted", entry: { ...entry } });
      } catch (err) {
        console.error(`[asks] ${id}: could not send the ask again:`, err);
      }
      return true;
    },
    setPriority(id, priority, byUserId) {
      check();
      const prev = entries.find((e) => e.id === id);
      if (!prev) return null;
      if (prev.priority === priority)
        return { outcome: "unchanged", entry: { ...prev } };
      const entry: AskEntry = { ...prev, priority };
      commit(
        entries.map((e) => (e.id === id ? entry : e)),
        [{ kind: "upserted", entry }],
      );
      recordEvent(entry, {
        kind: "edited",
        at: now(),
        byUserId,
        before: { priority: prev.priority ?? null },
      });
      return { outcome: "changed", entry: { ...entry } };
    },
    requestSimplify(id, byUserId, text, automate) {
      check();
      const prev = entries.find((e) => e.id === id);
      if (!prev) return null;
      const planned = planRequestSimplify(prev, byUserId, text, automate);
      commitPlanned([{ prev, planned }]);
      return { ...planned.entry! };
    },
    markAutomate(id, byUserId, words, answer) {
      check();
      const prev = entries.find((e) => e.id === id);
      if (!prev) return null;
      const planned = planMarkAutomate(prev, byUserId, words, answer);
      commitPlanned([{ prev, planned }]);
      return { ...planned.entry };
    },
    cancelSimplify(id, byUserId) {
      return cancelSimplify(id, byUserId);
    },
    setRun(id, command, run) {
      check();
      const prev = entries.find((e) => e.id === id);
      if (!prev?.commands?.includes(command)) return null;
      const runs = (prev.runs ?? []).filter((r) => r.command !== command);
      if (run) runs.push({ ...run, command });
      const entry: AskEntry = { ...prev };
      if (runs.length > 0) entry.runs = runs;
      else delete entry.runs;
      if (!isAskEntry(entry)) throw new Error("not a valid ask");
      commit(
        entries.map((e) => (e.id === id ? entry : e)),
        [{ kind: "upserted", entry }],
      );
      return { ...entry };
    },
    markSendUnknown(id) {
      check();
      const prev = entries.find((e) => e.id === id);
      if (!prev?.messaging) return null;
      if (prev.messaging.mayHaveGoneOut) return { ...prev };
      const entry: AskEntry = {
        ...prev,
        messaging: { ...prev.messaging, mayHaveGoneOut: true },
      };
      commit(
        entries.map((e) => (e.id === id ? entry : e)),
        [{ kind: "upserted", entry }],
      );
      return { ...entry };
    },
    unmarkSendUnknown(id) {
      check();
      const prev = entries.find((e) => e.id === id);
      if (!prev?.messaging) return null;
      if (!prev.messaging.mayHaveGoneOut) return { ...prev };
      const { mayHaveGoneOut: _, ...messaging } = prev.messaging;
      const entry: AskEntry = { ...prev, messaging };
      commit(
        entries.map((e) => (e.id === id ? entry : e)),
        [{ kind: "upserted", entry }],
      );
      return { ...entry };
    },
    markLostRuns() {
      check();
      const marked: { entry: AskEntry; run: AskCommandRun }[] = [];
      const next = entries.map((prev) => {
        if (!prev.runs?.some((r) => r.state === "running")) return prev;
        const lost: AskCommandRun[] = [];
        const entry: AskEntry = {
          ...prev,
          runs: prev.runs.map((r) => {
            if (r.state !== "running") return r;
            const run = { ...r, state: "lost" as const };
            lost.push(run);
            return run;
          }),
        };
        for (const run of lost) marked.push({ entry, run });
        return entry;
      });
      if (marked.length === 0) return [];
      commit(
        next,
        [...new Set(marked.map((m) => m.entry))].map((entry) => ({
          kind: "upserted" as const,
          entry,
        })),
      );
      return marked.map(({ entry, run }) => ({
        entry: { ...entry },
        run: { ...run },
      }));
    },
    takeBackAnswer(id, ref, byUserId) {
      check();
      // By the ref, never by the ask's state alone: an ask a later queued
      // answer closed is not reopened for an earlier one's take-back.
      // A withdrawn rewrite request gives nothing back.
      if (ref.simplifyUndone) return null;
      // A rewrite request, also of a rule or with automate.
      if (ref.simplify) return cancelSimplify(id, byUserId);
      const at = now();
      const reopened: Extract<AskEvent, { kind: "reopened" }> = {
        kind: "reopened",
        at,
        ...(byUserId !== undefined ? { byUserId } : {}),
      };
      if (ref.automate !== undefined && !ref.ruleDeclined) {
        // An answer with "... and automate": the ask is open at its rule
        // stage, and goes back to its question.
        const prev = entries.find((e) => e.id === id);
        if (!prev?.automateRequest?.answer) return null;
        const entry: AskEntry = { ...prev, updatedAt: nextVersion(prev, at) };
        delete entry.automateRequest;
        commit(
          entries.map((e) => (e.id === id ? entry : e)),
          [{ kind: "upserted", entry }],
        );
        recordEvent(entry, reopened);
        return { ...entry };
      }
      // A reply, dismiss or postpone, or a rule declined: the ask closed.
      if (entries.some((e) => e.id === id) || !deps.history) return null;
      const closed = deps.history.getById(id);
      // A closed messaging draft is never reopened, whatever closed it: the
      // replies module acted on the answer, and a Send may have reached the
      // contact.
      if (!closed || closed.entry.messaging) return null;
      // Only an answer's close is taken back (task 41d23a98): an ask the
      // agent withdrew, or a step that is done, stays closed although an
      // answer to it was queued.
      if (!ANSWER_CLOSES.has(closed.closure.outcome)) return null;
      const prev = withoutMark(closed.entry);
      const entry: AskEntry = { ...prev, updatedAt: nextVersion(prev, at) };
      // The close told the page engines it was resolved: it never rings
      // again, acked by who took it back, else by who answered.
      if (prev.page && !ringsNobody(prev)) {
        const ackedBy =
          byUserId ?? closed.closure.byUserId ?? prev.page.ackedByUserId;
        entry.page = {
          ...prev.page,
          state: "acked",
          ackedAt: at,
          ...(ackedBy !== undefined ? { ackedByUserId: ackedBy } : {}),
        };
        if (ackedBy === undefined) delete entry.page.ackedByUserId;
      }
      commit([...entries, entry], [{ kind: "upserted", entry }]);
      // After the commit, as in recordClosed: a failed write is logged, and
      // the next close replaces the row it left (AskHistory.record).
      try {
        deps.history.reopen(id, entry.agentId, reopened);
      } catch (err) {
        console.error(
          `[asks] ${id} reopened but its history could not be updated: ${errMessage(err)}`,
        );
      }
      return { ...entry };
    },
    remove(id, close) {
      check();
      const found = entries.find((e) => e.id === id);
      if (!found) return null;
      // A closed ask keeps no mark (task 3d7c839e): a take-back reopens it
      // free.
      const prev = withoutMark(found);
      commitPlanned([{ prev, planned: planClose(prev, close) }]);
      return { ...prev };
    },

    // Neither an ack nor a send record is an edit: updatedAt stays.
    openPaged(source, key, memberUserId) {
      check();
      const entry = entries.find(
        (e) =>
          e.page?.key === key &&
          samePageSource(askPageSource(e), source) &&
          (memberUserId === undefined || e.memberUserId === memberUserId),
      );
      return entry ? { ...entry } : null;
    },

    findPaged(pageId) {
      check();
      const entry = entries.find((e) => e.page?.pageId === pageId);
      return entry ? { ...entry } : null;
    },

    backfillPages() {
      check();
      // A paged ask from a build before page ids (slice 1 or 2) gets one;
      // each id drawn is held before the next is drawn.
      // One that rings nobody keeps none.
      const needsId = (e: AskEntry) =>
        e.page !== undefined && e.page.pageId === undefined && !ringsNobody(e);
      if (entries.some(needsId)) {
        const next = [...entries];
        next.forEach((e, i) => {
          if (e.page && needsId(e))
            next[i] = { ...e, page: { ...e.page, pageId: freshPageId(next) } };
        });
        deps.persistence.save(next);
        entries = next;
      }
      if (!deps.history) return;
      for (const e of entries) {
        const pageId = e.page?.pageId;
        if (pageId === undefined) continue;
        try {
          if (deps.history.pageAskId(pageId) === null) recordPageRow(e);
        } catch (err) {
          console.error(
            `[asks] could not check page id ${pageId} against the history: ${errMessage(err)}`,
          );
        }
      }
    },

    // The new text only: the alarm, its state and its send records stay.
    reraise(id, prompt, actor) {
      check();
      const prev = entries.find((e) => e.id === id);
      if (!prev?.page) return null;
      const at = now();
      const page = {
        ...prev.page,
        raiseCount: (prev.page.raiseCount ?? 1) + 1,
        lastRaisedAt: at,
      };
      // The same text: only the raise is counted. The count is on no wire,
      // so nobody is told.
      if (prev.prompt === prompt) {
        const entry: AskEntry = { ...prev, page };
        const next = entries.map((e) => (e.id === id ? entry : e));
        deps.persistence.save(next);
        entries = next;
        return { outcome: "unchanged", entry: { ...entry } };
      }
      const entry: AskEntry = {
        ...prev,
        prompt,
        updatedAt: nextVersion(prev, at),
        page,
      };
      commit(
        entries.map((e) => (e.id === id ? entry : e)),
        [{ kind: "upserted", entry }],
      );
      recordEvent(entry, {
        kind: "edited",
        at: entry.updatedAt,
        ...actor,
        before: { prompt: prev.prompt },
      });
      return { outcome: "changed", entry: { ...entry } };
    },

    ack(id, byUserId) {
      check();
      const prev = entries.find((e) => e.id === id);
      if (!prev?.page || ringsNobody(prev)) return null;
      if (prev.page.state === "acked")
        return { outcome: "unchanged", entry: { ...prev } };
      const at = now();
      const entry: AskEntry = {
        ...prev,
        page: {
          ...prev.page,
          state: "acked",
          ackedByUserId: byUserId,
          ackedAt: at,
        },
      };
      commit(
        entries.map((e) => (e.id === id ? entry : e)),
        [{ kind: "upserted", entry }],
      );
      recordEvent(entry, { kind: "acked", at, byUserId });
      tellPage(entry, "acked");
      return { outcome: "changed", entry: { ...entry } };
    },

    // No listener hears it: no wire carries the send records.
    recordPageDelivery(id, userId, delivery) {
      check();
      const prev = entries.find((e) => e.id === id);
      if (!prev?.page || !Object.hasOwn(prev.page.delivery, userId))
        return null;
      const entry: AskEntry = {
        ...prev,
        page: {
          ...prev.page,
          delivery: { ...prev.page.delivery, [userId]: delivery },
        },
      };
      const next = entries.map((e) => (e.id === id ? entry : e));
      deps.persistence.save(next);
      entries = next;
      return { ...entry };
    },

    removeAgent(agentId) {
      check();
      const theirs = entries.filter((e) => e.agentId === agentId);
      if (theirs.length === 0) return 0;
      // An app's page outlives the agent its answers went to: it stays open
      // with no agent, for the app's owner, when that is a valid ask.
      const kept = new Map<string, AskEntry>();
      for (const entry of theirs) {
        if (!entry.app || !entry.page) continue;
        const { sessionId: _session, answering: _mark, ...rest } = entry;
        const orphan: AskEntry = { ...rest, agentId: "" };
        if (isAskEntry(orphan)) kept.set(entry.id, orphan);
      }
      const gone = theirs.filter((e) => !kept.has(e.id));
      commit(
        entries.flatMap((e) =>
          e.agentId !== agentId ? [e] : (kept.get(e.id) ?? []),
        ),
        [
          ...gone.map((entry) => ({ kind: "removed" as const, entry })),
          ...[...kept.values()].map((entry) => ({
            kind: "upserted" as const,
            entry,
          })),
        ],
      );
      recordClosed(gone, { outcome: "agent_removed" });
      for (const entry of gone) if (entry.page) tellPage(entry, "closed");
      return gone.length;
    },
  };
}

// The entry without its opening session, which is for the reply note only,
// with everyone it is for now by name (task 9461c464).
export function askMemberWire(
  { sessionId: _session, answering: _mark, page, ...entry }: AskEntry,
  memberName: (userId: string) => string | null,
  audience: AskAudienceDeps,
): AskMemberWire {
  const renewal = renewalPrefixOf({ office: entry.office, page });
  return {
    ...entry,
    // On the wire only: isAskEntry refuses a stored link on an ask with no
    // agent, and an older release sets the whole asks file aside for one.
    ...(entry.office?.feature === CLAUDE_SIGN_IN_OFFICE.feature
      ? { link: "/integrations/providers" }
      : {}),
    members: askMemberIds(entry, audience).map(
      (userId) => memberName(userId) ?? userId,
    ),
    ...(page && !ringsNobody({ page })
      ? { page: askPageWire(page, memberName) }
      : {}),
    ...(renewal !== null
      ? { signInLinkRenewal: { tokenPrefix: renewal } }
      : {}),
    ...(unknownEmailCardKeyOf({ office: entry.office, page }) !== null
      ? { unknownEmailCard: true as const }
      : {}),
    ...automateRuleWire(entry, memberName, audience),
  };
}

// The suggested rule as the card offers it (task 4898c572): the target now
// and who among the ask's members may write there.
function automateRuleWire(
  entry: AskEntry,
  memberName: (userId: string) => string | null,
  audience: AskAudienceDeps,
): { automateRule?: AskAutomateRuleWire } {
  const rule = askAutomateRule(entry, audience);
  if (!rule) return {};
  const can = audience.canWriteInstructions;
  const savers = can
    ? askMemberIds(entry, audience)
        .filter((userId) => can(userId, rule.scope, rule.targetId))
        .map((userId) => memberName(userId) ?? userId)
    : [];
  return {
    automateRule: { scope: rule.scope, targetId: rule.targetId, savers },
  };
}

// A paged ask's alarm on the wire: who acked by name, never the send records.
function askPageWire(
  page: AskPage,
  memberName: (userId: string) => string | null,
): AskPageWire {
  return {
    state: page.state,
    ...(page.pageId !== undefined ? { pageId: page.pageId } : {}),
    // "" is a migrated ack by no member: no name.
    ...(page.ackedByUserId !== undefined
      ? {
          ackedBy:
            page.ackedByUserId === "" ? null : memberName(page.ackedByUserId),
        }
      : {}),
    ...(page.ackedAt !== undefined ? { ackedAt: page.ackedAt } : {}),
  };
}

// The member wire with the member it is for, by name as they are now (their
// id when the record is gone): the first of `members`, else the stored one
// (a room ask open for nobody now). An office secret request names its one
// owner on the request, or no member when it is for every owner.
export function askAgentWire(
  entry: AskEntry,
  memberName: (userId: string) => string | null,
  audience: AskAudienceDeps,
): AskAgentWire {
  const wire = askMemberWire(entry, memberName, audience);
  const userId = entry.memberUserId ?? entry.secret?.answerUserId;
  return {
    ...wire,
    member:
      wire.members?.[0] ??
      (userId === undefined ? null : (memberName(userId) ?? userId)),
  };
}

// The bracket the agent reads before the member's words. The reply can reach a
// later session (after a clear, a handoff or /wrap-session) that never saw the
// question, so the note quotes the whole prompt and, when the session that
// opened the ask is not the current one, names it for a log search. An ask an
// app opened names the app, so the agent knows it did not ask it. A rewrite
// request keeps the ask open: the agent rewrites it in place. The prompt
// quoted here is not the member's typing, so its file mentions are defused.
export function askReplyNote(
  ref: AskRef,
  currentSessionId: string | null = null,
): string {
  return defuseFileMentions(askReplyNoteText(ref, currentSessionId));
}

function askReplyNoteText(
  ref: AskRef,
  currentSessionId: string | null,
): string {
  const note = answerNoteText(ref, currentSessionId);
  // The agent's suggested rule, saved with the answer (task 4898c572).
  if (ref.ruleSaved !== undefined) {
    const where =
      ref.ruleSaved.scope === "room"
        ? "your room's"
        : ref.ruleSaved.scope === "member"
          ? "your manager's"
          : "your";
    return `${note}[The member saved your suggested rule in ${where} instructions: ${JSON.stringify(ref.ruleSaved.line.trim())}] `;
  }
  // "... and automate" (task 33891b5b): a second note after the answer's,
  // with the member's words for the rule, or none for the agent to propose.
  if (ref.automate === undefined) return note;
  // The rule goes into the same ask, after the answer (task 1b4dfa91).
  const rule = ref.automate.trim();
  const then = ref.simplify
    ? "First rewrite the ask; add the rule to it after the member answers it"
    : "First act on this answer, then edit this ask with only a step: kind instructions-line, scope agent, room or member, and line, the rule in one line";
  return `${note}[Automate asks like this${rule === "" ? "; propose the rule" : `: ${JSON.stringify(rule)}`}. ${then}] `;
}

function answerNoteText(ref: AskRef, currentSessionId: string | null): string {
  const from =
    ref.sessionId && ref.sessionId !== currentSessionId
      ? ` (opened in session ${ref.sessionId})`
      : "";
  const quoted = JSON.stringify(ref.prompt.trim());
  const whose = ref.app ? `app ${ref.app.name}'s` : "your";
  // A rewrite request, bare or in the member's words (task 1466ea8b): the
  // note asks for an edit, so typed words are not read as an answer.
  // The rule stage (task 1b4dfa91): the member asks for a change of the
  // rule, or does not want it. The question is answered already.
  if (ref.simplify && ref.ruleChange !== undefined)
    return `[Change the rule proposed on ${whose} ask ${ref.id}${from} in place: ${JSON.stringify(ref.ruleChange.trim())}] `;
  if (ref.dismissed && ref.ruleDeclined)
    return `[Rule not wanted for ${whose} ask ${ref.id}${from}, now closed: ${quoted}] `;
  if (ref.simplify)
    return `[Rewrite ${whose} ask ${ref.id}${from} in place, as asked here; do not answer in chat or open a new ask in its place: ${quoted}] `;
  if (ref.postponed)
    return `[Postponed ${whose} ask ${ref.id}${from}, now closed: ${quoted}] `;
  if (ref.simplifyUndone)
    return `[Simplify request withdrawn for ${whose} ask ${ref.id}${from}: ${quoted}] `;
  const verb = ref.dismissed ? "Dismissed" : "Reply to";
  return `[${verb} ${whose} ask ${ref.id}${from}: ${quoted}] `;
}
