// The office's managers and stores, and the test seams startServer sets: the
// module state that createManagers assigns on each server start. Moved out of
// server/isomux-office.ts, which reads these bindings and calls createManagers.
// An ES live binding can be assigned only by its own module, so the state and
// its one writer live here together.
import { companyAllows } from "./company-sign-in/accounts.ts";
import { runAtServerStop } from "./server-stop.ts";
import { companionBuild, companionBuilder } from "./companion-build";
import { reconcileUnknownEmailCards } from "./mail/unknown-email.ts";
import { BACKUPS_OFFICE } from "./backup-space-page.ts";
import { CLAUDE_SIGN_IN_OFFICE } from "./claude-sign-in-end.ts";
import {
  createOfficeClaudeSignInEnds,
  type OfficeClaudeSignInEnds,
} from "./office-claude-sign-in-ends.ts";
import { DISK_SPACE_OFFICE } from "./disk-space-warning.ts";
import { MCP_SIGN_IN_OFFICE } from "./mcp-sign-in-lost.ts";
import {
  OPENCODE_KEY_OFFICE,
  OPENCODE_MODEL_OFFICE,
} from "./opencode-outages.ts";
import {
  createOfficeOpenCodeOutages,
  type OfficeOpenCodeOutages,
} from "./office-opencode-outages.ts";
import {
  createOfficeMcpSignInLost,
  type OfficeMcpSignInLost,
} from "./office-mcp-sign-in-lost.ts";
import {
  createOfficeDiskSpaceWarnings,
  readFolderDisk,
  type OfficeDiskSpaceWarnings,
} from "./office-disk-space.ts";
import { unknownEmailCardKeyOf } from "./unknown-email-key.ts";
import { join } from "path";
import {
  LOBBY_ROOM_ID,
  runsInFolder,
  type AskEntry,
  type Cronjob,
  type BackendModelWire,
  type ServerMessage,
  type UserRecord,
} from "../shared/types.ts";
import { STATE_ROOT } from "./config.ts";
import { isFolderFailure, stateFolderRefusal } from "./agent-folder-rules.ts";
import { folderForRules } from "./agent-folder.ts";
import { resolveCwd } from "./cwd-utils.ts";
import {
  createProductionAgentManager,
  type AgentManager,
} from "./agent-manager.ts";
import {
  createProductionCronjobManager,
  registerProductionCronjobManagerForModuleReads,
} from "./cronjob-manager.ts";
import type { CronjobManagerDeps } from "./cronjob-manager-deps.ts";
import type { CronjobManager } from "./cronjob-manager.ts";
import {
  failurePageKey,
  type FailureRouteDeps,
  routeFailureNotice,
} from "./cronjob-failure-notice.ts";
import {
  createScheduledMessageManager,
  type ScheduledMessageManager,
} from "./scheduled-messages.ts";
import {
  createAskStore,
  ringsNobody,
  type AskChange,
  type AskStore,
} from "./asks.ts";
import { createAskRings, type AskRingsService } from "./ask-rings.ts";
import { createAskFilePersistence } from "./ask-persistence.ts";
import { askVisibleTo, type AskAudienceDeps } from "./ask-audience.ts";
import { createPageItemSource, pageText, sourceFooter } from "./page-items.ts";
import {
  createOfficeLoginSync,
  setOfficeLoginSync,
} from "./office-login-sync.ts";
import { officeAskHistory } from "./ask-history.ts";
import {
  createPagerSettingsFilePersistence,
  createPagerSettingsStore,
  type PagerSettingsStore,
} from "./pager-settings.ts";
import {
  createPagerDelivery,
  type PagerDeliveryService,
} from "./pager-delivery.ts";
import {
  createWebPushFilePersistence,
  createWebPushStore,
  type WebPushStore,
} from "./web-push-store.ts";
import {
  createWebPushDelivery,
  type WebPushDeliveryService,
} from "./web-push-delivery.ts";
import {
  createPhoneNotifications,
  type PhoneNotificationsService,
} from "./phone-notifications.ts";
import type { PhoneRecord } from "./web-push-store.ts";
import {
  createGithubLinkStore,
  createGithubSync,
  type GithubLinkStore,
  type GithubSync,
} from "./github-sync.ts";
import { officeAuditStore } from "./audit-store.ts";
import { createMessageLog, type MessageLog } from "./messaging/message-log.ts";
import {
  createMessagesChanged,
  type MessagesChanged,
} from "./messaging/changed-events.ts";
import { createMessagingDelivery } from "./messaging/delivery.ts";
import { trackUiBuild, type UiBuildTracker } from "./ui-build.ts";
import { createTurnEndWatch } from "./turn-end-watch.ts";
import { atOffice, inCall, inChat, lastChatUse, lastUse } from "./presence.ts";
import { ProviderAccountManager } from "./provider-account-manager.ts";
import { appHostingUnsupportedReason } from "./app-hosting.ts";
import {
  createIsolationHost,
  officeIsolation,
  setIsolationHost,
} from "./app-isolation-host.ts";
import {
  defaultAppSupervisor,
  defaultOfficeAppUid,
} from "./app-supervisor-default.ts";
import {
  createAppSupervisorRouter,
  type AppSupervisorRouter,
} from "./app-supervisor-router.ts";
import { appRunRefusal } from "./app-may-run.ts";
import { appRegistry, setMemberAppData } from "./app-registry.ts";
import { hostFor, memberAppRunner, memberNeverOnHere } from "./member-hosts.ts";
import { retireMovedApp } from "./office-move-members-in.ts";
import { memberRuntimeBinDir } from "./member-runtime.ts";
import {
  anyMemberOsUser,
  hasMemberOsUser,
  memberOsUserState,
} from "./member-os-users.ts";
import { openCodeUnsupportedReason } from "./backends/opencode/runtime.ts";
import { codexSandboxProbe } from "./backends/codex/sandbox-probe.ts";
import { setProcessIsolationSwitch } from "./process-isolation-state.ts";
import { probeReadFile } from "./affordance-checks.ts";
import {
  getFilePath,
  loadProcessIsolation,
  loadScheduledMessagesRaw,
  saveFile,
  saveScheduledMessages,
} from "./persistence.ts";
import { mimeTypeForFilename } from "./mime-types.ts";
import {
  createMembersChatStore,
  type MembersChatStore,
} from "./members-chat.ts";
import { createRoomChats, type RoomChats } from "./room-chats.ts";
import { createMemberDms, type MemberDmsStore } from "./member-dms.ts";
import { createFloorsStore, type FloorsStore } from "./floors-store.ts";
import { BrowserExtensionStore } from "./browser-extension-store";
import { BrowserExtensionService } from "./browser-extension-service";
import { ComputerStore } from "./computer-store";
import { ComputerService } from "./computer-service";
import {
  createComputerPrompts,
  type ComputerPrompts,
} from "./computer-prompts";
import { ExtensionBrowserSessions } from "./browser-extension-session";
import { translatorForUserId } from "./i18n.ts";
import { getUserById, listUsers } from "./users.ts";
import { buildPublicOrigin, isSessionGone, isSessionHashLive } from "./auth.ts";
import { measureStorageCached, type StorageRoots } from "./storage-usage.ts";
import { productionStorageRoots } from "./storage-roots.ts";
import {
  scheduleLimitBreach,
  scheduleFolderAnswerFor,
  scheduleLimitAnswerWith,
  scheduleRunRefusal,
  type ScheduleLimitAnswer,
  type ScheduleMaker,
  type ScheduleMakerLimits,
} from "./cron-agent-limits.ts";
import type { MemberLimitCheck } from "./cron-agent-fire.ts";
import type { PolicyFailure } from "./policy/core.ts";
import { isPolicyFailure } from "./policy/schedules.ts";
import type { SecretStore } from "./secret-store.ts";
import { renderSVG } from "uqr";
import {
  createWhatsAppSupervisor,
  type WhatsAppSupervisor,
} from "./whatsapp/supervisor.ts";
import { createBridgeInstaller } from "./whatsapp/installer.ts";
import {
  WHATSAPP_RUNTIME_DIR,
  listMemberDirs,
  readLink,
  whatsappRoot,
} from "./whatsapp/store.ts";
import {
  createWhatsAppRoutes,
  type WhatsAppRoutes,
} from "./whatsapp/routes.ts";
import { createWhatsAppInbound } from "./whatsapp/inbound.ts";
import { downloadWhatsAppMedia } from "./whatsapp/media.ts";
import { openChatLog } from "./whatsapp/chat-log.ts";
import {
  createWhatsAppReplies,
  type WhatsAppReplies,
} from "./whatsapp/replies.ts";
import { openIdRing } from "./whatsapp/routes-store.ts";
import { WHATSAPP_APP } from "../shared/whatsapp.ts";
import { agentAccessOf } from "../shared/agent-access.ts";
import { randomBytes } from "crypto";
import {
  WHATSAPP_BRIDGE_ENTRY,
  WHATSAPP_PACKAGE_DIR,
  readProcRss,
  runBridgeInstall,
  spawnBridge,
} from "./whatsapp/process.ts";
import {
  DISCORD_GATEWAY_URL,
  createDiscordSupervisor,
  type DiscordSupervisor,
} from "./discord/supervisor.ts";
import { createDiscordRoutes, type DiscordRoutes } from "./discord/routes.ts";
import {
  createTelegramSupervisor,
  type TelegramSupervisor,
} from "./telegram/supervisor.ts";
import {
  createTelegramRoutes,
  type TelegramRoutes,
} from "./telegram/routes.ts";
import {
  listBotMembers,
  openSeenRing,
  SENT_FILE,
  telegramMemberDir,
} from "./telegram/store.ts";
import {
  createTelegramReplies,
  type TelegramReplies,
} from "./telegram/replies.ts";
import { TELEGRAM_APP } from "../shared/telegram.ts";
import {
  createGmailSupervisor,
  GMAIL_PLACE,
  type GmailSupervisor,
} from "./gmail/supervisor.ts";
import { createGmailRoutes, type GmailRoutes } from "./gmail/routes.ts";
import { createGoogleApi } from "./gmail/google.ts";
import { createGmailPassOn } from "./gmail/pass-on.ts";
import { createGmailReplies } from "./gmail/replies.ts";
import { timeZoneForUserId } from "./env-loader.ts";
import { openGmailSentRing } from "./gmail/store.ts";
import { GMAIL_APP, gmailAllows } from "../shared/gmail.ts";
import { assertMemberOpen } from "./member-removal.ts";
import { createDiscordInbound } from "./discord/inbound.ts";
import { DISCORD_API_BASE, createDiscordRest } from "./discord/rest.ts";
import {
  discordMemberDir,
  openDiscordSentRing,
  readBots,
  listDiscordMembers,
  readCursors,
  writeCursors,
} from "./discord/store.ts";
import { DISCORD_GATEWAY_ENTRY, spawnGateway } from "./discord/process.ts";
import { DISCORD_APP } from "../shared/discord.ts";
import { createDiscordReplies } from "./discord/replies.ts";
import {
  createMessagingReplies,
  type MessagingRoutesApi,
} from "./messaging/replies.ts";
import { createPostedStore } from "./messaging/posted.ts";
import { createSentIds } from "./messaging/sent-ids.ts";
import type { EmitContext } from "./events/emit.ts";
import type { EventId, EventPayloads } from "./events/registry.ts";
import type { StartServerOpts } from "./isomux-office.ts";
import { msg } from "../shared/i18n/log-message.ts";
import { roomsForMember } from "./room-order.ts";

// What createManagers calls back into server/isomux-office.ts for.
// Functions and consts only: createManagers destructures these once, so a let
// here would be read once, not live.
export interface ManagersDeps {
  liveEmit: <K extends EventId>(
    id: K,
    payload: EventPayloads[K],
    ctx?: EmitContext,
  ) => void;
  stepsChanged: () => void;
  // The boot put every agent back: before that, no messaging route is marked
  // dead.
  agentsRestored: () => boolean;
  mayUseExtension: (member: string, agentId: string) => boolean;
  mayReachExtension: (member: string, agentId: string) => boolean;
  // Delivers a page the member shared from the browser extension.
  shareWithAgent: (
    member: string,
    agentId: string,
    text: string,
  ) => Promise<{ ok: true } | { ok: false; code: string }>;
  deliverCronjobToAgent: NonNullable<CronjobManagerDeps["deliverToAgent"]>;
  scheduleMakerLimits: (agentId: string) => ScheduleMakerLimits;
  pushAskChange: (change: AskChange) => void;
  // Everyone a plain ask is for now (askMemberIds), for its close record.
  askAudienceIds: (entry: AskEntry) => string[];
  // Who sees an ask, for the paged asks' sends (server/page-items.ts).
  askAudience: AskAudienceDeps;
  secretStore: SecretStore;
  broadcast: (msg: ServerMessage) => void;
  canAccess: (user: UserRecord, roomId: string) => boolean;
  // The member reaches the agent's room as its direct message to the agent
  // would (row 2's room check): a messaging route acts with that reach.
  memberReachesAgentRoom: (userId: string, agentId: string) => boolean;
  // The agent may write to the other one first (routes/may-write-first.ts).
  mayWriteFirst: (
    fromAgentId: string,
    toAgentId: string,
  ) => boolean | PolicyFailure;
  isLobbyRoom: (roomId: string) => boolean;
  UI_DIST: string;
}

// AgentManager / CronjobManager instances. Module-level `let` (not top-level
// `const`) so startServer() can inject test doubles or a FakeBackend resolver;
// production passes none and gets the real factories. The many handler closures
// in server/isomux-office.ts read these after startServer() has assigned them
// (never before).
export let agentManager: AgentManager;
export let cronjobManager: CronjobManager;
runAtServerStop(async () => cronjobManager?.serverStops());

export let scheduledMessageManager: ScheduledMessageManager;
export let askStore: AskStore | undefined;
// The lobby's room chat, once the members chat: month-file JSONL under
// <STATE_ROOT>/members-chat (server/members-chat.ts).
export let membersChat: MembersChatStore;
// One chat per room (server/room-chats.ts); the lobby's is membersChat.
export let roomChats: RoomChats;

// The lobby: its fixed id, or a room of type lobby. One predicate for room
// access (canAccess), the room chat reach and the room chat store, so a room
// of type lobby never gets a second chat.
export function isLobbyRoomId(roomId: string): boolean {
  return (
    roomId === LOBBY_ROOM_ID || agentManager?.roomById(roomId)?.type === "lobby"
  );
}
// 1:1 chats between two members: one members chat store per pair under
// <STATE_ROOT>/member-dms (server/member-dms.ts).
export let memberDms: MemberDmsStore;
// The lobby elevator's floors: <STATE_ROOT>/floors.json (server/floors-store.ts).
export let floors: FloorsStore;
export let pagerSettings: PagerSettingsStore;
export let pagerDelivery: PagerDeliveryService;
export let webPushStore: WebPushStore;
export let webPushDelivery: WebPushDeliveryService;
export let phoneNotifications: PhoneNotificationsService;
export let askRings: AskRingsService;
// Whether this iPhone may ask what is new.
export function phoneStanding({
  userId,
  sessionIdHash,
}: PhoneRecord): "live" | "held" | "over" {
  if (isSessionGone(sessionIdHash) || !getUserById(userId)) return "over";
  return isSessionHashLive(sessionIdHash) && companyAllows(userId, "push")
    ? "live"
    : "held";
}
// One WhatsApp bridge per linked member (server/whatsapp/, task d03a61d8),
// the members' contact rows, and the path from a routed chat to its agent.
export let whatsappSupervisor: WhatsAppSupervisor;
export let whatsappRoutes: WhatsAppRoutes;
export let whatsappReplies: WhatsAppReplies;
// One Discord gateway child per connected bot (server/discord/, task
// 7fd44c30), the members' routes, and the path from a routed channel to its
// agent.
export let discordSupervisor: DiscordSupervisor;
// What the WhatsApp, Discord and Telegram supervisors page their member with:
// a paged ask from the office itself (task 74e8fc07). Also a failing schedule's
// member (task 420faed7), with an ask that rings nobody (task 323bc273).
// Also a webhook's owner when its sender needs the secret (task 5a0898d5).
// Also each owner when a backup is refused for free space (task ba85a430).
// Also a token's member when an agent refused its message (task f02fee1f).
export let officePagers: Record<
  | "whatsapp"
  | "discord"
  | "telegram"
  | "gmail"
  | "schedules"
  | "webhooks"
  | "backups"
  | "apiTokens",
  {
    raise(userId: string, key: string, title: string, body: string): boolean;
    close(userId: string, key: string): void;
  }
>;
export let discordRoutes: DiscordRoutes;
// One poll loop per member's Telegram bot (server/telegram/), the members'
// chat rows, and the path from a routed chat to its agent.
export let telegramSupervisor: TelegramSupervisor;
export let telegramRoutes: TelegramRoutes;
export let telegramReplies: TelegramReplies;
// One mailbox per member, read every few minutes (server/gmail/), and the
// routes from its emails to the member's agents.
export let gmailSupervisor: GmailSupervisor;
export let gmailRoutes: GmailRoutes;
// An agent's reply on any messaging route, dispatched by app (slice 2).
export let messagingReplies: MessagingRoutesApi;
// What happened to each message of the members' contacts (task eea114cc), in
// office.sqlite.
export let messageLog: MessageLog;
// Tells a member's open Messages page to read again.
export let messagesChanged: MessagesChanged;
// GitHub issues into the board (task 7fc83592), in office.sqlite.
export let githubLinks: GithubLinkStore;
export let githubSync: GithubSync;
export let uiBuildTracker: UiBuildTracker | undefined;
// Turn ends that sound the browser's turn-end sound also feed the turn-end
// push (task 1eda8af8). Made per server start, so its last-state memory
// starts empty each time.
export let turnEndWatch: ReturnType<typeof createTurnEndWatch> | undefined;
export let providerAccountManager: ProviderAccountManager;
// The Inbox cards for the end of a Claude sign-in (task e37cfbbf);
// startServer starts its checks.
export let claudeSignInEnds: OfficeClaudeSignInEnds;
export let diskSpaceWarnings: OfficeDiskSpaceWarnings;
// The Inbox card for lost sign-ins to MCP servers (task f4c08421).
export let mcpSignInLost: OfficeMcpSignInLost | undefined;
// The Inbox cards for an OpenCode model or key that stops many agents and
// schedules (task 454d4d15).
export let openCodeOutages: OfficeOpenCodeOutages | undefined;
// The managers are made before it.
const outageReports: Pick<OfficeOpenCodeOutages, "failed" | "works"> = {
  failed: (failure) => openCodeOutages?.failed(failure) ?? false,
  works: (turn) => openCodeOutages?.works(turn),
};
// The app supervisor is injectable for one specific reason: systemd is
// MACHINE-GLOBAL. Every other collaborator a test injects is about determinism
// or cost; this one is about a test run being unable to write a unit file, stop
// a service, or reach the office's own apps on the box it happens to run on.
// `bun test` boots the real server through the harness, and the harness passes
// a fake here - that default is what makes "the test suite never touches
// systemd" a property of the wiring rather than a promise.
export let appSupervisor: AppSupervisorRouter;
export let discoverWelcomeOpenCodeModels:
  ((userId: string) => Promise<BackendModelWire[]>) | undefined;
// How long a Codex spawn with no model waits for the login's model list
// before it takes CODEX_MODELS[0].
export const CODEX_MODEL_DISCOVERY_TIMEOUT_MS = 10_000;

export let listCodexModelsSeam: StartServerOpts["listCodexModels"];
// How long the wake of an OpenCode agent with no model set waits for the
// model list (task eecaaedc). Longer than Codex's: the list can need a cold
// opencode server.
export const OPENCODE_MODEL_DISCOVERY_TIMEOUT_MS = 30_000;
export let listOpenCodeModelsSeam: StartServerOpts["listOpenCodeModels"];
// The storage roots GET /api/storage/usage and /isomux-storage measure. One
// function for both, resolved in createManagers.
export let storageRoots: () => StorageRoots = () => productionStorageRoots();
export let codexModelDiscoveryTimeoutMs = CODEX_MODEL_DISCOVERY_TIMEOUT_MS;
export let hostPlatform: NodeJS.Platform = process.platform;

export function openCodeRunsOnHost(): boolean {
  return openCodeUnsupportedReason(hostPlatform) === null;
}

// The container supervisor runs apps without systemd; every other supervisor
// needs a Linux host.
export function appHostingUnsupported(): string | null {
  if (process.env.ISOMUX_APP_SUPERVISOR === "container") return null;
  return appHostingUnsupportedReason(hostPlatform);
}

export let extensionService: BrowserExtensionService | undefined;
export let extensionSessions: ExtensionBrowserSessions | undefined;
export let computerService: ComputerService | undefined;
// Computer prompt cards (task 1557fc23): made with the asks store below.
export let computerPrompts: ComputerPrompts | undefined;

// A page about one member's own feature opens a P1 paged ask for that member
// alone, with no agent, or re-raises the open one with the same key. The
// supervisors call it from timers and exit handlers: it never throws.
// ring: false opens a P2 ask that rings nobody (asks.ts ringsNobody): no
// alarm, no Discord or web push, no Ack (task 323bc273). It keeps the paged
// shape, which every release loads, for the key and the close.
export function officePager(
  store: AskStore,
  office: { feature: string; name: string },
  // keepUnsaved: the card opens also when it cannot be saved (AskStore.create).
  { ring = true, keepUnsaved }: { ring?: boolean; keepUnsaved?: true } = {},
) {
  return {
    // Throws when the asks cannot be read.
    isOpen(userId: string, key: string): boolean {
      return (
        store.openPaged(
          { kind: "office", feature: office.feature, memberUserId: userId },
          key,
        ) !== null
      );
    },
    // Closes the open page of `userId` with this key, if any.
    close(userId: string, key: string) {
      try {
        const open = store.openPaged(
          { kind: "office", feature: office.feature, memberUserId: userId },
          key,
        );
        if (open) store.remove(open.id, { outcome: "done" });
      } catch {
        console.error(`[asks] ${office.feature} page could not be closed`);
      }
    },
    // False when the ask could not be saved: the caller may try again.
    raise(userId: string, key: string, title: string, body: string): boolean {
      const prompt = body ? `${title}\n\n${body}` : title;
      try {
        const open = store.openPaged(
          { kind: "office", feature: office.feature, memberUserId: userId },
          key,
        );
        if (open) {
          store.reraise(open.id, prompt, { office: office.feature });
          return true;
        }
        const made = store.create({
          agentId: "",
          memberUserId: userId,
          office,
          prompt,
          priority: ring ? "P1" : "P2",
          page: { recipients: ring ? [userId] : [], key },
          ...(keepUnsaved ? { keepUnsaved } : {}),
        });
        if (!made.ok)
          console.error(
            `[asks] ${office.feature} page not opened: ${made.code}`,
          );
        return true;
      } catch {
        console.error(`[asks] ${office.feature} page could not be opened`);
        return false;
      }
    },
  };
}

export function createManagers(
  startOpts: StartServerOpts,
  deps: ManagersDeps,
): void {
  const {
    liveEmit,
    stepsChanged,
    mayUseExtension,
    mayReachExtension,
    shareWithAgent,
    deliverCronjobToAgent,
    scheduleMakerLimits,
    pushAskChange,
    askAudienceIds,
    askAudience,
    secretStore,
    broadcast,
    canAccess,
    isLobbyRoom,
    UI_DIST,
  } = deps;
  // createProductionAgentManager() loads the persisted office/agents snapshot
  // synchronously (getRooms() valid before the async restore) and registers the
  // office env-file provider. createProductionCronjobManager() wires the real
  // backend/env/user/persistence + clock/timers. Tests pass a pre-built manager
  // (or just a resolveBackend override) so a FakeBackend drives the same wiring.
  hostPlatform = startOpts.hostPlatform ?? process.platform;
  // Each app goes to the supervisor of its owner's host
  // (app-supervisor-router.ts): the office's, or an isolated member's.
  appSupervisor = createAppSupervisorRouter({
    office: startOpts.appSupervisor ?? defaultAppSupervisor(hostPlatform),
    officeAppUid: startOpts.appSupervisor
      ? () => process.getuid?.() ?? null
      : defaultOfficeAppUid(hostPlatform),
    owners: (names) => {
      const wanted = new Set(names);
      return new Map(
        appRegistry
          .list()
          .filter((app) => wanted.has(app.name))
          .map((app) => [app.name, app.userId]),
      );
    },
    anyIsolated: anyMemberOsUser,
    target: (userId) => {
      if (memberOsUserState(userId).kind === "none") return { kind: "office" };
      if (memberNeverOnHere(userId)) return { kind: "never_on" };
      const runner = memberAppRunner(userId);
      if (!runner) return { kind: "not_ready" };
      return {
        kind: "member",
        key: runner.host,
        uid: runner.osUser.uid,
        socketPath: runner.socketPath,
        home: runner.host.home(),
        agentRoot: runner.host.agentRoot(),
        runtimeBinDir: memberRuntimeBinDir(runner.osUser.name),
      };
    },
    memberName: (userId) => getUserById(userId)?.name ?? userId,
    startRefusal: (name) => {
      const app = appRegistry.get(name);
      return app ? appRunRefusal(app) : null;
    },
    isolation: officeIsolation,
    agentHost: hostFor,
    memberSupervisor: startOpts.memberAppSupervisor,
  });
  setIsolationHost(
    createIsolationHost({
      platform: hostPlatform,
      agents: () =>
        agentManager
          .getAllAgents()
          .map((agent) => ({ cwd: agent.cwd, userId: agent.userId ?? null })),
      ownerPlace: (userId) => appSupervisor.ownerPlace(userId),
      agentHost: hostFor,
      sandboxCommand: (app) => appSupervisor.sandboxCommand!(app),
    }),
  );
  // A member's app data is in their agent space, made and set aside as
  // them (app-registry.ts).
  setMemberAppData({
    rootFor: (userId) =>
      hasMemberOsUser(userId)
        ? join(hostFor(userId).agentRoot(), "apps", "data")
        : null,
    make: (userId, path) => appSupervisor.makeDataDir(userId, path),
    retire: (userId, root, name, at) =>
      memberNeverOnHere(userId)
        ? retireMovedApp(
            STATE_ROOT,
            userId,
            name,
            appSupervisor.unitName(name),
            at,
          )
        : appSupervisor.retireDataDir(userId, root, name, at),
  });
  // Containers only: learn at boot whether Codex's sandbox can run here.
  void codexSandboxProbe();
  // The owner's switch for one PID namespace per agent, read at each session
  // start (process-isolation-state.ts).
  setProcessIsolationSwitch(loadProcessIsolation);
  discoverWelcomeOpenCodeModels = startOpts.discoverWelcomeOpenCodeModels;
  listCodexModelsSeam = startOpts.listCodexModels;
  listOpenCodeModelsSeam = startOpts.listOpenCodeModels;
  codexModelDiscoveryTimeoutMs =
    startOpts.codexModelDiscoveryTimeoutMs ?? CODEX_MODEL_DISCOVERY_TIMEOUT_MS;
  storageRoots =
    startOpts.storageRoots ??
    (() => productionStorageRoots(startOpts.getBackupStatus));
  providerAccountManager = new ProviderAccountManager(
    (userId, accounts) => {
      liveEmit("provider_accounts_updated", { accounts }, { userId });
      stepsChanged();
    },
    startOpts.createCodexAccountClient,
    undefined,
    undefined,
    undefined,
    startOpts.createClaudeAccountClient,
  );
  // agentManager is created just below.
  providerAccountManager.onAccountChanged = (provider, dir, signedIn) =>
    agentManager?.providerAccountChanged(provider, dir, signedIn);
  providerAccountManager.onApiKeyChanged = (change) =>
    agentManager?.envChanged(change);
  // The office sign-in in isolated members' own space, for agents and
  // schedule runs (server/office-login-sync.ts); startServer starts it.
  setOfficeLoginSync(
    createOfficeLoginSync({
      liveClaudeMembers: () => [
        ...(agentManager?.officeClaudeMembers() ?? []),
        ...(cronjobManager?.officeClaudeMembers() ?? []),
      ],
    }),
  );
  messagesChanged = createMessagesChanged({
    emit: (userId) => liveEmit("messages_changed", {}, { userId }),
    clock: {
      now: () => Date.now(),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (handle) =>
        clearTimeout(handle as ReturnType<typeof setTimeout>),
    },
  });
  messageLog = createMessageLog({
    db: () => officeAuditStore().db,
    run: randomBytes(8).toString("hex"),
    queueWait: (agentId) => agentManager.queueWait(agentId),
    changed: (userId) => messagesChanged.changed(userId),
  });
  // The messaging routes of this start, added once each module exists: a fit
  // change before that has no route to mark.
  const fitRoutes: { name: string; checkAgent(agentId: string): void }[] = [];
  agentManager = createProductionAgentManager({
    messageLog,
    runBrowserAction: (agent, body) => extensionSessions!.run(agent, body),
    // The browser's rule (mayUseExtension): the manager still reaches the
    // agent's room, and the agent fits the manager's permission pack.
    runComputerAction: (member, agent, body) =>
      mayUseExtension(member, agent.id)
        ? computerService!.act(member, agent, body)
        : Promise.resolve({
            ok: false,
            status: 403,
            code: "computer_forbidden",
            error:
              "Your manager cannot reach your room, or you do not fit their permission pack, so you cannot use their computer.",
          }),
    // An action ask closes when its agent reaches the grant (task e3d1bc63).
    // A throw here would end the access change halfway.
    onAccessChanged: () => {
      try {
        stepsChanged();
      } catch (err) {
        console.error("[step-asks] access change reconcile threw", err);
      }
    },
    openCodeOutages: outageReports,
    // A route whose agent stops fitting is dead at once (task d6e8b37e).
    onAgentFitChanged: (agentId) => {
      for (const routes of fitRoutes) {
        try {
          routes.checkAgent(agentId);
        } catch (err) {
          console.error(
            `[${routes.name}] routes of ${agentId} not checked`,
            err,
          );
        }
      }
    },
    // Its paged asks close after it is gone.
    beforeAgentKill: (agentId) => pageItems.agentLeaving(agentId),
    resolveBackend: startOpts.resolveBackend,
    canAccess,
    isLobbyRoom,
    appOwnerUserId: (name) => appRegistry.get(name)?.userId ?? null,
    storageRoots: () => storageRoots(),
    listProviderAccounts: async (userId, options) => {
      const accounts = await providerAccountManager.list(
        userId,
        options?.refresh,
        options,
      );
      if (options && !options.signal.aborted) {
        // Never start an unrelated provider just to publish a full snapshot.
        const snapshot = await providerAccountManager.cachedList(
          userId,
          accounts,
        );
        if (snapshot && !options.signal.aborted) {
          liveEmit(
            "provider_accounts_updated",
            { accounts: snapshot },
            { userId },
          );
          stepsChanged();
        }
      }
      return accounts;
    },
    effectiveProviderAccountTarget: (userId, provider) =>
      providerAccountManager.effectiveTarget(userId, provider),
  });
  extensionService = new BrowserExtensionService(
    new BrowserExtensionStore(join(STATE_ROOT, "browser-connections.json")),
    {
      memberExists: (member) => !!getUserById(member),
      memberPaused: (member) => !companyAllows(member, "pairing"),
      paired: stepsChanged,
      accessChanged: stepsChanged,
      mayUse: mayUseExtension,
      mayReach: mayReachExtension,
      managerOf: (agent) => agentManager.getAgent(agent)?.userId ?? undefined,
      agents: () => agentManager.agentIds(),
      memberName: (member) => getUserById(member)?.name ?? "",
      agentName: (agent) => agentManager.getAgent(agent)?.name ?? "",
      agentRoom: (agent) => {
        const roomId = agentManager.getAgent(agent)?.roomId;
        const room = agentManager.getRooms().find((r) => r.id === roomId);
        return room && { id: room.id, name: room.name };
      },
      roomOrder: (member) =>
        roomsForMember(agentManager.getRooms(), getUserById(member)).map(
          (room) => room.id,
        ),
      share: shareWithAgent,
      officeOrigins: () => [buildPublicOrigin().origin],
    },
  );
  computerService = new ComputerService(
    new ComputerStore(join(STATE_ROOT, "computers.json")),
    {
      memberExists: (member) => !!getUserById(member),
      memberPaused: (member) => !companyAllows(member, "pairing"),
      memberName: (member) => getUserById(member)?.name ?? "",
    },
    {
      build: companionBuild,
      binary: companionBuilder(STATE_ROOT),
      // Bound once the asks store exists, before any socket opens.
      prompts: {
        opened: (source, frame) => computerPrompts?.opened(source, frame),
        closed: (source, frame) => computerPrompts?.closed(source, frame),
        computerGone: (computer) => computerPrompts?.computerGone(computer),
      },
    },
  );
  extensionSessions = new ExtensionBrowserSessions(
    extensionService,
    (agent) => agentManager.getAgent(agent)?.userId ?? undefined,
    mayUseExtension,
    startOpts.browserExtensionActionDeadline,
  );
  // The refusals of a run start before its maker agent's limits: the
  // office state (`dir`: the job's folder for the rules) and the owner's
  // permission pack.
  // A schedule that runs a session or a command runs at Standard, above
  // every agent ceiling of a member permission pack (task 134b8f77): its
  // runs and their follow-up turns are refused.
  const packRefusal = (job: Cronjob) => {
    const owner = job.userId ? getUserById(job.userId) : undefined;
    if (runsInFolder(job) && owner?.role === "member" && owner.pack)
      return msg("systemEntries.scheduleRun.aboveMemberCeiling", {
        member: owner.name,
      });
    return null;
  };
  // The run entry of a breach; a failure of the limits skips the run too.
  const limitRunRefusal = (
    breach: NonNullable<ScheduleLimitAnswer>,
    maker: ScheduleMaker,
    job: Cronjob,
  ) =>
    isPolicyFailure(breach)
      ? msg("systemEntries.scheduleRun.limit.unchecked", { agent: maker.name })
      : scheduleRunRefusal(breach, maker, job);
  // A maker that is neither live nor killed with a record of its settings:
  // its limits cannot be read, so the run is refused. The `never` argument
  // makes a new kind of answer a type error in both switches below, and
  // refused at run time.
  const unknownMakerRefusal = (agentId: string, _kind?: never) =>
    msg("systemEntries.scheduleRun.limit.unchecked", { agent: agentId });
  const limitRefusalBeforeMaker = (job: Cronjob, dir: string) => {
    // No schedule works inside the office state (agent-folder-rules.ts).
    // A failure of the folder rules skips the run too, with no path.
    const inState = runsInFolder(job)
      ? stateFolderRefusal(dir, STATE_ROOT)
      : null;
    if (isFolderFailure(inState))
      return msg("systemEntries.scheduleRun.startCwd.folderRulesUnchecked");
    if (inState !== null)
      return msg("systemEntries.scheduleRun.startCwd.insideState", {
        path: job.cwd,
      });
    return packRefusal(job);
  };
  // The maker part of a run start's checks, sync, given the folder answer
  // read for the maker's folder (`folder`, null when none was read).
  const makerRefusalWith = (
    job: Cronjob,
    folder: { cwd: string; userId: string | null; inside: boolean } | null,
  ) => {
    if (!job.createdByAgentId) return null;
    const limits = scheduleMakerLimits(job.createdByAgentId);
    switch (limits.kind) {
      case "exempt":
        return null;
      case "unknown":
        return unknownMakerRefusal(job.createdByAgentId);
      case "ordinary": {
        const { maker } = limits;
        // An answer read for another folder or host is no answer.
        const inside =
          folder?.cwd === maker.cwd && folder.userId === maker.userId
            ? folder.inside
            : undefined;
        const breach = scheduleLimitAnswerWith(
          job,
          maker,
          job.userId,
          maker.userId,
          inside,
        );
        // The limits read a folder the check did not (the maker lost its
        // privilege or moved): refused, as when they cannot answer.
        if (breach === "folderUnread")
          return msg("systemEntries.scheduleRun.limit.unchecked", {
            agent: maker.name,
          });
        return breach ? limitRunRefusal(breach, maker, job) : null;
      }
      default:
        return unknownMakerRefusal(job.createdByAgentId, limits);
    }
  };
  // The run start's checks of an isolated member's job, with its folder and
  // the maker's resolved through the member's runner. A pass gives the
  // recheck: the same checks, sync, on those folder answers, with the live
  // pack and maker (MemberLimitCheck).
  const memberLimitCheck = async (job: Cronjob): Promise<MemberLimitCheck> => {
    const dir = await folderForRules(job.cwd, job.userId);
    const before = limitRefusalBeforeMaker(job, dir);
    if (before !== null) return { refusal: before };
    let folder: { cwd: string; userId: string | null; inside: boolean } | null =
      null;
    const limits = job.createdByAgentId
      ? scheduleMakerLimits(job.createdByAgentId)
      : null;
    if (limits?.kind === "ordinary") {
      const { maker } = limits;
      const inside = await scheduleFolderAnswerFor(
        job,
        maker,
        job.userId,
        maker.userId,
      );
      if (inside !== undefined)
        folder = { cwd: maker.cwd, userId: maker.userId, inside };
    }
    const check = () =>
      limitRefusalBeforeMaker(job, dir) ?? makerRefusalWith(job, folder);
    const refusal = check();
    return refusal !== null ? { refusal } : { refusal: null, recheck: check };
  };
  cronjobManager = createProductionCronjobManager({
    resolveBackend: startOpts.resolveBackend,
    resolveOpenCodeSkillPaths: (userId) =>
      agentManager.openCodeSkillPathsForUserId(userId),
    resolveSkillFolder: (agentType, userId) =>
      agentManager.skillFolderForUserId(agentType, userId),
    resolveOpenCodeLaunch: (userId) => ({
      env: agentManager.buildOpenCodeLaunchEnvironmentForUserId(userId),
      environmentRevision:
        agentManager.openCodeEnvironmentRevisionForUserId(userId),
    }),
    signInFallback: agentManager.scheduleFallback,
    limitRefusal: (job) => {
      const before = limitRefusalBeforeMaker(job, resolveCwd(job.cwd));
      if (before !== null) return before;
      if (!job.createdByAgentId) return null;
      const limits = scheduleMakerLimits(job.createdByAgentId);
      switch (limits.kind) {
        case "exempt":
          return null;
        case "unknown":
          return unknownMakerRefusal(job.createdByAgentId);
        case "ordinary": {
          const breach = scheduleLimitBreach(job, limits.maker);
          return breach ? limitRunRefusal(breach, limits.maker, job) : null;
        }
        default:
          return unknownMakerRefusal(job.createdByAgentId, limits);
      }
    },
    resumeRefusal: packRefusal,
    // An isolated member's job: the same checks, with its folder and the
    // maker's resolved through the member's runner.
    memberLimitCheck,
    prepareSkillFolder: (agentType, userId) =>
      agentManager.prepareRunSkillFolder(agentType, userId),
    deliverToAgent: deliverCronjobToAgent,
    // A failing schedule tells the agent that made it, else its member with
    // an ask (cronjob-failure-notice.ts).
    openCodeOutages: outageReports,
    reportFailure: (job, notice, onCard) => {
      const route: FailureRouteDeps = {
        messageAgent: (agentId, current, text) => {
          if (agentManager.getAgent(agentId) === undefined) return false;
          if (openCodeOutages?.isDown(agentId)) return false;
          const sent = agentManager.enqueueMessage(agentId, {
            sender: {
              kind: "cronjob",
              cronjobId: current.id,
              cronjobName: current.name,
            },
            text,
          });
          if (sent.ok) return true;
          return sent.error === "persist_failed" ? "unsaved" : false;
        },
        pageMember: (userId, key, title, body) =>
          officePagers.schedules.raise(userId, key, title, body),
        undeliverable: (current) =>
          console.error(
            `[cron] schedule ${current.id} failed, and it has no member or agent to tell`,
          ),
      };
      const told = routeFailureNotice(job, notice, route, onCard);
      return told !== "unsaved";
    },
    clearFailure: (job) => {
      if (job.userId)
        officePagers.schedules.close(job.userId, failurePageKey(job.id));
    },
  });
  // Register the production instance for the module-read bridge that
  // command-handlers/usage-report use (they don't hold the instance).
  registerProductionCronjobManagerForModuleReads(cronjobManager);
  // Scheduled messages: durable deliver-later entries feeding
  // enqueueMessage at fire time. Constructed AFTER agentManager so its dep
  // closures capture the live instance; the tick loop starts later, gated on
  // skipSchedulers next to the cron scheduler. Firing/validation edge cases
  // are unit-tested against createScheduledMessageManager with fakes.
  scheduledMessageManager = createScheduledMessageManager({
    managerOf: (agentId) => agentManager.getAgent(agentId)?.userId ?? null,
    memberPaused: (userId) => !companyAllows(userId, "scheduled-message"),
    enqueue: (receiverId, { dedupeKey, ...msg }) =>
      agentManager.enqueueMessage(receiverId, {
        ...msg,
        clientMessageId: dedupeKey,
      }),
    getAgentDisplay: (agentId) => agentManager.getAgentDisplay(agentId),
    notifySender: (senderAgentId, text) => {
      if (!agentManager.addSystemNote(senderAgentId, text)) {
        console.error(
          `Scheduled-message notice undeliverable (sender ${senderAgentId} gone): ${text}`,
        );
      }
    },
    delivered: (receiverId, key) =>
      agentManager.queueKeyDelivered(receiverId, key),
    recordSent: (entry, messageId) =>
      agentManager.addAgentOutbound(
        entry.senderAgentId,
        entry.receiverAgentId,
        entry.text,
        {
          messageId,
          scheduledMessageId: entry.id,
          scheduledFor: entry.deliverAt,
        },
      ),
    persistence: {
      load: loadScheduledMessagesRaw,
      save: saveScheduledMessages,
    },
    clock: { now: () => Date.now() },
    scheduler: { setTimeout, clearTimeout, setInterval, clearInterval },
  });
  // The pager: the paged asks, the member settings (the Discord webhook URL
  // is a credential and lives in its own file, never in the env injected
  // into agents), and delivery. The store and delivery call each other
  // through these closures.
  // A member's unread count in a room chat starts at their join time.
  const joinedAt = (userId: string) => getUserById(userId)?.createdAt ?? null;
  membersChat = createMembersChatStore(join(STATE_ROOT, "members-chat"), {
    joinedAt,
  });
  roomChats = createRoomChats({
    dir: join(STATE_ROOT, "room-chats"),
    lobbyStore: membersChat,
    isLobby: isLobbyRoomId,
    joinedAt,
  });
  memberDms = createMemberDms(join(STATE_ROOT, "member-dms"));
  floors = createFloorsStore();
  const askHistory = officeAskHistory();
  const asks = createAskStore({
    persistence: createAskFilePersistence(join(STATE_ROOT, "asks.json")),
    onChange: (change) => {
      pushAskChange(change);
      const { messaging } = change.entry;
      if (messaging && !messaging.change)
        messageLog.askChanged({
          askId: change.entry.id,
          kind: change.kind,
          mayHaveGoneOut: messaging.mayHaveGoneOut === true,
          toGmail: messaging.email?.mode === "draft",
        });
      // A closed ask rings nobody, so only a new or changed one plans a ring.
      if (change.kind === "upserted")
        askRings?.refresh(
          ringMembers().filter((userId) =>
            askVisibleTo(change.entry, userId, askAudience),
          ),
        );
      // A closed unknown-email card may leave its side entry with no card
      // (task 3be8a01f part 4).
      if (change.kind === "removed" && unknownEmailCardKeyOf(change.entry))
        reconcileUnknownEmailCards(askStore);
    },
    history: askHistory,
    audienceIds: askAudienceIds,
    // A paged ask's create, ack and close go to both delivery channels, one
    // item per recipient.
    onPage: (entry, event) => {
      for (const item of pageItems.askItems(entry, event)) {
        if (event === "created") {
          pagerDelivery.onRaised(item, "created");
          webPushDelivery.onRaised(item, "created");
        } else {
          const to = event === "acked" ? "acked" : "resolved";
          pagerDelivery.onTransitioned(item, to);
          webPushDelivery.onTransitioned(item, to);
        }
      }
    },
  });
  askStore = asks;
  // The members with a device that may get pushes now. None while the push
  // store is unavailable.
  function ringMembers(): string[] {
    try {
      return webPushStore
        .memberIds()
        .filter((id) => !!getUserById(id) && companyAllows(id, "push"));
    } catch {
      return [];
    }
  }
  computerPrompts = createComputerPrompts({
    asks,
    agent: (agentId) => {
      const agent = agentManager.getAgent(agentId);
      return agent
        ? { name: agent.name, managerUserId: agent.userId ?? null }
        : null;
    },
    memberName: (userId) => getUserById(userId)?.name ?? null,
    sendAnswer: (member, computer, promptId, answer) =>
      computerService?.sendPromptAnswer(member, computer, promptId, answer) ??
      false,
    notify: (agentId, member, line, chat) =>
      agentManager.emitAgentComputerPromptReport(
        agentId,
        chat,
        member,
        `[Isomux: ${line}]`,
      ),
  });
  // No companion is connected at boot: a card left from the last run has
  // no prompt behind it. Each companion opens its cards again.
  computerPrompts.closeAll();
  pagerSettings = createPagerSettingsStore(
    createPagerSettingsFilePersistence(join(STATE_ROOT, "pager-settings.json")),
  );
  officePagers = {
    whatsapp: officePager(asks, { feature: "whatsapp", name: "WhatsApp" }),
    discord: officePager(asks, { feature: "discord", name: "Discord" }),
    telegram: officePager(asks, { feature: "telegram", name: "Telegram" }),
    gmail: officePager(asks, { feature: "gmail", name: "Gmail" }),
    schedules: officePager(
      asks,
      { feature: "schedules", name: "Schedules" },
      { ring: false },
    ),
    webhooks: officePager(
      asks,
      { feature: "webhooks", name: "Webhooks" },
      { ring: false },
    ),
    backups: officePager(asks, BACKUPS_OFFICE, { ring: false }),
    apiTokens: officePager(
      asks,
      { feature: "apiTokens", name: "API tokens" },
      { ring: false },
    ),
  };
  claudeSignInEnds = createOfficeClaudeSignInEnds(providerAccountManager, {
    soon: officePager(asks, CLAUDE_SIGN_IN_OFFICE, { ring: false }),
    ended: officePager(asks, CLAUDE_SIGN_IN_OFFICE),
  });
  mcpSignInLost = createOfficeMcpSignInLost(
    asks,
    officePager(asks, MCP_SIGN_IN_OFFICE, { ring: false }),
  );
  openCodeOutages = createOfficeOpenCodeOutages({
    ready: deps.agentsRestored,
    agents: () => agentManager.getAllAgents(),
    schedules: () => cronjobManager.listCronjobs(),
    keys: (userId) => agentManager.openCodeKeys(userId),
    roomName: (roomId) => agentManager.roomById(roomId)?.name ?? null,
    isLobbyRoom,
    pagers: {
      key: officePager(asks, OPENCODE_KEY_OFFICE, { ring: false }),
      model: officePager(asks, OPENCODE_MODEL_OFFICE, { ring: false }),
    },
  });
  diskSpaceWarnings = createOfficeDiskSpaceWarnings({
    agentFolders: () =>
      deps.agentsRestored()
        ? agentManager.getAllAgents().map((agent) => agent.cwd)
        : null,
    read: startOpts.readFolderDisk ?? readFolderDisk,
    usage: () => measureStorageCached(storageRoots()),
    pagers: {
      low: officePager(asks, DISK_SPACE_OFFICE, {
        ring: false,
        keepUnsaved: true,
      }),
      critical: officePager(asks, DISK_SPACE_OFFICE, { keepUnsaved: true }),
    },
    cardsSaved: () => asks.saveKept(),
  });
  // What both delivery channels send: the paged asks. A page is one; the
  // old pager store's pages become paged asks at boot (startServer).
  const pageItems = createPageItemSource({
    asks,
    audience: askAudience,
    agentName: (agentId) => agentManager.getAgent(agentId)?.name ?? null,
  });
  pagerDelivery = createPagerDelivery({
    store: pageItems,
    settings: (userId) => pagerSettings.get(userId),
    paused: (userId) => !companyAllows(userId, "push"),
    setHoldUntil: (userId, at) => pagerSettings.setHoldUntil(userId, at),
    translator: (userId) => translatorForUserId(userId).t,
    fetch: startOpts.pagerFetch ?? ((url, init) => fetch(url, init)),
    now: () => Date.now(),
    scheduler: { setTimeout, clearTimeout },
    officeOrigin: () => buildPublicOrigin().origin,
    roomName: (roomId) => agentManager.roomById(roomId)?.name ?? null,
  });
  githubLinks = createGithubLinkStore(officeAuditStore().db);
  githubSync = createGithubSync({
    db: officeAuditStore().db,
    links: githubLinks,
    tasks: {
      list: () => agentManager.getTasks(),
      add: (title, createdBy, opts) =>
        agentManager.addTask(title, createdBy, opts),
      update: (id, changes) => agentManager.updateTask(id, changes),
    },
    fetch: (startOpts.githubSyncFetch ??
      ((url, init) => fetch(url, init))) as typeof fetch,
    scheduler: { setTimeout, clearTimeout },
    now: () => Date.now(),
    readSecret: (name) => {
      const secret = secretStore
        .readForProxy({ kind: "office" })
        .find((s) => s.name === name);
      return secret
        ? {
            value: secret.value,
            hosts: [...secret.hosts],
            updatedAt: secret.updatedAt,
          }
        : null;
    },
    roomExists: (roomId) => !!agentManager.roomById(roomId),
  });
  // Web Push: the second pager channel, to the devices where members turned
  // on notifications. Keys and devices live in web-push.json.
  webPushStore = createWebPushStore(
    createWebPushFilePersistence(join(STATE_ROOT, "web-push.json")),
    undefined,
    // May do a push-device-off step.
    () => stepsChanged(),
  );
  uiBuildTracker = trackUiBuild(UI_DIST, broadcast);
  phoneNotifications = createPhoneNotifications({
    store: webPushStore,
    isOver: (phone) => phoneStanding(phone) === "over",
    isHeld: (phone) => phoneStanding(phone) === "held",
    fetch: startOpts.webPushFetch ?? ((url, init) => fetch(url, init)),
    now: () => Date.now(),
    scheduler: { setTimeout, clearTimeout },
  });
  webPushDelivery = createWebPushDelivery({
    store: webPushStore,
    phones: phoneNotifications,
    ringWaits: (userId, tag) => askRings.waits(userId, tag),
    pages: pageItems,
    paused: (userId) => !companyAllows(userId, "push"),
    repeatMinutes: (userId) => pagerSettings.get(userId).repeatMinutes,
    pushRooms: (userId) => getUserById(userId)?.pushRooms ?? null,
    pagesRing: (userId) => pagerSettings.get(userId).pagesRing,
    answerRings: (userId) => pagerSettings.get(userId).answerRings,
    messageRings: (userId) => pagerSettings.get(userId).messageRings,
    atOffice,
    inChat,
    inCall,
    lastUse,
    lastChatUse,
    roomAudience: (roomId) =>
      listUsers()
        .filter((u) => canAccess(u, roomId))
        .map((u) => u.id),
    notifRooms: (userId) => getUserById(userId)?.notifRooms ?? null,
    translator: (userId) => translatorForUserId(userId).t,
    fetch: startOpts.webPushFetch ?? ((url, init) => fetch(url, init)),
    now: () => Date.now(),
    scheduler: { setTimeout, clearTimeout },
    officeOrigin: () => buildPublicOrigin().origin,
    roomName: (roomId) => agentManager.roomById(roomId)?.name ?? null,
    isLobby: (roomId) => isLobbyRoom(roomId),
  });
  askRings = createAskRings({
    members: ringMembers,
    store: webPushStore,
    asks: (userId) =>
      asks
        .listAll()
        .filter(
          (e) =>
            // A paged ask has its own alarm.
            (e.page === undefined || ringsNobody(e)) &&
            // Nothing waits: the agents work on without the server.
            e.office?.feature !== MCP_SIGN_IN_OFFICE.feature &&
            // A gone model rings nobody (Nil, 2026-12-30). A key card rings.
            e.office?.feature !== OPENCODE_MODEL_OFFICE.feature &&
            // The member answered it: it waits for its agent.
            e.simplifyRequestedAt === undefined &&
            e.automateRequest === undefined &&
            askVisibleTo(e, userId, askAudience),
        )
        .map((e) => ({
          id: e.id,
          openedAt: e.createdAt,
          urgent: e.priority === "P0",
        })),
    askText: (_userId, askId) => {
      const entry = asks.get(askId);
      if (!entry) return null;
      const source =
        entry.app?.name ??
        entry.office?.name ??
        agentManager.getAgent(entry.agentId)?.name ??
        entry.agentId;
      const roomId = askAudience.agentRoomId(entry.agentId);
      return {
        title: pageText(entry.prompt, `Ask from ${source}`).title,
        footer: sourceFooter(
          roomId === null
            ? null
            : (agentManager.roomById(roomId)?.name ?? null),
          source,
        ),
      };
    },
    seen: (userId) => getUserById(userId)?.inboxSeen ?? [],
    mode: (userId) => pagerSettings.get(userId).askRings,
    waitReaches: (userId, roomId) => {
      const user = getUserById(userId);
      return (
        !!user &&
        !isLobbyRoom(roomId) &&
        canAccess(user, roomId) &&
        // The Inbox does not show the card of a room the member hides.
        !askAudience.roomHidden(userId, roomId)
      );
    },
    roomName: (roomId) => agentManager.roomById(roomId)?.name ?? null,
    translator: (userId) => translatorForUserId(userId).t,
    send: (userId, payload) => webPushDelivery.sendRing(userId, payload),
    now: () => Date.now(),
    scheduler: { setTimeout, clearTimeout },
    delayMs: startOpts.askRingDelayMs,
  });
  const bridgePaused = (userId: string) =>
    !companyAllows(userId, "chat-bridge");
  const { inboundLog, deliverMessages } = createMessagingDelivery({
    log: messageLog,
    enqueue: (agentId, message) =>
      agentManager.enqueueMessage(agentId, message),
    agentName: (agentId) => agentManager.getAgent(agentId)?.name ?? "",
  });
  whatsappRoutes = createWhatsAppRoutes({
    stateRoot: STATE_ROOT,
    now: () => Date.now(),
    newId: () => `r_${randomBytes(4).toString("hex")}`,
    agent: (agentId) => {
      const info = agentManager.getAgent(agentId);
      return info
        ? { userId: info.userId, access: agentAccessOf(info), name: info.name }
        : null;
    },
    linkedPhone: (userId) => readLink(STATE_ROOT, userId)?.phone ?? null,
    agentsRestored: deps.agentsRestored,
    isOfficeOwner: (userId) => getUserById(userId)?.role === "owner",
    memberReachesAgentRoom: (userId, agentId) =>
      deps.memberReachesAgentRoom(userId, agentId),
    linkedMembers: () =>
      listMemberDirs(STATE_ROOT)
        .filter((d) => d.hasLink)
        .map((d) => d.userId),
    onChange: (userId) => {
      whatsappSupervisor.setRoutes(userId);
      // A row made or changed may do a whatsapp-route or messaging-route
      // step.
      stepsChanged();
      messagesChanged.changed(userId);
    },
  });
  const routes = whatsappRoutes;
  fitRoutes.push({
    name: "whatsapp",
    checkAgent: (agentId) => routes.checkAgent(agentId),
  });
  // One for the replies and the inbound path: an id that waits in memory
  // counts for both.
  const whatsappSent = createSentIds("whatsapp", (userId) =>
    openIdRing(STATE_ROOT, userId, "sent"),
  );
  const whatsappInbound = createWhatsAppInbound({
    clock: {
      now: () => Date.now(),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (handle) =>
        clearTimeout(handle as ReturnType<typeof setTimeout>),
    },
    route: (userId, chat) => routes.forChat(userId, chat),
    linkedAt: (userId) => readLink(STATE_ROOT, userId)?.linkedAt ?? null,
    seen: (userId) => openIdRing(STATE_ROOT, userId, "seen"),
    sent: (userId) => whatsappSent.of(userId),
    chatLog: (userId, chat) => openChatLog(STATE_ROOT, userId, chat),
    paused: bridgePaused,
    check: (userId, route) => routes.check(userId, route),
    memberName: (userId) => getUserById(userId)?.name ?? "the member",
    download: (ref) =>
      downloadWhatsAppMedia(ref, { fetch: (url, init) => fetch(url, init) }),
    saveFile: (agentId, name, bytes) =>
      saveFile(agentId, Buffer.from(bytes), mimeTypeForFilename(name), name),
    log: (userId) => inboundLog(userId, WHATSAPP_APP),
    deliver: (userId, route, text, attachments, notes) =>
      deliverMessages(WHATSAPP_APP, WHATSAPP_APP, {
        userId,
        route,
        text,
        attachments,
        notes,
      }),
  });
  whatsappSupervisor = createWhatsAppSupervisor({
    paused: bridgePaused,
    stateRoot: STATE_ROOT,
    bridgeEntry: WHATSAPP_BRIDGE_ENTRY,
    bunPath: process.execPath,
    baseEnv: process.env,
    spawner: spawnBridge,
    installer: createBridgeInstaller({
      runtimeDir: join(whatsappRoot(STATE_ROOT), WHATSAPP_RUNTIME_DIR),
      packageDir: WHATSAPP_PACKAGE_DIR,
      runInstall:
        startOpts.whatsappInstall ??
        ((dir, signal) => runBridgeInstall(dir, process.env, signal)),
    }),
    clock: {
      now: () => Date.now(),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (handle) =>
        clearTimeout(handle as ReturnType<typeof setTimeout>),
    },
    readRss: readProcRss,
    pager: officePagers.whatsapp,
    renderQr: (code) => renderSVG(code),
    emitStatus: (userId, status) => {
      liveEmit("whatsapp_status", { status }, { userId });
      // The end of a link may do a messaging-disconnect step.
      if (status.state === "unlinked") stepsChanged();
    },
    hooks: {
      allowlist: (userId) => routes.allowlist(userId),
      onMessage: (userId, msg) => whatsappInbound.onMessage(userId, msg),
      onLinked: (userId, phone) => routes.onLinked(userId, phone),
      onUnlinked: (userId) => whatsappInbound.dropMember(userId),
      onShutdown: () => whatsappInbound.flushAll(),
    },
  });
  // A reply's files are checked and copied as an ask's read files, as the
  // host of the agent's manager (server/messaging/reply-files.ts).
  const replyFiles = {
    probeFile: async (agentId: string, rawPath: string) => {
      const agent = agentManager.getAgent(agentId);
      return agent
        ? probeReadFile(rawPath, agent.cwd, hostFor(agent.userId), {
            capped: false,
          })
        : null;
    },
    copyFile: (agentId: string, absPath: string, maxBytes: number) =>
      agentManager.copyAskReadFile(agentId, absPath, maxBytes),
    filePath: (agentId: string, filename: string) =>
      getFilePath(agentId, filename),
  };
  whatsappReplies = createWhatsAppReplies({
    routes,
    agent: (agentId) => {
      const info = agentManager.getAgent(agentId);
      return info ? { userId: info.userId, access: agentAccessOf(info) } : null;
    },
    asks: askStore,
    supervisor: whatsappSupervisor,
    sent: whatsappSent,
    chatLog: (userId, chat) => openChatLog(STATE_ROOT, userId, chat),
    memberName: (userId) => getUserById(userId)?.name ?? "the member",
    ...replyFiles,
    now: () => Date.now(),
  });
  const discordClock = {
    now: () => Date.now(),
    setTimeout: (fn: () => void, ms: number): unknown => setTimeout(fn, ms),
    clearTimeout: (handle: unknown) =>
      clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
  const discordRest = createDiscordRest({
    baseUrl: DISCORD_API_BASE,
    fetch: (url, init) => fetch(url, init),
    sleep: (ms) => Bun.sleep(ms),
    redact: (text) => discordSupervisor.redact(text),
  });
  const discordPosted = createPostedStore({
    app: "discord",
    dir: (userId) => discordMemberDir(STATE_ROOT, userId),
    hasRoute: (userId, routeId) => discordRoutes.get(userId, routeId) !== null,
  });
  const telegramPosted = createPostedStore({
    app: "telegram",
    dir: (userId) => telegramMemberDir(STATE_ROOT, userId),
    hasRoute: (userId, routeId) => telegramRoutes.get(userId, routeId) !== null,
  });
  discordRoutes = createDiscordRoutes({
    stateRoot: STATE_ROOT,
    now: () => Date.now(),
    newId: () => `d_${randomBytes(4).toString("hex")}`,
    agent: (agentId) => {
      const info = agentManager.getAgent(agentId);
      return info
        ? { userId: info.userId, access: agentAccessOf(info), name: info.name }
        : null;
    },
    botIds: (userId) => readBots(STATE_ROOT, userId).map((b) => b.id),
    // A bot is one member's: connect refuses it to a second.
    guilds: (botId) => discordSupervisor.guildsOfBot(botId),
    guildAwaited: (botId, guildId) =>
      discordSupervisor.guildAwaited(botId, guildId),
    agentsRestored: deps.agentsRestored,
    isOfficeOwner: (userId) => getUserById(userId)?.role === "owner",
    memberReachesAgentRoom: (userId, agentId) =>
      deps.memberReachesAgentRoom(userId, agentId),
    membersWithBots: () =>
      listDiscordMembers(STATE_ROOT).filter(
        (userId) => readBots(STATE_ROOT, userId).length > 0,
      ),
    // A route made or changed may do a discord-route or messaging-route
    // step.
    onChange: (userId) => {
      stepsChanged();
      messagesChanged.changed(userId);
    },
  });
  fitRoutes.push({
    name: "discord",
    checkAgent: (agentId) => discordRoutes.checkAgent(agentId),
  });
  const discordInbound = createDiscordInbound({
    clock: discordClock,
    rest: discordRest,
    bot: (userId, botId) => discordSupervisor.view(userId, botId),
    forPlace: (userId, place) => discordRoutes.forPlace(userId, place),
    forBot: (userId, botId) => discordRoutes.forBot(userId, botId),
    check: (userId, route) => discordRoutes.check(userId, route),
    readCursors: (userId, botId) => readCursors(STATE_ROOT, userId, botId),
    writeCursors: (userId, botId, cursors) =>
      writeCursors(STATE_ROOT, userId, botId, cursors),
    memberName: (userId) => getUserById(userId)?.name ?? "the member",
    paused: bridgePaused,
    log: (userId, botId) => inboundLog(userId, `${DISCORD_APP}:${botId}`),
    deliver: (userId, route, text, notes) =>
      deliverMessages(DISCORD_APP, `${DISCORD_APP}:${route.botId}`, {
        userId,
        route,
        text,
        notes,
      }),
  });
  discordSupervisor = createDiscordSupervisor({
    paused: bridgePaused,
    stateRoot: STATE_ROOT,
    gatewayEntry: DISCORD_GATEWAY_ENTRY,
    bunPath: process.execPath,
    baseEnv: process.env,
    spawner: spawnGateway,
    clock: discordClock,
    readRss: readProcRss,
    rest: discordRest,
    gatewayUrl: DISCORD_GATEWAY_URL,
    pager: officePagers.discord,
    emitStatus: (userId, bots) =>
      liveEmit("discord_status", { bots }, { userId }),
    // May do a messaging-disconnect step.
    onBotsEnded: () => stepsChanged(),
    hooks: {
      onMessage: (userId, botId, msg) =>
        discordInbound.onMessage(userId, botId, msg),
      onReady: (userId, botId) => discordInbound.onReady(userId, botId),
      onGuild: (userId, botId, guildId) =>
        void discordInbound.onGuild(userId, botId, guildId),
      onThread: (userId, botId, guildId, threadId) =>
        void discordInbound.onThread(userId, botId, guildId, threadId),
      onBotRemoved: (userId, botId) => {
        discordInbound.dropBot(userId, botId);
        discordRoutes.removeBot(userId, botId);
      },
      onShutdown: () => discordInbound.flushAll(),
    },
  });
  const discordReplies = createDiscordReplies({
    routes: discordRoutes,
    agent: (agentId) => {
      const info = agentManager.getAgent(agentId);
      return info
        ? { userId: info.userId, name: info.name, access: agentAccessOf(info) }
        : null;
    },
    // A dead bot does not post: its token or its connection is broken.
    bot: (userId, botId) =>
      discordSupervisor.list(userId).find((b) => b.id === botId)?.status
        .state === "dead"
        ? null
        : discordSupervisor.view(userId, botId),
    rest: discordRest,
    asks: askStore,
    sent: createSentIds("discord", (userId) =>
      openDiscordSentRing(STATE_ROOT, userId),
    ),
    posted: discordPosted,
    tokenRefused: (userId, botId) =>
      discordSupervisor.tokenRefused(userId, botId),
    ...replyFiles,
    now: () => Date.now(),
    newNonce: () => randomBytes(12).toString("hex"),
  });
  const telegramClock = {
    now: () => Date.now(),
    setTimeout: (fn: () => void, ms: number): unknown => setTimeout(fn, ms),
    clearTimeout: (handle: unknown) =>
      clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
  telegramRoutes = createTelegramRoutes({
    stateRoot: STATE_ROOT,
    now: () => Date.now(),
    newId: () => `t_${randomBytes(4).toString("hex")}`,
    agent: (agentId) => {
      const info = agentManager.getAgent(agentId);
      return info
        ? { userId: info.userId, access: agentAccessOf(info), name: info.name }
        : null;
    },
    agentsRestored: deps.agentsRestored,
    isOfficeOwner: (userId) => getUserById(userId)?.role === "owner",
    memberReachesAgentRoom: (userId, agentId) =>
      deps.memberReachesAgentRoom(userId, agentId),
    membersWithBots: () => listBotMembers(STATE_ROOT),
    onChange: (userId) => {
      // Nothing to restart: the inbound path reads the rows per update.
      stepsChanged();
      messagesChanged.changed(userId);
    },
  });
  fitRoutes.push({
    name: "telegram",
    checkAgent: (agentId) => telegramRoutes.checkAgent(agentId),
  });
  telegramSupervisor = createTelegramSupervisor({
    paused: bridgePaused,
    stateRoot: STATE_ROOT,
    clock: telegramClock,
    // The supervisor checks the chat's route again at each delivery.
    routes: (userId) => telegramRoutes.rows(userId),
    check: (userId, route) => telegramRoutes.check(userId, route),
    // The saved files go as message attachments: the attachment notice
    // gives each agent a path it can read (a member's agent reads the copy
    // in its share).
    log: (userId, botId) => inboundLog(userId, `${TELEGRAM_APP}:${botId}`),
    deliver: (userId, route, text, attachments, { botId, notes }) =>
      deliverMessages(TELEGRAM_APP, `${TELEGRAM_APP}:${botId}`, {
        userId,
        route,
        text,
        attachments,
        notes,
      }),
    // The agent's own files, where its chat uploads go; nothing stays beside
    // the token.
    saveFile: (agentId, name, bytes) =>
      saveFile(agentId, Buffer.from(bytes), mimeTypeForFilename(name), name),
    moveChat: (userId, from, to) => {
      telegramRoutes.moveChat(userId, from, to);
    },
    memberName: (userId) => getUserById(userId)?.name ?? "the member",
    pager: officePagers.telegram,
    emitStatus: (userId, bot) => {
      liveEmit("telegram_status", { bot }, { userId });
      // A disconnect may do a messaging-disconnect step.
      if (bot === null) stepsChanged();
    },
    onError: (userId, error) => {
      console.error(
        `[telegram] ${userId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    },
    now: () => Date.now(),
  });
  gmailRoutes = createGmailRoutes({
    stateRoot: STATE_ROOT,
    now: () => Date.now(),
    newId: () => `g_${randomBytes(4).toString("hex")}`,
    agent: (agentId) => {
      const info = agentManager.getAgent(agentId);
      return info
        ? { userId: info.userId, access: agentAccessOf(info), name: info.name }
        : null;
    },
    agentsRestored: deps.agentsRestored,
    isOfficeOwner: (userId) => getUserById(userId)?.role === "owner",
    memberReachesAgentRoom: (userId, agentId) =>
      deps.memberReachesAgentRoom(userId, agentId),
    allows: (userId, mode) => {
      const status = gmailSupervisor.status(userId);
      return status !== null && gmailAllows(status, mode);
    },
    onChange: (userId) => messagesChanged.changed(userId),
  });
  fitRoutes.push({
    name: "gmail",
    checkAgent: (agentId) => gmailRoutes.checkAgent(agentId),
  });
  gmailSupervisor = createGmailSupervisor({
    stateRoot: STATE_ROOT,
    clock: telegramClock,
    google: createGoogleApi({ fetch, now: () => Date.now() }),
    publicOrigin: () => buildPublicOrigin().origin,
    randomToken: () => randomBytes(32).toString("base64url"),
    routes: {
      rows: (userId) => gmailRoutes.rows(userId),
      check: (userId, route) => gmailRoutes.check(userId, route),
      labelsNow: (userId, labels) => gmailRoutes.labelsNow(userId, labels),
      allowReplies: (...a) => gmailRoutes.allowReplies(...a),
    },
    log: (userId) => inboundLog(userId, GMAIL_APP),
    deliver: (userId, route, text, notes) =>
      deliverMessages(GMAIL_APP, GMAIL_APP, { userId, route, text, notes }),
    forget: (userId) => {
      const waiting = new Set(messageLog.removeSource(userId, GMAIL_APP));
      if (waiting.size > 0) agentManager.cancelDeliveries(waiting);
    },
    paused: bridgePaused,
    assertMemberOpen,
    memberName: (userId) => getUserById(userId)?.name ?? "the member",
    emitStatus: (userId, gmail) => {
      liveEmit("gmail_status", { gmail }, { userId });
    },
    onError: (userId, error) => {
      console.error(
        `[gmail] ${userId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    },
    pager: officePagers.gmail,
  });
  telegramReplies = createTelegramReplies({
    routes: telegramRoutes,
    agent: (agentId) => {
      const info = agentManager.getAgent(agentId);
      return info
        ? { userId: info.userId, name: info.name, access: agentAccessOf(info) }
        : null;
    },
    botLive: (userId) => telegramSupervisor.canSend(userId),
    // Called at send time: a test may stub the office's supervisor.
    supervisor: {
      send: (userId, route, text, replyTo, files) =>
        telegramSupervisor.send(userId, route, text, replyTo, files),
      edit: (...args) => telegramSupervisor.edit(...args),
      deleteMessages: (...args) => telegramSupervisor.deleteMessages(...args),
      botId: (userId) => telegramSupervisor.botId(userId),
    },
    asks: askStore,
    sent: createSentIds("telegram", (userId) =>
      openSeenRing(STATE_ROOT, userId, SENT_FILE),
    ),
    posted: telegramPosted,
    ...replyFiles,
    now: () => Date.now(),
  });
  messagingReplies = createMessagingReplies({
    whatsapp: {
      reply: (agentId, routeId, body) =>
        whatsappReplies.reply(agentId, routeId, body.text, body.files),
      answer: (entry, input, beforeSend) =>
        whatsappReplies.answer(entry, input, beforeSend),
      read: (agentId, routeId, limit) =>
        whatsappReplies.read(agentId, routeId, limit),
    },
    discord: discordReplies,
    telegram: {
      reply: (agentId, routeId, body) =>
        telegramReplies.reply(agentId, routeId, body),
      change: (agentId, routeId, change) =>
        telegramReplies.change(agentId, routeId, change),
      answer: (entry, input, beforeSend) =>
        telegramReplies.answer(entry, input, beforeSend),
    },
    gmail: {
      ...createGmailReplies({
        routes: gmailRoutes,
        agent: (agentId) => {
          const info = agentManager.getAgent(agentId);
          return info ? { userId: info.userId, name: info.name } : null;
        },
        timeZoneOf: timeZoneForUserId,
        supervisor: {
          email: (...args) => gmailSupervisor.email(...args),
          replyToOf: (...args) => gmailSupervisor.replyToOf(...args),
          draftIn: (...args) => gmailSupervisor.draftIn(...args),
          sender: (...args) => gmailSupervisor.sender(...args),
          status: (...args) => gmailSupervisor.status(...args),
          connectedAt: (...args) => gmailSupervisor.connectedAt(...args),
        },
        log: messageLog,
        asks: askStore,
        sent: createSentIds("gmail", (userId) =>
          openGmailSentRing(STATE_ROOT, userId),
        ),
      }),
      ...createGmailPassOn({
        routes: gmailRoutes,
        // Called at use: a test may stub the office's supervisor.
        email: (userId, id) => gmailSupervisor.email(userId, id),
        log: messageLog,
        deliver: (userId, route, text, notes) =>
          deliverMessages(GMAIL_APP, GMAIL_APP, { userId, route, text, notes }),
        memberName: (userId) => getUserById(userId)?.name ?? "the member",
        agentName: (agentId) => agentManager.getAgent(agentId)?.name ?? agentId,
        mayPassTo: deps.mayWriteFirst,
      }),
    },
    answered: ({ agentId, routeId, channelId, ...answer }) => {
      const emailOf = gmailRoutes.rowMember(agentId, routeId);
      const userId =
        discordRoutes.rowMember(agentId, routeId) ??
        whatsappRoutes.rowMember(agentId, routeId) ??
        telegramRoutes.rowMember(agentId, routeId) ??
        emailOf;
      // A passed email has a row for each agent: the answer is the first one's.
      const place = emailOf === null ? channelId : GMAIL_PLACE;
      if (userId)
        messageLog.answered({
          ...answer,
          userId,
          agentId,
          routeId,
          ...(place !== undefined ? { place } : {}),
        });
    },
    // A route or row may be an office owner's, to an agent they do not
    // manage (tasks 0b53ff37 and 386ec4d6).
    routeApp: (agentId, routeId) => {
      if (discordRoutes.rowMember(agentId, routeId)) return "discord";
      if (whatsappRoutes.rowMember(agentId, routeId)) return "whatsapp";
      if (telegramRoutes.rowMember(agentId, routeId)) return "telegram";
      if (gmailRoutes.rowMember(agentId, routeId)) return "gmail";
      return null;
    },
    routesOf: {
      whatsapp: (agentId) => whatsappRoutes.routesOf(agentId),
      discord: (agentId) => discordRoutes.routesOf(agentId),
      telegram: (agentId) => telegramRoutes.routesOf(agentId),
      gmail: (agentId) => gmailRoutes.routesOf(agentId),
    },
  });
  turnEndWatch = createTurnEndWatch({
    agent: (agentId) => {
      const a = agentManager.getAgent(agentId);
      return a
        ? {
            id: a.id,
            name: a.name,
            roomId: a.roomId ?? null,
            turnMemberIds: a.turnMemberIds,
            pendingPrompt: a.pendingPrompt,
          }
        : null;
    },
    onTurnEnd: (agent) => webPushDelivery.onTurnEnd(agent),
    onPermissionWait: (agentId, wait) =>
      askRings.setPermissionWait(agentId, wait),
  });
}
