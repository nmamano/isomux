// Event registry. The single typed registry of every outbound WS
// event. Audience is a FIRST-CLASS attribute of the event TYPE (not of a route),
// because many sensitive events have no owning HTTP route (backend stream,
// terminal IO, presence, scheduler-fired cronjobs, auth expiry, subprocess
// lifecycle). See internal-docs/generic-runtime-refactor.md → "Event registry".
//
// `projectionKey` is EXECUTABLE (the emit
// helper derives the recipient subject from it - server/events/emit.ts), not a
// decorative comment. An event whose audience cannot be computed from its
// declared projectionKey is a bug the registry surfaces.
//
// TARGET union, NOT today's ServerMessage: this is the post-refactor event set.
// Deltas vs the live wire (all intentional, enumerated by the contract test):
//   - tasks_changed (domain) → `tasks` (wire shape)
//   - NEW `cron_run_log_entry` (no current wire member)
//   - office_settings_updated drops `envFile` (owner-only via office.getSettings)
//   - users_list / user_updated carry UserPublicWire, never UserRecord; owners
//     get full records via users_admin_list / user_admin_updated, and the
//     subject gets their own full record via user_self_updated
//   - agent_removed carries `roomId`; agent_updated-move carries old/new room ids
//   - RETIRED (fold into HTTP responses, absent here): the `*_response` family,
//     sessions_list, cronjob_runs(_complete), invite_minted, the *_blocked
//     family, editor_content/editor_open_error, rooms_reordered. `pong` is
//     transport keepalive, not an event.
//
// The emit helper delegates to the projection logic so the live wire stays
// byte-identical.

import type { LogMessage } from "../../shared/i18n/log-message.ts";
import type { Floor } from "../../shared/floors.ts";
import type { RoomPet } from "../../shared/pets.ts";
import type { RoomSkin } from "../../shared/room-skins.ts";
import type { RoomDecor } from "../../shared/room-decor.ts";
import type { WhatsAppStatus } from "../../shared/whatsapp.ts";
import type { DiscordBot } from "../../shared/discord.ts";
import type { TelegramBot } from "../../shared/telegram.ts";
import type { GmailStatus } from "../../shared/gmail.ts";
import type {
  LogEntry,
  AgentInfo,
  AgentReach,
  AgentChoiceInteraction,
  KilledAgentSummary,
  RoomWire,
  SessionContext,
  PresenceInfo,
  OfficeWire,
  TaskItem,
  AskMemberWire,
  AppListWire,
  CronjobListWire,
  CronjobRun,
  InviteWire,
  SessionWire,
  SkillInfo,
  UpdateStatusWire,
  ProviderAccountWire,
  MembersChatMessage,
  WebhookWire,
} from "../../shared/types.ts";
import type {
  ApiTokenLogEntry,
  AskAgentWire,
  UserPublicWire,
  UserAdminWire,
  UserSelfWire,
  RemovedMemberWire,
} from "../../shared/contract-shapes.ts";

// The fan-out lattice. A future event must declare its strategy deliberately
// rather than inherit a default.
export type AudienceStrategy =
  "api-token" | "all" | "owners" | "room-ACL" | "recipient-scoped";

// The payload/ctx field(s) from which the emit helper computes recipients. Its
// presence is what makes an audience AUDITABLE. `path` is a dotted access into
// the event payload (e.g. ["entry","agentId"]); the emit helper walks it and
// FAILS CLOSED when the declared input is absent - a delete/move event that
// forgot to carry its pre-mutation room id selects NOBODY rather than leaking.
export type ProjectionKey =
  | { kind: "apiTokenId" }
  // Office-wide / owners - no payload-derived subject.
  | { kind: "all" }
  | { kind: "owners" }
  // recipient-scoped: a single socket, keyed by the connectionId in the emit ctx.
  | { kind: "connectionId" }
  // recipient-scoped: every socket of the userId in the ctx.
  | { kind: "userId" }
  // room-ACL: payload at `path` is a roomId carried in the event (static or
  // delete/relocate events whose live room lookup would be wrong post-mutation).
  | { kind: "carriedRoomId"; path: readonly string[] }
  // room-ACL: payload at `path` is an agentId, resolved to its CURRENT room via
  // deps.roomIdForAgent (live events; the agent still exists in state).
  | { kind: "agentLookup"; path: readonly string[] }
  // room-ACL: payload at `path` is an AgentInfo; its `.id` resolves to its room.
  | { kind: "agentInfoLookup"; path: readonly string[] }
  // room-ACL move: if changes carries BOTH old+new room ids, audience is their
  // union (both must be present - fail closed if only one is); otherwise a
  // non-room update falls back to an agentLookup on `agentPath`.
  | {
      kind: "agentMove";
      agentPath: readonly string[];
      oldPath: readonly string[];
      newPath: readonly string[];
    };

export interface RegistryEvent {
  audience: AudienceStrategy;
  projectionKey: ProjectionKey;
}

// Each maps an event id to the payload an emit caller passes (WITHOUT the `type`
// discriminant - emit stamps that). These are the post-refactor shapes; see the
// deltas note in the file header.
export interface EventPayloads {
  api_token_log_entry: { tokenId: string; entry: ApiTokenLogEntry };
  log_entry: { entry: LogEntry; open?: true; requestId?: string };
  // An agent messaged another agent in its own room: the office view flies an
  // envelope between their desks. Both share a room, so the sender's room
  // ACL is the audience of both. Ids only, live only.
  agent_message_flight: { fromAgentId: string; toAgentId: string };
  // End of one open_log replay (task 9ebe887d). Recipient-scoped like the
  // connect fence: it ends ONE socket's replay of one agent.
  log_open_done: {
    agentId: string;
    requestId: string;
    tail?: number;
    whole?: true;
    refused?: true;
  };
  // Fence at the end of the connect-time transcript replay. Recipient-scoped
  // rather than room-ACL despite following room-ACL'd log_entry frames: it
  // terminates ONE socket's replay and carries nothing to project.
  log_replay_complete: Record<string, never>;
  // rollback marks a restore-of-prior-timeline clear (failed edit-fork
  // rollback), not a conversation boundary; clients keep the unread dot.
  clear_logs: { agentId: string; rollback?: boolean };
  slash_commands: {
    agentId: string;
    commands: { name: string; description?: string; aliasFor?: string }[];
    skills: SkillInfo[];
  };
  agent_added: { agent: AgentInfo };
  // Carries the pre-removal roomId so the audience is computable after the
  // agent is gone from state. LIVE: the wire event carries it.
  agent_removed: { agentId: string; roomId: string };
  // TARGET: a move sets oldRoomId+newRoomId on `changes` so emit selects the
  // union of both rooms (departing + arriving sessions both refresh).
  agent_updated: {
    agentId: string;
    changes: Partial<AgentInfo> & { oldRoomId?: string; newRoomId?: string };
  };
  agent_reach: { reach: AgentReach };
  interaction_added: { interaction: AgentChoiceInteraction };
  interaction_removed: { interactionId: string; agentId: string };
  killed_agent_added: { agent: KilledAgentSummary };
  killed_agent_removed: { agentId: string; lastRoomId: string };
  terminal_output: { agentId: string; data: string };
  terminal_status: {
    agentId: string;
    process: string;
    shell: boolean;
    envStale?: true;
    recorded?: true;
  };
  terminal_exit: { agentId: string; exitCode: number; reason?: LogMessage };
  room_created: { room: RoomWire };
  // pre-close access snapshot: the roomId is carried; the audience is whoever
  // had access before cleanup (snapshot capture is a wiring detail).
  room_closed: { roomId: string };
  room_renamed: { roomId: string; name: string };
  room_settings_updated: { roomId: string; prompt: string | null };
  room_pet_updated: { roomId: string; pet: RoomPet | null };
  room_skin_updated: { roomId: string; skin: RoomSkin | null };
  room_decor_updated: { roomId: string; decor: RoomDecor | null };
  room_cwd_updated: { roomId: string; cwd: string | null };

  session_context: { context: SessionContext };
  full_state: {
    agents: AgentInfo[];
    recentCwds: string[];
    office: OfficeWire;
    rooms: RoomWire[];
    killedAgents: KilledAgentSummary[];
    interactions: AgentChoiceInteraction[];
  };
  all_rooms_list: { rooms: RoomWire[] };
  // The member's own reorder: their projected rooms, no transcript replay.
  room_order_updated: { rooms: RoomWire[] };
  // recipient-scoped per connectionId: each socket gets its OWN dense-remapped
  // payload. emit() sends this once per socket in a loop (deliver() shapes per
  // recipient) - it is NOT a broadcast event, despite reaching many sockets.
  // onlineUserIds (and its derived count totalOnlineUsers) are the same
  // all-audience aggregate for every recipient; only `entries` is projected.
  presence_list: {
    entries: PresenceInfo[];
    totalOnlineUsers: number;
    onlineUserIds: string[];
  };
  editor_external_change: {
    agentId: string;
    path: string;
    mtime: number;
    rev: number;
  };
  editor_file_deleted: { agentId: string; path: string };
  session_expired: Record<string, never>;

  // Office-wide events carry reduced projections only.
  users_list: { users: UserPublicWire[] };
  user_updated: { user: UserPublicWire; prevName?: string };
  // Owners-audience: the FULL admin record (UserAdminWire). SEPARATE ids so the
  // all-audience users_list/user_updated stay UserPublicWire - no recipient-
  // dependent payload behind a single id (cleaner registry audit).
  users_admin_list: { users: UserAdminWire[] };
  user_admin_updated: { user: UserAdminWire; prevName?: string };
  // Recipient-scoped (by userId): the subject's OWN full record (UserSelfWire),
  // delivered to every socket of that user - incl. at connect hydration, since
  // the now-public users_list can no longer carry the caller's own grants/view.
  user_self_updated: { user: UserSelfWire; prevName?: string };
  provider_accounts_updated: { accounts: ProviderAccountWire[] };
  // Recipient-scoped (by userId): the member's own WhatsApp link status. It
  // can carry the QR that links their WhatsApp, so only their sockets get it.
  whatsapp_status: { status: WhatsAppStatus };
  // Recipient-scoped (by userId): the member's own Discord bots and their
  // status (task 7fd44c30).
  discord_status: { bots: DiscordBot[] };
  telegram_status: { bot: TelegramBot | null };
  gmail_status: { gmail: GmailStatus | null };
  // Recipient-scoped (by userId): the member's message log or the state of
  // their sources changed (server/messaging/changed-events.ts).
  messages_changed: Record<never, never>;
  // A room chat (task 5b055cf3): a post or an in-place edit (upsert by id), a
  // deletion, and the recipient's own read pointer moving on another device.
  room_chat_message: {
    roomId: string;
    message: MembersChatMessage;
    updateOnly?: boolean;
  };
  room_chat_deleted: { roomId: string; id: string };
  room_chat_read: {
    roomId: string;
    readPointer: string | null;
    unread: number;
  };
  // A 1:1 chat between two members: each member gets their own copy, with
  // peerId naming the other member. dm_read reaches the reader only.
  dm_message: {
    peerId: string;
    message: MembersChatMessage;
    updateOnly?: boolean;
  };
  dm_deleted: { peerId: string; id: string };
  dm_read: { peerId: string; readPointer: string | null; unread: number };
  // summary: open and in-progress tasks without descriptions (a socket that
  // asked for the summary board, task 9ebe887d).
  tasks: { tasks: TaskItem[]; summary?: true };
  // One task created/changed and visible to this recipient; one task gone from
  // this recipient's board (deleted, or re-filed out of their rooms). Both are
  // per-recipient decisions - see server/events/task-delta.ts.
  task_upserted: { task: TaskItem };
  task_deleted: { taskId: string };
  // Apps: owner- or creator-room-visible, so per-recipient like task deltas. See
  // server/events/app-delta.ts for the visibility rule and why a recipient who
  // cannot see an app is told nothing rather than sent an empty frame.
  app_upserted: { app: AppListWire };
  app_deleted: { name: string };
  ask_upserted: { entry: AskMemberWire };
  // by: who answered, to the members who reach the room (task 9461c464).
  ask_removed: { id: string; by?: string };
  // Another member's open ask, for an office owner (askShownToOwnerAsOther).
  others_ask_upserted: { entry: AskAgentWire };
  others_ask_removed: { id: string };
  // Webhooks: per-recipient, like cronjobs: the hook owner, office owners and
  // members of the hook's room. Never the secret. See
  // server/events/webhook-delta.ts.
  webhook_upserted: { webhook: WebhookWire };
  webhook_deleted: { id: string };
  // Cronjobs: per-recipient, like tasks. A socket sees the jobs it may see
  // (maker, office owners, members of the job's live room). See
  // server/cronjob-visibility.ts.
  cronjobs_state: {
    cronjobs: CronjobListWire[];
    cronjobsPrompt: string | null;
  };
  cronjob_added: { cronjob: CronjobListWire };
  cronjob_updated: { cronjob: CronjobListWire };
  cronjob_deleted: { id: string };
  // The shared cron prompt is office configuration owners write for every
  // run, like office instructions: office-wide.
  cronjobs_prompt_updated: { value: string | null };
  // Run rows and live run entries: the sockets that may see the job.
  cronjob_run_updated: { run: CronjobRun };
  // NEW. Live cron-run transcript stream; entry.agentId = synthetic
  // `cronrun-<runId>`. The sockets that may see the job (today it still rides
  // the `log_entry` wire shape, sent per recipient).
  cron_run_log_entry: { entry: LogEntry };
  // TARGET: public office metadata only; `envFile` is owner-only via
  // office.getSettings and never rides this `all` event.
  office_settings_updated: {
    name: string | null;
    prompt: string | null;
  };
  // The lobby elevator's floors after an add or a remove.
  floors_updated: { floors: Floor[] };
  update_status: UpdateStatusWire;

  session_revoked: { sessionPrefix: string };
  invite_revoked: { tokenPrefix: string };
  invites_list: { invites: InviteWire[] };
  // The removed members an owner can restore (task 321e7b8e).
  removed_members: { members: RemovedMemberWire[] };
  sessions_active_list: { sessions: SessionWire[] };
}

export type EventId = keyof EventPayloads;

// Exactly the spec's event ids + audiences. `satisfies` pins the value to
// Record<EventId, RegistryEvent> so a missing/extra id fails to COMPILE.
export const EVENT_REGISTRY = {
  api_token_log_entry: {
    audience: "api-token",
    projectionKey: { kind: "apiTokenId" },
  },
  log_entry: {
    audience: "room-ACL",
    projectionKey: { kind: "agentLookup", path: ["entry", "agentId"] },
  },
  agent_message_flight: {
    audience: "room-ACL",
    projectionKey: { kind: "agentLookup", path: ["fromAgentId"] },
  },
  log_replay_complete: {
    audience: "recipient-scoped",
    projectionKey: { kind: "connectionId" },
  },
  log_open_done: {
    audience: "recipient-scoped",
    projectionKey: { kind: "connectionId" },
  },
  clear_logs: {
    audience: "room-ACL",
    projectionKey: { kind: "agentLookup", path: ["agentId"] },
  },
  slash_commands: {
    audience: "room-ACL",
    projectionKey: { kind: "agentLookup", path: ["agentId"] },
  },
  agent_added: {
    audience: "room-ACL",
    projectionKey: { kind: "agentInfoLookup", path: ["agent"] },
  },
  agent_removed: {
    audience: "room-ACL",
    projectionKey: { kind: "carriedRoomId", path: ["roomId"] },
  },
  agent_updated: {
    audience: "room-ACL",
    projectionKey: {
      kind: "agentMove",
      agentPath: ["agentId"],
      oldPath: ["changes", "oldRoomId"],
      newPath: ["changes", "newRoomId"],
    },
  },
  agent_reach: {
    audience: "recipient-scoped",
    projectionKey: { kind: "connectionId" },
  },
  interaction_added: {
    audience: "room-ACL",
    projectionKey: {
      kind: "agentLookup",
      path: ["interaction", "agentId"],
    },
  },
  interaction_removed: {
    audience: "room-ACL",
    projectionKey: { kind: "agentLookup", path: ["agentId"] },
  },
  killed_agent_added: {
    audience: "room-ACL",
    projectionKey: { kind: "carriedRoomId", path: ["agent", "lastRoomId"] },
  },
  killed_agent_removed: {
    audience: "room-ACL",
    projectionKey: { kind: "carriedRoomId", path: ["lastRoomId"] },
  },
  terminal_output: {
    audience: "room-ACL",
    projectionKey: { kind: "agentLookup", path: ["agentId"] },
  },
  terminal_status: {
    audience: "room-ACL",
    projectionKey: { kind: "agentLookup", path: ["agentId"] },
  },
  terminal_exit: {
    audience: "room-ACL",
    projectionKey: { kind: "agentLookup", path: ["agentId"] },
  },
  room_created: {
    audience: "room-ACL",
    projectionKey: { kind: "carriedRoomId", path: ["room", "id"] },
  },
  room_closed: {
    audience: "room-ACL",
    projectionKey: { kind: "carriedRoomId", path: ["roomId"] },
  },
  room_renamed: {
    audience: "room-ACL",
    projectionKey: { kind: "carriedRoomId", path: ["roomId"] },
  },
  room_settings_updated: {
    audience: "room-ACL",
    projectionKey: { kind: "carriedRoomId", path: ["roomId"] },
  },
  room_pet_updated: {
    audience: "room-ACL",
    projectionKey: { kind: "carriedRoomId", path: ["roomId"] },
  },
  room_skin_updated: {
    audience: "room-ACL",
    projectionKey: { kind: "carriedRoomId", path: ["roomId"] },
  },
  room_decor_updated: {
    audience: "room-ACL",
    projectionKey: { kind: "carriedRoomId", path: ["roomId"] },
  },
  room_cwd_updated: {
    audience: "room-ACL",
    projectionKey: { kind: "carriedRoomId", path: ["roomId"] },
  },

  session_context: {
    audience: "recipient-scoped",
    projectionKey: { kind: "connectionId" },
  },
  full_state: {
    audience: "recipient-scoped",
    projectionKey: { kind: "userId" },
  },
  all_rooms_list: {
    audience: "owners",
    projectionKey: { kind: "owners" },
  },
  room_order_updated: {
    audience: "recipient-scoped",
    projectionKey: { kind: "userId" },
  },
  presence_list: {
    audience: "recipient-scoped",
    projectionKey: { kind: "connectionId" },
  },
  editor_external_change: {
    audience: "recipient-scoped",
    projectionKey: { kind: "connectionId" },
  },
  editor_file_deleted: {
    audience: "recipient-scoped",
    projectionKey: { kind: "connectionId" },
  },
  session_expired: {
    audience: "recipient-scoped",
    projectionKey: { kind: "connectionId" },
  },

  users_list: { audience: "all", projectionKey: { kind: "all" } },
  user_updated: { audience: "all", projectionKey: { kind: "all" } },
  users_admin_list: { audience: "owners", projectionKey: { kind: "owners" } },
  user_admin_updated: { audience: "owners", projectionKey: { kind: "owners" } },
  user_self_updated: {
    audience: "recipient-scoped",
    projectionKey: { kind: "userId" },
  },
  whatsapp_status: {
    audience: "recipient-scoped",
    projectionKey: { kind: "userId" },
  },
  discord_status: {
    audience: "recipient-scoped",
    projectionKey: { kind: "userId" },
  },
  telegram_status: {
    audience: "recipient-scoped",
    projectionKey: { kind: "userId" },
  },
  gmail_status: {
    audience: "recipient-scoped",
    projectionKey: { kind: "userId" },
  },
  messages_changed: {
    audience: "recipient-scoped",
    projectionKey: { kind: "userId" },
  },
  provider_accounts_updated: {
    audience: "recipient-scoped",
    projectionKey: { kind: "userId" },
  },
  // Room-scoped board: each socket gets its OWN task list projected to the
  // rooms its user can access (∪ office-global tasks), so this is per-recipient,
  // NOT an all-audience broadcast. Delivered by an explicit per-socket loop
  // (sendTasksTo), same model as presence_list - never a uniform `all` payload.
  // connectionId is the concrete recipient key. `tasks` is HYDRATION only now
  // (connect + room-access change); a mutation rides the two deltas below.
  // Only the sockets that reach the room (canAccess lets every member into
  // the lobby). room_chat_read reaches the reader's own sockets.
  room_chat_message: {
    audience: "room-ACL",
    projectionKey: { kind: "carriedRoomId", path: ["roomId"] },
  },
  room_chat_deleted: {
    audience: "room-ACL",
    projectionKey: { kind: "carriedRoomId", path: ["roomId"] },
  },
  room_chat_read: {
    audience: "recipient-scoped",
    projectionKey: { kind: "userId" },
  },
  // Never "all": only the two members of the pair get a 1:1 chat's events.
  dm_message: {
    audience: "recipient-scoped",
    projectionKey: { kind: "userId" },
  },
  dm_deleted: {
    audience: "recipient-scoped",
    projectionKey: { kind: "userId" },
  },
  dm_read: { audience: "recipient-scoped", projectionKey: { kind: "userId" } },
  tasks: {
    audience: "recipient-scoped",
    projectionKey: { kind: "connectionId" },
  },
  // Also per-recipient, and for the same reason as `tasks`: one mutation can be
  // an upsert for one socket, a delete for another, and nothing at all for a
  // third. Delivered by pushTaskDeltaToEachWs.
  task_upserted: {
    audience: "recipient-scoped",
    projectionKey: { kind: "connectionId" },
  },
  task_deleted: {
    audience: "recipient-scoped",
    projectionKey: { kind: "connectionId" },
  },
  // Visibility-scoped board, delivered by an explicit per-socket loop over
  // appDeltaFor. Owner projections may include management fields; creator-room
  // viewers receive launch fields only.
  app_upserted: {
    audience: "recipient-scoped",
    projectionKey: { kind: "connectionId" },
  },
  app_deleted: {
    audience: "recipient-scoped",
    projectionKey: { kind: "connectionId" },
  },
  // Sent by an explicit per-socket loop to the sockets that can see the hook
  // (server/webhook-visibility.ts).
  webhook_upserted: {
    audience: "recipient-scoped",
    projectionKey: { kind: "connectionId" },
  },
  webhook_deleted: {
    audience: "recipient-scoped",
    projectionKey: { kind: "connectionId" },
  },
  // Only the member an ask is for hears it (pushAskChange).
  ask_upserted: {
    audience: "recipient-scoped",
    projectionKey: { kind: "connectionId" },
  },
  ask_removed: {
    audience: "recipient-scoped",
    projectionKey: { kind: "connectionId" },
  },
  // Office owners hear other members' asks (askShownToOwnerAsOther).
  others_ask_upserted: {
    audience: "recipient-scoped",
    projectionKey: { kind: "connectionId" },
  },
  others_ask_removed: {
    audience: "recipient-scoped",
    projectionKey: { kind: "connectionId" },
  },
  cronjobs_state: {
    audience: "recipient-scoped",
    projectionKey: { kind: "connectionId" },
  },
  cronjob_added: {
    audience: "recipient-scoped",
    projectionKey: { kind: "connectionId" },
  },
  cronjob_updated: {
    audience: "recipient-scoped",
    projectionKey: { kind: "connectionId" },
  },
  cronjob_deleted: {
    audience: "recipient-scoped",
    projectionKey: { kind: "connectionId" },
  },
  cronjobs_prompt_updated: { audience: "all", projectionKey: { kind: "all" } },
  cronjob_run_updated: {
    audience: "recipient-scoped",
    projectionKey: { kind: "connectionId" },
  },
  cron_run_log_entry: {
    audience: "recipient-scoped",
    projectionKey: { kind: "connectionId" },
  },
  office_settings_updated: { audience: "all", projectionKey: { kind: "all" } },
  floors_updated: { audience: "all", projectionKey: { kind: "all" } },
  update_status: { audience: "all", projectionKey: { kind: "all" } },

  session_revoked: { audience: "owners", projectionKey: { kind: "owners" } },
  invite_revoked: { audience: "owners", projectionKey: { kind: "owners" } },
  removed_members: { audience: "owners", projectionKey: { kind: "owners" } },
  invites_list: {
    audience: "recipient-scoped",
    projectionKey: { kind: "userId" },
  },
  sessions_active_list: {
    audience: "recipient-scoped",
    projectionKey: { kind: "userId" },
  },
} satisfies Record<EventId, RegistryEvent>;

export function isEventId(id: string): id is EventId {
  return Object.prototype.hasOwnProperty.call(EVENT_REGISTRY, id);
}
