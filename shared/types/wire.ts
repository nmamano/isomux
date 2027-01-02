// The office socket's messages, both ways.
// Imported through shared/types.ts.

import type {
  ApiTokenLogEntry,
  AskAgentWire,
  RemovedMemberWire,
} from "../contract-shapes.ts";
import type { DiscordBot } from "../discord.ts";
import type { Floor } from "../floors.ts";
import type { LogMessage } from "../i18n/log-message.ts";
import type { RoomPet } from "../pets.ts";
import type { PresencePage } from "../presence-pages.ts";
import type { RoomDecor } from "../room-decor.ts";
import type { RoomSkin } from "../room-skins.ts";
import type { TelegramBot } from "../telegram.ts";
import type { GmailStatus } from "../gmail.ts";
import type { WhatsAppStatus } from "../whatsapp.ts";
import type {
  AgentChoiceInteraction,
  AgentInfo,
  KilledAgentSummary,
  SkillInfo,
} from "./agents.ts";
import type { AppListWire } from "./apps.ts";
import type { AskMemberWire } from "./asks.ts";
import type {
  LogEntry,
  MemberDmSummary,
  MembersChatMessage,
  MembersChatSummary,
} from "./chat.ts";
import type { CronjobListWire, CronjobRun } from "./cronjobs.ts";
import type {
  OfficeWire,
  RoomWire,
  UnavailableEngines,
  UnavailableFeatures,
} from "./office.ts";
import type { ProviderAccountWire } from "./providers.ts";
import type { TaskItem } from "./tasks.ts";
import type { UpdateStatusWire } from "./updates.ts";
import type {
  InviteWire,
  PresenceInfo,
  SessionContext,
  SessionWire,
  UserPublicWire,
  UserRecord,
} from "./users.ts";
import type { WebhookWire } from "./webhooks.ts";

// What the caller, a member with a permission pack, may write to an agent that
// their pack does not reach: replies only (after it opened an ask to them), or
// nothing.
export type AgentWriteReach = "reply" | "none";
// By agent id. An agent that is not in it takes every write.
export type AgentReach = Readonly<Record<string, AgentWriteReach>>;

export type ServerMessage =
  | { type: "api_token_log_entry"; tokenId: string; entry: ApiTokenLogEntry }
  | {
      type: "full_state";
      agents: AgentInfo[];
      recentCwds: string[];
      office: OfficeWire;
      rooms: RoomWire[];
      // ACL-filtered list of currently-killed agents for the spawn menu's
      // revive chips. Sorted killedAt desc, capped server-side. Empty array
      // for sessions with no killed agents in visible rooms.
      killedAgents: KilledAgentSummary[];
      interactions?: AgentChoiceInteraction[];
      // Engines this office's host cannot run, with the reason. Absent on
      // older servers, where every engine is available.
      unavailableEngines?: UnavailableEngines;
      unavailableFeatures?: UnavailableFeatures;
      // Absent when no agent is in it, and on older servers.
      agentReach?: AgentReach;
      // Each room chat the caller reaches (the lobby and every open room
      // they can access), by room id. Absent on older servers and for a
      // member pack without the membersChat area.
      roomChats?: Record<string, MembersChatSummary>;
      // The caller's 1:1 chats with other members. Absent on older servers
      // and for a member pack without the directMessages area.
      memberDms?: MemberDmSummary[];
      // The lobby elevator's floors, in the order they were added. Absent on
      // older servers.
      floors?: Floor[];
      // The UI build the server serves now (server/ui-build.ts). Absent when
      // unknown and on older servers.
      uiBuild?: string;
      // The socket loads chats when they open (task 9ebe887d): the server
      // honored LOGS_ON_OPEN_WS_PARAM. Absent: the connect replay follows.
      logsOnOpen?: true;
    }
  | { type: "agent_added"; agent: AgentInfo }
  // Carries the agent's pre-removal roomId; delivery is scoped to sessions
  // that can see that room (same posture as the killed_agent_* pair below),
  // so a session outside the room never learns the id existed.
  | { type: "agent_removed"; agentId: string; roomId: string }
  | { type: "agent_updated"; agentId: string; changes: Partial<AgentInfo> }
  // The whole map, when it is not the one this socket got last (an ask, or a
  // change of an agent's access, room or manager).
  | { type: "agent_reach"; reach: AgentReach }
  | { type: "interaction_added"; interaction: AgentChoiceInteraction }
  | { type: "interaction_removed"; interactionId: string; agentId: string }
  // Killed-agent chip lifecycle. ACL-filtered server-side: both variants
  // are delivered only to sessions whose visible rooms include the
  // agent's `lastRoomId` (the room it was killed in, captured in the
  // history snapshot). Carrying `lastRoomId` on the removed variant
  // closes a tiny information-leak: an unfiltered removed-event would
  // tell a session a hidden killed-agent id became alive again, even
  // though that session never saw the corresponding added event.
  | { type: "killed_agent_added"; agent: KilledAgentSummary }
  | { type: "killed_agent_removed"; agentId: string; lastRoomId: string }
  // `open` is on a live frame only, never on a replayed one (AgentEvent log_entry).
  // requestId: a frame of the open_log replay with that id (task 9ebe887d);
  // absent on live frames and on the connect replay.
  | { type: "log_entry"; entry: LogEntry; open?: true; requestId?: string }
  // One agent sent a message to another agent in the same room: the office
  // view flies an envelope between their desks. Live only, never replayed.
  | { type: "agent_message_flight"; fromAgentId: string; toAgentId: string }
  // End of one open_log replay (task 9ebe887d): the agent's replayed entries
  // are all sent. tail echoes the request's; refused: the socket may not read
  // this agent's log, and nothing was replayed.
  | {
      type: "log_open_done";
      agentId: string;
      requestId: string;
      tail?: number;
      // A load with a tail whose replay started at the first entry: it
      // holds the whole log (task 9ebe887d slice 3).
      whole?: true;
      refused?: true;
      // The end of a read of this past session (open_log with sessionId).
      sessionId?: string;
    }
  // End of the transcript replay that follows full_state on every (re)connect.
  // Without it the replay is an unterminated burst of log_entry frames, and a
  // client that wants to swap the whole transcript in at once has to guess when
  // the burst ended - a guess that shows either a blank conversation or a stale
  // one. Sent per socket, right after the last replayed frame, by both replay
  // sites (the WS open handler and the mid-session projected refresh). Carries
  // no payload: the frames themselves are the content, this is only the fence
  // at the end. A client that never receives it (old server, dropped frame)
  // must still converge on its own.
  | { type: "log_replay_complete" }
  // The member reordered their rooms and the visible set did not change: the
  // socket's projected room list in the new order, to that member's sockets
  // only. A full_state would replay every visible transcript for a move.
  | { type: "room_order_updated"; rooms: RoomWire[] }
  | {
      type: "slash_commands";
      agentId: string;
      // A frame of the open_log replay with that id (task 9ebe887d).
      requestId?: string;
      commands: {
        name: string;
        description?: string;
        aliasFor?: string;
        // No-arg commands EXECUTE on click in the "Skill" popover instead of
        // copying `/name ` into the composer (see SkillsPopover).
        autoRun?: boolean;
      }[];
      skills: SkillInfo[];
    }
  // rollback: this clear restores a prior timeline (failed edit-fork rollback),
  // not a conversation boundary - clients keep the unread dot.
  | { type: "clear_logs"; agentId: string; rollback?: boolean }
  // replay: the scrollback the terminal_open handler seeds a newly opened
  // panel with, not live output. The client parses a replayed chunk with the
  // terminal's query answers suppressed, because an answer to a query some
  // program asked minutes ago reaches the PTY as if it had been typed (see
  // ui/log-view/terminal-replay-guard.ts).
  | { type: "terminal_output"; agentId: string; data: string; replay?: true }
  | {
      type: "terminal_status";
      agentId: string;
      process: string;
      shell: boolean;
      // The secrets in the agent's scope changed after this terminal started:
      // it keeps its old environment until it restarts.
      envStale?: true;
      // The office records this terminal session; the panel shows the notice.
      recorded?: true;
    }
  | {
      type: "terminal_exit";
      agentId: string;
      exitCode: number;
      // Why the terminal did not start, when Isomux refused it.
      reason?: LogMessage;
    }
  | {
      type: "editor_external_change";
      agentId: string;
      path: string;
      mtime: number;
      rev: number;
    }
  // The watched file was confirmed deleted on disk (distinct from a content
  // change: there is nothing to reload). Same recipient scoping as
  // editor_external_change.
  | { type: "editor_file_deleted"; agentId: string; path: string }
  | {
      type: "office_settings_updated";
      prompt: string | null;
      name: string | null;
    }
  // Whole-board hydration: sent on connect and when a recipient's room ACCESS
  // changes (both re-project from scratch). A single task mutation does NOT ride
  // this - it arrives as one of the two deltas below, which is ~1KB instead of
  // the whole board.
  // A room chat (task 5b055cf3). A message event carries a post or an
  // in-place update. updateOnly replaces held messages without appending an
  // unloaded message or raising unread.
  | {
      type: "room_chat_message";
      roomId: string;
      message: MembersChatMessage;
      updateOnly?: boolean;
    }
  | { type: "room_chat_deleted"; roomId: string; id: string }
  // The lobby elevator's floors after an add or a remove.
  | { type: "floors_updated"; floors: Floor[] }
  // The recipient's own read pointer moved (from any of their devices).
  | {
      type: "room_chat_read";
      roomId: string;
      readPointer: string | null;
      unread: number;
    }
  // 1:1 chats between two members. Each member gets their own copy, with
  // peerId naming the other member; dm_read reaches only the reader.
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
  // summary: open and in-progress tasks only, each without its description
  // (a socket that asked with TASKS_SUMMARY_WS_PARAM). Absent: the whole board.
  | { type: "tasks"; tasks: TaskItem[]; summary?: true }
  // One task was created or changed, and the recipient can see it. Upsert, not
  // separate created/updated: per recipient an update can be the FIRST time the
  // task is visible (they just gained access to its room), so the client
  // replaces-or-appends by id.
  | { type: "task_upserted"; task: TaskItem }
  // Drop this task from the board. Either it was deleted, or it was re-filed
  // into a room this recipient cannot access - from their seat both are "gone".
  | { type: "task_deleted"; taskId: string }
  // Apps, per-recipient projected for the same reason task deltas are: owners
  // receive management rows and creator-room viewers receive launch-only rows.
  // A dependency change can add or remove a row without changing the app. No
  // whole-list event to match `tasks` - the Apps tab fetches GET /api/apps when
  // it opens, because reading app state costs a systemd call and almost nobody
  // opens the tab.
  | { type: "app_upserted"; app: AppListWire }
  // The app is gone from this recipient's list. Only its name travels: an app
  // this recipient could not see never produced a frame in the first place.
  | { type: "app_deleted"; name: string }
  // One page was raised, re-raised, acked or resolved, and the recipient can
  // see it (its room; for an app page also the app owner and office owners).
  // There is no whole-list event: a pager view reads GET /api/pager when it
  // opens and after a reconnect.
  // An ask addressed to the recipient was created or edited. Only the
  // target member receives it; the UI reads GET /api/asks after each
  // reconnect.
  | { type: "ask_upserted"; entry: AskMemberWire }
  // An ask addressed to the recipient closed (reply, dismiss, delete); `by`
  // is who answered, for a member who reaches the room.
  | { type: "ask_removed"; id: string; by?: string }
  // Another member's open ask, for an office owner only
  // (askShownToOwnerAsOther); the UI reads GET /api/asks/others after each
  // reconnect.
  | { type: "others_ask_upserted"; entry: AskAgentWire }
  | { type: "others_ask_removed"; id: string }
  // Webhooks: only the hook owner and office owners receive these.
  | { type: "webhook_upserted"; webhook: WebhookWire }
  | { type: "webhook_deleted"; id: string }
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
  // Owners-audience FULL records (UserAdminWire === UserRecord). SEPARATE event
  // ids so the all-audience users_list/user_updated above stay public-only - no
  // recipient-dependent payload behind one id.
  | { type: "users_admin_list"; users: UserRecord[] }
  | { type: "user_admin_updated"; user: UserRecord; prevName?: string }
  // Recipient-scoped to the subject: their OWN full record (UserSelfWire ===
  // UserRecord), incl. at connect hydration since users_list is now public-only.
  | { type: "user_self_updated"; user: UserRecord; prevName?: string }
  | { type: "provider_accounts_updated"; accounts: ProviderAccountWire[] }
  | { type: "whatsapp_status"; status: WhatsAppStatus }
  | { type: "discord_status"; bots: DiscordBot[] }
  | { type: "telegram_status"; bot: TelegramBot | null }
  | { type: "gmail_status"; gmail: GmailStatus | null }
  | { type: "messages_changed" }
  | { type: "session_context"; context: SessionContext }
  // totalOnlineUsers counts distinct userIds across ALL live presence
  // entries (including off-scene viewMode="away" sessions whose
  // entries are otherwise filtered from `entries` for the in-scene
  // ghost wire). Same value for every recipient - it answers "who is
  // online anywhere in the office", not "who is in rooms I can see".
  // onlineUserIds is the id set behind that count (same all-audience
  // aggregate, same cadence); the Users page reads it for the per-user
  // online dot, which `entries` can't answer (room-filtered, off-scene
  // sessions omitted).
  | {
      type: "presence_list";
      entries: PresenceInfo[];
      totalOnlineUsers: number;
      onlineUserIds: string[];
    }
  // Owner-only: unfiltered global rooms list. Owners with an explicit
  // allowedRooms list still see only their subset in the main UI, but
  // need every room here to manage other users' room access. Members
  // never receive this message.
  | { type: "all_rooms_list"; rooms: RoomWire[] }
  | { type: "invites_list"; invites: InviteWire[] }
  | { type: "removed_members"; members: RemovedMemberWire[] }
  | { type: "sessions_active_list"; sessions: SessionWire[] }
  | { type: "session_revoked"; sessionPrefix: string }
  | { type: "invite_revoked"; tokenPrefix: string }
  | { type: "session_expired" }
  | ({ type: "update_status" } & UpdateStatusWire)
  // The served UI build changed (a build:ui with no restart). null: unknown.
  | { type: "ui_build"; uiBuild: string | null }
  | {
      type: "cronjobs_state";
      cronjobs: CronjobListWire[];
      cronjobsPrompt: string | null;
    }
  | { type: "cronjob_added"; cronjob: CronjobListWire }
  | { type: "cronjob_updated"; cronjob: CronjobListWire }
  | { type: "cronjob_deleted"; id: string }
  | { type: "cronjobs_prompt_updated"; value: string | null }
  | { type: "cronjob_run_updated"; run: CronjobRun }
  | { type: "pong" };

// Browser → Server commands
export type ClientCommand =
  // Load one chat (task 9ebe887d): subscribe this socket to the agent's live
  // entries and replay its log (the last `tail` entries, or all), then
  // log_open_done. A new open_log for the agent replaces a pending replay.
  // prefetch: a background prefetch, behind every other load in the lane
  // (task 9ebe887d slice 3); any other open goes to the lane's front.
  // sessionId: a read of that past session of the agent instead (task
  // cf2a3311): its timeline as a resume would show it, then log_open_done
  // with the sessionId. It subscribes to nothing, ignores tail, and leaves
  // the agent's own open_log alone; a second read of the agent replaces it.
  | {
      type: "open_log";
      agentId: string;
      requestId: string;
      tail?: number;
      prefetch?: true;
      sessionId?: string;
    }
  // Cancel a pending open_log replay and drop the subscription. sessionId:
  // cancel that session read only.
  | {
      type: "close_log";
      agentId: string;
      requestId: string;
      sessionId?: string;
    }
  // Flow control of the open_log replays: the length of the replay frames
  // this socket received since its last log_ack (every frame with a
  // requestId, and each log_open_done that is not a refusal).
  | { type: "log_ack"; bytes: number }
  | { type: "terminal_open"; agentId: string }
  | { type: "terminal_status_request"; agentId: string }
  | { type: "terminal_input"; agentId: string; data: string }
  | { type: "terminal_resize"; agentId: string; cols: number; rows: number }
  | { type: "terminal_close"; agentId: string }
  | { type: "terminal_restart"; agentId: string }
  | {
      // Live-avatars feature: client tells the server where its ghost
      // should appear. Sent on initial WS open (after session_context
      // arrives), on focus change, on room change, and on view-mode
      // transitions (TaskView/Cronjobs/Settings open or close).
      // The server sanitizes currentRoomId against the sender's room access -
      // a stale or inaccessible id (e.g. from a race with an access revoke) is
      // clamped to null rather than rejected.
      type: "presence_update";
      // Global room id for the sender's ghost, or null when off-scene.
      currentRoomId: string | null;
      focusedAgentId: string | null;
      viewMode: "office" | "log" | "away";
      // The open page's wall item; the server keeps it only with "away".
      page?: PresencePage | null;
      // Client-supplied device label (localStorage isomux-device). A tab that
      // has not named its device sends none, and the server stores null.
      device?: string | null;
      // The browser's IANA time zone (task 2f7ee072). The server keeps the
      // last valid one on the user record.
      timeZone?: string;
      // This tab's id (ui/presence-tab.ts). A new connection with the id of
      // an older one of the same member replaces that one's ghost at once.
      tab?: string;
      // How long ago the last input on this page was. A visible page only:
      // without it the member is not at the office here.
      inputAgoMs?: number;
      // The same on a hidden page: its pings say nothing, so an input since
      // the last one is told here. It does not put the member at the office.
      hiddenInputAgoMs?: number;
      // The 1:1 chat that shows: the other member's id.
      chatMemberId?: string | null;
      // The agent the member is in a call with, also on a hidden page.
      callAgentId?: string | null;
    }
  | { type: "lobby_move"; spotId: string }
  | { type: "ping"; inputAgoMs?: number };
