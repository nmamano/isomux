// Asks: value, step, sudo and computer requests, the ask entry and its events.
// Imported through shared/types.ts.

import type { ActionStepRequest, InstructionsScope } from "../action-steps.ts";
import type { ExchangeSpec, SecretForm } from "../secret-hosts.ts";
import type { AppOsUserReach } from "./apps.ts";
import type { Attachment, FilePayload } from "./chat.ts";
import type { MessagingChangeDraft } from "../messaging.ts";
import type { PagerDelivery } from "./pager.ts";
import type { TaskPriority } from "./tasks.ts";

// An agent's request for a value the member types (server/secret-requests.ts):
// a secret, a variable or an MCP server (task c71cb60f). It holds no value:
// the member types it in the ask's form, so it never enters the chat. An open
// request is an ask (AskEntry.secret). The field keeps the name `secret` for
// every kind, so an older server loads each kind as a secret request: a
// masked form, never a reply box.
interface ValueAskRequestBase {
  requestId: string;
  scope: "personal" | "office";
  name: string;
  reason: string;
  // A personal request: the member whose connections get the value (the
  // manager, or the app's owner for an app). Absent on older requests, which
  // save into memberUserId's.
  ownerUserId?: string;
  // An office request for one office owner. Absent: every owner answers.
  // Not memberUserId, which older servers refuse on an office request.
  answerUserId?: string;
  // The https page where the member gets the value (shared/office-links.ts
  // outsideLinkFor). Inside the request, not on the ask: an older server
  // refuses a secret ask with a link (task 0355f4b7).
  link?: string;
}

// A secret for the proxy or an app. `kind` is absent on disk.
export interface SecretValueRequest extends ValueAskRequestBase {
  kind?: undefined;
  hosts: string[];
  form: SecretForm;
  // The token exchange the agent proposes (task 124eb47e); the member can
  // change it in the form.
  exchange?: ExchangeSpec;
  // The app that gets the value in its environment (task 315a62c0): the
  // grant's registration, so a re-created app of the same name gets nothing.
  // Absent on a request for the agent's own use.
  app?: { name: string; createdAt: number };
}

// The fields an older server's load check requires: fixed on the new kinds,
// and read by no code that knows the kind.
interface OlderLoaderFields {
  hosts: [];
  form: { kind: "authorization" };
}

// A variable, in the managed env of the scope.
export interface VariableValueRequest
  extends ValueAskRequestBase, OlderLoaderFields {
  kind: "variable";
}

// An MCP server registration. `url` and the sign-in (`secret`, or `oauth`
// for a server that signs in with OAuth) are the agent's proposals, which the
// member can change in the form.
export interface McpServerValueRequest
  extends ValueAskRequestBase, OlderLoaderFields {
  kind: "mcp-server";
  url?: string;
  secret?: string;
  oauth?: true;
}

export interface DiscordBotValueRequest
  extends ValueAskRequestBase, OlderLoaderFields {
  kind: "discord-bot";
  // The application the agent made in the member's browser (task f242899f):
  // the card links its Bot page and its invite.
  applicationId?: string;
}

// The manager's own Telegram bot (task efd4f9dd): the save connects it.
export interface TelegramBotValueRequest
  extends ValueAskRequestBase, OlderLoaderFields {
  kind: "telegram-bot";
}

// The previous manager's consent to pass a secret on (task 65bfe3a8): the
// agent's app moved with it to another member and lost this secret. A save
// copies the value into the new manager's secrets with the app's grant; the
// previous manager keeps theirs. Only the server opens one, at the manager
// change. ownerUserId is the previous manager, who answers; the ask's
// member too.
export interface PassOnValueRequest
  extends ValueAskRequestBase, OlderLoaderFields {
  kind: "pass-on";
  app: { name: string; createdAt: number };
  // The new manager, whose secrets get the copy.
  toUserId: string;
  // The new manager's request for the same secret: the first answer of the
  // two closes the other.
  pairRequestId: string;
}

export type SecretAskRequest =
  | SecretValueRequest
  | VariableValueRequest
  | McpServerValueRequest
  | DiscordBotValueRequest
  | TelegramBotValueRequest
  | PassOnValueRequest;

// A step ask (task c71cb60f): a step on the Integrations page that is not a
// typed value. The member does it in the card (ui/log-view/AskStepBlock.tsx);
// the ask's link to the step's tab is for older clients. The ask closes
// itself when the server sees the step done (server/step-asks.ts). The agent sends
// the kind and its own fields; the server fills the rest at create.
export type StepAskRequest =
  // The member's own account (personal), or the office's.
  | {
      kind: "provider-sign-in";
      provider: "claude" | "codex";
      scope: "personal" | "office";
    }
  // An OAuth MCP server of the scope. A personal one is the agent's
  // manager's, named in ownerUserId at create.
  | {
      kind: "mcp-sign-in";
      name: string;
      scope: "personal" | "office";
      ownerUserId?: string;
    }
  // The manager's paired Chrome.
  | { kind: "browser-pairing" }
  // The GitHub issue link of the agent's room at create.
  | { kind: "github-link"; roomId: string };

// The `step` of an ask: one the member does on a page, or one they run from
// the card.
export type AskStep = StepAskRequest | ActionStepRequest;

export type {
  ActionStepRequest,
  InstructionsLineStep,
  InstructionsLineStepRun,
  InstructionsScope,
  BackupSettingsSet,
  MemberPreferencesSet,
  MemberViewList,
  OfficeSettingsSet,
  WhatsAppRouteStepRun,
  DiscordRouteStepRun,
  MemberOsUserStep,
  MemberOsUserStepRun,
  BrowserAccessSet,
  BrowserAccessStepRun,
  MessagingDisconnectStep,
  ProviderCredential,
  PushDeviceOffStepRun,
  MailSettingsSet,
  CompanyAccessSet,
  CompanyAccessStepRun,
  CompanySignInStepRun,
} from "../action-steps.ts";
export { isActionStep } from "../action-steps.ts";

// A sudo request (task 43a28eed): the agent asks to run one command as root,
// and the office owner it is for types the box account's password in the
// ask. The server runs the command with it and forgets it. It holds no
// password: the request is the command, and the agent's cwd when it opened.
export interface SudoAskRequest {
  requestId: string;
  command: string;
  cwd: string;
}

// A computer prompt card (AskEntry.computer, task 1557fc23). `promptId` is
// the companion's id of the prompt; `computerId` the paired computer whose
// socket opened it, the only one its answer goes to. `app` is the
// companion's name for the app: untrusted plain text, cut and with control
// characters replaced. `whole`: the app reaches the whole computer.
export interface ComputerAskPrompt {
  promptId: string;
  computerId: string;
  computerName: string;
  app: string;
  whole: boolean;
}

// Whether this release knows the request's kind. A kind from a later release
// loads (server/ask-persistence.ts), but can only be declined here.
export function knownValueRequest(request: SecretAskRequest): boolean {
  return [
    undefined,
    "variable",
    "mcp-server",
    "discord-bot",
    "telegram-bot",
    "pass-on",
  ].includes(request.kind);
}

// Structured payload attached to LogEntry when kind === "secret-request".
// Servers before secret requests became asks put this card in the chat; it
// is read-only now. A later system entry with metadata.secretRequestSettled =
// requestId names its outcome.
export type SecretRequestPayload = SecretValueRequest & {
  // The server boot that opened it. Unused.
  bootId?: string;
};

// A question of a messaging app before it sends: Gmail's. Not in the history.
export interface MessagingQuestion {
  title: string;
  text: string;
  choices: { value: string; label: string }[];
  // The app's own state, for the answer. Never sent to a client.
  state: string;
  // The answer that brought the question, by its clientMessageId: the same one
  // again is no answer to it. Never sent to a client.
  tryId?: string;
}

// The arguments of Google's reply tool. They are made once: Google sends only
// when the second call has the same ones as the first.
export interface GmailReplyArgs {
  messageId: string;
  to: [string];
  body: string;
  htmlBody: string;
}

// The arguments of Google's create_draft tool. It leaves the subject empty when
// the call gives none.
export interface GmailDraftArgs {
  replyToMessageId: string;
  to: [string];
  subject: string;
  body: string;
  htmlBody: string;
}

// What a press does with an agent's answer to an email, fixed when it was
// written, and the connection (its connectedAt) that it belongs to.
//   no mode - it is sent
//   draft   - it becomes a draft in Gmail, in the conversation threadId
export type GmailAnswer =
  | { mode?: undefined; args: GmailReplyArgs; connectedAt: number }
  | {
      mode: "draft";
      args: GmailDraftArgs;
      threadId: string;
      connectedAt: number;
    };

// An ask: a prompt from an agent to one member, for what the agent
// needs from them to get unblocked (internal-docs/asks-design.md). Only
// open entries exist; a reply, a dismiss or the agent's delete removes
// the entry.
export interface AskEntry {
  id: string;
  // "" on an ask with no agent (task 74e8fc07): a paged ask from the office
  // itself (`office`) or from an app with no message target (`app`). The
  // same "" in memory, in asks.json and in the history, so an older release
  // still loads the file. Read it through askAgentId (server/asks.ts).
  agentId: string;
  // The member the prompt is for: the agent's manager unless the agent named
  // another member with access to its room. Absent only on an office secret
  // request, which is for every office owner (askVisibleTo in server/ask-audience.ts).
  memberUserId?: string;
  // A shared plain ask (task 9461c464, askMemberIds): the other named
  // members, or every member who shows the agent's room, read live.
  otherMemberUserIds?: string[];
  room?: true;
  prompt: string;
  createdAt: number;
  updatedAt: number;
  // Present when the ask is a secret request: the member answers it with
  // the masked form, not a reply. The prompt holds the request's reason.
  secret?: SecretAskRequest;
  // Present when the ask is a sudo request: the member answers it with the
  // password form, not a reply. The prompt holds the request's reason.
  sudo?: SudoAskRequest;
  // Present when the ask is a computer prompt card (task 1557fc23): the
  // companion's first-use prompt of an app, which the member answers with
  // its three answers (asks.computerAnswer), never a reply. Only the office
  // opens and closes it (server/computer-prompts.ts).
  computer?: ComputerAskPrompt;
  // The office page where the member acts, as one of OFFICE_LINK_PATHS
  // (shared/office-links.ts). Never on a secret request.
  link?: string;
  // Answers the member can tap; a tap puts the option in the reply field.
  // Never on a secret request.
  options?: string[];
  // The option the agent recommends, by its text: the card marks it and the
  // reply field starts with it. Only with options.
  recommended?: string;
  // How urgent the agent says the ask is, on the board's scale, so the member
  // can sort and filter the Inbox by it. Never on a secret request.
  priority?: TaskPriority;
  // Chat affordances on the card (server/agent-reference/asks.md): commands
  // for the member's terminal panel, files for the editor card, and files to
  // show: a copy in the agent's files dir made when the ask was made or
  // edited, or a reference to a video or audio file where it is. Never on a
  // secret request.
  commands?: string[];
  editFiles?: FilePayload[];
  readFiles?: AskReadFile[];
  // The member's Run of a command (task c3b91695): the latest run of each
  // command, in the order they ran. An edit that drops a command drops its
  // run. Set by the server only.
  runs?: AskCommandRun[];
  // The agent's session when it opened the ask. The reply note names it when
  // the reply reaches a later session.
  sessionId?: string;
  // A step ask (task c71cb60f): its link is the step's tab, set by the
  // server, and the ask closes itself when the step is done. The agent's
  // edit can replace it with a step of the same kind (task 9e392b0a).
  step?: AskStep;
  // When an edit last replaced the step (task 9e392b0a). The done check
  // reads the ask's age from it, else from createdAt, so an edited step
  // counts only what happens after the edit. Set by the server only.
  stepAt?: number;
  // The app that opened the ask (POST /api/app/asks), by registration, so a
  // later app with the same name never reaches it. agentId is that app's
  // message target when it opened the ask.
  app?: { name: string; createdAt: number };
  // When the member asked the agent to simplify the ask (POST
  // /api/asks/:askId/simplify); cleared by the edit that changes the prompt.
  simplifyRequestedAt?: number;
  // The prompt before the first rewrite a simplify request got, for the
  // card's "Show original". Set by the server, never by an edit.
  originalPrompt?: string;
  // The built-in answer the agent suggests instead of an option (task
  // 1466ea8b): one of ASK_TAGS, which the card preselects on an untouched
  // reply field, and the field's text that goes with it. Never with
  // `recommended`. Any non-empty name loads, so a tag a later release adds
  // cannot fail the file; the card ignores one it does not know.
  recommendedTag?: string;
  recommendedText?: string;
  // The rule the agent suggests for "... and automate" (task 33891b5b):
  // the card starts the automate box with it. Never on an ask that cannot
  // be automated (automateOffered). Task 4898c572: the rule as it would be
  // saved, one instructions line (checked as an instructions-line step's).
  automateText?: string;
  // Where automateText would be saved (task 4898c572): the agent's, its
  // room's or its manager's instructions; absent = the agent's. The target
  // is resolved live (askAutomateRule in server/ask-audience.ts). Only with
  // automateText.
  automateScope?: InstructionsScope;
  // "... and automate" (task 1b4dfa91): the member asked the agent to
  // automate asks like this one. The ask stays open until the member has
  // answered and the rule is settled. Set by the server only.
  automateRequest?: AskAutomateRequest;
  // A reply draft to a messaging contact (task d03a61d8): the text that goes
  // out through `app` when the row's member answers Send. Fixed after
  // create: the agent cannot edit or simplify the ask, only withdraw it.
  // Discord's draft also keeps where it goes (channelId) and what it
  // answers (replyTo). mayHaveGoneOut: a Send started and did not end in
  // a known failure (no answer in time, a restart during the send, or a
  // send that went out before the agent was told), so the reply may have
  // gone out. Set by the server only (tasks 6f8bf5b4, 9bc398c2).
  messaging?: {
    app: string;
    routeId: string;
    text: string;
    channelId?: string;
    replyTo?: string;
    mayHaveGoneOut?: true;
    // The Send that set mayHaveGoneOut last, by its clientMessageId (task
    // c7fadbcf): the same Send again sends nothing. Never sent to a client.
    sendTryId?: string;
    // The ask is not a reply but an edit or a delete of the agent's own
    // message (task bf6e1771): `text` is the new text, "" for a delete.
    change?: MessagingChangeDraft;
    // Gmail only. Never sent to a client, and not in the history.
    email?: GmailAnswer;
    // The app's own question after a Send: `options` are its choices then.
    question?: MessagingQuestion;
    // What the member added to each Send that brought a question, for the
    // agent. Never sent to a client, and not in the history.
    memberAdded?: string;
  };
  // A paged ask (task 74e8fc07): an ask with an alarm. Fixed at create.
  page?: AskPage;
  // The office feature that opened the ask, on an ask with no agent: a page
  // about the member's own WhatsApp or Discord link. For that member only.
  office?: AskOfficeSource;
  // An answer on its way to the agent (task 3d7c839e), written before the
  // delivery: what the store does once the agent has it. A server stop
  // before that is settled at boot from the agent's chat and queue. Set by
  // the server only, never sent to a client.
  answering?: AskAnswering;
  // The last answer the agent has, by its try (task c7fadbcf): the same try
  // again is done already. A take-back removes it. On a closed ask it is in
  // the history's entry. Set by the server only, never sent to a client.
  lastAnswer?: AskAnswerTryId;
}

// One try of an answer: the browser's id for it, and who sent it.
export interface AskAnswerTryId {
  clientMessageId: string;
  byUserId: string;
}

// The answer an ask waits on. `id` is the answer's id, on its message's
// AskRef (`answerId`); `then` the store change it makes once the agent has
// it.
export interface AskAnswering {
  id: string;
  at: number;
  then: AskAnswerStep;
  // Absent on an answer with no clientMessageId.
  sentAs?: AskAnswerTryId;
}

// What an answer the agent has does to its ask. `close`: a reply, dismiss
// or postpone (also a messaging draft's answer and a run's answer).
// `automate`: "... and automate" keeps the ask open (markAutomate).
// `simplify`: a rewrite request marks it (requestSimplify), and with
// `automate` also keeps its rule (markAutomate, no answer). `simplifyUndo`:
// the rewrite request is withdrawn (cancelSimplify).
export type AskAnswerStep =
  | { kind: "close"; how: AskCloseInput }
  | {
      kind: "automate";
      byUserId?: string;
      words: string;
      answer?: Omit<AskAutomateAnswer, "at">;
    }
  | { kind: "simplify"; byUserId?: string; words?: string; automate?: string }
  | { kind: "simplifyUndo"; byUserId?: string };

// An ask's automate request (task 1b4dfa91). `words`: the member's words
// for the rule, "" when the agent proposes it. `answer`: the member's answer,
// already sent to the agent; with it the ask is at its rule stage, where only
// the rule (an instructions-line step the agent adds) is open.
export interface AskAutomateRequest {
  at: number;
  byUserId?: string;
  words: string;
  answer?: AskAutomateAnswer;
}

export interface AskAutomateAnswer {
  outcome: "replied" | "dismissed" | "postponed";
  // The member's words as the agent got them; absent on a bare dismiss or
  // postpone.
  text?: string;
  at: number;
}

// The office itself as an ask's source (task 74e8fc07). `feature` is any
// non-empty name, so a feature a later release adds still loads.
export interface AskOfficeSource {
  feature: string;
  // The feature's display name, for the card and the page's footer.
  name: string;
}

// The alarm of a paged ask. While it rings, the pager delivery engines send
// and repeat it to each recipient on their own pager settings; an ack stops
// the repeats and keeps the ask open; the close sends "resolved".
export interface AskPage {
  state: "ringing" | "acked";
  // Who acked and when: only with state "acked".
  ackedByUserId?: string;
  ackedAt?: number;
  // The source's dedupe key: a re-raise with it edits this ask while it is
  // open. Never on a wire.
  key?: string;
  // The id the compat pager routes name it by: 16 hex at create, the old
  // page id on a migrated page. A load gives one to a paged ask that has
  // none. Each id given is also a row of the history's page index.
  pageId?: string;
  // Each keyed re-raise adds one; absent = 1. Never on a wire.
  raiseCount?: number;
  // The last raise; absent = the ask's createdAt. Never on a wire.
  lastRaisedAt?: number;
  // One send record per recipient, by user id: the members the ask was for
  // at create. The set is fixed; never on a wire.
  delivery: Record<string, PagerDelivery>;
}

// A paged ask's alarm as a route sends it: who acked by username, null when
// gone; never the send records.
export interface AskPageWire {
  state: AskPage["state"];
  pageId?: string;
  ackedBy?: string | null;
  ackedAt?: number;
}

// A file an ask shows. A copy is an Attachment in the agent's files dir. A
// reference (a video or audio file) has `path`, the absolute location it is
// served from by GET /api/asks/:askId/files/:filename; its filename is a
// fresh name with the original extension, never in the files dir.
export type AskReadFile = Attachment & { path?: string };

// One Run of an ask's command (POST /api/asks/:askId/run): the command as
// the card showed it, in the agent's terminal environment, with no input and
// no terminal. `output` is the last characters of stdout and stderr, secrets
// masked. "lost": the server restarted during the run.
export interface AskCommandRun {
  command: string;
  // The member who tapped Run.
  by: string;
  startedAt: number;
  state: "running" | "done" | "lost";
  exitCode?: number | null;
  signal?: string | null;
  timedOut?: true;
  durationMs?: number;
  output?: string;
}

// A server on the card for lost MCP sign-ins: the member's own, or the
// office's.
export interface McpSignInWire {
  name: string;
  scope: "personal" | "office";
}

// An ask as a route or push sends it: the opening session stays server-side.
// `members`: everyone it is for now, by name (always sent by the server).
export type AskMemberWire = Omit<
  AskEntry,
  "sessionId" | "page" | "messaging"
> & {
  members?: string[];
  messaging?: Omit<
    NonNullable<AskEntry["messaging"]>,
    "email" | "question" | "sendTryId" | "memberAdded"
  > & { question?: Omit<MessagingQuestion, "state" | "tryId"> };
  page?: AskPageWire;
  // A page asking to re-enable an expired sign-in link (task 1492af52): the
  // link the card's Re-enable button extends. Derived from the page key,
  // never stored.
  signInLinkRenewal?: { tokenPrefix: string };
  // An unknown-email card (task 3be8a01f part 4): its buttons, derived from
  // the page key. The address is not on any ask wire; an owner's browser
  // reads it from GET /api/unknown-email-cards/:askId.
  unknownEmailCard?: true;
  // The owners' card about members whom company sign-in paused: the card reads
  // the list from GET /api/company-sign-in/paused.
  companyPausedCard?: true;
  // The owners' card about people who wait for an owner: the card reads the list
  // from GET /api/company-sign-in/waiting.
  companyWaitingCard?: true;
  // On these two cards, for an office owner only: the lines of the list now,
  // in its order and at most COMPANY_LINES_MAX, so the card holds their place
  // while it reads the list. True: the line has a button for a member (Remove,
  // Connect, Restore). Absent while the records cannot be read. Derived, never
  // stored.
  companyLines?: boolean[];
  // The office's card for lost MCP sign-ins (task f4c08421): the servers that
  // wait for one. Derived, never stored.
  mcpSignIns?: McpSignInWire[];
  // The agent's suggested rule as the card offers it with the answer (task
  // 4898c572): where it would be saved now, and the names of the ask's
  // members who may change those instructions. Derived, never stored.
  automateRule?: AskAutomateRuleWire;
  // An app-public step, only for a reader who is an office owner: AppWire.osUser
  // of the app it names. Derived, never stored.
  appOsUser?: AppOsUserReach;
};

// AskMemberWire.automateRule (task 4898c572). The line is the ask's
// automateText.
export interface AskAutomateRuleWire {
  scope: InstructionsScope;
  targetId: string;
  savers: string[];
}

// The rule an answer saves with it (task 4898c572), as the card showed it:
// the body field `rule` of reply, dismiss and postpone.
export interface AskRuleSave {
  scope: InstructionsScope;
  targetId: string;
  line: string;
}

// How an ask closed (task ff590b5e). The record of each closed ask is kept in
// office.sqlite (server/ask-history.ts).
export const ASK_OUTCOMES = [
  // The member's reply and a dismiss.
  "replied",
  "dismissed",
  // An ask filed as a task: older records only (the route went in task
  // e7728a51).
  "filed",
  // The member put the ask off (task 1466ea8b); the agent asks again later.
  "postponed",
  // The agent's delete.
  "withdrawn",
  // A step ask closed itself: its step is done.
  "done",
  // A secret request: saved or declined. The record never holds the value.
  "saved",
  "declined",
  // A sudo request (task 43a28eed): run (sudo started the command), or
  // closed after sudo refused every attempt. Declined is "declined".
  "ran",
  "refused",
  // The agent went (a kill or a delete).
  "agent_removed",
  // A computer prompt card (task 1557fc23): the prompt settled, at the
  // computer or on the card (`answer` is session, always or deny; byUserId
  // only on the card); its card time ran out (the prompt at the computer
  // stays); or the computer's companion disconnected.
  "computer_answered",
  "computer_expired",
  "computer_offline",
] as const;
export type AskOutcome = (typeof ASK_OUTCOMES)[number];

// The close as a store caller gives it; the store stamps the time.
export interface AskCloseInput {
  outcome: AskOutcome;
  // The member who answered: a reply, dismiss, postpone, save or decline.
  byUserId?: string;
  // The member's words as the agent got them: the reply text, or the reason
  // or note typed with a dismiss or a postpone.
  answer?: string;
  // The app that withdrew the ask; absent when the agent did.
  app?: string;
  // The member also asked the agent to automate asks like this one (task
  // 33891b5b): their words for the rule, "" when the agent proposes it.
  automate?: string;
  // The instructions line the member saved for it (task 1b4dfa91): only
  // when the rule was saved.
  rule?: string;
}
export interface AskClosure extends AskCloseInput {
  at: number;
  // The task a filed ask became, in older records only: nothing files an
  // ask as a task any more (task e7728a51).
  taskId?: string;
}

// The fields an ask's edit can change (task 62aa552f).
export const ASK_EDITABLE_KEYS = [
  "prompt",
  "link",
  "options",
  "recommended",
  "recommendedTag",
  "recommendedText",
  "automateText",
  "automateScope",
  "priority",
  "commands",
  "editFiles",
  "readFiles",
] as const satisfies readonly (keyof AskEntry)[];
export type AskEditableKey = (typeof ASK_EDITABLE_KEYS)[number];

// What happened to an ask before it closed, kept with its history record
// (server/ask-history.ts). The close itself is the record's closure.
export type AskEvent =
  // The ask as it was opened: every editable field it had.
  | { kind: "created"; at: number; ask: Pick<AskEntry, AskEditableKey> }
  // Each field the edit changed, with its value before the edit: null when
  // the ask did not have it. `app` names the app that edited, `byUserId` the
  // member who changed the priority on the card (task a3c2da07); absent
  // when the agent did.
  | {
      kind: "edited";
      at: number;
      app?: string;
      byUserId?: string;
      // The office feature that re-raised its paged ask (task 74e8fc07).
      office?: string;
      // `step`: the rule step the edit added or replaced (task 33891b5b).
      before: { [K in AskEditableKey]?: AskEntry[K] | null } & {
        step?: AskStep | null;
      };
    }
  // The member asked the agent to rewrite the ask; `text` is what they
  // asked for, absent on a bare simplify request.
  // `automate`: a "Rewrite and automate" (task 33891b5b), as on a closure.
  | {
      kind: "simplify_requested";
      at: number;
      byUserId?: string;
      text?: string;
      automate?: string;
    }
  // The member withdrew the simplify request before the rewrite.
  | { kind: "simplify_withdrawn"; at: number; byUserId?: string }
  // A member acked a paged ask: its alarm stopped, the ask stays open.
  | { kind: "acked"; at: number; byUserId: string }
  // The member answered with "... and automate" (task 1b4dfa91): the answer
  // went to the agent, and the ask stays open for the rule.
  | {
      kind: "answered";
      at: number;
      byUserId?: string;
      outcome: AskAutomateAnswer["outcome"];
      answer?: string;
      automate: string;
    }
  // The member took their queued answer back (task de3b773c): a closed ask
  // is open again, or an answered rule stage is back at its question.
  | { kind: "reopened"; at: number; byUserId?: string };

// An entry of an agent's ask log (task 302e7ea4): every event of an ask, the
// close included, as it happens.
export type AskLogEvent = AskEvent | ({ kind: "closed" } & AskClosure);

// The member message text of a bare dismiss. The chat shows it translated
// from the entry's metadata; the agent reads these words.
export const ASK_DISMISSED_TEXT = "Dismissed";

// The member message text of an ask filed as a task without a typed note.
// Nothing sends it any more (task e7728a51); it stays so the chat still
// shows older entries translated.
export const ASK_FILED_TEXT = "Not now; filed as a task";

// The member message text of a simplify request. The chat shows it
// translated from the entry's metadata; the agent reads these words.
export const ASK_SIMPLIFY_TEXT =
  "Rewrite this ask in plain words: what I must decide or do, and your pick, in at most two sentences, without internal names or ids. Edit it in place; do not open a new ask.";

// The member message text of a bare postpone (task 1466ea8b). The chat shows
// it translated from the entry's metadata; the agent reads these words.
export const ASK_POSTPONED_TEXT = "Not now";

// The built-in answers a member can tag a reply with (task 1466ea8b), and
// the agent can recommend (AskEntry.recommendedTag).
export const ASK_TAGS = ["dismiss", "postpone", "rewrite"] as const;
export type AskTag = (typeof ASK_TAGS)[number];

// Whether an answer to the ask may carry "... and automate", and the ask its
// automateText (task 33891b5b): only an ask the agent could decide alone next
// time. Not an app's ask, a messaging draft, an ask with no agent, a step ask
// (only the member can do it), a secret or a sudo request, or a computer
// prompt card.
export function automateOffered(
  entry: Pick<
    AskEntry,
    "agentId" | "app" | "step" | "secret" | "sudo" | "computer"
  > & { messaging?: unknown },
): boolean {
  return (
    entry.agentId !== "" &&
    !entry.app &&
    !entry.messaging &&
    !entry.step &&
    !entry.secret &&
    !entry.sudo &&
    !entry.computer
  );
}

// The member message text that withdraws a simplify request. The chat shows
// it translated from the entry's metadata; the agent reads these words.
export const ASK_SIMPLIFY_UNDO_TEXT =
  "Never mind: leave this ask as it is. Do not rewrite it.";

// The ask a member message answers. Rides on the queued item and on the
// user_message log entry's metadata (`ask`), where the chat draws the
// link back to the agent's "Create ask" card.
export interface AskRef {
  id: string;
  prompt: string;
  dismissed?: boolean;
  // The member asked the agent to simplify the ask, which stays open.
  simplify?: boolean;
  // The member withdrew that request; the ask stays open as it is.
  simplifyUndone?: boolean;
  // The member put the ask off; it is closed (task 1466ea8b).
  postponed?: boolean;
  // The task the member filed the ask as, instead of an answer: older chat
  // entries only (task e7728a51).
  taskId?: string;
  sessionId?: string;
  // The ask's options and the one the agent recommended, when it had them,
  // so the chat can show the answered ask in full.
  options?: string[];
  recommended?: string;
  // The app that opened the ask, when an app did.
  app?: { name: string };
  // On a messaging reply draft, its app (task 125f2606), so the chat draws
  // the draft as the card does.
  messagingApp?: string;
  // "... and automate" (task 33891b5b): the member's words for the rule,
  // "" when the agent proposes it.
  automate?: string;
  // At the rule stage (task 1b4dfa91): a rewrite request asks for a change
  // of the proposed rule, this line; a dismiss says the rule is not wanted.
  ruleChange?: string;
  ruleDeclined?: boolean;
  // The agent's suggested rule, saved with this answer (task 4898c572).
  ruleSaved?: { scope: InstructionsScope; line: string };
  // The answer's id (task 3d7c839e): the ask's `answering.id` while the
  // store waits on it, so a boot finds this message in the chat or queue.
  answerId?: string;
}
