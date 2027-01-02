// The app store's state, its actions and its initial state. The reducer is in
// store-reducer.ts, the provider and the hooks in store.tsx.

import * as reads from "./session-reads.ts";
import {
  initialUpdateWatch,
  type UpdateScreen,
  type UpdateWatch,
} from "./update-watch.ts";
import type { RoomPet } from "../shared/pets.ts";
import type { RoomSkin } from "../shared/room-skins.ts";
import type { RoomDecor } from "../shared/room-decor.ts";
import type { WhatsAppStatus } from "../shared/whatsapp.ts";
import type { DiscordBot } from "../shared/discord.ts";
import type { GmailStatus } from "../shared/gmail.ts";
import type { TelegramBot } from "../shared/telegram.ts";
import type { Floor } from "../shared/floors.ts";
import type { HumanChatKey } from "./human-chat.ts";
import type {
  AgentInfo,
  AgentState,
  AgentChoiceInteraction,
  KilledAgentSummary,
  LogEntry,
  MembersChatSummary,
  MemberDmSummary,
  SkillInfo,
  TaskItem,
  AppListWire,
  AskMemberWire,
  AskCommandRun,
  OfficeSettings,
  OfficeWire,
  RoomWire,
  CronjobListWire,
  CronjobRun,
  WebhookWire,
  PresenceInfo,
  UserRecord,
  UserPublicWire,
  SessionContext,
  InviteWire,
  SessionWire,
  UpdateStatusWire,
  ProviderAccountWire,
  MembersChatMessage,
  UnavailableEngines,
  AgentReach,
  UnavailableFeatures,
  AskAutomateAnswer,
  AskTag,
} from "../shared/types.ts";
import type { UserView } from "./user-merge.ts";
import type { AskAnswerTry } from "./ask-answer-send.ts";
import type { ErrorReason } from "./error-text.ts";
import type {
  AskAgentWire,
  CompressResultWire,
  PruneResultWire,
  PruneTarget,
  RemovedMemberWire,
} from "../shared/contract-shapes.ts";
import { runSucceeded } from "../shared/runnable-command.ts";
import type {
  DraftAttachment,
  DraftAttachmentAction,
} from "./log-view/draft-attachments.ts";

// The card's "... and automate" section (task 33891b5b). `text` absent: the
// member has not typed, and the box shows the agent's automateText.
export interface AskAutomateDraft {
  open: boolean;
  text?: string;
}

export interface MembersChatState {
  pinned?: MembersChatMessage[];
  // full_state's pin count: the panel holds the pinned bar's place until the
  // page (or a pin event) fills pinned.
  pinCount?: number;
  pinsRevision?: number;
  pinsStale?: boolean;
  messages: MembersChatMessage[];
  hasMore: boolean;
  loaded: boolean;
  readPointer: string | null;
  unread: number;
}

// One 1:1 chat (task 019e4d7c): the members chat slice without pins, plus the
// summary the sidebar lists (MemberDmSummary).
export interface MemberDmState extends MembersChatState {
  peerName: string;
  removed: boolean;
  lastAt: number | null;
}

// What an action ask's Apply made (task e3d1bc63, part 4): a sign-in link
// for a member, or a personal API token. `target` names it: the member, or
// the token's name. `agentId` is the agent that asked. `forSelf`: a link for
// the device of the member who made it, not one to send to someone else.
export type AskResult =
  | {
      kind: "sign-in-link" | "api-token";
      agentId: string;
      target: string;
      value: string;
      forSelf: boolean;
    }
  // What a storage cleanup did: the member's only receipt, as on the page.
  | {
      kind: "storage-prune";
      agentId: string;
      target: PruneTarget;
      applied: PruneResultWire;
    }
  | { kind: "storage-compress"; agentId: string; applied: CompressResultWire }
  // The runs of an ask that closed on their success (task c3b91695): the
  // output and exit codes stay on screen until Close.
  | { kind: "command-run"; agentId: string; runs: AskCommandRun[] }
  // Another member answered a shared ask first (task 9461c464), while this
  // member's answer was held or on its way: it was not sent.
  | { kind: "answered-first"; agentId: string; by: string }
  // The member put an answer in Gmail as a draft, which url opens (task
  // 1afcdfba).
  | { kind: "gmail-draft"; agentId: string; url?: string };

// An ask that closed with every command run and succeeded (task c3b91695):
// the result that keeps the output on screen.
export function commandRunResult(
  entry: AskMemberWire | undefined,
): AskResult | null {
  const commands = entry?.commands ?? [];
  if (!entry || commands.length === 0) return null;
  const runs = commands.map((command) =>
    entry.runs?.find((r) => r.command === command),
  );
  return runs.every(runSucceeded)
    ? {
        kind: "command-run",
        agentId: entry.agentId,
        runs: runs as AskCommandRun[],
      }
    : null;
}

// Where an ask's answer stands (answeredAsks).
export type AskAnswerPhase = "undo" | "sending" | "kept" | "waiting";

// Why an ask's answer did not go. With no answer from the office, the try is
// kept for the card's Try again (task c7fadbcf).
export type AskAnswerError =
  | { kind: "network"; retry: AskAnswerTry }
  | Exclude<ErrorReason, { kind: "network" }>;

// One agent-to-agent send, as the office view flies it.
export interface MessageFlight {
  id: number;
  from: string;
  to: string;
}
export const MAX_FLIGHTS = 8;

export interface AppState {
  agents: AgentInfo[];
  logs: Map<string, LogEntry[]>; // streamId → entries (streamId = agentId or cronrun-<runId>)
  logEntryIds: Map<string, Set<string>>; // streamId → set of seen entry ids (for O(1) dedupe)
  // Reconnect replay window, or null outside one. Every WS (re)connect sends
  // full_state and then replays each visible agent's cached transcript one
  // log_entry frame at a time. While this is set those frames land HERE
  // instead of in `logs`, so the view keeps showing the conversation it
  // already had; the server's `log_replay_complete` fence swaps the buffer in
  // atomically. See the full_state case for why the swap replaces rather than
  // merges.
  logsReplay: {
    logs: Map<string, LogEntry[]>;
    logEntryIds: Map<string, Set<string>>;
    seq: number; // identifies the window (bumped when one opens)
  } | null;
  // The newest live log_entry frame with `open: true`: the chat on screen
  // (LogView) opens its card's panel once. `seq` bumps on each one, so the
  // view can ignore a request that arrived before it mounted.
  autoOpen: {
    seq: number;
    agentId: string;
    entryId: string;
    target:
      { kind: "editor"; path: string } | { kind: "terminal"; command: string };
  } | null;
  // The newest agent-to-agent sends (agent_message_flight), oldest first, at
  // most MAX_FLIGHTS. Ids count up from 1, so the office view draws each send
  // once and skips the ones it found at mount.
  flights: MessageFlight[];
  focusedAgentId: string | null;
  connected: boolean;
  // Bumped on every full_state, i.e. every time the store is rehydrated from
  // scratch. This, not `connected`, is the "everything you were holding was
  // just dropped" signal: it names the full_state itself, while `connected`
  // also goes true and false around it. Views that cache server data outside
  // the replay set key their refetch on this (CronjobRunView).
  hydrationEpoch: number;
  isMobile: boolean;
  needsAttention: Set<string>; // agentIds with unread state changes
  sessionsList: reads.SessionsList; // agentId → available sessions
  // agentId → the past session its chat pane shows to read (task cf2a3311).
  sessionReads: reads.SessionReads;
  // seq increments when any agent finishes work (for sound regardless of focus);
  // roomId is the id of the room the triggering agent was in, used to filter
  // per-room notification preferences. null if the room couldn't be resolved.
  soundTrigger: { seq: number; roomId: string | null; agentId?: string };
  drafts: Map<string, string>; // agentId → unsent chat input
  // agentId → the attachments of that unsent draft (draft-attachments.ts).
  draftAttachments: Map<string, DraftAttachment[]>;
  // askId → the member's reply draft. No entry: the field still shows the
  // untouched default. "" is a kept value (the member cleared the field).
  askDrafts: Map<string, string>;
  // askId → the tag on the reply field (task 1466ea8b). No entry: the card
  // shows the agent's recommended tag, if any; null: the member removed it.
  askTags: Map<string, AskTag | null>;
  // askId → the card's "... and automate" section (task 33891b5b): whether
  // it is open, and the member's rule words. No text: the box still shows
  // the agent's automateText.
  askAutomate: Map<string, AskAutomateDraft>;
  // agentId → which side panel was open (terminal/editor) when the user last
  // viewed this agent. Persists across LogView remount on agent switch so
  // the panel reopens automatically when the member returns. `undefined` means
  // never opened a panel; missing entries default to closed.
  sidePanels: Map<string, "terminal" | "editor">;
  // agentId → the path the editor panel opens next, and the command the
  // terminal panel types next. Set by a chat or ask card (open_in_editor,
  // copy_to_terminal, which also open the panel); the panel clears it when
  // it has used it (editor_path_opened, terminal_command_handled).
  pendingEditorPaths: Map<string, string>;
  pendingTerminalCommands: Map<string, string>;
  // agentIds whose pending command came from an agent's auto-open: the
  // terminal panel types it without taking keyboard focus.
  quietTerminalCommands: Set<string>;
  // agentId → where the chat input's caret goes when LogView next focuses it.
  // Set by an ask card's "Discuss in chat" button (append_ask_to_draft) at
  // the end of the draft; LogView clears it once it has run
  // (composer_focus_handled).
  pendingComposerFocus: Map<string, number>;
  recentCwds: string[]; // persisted recent working directories
  slashCommands: Map<
    string,
    { commands: { name: string; description?: string }[]; skills: SkillInfo[] }
  >; // agentId → available commands
  stateChangedAt: Map<string, number>; // agentId → timestamp when agent state last changed
  // agentId → when the agent's current unbroken working stretch began, as this
  // client saw it. Unlike stateChangedAt it survives the thinking ↔
  // tool_executing flips inside a turn; an agent not working has no entry.
  workingSince: Map<string, number>;
  office: OfficeSettings;
  rooms: RoomWire[];
  tasks: TaskItem[];
  // The room chats, by room id (ui/room-chats-reducer.ts): the lobby's and
  // each room the member reaches. Hydrated by full_state's summaries and a
  // REST page fetch while the chat is open, kept live by room_chat_* events.
  // A hidden room's chat may be here; totals read state.rooms, not the keys.
  roomChats: Record<string, MembersChatState>;
  // The 1:1 chats, by the peer's user id. Hydrated by full_state's summaries
  // and a REST page fetch while the chat is open, kept live by dm_* events.
  memberDms: Record<string, MemberDmState>;
  // The human chat open full screen in the main pane, or null. CLIENT state;
  // mutually exclusive with focusedAgentId.
  openHumanChat: HumanChatKey | null;
  // Unsent text per human chat, by humanChatId (ui/human-chat.ts).
  humanChatDrafts: Record<string, string>;
  // The lobby elevator's floors (shared/floors.ts), from full_state and
  // floors_updated, in the order they were added.
  floors: Floor[];
  // The Lobby tab is CLIENT state: no room, never in officeState or in any
  // access list. Open when the viewer clicked it, or landed on it because they
  // have no visible room. Selecting a room closes it.
  lobbyOpen: boolean;
  // The office overview: CLIENT state; every room and Lobby switch closes it.
  overviewOpen: boolean;
  // This load is an elevator ride (StoreProvider's ride prop). CLIENT state,
  // fixed for the page's life: the saved-spot restore keeps the lobby open.
  rideArrival: boolean;
  tasksLoaded: boolean;
  // Chats that load when they open (task 9ebe887d slice 2), per agent: a
  // stream the store asked for, its request, and the entries of a load in
  // flight. The rendered entries stay in `logs`.
  logStreams: ReadonlyMap<string, LogStream>;
  // The agents whose rendered entries are the whole log (a whole
  // log_open_done), kept across sockets, so a mounted chat reopens whole
  // after a reconnect (task 9ebe887d slice 3). A recent done, a refusal or a
  // clear drops the agent.
  logsComplete: ReadonlySet<string>;
  // The socket generation of the last full_state (W1).
  logSocketGen: number;
  // The last full_state said the server loads chats when they open (W2):
  // only then does the client send open_log.
  logsOnOpen: boolean;
  // The summary task board (task 9ebe887d). +1 on each tasks frame: a fetch
  // started in an older epoch is dropped, and closed rows go.
  tasksEpoch: number;
  // Rows the store holds without their description (from a summary frame).
  summaryTaskIds: ReadonlySet<string>;
  // The done and obsolete tasks of this epoch are all in the store.
  closedTasksLoaded: boolean;
  // +1 per task delta, and the last seq per task id (a deleted id keeps its
  // entry). A fetch result loses to a delta that landed after it started.
  taskDeltaSeq: number;
  taskDeltaSeqById: ReadonlyMap<string, number>;
  // Agent-built apps. Fetched by AppsView when the tab opens (an app list costs
  // a systemd read on the server, so no session pays for a tab it never opens)
  // and kept fresh by the app_upserted / app_deleted deltas. full_state does
  // NOT carry apps and must never clear this slice - AppsView re-fetches on
  // hydrationEpoch instead.
  apps: AppListWire[];
  appsLoaded: boolean;
  // Bumped by every app delta. A list GET is a snapshot of the moment it was
  // ISSUED, so a slow one can land after a delta that supersedes it and
  // resurrect an app somebody just deleted. AppsView captures this when it
  // starts a fetch and hands it back on apps_loaded; a replacement whose
  // revision has moved is refused. Ordering GETs against each other is not
  // enough - the race is a GET against a DELTA.
  appsRevision: number;
  // The open asks addressed to this member, in every room
  // (internal-docs/asks-design.md). useAsksSync reads
  // GET /api/asks on every hydrationEpoch; ask_upserted and
  // ask_removed keep it live. App-level: the desk dots read it.
  asks: AskMemberWire[];
  // askId → where an answer the member gave on the Inbox stands: "undo" while
  // its Undo line shows, "sending" once it is sent, "kept" for an answer with
  // automate, held or sent, whose card stays in place (task 2b814eda). Every
  // count, dot and the chat's ask stack leave these asks out (openAsks); the
  // Inbox keeps an "undo" one as its Undo line and a "kept" one as its card.
  // "waiting" is an answer from any card that got no connection and goes out
  // again by itself (ui/ask-answer-send.ts): the ask counts as open, and its
  // card says that it waits.
  // Per tab: another device counts the ask until ask_removed.
  answeredAsks: Map<string, AskAnswerPhase>;
  // askId → an answer with automate this tab sent or holds (task 2b814eda),
  // until the pushed ask carries its own answer (automateRequest.answer).
  askSentAnswers: Map<string, AskAutomateAnswer>;
  // The asks this tab is answering, from the first tap to the answer's end
  // (sent, failed or undone), so a close by another member can be told.
  answeringAsks: Set<string>;
  // askId → why the last answer failed to send. The card draws it (translated
  // at render), so it outlives the card that sent it.
  askErrors: Map<string, AskAnswerError>;
  // askId → a sign-in link or API token an action ask's Apply made (task
  // e3d1bc63, part 4). The result card draws it where the ask was until the
  // member closes it: the ask closes as the link is made, often before the
  // Apply answers. Memory only: never stored, sent or logged.
  askResults: Map<string, AskResult>;
  // Bumped by every delta; a snapshot issued before one is refused and read
  // again.
  asksRevision: number;
  asksFetchSeq: number;
  // The last GET /api/asks failed and no load has landed since: the Asks
  // tab shows a notice with Try again instead of "No open asks".
  asksLoadFailed: boolean;
  // The first GET /api/asks has landed (asks_loaded or asks_load_failed);
  // never false again, also on a reconnect. Until then the Inbox badge and
  // the phone menu's dot hold placeholders (task 73b5c130).
  asksLoaded: boolean;
  // The hydrationEpoch whose asks are in; before that, `asks` may be old.
  asksLoadedEpoch: number;
  // Other members' open asks, for an office owner to read and answer on the
  // Asks tab. useOthersAsksSync reads GET /api/asks/others on every
  // hydrationEpoch; others_ask_upserted and others_ask_removed keep it live.
  // Nothing but the Asks tab reads it: no count, dot or stack. Their drafts,
  // marks and errors share askDrafts, answeredAsks and askErrors.
  othersAsks: AskAgentWire[];
  othersAsksRevision: number;
  othersAsksFetchSeq: number;
  // As asksLoadFailed, for GET /api/asks/others.
  othersAsksLoadFailed: boolean;
  // The webhooks this viewer may see: its own, those in its rooms, or every
  // hook for an office owner. Fetched by the Webhooks tab (and by a webhook run's view, which
  // links to its hook) and kept fresh by the webhook_upserted /
  // webhook_deleted deltas. Same revision rule as apps: a list GET that a
  // delta overtook is refused, so it cannot undo an edit or a delete. The
  // secret is never in this slice.
  webhooks: WebhookWire[];
  webhooksLoaded: boolean;
  webhooksRevision: number;
  // The jobs this viewer may see: its maker's, office owners', and those of
  // the viewer's rooms.
  cronjobs: CronjobListWire[];
  // Bumped by every cronjobs_state, so the Automations page refetches the run
  // lists it just dropped.
  cronjobsStateSeq: number;
  cronjobsLoaded: boolean;
  cronjobsPrompt: string | null;
  cronjobRunsByJob: Map<string, CronjobRun[]>; // jobId → run list (loaded on demand)
  cronjobRunsLoaded: boolean;
  currentRoomId: string | null; // selected room id (view selection only; null when no rooms visible)
  updateAvailable: boolean;
  // Full mode-discriminated status behind the banner (null until the first
  // update_status arrives). "commit" = source-checkout notice (release +
  // main-drift context), "release" = a new release on an updater-managed box.
  updateInfo: UpdateStatusWire | null;
  // Which update this tab follows on the update screen (ui/update-watch.ts).
  updateWatch: UpdateWatch;
  // The UI build the server serves (null: unknown), and the one whose notice
  // the member closed (ui/ui-build.ts).
  serverUiBuild: string | null;
  uiBuildDismissed: string | null;
  // Server-stored member profiles. `users` is keyed by lowercase(name). The
  // current device's user is identified by `sessionContext.username`, which
  // the server sends right after WS open from the session cookie. Pre-auth
  // setups have null until the server emits session_context.
  users: Map<string, UserView>;
  usersLoaded: boolean;
  // Owner-only access state. Both maps stay empty (and the corresponding
  // owner UI is hidden) for members and unauthenticated states.
  sessionContext: SessionContext | null;
  // Owner-only: unfiltered global rooms list, used by the Allowed Rooms
  // editor in UserSettingsView so an owner with a restricted
  // allowedRooms can still grant other users access to rooms outside
  // their own subset. Empty (and the editor falls back to `rooms`)
  // for members and pre-auth states.
  allRooms: RoomWire[];
  invitesList: InviteWire[];
  invitesLoaded: boolean;
  // Owner-only: the removed members an owner can restore (task 321e7b8e).
  removedMembers: RemovedMemberWire[];
  removedMembersLoaded: boolean;
  activeSessions: SessionWire[];
  activeSessionsLoaded: boolean;
  // When the per-message session recheck fails (server emits
  // session_expired), the UI surfaces a banner and queues a reload so the
  // user lands back at the bootstrap/login flow on the next tick.
  sessionExpired: boolean;
  // Monotonic: false until the first full_state arrives, then true forever.
  // Lets components suppress negative UI (empty-state overlays, reconnect
  // banner) during the brief pre-hydration window without overloading
  // `connected`, which is deliberately tied to full_state arrival.
  hasReceivedInitialState: boolean;
  // Live-avatars: other connections' presence in the office scene.
  // Pre-filtered by the server for the current session's allowedRooms
  // and sorted by connectionId. The client renders one Ghost per entry
  // whose currentRoomId matches state.currentRoomId (rooms render
  // independently). Self entry (matching state.sessionContext.
  // connectionId, per-WS not per-cookie) is hidden client-side
  // in ordinary rooms; the lobby shows self too. The
  // server still sends it so OTHER tabs/devices of the same user
  // remain visible as their own ghosts (each with its own
  // connectionId).
  presences: PresenceInfo[];
  // Distinct online userIds across the WHOLE office (server counts ALL
  // presence entries including off-scene sessions). Same value for
  // every recipient - answers "who is online anywhere", not "who is in
  // a room I can see". Renders as the count in the members chat header.
  totalOnlineUsers: number;
  // The id set behind totalOnlineUsers (same all-audience aggregate, same
  // broadcast cadence). Backs the per-user online dot on the Users page
  // roster - `presences` can't answer it (room-filtered per recipient,
  // off-scene sessions omitted).
  onlineUserIds: string[];
  // ACL-filtered list of currently-killed agents available to revive
  // from the spawn menu. Server-capped (12) and ACL-filtered per
  // session; the UI just renders the array as chips sorted killedAt
  // desc. Server pushes additions/removals via killed_agent_added /
  // killed_agent_removed events as kills and revivals happen.
  killedAgents: KilledAgentSummary[];
  interactions: AgentChoiceInteraction[];
  providerAccounts: ProviderAccountWire[];
  // Null until the WhatsApp card reads it or the server pushes it.
  whatsappStatus: WhatsAppStatus | null;
  // Null until the Discord card reads them or the server pushes them.
  discordBots: DiscordBot[] | null;
  // Undefined until the Telegram card reads it or the server pushes it;
  // null when the member has no bot.
  telegramBot: TelegramBot | null | undefined;
  // The same for the Gmail section: null is a member with no mailbox.
  gmailStatus: GmailStatus | null | undefined;
  // How many messages_changed events came: a new number tells the Messages
  // page to read again.
  messagesChanged: number;
  // Engines the office host cannot run (full_state). The engine and model
  // pickers show them as unavailable with the reason.
  unavailableEngines: UnavailableEngines;
  // Office features the host cannot run (full_state). The Apps view explains.
  unavailableFeatures: UnavailableFeatures;
  // The agents that take no write of this member, or only a reply
  // (full_state, agent_reach). useAgentWrite reads it.
  agentReach: AgentReach;
}

// One chat's load (task 9ebe887d slice 2). loading: a replay is in flight,
// its entries in `replay` and the live entries that came meanwhile in `live`;
// at log_open_done they replace the agent's rendered entries. recent: the last
// `tail` entries are in (a prefetch); complete: the whole log is in.
export interface LogStream {
  state: "loading" | "recent" | "complete";
  requestId: string;
  tail?: number;
  replay: LogEntry[];
  live: LogEntry[];
}

export type Action =
  | {
      type: "full_state";
      agents: AgentInfo[];
      recentCwds: string[];
      office: OfficeWire;
      rooms: RoomWire[];
      killedAgents: KilledAgentSummary[];
      interactions?: AgentChoiceInteraction[];
      unavailableEngines?: UnavailableEngines;
      unavailableFeatures?: UnavailableFeatures;
      agentReach?: AgentReach;
      roomChats?: Record<string, MembersChatSummary>;
      memberDms?: MemberDmSummary[];
      floors?: Floor[];
      uiBuild?: string;
      logsOnOpen?: true;
      // CLIENT-LOCAL: the ws.ts socket generation the frame came on (task
      // 9ebe887d): a full_state on a new socket is a reconnect, one on the
      // same socket is a re-projection.
      socketGen?: number;
    }
  | { type: "floors_updated"; floors: Floor[] }
  | { type: "agent_added"; agent: AgentInfo }
  | { type: "agent_removed"; agentId: string; roomId: string }
  | { type: "agent_updated"; agentId: string; changes: Partial<AgentInfo> }
  | { type: "agent_reach"; reach: AgentReach }
  | { type: "interaction_added"; interaction: AgentChoiceInteraction }
  | { type: "interaction_removed"; interactionId: string; agentId: string }
  | { type: "killed_agent_added"; agent: KilledAgentSummary }
  | { type: "killed_agent_removed"; agentId: string; lastRoomId: string }
  | { type: "log_entry"; entry: LogEntry; open?: true; requestId?: string }
  | { type: "agent_message_flight"; fromAgentId: string; toAgentId: string }
  | {
      type: "log_open_done";
      agentId: string;
      requestId: string;
      tail?: number;
      whole?: true;
      refused?: true;
    }
  // CLIENT-LOCAL (task 9ebe887d): this tab sent open_log / close_log for an
  // agent (ui/agent-log.ts, ui/log-prefetch.ts).
  | { type: "log_open_sent"; agentId: string; requestId: string; tail?: number }
  | { type: "log_close_sent"; agentId: string; requestId: string }
  | reads.SessionReadAction
  // CLIENT-LOCAL (not a ServerMessage): CronjobRunView dispatches this after the
  // REST cron.getRun fetch to merge the historical run transcript into the same
  // logs stream that live `log_entry` events feed during an active run. Reuses
  // the per-stream id dedupe (logEntryIds), so it is equivalent to replaying
  // each entry as a `log_entry` - just one reducer pass instead of N.
  | { type: "log_entries_batch"; entries: LogEntry[] }
  | { type: "focus"; agentId: string | null }
  | { type: "connected" }
  | { type: "disconnected" }
  // CLIENT-LOCAL: this tab starts an update launch, the launch was
  // accepted, and Hide on the update screen.
  | { type: "update_launching" }
  | { type: "update_clicked" }
  | { type: "update_hide"; screen: UpdateScreen }
  | { type: "ui_build"; uiBuild: string | null }
  // CLIENT-LOCAL: the member closed the new-build notice.
  | { type: "ui_build_dismiss" }
  // focusCaret also asks LogView to focus the composer there
  // (pendingComposerFocus), as append_ask_to_draft does.
  | { type: "set_draft"; agentId: string; text: string; focusCaret?: number }
  | DraftAttachmentAction
  // null deletes the draft.
  | { type: "set_ask_draft"; askId: string; text: string | null }
  // undefined deletes the entry (the card is untouched again).
  | { type: "set_ask_tag"; askId: string; tag: AskTag | null | undefined }
  // undefined deletes the entry (closed, untouched).
  | {
      type: "set_ask_automate";
      askId: string;
      automate: AskAutomateDraft | undefined;
    }
  // The words of an answer changed in a field that the store does not hold
  // (the rule stage's Change box).
  | { type: "ask_answer_edited"; id: string }
  | {
      type: "set_side_panel";
      agentId: string;
      panel: "terminal" | "editor" | null;
    }
  | { type: "open_in_editor"; agentId: string; path: string }
  // `quiet`: an agent's auto-open (log_entry `open`) - keyboard focus stays
  // where it is. A member's click leaves it unset and takes the focus.
  | {
      type: "copy_to_terminal";
      agentId: string;
      command: string;
      quiet?: boolean;
    }
  | { type: "editor_path_opened"; agentId: string }
  | { type: "terminal_command_handled"; agentId: string }
  | { type: "append_ask_to_draft"; agentId: string; text: string }
  | { type: "composer_focus_handled"; agentId: string }
  | {
      type: "slash_commands";
      agentId: string;
      commands: {
        name: string;
        description?: string;
        aliasFor?: string;
        autoRun?: boolean;
      }[];
      skills: SkillInfo[];
    }
  | { type: "clear_logs"; agentId: string; rollback?: boolean }
  // Ends a reconnect replay window and swaps the buffered transcripts in. Sent
  // by the server after the last replayed frame; StoreProvider also synthesizes
  // one on a timeout, for the window where a fresh UI build is talking to a
  // server old enough not to send it (UI builds go live before a restart).
  | { type: "log_replay_complete" }
  | { type: "room_order_updated"; rooms: RoomWire[] }
  | { type: "set_mobile"; isMobile: boolean }
  | {
      type: "office_settings_updated";
      prompt: string | null;
      name: string | null;
    }
  // CLIENT-LOCAL (not a ServerMessage): a room chat panel dispatches this
  // after its REST page fetch (ui/room-chats-reducer.ts).
  | ({
      type: "room_chat_page";
      roomId: string;
      messages: MembersChatMessage[];
      hasMore: boolean;
      readPointer: string | null;
      unread: number;
      prepend: boolean;
      // Client-local snapshot at fetch issue; never sent over the wire.
      heldAtRequest?: string[];
    } & (
      | { pinned: MembersChatMessage[]; pinsRevisionAtRequest: number }
      | { pinned?: never; pinsRevisionAtRequest?: number }
    ))
  | {
      type: "room_chat_pins";
      roomId: string;
      pinned: MembersChatMessage[];
      pinsRevisionAtRequest: number;
    }
  | { type: "set_lobby_open"; open: boolean }
  | { type: "set_overview_open"; open: boolean }
  // Wire events for the same slices (server/events/registry.ts).
  | {
      type: "room_chat_message";
      roomId: string;
      message: MembersChatMessage;
      updateOnly?: boolean;
    }
  | { type: "room_chat_deleted"; roomId: string; id: string }
  | {
      type: "room_chat_read";
      roomId: string;
      readPointer: string | null;
      unread: number;
    }
  // CLIENT-LOCAL: a 1:1 chat's REST page, as room_chat_page without pins.
  | {
      type: "dm_page";
      peerId: string;
      messages: MembersChatMessage[];
      hasMore: boolean;
      readPointer: string | null;
      unread: number;
      prepend: boolean;
      heldAtRequest?: string[];
    }
  // Wire events of the 1:1 chats (server/events/registry.ts).
  | {
      type: "dm_message";
      peerId: string;
      message: MembersChatMessage;
      updateOnly?: boolean;
    }
  | { type: "dm_deleted"; peerId: string; id: string }
  | {
      type: "dm_read";
      peerId: string;
      readPointer: string | null;
      unread: number;
    }
  // CLIENT-LOCAL: open a human chat full screen (closes the agent chat and
  // every page), or close it (null).
  | { type: "open_human_chat"; chat: HumanChatKey | null }
  | { type: "set_human_chat_draft"; chat: HumanChatKey; text: string }
  | { type: "tasks"; tasks: TaskItem[]; summary?: true }
  | { type: "task_upserted"; task: TaskItem }
  // A GET /api/tasks result (ui/task-lookup.ts). epoch and seqAtRequest are
  // tasksEpoch and taskDeltaSeq when the request started; closed: the result
  // is every done and obsolete task.
  | {
      type: "tasks_fetched";
      tasks: TaskItem[];
      epoch: number;
      seqAtRequest: number;
      closed?: true;
    }
  | { type: "task_deleted"; taskId: string }
  // CLIENT-LOCAL (not a ServerMessage): AppsView dispatches this after its REST
  // apps.list fetch. The fetch REPLACES the slice, which is what converges the
  // list after a missed delta or a state change systemd made on its own.
  | { type: "apps_loaded"; apps: AppListWire[]; revision: number }
  | { type: "app_upserted"; app: AppListWire }
  | { type: "app_deleted"; name: string }
  // CLIENT-LOCAL (not a ServerMessage): useAsksSync's snapshot.
  | { type: "asks_loaded"; entries: AskMemberWire[]; revision: number }
  | { type: "asks_load_failed" }
  // CLIENT-LOCAL: the Asks tab's Try again. Reads again each list that failed.
  | { type: "asks_load_retry" }
  | { type: "ask_upserted"; entry: AskMemberWire }
  // `by`: the member who answered it, from the push or from a refused answer
  // (409 ask_closed).
  | { type: "ask_removed"; id: string; by?: string }
  // CLIENT-LOCAL: useOthersAsksSync's snapshot.
  | { type: "others_asks_loaded"; entries: AskAgentWire[]; revision: number }
  | { type: "others_asks_load_failed" }
  | { type: "others_ask_upserted"; entry: AskAgentWire }
  | { type: "others_ask_removed"; id: string }
  // The ask's answer starts: clears its error. The chat stack, which sends at
  // once, dispatches only this one.
  | { type: "ask_answer_started"; id: string }
  // An Inbox answer enters its Undo time or is sent. No-op for an ask not in
  // the slice.
  | { type: "ask_answered"; id: string; phase: AskAnswerPhase }
  // An answer with automate is held or sent (answer), or undone (null).
  | { type: "ask_sent_answer"; id: string; answer: AskAutomateAnswer | null }
  | { type: "ask_undone"; id: string }
  // The agent has an answer that keeps the ask open: the field, tag and
  // automate words it came from start again.
  | { type: "ask_answer_taken"; id: string }
  // An Apply made a sign-in link or a token; the member closed its card.
  | { type: "ask_result_shown"; askId: string; result: AskResult }
  | { type: "ask_result_closed"; askId: string }
  // A send failed: the ask is open again, with the error. No-op for an ask
  // not in the slice.
  | { type: "ask_answer_failed"; id: string; error: AskAnswerError }
  // CLIENT-LOCAL (not a ServerMessage): the webhook list fetch. Refused, like
  // apps_loaded, when a delta landed while it was in flight.
  | { type: "webhooks_loaded"; webhooks: WebhookWire[]; revision: number }
  | { type: "webhook_upserted"; webhook: WebhookWire }
  | { type: "webhook_deleted"; id: string }
  | { type: "set_current_room"; roomId: string }
  | { type: "room_created"; room: RoomWire }
  | { type: "room_closed"; roomId: string }
  | { type: "room_renamed"; roomId: string; name: string }
  | { type: "room_settings_updated"; roomId: string; prompt: string | null }
  | { type: "room_pet_updated"; roomId: string; pet: RoomPet | null }
  | { type: "room_skin_updated"; roomId: string; skin: RoomSkin | null }
  | { type: "room_decor_updated"; roomId: string; decor: RoomDecor | null }
  | { type: "room_cwd_updated"; roomId: string; cwd: string | null }
  | { type: "users_list"; users: UserPublicWire[] }
  | { type: "user_updated"; user: UserPublicWire; prevName?: string }
  | { type: "users_admin_list"; users: UserRecord[] }
  | { type: "user_admin_updated"; user: UserRecord; prevName?: string }
  | { type: "user_self_updated"; user: UserRecord; prevName?: string }
  | { type: "provider_accounts_updated"; accounts: ProviderAccountWire[] }
  // CLIENT-LOCAL (not a ServerMessage): the sign-in card's login answer, the
  // one account it carries (task da3fcc0b). The push brings the rest.
  | { type: "provider_login_started"; account: ProviderAccountWire }
  // The member's own WhatsApp link (task d03a61d8), live and from a read.
  | { type: "whatsapp_status"; status: WhatsAppStatus }
  // The member's own Discord bots (task 7fd44c30), live and from a read.
  | { type: "discord_status"; bots: DiscordBot[] }
  // The member's own Telegram bot (task efd4f9dd), live and from a read.
  | { type: "telegram_status"; bot: TelegramBot | null }
  // The member's own Gmail (task 1afcdfba), live and from a read.
  | { type: "gmail_status"; gmail: GmailStatus | null }
  | { type: "messages_changed" }
  | { type: "session_context"; context: SessionContext }
  | {
      type: "presence_list";
      entries: PresenceInfo[];
      totalOnlineUsers: number;
      onlineUserIds: string[];
    }
  | { type: "all_rooms_list"; rooms: RoomWire[] }
  | { type: "invites_list"; invites: InviteWire[] }
  | { type: "removed_members"; members: RemovedMemberWire[] }
  | { type: "sessions_active_list"; sessions: SessionWire[] }
  | { type: "invite_revoked"; tokenPrefix: string }
  | { type: "session_revoked"; sessionPrefix: string }
  | { type: "session_expired" }
  | ({ type: "update_status" } & UpdateStatusWire)
  | {
      type: "cronjobs_state";
      cronjobs: CronjobListWire[];
      cronjobsPrompt: string | null;
    }
  | { type: "cronjob_added"; cronjob: CronjobListWire }
  | { type: "cronjob_updated"; cronjob: CronjobListWire }
  | { type: "cronjob_deleted"; id: string }
  | { type: "cronjobs_prompt_updated"; value: string | null }
  // cronjob_runs + cronjob_runs_loaded are CLIENT-LOCAL actions (NOT
  // ServerMessage members): CronjobsView dispatches them after the REST
  // cron.listRuns / cron.listAllRuns fetches to seed cronjobRunsByJob. Live
  // cronjob_run_updated events (still on the wire) merge into the same map.
  // `seq` is the cronjobsStateSeq the fetch started under: an answer to a
  // fetch made before a re-projection or a delete is stale and dropped.
  | {
      type: "cronjob_runs";
      cronjobId: string;
      runs: CronjobRun[];
      seq: number;
    }
  | {
      type: "cronjob_runs_loaded";
      jobs: { cronjobId: string; runs: CronjobRun[] }[];
      seq: number;
    }
  | { type: "cronjob_run_updated"; run: CronjobRun };

/** Mid-turn: the states the office draws as typing at the desk. */
export function isWorkingState(state: AgentState): boolean {
  return state === "thinking" || state === "tool_executing";
}

export const initialState: AppState = {
  agents: [],
  logs: new Map(),
  logEntryIds: new Map(),
  logsReplay: null,
  autoOpen: null,
  flights: [],
  focusedAgentId: null,
  connected: false,
  hydrationEpoch: 0,
  isMobile: typeof window !== "undefined" ? window.innerWidth < 768 : false,
  needsAttention: new Set(),
  sessionsList: new Map(),
  sessionReads: new Map(),
  soundTrigger: { seq: 0, roomId: null },
  drafts: new Map(),
  draftAttachments: new Map(),
  askDrafts: new Map(),
  askTags: new Map(),
  askAutomate: new Map(),
  sidePanels: new Map(),
  pendingEditorPaths: new Map(),
  pendingTerminalCommands: new Map(),
  quietTerminalCommands: new Set(),
  pendingComposerFocus: new Map(),
  recentCwds: [],
  slashCommands: new Map(),
  stateChangedAt: new Map(),
  workingSince: new Map(),
  office: {
    prompt: null,
    envFile: null,
    name: null,
  },
  rooms: [],
  tasks: [],
  tasksLoaded: false,
  logStreams: new Map(),
  logsComplete: new Set(),
  logSocketGen: 0,
  logsOnOpen: false,
  tasksEpoch: 0,
  summaryTaskIds: new Set(),
  // Only a summary frame says the store lacks the closed tasks; a state with
  // its tasks set whole (a fixed-state fixture) has them all.
  closedTasksLoaded: true,
  taskDeltaSeq: 0,
  taskDeltaSeqById: new Map(),
  roomChats: {},
  memberDms: {},
  openHumanChat: null,
  humanChatDrafts: {},
  floors: [],
  lobbyOpen: false,
  overviewOpen: false,
  rideArrival: false,
  apps: [],
  appsLoaded: false,
  appsRevision: 0,
  asks: [],
  answeredAsks: new Map(),
  askSentAnswers: new Map(),
  answeringAsks: new Set(),
  askErrors: new Map(),
  askResults: new Map(),
  asksRevision: 0,
  asksFetchSeq: 0,
  asksLoadFailed: false,
  asksLoaded: false,
  asksLoadedEpoch: 0,
  othersAsks: [],
  othersAsksRevision: 0,
  othersAsksFetchSeq: 0,
  othersAsksLoadFailed: false,
  webhooks: [],
  webhooksLoaded: false,
  webhooksRevision: 0,
  cronjobs: [],
  cronjobsLoaded: false,
  cronjobsPrompt: null,
  cronjobsStateSeq: 0,
  cronjobRunsByJob: new Map(),
  cronjobRunsLoaded: false,
  currentRoomId: null,
  updateAvailable: false,
  updateInfo: null,
  updateWatch: initialUpdateWatch,
  serverUiBuild: null,
  uiBuildDismissed: null,
  users: new Map(),
  usersLoaded: false,
  sessionContext: null,
  allRooms: [],
  invitesList: [],
  invitesLoaded: false,
  removedMembers: [],
  removedMembersLoaded: false,
  activeSessions: [],
  activeSessionsLoaded: false,
  sessionExpired: false,
  hasReceivedInitialState: false,
  presences: [],
  totalOnlineUsers: 0,
  onlineUserIds: [],
  killedAgents: [],
  interactions: [],
  providerAccounts: [],
  whatsappStatus: null,
  discordBots: null,
  telegramBot: undefined,
  gmailStatus: undefined,
  messagesChanged: 0,
  unavailableEngines: {},
  unavailableFeatures: {},
  agentReach: {},
};
