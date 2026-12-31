// Action steps (task e3d1bc63): the human-only actions a member runs from an
// ask card. Apart from shared/types/asks.ts, which re-exports them.

import type {
  BackupSettingsReq,
  CompanyAccessChangeWire,
  LogRetentionReq,
  MailTls,
  OfficeSettingsReq,
  PreferencesReq,
  PruneTarget,
} from "./contract-shapes.ts";
import type { AgentAccess } from "./agent-access.ts";
import type { GhostVariant } from "./avatar.ts";
import type { ApiTokenLimits } from "./api-token-limits.ts";
import type { MemberPack } from "./pack-fit.ts";
import type {
  AskStep,
  ProviderAccountProvider,
  ProviderAccountScope,
} from "./types.ts";
import type { BrowserAccess } from "./browser-extension-protocol.ts";
import type {
  WhatsAppRouteTrigger,
  WhatsAppRouteUpdateReq,
} from "./whatsapp.ts";
import type {
  DiscordReplyMode,
  DiscordRouteUpdateReq,
  DiscordRouteScope,
  DiscordRouteTrigger,
} from "./discord.ts";
import type { TelegramReplyMode, TelegramRouteUpdateReq } from "./telegram.ts";

// An action step (task e3d1bc63): a human-only action the member runs from
// the ask card with the Apply button. It has no link; the ask closes itself
// when the state reaches the value, by the card or by hand.
export type ActionStepRequest =
  // An agent's stop on the access slider. A step an older version stored
  // may still carry a pack, which nothing reads.
  | { kind: "agent-access"; agentId: string; access: AgentAccess }
  // One room of a member's room access, granted or removed. The agent names
  // the member by username; the server stores the id.
  | { kind: "member-room"; userId: string; roomId: string; grant: boolean }
  // A member made an office owner, or an owner made a member.
  | { kind: "member-role"; userId: string; role: "owner" | "member" }
  // A member's permission pack, or none (null).
  | { kind: "member-pack"; userId: string; pack: MemberPack | null }
  // The member's own preferences: each key set to its value.
  | { kind: "member-preferences"; set: MemberPreferencesSet }
  // One room of one of the member's own room lists, or all their rooms at
  // once: shown, tucked into the tab bar's chip, notified, or pushed to their
  // devices.
  | MemberViewRoomStep
  | MemberViewAllStep
  // Office settings: each key set to its value.
  | { kind: "office-settings"; set: OfficeSettingsSet }
  // The backup settings: each key set to its value.
  | { kind: "backup-settings"; set: BackupSettingsSet }
  // A sign-in link for a member (part 4). The card shows the link; the
  // server never stores it.
  | { kind: "sign-in-link"; userId: string }
  // A member signed out on every device.
  | { kind: "member-sessions"; userId: string }
  // One sign-in session of a member ended, by its prefix.
  | { kind: "session-revoke"; userId: string; sessionPrefix: string }
  // Every pending sign-in link of a member taken back.
  | { kind: "sign-in-links-revoke"; userId: string }
  // A member's sign-in link given another 3 days (task 8852553c), live or
  // expired. The agent names the member; the server stores the link's
  // prefix and its expiry at the create.
  | {
      kind: "sign-in-link-extend";
      userId: string;
      tokenPrefix: string;
      expiresAt: number;
    }
  // A member's sign-in email set, or removed with null (task 3be8a01f part
  // 5), as PUT or DELETE /api/users/:username/email does it. The address is
  // normalized at the create. Only an office owner applies it.
  | { kind: "member-email"; userId: string; email: string | null }
  // A member's avatar: its colour ("#rrggbb"), its ghost shape, or both
  // (task 8852553c).
  | {
      kind: "member-avatar";
      userId: string;
      avatarColor?: string;
      avatarVariant?: GhostVariant;
    }
  // A personal API token for the member the ask is for, as
  // POST /api/me/api-tokens takes it. The card shows the token.
  | {
      kind: "api-token";
      name: string;
      expiresInDays: 30 | 365 | null;
      limits?: ApiTokenLimits;
    }
  // One API token revoked. The server stores the token's owner, so the card
  // can name them.
  | { kind: "api-token-revoke"; tokenId: string; userId: string }
  // The office's outside access and its address.
  | { kind: "office-access"; externalAccess: boolean; publicOrigin: string }
  // Part 5. A member removed: they go to Removed members for 30 days.
  | { kind: "member-remove"; userId: string }
  // A removed member back; `agents` moves back what passed to the heir.
  | { kind: "member-restore"; userId: string; agents: boolean }
  // A removed member deleted for good.
  | { kind: "member-purge"; userId: string }
  // The office updated to the latest release the update checker knew at the
  // create.
  | { kind: "office-update"; tag: string }
  // Old files deleted for good, as POST /api/storage/prune applies them.
  | {
      kind: "storage-prune";
      target: PruneTarget;
      olderThanDays: number;
      keepPerAgent?: number;
    }
  // Old transcripts gzipped, as POST /api/storage/compress applies it.
  | { kind: "storage-compress"; olderThanDays: number }
  // One WhatsApp chat of the member routed to an agent (task 0b53ff37). The
  // agent names the chat by a part of its name; the member picks the chat on
  // the card, and Apply sends it as {chat} (WhatsAppRouteStepRun). The
  // settings are the whole row: an omitted one is the default (mention, no
  // prefix, own messages off).
  // keepRight, in the three route steps: the agent named no right, so a chat
  // that has a route keeps its right, and a new route is Read only. The server
  // sets it; no agent can send it. A step with neither a right nor keepRight
  // is from before Read only and means drafts.
  | {
      kind: "whatsapp-route";
      chatName: string;
      // The contact's number (normaliseWhatsAppPhone digits), when the agent
      // knows it: a chat matches by it too, and the card offers the number
      // when no chat has it.
      phone?: string;
      agentId: string;
      trigger?: WhatsAppRouteTrigger;
      sendDirect?: boolean;
      readOnly?: boolean;
      keepRight?: true;
      prefix?: string;
      ownMessages?: boolean;
    }
  // One Discord place of the member's bots routed to an agent (task
  // 386ec4d6). The agent names the place by a part of its name (a channel, a
  // category or a server), and `scope` narrows the match; the member picks
  // the place on the card, and Apply sends it (DiscordRouteStepRun). The
  // settings are the whole route: an omitted one is the default (mention, no
  // prefix, bot posts and react off), and for the right see keepRight above.
  | {
      kind: "discord-route";
      placeName: string;
      agentId: string;
      scope?: DiscordRouteScope;
      trigger?: DiscordRouteTrigger;
      replyMode?: DiscordReplyMode;
      keepRight?: true;
      prefix?: string;
      includeBots?: boolean;
      react?: boolean;
    }
  // One Telegram chat the member's bot has seen routed to an agent (task
  // efd4f9dd). The agent names the chat by a part of its title; the member
  // picks the chat on the card, and Apply sends it (TelegramRouteStepRun).
  // An omitted prefix is none, and for the right see keepRight above.
  | {
      kind: "telegram-route";
      chatName: string;
      agentId: string;
      replyMode?: TelegramReplyMode;
      keepRight?: true;
      prefix?: string;
    }
  // Some settings of one existing route of the member, in any messaging
  // app (task 2ff2729f). The agent names the route by its id (the head
  // of each delivery gives it); the server finds its app at the create. Only
  // the keys of `set` change: the rest of the route keeps its values.
  | MessagingRouteStep
  // One route of the member in any messaging app deleted (task e45ae707). The
  // agent names it by its id; the server finds its app at the create.
  | {
      kind: "messaging-route-delete";
      app: "discord" | "whatsapp" | "telegram";
      routeId: string;
    }
  // The member's WhatsApp, Telegram bot or one Discord bot disconnected, with
  // all its routes (task e45ae707). The agent may name the bot; the server
  // stores its id, as a bot can be renamed in Discord.
  | MessagingDisconnectStep
  // One credential of a Claude or Codex account removed (task e45ae707): the
  // manager's own, or the office's.
  | {
      kind: "provider-remove";
      provider: ProviderAccountProvider;
      credential: ProviderCredential;
      scope: ProviderAccountScope;
    }
  // Push turned off for one of the manager's devices (task e45ae707). The
  // agent gives a part of the device's name, or none; the member picks the
  // device on the card, and Apply sends it (PushDeviceOffStepRun).
  | { kind: "push-device-off"; device?: string }
  // Rooms put first among the manager's room tabs, in this order (task
  // e45ae707). The other rooms keep their order after them.
  | { kind: "room-order"; rooms: string[] }
  // The ages of the daily automatic log cleanup (task 2ff2729f), as
  // PUT /api/storage/retention takes them: each key set to its value.
  | { kind: "storage-retention"; set: StorageRetentionSet }
  // One line added to an agent's, a room's or a member's instructions
  // (task 33891b5b): the rule a member agreed after an "... and automate"
  // answer. The agent sends scope and line; the server stores the target at
  // create (the asking agent, its room or its manager), so the step does
  // not move with the agent. The one step an agent's edit may replace.
  | InstructionsLineStep
  // A member's own OS user turned on or off (task 4088f164), as the Run on
  // Settings › Members › OS user does it: the server runs the member's root
  // command with the box account's password the owner types on the card.
  // osUser names the user to make (or, with existing, an account to give
  // them); without it the command makes its default user.
  | MemberOsUserStep
  // Some keys of a paired browser's access setting (task 09e2ea81): which
  // agents may use it, the picked members, and whether agents open their
  // own tabs. The browser is one of the member's own; the extension applies
  // the change. Only the keys of `set` change.
  | { kind: "browser-access"; browserId: string; set: BrowserAccessSet }
  // An app opened to anyone with its address (server/app-public.ts), as
  // POST /api/apps/:name/publish does it. The agent names the app; the server
  // stores its createdAt, so an app registered again under the name is not it.
  | { kind: "app-public"; name: string; appCreatedAt: number }
  // One secret deleted (task 07fddc2a): the office's, or the manager's of the
  // agent that asked (ownerUserId, set only for a personal one), as the
  // Integrations page deletes it. The server stores the secret's createdAt,
  // so a secret made again under the name is not it.
  | {
      kind: "secret-delete";
      name: string;
      scope: "personal" | "office";
      ownerUserId?: string;
      secretCreatedAt: number;
    }
  // The office's sign-in settings (task 2f2a947a, server/step-asks-sign-in.ts).
  // Only an office owner applies them. Sign-in by email code, on or off.
  | { kind: "email-sign-in"; enabled: boolean }
  // Values of the office's mail account: each key set to its value. Never the
  // server, the account or the password.
  | { kind: "mail-settings"; set: MailSettingsSet }
  | { kind: "mail-remove" }
  // Company sign-in that is set up, on or off (CompanySignInStepRun), and its
  // second switch, "Only company accounts".
  | { kind: "company-sign-in"; enabled: boolean }
  | { kind: "company-accounts-only"; on: boolean }
  // Who may come in with a company account (CompanyAccessStepRun).
  | { kind: "company-access"; set: CompanyAccessSet }
  // A member's company account disconnected, and the mark "Signs in without a
  // company account".
  | { kind: "company-account-remove"; userId: string }
  | { kind: "company-account-mark"; userId: string; on: boolean };

export interface MailSettingsSet {
  port?: number;
  tls?: MailTls;
  from?: string;
}

// The keys change over the values of the run. A whole list (allowedGroups,
// newMembers.rooms) never goes with an add or a remove of the same list: the
// agent cannot read what the list holds. allowedGroups null: everyone the
// provider lets in; ownersGroup null: none; pack null: full access.
export interface CompanyAccessSet {
  allowedGroups?: string[] | null;
  addGroups?: string[];
  removeGroups?: string[];
  ownersGroup?: string | null;
  autoMembers?: boolean;
  newMembers?: {
    rooms?: string[];
    addRooms?: string[];
    removeRooms?: string[];
    pack?: MemberPack | null;
  };
}

// The body of POST /api/asks/:askId/action for a company-sign-in step, once the
// member saw what the change does to the members (409 "changes_access").
export interface CompanySignInStepRun {
  confirm?: CompanyAccessChangeWire;
}

// The same for a company-access step: the version of the values that the card
// showed (409 "changed" when they are others now).
export interface CompanyAccessStepRun extends CompanySignInStepRun {
  version: string;
}

export type MessagingDisconnectStep =
  | { kind: "messaging-disconnect"; app: "whatsapp" | "telegram" }
  | { kind: "messaging-disconnect"; app: "discord"; botId: string };

// What a provider-remove step removes: the sign-in, the API key or the cloud
// entry of the Model providers page.
export type ProviderCredential = "sign-in" | "api-key" | "cloud";

// The body of POST /api/asks/:askId/action for a push-device-off step: the
// device the member picked.
export interface PushDeviceOffStepRun {
  deviceId: string;
}

// What a browser-access step sets. members are user ids (the agent may name
// members by username; the server stores ids).
export type BrowserAccessSet = Partial<BrowserAccess>;

// The body of POST /api/asks/:askId/action for a browser-access step: the
// access the card showed as the value now. The extension applies the change
// only while its access still equals it (409 access_changed).
export interface BrowserAccessStepRun {
  from: BrowserAccess;
}

// The member-os-user step (task 4088f164).
export interface MemberOsUserStep {
  kind: "member-os-user";
  userId: string;
  on: boolean;
  osUser?: string;
  existing?: boolean;
}

// The body of POST /api/asks/:askId/action for a member-os-user step: the
// box account's password, where sudo asks for one. It goes only to the run
// route; nothing keeps it. `seen` instead (task 34574d6e) runs nothing: the
// member closes an ask that waits for them to see how the command ended, with
// the `at` of the attempt the card shows.
export interface MemberOsUserStepRun {
  password?: string;
  seen?: number;
}

export type InstructionsScope = "agent" | "room" | "member";

export interface InstructionsLineStep {
  kind: "instructions-line";
  scope: InstructionsScope;
  line: string;
  // The agent id, room id or member user id, by scope.
  targetId: string;
}

// The body of POST /api/asks/:askId/action for an instructions-line step:
// the scope and the line as the card shows them, so an agent's edit after
// the card drew the step is refused (409 step_changed).
export interface InstructionsLineStepRun {
  scope: InstructionsScope;
  line: string;
}

export type MessagingRouteStep =
  | {
      kind: "messaging-route";
      app: "discord";
      routeId: string;
      set: DiscordRouteUpdateReq;
    }
  | {
      kind: "messaging-route";
      app: "whatsapp";
      routeId: string;
      set: WhatsAppRouteUpdateReq;
    }
  | {
      kind: "messaging-route";
      app: "telegram";
      routeId: string;
      set: TelegramRouteUpdateReq;
    };

export type StorageRetentionSet = LogRetentionReq;

// The body of POST /api/asks/:askId/action for a whatsapp-route step: the
// chat the member picked. Other kinds take no body.
export interface WhatsAppRouteStepRun {
  chat: string;
}

// The body of POST /api/asks/:askId/action for a discord-route step: the
// place the member picked.
export interface DiscordRouteStepRun {
  botId: string;
  guildId: string;
  scope: DiscordRouteScope;
  targetId: string;
}

// The body of POST /api/asks/:askId/action for a telegram-route step: the
// chat the member picked.
export interface TelegramRouteStepRun {
  chat: string;
}

export type MemberViewList = "shown" | "tucked" | "notif" | "push";

export interface MemberViewRoomStep {
  kind: "member-view";
  list: MemberViewList;
  roomId: string;
  on: boolean;
}

// The rooms are worked out when the member applies it, not at the create.
export interface MemberViewAllStep {
  kind: "member-view";
  list: MemberViewList;
  allRooms: true;
  on: boolean;
}

// What a settings step sets: the route's body, less the office settings
// version, which the run reads, and less the recording word list, which an
// ask may not set (ASK_PREFERENCE_KEYS).
export type MemberPreferencesSet = Omit<PreferencesReq, "recordingWords">;
export type OfficeSettingsSet = Omit<OfficeSettingsReq, "version">;
export type BackupSettingsSet = BackupSettingsReq;

const ACTION_STEP_KINDS: ReadonlySet<string> = new Set<
  ActionStepRequest["kind"]
>([
  "agent-access",
  "member-room",
  "member-role",
  "member-pack",
  "member-preferences",
  "member-view",
  "office-settings",
  "backup-settings",
  "sign-in-link",
  "member-sessions",
  "session-revoke",
  "sign-in-links-revoke",
  "sign-in-link-extend",
  "member-email",
  "member-avatar",
  "api-token",
  "api-token-revoke",
  "office-access",
  "member-remove",
  "member-restore",
  "member-purge",
  "office-update",
  "storage-prune",
  "storage-compress",
  "whatsapp-route",
  "discord-route",
  "telegram-route",
  "messaging-route",
  "messaging-route-delete",
  "messaging-disconnect",
  "provider-remove",
  "push-device-off",
  "room-order",
  "storage-retention",
  "instructions-line",
  "member-os-user",
  "browser-access",
  "app-public",
  "secret-delete",
  "email-sign-in",
  "mail-settings",
  "mail-remove",
  "company-sign-in",
  "company-accounts-only",
  "company-access",
  "company-account-remove",
  "company-account-mark",
]);

// Whether a step is one the member runs from the card.
export function isActionStep(step: AskStep): step is ActionStepRequest {
  return ACTION_STEP_KINDS.has(step.kind);
}
