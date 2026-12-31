import { isSafeId, requireSafeId, type SafeId } from "./safe-id.ts";
import {
  dropBackendHold,
  flushRunning,
  hasBackendHold,
  holdQueue,
  newFlushState,
  queueHeld,
  releaseHold,
  type FlushRun,
} from "./queue-flush.ts";
import { isDeepStrictEqual } from "node:util";
import { noteLoopActivity } from "./event-loop-stall.ts";
import {
  hostFor,
  hostForEnv,
  memberHostConnected,
  memberRunnerAnswers,
  onMemberConnected,
} from "./member-hosts.ts";
import { agentStoreDir, sessionStoreDir } from "./engine-session-store.ts";
import { keepOnHost, prepareOnHost } from "./engine-session-host.ts";
import {
  agentCwdProblem,
  agentHome,
  cwdProblemSentence,
  memberFolderHost,
  resolveAgentCwd,
} from "./agent-folder.ts";
import {
  cwdInvalidText,
  folderAfterFailedTurn,
  namesFolderProblem,
} from "./failed-turn-folder.ts";
import { memberFolderHint } from "./member-folder-hint.ts";
import {
  LIMIT_RESUME_DELAY_MS,
  usageLimitStoppedText,
} from "./limit-resume.ts";
import type { AuditActor } from "../shared/audit.ts";
import type { AgentVoiceChange } from "../shared/voice.ts";
import type { PagerEntry, PagerSource } from "../shared/types.ts";
import type { PagerRaiseFields } from "./pager-compat.ts";
import { createTaskStore } from "./task-store.ts";
import {
  ClaudeSessionMissingError,
  claudeConfigRoot,
} from "./claude-session-root.ts";
import {
  BACKGROUND_HOLD_MS,
  ENGINE_TURN_GRACE_MS,
  IDLE_EVICT_MS,
  engineBusy,
  engineTurnAwaited,
  engineTurnHoldsRelease,
  ownToolCallOpen,
  prepareRelease,
} from "./idle-release.ts";
import {
  claudeConnectorGeneration,
  forgetClaudeEngineServers,
  recordClaudeConnectorsFromSession,
  recordClaudeEngineServers,
} from "./claude-connectors.ts";
import type {
  AgentBackendType,
  AgentChoiceInteraction,
  AgentChoiceInteractionKind,
  AgentInfo,
  AgentOutfit,
  AgentState,
  Attachment,
  BackendModelWire,
  BackgroundTask,
  EffortLevel,
  LogEntry,
  LogEntryMetadata,
  OfficeSettings,
  ProviderAccountWire,
  ProviderAccountProvider,
  QueuedMessage,
  QueuedMessageView,
  AskRef,
  RoomWire,
  UserRecord,
  SkillInfo,
  TaskItem,
  TopicState,
  UserRole,
} from "../shared/types.ts";
import {
  effortLevelsFor,
  familyDisplayLabel,
  effortLabelParam,
  generateRoomId,
  knownModelFamiliesFor,
  LOBBY_ROOM_ID,
} from "../shared/types.ts";
import { askReplyNote } from "./ask-wire.ts";
import {
  CALL_UNREAD_NOTE,
  formatPrefix,
  defuseFileMentions,
  defuseSenderLabels,
  isRepliesOnlyDevice,
  formatApiTokenName,
} from "../shared/identity.ts";
import { splitChatOnly } from "../shared/chat-only.ts";
import { errMessage } from "../shared/errors.ts";
import { isTopicSource } from "../shared/session-label.ts";
import {
  CONSUMER_DRAIN_TIMEOUT_MS,
  SessionManager,
  type DormantReason,
  type SessionManagerDeps,
} from "./session-manager.ts";
import {
  createSessionWake,
  joinWakeNotes,
  needsInterruptionMarker,
} from "./session-wake.ts";
import {
  isValidDesk,
  roomSlotCount,
  hasBackRoom,
  firstFreeBackSeat,
  BACK_ROOM_FULL_MESSAGE,
} from "../shared/desks.ts";
import {
  appendLog as appendLogToDisk,
  appendLogOrThrow as appendLogToDiskOrThrow,
  appendPreSessionLog,
  writePreSessionLog,
  prepareLogEntry,
  loadLog,
  loadLogWithAncestors,
  loadSessionsMap,
  loadAgents,
  listAgentSessions,
  agentHasSession,
  persistSessionTopic,
  persistSessionSummary,
  loadSessionSummaryState,
  persistSessionFork,
  persistSessionCwd,
  getSessionCwd,
  ensureSessionCwd,
  ensureSessionClaudeConfigDir,
  getSessionClaudeConfigDir,
  getSessionManager,
  stampSessionManagers,
  getSessionEngineConfig,
  stampSessionEngineConfig,
  backfillSessionEngineConfigs,
  recoverSessionsMap,
  sessionsMapUnreadable,
  type SessionEngineConfig,
  rollSessionUsageOnResume,
  setRestoredResumeCost,
  loadOfficeConfig,
  saveOfficeConfig,
  readEnvFile,
  loadAgentHistory,
  type AgentHistoryEntry,
  loadLimitResume,
  saveAgentHistory,
  type PersistedAgent,
  type Room,
  loadRecordTerminals,
} from "./persistence.ts";
import { starterOfItems } from "./usage-split.ts";
import {
  accumulateAgentUsage,
  accumulateTurnUsage,
  agentSplitTracker,
} from "./agent-usage-split.ts";
import { storedTopic } from "./stored-session-text.ts";
import { autocompleteCommands } from "./commands.ts";
import {
  areaRefusal,
  interactionAreaRefused,
  slashCommandAreaRefused,
} from "./command-areas.ts";
import {
  endLeftCommands,
  leftCommandsWork,
  LOST_TRIES,
  TRY_AGAIN_MS,
} from "./left-commands.ts";
import { LocalizedError, errorText } from "./localized-error.ts";
import { bootTicksNow, pause } from "./marked-process-end.ts";
import { english } from "./i18n.ts";
import {
  choiceCardFields,
  joinLogText,
  logParam,
  logTextFields,
  msg,
  msgN,
  renderLogText,
  type LogMessage,
  type LogPart,
  type ChoiceInput,
  type LogText,
} from "../shared/i18n/log-message.ts";
import {
  mergeSettingsNotice,
  renderSettingsNotice,
  type SettingsNoticeArm,
  type SettingsNoticeCause,
} from "./settings-notice.ts";
import { join, resolve } from "path";
import { STATE_ROOT } from "./config.ts";
import { fileLogSource } from "./log-source.ts";
import { TIERS } from "./log-search.ts";
import {
  SUMMARY_ROLLING_EVERY,
  createSessionSummarizer,
} from "./session-summary.ts";
import { statSync } from "fs";
import {
  validateCwd,
  cwdProblem,
  claudeSessionFileExistsOnHost,
  claudeSessionInterruptedByShutdown,
  moveClaudeSessionFileOnHost,
  diagnoseProcessExit,
} from "./cwd-utils.ts";
import {
  backendFailureMeta,
  deathCouldBeServerStop,
  humanizeBackendFailure,
  type BackendFailureText,
} from "./backend-failure-text.ts";
import { afterStopShows } from "./restart-wake.ts";
import { createStopHolds } from "./stop-holds.ts";
import { registerAgentManagerStop } from "./agent-manager-stops.ts";
import { buildSystemPrompt } from "./system-prompt.ts";
import { sessionIsolationForm } from "./process-isolation-state.ts";
import { agentMakesSchedules } from "./cron-agent-limits.ts";
import { memoryStore, type MemoryScopeRef } from "./memory-store.ts";
import { randomOutfit } from "../shared/outfit-options.ts";
import { officeAgentHost, type AgentHost } from "./agent-host.ts";
import {
  AgentMovingError,
  agentMovePhase,
  createAgentHostWork,
  memberHostWork,
  memberSwitchRunning,
  runForMember,
  notEnded,
  setAgentMovePhase,
  setMemberSwitchPhase,
} from "./agent-host-work.ts";
import { createEndingKills } from "./ending-kills.ts";
import { usageAccountKey } from "./usage-account.ts";
import type { BrowserResult } from "./browser-actions.ts";
import type { ComputerActResult } from "./computer-service.ts";
import {
  resolveEditorPath,
  openFile as openEditorFileImpl,
  saveFile as saveEditorFileImpl,
  type OpenFileResult,
  type SaveFileResult,
} from "./file-editor.ts";
import {
  discoverUserSkills,
  discoverPluginSkills,
  discoverSyncedSkills,
  discoverBundledSkills,
  deduplicateSkills,
  BUNDLED_SKILLS_DIR,
  type UserSkillRoot,
} from "./skills.ts";
import {
  agentUserSkillRoots,
  memberUserSkillRoots,
  claudeConfigDirOf,
  codexUserHomeOf,
  officeClaudeSourceRoot,
  officeCodexSourceRoot,
} from "./provider-skill-links.ts";
import {
  openTerminal as openTerminalImpl,
  getTerminalBuffer as getTerminalBufferImpl,
  readTerminal as readTerminalImpl,
  terminalInput as terminalInputImpl,
  terminalResize as terminalResizeImpl,
  closeTerminal as closeTerminalImpl,
  restartTerminal as restartTerminalImpl,
  terminalStatus as terminalStatusImpl,
  killSidecar,
  endTerminal,
  terminalEnv,
  type TerminalDeps,
} from "./terminal.ts";
import { startAskRunOn, type AskRunResult } from "./ask-command-runner.ts";
import {
  createCommandHandling,
  type CommandSender,
  type RunCommandResult,
} from "./command-handlers.ts";
import { createUsageReadings } from "./usage-readings.ts";
import { createAgentAuth, providerDisplayName } from "./agent-auth.ts";
import { openCodeDefaultModel } from "../shared/opencode-model.ts";
import { createSessionAccounts } from "./session-accounts.ts";
import { createAgentSkills } from "./agent-skills.ts";
import { measureStorageCached, type StorageRoots } from "./storage-usage.ts";
import { productionStorageRoots } from "./storage-roots.ts";
import { processStopLine, processStopNote } from "./process-stop-text.ts";
import { stopEndsEngine, type ProcessStop } from "./process-guard.ts";
import { pushStopArm, settleStopArm } from "./stop-notice-arms.ts";
import {
  AUTO_HANDOFF_FRESH_NOTICE,
  settingHandoffFreshNotice,
  captureLastReply,
  lastReplyNotice,
  autoHandoffCanArm,
  autoHandoffTokensOf,
  autoHandoffTrigger,
  persistedAgentSettings,
} from "./auto-handoff.ts";
import { redactLogEntry } from "./log-redaction.ts";
import { spawnTreeFields } from "./spawn-agent-limits.ts";
import { createHandoffAndWake } from "./handoff-and-wake.ts";
import { createMessageQueue, logRefsOf } from "./message-queue.ts";
import { createOfficePersistence } from "./office-persistence.ts";
import {
  createAgentFolderChange,
  reviveFolder,
} from "./agent-folder-change.ts";
import { createAgentRestore } from "./agent-restore.ts";
import { createAgentAffordances } from "./agent-affordances.ts";
import {
  OPENCODE_FALLBACK_RETRY_MS,
  type FallbackAccount,
  type FallbackProvider,
  type ProviderFallback,
} from "./provider-fallback.ts";
import {
  officeLoginSync as sharedOfficeLoginSync,
  type OfficeLoginSync,
} from "./office-login-sync.ts";
import {
  createOpenCodeFreeLimit,
  freeModelSignInCards,
  type OpenCodeFreeLimit,
} from "./opencode-free-limit.ts";
import { OpenCodeFreeLimitError } from "./backends/opencode/errors.ts";
import {
  OneShotUsageLimitError,
  oneShotRetryAt,
} from "./backends/one-shot-errors.ts";
import { effectiveProviderDirectory } from "./provider-folders.ts";
import {
  BackendNotConfiguredError,
  StoredSessionNotFoundError,
  BackendSignedOutError,
  ProviderCapacityError,
  ProviderNoAnswerError,
  AuthNeededError,
  SessionSwappedError,
  TurnSupersededError,
  freshTurnFlags,
  awaitsMemberAnswer,
  inMultiStepFlow,
  pendingPromptOf,
  type ManagedAgent,
  type AutoHandoffPhase,
  type SettingHandoffRequest,
  type AgentEvent,
  type EventHandler,
  type EnqueueResult,
  type UserSendAcceptance,
  type CancelQueuedResult,
  type SendNowResult,
  type AbortResult,
} from "./internal-types.ts";
import { getBackend as defaultResolveBackend } from "./backends/index.ts";
import { isClaudeCloudSelected } from "./backends/claude-install-check.ts";
import { removeClaudeSessionFiles } from "./backends/claude/engine-env.ts";
import { engineRunsAccessHere } from "./backends/access-here.ts";
import type {
  ApprovalDecision,
  Backend,
  BackendSession,
  CreateSessionOptions,
  NormalizedEvent,
  StoredSessionState,
} from "./backends/types.ts";
import type {
  EffectiveProviderAccountTarget,
  ProviderAccountReadOptions,
} from "./provider-account-manager.ts";
import {
  accessGrantOf,
  agentAccessOf,
  belowStandard,
  grantAt,
  stopIncludes,
  type AgentAccess,
  type AgentAccessGrant,
} from "../shared/agent-access.ts";
import type { ApiTokenLimits } from "../shared/api-token-limits.ts";
import { OfficeState } from "../shared/office-state.ts";
import {
  buildEnvForUserId,
  engineEnvOptions,
  limitedClaudeFamiliesForUserId,
  claudeFamilyModelsForUserId,
  environmentSourceKeyForUserId,
  environmentSourceRevisionForUserId,
  legacyEnvironmentSourceKeyForUserId,
  setOfficeEnvFileProvider,
  timeZoneForUserId,
} from "./env-loader.ts";
import { localTimeZone, validTimeZone } from "../shared/time-zone.ts";
import {
  migrateProfileKeysOnce,
  profileKeyForOwner,
} from "./opencode-profile-keys.ts";
import { stopOpenCodeServers } from "./backends/opencode/supervisor.ts";
import { openCodeProfileKey } from "./backends/opencode/access.ts";
import { setMemberMoveWiring, type MemberHeld } from "./member-user-admin.ts";
import type { AgentHostChange } from "./agent-host-move.ts";
import type { MemberMoveAgent } from "./member-move.ts";
import { openCodeProfilePaths } from "./backends/opencode/profile-paths.ts";
import type { SecretSetChange } from "./secret-proxy/runtime.ts";

import {
  mintAgentToken,
  revokeAgentToken,
  getAgentTokenRaw,
} from "./identity/tokens.ts";
import { assertMemberOpen, memberClosed } from "./member-removal.ts";
import { getUserById, getUserByName, listUsers } from "./users.ts";
import { managerOf } from "./agent-system-prompt.ts";
// Backend-option validators live in agent-validators.ts so cron handlers can
// share them. UI shouldn't send mismatched values, but a stale tab or hand-
// crafted client could; each validator falls back to a safe default when the
// value is outside the backend's allowlist.
import {
  validatePermissionMode,
  validateModelFamily,
  validateCodexSandbox,
  validateEffort,
  resolveAgentEngineSettings,
} from "./agent-validators.ts";
import {
  configureAgentTurn,
  runAgentTurn,
  stripOutboundEnvelope,
  CONTEXT_NOTICE_SAMPLE_WAIT_MS,
  formatMemoryNotice,
} from "./agent-turn.ts";
import {
  billingAccountFor,
  directInputCapped,
  managerCapped,
  memberUsageCap,
  UsageCapError,
  usageCapText,
  usageHeadsUpText,
  type BillingAccount,
} from "./member-usage-cap.ts";
import {
  permissionCardInput,
  permissionInputSummary,
} from "./permission-audit.ts";
import { stripAttachmentNotices } from "./attachment-prompt.ts";
import {
  editLogUserText,
  locateEditTarget,
  type EditBackendUser,
  type EditLogUser,
} from "./edit-target.ts";
import { FAILED_EDIT_TEXT_KEY } from "../shared/failed-edit.ts";
import { createUserSendDedupe } from "./user-send-dedupe.ts";
import type { RefusedFreeModelReplacer } from "./welcome-opencode-model.ts";
import { memberPackOf } from "./identity/member-pack.ts";
import {
  landingStop,
  type AccessMoveDown,
  type CeilingAgent,
  type CeilingClamp,
} from "./member-ceiling.ts";
import { agentStopRefusal, stopName } from "./identity/agent-fit.ts";
import { managerRoomsOf } from "../shared/pack-fit.ts";
import {
  assertSameAgentHost,
  hasMemberOsUser,
  sameAgentHost,
} from "./member-os-users.ts";
import {
  createDeliveryTracker,
  type TurnEnd,
} from "./messaging/delivery-tracker.ts";
import type { MessageLog, QueueWait } from "./messaging/message-log.ts";
import type { AgentStuck } from "../shared/message-log.ts";
import { officeFolderTaken } from "./office-folder-rule.ts";
import {
  FOLDER_RULES_UNCHECKED,
  folderText,
  isFolderFailure,
  type FolderAnswer,
  type FolderFailure,
} from "./policy/folders.ts";
import { serverStopping } from "./server-stop.ts";
import {
  bindUnsavedSessionId,
  clearUnsavedDeliveryOnTurnEnd,
  renameUnsavedInput,
  recordUnsavedDelivery,
  removeStoppedSend,
  namelessUnsaved,
  unsettledUnsaved,
} from "./unsaved-delivery.ts";
import {
  cutBeforeTurn,
  openSend,
  queueGoesFirst,
  sendToCut,
  stampInterrupt,
  untakenSendsSettled,
  type UntakenSend,
} from "./untaken-send.ts";
// AgentManager was a singleton function-module (module-level officeState /
// eventHandler / agents map + exported functions). It is now an instantiable
// unit: createAgentManager(deps) owns its collaborators; the production wiring
// lives in createProductionAgentManager() at the bottom of this file. Tests
// inject a FakeBackend resolver, a capturing event sink, and a fresh
// OfficeState + persisted-agent snapshot for isolation.

// The OpenCode models an agent's manager can use, in the agent's folder
// (discovery). Rejects when discovery fails or times out.
export type OpenCodeModelLister = (
  agent: Readonly<AgentInfo>,
) => Promise<BackendModelWire[]>;

// A page raise, as the office attaches it (a paged ask, task 74e8fc07).
export interface PageRaiser {
  raise(input: {
    source: PagerSource;
    targetUserId: string;
    fields: PagerRaiseFields;
  }):
    | { outcome: "created" | "updated"; entry: PagerEntry }
    | { outcome: "too_many" };
}

// A spawn below standard: the new agent's stop and pack, and the checks that
// may refuse it (the engine, the folder rules). spawn runs the checks with no
// await before the agent joins the office, so two spawns cannot both pass.
export interface SpawnAccess {
  grant: AgentAccessGrant;
  // The refusal for an agent named `name` at `resolvedCwd`, else null.
  refusal(name: string, resolvedCwd: string): SpawnAccessRefusal | null;
}

// A policy core failure of the folder rules (server/policy/folders.ts) is
// its code with FOLDER_RULES_UNCHECKED; a route answers it with a 500.
export interface SpawnAccessRefusal {
  refused:
    "engine_below_standard" | "folder_not_allowed" | FolderFailure["failure"];
  message: string;
}

// Thrown by spawn when SpawnAccess.refusal refuses: no agent was made.
export class SpawnAccessRefusedError extends Error {
  constructor(readonly refusal: SpawnAccessRefusal) {
    super(refusal.message);
  }
}

export interface ManagerDeps {
  // Backend resolver (production: getBackend). The ~16 body call sites flow
  // through this, making FakeBackend injectable into the orchestrator.
  resolveBackend: (agentType: AgentBackendType) => Backend;
  // Office / rooms / tasks state. The caller seeds rooms synchronously so
  // getRooms() returns real persisted ids before the async restoreAgents()
  // completes (auth.ts's snapshot provider depends on this).
  officeState: OfficeState;
  // The persisted rooms+agents snapshot (Room[] - each room carries its agents)
  // used by restoreAgents(). Production loads agents.json ONCE and seeds
  // officeState rooms from this same array, so boot reads it exactly once and
  // the auth snapshot sees what restore uses.
  initialRooms: Room[];
  // Event sink. Optional at construction (default noop); isomux-office.ts registers the
  // real WS-broadcast sink via onEvent() AFTER construction, because that
  // closure references broadcast helpers defined later in isomux-office.ts.
  eventSink?: EventHandler;
  // An access stop or pack changed, by any path: an action ask may be done.
  // Never throws (the office's listener catches).
  onAccessChanged?: () => void;
  // An agent was killed, or its manager, access stop or room changed, by any
  // path: a messaging route to it may stop fitting. Runs after the change, so
  // getAgent shows the new state. A throw is caught.
  onAgentFitChanged?: (agentId: string) => void;
  // The office's room access rule and lobby test (isomux-office.ts). Without
  // them no user reaches any room.
  canAccess?: (user: UserRecord, roomId: string) => boolean;
  isLobbyRoom?: (roomId: string) => boolean;
  // The owner of the registered app `name` (server/app-registry.ts), or null.
  appOwnerUserId?: (name: string) => string | null;
  claudeAuthCheckTimeoutMs?: number;
  // Wait before an MCP status read that saw "pending" reads again.
  connectorRereadMs?: number;
  listProviderAccounts?: (
    userId: string,
    options?: ProviderAccountReadOptions,
  ) => Promise<ProviderAccountWire[]>;
  effectiveProviderAccountTarget?: (
    userId: string,
    provider: ProviderAccountProvider,
  ) => EffectiveProviderAccountTarget;
  // Defaults to the live user records.
  findUser?: (
    person: { userId: string } | { username: string },
  ) => { id: string; role: UserRole } | undefined;
  runBrowserAction?: (
    agentId: string,
    body: unknown,
    memberId: string | null,
  ) => Promise<BrowserResult>;
  // Computer use (server/computer-service.ts): an action on a computer the
  // agent's manager paired.
  runComputerAction?: (
    member: string,
    agent: { id: string; name: string },
    body: unknown,
  ) => Promise<ComputerActResult>;
  // Production supplies the box provider homes. Tests omit this field so
  // fixtures never read the real member home.
  providerSkillSourceRoots?: { claude: string; codex: string };
  // The bundled skills the member skill folders link (default
  // BUNDLED_SKILLS_DIR).
  bundledSkillsDir?: string;
  // The total time the boot gives the pending OpenCode profile moves
  // (server/opencode-profile-keys.ts). Defaults to 60 s; moves left when it
  // expires stay pending for the next boot.
  profileKeyMoveLimitMs?: number;
  // The roots /isomux-storage measures. Production supplies
  // productionStorageRoots. Tests omit this field: the state root alone is
  // measured, and no host backup or snapshot dir is read.
  storageRoots?: () => StorageRoots;
  // The clock and timers of the resume after a usage limit
  // (server/limit-resume.ts). Defaults to the real ones; tests move time.
  limitResumeClock?: LimitResumeClock;
  // The office switch for the resume after a usage limit. Defaults to
  // loadLimitResume (office-config.json); tests inject it.
  limitResumeEnabled?: () => boolean;
  // OpenCode's free usage limit, office-wide (server/opencode-free-limit.ts).
  // Defaults to one on limitResumeClock.
  openCodeFreeLimit?: OpenCodeFreeLimit;
  // The clock and timers of the wake after a server restart
  // (server/restart-wake.ts). Defaults to the real ones; tests move time.
  restartWakeClock?: LimitResumeClock;
  // Where the record of turns in flight lives (default
  // ~/.isomux/turns-in-flight.json). A test that checks the record gives its
  // offices a file of their own, so no other manager that runs writes it.
  turnsInFlightFile?: string;
  // How long a flush waits for the turn the engine starts after background
  // work ended (default ENGINE_TURN_GRACE_MS). Tests shorten it.
  engineTurnGraceMs?: number;
  // Whether the server is stopping (server/server-stop.ts). Defaults to the
  // real one; tests set it.
  serverStopping?: () => boolean;
  // The fallback switch and state (server/provider-fallback.ts). Defaults to
  // providerFallback().
  providerFallback?: ProviderFallback;
  // The office sign-in a member's agents fall back to, or null when the
  // office has none for the provider. Defaults to the office env and the
  // engine's sign-in check; tests inject it.
  fallbackOfficeAccount?: (
    provider: FallbackProvider,
  ) => FallbackAccount | null;
  // The office sign-in in isolated members' own space
  // (server/office-login-sync.ts). Defaults to the office's; tests inject it.
  officeLoginSync?: OfficeLoginSync;
  // The message log (server/messaging/message-log.ts). Without one, no
  // delivery is recorded.
  messageLog?: Pick<MessageLog, "settle" | "settleAtBoot">;
}

export interface LimitResumeClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

// The access slider field of an agent record, written only when set, so a
// record from before the slider round-trips unchanged.
function accessFields(src: { access?: AgentAccess }): {
  access?: AgentAccess;
} {
  return src.access ? { access: src.access } : {};
}

function backendSessionHasFixedCwd(agentType: AgentInfo["agentType"]): boolean {
  return agentType === "codex" || agentType === "opencode";
}

// Public surface of an AgentManager instance, derived from the explicitly
// assembled return object below. (See handoff note re: ReturnType vs a
// hand-written interface.)
export type AgentManager = ReturnType<typeof createAgentManager>;

// What an agent_outbound entry records beside the text. messageId is the
// recipient's queue id; the scheduled fields tie a fired scheduled message to
// the schedule the sender made earlier.
export interface AgentOutboundExtra {
  messageId?: string;
  scheduledMessageId?: string;
  scheduledFor?: number;
}

type PermissionOption = {
  kind: ApprovalDecision["kind"];
  label: string | LogMessage;
};

export function permissionOptions(
  allowPersistentLabel?: string,
  allowPrefixLabel?: string,
): PermissionOption[] {
  // Keep the broad prefix allow after Deny. A habitual reply must not become
  // the broadest permission when a backend offers a different set of choices.
  // Building this list once also lets requests without a persistent choice
  // start at 1 without giving render and resolution separate number tables.
  const options: PermissionOption[] = [];
  if (allowPersistentLabel)
    options.push({ kind: "allow_persistent", label: allowPersistentLabel });
  options.push({
    kind: "allow_once",
    label: msg("choices.permission.allowOnce"),
  });
  options.push({ kind: "deny", label: msg("choices.permission.deny") });
  if (allowPrefixLabel)
    options.push({
      kind: "allow_prefix",
      label: msg("choices.permission.allowPrefix", {
        prefix: allowPrefixLabel,
      }),
    });
  return options;
}

export function permissionInteractionChoices(
  allowPersistentLabel?: string,
  allowPrefixLabel?: string,
): ChoiceInput[] {
  return permissionOptions(allowPersistentLabel, allowPrefixLabel).map(
    (option, index) => ({
      value: String(index + 1),
      label: option.label,
    }),
  );
}

export function resolvePermissionReply(
  trimmed: string,
  options: PermissionOption[],
): ApprovalDecision | null {
  const match = /^([1-9]\d*)(?:\s+(\S.*))?$/.exec(trimmed);
  if (!match) return null;
  const option = options[Number(match[1]) - 1];
  if (!option) return null;
  if (option.kind === "allow_prefix") {
    return {
      kind: "allow_prefix",
      ...(match[2] ? { prefixText: match[2].trim() } : {}),
    };
  }
  if (match[2]) return null;
  return { kind: option.kind };
}

// The typed-reply fallback of a permission card, as one text with a line per
// row.
export function permissionPromptLines(request: {
  toolName: string;
  title?: string;
  description?: string;
  allowPersistentLabel?: string;
  allowPrefixLabel?: string;
  allowPrefixExample?: string;
}): LogPart[] {
  // A title and a description supplied by the backend stay as delivered; only
  // the fallback and the wrapper are Isomux's own words.
  const title: LogText =
    request.title ??
    msg("choices.permission.title", { tool: request.toolName });
  const lines: LogText[] = [joinLogText(["**", title, "**"])];
  if (request.description) lines.push(request.description);
  lines.push("", msg("choices.permission.reply"));
  const options = permissionOptions(
    request.allowPersistentLabel,
    request.allowPrefixLabel,
  );
  for (const [index, option] of options.entries()) {
    lines.push(joinLogText([`  ${index + 1}. `, option.label]));
    if (option.kind === "allow_prefix" && request.allowPrefixExample) {
      lines.push(
        joinLogText([
          "     ",
          msg("choices.permission.prefixHint", {
            // `<prefix>` is a code fragment: inside a catalog value it would
            // parse as an unclosed rich-text tag (ruling 19).
            replySpec: `${index + 1} <prefix>`,
            index: index + 1,
            example: request.allowPrefixExample,
          }),
        ]),
      );
    }
  }
  lines.push("", msg("choices.permission.denyByMessage"));
  return joinLogText(lines, "\n");
}

// Notes Isomux puts before messages it delivers into or across a busy turn
// (internal-docs/steer-delivery-design.md). The interrupt notes replace the
// "queued while you were processing" note when a send-now cut the turn: the
// backend reports the cut tool call as rejected by the user, and the receiver
// must not read that as a human decision.
export const AGENT_INTERRUPT_NOTE =
  "[Isomux: another agent interrupted your turn to deliver this. Any rejection or interruption text just before it came from that interruption, not from an office member. A tool call cut short may have done partial work: check its effects before you continue.]";
// An agent's abort delivers no message to carry the note above, so the
// target's next turn carries this one instead (runAgentTurn's stop-notice).
export const AGENT_STOP_NOTE =
  "[Isomux: another agent stopped your previous turn. Any rejection or interruption text at the end of that turn came from that stop, not from an office member. A tool call cut short may have done partial work: check its effects before you continue.]";
// The backend stopped the turn itself (turn_completed.backendStopped): the
// engine may tell the model the user interrupted it.
export const BACKEND_STOP_NOTE =
  "[Isomux: Isomux stopped your previous turn. Any rejection or interruption text at the end of that turn came from that stop, not from an office member. A tool call cut short may have done partial work: check its effects before you continue.]";
export const MEMBER_INTERRUPT_NOTE =
  "[Isomux: a member interrupted your turn to deliver this. A tool call cut short may have done partial work: check its effects before you continue.]";
// The member spoke on while the turn that had their first words had run no
// tool (a call, task d49f6630).
export const CALL_WORDS_NOTE =
  "[Isomux: these words came while you worked on the message before, and stopped that turn. At most a part of its answer was read out: answer that message too.]";
// Messages a conversation change carried to the next session (QueuedMessage.
// carried) were written for the context before it.
export const CARRIED_NOTE_ONE =
  "[Note: this message was sent before a conversation change, so it may refer to context you do not have.]";
export const CARRIED_NOTE_OTHER =
  "[Note: these messages were sent before a conversation change, so they may refer to context you do not have.]";
export { TOOL_BOUNDARY_NOTE } from "./message-queue.ts";
export { CALL_UNREAD_NOTE };

export function createAgentManager(deps: ManagerDeps) {
  const getBackend = deps.resolveBackend;
  const findUser =
    deps.findUser ??
    ((person: { userId: string } | { username: string }) =>
      "userId" in person
        ? getUserById(person.userId)
        : getUserByName(person.username));
  const officeState = deps.officeState;
  const taskStore = createTaskStore();
  officeState.beforeTaskChange = taskStore.change;
  // The one manager write of a host move (setManager with a hostChange)
  // may cross hosts: set just around that synchronous write, for its from
  // and to only.
  let hostChangeAllowed: { from: string | null; to: string } | null = null;
  officeState.beforeManagerChange = (from, to) => {
    if (
      hostChangeAllowed &&
      hostChangeAllowed.from === from &&
      hostChangeAllowed.to === to
    )
      return;
    assertSameAgentHost(from, to);
  };
  const initialLoadedAgents = deps.initialRooms;
  const runBrowserAction =
    deps.runBrowserAction ??
    (async (): Promise<BrowserResult> => ({
      ok: false,
      status: 500,
      code: "browser_not_paired",
      error: "No Chrome browser is paired",
    }));
  const runComputerAction =
    deps.runComputerAction ??
    (async (): Promise<ComputerActResult> => ({
      ok: false,
      status: 409,
      code: "no_computer",
      error: "Computer use is not available in this office.",
    }));
  let lobbySeedPending = initialLoadedAgents.some(
    (room) => room.id === LOBBY_ROOM_ID && room.defaultAgentPending === true,
  );

  // flushQueue's wait for an in-flight sample that may arm the automatic
  // handoff; the same bound as the context notice's.
  let sampleWaitMs = CONTEXT_NOTICE_SAMPLE_WAIT_MS;
  // Flushes that reached the automatic-handoff gate, per agent (tests only).
  const autoHandoffGateHits = new Map<string, number>();
  // Test-only count of flush starts per agent (_testFlushRuns).
  const flushRuns = new Map<string, number>();
  // Wire the turn runner to agent-manager's module-private pieces. Called once
  // at boot from server/isomux-office.ts.
  function configureAgentTurnDeps(
    contextNoticeSampleWaitMs = CONTEXT_NOTICE_SAMPLE_WAIT_MS,
  ): void {
    sampleWaitMs = contextNoticeSampleWaitMs;
    configureAgentTurn({
      beginTurn,
      createTurnDeferred: (managed) =>
        managed.sessionManager.createTurnDeferred(),
      signedOutProvider: (managed) => signedOutProvider(managed),
      contextNoticeSampleWaitMs,
      noteUntakenBackground: (managed) => noteUntakenBackground(managed),
      renderSettingsNotice: (managed, arm) =>
        renderLogText(english, settingsNoticeText(managed, arm)),
      // metadata.notice makes the chat show it as a system message even
      // though it spans several lines (LogEntryCard's system case).
      logSettingsNotice: (managed, arm) =>
        addLogEntry(
          managed.info.id,
          "system",
          settingsNoticeText(managed, arm),
          { notice: "settings" },
        ),
      logUsageHeadsUp,
      recordUnsavedDelivery: (managed, items, persist, inputId) => {
        if (recordUnsavedDelivery(managed, items, inputId) && persist)
          persistQueueState(managed.info.id, managed);
      },
    });
  }

  // Resolve the stable userId for a persisted agent. New agents carry both
  // userId and the manager name at spawn time; legacy records had only the
  // name, so we look up the user by name on load and bake the id in. If no
  // user matches the snapshot (deleted, renamed, etc.), the agent runs unowned
  // (env selection returns no per-user env).
  function resolveAgentUserId(
    p: Pick<PersistedAgent, "userId" | "manager" | "name">,
  ): string | null {
    if (typeof p.userId === "string" && p.userId) return p.userId;
    if (!p.manager) return null;
    const owner = getUserByName(p.manager);
    if (!owner) {
      console.log(
        `[migration] agent "${p.name}" (manager="${p.manager}") has no matching user record; running unowned`,
      );
      return null;
    }
    return owner.id;
  }

  // Build the metadata blob attached to a user_message log entry. Carries
  // username + device so display helpers can reconstruct `[Nil (Phone)]`. Old
  // log entries written before the device split lack the device key - readers
  // fall through to plain `[Nil]`.
  function buildUserMeta(
    username?: string,
    device?: string,
    call?: boolean,
    callHeard?: string,
  ): Record<string, unknown> | undefined {
    if (!username && !device && !call) return undefined;
    const meta: Record<string, unknown> = {};
    if (username) meta.username = username;
    if (device) meta.device = device;
    if (call) meta.call = true;
    // An edit finds the message by the label that the agent got.
    if (call && callHeard !== undefined) meta.callHeard = callHeard;
    return meta;
  }

  const agents = new Map<string, ManagedAgent>();
  // The keep in flight per agent (keepEngineSession), and the agents whose
  // last keep failed (logged once).
  const engineSessionKeeps = new Map<string, Promise<unknown>>();
  const engineSessionKeepFailed = new Set<string>();

  // The pack rule's reply right (server/identity/agent-fit.ts): agent
  // `writerId`'s message reached agent `receiverId`.
  function recordHeardFrom(receiverId: string, writerId: string): void {
    const receiver = agents.get(receiverId);
    if (!receiver || !agents.has(writerId)) return;
    if (receiver.heardFrom?.has(writerId)) return;
    (receiver.heardFrom ??= new Set()).add(writerId);
    persistAll();
  }

  function agentHeardFrom(receiverId: string, writerId: string): boolean {
    return agents.get(receiverId)?.heardFrom?.has(writerId) ?? false;
  }

  // The live agents that wrote to `receiverId`, with their current names.
  function agentWriters(receiverId: string): { id: string; name: string }[] {
    const writers: { id: string; name: string }[] = [];
    for (const id of agents.get(receiverId)?.heardFrom ?? []) {
      const writer = agents.get(id);
      if (writer) writers.push({ id, name: writer.info.name });
    }
    return writers;
  }

  // The same right for a member's session: agent `agentId` opened an ask to
  // member `userId`. Kept on the agent, so a kill drops it.
  function recordMemberHeardFrom(userId: string, agentId: string): void {
    const agent = agents.get(agentId);
    if (!agent || agent.heardFromMembers?.has(userId)) return;
    (agent.heardFromMembers ??= new Set()).add(userId);
    persistAll();
  }

  function memberHeardFrom(userId: string, agentId: string): boolean {
    return agents.get(agentId)?.heardFromMembers?.has(userId) ?? false;
  }

  // A killed agent leaves every pair it is in.
  function forgetHeardFrom(agentId: string): void {
    for (const managed of agents.values()) managed.heardFrom?.delete(agentId);
  }

  // An app sender's owner at delivery. A damaged registry answers no owner:
  // the receiver then gets the notice that the sender's manager cannot see
  // its room, the safe side.
  function appOwnerUserId(name: string): string | null {
    try {
      return deps.appOwnerUserId?.(name) ?? null;
    } catch {
      return null;
    }
  }

  // What the message log says of the deliveries that the agents' turns took.
  const messageLog = deps.messageLog;
  const deliveries = createDeliveryTracker({
    log: { settle: (refs, outcome) => messageLog?.settle(refs, outcome) },
    goesOn: (agentId) => {
      const managed = agents.get(agentId);
      return (
        !!managed &&
        (managed.limitResumeAt !== null ||
          managed.sessionManager.pendingTurn !== null ||
          managed.messageQueue.length > 0)
      );
    },
    stopping: () => isServerStopping(),
  });

  // The message queue (server/message-queue.ts). Built right after `agents`,
  // before the factories below that take its functions.
  const {
    queuedItemText,
    senderMeta,
    logDeliveredItems,
    drainQueueItems,
    dropQueuedContinues,
    liveClaimed,
    unclaimedQueue,
    takeToolBoundaryMessage,
    pushBoundarySteer,
    onSteerDelivered,
    drainBoundaryClaim,
    emitQueueUpdate,
    pruneQueueRecords,
    stopQueuePersisting,
    persistQueueStateThrow,
    persistQueueState,
    removeQueueRecord,
    readPersistedQueueRecord,
    queueKeyDelivered,
    requeueUnsavedDelivery,
    endUnsavedConversation,
    requeueSwappedSend,
    requeueDirectSend,
    closeSend,
    reconcileUnsavedDelivery,
    generateQueuedId,
    isQueueIdleState,
    steerRateLimited,
    enqueueMessage,
  } = createMessageQueue({
    agents,
    deliveries,
    timeZoneOf: (agentId) => {
      const managed = agents.get(agentId);
      return managed ? agentTimeZone(managed) : localTimeZone();
    },
    getBackend,
    emit,
    addLogEntry,
    buildUserMeta,
    getCurrentSessionId,
    maybeFillTopic,
    resumeIdOrDrop,
    enqueueCapRefusal,
    requestFlush,
    sendNow,
    releaseBackendHold,
    claimAutoResume,
    recordHeardFrom,
    memberPackOf: (userId) => memberPackOf(userId, getUserById),
    killedSenderIdentity: (agentId) => killedAgentTokenIdentity(agentId),
    managerRoomsOf: (userId) =>
      managerRoomsOf(userId ? getUserById(userId) : null),
    senderMemberReachesRoom: (sender, roomId) => {
      const userId =
        sender.kind === "agent"
          ? (agents.get(sender.agentId)?.info.userId ??
            killedAgentManagerUserId(sender.agentId))
          : appOwnerUserId(sender.appName);
      const user = userId ? getUserById(userId) : undefined;
      return !!user && (deps.canAccess?.(user, roomId) ?? false);
    },
    settleClock: () => deathClock,
  });
  // What runs for each agent on its host (agent-host-work.ts).
  const hostWork = createAgentHostWork(
    (agentId) => agents.get(agentId)?.info.userId,
  );
  // The office MCP servers of each agent and the chat affordances
  // (server/agent-affordances.ts). Built right after the message queue, its
  // last dep, before the factories below that take its functions.
  const {
    officeMcpServerFor,
    folderFilesServerFor,
    officeToolsFor,
    agentMcpServers,
    mcpWaitOf,
    tokenUserIdFor,
    emitAgentEditRequest,
    emitAgentTerminalCommand,
    emitAgentEndCall,
    emitAgentSecretRequestSettled,
    emitAgentSudoRequestReport,
    emitAgentAskRunReport,
    emitAgentDeniedCommandRun,
    emitAgentStepAskDone,
    emitAgentComputerPromptReport,
    copyAskReadFile,
    emitAgentReadFile,
    emitAgentPreviewUrl,
    runAgentBrowserAction,
    runAgentComputerAction,
    emitAgentDiff,
  } = createAgentAffordances({
    agents,
    addLogEntry,
    agentLogs: getAgentLogs,
    prepareEnqueue,
    enqueueMessage,
    runBrowserAction,
    runComputerAction,
    hostWork,
  });
  // Rooms and desks, the manifest, agents.json and agent-history.json, and the
  // killed-agent roster (server/office-persistence.ts). Built as early as its
  // deps exist, before the factories below that take persistAll.
  const {
    swapDesks,
    createRoom,
    closeRoom,
    renameRoom,
    setRoomPet,
    setRoomSkin,
    setRoomDecor,
    setRoomCwd,
    moveAgent,
    placeAgent,
    getAllAgents,
    getUsageReportData,
    updateManifest,
    pendingPrompt,
    inFlightTurnForLogs,
    getManifest,
    persistAll,
    stopPersisting,
    buildKilledAgentSummary,
    getKilledAgentSummaries,
    getKilledAgentSummariesForManager,
    getKilledAgentIds,
    killedAgentManagerUserId,
    killedAgentLastRoomId,
    agentKnown,
    killedAgentGrant,
    killedAgentCeilingRecord,
    killedAgentTokenIdentity,
    killedAgentScheduleLimits,
    getAgent,
    agentIdsOfUser,
    agentIds,
  } = createOfficePersistence({
    agents,
    officeState,
    emit,
    isLobbySeedPending: () => lobbySeedPending,
    globalRoomIndexOf,
    liveAgentRoom,
    unclaimedQueue,
    accessFields,
  });
  // Context and subscription readings (server/usage-readings.ts). Built right
  // after `agents` and the message queue so no construction-time call can
  // meet it uninitialized.
  const {
    resetContextUsage,
    invalidateContextMeasurement,
    maybeEmitUiContextNotice,
    refreshContextUsage,
    resetSubscriptionUsage,
    repickSubscriptionWindow,
    syncUsageKey,
    forgetIdleAccount,
    providerAccountChanged: readingsAccountChanged,
    refreshSubscriptionUsage,
    getAgentSubscriptionUsage,
    getAgentContextUsage,
    refreshSignIn,
    agentUsageAccounts,
  } = createUsageReadings({
    agents,
    officeState,
    emit,
    armMemoryNotice,
    // Arrow: createSessionAccounts, built below, returns it.
    signInOf: (managed) => signInOf(managed),
    authOf: (managed) => authOf(managed),
    nextAccountDir: (managed) => nextAccountDir(managed),
    nextAccountStamp: (managed) => nextAccountStamp(managed),
    // Arrows, not shorthand: createHandoffAndWake, built below, returns
    // them, and a shorthand would read them before they exist.
    dropLimitResume: (agentId, managed) => dropLimitResume(agentId, managed),
    deliveriesConversationEnded: (agentId) =>
      deliveries.conversationEnded(agentId),
    forgetOwedRestartWake: (agentId) => forgetOwedRestartWake(agentId),
    evaluateAutoHandoff: (managed, turnStatus) =>
      evaluateAutoHandoff(managed, turnStatus),
    emitEphemeralLog,
    signInChanged: (agentId, managed) => signInChanged(agentId, managed),
  });
  // Auth-error checks and sign-in notices (server/agent-auth.ts). Built as
  // early as its deps exist, for the same reason.
  const {
    detectAgentAuthError,
    signedOutProvider,
    agentIsKnownUnauthenticated,
    agentLoginInstructions,
    emitLoginInstructions,
    emitDetectedAuthInstructions,
    emitLogoutAffordance,
    emitAlreadySignedInAffordance,
    flushPendingFreshRecoveryNotice,
    surfaceBackendNotConfigured,
  } = createAgentAuth({
    agents,
    getBackend,
    findUser,
    addLogEntry,
    updateState,
    emitAgentTerminalCommand,
    listProviderAccounts: deps.listProviderAccounts,
    effectiveProviderAccountTarget: deps.effectiveProviderAccountTarget,
    claudeAuthCheckTimeoutMs: deps.claudeAuthCheckTimeoutMs,
    officeLoginSync: () => deps.officeLoginSync ?? sharedOfficeLoginSync(),
  });
  // The clock of the limit-resume timers, built before createSessionAccounts,
  // which reads it.
  const limitResumeClock: LimitResumeClock = deps.limitResumeClock ?? {
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (handle) =>
      clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
  const limitResumeEnabled = deps.limitResumeEnabled ?? loadLimitResume;
  const openCodeFreeLimit =
    deps.openCodeFreeLimit ?? createOpenCodeFreeLimit(limitResumeClock);
  // A member's /handoff, the automatic handoff, limit resume and restart
  // wake (server/handoff-and-wake.ts). Built as early as its deps exist.
  const {
    requestHandoff,
    handoffWaiting,
    cancelWaitingHandoff,
    handoffInProgress,
    evaluateAutoHandoff,
    armAutoHandoffFromEdit,
    armLimitResume,
    dropLimitResume,
    dropAllLimitResumes,
    stopLimitResumeRetries,
    stopTurnRecordWrites,
    restoreLimitResume,
    recordTurnStart,
    scheduleTurnRecordClear,
    forgetTurnRecord,
    forgetOwedRestartWake,
    noteTurnStopped,
    restartWakeWaits,
    restoreRestartWakes,
    startAutoHandoffBrief,
    autoHandoffLine,
  } = createHandoffAndWake({
    agents,
    checkDeliveries: (agentId) => deliveries.check(agentId),
    limitResumeClock,
    limitResumeEnabled,
    maybeEmitUiContextNotice,
    emitEphemeralLog,
    addLogEntry,
    pickAutoResumeSessionId,
    signedOutProvider,
    resumeIdOrDrop,
    claimAutoResume,
    releaseBackendHold,
    requestFlush,
    persistAll,
    getAgentDisplay,
    enqueueMessage,
    persistQueueState,
    memberIdsOf,
    ownedTurnFailure,
    handoffBody,
    isQueueIdleState,
    captureCarriedReply,
    lastLogEntryId: (agentId) => logCache.get(agentId)?.at(-1)?.id,
    turnsInFlightFile: deps.turnsInFlightFile,
    restartWakeClock: deps.restartWakeClock,
    serverStopping: deps.serverStopping,
  });
  // Session environment and the fallback to the office sign-in
  // (server/session-accounts.ts). Built as early as its deps exist.
  const {
    buildSessionEnv,
    oneShotEnv,
    fallbackState,
    officeWanted,
    alignAccount,
    signInOf,
    authOf,
    nextAccountDir,
    nextAccountStamp,
    fallbackStop,
    scheduleFallback,
    queueFallbackContinue,
    refreshLimitedClaudeFamilies,
    prepareOfficeLogin,
    officeAuthFor,
    officeClaudeMembers,
  } = createSessionAccounts({
    agents,
    refreshSignIn,
    syncUsageKey,
    officeState,
    emit,
    addLogEntry,
    persistAll,
    getBackend,
    createSession,
    resumeIdOrDrop,
    getAgentDisplay,
    enqueueMessage,
    agentMcpServers,
    // Arrows, not shorthand: createAgentSkills, built just below, returns
    // both, and a shorthand would read them before they exist.
    buildOpenCodeLaunchEnvironmentForUserId: (userId) =>
      buildOpenCodeLaunchEnvironmentForUserId(userId),
    openCodeEnvironmentRevisionForUserId: (userId) =>
      openCodeEnvironmentRevisionForUserId(userId),
    limitResumeClock,
    limitResumeEnabled,
    providerFallback: deps.providerFallback,
    fallbackOfficeAccount: deps.fallbackOfficeAccount,
    officeLoginSync: () => deps.officeLoginSync ?? sharedOfficeLoginSync(),
    noteSwitchRelease: (managed, reason) => noteSwitchRelease(managed, reason),
  });
  // The wake of a released session (server/session-wake.ts).
  const sessionWake = createSessionWake({
    agent: (agentId) => agents.get(agentId),
    createSession,
    wakeMessage: dormantWakeMessage,
    lastEntry: (agentId) => logCache.get(agentId)?.at(-1),
    addSystemEntry: (agentId, text) => addLogEntry(agentId, "system", text),
    stateIsIdle: (managed) => isQueueIdleState(managed.info.state),
    restartWakeWaits,
    signedOut: (managed) => signedOutProvider(managed) !== null,
    modelUnset,
    mcpWaitOf,
    alignAccount,
    resumableId: pickAutoResumeSessionId,
  });
  // Skill menus, member skill folders and the OpenCode server environment
  // (server/agent-skills.ts). Built as early as its deps exist.
  const {
    memberSkillFolderFor,
    openCodeSkillPathsForUserId,
    skillFolderForUserId,
    prepareRunSkillFolder,
    openCodeSkillInput,
    userSkillRootsFor,
    discoverSkillsFor,
    projectSkillsFor,
    refreshMemberSkills,
    memberUserSkillInput,
    memberConnected: memberSkillsConnected,
    forgetMemberProjectSkills,
    listSessionCommands,
    refreshSkillMenu,
    refreshSkillMenus,
    skillEngineContexts,
    newSkillDir,
    buildOpenCodeLaunchEnvironmentForUserId,
    sessionEnvironmentRevision,
    openCodeEnvironmentRevisionForUserId,
    pushOpenCodeSettings,
    envForHints,
  } = createAgentSkills({
    agents,
    emit,
    getBackend,
    agentMcpServers,
    claudeConfigDirFor,
    userSkillRootsForInfo,
    buildSessionEnv,
    officeWanted,
    providerSkillSourceRoots: deps.providerSkillSourceRoots,
    bundledSkillsDir: deps.bundledSkillsDir,
  });
  // An agent that may not keep its folder (server/agent-folder-change.ts).
  const { leaveFolder, tellNewFolder, sessionFilesEnv } =
    createAgentFolderChange({
      agents,
      officeState,
      emit,
      addLogEntry,
      buildSessionEnv,
      restoreEngineSession,
      armSettingsNotice,
      startInFolder: (agentId, from, to) =>
        newConversation(agentId, undefined, undefined, {
          setting: { change: { kind: "folder", from, to } },
        }),
    });
  // The agent token each backend session was built with. The token rotates on
  // every access, privilege or manager change, and the session's tools and
  // env are fixed when it is built, so a session built on an older token is
  // built for an older stop.
  const sessionTokens = new WeakMap<BackendSession, string | null>();
  // The running access change of each agent (setAccess, setPrivileged): the
  // changes run one at a time, so the member's last choice is the one that
  // stays.
  const accessChanges = new Map<string, Promise<unknown>>();
  // Member-send attempt ids already accepted (see server/user-send-dedupe.ts).
  const userSendDedupe = createUserSendDedupe();
  // Shared by every SessionManager instance (server/session-manager.ts): the
  // manager-side collaborators the lifecycle operations call. Same lines as
  // before the extraction, reached through this object.
  // The sessions a move closed before a swap installed them.
  const movedAway = new WeakSet<BackendSession>();
  const isServerStopping = deps.serverStopping ?? serverStopping;
  const deathClock: LimitResumeClock = deps.restartWakeClock ?? {
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (handle) =>
      clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
  const {
    writeUnlessServerStop,
    dropHeldDeathLines,
    failureOnMove,
    backgroundSetChanged,
    stopHolds,
  } = createStopHolds({
    agents,
    clock: deathClock,
    isServerStopping,
    updateAgent: (agentId, changes) => {
      for (const event of officeState.updateAgent(agentId, changes))
        emit(event);
    },
    save: () => {
      if (officeStatePersistenceEnabled) persistAll();
    },
  });
  const sessionManagerDeps: SessionManagerDeps<ManagedAgent> = {
    updateAgent: (agentId, changes) =>
      officeState.updateAgent(agentId, changes),
    emit,
    isStillManaged: (managed) => agents.get(managed.info.id) === managed,
    createSession,
    builtOnCurrentToken: (managed, session) =>
      sessionTokens.get(session) === getAgentTokenRaw(managed.info.id),
    mayInstall: (managed, session) =>
      hostWork.sessionMayStart(managed.info.id) && !movedAway.has(session),
    conversationEnds: (managed) =>
      endUnsavedConversation(managed.info.id, managed),
    processNormalizedEvent,
    addLogEntry,
    writeUnlessServerStop,
    // diagnoseProcessExit is Claude-specific (reads CLAUDE_CONFIG_DIR/projects);
    // only call it for claude-typed agents. Best-effort env build - see the
    // envForHints note (server/agent-skills.ts).
    diagnoseProcessExitHints: (managed, sessionId) => {
      checkMemberFolder(managed.info.id, managed);
      return managed.info.agentType === "claude"
        ? diagnoseProcessExit(managed.info.cwd, sessionId, envForHints(managed))
        : null;
    },
    authNeededThisTurn: (managed) => managed.turnFlags.authNeeded,
    updateState,
    requestFlush,
    getConsumerDrainTimeoutMs: () => consumerDrainTimeoutMs,
    logger: console,
    // The next session may start on another sign-in than the closed one.
    released: (managed) => {
      refreshSignIn(managed);
    },
  };
  const logCache = new Map<string, LogEntry[]>(); // agentId → entries
  // Event sink (instance-scoped). isomux-office.ts overrides this via onEvent() after
  // construction; deps.eventSink lets tests capture emitted events.
  let eventHandler: EventHandler = deps.eventSink ?? (() => {});
  let officeStatePersistenceEnabled = false;
  // What the agent ceiling of member permission packs does to an agent
  // (server/member-ceiling.ts); the office sets it before the boot restore.
  let memberCeilingClamp: (agent: CeilingAgent) => CeilingClamp = () => ({
    kind: "keep",
  });
  function setMemberCeilingClamp(
    clamp: (agent: CeilingAgent) => CeilingClamp,
  ): void {
    memberCeilingClamp = clamp;
  }
  // The folder rules' refusal for an agent to start a session in folder
  // `cwd`, its own by default (server/agent-folder-rules.ts), or null; the
  // office sets it before the boot restore.
  // A FolderFailure refuses too, with FOLDER_RULES_UNCHECKED.
  type SessionFolderRefusal = (agent: AgentInfo, cwd?: string) => FolderAnswer;
  let sessionFolderRefusal: SessionFolderRefusal = () => null;
  function setSessionFolderRefusal(refusal: SessionFolderRefusal): void {
    sessionFolderRefusal = refusal;
  }
  // The folder rules' refusal for an agent, at its stop in its room, to work
  // in folder `cwd`, or null: a revive checks the folder it comes back in.
  // The office sets it before the boot restore.
  type PlacementFolderRefusal = (
    agent: Pick<AgentInfo, "id" | "name" | "roomId" | "userId"> & {
      access: AgentAccess;
    },
    cwd: string,
  ) => FolderAnswer;
  let placementFolderRefusal: PlacementFolderRefusal = () => null;
  function setPlacementFolderRefusal(refusal: PlacementFolderRefusal): void {
    placementFolderRefusal = refusal;
  }
  // The install of a persisted agent at boot and revive, and the boot
  // restore (server/agent-restore.ts). Built as early as its deps exist.
  const { restoreOrReviveAgent, restoreAgents } = createAgentRestore({
    agents,
    refreshSignIn,
    officeState,
    getBackend,
    emit,
    addLogEntry,
    createSession,
    sessionManagerDeps,
    logCache,
    writeChatLine,
    taskStore,
    initialLoadedAgents,
    resolveAgentUserId,
    userSkillRootsForInfo,
    tokenUserIdFor,
    noteUnresumableSession,
    summarizeEndedSession,
    readPersistedQueueRecord,
    requeueUnsavedDelivery,
    pruneQueueRecords,
    restoreLimitResume,
    restoreRestartWakes,
    persistAll,
    requestFlush,
    agentMcpServers,
    buildOpenCodeLaunchEnvironmentForUserId,
    openCodeEnvironmentRevisionForUserId,
    openCodeSkillPathsForUserId,
    projectSkillsFor,
    refreshMemberSkills,
    accessFields,
    accessGrantOf,
    needsInterruptionMarker,
    enableOfficeStatePersistence: () => {
      officeStatePersistenceEnabled = true;
    },
    profileKeyMoveLimitMs: deps.profileKeyMoveLimitMs,
    memberCeilingClamp: (agent) => memberCeilingClamp(agent),
  });
  // Fields on AgentInfo that aren't included in the persisted shape (see
  // persistAll, server/office-persistence.ts). agent_updated events that only
  // touch these don't need disk writes - relevant because state transitions
  // fire many times per turn.
  const EPHEMERAL_AGENT_FIELDS = new Set([
    "state",
    "sessionSwapping",
    // Flips twice per topic generation; a restart starts with no generation.
    "topicState",
    "turnMemberIds",
    // In-memory context-fullness snapshot (not in PersistedAgent). Broadcast at
    // every turn boundary + Codex usage_update, so persisting on each would
    // rewrite agents.json needlessly.
    "contextUsage",
    // Live background work of the session (not in PersistedAgent); changes at
    // each background start and end.
    "backgroundTasks",
    // Same story for the subscription-allowance reading: in-memory only, and
    // refreshed on the same high-frequency events.
    "subscriptionUsage",
    // Derived from the account at each launch, read and release; boot
    // recomputes it.
    "signIn",
    // Pure runtime field: not in the persisted shape, and restore overrides it
    // (everyone lazy-restores dormant regardless). Without this, every dormant
    // toggle - demote, wake, swap, and now every lazy spawn + /clear release -
    // fires a full persistAll for nothing.
    "dormant",
    // Derived by the model check and failed turns (setGoneModel).
    "goneModel",
  ]);
  // Set by stop(). See stop() for what a stopped manager no longer writes.
  let managerStopped = false;
  // The process guard stopped this agent's processes (process-guard.ts). One
  // line per stop, also for an idle agent, and a note for the agent itself.
  // `member`: whose runner says so. False when the agent is not here, or not
  // that member's.
  function processesStopped(
    agentId: string,
    stop: ProcessStop,
    member: string | undefined,
  ): boolean {
    const managed = agents.get(agentId);
    if (!managed || managerStopped) return false;
    if (member !== undefined && managed.info.userId !== member) return false;
    // A shared server's other sessions go on, and so does this one's engine.
    if (stopEndsEngine(stop)) managed.processesStoppedAt = Date.now();
    addLogEntry(agentId, "error", processStopLine(stop));
    settleStopArm(managed, pushStopArm(managed, processStopNote(stop)), true);
    return true;
  }
  officeState.onChange((event) => {
    if (event.type === "office_settings_updated") {
      saveOfficeConfig({
        prompt: officeState.office.prompt,
        envFile: officeState.office.envFile,
        name: officeState.office.name,
      });
      return;
    }
    if (event.type === "tasks_changed") return;
    // A kill, another manager, access stop or room: a messaging route to the
    // agent may stop fitting. Persistence off does not skip it.
    if (
      event.type === "agent_removed" ||
      (event.type === "agent_updated" &&
        ("userId" in event.changes ||
          "access" in event.changes ||
          "roomId" in event.changes))
    ) {
      try {
        deps.onAgentFitChanged?.(event.agentId);
      } catch (err) {
        console.error("[agents] onAgentFitChanged threw", err);
      }
    }
    // Every change of the list reaches the saved copy, whatever else the
    // event carries.
    const backgroundSaved =
      event.type === "agent_updated" &&
      backgroundSetChanged(event.agentId, event.changes);
    if (!officeStatePersistenceEnabled) return;
    if (event.type === "agent_updated") {
      const keys = Object.keys(event.changes);
      if (
        !backgroundSaved &&
        keys.length > 0 &&
        keys.every((k) => EPHEMERAL_AGENT_FIELDS.has(k))
      )
        return;
    }
    persistAll();
  });

  function getOrdinaryRooms(): RoomWire[] {
    return officeState.ordinaryRooms.map((r) => ({ ...r }));
  }

  function getRooms(): RoomWire[] {
    return officeState.rooms.map((r) => ({ ...r }));
  }

  function getOfficeSettings(): OfficeSettings {
    return {
      prompt: officeState.office.prompt,
      envFile: officeState.office.envFile,
      name: officeState.office.name,
    };
  }

  function getTasks(): TaskItem[] {
    return [...officeState.tasks];
  }

  function addTask(
    title: string,
    createdBy: string,
    opts?: {
      description?: string;
      priority?: TaskItem["priority"];
      assignee?: string;
      username?: string;
      roomId?: string;
      createdByAgentId?: string;
      limited?: true;
      external?: TaskItem["external"];
    },
  ): TaskItem {
    const events = officeState.addTask(title, createdBy, opts);
    for (const event of events) eventHandler(event);
    return officeState.tasks[officeState.tasks.length - 1];
  }

  function updateTask(
    id: string,
    changes: Partial<
      Pick<
        TaskItem,
        | "title"
        | "description"
        | "priority"
        | "status"
        | "assignee"
        | "roomId"
        | "external"
        | "limited"
      >
    >,
  ): TaskItem | null {
    const events = officeState.updateTask(id, changes);
    if (events.length === 0) return null;
    for (const event of events) eventHandler(event);
    return officeState.tasks.find((t) => t.id === id) ?? null;
  }

  function restoreTask(record: Omit<TaskItem, "version">): TaskItem {
    const events = officeState.restoreTask(record);
    for (const event of events) eventHandler(event);
    return officeState.tasks.find((t) => t.id === record.id)!;
  }

  function deleteTask(id: string): boolean {
    const before = officeState.tasks.length;
    const events = officeState.deleteTask(id);
    if (officeState.tasks.length === before) return false;
    for (const event of events) eventHandler(event);
    return true;
  }

  // Caller must validate envFile with validateEnvPath.
  function setOfficeSettings(
    prompt: string | null,
    envFile: string | null,
    name: string | null,
  ) {
    const events = officeState.setOfficeSettings(prompt, envFile, name);
    // System prompt is rebuilt at every createSession from current office/room/agent
    // config, so the new office prompt lands when each agent's session next
    // starts: a new conversation or a restart of the current one.
    for (const event of events) eventHandler(event);
  }

  function setRoomSettings(roomId: string, prompt: string | null): boolean {
    const events = officeState.setRoomSettings(roomId, prompt);
    if (events.length === 0) return false;
    // System prompt is rebuilt at every createSession - the new room prompt lands
    // when each agent's session next starts (new conversation or restart).
    for (const event of events) eventHandler(event);
    return true;
  }

  // Validate an env file path. Returns key count on success, throws on failure.
  function validateEnvPath(path: string): number {
    const parsed = readEnvFile(path);
    return Object.keys(parsed).length;
  }

  function onEvent(handler: EventHandler) {
    eventHandler = handler;
  }

  // Get cached logs for an agent (used when browser connects after restore)
  // Whether the answer `answerId` to ask `askId` reached the agent (task
  // 3d7c839e): a member message in its chat, its queue, or a delivery the
  // engine took and did not save, carries that AskRef.
  function askAnswerReached(
    agentId: string,
    askId: string,
    answerId: string,
  ): boolean {
    const isIt = (ask: unknown) =>
      typeof ask === "object" &&
      ask !== null &&
      (ask as Partial<AskRef>).id === askId &&
      (ask as Partial<AskRef>).answerId === answerId;
    if (
      (logCache.get(agentId) ?? []).some(
        (e) => e.kind === "user_message" && isIt(e.metadata?.ask),
      )
    )
      return true;
    const managed = agents.get(agentId);
    if (!managed) return false;
    return [
      managed.messageQueue,
      ...(managed.unsavedDelivery?.groups.map((g) => g.items) ?? []),
      managed.freeModelResend ?? [],
    ].some((items) => items.some((item) => isIt(item.ask)));
  }

  function getAgentLogs(agentId: string): LogEntry[] {
    return logCache.get(agentId) ?? [];
  }

  function getAgentCommands(agentId: string): {
    commands: { name: string; description?: string }[];
    skills: SkillInfo[];
  } {
    const managed = agents.get(agentId);
    return {
      commands: managed?.slashCommands ?? [],
      skills: managed?.skills ?? [],
    };
  }

  function listSessions(agentId: string) {
    return listAgentSessions(agentId);
  }

  function getCurrentSessionId(agentId: string): string | null {
    return agents.get(agentId)?.sessionManager.sessionId ?? null;
  }

  // Whether a member can pick the session: one that listSessions gives, or
  // the current one, which has no transcript before its first line.
  function hasSession(agentId: string, sessionId: SafeId): boolean {
    return (
      sessionId === getCurrentSessionId(agentId) ||
      agentHasSession(agentId, sessionId)
    );
  }

  // Resolve a stable roomId to its GLOBAL index in officeState.rooms
  // (canonical room order). roomId is the authority; this index is a derived
  // persist/display value - the persistence bucket order and the manifest's
  // human-readable room number - recomputed from roomId here. A live agent's
  // roomId always names a real room
  // (closeRoom is empty-only; roomId is validated at spawn, move, and restore),
  // so a miss is a genuine invariant breach: log loud and return -1 - NEVER
  // silently coerce to room 0. Callers apply their own safe fallback off -1.
  function globalRoomIndexOf(roomId: string): number {
    const idx = officeState.rooms.findIndex((r) => r.id === roomId);
    if (idx < 0) {
      console.error(
        `[3c] globalRoomIndexOf: unknown roomId "${roomId}" (${officeState.rooms.length} room(s)); returning -1`,
      );
    }
    return idx;
  }

  // Silent lookup: undefined on miss. Any stored or inbound id may name a
  // room that has since closed (a killed agent's last room, a page, a cron
  // job, a request). For a live agent's room use liveAgentRoom.
  function roomById(roomId: string): RoomWire | undefined {
    return officeState.rooms.find((r) => r.id === roomId);
  }

  // A live agent's room. A miss is the invariant breach globalRoomIndexOf
  // describes: log loud, naming the agent, and return undefined.
  function liveAgentRoom(info: {
    id: string;
    roomId: string;
  }): RoomWire | undefined {
    const room = roomById(info.roomId);
    if (!room) {
      console.error(
        `[3c] liveAgentRoom: agent ${info.id} has unknown roomId "${info.roomId}" (${officeState.rooms.length} room(s))`,
      );
    }
    return room;
  }

  // Server-controlled view of an agent's identity, used by the HTTP message
  // endpoint to derive the sender label instead of trusting the request body.
  // Prevents an attacker from spoofing identity or injecting prefix-delimiter
  // characters into the prompt that follows.
  function getAgentDisplay(
    agentId: string,
  ): { name: string; roomName: string } | null {
    const managed = agents.get(agentId);
    if (!managed) return null;
    const room = liveAgentRoom(managed.info);
    if (!room) return null;
    return { name: managed.info.name, roomName: room.name };
  }

  // Where the gone-model page goes: a paged ask (isomux-office.ts attaches
  // it after both exist).
  let pagerStore: PageRaiser | null = null;
  function attachPagerStore(store: PageRaiser): void {
    pagerStore = store;
  }

  // Marks an OpenCode agent the office seeded on free model `model`
  // (AgentInfo.officeFreeModel). Persisted.
  function setOfficeFreeModel(agentId: string, model: string): void {
    if (!agents.has(agentId)) return;
    for (const event of officeState.updateAgent(agentId, {
      officeFreeModel: model,
    }))
      emit(event);
  }

  // The search a refused office-seeded free model starts. isomux-office
  // registers it at boot; without one, the agent keeps today's error.
  let refusedFreeModelReplacer: RefusedFreeModelReplacer | null = null;
  function setRefusedFreeModelReplacer(
    replacer: RefusedFreeModelReplacer | null,
  ): void {
    refusedFreeModelReplacer = replacer;
  }
  // Lists the OpenCode models an agent can use, for an agent with no model
  // set (fillUnsetModel). isomux-office registers it at boot; tests stub it.
  let openCodeModelLister: OpenCodeModelLister | null = null;
  function setOpenCodeModelLister(lister: OpenCodeModelLister | null): void {
    openCodeModelLister = lister;
  }

  // An OpenCode agent with no model set gets the OpenCode default before a
  // session starts (task eecaaedc), and one chat line says which. False when
  // no model could be set: an error line is written and the agent is in
  // "error", so the caller must not start a session. True otherwise. Wakes
  // that run together share one discovery (unsetModelFills).
  const unsetModelFills = new Map<string, Promise<boolean>>();
  // Callers test this first and await the fill only when it holds, so a send
  // to an agent with a model keeps its timing (no added await).
  function modelUnset(managed: ManagedAgent): boolean {
    return (
      managed.info.agentType === "opencode" &&
      !managed.info.modelFamily &&
      getBackend("opencode").requiresModel === true
    );
  }
  function fillUnsetModel(
    agentId: string,
    managed: ManagedAgent,
  ): Promise<boolean> {
    if (!modelUnset(managed)) return Promise.resolve(true);
    const inFlight = unsetModelFills.get(agentId);
    if (inFlight) return inFlight;
    const fill = runUnsetModelFill(agentId, managed).finally(() => {
      if (unsetModelFills.get(agentId) === fill)
        unsetModelFills.delete(agentId);
    });
    unsetModelFills.set(agentId, fill);
    return fill;
  }

  async function runUnsetModelFill(
    agentId: string,
    managed: ManagedAgent,
  ): Promise<boolean> {
    const lister = openCodeModelLister;
    let pick: { model: BackendModelWire; officeFree: boolean } | undefined;
    if (lister) {
      try {
        pick = openCodeDefaultModel(await lister({ ...managed.info }));
      } catch (err) {
        console.warn(
          `[opencode] model discovery failed for ${managed.info.name}, which has no model set:`,
          errMessage(err),
        );
      }
    }
    // A kill, an engine switch or a member's pick during discovery wins.
    if (agents.get(agentId) !== managed) return false;
    if (managed.info.agentType !== "opencode" || managed.info.modelFamily)
      return true;
    const engine = providerDisplayName("opencode");
    if (pick) {
      const id = pick.model.id;
      // No session runs (the callers wake one after this), so the record
      // changes alone; the wake reads the new model.
      for (const event of officeState.updateAgent(agentId, {
        modelFamily: id,
        ...(pick.officeFree ? { officeFreeModel: id } : {}),
      }))
        emit(event);
      addLogEntry(
        agentId,
        "system",
        msg("systemEntries.unsetModelFilled", {
          model: pick.model.label || id,
          engine,
        }),
      );
      return true;
    }
    addLogEntry(
      agentId,
      "error",
      msg("systemEntries.unsetModelNone", { engine }),
    );
    updateState(agentId, "error");
    return false;
  }

  // One search per owner and refused model: the Receptionist and the Free
  // Welcome Agent of one owner share it.
  const freeModelSearches = new Map<string, Promise<string | null>>();
  // Bumped by cancelFreeModelSearches at shutdown, so a search that ends
  // later changes nothing.
  let freeModelGeneration = 0;
  function cancelFreeModelSearches(): void {
    freeModelGeneration++;
    freeModelSearches.clear();
  }

  function searchFreeModel(
    replacer: RefusedFreeModelReplacer,
    info: Readonly<AgentInfo>,
    refused: string,
  ): Promise<string | null> {
    const key = `${info.userId ?? ""}\u0000${refused}`;
    const inFlight = freeModelSearches.get(key);
    if (inFlight) return inFlight;
    const search = (async () => replacer({ ...info }, refused))().finally(
      () => {
        if (freeModelSearches.get(key) === search)
          freeModelSearches.delete(key);
      },
    );
    freeModelSearches.set(key, search);
    return search;
  }

  // The provider refused the free model the office seeded this agent on
  // (task 0387b8de). While the search runs the agent stays busy with no turn,
  // so a new message waits in the queue and Stop ends the search. On a model
  // that answers, the agent moves to it and the refused turn's input goes
  // again, once, ahead of the queue. `showFailure` writes today's error.
  async function switchRefusedFreeModel(
    agentId: string,
    managed: ManagedAgent,
    replacer: RefusedFreeModelReplacer,
    resend: QueuedMessage[] | null,
    showFailure: () => void,
  ): Promise<void> {
    const refused = managed.info.modelFamily;
    const token = managed.sessionManager.turnCancelToken;
    const generation = freeModelGeneration;
    const logRefs = logRefsOf(resend ?? []);
    deliveries.requeued(agentId, logRefs);
    const fail = () => {
      deliveries.failed(agentId, logRefs);
      showFailure();
    };
    let next: string | null = null;
    try {
      next = await searchFreeModel(replacer, managed.info, refused);
    } catch (err) {
      console.warn(
        `[opencode] no free model found for ${managed.info.name} after ${refused} was refused:`,
        errMessage(err),
      );
    }
    if (generation !== freeModelGeneration) return;
    if (agents.get(agentId) !== managed) {
      deliveries.removed(agentId, logRefs, "killed");
      return;
    }
    const unchanged =
      managed.sessionManager.turnCancelToken === token &&
      managed.info.modelFamily === refused &&
      managed.info.officeFreeModel === refused;
    if (!unchanged || next === null || next === refused) {
      // A Stop already ended the turn. A member's model change or /clear
      // did not: the refused turn still failed.
      const stillBusy =
        (managed.info.state === "thinking" ||
          managed.info.state === "tool_executing") &&
        !managed.sessionManager.pendingTurn &&
        !flushRunning(managed);
      if (unchanged || stillBusy) fail();
      else deliveries.stopped(agentId, logRefs);
      return;
    }
    // The message goes back at the head of the queue before the model
    // change: the change ends the busy state, and that starts a flush, which
    // must send it ahead of any message that came during the search.
    let retry: QueuedMessage[] = [];
    if (resend) {
      for (const item of resend) {
        const { steer: _steer, ...rest } = item;
        retry.push({
          ...rest,
          id: generateQueuedId([...managed.messageQueue, ...retry]),
          echoed: true,
          modelRetry: true,
          queuedAt: Date.now(),
        });
      }
      managed.messageQueue.unshift(...retry);
      try {
        persistQueueStateThrow(agentId, managed);
      } catch (err) {
        managed.messageQueue.splice(0, retry.length);
        retry = [];
        console.error(
          `Failed to persist the message sent again for ${agentId}:`,
          errMessage(err),
        );
      }
    }
    try {
      await editAgent(agentId, { modelFamily: next, officeFreeModel: next });
    } catch (err) {
      console.warn(
        `[opencode] could not move ${managed.info.name} to ${next}:`,
        errMessage(err),
      );
    }
    if (generation !== freeModelGeneration) return;
    if (agents.get(agentId) !== managed) return;
    if (managed.info.modelFamily !== next) {
      if (retry.length > 0)
        drainQueueItems(agentId, managed, new Set(retry), "failed");
      fail();
      return;
    }
    addLogEntry(
      agentId,
      "system",
      msg(
        retry.length > 0
          ? "systemEntries.freeModelSwitchedResend"
          : "systemEntries.freeModelSwitched",
        { from: refused, to: next },
      ),
    );
    if (retry.length === 0) {
      fail();
      return;
    }
    emitQueueUpdate(agentId, managed);
    // The model change ended the busy state already when it restarted the
    // session; otherwise this transition starts the flush.
    if (isQueueIdleState(managed.info.state))
      requestFlush(agentId, "free model resend");
    else updateState(agentId, "waiting_for_response");
  }

  // Flag (model) or clear (null) the model this agent runs as gone from
  // OpenCode's list. It never changes the model: a member chose it. Each new
  // gone model on the agent that faces visitors (the lobby agent) pages its
  // manager once; the key keeps a repeat in the same page.
  function setGoneModel(agentId: string, model: string | null): void {
    const managed = agents.get(agentId);
    if (!managed) return;
    const info = managed.info;
    if ((info.goneModel ?? null) === model) return;
    for (const event of officeState.updateAgent(agentId, { goneModel: model }))
      emit(event);
    if (model === null || info.roomId !== LOBBY_ROOM_ID || !info.userId) return;
    pagerStore?.raise({
      source: {
        kind: "agent",
        agentId,
        name: info.name,
        roomId: info.roomId,
      },
      targetUserId: info.userId,
      fields: {
        title: `OpenCode no longer lists model ${model}`,
        body: `${info.name} cannot answer visitors. Pick another model in its settings.`,
        key: `opencode-model-gone:${model}`,
      },
    });
  }

  // Best-effort system note into an agent's chat (a plain log entry: member-
  // visible in the UI, burns no turn, never enters the SDK conversation).
  // Used by the scheduled-message scheduler for delivery-failure notices.
  // Returns false when the agent doesn't exist.
  function addSystemNote(agentId: string, text: LogText): boolean {
    if (!agents.has(agentId)) return false;
    addLogEntry(agentId, "system", text);
    return true;
  }

  // validateCwd is re-exposed via the returned AgentManager (imported from
  // cwd-utils.ts); the bare module re-export is gone with the singleton.

  // Apply `fields` to managed.info in-place, run `fn`, and revert on throw.
  // Used by paths where a side effect (e.g. session recreate) reads AgentInfo
  // and needs the new values, but we want the change reverted if the side
  // effect fails. Persist/emit is the caller's responsibility on success.
  async function withAgentRollback(
    managed: ManagedAgent,
    fields: Partial<AgentInfo>,
    fn: () => Promise<void>,
  ) {
    const snapshot = Object.fromEntries(
      Object.keys(fields).map((k) => [
        k,
        (managed.info as Record<string, unknown>)[k],
      ]),
    );
    Object.assign(managed.info, fields);
    try {
      await fn();
    } catch (err) {
      Object.assign(managed.info, snapshot);
      throw err;
    }
  }

  async function editAgent(
    agentId: string,
    changes: {
      name?: string;
      cwd?: string;
      outfit?: AgentInfo["outfit"];
      customInstructions?: string;
      modelFamily?: string;
      effort?: EffortLevel | null;
      permissionMode?: AgentInfo["permissionMode"];
      codexSandbox?: AgentInfo["codexSandbox"];
      agentType?: AgentInfo["agentType"];
      autoHandoff?: boolean;
      autoHandoffTokens?: number;
      voiceNames?: AgentVoiceChange;
      // Internal callers only (the office's free-model switch and repick).
      // A modelFamily change without it deletes the agent's officeFreeModel.
      officeFreeModel?: string;
    },
    // Who made the edit, for the settings notice. An edit without one (an
    // internal caller) arms no notice.
    changedBy?: string,
  ) {
    const managed = agents.get(agentId);
    if (!managed) return;

    // Engine switch. Changing the engine isn't a normal field edit: it starts a
    // FRESH conversation on the new engine (the current one is preserved in the
    // resume history, not lost). The dialog sends the new engine's chosen
    // model/effort/permission/sandbox, which we hand to newConversation as
    // overrides - it validates each against the target engine (undefined falls
    // back to that engine's default), recomputes capabilities, persists the old
    // session's topic (so it shows in the resume picker), and wipes the live
    // chat. Metadata edited in the same save (name/cwd/outfit/customInstructions)
    // is applied first; cwd was already validated by the route handler. We
    // deliberately do NOT move the old session's files - it's abandoned to
    // history under its own engine/cwd.
    //
    // No rollback wrapper here, unlike the normal path below. The
    // session-recreate rollback that path carries is moot for this branch:
    // newConversation installs NO session (release-on-clear - a blank
    // conversation holds no subprocess), so there is no failed install to
    // unwind. What keeps the pair safe is narrower than "nothing can fail",
    // though - it is that every step newConversation runs BEFORE the engine
    // change is deliberately non-throwing: emitQueueUpdate does no disk I/O,
    // persistQueueState is the best-effort wrapper, and persistSessionTopic
    // logs its I/O errors inside updateSessionsMap. Let any of them
    // start propagating and this branch half-applies - the new name lands, the
    // engine does not - and then it needs the snapshot/revert treatment the
    // normal path gets. Pinned by "a failing session-topic write does NOT
    // strand an engine switch half-applied" (routes-agents-update.test.ts).
    if (
      (changes.agentType === "claude" ||
        changes.agentType === "codex" ||
        changes.agentType === "opencode") &&
      changes.agentType !== managed.info.agentType
    ) {
      const meta: Parameters<typeof officeState.editAgent>[1] = {};
      if (changes.name) meta.name = changes.name;
      if (changes.cwd)
        meta.cwd = resolveAgentCwd(changes.cwd, managed.info.userId);
      if (changes.outfit) meta.outfit = changes.outfit;
      if (changes.customInstructions !== undefined)
        meta.customInstructions = changes.customInstructions;
      if (typeof changes.autoHandoff === "boolean")
        meta.autoHandoff = changes.autoHandoff;
      if (typeof changes.autoHandoffTokens === "number")
        meta.autoHandoffTokens = changes.autoHandoffTokens;
      if (changes.voiceNames) meta.voiceNames = changes.voiceNames;
      if (Object.keys(meta).length > 0) {
        for (const event of officeState.editAgent(agentId, meta)) emit(event);
      }
      // A rename carries the agent's tasks along (task 83f71be9). This path
      // never rolls the name back, so the tasks follow it before the engine
      // switch, which can fail.
      for (const event of officeState.syncAssigneeName(agentId)) emit(event);
      // The new conversation hands off from the current one, on the new
      // engine (auto-handoff-design.md section 8).
      const from = managed.info.agentType;
      await newConversation(
        agentId,
        changes.agentType,
        {
          modelFamily: changes.modelFamily,
          effort: changes.effort,
          permissionMode: changes.permissionMode,
          codexSandbox: changes.codexSandbox,
        },
        {
          setting: {
            change: { kind: "engine", from, to: changes.agentType },
            ...(changedBy ? { changedBy } : {}),
          },
        },
      );
      return;
    }

    // Backend-specific validation. OfficeState can't reach the backend layer,
    // so we validate here and pass already-canonicalized values to it. NOTE:
    // the REST edit dep (office-agents-routes.ts) already rejected a mismatched modelFamily
    // with 422 invalid_model_family - the coercion below is canonicalization
    // for internal callers, not input laundering for the API surface.
    const validated: Parameters<typeof officeState.editAgent>[1] = {};

    if (changes.name) validated.name = changes.name;
    // The agent's manager's folder (agent-folder.ts), never the caller's.
    if (changes.cwd)
      validated.cwd = resolveAgentCwd(changes.cwd, managed.info.userId);
    if (changes.outfit) validated.outfit = changes.outfit;
    if (changes.customInstructions !== undefined)
      validated.customInstructions = changes.customInstructions;
    if (typeof changes.autoHandoff === "boolean")
      validated.autoHandoff = changes.autoHandoff;
    if (typeof changes.autoHandoffTokens === "number")
      validated.autoHandoffTokens = changes.autoHandoffTokens;
    if (changes.voiceNames) validated.voiceNames = changes.voiceNames;
    if (changes.modelFamily) {
      validated.modelFamily = validateModelFamily(
        managed.info.agentType,
        changes.modelFamily,
      );
      if (changes.officeFreeModel)
        validated.officeFreeModel = changes.officeFreeModel;
    }
    // Families limited in the agent owner's env; mode and effort are checked
    // against the post-update modelFamily.
    const limited = limitedClaudeFamiliesForUserId(managed.info.userId);
    if (changes.permissionMode) {
      validated.permissionMode = validatePermissionMode(
        managed.info.agentType,
        changes.permissionMode,
        validated.modelFamily ?? managed.info.modelFamily,
        limited,
      );
    }
    if (changes.codexSandbox && managed.info.agentType === "codex") {
      const valid = validateCodexSandbox(changes.codexSandbox);
      if (valid) validated.codexSandbox = valid;
    }
    if (changes.effort !== undefined) {
      // Validate against the post-update modelFamily so a paired model+effort
      // change is consistent. An explicit null clears it (the stored field is
      // never null): the agents route already put the model's default effort
      // here when it could read the model's levels, else DEFAULT_EFFORT.
      const targetModelFamily =
        validated.modelFamily ?? managed.info.modelFamily;
      validated.effort = validateEffort(
        managed.info.agentType,
        targetModelFamily,
        changes.effort ?? undefined,
        limited,
      );
    }
    // Cross-update sanitization: if modelFamily changed but effort wasn't part
    // of this edit, the existing effort may now be invalid (e.g. "max" survives
    // on an agent whose model just moved from opus to sonnet). Re-validate
    // against the new model and downgrade if needed.
    if (validated.modelFamily && validated.effort === undefined) {
      validated.effort = validateEffort(
        managed.info.agentType,
        validated.modelFamily,
        managed.info.effort,
        limited,
      );
    }

    // cwd is a property of the session: changing it must retarget the live
    // backend session (a backend process's cwd is fixed at spawn), so all the
    // cwd side effects - the Claude file move, the stored-cwd stamp, the Codex
    // thread drop - are deferred into the replace transaction below, where they
    // can be rolled back together with the mirror if the session install fails.
    // Capture the pre-mutation cwd + the agent's current identity env now (env is
    // stable across this edit - username isn't an editable field here).
    const cwdChanging = !!validated.cwd && validated.cwd !== managed.info.cwd;
    const oldCwd = managed.info.cwd;
    const targetCwd = validated.cwd;
    const cwdMoveEnv = cwdChanging ? sessionFilesEnv(managed) : undefined;

    // Snapshot of all editable fields, captured BEFORE the mutation lands.
    // Used to roll the full edit back if session recreate fails - matches the
    // prior withAgentRollback contract, where the entire `updated` partial was
    // reverted on throw (not just the recreate-relevant subset).
    const snapshot: Partial<AgentInfo> = {
      name: managed.info.name,
      cwd: managed.info.cwd,
      outfit: managed.info.outfit,
      customInstructions: managed.info.customInstructions,
      // The version token travels WITH the blob (lockstep invariant): a
      // rollback that restored the blob but kept the bumped token would leave
      // the stored token underived from the stored blob, and every client -
      // which never saw an agent_updated for the held-back edit - would false-
      // 409 on its next valid instructions edit.
      customInstructionsVersion: managed.info.customInstructionsVersion,
      permissionMode: managed.info.permissionMode,
      modelFamily: managed.info.modelFamily,
      effort: managed.info.effort,
      codexSandbox: managed.info.codexSandbox,
      autoHandoff: managed.info.autoHandoff,
      autoHandoffTokens: managed.info.autoHandoffTokens,
      officeFreeModel: managed.info.officeFreeModel,
      // Only with a voice in this edit: another edit can save one while this
      // one waits for its session, and a failure here must not undo it.
      ...(validated.voiceNames ? { voiceNames: managed.info.voiceNames } : {}),
    };

    // Funnel through OfficeState.editAgent - single source of truth for
    // dedup + delta detection + AgentInfo mutation + event creation.
    // emitEvents inside fires onChange (persistence); the wire broadcast is
    // held until after the session-recreate side effect succeeds.
    const events = officeState.editAgent(agentId, validated);
    if (events.length === 0) return;
    // Switched off before its brief turn started: the armed handoff does not
    // happen. A brief turn already running finishes and hands off.
    if (
      managed.info.autoHandoff === false &&
      managed.autoHandoffPhase &&
      managed.autoHandoffPhase.kind === "auto" &&
      !managed.autoHandoffPhase.briefStarted
    ) {
      managed.autoHandoffPhase = null;
      requestFlush(agentId, "auto-handoff release");
    }
    // A new token value before the brief turn started: the armed handoff
    // follows it, or does not happen when the context is now below it.
    const phase = managed.autoHandoffPhase;
    if (
      phase &&
      phase.kind === "auto" &&
      !phase.briefStarted &&
      events[0].type === "agent_updated" &&
      events[0].changes.autoHandoffTokens !== undefined
    ) {
      const snap = managed.contextUsage;
      const trigger =
        snap && autoHandoffTrigger(snap, autoHandoffTokensOf(managed.info));
      if (snap && trigger && snap.totalTokens >= trigger.tokens) {
        phase.trigger = trigger;
      } else {
        managed.autoHandoffPhase = null;
        requestFlush(agentId, "auto-handoff release");
      }
    }
    // After editAgent, managed.info has the new values, so createSession reads
    // them correctly. On failure we revert via officeState.updateAgent - that
    // hits onChange (persists the rollback) but not eventHandler, so the wire
    // never sees either direction. Matches the prior withAgentRollback contract.
    const updated = events[0].type === "agent_updated" ? events[0].changes : {};
    const settingTriggersReplace = !!(
      updated.modelFamily ||
      updated.effort ||
      updated.permissionMode ||
      updated.codexSandbox
    );
    const isClaude = managed.info.agentType === "claude";

    // Codex and pinned OC1 sessions keep their birth directory. A 2026-08-28
    // OC1 probe showed that a repo-B request against a repo-A session still
    // ran its tool in repo A. Both therefore start fresh after a cwd edit.
    const fixedCwdChange =
      cwdChanging && backendSessionHasFixedCwd(managed.info.agentType);
    // Such a change with a conversation to carry starts a new conversation
    // through newConversation, which hands off from the current one
    // (auto-handoff-design.md section 8), at the end of this edit. The session
    // is closed there, so no replace runs here: the next session reads the
    // edited fields. With no conversation, the replace below starts a fresh
    // session in the new folder.
    const folderHandoff =
      fixedCwdChange &&
      (managed.sessionManager.sessionId !== null ||
        managed.settingHandoffSource !== null);
    // A cwd change retargets the session. If a live backend process exists it
    // must be replaced (a process's cwd is fixed at spawn); if not, relocating the
    // on-disk session file + restamping its cwd is enough - the next message
    // resumes there (createSession always resumes at managed.info.cwd). Setting
    // changes (model/effort/permission/sandbox) replace regardless, as before.
    const needReplace =
      !folderHandoff &&
      (settingTriggersReplace ||
        (cwdChanging && managed.sessionManager.session !== null));
    // Claude relocates its active session's files on ANY cwd change that has a
    // session id - live or lazily-restored (session null, sessionId set) - so a
    // later resume finds the .jsonl under the new project dir. Matches the
    // pre-per-session-cwd behavior, which moved files gated only on sessionId.
    const needClaudeFileMove =
      cwdChanging && isClaude && managed.sessionManager.sessionId !== null;

    // What the settings notice names: the applied delta, so a value a
    // validator changed (an effort the new model lacks) shows as applied.
    const noticeChanges: SettingsNoticeArm["changes"] = {};
    for (const field of [
      "modelFamily",
      "effort",
      "permissionMode",
      "codexSandbox",
    ] as const) {
      const to = updated[field];
      const from = snapshot[field];
      if (to !== undefined && from !== undefined)
        noticeChanges[field] = { from, to };
    }
    if (cwdChanging && targetCwd)
      noticeChanges.cwd = { from: oldCwd, to: targetCwd, typedTo: changes.cwd };

    if (needReplace || needClaudeFileMove) {
      const activeSessionId = managed.sessionManager.sessionId;
      let claudeFileMoved = false;

      // Claude cwd change: relocate the active session's files to the new project
      // dir BEFORE any resume so createSession finds them there. A failed move
      // means Claude can't locate the .jsonl, so abort the whole edit (roll the
      // mirror back, reverse any partial move) rather than stamp the session into
      // a cwd it can't be resumed from - keeps source-of-truth metadata honest.
      if (needClaudeFileMove && activeSessionId && targetCwd) {
        // The engine may have swept the files while the agent was idle: put
        // back what the office's store has, in the folder they move from.
        await restoreEngineSession(
          agentId,
          managed,
          activeSessionId,
          oldCwd,
          cwdMoveEnv,
        );
        const moved = await moveClaudeSessionFileOnHost(
          activeSessionId,
          oldCwd,
          targetCwd,
          cwdMoveEnv,
        );
        if (!moved.ok) {
          // These two errors reach a person only as the edit route's API
          // error (edit_failed), so they stay English like every API error.
          officeState.updateAgent(agentId, snapshot);
          // Reverse a partial move so the file ends up where the rolled-back
          // mirror says it is. If the reverse itself fails the on-disk location no
          // longer matches oldCwd - surface that rather than mislead the user.
          let reversed = true;
          if (moved.moved) {
            reversed = (
              await moveClaudeSessionFileOnHost(
                activeSessionId,
                targetCwd,
                oldCwd,
                cwdMoveEnv,
              )
            ).ok;
          }
          throw new Error(
            `Failed to move session files to ${targetCwd}: ${moved.error}. ` +
              (reversed
                ? `cwd change aborted; the session stays in ${oldCwd}.`
                : `cwd change aborted, but the session files could not be moved ` +
                  `back and now live in ${targetCwd}; resume may fail until they ` +
                  `are restored.`),
          );
        }
        // A session whose .jsonl is missing at BOTH ends would otherwise get
        // stamped into a cwd it can't be resumed from. Keep it only if the file
        // actually lives at the target now - either we just moved it, or it was
        // already there. An isolated member's transcript is looked up through
        // their host.
        let fileAtTarget = moved.moved;
        if (!fileAtTarget) {
          try {
            fileAtTarget = await claudeSessionFileExistsOnHost(
              targetCwd,
              activeSessionId,
              cwdMoveEnv,
            );
          } catch (err) {
            // Nothing moved (moved.moved is false), so only the mirror rolls back.
            officeState.updateAgent(agentId, snapshot);
            throw new Error(
              `Could not look for the session files in ${targetCwd}: ` +
                `${errMessage(err)}. cwd change aborted; the session stays in ` +
                `${oldCwd}.`,
              { cause: err },
            );
          }
        }
        // Gone at both ends, and the store had none: no resume can work.
        // The folder applies, and the agent starts a new conversation there,
        // with a line that says so. Known gap: with a live session, the drop
        // (chat cleared, id dropped) is not rolled back when the replace
        // below throws: the old process stays bound in the old folder, with
        // the chat cleared and no id. Rare: a live process whose transcript
        // is gone, and a failed replace.
        if (!fileAtTarget) dropUnresumableSession(agentId, managed, "missing");
        claudeFileMoved = moved.moved;
      }

      // Replace the live session when needed. A fixed-cwd change forces a fresh
      // session; Claude passes its active session through and resumes it at the
      // new cwd. Skipped in the lazy case.
      if (needReplace) {
        // A fixed-cwd change gets here only with no conversation
        // (folderHandoff), so there is no session to resume.
        const sessionId = fixedCwdChange
          ? null
          : resumeIdOrDrop(agentId, managed);
        // The resumed conversation hears what changed on its next turn; a
        // fresh one has nothing the change could explain. Armed before the
        // swap: the swap flushes queued messages before it returns, and the
        // first of them must carry the notice. Restored if the swap fails.
        const priorNotice = managed.settingsNotice;
        if (changedBy && sessionId)
          armSettingsNotice(managed, noticeChanges, changedBy, true);
        try {
          await managed.sessionManager.replaceWith(
            managed,
            sessionId,
            // Settings-driven swap: a mid-flight flush turn cancelled by this
            // replace gets the reason stamped on its SessionSwappedError, so
            // flushQueue's handler can word the interrupt as expected behavior
            // instead of a stall.
            "settings",
          );
        } catch (err) {
          // replaceSession failed before installing the fresh session: the old
          // session still stands.
          managed.settingsNotice = priorNotice;
          officeState.updateAgent(agentId, snapshot);
          // Roll the Claude file move back so the on-disk session location stays
          // consistent with the rolled-back mirror. Surface a reverse failure -
          // otherwise the user sees only the replace error while the file sits in
          // the target cwd.
          if (claudeFileMoved && activeSessionId && targetCwd) {
            const rev = await moveClaudeSessionFileOnHost(
              activeSessionId,
              targetCwd,
              oldCwd,
              cwdMoveEnv,
            );
            if (!rev.ok) {
              addLogEntry(
                agentId,
                "system",
                msg("systemEntries.cwdMoveBackFailed", {
                  previous: oldCwd,
                  target: targetCwd,
                }),
              );
            }
          }
          throw err;
        }
        // A backend can report system_init only at its first send (OpenCode),
        // so stamp the resumed session now. Otherwise a resume before that
        // turn restores the old model from the stale stamp (task a987d05b).
        if (sessionId) stampCurrentEngine(agentId, managed, sessionId);
        // A new session is a fresh start: an agent an error stopped (a
        // session that could not start, task eecaaedc) runs its queue again.
        if (managed.info.state === "error") {
          updateState(agentId, "waiting_for_response");
          requestFlush(agentId, "settings edit");
        }
      }

      // Record the active session's new cwd as source of truth (after any replace
      // succeeded). Only the Claude same-session case needs an explicit stamp;
      // fresh sessions (Codex cwd change, or a from-scratch session) get stamped
      // by system_init's ensureSessionCwd.
      if (
        cwdChanging &&
        isClaude &&
        managed.sessionManager.sessionId &&
        targetCwd
      ) {
        persistSessionCwd(agentId, managed.sessionManager.sessionId, targetCwd);
        // No process to swap, but the next wake resumes this conversation in
        // the new folder, so the agent hears of it too.
        if (!needReplace && changedBy)
          armSettingsNotice(managed, noticeChanges, changedBy, false);
      }
    }

    // A committed model change invalidates the context-fullness measurement
    // (taken against the old model's window) without resetting the
    // conversation. Effort/permission/sandbox changes preserve it - same
    // window, same transcript. Runs only after the replace above succeeded
    // (a throw rolled the edit back, so the old measurement still stands).
    if (updated.modelFamily) {
      invalidateContextMeasurement(managed);
      // The headline usage window depends on the model.
      repickSubscriptionWindow(managed);
    }
    // A new token value, or the switch going on, arms at once when the
    // latest sample is already at or above the trigger: the next message
    // starts the handoff. After the invalidation, so a model change in the
    // same edit does not arm from the old window's sample.
    if (updated.autoHandoffTokens !== undefined || updated.autoHandoff === true)
      armAutoHandoffFromEdit(agentId, managed);

    // A rename carries the agent's tasks along (task 83f71be9). It runs only
    // once the edit can no longer roll back, so a failed rename writes no task.
    events.push(...officeState.syncAssigneeName(agentId));
    // An edit of the other provider's voice can have gone out while this one
    // waited.
    if (updated.voiceNames) updated.voiceNames = managed.info.voiceNames;
    for (const event of events) eventHandler(event);
    if (folderHandoff && targetCwd)
      await newConversation(agentId, undefined, undefined, {
        setting: {
          change: { kind: "folder", from: oldCwd, to: targetCwd },
          ...(changedBy ? { changedBy } : {}),
        },
      });
  }

  function emit(event: AgentEvent) {
    eventHandler(event);
  }

  // The member who sent a message, as turnMemberIds: [] when the name maps
  // to no member.
  function memberIdsOf(username: string | undefined): string[] {
    const id = getUserByName(username)?.id;
    return id ? [id] : [];
  }

  // The members a queue batch's turn belongs to: each member who sent an
  // item, and the members of the turn a usage limit stopped, for its resume.
  function queueMemberIds(items: readonly QueuedMessage[]): string[] {
    const ids = new Set<string>();
    for (const m of items) {
      if (m.sender.kind === "user")
        for (const id of memberIdsOf(m.sender.username)) ids.add(id);
      // Loaded from message-queues.json, so checked.
      if (
        (m.limitResume || m.fallbackContinue) &&
        Array.isArray(m.limitResumeMemberIds)
      )
        for (const id of m.limitResumeMemberIds)
          if (typeof id === "string") ids.add(id);
    }
    return [...ids];
  }

  // Turn-start primitive. Stamps the members who started the turn
  // (turnMemberIds) and then transitions the agent into "thinking", in that
  // order. The UI and the push read turnMemberIds at the moment of the
  // working→attention transition to decide who the turn end notifies, so the
  // stamp must land before the state event. Every place that begins a new turn
  // (flushQueue, sendMessage echo paths, editMessage, executeSkill) goes
  // through here.
  function beginTurn(
    agentId: string,
    // callFrom: TurnFlags.callFrom.
    opts: { memberIds: string[]; callFrom: string | null },
  ) {
    const managed = agents.get(agentId);
    if (!managed) return;
    stopConnectorRereads(agentId);
    managed.lastActiveAt = Date.now();
    // The owned turn takes over: an engine turn left open (a late event, a
    // result that never came) holds no release after it, and the turn the
    // engine was about to start is no longer waited for.
    managed.engineTurn = null;
    endEngineTurnWait(agentId, managed);
    managed.backgroundEndedInTurn = false;
    // A turn's flags belong to it: one that ended with no turn_completed
    // (a stream that died after a usage limit stop) leaves nothing behind.
    managed.turnFlags = freshTurnFlags();
    managed.signInNeeded = false;
    deliveries.turnStarted(agentId);
    managed.turnFlags.callFrom = opts.callFrom;
    const current = managed.info.turnMemberIds;
    if (
      current.length !== opts.memberIds.length ||
      current.some((id, i) => id !== opts.memberIds[i])
    ) {
      for (const event of officeState.updateAgent(agentId, {
        turnMemberIds: opts.memberIds,
      }))
        emit(event);
    }
    // Idempotency: runAgentTurn always calls beginTurn at the moment of send,
    // even when the call site already did an early-echo beginTurn (sendMessage's
    // top-of-function path that wants the UI to flip to "thinking" immediately
    // before the ~3s abortPromise wait). Re-entering updateState with state
    // already === "thinking" would re-emit an agent_updated event for an
    // unchanged value; this early-return keeps the second call free of side
    // effects. Only an owned turn's "thinking" counts: an engine turn's busy
    // state (turnStartedAt 0) must not skip stamping this turn's clock.
    if (managed.info.state === "thinking" && managed.turnStartedAt !== 0)
      return;
    // Queue delivery enters through the same turn-runner path, so it also
    // claims this live-turn clock before the backend send starts.
    managed.turnStartedAt = Date.now();
    managed.lastNormalizedEventAt = 0;
    managed.busyTurnWatchdogObserved = false;
    managed.toolCallTimestamps.clear();
    recordTurnStart(agentId, managed);
    updateState(agentId, "thinking");
  }

  // Push AgentInfo.pendingPrompt to match the four pending-* flags, emitting
  // agent_updated only on an actual change.
  //
  // getAllAgents() DERIVES the same value, so full_state is correct even if a
  // call site here is ever missed; this exists for the incremental event that
  // keeps an already-connected client live. Idempotent and change-gated, so
  // calling it more often than strictly needed costs nothing.
  function syncPendingPrompt(agentId: string, managed: ManagedAgent) {
    const next = pendingPromptOf(managed);
    if ((managed.info.pendingPrompt ?? null) === next) return;
    for (const event of officeState.updateAgent(agentId, {
      pendingPrompt: next,
    }))
      emit(event);
  }

  type SettledChoiceInteraction = {
    interaction: AgentChoiceInteraction;
    status: "settled" | "canceled";
  };
  const settledChoiceInteractions = new Map<string, SettledChoiceInteraction>();

  function dropSettledChoiceInteractions(agentId: string) {
    for (const [interactionId, settled] of settledChoiceInteractions) {
      if (settled.interaction.agentId === agentId) {
        settledChoiceInteractions.delete(interactionId);
      }
    }
  }

  type ClaimedChoiceInteraction = {
    interaction: AgentChoiceInteraction;
    value: string | null;
  };

  function openChoiceInteraction(
    agentId: string,
    kind: AgentChoiceInteractionKind,
    title: LogText,
    instruction: LogText,
    choices: readonly ChoiceInput[],
    extra?: Pick<AgentChoiceInteraction, "permission">,
  ) {
    const managed = agents.get(agentId);
    if (!managed) return;
    // One retry record per agent is enough: opening a new interaction proves
    // the previous response is no longer the interaction a client can answer.
    dropSettledChoiceInteractions(agentId);
    const interaction: AgentChoiceInteraction = {
      id: crypto.randomUUID(),
      agentId,
      kind,
      ...choiceCardFields(title, instruction, choices),
      ...(extra?.permission ? { permission: extra.permission } : {}),
    };
    // A client holds the cards it was sent until it hears they are gone, so
    // a replaced interaction must be removed out loud. Otherwise the client
    // keeps showing a card that no click can answer.
    const replaced = managed.pendingInteraction;
    if (replaced) {
      managed.pendingInteractionRemoved = {
        interactionId: replaced.id,
        agentId: replaced.agentId,
      };
    }
    managed.pendingResume = kind === "resume";
    managed.pendingModelPick = kind === "model";
    managed.pendingEffortPick = kind === "effort";
    managed.pendingInteraction = interaction;
    managed.pendingInteractionAdded = interaction;
    // updateState is the one funnel that synchronizes the legacy badge and
    // publishes the structured lifecycle event.
    updateState(agentId, managed.info.state);
  }

  function settleChoiceInteraction(
    managed: ManagedAgent,
    interaction: AgentChoiceInteraction,
    value: string | null,
  ): ClaimedChoiceInteraction | null {
    if (managed.pendingInteraction?.id !== interaction.id) {
      return null;
    }
    managed.pendingResume = false;
    managed.pendingModelPick = false;
    managed.pendingEffortPick = false;
    managed.pendingInteraction = null;
    managed.pendingInteractionRemoved = {
      interactionId: interaction.id,
      agentId: interaction.agentId,
    };
    settledChoiceInteractions.set(interaction.id, {
      interaction,
      status: value === null ? "canceled" : "settled",
    });
    // The click and typed paths both settle through updateState, which clears
    // the compatibility badge and emits removal without an intervening await.
    updateState(interaction.agentId, managed.info.state);
    return { interaction, value };
  }

  // Whether the member usage cap covers a queued item (Isomux PM ruling,
  // 2026-10-02): a human's own input by that human's role, anything else by
  // the receiving agent's manager.
  function queuedItemCapped(managed: ManagedAgent, m: QueuedMessage): boolean {
    // A handoff brief passed the cap in handoffBody, before the old session
    // went; refusing it here would lose it.
    if (m.handoff) return false;
    return m.sender.kind === "user"
      ? directInputCapped(m.sender.username)
      : managerCapped(managed.info.userId);
  }

  // The account an agent's next turn bills: the installed session's, or the
  // last launch's for a dormant agent (its next session resumes on the same
  // root). Advisory only - turn start reads the installed session.
  function nextBillingAccount(managed: ManagedAgent): BillingAccount {
    if (managed.billingAccount !== undefined) return managed.billingAccount;
    try {
      return billingAccountFor(
        managed.info.agentType,
        buildEnvForUserId(managed.info.userId),
      );
    } catch {
      return null;
    }
  }

  // Input from no human (agent, scheduled, cron-run, app, handoff) to an agent
  // the cap covers gets its refusal at send time, so the sender hears it.
  // enqueueMessage is synchronous, so this answers from the cap's last reading
  // for the account (prepareEnqueue takes one first). With none, the item is
  // accepted. Turn start remains the authoritative check.
  function enqueueCapRefusal(
    managed: ManagedAgent,
    sender: QueuedMessage["sender"],
  ): EnqueueResult | null {
    if (sender.kind === "user") return null;
    if (!memberUsageCap().isEnabled() || !managerCapped(managed.info.userId))
      return null;
    const admission = memberUsageCap().peek(nextBillingAccount(managed));
    if (admission?.kind !== "refused") return null;
    return {
      ok: false,
      error: "usage_cap",
      status: 429,
      usageCap: { retryAtMs: admission.retryAtMs },
    };
  }

  // Take a reading for the cap's early refusal before a synchronous enqueue.
  async function prepareEnqueue(agentId: string): Promise<void> {
    const managed = agents.get(agentId);
    if (!managed) return;
    if (!memberUsageCap().isEnabled() || !managerCapped(managed.info.userId))
      return;
    await memberUsageCap().admit(nextBillingAccount(managed));
  }

  // The member usage heads-up: office usage is close to today's member line.
  // One entry per chat per day of the weekly window.
  function logUsageHeadsUp(
    managed: ManagedAgent,
    headsUp: { dayStartMs: number },
  ): void {
    if (managed.usageHeadsUpDay === headsUp.dayStartMs) return;
    managed.usageHeadsUpDay = headsUp.dayStartMs;
    addLogEntry(managed.info.id, "system", usageHeadsUpText());
  }

  // A turn the member usage cap refused before send: say why in the chat and
  // put the agent back at rest. The input is not run later.
  function refuseForUsageCap(
    agentId: string,
    managed: ManagedAgent,
    err: UsageCapError,
  ): void {
    addLogEntry(agentId, "error", usageCapText(err));
    updateState(agentId, "waiting_for_response");
  }

  function clearPermissionPrompt(agentId: string, managed: ManagedAgent) {
    managed.pendingPermission = null;
    const interaction = managed.pendingInteraction;
    if (interaction?.kind === "permission") {
      settleChoiceInteraction(managed, interaction, null);
    } else {
      syncPendingPrompt(agentId, managed);
    }
  }

  type QueuedPermission = ManagedAgent["queuedPermissions"][number];

  function queuedAsPending({
    event,
    inputSummary,
  }: Omit<QueuedPermission, "session">): NonNullable<
    ManagedAgent["pendingPermission"]
  > {
    return {
      approvalId: event.approvalId,
      toolName: event.toolName,
      inputSummary,
      allowPersistent: Boolean(event.allowPersistentLabel),
      allowPrefixLabel: event.allowPrefixLabel,
    };
  }

  // Open the card for one permission request and park the agent on it.
  // What a permission card shows besides its title (the Inbox card has no
  // chat above it): the backend's reason and the tool input, redacted as
  // log text is. A redaction that throws leaves them out, never unredacted:
  // the card still opens, so the agent never parks with nothing to answer.
  function cardFacts(
    ev: QueuedPermission["event"],
  ): Pick<AgentChoiceInteraction, "permission"> {
    try {
      return {
        permission: redactLogEntry({
          ...(ev.description ? { description: ev.description } : {}),
          input: permissionCardInput(ev.toolName, ev.input),
        }),
      };
    } catch {
      console.error("Permission card redaction failed; facts left out.");
      return {};
    }
  }

  function showPermissionPrompt(
    agentId: string,
    managed: ManagedAgent,
    ev: QueuedPermission["event"],
    inputSummary: Record<string, string>,
  ) {
    // Build the /resolve prompt. The backend owns the SDK resolver and
    // states per request which persistent choices it can represent.
    emitEphemeralLog(agentId, "system", permissionPromptLines(ev), {
      interactionFallback: true,
    });
    managed.pendingPermission = queuedAsPending({ event: ev, inputSummary });
    openChoiceInteraction(
      agentId,
      "permission",
      ev.title ?? msg("choices.permission.title", { tool: ev.toolName }),
      msg("choices.permission.instruction"),
      permissionInteractionChoices(
        ev.allowPersistentLabel,
        ev.allowPrefixLabel,
      ),
      cardFacts(ev),
    );
    managed.pendingPermission.interactionId = managed.pendingInteraction?.id;
    updateState(agentId, "waiting_for_response");
  }

  // After an answer, open the oldest waiting request. A request from a
  // session that is no longer current has no resolver left to answer.
  function showNextPermission(agentId: string, managed: ManagedAgent) {
    if (managed.pendingPermission) return;
    for (;;) {
      const next = managed.queuedPermissions.shift();
      if (!next) return;
      if (next.session === managed.sessionManager.session) {
        showPermissionPrompt(agentId, managed, next.event, next.inputSummary);
        return;
      }
      recordPermissionOutcome(
        agentId,
        queuedAsPending(next),
        "canceled",
        msg("systemEntries.permissionOutcome.sessionChanged"),
      );
    }
  }

  // Settle the open request and every waiting one without a backend answer:
  // their session is closing or gone, and the backend's close() denies them.
  function cancelPermissionRequests(
    agentId: string,
    managed: ManagedAgent,
    outcome: "canceled" | "session_gone",
    label: string | LogMessage,
    username?: string,
    device?: string,
  ) {
    const open = managed.pendingPermission;
    const queued = managed.queuedPermissions.splice(0);
    if (open)
      recordPermissionOutcome(agentId, open, outcome, label, username, device);
    if (open || managed.pendingInteraction?.kind === "permission")
      clearPermissionPrompt(agentId, managed);
    for (const request of queued) {
      recordPermissionOutcome(
        agentId,
        queuedAsPending(request),
        outcome,
        label,
        username,
        device,
      );
    }
  }

  function recordPermissionOutcome(
    agentId: string,
    pending: NonNullable<ManagedAgent["pendingPermission"]>,
    outcome: ApprovalDecision["kind"] | "session_gone" | "canceled" | "failed",
    label: string | LogMessage,
    username?: string,
    device?: string,
  ): void {
    const actor = buildUserMeta(username, device);
    addLogEntry(
      agentId,
      "system",
      msg("systemEntries.permissionChoice", { label }),
      {
        permissionAudit: {
          event: "outcome",
          toolName: pending.toolName,
          inputSummary: pending.inputSummary,
          outcome,
          ...(actor ? { actor } : {}),
        },
      },
    );
  }

  function claimTypedChoiceInteraction(
    managed: ManagedAgent,
    text: string,
  ): ClaimedChoiceInteraction | null {
    const interaction = managed.pendingInteraction;
    if (!interaction) return null;
    // Permission replies can carry a prefix after the option number, or be
    // free-text denial reasons. Keep the raw typed text for that resolver; the
    // permission branch dismisses its card after it has read the reply.
    if (interaction.kind === "permission") return null;
    const num = parseInt(text.trim(), 10);
    const choice =
      !isNaN(num) && num >= 1 && num <= interaction.choices.length
        ? interaction.choices[num - 1]
        : null;
    return settleChoiceInteraction(managed, interaction, choice?.value ?? null);
  }

  function cancelChoiceInteraction(agentId: string) {
    const managed = agents.get(agentId);
    const interaction = managed?.pendingInteraction;
    if (!managed || !interaction) return;
    settleChoiceInteraction(managed, interaction, null);
  }

  function updateState(agentId: string, state: AgentState) {
    const managed = agents.get(agentId);
    if (!managed) return;
    // Every path that parks an agent on a prompt, and every path that answers
    // one, transitions state immediately afterwards (the four /-command
    // handlers, the approval_request handler, and the permission-reply branch
    // in sendMessage all do). Syncing here therefore covers them all without a
    // lockstep obligation at each site. NOT gated on `state !== prev`: parking
    // at waiting_for_response from waiting_for_response is a real change to
    // pendingPrompt even though the state is unchanged.
    syncPendingPrompt(agentId, managed);
    if (managed.pendingInteractionRemoved) {
      emit({
        type: "interaction_removed",
        ...managed.pendingInteractionRemoved,
      });
      managed.pendingInteractionRemoved = null;
    }
    if (managed.pendingInteractionAdded) {
      emit({
        type: "interaction_added",
        interaction: managed.pendingInteractionAdded,
      });
      managed.pendingInteractionAdded = null;
    }
    if (state === "thinking" && managed.info.state !== "thinking") {
      managed.thinkingStartedAt = Date.now();
    }
    // A busy state with no owned turn is a turn the engine runs on its own
    // (processNormalizedEvent): the only event with no owned turn that sets
    // one. It resets nothing an owned turn's start resets: the agent did not
    // take up the member's work again.
    const ownedBusy =
      (state === "thinking" || state === "tool_executing") &&
      managed.turnStartedAt !== 0;
    // The agent works again: a pending resume after a usage limit is not
    // needed. A pending resume is armed at a turn's end, after that turn's
    // last busy state.
    if (ownedBusy) {
      dropLimitResume(agentId, managed, { turnStarts: true });
      // A new turn: an error entry from before it is not this turn's.
      managed.lastErrorText = null;
    }
    const prev = managed.info.state;
    // A turn was live: busy, or parked on a prompt with its deferred open.
    const turnWasLive =
      prev === "thinking" ||
      prev === "tool_executing" ||
      managed.sessionManager.pendingTurn !== null;
    const current = managed.info.failure ?? null;
    const failure = failureOnMove(managed, state, ownedBusy);
    for (const event of officeState.updateAgent(
      agentId,
      failure === current ? { state } : { state, failure },
    ))
      emit(event);
    if (state !== "thinking" && state !== "tool_executing") {
      scheduleTurnRecordClear(agentId);
      deliveries.check(agentId);
    }

    // Turn-end activity stamp: entering a queue-idle state means the turn just
    // finished, so reset the idle clock here too (not only at turn start). "Idle
    // N min" should mean "quiet for N min" - otherwise a long turn that ends
    // would be demoted by the very next sweep and a member follow-up moments later
    // would eat a cold resume.
    if (state !== prev && isQueueIdleState(state)) {
      managed.lastActiveAt = Date.now();
    }

    // A process that an environment change marked while it was busy is released
    // at the end of its turn, unless it runs background work. A queued message
    // does not wait for this: the flush releases it itself before it sends.
    if (
      state !== prev &&
      isQueueIdleState(state) &&
      managed.sessionManager.envStale
    )
      releaseForEnv(agentId);

    // Trigger queue flush on transition into an idle state. Swapping into the
    // same state is a no-op so we don't re-fire the trigger from intra-state
    // edits.
    if (state !== prev && isQueueIdleState(state))
      requestFlush(agentId, "state-transition");

    // A turn ended in error: what queued during it waits for no new message.
    if (state === "error" && prev !== "error" && turnWasLive)
      scheduleFailedTurnRecovery(agentId, managed);
  }

  // The recovery of a queue that a failed turn left (task 394d8430). It
  // waits as a death line does (afterStopShows), so a server stop that killed
  // the engine shows first (the restart wake owns the queue then), and the
  // turn owner's catch has settled. It waits after the death's lines and
  // failure record, which its new turn clears. Then it starts what an
  // incoming message starts: once per failure streak, since a send the
  // engine never took, or a dropped session's requeue, leaves the queue as
  // long as it was.
  const failedTurnRecoveries = new Map<string, () => void>();
  function scheduleFailedTurnRecovery(
    agentId: string,
    managed: ManagedAgent,
  ): void {
    if (managerStopped || failedTurnRecoveries.has(agentId)) return;
    const cancel = afterStopShows(deathClock, () => {
      failedTurnRecoveries.delete(agentId);
      // A timer callback: an uncaught rejection would end the server.
      recoverQueueAfterFailedTurn(agentId, managed).catch((err: unknown) =>
        console.error(
          `Agent ${agentId}: the recovery after a failed turn failed:`,
          errMessage(err),
        ),
      );
    });
    failedTurnRecoveries.set(agentId, cancel);
  }

  // What waits for the recovery, or null when it has nothing to do.
  function failedTurnLeft(agentId: string, managed: ManagedAgent) {
    if (managerStopped || isServerStopping()) return null;
    if (agents.get(agentId) !== managed || managed.info.state !== "error")
      return null;
    // An incoming message claimed it already; an abort or a swap owns it.
    if (managed.autoResumeInProgress) return null;
    if (managed.sessionManager.aborting || managed.sessionManager.swapping)
      return null;
    // A hold's release owns the delivery.
    if (queueHeld(managed)) return null;
    // A usage limit stopped the turn: the limit resume, when on, delivers
    // the queue at the reset, and a retry now only meets the same limit.
    if (managed.turnFlags.limitStopped) return null;
    if (managed.failedTurnRecoveryUsed) return null;
    const nameless = namelessUnsaved(managed);
    const queued = nameless || unclaimedQueue(managed).length > 0;
    const unsettled = unsettledUnsaved(managed);
    return queued || unsettled ? { nameless, queued, unsettled } : null;
  }

  async function recoverQueueAfterFailedTurn(
    agentId: string,
    managed: ManagedAgent,
  ): Promise<void> {
    if (!failedTurnLeft(agentId, managed)) return;
    // The agent's folder is the one the session starts in: an edit stamps the
    // session with it, and a failed /resume rolls it back.
    const folder = await folderAfterFailedTurn(managed);
    // Read again: the state can move on during the check. From here on, one
    // synchronous step.
    const left = failedTurnLeft(agentId, managed);
    if (!folder || !left) return;
    if (folder.problem) {
      console.log(
        `[resume] agent ${agentId}: a turn ended in error and its folder is ${folder.problem.kind}; what waits goes with the next message`,
      );
      if (folder.line) addLogEntry(agentId, "system", folder.line);
      return;
    }
    const { nameless, queued, unsettled } = left;
    managed.failedTurnRecoveryUsed = true;
    console.log(
      `[resume] agent ${agentId}: a turn ended in error with ${managed.messageQueue.length} queued${unsettled ? " and messages the engine may not have saved" : nameless ? " and messages its process took before it reported a session" : ""}; recovering to deliver them`,
    );
    const sessionId = resumeIdOrDrop(agentId, managed);
    // A drop put the record back in the queue: the plain recovery sends it.
    if (queued || sessionId === null || !unsettledUnsaved(managed))
      claimAutoResume(agentId, managed, sessionId);
    else claimUnsavedRecovery(agentId, managed, sessionId);
  }

  // The failed-turn recovery of a record alone. The session is resumed in a
  // new process, which closes the one that took the record, and the engine is
  // asked what it saved. What it never saved is delivered; when it saved
  // everything, the cut turn is not recovered and the agent stays in error,
  // so the member still sees that the last turn failed. That ends the
  // recovery's streak: a later requeue gets its own.
  function claimUnsavedRecovery(
    agentId: string,
    managed: ManagedAgent,
    sessionId: string,
  ): void {
    if (managed.autoResumeInProgress) return;
    managed.autoResumeInProgress = true;
    const recovery = (async () => {
      try {
        await recoverOwnedSession(agentId, managed, sessionId);
        await managed.sessionManager.replaceWith(managed, sessionId);
        if (agents.get(agentId) !== managed) return;
        await reconcileUnsavedDelivery(agentId, managed);
        if (agents.get(agentId) !== managed || managed.info.state !== "error")
          return;
        if (unclaimedQueue(managed).length > 0)
          updateState(agentId, "waiting_for_response");
        else managed.failedTurnRecoveryUsed = false;
      } catch (err) {
        console.error(
          `Agent ${agentId}: the recovery of unsaved messages failed:`,
          errMessage(err),
        );
      }
    })();
    void recovery.finally(() => {
      managed.autoResumeInProgress = false;
    });
  }

  // A drop put messages back in the queue of an errored agent: nothing else
  // would start their turn until a new message arrives.
  function recoverRequeueInError(
    agentId: string,
    managed: ManagedAgent,
    resent: number,
  ): void {
    if (resent > 0 && managed.info.state === "error")
      scheduleFailedTurnRecovery(agentId, managed);
  }

  // A caller's turn failed after its backend sent auth_needed: the event
  // handler already wrote the sign-in card (and the error line, when Isomux
  // wrote the error). Consume any echo stamp that handler armed for this
  // catch, so it cannot hide a later failure, and keep the desk waiting for
  // the member.
  function keepWaitingForSignIn(agentId: string, managed: ManagedAgent) {
    managed.sessionManager.lastBackendFailure = null;
    updateState(agentId, "waiting_for_response");
  }

  // The desk after a session could not start: "error". A start that a move of
  // the agent refused is no failure: the agent runs as before, after the move.
  function sessionStartFailed(agentId: string, err: unknown): void {
    if (!(err instanceof AgentMovingError)) {
      updateState(agentId, "error");
      return;
    }
    const state = agents.get(agentId)?.info.state;
    if (state === "thinking" || state === "tool_executing")
      updateState(agentId, "waiting_for_response");
  }

  const turnHadOutput = ({ turnFlags }: ManagedAgent): boolean =>
    turnFlags.wroteText || turnFlags.toolRan;

  // The holds of endDeliveries, for stop().
  const deathHolds = new Set<() => void>();

  // Tells the message log how a turn ended. `error`: a failure's text. A death
  // that can be the server's own stop is told only when that stop would have
  // shown; the office goes on with the work of a stop after the boot.
  function endDeliveries(agentId: string, end: TurnEnd, error = ""): void {
    if (end.kind !== "failed" || !deathCouldBeServerStop(error)) {
      deliveries.turnEnded(agentId, end);
      deliveries.check(agentId);
      return;
    }
    if (managerStopped) return;
    deliveries.turnDied(agentId, end);
    const cancel = afterStopShows(deathClock, () => {
      deathHolds.delete(cancel);
      deliveries.deathShown(agentId);
      deliveries.check(agentId);
    });
    deathHolds.add(cancel);
  }

  // A rejected turn, in the catch of the caller that owns it (sendMessage,
  // flushQueue, the auto-handoff brief and the command turn of a skill or
  // `/plan <text>`), after that caller handled its own session swaps. One
  // handler, so a failure reads and ends the same on every path. `frame` wraps
  // an error we could not classify, in the caller's own wording; `label`
  // names the path in the server log.
  function ownedTurnFailure(
    agentId: string,
    managed: ManagedAgent,
    err: unknown,
    opts: {
      username?: string;
      label: string;
      frame: (error: LogMessage | string) => LogText;
      // The send the engine refused before taking it goes back to the queue
      // here, when the caller does not keep it there.
      requeue?: () => void;
    },
  ): void {
    if (err instanceof UsageCapError) {
      refuseForUsageCap(agentId, managed, err);
      return;
    }
    checkMemberFolder(agentId, managed);
    endDeliveries(
      agentId,
      {
        kind: managed.sessionManager.aborting ? "stopped" : "failed",
        output: turnHadOutput(managed),
      },
      errMessage(err),
    );
    if (
      err instanceof StoredSessionNotFoundError &&
      sessionGoneAtResume(managed, err.sessionId)
    ) {
      console.log(
        `[resume] agent ${agentId}: ${managed.info.agentType} has no stored session ${err.sessionId}: ${errMessage(err)}`,
      );
      recoverGoneSession(
        agentId,
        managed,
        err.beforeSend ? opts.requeue : undefined,
      );
      return;
    }
    if (err instanceof BackendNotConfiguredError) {
      // Backend can't run at all (CLI missing, signed out, etc.).
      // surfaceBackendNotConfigured emits the hint+card, holds the kept
      // queue (so the updateState transition it makes does not re-fire
      // flushQueue and double-emit the hint), and transitions state to
      // waiting_for_response.
      surfaceBackendNotConfigured(agentId, managed, err);
      return;
    }
    if (err instanceof ProviderCapacityError) {
      updateState(agentId, "waiting_for_response");
      return;
    }
    if (err instanceof AuthNeededError) {
      keepWaitingForSignIn(agentId, managed);
      return;
    }
    console.error(`Agent ${agentId} ${opts.label} error:`, errMessage(err));
    addCallerFailureEntry(agentId, managed, err, opts.frame);
    updateState(agentId, "error");
  }

  // Log a failed turn from the TURN-OWNING CALLER's catch (ownedTurnFailure).
  // `frame` wraps anything we could not classify, keeping each caller's
  // existing wording for ordinary failures.
  //
  // Two jobs:
  //   - explain a backend death instead of pasting its raw text, exactly as the
  //     consumer-side sites do. Before this, a death during a QUEUED FLUSH -
  //     the shape of the original incident - still printed "Claude Code process
  //     exited with code 143" verbatim.
  //   - stay QUIET when the consumer already wrote this same explanation and
  //     then rejected our turn, which is what woke us. See
  //     SessionManager.lastBackendFailure for why this is one pipeline rather
  //     than two independent writers.
  function addCallerFailureEntry(
    agentId: string,
    managed: ManagedAgent,
    err: unknown,
    frame: (error: LogMessage | string) => LogText,
  ) {
    const raw = errMessage(err);
    const failure = humanizeBackendFailure(raw);
    const classified = failure.raw !== undefined;
    const text = classified ? failure.text : frame(errorText(err));
    // Consume the stamp whatever we decide, so it can never suppress a second,
    // genuinely new failure later in the agent's life. Compared on the
    // classification rather than the sentence.
    const echoed = managed.sessionManager.lastBackendFailure === failure.id;
    managed.sessionManager.lastBackendFailure = null;
    // Only a CLASSIFIED death is ever suppressed. Two unrelated consecutive
    // errors that happen to share wording both still surface.
    if (echoed && classified) return;
    writeUnlessServerStop(agentId, raw, () =>
      addLogEntry(
        agentId,
        "error",
        text,
        classified ? { backendFailureRaw: raw } : undefined,
      ),
    );
  }

  // Every transcript write of this manager goes through these two: a stopped
  // manager writes none (stop()).
  function appendLog(agentId: string, sessionId: string, entry: LogEntry) {
    if (!managerStopped) appendLogToDisk(agentId, sessionId, entry);
  }
  function appendLogOrThrow(
    agentId: string,
    sessionId: string,
    entry: LogEntry,
  ) {
    if (!managerStopped) appendLogToDiskOrThrow(agentId, sessionId, entry);
  }

  // The pre-session file (persistence appendPreSessionLog) holds the
  // non-ephemeral chat lines of an agent with no session id, so the logs API
  // and a restart see them; the agent's next session takes them (system_init
  // backfill). A failed write is logged: the line stays in the chat.
  function appendPreSession(agentId: string, entry: LogEntry) {
    if (managerStopped) return;
    try {
      appendPreSessionLog(agentId, entry);
    } catch (err) {
      console.error("Failed to write log:", err);
    }
  }

  // A chat line to disk where addLogEntry writes it, with no emit.
  function writeChatLine(agentId: string, entry: LogEntry) {
    const sessionId = agents.get(agentId)?.sessionManager.sessionId;
    if (sessionId) appendLog(agentId, sessionId, entry);
    else appendPreSession(agentId, entry);
  }

  // Makes the pre-session file match the chat: the chat's lines while the
  // agent has no session id, no file once it has one.
  function syncPreSessionLog(agentId: string) {
    const managed = agents.get(agentId);
    if (managerStopped || !managed) return;
    const entries = managed.sessionManager.sessionId
      ? []
      : (logCache.get(agentId) ?? []);
    try {
      writePreSessionLog(agentId, entries);
    } catch (err) {
      console.error("Failed to write log:", err);
    }
  }

  // Replaces the chat: the cache, the clients (clear_logs, then each entry)
  // and the pre-session file. Every chat reset goes through here, after the
  // session id is final, so the file follows the chat.
  function resetChat(
    agentId: string,
    entries: LogEntry[],
    opts?: { rollback?: boolean },
  ) {
    logCache.set(agentId, entries);
    emit(
      opts?.rollback
        ? { type: "clear_logs", agentId, rollback: true }
        : { type: "clear_logs", agentId },
    );
    for (const entry of entries) emit({ type: "log_entry", entry });
    syncPreSessionLog(agentId);
  }

  // Returns false only for a `durable` entry whose transcript write failed;
  // such an entry is then neither cached nor emitted. A durable entry on an
  // agent whose session has no id yet goes to the pre-session file and is
  // written by the system_init backfill, as every other entry is.
  function addLogEntry(
    agentId: string,
    kind: LogEntry["kind"],
    content: LogText,
    metadata?: Record<string, unknown>,
    attachments?: Attachment[],
    extra?: Partial<
      Pick<LogEntry, "diff" | "file" | "terminal" | "secretRequest">
    >,
    // `open` goes on the live event only, never on the entry
    // (AgentEvent log_entry).
    opts?: { durable?: boolean; open?: boolean },
  ): boolean {
    const editTurnText = agents.get(agentId)?.editTurnText;
    if (kind === "error" && editTurnText !== undefined)
      metadata = { [FAILED_EDIT_TEXT_KEY]: editTurnText, ...metadata };
    const entry = prepareLogEntry({
      id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      agentId,
      timestamp: Date.now(),
      kind,
      ...logTextFields(content),
      metadata,
      ...(attachments && attachments.length > 0 ? { attachments } : {}),
      ...(extra ?? {}),
    });
    const managed = agents.get(agentId);
    const sessionId = managed?.sessionManager.sessionId;
    if (opts?.durable && managed && sessionId) {
      try {
        appendLogOrThrow(agentId, sessionId, entry);
      } catch (err) {
        console.error("Failed to write log:", err);
        return false;
      }
    }
    const cached = logCache.get(agentId) ?? [];
    cached.push(entry);
    logCache.set(agentId, cached);
    stashErrorText(managed, entry);
    if (
      managed &&
      (kind === "error" || kind === "system") &&
      namesFolderProblem(content)
    )
      managed.turnFlags.folderTold = true;

    emit(
      opts?.open
        ? { type: "log_entry", entry, open: true }
        : { type: "log_entry", entry },
    );

    if (managed && sessionId) {
      if (!opts?.durable) appendLog(agentId, sessionId, entry);
      countSummaryEntry(managed, sessionId, kind);
    } else if (managed) {
      appendPreSession(agentId, entry);
    }
    return true;
  }

  function addApiTokenOutbound(
    agentId: string,
    tokenName: string,
    text: string,
  ): void {
    addLogEntry(agentId, "api_token_outbound", text, {
      recipient_api_token_name: formatApiTokenName(tokenName),
    });
  }

  // The sender-side record of a message this agent sent to another agent,
  // so the sender's own log search finds what it sent. The chat does not show
  // it: the curl card of the same tool call is the view (Nil, 2026-09-07).
  function addAgentOutbound(
    senderAgentId: string,
    recipientAgentId: string,
    text: string,
    extra: AgentOutboundExtra,
  ): void {
    addLogEntry(senderAgentId, "agent_outbound", text, {
      recipient_agent_id: recipientAgentId,
      recipient_agent_name: getAgentDisplay(recipientAgentId)?.name ?? null,
      ...(extra.messageId !== undefined ? { message_id: extra.messageId } : {}),
      ...(extra.scheduledMessageId !== undefined
        ? { scheduled_message_id: extra.scheduledMessageId }
        : {}),
      ...(extra.scheduledFor !== undefined
        ? { scheduled_for: extra.scheduledFor }
        : {}),
    });
    // The office view flies an envelope between the two desks. Only within
    // one room: a view draws one room, and the sender's room ACL is then the
    // audience of both agents.
    const from = getAgent(senderAgentId);
    const to = getAgent(recipientAgentId);
    if (from && to && from.id !== to.id && from.roomId === to.roomId)
      emit({
        type: "agent_message_flight",
        fromAgentId: senderAgentId,
        toAgentId: recipientAgentId,
      });
  }

  // Emit a log entry to the UI only (not persisted to disk) - for ephemeral
  // messages like /resume, permission prompts, etc.
  // Entries are tagged ephemeral:true so appendLog and the system_init backfill
  // both skip them. They still go into logCache so the UI shows them, but they
  // vanish on server restart.
  function emitEphemeralLog(
    agentId: string,
    kind: LogEntry["kind"],
    content: LogText,
    metadata?: Record<string, unknown>,
    extra?: Partial<Pick<LogEntry, "diff" | "file">>,
  ) {
    const entry: LogEntry = {
      id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      agentId,
      timestamp: Date.now(),
      kind,
      ...logTextFields(content),
      metadata,
      ...(extra ?? {}),
      ephemeral: true,
    };
    const cached = logCache.get(agentId) ?? [];
    cached.push(entry);
    logCache.set(agentId, cached);
    stashErrorText(agents.get(agentId), entry);
    emit({ type: "log_entry", entry });
  }

  // An error entry's text, for the failure record of the turn it ends
  // (ManagedAgent.lastErrorText).
  function stashErrorText(
    managed: ManagedAgent | undefined,
    entry: LogEntry,
  ): void {
    if (!managed || entry.kind !== "error") return;
    // The record reaches agents.json and every viewer of the agent: the
    // redacted text, as a stored log entry has (an ephemeral entry is not
    // prepared).
    const stored = prepareLogEntry(entry);
    managed.lastErrorText = {
      content: stored.content,
      ...(stored.message !== undefined ? { message: stored.message } : {}),
      at: stored.timestamp,
    };
  }

  // The one writer of the topic state. It goes through officeState so a
  // client that connects during a generation gets it in its snapshot.
  function setTopicState(agentId: string, state: TopicState) {
    if (officeState.getAgent(agentId)?.topicState === state) return;
    for (const event of officeState.updateAgent(agentId, {
      topicState: state,
    }))
      emit(event);
  }

  // Only an empty topic fills by itself. A label changes only by the ↻ button
  // (resetTopic), an edit (setTopic) or a new conversation.
  function maybeFillTopic(agentId: string, managed: ManagedAgent) {
    if (managed.info.topic === null && managed.info.topicState !== "generating")
      void generateTopic(agentId); // fire-and-forget
  }

  // After a failed topic, automatic triggers wait this long for the same
  // model, doubling per further failure up to the cap. Without it a slow
  // model failed and logged once per message.
  const TOPIC_RETRY_BASE_MS = 10 * 60_000;
  const TOPIC_RETRY_MAX_MS = 24 * 60 * 60_000;

  // Generate a short topic label for an agent's conversation. The topic keeps
  // its value while this runs, and a failure leaves it as it was. The manual
  // refresh passes manual: true to skip the failure backoff.
  async function generateTopic(
    agentId: string,
    opts: { manual?: boolean } = {},
  ) {
    const managed = agents.get(agentId);
    if (
      !managed ||
      managed.info.topicState === "generating" ||
      !managed.info.capabilities.topicGen
    )
      return;
    // Null when the env does not build: the run below fails and reports it.
    let target: OneShotTarget | null;
    try {
      target = oneShotTarget(managed);
    } catch {
      target = null;
    }
    // The backoff follows the model and the account that answer the
    // one-shot: a move to the office sign-in labels at once. A /clear keeps
    // it: the model is still slow.
    const backoffKey = oneShotBackoffKey(managed, target);
    const backoff = managed.topicBackoff;
    if (
      !opts.manual &&
      backoff &&
      backoff.key === backoffKey &&
      Date.now() < backoff.retryAt
    )
      return;
    // OpenCode's free usage limit refused this office free model lately: a
    // one-shot would only use more of it.
    if (
      !opts.manual &&
      managed.info.officeFreeModel !== undefined &&
      managed.openCodeFreeLimitAt !== undefined &&
      limitResumeClock.now() - managed.openCodeFreeLimitAt <
        OPENCODE_FALLBACK_RETRY_MS
    )
      return;
    // Captured before the first await. A path that bumps the token (/clear,
    // /resume, fork, a typed topic) also clears the flag, and this call then
    // drops its result and leaves the flag to whoever runs next.
    const startToken = managed.topicGenToken;
    const current = () =>
      agents.has(agentId) && managed.topicGenToken === startToken;
    setTopicState(agentId, "generating");
    // What the run ends with: null, or why it gave no label.
    let outcome: TopicState = null;
    try {
      target ??= oneShotTarget(managed);
      // A signed-out engine cannot label: skip it instead of failing the call.
      const signIn = target;
      if (
        await hostWork.run(agentId, "the topic", () =>
          agentIsKnownUnauthenticated(managed, signIn),
        )
      )
        return;
      if (!current()) return;

      // Build context: first user message + last 5 user messages. The
      // labeller sees only user messages: assistant text in the prompt biases the model toward whatever the agent happened to quote /
      // paste from files, which produces confidently-wrong labels rooted in
      // incidental content (e.g. a labeller fed a file-read snippet describing
      // mermaid will label the conversation "mermaid" even if the user never
      // asked about mermaid). Restricting to user messages anchors the label
      // to what the user actually said. Each message is capped at 1000 chars
      // so a single long bug report doesn't crowd out the rest.
      const logs = logCache.get(agentId) ?? [];
      const userEntries = logs.filter(isTopicSource);
      const firstUserMsg = userEntries[0];
      // Nothing to label: keep the topic as it is.
      if (!firstUserMsg) return;

      const CAP = 1000;
      const lastFive = userEntries.slice(-5);
      let context: string;
      if (userEntries.length <= 1) {
        context = `User message: ${firstUserMsg.content.slice(0, CAP)}`;
      } else {
        const recent = lastFive.filter((e) => e.id !== firstUserMsg.id);
        context =
          `First message: ${firstUserMsg.content.slice(0, CAP)}\n\nRecent messages:\n` +
          recent.map((e) => `User: ${e.content.slice(0, CAP)}`).join("\n");
      }

      // System framing matters: without it, Sonnet occasionally roleplayed as the
      // agent in the conversation and "responded" to the task (e.g. asking for
      // file access) instead of labelling. Wrapping the snippet in a tag and
      // pinning the model to a labeller role suppresses that.
      const topicSystemPrompt = `You are a labelling tool. You receive a snippet of a conversation between a user and an AI assistant and you output a short topic label that summarizes what the conversation is about. You are NOT the assistant in the conversation, you do NOT have access to any files or systems mentioned, and you must NOT attempt to do the task. You only label.`;
      const prompt = `<conversation>\n${context}\n</conversation>\n\nOutput ONLY a topic label, max 8 words. No quotes, no trailing punctuation.`;

      const text = await hostWork.run(agentId, "the topic", (signal) =>
        runOneShot(managed, prompt, topicSystemPrompt, signIn, signal),
      );
      if (!current()) return;
      managed.topicBackoff = null;
      const topic = text.trim().slice(0, 80);
      if (topic === "") return;
      for (const event of officeState.setTopic(agentId, topic)) emit(event);
      // sessions.json keeps the topic for the resume list and a restore.
      // The conversation the labelled chat belongs to (a /resume pick that
      // drains has already moved sessionId to its target).
      const chatSessionId = managed.sessionManager.chatSessionId;
      if (chatSessionId) persistSessionTopic(agentId, chatSessionId, topic);
    } catch (err) {
      // No failure: a later message asks again.
      if (err instanceof AgentMovingError) return;
      if (err instanceof OpenCodeFreeLimitError) {
        managed.openCodeFreeLimitAt = limitResumeClock.now();
        openCodeFreeLimit.record();
      }
      const text = errMessage(err);
      // Auth-error topic-gen failures are expected when the agent is in the
      // not-yet-signed-in state - the user already sees the auth card in
      // chat, so the server-side log is just noise. Suppress those
      // specifically; keep other failures visible for debugging. They start
      // no wait either: with no earlier label, the cheap subprocess retries
      // on each message until sign-in, and a recovered account labels at once.
      if (!detectAgentAuthError(managed, text, target ?? undefined)) {
        outcome =
          err instanceof OneShotUsageLimitError ? "usage_limit" : "failed";
        const failures =
          managed.topicBackoff?.key === backoffKey
            ? managed.topicBackoff.failures + 1
            : 1;
        const waitMs = Math.min(
          TOPIC_RETRY_BASE_MS * 2 ** (failures - 1),
          TOPIC_RETRY_MAX_MS,
        );
        const now = Date.now();
        const retryAt = oneShotRetryAt(err, now + waitMs);
        managed.topicBackoff = { key: backoffKey, failures, retryAt };
        console.error(
          `Topic generation failed for ${agentId}:`,
          text,
          `(next automatic attempt in ${Math.round((retryAt - now) / 60_000)} min)`,
        );
      }
    } finally {
      if (current()) setTopicState(agentId, outcome);
    }
  }

  // The one-shot model for the topic and the conversation summary is
  // backend-specific: Claude uses sonnet (cheap); Codex uses its default GPT-5
  // family. Per-backend `oneShotPrompt` honors the modelFamily arg, so we let
  // the backend pick something sensible.
  function oneShotModel(managed: ManagedAgent): string {
    return managed.info.agentType === "claude"
      ? "sonnet"
      : managed.info.modelFamily;
  }

  // The env a one-shot runs in, and the account folder it bills (Claude,
  // Codex; "" for OpenCode). Throws when the env does not build.
  type OneShotTarget = {
    env: { [key: string]: string | undefined } | undefined;
    account: string;
  };
  function oneShotTarget(managed: ManagedAgent): OneShotTarget {
    const provider = managed.info.agentType;
    if (provider === "opencode")
      return {
        env: buildOpenCodeLaunchEnvironmentForUserId(managed.info.userId),
        account: "",
      };
    const env = oneShotEnv(managed, oneShotModel(managed));
    return {
      env,
      account: effectiveProviderDirectory(
        provider,
        env ?? officeAgentHost().baseEnv(),
      ),
    };
  }

  function oneShotBackoffKey(
    managed: ManagedAgent,
    target: OneShotTarget | null,
  ): string {
    return `${managed.info.agentType}:${oneShotModel(managed)}:${target?.account ?? ""}`;
  }

  async function runOneShot(
    managed: ManagedAgent,
    prompt: string,
    systemPrompt: string,
    target: OneShotTarget,
    signal: AbortSignal,
  ): Promise<string> {
    const { userId, agentType } = managed.info;
    await prepareOfficeLogin(userId, agentType, target.account || null);
    return getBackend(managed.info.agentType).oneShotPrompt(prompt, {
      officeAuth: officeAuthFor(managed, target.env),
      isolation: sessionIsolationForm({
        agentType: managed.info.agentType,
        codexSandbox: managed.info.codexSandbox,
        access: agentAccessOf(managed.info),
      }),
      cwd: managed.info.cwd,
      modelFamily: oneShotModel(managed),
      systemPrompt,
      env: target.env,
      access: agentAccessOf(managed.info),
      signal,
      ...(managed.info.agentType === "opencode"
        ? {
            environmentKey: environmentSourceKeyForUserId(managed.info.userId),
            environmentRevision: openCodeEnvironmentRevisionForUserId(
              managed.info.userId,
            ),
            skillPaths: openCodeSkillPathsForUserId(managed.info.userId),
          }
        : {}),
    });
  }

  // A one-shot prompt in a member's env, for an agent that does not exist
  // yet: the office's check that a free OpenCode model answers.
  function oneShotForUser(
    userId: string,
    agentType: AgentBackendType,
    modelFamily: string,
    prompt: string,
  ): Promise<string> {
    return runForMember(userId, "a test prompt", (signal) =>
      getBackend(agentType).oneShotPrompt(prompt, {
        modelFamily,
        signal,
        ...(agentType === "opencode"
          ? {
              env: buildOpenCodeLaunchEnvironmentForUserId(userId),
              environmentKey: environmentSourceKeyForUserId(userId),
              environmentRevision: openCodeEnvironmentRevisionForUserId(userId),
              skillPaths: openCodeSkillPathsForUserId(userId),
            }
          : {
              env: buildEnvForUserId(
                userId,
                undefined,
                engineEnvOptions(agentType),
              ),
            }),
      }),
    );
  }

  // Conversation summaries (internal-docs/conversation-summary-design.md):
  // a paragraph per session for log search, written by the topic's one-shot
  // model. The summarizer reads the session's own file, never logCache, which
  // after a fork also holds the parent's entries.
  const summaryLogSource = fileLogSource(join(STATE_ROOT, "logs"));
  const sessionSummarizer = createSessionSummarizer({
    loadEntries: (agentId, sessionId) =>
      summaryLogSource.readEntries(agentId, sessionId),
    loadState: loadSessionSummaryState,
    persist: persistSessionSummary,
    backoffKey: (agentId) => {
      const managed = agents.get(agentId);
      if (!managed?.info.capabilities.topicGen) return null;
      let target: OneShotTarget | null;
      try {
        target = oneShotTarget(managed);
      } catch {
        target = null;
      }
      return oneShotBackoffKey(managed, target);
    },
    summarize: async (agentId, prompt) => {
      const managed = agents.get(agentId);
      if (!managed) return null;
      try {
        return await hostWork.run(agentId, "a summary", async (signal) => {
          const target = oneShotTarget(managed);
          // A signed-out engine cannot summarize: skip instead of failing.
          if (await agentIsKnownUnauthenticated(managed, target)) return null;
          return runOneShot(
            managed,
            prompt.prompt,
            prompt.systemPrompt,
            target,
            signal,
          );
        });
      } catch (err) {
        // Skipped too: a later trigger writes it.
        if (err instanceof AgentMovingError) return null;
        throw err;
      }
    },
    isAuthError: (agentId, message) => {
      const managed = agents.get(agentId);
      if (!managed) return false;
      let target: OneShotTarget | undefined;
      try {
        target = oneShotTarget(managed);
      } catch {
        target = undefined;
      }
      return detectAgentAuthError(managed, message, target);
    },
    now: Date.now,
  });

  const SUMMARY_KINDS: readonly LogEntry["kind"][] = TIERS.conversation ?? [];

  // Counts a conversation entry written to a session for the rolling trigger.
  // Keyed by session, so a session switch starts again at 0 with no reset at
  // the switch sites.
  function countSummaryEntry(
    managed: ManagedAgent,
    sessionId: string,
    kind: LogEntry["kind"],
  ) {
    if (!SUMMARY_KINDS.includes(kind)) return;
    if (managed.summaryPending?.sessionId !== sessionId)
      managed.summaryPending = { sessionId, count: 0 };
    managed.summaryPending.count++;
  }

  // At a turn end: write the current session's paragraph once it has the
  // rolling count of new conversation entries.
  function maybeRollSummary(agentId: string, managed: ManagedAgent) {
    const pending = managed.summaryPending;
    if (
      !pending ||
      pending.sessionId !== managed.sessionManager.sessionId ||
      pending.count < SUMMARY_ROLLING_EVERY
    )
      return;
    pending.count = 0;
    void sessionSummarizer.trigger(agentId, pending.sessionId);
  }

  // A session stops being current: write its paragraph if it has new entries.
  // Called before each assignment that replaces a non-null session id with
  // another one, or after it with the captured old id.
  function summarizeEndedSession(agentId: string, sessionId: string | null) {
    if (sessionId) void sessionSummarizer.trigger(agentId, sessionId);
  }

  // Derive agent state from one normalized event.
  function deriveStateFromEvent(ev: NormalizedEvent): AgentState | null {
    switch (ev.kind) {
      case "assistant_text":
      case "thinking":
      case "turn_started":
        return "thinking";
      case "tool_call":
        return "tool_executing";
      case "turn_completed":
        // On failure, processNormalizedEvent sets "error" inside the body;
        // returning null here avoids clobbering that with "waiting_for_response".
        return ev.status === "completed" ? "waiting_for_response" : null;
      default:
        return null;
    }
  }

  // The engine starts turns of its own (Backend.engineTurns): Claude and
  // OpenCode.
  function engineTurnsOn(managed: ManagedAgent): boolean {
    return getBackend(managed.info.agentType).engineTurns === true;
  }

  // Background work ended with no owned turn, and the engine starts a turn of
  // its own to report it. Until its first event the desk stays idle, and a
  // flush waits (flushStillWanted), so a message does not go into the CLI as
  // that turn starts. If no turn opens, the deadline flushes, and releases a
  // process an environment change marked meanwhile (canReleaseForEnv holds
  // it while the wait runs).
  const engineTurnWaitTimers = new Map<string, ReturnType<typeof setTimeout>>();
  function awaitEngineTurn(agentId: string, managed: ManagedAgent): void {
    const graceMs = deps.engineTurnGraceMs ?? ENGINE_TURN_GRACE_MS;
    managed.engineTurnAwaitedUntil = Date.now() + graceMs;
    const prev = engineTurnWaitTimers.get(agentId);
    if (prev !== undefined) clearTimeout(prev);
    const timer = setTimeout(() => {
      engineTurnWaitTimers.delete(agentId);
      if (agents.get(agentId) !== managed) return;
      if (managed.engineTurnAwaitedUntil === 0) return;
      managed.engineTurnAwaitedUntil = 0;
      if (
        managed.sessionManager.envStale &&
        isQueueIdleState(managed.info.state)
      )
        releaseForEnv(agentId);
      requestFlush(agentId, "engine-turn-wait");
    }, graceMs);
    (timer as { unref?: () => void }).unref?.();
    engineTurnWaitTimers.set(agentId, timer);
  }

  // The wait ends without a flush of its own: the turn opened (its end
  // flushes), an owned turn started, or the agent went.
  function endEngineTurnWait(agentId: string, managed: ManagedAgent): void {
    managed.engineTurnAwaitedUntil = 0;
    const timer = engineTurnWaitTimers.get(agentId);
    if (timer !== undefined) clearTimeout(timer);
    engineTurnWaitTimers.delete(agentId);
  }

  // A turn the engine runs with no owned turn (Claude starts one when
  // background work ends) is tracked here: its activity stamps the idle
  // clock, and an open tool call holds the release (engineTurnHoldsRelease).
  // On an engine that declares such turns (Backend.engineTurns) its events
  // also move the desk to busy (processNormalizedEvent), so a message waits
  // for its end; elsewhere (late Codex activity) they move no desk state.
  // Only the agent's own turn activity counts: a background subagent's
  // events are background work, which stamps no activity. Its end releases a
  // process an environment change marked, as the end of an owned turn does.
  function trackEngineTurn(
    agentId: string,
    managed: ManagedAgent,
    ev: NormalizedEvent,
  ): void {
    if (managed.turnStartedAt !== 0) return;
    if (ev.kind === "turn_completed") {
      if (!managed.engineTurn) return;
      managed.engineTurn = null;
      managed.lastActiveAt = Date.now();
      // After the rest of this event's handling (usage, context and
      // connector refreshes), as an owned turn's release waits for its turn.
      if (managed.sessionManager.envStale)
        queueMicrotask(() => {
          if (isQueueIdleState(managed.info.state)) releaseForEnv(agentId);
        });
      return;
    }
    if (
      ev.kind !== "assistant_text" &&
      ev.kind !== "thinking" &&
      ev.kind !== "tool_call" &&
      ev.kind !== "tool_result" &&
      ev.kind !== "file_view" &&
      ev.kind !== "turn_started"
    )
      return;
    if ((ev.kind === "tool_call" || ev.kind === "tool_result") && ev.subagent)
      return;
    // A result updates an engine turn and never opens one: Codex sends
    // command completions after its owned turn ended.
    if (ev.kind === "tool_result" && !managed.engineTurn) return;
    const now = Date.now();
    if (!managed.engineTurn && engineTurnsOn(managed)) {
      // The desk shows it busy (processNormalizedEvent), so it is a turn in
      // flight: the reports of one name it (inFlightTurnForLogs), and a
      // restart that cuts it wakes the agent, as for an owned turn.
      endEngineTurnWait(agentId, managed);
      managed.toolCallTimestamps.clear();
      recordTurnStart(agentId, managed);
    }
    const turn = (managed.engineTurn ??= {
      startedAt: now,
      lastEventAt: now,
      openTools: new Set(),
    });
    turn.lastEventAt = now;
    if (ev.kind === "tool_call") turn.openTools.add(ev.toolUseId);
    if (ev.kind === "tool_result") turn.openTools.delete(ev.toolUseId);
    managed.lastActiveAt = now;
  }

  // Process one normalized event from a BackendSession stream.
  function processNormalizedEvent(agentId: string, ev: NormalizedEvent) {
    const eventManaged = agents.get(agentId);
    if (eventManaged) agentSplitTracker(eventManaged).observe(ev);
    if (ev.kind === "input_renamed") {
      if (eventManaged && renameUnsavedInput(eventManaged, ev.from, ev.to))
        persistQueueState(agentId, eventManaged);
      return;
    }
    // Background work is not turn activity: it moves no state, stamps no
    // liveness or idle clock (so it holds the idle release only until
    // BACKGROUND_HOLD_MS after the last turn, never longer) and writes no log
    // entry. An equal list sends nothing; an empty one clears with null. A
    // task keeps the start time of its first report.
    if (ev.kind === "background_tasks") {
      if (!eventManaged) return;
      const prev = eventManaged.info.backgroundTasks ?? null;
      const now = Date.now();
      const next =
        ev.tasks.length > 0
          ? ev.tasks.map((t) => ({
              ...t,
              startedAt: prev?.find((p) => p.id === t.id)?.startedAt ?? now,
            }))
          : null;
      if (JSON.stringify(prev) === JSON.stringify(next)) return;
      // One exception to the rule above: an end with no owned turn, on an
      // engine that starts a turn of its own to report it
      // (Backend.engineTurns), seconds before that turn's first event. The
      // idle sweep must not release the process in between: the stamp. That
      // turn stamps the clock anyway, so the stamp extends no hold. And a
      // message sent in between waits for that turn (awaitEngineTurn).
      const ended = prev?.some((p) => !next?.some((t) => t.id === p.id));
      if (
        engineTurnsOn(eventManaged) &&
        eventManaged.turnStartedAt === 0 &&
        ended
      ) {
        eventManaged.lastActiveAt = now;
        if (!eventManaged.engineTurn) awaitEngineTurn(agentId, eventManaged);
      }
      // An end during an owned turn, on an engine that reports it in a turn
      // of its own after that turn (Backend.inTurnBackgroundEndGetsOwnTurn):
      // a handoff after the turn waits for that one (handoffBody).
      if (
        eventManaged.turnStartedAt !== 0 &&
        ended &&
        getBackend(eventManaged.info.agentType)
          .inTurnBackgroundEndGetsOwnTurn === true
      )
        eventManaged.backgroundEndedInTurn = true;
      for (const event of officeState.updateAgent(agentId, {
        backgroundTasks: next,
      }))
        emit(event);
      return;
    }
    if (eventManaged) eventManaged.lastNormalizedEventAt = Date.now();
    // The engine answered its own input while an owned turn runs or waits in
    // the engine: the owned turn's end is still to come. Only what it used
    // counts.
    if (
      ev.kind === "turn_completed" &&
      ev.engineInput &&
      eventManaged &&
      eventManaged.turnStartedAt !== 0
    ) {
      accumulateTurnUsage(eventManaged, ev);
      return;
    }
    // The end of a turn the engine ran on its own while the desk showed it
    // busy. Its idle state is applied after the whole turn_completed
    // handling below, at the end of this function: the idle transition
    // starts the waiting message's turn at once (an engine turn has no
    // pendingTurn for the flush to wait on), and the handling (clearLiveTurn,
    // the unsaved-delivery clear, the limit resume) must not act on that turn.
    const engineTurnEnds =
      ev.kind === "turn_completed" &&
      eventManaged !== undefined &&
      engineBusy(eventManaged);
    // The engine did some work in a turn of its own that ends now (read before
    // trackEngineTurn closes it).
    const engineWorked =
      eventManaged !== undefined && eventManaged.engineTurn !== null;
    if (eventManaged) trackEngineTurn(agentId, eventManaged, ev);
    const newState = deriveStateFromEvent(ev);
    // Activity can arrive after its turn_completed boundary (Codex command
    // completions). Keep the event below, but never let one with no owning
    // live turn put the agent back into a busy state: a stale "thinking" would
    // make beginTurn's idempotency guard skip stamping the NEXT turn's clock.
    // A turn the engine runs on its own counts as live on an engine that
    // declares such turns (Backend.engineTurns): it always ends with a
    // turn_completed. Elsewhere (late Codex activity) it does not.
    const eventHasLiveTurn =
      eventManaged !== undefined &&
      (eventManaged.turnStartedAt !== 0 ||
        (eventManaged.engineTurn !== null && engineTurnsOn(eventManaged)));
    const derivesBusyState =
      newState === "thinking" || newState === "tool_executing";
    if (
      newState &&
      (!derivesBusyState || eventHasLiveTurn) &&
      !engineTurnEnds
    ) {
      // Don't downgrade tool_executing → thinking within the same turn. The
      // original SDK-shape deriveState looked at the whole assistant message
      // and elevated to tool_executing whenever ANY block was a tool_use; in
      // normalized form events arrive per-block, so we keep the elevation
      // sticky until the turn ends.
      const currentState = agents.get(agentId)?.info.state;
      if (!(currentState === "tool_executing" && newState === "thinking")) {
        updateState(agentId, newState);
      }
    }

    // A turn that showed output or ran a tool is not sent again: a resend
    // would run its tools twice.
    if (
      eventManaged?.freeModelResend &&
      (ev.kind === "assistant_text" ||
        ev.kind === "tool_call" ||
        ev.kind === "tool_result" ||
        ev.kind === "file_view" ||
        ev.kind === "approval_request" ||
        ev.kind === "input_request" ||
        ev.kind === "steer_delivered")
    )
      eventManaged.freeModelResend = null;

    switch (ev.kind) {
      case "system_init": {
        const managed = agents.get(agentId);
        // Two paths reach here: (1) a real bootstrap success, sessionId set to
        // the backend's thread id - install session tracking below; (2) the
        // codex bootstrap-failure path emits an empty sessionId so the agent
        // transitions to idle without us pretending it has a usable session,
        // see backends/codex/session.ts bootstrap catch. Slash_commands/skills
        // still land below in either case.
        if (managed && ev.sessionId) {
          const sessionId = ev.sessionId;
          const hadPreviousSession = !!managed.sessionManager.sessionId;
          // Load prior log history if this session was seen before (walks fork ancestry)
          if (!managed.sessionManager.sessionId) {
            const history = loadLogWithAncestors(agentId, sessionId);
            if (history.length > 0) {
              for (const entry of history) {
                emit({ type: "log_entry", entry });
              }
            }
          }
          // If we already had a session and got a new init, this is a /clear
          if (
            hadPreviousSession &&
            sessionId !== managed.sessionManager.sessionId
          ) {
            summarizeEndedSession(agentId, managed.sessionManager.sessionId);
            resetChat(agentId, []);
            // No "Conversation cleared." entry: an empty log shows the
            // start-or-resume sentence, which is the confirmation (Nil,
            // 2026-09-13).
            // New thread id on an old conversation = conversation boundary
            // (e.g. the fresh thread of a committed Codex cwd change). Usually
            // redundant with an earlier reset at the semantic call site;
            // resetContextUsage is idempotent-safe to repeat.
            resetContextUsage(managed);
          }
          managed.sessionManager.adoptSessionId(sessionId);
          const recordNamed = bindUnsavedSessionId(managed, sessionId);
          // Record the cwd this session was born in (source of truth for
          // per-session cwd). Idempotent: a fork already stamped its cwd via
          // persistSessionFork so this no-ops there; a plain fresh session
          // (spawn / new conversation) gets the agent's current mirror cwd here.
          ensureSessionCwd(agentId, sessionId, managed.info.cwd);
          if (
            managed.info.agentType === "claude" &&
            managed.launchedClaudeConfigDir
          ) {
            ensureSessionClaudeConfigDir(
              agentId,
              sessionId,
              managed.launchedClaudeConfigDir,
            );
          }
          // Record the engine config (agentType + model/effort/permission/
          // sandbox) this session is running under. Overwrite, not backfill, so
          // the stamp remains a truthful historical record. A later resume
          // restores engine/model/effort from it, but permission posture always
          // comes from the live agent record through the resolver.
          //
          // LOAD-BEARING: this stamp and the settings-swap stamps (editAgent,
          // /model, /effort) keep a session's stored engine/model/effort in
          // sync with the live agent. A future code path that mutates those
          // fields via a bare officeState.updateAgent without a re-stamp would
          // silently desync the stored config and break resume fidelity.
          // Permission posture is recorded for fidelity, not restored.
          stampCurrentEngine(agentId, managed, sessionId);
          // Backfill: write any cached log entries that were created before sessionId was known.
          // Skip ephemeral entries - they're UI-only by design and must not reach disk.
          // The pre-session file goes only when every line reached the
          // session: a line in both is better than a line lost.
          if (!hadPreviousSession) {
            const cached = logCache.get(agentId) ?? [];
            let backfilled = true;
            for (const entry of cached) {
              if (entry.ephemeral) continue;
              try {
                appendLogOrThrow(agentId, sessionId, entry);
              } catch (err) {
                console.error("Failed to write log:", err);
                backfilled = false;
              }
            }
            if (backfilled) syncPreSessionLog(agentId);
            // Topic generation starts before a fresh backend reports its
            // session id. If it already finished, attach that topic to the
            // resolved session now so /resume uses the same label as the header.
            persistCurrentSessionTopic(agentId, managed);
          }
          // The record first (server/unsaved-delivery.ts, `open`).
          if (recordNamed) persistQueueState(agentId, managed);
          persistAll();
        }
        if (managed) recordInitConnectors(managed, ev);
        // Capture available slash commands and skills from init.
        const sdkCommands = ev.slashCommands ?? [];
        // Filter out MCP internal command names (mcp__...) - they clutter autocomplete.
        const filteredSdkCommands = sdkCommands.filter(
          (c) => !c.startsWith("mcp__"),
        );
        if (managed) {
          managed.sdkReportedCommands = filteredSdkCommands;
          managed.reportedPlugins = ev.plugins ?? null;
          listSessionCommands(agentId, managed);
        }
        // Autocomplete: config entries with autocomplete:true + all discovered skills.
        // SDK-reported commands are NOT added to autocomplete (per design).
        // Skills are listed in priority order; deduplicate by name (highest priority wins).
        const uniqueSkills = managed ? discoverSkillsFor(managed) : [];
        // An isolated member's skills come from their runner.
        if (managed) refreshMemberSkills(agentId);
        const configCommands = managed
          ? autocompleteCommands(managed.info.agentType)
          : [];
        if (managed) {
          managed.slashCommands = configCommands;
          managed.skills = uniqueSkills;
        }
        emit({
          type: "slash_commands",
          agentId,
          commands: configCommands,
          skills: uniqueSkills,
        });
        break;
      }
      case "assistant_text": {
        const managed = agents.get(agentId);
        flushPendingFreshRecoveryNotice(agentId, managed);
        const { text, metadata } = splitChatOnly(ev.text);
        if (text.trim()) addLogEntry(agentId, "text", text, metadata);
        if (managed && text.trim()) managed.turnFlags.wroteText = true;
        managed?.autoHandoffCapture?.chunks.push(text);
        break;
      }
      case "system_text": {
        // Sign-in trouble never arrives here: the backend sends auth_needed
        // instead (server/backends/auth-signal.ts).
        const managed = agents.get(agentId);
        // Only the Claude adapter sets claudeAccessDenied.
        if (ev.claudeAccessDenied && managed) {
          managed.pendingFreshRecoveryNotice = false;
          addLogEntry(
            agentId,
            "system",
            msg("systemEntries.claudeAuth.accessUnavailable"),
            { providerLogin: "claude" },
          );
          break;
        }
        flushPendingFreshRecoveryNotice(agentId, managed);
        addLogEntry(agentId, "system", ev.text);
        break;
      }
      case "auth_needed": {
        // The backend decided this turn needs sign-in (server/backends/
        // auth-signal.ts). The error or turn_completed that follows reads
        // managed.turnFlags.authNeeded; emitDetectedAuthInstructions sets it.
        const managed = agents.get(agentId);
        if (managed) managed.pendingFreshRecoveryNotice = false;
        emitDetectedAuthInstructions(agentId, managed);
        break;
      }
      case "task_lifecycle":
        // Background-task breadcrumb (start / settle). metadata.taskEvent
        // lets the UI style settle outcomes and open an agent's report; the
        // label is pre-sanitized one-line text from the backend adapter.
        addLogEntry(agentId, "system", ev.label, {
          taskEvent: {
            taskId: ev.taskId,
            phase: ev.phase,
            ...(ev.report ? { report: ev.report } : {}),
          },
        });
        break;
      case "provider_capacity_retry":
        addLogEntry(
          agentId,
          "system",
          msg("systemEntries.providerCapacityRetry", {
            attempt: ev.attempt,
            maxAttempts: ev.maxAttempts,
            seconds: ev.delayMs / 1_000,
          }),
        );
        break;
      case "permission_denied": {
        // Auto-mode / rule denial of a tool call, surfaced natively (the
        // denied tool_result still reaches the model). metadata
        // .permissionDenied lets the UI render a distinct denial card; the
        // content string keeps the entry readable for raw consumers. Fields
        // arrive pre-sanitized (one line) from the backend adapter.
        const reason = ev.decisionReason || ev.message;
        addLogEntry(
          agentId,
          "system",
          reason
            ? msg("systemEntries.toolCallDeniedWithReason", {
                tool: ev.toolName,
                reason,
              })
            : msg("systemEntries.toolCallDenied", {
                tool: ev.toolName,
              }),
          {
            permissionDenied: {
              toolUseId: ev.toolUseId,
              toolName: ev.toolName,
              message: ev.message,
              ...(ev.decisionReason
                ? { decisionReason: ev.decisionReason }
                : {}),
              ...(ev.agentId ? { agentId: ev.agentId } : {}),
            },
          },
        );
        break;
      }
      case "thinking": {
        const managed = agents.get(agentId);
        const duration_ms =
          ev.durationMs ??
          (managed?.thinkingStartedAt
            ? Date.now() - managed.thinkingStartedAt
            : undefined);
        addLogEntry(
          agentId,
          "thinking",
          ev.text,
          duration_ms != null ? { duration_ms } : undefined,
        );
        break;
      }
      case "tool_call": {
        const managed = agents.get(agentId);
        if (managed) {
          managed.toolCallTimestamps.set(ev.toolUseId, {
            name: ev.name,
            startedAt: Date.now(),
            subagent: !!ev.subagent,
          });
          managed.turnFlags.toolRan = true;
        }
        // The brief is the text after the brief turn's last own tool call.
        if (managed?.autoHandoffCapture && !ev.subagent)
          managed.autoHandoffCapture.chunks = [];
        // metadata.subagent marks a call the agent's SUBAGENT made rather than
        // the agent itself - set by the backends that expose subagents (Claude:
        // Agent/Task tool; Codex: collab child threads). Absent
        // for the agent's own calls and for older entries.
        addLogEntry(agentId, "tool_call", ev.name, {
          toolId: ev.toolUseId,
          input: ev.input,
          ...(ev.subagent ? { subagent: ev.subagent } : {}),
        });
        // A steer a push session could not take yet is pushed again here; the
        // engine records it at its next step (a poll or the call's end).
        if (!ev.subagent) pushBoundarySteer(agentId);
        break;
      }
      case "tool_result": {
        const managed = agents.get(agentId);
        const callStart = managed?.toolCallTimestamps.get(ev.toolUseId);
        const duration_ms =
          ev.durationMs ??
          (callStart ? Date.now() - callStart.startedAt : undefined);
        if (managed && callStart) {
          managed.toolCallTimestamps.delete(ev.toolUseId);
        }
        addLogEntry(
          agentId,
          "tool_result",
          ev.content.slice(0, 10000),
          {
            toolUseId: ev.toolUseId,
            ...(duration_ms != null ? { duration_ms } : {}),
            ...(ev.isError != null ? { isError: ev.isError } : {}),
            ...(ev.subagent ? { subagent: ev.subagent } : {}),
          },
          ev.attachments,
        );
        break;
      }
      case "turn_completed": {
        // A usage limit stopped this turn: its notice is the turn's one line.
        // Read before the blocks below clear it. On OpenCode the refusal
        // stays the turn's error line, after the notice when a reset is
        // named, except for the free usage limit notice
        // (turnFlags.freeLimitNotice).
        const limitStopped =
          (agents.get(agentId)?.turnFlags.limitStopResetsAtMs ?? null) !==
            null && agents.get(agentId)?.info.agentType !== "opencode";
        // The turn continues on the office sign-in: the agent is not left in
        // error, so the continue's flush starts at the idle transition.
        const fallbackContinues =
          agents.get(agentId)?.turnFlags.limitStopFallback === true;
        {
          // A completed turn ends a failure streak (recoverQueueAfterFailedTurn).
          const m = agents.get(agentId);
          if (m && ev.status === "completed") m.failedTurnRecoveryUsed = false;
        }
        // The engine ended the turn, so it saved what it accepted, unless
        // the turn was interrupted (clearUnsavedDeliveryOnTurnEnd), or it
        // had no conversation to save it in: then the drop in the turn
        // owner's catch sends it again (ownedTurnFailure).
        const goneManaged = agents.get(agentId);
        const sessionGone =
          goneManaged !== undefined &&
          ev.status === "failed" &&
          sessionGoneAtResume(goneManaged, ev.sessionNotFound);
        if (goneManaged && !sessionGone)
          keepEngineSession(agentId, goneManaged);
        {
          const m = agents.get(agentId);
          if (
            m &&
            !sessionGone &&
            clearUnsavedDeliveryOnTurnEnd(m, ev.status, ev.engineInput)
          )
            persistQueueState(agentId, m);
        }
        // Items delivered at this turn's tool boundaries leave the queue now,
        // before the idle transition below can start a flush that would send
        // them again. Only the installed session's claim drains (liveClaimed).
        {
          const m = agents.get(agentId);
          if (m) drainBoundaryClaim(agentId, m);
          if (m?.autoHandoffCapture) {
            m.autoHandoffCapture.status = ev.status;
            // A usage limit stopped the brief turn: no handoff, and no
            // resume, which would ask the old session for the brief again as
            // a normal reply. The attempt stays open (runAutoHandoff). Also
            // a stop that named no reset.
            if (
              m.turnFlags.limitStopped ||
              m.turnFlags.limitStopResetsAtMs !== null ||
              m.turnFlags.limitStopFallback
            ) {
              m.autoHandoffCapture.limitStopped = true;
              m.turnFlags.limitStopResetsAtMs = null;
              m.turnFlags.limitStopFallback = false;
            }
          }
          // A usage limit stopped this turn on the member's own sign-in, and
          // the agent falls back: the continue is queued now, in place of
          // the resume, before the turn's deferred resolves below.
          if (m?.turnFlags.limitStopFallback) {
            m.turnFlags.limitStopFallback = false;
            m.turnFlags.limitStopResetsAtMs = null;
            queueFallbackContinue(agentId, m);
          }
          // A usage limit stopped this turn: arm the resume now, before the
          // turn's deferred resolves below and a queued message starts a
          // turn that drops it.
          if (m && m.turnFlags.limitStopResetsAtMs !== null) {
            const resetsAtMs = m.turnFlags.limitStopResetsAtMs;
            m.turnFlags.limitStopResetsAtMs = null;
            armLimitResume(agentId, m, resetsAtMs);
          }
          // The backend stopped this turn in the engine itself, so the engine
          // may tell the model the user did: the next turn says who did. Armed
          // here, before the idle transition and the deferred below start the
          // queue's flush. Not during a member's or agent's stop: that stop's
          // own notice (or the engine's) is the true one.
          if (ev.backendStopped && m && !m.sessionManager.aborting) {
            const arm = pushStopArm(m, BACKEND_STOP_NOTE);
            settleStopArm(m, arm, true);
          }
        }
        // Backends report token totals per turn. We accumulate them into
        // the session's `usage` in sessions.json (rule: session-usage.ts).
        const managed = agents.get(agentId);
        if (managed) accumulateTurnUsage(managed, ev);
        // Context-fullness sample at the turn boundary (all backends, any turn
        // status - the backend reading reflects whatever actually landed in
        // the transcript). Fire-and-forget: pendingTurn below still resolves
        // synchronously, so turn semantics don't change; the commit protocol
        // inside makes the late resolution safe. A brief turn's end does not
        // arm the automatic handoff: an attempt that failed retries after the
        // next turn, not after its own brief turn.
        if (managed)
          refreshContextUsage(
            managed,
            "turn_completed",
            managed.autoHandoffCapture ? undefined : ev.status,
          );
        // Subscription-allowance reading at the same boundary.
        if (managed) refreshSubscriptionUsage(managed, "turn_completed");
        if (managed) refreshSessionConnectors(managed);
        if (managed) maybeRollSummary(agentId, managed);
        if (ev.status === "completed")
          flushPendingFreshRecoveryNotice(agentId, managed);
        const isProviderCapacity = ev.causedByProviderCapacity === true;
        // The provider never answered and the backend stopped the turn: as
        // for capacity, the session stays usable and the queue goes next.
        const isProviderNoAnswer =
          ev.providerNoAnswer === true && ev.error !== undefined;
        const endKind: TurnEnd["kind"] =
          isProviderCapacity || isProviderNoAnswer
            ? "failed"
            : managed?.turnFlags.limitStopped
              ? "usage_limit"
              : ev.status === "completed" && !managed?.turnFlags.authNeeded
                ? "completed"
                : ev.status === "interrupted" ||
                    managed?.sessionManager.aborting
                  ? "stopped"
                  : "failed";
        if (ev.status !== "completed") {
          // Hot-abort path (Codex): the natural turn_completed with
          // status="interrupted" arrives after a member-initiated turn/interrupt.
          // The orchestrator's abort() already logged "Agent interrupted." and
          // flipped state to waiting_for_response - don't re-log as an error
          // or flip state to error. The pendingTurn.resolve() below still fires
          // so the deferred unblocks the wrap-and-wake in abort() (and any
          // sendMessage / flushQueue callers).
          const isHotAbortClean =
            managed?.sessionManager.aborting === true &&
            ev.status === "interrupted";
          if (isHotAbortClean)
            flushPendingFreshRecoveryNotice(agentId, managed);
          if (isProviderCapacity) {
            flushPendingFreshRecoveryNotice(agentId, managed);
            const raw = ev.error ?? "Codex provider capacity";
            addLogEntry(
              agentId,
              "error",
              msg("systemEntries.backendFailure.providerCapacity"),
              { backendFailureRaw: raw },
            );
            updateState(agentId, "waiting_for_response");
          } else if (isProviderNoAnswer) {
            flushPendingFreshRecoveryNotice(agentId, managed);
            addLogEntry(agentId, "error", ev.error!);
            updateState(agentId, "waiting_for_response");
          } else if (!isHotAbortClean) {
            // status="failed" while aborting usually means the codex subprocess
            // exited mid-interrupt (handleSubprocessExit synthesizes a failed
            // turn_completed). The state="error" flip below signals abort()'s
            // recovery branch to fall through to replaceSession.
            const isHotAbortDirty =
              managed?.sessionManager.aborting === true &&
              ev.status === "failed";
            const errorText = isHotAbortDirty
              ? ev.error
                ? msg("systemEntries.codexInterruptExitedWithError", {
                    error: logParam(ev.error),
                  })
                : msg("systemEntries.codexInterruptExited")
              : (ev.error ??
                msg("systemEntries.agentStopped", {
                  status: ev.status,
                }));
            // Humanize only the ordinary failure path: the
            // hot-abort-dirty strings are isomux-authored and already say what
            // happened, and they EMBED the backend's error - rewriting them
            // would drop the "during interrupt" context that makes them useful.
            // A provider refusal is the provider's words, shown as they are:
            // they can say "at capacity" or "unauthorized" (task 2bd836d5).
            const providerRefusal = ev.providerRefusal === true;
            const failure: BackendFailureText =
              isHotAbortDirty || providerRefusal
                ? { text: errorText, id: "unclassified" }
                : typeof errorText === "string"
                  ? humanizeBackendFailure(errorText)
                  : { text: errorText, id: "unclassified" };
            // The backend sent auth_needed earlier in this turn: the sign-in
            // card is already in the chat and is the fix. The provider's own
            // words (a plain string) add no error line: they can name a CLI
            // sign-in command (task 604d052b). An error Isomux wrote stays.
            const isAuthError = managed?.turnFlags.authNeeded === true;
            const silentAuthEnd =
              isAuthError &&
              (ev.error === undefined || typeof ev.error === "string");
            // A usage-limit stop's notice already says why the turn ended.
            const freeLimitNotice = managed?.turnFlags.freeLimitNotice === true;
            const silentEnd = silentAuthEnd || limitStopped || freeLimitNotice;
            const showFailure = () => {
              if (managed && ev.status === "failed")
                checkMemberFolder(agentId, managed);
              if (!silentEnd) {
                const meta = backendFailureMeta(failure, {
                  ...(ev.pickModel ? { pickModel: true } : {}),
                  // No free model answered: the free-limit notice's cards.
                  ...(ev.status === "failed" && !isHotAbortDirty
                    ? freeModelSignInCards(managed?.info)
                    : {}),
                });
                writeUnlessServerStop(
                  agentId,
                  typeof errorText === "string" ? errorText : "",
                  () => addLogEntry(agentId, "error", failure.text, meta),
                );
              }
              if (ev.goneModel) setGoneModel(agentId, ev.goneModel);
              // Paid and hidden, or gone: gone when the model was free.
              else if (
                ev.unlistedModel &&
                managed?.info.officeFreeModel === ev.unlistedModel &&
                managed.info.modelFamily === ev.unlistedModel
              )
                setGoneModel(agentId, ev.unlistedModel);
              // Arm the caller-catch echo suppressor (see ManagedAgent.
              // lastBackendFailure): the turn rejection below wakes the owning
              // caller, whose catch would otherwise repeat this same sentence.
              if (managed && !silentEnd)
                managed.sessionManager.lastBackendFailure = failure.id;
              if (!isAuthError)
                flushPendingFreshRecoveryNotice(agentId, managed);
              // Auth-failed turns: leave the agent in waiting_for_response so
              // the desk reads "member needs to sign in," not "agent crashed."
              // Non-auth failures still flip to "error" so genuine failures
              // surface.
              updateState(
                agentId,
                isAuthError || fallbackContinues || freeLimitNotice
                  ? "waiting_for_response"
                  : "error",
              );
            };
            // An agent the office seeded on a free model moves to another
            // free model when the provider refuses its model. A model a
            // member chose never moves.
            const replacer = refusedFreeModelReplacer;
            if (
              managed &&
              replacer &&
              ev.status === "failed" &&
              ev.modelUnavailable === true &&
              !isHotAbortDirty &&
              !isAuthError &&
              !limitStopped &&
              !fallbackContinues &&
              !managed.freeModelRetryTurn &&
              managed.info.agentType === "opencode" &&
              managed.info.officeFreeModel !== undefined &&
              managed.info.officeFreeModel === managed.info.modelFamily
            )
              void switchRefusedFreeModel(
                agentId,
                managed,
                replacer,
                managed.freeModelResend,
                showFailure,
              );
            else showFailure();
          }
        }
        if (managed) {
          managed.freeModelResend = null;
          managed.freeModelRetryTurn = false;
          managed.turnFlags.freeLimitNotice = false;
        }
        // Resolve the per-turn deferred. Pre-refactor this lived in the consumer
        // and fired when the SDK's stream() returned at the result message.
        // Post-refactor stream() is persistent across turns, so we resolve at
        // the turn_completed normalized event instead - same semantic, just at
        // the orchestrator layer.
        const turn = managed?.sessionManager.pendingTurn;
        if (managed) managed.sessionManager.clearLiveTurn(managed);
        if (turn) managed.sessionManager.pendingTurn = null;
        // After the block above, which may keep the turn's messages for a send
        // again, and with no turn left that would hold back the check.
        if (managed)
          endDeliveries(
            agentId,
            {
              kind: endKind,
              // turnFlags are of the last owned turn, which this is not.
              output: ev.engineInput ? engineWorked : turnHadOutput(managed),
              ...(ev.engineInput ? { engineInput: true } : {}),
            },
            typeof ev.error === "string" ? ev.error : "",
          );
        if (turn) {
          if (isProviderCapacity)
            turn.reject(
              new ProviderCapacityError(
                ev.error === undefined
                  ? "Codex provider capacity"
                  : renderLogText(english, ev.error),
              ),
            );
          else if (isProviderNoAnswer)
            turn.reject(
              new ProviderNoAnswerError(renderLogText(english, ev.error!)),
            );
          else if (sessionGone && ev.sessionNotFound)
            turn.reject(
              new StoredSessionNotFoundError(
                typeof ev.error === "string"
                  ? ev.error
                  : renderLogText(english, ev.error ?? ""),
                ev.sessionNotFound,
                false,
              ),
            );
          else turn.resolve();
        }
        break;
      }
      case "usage_update": {
        // Backend emitted running totals outside a turn boundary (Codex). Treat
        // it like a turn_completed for the purposes of accumulation; no
        // turn-completed log/state side effects.
        const managed = agents.get(agentId);
        // Context-fullness freshness bonus: the Codex adapter refreshed its
        // cached last-turn breakdown alongside this notification, so a sample
        // here is a free cache read. Timing relative to turn boundaries is NOT
        // guaranteed by the event contract - the turn_completed sample above
        // is the correctness baseline; this only makes the reading fresher.
        if (managed) refreshContextUsage(managed, "usage_update");
        // Mid-turn allowance refresh: what makes a runaway retry loop visible
        // while it's still running instead of only after it ends. Cheap for
        // Codex (pushed data) and internally throttled for Claude.
        if (managed) refreshSubscriptionUsage(managed, "usage_update");
        if (managed) accumulateAgentUsage(managed, ev.tokenUsage, 0);
        break;
      }
      case "usage_limit_stop": {
        // Read at the turn's end (turn_completed above).
        const managed = agents.get(agentId);
        if (!managed) break;
        // The office seeded the agent on this model as a free one, so the
        // key is no cause: the turn's end moves it to another free model.
        if (
          ev.keyCannotPay === "hidden" &&
          managed.info.officeFreeModel === managed.info.modelFamily
        )
          break;
        // Any limit stop, with or without a reset time, on every engine: a
        // failed turn's recovery would only meet the same limit.
        managed.turnFlags.limitStopped = true;
        if (ev.freeLimit) {
          managed.openCodeFreeLimitAt = limitResumeClock.now();
          openCodeFreeLimit.record();
        }
        const resumeAt = fallbackStop(managed, ev);
        if (resumeAt !== null) managed.turnFlags.limitStopResetsAtMs = resumeAt;
        // OpenCode's free usage limit on an agent with no key: a notice in
        // place of the turn's error line, which says to switch models, and
        // on an office free model the sign-in cards for the agent's owner.
        // The cards give the fix, so that notice names only the limit.
        if (ev.freeLimit?.keyless) {
          managed.turnFlags.freeLimitNotice = true;
          const cards = freeModelSignInCards(managed.info);
          addLogEntry(
            agentId,
            "system",
            msg(
              cards.providerLogins
                ? "systemEntries.openCodeFreeLimitCard"
                : "systemEntries.openCodeFreeLimit",
            ),
            { openCodeFreeLimit: true, ...cards },
          );
          break;
        }
        // No reset named: OpenCode's refusal, the turn's error line, is all.
        if (ev.resetsAtMs === undefined) break;
        // In place of the engine's sentence, which the adapter drops: it
        // names the server's time zone, and each reader gets the reset in
        // their own. OpenCode's refusal stays the turn's error line below
        // it: it says what the member can do.
        addLogEntry(agentId, "system", usageLimitStoppedText(ev.resetsAtMs));
        break;
      }
      case "plan_mode": {
        // The engine's report wins over the flag. A change /plan made is
        // already in the flag and in the chat, so only a change the engine
        // made itself (an approved Claude plan, a Codex thread resumed in plan
        // mode, a failed switch) gets a notice here.
        const managed = agents.get(agentId);
        if (!managed || (managed.planMode ?? false) === ev.on) break;
        managed.planMode = ev.on;
        addLogEntry(
          agentId,
          "system",
          msg(ev.on ? "commands.plan.on" : "commands.plan.off"),
        );
        break;
      }
      case "compacted":
        addLogEntry(
          agentId,
          "system",
          ev.summary
            ? msg("systemEntries.contextCompacted", {
                summary: ev.summary,
              })
            : msg("systemEntries.contextCompactedNoSummary"),
        );
        break;
      case "file_view":
        addLogEntry(agentId, "file-view", ev.title, undefined, ev.attachments);
        break;
      case "error": {
        const managed = agents.get(agentId);
        // auth_needed came first when this error is a sign-in failure.
        const isAuthError = managed?.turnFlags.authNeeded === true;
        if (!isAuthError) flushPendingFreshRecoveryNotice(agentId, managed);
        // The backend's raw string ("Claude Code process exited
        // with code 143") goes to metadata; chat gets the explained version.
        // Everything below still classifies on ev.message.
        const failure: BackendFailureText =
          typeof ev.message === "string"
            ? humanizeBackendFailure(ev.message)
            : { text: ev.message, id: "unclassified" };
        // After auth_needed the sign-in card is the fix: the provider's own
        // words (a plain string) and the hints that annotate them stay out of
        // the chat, since they can name a CLI sign-in command (task 604d052b).
        // An error Isomux wrote is still shown.
        const silentAuthError = isAuthError && typeof ev.message === "string";
        if (managed && !silentAuthError)
          managed.sessionManager.lastBackendFailure = failure.id;
        if (managed) checkMemberFolder(agentId, managed);
        // diagnoseProcessExit gives Claude-specific hints (CLAUDE_CONFIG_DIR/
        // projects/ path, "session .jsonl missing" wording). Don't run it for
        // non-Claude agents - the message would be wrong and misleading.
        // Best-effort env build: an environment load error must not mask the
        // original backend error this hint is annotating. Resume preflights
        // still throw on broken env (deliberate); the hint generator does not.
        const hints =
          managed && managed.info.agentType === "claude" && !silentAuthError
            ? diagnoseProcessExit(
                managed.info.cwd,
                managed.sessionManager.sessionId,
                envForHints(managed),
              )
            : null;
        const raw = typeof ev.message === "string" ? ev.message : "";
        if (!silentAuthError)
          writeUnlessServerStop(agentId, raw, () =>
            addLogEntry(
              agentId,
              "error",
              failure.text,
              backendFailureMeta(failure),
            ),
          );
        if (hints)
          writeUnlessServerStop(agentId, raw, () =>
            addLogEntry(agentId, "system", hints),
          );
        // A non-auth failure enters error while the turn's deferred is still
        // open, so updateState sees a turn that was live even when it was
        // parked on a prompt (waiting_for_response).
        if (!isAuthError) updateState(agentId, "error");
        // Reject any in-flight turn so sendMessage / executeSkill don't hang.
        const turn = managed?.sessionManager.pendingTurn;
        if (managed) managed.sessionManager.clearLiveTurn(managed);
        if (turn) {
          managed.sessionManager.pendingTurn = null;
          try {
            // The owning caller's catch keeps the desk waiting for a turn
            // that needed sign-in (AuthNeededError).
            turn.reject(
              isAuthError
                ? new AuthNeededError(renderLogText(english, ev.message))
                : typeof ev.message === "string"
                  ? new Error(ev.message)
                  : new LocalizedError(ev.message),
            );
          } catch {}
        }
        // Auth errors aren't agent failures - the agent is fine, the user just
        // needs to sign in. waiting_for_response matches what
        // surfaceBackendNotConfigured already does (e.g. on the rare bundled-
        // codex-binary-doesn't-resolve case) and avoids the red-desk indicator
        // that would imply something crashed. Non-auth errors still flip to
        // error so the desk surfaces the real failure (above).
        if (isAuthError) updateState(agentId, "waiting_for_response");
        break;
      }
      case "approval_request": {
        const managed = agents.get(agentId);
        if (!managed) break;
        // Build the /resolve prompt. The backend owns the SDK resolver and
        // states per request which persistent choices it can represent.
        const inputSummary = permissionInputSummary(ev.toolName, ev.input);
        addLogEntry(
          agentId,
          "system",
          msg("systemEntries.permissionRequested", {
            tool: ev.toolName,
            input: JSON.stringify(inputSummary),
          }),
          {
            permissionAudit: {
              event: "prompt",
              toolName: ev.toolName,
              inputSummary,
            },
          },
        );
        // One card at a time. A request that arrives while another is open
        // (parallel subagents), or while an answer is still being applied,
        // waits its turn instead of replacing the open one.
        if (managed.pendingPermission || managed.queuedPermissions.length) {
          managed.queuedPermissions.push({
            event: ev,
            inputSummary,
            session: managed.sessionManager.session,
          });
          break;
        }
        showPermissionPrompt(agentId, managed, ev, inputSummary);
        break;
      }
      case "approval_withdrawn": {
        const managed = agents.get(agentId);
        if (!managed) break;
        // No member choice applies to a withdrawn request, so nothing is
        // recorded for it. A waiting one leaves the queue unseen.
        managed.queuedPermissions = managed.queuedPermissions.filter(
          (queued) => queued.event.approvalId !== ev.approvalId,
        );
        if (managed.pendingPermission?.approvalId !== ev.approvalId) break;
        clearPermissionPrompt(agentId, managed);
        showNextPermission(agentId, managed);
        // Nothing left to ask: the turn goes on without an answer.
        if (!managed.pendingPermission && managed.sessionManager.pendingTurn)
          updateState(agentId, "thinking");
        break;
      }
      case "steer_delivered": {
        const managed = agents.get(agentId);
        if (managed) onSteerDelivered(agentId, managed, ev.steerId);
        break;
      }
      case "input_request": {
        const managed = agents.get(agentId);
        if (!managed) break;
        addLogEntry(agentId, "error", msg("systemEntries.inputRequest"));
        const session = managed.sessionManager.session;
        if (session?.canAbortInPlace()) void session.abort().catch(() => {});
        updateState(agentId, "error");
        break;
      }
    }
    // The engine turn's end (engineTurnEnds above), unless the handling
    // already moved the desk (a failed end goes to error) or an owned turn
    // took it.
    if (
      engineTurnEnds &&
      newState &&
      agents.get(agentId) === eventManaged &&
      eventManaged.turnStartedAt === 0 &&
      (eventManaged.info.state === "thinking" ||
        eventManaged.info.state === "tool_executing")
    )
      updateState(agentId, newState);
  }

  // Toggle an agent's privileged flag. Authorization (a USER
  // with room access; NEVER an agent) is the agents.setPrivileged route's job -
  // this is the core mutation only. Persists the flag (onChange → persistAll),
  // re-mints the bearer token with the new capability set, and for a LIVE agent
  // session-swaps onto the new token (resuming the current session so context is
  // preserved - same machinery as /model; interrupts an in-flight turn). A lazy
  // agent (no live session) needs no swap: the re-minted token is already in the
  // store, so its next createSession picks it up via buildSessionEnv. Idempotent:
  // toggling to the current value is a no-op (no re-mint, no interruption).
  // Returns the updated AgentInfo, or null if the agent isn't live (killed/
  // unknown - the route guard already rejects those, this is defensive).
  //
  // Below Standard the switch does not apply ("below_standard"): the access
  // slider (setAccess) is the one way down to those stops and back up.
  function setPrivileged(
    agentId: string,
    privileged: boolean,
  ): Promise<AgentInfo | null | "below_standard"> {
    return changeAccess(agentId, () => applyPrivileged(agentId, privileged));
  }

  async function applyPrivileged(
    agentId: string,
    privileged: boolean,
  ): Promise<AgentInfo | null | "below_standard"> {
    const managed = agents.get(agentId);
    if (!managed) return null;
    if (belowStandard(agentAccessOf(managed.info))) return "below_standard";
    if ((managed.info.privileged ?? false) === privileged) return managed.info;
    const landed = await applyAccess(
      agentId,
      grantAt(privileged ? "privileged" : "standard"),
    );
    // Its engine cannot run at its manager's ceiling: a raise changes nothing.
    return landed === "engine_below_standard" ? managed.info : landed;
  }

  // Move an agent to a stop on the access slider. Authorization is the
  // agents.setAccess route's job. A move down aborts the running turn, then
  // re-mints the token and rebuilds the session; a move up re-mints and
  // rebuilds. Null for a killed or unknown agent; a string is a refusal code.
  //
  // The tools, the MCP servers and the setting sources are fixed when a
  // session starts, so both directions rebuild the session (replaceWith ->
  // createSession reads the new stop). A move down first ends the running
  // turn, so no turn goes on with the tools of the higher stop. The resumed
  // conversation keeps what the agent read at the higher stop. Idempotent: the
  // current stop and pack are a no-op. Refusal: "engine_below_standard" for an
  // engine without the stop's confinement yet.
  //
  // The changes of one agent wait for each other, so each is judged by the
  // ceiling of the agent's manager when it lands (landingStop), not only when
  // it was asked for (formal/lifecycle/Ceiling.tla).
  function setAccess(
    agentId: string,
    grant: AgentAccessGrant,
  ): Promise<AgentInfo | null | "engine_below_standard"> {
    return changeAccess(agentId, () => applyAccess(agentId, grant));
  }

  // Move an agent down to a stop its manager's ceiling, or a new manager's,
  // was judged to need. A change that was asked for before can land first: an
  // agent at or below the stop by then stays where it is. Null for a killed or
  // unknown agent; a string is a refusal code, as setAccess.
  function moveAccessDown(
    agentId: string,
    grant: AgentAccessGrant,
  ): Promise<AccessMoveDown | null | "engine_below_standard"> {
    return changeAccess(agentId, async () => {
      const managed = agents.get(agentId);
      if (!managed) return null;
      const from = agentAccessOf(managed.info);
      if (stopIncludes(grant.access, from))
        return { agent: managed.info, from: null };
      const moved = await applyAccess(agentId, grant);
      return moved && moved !== "engine_below_standard"
        ? { agent: moved, from }
        : moved;
    });
  }

  // Runs an access change in its turn, and then ends its stop of the running
  // turn (applyAccess).
  function changeAccess<T>(
    agentId: string,
    change: () => Promise<T>,
  ): Promise<T> {
    const sessions = agents.get(agentId)?.sessionManager;
    return oneAccessChangeAtATime(agentId, () =>
      change().finally(() => sessions?.endStopForSwap()),
    );
  }

  // Runs `change` after the agent's running access change, if any.
  function oneAccessChangeAtATime<T>(
    agentId: string,
    change: () => Promise<T>,
  ): Promise<T> {
    const run = (accessChanges.get(agentId) ?? Promise.resolve()).then(
      change,
      change,
    );
    const settled = run.catch(() => {});
    accessChanges.set(agentId, settled);
    void settled.then(() => {
      if (accessChanges.get(agentId) === settled) accessChanges.delete(agentId);
    });
    return run;
  }

  async function applyAccess(
    agentId: string,
    grant: AgentAccessGrant,
  ): Promise<AgentInfo | null | "engine_below_standard"> {
    const managed = agents.get(agentId);
    if (!managed) return null;
    // The stop the change lands at now; null when the engine cannot run there.
    const landing = () => {
      const { info } = managed;
      const to = landingStop(memberCeilingClamp, info, grant.access);
      return to !== null &&
        engineRunsAccessHere(info.agentType, to, info.modelFamily || null)
        ? to
        : null;
    };
    let stop = landing();
    if (stop === null) return "engine_below_standard";
    const current = agentAccessOf(managed.info);
    // The stop decides the token limits: the same stop changes nothing.
    if (current === stop) return managed.info;
    // A move down ends the running turn before the token rotates.
    const down = !stopIncludes(stop, current);
    // An engine that can stop the turn in place stops it here; for Claude the
    // swap below ends it. Not abort(): it can build a session on the old stop.
    const cut = restartCut(managed); // read before the stop ends the turn
    const session = managed.sessionManager.session;
    if (
      down &&
      managed.sessionManager.pendingTurn !== null &&
      session?.canAbortInPlace()
    ) {
      await managed.sessionManager.abortForSwap(session);
      // A kill during the abort revoked the token: do not mint a new one.
      if (agents.get(agentId) !== managed) return null;
      // The ceiling or the model can have changed during the abort.
      stop = landing();
      if (stop === null) return "engine_below_standard";
      if (current === stop) return managed.info;
    }
    // No await from here to the swap: the fields and the token change
    // together. A swap already draining builds its replacement again at
    // install, since the token it was built on is gone
    // (SessionManagerDeps.builtOnCurrentToken).
    for (const event of officeState.updateAgent(agentId, {
      access: stop,
      privileged: stop === "privileged",
    }))
      emit(event);
    deps.onAccessChanged?.();
    // The stop decides the limits, whatever pack the caller passed.
    mintAgentToken(agentId, tokenUserIdFor(managed.info), grantAt(stop));
    if (managed.sessionManager.session !== null) {
      const sessionId = resumeIdOrDrop(agentId, managed);
      await restartWithNotice(managed, sessionId, "access", cut);
    }
    return managed.info;
  }

  // Give an agent a new manager (task 6a9deaba). The core mutation only: the
  // route guard authorizes, and the office moves the agent's apps, schedules
  // and webhooks (transferAgentManager). `username` is the member's current
  // name. Returns the updated AgentInfo, or null for a killed/unknown agent.
  // "unknown_member" when the new manager is being removed (member-removal.ts).
  // "other_host" when the new manager's agents run as another OS user
  // (member-os-user-design.md 2.4), or the OS user of either manager is
  // switched now, and no `hostChange` is given: nothing
  // changes. A host move (agent-host-move.ts) passes one after the agent's
  // files moved: its hooks write the pins around the fields, and the agent
  // gets the folder it names.
  //
  // A transfer kills the running session (Nil, 2026-10-20): the conversation
  // resets like /clear and the next message starts a fresh one under the new
  // manager's environment, prompt and token. Before that, each of the agent's
  // sessions is stamped with the old manager, so a later resume of one names
  // them (resume()). ORDER IS LOAD-BEARING: the fields and the token change
  // before newConversation, with no await between, because newConversation
  // flushes the held queue during its drain and that flush starts the fresh
  // session with whatever identity is set at that moment.
  async function setManager(
    agentId: string,
    userId: string,
    manager: string,
    changedBy: string,
    // A move between hosts (agent-host-move.ts), after its files moved.
    hostChange?: AgentHostChange,
  ): Promise<AgentInfo | null | "other_host" | "unknown_member"> {
    const managed = agents.get(agentId);
    if (!managed) return null;
    if (managed.info.userId === userId) return managed.info;
    // The files of a move between hosts went over: a throw makes the move put
    // them back.
    if (hostChange) assertMemberOpen(userId);
    if (memberClosed(userId)) return "unknown_member";
    if (hostChange) {
      if (
        hostChange.from !== (managed.info.userId ?? null) ||
        hostChange.to !== userId
      )
        throw new Error(
          `the host change of ${agentId} names another manager change`,
        );
      const { judged } = hostChange;
      if (
        judged.cwd !== managed.info.cwd ||
        judged.agentType !== managed.info.agentType
      )
        throw new Error(
          `the folder or the engine of ${managed.info.name} changed during the move`,
        );
      // Its old host must run nothing for it any more (holdAgentForMove).
      const alive = hostWork.alive(agentId);
      if (alive.length > 0) throw new Error(notEnded(alive));
      // The pins of a move to the office; a throw changes nothing.
      hostChange.beforeFields();
    } else if (
      !sameAgentHost(managed.info.userId, userId) ||
      // The host of one of them is about to change.
      memberSwitchRunning(managed.info.userId) ||
      memberSwitchRunning(userId)
    )
      return "other_host";
    const previousManager = managed.info.manager ?? null;
    stampAgentSessions(
      agentId,
      managed.sessionManager.sessionId,
      managed.info.userId,
      managed.info.manager,
    );
    hostChangeAllowed = hostChange
      ? { from: hostChange.from, to: hostChange.to }
      : null;
    try {
      for (const event of officeState.updateAgent(agentId, {
        userId,
        manager,
        ...(hostChange?.cwd ? { cwd: hostChange.cwd.to } : {}),
      }))
        emit(event);
    } finally {
      hostChangeAllowed = null;
    }
    if (hostChange) {
      // In the same step as the fields: no shell of the old host stays, and
      // from here new work starts on the new one.
      endTerminal(managed, terminalDeps);
      if (agentMovePhase(agentId)) setAgentMovePhase(agentId, "arrived");
    }
    // The pins of a move to a member: a stop before them leaves pins that
    // their host ignores.
    hostChange?.afterFields();
    mintAgentToken(
      agentId,
      tokenUserIdFor(managed.info),
      accessGrantOf(managed.info),
    );
    // Another member's provider accounts and variables.
    resetSubscriptionUsage(managed);
    managed.sessionManager.clearEnvStale();
    refreshLimitedClaudeFamilies(userId);
    if (managed.ptySidecar) {
      managed.ptyEnvStale = true;
      terminalStatus(agentId);
    }
    // The new conversation hands off from the current one, under the new
    // manager (auto-handoff-design.md section 8).
    await newConversation(agentId, undefined, undefined, {
      notice: msg("systemEntries.managerChanged", {
        actor: changedBy,
        member: manager,
      }),
      setting: {
        change: { kind: "manager", from: previousManager, to: manager },
        changedBy,
      },
    });
    // After the new conversation's notice: the change clears the chat.
    for (const line of hostChangeNotes(hostChange))
      addLogEntry(agentId, "system", line);
    return managed.info;
  }

  // What a host move changed besides the manager: the folder it left and
  // the apps that stayed with the old manager.
  function hostChangeNotes(hostChange: AgentHostChange | undefined) {
    if (!hostChange) return [];
    const notes = [];
    if (hostChange.cwd)
      notes.push(
        msg("systemEntries.hostMove.folder", {
          from: hostChange.cwd.from,
          to: hostChange.cwd.to,
        }),
      );
    if (hostChange.appsStayed.length > 0)
      notes.push(
        msg("systemEntries.hostMove.appsStayed", {
          apps: hostChange.appsStayed.join(", "),
        }),
      );
    return notes;
  }

  // Stamp every session of the agent that has no manager yet with the
  // manager it was born under. The current session may not have an entry
  // yet, so it is named explicitly.
  function stampAgentSessions(
    agentId: string,
    currentSessionId: string | null | undefined,
    userId: string | null,
    username: string | null,
  ): void {
    const ids = new Set([
      ...listAgentSessions(agentId).map((s) => s.sessionId),
      ...Object.keys(loadSessionsMap(agentId)),
    ]);
    if (currentSessionId) ids.add(currentSessionId);
    const name = (userId ? getUserById(userId)?.name : undefined) ?? username;
    stampSessionManagers(agentId, [...ids], { userId, name });
  }

  // Give every killed agent that `fromUserId` managed to `to` (a member
  // deletion, task 6a9deaba): the history entries and their sessions' manager
  // stamps, so a revived agent warns on resume. Call it while the member's
  // record still exists, for the name in the stamps. Returns the ids it
  // changed. `only` limits it to those ids (a restore gives back what the
  // heir got, task 321e7b8e). An agent whose new manager's agents run as
  // another OS user stays (member-os-user-design.md 2.4).
  function reassignKilledAgents(
    fromUserId: string,
    to: { userId: string; manager: string },
    only?: ReadonlySet<string>,
  ): string[] {
    if (!sameAgentHost(fromUserId, to.userId) || memberClosed(to.userId))
      return [];
    const history = loadAgentHistory();
    const changed: string[] = [];
    for (const [id, entry] of Object.entries(history)) {
      if (agents.has(id) || entry.userId !== fromUserId) continue;
      if (only && !only.has(id)) continue;
      stampAgentSessions(
        id,
        entry.lastSessionId,
        fromUserId,
        entry.manager ?? null,
      );
      assertSameAgentHost(entry.userId, to.userId);
      history[id] = { ...entry, userId: to.userId, manager: to.manager };
      changed.push(id);
    }
    if (changed.length > 0) saveAgentHistory(history);
    return changed;
  }

  // A member rename (task 3278f29c): the manager name every agent of
  // `userId` carries, live or killed, becomes `name`.
  // A running session keeps the old name in its system prompt until its next
  // session. Writes nothing when no agent carries another name.
  function renameManager(userId: string, name: string): void {
    let liveChanged = false;
    for (const managed of agents.values()) {
      if (managed.info.userId !== userId || managed.info.manager === name)
        continue;
      for (const event of officeState.updateAgent(managed.info.id, {
        manager: name,
      }))
        emit(event);
      liveChanged = true;
    }
    if (liveChanged) persistAll();
    const history = loadAgentHistory();
    let historyChanged = false;
    for (const [id, entry] of Object.entries(history)) {
      if (agents.has(id) || entry.userId !== userId) continue;
      if (entry.manager === name) continue;
      history[id] = { ...entry, manager: name };
      historyChanged = true;
    }
    if (historyChanged) saveAgentHistory(history);
  }

  // Manager-wide drain bound. _testSetConsumerDrainTimeout writes it and every
  // SessionManager reads it through deps.getConsumerDrainTimeoutMs; the
  // constant and its rationale live in server/session-manager.ts.
  let consumerDrainTimeoutMs = CONSUMER_DRAIN_TIMEOUT_MS;

  // A live backend subprocess holds ~165MB resident even when idle. After
  // IDLE_EVICT_MS of inactivity (BACKGROUND_HOLD_MS while it runs background
  // work; both in idle-release.ts) an agent is demoted to lazy (subprocess
  // closed, session resumable on disk); the next message wakes it via
  // flushQueue's !session branch. lazy-restore at boot starts everyone
  // dormant; this sweep re-demotes agents that woke and then went quiet again.
  let demoteCount = 0;

  function backgroundEndedLine(
    ended: BackgroundTask[],
    key:
      | "systemEntries.wake.backgroundEnded"
      | "systemEntries.wake.backgroundEndedToo"
      | "systemEntries.wake.backgroundEndedRestart"
      | "systemEntries.handoff.backgroundEnded" = "systemEntries.wake.backgroundEnded",
  ): LogText {
    return msg(key, { tasks: ended.map((t) => t.label).join("; ") });
  }

  // Read once: only the wake right after the end of the work names it. The
  // record drops it too, so a later restart does not name it again.
  function takeEndedBackground(managed: ManagedAgent): BackgroundTask[] | null {
    const ended = managed.releasedBackgroundTasks;
    managed.releasedBackgroundTasks = null;
    if (ended && officeStatePersistenceEnabled) persistAll();
    return ended;
  }

  // The lines for a release that closed the process while a turn the engine
  // ran on its own had a tool call open (prepareRelease records it), read
  // once. The call may have run in part, and on Claude the close wrote a
  // result saying the user rejected it: with the open call on record, that
  // is proven without the transcript marker. Empty when nothing was cut.
  function takeReleaseCutLines(managed: ManagedAgent): LogText[] {
    if (!managed.releaseCutTool) return [];
    managed.releaseCutTool = false;
    const lines = [msg("systemEntries.wake.inFlightWarning")];
    if (managed.info.agentType === "claude")
      lines.push(msg("systemEntries.wake.shutdownRejection"));
    return lines;
  }

  // An account switch resumes the conversation on a new process at once,
  // with no wake (session-accounts.ts). When the close carried an
  // environment change or ended background work, the member and the agent
  // hear of it as they would at a wake; a plain switch stays silent.
  function noteSwitchRelease(
    managed: ManagedAgent,
    reason: DormantReason,
  ): void {
    const ended = takeEndedBackground(managed);
    const parts: LogText[] = [];
    if (reason === "env") parts.push(msg("systemEntries.wake.env"));
    if (ended) parts.push(backgroundEndedLine(ended));
    parts.push(...takeReleaseCutLines(managed));
    if (parts.length === 0) return;
    const log = joinLogText(parts, " ");
    const note = renderLogText(english, log);
    managed.wakeNotice = joinWakeNotes(managed.wakeNotice, note);
    addLogEntry(managed.info.id, "system", log);
  }

  // Wake-message wording, accurate to WHY the agent was dormant: a sweep-demoted
  // agent was released for idleness; a lazy-restored one was released by a
  // server (re)start. A genuine crash uses each wake path's own wording.
  //
  // Both non-idle branches carry the warning. When the Claude CLI is
  // SIGTERMed mid-turn it hands the model hardcoded text claiming the USER
  // rejected the tool that was running. The resumed agent can't tell that from
  // a real denial, so it wakes up believing its member countermanded it and
  // abandons the work (18 occurrences since 2026-07-25; 16 were our own service
  // restarts, 2 were earlyoom kills). It also can't tell whether the killed
  // command had already done half its job.
  //
  // The rejection sentence is hedged by DEFAULT because an unexpected stream end
  // also covers crashes, SIGKILL and transport failures, and a real denial could
  // coincidentally sit just above one - asserting "that wasn't a human" would
  // swap one false message for another.
  // `claudeSessionInterruptedByShutdown` upgrades it to categorical only when
  // the transcript actually carries the marker, and answers false on any doubt.
  //
  // The SAME MEANING on both surfaces: `log` for the isomux transcript (what
  // the human reads) and `note` to arm managed.wakeNotice (what the AGENT
  // reads, delivered once as a built-in block by runAgentTurn). isomux log
  // entries are never fed back into a prompt, so a log-only message would miss
  // every occurrence this task exists to fix - the agent is the one holding the
  // false rejection. The calm idle wording has nothing to warn about, so it
  // carries note: null and costs the agent no context, unless the release
  // ended background work (task 539db6a4).
  //
  // The two surfaces are built from the same keys: the log line is a message
  // each member words in their language, the agent always gets English
  // (task c37a7365). Changing a key changes both.
  //
  // `restartLog` is the member's line when the restart wake's own line
  // follows (task 51c187f4): that line already says the server restarted, and
  // the in-flight warning is for the agent, so it keeps only the ended
  // background work and the rejection sentence, or is null.
  function dormantWakeMessage(
    managed: ManagedAgent,
    reason: DormantReason,
    sessionId: string,
  ): { log: LogText; note: string | null; restartLog?: LogText | null } {
    const ended = takeEndedBackground(managed);
    // Read on every wake, so a flag a restart's wording covers is not left
    // for a later one.
    const cut = takeReleaseCutLines(managed);
    // The agent hears of it too: its environment has the current secrets and
    // variables.
    if (reason === "env") {
      const parts: LogText[] = [msg("systemEntries.wake.env")];
      if (ended) parts.push(backgroundEndedLine(ended));
      const log = joinLogText([...parts, ...cut], " ");
      return { log, note: renderLogText(english, log) };
    }
    if (reason !== "boot" && reason !== "stream-ended") {
      // Its transcript still calls the work running, and no completion
      // notice comes: say it ended. A cut tool call: say the release cut it.
      const idleEnded = reason === "idle" ? ended : null;
      if (!idleEnded && cut.length === 0)
        return { log: msg("systemEntries.wake.idle"), note: null };
      const parts: LogText[] = [msg("systemEntries.wake.idle")];
      if (idleEnded) parts.push(backgroundEndedLine(idleEnded));
      const log = joinLogText([...parts, ...cut], " ");
      return { log, note: renderLogText(english, log) };
    }
    const clause = shutdownRejectionClause(managed, sessionId);
    const parts: LogText[] = [
      reason === "boot"
        ? msg("systemEntries.wake.afterRestart")
        : msg("systemEntries.wake.afterBackendEnded"),
    ];
    // Right after the cause: the restart or the backend's death ended it.
    if (ended)
      parts.push(
        backgroundEndedLine(ended, "systemEntries.wake.backgroundEndedToo"),
      );
    parts.push(msg("systemEntries.wake.inFlightWarning"));
    if (clause) parts.push(msg("systemEntries.wake.shutdownRejection"));
    const log = joinLogText(parts, " ");
    const restartParts: LogText[] = [];
    if (ended)
      restartParts.push(
        backgroundEndedLine(ended, "systemEntries.wake.backgroundEndedRestart"),
      );
    if (clause) restartParts.push(msg("systemEntries.wake.shutdownRejection"));
    return {
      log,
      note: renderLogText(english, log),
      restartLog:
        restartParts.length > 0 ? joinLogText(restartParts, " ") : null,
    };
  }

  // Right before a turn's notices are read. A swap (a setting change) can
  // start the process of a released agent with no wake, so the list of the
  // work that the release or the restart ended is still untaken: this turn
  // tells the agent, and the member reads the line, as at a wake.
  function noteUntakenBackground(managed: ManagedAgent): void {
    if (!managed.releasedBackgroundTasks && !managed.releaseCutTool) return;
    const { session, sessionId, startedAfter } = managed.sessionManager;
    if (!session || !sessionId) return;
    const wake = dormantWakeMessage(managed, startedAfter, sessionId);
    managed.wakeNotice =
      [managed.wakeNotice, wake.note].filter(Boolean).join(" ") || null;
    const line = startedAfter === "boot" ? wake.restartLog : wake.log;
    if (line) addLogEntry(managed.info.id, "system", line);
  }

  // A settings restart's notice, as message parts. The rejection sentence has
  // the release's proof rule (takeReleaseCutLines): the restart cut an own
  // tool call, on Claude.
  function settingsNoticeText(
    managed: ManagedAgent,
    arm: SettingsNoticeArm,
  ): LogPart[] {
    const rejectionProven = arm.cutTool && managed.info.agentType === "claude";
    return renderSettingsNotice(arm, managed.info, rejectionProven);
  }

  // Arms (or merges into) the settings notice for a settings change the
  // same conversation continues with. `restarts`: the change restarts the
  // process. The flags read the turn and the tool calls the next close tears
  // down, so a restart arms right before its replaceWith, with no await
  // between.
  function armSettingsNotice(
    managed: ManagedAgent,
    changes: SettingsNoticeArm["changes"],
    by: string,
    restarts: boolean,
  ): void {
    const cut = restarts
      ? restartCut(managed)
      : { interrupted: false, cutTool: false };
    managed.settingsNotice = mergeSettingsNotice(managed.settingsNotice, {
      changes,
      by: [by],
      ...cut,
      causes: [],
    });
  }

  // What a close of the live session now would stop: a running turn (owned,
  // or one the engine runs on its own), and one of the agent's own tool
  // calls. Read synchronously before the close, or before an abort that
  // ends the turn first.
  function restartCut(managed: ManagedAgent): {
    interrupted: boolean;
    cutTool: boolean;
  } {
    const cutTool = ownToolCallOpen(managed);
    const interrupted =
      managed.sessionManager.pendingTurn !== null ||
      engineBusy(managed) ||
      cutTool;
    return { interrupted, cutTool };
  }

  // A restart with no settings change (an access change, the watchdog's
  // recovery) that resumes `sessionId`: when `cut` says it stopped a turn,
  // the next turn's settings notice says why. Armed before the swap, as in
  // editAgent (the swap flushes queued messages before it returns, and the
  // first must carry it); restored if the swap fails.
  async function restartWithNotice(
    managed: ManagedAgent,
    sessionId: string | null,
    cause: SettingsNoticeCause,
    cut: { interrupted: boolean; cutTool: boolean },
  ): Promise<void> {
    const priorNotice = managed.settingsNotice;
    if (sessionId && cut.interrupted)
      managed.settingsNotice = mergeSettingsNotice(managed.settingsNotice, {
        changes: {},
        by: [],
        ...cut,
        causes: [cause],
      });
    try {
      await managed.sessionManager.replaceWith(managed, sessionId);
    } catch (err) {
      managed.settingsNotice = priorNotice;
      throw err;
    }
  }

  // The rejection half of the wake-up message above. Present only when the
  // agent's own transcript proves the shutdown forged a rejection result -
  // explaining a rejection that may not exist reads as noise. Empty for every
  // Codex agent (the marker is a Claude CLI artifact).
  function shutdownRejectionClause(
    managed: ManagedAgent,
    sessionId: string,
  ): string {
    // Presence only: the WORDS are built per reader in dormantWakeMessage.
    return managed.info.agentType === "claude" &&
      claudeSessionInterruptedByShutdown(
        managed.info.cwd,
        sessionId,
        envForHints(managed),
      )
      ? "present"
      : "";
  }

  // Synchronous guard: only demote a fully-quiescent, resumable live agent.
  // Re-checked immediately before the close in demoteToLazy with no await
  // between, so a turn/message can't slip in. `pickAutoResumeSessionId !== null`
  // covers both "has a sessionId to resume" and the Codex durable-rollout
  // requirement (a non-durable Codex thread would wake into a fresh, context-
  // less session).
  function canDemote(managed: ManagedAgent): boolean {
    return (
      managed.sessionManager.session !== null &&
      isQueueIdleState(managed.info.state) &&
      !managed.sessionManager.pendingTurn &&
      !inMultiStepFlow(managed) &&
      !managed.sessionManager.abortPromise &&
      !managed.info.sessionSwapping &&
      !flushRunning(managed) &&
      managed.messageQueue.length === 0 &&
      !engineTurnHoldsRelease(managed.engineTurn, Date.now()) &&
      pickAutoResumeSessionId(managed) !== null
    );
  }

  // The agents with a running turn, "<agent id> <engine>", for the stall log
  // (server/event-loop-stall.ts). Read only at a stall.
  function busyAgentLabels(): string[] {
    const labels: string[] = [];
    for (const managed of agents.values()) {
      const state = managed.info.state;
      if (state === "thinking" || state === "tool_executing")
        labels.push(`${managed.info.id} ${managed.info.agentType}`);
    }
    return labels;
  }

  // Demote one agent to lazy. Returns true if it demoted. Safe against a message
  // arriving mid-drain: closeAndDrainSession nulls the session synchronously, a
  // concurrent wake (flushQueue) installs a fresh session during the drain
  // await, and this function touches nothing afterward so it can't clobber that
  // wake. The on-disk resume race the replaceSession header warns about doesn't
  // apply: canDemote requires a quiescent agent (idle, no in-flight turn), so
  // the closing subprocess isn't mid-write to the shared session .jsonl.
  async function demoteToLazy(agentId: string): Promise<boolean> {
    const managed = agents.get(agentId);
    if (!managed) return false;
    if (!canDemote(managed)) return false;
    const reason = prepareRelease(managed, "idle");
    const ended = managed.releasedBackgroundTasks;
    await managed.sessionManager.closeAndDrainSession(managed, { reason });
    demoteCount++;
    console.log(
      `[idle-evict] demoted ${managed.info.name} (${agentId}) to lazy (total ${demoteCount})${ended ? `, ended ${ended.length} background task(s)` : ""}`,
    );
    return true;
  }

  // Environment changes (internal-docs/secrets-design.md, 2.6 and appendix
  // D). A change of the set of secrets, or of the variables, in a scope
  // reaches the agents of that scope: an office change and "all" reach every
  // agent, a member change only the agents that member spawned.
  function envChangeReaches(
    change: SecretSetChange,
    userId: string | null | undefined,
  ): boolean {
    if (change === "all") return true;
    return change.some(
      (scope) =>
        scope.kind === "office" ||
        (scope.kind === "user" && scope.userId === userId),
    );
  }

  // The process may be released for an environment change: idle, with nothing
  // in flight, and a conversation that resumes. A conversation that cannot
  // resume keeps its process (and its old environment) until /clear.
  function canReleaseForEnv(managed: ManagedAgent): boolean {
    return (
      managed.sessionManager.session !== null &&
      isQueueIdleState(managed.info.state) &&
      !inMultiStepFlow(managed) &&
      !managed.sessionManager.abortPromise &&
      !managed.info.sessionSwapping &&
      !engineTurnHoldsRelease(managed.engineTurn, Date.now()) &&
      !engineTurnAwaited(managed, Date.now()) &&
      pickAutoResumeSessionId(managed) !== null
    );
  }

  // Releases a marked process now, if it may be released. closeAndDrainSession
  // nulls the session synchronously, so the send that follows wakes a new
  // process with the current environment and resumes the same conversation.
  // Called with `force` right before a turn would start (flushQueue,
  // sendMessage), so no turn starts on a marked process; that release ends
  // running background work, and the wake names it. Without `force` (the
  // agent is idle) a process with background work keeps it: the mark waits
  // for the next turn, or for the idle sweep, whose hold caps the wait. When
  // the list clears, the engine starts a turn of its own to report the work's
  // end: canReleaseForEnv holds the release until that turn opens
  // (engineTurnAwaited) and while it may run (engineTurnHoldsRelease), and
  // its end releases the process. On an engine that declares such turns the
  // desk shows that turn busy, so no flush starts on the marked process
  // during it.
  function releaseForEnvNow(
    agentId: string,
    managed: ManagedAgent,
    opts: { force?: boolean } = {},
  ): void {
    if (!managed.sessionManager.envStale || !canReleaseForEnv(managed)) return;
    if (!opts.force && managed.info.backgroundTasks?.length) return;
    const reason = prepareRelease(managed, "env");
    void managed.sessionManager
      .closeAndDrainSession(managed, { reason })
      .catch((err: unknown) =>
        console.error(`[env] release failed for ${agentId}:`, errMessage(err)),
      );
  }

  // Releases a marked process once its turn has settled.
  function releaseForEnv(agentId: string): void {
    const managed = agents.get(agentId);
    if (!managed) return;
    const pending = managed.sessionManager.pendingTurn;
    if (pending)
      void pending.promise
        .catch(() => {})
        .then(() => releaseForEnvNow(agentId, managed));
    else releaseForEnvNow(agentId, managed);
  }

  // A Claude sign-in at `dir` was deleted (a removed member, task 548d607b):
  // each live process whose session is pinned to `dir` is released like an
  // environment change, so its next turn resumes without that sign-in.
  function releaseClaudeRoot(dir: string): void {
    const root = resolve(dir);
    for (const [agentId, managed] of agents) {
      const sessionId = managed.sessionManager.sessionId;
      if (
        managed.info.agentType !== "claude" ||
        !managed.sessionManager.session ||
        !sessionId
      )
        continue;
      const pinned = getSessionClaudeConfigDir(agentId, sessionId);
      if (!pinned || resolve(pinned) !== root) continue;
      managed.sessionManager.markEnvStale();
      // Idle now: release now. Busy: the end of the turn releases it. With
      // background work running: the next turn start (releaseForEnvNow).
      if (isQueueIdleState(managed.info.state)) releaseForEnv(agentId);
    }
  }

  function envChanged(change: SecretSetChange): void {
    for (const [agentId, managed] of agents) {
      if (!envChangeReaches(change, managed.info.userId)) continue;
      // The next session may run on another account; a live one moves at
      // its release.
      forgetIdleAccount(managed);
      if (!managed.sessionManager.session) {
        syncUsageKey(managed);
        refreshSignIn(managed);
      }
      if (managed.ptySidecar) {
        managed.ptyEnvStale = true;
        terminalStatus(agentId);
      }
      // Idle now: release now. Busy: the end of the turn releases it. With
      // background work running: the next turn start (releaseForEnvNow).
      if (
        managed.sessionManager.markEnvStale() &&
        isQueueIdleState(managed.info.state)
      )
        releaseForEnv(agentId);
      signInChanged(agentId, managed);
    }
  }

  // The move of a member's files to their own OS user
  // (server/member-user-admin.ts, go-on). holdMember holds each agent's
  // queue, cuts a running turn, ends everything that runs for it
  // (agent-host-work.ts) and stops the member's OpenCode servers; it resolves
  // once all have ended, and rejects when something does not end. New
  // messages queue, and nothing starts for their agents, also for one that
  // becomes theirs meanwhile. releaseMember lets each queue flush, and the
  // next turn resumes on the member's host.
  const memberMoveHolds = new Map<string, Map<string, symbol>>();
  async function holdMember(userId: string): Promise<MemberHeld> {
    setMemberSwitchPhase(userId, "moving");
    if (!memberMoveHolds.has(userId)) memberMoveHolds.set(userId, new Map());
    // The calls with no agent: none starts from here to the release. They end
    // beside the agents, whose queues are held in this same step. Not endAll:
    // after a failed hold it would go on, and end the calls that start then.
    const calls = memberHostWork.endCurrent(userId);
    calls.catch(() => {});
    // The agents whose earlier commands were looked for, also of one that
    // sleeps.
    const looked = new Set<string>();
    for (;;) {
      const theirs = [...agents].filter(
        ([, managed]) => managed.info.userId === userId,
      );
      for (const [, managed] of theirs) holdForMemberSwitch(managed);
      const killed = hostWork
        .agentsWithWorkOf(userId)
        .filter((agentId) => !agents.has(agentId));
      if (
        killed.length === 0 &&
        theirs.every(
          ([id, managed]) => looked.has(id) && nothingRunsFor(managed),
        )
      ) {
        if (memberHostWork.alive(userId).length === 0) break;
        await calls;
        continue;
      }
      // Each to its end, also after one failed: the caller releases them.
      const named = (name: string, end: Promise<void>) =>
        end.catch((err: unknown) => {
          throw new Error(`${name}: ${errMessage(err)}`, { cause: err });
        });
      const ends = await Promise.allSettled([
        ...theirs.map(([agentId, managed]) =>
          named(managed.info.name, endHostWork(agentId, managed)),
        ),
        ...killed.map((agentId) =>
          named("a killed agent", hostWork.endAll(agentId)),
        ),
      ]);
      const failed = ends.flatMap((end) =>
        end.status === "rejected" ? [errMessage(end.reason)] : [],
      );
      if (failed.length > 0) throw new Error(failed.join("; "));
      const ids = theirs.map(([agentId]) => agentId);
      await endLeftCommands(hostFor(userId), ids);
      for (const id of ids) looked.add(id);
    }
    setMemberSwitchPhase(userId, "held");
    return { serversLeft: !(await stopMemberServers(userId)) };
  }

  // False when the member's runner is gone, so nobody can stop them: a disable
  // that gives up the member's files must still work. Rejects when the runner
  // answers and one goes on.
  async function stopMemberServers(userId: string): Promise<boolean> {
    const key = profileKeyForOwner(userId);
    for (let tries = 1; ; tries++) {
      try {
        await stopOpenCodeServers([key, openCodeProfileKey(key, "chat")]);
        // It passes over a host that is not ready.
        return !hasMemberOsUser(userId) || memberHostConnected(userId);
      } catch (err) {
        if (!hasMemberOsUser(userId) || (await memberRunnerAnswers(userId)))
          throw err;
        if (!memberHostConnected(userId) || tries >= LOST_TRIES) {
          console.error(
            `[member-move] ${userId}: the OpenCode servers were not stopped:`,
            errMessage(err),
          );
          return false;
        }
        await pause(TRY_AGAIN_MS);
      }
    }
  }

  // The queue hold of an agent whose manager's OS user is switched now.
  function holdForMemberSwitch(managed: ManagedAgent): void {
    const { id, userId } = managed.info;
    const holds = userId ? memberMoveHolds.get(userId) : undefined;
    if (holds && !holds.has(id))
      holds.set(id, holdQueue(managed, "member-move"));
  }

  function nothingRunsFor(managed: ManagedAgent): boolean {
    return (
      !managed.ptySidecar &&
      !managed.sessionManager.swapping &&
      !managed.sessionManager.session &&
      hostWork.alive(managed.info.id).length === 0
    );
  }

  // Ends everything that runs for the agent on its host, also what a swap
  // that waited for its turn started meanwhile. Rejects when something does
  // not end.
  async function endHostWork(
    agentId: string,
    managed: ManagedAgent,
  ): Promise<void> {
    do {
      await endAgentForMove(agentId, managed);
      await hostWork.endAll(agentId);
    } while (agents.get(agentId) === managed && !nothingRunsFor(managed));
  }

  async function endProcessForMove(
    agentId: string,
    managed: ManagedAgent,
  ): Promise<void> {
    if (
      managed.sessionManager.pendingTurn ||
      !isQueueIdleState(managed.info.state)
    )
      await abort(agentId, { stop: false });
    // A swap that runs has no session yet, and installs one at its end.
    await managed.sessionManager.swapSettled();
    await releaseForMove(managed);
  }

  async function releaseForMove(managed: ManagedAgent): Promise<void> {
    if (!managed.sessionManager.session) return;
    const reason = prepareRelease(managed, "env");
    await managed.sessionManager.closeAndDrainSession(managed, { reason });
  }

  function releaseMember(userId: string): void {
    setMemberSwitchPhase(userId, null);
    const holds = memberMoveHolds.get(userId);
    if (!holds) return;
    memberMoveHolds.delete(userId);
    for (const [agentId, hold] of holds) {
      const managed = agents.get(agentId);
      if (!managed) continue;
      releaseHold(managed, hold);
      requestFlush(agentId, "member move");
    }
  }

  // The per-agent part of holdMember, for a host move of one agent
  // (agent-host-move.ts): the queue held (its own map, by agent id), the
  // turn cut, and everything that runs for it on its host ended
  // (agent-host-work.ts). Rejects when something does not end. New messages
  // queue until releaseAgentMove, and once this resolves no session starts.
  const agentMoveHolds = new Map<string, symbol>();
  async function holdAgentForMove(agentId: string): Promise<void> {
    const managed = agents.get(agentId);
    if (!managed) throw new Error(`no agent ${agentId}`);
    if (!agentMoveHolds.has(agentId))
      agentMoveHolds.set(agentId, holdQueue(managed, "member-move"));
    do {
      await endHostWork(agentId, managed);
      await endLeftCommands(hostFor(managed.info.userId), [agentId]);
    } while (agents.get(agentId) === managed && !nothingRunsFor(managed));
    if (agents.get(agentId) !== managed)
      throw new Error(`${managed.info.name} was removed during the move`);
    if (agentMovePhase(agentId)) setAgentMovePhase(agentId, "held");
  }

  function releaseAgentMove(agentId: string): void {
    setAgentMovePhase(agentId, null);
    const hold = agentMoveHolds.get(agentId);
    if (!hold) return;
    agentMoveHolds.delete(agentId);
    const managed = agents.get(agentId);
    if (!managed) return;
    releaseHold(managed, hold);
    requestFlush(agentId, "agent move");
  }

  // What a move ends of one agent: its turn, its processes and background
  // work, and its terminal, a shell of the host it leaves (the panel would
  // join it after the move). A keep of its conversation in flight ends too:
  // it would add a second name while the files move.
  async function endAgentForMove(
    agentId: string,
    managed: ManagedAgent,
  ): Promise<void> {
    endTerminal(managed, terminalDeps);
    await endProcessForMove(agentId, managed);
    // Never rejects; a runner that does not answer ends it by its time bound.
    await engineSessionKeeps.get(agentId);
  }

  function memberAgents(userId: string): MemberMoveAgent[] {
    return [...agents.values()]
      .filter((managed) => managed.info.userId === userId)
      .map((managed) => ({
        id: managed.info.id,
        name: managed.info.name,
        agentType: managed.info.agentType,
        cwd: managed.info.cwd,
      }));
  }

  // Periodic sweep: demote every live agent idle past `idleMs`, or past
  // `backgroundHoldMs` while it runs background work. Snapshots the
  // map first (demoteToLazy awaits and the map can change between iterations).
  // Returns the count demoted.
  async function sweepIdleAgents(
    idleMs: number = IDLE_EVICT_MS,
    backgroundHoldMs: number = BACKGROUND_HOLD_MS,
  ): Promise<number> {
    const now = Date.now();
    let demoted = 0;
    for (const [agentId, managed] of [...agents.entries()]) {
      if (managed.sessionManager.session === null) continue;
      const idle = now - managed.lastActiveAt;
      if (idle < idleMs) continue;
      if (managed.info.backgroundTasks?.length && idle < backgroundHoldMs)
        continue;
      if (!canDemote(managed)) continue;
      if (await demoteToLazy(agentId)) demoted++;
    }
    return demoted;
  }

  // Self-heal sweep for the invariant "a queued message cannot sit
  // indefinitely while the agent is idle". Driven by a 30s interval in
  // isomux-office.ts's runOfficeMain() (tests call it directly, like
  // sweepIdleAgents). It only ever acts on the stuck SIGNATURE - idle-state
  // agent, non-empty queue, no multi-step flow - which excludes every
  // legitimate wait: a running turn holds thinking/tool_executing (busy states
  // are deliberately never watchdogged: a long turn is indistinguishable from
  // a hung one), permission/pick flows are inMultiStepFlow, and normal
  // handoffs/aborts resolve well under the deadline.
  //
  // Two actions:
  //   - No flush in progress + oldest item older than stuckMs: a trigger was
  //     missed somewhere - just requestFlush() (idempotent, benign).
  //   - A running flush that started more than stuckMs ago: the
  //     flush is wedged on some await that never settled. Recovery reuses
  //     abort's slow-path machinery - a bounded session replacement - which
  //     settles the zombie through existing channels (turnCancelToken bump for
  //     pre-send, pendingTurn rejection for handoff/await-turn, session close
  //     for in-send) so the zombie's OWN catch/finally clears its run
  //     and re-fires the flush. The run is NEVER force-cleared here:
  //     that would allow two live flushes and a double-send (review-pinned).
  //     Residue: an adapter whose send() neither settles nor reacts to
  //     close() keeps the run held - and later replacements cannot settle it
  //     either (its pendingTurn was already rejected on the first attempt) -
  //     so forced recovery is rate-limited per agent and escalates via logs
  //     rather than replacing sessions every sweep. That terminal behavior is
  //     deliberate and documented; the 60s guarantee does not cover an
  //     adapter that violates close/send teardown.
  const QUEUE_WATCHDOG_STUCK_MS = 60_000;
  // Busy-turn recovery for the silent Agent SDK async-iterator hangs in
  // issues #333 and #403 in anthropics/claude-agent-sdk-typescript. Rechecked
  // 2026-12-05 against 0.3.332: both issues are open and no changelog entry
  // fixes them. This arm covers only the measured #333-like tool_executing
  // shape; a silent thinking-state recurrence is observed but never acted on.
  // Remove this arm when the SDK supplies a reliable terminal event or
  // transport liveness signal. Its action shares the older forced-recovery
  // cooldown because both replace the session; warn-only observations never
  // consume that recovery budget.
  const BUSY_TURN_WATCHDOG_STUCK_MS = 10 * 60_000;
  const FORCED_RECOVERY_COOLDOWN_MS = 5 * 60_000;

  // The watchdog's forced recovery: a new session on the same conversation.
  function recoverStalled(
    agentId: string,
    managed: ManagedAgent,
  ): Promise<void> {
    const sessionId = resumeIdOrDrop(agentId, managed);
    return restartWithNotice(
      managed,
      sessionId,
      "stalled",
      restartCut(managed),
    );
  }

  async function sweepStuckFlushes(
    stuckMs: number = QUEUE_WATCHDOG_STUCK_MS,
  ): Promise<number> {
    const now = Date.now();
    let acted = 0;
    for (const [agentId, managed] of [...agents.entries()]) {
      if (agents.get(agentId) !== managed) continue; // killed mid-sweep
      if (managed.messageQueue.length === 0) continue;
      const inFlightTurn = inFlightTurnForLogs(agentId);
      // A turn the engine runs on its own has no pendingTurn, and a hang of
      // it would hold the queue as long: the same arm covers it, quiet since
      // its own last event, with none of its own calls open.
      const engineTurn = engineBusy(managed) ? managed.engineTurn : null;
      const quiescenceStartedAt = engineTurn
        ? engineTurn.lastEventAt
        : managed.lastNormalizedEventAt || managed.turnStartedAt;
      const busySignature =
        (engineTurn
          ? engineTurn.openTools.size === 0
          : managed.sessionManager.pendingTurn !== null &&
            inFlightTurn !== null &&
            inFlightTurn.activeTool === null) &&
        (managed.info.state === "thinking" ||
          managed.info.state === "tool_executing") &&
        !inMultiStepFlow(managed) &&
        !managed.info.sessionSwapping &&
        !managed.sessionManager.aborting &&
        managed.sessionManager.abortPromise === null &&
        quiescenceStartedAt > 0 &&
        now - quiescenceStartedAt >= BUSY_TURN_WATCHDOG_STUCK_MS;
      if (busySignature) {
        const tailKind = (logCache.get(agentId) ?? []).at(-1)?.kind ?? "none";
        if (
          managed.info.state === "thinking" ||
          managed.info.agentType !== "claude"
        ) {
          if (!managed.busyTurnWatchdogObserved) {
            managed.busyTurnWatchdogObserved = true;
            const reason =
              managed.info.state === "thinking"
                ? "thinking state"
                : "non-Claude backend";
            console.warn(
              `[queue-watchdog] would-act ${managed.info.name} (${agentId}): ${reason} quiescent for ${now - quiescenceStartedAt}ms with ${managed.messageQueue.length} queued message(s), no active tool, tail=${tailKind}; observing without recovery`,
            );
          }
          continue;
        }
        if (now - managed.lastForcedRecoveryAt < FORCED_RECOVERY_COOLDOWN_MS)
          continue;
        managed.lastForcedRecoveryAt = now;
        console.error(
          `[queue-watchdog] ${managed.info.name} (${agentId}): Claude turn quiescent for ${now - quiescenceStartedAt}ms with ${managed.messageQueue.length} queued message(s), no active tool, tail=${tailKind}; forcing recovery via session replacement`,
        );
        addLogEntry(agentId, "system", msg("systemEntries.deliveryStalled"));
        try {
          await recoverStalled(agentId, managed);
          acted++;
        } catch (err) {
          console.error(
            `[queue-watchdog] busy-turn recovery failed for ${agentId}:`,
            errMessage(err),
          );
        }
        continue;
      }
      if (!isQueueIdleState(managed.info.state)) continue;
      if (inMultiStepFlow(managed)) continue;
      // A swap owns its own retry via the post-swap kick, and a held queue
      // flushes when its hold is released.
      if (managed.info.sessionSwapping || queueHeld(managed)) continue;
      const running = managed.flush.running;
      if (!running) {
        const oldest = managed.messageQueue[0]?.queuedAt ?? now;
        if (now - oldest < stuckMs) continue;
        console.warn(
          `[queue-watchdog] ${managed.info.name} (${agentId}): ${managed.messageQueue.length} message(s) queued while idle for ${now - oldest}ms with no flush in progress; re-triggering flush`,
        );
        requestFlush(agentId, "watchdog");
        acted++;
        continue;
      }
      if (now - running.startedAt < stuckMs) continue;
      if (now - managed.lastForcedRecoveryAt < FORCED_RECOVERY_COOLDOWN_MS)
        continue;
      managed.lastForcedRecoveryAt = now;
      console.error(
        `[queue-watchdog] ${managed.info.name} (${agentId}): flush stuck for ${now - running.startedAt}ms with ${managed.messageQueue.length} message(s) queued; forcing recovery via session replacement`,
      );
      addLogEntry(agentId, "system", msg("systemEntries.deliveryStalled"));
      try {
        // Same resume-or-fresh dance as abort's slow path.
        await recoverStalled(agentId, managed);
        acted++;
      } catch (err) {
        console.error(
          `[queue-watchdog] forced recovery failed for ${agentId}:`,
          errMessage(err),
        );
      }
    }
    return acted;
  }

  // The integrations page lists each Claude sign-in's claude.ai connectors
  // from sessions that already run: the init that starts a turn, then the
  // session's own MCP status read after the turn. Neither can reach the turn.
  function launchOf(managed: ManagedAgent) {
    return {
      agentType: managed.info.agentType,
      launchedClaudeConfigDir: managed.launchedClaudeConfigDir,
      launchedClaudeCloud: managed.launchedClaudeCloud,
    };
  }

  function recordInitConnectors(
    managed: ManagedAgent,
    ev: Extract<NormalizedEvent, { kind: "system_init" }>,
  ): void {
    if (managed.info.agentType !== "claude") return;
    managed.claudeApiKeySource = ev.apiKeySource;
    try {
      recordClaudeEngineServers(
        managed.info.id,
        managed.info.cwd,
        ev.mcpServers,
        "init",
        managed.launchedClaudeConfigDir,
      );
      recordClaudeConnectorsFromSession(launchOf(managed), {
        mcpServers: ev.mcpServers,
        apiKeySource: ev.apiKeySource,
        from: "init",
      });
    } catch (err) {
      console.warn(
        `[connectors] could not record ${managed.info.id}: ${errMessage(err)}`,
      );
    }
  }

  // MCP servers are still connecting for some seconds after a session starts
  // (claude.ai connectors about 8 s, measured 2026-10-13), so the read after a
  // short turn can see "pending". Such a read reads again later, up to
  // CONNECTOR_READS reads per turn end, until the agent's next turn starts.
  const CONNECTOR_READS = 3;
  const connectorRereadMs = deps.connectorRereadMs ?? 10_000;
  // Per agent: bumped at each turn start, turn end and kill, so a chain from
  // an earlier turn end stops.
  const connectorReadChains = new Map<string, number>();
  const connectorRereadTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();

  function stopConnectorRereads(agentId: string): number {
    clearTimeout(connectorRereadTimers.get(agentId));
    connectorRereadTimers.delete(agentId);
    const chain = (connectorReadChains.get(agentId) ?? 0) + 1;
    connectorReadChains.set(agentId, chain);
    return chain;
  }

  function refreshSessionConnectors(managed: ManagedAgent): void {
    const session = managed.sessionManager.session;
    if (managed.info.agentType !== "claude" || !session?.getMcpServers) return;
    const agentId = managed.info.id;
    const chain = stopConnectorRereads(agentId);
    // Captured now: the read resolves later, maybe after a session swap or
    // a sign-out that cleared this directory.
    const launch = launchOf(managed);
    const apiKeySource = managed.claudeApiKeySource;
    const generation = launch.launchedClaudeConfigDir
      ? claudeConnectorGeneration(launch.launchedClaudeConfigDir)
      : undefined;
    const current = () =>
      agents.get(agentId) === managed &&
      managed.sessionManager.session === session;
    const read = async (count: number): Promise<void> => {
      try {
        const servers = await session.getMcpServers!();
        // A kill or a new session while the read ran: these servers are no
        // longer the agent's.
        if (!current()) return;
        recordClaudeEngineServers(
          agentId,
          managed.info.cwd,
          servers,
          "status",
          launch.launchedClaudeConfigDir,
        );
        recordClaudeConnectorsFromSession(launch, {
          mcpServers: servers,
          apiKeySource,
          from: "status",
          generation,
        });
        if (
          count < CONNECTOR_READS &&
          connectorReadChains.get(agentId) === chain &&
          servers?.some((server) => server.status === "pending")
        ) {
          const timer = setTimeout(() => {
            connectorRereadTimers.delete(agentId);
            if (connectorReadChains.get(agentId) === chain && current())
              void read(count + 1);
          }, connectorRereadMs);
          timer.unref?.();
          connectorRereadTimers.set(agentId, timer);
        }
      } catch (err) {
        console.warn(
          `[connectors] could not read ${agentId}: ${errMessage(err)}`,
        );
      }
    };
    void read(1);
  }

  function claudeConfigDirFor(managed: ManagedAgent): string {
    return claudeConfigDirOf(buildSessionEnv(managed));
  }

  function userSkillRootsForInfo(
    info: Pick<AgentInfo, "agentType" | "userId">,
    env: { [key: string]: string | undefined } | undefined,
  ): UserSkillRoot[] {
    if (info.userId && memberFolderHost(info.userId))
      return memberUserSkillRoots(info.agentType, info.userId, env);
    const claudeRoot = claudeConfigDirOf(env);
    const codexRoot = codexUserHomeOf(env);
    return agentUserSkillRoots(
      info.agentType,
      info.userId,
      env,
      deps.providerSkillSourceRoots?.claude ?? claudeRoot,
      deps.providerSkillSourceRoots?.codex ?? codexRoot,
    );
  }

  // The office-env-file provider for env-loader is registered by the production
  // factory (createProductionAgentManager), NOT here, so DI tests that construct
  // their own AgentManager don't clobber that env-loader process-global. The
  // production factory registers it before CronjobManager's scheduler starts, so
  // buildEnvFor still resolves the office envFile by the first tick.

  // Returns the session id to use for an automatic resume attempt, or null if
  // the recorded `managed.sessionManager.sessionId` can't safely be resumed and the caller
  // should start fresh instead. Applies the "auto-resume policy":
  //
  // The backend owns the storage fact; this caller owns the silent policy. A
  // missing or empty stored session starts fresh, while an inspection failure
  // keeps the id so the backend can surface the more precise error. A Claude
  // session that was not found is no missing one while the sessions map cannot
  // be read: the map can name the folder that holds it.
  //
  // Pure: does NOT mutate managed or logCache. The call site decides when to
  // clear stale UI state (logCache, managed.sessionManager.sessionId) in tandem with the
  // session install. Doing the clear BEFORE entering any withAgentRollback
  // transaction means a downstream throw rolls back AgentInfo without leaving
  // the session/log half-mutated - the cleared state is the correct end state
  // regardless, since the old thread was non-durable.
  function pickAutoResumeSessionId(managed: ManagedAgent): SafeId | null {
    const candidate = managed.sessionManager.sessionId;
    // No session has an id that is no file name.
    if (!candidate || !isSafeId(candidate)) return null;
    try {
      const env = buildSessionEnv(managed);
      if (
        getBackend(managed.info.agentType).inspectStoredSession(candidate, {
          cwd: managed.info.cwd,
          env,
          environmentKey: environmentSourceKeyForUserId(managed.info.userId),
        }) !== "durable"
      ) {
        return null;
      }
    } catch (err) {
      return err instanceof ClaudeSessionMissingError &&
        !sessionsMapUnreadable(managed.info.id)
        ? null
        : candidate;
    }
    return candidate;
  }

  // Companion to pickAutoResumeSessionId: when auto-resume policy decided to
  // drop a previously-set sessionId, clear the matching UI/cache state so the
  // new session's system_init lands as a fresh start (hadPreviousSession=false)
  // and the user doesn't see a stale on-disk transcript against a new thread.
  // Returns true if a transition was applied - callers that surface a
  // "Resumed prior session..." vs "Started a fresh session..." marker can use
  // this to choose wording.
  function clearStaleAutoResumeState(
    agentId: string,
    managed: ManagedAgent,
  ): boolean {
    if (!managed.sessionManager.sessionId) return false;
    summarizeEndedSession(agentId, managed.sessionManager.sessionId);
    managed.sessionManager.adoptSessionId(null);
    // Dropping the conversation id for a fresh start is a conversation
    // boundary: the old transcript's fullness measurement doesn't describe
    // the blank conversation that follows.
    resetContextUsage(managed);
    dropQueuedContinues(agentId, managed);
    resetChat(agentId, []);
    // The chat no longer shows the messages that wait to be sent again: their
    // delivery writes the entry.
    const hidden = managed.messageQueue.filter((m) => m.echoed);
    if (hidden.length > 0) {
      for (const m of hidden) delete m.echoed;
      persistQueueState(agentId, managed);
    }
    return true;
  }

  // The auto-resume policy dropped a stored session: the server log says
  // which and why, and when the conversation is gone the new one opens with a
  // note. An empty one held nothing to lose, so it is only logged. Called at
  // the drop, never in pickAutoResumeSessionId, which predicates also call.
  // `resent`: messages the dropped session had accepted went back to the
  // queue; their line takes the place of the note.
  function noteUnresumableSession(
    agentId: string,
    agentType: AgentInfo["agentType"],
    sessionId: string,
    state: StoredSessionState | "unknown",
    resent = 0,
  ): void {
    console.log(
      `[resume] agent ${agentId}: stored ${agentType} session ${sessionId} is ${state}; starting a new conversation${resent > 0 ? ` and sending its ${resent} message(s) again` : ""}`,
    );
    if (resent > 0)
      addLogEntry(
        agentId,
        "system",
        msgN("systemEntries.unsavedResent", resent),
      );
    else if (state === "missing")
      addLogEntry(agentId, "system", msg("systemEntries.sessionNotResumable"));
  }

  // The session id a new session resumes, or null for a fresh one. Every
  // site that installs a session asks here, never pickAutoResumeSessionId
  // alone: a stored session the auto-resume policy refuses is dropped
  // (dropUnresumableSession), and the messages its process accepted in a turn
  // the engine never saved go back to the head of the queue. With no session
  // id, messages accepted by a process that never reported one go back too:
  // that process is gone or about to be replaced. Predicates (canDemote,
  // canReleaseForEnv, restart-wake planning) call pickAutoResumeSessionId.
  function resumeIdOrDrop(
    agentId: string,
    managed: ManagedAgent,
  ): SafeId | null {
    const sessionId = pickAutoResumeSessionId(managed);
    if (managed.sessionManager.sessionId && !sessionId) {
      dropUnresumableSession(agentId, managed);
    } else if (!managed.sessionManager.sessionId) {
      // The chat still shows these messages: no conversation was cleared.
      const resent = requeueUnsavedDelivery(agentId, managed, null, true);
      recoverRequeueInError(agentId, managed, resent);
      if (resent > 0) {
        console.log(
          `[resume] agent ${agentId}: its process ended before it reported a session; sending its ${resent} message(s) again`,
        );
      }
    }
    return sessionId;
  }

  // clearStaleAutoResumeState for a session the auto-resume policy dropped,
  // with its log line and note. The note comes after the clear, which empties
  // the chat, and so do the messages the session had accepted.
  // `known`: the engine itself reported the session's state, so it is not
  // inspected again.
  function dropUnresumableSession(
    agentId: string,
    managed: ManagedAgent,
    known?: StoredSessionState,
  ): boolean {
    const sessionId = managed.sessionManager.sessionId;
    if (!sessionId) return false;
    let state: StoredSessionState | "unknown" = known ?? "unknown";
    if (!known) {
      try {
        state = getBackend(managed.info.agentType).inspectStoredSession(
          sessionId,
          {
            cwd: managed.info.cwd,
            env: buildSessionEnv(managed),
            environmentKey: environmentSourceKeyForUserId(managed.info.userId),
          },
        );
      } catch (err) {
        if (err instanceof ClaudeSessionMissingError) state = "missing";
      }
    }
    const cleared = clearStaleAutoResumeState(agentId, managed);
    const resent = requeueUnsavedDelivery(agentId, managed, sessionId, false);
    recoverRequeueInError(agentId, managed, resent);
    noteUnresumableSession(
      agentId,
      managed.info.agentType,
      sessionId,
      state,
      resent,
    );
    return cleared;
  }

  // Put back the session's files that the office's store has and the
  // engine lost, in the project folder of `cwd`, and touch them. A failure
  // is logged: the caller's own check then finds the file missing.
  async function restoreEngineSession(
    agentId: string,
    managed: ManagedAgent,
    sessionId: string,
    cwd: string,
    env: { [key: string]: string | undefined } | undefined,
  ): Promise<void> {
    const backend = getBackend(managed.info.agentType);
    try {
      const files = backend.sessionFiles?.(sessionId, { cwd, env });
      if (!files) return;
      const host = hostForEnv(env);
      await prepareOnHost(host, {
        ...files,
        store: sessionStoreDir(
          host.agentRoot(),
          requireSafeId(agentId),
          requireSafeId(sessionId),
        ),
      });
    } catch (err) {
      console.error(
        `[engine-sessions] agent ${agentId}: could not put back session ${sessionId}: ${errMessage(err)}`,
      );
    }
  }

  // The office's own link to the agent's current session
  // (server/engine-session-store.ts), made again at each turn end, after the
  // engine wrote the turn. Found through the env the session launched with:
  // a sign-in switch since then does not move the session's files. One keep
  // at a time per agent; a failure is logged once per agent, never in the
  // chat.
  function keepEngineSession(agentId: string, managed: ManagedAgent): void {
    const sessionId = managed.sessionManager.sessionId;
    const env = managed.launchedSkillEnv;
    const backend = getBackend(managed.info.agentType);
    if (!sessionId || !env || !backend.sessionFiles) return;
    const { cwd } = managed.info;
    const previous = engineSessionKeeps.get(agentId) ?? Promise.resolve();
    const next = previous
      .then(async () => {
        const files = backend.sessionFiles?.(sessionId, { cwd, env });
        if (!files) return;
        const host = hostForEnv(env);
        await keepOnHost(host, {
          ...files,
          agentStore: agentStoreDir(host.agentRoot(), requireSafeId(agentId)),
          sessionId: requireSafeId(sessionId),
        });
      })
      .then(
        () => engineSessionKeepFailed.delete(agentId),
        (err: unknown) => {
          if (engineSessionKeepFailed.has(agentId)) return;
          engineSessionKeepFailed.add(agentId);
          console.error(
            `[engine-sessions] agent ${agentId}: could not keep session ${sessionId}: ${errMessage(err)}`,
          );
        },
      )
      .finally(() => {
        if (engineSessionKeeps.get(agentId) === next)
          engineSessionKeeps.delete(agentId);
      });
    engineSessionKeeps.set(agentId, next);
  }

  // The engine reported at resume that it has no stored conversation for
  // `reported`, the agent's current session: the step before the engine
  // started already put back what the office's store had
  // (server/engine-session-store.ts), so nothing can bring it back. The
  // engine's verdict decides, for every agent: the sync checks trust a
  // member's stored session without reading it, and a Claude transcript
  // that is missing is left to the CLI.
  function sessionGoneAtResume(
    managed: ManagedAgent,
    reported: string | undefined,
  ): boolean {
    return (
      reported !== undefined && reported === managed.sessionManager.sessionId
    );
  }

  // What the auto-resume policy does for a missing session, done after the
  // engine's own error: drop the stored id (its accepted messages go back to
  // the queue), then start a new conversation, which sends what waits. The
  // new conversation resumes no id, so it cannot fail this way again: one
  // retry, no loop. Proved by the member rig case "recovers a member's agent
  // whose stored conversation is gone or empty".
  // `requeue` puts the refused send back: after the drop, which clears the
  // chat, and before the start, which can send the queue at once.
  function recoverGoneSession(
    agentId: string,
    managed: ManagedAgent,
    requeue?: () => void,
  ): void {
    dropUnresumableSession(agentId, managed, "missing");
    // A held line is about the dropped conversation's process; the drop's
    // note explains the new chat.
    dropHeldDeathLines(agentId);
    requeue?.();
    claimAutoResume(agentId, managed, null);
  }

  // The auto-loaded memory scopes for one agent, in prompt order. Null when the
  // agent's room is gone (nothing sensible to label or measure).
  function memoryRefsFor(managed: ManagedAgent): MemoryScopeRef[] | null {
    const room = liveAgentRoom(managed.info);
    if (!room) return null;
    return [
      { scope: "office", scopeId: null, label: "Office-wide" },
      ...(room.type === "lobby"
        ? []
        : [
            {
              scope: "room" as const,
              scopeId: managed.info.roomId,
              label: `Room "${room.name}"`,
            },
          ]),
      // Member notes auto-load ONLY for this agent's manager (stable
      // userId), so one member's notes never bleed into another's context.
      ...(managed.info.userId
        ? [
            {
              scope: "member" as const,
              scopeId: managed.info.userId,
              label: `Member "${managerOf(managed.info).name ?? "member"}"`,
            },
          ]
        : []),
      { scope: "agent", scopeId: managed.info.id, label: "Your agent" },
    ];
  }

  // Put this conversation's memory-size notice in the slot, or clear it when the
  // conversation has already had one. Called from BOTH session build and
  // resetContextUsage - see the comment there for why order-independence
  // matters. Pure in (fired flag, memory files), so repeating it is free.
  function armMemoryNotice(
    managed: ManagedAgent,
    refs = memoryRefsFor(managed),
  ): void {
    managed.memoryNotice =
      managed.memoryNoticeFired || !refs
        ? null
        : formatMemoryNotice(memoryStore.measureForPromptMulti(refs));
  }

  // The flag changes first, so the engine's own plan_mode report of this
  // change finds it set and adds no second notice.
  async function setPlanMode(managed: ManagedAgent, on: boolean) {
    const previous = managed.planMode;
    managed.planMode = on;
    try {
      await managed.sessionManager.session?.setPlanMode?.(on);
    } catch (err) {
      managed.planMode = previous;
      throw err;
    }
  }

  // After a failed turn of an isolated member's agent: one check of its
  // folder through the member's host (member-folder-hint.ts), whose line
  // follows the engine's error. Once per turn, whichever failure path calls
  // first. Nothing for any other agent: the office checks before it starts.
  function checkMemberFolder(agentId: string, managed: ManagedAgent): void {
    if (managed.turnFlags.folderCheck) return;
    if (!memberFolderHost(managed.info.userId)) return;
    const cwd = managed.info.cwd;
    managed.turnFlags.folderCheck = memberFolderHint(cwd, managed.info.userId)
      .then((line) => {
        if (line && agents.get(agentId) === managed && managed.info.cwd === cwd)
          addLogEntry(agentId, "system", line);
      })
      .catch((err: unknown) =>
        console.error(
          `Agent ${agentId}: the folder check after a failed turn failed:`,
          errMessage(err),
        ),
      );
  }

  function createSession(
    managed: ManagedAgent,
    resumeSessionId?: string,
  ): BackendSession {
    hostWork.assertSessionMayStart(managed.info.id);
    noteLoopActivity(
      "session",
      `${managed.info.id} ${managed.info.agentType} ${resumeSessionId ? "resume" : "new"}`,
    );
    // No session runs above the agent ceiling of its manager's permission
    // pack: an agent its engine cannot move down waits for an owner.
    const ceilingOf = managed.info.userId
      ? getUserById(managed.info.userId)
      : undefined;
    if (
      ceilingOf?.pack &&
      agentStopRefusal(ceilingOf, agentAccessOf(managed.info))
    )
      throw new LocalizedError(
        msg("systemEntries.aboveMemberCeiling", {
          member: ceilingOf.name,
          ceiling: stopName(ceilingOf.pack.agentCeiling),
        }),
      );
    // No session in a folder the folder rules refuse: inside the office
    // state, or at the folder and web stops a folder the agent may not keep
    // (task 329974fe). Covers boot, revive, resume, handoff and clear.
    const folderRefusal = folderText(sessionFolderRefusal(managed.info));
    if (folderRefusal)
      throw new LocalizedError(
        msg("systemEntries.folderNotAllowed", { reason: folderRefusal }),
      );
    // Clear pendingPermission so a stale approvalId from the old (about-to-close)
    // session can't accidentally route a future user message into a dead approval.
    // The backend's close() resolves any in-flight SDK resolver with deny.
    cancelPermissionRequests(
      managed.info.id,
      managed,
      "canceled",
      msg("systemEntries.permissionOutcome.sessionChanged"),
    );
    // Preflight checks so failures surface as readable errors instead of the
    // backend's opaque process-exit messages.
    // An isolated member's folder is not statted here, as the office: the
    // engine starts there as the member, and a turn that fails gets the
    // folder check of member-folder-hint.ts (checkMemberFolder).
    const cwdIssue = memberFolderHost(managed.info.userId)
      ? null
      : cwdProblem(managed.info.cwd);
    if (cwdIssue) throw new LocalizedError(cwdInvalidText(cwdIssue));
    // Compute env once for both the backend-owned resume preflight and the
    // session options.
    const env = buildSessionEnv(managed, resumeSessionId ?? null);
    // The member skill folder for Claude and Codex (OpenCode gets its own
    // through openCodeSkillInput). An agent below standard loads no skills.
    const access = agentAccessOf(managed.info);
    const skillFolder =
      managed.info.agentType === "opencode" || belowStandard(access)
        ? null
        : memberSkillFolderFor(managed.info, env);
    managed.launchedSkillFolder = skillFolder ?? undefined;
    managed.launchedSkillEnv = env;
    managed.launchedTimeZone = env?.TZ || localTimeZone();
    if (resumeSessionId) {
      const resumeError = getBackend(
        managed.info.agentType,
      ).checkSessionResumable(resumeSessionId, {
        cwd: managed.info.cwd,
        env,
        environmentKey: environmentSourceKeyForUserId(managed.info.userId),
      });
      // The problem only: the entry that shows it gives the /resume hint.
      if (resumeError)
        throw typeof resumeError === "string"
          ? new Error(resumeError)
          : new LocalizedError(resumeError);
    }
    // A live agent's roomId always resolves to a real room; liveAgentRoom
    // logs loud and we fail fast (vs silently building a prompt for room 0).
    const room = liveAgentRoom(managed.info)!;
    const manager = managerOf(managed.info);
    // One refs list, two consumers: the rendered layer that goes into the prompt
    // and the per-scope sizing behind the session-start memory notice. They have
    // to agree on which scopes load, so they read the same list.
    const memoryRefs = memoryRefsFor(managed) ?? [];
    armMemoryNotice(managed, memoryRefs);
    // One decision for the spawn and the prompt line (task 8db21c8b).
    const isolation = sessionIsolationForm({
      agentType: managed.info.agentType,
      codexSandbox: managed.info.codexSandbox,
      access,
    });
    const systemPrompt = buildSystemPrompt(
      managed.info.name,
      managed.info.id,
      room.name,
      room.id,
      officeState.office.prompt,
      room.prompt,
      managed.info.customInstructions,
      manager.name,
      manager.record?.memberPrompt ?? null,
      agentAccessOf(managed.info),
      memoryStore.renderForPromptMulti(memoryRefs),
      managed.info.agentType,
      manager.record?.language ?? null,
      agentMakesSchedules(managed.info),
      isolation,
      hasMemberOsUser(managed.info.userId),
      timeZoneForUserId(managed.info.userId),
    );
    // A Claude resume's answer of the cost the CLI restores; set before the
    // backend call, which answers inside it on a local host.
    let onRestoredCost: CreateSessionOptions["onRestoredCost"];
    managed.restoredCostRoll = undefined;
    if (resumeSessionId) {
      // Roll the current-run usage into the prior-runs accumulator. A resumed
      // Claude process reports cost counting on from the session's last
      // cost-state, not from zero. The roll records the last report; the
      // backend reads the cost-state on the agent's host after the resume
      // step, before the CLI starts, and the answer lowers the base to it.
      // A host that cannot read it answers null: the CLI cannot resume from
      // it either.
      const claude = managed.info.agentType === "claude";
      const roll = () =>
        rollSessionUsageOnResume(
          managed.info.id,
          resumeSessionId,
          claude ? "last-reported" : null,
        );
      try {
        roll();
      } catch (err) {
        // A list damaged since the boot, or one the boot could not repair.
        if (!repairSessionListAndSay(managed)) throw err;
        roll();
      }
      if (claude) {
        const run = Symbol(resumeSessionId);
        managed.restoredCostRoll = run;
        const agentId = managed.info.id;
        // A runner answers at each spawn with a resume step; an answer after
        // the run's first report changes nothing (setRestoredResumeCost).
        // A refine that cannot be saved throws and stops the start, as the
        // roll's: out of resumeSession on the office host; on a runner host
        // the runner child is killed and its start fails.
        onRestoredCost = (restoredCostUSD) => {
          if (restoredCostUSD === null || managed.restoredCostRoll !== run)
            return;
          setRestoredResumeCost(agentId, resumeSessionId, restoredCostUSD);
        };
      }
    } else {
      // A damaged list cannot save the folder of the new session, and its
      // next start then looks for a file that the engine may not have yet.
      repairSessionListAndSay(managed);
    }
    const opts: CreateSessionOptions = {
      isolation,
      agentId: managed.info.id,
      cwd: managed.info.cwd,
      systemPrompt,
      modelFamily: managed.info.modelFamily,
      effort: managed.info.effort,
      permissionMode: managed.info.permissionMode,
      interactive: true,
      // Codex-only sandbox; Claude backend ignores. Undefined falls back to
      // CODEX_DEFAULT_SANDBOX.
      sandbox: managed.info.codexSandbox,
      env,
      environmentKey: environmentSourceKeyForUserId(managed.info.userId),
      environmentRevision: sessionEnvironmentRevision(managed),
      mcpServers: belowStandard(access)
        ? [
            ...officeMcpServerFor(managed.info.id, access),
            ...folderFilesServerFor(
              managed.info.id,
              managed.info.agentType,
              access,
            ),
          ]
        : agentMcpServers(managed.info.userId),
      ...(belowStandard(access)
        ? { officeTools: officeToolsFor(managed.info.id, access) }
        : {}),
      ...openCodeSkillInput(managed.info.agentType, managed.info.userId),
      ...(skillFolder ? { skillFolder } : {}),
      ...(access !== "standard" ? { access } : {}),
    };
    opts.officeAuth = officeAuthFor(managed, env);
    if (onRestoredCost) opts.onRestoredCost = onRestoredCost;
    const backend = getBackend(managed.info.agentType);
    // A resume: the backend puts back what the office's store has of the
    // session before the engine starts (server/engine-session-store.ts).
    if (resumeSessionId && backend.sessionFiles)
      opts.engineSessionStore = sessionStoreDir(
        hostForEnv(env).agentRoot(),
        requireSafeId(managed.info.id),
        requireSafeId(resumeSessionId),
      );
    // Plan mode is session state the engine may not keep (a resumed Claude
    // session does not), so every new session is asked to start in it.
    if (backend.planMode) opts.planMode = managed.planMode;
    managed.launchedClaudeConfigDir =
      managed.info.agentType === "claude" ? claudeConfigRoot(env) : undefined;
    managed.launchedClaudeCloud =
      managed.info.agentType === "claude" &&
      isClaudeCloudSelected(env ?? officeAgentHost().baseEnv());
    managed.claudeApiKeySource = undefined;
    managed.billingAccount = billingAccountFor(managed.info.agentType, env);
    managed.launchedOpenCodeKey =
      managed.info.agentType === "opencode" ? env?.OPENCODE_API_KEY : undefined;
    managed.launchedUsageKey = usageAccountKey(
      managed.info.agentType,
      env ?? officeAgentHost().baseEnv(),
    );
    // The idle answers are derived again at release: a launch can record what
    // they depend on (a Claude session's folder) with no change to their stamp.
    forgetIdleAccount(managed);
    syncUsageKey(managed, managed.launchedUsageKey);
    refreshSignIn(managed);
    // The boundary callback is bound to the session it is created with, so a
    // hook still firing in a closed or replaced session cannot claim the queue
    // of the session that replaced it.
    let bound: BackendSession | null = null;
    const agentId = managed.info.id;
    const sessionOpts: CreateSessionOptions = backend.toolBoundaryDelivery
      ? {
          ...opts,
          takeToolBoundaryMessage: () =>
            takeToolBoundaryMessage(agentId, bound),
        }
      : opts;
    bound = resumeSessionId
      ? backend.resumeSession(resumeSessionId, sessionOpts)
      : backend.createSession(sessionOpts);
    sessionTokens.set(bound, getAgentTokenRaw(agentId));
    const session = bound;
    hostWork.track(agentId, {
      what: "the agent's engine",
      done: session.processEnded(),
      end: () => {
        if (managed.sessionManager.session === session) {
          releaseForMove(managed).catch((err: unknown) =>
            console.error(
              `[agent-move] ${agentId}: closing its session:`,
              errMessage(err),
            ),
          );
          return;
        }
        movedAway.add(session);
        session.close();
      },
    });
    return session;
  }

  async function spawn(
    name: string,
    cwd: string,
    permissionMode: AgentInfo["permissionMode"] | undefined,
    // A front desk, null for the back room, or omitted for the first free
    // front desk and then the back room (OfficeState.spawn).
    desk?: number | null,
    customInstructions?: string,
    roomId?: string,
    outfit?: AgentOutfit,
    modelFamily?: string,
    effort?: EffortLevel,
    username?: string,
    agentType: AgentInfo["agentType"] = "claude",
    codexSandbox?: AgentInfo["codexSandbox"],
    // Stable identity reference for the spawning user. Drives buildEnvForUserId
    // at every subsequent createSession/resumeSession. Optional for legacy
    // call sites; resolved from `username` if null and the snapshot still
    // matches a known user.
    userId?: string | null,
    // The spawning agent and the root of its spawn tree, when an agent spawns.
    spawnTree?: { spawnedByAgentId: string; spawnRootAgentId: string },
    // The new agent's stop below standard and its checks. Absent: standard,
    // with no check here.
    access?: SpawnAccess,
  ): Promise<AgentInfo | null> {
    // Spawn is always allowed even if the backend CLI is missing - the failure
    // surfaces as a chat-visible error on first message (codex client's
    // child.on('error') translates ENOENT to an install hint; Claude SDK errors
    // surface analogously). Keeping the policies symmetric across backends means
    // a user can put an agent at a desk before configuring its backend, and the
    // welcome-agent seed gets one Claude and one Codex desk on every fresh install.
    // Server-side validation. Anything outside the backend's allowlist falls
    // back to a safe default; the wire shapes are permissive (union types over
    // all backend modes), so a stale UI or hand-crafted client can't pin us to an
    // invalid mode/model/effort. NOTE: the REST spawn dep (office-agents-routes.ts) rejects a
    // mismatched modelFamily with 422 invalid_model_family BEFORE this runs -
    // the coercion here is a last-resort default for internal callers (welcome
    // seed, tests), not input laundering for the API surface.
    // Prefer the supplied userId. For legacy callers that only pass username,
    // resolve via getUserByName so the spawned agent gets a stable userId even
    // if the caller hasn't been migrated.
    const ownerId =
      userId ?? (username ? (getUserByName(username)?.id ?? null) : null);
    // The new agent's manager's folder (agent-folder.ts): a member's `~` is
    // their home. Throws for such a path of a member whose OS user is not
    // ready. A member's folder is checked through their host here, before
    // the checks and the join below, which have no await between them.
    const resolvedCwd = resolveAgentCwd(cwd, ownerId);
    const memberCwdProblem = memberFolderHost(ownerId)
      ? await agentCwdProblem(resolvedCwd, ownerId)
      : undefined;
    const limited = limitedClaudeFamiliesForUserId(ownerId);
    const {
      permissionMode: validatedPermissionMode,
      modelFamily: validatedModelFamily,
      effort: validatedEffort,
      codexSandbox: validatedCodexSandbox,
    } = resolveAgentEngineSettings(
      agentType,
      { permissionMode, modelFamily, effort, codexSandbox },
      limited,
    );

    // Funnel AgentInfo construction through OfficeState so the literal lives in
    // one place. Suppress persistAll during the inner emitEvents - at that point
    // the ManagedAgent isn't in agent-manager's `agents` map yet, so a save
    // would write a snapshot missing the new agent. We persistAll() manually
    // below once both maps are in sync. try/finally guards against an
    // unexpected throw in officeState.spawn leaving the flag stuck false
    // (which would silently break ALL future persistAll triggers).
    // The checks and the join with no await between, so two spawns started
    // together see each other.
    const refusal = access?.refusal(name.trim(), resolvedCwd);
    if (refusal) throw new SpawnAccessRefusedError(refusal);
    assertMemberOpen(ownerId);
    officeStatePersistenceEnabled = false;
    let spawned;
    try {
      spawned = officeState.spawn({
        name,
        cwd: resolvedCwd,
        permissionMode: validatedPermissionMode,
        desk,
        roomId,
        customInstructions,
        outfit,
        modelFamily: validatedModelFamily,
        effort: validatedEffort,
        agentType,
        codexSandbox: validatedCodexSandbox,
        userId: ownerId,
        manager: username,
        ...spawnTree,
        capabilities: getBackend(agentType).capabilities,
        limitedClaudeFamilies: limited,
        claudeFamilyModels: claudeFamilyModelsForUserId(ownerId),
      });
    } finally {
      officeStatePersistenceEnabled = true;
    }
    if (!spawned) return null;
    const { agent: info, events } = spawned;
    const id = info.id;
    // Before the first token: it carries the stop. Standard keeps the record
    // as it was before the slider.
    if (access && access.grant.access !== "standard")
      info.access = access.grant.access;

    // The lazy spawn's cwd check (below): a good cwd starts the agent
    // released as a blank conversation.
    let cwdError: string | null = null;
    if (memberCwdProblem !== undefined)
      cwdError = memberCwdProblem && cwdProblemSentence(memberCwdProblem);
    else
      try {
        validateCwd(resolvedCwd);
      } catch (err) {
        cwdError = errMessage(err);
      }
    const sessionManager = new SessionManager<ManagedAgent>(
      id,
      sessionManagerDeps,
      null,
      cwdError === null ? "fresh" : null,
    );
    const initialEnv = buildEnvForUserId(info.userId);
    const initialSkillRoots = userSkillRootsForInfo(info, initialEnv);
    const managed: ManagedAgent = {
      info,
      sessionManager,
      slashCommands: autocompleteCommands(info.agentType),
      // An isolated member's agent: the bundled skills until their runner
      // lists the rest (refreshMemberSkills below); the office reads none of
      // their files.
      skills: memberFolderHost(info.userId)
        ? discoverBundledSkills()
        : deduplicateSkills([
            ...discoverUserSkills(initialSkillRoots),
            ...projectSkillsFor(info),
            // Only Claude loads plugin skills.
            ...(info.agentType === "claude"
              ? discoverPluginSkills(
                  claudeConfigDirOf(buildEnvForUserId(info.userId)),
                  resolvedCwd,
                )
              : []),
            ...discoverBundledSkills(),
            // Account-synced skills are Claude's too.
            ...(info.agentType === "claude"
              ? discoverSyncedSkills(
                  claudeConfigDirOf(buildEnvForUserId(info.userId)),
                  null,
                  new Set(),
                )
              : []),
          ]),
      sdkReportedCommands: [],
      reportedPlugins: null,
      reportedSkills: null,
      thinkingStartedAt: 0,
      turnStartedAt: 0,
      lastNormalizedEventAt: 0,
      busyTurnWatchdogObserved: false,
      toolCallTimestamps: new Map(),
      topicGenToken: 0,
      topicBackoff: null,
      summaryPending: null,
      contextUsage: null,
      contextGen: 0,
      contextSampleSeq: 0,
      contextUsageCommittedSeq: 0,
      contextSampleInFlight: null,
      firedAgentThresholds: new Set(),
      firedUiThresholds: new Set(),
      memoryNotice: null,
      memoryNoticeFired: false,
      wakeNotice: null,
      signInNotice: null,
      stopNotice: null,
      settingsNotice: null,
      autoHandoffPhase: null,
      autoHandoffPaused: false,
      autoHandoffFailures: 0,
      autoHandoffWait: 0,
      autoHandoffCapture: null,
      autoHandoffOpened: false,
      autoHandoffNotice: null,
      settingHandoffSource: null,
      lastReplyNotice: null,
      turnFlags: freshTurnFlags(),
      signInNeeded: false,
      limitResumeAt: null,
      officeFallback: false,
      pendingFreshRecoveryNotice: false,
      subscriptionUsage: null,
      subscriptionGen: 0,
      subscriptionSampleSeq: 0,
      subscriptionCommittedSeq: 0,
      pendingResume: false,
      pendingResumeSessions: [],
      pendingModelPick: false,
      pendingEffortPick: false,
      pendingInteraction: null,
      pendingPermission: null,
      queuedPermissions: [],
      ptySidecar: null,
      ptyBuffer: "",
      messageQueue: [],
      untakenSends: new Set(),
      autoResumeInProgress: false,
      failedTurnRecoveryUsed: false,
      flush: newFlushState(),
      freeModelResend: null,
      freeModelRetryTurn: false,
      lastForcedRecoveryAt: 0,
      recentSteers: [],
      queueDedupe: new Map(),
      lastActiveAt: Date.now(),
      engineTurn: null,
      engineTurnAwaitedUntil: 0,
      backgroundEndedInTurn: false,
      releaseCutTool: false,
      releasedBackgroundTasks: null,
      savedBackgroundTasks: null,
      backgroundWakeOwed: false,
      lastTurnStopped: false,
      restartWokenAt: null,
    };
    agents.set(id, managed);
    holdForMemberSwitch(managed);
    refreshMemberSkills(id);
    // Mint the agent's bearer token before the first createSession (deferred to
    // the first message now) reads it via buildSessionEnv. Revoked in kill()
    // when the agent leaves the map.
    mintAgentToken(id, tokenUserIdFor(info), accessGrantOf(info));

    // Lazy spawn: a brand-new agent holds NO subprocess until it's actually used.
    // Instead of eagerly installing a session (~165MB resident for a blank
    // conversation that may never be messaged), set the agent up dormant exactly
    // like boot lazy-restore: on its desk, idle, token minted, slash/skill
    // defaults seeded. The first message wakes it via flushQueue's !session
    // branch (createSession fresh - a new agent has no sessionId to resume),
    // worded silently because there's nothing to announce resuming.
    //
    // createSession's own cwd preflight is deferred to that first wake, so do a
    // cheap validateCwd here to still surface an obviously-bad cwd at spawn time.
    // On failure the agent lands in error state (not dormant - an errored agent
    // isn't a releasable blank), matching today's bad-cwd-at-spawn UX. The
    // dormant flag is set BEFORE the events emit below so the agent_added
    // broadcast already carries it (no transient not-dormant flicker); the same
    // `info` ref backs officeState's copy and the event, so they stay in sync.
    if (cwdError === null) info.dormant = true;

    for (const event of events) emit(event);
    // A new agent shows the latest reading of its account, and its sign-in,
    // at once.
    syncUsageKey(managed);
    refreshSignIn(managed);
    // Send commands immediately so autocomplete works before SDK init
    emit({
      type: "slash_commands",
      agentId: id,
      commands: managed.slashCommands,
      skills: managed.skills,
    });
    persistAll();

    if (cwdError) {
      console.error(`Failed to validate cwd for ${name}:`, cwdError);
      addLogEntry(
        id,
        "error",
        msg("systemEntries.startFailed", {
          error: cwdError,
        }),
      );
      updateState(id, "error");
    } else {
      addLogEntry(
        id,
        "system",
        msg("systemEntries.agentReady", {
          name,
          cwd: resolvedCwd,
          mode: info.permissionMode,
        }),
      );
    }

    return info;
  }

  // Wire up command handling - handlers depend on agent-manager's local helpers
  // (emit, addLogEntry, replaceSession, …), so we instantiate via a deps object.
  // The factory call also runs a startup assertion that every supported command
  // in commands.ts has a matching handler.
  const { handleSlashCommand, runCommand: runCommandOn } =
    createCommandHandling({
      agents,
      hostWork,
      getRooms: () => officeState.rooms,
      roomById,
      canAccessRoom: deps.canAccess ?? (() => false),
      isLobbyRoom: deps.isLobbyRoom ?? (() => false),
      getOfficeConfig: () => officeState.office,
      logCache,
      emit,
      addLogEntry,
      emitEphemeralLog,
      updateState,
      commandAnswered: (agentId) => {
        const managed = agents.get(agentId);
        if (
          managed &&
          managed.info.state !== "thinking" &&
          managed.info.state !== "tool_executing" &&
          managed.sessionManager.pendingTurn === null
        )
          updateState(agentId, "waiting_for_response");
      },
      updateAgent: (agentId, changes) =>
        officeState.updateAgent(agentId, changes),
      beginTurn,
      openChoiceInteraction,
      emitLoginInstructionsFor: (agentId, managed, username) => {
        void agentLoginInstructions(managed).then((instructions) => {
          if (managed && agents.get(agentId) !== managed) return;
          if (instructions.kind === "already_authed") {
            void emitAlreadySignedInAffordance(
              agentId,
              managed,
              instructions,
              username,
            );
            return;
          }
          void emitLoginInstructions(
            agentId,
            instructions,
            username,
            "login_command",
          );
        });
      },
      emitLogoutAffordanceFor: emitLogoutAffordance,
      newConversation: (agentId) => newConversation(agentId),
      requestHandoff,
      persistAll,
      requeueSwappedSend,
      requeueDirectSend,
      closeSend,
      alignAccount,
      mcpWaitOf,
      modelUnset,
      fillUnsetModel,
      senderMeta,
      commandItemText: (agentId, sender, rawText, sdkText) =>
        queuedItemText(
          { id: "", sender, text: rawText, sdkText, queuedAt: 0 },
          agentId,
        ),
      wakeDormantSession: (agentId, managed, rawText, username, device, meta) =>
        wakeSessionForSend(agentId, managed, {
          ...(meta ? { meta } : {}),
          // echoEarly:false - executeSkill echoes the user's command AFTER the
          // wake, so the helper must not echo on success (it only re-adds in the
          // rare clearedStale path, and echoes once on the error path before
          // executeSkill bails).
          echoEarly: false,
          text: rawText,
          username,
          device,
        }),
      turnFailure: ownedTurnFailure,
      dropQueuedContinues,
      enqueueMessage,
      // Same measurement, same roots, same 30s memo as GET /api/storage/usage:
      // isomux-office passes the route's storage roots here.
      getStorageUsage: () =>
        measureStorageCached(
          deps.storageRoots?.() ?? {
            stateRoot: STATE_ROOT,
            backupDir: null,
            snapshotDir: null,
          },
        ),
      userSkillRootsFor,
      claudeConfigDirFor,
      limitedClaudeFamiliesFor: (managed) =>
        limitedClaudeFamiliesForUserId(managed.info.userId),
      planModeAvailable: (managed) =>
        getBackend(managed.info.agentType).planMode === true,
      setPlanMode,
      setTopic,
      regenerateTopic: resetTopic,
      refreshSkillMenu,
      memberUserSkillInput,
      reloadEnginePlugins: async (managed) => {
        const backend = getBackend(managed.info.agentType);
        const reload = backend.reloadPlugins?.bind(backend);
        if (!reload) throw new Error("This engine has no plugin reload.");
        return hostWork.run(managed.info.id, "a plugin reload", () =>
          reload({
            environmentKey: environmentSourceKeyForUserId(managed.info.userId),
          }),
        );
      },
    });

  // === Message queue ===
  //
  // Messages addressed to an agent that's currently busy (thinking / tool_executing)
  // land here instead of superseding the in-flight turn. On the next idle
  // transition they flush together as one coalesced SDK prompt, with each
  // message labelled by sender. Both human senders (via sendMessage) and agent
  // senders (via the unified /api/agents/:id/messages route) go through the same queue.
  //
  // Persistence: durable across restarts; see the persistence comment in
  // server/message-queue.ts.

  // Whether the queue still wants a flush: the agent is there, something
  // waits, no hold is on, and the agent is idle with no multi-step flow. A
  // hold's release, a turn's end and the end of a flow each request a flush,
  // so a flush that stops here is started again by what it waited for.
  function flushStillWanted(agentId: string, managed: ManagedAgent): boolean {
    return (
      agents.get(agentId) === managed &&
      (managed.messageQueue.length > 0 ||
        handoffWaiting(managed) ||
        unsettledUnsaved(managed)) &&
      !queueHeld(managed) &&
      isQueueIdleState(managed.info.state) &&
      !inMultiStepFlow(managed) &&
      // The engine is about to start a turn of its own (awaitEngineTurn).
      !engineTurnAwaited(managed, Date.now())
    );
  }

  // The one way to start a flush: every trigger calls it. A request while a
  // flush runs is not lost: that flush's finally requests again.
  function requestFlush(agentId: string, label: string): void {
    const managed = agents.get(agentId);
    if (!managed) return;
    if (managed.flush.running) {
      managed.flush.running.rerun = true;
      return;
    }
    if (!flushStillWanted(agentId, managed)) return;
    const run: FlushRun = {
      startedAt: Date.now(),
      rerun: false,
      restartWake: false,
    };
    managed.flush.running = run;
    flushRuns.set(agentId, (flushRuns.get(agentId) ?? 0) + 1);
    flushQueue(agentId, managed, run).catch((err: unknown) => {
      console.error(
        `flushQueue (${label}) failed for ${agentId}:`,
        errMessage(err),
      );
    });
  }

  // One flush, started by requestFlush with `run` as managed.flush.running.
  async function flushQueue(
    agentId: string,
    managed: ManagedAgent,
    run: FlushRun,
  ): Promise<void> {
    try {
      // Wait for any in-flight turn to truly end before starting a new one. The
      // trigger from updateState fires synchronously inside processMessage,
      // before the consumer's post-loop code can clear the about-to-resolve
      // pendingTurn - without this wait, createTurnDeferred below would reject
      // that turn and surface a bogus "Superseded" error to the original caller.
      // ATTACH to the deferred's promise (snapshot once - the slot may be
      // nulled by the settle path while we're parked); never replace the
      // record with a wrapper. A wrapper could be orphaned by any settle that
      // bypasses managed.sessionManager.pendingTurn (e.g. runAgentTurn's send-throw cleanup,
      // which rejects only the record it installed), permanently stranding
      // the flush's run - the lost-wakeup bug.
      {
        const pending = managed.sessionManager.pendingTurn;
        if (pending) await pending.promise.catch(() => {});
      }
      // The sample of the turn that just ended may arm the automatic handoff.
      // Give it the same bounded wait the context notice gets, so a batch that
      // should go to the fresh session does not go to the old one.
      {
        const inFlight = managed.contextSampleInFlight;
        if (inFlight && autoHandoffCanArm(managed) && !managed.autoHandoffPhase)
          await Promise.race([
            inFlight,
            new Promise<void>((res) => setTimeout(res, sampleWaitMs)),
          ]);
      }
      // Re-check post-wait - state, queue and holds can change while we
      // waited. The agent check catches a kill() during the wait: kill settles
      // the pendingTurn deferred (waking us) and removes the agent from the map
      // but doesn't update state, so without it the session-recovery branch
      // below would spawn an SDK subprocess for a deleted agent.
      if (!flushStillWanted(agentId, managed)) return;

      if (managed.sessionManager.abortPromise) {
        try {
          await managed.sessionManager.abortPromise;
        } catch {}
        // Re-check again after the abort handoff.
        if (!flushStillWanted(agentId, managed)) return;
      }
      // A cut send that has not ended yet puts its message back first.
      if (managed.untakenSends.size > 0) {
        await untakenSendsSettled(managed, consumerDrainTimeoutMs);
        if (!flushStillWanted(agentId, managed)) return;
      }
      // The account check (server/provider-fallback.ts), before the batch
      // takes the session. A failed move keeps the conversation on the
      // member's own sign-in: the continue meant for the office sign-in is
      // dropped, and the agent waits for the member's reset instead.
      // An OpenCode agent with no model gets the default before the wake.
      if (!managed.sessionManager.session && modelUnset(managed)) {
        if (!(await fillUnsetModel(agentId, managed))) return;
        if (!flushStillWanted(agentId, managed)) return;
      }
      const mcpWait = mcpWaitOf(managed);
      if (mcpWait) {
        await mcpWait;
        if (!flushStillWanted(agentId, managed)) return;
      }
      const accountCheck = alignAccount(agentId, managed);
      if (accountCheck && (await accountCheck) === "failed") {
        const continues = new Set(
          managed.messageQueue.filter((m) => m.fallbackContinue),
        );
        if (continues.size > 0) {
          drainQueueItems(agentId, managed, continues, "dropped");
          const entry = managed.info.userId
            ? fallbackState().entry(
                managed.info.userId,
                managed.info.agentType,
                managed.info.modelFamily,
              )
            : null;
          if (entry) armLimitResume(agentId, managed, entry.until);
        }
      }
      if (accountCheck && !flushStillWanted(agentId, managed)) return;
      // A process marked by an environment change is released here, so the
      // branch below wakes a new one.
      releaseForEnvNow(agentId, managed, { force: true });
      if (!managed.sessionManager.session && !signedOutProvider(managed)) {
        // A session swap is mid-drain (replaceSession's closeAndDrainSession
        // nulls the session before awaiting the old consumer). Don't race it
        // by installing a wake session the swap would then have to yield to -
        // bail and let replaceSession's post-swap flush kick re-fire us
        // against the properly installed session.
        if (managed.sessionManager.swapping) return;
        try {
          // A blank conversation (lazy spawn / released by /clear) starts in
          // SILENCE: there is no prior thread to announce, and under the old
          // eager paths the first message logged nothing.
          const blank =
            (managed.info.dormant ?? false) &&
            managed.sessionManager.releasedReason === "fresh";
          // A dropped session gets its own note (dropUnresumableSession).
          const hadSession = managed.sessionManager.sessionId !== null;
          const sessionId = resumeIdOrDrop(agentId, managed);
          if (sessionId) {
            sessionWake.resumeStored(agentId, managed, sessionId);
          } else {
            managed.sessionManager.installSession(
              managed,
              createSession(managed),
            );
            if (!blank && !hadSession)
              addLogEntry(
                agentId,
                "system",
                msg("systemEntries.freshSessionBeforeFlush"),
              );
          }
        } catch (err) {
          addLogEntry(
            agentId,
            "error",
            msg("systemEntries.flushStartFailed", {
              error: errorText(err),
            }),
          );
          sessionStartFailed(agentId, err);
          return;
        }
      }

      // A record a turn left without turn_completed: the engine is asked
      // which of it the conversation holds, and the rest goes first in this
      // batch. The process that took it is gone or its turn is over: a flush
      // runs with no owned turn, and a swap closed the old process.
      if (unsettledUnsaved(managed)) {
        const sessionAtAsk = managed.sessionManager.session;
        await reconcileUnsavedDelivery(agentId, managed);
        if (!flushStillWanted(agentId, managed)) return;
        // A swap during the question: the flush goes again on the session
        // it installs.
        if (
          managed.sessionManager.session !== sessionAtAsk ||
          managed.sessionManager.swapping
        ) {
          run.rerun = true;
          return;
        }
      }

      // A handoff armed (automatic or /handoff): the queue waits for the
      // fresh session. The brief turn starts here unless it already runs.
      if (managed.autoHandoffPhase) {
        autoHandoffGateHits.set(
          agentId,
          (autoHandoffGateHits.get(agentId) ?? 0) + 1,
        );
        // A wake that waits behind the brief turn started it: that turn's
        // record says so too, so a brief turn that crashes the server is not
        // woken at each boot.
        run.restartWake = managed.messageQueue.some((m) => m.restartWake);
        startAutoHandoffBrief(agentId, managed);
        return;
      }

      // Snapshot the items to send. We DON'T drain yet: a session swap during
      // the await below (e.g. a concurrent /model change) would reject the turn
      // with SessionSwappedError, and silent splice-then-fail would leave the
      // user with chip-less log entries for messages the agent never received.
      // Instead, we send first and then drain + log only on success; on a swap
      // the items remain in the queue and the post-swap idle trigger re-flushes.
      // Items a live boundary claim already delivered are excluded; a stale
      // claim's items are included again (at-least-once).
      let items = unclaimedQueue(managed);
      if (items.length === 0) return;
      // A native command goes alone and as typed (QueuedMessage.native): a
      // batch ends before one, and one at the head is the whole batch. The
      // turn's end flushes the rest.
      const firstNative = items.findIndex((m) => m.native);
      if (firstNative === 0) items = [items[0]];
      else if (firstNative > 0) items = items.slice(0, firstNative);
      // The batch sent again on a new free model goes as a turn of its own:
      // a message that came later does not join it.
      const retryEnd = items.findIndex((m) => !m.modelRetry);
      if (items[0].modelRetry) {
        if (retryEnd > 0) items = items.slice(0, retryEnd);
      } else {
        const firstRetry = items.findIndex((m) => m.modelRetry);
        if (firstRetry > 0) items = items.slice(0, firstRetry);
      }
      // From here on, a cancel of these items is refused (cancelQueued).
      run.batch = new Set(items);

      // Member usage cap, decided per item. The claim is the flush's run; the
      // token and session are captured before the provider read and checked
      // again after it, so a Stop or swap during the read abandons this flush
      // with the items still queued, for the next flush. Refused items are
      // drained, not kept: a kept item would be refused at every flush.
      const capped = memberUsageCap().isEnabled()
        ? items.filter((m) => queuedItemCapped(managed, m))
        : [];
      let usageHeadsUp: { dayStartMs: number } | undefined;
      // Taken before the admission, so the turn's wait for an in-flight
      // context sample runs during it (RunAgentTurnOpts.contextSampleDeadline).
      const contextSampleDeadline = Date.now() + sampleWaitMs;
      if (capped.length > 0) {
        const tokenAtGate = managed.sessionManager.turnCancelToken;
        const sessionAtGate = managed.sessionManager.session;
        const queuedAtGate = new Set(managed.messageQueue);
        const admission = await memberUsageCap().admit(
          managed.billingAccount ?? null,
        );
        // A Stop or a swap during the read: the flush goes again once this
        // one ends, as after a cancelled send below. So it does when more
        // words of a call came: one turn takes all of them.
        if (
          managed.sessionManager.turnCancelToken !== tokenAtGate ||
          managed.sessionManager.session !== sessionAtGate ||
          managed.messageQueue.some(
            (m) =>
              m.sender.kind === "user" && m.sender.call && !queuedAtGate.has(m),
          )
        ) {
          run.rerun = true;
          return;
        }
        if (!flushStillWanted(agentId, managed)) return;
        const refused = new Set<QueuedMessage>(
          admission.kind === "refused" ? capped : [],
        );
        if (admission.kind === "admitted") usageHeadsUp = admission.headsUp;
        if (admission.kind === "refused") {
          drainQueueItems(agentId, managed, refused, "usage_cap");
          addLogEntry(agentId, "error", usageCapText(admission));
        }
        // Items another path took out of the queue during the read are not
        // sent. A cancel cannot take them: they are in run.batch.
        items = items.filter(
          (m) => !refused.has(m) && managed.messageQueue.includes(m),
        );
        if (items.length === 0) return;
      }

      const native = items.length === 1 && items[0].native === true;
      const promptParts: string[] = [];
      const allAttachments: Attachment[] = [];
      // If any items were queued while the agent was busy, prepend a single
      // coalesced note so the agent doesn't read them as reactions to its most
      // recent reply (the sender hadn't seen that reply when sending them).
      // When a send-now cut the turn to deliver them, the note names that
      // cause instead: the backend reports the cut tool call as rejected by
      // the user, and the receiver must not read it as a human decision.
      // Items a conversation change carried get their own note first. A batch
      // with a handoff brief gets none of these notes: the brief explains the
      // change, and the fresh session has no previous turn to refer to.
      const noteItems = items.some((m) => m.handoff) || native ? [] : items;
      const busyCount = noteItems.reduce(
        (n, m) => (m.queuedDuringBusyTurn ? n + 1 : n),
        0,
      );
      const carriedCount = noteItems.reduce(
        (n, m) => (m.carried ? n + 1 : n),
        0,
      );
      if (carriedCount > 0)
        promptParts.push(
          carriedCount === 1 ? CARRIED_NOTE_ONE : CARRIED_NOTE_OTHER,
        );
      const causes = new Set(noteItems.map((m) => m.interruptCause));
      let lastAnswerUnread = false;
      if (causes.has("member_send_now")) {
        promptParts.push(MEMBER_INTERRUPT_NOTE);
      } else if (causes.has("agent_steer")) {
        promptParts.push(AGENT_INTERRUPT_NOTE);
      } else if (causes.has("call_words")) {
        promptParts.push(CALL_WORDS_NOTE);
      } else if (busyCount > 0) {
        // A call reads the answer of any other turn to the member (CALL_NOTE).
        if (
          !noteItems.every((m) => m.sender.kind === "user" && m.sender.call)
        ) {
          const note =
            busyCount === 1
              ? `[Note: this message was queued while you were processing your previous turn - the sender had not seen your most recent reply when they sent it.]`
              : `[Note: these messages were queued while you were processing your previous turn - the sender had not seen your most recent reply when they sent them.]`;
          promptParts.push(note);
        }
        lastAnswerUnread = noteItems.some(
          (m) => m.queuedDuringBusyTurn === "own_call",
        );
        if (lastAnswerUnread) promptParts.push(CALL_UNREAD_NOTE);
      }
      for (const m of items) {
        promptParts.push(native ? m.text : queuedItemText(m, agentId));
        if (m.attachments) allAttachments.push(...m.attachments);
      }
      const prompt = promptParts.join("\n\n");

      // The turn this batch starts carries a wake after a server restart: its
      // record says so (recordTurnStart), and the next boot does not wake it
      // again. It goes with the run.
      run.restartWake = items.some((m) => m.restartWake);
      const send = openSend(managed);
      try {
        await runAgentTurn({
          managed,
          send,
          contextSampleDeadline,
          sdkText: prompt,
          attachments: allAttachments.length > 0 ? allAttachments : undefined,
          // The batch belongs to every member in it. Agents, apps, cron jobs
          // and webhooks are machine traffic and add nobody.
          memberIds: queueMemberIds(items),
          starter: starterOfItems(items),
          nativeCommand: native,
          resend: items.map((m) => ({ ...m })),
          modelRetry: items.some((m) => m.modelRetry),
          onSendAccepted: () => {
            // Send accepted by the backend. Finalize: write per-message log
            // entries (provenance) and remove the items from the live queue.
            // A cancel cannot take them out meanwhile (run.batch), so every
            // item logged here reached the SDK. Runs synchronously inside
            // runAgentTurn after session.send resolves.
            logDeliveredItems(
              agentId,
              managed,
              items,
              lastAnswerUnread ? { lastAnswerUnread } : undefined,
            );
            drainQueueItems(agentId, managed, new Set(items), "accepted");
            if (usageHeadsUp) logUsageHeadsUp(managed, usageHeadsUp);
          },
        });
      } catch (err) {
        // runAgentTurn re-throws whatever the underlying turn threw and has
        // already cleaned up the pendingTurn deferred if session.send fell
        // before await turn. Per-site error semantics remain here.
        //
        // Agent killed mid-flush: nothing to log on a deleted agent, and any
        // log entry would leak into logCache for an id that no longer exists.
        if (!agents.has(agentId)) return;
        if (err instanceof SessionSwappedError) {
          // Items still in queue (we didn't drain on the failed attempt), so
          // the flush goes again once this one ends: a Stop before the send
          // changes no state, so no transition would request it. requestFlush
          // keeps it from a held queue or a busy agent.
          run.rerun = true;
          // Surface a system message only if the queue still has items -
          // when the swap path explicitly cleared the queue
          // (newConversation/resume/editMessage) there's nothing to retry
          // and the message would be misleading noise. A handoff's reset
          // keeps the queue for the fresh session: nothing to report either.
          //
          // Also stay quiet when the cancellation came from abort() (Stop,
          // Send-now, a move): it already logged "Agent interrupted." and the
          // retry is automatic, so "will retry" is redundant noise there.
          // Two signals, covering the two windows a flush turn can be
          // cancelled in:
          //   - pre-send (parked in notice assembly, pendingTurn not yet
          //     installed): abort() early-returns without setting `aborting`,
          //     but its token stamp makes abortCancelToken === turnCancelToken.
          //   - post-send (abort's slow path replaces the session):
          //     closeAndDrainSession bumps the token PAST the stamp, but the
          //     rejection lands while `aborting` is still true.
          // Unexpected swaps (idle demotion, out-of-band replaceSession)
          // match neither and still surface the message.
          //
          // Settings-driven swaps (model/effort/permission/sandbox/cwd edits)
          // stamp reason: "settings" on the rejection; they aren't a stall, so
          // word them as the expected behavior they are instead of the generic
          // interrupted-will-retry line.
          const userInitiated =
            managed.sessionManager.aborting ||
            managed.sessionManager.turnCancelToken ===
              managed.sessionManager.abortCancelToken;
          if (
            managed.messageQueue.length > 0 &&
            !userInitiated &&
            err.reason !== "carry"
          ) {
            addLogEntry(
              agentId,
              "system",
              err.reason === "settings"
                ? msg("systemEntries.restartingForSettings")
                : msg("systemEntries.flushInterrupted"),
            );
          }
          return;
        }
        if (err instanceof TurnSupersededError) {
          // The old send was accepted before runAgentTurn awaited this
          // deferred, so its queued snapshot already reached the backend.
          // Keep a server-side trace of the ownership mismatch without
          // presenting it as a failed delivery or putting the agent in error.
          console.error(
            `Agent ${agentId} flush turn was superseded after send acceptance:`,
            errMessage(err),
          );
          return;
        }
        ownedTurnFailure(agentId, managed, err, {
          label: "flush",
          frame: (raw) => msg("systemEntries.flushError", { error: raw }),
        });
      } finally {
        closeSend(agentId, managed, send);
      }
    } finally {
      // A request while this flush ran, or a cancel of its send, starts the
      // next one. Nothing else does: a flush that stopped for a swap, a hold
      // or a handoff is requested again when that ends, so it does not spin
      // meanwhile.
      if (managed.flush.running === run) managed.flush.running = null;
      if (run.rerun) requestFlush(agentId, "rerun");
    }
  }

  // The waiting items as an agent reads them (agents.readQueue): what the chip
  // row shows, minus the skill body and the internal flags. null = no agent.
  function readQueue(agentId: string): QueuedMessageView[] | null {
    const managed = agents.get(agentId);
    if (!managed) return null;
    return unclaimedQueue(managed).map((m) => ({
      id: m.id,
      sender: m.sender,
      text: m.text,
      queuedAt: m.queuedAt,
      ...(m.steer ? { steer: true } : {}),
      ...(m.scheduledFor !== undefined ? { scheduledFor: m.scheduledFor } : {}),
      ...(m.handoff ? { handoff: true } : {}),
      ...(m.carried ? { carried: true } : {}),
      ...(m.notice ? { notice: true } : {}),
      ...(m.attachments?.length
        ? { attachments: m.attachments.map((a) => a.originalName) }
        : {}),
    }));
  }

  // `not_queued`: no such item, already delivered, or in the batch the running
  // flush sends, or (with senderAgentId) an item that agent did not send.
  // `persist_failed`: a restart would deliver the item, so it stays queued.
  // Ids are unique only within the live queue, so the sender match is what
  // keeps a reused id safe.
  function cancelQueued(
    agentId: string,
    messageId: string,
    senderAgentId?: string,
  ): CancelQueuedResult {
    const notQueued: CancelQueuedResult = { ok: false, reason: "not_queued" };
    const managed = agents.get(agentId);
    if (!managed) return notQueued;
    const idx = managed.messageQueue.findIndex((m) => m.id === messageId);
    if (idx < 0) return notQueued;
    const item = managed.messageQueue[idx];
    if (senderAgentId !== undefined) {
      const sender = item.sender;
      if (sender.kind !== "agent" || sender.agentId !== senderAgentId)
        return notQueued;
    }
    // Already delivered inside the running turn; only the drain is pending.
    if (liveClaimed(managed).has(item)) return notQueued;
    // The running flush took it to send; the prompt already holds it.
    if (managed.flush.running?.batch?.has(item)) return notQueued;
    managed.messageQueue.splice(idx, 1);
    try {
      persistQueueStateThrow(agentId, managed);
    } catch (err) {
      managed.messageQueue.splice(idx, 0, item);
      console.error(
        `Failed to persist the cancel of a queued message for ${agentId}; it stays queued:`,
        errMessage(err),
      );
      return { ok: false, reason: "persist_failed" };
    }
    emitQueueUpdate(agentId, managed);
    deliveries.removed(agentId, logRefsOf([item]), "removed");
    deliveries.check(agentId);
    return { ok: true, item };
  }

  // Steering action: stop whatever the agent is doing and flush the queue.
  // Mapped to the UI "Send now" button. No-op when the queue is empty so members
  // who hit it accidentally don't kill an in-flight turn for no reason.
  //
  // REPORTS WHAT IT DID. The old signature was `Promise<void>`
  // and the route answered 204 unconditionally, so the single case that matters
  // most - an agent in `error` after its backend died, where every flush
  // trigger is gated on an idle state and flushQueue returns immediately -
  // looked exactly like a successful delivery. An operator watching a queue
  // that never moves had no way to tell the difference.
  // SYNCHRONOUS: it decides whether it can flush and says so; the delivery
  // itself is kicked off fire-and-forget below. Awaiting the abort would make
  // the route hold the request open for the ~1-2s of a session replacement,
  // and no caller ever used the resolution (both call sites voided it).
  function sendNow(
    agentId: string,
    // Who asked, for the note the flush puts before the delivered messages.
    cause: NonNullable<QueuedMessage["interruptCause"]>,
  ): SendNowResult {
    const managed = agents.get(agentId);
    if (!managed)
      return {
        ok: false,
        status: 404,
        code: "agent_not_found",
        message: "No such agent.",
      };
    if (managed.messageQueue.length === 0)
      return {
        ok: false,
        status: 409,
        code: "queue_empty",
        message: "There are no queued messages to send.",
      };
    const state = managed.info.state;
    // States flushQueue refuses to run in. Reported rather than absorbed; the
    // remedy differs per case and only the caller can pick it. Incoming
    // messages auto-resume an errored agent, but send-now only operates on an
    // existing queue and remains a manual flush rather than a recovery event.
    if (state === "error" || state === "stopped") {
      return {
        ok: false,
        status: 409,
        code: `agent_${state}`,
        message:
          state === "error"
            ? "The agent's backend is not running, so queued messages cannot be delivered. Resume the agent's current session first; the queue is kept and delivers on resume."
            : "The agent is stopped, so queued messages cannot be delivered.",
      };
    }
    // Send-now is the member's retry of a queue kept after a backend failure.
    releaseBackendHold(agentId, managed);
    // A conversation change holds the queue and ends the running turn itself;
    // its release delivers the queue to the next session.
    if (queueHeld(managed)) return { ok: true };
    // A handoff's brief turn (or its reset) runs: the queue goes to the fresh
    // session after the brief, and an abort would only cancel the handoff. No
    // interrupt cause is stamped: nothing is interrupted.
    if (managed.autoHandoffPhase?.briefStarted) return { ok: true };
    if (inMultiStepFlow(managed)) {
      return {
        ok: false,
        status: 409,
        code: "awaiting_prompt",
        message:
          "The agent is waiting for an answer to a prompt. Answer it first; queued messages deliver afterwards.",
      };
    }
    if (state === "thinking" || state === "tool_executing") {
      // abort transitions to waiting_for_response (synchronously) and fires the
      // queue-flush trigger in updateState, but that flush awaits abortPromise
      // - so the actual flush happens AFTER abort settles pendingTurn. Net
      // effect: queued items land in the same session (hot-abort) or in the
      // freshly-installed replacement (slow path / Codex fallback), never in a
      // half-closed one.
      //
      // Stamp the cause on the items this abort delivers, so the flush can say
      // why the turn was cut.
      const undo = stampInterrupt(managed, unclaimedQueue(managed), cause);
      persistQueueState(agentId, managed);
      void abort(agentId, { stop: false })
        .then((r) => {
          if (r.ok) return;
          undo();
          if (agents.get(agentId) === managed)
            persistQueueState(agentId, managed);
        })
        .catch(() => {});
    } else {
      requestFlush(agentId, "send now");
    }
    return { ok: true };
  }

  // Wake a session-less agent so a pending send has somewhere to go. Shared by
  // two call sites in sendMessage: the normal-message path (any session-less
  // agent) and the skill path (dormant agents only - see the call sites for why
  // the gating differs). Returns true if the caller may go on to runAgentTurn;
  // false if starting a session failed (an error was already logged and state
  // set to "error"), in which case the caller must return.
  function wakeSessionForSend(
    agentId: string,
    managed: ManagedAgent,
    opts: {
      echoEarly: boolean;
      text: string;
      username?: string;
      device?: string;
      attachments?: Attachment[];
      // The user_message metadata, when the caller adds to the member's.
      meta?: Record<string, unknown>;
    },
  ): boolean {
    const { echoEarly, text, username, device, attachments } = opts;
    const userMeta = opts.meta ?? buildUserMeta(username, device);
    if (signedOutProvider(managed)) return true;
    // Try to create a fresh session so the user's next message doesn't silently
    // vanish. pickAutoResumeSessionId returns managed.sessionManager.sessionId when it's safely
    // resumable - the previous session is genuinely dead, but the on-disk
    // transcript is intact and worth restoring. For non-durable Codex threads,
    // it returns null so we fresh-start cleanly instead of crashing on
    // thread/resume.
    try {
      const hadSession = managed.sessionManager.sessionId !== null;
      const sessionId = resumeIdOrDrop(agentId, managed);
      const clearedStale = hadSession && !sessionId;
      // If we wiped logCache while echoEarly already added the user's
      // message to it, the message is now gone from UI/cache. Re-add it
      // here - the bottom of sendMessage won't re-add (echoEarly is still
      // true) and the send below would otherwise vanish from the log.
      if (clearedStale && echoEarly) {
        addLogEntry(agentId, "user_message", text, userMeta, attachments);
      }
      // Capture before installSession clears them: a clean wake (idle eviction
      // or restart) gets an accurate calm message; only a genuine unexpected
      // death gets the alarming one.
      const wasDormant = managed.info.dormant ?? false;
      const dormantReason = managed.sessionManager.releasedReason;
      managed.sessionManager.installSession(
        managed,
        sessionId ? createSession(managed, sessionId) : createSession(managed),
      );
      // A blank-conversation wake (lazy spawn / released by /clear) is SILENT
      // - nothing to announce, and the old eager paths logged nothing on the
      // first message to a fresh agent. Every other recovery keeps its
      // existing wording (the "ended unexpectedly" alarm only for a genuine
      // unexpected death of a non-dormant session).
      //
      // Cosmetic edge: pickAutoResumeSessionId gates on durability, but a Codex
      // rollout lost in the TOCTOU window between that check and createSession
      // here would fresh-start while we still logged the calm "resumed" wording
      // - wrong message, right outcome. The canDemote durability gate makes this
      // window vanishingly rare, so we accept the cosmetic mismatch rather than
      // re-probe durability under the wake.
      if (sessionId) {
        let wakeText: LogText = msg(
          "systemEntries.wake.resumedAfterUnexpectedEnd",
        );
        if (wasDormant) {
          // Arms managed.wakeNotice as a side effect: our caller sends the
          // message this wake serves, and runAgentTurn carries the note with it.
          const wake = dormantWakeMessage(managed, dormantReason, sessionId);
          managed.wakeNotice = joinWakeNotes(managed.wakeNotice, wake.note);
          wakeText = wake.log;
        }
        addLogEntry(agentId, "system", wakeText);
      } else if (!(wasDormant && dormantReason === "fresh") && !clearedStale) {
        // A dropped session got its own note (dropUnresumableSession).
        managed.pendingFreshRecoveryNotice = true;
      }
      // State contract (review-pinned): a busy state here belongs to the
      // CALLER - sendMessage's early-echo beginTurn claims "thinking" for the
      // very message this wake serves, before any await. Flipping it to
      // waiting_for_response would (a) flicker the UI and (b) - now that
      // queues are durable - synchronously fire the queue-flush trigger and
      // race a flush into the caller's pre-send window, superseding the
      // caller's own deferred (observed as a bogus "Superseded by a new
      // turn." flush error during error-state recovery with a surviving
      // queue). Preserve the claimed state; the caller's turn completion
      // produces the idle transition that flushes any queued items. Non-busy
      // states still normalize so the agent leaves "error"/dormant idle
      // before the send - that covers the executeSkill wakeDormantSession
      // caller too, which is never busy here (it enqueues instead of waking
      // when busy, and canDemote guarantees a demoted agent's queue was
      // empty).
      if (
        managed.info.state !== "thinking" &&
        managed.info.state !== "tool_executing"
      ) {
        updateState(agentId, "waiting_for_response");
      }
      return true;
    } catch (err) {
      if (!echoEarly) addUnstartedEntry(agentId, text, userMeta, attachments);
      addLogEntry(
        agentId,
        "error",
        msg("systemEntries.sessionStartFailed", {
          error: errorText(err),
        }),
      );
      sessionStartFailed(agentId, err);
      return false;
    }
  }

  // A member's message that no turn answers, because none could start and
  // beginTurn did not run. A page must not wait for that turn.
  function addUnstartedEntry(
    agentId: string,
    text: string,
    meta: Record<string, unknown> | undefined,
    attachments?: Attachment[],
  ): void {
    addLogEntry(
      agentId,
      "user_message",
      text,
      { ...meta, starts: "nothing" },
      attachments,
    );
  }

  // onAccepted reports the moment the server takes durable responsibility for
  // a member message, or the refusal (task 51de8814). Per path:
  //   - normal message: echoed to the log (the session's JSONL, or the log
  //     cache that is written out when a fresh session reports its id);
  //   - busy path: in the persisted queue;
  //   - slash command: dispatched to run;
  //   - choice or permission reply: applied to its pending prompt.
  // A path that returns without either is a defect; the wrapper then reports
  // acceptance_missing so the caller never waits forever.
  async function sendMessage(
    agentId: string,
    text: string,
    username?: string,
    device?: string,
    attachments?: Attachment[],
    opts?: {
      sendNow?: boolean;
      onAccepted?: (result: UserSendAcceptance) => void;
      claimedChoice?: ClaimedChoiceInteraction;
      clientMessageId?: string;
      // A reply to, or dismissal of, one of the agent's asks
      // (server/asks.ts). Never read as a slash command or as the
      // answer to a pending prompt.
      ask?: AskRef;
      // Refuse (409 awaits_member_answer) instead of reading the text as the
      // answer to a pending prompt or choice card. Set for /mcp sends.
      refusePromptAnswer?: boolean;
      // The sender's limits (a member pack or a limited API token; undefined
      // = full access). A command, or a picker answer, needs the areas of its
      // HTTP twin (server/command-areas.ts).
      limits?: ApiTokenLimits;
      // The sending device's zone (task 2f7ee072): named in the member label
      // when it differs from the zone the agent's session runs in.
      deviceTimeZone?: string;
      // Spoken on a call with the agent (SendMessageReq.call): only text, as
      // an ask reply is.
      call?: boolean;
      // SendMessageReq.callHeard.
      callHeard?: string;
    },
  ) {
    if (!agents.has(agentId)) {
      opts?.onAccepted?.({
        ok: false,
        status: 404,
        code: "agent_not_found",
        message: "No such agent.",
      });
      return;
    }
    let dedupe: ((result: UserSendAcceptance) => void) | null = null;
    if (opts?.clientMessageId) {
      // Keyed by sender as well, so one member cannot answer for another
      // member's attempt id.
      const claim = userSendDedupe.claim(
        agentId,
        `${username ?? ""}\u0000${opts.clientMessageId}`,
      );
      if (claim.kind === "accepted") {
        opts.onAccepted?.({ ok: true });
        return;
      }
      if (claim.kind === "in_flight") {
        const onAccepted = opts.onAccepted;
        void claim.wait.then((result) => onAccepted?.(result));
        return;
      }
      dedupe = claim.settle;
    }
    let settled = false;
    const settle = (result: UserSendAcceptance) => {
      if (settled) return;
      settled = true;
      dedupe?.(result);
      opts?.onAccepted?.(result);
    };
    // A message that answers a two-step prompt (typed, or a clicked choice)
    // ends a flow that held the queue. An idle agent gets no turn end to
    // flush it, so the flush runs here once the answer is handled.
    const parked = agents.get(agentId);
    const answersPrompt =
      !!opts?.claimedChoice || (!!parked && inMultiStepFlow(parked));
    const claimed: { send?: UntakenSend } = {};
    try {
      await sendMessageInner(agentId, text, username, device, attachments, {
        sendNow: opts?.sendNow,
        claimedChoice: opts?.claimedChoice,
        ask: opts?.ask,
        refusePromptAnswer: opts?.refusePromptAnswer,
        limits: opts?.limits,
        clientMessageId: opts?.clientMessageId,
        deviceTimeZone: opts?.deviceTimeZone,
        call: opts?.call,
        callHeard: opts?.callHeard,
        accept: () => settle({ ok: true }),
        refuse: settle,
        claim: (managed) => (claimed.send = openSend(managed)),
      });
      if (answersPrompt) requestFlush(agentId, "prompt answered");
    } finally {
      settle({
        ok: false,
        status: 500,
        code: "acceptance_missing",
        message: "The message did not reach an acceptance decision.",
      });
      if (claimed.send && parked) closeSend(agentId, parked, claimed.send);
    }
  }

  // The zone an agent's session runs in (task 2f7ee072): the TZ its running
  // session was launched with, else the one a new session would get, else
  // the server's.
  function agentTimeZone(managed: ManagedAgent): string {
    return (
      (managed.sessionManager.session ? managed.launchedTimeZone : undefined) ??
      timeZoneForUserId(managed.info.userId) ??
      localTimeZone()
    );
  }

  async function sendMessageInner(
    agentId: string,
    text: string,
    username: string | undefined,
    device: string | undefined,
    attachments: Attachment[] | undefined,
    opts: {
      sendNow?: boolean;
      claimedChoice?: ClaimedChoiceInteraction;
      ask?: AskRef;
      refusePromptAnswer?: boolean;
      limits?: ApiTokenLimits;
      clientMessageId?: string;
      deviceTimeZone?: string;
      call?: boolean;
      callHeard?: string;
      accept: () => void;
      refuse: (result: Exclude<UserSendAcceptance, { ok: true }>) => void;
      // The message claims the agent for a turn of its own.
      claim: (managed: ManagedAgent) => UntakenSend;
    },
  ) {
    const { accept, refuse, ask, clientMessageId } = opts;
    const call = opts.call === true;
    const callHeard = call ? opts.callHeard : undefined;
    const callFrom = call ? (username ?? null) : null;
    // Never a command, and never the answer to a prompt or a picker: it waits
    // behind an open one.
    const onlyText = Boolean(ask) || call;
    // The member label names the device's zone when the agent's session runs
    // in another one (task 2f7ee072).
    const sendingZone = validTimeZone(opts.deviceTimeZone);
    const receiver = agents.get(agentId);
    const timeZone =
      sendingZone && receiver && sendingZone !== agentTimeZone(receiver)
        ? sendingZone
        : undefined;
    const userSender = {
      kind: "user" as const,
      username,
      device,
      ...(timeZone ? { timeZone } : {}),
      ...(call ? { call } : {}),
      ...(callHeard !== undefined ? { callHeard } : {}),
    };
    // The chat entries of this send name its outbox attempt, so the client
    // drops the Sending row in the same render that shows the message.
    const extraMeta = {
      ...(ask ? { ask } : {}),
      ...(clientMessageId ? { clientMessageId } : {}),
    };
    const userMeta =
      Object.keys(extraMeta).length > 0
        ? {
            ...(buildUserMeta(username, device, call, callHeard) ?? {}),
            ...extraMeta,
          }
        : buildUserMeta(username, device, call, callHeard);
    // For an answer to a prompt or a picker.
    const answerMeta: LogEntryMetadata = { ...userMeta, starts: "nothing" };
    const promptGone = {
      ok: false,
      status: 409,
      code: "prompt_gone",
      message: "The prompt this reply was for has ended.",
    } as const;
    const persistFailed = {
      ok: false,
      status: 500,
      code: "persist_failed",
      message: "The message could not be saved.",
    } as const;
    const managed = agents.get(agentId);
    if (!managed) {
      refuse({
        ok: false,
        status: 404,
        code: "agent_not_found",
        message: "No such agent.",
      });
      return;
    }

    // Decided before the claim below and before any await, in the same step
    // that decides whether the text is an answer, so a prompt cannot open
    // between the check and the send.
    // A message marked as data (a member's reply under the pack rule; a
    // token's sets refusePromptAnswer) answers no prompt either. An ask
    // answer waits behind the prompt instead.
    if (
      (opts.refusePromptAnswer || (!onlyText && isRepliesOnlyDevice(device))) &&
      awaitsMemberAnswer(managed)
    ) {
      refuse({
        ok: false,
        status: 409,
        code: "awaits_member_answer",
        message:
          "The agent waits for a member's answer. The member answers it in the office.",
      });
      return;
    }

    // Claim a menu reply before any await so a click and typed answer cannot
    // both win while this function yields. A click endpoint supplies the claim
    // it already made; typed replies claim here. Both paths pass through
    // settleChoiceInteraction(), the sole state transition from pending. Every
    // early-return path below must therefore exclude a claimed choice.
    // A replies-only API token's message is data: it answers no menu, runs no
    // command, and its body is defused like an agent's.
    const asData = isRepliesOnlyDevice(device);
    // A sender whose limits lack the area of a command, or of the open
    // picker's command, is refused before anything runs or settles: the
    // picker stays open for someone who may answer it.
    if (!opts.claimedChoice && !onlyText && !asData) {
      const area =
        interactionAreaRefused(opts.limits, managed.pendingInteraction?.kind) ??
        slashCommandAreaRefused(opts.limits, text);
      if (area) {
        refuse(areaRefusal(area));
        return;
      }
    }
    const claimedChoice =
      opts?.claimedChoice ??
      (onlyText || asData ? null : claimTypedChoiceInteraction(managed, text));

    // Route through queue when busy. Multi-step pending flows (permission /
    // resume / model / effort) need the existing path because the user's reply
    // is interpreted as a pick. Slash commands also pass through so /clear,
    // /new etc. can preempt rather than queue.
    // An ask reply is the member's answer, typed in a field that is
    // not the composer: "/clear" there is text, not a command.
    const isSlash = !onlyText && !asData && text.startsWith("/");
    // A new message retries a queue kept after a backend failure. The release
    // starts that flush before this message is handled, so the queue goes
    // first, and this message waits behind it (queueGoesFirst).
    if (!claimedChoice && !isSlash) releaseBackendHold(agentId, managed);
    const state = managed.info.state;
    const turnRunning =
      state === "thinking" ||
      state === "tool_executing" ||
      managed.sessionManager.pendingTurn !== null;
    // An armed automatic handoff counts as busy: the message waits in the
    // queue for the fresh session. So does a swap that switches the
    // conversation (a /resume pick, an edit): the message is delivered on the
    // conversation it installs, after its chat replay.
    // So does a message while older ones are on their way (queueGoesFirst),
    // or whose session waits for an MCP server (mcpWaitOf): the flush waits.
    const busy =
      queueGoesFirst(managed) ||
      managed.sessionManager.swapSwitches ||
      mcpWaitOf(managed) !== null;
    // An ask reply also waits behind a pending prompt: the flush that
    // follows the prompt delivers it, so it is never read as the answer.
    const queueIt = onlyText
      ? busy || inMultiStepFlow(managed)
      : busy && !claimedChoice && !inMultiStepFlow(managed) && !isSlash;
    // The member's own call turn runs. When it has done no work yet, new words
    // interrupt it: a pause cut one sentence in two. Else they go into it at
    // its next step.
    const ownCallTurn =
      call &&
      turnRunning &&
      !!username &&
      // Not a turn that the engine started by itself.
      managed.turnStartedAt !== 0 &&
      managed.turnFlags.callFrom === username;
    const continues = ownCallTurn && !managed.turnFlags.toolRan;
    if (queueIt) {
      const result = enqueueMessage(
        agentId,
        {
          sender: userSender,
          text,
          attachments,
          ...(ask ? { ask } : {}),
          ...(clientMessageId ? { memberAttemptId: clientMessageId } : {}),
        },
        { callWords: ownCallTurn && !continues },
      );
      if (!result.ok) {
        addLogEntry(
          agentId,
          "system",
          msg("systemEntries.queueFailed", {
            error: result.error,
          }),
        );
        refuse({
          ok: false,
          status: result.status as 404 | 409 | 429 | 500,
          code: result.error,
          message: result.error,
        });
      } else if ((opts.sendNow || continues) && turnRunning) {
        // Ctrl/Cmd+Enter "deliver now": the message just landed in the queue,
        // so trigger the same abort+flush the /send-now endpoint runs. The
        // flag is read ONLY inside this branch, so its guards (busy, no
        // multi-step flow, not a slash command) apply for free - everywhere
        // else a sendNow message takes the plain path. Fire-and-forget like
        // the endpoint's own wiring (sendNow handles its own state).
        // Only when a turn was running before the enqueue. sendNow also waits
        // while a handoff's brief turn runs, including one the enqueue above
        // started.
        void sendNow(agentId, opts.sendNow ? "member_send_now" : "call_words");
      }
      if (result.ok) accept();
      return;
    }

    // A process marked by an environment change is released before this message
    // uses it; the wake below starts a new one.
    if (!claimedChoice && !isSlash)
      releaseForEnvNow(agentId, managed, { force: true });

    // If the prior session ended owing a response, write the gap breadcrumb
    // before any new entries land. Parity with the SDK's lazy synthetic
    // placeholder injected into its own transcript at this moment. With no
    // session id there is no session to have a gap (the pre-session lines).
    if (!managed.sessionManager.session && managed.sessionManager.sessionId) {
      const tail = (logCache.get(agentId) ?? []).at(-1);
      if (needsInterruptionMarker(tail)) {
        addLogEntry(
          agentId,
          "system",
          msg("systemEntries.previousInterrupted"),
        );
      }
    }

    // Echo "normal" user messages to the log before awaiting abortPromise. The
    // wait below can take ~3s while the SDK's old session drains, and without
    // this echo the user sees no feedback after typing a message right after
    // Ctrl+C. Pending-* replies and slash commands have their own echo paths
    // (or no echo at all for handled slash commands), so we only echo here for
    // the path that ends up at the addLogEntry/send block at the bottom of
    // this function.
    const echoEarly = !managed.pendingPermission && !claimedChoice && !isSlash;
    let send: UntakenSend | undefined;
    if (echoEarly) {
      if (
        !addLogEntry(
          agentId,
          "user_message",
          text,
          userMeta,
          attachments,
          undefined,
          { durable: true },
        )
      ) {
        refuse(persistFailed);
        return;
      }
      // Accepted: the echo is in the session's transcript. On a fresh session
      // with no id yet it is in memory and handed to the backend, and the
      // system_init backfill writes it; a crash in that window loses it
      // (Isomux PM ruling, task 51de8814).
      accept();
      send = opts.claim(managed);
      beginTurn(agentId, { memberIds: memberIdsOf(username), callFrom });
      maybeFillTopic(agentId, managed);
    }
    // If an abort is mid-handoff, wait for it to install the replacement session.
    // Without this, a follow-up message arriving in the gap between session.close()
    // and installSession sees session=null and falls into the recovery branch below,
    // amputating the agent's context.
    if (managed.sessionManager.abortPromise) {
      try {
        await managed.sessionManager.abortPromise;
      } catch {}
    }
    // The account check (server/provider-fallback.ts) for a message that
    // starts a turn: before the wake below and before the turn takes the
    // session.
    if (echoEarly) {
      const accountCheck = alignAccount(agentId, managed);
      if (accountCheck) await accountCheck;
    }
    // Defensive: a permission request can briefly appear during the abort drain
    // (the SDK's `canUseTool` can fire from buffered events before the dying
    // session's signal listener at line 1051 clears pendingPermission). If
    // echoEarly was true at the snapshot, the user typed thinking they were
    // sending a normal message - pendingPermission was null then. Resolve any
    // race-set pendingPermission as deny so the SDK cleans up, and proceed with
    // the normal-message path below; otherwise the user's message would be
    // misinterpreted as a deny reason and lost. Pending-resume/model/effort are
    // user-initiated only, so they can't transition here.
    if (
      echoEarly &&
      (managed.pendingPermission || managed.queuedPermissions.length)
    ) {
      // Race-set during the abort drain. The dying session (now closed) already
      // resolved its SDK callbacks with deny inside close(); we just clear the
      // orchestrator-side pointers so the normal-message path proceeds.
      cancelPermissionRequests(
        agentId,
        managed,
        "canceled",
        msg("systemEntries.permissionOutcome.priorSessionStopped"),
      );
    }
    // An OpenCode agent with no model gets the default before the wake
    // below. With none, the message is kept in the chat beside the error line,
    // as a failed wake keeps it.
    if (
      !managed.sessionManager.session &&
      !claimedChoice &&
      !isSlash &&
      modelUnset(managed) &&
      !(await fillUnsetModel(agentId, managed))
    ) {
      if (!echoEarly) addUnstartedEntry(agentId, text, userMeta, attachments);
      accept();
      return;
    }
    // A swap that started after the busy check above holds the slot: wait
    // for it, so the check below sees what it installed. No await between
    // this wait and the check.
    while (managed.sessionManager.swapping)
      await managed.sessionManager.swapSettled();
    // A Stop or Send now during the waits above: no process starts for it.
    const cut = send && cutBeforeTurn(managed, send);
    if (send && cut) {
      requeueSwappedSend(
        agentId,
        cut,
        {
          sender: userSender,
          text,
          attachments,
          ask,
          memberAttemptId: clientMessageId,
        },
        send,
      );
      return;
    }
    // Skip auto-recovery for slash commands: they are control-plane actions
    // (/clear creates a fresh session, /resume picks from disk) and must stay
    // reachable when the data-plane session is broken. Auto-recovery applies the
    // resume policy, which for Claude re-throws the missing-file error and would
    // block the user's escape hatch. Normal messages still hit the recovery path
    // below and surface the descriptive error.
    if (!managed.sessionManager.session && !claimedChoice && !isSlash) {
      // Fall through on success so the message is actually sent on the new
      // session; bail on failure (an error was logged inside the helper). The
      // helper logs the message on failure too, so it is accepted either way.
      if (
        !wakeSessionForSend(agentId, managed, {
          echoEarly,
          text,
          username,
          device,
          attachments,
          meta: userMeta,
        })
      ) {
        accept();
        return;
      }
    }

    // Runs before slash-command interception by design - any typed slash command
    // while a prompt is pending is consumed as a deny reason, matching the
    // "anything else denies" contract shown to the member.
    const clickedPermissionChoice =
      claimedChoice?.interaction.kind === "permission"
        ? claimedChoice.value
        : null;
    // The request this card asked for ended while the click was on its way
    // (its session closed). Never apply the click to another request, and
    // never send its label to the agent as a message.
    if (
      claimedChoice?.interaction.kind === "permission" &&
      managed.pendingPermission?.interactionId !== claimedChoice.interaction.id
    ) {
      refuse(promptGone);
      return;
    }
    if (
      managed.pendingPermission &&
      (!claimedChoice || clickedPermissionChoice !== null)
    ) {
      const pending = managed.pendingPermission;
      if (!claimedChoice && managed.pendingInteraction?.kind === "permission") {
        const interaction = managed.pendingInteraction;
        const typedNumber = /^([1-9]\d*)/u.exec(text.trim())?.[1] ?? null;
        const value = interaction.choices.some(
          (choice) => choice.value === typedNumber,
        )
          ? typedNumber
          : null;
        settleChoiceInteraction(managed, interaction, value);
      }
      clearPermissionPrompt(agentId, managed);
      const session = managed.sessionManager.session;
      if (clickedPermissionChoice === null) {
        emitEphemeralLog(
          agentId,
          "user_message",
          text,
          // With no session the send is refused below: the entry must not say
          // that the message landed.
          session
            ? answerMeta
            : { ...buildUserMeta(username, device), starts: "nothing" },
        );
      }
      const trimmed = (clickedPermissionChoice ?? text).trim();
      if (!session) {
        recordPermissionOutcome(
          agentId,
          pending,
          "session_gone",
          msg("systemEntries.permissionOutcome.sessionEnded"),
          username,
          device,
        );
        // The waiting requests died with the same session.
        cancelPermissionRequests(
          agentId,
          managed,
          "session_gone",
          msg("systemEntries.permissionOutcome.sessionEnded"),
          username,
          device,
        );
        emitEphemeralLog(
          agentId,
          "system",
          msg("systemEntries.permissionSessionGone"),
        );
        refuse(promptGone);
        return;
      }
      const options = permissionOptions(
        // Only presence controls this reconstructed option. The backend keeps
        // the real label; resolution needs the same list shape that was shown.
        pending.allowPersistent ? "persistent" : undefined,
        pending.allowPrefixLabel,
      );
      const resolved = resolvePermissionReply(trimmed, options);
      let decision: ApprovalDecision;
      let resumeState: AgentState;
      let outcome: LogMessage;
      if (resolved?.kind === "allow_persistent") {
        emitEphemeralLog(
          agentId,
          "system",
          msg("systemEntries.permissionGrantedPersistent"),
        );
        decision = { kind: "allow_persistent" };
        resumeState = "tool_executing";
        outcome = msg("systemEntries.permissionOutcome.allowPersistent");
      } else if (resolved?.kind === "allow_once") {
        emitEphemeralLog(
          agentId,
          "system",
          msg("systemEntries.permissionGrantedOnce"),
        );
        decision = { kind: "allow_once" };
        resumeState = "tool_executing";
        outcome = msg("choices.permission.allowOnce");
      } else if (resolved?.kind === "allow_prefix") {
        // No confirmation line here on purpose - the backend owns the rule and
        // emits one message saying what it actually remembered, including the
        // case where a typed prefix is refused for not matching the command.
        decision = {
          kind: "allow_prefix",
          ...(resolved.prefixText ? { prefixText: resolved.prefixText } : {}),
        };
        resumeState = "tool_executing";
        outcome = msg("systemEntries.permissionOutcome.allowPrefix");
      } else if (resolved?.kind === "deny") {
        emitEphemeralLog(
          agentId,
          "system",
          msg("systemEntries.permissionDenied"),
        );
        decision = { kind: "deny" };
        resumeState = "thinking";
        outcome = msg("choices.permission.deny");
      } else {
        emitEphemeralLog(
          agentId,
          "system",
          msg("systemEntries.permissionDeniedWithReason"),
        );
        decision = { kind: "deny", reason: text };
        resumeState = "thinking";
        outcome = msg("systemEntries.permissionOutcome.denyWithReason");
      }
      // The reply hands the turn back to the agent, so flip out of the
      // `waiting_for_response` state the prompt parked us in (set ~:1952) and
      // back to a busy state. Without this the activity indicator stays blank -
      // `waiting_for_response` has no STATE_LABELS entry - so the agent looks
      // frozen while the backend resumes (`tool_result` is deliberately
      // state-neutral, so the blank window otherwise lasts until the model's
      // next thinking/text/tool_call event). Allow → tool_executing (the blocked
      // tool is about to run); deny → thinking (the model resumes to handle it).
      //
      // This MUST precede `await session.approve()`: Codex's approve() awaits its
      // bootstrap promise, and while that's pending `pendingPermission` has
      // already been cleared. If we were still at `waiting_for_response` (a
      // queue-idle state) an inbound message could race into the active turn and
      // skip the queue.
      updateState(agentId, resumeState);
      // The reply is now applied to its prompt; a failure to deliver the
      // decision to the backend is reported in the chat.
      accept();
      try {
        await session.approve(pending.approvalId, decision);
        recordPermissionOutcome(
          agentId,
          pending,
          decision.kind,
          outcome,
          username,
          device,
        );
      } catch (err) {
        recordPermissionOutcome(
          agentId,
          pending,
          "failed",
          msg("systemEntries.permissionOutcome.failed"),
          username,
          device,
        );
        emitEphemeralLog(
          agentId,
          "error",
          msg("systemEntries.permissionResolveFailed", {
            error: errorText(err),
          }),
        );
        updateState(agentId, "error");
      }
      // A backend can withdraw other requests while it applies this answer
      // (OpenCode's reject closes them all). The stream consumer handles
      // those events in microtasks, so one macrotask later every withdrawal
      // emitted before approve() resolved is in, and no card opens for one.
      await new Promise<void>((resolve) => setImmediate(resolve));
      // This answer settled one request only. The next waiting request, if
      // any, gets its own card, also after a failed answer: it still waits
      // in the backend.
      showNextPermission(agentId, managed);
      return;
    }

    // Handle /resume two-step: if pendingResume, check if input is a number pick
    if (claimedChoice?.interaction.kind === "resume") {
      const picked = managed.pendingResumeSessions.find(
        (session) => session.sessionId === claimedChoice.value,
      );
      if (picked) {
        emitEphemeralLog(agentId, "user_message", text, answerMeta);
        accept();
        managed.pendingResumeSessions = [];
        persistCurrentSessionTopic(agentId, managed);
        // Captured before the swap: picking a DIFFERENT session is a
        // conversation switch (reset below); re-picking the current one
        // continues it and keeps the fullness measurement.
        const prevResumeSessionId = managed.sessionManager.sessionId;
        // A switch carries the queue to the picked session, as in resume();
        // re-picking the current one keeps it as it is.
        const switchedSession = picked.sessionId !== prevResumeSessionId;
        dropBackendHold(managed);
        const hold = switchedSession ? holdQueue(managed) : null;
        const sayListRebuilt = repairSessionListForSwitch(managed);
        try {
          // cwd is a property of the session: restore the picked session's cwd
          // before spawning (transactional - rolled back if the resume fails).
          const { prevCwd, switched, storedCwdInvalid } =
            applySessionCwdForResume(agentId, managed, picked.sessionId);
          // Restore the picked session's engine before spawning so a cross-engine
          // pick uses the right backend (rolled back if the resume fails).
          const engine = applySessionEngineForResume(
            agentId,
            managed,
            picked.sessionId,
          );
          // The pick's chat and state steps run inside the swap (its
          // `after`), so a message, a skill or a /clear that arrives during
          // the drain lands after them. A throw there is not a failed resume:
          // it skips the rollback, as before.
          const steps: { failed?: { err: unknown } } = {};
          const pickSteps = () => {
            if (picked.sessionId !== prevResumeSessionId) {
              resetContextUsage(managed);
              summarizeEndedSession(agentId, prevResumeSessionId);
            }
            // Record the cwd we resumed in: backfill legacy/missing, or repair a
            // present-but-invalid value so it isn't sticky on future resumes.
            recordResumedSessionCwd(
              agentId,
              picked.sessionId,
              managed.info.cwd,
              storedCwdInvalid,
            );
            managed.topicGenToken++;
            setTopicState(agentId, null);
            // Clear and replay resumed session's logs (walks fork ancestry)
            const history = loadLogWithAncestors(agentId, picked.sessionId);
            resetChat(agentId, [...history]);
            // Restore topic - officeState.updateAgent fires persistAll via onChange,
            // capturing the new sessionId set above.
            for (const event of officeState.updateAgent(agentId, {
              topic: picked.topic,
            }))
              emit(event);
            emitEphemeralLog(
              agentId,
              "system",
              msg("systemEntries.resumedSession", {
                label: picked.topic || picked.sessionId.slice(0, 8) + "...",
              }),
            );
            if (switchedSession)
              addQueueCarriedLine(
                agentId,
                managed,
                carryQueue(agentId, managed),
              );
            sayListRebuilt();
            updateState(agentId, "waiting_for_response");
            // A resumed conversation with no topic fills it now, not at the
            // next message.
            maybeFillTopic(agentId, managed);
          };
          try {
            await managed.sessionManager.replaceWith(
              managed,
              picked.sessionId,
              switchedSession ? "carry" : undefined,
              {
                adopt: true,
                after: () => {
                  try {
                    pickSteps();
                  } catch (err) {
                    steps.failed = { err };
                  }
                },
              },
            );
          } catch (err) {
            if (switched) rollbackSessionCwd(agentId, prevCwd);
            if (engine.switched && engine.prevConfig)
              rollbackSessionEngine(agentId, engine.prevConfig);
            throw err;
          }
          if (steps.failed) throw steps.failed.err;
        } catch (err) {
          sayListRebuilt();
          emitEphemeralLog(
            agentId,
            "error",
            msg("systemEntries.resumeFailed", {
              error: errorText(err),
            }),
          );
          sessionStartFailed(agentId, err);
        } finally {
          if (hold) releaseQueueHold(agentId, managed, hold);
        }
        return;
      } else {
        // Not a valid number - cancel pendingResume, process as normal
        managed.pendingResumeSessions = [];
        emitEphemeralLog(
          agentId,
          "system",
          msg("systemEntries.resumeCancelled"),
        );
      }
    }

    // Handle /model two-step: if pendingModelPick, check if input is a number pick
    if (claimedChoice?.interaction.kind === "model") {
      const modelFamilies = knownModelFamiliesFor(managed.info.agentType);
      const picked = modelFamilies?.find(
        (modelFamily) => modelFamily === claimedChoice.value,
      );
      if (picked) {
        emitEphemeralLog(agentId, "user_message", text, answerMeta);
        accept();
        const label = familyDisplayLabel(
          picked,
          managed.info.claudeFamilyModels,
        );
        if (picked === managed.info.modelFamily) {
          emitEphemeralLog(
            agentId,
            "system",
            msg("systemEntries.alreadyUsing", {
              label,
            }),
          );
        } else {
          // Run the auto-resume policy OUTSIDE withAgentRollback so the clear
          // commits even if the inner transaction fails - the prior Codex
          // thread is non-durable either way, and a rollback that revives a
          // stale logCache+sessionId pointing at a dead thread would only
          // confuse the user.
          const sessionId = resumeIdOrDrop(agentId, managed);
          // Armed before the swap, as in editAgent; restored if it fails.
          const priorNotice = managed.settingsNotice;
          if (sessionId && username)
            armSettingsNotice(
              managed,
              { modelFamily: { from: managed.info.modelFamily, to: picked } },
              username,
              true,
            );
          try {
            await withAgentRollback(
              managed,
              { modelFamily: picked },
              async () => {
                await managed.sessionManager.replaceWith(
                  managed,
                  sessionId,
                  "settings",
                );
              },
            );
          } catch (err) {
            managed.settingsNotice = priorNotice;
            if (err instanceof AgentMovingError) {
              emitEphemeralLog(agentId, "error", errorText(err));
              return;
            }
            throw err;
          }
          for (const event of officeState.updateAgent(agentId, {
            modelFamily: picked,
          }))
            emit(event);
          // See the matching stamp in editAgent.
          if (sessionId) stampCurrentEngine(agentId, managed, sessionId);
          // A sample measured against the old model's window isn't actionable;
          // invalidate the measurement (the conversation itself continues -
          // no gen bump). Repopulates at the end of the next completed turn.
          invalidateContextMeasurement(managed);
          repickSubscriptionWindow(managed);
          addLogEntry(
            agentId,
            "system",
            msg("systemEntries.modelSwitched", {
              label,
            }),
          );
        }
        return;
      } else {
        emitEphemeralLog(
          agentId,
          "system",
          msg("systemEntries.modelCancelled"),
        );
      }
    }

    // Handle /effort two-step: if pendingEffortPick, check if input is a number pick
    if (claimedChoice?.interaction.kind === "effort") {
      // Match the stable effort value against the backend/model-filtered list.
      // If the available levels changed after the card opened, cancel instead
      // of selecting a different level by position.
      const effortLevels = effortLevelsFor(
        managed.info.agentType,
        managed.info.modelFamily,
        limitedClaudeFamiliesForUserId(managed.info.userId),
      );
      const selectedEffort = effortLevels.find(
        (effort) => effort.level === claimedChoice.value,
      );
      if (selectedEffort) {
        emitEphemeralLog(agentId, "user_message", text, answerMeta);
        accept();
        const picked = {
          level: validateEffort(
            managed.info.agentType,
            managed.info.modelFamily,
            selectedEffort.level,
          ),
        };
        const label = effortLabelParam(picked.level);
        if (picked.level === managed.info.effort) {
          emitEphemeralLog(
            agentId,
            "system",
            msg("systemEntries.alreadyUsing", {
              label,
            }),
          );
        } else {
          // Auto-resume policy outside the rollback - see model-switch above
          // for the rationale.
          const sessionId = resumeIdOrDrop(agentId, managed);
          // Armed before the swap, as in editAgent; restored if it fails.
          const priorNotice = managed.settingsNotice;
          if (sessionId && username)
            armSettingsNotice(
              managed,
              { effort: { from: managed.info.effort, to: picked.level } },
              username,
              true,
            );
          try {
            await withAgentRollback(
              managed,
              { effort: picked.level },
              async () => {
                await managed.sessionManager.replaceWith(
                  managed,
                  sessionId,
                  "settings",
                );
              },
            );
          } catch (err) {
            managed.settingsNotice = priorNotice;
            if (err instanceof AgentMovingError) {
              emitEphemeralLog(agentId, "error", errorText(err));
              return;
            }
            throw err;
          }
          for (const event of officeState.updateAgent(agentId, {
            effort: picked.level,
          }))
            emit(event);
          // See the matching stamp in editAgent.
          if (sessionId) stampCurrentEngine(agentId, managed, sessionId);
          addLogEntry(
            agentId,
            "system",
            msg("systemEntries.effortSwitched", {
              label,
            }),
          );
        }
        return;
      } else {
        emitEphemeralLog(
          agentId,
          "system",
          msg("systemEntries.effortCancelled"),
        );
      }
    }

    if (claimedChoice?.interaction.kind === "cronjob") {
      if (claimedChoice.value !== null) {
        accept();
        await handleSlashCommand(
          agentId,
          managed,
          "isomux-cronjob-system-prompt",
          [claimedChoice.value],
          text,
          username,
          device,
          clientMessageId,
          undefined,
          opts.limits,
        );
        return;
      }
      emitEphemeralLog(
        agentId,
        "system",
        msg("systemEntries.cronjobPickCancelled"),
      );
    }

    // Intercept slash commands that are handled locally, not by the LLM
    let nativeCommand = false;
    if (isSlash) {
      const [cmd, ...args] = text.slice(1).trim().split(/\s+/);
      // Accepted to run. A command that is not handled here is a skill, which
      // runs as a normal turn below.
      accept();
      const handled = await handleSlashCommand(
        agentId,
        managed,
        cmd,
        args,
        text,
        username,
        device,
        clientMessageId,
        attachments,
        opts.limits,
      );
      if (handled === "native") nativeCommand = true;
      else if (handled) return;
    }
    // Slash commands skip the busy gate above. A native one that ran now
    // would supersede the running turn, so it waits in the queue, and the
    // flush sends it alone and unprefixed. So does one whose session waits
    // for an MCP server (mcpWaitOf).
    if (nativeCommand) {
      if (queueGoesFirst(managed) || mcpWaitOf(managed)) {
        const result = enqueueMessage(agentId, {
          sender: userSender,
          text,
          native: true,
          ...(clientMessageId ? { memberAttemptId: clientMessageId } : {}),
        });
        if (!result.ok) {
          addLogEntry(
            agentId,
            "system",
            msg("systemEntries.queueFailed", {
              error: result.error,
            }),
          );
        }
        return;
      }
    }

    // A slash command that wasn't intercepted above is a skill - it expands to
    // a prompt and runs the model (runAgentTurn -> session.send), so it needs a
    // live session. Control commands (/clear, /resume, ...) were handled and
    // returned above, so they never reach here; that's what preserves their
    // no-auto-wake escape hatch on a broken session. Wake a DORMANT agent here
    // (the normal lazy-restore path - skipped at the top because isSlash). A
    // genuinely-broken (non-dormant) session is left alone so runAgentTurn
    // surfaces the descriptive "no session, type /clear" error.
    if (isSlash) {
      const accountCheck = alignAccount(agentId, managed);
      if (accountCheck) await accountCheck;
    }
    // As above: the model before the wake.
    if (
      !managed.sessionManager.session &&
      managed.info.dormant &&
      modelUnset(managed) &&
      !(await fillUnsetModel(agentId, managed))
    ) {
      if (!echoEarly) addUnstartedEntry(agentId, text, userMeta, attachments);
      accept();
      return;
    }
    // As above: a swap holds the slot until its caller's steps are done.
    while (managed.sessionManager.swapping)
      await managed.sessionManager.swapSettled();
    if (!managed.sessionManager.session && managed.info.dormant) {
      if (
        !wakeSessionForSend(agentId, managed, {
          echoEarly,
          text,
          username,
          device,
          attachments,
          meta: userMeta,
        })
      ) {
        accept();
        return;
      }
    }

    // Skip if the early echo at the top already covered this. We use the
    // snapshot rather than re-checking pending-* flags because pending-*
    // handlers above clear their flags, so a fall-through (e.g., non-numeric
    // reply during /resume) reaches here with the flag now false but still
    // needs the echo.
    if (!echoEarly) {
      // A slash command that reached here is a skill, already accepted to
      // run; any other message is accepted only once its echo is stored (see
      // the early echo above for the fresh-session case).
      if (
        !addLogEntry(
          agentId,
          "user_message",
          text,
          nativeCommand ? { ...userMeta, starts: "engineCommand" } : userMeta,
          attachments,
          undefined,
          { durable: !isSlash },
        )
      ) {
        refuse(persistFailed);
        return;
      }
      accept();
      beginTurn(agentId, { memberIds: memberIdsOf(username), callFrom });

      maybeFillTopic(agentId, managed);
    }
    send ??= opts.claim(managed);

    // A native command goes as typed: the engine expands it only at the start
    // of the message, so the member prefix would turn it into plain text.
    const prefix = nativeCommand
      ? ""
      : `${formatPrefix({ username, device, timeZone, call, callHeard })}${ask ? askReplyNote(ask, managed.sessionManager.sessionId) : ""}`;
    // A replies-only token's text is data: no label lines, no file mentions.
    const body = asData ? defuseFileMentions(defuseSenderLabels(text)) : text;
    const prefixedText = prefix ? `${prefix}${body}` : body;
    const direct = {
      sender: userSender,
      text,
      native: nativeCommand,
      attachments,
      ask,
      memberAttemptId: clientMessageId,
    };
    // Text typed over a picker goes past the queue.
    dropQueuedContinues(agentId, managed);
    try {
      await runAgentTurn({
        managed,
        send,
        sdkText: prefixedText,
        attachments,
        memberIds: memberIdsOf(username),
        starter: "member",
        usageCapped: directInputCapped(username),
        usageCapUsername: username,
        nativeCommand,
        resend: [
          {
            id: "",
            sender: userSender,
            text,
            ...(nativeCommand ? { native: true } : {}),
            ...(ask ? { ask } : {}),
            // The chat can show it a second time, and the member's page must
            // know it as its own message.
            ...(clientMessageId ? { clientMessageId } : {}),
            attachments,
            queuedAt: Date.now(),
          },
        ],
      });
    } catch (err) {
      // runAgentTurn re-throws whatever the underlying turn threw; it also
      // handles the deferred-cleanup invariant (rejecting managed.sessionManager.pendingTurn
      // if session.send threw before await turn ran). The per-call-site catch
      // remains responsible for the distinct error semantics each path needs.
      if (requeueSwappedSend(agentId, err, direct, send)) return;
      if (err instanceof SessionSwappedError) return;
      ownedTurnFailure(agentId, managed, err, {
        username,
        label: "send",
        frame: (raw) => msg("systemEntries.genericError", { error: raw }),
        // The drop cleared the chat, so the message is shown again.
        requeue: () =>
          requeueDirectSend(agentId, direct, send, { echoed: false }),
      });
    }
  }

  // POST /api/agents/:id/command: run a skill or an engine command on the
  // agent for `sender` (command-handlers runCommand).
  async function runCommand(
    agentId: string,
    text: string,
    sender: CommandSender,
  ): Promise<RunCommandResult> {
    const managed = agents.get(agentId);
    if (!managed)
      return {
        ok: false,
        status: 404,
        code: "agent_not_found",
        message: "No such agent.",
      };
    return runCommandOn(agentId, managed, text, sender);
  }

  function respondToChoiceInteraction(
    agentId: string,
    interactionId: string,
    value: string,
    username?: string,
    device?: string,
    limits?: ApiTokenLimits,
  ):
    | { ok: true; interactionId: string; status: "settled" | "canceled" }
    | {
        ok: false;
        status: 403 | 404 | 409 | 422;
        code: string;
        message: string;
        detail?: Record<string, unknown>;
      } {
    const settled = settledChoiceInteractions.get(interactionId);
    if (settled?.interaction.agentId === agentId)
      return { ok: true, interactionId, status: settled.status };
    const managed = agents.get(agentId);
    if (!managed) {
      return {
        ok: false,
        status: 404,
        code: "interaction_not_found",
        message: "No such interaction.",
      };
    }
    const interaction = managed.pendingInteraction;
    if (!interaction || interaction.id !== interactionId) {
      return {
        ok: false,
        status: 404,
        code: "interaction_not_found",
        message: "No such interaction.",
      };
    }
    const choice = interaction.choices.find((item) => item.value === value);
    if (!choice) {
      return {
        ok: false,
        status: 422,
        code: "invalid_interaction_value",
        message: "That choice is not available.",
      };
    }
    // Checked before the claim, so a refused click leaves the picker open.
    const area = interactionAreaRefused(limits, interaction.kind);
    if (area) return areaRefusal(area);
    const claimed = settleChoiceInteraction(managed, interaction, value);
    if (!claimed) {
      const current = settledChoiceInteractions.get(interactionId);
      if (current?.interaction.agentId === agentId)
        return { ok: true, interactionId, status: current.status };
      return {
        ok: false,
        status: 409,
        code: "interaction_settled",
        message: "This interaction is already settled.",
      };
    }
    // The HTTP 200 acknowledges settlement. Applying the choice continues on
    // the normal message path, which reports any later failure in the chat.
    void sendMessage(agentId, choice.label, username, device, undefined, {
      claimedChoice: claimed,
      limits,
    });
    return { ok: true, interactionId, status: "settled" };
  }

  function getPendingInteractions(): AgentChoiceInteraction[] {
    return [...agents.values()]
      .map((managed) => managed.pendingInteraction)
      .filter(
        (interaction): interaction is AgentChoiceInteraction => !!interaction,
      );
  }

  // The header topic belongs to the chat on screen, which a draining /resume
  // pick has not replaced yet: chatSessionId, not sessionId.
  function persistCurrentSessionTopic(agentId: string, managed: ManagedAgent) {
    const chatSessionId = managed.sessionManager.chatSessionId;
    if (chatSessionId && managed.info.topic) {
      persistSessionTopic(agentId, chatSessionId, managed.info.topic);
    }
  }

  // Upper bound on the hot-abort wait. If codex doesn't ack turn/interrupt and
  // emit turn_completed within this window, we abandon the in-place path and
  // fall through to replaceSession so Stop is never a permanent no-op. Sized to
  // be larger than typical RPC latency by a wide margin but small enough to be
  // noticed as "something's wrong" if it ever fires.
  const HOT_ABORT_TIMEOUT_MS = 7000;

  // Upper bound on a Stop's denial of open permission prompts. A backend that
  // takes the denial and never answers (OpenCode's reply is a fetch with no
  // timeout) would hold abortPromise, and every turn starter behind it,
  // forever. A denial past this bound counts as failed: the session is
  // replaced, which ends the prompt.
  const ABORT_DENY_TIMEOUT_MS = 5000;
  let abortDenyTimeoutMs = ABORT_DENY_TIMEOUT_MS;

  // Deny reason handed to the backend when a Stop lands on an agent parked at a
  // permission prompt. The model reads it as the tool result,
  // so it has to explain the refusal in the model's terms.
  const ABORT_DENY_REASON = "The operator stopped the agent." as const;

  // What denyPendingPermission actually managed to do. Distinguished because
  // the three outcomes need different follow-up, and collapsing them to a
  // boolean produced exactly the false success these tasks exist to remove:
  //
  //   "none"     - there was no prompt. Nothing happened.
  //   "denied"   - the backend accepted the denial. The agent is genuinely
  //                unparked and its turn resumes to handle the refusal.
  //   "gone"     - there is no session. The backend already died, and its
  //                close() resolved the SDK callback with a denial on the way
  //                out, so clearing our pointer is the whole job. Honest to
  //                report as resolved.
  //   "failed"   - approve() threw. Our pointer is clear, but the BACKEND may
  //                still be sitting inside canUseTool, so the agent is NOT
  //                unparked. The caller must not report success on this.
  type DenyOutcome = "none" | "denied" | "gone" | "failed";

  // Resolve a parked permission prompt, and every request waiting behind it,
  // as a denial, so a Stop actually ENDS the wait instead of leaving the SDK's
  // canUseTool promises hanging forever.
  //
  // Ordering mirrors the human-reply path in sendMessage: clear the
  // orchestrator pointers FIRST so an inbound message can't be read as a
  // second answer to the same prompt, then resolve the backend callbacks.
  async function denyPendingPermission(
    agentId: string,
    managed: ManagedAgent,
  ): Promise<DenyOutcome> {
    const open = managed.pendingPermission;
    const queued = managed.queuedPermissions.splice(0);
    if (!open && queued.length === 0) return "none";
    clearPermissionPrompt(agentId, managed);
    // Explicit: the main abort path flips state BEFORE calling us, so the sync
    // inside updateState has already run against the still-parked flag.
    syncPendingPrompt(agentId, managed);
    const session = managed.sessionManager.session;
    const requests = open ? [open] : [];
    for (const request of queued) {
      if (request.session === session) {
        requests.push(queuedAsPending(request));
        continue;
      }
      // Asked by a session that is already gone; its close() denied it.
      recordPermissionOutcome(
        agentId,
        queuedAsPending(request),
        "canceled",
        msg("systemEntries.permissionOutcome.sessionChanged"),
      );
    }
    if (requests.length === 0) return "gone";
    if (!session) {
      for (const pending of requests) {
        recordPermissionOutcome(
          agentId,
          pending,
          "session_gone",
          msg("systemEntries.permissionOutcome.sessionEnded"),
        );
      }
      return "gone";
    }
    let failed = false;
    // One deadline for all the denials. A denial still open at the deadline
    // counts as failed, and its late answer is ignored: the caller replaces
    // the session, and the chat line it writes then says why.
    const deadline = Date.now() + abortDenyTimeoutMs;
    for (const pending of requests) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const answer = await Promise.race([
          session
            .approve(pending.approvalId, {
              kind: "deny",
              reason: ABORT_DENY_REASON,
            })
            .then(() => null),
          new Promise<"timeout">((res) => {
            timer = setTimeout(
              () => res("timeout"),
              Math.max(0, deadline - Date.now()),
            );
          }),
        ]);
        if (answer === "timeout") {
          failed = true;
          console.warn(
            `[abort] ${managed.info.name} (${agentId}): the backend did not answer the denial of permission request ${pending.approvalId} within ${abortDenyTimeoutMs}ms; the session is replaced`,
          );
          recordPermissionOutcome(
            agentId,
            pending,
            "failed",
            msg("systemEntries.permissionOutcome.failed"),
          );
          continue;
        }
        recordPermissionOutcome(
          agentId,
          pending,
          "deny",
          msg("systemEntries.permissionOutcome.denyWhenStopped"),
        );
      } catch (err) {
        failed = true;
        recordPermissionOutcome(
          agentId,
          pending,
          "failed",
          msg("systemEntries.permissionOutcome.failed"),
        );
        addLogEntry(
          agentId,
          "error",
          msg("systemEntries.permissionResolveFailed", {
            error: errorText(err),
          }),
        );
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    return failed ? "failed" : "denied";
  }

  // `stop: false`: the turn is cut to deliver something else (Send-now) or to
  // move the agent, so a direct send the backend has not taken yet goes back
  // in the queue. After a Stop it stays unsent.
  async function abort(
    agentId: string,
    { stop = true }: { stop?: boolean } = {},
  ): Promise<AbortResult> {
    const managed = agents.get(agentId);
    if (!managed)
      return {
        ok: false,
        status: 404,
        code: "agent_not_found",
        message: "No such agent.",
      };
    // Bump the cancel token unconditionally. Stop is always a cancellation
    // event from the runAgentTurn pre-send window's perspective - whether
    // the agent is awaiting built-in notice assembly (no pendingTurn yet) or mid-real-
    // turn (pendingTurn installed), the token bump is the signal that
    // tells runAgentTurn to bail before session.send if it hasn't run yet.
    // For the post-send path the existing pendingTurn rejection (below) is
    // still the cancellation mechanism; the token bump is harmless there.
    //
    // The bump is stamped as abort()'s own so a flush turn it cancels stays
    // quiet (see the SessionSwappedError handler in flushQueue). Must be
    // stamped HERE, not with `aborting = true` below: in the pre-send
    // window pendingTurn is null and abort() returns early, so `aborting`
    // never covers exactly the case where the stamp matters most.
    managed.sessionManager.cancelForAbort(stop);
    // A Stop ends an open send for good: the queue does not wait for it.
    if (stop)
      for (const send of managed.untakenSends)
        closeSend(agentId, managed, send);
    // A member's /handoff that waits for this turn does not happen: the
    // member wants attention. Before any await, so the stopped turn's end
    // does not start the brief. A setting handoff that waits fails instead.
    cancelWaitingHandoff(agentId, managed);
    // A turn the engine runs on its own owns no pendingTurn, but the engine
    // runs it: Stop takes the main path below, whose replacement ends it.
    const stopsEngineTurn =
      !managed.sessionManager.pendingTurn && engineBusy(managed);
    // If no turn is in flight, the SDK stream may have died (e.g. subprocess
    // exited) OR runAgentTurn may be assembling built-in notices. Either way reset
    // state so Stop is never a no-op.
    if (!managed.sessionManager.pendingTurn && !stopsEngineTurn) {
      // A parked permission prompt is the case this branch used to answer with
      // silence: no pendingTurn, and state is
      // waiting_for_response rather than a busy state, so the old code returned
      // having done nothing at all while the agent stayed parked forever.
      // Resolve the prompt as a denial - that IS the interruption here.
      const denied = await denyPendingPermission(agentId, managed);
      if (denied !== "none") {
        if (stop) noteTurnStopped(managed, true);
        // "failed" means the backend never accepted the denial, so it may still
        // be inside canUseTool: the agent is not actually unparked, and hiding
        // our own pointer is not a stop. Only tearing the session down really
        // ends that call. There is no pendingTurn here, so the main path's
        // replacement never runs - it has to happen here or not at all.
        if (denied === "failed") {
          try {
            const autoSessionId = resumeIdOrDrop(agentId, managed);
            await managed.sessionManager.replaceWith(managed, autoSessionId);
          } catch (err) {
            addLogEntry(
              agentId,
              "error",
              msg("systemEntries.interruptHandlerFailed", {
                error: errorText(err),
              }),
            );
            sessionStartFailed(agentId, err);
            return {
              ok: false,
              status: 500,
              code: "abort_failed",
              message:
                "The pending permission request could not be resolved and the agent's backend could not be restarted.",
            };
          }
        }
        updateState(agentId, "waiting_for_response");
        // Same truthfulness rule as the main path: only "denied" and "gone"
        // mean the backend actually took the denial. A "failed" one got here
        // by having its session torn down instead, and the entry has to say so.
        addLogEntry(
          agentId,
          "system",
          denied === "failed"
            ? msg("systemEntries.interruptedPermissionRestarted")
            : msg("systemEntries.interruptedPermissionDenied"),
        );
        return { ok: true };
      }
      if (
        managed.info.state === "thinking" ||
        managed.info.state === "tool_executing"
      ) {
        if (stop) noteTurnStopped(managed, true);
        updateState(agentId, "waiting_for_response");
        addLogEntry(agentId, "system", msg("systemEntries.interrupted"));
        return { ok: true };
      }
      // Genuinely nothing to interrupt: no turn, no prompt, not busy. Reported
      // instead of absorbed - an operator who runs Stop on a wedged agent and
      // gets a 204 reasonably concludes the agent was unstuck.
      return {
        ok: false,
        status: 409,
        code: "nothing_to_abort",
        message:
          "The agent is not running a turn, so there is nothing to stop.",
      };
    }
    // Re-entry guard: a second Stop while the first is still in flight just
    // waits for it instead of starting another abort that would reassign
    // abortPromise and stack abortDone closures. It reports the first Stop's
    // outcome: it stopped nothing on its own.
    if (
      managed.sessionManager.aborting &&
      managed.sessionManager.abortPromise
    ) {
      return await managed.sessionManager.abortPromise;
    }
    managed.sessionManager.aborting = true;
    // A Stop ends the turn on purpose: what it accepted is not sent again
    // when the engine did not save it. Earlier sends stay for the reconcile
    // (server/unsaved-delivery.ts), and so does a send that Send now or a
    // move cuts: an engine that was still starting never saved it.
    if (stop && removeStoppedSend(managed)) persistQueueState(agentId, managed);
    if (stop) noteTurnStopped(managed, true);
    let abortDone!: (result: AbortResult) => void;
    managed.sessionManager.abortPromise = new Promise<AbortResult>((res) => {
      abortDone = res;
    });
    // What a joining Stop reports if the catch below throws: the same 500 the
    // route executor renders for this call's own throw (fail(500, "internal")).
    let outcome: AbortResult = {
      ok: false,
      status: 500,
      code: "internal",
      message: "internal",
    };

    // Flip UI state and log the interrupt up front so the agent appears to
    // stop immediately. From the user's perspective the agent stops on Ctrl+C,
    // matching the Claude Code interactive behavior. The hot path keeps the
    // session alive so no drain is needed; the slow path drains while
    // the consumer suppresses events from the dying session.
    updateState(agentId, "waiting_for_response");
    // A turn parked at a permission prompt still owns a pendingTurn (the SDK is
    // inside canUseTool waiting for an answer), so this is the ordinary path for
    // a prompt-parked agent. Resolve the prompt as a denial BEFORE the abort
    // machinery below: the hot path leaves the session alive, so a prompt left
    // pending here would survive the Stop and keep the agent parked.
    const deniedPrompt = await denyPendingPermission(agentId, managed);
    // Only claim the denial landed when it actually did. A "failed" denial gets
    // its sentence AFTER the replacement below, because until that runs we do
    // not know whether the prompt was ended at all.
    addLogEntry(
      agentId,
      "system",
      deniedPrompt === "denied" || deniedPrompt === "gone"
        ? msg("systemEntries.interruptedPermissionDenied")
        : msg("systemEntries.interrupted"),
    );

    try {
      let needsReplace = !(
        managed.sessionManager.session &&
        managed.sessionManager.session.canAbortInPlace()
      );
      // A denial the backend refused leaves it possibly still inside
      // canUseTool. The hot path would keep that session alive, so force the
      // replacement: tearing the session down is the only thing that reliably
      // ends the call. No-op for Claude, which always needs a replacement.
      if (deniedPrompt === "failed") needsReplace = true;
      // The hot path waits for the owned turn's end; an engine turn has none
      // to wait for, so the replacement ends it.
      if (stopsEngineTurn) needsReplace = true;

      if (!needsReplace) {
        // Hot path (Codex with an active turn): send turn/interrupt and let
        // the natural turn_completed (status="interrupted") flow through the
        // consumer. The session stays alive - no subprocess kill, no respawn,
        // no .jsonl drain. Saves the ~1-2s replaceSession latency per abort.
        const result = await tryHotAbort(agentId, managed);
        if (result === "timeout") {
          addLogEntry(
            agentId,
            "system",
            msg("systemEntries.codexInterruptFallback"),
          );
          needsReplace = true;
        } else if (result === "session_died") {
          // Subprocess exit during the wait - processNormalizedEvent already
          // logged the failure and flipped state to "error". Replace below.
          needsReplace = true;
        }
      }

      if (needsReplace) {
        // Apply auto-resume policy at the point of replace, against the
        // freshest managed.sessionManager.sessionId - the hot-abort path can race with
        // session-died events that leave sessionId stale.
        const autoSessionId = resumeIdOrDrop(agentId, managed);
        await managed.sessionManager.replaceWith(managed, autoSessionId);
        // If we got here via a hot-abort failure, processNormalizedEvent
        // flipped state to "error" - restore waiting_for_response so the
        // agent is usable again.
        if (managed.info.state === "error") {
          updateState(agentId, "waiting_for_response");
        }
      }
      // The replacement above is what ended a prompt the backend refused to
      // deny, so this is the point where that outcome is known and truthful.
      if (deniedPrompt === "failed") {
        addLogEntry(
          agentId,
          "system",
          msg("systemEntries.interruptedPermissionRestarted"),
        );
      }
      outcome = { ok: true };
      return outcome;
    } catch (err) {
      addLogEntry(
        agentId,
        "error",
        msg("systemEntries.interruptHandlerFailed", {
          error: errorText(err),
        }),
      );
      sessionStartFailed(agentId, err);
      // A refused denial AND a failed replacement means neither route ended the
      // prompt: the backend may still be inside canUseTool. Same honest 500 the
      // no-pendingTurn branch returns, for the same reason.
      if (deniedPrompt === "failed") {
        outcome = {
          ok: false,
          status: 500,
          code: "abort_failed",
          message:
            "The pending permission request could not be resolved and the agent's backend could not be restarted.",
        };
        return outcome;
      }
      // Otherwise the token bump already cancelled a pre-send turn, and a
      // replacement that failed in its drain or install had already rejected
      // the pendingTurn in its teardown; the failure is logged above.
      // Reporting a refusal here would tell the caller nothing was stopped.
      // A replacement whose build threw never reached the teardown: the old
      // session stays bound and its pendingTurn open (replaceWith's contract),
      // with the desk in error.
      outcome = { ok: true };
      return outcome;
    } finally {
      managed.sessionManager.aborting = false;
      managed.sessionManager.abortPromise = null;
      // A replacement ends the turn with no turn_completed: messages that
      // waited on a usage limit may have nothing left that goes on.
      if (agents.get(agentId) === managed) deliveries.check(agentId);
      abortDone(outcome);
    }
  }

  // An abort an agent asked for (agents.abort with an agent token). It shares
  // the steer window, because the limit protects the receiver's ability to
  // finish a turn whatever the interruption is called. Only a stop that
  // stopped something counts.
  //
  // The note is armed BEFORE the abort. Today a late arm would also land: every
  // turn starter (flushQueue, sendMessage) awaits abortPromise, which settles
  // in abort()'s finally one microtask before abort() returns, and then reads
  // the slot only after a further await in runAgentTurn. Arming first keeps the
  // note independent of that microtask order.
  async function abortByAgent(agentId: string): Promise<AbortResult> {
    const managed = agents.get(agentId);
    if (!managed) return abort(agentId);
    // A stop is already in flight (abort() sets this synchronously): join it.
    // The call stops nothing new, so it spends no slot, and the notice stays as
    // the caller who started that stop left it - none after a member's stop.
    if (managed.sessionManager.aborting && managed.sessionManager.abortPromise)
      return abort(agentId);
    if (steerRateLimited(managed))
      return {
        ok: false,
        status: 429,
        code: "rate_limited",
        message:
          "This agent was interrupted too often in the last minute. Try again later.",
      };
    const stamp = Date.now();
    managed.recentSteers.push(stamp);
    const arm = pushStopArm(managed, AGENT_STOP_NOTE);
    // A send the engine did not take ran no turn, so there is nothing to note.
    const noTurn = sendToCut(managed) !== null;
    const result = await abort(agentId);
    settleStopArm(managed, arm, result.ok && !noTurn);
    if (!result.ok) {
      const i = managed.recentSteers.indexOf(stamp);
      if (i >= 0) managed.recentSteers.splice(i, 1);
    }
    return result;
  }

  // Returns "ok" if codex acked turn/interrupt and emitted turn_completed
  // (status="interrupted") within the timeout; "timeout" if the wait expired;
  // "session_died" if the subprocess exited mid-interrupt (synthetic
  // turn_completed{failed} routed through the error path and flipped state).
  async function tryHotAbort(
    agentId: string,
    managed: ManagedAgent,
  ): Promise<"ok" | "timeout" | "session_died"> {
    // Race the RPC + wrap-and-wake against a timeout. The RPC itself can in
    // principle hang (a misbehaving codex that acks neither the request nor
    // the eventual turn_completed); covering both in the race means a single
    // timer protects the whole hot path.
    const inFlight = (async () => {
      // No permission cleanup here: abort() denied the open and waiting
      // requests before this ran, and SessionManager.consume drops every
      // approval_request while `aborting` is set.
      await managed.sessionManager.session!.abort();
      // Attach to the in-flight turn's promise (snapshot once) so abortPromise
      // doesn't resolve before pendingTurn settles - otherwise a follow-up
      // createTurnDeferred would supersede the original turn with a
      // "Superseded" error. Mirrors flushQueue's in-flight-turn wait; never
      // replace the record with a wrapper (lost-wakeup hole).
      const pending = managed.sessionManager.pendingTurn;
      if (!pending) return;
      await pending.promise.catch(() => {});
    })();

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<"timeout">((res) => {
        timer = setTimeout(() => res("timeout"), HOT_ABORT_TIMEOUT_MS);
      });
      const result = await Promise.race([
        inFlight.then(() => "settled" as const),
        timeout,
      ]);
      if (result === "timeout") return "timeout";
    } finally {
      if (timer) clearTimeout(timer);
    }

    // pendingTurn settled. Distinguish clean interrupt (state still
    // waiting_for_response from the early flip above) from subprocess-death
    // recovery (processNormalizedEvent's error path set state="error").
    return managed.info.state === "error" ? "session_died" : "ok";
  }

  const endingKills = createEndingKills();

  async function kill(agentId: string) {
    const managed = agents.get(agentId);
    if (!managed) return;
    // Stamp the history entry with killedAt + final state BEFORE removing
    // the agent from the live map. After deletion, updateAgentHistory skips
    // this entry (loop is over live agents only), so this write is the
    // authoritative kill-time snapshot.
    const killedSummary = buildKilledAgentSummary(agentId, managed);
    {
      const room = liveAgentRoom(managed.info);
      if (room) {
        const history = loadAgentHistory();
        history[agentId] = {
          name: managed.info.name,
          lastRoomId: room.id,
          lastRoomName: room.name,
          killedAt: Date.now(),
          cwd: managed.info.cwd,
          outfit: managed.info.outfit,
          permissionMode: managed.info.permissionMode,
          modelFamily: managed.info.modelFamily,
          effort: managed.info.effort,
          agentType: managed.info.agentType,
          codexSandbox: managed.info.codexSandbox,
          ...(managed.info.officeFreeModel
            ? { officeFreeModel: managed.info.officeFreeModel }
            : {}),
          lastSessionId: managed.sessionManager.sessionId,
          topic: managed.info.topic,
          customInstructions: managed.info.customInstructions,
          userId: managed.info.userId,
          manager: managed.info.manager,
          // Snapshot privilege so a kill→revive round-trip restores it (this
          // kill-time entry is authoritative - updateAgentHistory skips killed
          // agents, and revive reads entry.privileged).
          privileged: managed.info.privileged ?? false,
          ...accessFields(managed.info),
          ...spawnTreeFields(managed.info),
          ...persistedAgentSettings(managed.info),
        };
        saveAgentHistory(history);
      }
    }
    // The backend's close() (in sessionManager.kill below) resolves any
    // in-flight SDK approval with deny; clearing pendingPermission here just
    // drops the orchestrator's pointer so the next message path doesn't think
    // an approval is pending.
    cancelPermissionRequests(
      agentId,
      managed,
      "canceled",
      msg("systemEntries.permissionOutcome.agentKilled"),
    );
    // Cancels the turn (a pre-send turn too, through the cancel token),
    // closes the process and leaves the slot dead, so a swap that drains
    // meanwhile closes its replacement instead of installing it.
    const oldConsumer = managed.sessionManager.kill(managed);
    // Remove from the map so the consumer's outer `agents.has(agentId)` guard exits.
    agents.delete(agentId);
    const endKill = endingKills.begin(agentId);
    let keyFilesGone: Promise<void> | undefined;
    try {
      // Its terminal, command runs and calls on its host, and then what its
      // earlier commands left there. A later move or switch waits for both.
      const killedAt = bootTicksNow();
      const ended = hostWork.endCurrent(agentId).catch((err: unknown) => {
        console.error(`[kill] ${agentId}:`, errMessage(err));
      });
      const { userId } = managed.info;
      hostWork.track(
        agentId,
        leftCommandsWork(
          { host: hostFor(userId), owners: [agentId], startedBefore: killedAt },
          ended,
        ),
        userId,
      );
      forgetMemberProjectSkills(agentId);
      forgetHeardFrom(agentId);
      deliveries.removed(agentId, logRefsOf(managed.messageQueue), "killed");
      deliveries.killed(agentId);
      dropLimitResume(agentId, managed);
      dropSettledChoiceInteractions(agentId);
      userSendDedupe.forgetAgent(agentId);
      stopConnectorRereads(agentId);
      connectorReadChains.delete(agentId);
      forgetClaudeEngineServers(agentId);
      // The agent left the live map; revoke its bearer token (mirrors the mint at
      // spawn/restore). A killed agent has no subprocess and no valid token.
      revokeAgentToken(agentId);
      officeState.kill(agentId);
      logCache.delete(agentId);
      // A killed agent's durable queue record must not replay into a future
      // revive.
      removeQueueRecord(agentId);
      forgetTurnRecord(agentId);
      if (oldConsumer) {
        // Bounded like closeAndDrainSession: a wedged stream must not park the
        // kill() caller forever (the same lost-wakeup hazard).
        await managed.sessionManager.drainConsumerBounded(oldConsumer);
      }
      killSidecar(managed);
      // Its key files (engine-env.ts); a revive writes them again.
      keyFilesGone = removeClaudeSessionFiles(() => hostFor(userId), agentId);
      // Carry the pre-removal roomId: the agent is already gone
      // from the live map, so the room-ACL audience must be computable from the
      // event itself, not a live lookup. Matches killedSummary.lastRoomId.
      emit({ type: "agent_removed", agentId, roomId: managed.info.roomId });
      if (killedSummary) {
        emit({ type: "killed_agent_added", agent: killedSummary });
      }
    } finally {
      // Not awaited: a runner that does not answer must not hold the caller.
      endKill(keyFilesGone);
    }
  }

  type ReviveRefusal = {
    ok: false;
    error: string;
    field?:
      | "name"
      | "desk"
      | "room"
      | "back_room"
      | "room_full"
      // Its engine cannot run at its manager's agent ceiling.
      | "ceiling"
      // The folder rules refuse its folder in the target room.
      | "folder"
      // The folder rules made no choice (a policy core failure): the
      // route answers a 500.
      | FolderFailure["failure"];
  };

  // Where a killed agent comes back, or why it cannot. revive() runs it before
  // its look at the folder and again after it, with `looked`: what the look
  // was made for (formal/lifecycle/Seats.tla, JOIN_CHECKS).
  function reviveTarget(
    agentId: string,
    roomId: string,
    requestedDesk: number | null | undefined,
    looked?: { entry: AgentHistoryEntry; home: string },
  ):
    | {
        ok: true;
        entry: AgentHistoryEntry;
        home: string;
        roomIdx: number;
        desk: number;
      }
    | ReviveRefusal {
    // 1. Must be currently killed (not in live map).
    if (agents.has(agentId)) {
      return { ok: false, error: "That agent is already alive." };
    }
    const history = loadAgentHistory();
    const entry = history[agentId];
    if (!entry) {
      return { ok: false, error: "Killed agent not found in history." };
    }
    if (memberClosed(entry.userId))
      return {
        ok: false,
        error: `${entry.name} cannot come back: its manager is being removed from the office.`,
      };
    // Legacy pre-revive entries have only name + lastRoom*. Missing fields
    // are defaulted below - agentType→claude, cwd→home, outfit→random - so
    // the member can recover the on-disk transcript. The fresh-fallback path
    // in restoreOrReviveAgent kicks in when the SDK can't resume the legacy
    // session id (different project dir), and the log cache stays loaded
    // so the historical chat is visible against the fresh session.

    // The revived agent's manager's home (agent-folder.ts). A member whose OS
    // user is not ready has none.
    let home: string;
    try {
      home = agentHome(entry.userId);
    } catch (err) {
      return { ok: false, error: errMessage(err) };
    }
    // Revived, changed and killed again during the look: its folder and its
    // last room, which the route checked the caller for, may be others now.
    if (
      looked &&
      (home !== looked.home || !isDeepStrictEqual(entry, looked.entry))
    ) {
      return {
        ok: false,
        error: "That killed agent is not available to revive.",
      };
    }

    // 2. Original room must still exist (don't re-key a private-room
    // agent into an unrelated room).
    if (!officeState.rooms.some((r) => r.id === entry.lastRoomId)) {
      return { ok: false, error: "Agent's original room no longer exists." };
    }

    // 3. Target room must exist (ws handler ACL-gates the room id).
    const roomIdx = officeState.rooms.findIndex((r) => r.id === roomId);
    if (roomIdx < 0) {
      return { ok: false, error: "Target room not found.", field: "room" };
    }

    // 4. Desk free at command time (chip list may be stale across tabs). A
    // named desk that is taken stays an error: the member picked it, and it
    // must not silently become a back room seat.
    const taken = new Set(
      officeState
        .getAllAgents()
        .filter((a) => a.roomId === roomId)
        .map((a) => a.desk),
    );
    let desk: number;
    if (typeof requestedDesk === "number") {
      if (
        !isValidDesk(requestedDesk, officeState.rooms[roomIdx]) ||
        taken.has(requestedDesk)
      ) {
        return {
          ok: false,
          error: "That desk is no longer free.",
          field: "desk",
        };
      }
      desk = requestedDesk;
    } else {
      const room = officeState.rooms[roomIdx];
      // The lobby has front desks only: no desk there is the first free one.
      if (!hasBackRoom(room)) {
        let free = -1;
        for (let i = 0; i < roomSlotCount(room); i++) {
          if (!taken.has(i)) {
            free = i;
            break;
          }
        }
        if (free < 0) {
          return {
            ok: false,
            error: "The target room has no free desks.",
            field: "room_full",
          };
        }
        desk = free;
      } else {
        const seat = firstFreeBackSeat(taken);
        if (seat === null) {
          return {
            ok: false,
            error: BACK_ROOM_FULL_MESSAGE,
            field: "back_room",
          };
        }
        desk = seat;
      }
    }

    // 5. Name collision against LIVE agents only (history keeps dead names).
    const nameLower = entry.name.trim().toLowerCase();
    const collision = officeState
      .getAllAgents()
      .some((a) => a.name.toLowerCase() === nameLower);
    if (collision) {
      return {
        ok: false,
        error: `Name "${entry.name}" is already taken.`,
        field: "name",
      };
    }

    return { ok: true, entry, home, roomIdx, desk };
  }

  // Revive a previously-killed agent. Same id/outfit/config, rehydrated
  // from agent-history. Caller picks placement (target room + desk); the
  // original lastRoomId is used only as an ACL provenance check.
  //
  // Read-only validation runs first; on session failure we roll the
  // install back so the killed-agent chip stays available for retry.
  async function revive(
    agentId: string,
    roomId: string,
    // A front desk, or null / omitted for the first free back room seat. In
    // the lobby, omitted is its one desk.
    requestedDesk?: number | null,
  ): Promise<{ ok: true; agent: AgentInfo } | ReviveRefusal> {
    const first = reviveTarget(agentId, roomId, requestedDesk);
    if (!first.ok) return first;
    const { cwd: storedCwd, resumeFromSession } = await reviveFolder(
      agentId,
      first.entry,
      first.home,
    );
    // A kill of this agent that is still under way would tell the browsers
    // that the revived agent is gone, and remove the key files it writes.
    while (endingKills.of(agentId)) await endingKills.of(agentId);
    // The office can change during those waits: the checks again, and no await
    // from here to the join, so two revives started together see each other.
    const target = reviveTarget(agentId, roomId, requestedDesk, first);
    if (!target.ok) return target;
    const { entry, home, roomIdx, desk } = target;
    // Its member's own OS user can be off since the kill, and a new manager
    // got it with no look at the folder.
    const taken = officeFolderTaken(storedCwd, resolveAgentUserId(entry));
    const resolvedCwd = taken ? home : storedCwd;
    // A Codex or OpenCode conversation works in its old folder for good, so no
    // session of it starts: it hands off to a new one below.
    const startsOver =
      taken !== null && backendSessionHasFixedCwd(entry.agentType ?? "claude");

    const persisted: PersistedAgent = {
      id: agentId,
      name: entry.name,
      desk,
      cwd: resolvedCwd,
      // Legacy entries default to a fresh random outfit + Claude. Validators
      // inside restoreOrReviveAgent canonicalize modelFamily/effort/etc.
      outfit: entry.outfit ?? randomOutfit(),
      permissionMode: entry.permissionMode ?? "auto",
      modelFamily: entry.modelFamily,
      effort: entry.effort,
      agentType: entry.agentType ?? "claude",
      codexSandbox: entry.codexSandbox,
      ...(entry.officeFreeModel
        ? { officeFreeModel: entry.officeFreeModel }
        : {}),
      lastSessionId: resumeFromSession,
      topic: storedTopic(entry.topic),
      customInstructions: entry.customInstructions ?? null,
      userId: entry.userId,
      manager: entry.manager,
      privileged: entry.privileged ?? false,
      ...accessFields(entry),
      ...spawnTreeFields(entry),
      ...persistedAgentSettings(entry),
    };

    // An agent its manager's agent ceiling would hold below what its engine
    // runs: refused, so it never comes back above the ceiling.
    const userId = resolveAgentUserId(persisted);
    // Its session could not start before the move ends: refused here, with
    // that reason.
    if (memberSwitchRunning(userId))
      return {
        ok: false,
        error: `${entry.name} cannot come back now: its manager's agents are moving to another OS user. Try again when the move has ended.`,
      };
    const clamp = memberCeilingClamp({
      ...persisted,
      roomId,
      agentType: persisted.agentType ?? "claude",
      userId,
    });
    if (clamp.kind === "cannot") {
      const manager = userId ? getUserById(userId) : undefined;
      return {
        ok: false,
        error: `${entry.name} cannot come back: its engine and model cannot run at the highest agent level of ${manager?.name ?? "its manager"}'s permission pack.`,
        field: "ceiling",
      };
    }
    // The folder rules, in the target room at the stop after the clamp: an
    // agent never comes back where it breaks a share of its room's folder or
    // meets one, nor inside the office state.
    const folderRefusal = placementFolderRefusal(
      {
        id: agentId,
        name: entry.name,
        roomId,
        userId,
        access:
          clamp.kind === "move" ? clamp.grant.access : agentAccessOf(persisted),
      },
      resolvedCwd,
    );
    if (isFolderFailure(folderRefusal))
      return {
        ok: false,
        error: FOLDER_RULES_UNCHECKED,
        field: folderRefusal.failure,
      };
    if (folderRefusal) {
      return { ok: false, error: folderRefusal, field: "folder" };
    }

    const installResult = restoreOrReviveAgent({
      persisted,
      roomIdx,
      deskOverride: desk,
      emitAgentAdded: true,
      fallbackToFreshOnResumeFailure: true,
      lazy: startsOver,
    });

    if (!installResult.sessionOk) {
      // Rollback. agent_added wasn't emitted (helper gates on sessionOk),
      // so the agent_removed below is an idempotent no-op on clients.
      // Manual rollback avoids re-stamping killedAt - the chip retains
      // its original kill-time order.
      agents.delete(agentId);
      forgetMemberProjectSkills(agentId);
      dropSettledChoiceInteractions(agentId);
      // Revive failed and we're removing the just-installed agent; revoke the
      // token minted in restoreOrReviveAgent so a non-live agent has none.
      revokeAgentToken(agentId);
      for (const event of officeState.kill(agentId)) emit(event);
      logCache.delete(agentId);
      return {
        ok: false,
        error: `Failed to start session: ${installResult.sessionError ?? "unknown error"}`,
      };
    }

    const managed = agents.get(agentId);
    if (!managed) {
      return { ok: false, error: "Revive failed: agent did not install." };
    }

    // persistAll's live snapshot loop clears killedAt and updates lastRoom*
    // for us; no separate history write needed here.
    // lastRoomId on the removed event matches the add event's ACL filter.
    emit({
      type: "killed_agent_removed",
      agentId,
      lastRoomId: entry.lastRoomId,
    });
    persistAll();
    if (taken)
      await tellNewFolder(agentId, managed, {
        why: taken,
        from: storedCwd,
        to: resolvedCwd,
        follows: !startsOver,
      });

    return { ok: true, agent: managed.info };
  }

  async function newConversation(
    agentId: string,
    targetAgentType?: AgentBackendType,
    // Engine-switch only: the new engine's model/effort/permission/sandbox to
    // apply. Each is validated against the target engine; undefined falls back
    // to that engine's default. Ignored when no engine change happens.
    engineOverrides?: {
      modelFamily?: string;
      effort?: EffortLevel | null;
      permissionMode?: AgentInfo["permissionMode"];
      codexSandbox?: AgentInfo["codexSandbox"];
    },
    // `handoff` marks a handoff's reset (brief at the queue's head): the
    // fresh chat gets no line for the carried queue. `autoHandoff` marks a
    // reset the server's brief turn ran: an automatic one gives the fresh
    // conversation its notice, its member line and the loop guard; a member's
    // /handoff (`manual`) gets the handoff line only.
    // The fresh chat stays empty, as the empty-chat line with the resume
    // link needs, unless a line carries information: a handoff's line, or
    // `notice` (a manager transfer says who changed what).
    // `setting` arms a setting handoff (auto-handoff-design.md section 8):
    // the change's brief turn runs in the conversation this reset opens.
    opts?: {
      handoff?: boolean;
      autoHandoff?: AutoHandoffPhase;
      notice?: LogText;
      setting?: Omit<SettingHandoffRequest, "previousSessionId" | "cutTurn">;
      // The agent route's capture (handoffBody with no phase), carried into
      // the fresh chat (task d45313eb).
      carriedReply?: string | null;
    },
  ) {
    const managed = agents.get(agentId);
    if (!managed) return;
    // A swap holds the slot (a /resume pick, an edit): the reset waits for it
    // and runs against what it installed, so the pick cannot land after the
    // clear. With no swap running, nothing below yields before the drain.
    if (managed.sessionManager.swapping) {
      while (managed.sessionManager.swapping)
        await managed.sessionManager.swapSettled();
      if (agents.get(agentId) !== managed) return;
    }
    // Whether the change cuts a running turn of the conversation it ends (a
    // permission prompt waits inside one). A member's picker between turns
    // is no turn. The busy test of requestHandoff. A turn that a restart cut
    // and whose wake still waits counts: the change drops that wake.
    const state = managed.info.state;
    const turnCut =
      state === "thinking" ||
      state === "tool_executing" ||
      managed.sessionManager.pendingTurn !== null ||
      restartWakeWaits(agentId, managed);
    cancelChoiceInteraction(agentId);
    // A permission prompt of the session this reset closes has nothing left
    // to answer, and while it waits nothing flushes: the next conversation
    // would wait for a member's message. The outcome goes in the old chat.
    cancelPermissionRequests(
      agentId,
      managed,
      "canceled",
      msg("systemEntries.permissionOutcome.sessionChanged"),
    );
    managed.pendingResumeSessions = [];
    // The queue goes to the fresh session (task df2c820b). It is held aside,
    // in memory only (disk keeps it), until the old session is closed below:
    // the idle transition in this reset must not flush it into that session.
    dropBackendHold(managed);
    endUnsavedConversation(agentId, managed);
    const carried = carryQueue(agentId, managed, opts?.handoff);
    const heldQueue = managed.messageQueue.splice(0);
    // The automatic phase ends with the queue held aside: from here no flush
    // may start another brief turn in the old session.
    if (opts?.autoHandoff && managed.autoHandoffPhase === opts.autoHandoff)
      managed.autoHandoffPhase = null;
    // The conversation a setting handoff reads: the one this reset ends, or,
    // when that one was opened by a setting change and ran only its brief
    // turn, the one that change read. Taken before the reset clears both.
    const currentSessionId = managed.sessionManager.sessionId;
    const settingSource: { sessionId: string; cutTurn: boolean } | null =
      !opts?.setting
        ? null
        : (managed.settingHandoffSource ??
          (currentSessionId
            ? { sessionId: currentSessionId, cutTurn: turnCut }
            : null));
    // The reply the fresh chat opens with (task d45313eb): a handoff's reset
    // gets it from its phase or, for the agent route, from handoffBody. A
    // setting change takes it from the conversation it ends, or, as a second
    // change in the window, takes the one the first change carried.
    const carriedReply: string | null =
      opts?.carriedReply ??
      opts?.autoHandoff?.carriedReply ??
      (opts?.setting
        ? managed.settingHandoffSource
          ? (managed.settingHandoffSource.carriedReply ?? null)
          : captureCarriedReply(agentId, managed)
        : null);
    // A handoff, or a setting change that hands off, names the background
    // work its close ends (task bf027347), read before the close clears the
    // list. The member hears of it in the fresh chat's line, the agent in a
    // wake notice on the next turn. A setting handoff resets the chat again
    // after its brief turn: that reset names what the change ended too,
    // carried on the phase. A plain new conversation says nothing.
    const liveEnded = managed.info.backgroundTasks ?? [];
    const earlierEnded =
      opts?.autoHandoff?.kind === "setting"
        ? (opts.autoHandoff.endedBackground ?? [])
        : opts?.setting && managed.autoHandoffPhase?.kind === "setting"
          ? (managed.autoHandoffPhase.endedBackground ?? [])
          : [];
    const toldEnded =
      opts?.handoff || opts?.setting ? [...earlierEnded, ...liveEnded] : [];
    // The agent hears only of what it was not told: a setting handoff's
    // brief turn got the notice for the change's close.
    const noticeEnded = opts?.handoff ? liveEnded : toldEnded;
    let settingArmed = false;
    let drained: Promise<void>;
    try {
      persistCurrentSessionTopic(agentId, managed);

      // Switching engine always starts a fresh conversation. Cross-engine model/
      // effort/permission values aren't interchangeable (a Claude model slug is
      // meaningless to Codex and vice-versa), so reset to the target engine's
      // defaults rather than coercing the current values, and recompute
      // capabilities so UI affordances follow. The fresh session is stamped with
      // this config at its system_init.
      // An engine without the confinement of the agent's stop is never
      // switched to (the routes refuse it first).
      // Validate any provided override against the TARGET engine (undefined ->
      // that engine's default). Never coerce a source-engine value: e.g.
      // validateModelFamily(codex, "opus") would pass "opus" straight through.
      const resolved =
        targetAgentType && targetAgentType !== managed.info.agentType
          ? resolveAgentEngineSettings(
              targetAgentType,
              engineOverrides ?? {},
              limitedClaudeFamiliesForUserId(managed.info.userId),
            )
          : null;
      if (
        targetAgentType &&
        resolved &&
        engineRunsAccessHere(
          targetAgentType,
          agentAccessOf(managed.info),
          resolved.modelFamily || null,
        )
      ) {
        // A different engine means a different provider account, so the
        // allowance reading goes now - synchronously with the identity change,
        // which also orphans any read already in flight against the old one.
        resetSubscriptionUsage(managed);
        for (const event of officeState.updateAgent(agentId, {
          agentType: targetAgentType,
          ...resolved,
          capabilities: getBackend(targetAgentType).capabilities,
        }))
          emit(event);
        // The command list is per engine (CommandConfig.engines). The next
        // system_init would recompute it, but a released agent has no session
        // until its next message, so the menu would show the old engine's.
        managed.slashCommands = autocompleteCommands(targetAgentType);
        emit({
          type: "slash_commands",
          agentId,
          commands: managed.slashCommands,
          skills: managed.skills,
        });
      }

      // Release-on-clear: a blank conversation holds NO subprocess. The next
      // message wakes a fresh blank one via flushQueue's !session branch.
      //
      // ORDER IS LOAD-BEARING. Everything user-visible and every state reset
      // happens BEFORE the drain await, and NOTHING runs after it. A message that
      // arrives during closeAndDrainSession's drain wakes a fresh session
      // (flushQueue sees session===null) - so (1) sessionId must already be null
      // and the topic/log state already blanked, or that wake would resume the
      // just-cleared thread; and (2) no post-drain write may run, or it would
      // clobber the concurrent wake (e.g. stomp its waiting_for_response).
      summarizeEndedSession(agentId, managed.sessionManager.sessionId);
      managed.sessionManager.adoptSessionId(null);
      managed.releasedBackgroundTasks = null;
      // A tool call a release cut is in the old conversation: the fresh one's
      // next wake must not warn of it.
      managed.releaseCutTool = false;
      managed.topicGenToken++;
      setTopicState(agentId, null);
      // /clear and engine switches both land here: a blank conversation has no
      // fullness measurement. Runs before the drain await per the order contract
      // above, so a late sample from the old session self-discards on gen.
      resetContextUsage(managed);
      // Set after the reset, which clears them; before the drain, because the
      // held queue's flush may start during it.
      if (opts?.autoHandoff?.kind === "auto") {
        managed.autoHandoffOpened = true;
        managed.autoHandoffNotice = AUTO_HANDOFF_FRESH_NOTICE;
      }
      if (opts?.autoHandoff?.kind === "setting")
        managed.autoHandoffNotice = settingHandoffFreshNotice(
          opts.autoHandoff.setting,
        );
      if (carriedReply) managed.lastReplyNotice = lastReplyNotice(carriedReply);

      // Match /clear's behavior: wipe the chat. Without this, the timeline
      // continues across session boundaries and editing an old entry hits the
      // cross-session dead-end.
      resetChat(agentId, []);
      // officeState.resetTopic clears topic and fires persistAll via
      // onChange (capturing the null sessionId set above).
      for (const event of officeState.resetTopic(agentId)) emit(event);
      updateState(agentId, "idle");
      const freshLine =
        opts?.autoHandoff?.kind === "auto"
          ? autoHandoffLine(opts.autoHandoff, "done")
          : opts?.handoff
            ? msg("systemEntries.handedOff")
            : opts?.notice;
      const endedLine =
        toldEnded.length > 0
          ? backgroundEndedLine(
              toldEnded,
              "systemEntries.handoff.backgroundEnded",
            )
          : null;
      const lines = [freshLine, endedLine].filter((l): l is LogText => !!l);
      // The carried reply comes first, above the line that explains it.
      if (carriedReply)
        addLogEntry(agentId, "system", carriedReply, { carriedReply: true });
      if (lines.length > 0)
        addLogEntry(agentId, "system", joinLogText(lines, " "));
      // After resetContextUsage, which drops a wake notice.
      if (noticeEnded.length > 0)
        managed.wakeNotice = renderLogText(
          english,
          backgroundEndedLine(
            noticeEnded,
            "systemEntries.handoff.backgroundEnded",
          ),
        );
      if (!opts?.handoff) addQueueCarriedLine(agentId, managed, carried);
      // The menu leaves the old process's plugin list now; the next process
      // reports its own at init.
      managed.reportedPlugins = null;
      managed.reportedSkills = null;
      refreshSkillMenu(agentId);
      // Last statement: close the live session and drain its consumer, leaving the
      // agent dormant (info.dormant=true). Rejects any in-flight turn with
      // SessionSwappedError; the consumer's catch returns early on the stale
      // session so the rejected turn can't touch state after this resolves.
      drained = managed.sessionManager.closeAndDrainSession(managed, {
        reason: "fresh",
        swapReason: "carry",
      });
      // A setting change hands off (auto-handoff-design.md section 8): the
      // brief turn runs in the conversation this reset opens, on the new
      // settings. Armed after resetContextUsage, which clears the phase, and
      // after the close started: armed before it, the idle transition above
      // would start the brief turn in the session being closed. Armed before
      // the drain, so the held queue's flush starts the brief turn instead of
      // sending to the new conversation. An empty previous conversation has
      // nothing to carry, and an engine switch that did not happen is no
      // engine change.
      if (
        opts?.setting &&
        settingSource &&
        managed.info.capabilities.autoHandoff &&
        (opts.setting.change.kind !== "engine" ||
          managed.info.agentType === opts.setting.change.to)
      ) {
        managed.settingHandoffSource = { ...settingSource, carriedReply };
        managed.autoHandoffPhase = {
          briefStarted: false,
          carriedReply,
          kind: "setting",
          setting: {
            ...opts.setting,
            previousSessionId: settingSource.sessionId,
            cutTurn: settingSource.cutTurn,
          },
          ...(toldEnded.length > 0 ? { endedBackground: toldEnded } : {}),
        };
        settingArmed = true;
      }
    } finally {
      // Back at the head even if the reset threw, so that no later persist
      // writes the queue without these items.
      if (heldQueue.length > 0) managed.messageQueue.unshift(...heldQueue);
    }
    // The session is now null, so a flush wakes a fresh one: the held queue
    // is flushed during the drain, like any message that arrives in it. A
    // boundary claim of the closed session is stale, so its items are sent
    // again (at-least-once).
    if (heldQueue.length > 0) requestFlush(agentId, "carried queue");
    else if (settingArmed) requestFlush(agentId, "setting handoff");
    await drained;
  }

  // The reply a handoff carries into the fresh chat (task d45313eb), from the
  // chat as it is now. A busy agent's trailing tool step is passed over: it
  // is the call that hands off, or a step the change cuts.
  function captureCarriedReply(
    agentId: string,
    managed: ManagedAgent,
    skipEntryId?: string,
  ): string | null {
    const state = managed.info.state;
    const busy =
      state === "thinking" ||
      state === "tool_executing" ||
      managed.sessionManager.pendingTurn !== null;
    return captureLastReply(logCache.get(agentId) ?? [], {
      skipRunningTool: busy,
      ...(skipEntryId ? { skipEntryId } : {}),
    });
  }

  // ---- Queue across a conversation change (task df2c820b) -------------------
  //
  // No conversation change deletes queued messages (Nil, 2026-10-06): /clear,
  // new-conversation, the engine switch, resume to another session and
  // edit-fork carry the queue to the next session, as a handoff does.

  // Releases one hold of a conversation change. The last release flushes
  // what waited behind it.
  function releaseQueueHold(
    agentId: string,
    managed: ManagedAgent,
    hold: symbol,
  ): void {
    releaseHold(managed, hold);
    requestFlush(agentId, "queue hold release");
  }

  // The next message after a send failed for the backend: the queue goes out
  // again (and is held again if the backend still fails). A conversation
  // change carries the queue itself, so it calls dropBackendHold instead and
  // flushes nothing into the old session.
  function releaseBackendHold(agentId: string, managed: ManagedAgent): void {
    if (!hasBackendHold(managed)) return;
    dropBackendHold(managed);
    requestFlush(agentId, "backend hold release");
  }

  // The agent's account got a sign-in, or its keys changed. What waited for the
  // sign-in goes out, unless the engine knows that it is still signed out: not
  // each changed key is a sign-in.
  function signInChanged(agentId: string, managed: ManagedAgent): void {
    if (!managed.signInNeeded && !hasBackendHold(managed)) return;
    if (signedOutProvider(managed)) return;
    managed.signInNeeded = false;
    releaseBackendHold(agentId, managed);
  }

  // Marks the queue as carried, so the flush tells the agent it was written
  // for the context before the change, and drops what described the previous
  // session's turn. A handoff brief is not marked: it explains the change
  // itself. What continues a turn of the old conversation (continuesTurn) is
  // dropped, except at a handoff, whose fresh session goes on with that work.
  // Returns the count for the member's line.
  function carryQueue(
    agentId: string,
    managed: ManagedAgent,
    handoff = false,
  ): number {
    if (!handoff) dropQueuedContinues(agentId, managed);
    let count = 0;
    for (const m of managed.messageQueue) {
      if (m.handoff) continue;
      m.carried = true;
      // The change rewrites the chat, so the delivery writes the entry.
      delete m.echoed;
      delete m.queuedDuringBusyTurn;
      delete m.interruptCause;
      delete m.steer;
      count++;
    }
    if (count > 0) {
      emitQueueUpdate(agentId, managed);
      persistQueueState(agentId, managed);
    }
    return count;
  }

  function addQueueCarriedLine(
    agentId: string,
    managed: ManagedAgent,
    count: number,
  ): void {
    if (count === 0) return;
    addLogEntry(agentId, "system", msgN("systemEntries.queueCarried", count));
  }

  // Self-handoff: put `text` at the head of the agent's queue as a
  // self-addressed brief, THEN reset the session (newConversation with
  // keepQueue). The fresh session gets the brief first and then every message
  // that was queued for the old one (task 6f6e8ed7); the queue never leaves
  // memory or disk, so a failed or interrupted handoff loses nothing. The brief
  // is the fresh session's first turn UNLESS an unrelated inbound message races
  // in during the sub-second reset drain (the same swap-wake window every
  // session swap has - closeAndDrainSession's contract; full serialization is
  // 154e2c14), in which case the brief directly follows it. The check-and-set
  // below is synchronous (no await between), so it's atomic on the
  // single-threaded loop: only the first of N concurrent calls proceeds.
  async function handoff(
    agentId: string,
    text: string,
  ): Promise<EnqueueResult> {
    // A running brief turn holds the agent until its reset; a manual handoff
    // (the agent's own call included) would race it. Armed with no brief turn
    // yet, nothing runs: the caller's handoff replaces the automatic one.
    const managed = agents.get(agentId);
    if (managed?.autoHandoffPhase?.briefStarted)
      return { ok: false, error: "handoff_in_progress", status: 409 };
    if (managed) managed.autoHandoffPhase = null;
    return handoffBody(agentId, text);
  }

  // The handoff itself. The automatic path calls it directly with its phase,
  // so the guard above does not refuse it.
  async function handoffBody(
    agentId: string,
    text: string,
    auto?: AutoHandoffPhase,
  ): Promise<EnqueueResult> {
    if (!agents.has(agentId))
      return { ok: false, error: "agent not found", status: 404 };
    if (handoffInProgress.has(agentId))
      return { ok: false, error: "handoff_in_progress", status: 409 };
    handoffInProgress.add(agentId);
    try {
      // The brief turn is over. Background work that ended during it is
      // reported in a turn the engine starts right after it (Claude): wait
      // for that turn, as after an end with no owned turn. An end the turn
      // took between its own tool calls sets the flag too, and then no turn
      // follows: that costs the grace and one more brief turn.
      const before = agents.get(agentId);
      if (auto && before?.backgroundEndedInTurn) {
        before.backgroundEndedInTurn = false;
        awaitEngineTurn(agentId, before);
      }
      // A refused handoff must not wipe the session it would replace.
      await prepareEnqueue(agentId);
      const managed = agents.get(agentId);
      // getAgentDisplay gives the spoof-proof server-side sender.
      const self = getAgentDisplay(agentId);
      if (!managed || !self)
        return { ok: false, error: "agent not found", status: 404 };
      if (managed.info.state === "stopped")
        return { ok: false, error: "agent_stopped", status: 409 };
      const sender: QueuedMessage["sender"] = {
        kind: "agent",
        agentId,
        agentName: self.name,
        roomName: self.roomName,
      };
      const capRefusal = enqueueCapRefusal(managed, sender);
      if (capRefusal) return capRefusal;
      // After the brief turn the engine may run a turn of its own (background
      // work ended), or be about to: the close would cut it, and the brief
      // would not cover it. The handoff's brief turn runs again after it
      // (runAutoHandoff). Nothing below awaits before the close.
      if (
        auto &&
        (engineBusy(managed) || engineTurnAwaited(managed, Date.now()))
      )
        return { ok: false, error: "engine_turn", status: 409 };
      managed.lastActiveAt = Date.now();
      // No QUEUE_MAX check: the brief may exceed the cap by one, because a full
      // queue must not block the handoff that delivers it.
      const id = generateQueuedId(managed.messageQueue);
      const brief: QueuedMessage = {
        id,
        sender,
        text,
        handoff: true,
        queuedAt: Date.now(),
      };
      // Transactional, as in enqueueMessage: on a failed write the brief is
      // taken out again and the session is left as it was.
      managed.messageQueue.unshift(brief);
      try {
        persistQueueStateThrow(agentId, managed);
      } catch (err) {
        const at = managed.messageQueue.indexOf(brief);
        if (at !== -1) managed.messageQueue.splice(at, 1);
        console.error(
          `Failed to persist handoff brief for ${agentId}; rejecting the handoff:`,
          errMessage(err),
        );
        return { ok: false, error: "persist_failed", status: 500 };
      }
      emitQueueUpdate(agentId, managed);
      // The agent route's carried reply (task d45313eb): taken now, from a
      // turn that may still run the call that hands off. A phase took its
      // own at its brief turn's start.
      const carriedReply = auto
        ? undefined
        : captureCarriedReply(agentId, managed);
      await newConversation(agentId, undefined, undefined, {
        handoff: true,
        ...(auto ? { autoHandoff: auto } : {}),
        ...(carriedReply ? { carriedReply } : {}),
      });
      // The agent may have been killed during the drain, and its queue with it.
      if (!agents.has(agentId))
        return { ok: false, error: "agent not found", status: 404 };
      return { ok: true, queued: true, messageId: id };
    } finally {
      handoffInProgress.delete(agentId);
    }
  }

  // Switch the agent's mirror cwd to a session's stored cwd ahead of a resume, so
  // the resumed conversation runs in the directory it left off in. cwd is a
  // property of the session; the agent's cwd field is just the mirror. Validates
  // the stored cwd first and returns the previous cwd, whether a switch happened
  // (so the caller can roll back if the session fails to start), and whether the
  // stored cwd was present-but-invalid (so the caller can REPAIR the bad metadata
  // after a successful fallback resume - otherwise the invalid value is sticky and
  // every future resume repeats the same fallback). Legacy sessions with no stored
  // cwd leave the mirror untouched and the caller backfills via ensureSessionCwd.
  function applySessionCwdForResume(
    agentId: string,
    managed: ManagedAgent,
    sessionId: string,
  ): { prevCwd: string; switched: boolean; storedCwdInvalid: boolean } {
    const prevCwd = managed.info.cwd;
    const storedCwd = getSessionCwd(agentId, sessionId);
    if (!storedCwd || storedCwd === prevCwd)
      return { prevCwd, switched: false, storedCwdInvalid: false };
    let resolvedStored: string;
    try {
      // An isolated member's stored folder is absolute and is not statted
      // here, as the office: a turn that fails there gets the folder check
      // of member-folder-hint.ts (checkMemberFolder).
      resolvedStored = memberFolderHost(managed.info.userId)
        ? resolveAgentCwd(storedCwd, managed.info.userId)
        : validateCwd(storedCwd);
    } catch (err) {
      // Stored cwd is gone/invalid - resume in the current mirror cwd instead of
      // failing, and tell the user. createSession's own preflight still validates
      // cwd and (for Claude) the session file's presence.
      addLogEntry(
        agentId,
        "system",
        msg("systemEntries.resumeCwdUnavailable", {
          stored: storedCwd,
          error: errorText(err),
          previous: prevCwd,
        }),
      );
      return { prevCwd, switched: false, storedCwdInvalid: true };
    }
    // A folder the folder rules refuse, or one that the office user may not
    // use (office-folder-rule.ts), fails the resume, unlike a missing one
    // above, which resumes in the current folder: the conversation ran there,
    // and the agent may no longer work there (task 329974fe).
    const taken = officeFolderTaken(resolvedStored, managed.info.userId);
    const refusal = taken
      ? msg(
          taken === "foreign"
            ? "systemEntries.officeFolder.reasonForeign"
            : "systemEntries.officeFolder.reasonUnchecked",
        )
      : folderText(sessionFolderRefusal(managed.info, resolvedStored));
    if (refusal)
      throw new LocalizedError(
        msg("systemEntries.resumeFolderNotAllowed", {
          path: storedCwd,
          reason: refusal,
        }),
      );
    for (const event of officeState.updateAgent(agentId, {
      cwd: resolvedStored,
    }))
      emit(event);
    return { prevCwd, switched: true, storedCwdInvalid: false };
  }

  // Record the cwd a session actually resumed in. Repairs a present-but-invalid
  // stored cwd (overwrite) so it isn't sticky; otherwise backfills a legacy/
  // missing value without clobbering or reordering an existing valid one.
  function recordResumedSessionCwd(
    agentId: string,
    sessionId: string,
    cwd: string,
    storedCwdInvalid: boolean,
  ) {
    if (storedCwdInvalid) {
      persistSessionCwd(agentId, sessionId, cwd);
    } else {
      ensureSessionCwd(agentId, sessionId, cwd);
    }
  }

  // Roll the mirror cwd back after a failed resume (pairs with
  // applySessionCwdForResume) so the agent isn't left pointing at a cwd for a
  // session that didn't actually resume.
  function rollbackSessionCwd(agentId: string, prevCwd: string) {
    for (const event of officeState.updateAgent(agentId, { cwd: prevCwd }))
      emit(event);
  }

  function currentEngine(managed: ManagedAgent): SessionEngineConfig {
    return {
      agentType: managed.info.agentType,
      modelFamily: managed.info.modelFamily,
      effort: managed.info.effort,
      permissionMode: managed.info.permissionMode,
      codexSandbox: managed.info.codexSandbox,
    };
  }

  // Record the agent's current engine config as the config of one session.
  function stampCurrentEngine(
    agentId: string,
    managed: ManagedAgent,
    sessionId: string,
  ) {
    stampSessionEngineConfig(agentId, sessionId, currentEngine(managed));
  }

  // Rebuilds a damaged session list. True when it did: the caller says so in
  // the chat (systemEntries.sessionListRebuilt). Call it before the agent's
  // engine changes: the sessions whose id does not tell their engine get the
  // agent's.
  function repairSessionList(managed: ManagedAgent): boolean {
    const { id } = managed.info;
    if (!recoverSessionsMap(id, managed.sessionManager.sessionId)) return false;
    backfillSessionEngineConfigs(id, currentEngine(managed));
    return true;
  }

  // The same, with the line in the chat.
  function repairSessionListAndSay(managed: ManagedAgent): boolean {
    if (!repairSessionList(managed)) return false;
    addLogEntry(
      managed.info.id,
      "system",
      msg("systemEntries.sessionListRebuilt"),
    );
    return true;
  }

  // repairSessionList for a switch to another conversation, which reads its
  // folder and engine from the list. The returned function adds the line, once:
  // after the replay, which would clear it, or when the switch failed.
  function repairSessionListForSwitch(managed: ManagedAgent): () => void {
    let rebuilt = repairSessionList(managed);
    return () => {
      if (!rebuilt) return;
      rebuilt = false;
      addLogEntry(
        managed.info.id,
        "system",
        msg("systemEntries.sessionListRebuilt"),
      );
    };
  }

  // Engine, model, and effort are properties of the session, mirroring cwd.
  // Permission posture belongs to the live agent record and is resolved for
  // the target engine below. Recomputes capabilities from the new backend so UI
  // affordances follow. Returns the prior config so the caller can roll back if
  // the resume fails. Legacy sessions with no stored engine (agentType
  // undefined) leave the agent untouched - a pre-feature agent only ever ran
  // the one engine it still has.
  function applySessionEngineForResume(
    agentId: string,
    managed: ManagedAgent,
    sessionId: string,
  ): { prevConfig: SessionEngineConfig | null; switched: boolean } {
    const stored = getSessionEngineConfig(agentId, sessionId);
    if (!stored || !stored.agentType)
      return { prevConfig: null, switched: false };
    const cur = managed.info;
    // The live agent record is the only source of permission posture. Session
    // stamps keep historical posture for transcript fidelity, but neither a
    // cross-engine resume nor its rollback may restore those old defaults.
    const resolved = resolveAgentEngineSettings(stored.agentType, {
      modelFamily: stored.modelFamily ?? cur.modelFamily,
      effort: stored.effort ?? cur.effort,
      permissionMode: cur.permissionMode,
      codexSandbox: cur.codexSandbox,
    });
    const same =
      stored.agentType === cur.agentType &&
      resolved.modelFamily === cur.modelFamily &&
      resolved.effort === cur.effort;
    if (same) return { prevConfig: null, switched: false };
    const prevConfig: SessionEngineConfig = {
      agentType: cur.agentType,
      modelFamily: cur.modelFamily,
      effort: cur.effort,
      permissionMode: cur.permissionMode,
      codexSandbox: cur.codexSandbox,
    };
    // Resuming a session recorded under the OTHER engine repoints the agent at
    // a different provider account. Same-engine resumes leave the account, and
    // the reading, alone.
    if (stored.agentType !== cur.agentType) resetSubscriptionUsage(managed);
    for (const event of officeState.updateAgent(agentId, {
      agentType: stored.agentType,
      ...resolved,
      capabilities: getBackend(stored.agentType).capabilities,
    }))
      emit(event);
    // A same-engine resume can change the model, and the headline usage
    // window with it.
    repickSubscriptionWindow(managed);
    return { prevConfig, switched: true };
  }

  // Roll the agent's engine config back after a failed resume (pairs with
  // applySessionEngineForResume) so a switch that didn't take doesn't leave the
  // agent pointing at the wrong backend.
  function rollbackSessionEngine(
    agentId: string,
    prevConfig: SessionEngineConfig,
  ) {
    // Rolling the engine back is another account-identity change: bump again
    // so a read issued during the failed switch can't land afterwards. The
    // reading itself repopulates on the next turn.
    const managed = agents.get(agentId);
    if (managed && managed.info.agentType !== prevConfig.agentType) {
      resetSubscriptionUsage(managed);
    }
    const resolved = resolveAgentEngineSettings(
      prevConfig.agentType,
      prevConfig,
    );
    for (const event of officeState.updateAgent(agentId, {
      agentType: prevConfig.agentType,
      ...resolved,
      capabilities: getBackend(prevConfig.agentType).capabilities,
    }))
      emit(event);
    if (managed) repickSubscriptionWindow(managed);
  }

  // An explicit resume of a session its backend no longer stores here: the
  // backend may still hold it in other storage (an OpenCode profile the
  // agent's owner used before task df0e7b51) and bring it back. Only a
  // session the agent owns: the search reaches other members' storage, and
  // the agent's own session list is the proof. Never throws; a session it
  // cannot bring back fails the resume as before.
  async function recoverOwnedSession(
    agentId: string,
    managed: ManagedAgent,
    sessionId: string,
  ): Promise<void> {
    const backend = getBackend(managed.info.agentType);
    const recover = backend.recoverStoredSession?.bind(backend);
    if (!recover) return;
    try {
      const owned =
        sessionId === managed.sessionManager.sessionId ||
        listAgentSessions(agentId).some(
          (session) => session.sessionId === sessionId,
        );
      if (!owned) return;
      const env = buildSessionEnv(managed, sessionId);
      const environmentKey = environmentSourceKeyForUserId(managed.info.userId);
      if (
        backend.inspectStoredSession(sessionId, {
          cwd: managed.info.cwd,
          env,
          environmentKey,
        }) !== "missing"
      )
        return;
      const recovered = await hostWork.run(agentId, "a resume", () =>
        recover(sessionId, {
          cwd: managed.info.cwd,
          env,
          environmentKey,
          environmentRevision: sessionEnvironmentRevision(managed),
          mcpServers: agentMcpServers(managed.info.userId),
          ...openCodeSkillInput(managed.info.agentType, managed.info.userId),
        }),
      );
      console.log(
        `[resume] agent ${agentId}: stored ${managed.info.agentType} session ${sessionId} is missing; ${recovered ? "brought it back from other storage" : "no other storage holds it"}`,
      );
    } catch (error) {
      console.error(
        `[resume] agent ${agentId}: could not look for session ${sessionId} in other storage: ${errMessage(error)}`,
      );
    }
  }

  // The recovery of an errored backend that a message or a /handoff starts.
  // Claimed synchronously: the state stays `error` until the resume ends, so
  // a second caller in the same tick joins this resume instead of starting
  // another against the same transcript.
  // Null: the errored agent's session was dropped (resumeIdOrDrop), so a
  // fresh one starts instead of a resume.
  function claimAutoResume(
    agentId: string,
    managed: ManagedAgent,
    sessionId: SafeId | null,
  ): void {
    if (managed.autoResumeInProgress) return;
    managed.autoResumeInProgress = true;
    const recovery =
      sessionId === null
        ? startFreshAfterError(agentId, managed)
        : resume(agentId, sessionId);
    void recovery.finally(() => {
      managed.autoResumeInProgress = false;
    });
  }

  // An agent whose session was dropped: a fresh session, then the move out of
  // error, which flushes the queue. With no session installed, the flush's
  // wake starts the fresh one. A stream that ended in its turn leaves a busy
  // state to the turn's caller (session-manager consume): with no live turn,
  // that state ends here too.
  async function startFreshAfterError(
    agentId: string,
    managed: ManagedAgent,
  ): Promise<void> {
    try {
      if (managed.sessionManager.session)
        await managed.sessionManager.replaceWith(managed, null);
      if (agents.get(agentId) !== managed) return;
      const { state } = managed.info;
      const busyWithNoTurn =
        (state === "thinking" || state === "tool_executing") &&
        !managed.sessionManager.pendingTurn &&
        !managed.sessionManager.turnIsLive(managed);
      if (state === "error" || busyWithNoTurn)
        updateState(agentId, "waiting_for_response");
    } catch (err) {
      addLogEntry(
        agentId,
        "error",
        msg("systemEntries.flushStartFailed", { error: errorText(err) }),
      );
      sessionStartFailed(agentId, err);
    }
  }

  async function resume(agentId: string, sessionId: SafeId) {
    const managed = agents.get(agentId);
    if (!managed) return;
    // A swap holds the slot: this resume starts after it (see newConversation).
    if (managed.sessionManager.swapping) {
      while (managed.sessionManager.swapping)
        await managed.sessionManager.swapSettled();
      if (agents.get(agentId) !== managed) return;
    }
    cancelChoiceInteraction(agentId);
    managed.pendingResumeSessions = [];
    persistCurrentSessionTopic(agentId, managed);
    // Captured before the swap: resuming a DIFFERENT session is a conversation
    // switch (reset below); re-resuming the current one continues it (fullness
    // is a property of the transcript, so the measurement stays valid).
    const prevResumeSessionId = managed.sessionManager.sessionId;
    // Switching to another session carries the queue to it. The hold keeps
    // the post-swap flush from sending it before the chat is replayed.
    const switchedSession = sessionId !== prevResumeSessionId;
    dropBackendHold(managed);
    const hold = switchedSession ? holdQueue(managed) : null;
    const sayListRebuilt = repairSessionListForSwitch(managed);

    try {
      // Before the folder and the engine below change.
      hostWork.assertSessionMayStart(agentId);
      // cwd is a property of the session: restore the cwd this session ran in
      // before spawning (transactional - rolled back below if the resume fails).
      const { prevCwd, switched, storedCwdInvalid } = applySessionCwdForResume(
        agentId,
        managed,
        sessionId,
      );
      // Engine is also a property of the session: restore it before createSession
      // so the right backend is used (and rolled back below if the resume fails).
      const engine = applySessionEngineForResume(agentId, managed, sessionId);
      // The resume's chat and state steps run inside the swap (its `after`),
      // like the /resume pick's.
      const steps: { failed?: { err: unknown } } = {};
      const resumeSteps = () => {
        if (sessionId !== prevResumeSessionId) {
          resetContextUsage(managed);
          summarizeEndedSession(agentId, prevResumeSessionId);
        }
        // Record the cwd we actually resumed in: backfill a legacy/missing value, or
        // repair a present-but-invalid one so it isn't sticky on future resumes.
        recordResumedSessionCwd(
          agentId,
          sessionId,
          managed.info.cwd,
          storedCwdInvalid,
        );
        managed.topicGenToken++;
        setTopicState(agentId, null);

        // Clear and replay resumed session's logs (walks fork ancestry for branched sessions)
        const history = loadLogWithAncestors(agentId, sessionId);
        resetChat(agentId, [...history]);

        // Restore the session's topic from sessions.json.
        const sessions = listAgentSessions(agentId);
        const sessionEntry = sessions.find((s) => s.sessionId === sessionId);
        const restoredTopic = sessionEntry?.topic ?? null;
        for (const event of officeState.updateAgent(agentId, {
          topic: restoredTopic,
        }))
          emit(event);

        // Queued messages across a resume, only after it succeeded:
        //   - SWITCHING to a different session carries them to it, marked so
        //     the agent knows they were written for the other conversation.
        //     The member's line comes after the replay, which would clear it.
        //   - RE-RESUMING THE CURRENT session is the documented dead-backend
        //     recovery. It is the same conversation, so the queue is exactly what
        //     the operator ran /resume to rescue, and it stays as it is. The
        //     error -> waiting_for_response transition below fires updateState's
        //     flush trigger and delivers it.
        const carried = switchedSession ? carryQueue(agentId, managed) : 0;
        updateState(agentId, "waiting_for_response");
        addLogEntry(
          agentId,
          "system",
          msg("systemEntries.resumedSession", {
            label: restoredTopic || sessionId.slice(0, 8) + "...",
          }),
        );
        // A session born under an earlier manager still runs on that member's
        // connections (a Claude session is pinned to its config directory). A
        // session of an agent that had no manager ran on the office's.
        const bornUnder = getSessionManager(agentId, sessionId)?.userId;
        if (bornUnder && bornUnder !== managed.info.userId)
          addLogEntry(
            agentId,
            "system",
            msg("systemEntries.sessionPreviousManager", {
              name:
                getUserById(bornUnder)?.name ??
                getSessionManager(agentId, sessionId)?.name ??
                bornUnder,
            }),
          );
        addQueueCarriedLine(agentId, managed, carried);
        sayListRebuilt();

        // No topic: fill it now, as the /resume two-step flow above does.
        maybeFillTopic(agentId, managed);
      };
      try {
        await recoverOwnedSession(agentId, managed, sessionId);
        await managed.sessionManager.replaceWith(
          managed,
          sessionId,
          switchedSession ? "carry" : undefined,
          {
            adopt: true,
            after: () => {
              try {
                resumeSteps();
              } catch (err) {
                steps.failed = { err };
              }
            },
          },
        );
      } catch (err) {
        if (switched) rollbackSessionCwd(agentId, prevCwd);
        if (engine.switched && engine.prevConfig)
          rollbackSessionEngine(agentId, engine.prevConfig);
        throw err;
      }
      if (steps.failed) throw steps.failed.err;
    } catch (err) {
      sayListRebuilt();
      addLogEntry(
        agentId,
        "error",
        msg("systemEntries.resumeFailed", {
          error: errorText(err),
        }),
      );
      sessionStartFailed(agentId, err);
    } finally {
      if (hold) releaseQueueHold(agentId, managed, hold);
    }
  }

  async function editMessage(
    agentId: string,
    logEntryId: string,
    newText: string,
    username?: string,
    device?: string,
    limits?: ApiTokenLimits,
  ) {
    const managed = agents.get(agentId);
    if (!managed) return;
    // A swap holds the slot (a /resume pick): the edit starts after it, against
    // the conversation it installed (see newConversation).
    if (managed.sessionManager.swapping) {
      while (managed.sessionManager.swapping)
        await managed.sessionManager.swapSettled();
      if (agents.get(agentId) !== managed) return;
    }
    // Every exit that ends the edit without the edited message in the log
    // goes through here. The error entry keeps the edited text, so the member
    // can put it back in the composer from the chat (FAILED_EDIT_TEXT_KEY).
    const failEdit = (content: LogText) =>
      addLogEntry(agentId, "error", content, {
        [FAILED_EDIT_TEXT_KEY]: newText,
      });
    if (managed.info.state !== "waiting_for_response") {
      failEdit(msg("systemEntries.editBusy"));
      return;
    }
    // Before any history read or fork: the edit could only fail at the
    // engine. Each attempt gets its own notice, as each send does.
    const signedOut = signedOutProvider(managed);
    if (signedOut) {
      managed.turnFlags.authNeeded = false;
      surfaceBackendNotConfigured(
        agentId,
        managed,
        new BackendSignedOutError(`${signedOut} is not signed in.`),
      );
      return;
    }

    const oldLogCache = [...(logCache.get(agentId) ?? [])];
    // Stashed for the rollback path: a failed fork restores the pre-edit
    // conversation, so it gets its fullness measurement back too (snapshots
    // are immutable-by-replacement, so holding the reference is safe).
    const oldContextUsage = managed.contextUsage;
    // Same for the fired-notice sets. Clone them: the fork's resetContextUsage
    // REPLACES the live sets with fresh ones, but a defensive copy keeps this
    // stash pristine regardless of aliasing.
    const oldFiredAgentThresholds = new Set(managed.firedAgentThresholds);
    const oldFiredUiThresholds = new Set(managed.firedUiThresholds);
    // The memory notice is conversation-scoped too, and a rollback restores the
    // SAME conversation - so an already-delivered notice must stay delivered.
    // Only the FLAG is stashed; resetContextUsage re-arms the slot from it.
    const oldMemoryNoticeFired = managed.memoryNoticeFired;
    const oldAutoHandoffPaused = managed.autoHandoffPaused;
    const oldAutoHandoffFailures = managed.autoHandoffFailures;
    const oldAutoHandoffWait = managed.autoHandoffWait;

    // Find target up front so the ephemeral short-circuit and the not-found
    // error can return before the fork pipeline runs.
    const targetEntry = oldLogCache.find((e) => e.id === logEntryId);
    if (!targetEntry || targetEntry.kind !== "user_message") {
      failEdit(msg("systemEntries.editNotFound"));
      return;
    }

    // Ephemeral entries (e.g., unknown / unsupported slash commands echoed via
    // command-handlers.ts's emitEphemeralLog path) never reached the backend
    // transcript, so there's no fork point. Rewrite the failed attempt by
    // trimming it + any trailing ephemeral siblings and re-dispatching through
    // sendMessage, which routes the corrected text back through the slash-
    // command pipeline so a fixed `/cmd` resolves to its handler. Refuse if
    // real turns or later user messages follow - the user can't selectively
    // rewrite without also discarding subsequent conversation.
    if (targetEntry.ephemeral) {
      // Multi-step flows (/resume, /model, /effort, permission prompts) leave
      // pending state on managed expecting the next user message as the pick.
      // Re-dispatching the edited text via sendMessage would be consumed by
      // that pending handler rather than treated as a replacement, silently
      // resuming a session / changing a model / answering a permission prompt.
      // Force the user to answer or cancel the pending flow first.
      if (inMultiStepFlow(managed)) {
        failEdit(msg("systemEntries.editPendingInteraction"));
        return;
      }
      const targetPos = oldLogCache.findIndex((e) => e.id === logEntryId);
      const afterTarget = oldLogCache.slice(targetPos + 1);
      const hasRealAfter = afterTarget.some((e) => !e.ephemeral);
      const hasUserAfter = afterTarget.some((e) => e.kind === "user_message");
      if (hasRealAfter || hasUserAfter) {
        failEdit(msg("systemEntries.editNotSent"));
        return;
      }
      // Before the trim, so a refused edit leaves the log as it was.
      if (slashCommandAreaRefused(limits, newText)) {
        failEdit(msg("systemEntries.editForbidden"));
        return;
      }
      resetChat(agentId, oldLogCache.slice(0, targetPos));
      await sendMessage(agentId, newText, username, device, undefined, {
        limits,
      });
      return;
    }

    // The fork pipeline below needs a backend session to fork from. Checked
    // here rather than at function entry so the ephemeral short-circuit above
    // can still fix a failed slash command in a session-less / first-message
    // state where sessionId is unset.
    if (!managed.sessionManager.sessionId) {
      failEdit(msg("systemEntries.editNoSession"));
      return;
    }

    // Editing forks the conversation, and the queue goes to the fork after the
    // edited message. The hold keeps every flush out until the edited turn has
    // begun; a failed fork leaves the queue with the restored session.
    dropBackendHold(managed);
    const hold = holdQueue(managed);

    const oldSessionId = managed.sessionManager.sessionId;
    persistCurrentSessionTopic(agentId, managed);
    const oldTopic = managed.info.topic;

    let send: UntakenSend | undefined;
    try {
      // 1. Get backend session messages and match by content + occurrence index.
      const backend = getBackend(managed.info.agentType);
      const editEnv =
        managed.info.agentType === "opencode"
          ? buildOpenCodeLaunchEnvironmentForUserId(managed.info.userId)
          : buildSessionEnv(managed);
      const sessionAccess = {
        cwd: managed.info.cwd,
        modelFamily: managed.info.modelFamily,
        permissionMode: managed.info.permissionMode,
        interactive: true,
        env: editEnv,
        environmentKey: environmentSourceKeyForUserId(managed.info.userId),
        environmentRevision: sessionEnvironmentRevision(managed),
        ...openCodeSkillInput(managed.info.agentType, managed.info.userId),
      };
      const backendMessages = await hostWork.run(agentId, "an edit", () =>
        backend.getSessionMessages(
          oldSessionId,
          managed.info.cwd,
          sessionAccess,
        ),
      );
      // Only the user messages of this backend session and its fork ancestry
      // count: the chat can still show entries of an earlier conversation
      // (ContextMenu "New conversation" does not clear logCache).
      // `metadata.sdkText` is the text the backend got for a skill-expanded
      // slash command, whose `content` is the raw command (e.g. "/grill").
      const logUsers: EditLogUser[] = loadLogWithAncestors(
        agentId,
        oldSessionId,
      )
        // A tool-boundary delivery reached the model as hook context, not as
        // a backend user message, so it has nothing to match and must not
        // shift the occurrence count of a message with the same text.
        .filter(
          (e) =>
            e.kind === "user_message" &&
            !e.ephemeral &&
            e.metadata?.delivery !== "tool_boundary",
        )
        .map((e) => ({ id: e.id, text: editLogUserText(e) }));

      // stripOutboundEnvelope recovers `sdkText` from any turn where a built-in
      // notice contributed a prefix block - the SDK records the wrapped
      // `${blocks}\n\nUser message:\n${sdkText}` form, but log entries only carry
      // `sdkText`. Without the strip, every edit on a turn that carried an
      // envelope block would fall through to the "could not locate" branch below.
      //
      // stripAttachmentNotices does the same for the other end of the message:
      // a turn that carried attachments records their notice block as a second
      // content block, which the backends flatten onto the user text with no
      // separator. Applied to EVERY candidate, not just when the
      // target entry has attachments, so that both sides of the occurrence count
      // key off the same plain user text - the log side ignores
      // attachments entirely, so a plain message and an attachment-bearing one
      // sharing the same text must normalize identically here.
      const backendUsers: EditBackendUser[] = [];
      backendMessages.forEach((m, index) => {
        if (m.role === "user")
          backendUsers.push({
            index,
            text: stripAttachmentNotices(stripOutboundEnvelope(m.text)),
          });
      });
      const location = locateEditTarget(backendUsers, logUsers, logEntryId);

      if (location.kind === "missing") {
        // Walk the agent's on-disk sessions to find which one owns the entry,
        // so the error tells the user where the message actually lives. The
        // chat can show entries from a session that isn't the current backend
        // session - e.g. ContextMenu "New conversation" doesn't clear logCache,
        // so the timeline continues across session boundaries.
        let ownerHint: LogText = "";
        try {
          for (const s of listAgentSessions(agentId)) {
            if (s.sessionId === oldSessionId) continue;
            if (
              loadLog(agentId, s.sessionId).some((e) => e.id === logEntryId)
            ) {
              const label = s.topic ?? s.sessionId.slice(0, 8) + "...";
              ownerHint = [
                " ",
                msg("systemEntries.editOtherSession", { label }),
              ];
              break;
            }
          }
        } catch {}
        failEdit(joinLogText([msg("systemEntries.editNotLocated"), ownerHint]));
        return;
      }
      // not_sent: the backend never recorded the target, so the branch keeps
      // the whole backend history. Backend messages before the fork point:
      const targetIdx =
        location.kind === "found" ? location.index : backendMessages.length;

      // 2. Ask the backend to fork before the edited message (null: keep the
      //    whole history). The backend
      //    decides whether this produces a real linked branch (kind: "fork",
      //    parent preserved on disk) or a fresh unrelated session (kind:
      //    "fresh", first-message edits on backends without empty-history fork
      //    support - Claude). Codex always returns "fork" (thread/fork
      //    preserves the parent even for first-message edits).
      const forkResult = await hostWork.run(agentId, "an edit", () =>
        backend.forkSessionBeforeMessage(
          oldSessionId,
          location.kind === "found" ? backendMessages[targetIdx].uuid : null,
          sessionAccess,
        ),
      );
      const isFreshSession = forkResult.kind === "fresh";
      const newSessionId =
        forkResult.kind === "fork" ? forkResult.sessionId : "";

      // 3. Persist fork metadata for the linked-branch case only. Fresh
      //    sessions have no historical relationship to the parent - linking
      //    them would mislead /resume's branched UI.
      if (forkResult.kind === "fork") {
        // If the edited entry lives in an ancestor's JSONL (not the current session's own),
        // point forkedFrom at that ancestor directly. This collapses the chain so
        // loadLogWithAncestors cuts at the right level.
        let forkFromSessionId = forkResult.forkedFromSessionId;
        const ownEntries = loadLog(agentId, forkFromSessionId);
        if (!ownEntries.some((e) => e.id === logEntryId)) {
          const sessMap = loadSessionsMap(agentId);
          let walk: string | undefined = sessMap[forkFromSessionId]?.forkedFrom;
          const visited = new Set<string>([forkFromSessionId]);
          while (walk && !visited.has(walk)) {
            visited.add(walk);
            const ancestorEntries = loadLog(agentId, walk);
            if (ancestorEntries.some((e) => e.id === logEntryId)) {
              forkFromSessionId = walk;
              break;
            }
            walk = sessMap[walk]?.forkedFrom;
          }
        }
        // The fork's usage starts at zero (session-usage.ts).
        persistSessionFork(
          agentId,
          newSessionId,
          forkFromSessionId,
          logEntryId,
          oldTopic,
          // Fork inherits the active session's cwd (cwd is per-session).
          managed.info.cwd,
        );
        if (managed.info.agentType === "claude") {
          ensureSessionClaudeConfigDir(
            agentId,
            newSessionId,
            claudeConfigRoot(editEnv),
          );
        }
        // Stamp the fork's inherited engine inline (a fork runs the parent's
        // engine, like cwd). The fork's own system_init would stamp it anyway,
        // but doing it here too closes the narrow window where the process dies
        // before that init: an un-tagged orphan fork resumed after a later engine
        // switch would dead-end on the wrong backend (same trap as legacy
        // sessions). managed.info holds the current engine at fork time.
        stampCurrentEngine(agentId, managed, newSessionId);
      }

      // 4. Create new session from fork (or fresh session for non-linked
      //    first-message edits), then close old. The swap adopts the fork as
      //    the conversation (null for a fresh session: its system_init sets
      //    the id, like newConversation), and steps 5-8 run inside it (its
      //    `after`), so a skill or a /clear that arrives during the drain
      //    lands after them.
      const steps: { failed?: { err: unknown } } = {};
      const forkSteps = () => {
        summarizeEndedSession(agentId, oldSessionId);
        const parentEntries: LogEntry[] = [];
        for (const entry of oldLogCache) {
          if (entry.id === logEntryId) break;
          parentEntries.push(entry);
        }
        managed.topicGenToken++;
        setTopicState(agentId, null);
        // A fork truncates the transcript, so the parent's fullness measurement
        // overstates the child's context. Reset; the first turn on the fork
        // repopulates it.
        resetContextUsage(managed);

        // 6. Clear UI and replay parent entries (not persisted - ancestors are loaded
        //    via loadLogWithAncestors on resume, avoiding log duplication on disk)
        resetChat(agentId, [...parentEntries]);

        // 7. Add system log entry at branch point
        addLogEntry(
          agentId,
          "system",
          msg("systemEntries.branchedFrom", {
            label: oldTopic || oldSessionId.slice(0, 8) + "...",
          }),
        );
        addQueueCarriedLine(agentId, managed, carryQueue(agentId, managed));

        // 8. Inherit parent's topic. The ↻ button relabels the fork.
        for (const event of officeState.updateAgent(agentId, {
          topic: oldTopic,
        }))
          emit(event);
      };
      await managed.sessionManager.replaceWith(
        managed,
        isFreshSession ? null : newSessionId,
        "carry",
        {
          adopt: true,
          after: () => {
            try {
              forkSteps();
            } catch (err) {
              steps.failed = { err };
            }
          },
        },
      );
      if (steps.failed) throw steps.failed.err;

      // 9. Send the edited message. The user_message log entry lands before
      // runAgentTurn so it is part of the visible timeline.
      //
      // The edit UI rewrites text only, so the original message's attachments
      // ride along to the replacement turn - dropping them
      // would silently strip the files the edited text is usually talking
      // about. Specs that no longer resolve on disk are skipped downstream by
      // resolveAttachmentNotices, same as on a fresh send.
      addLogEntry(
        agentId,
        "user_message",
        newText,
        buildUserMeta(username, device),
        targetEntry.attachments,
      );

      const editPrefix = formatPrefix({ username, device });
      const prefixedNew = editPrefix ? `${editPrefix}${newText}` : newText;
      managed.editTurnText = newText;
      send = openSend(managed);
      try {
        const turn = runAgentTurn({
          managed,
          send,
          sdkText: prefixedNew,
          attachments: targetEntry.attachments,
          memberIds: memberIdsOf(username),
          starter: "member",
          usageCapped: directInputCapped(username),
          usageCapUsername: username,
        });
        // runAgentTurn has called beginTurn, so the agent is busy and this
        // release does not flush: the queue follows at the edited turn's end.
        releaseQueueHold(agentId, managed, hold);
        await turn;
      } finally {
        delete managed.editTurnText;
      }
      // Topic mutation above + system/init persistAll on first-message edits
      // already covered the persisted state; nothing further changes during
      // the turn that needs an end-of-edit snapshot.
    } catch (err) {
      // runAgentTurn re-throws whatever the underlying turn threw and has
      // already cleaned up the pendingTurn deferred if session.send fell
      // before await turn. The rollback below still needs to restore the
      // pre-edit fork state for non-swap errors.
      // User aborted (or another explicit session swap) after the fork was
      // installed - the fork and its partial turn are a legitimate result,
      // not a failure. The triggering swap's own persistAll covered state.
      // An edited message the swap cut before the backend took it goes to
      // the next session through the queue.
      if (
        send &&
        requeueSwappedSend(
          agentId,
          err,
          {
            sender: { kind: "user", username, device },
            text: newText,
            attachments: targetEntry.attachments,
          },
          send,
        )
      )
        return;
      if (err instanceof SessionSwappedError) {
        return;
      }
      console.error(`Agent ${agentId} edit/fork error:`, errMessage(err));

      if (managed.sessionManager.sessionId !== oldSessionId) {
        // We switched to the fork - roll back to old session and restore UI
        let rollbackRestored = false;
        try {
          await managed.sessionManager.replaceWith(
            managed,
            oldSessionId,
            undefined,
            { adopt: true },
          );
          rollbackRestored = true;
        } catch {
          // Can't restore session - the generic-error path below sets state to
          // "error" which surfaces the broken session. The BackendNotConfigured
          // path goes to "idle" regardless (friendlier UX over a rare edge
          // case where both rollback fails AND the backend is unconfigured).
        }

        // Restore the old log cache and UI. rollback: this clear restores the
        // PRIOR timeline (the fork failed), so it is not a conversation
        // boundary - clients must keep transient cues like the unread dot.
        resetChat(agentId, oldLogCache, { rollback: true });

        for (const event of officeState.updateAgent(agentId, {
          topic: oldTopic,
        }))
          emit(event);

        // Fullness measurement: restore the parent's snapshot + fired-notice
        // sets ONLY when the parent session was actually reinstalled
        // (managed.sessionManager.sessionId back to oldSessionId). If rollback failed, the
        // session still points at the fork (broken or not), so the parent
        // measurement would mislabel it - clear it instead. Either way the gen
        // bump inside discards any in-flight sample from the abandoned fork.
        resetContextUsage(
          managed,
          rollbackRestored
            ? {
                snapshot: oldContextUsage,
                fired: oldFiredAgentThresholds,
                firedUi: oldFiredUiThresholds,
                memoryFired: oldMemoryNoticeFired,
                autoHandoffPaused: oldAutoHandoffPaused,
                autoHandoffFailures: oldAutoHandoffFailures,
                autoHandoffWait: oldAutoHandoffWait,
              }
            : null,
        );
      }

      if (err instanceof UsageCapError) {
        // The rollback above restored the pre-edit conversation.
        failEdit(usageCapText(err));
        updateState(agentId, "waiting_for_response");
        return;
      }
      const branchFailed = msg("systemEntries.branchFailed", {
        error: errorText(err),
      });
      if (err instanceof BackendNotConfiguredError) {
        // Rollback above already restored the pre-edit state; surface the
        // setup-required message calmly so the desk doesn't go red over a
        // misconfigured backend.
        failEdit(branchFailed);
        surfaceBackendNotConfigured(agentId, managed, err);
        return;
      }
      failEdit(branchFailed);
      sessionStartFailed(agentId, err);
    } finally {
      if (send) closeSend(agentId, managed, send);
      // Every exit before the edited turn began (a failed history read or
      // fork, a rollback) releases here; a second release is a no-op.
      releaseQueueHold(agentId, managed, hold);
    }
  }

  // A typed topic. A blank one clears the topic, and the next message fills
  // it again.
  function setTopic(agentId: string, topic: string) {
    const managed = agents.get(agentId);
    if (!managed) return;
    // Invalidate any in-flight generateTopic so its delayed LLM result doesn't
    // overwrite the user's manual choice. The flag goes with it: the dropped
    // call leaves it alone.
    managed.topicGenToken++;
    setTopicState(agentId, null);
    // One line: the header editor has no line breaks.
    const trimmed = topic.replace(/\s+/g, " ").trim();
    const events =
      trimmed === ""
        ? officeState.resetTopic(agentId)
        : officeState.setTopic(agentId, trimmed);
    for (const event of events) emit(event);
    // Persist to sessions.json so the resume list shows the typed topic, on
    // the conversation whose chat is on screen.
    const chatSessionId = managed.sessionManager.chatSessionId;
    if (chatSessionId) {
      persistSessionTopic(agentId, chatSessionId, managed.info.topic);
    }
    updateManifest();
  }

  function resetTopic(agentId: string) {
    const managed = agents.get(agentId);
    if (!managed) return;
    void generateTopic(agentId, { manual: true }); // fire-and-forget
  }

  const terminalDeps: TerminalDeps = {
    hostWork,
    // The terminal starts from the agent host's environment (the member's
    // own host for an isolated member), so a split office never copies the
    // server's own environment into the shell.
    buildEnvForUserId: (userId) => buildEnvForUserId(userId),
    getAgent: (agentId) => agents.get(agentId),
    emit: (event) => emit(event),
    recordTerminals: () => loadRecordTerminals(),
  };

  function openTerminal(agentId: string, actor?: AuditActor): boolean {
    return openTerminalImpl(agentId, terminalDeps, actor);
  }

  // An ask's command, run for the member who tapped Run (task c3b91695):
  // the terminal panel's shell, environment and cwd, no terminal.
  async function runAskCommand(
    agentId: string,
    command: string,
  ): Promise<{ done: Promise<AskRunResult> }> {
    const managed = agents.get(agentId);
    if (!managed) throw new Error("no such agent");
    hostWork.assertMayStart(agentId);
    const { shell, env } = terminalEnv(managed, terminalDeps);
    const host = hostFor(managed.info.userId);
    // No await before the track: startAskRunOn spawns in this step.
    const { run, work } = startAskRunOn(host, "a command run", {
      command,
      cwd: managed.info.cwd,
      env: { ...env, TERM: "dumb" },
      shell,
    });
    hostWork.track(agentId, work);
    return run;
  }

  function getTerminalBuffer(agentId: string): string | null {
    return getTerminalBufferImpl(agentId, terminalDeps);
  }

  function readTerminal(agentId: string) {
    return readTerminalImpl(agentId, terminalDeps);
  }

  function terminalInput(agentId: string, data: string, actor?: AuditActor) {
    terminalInputImpl(agentId, data, terminalDeps, actor);
  }

  function terminalResize(
    agentId: string,
    cols: number,
    rows: number,
    actor?: AuditActor,
  ) {
    terminalResizeImpl(agentId, cols, rows, terminalDeps, actor);
  }

  function closeTerminal(agentId: string, actor?: AuditActor) {
    closeTerminalImpl(agentId, terminalDeps, actor);
  }

  function restartTerminal(agentId: string, actor?: AuditActor): boolean {
    return restartTerminalImpl(agentId, terminalDeps, actor);
  }

  function terminalStatus(agentId: string) {
    terminalStatusImpl(agentId, terminalDeps);
  }

  // Test-only seam (projection/ACL net). Seed a fake PTY sidecar + buffered
  // output so the terminal_open buffered-replay path can be exercised without a
  // real shell. FakeBackend has no PTY. This sets the exact "already running" state
  // openTerminal early-returns on, so the REAL openTerminal (no spawn) and the
  // REAL getTerminalBuffer run against it. Throws on an unknown agent so a test
  // can't silently seed nothing. Never called in production; exposed only as
  // `_testSeedTerminalBuffer`, not part of the production terminal API.
  function _testSeedTerminalBuffer(agentId: string, buffer: string): boolean {
    const managed = agents.get(agentId);
    if (!managed) {
      throw new Error(`_testSeedTerminalBuffer: unknown agent ${agentId}`);
    }
    // Only the truthiness of ptySidecar is read on the replay path; cleanup
    // paths tolerate a missing stdin and only ever call kill().
    managed.ptySidecar = {
      kill() {
        /* test stub: no real PTY process to signal */
      },
    } as unknown as import("./agent-host.ts").AgentProcess;
    managed.ptyBuffer = buffer;
    return true;
  }

  // Test-only: override the bounded-drain timeout (see CONSUMER_DRAIN_TIMEOUT_MS).
  // Returns the previous value so a test can restore it in afterEach.
  function _testSetConsumerDrainTimeout(ms: number): number {
    const prev = consumerDrainTimeoutMs;
    consumerDrainTimeoutMs = ms;
    return prev;
  }

  // Test-only: hold both abort guards without starting a real replacement.
  function _testSetAbortInProgress(agentId: string, blocked: boolean) {
    const managed = agents.get(agentId);
    if (!managed) return;
    managed.sessionManager.aborting = blocked;
    managed.sessionManager.abortPromise = blocked
      ? Promise.resolve({ ok: true })
      : null;
  }

  // Test-only: how many flushes reached the automatic-handoff gate.
  function _testAutoHandoffGateHits(agentId: string): number {
    return autoHandoffGateHits.get(agentId) ?? 0;
  }

  // Test-only: how many flushes started for this agent.
  function _testFlushRuns(agentId: string): number {
    return flushRuns.get(agentId) ?? 0;
  }

  // Test-only: put a hold on the queue, as a conversation change does, and
  // get back its release.
  function _testHoldQueue(agentId: string): () => void {
    const managed = agents.get(agentId);
    if (!managed) throw new Error(`no agent ${agentId}`);
    const hold = holdQueue(managed);
    return () => releaseQueueHold(agentId, managed, hold);
  }

  function _testLastForcedRecoveryAt(agentId: string): number | undefined {
    return agents.get(agentId)?.lastForcedRecoveryAt;
  }

  function _testDormantReason(agentId: string): DormantReason | undefined {
    return agents.get(agentId)?.sessionManager.releasedReason;
  }

  // Test-only: put a message in the queue with no flush trigger, the state a
  // missed trigger leaves behind. The watchdog sweep is what delivers it.
  function _testStrandMessage(
    agentId: string,
    msg: Pick<QueuedMessage, "sender" | "text">,
  ): void {
    const managed = agents.get(agentId);
    if (!managed)
      throw new Error(`_testStrandMessage: unknown agent ${agentId}`);
    managed.messageQueue.push({
      id: generateQueuedId(managed.messageQueue),
      sender: msg.sender,
      text: msg.text,
      queuedAt: Date.now(),
    });
    emitQueueUpdate(agentId, managed);
  }

  // Test-only: set the bound on a Stop's permission denial; returns the
  // previous value.
  function _testSetAbortDenyTimeout(ms: number): number {
    const prev = abortDenyTimeoutMs;
    abortDenyTimeoutMs = ms;
    return prev;
  }

  // Test-only: simulate an unknown-bug wedged flush (a run that no flush
  // owns, with an aged start) so sweepStuckFlushes' forced-recovery contract can
  // be exercised. Once the pending-turn attachment and bounded consumer-drain
  // layers exist, every wire-constructible wedge is already recovered by those
  // layers themselves - the forced path is insurance for wedges we haven't
  // found, which by definition can't be manufactured through honest machinery.
  function _testWedgeFlush(agentId: string, ageMs: number): void {
    const managed = agents.get(agentId);
    if (!managed) throw new Error(`_testWedgeFlush: unknown agent ${agentId}`);
    managed.flush.running = {
      startedAt: Date.now() - ageMs,
      rerun: false,
      restartWake: false,
    };
  }

  // The editor is per-WS state (watchers, dirty buffers, tabs); these wrappers
  // just resolve paths against the agent's cwd and run the disk ops. Watch
  // lifecycle lives in server/isomux-office.ts where the WS connection is in scope.

  // The editor reads and writes as the host of the agent's manager
  // (internal-docs/member-os-user-design.md, section 1.4).
  async function openEditorFile(
    agentId: string,
    rawPath: string,
  ): Promise<
    | { ok: true; result: OpenFileResult; host: AgentHost }
    | { ok: false; error: "not_agent" | "bad_path" }
  > {
    const managed = agents.get(agentId);
    if (!managed) return { ok: false, error: "not_agent" };
    const host = hostFor(managed.info.userId);
    const resolved = resolveEditorPath(rawPath, managed.info.cwd, host.home());
    if (resolved.kind === "bad_path") return { ok: false, error: "bad_path" };
    return {
      ok: true,
      result: await openEditorFileImpl(resolved.path, host),
      host,
    };
  }

  async function saveEditorFile(
    agentId: string,
    rawPath: string,
    content: string,
    expectedMtime: number,
    expectedRev: number | undefined,
    force: boolean,
  ): Promise<SaveFileResult | null> {
    const managed = agents.get(agentId);
    if (!managed) return null;
    const host = hostFor(managed.info.userId);
    const resolved = resolveEditorPath(rawPath, managed.info.cwd, host.home());
    if (resolved.kind === "bad_path") return null;
    return saveEditorFileImpl(
      resolved.path,
      content,
      expectedMtime,
      expectedRev,
      force,
      host,
    );
  }

  // Why the agent cannot run now, or null: a queue hold of a conversation
  // change or a member move is short and is none. A sign-in ends signed_out
  // with no new message.
  function cannotRun(agentId: string): AgentStuck | null {
    const managed = agents.get(agentId);
    if (!managed) return null;
    if (hasBackendHold(managed) || managed.signInNeeded)
      return { reason: "signed_out" };
    if (managed.limitResumeAt !== null)
      return { reason: "usage_limit", until: managed.limitResumeAt };
    if (managed.info.state === "stopped") return { reason: "stopped" };
    if (managed.info.state === "error") return { reason: "agent_error" };
    return null;
  }

  function queueWait(agentId: string): QueueWait {
    const managed = agents.get(agentId);
    const stuck = cannotRun(agentId);
    if (!stuck)
      return {
        reason: managed && queueHeld(managed) ? "on_hold" : "busy",
      };
    return stuck.reason === "stopped"
      ? { reason: "on_hold" }
      : { ...stuck, reason: stuck.reason };
  }

  function settleMessageLog(): void {
    if (!messageLog) return;
    const queued = new Set(
      [...agents.values()].flatMap((m) => logRefsOf(m.messageQueue)),
    );
    const limited = messageLog.settleAtBoot({
      queued,
      agent: (agentId) => {
        const managed = agents.get(agentId);
        if (!managed) return "gone";
        return managed.limitResumeAt !== null ||
          managed.messageQueue.some((m) => m.limitResume || m.fallbackContinue)
          ? "limited"
          : "live";
      },
    });
    for (const { agentId, ref } of limited) deliveries.restored(agentId, [ref]);
  }

  // For a server stopped in a process that boots another (the test harness,
  // the next test): this manager's late events must not write over the next
  // office's state. It ends persistAll, the message queue's writes, the
  // turns-in-flight record's writes, every transcript write and the death
  // lines it holds. It closes no session, and the session-map writers (topic,
  // usage, cwd and the others) still write.
  function stop(): void {
    managerStopped = true;
    stopPersisting();
    stopQueuePersisting();
    for (const cancel of failedTurnRecoveries.values()) cancel();
    failedTurnRecoveries.clear();
    stopHolds();
    for (const cancel of deathHolds) cancel();
    deathHolds.clear();
    stopLimitResumeRetries();
    stopTurnRecordWrites();
  }

  function resolveEditorPathForAgent(
    agentId: string,
    rawPath: string,
  ): { path: string; host: AgentHost } | null {
    const managed = agents.get(agentId);
    if (!managed) return null;
    const host = hostFor(managed.info.userId);
    const resolved = resolveEditorPath(rawPath, managed.info.cwd, host.home());
    return resolved.kind === "ok" ? { path: resolved.path, host } : null;
  }

  registerAgentManagerStop(stop);

  // Explicitly assembled public surface (see AgentManager type above). Mirrors
  // exactly the symbols server/isomux-office.ts consumed off the old namespace import.
  return {
    stop,
    agentUsageAccounts,
    officeClaudeMembers,
    scheduleFallback,
    holdMember,
    releaseMember,
    memberAgents,
    holdAgentForMove,
    leaveFolder,
    releaseAgentMove,
    refreshSkillMenu,
    memberSkillsConnected,
    configureAgentTurnDeps,
    setMemberCeilingClamp,
    setSessionFolderRefusal,
    setPlacementFolderRefusal,
    getRooms,
    globalRoomIndexOf,
    roomById,
    liveAgentRoom,
    getOfficeSettings,
    // The office switch for the resume after a usage limit went off.
    dropAllLimitResumes,
    getTasks,
    addTask,
    updateTask,
    deleteTask,
    restoreTask,
    setOfficeSettings,
    setRoomSettings,
    validateEnvPath,
    onEvent,
    getAgentLogs,
    askAnswerReached,
    getAgentCommands,
    listSessions,
    hasSession,
    getCurrentSessionId,
    getAgentDisplay,
    editAgent,
    setPrivileged,
    setAccess,
    moveAccessDown,
    setManager,
    reassignKilledAgents,
    renameManager,
    swapDesks,
    createRoom,
    closeRoom,
    renameRoom,
    setRoomPet,
    setRoomSkin,
    setRoomDecor,
    setRoomCwd,
    moveAgent,
    placeAgent,
    getAllAgents,
    getUsageReportData,
    getManifest,
    pendingPrompt,
    getPendingInteractions,
    inFlightTurnForLogs,
    getKilledAgentSummaries,
    getKilledAgentSummariesForManager,
    getKilledAgentIds,
    killedAgentManagerUserId,
    killedAgentGrant,
    killedAgentCeilingRecord,
    killedAgentScheduleLimits,
    agentHeardFrom,
    agentWriters,
    recordMemberHeardFrom,
    memberHeardFrom,
    killedAgentLastRoomId,
    agentKnown,
    restoreAgents,
    ensureLobby: (seedDefaultAgent = false) => {
      lobbySeedPending ||= seedDefaultAgent;
      const room = officeState.ensureLobby();
      persistAll();
      return room;
    },
    lobbySeedIsPending: () => lobbySeedPending,
    completeLobbySeed: () => {
      lobbySeedPending = false;
      persistAll();
    },
    getOrdinaryRooms,
    demoteToLazy,
    wakeForCall: sessionWake.wakeForCall,
    envChanged,
    releaseClaudeRoot,
    sweepIdleAgents,
    sweepStuckFlushes,
    busyAgentLabels,
    getAgent,
    agentIdsOfUser,
    agentIds,
    agentMcpServers,
    emitAgentEditRequest,
    emitAgentTerminalCommand,
    emitAgentEndCall,
    emitAgentSecretRequestSettled,
    emitAgentSudoRequestReport,
    emitAgentAskRunReport,
    emitAgentDeniedCommandRun,
    emitAgentStepAskDone,
    emitAgentComputerPromptReport,
    emitAgentReadFile,
    copyAskReadFile,
    emitAgentDiff,
    emitAgentPreviewUrl,
    runAgentBrowserAction,
    runAgentComputerAction,
    getAgentContextUsage,
    getAgentSubscriptionUsage,
    spawn,
    enqueueMessage,
    queueKeyDelivered,
    prepareEnqueue,
    // The reset (epoch ms) of the usage limit the agent's resume waits for,
    // or null when no resume is pending.
    pendingLimitReset: (agentId: string): number | null => {
      const dueAt = agents.get(agentId)?.limitResumeAt ?? null;
      return dueAt === null ? null : dueAt - LIMIT_RESUME_DELAY_MS;
    },
    // Why the agent's queue waits now, for the message log's rows.
    queueWait,
    cannotRun,
    // Boot, once the queues are loaded and before any message moves: the
    // message log's rows of earlier runs (MessageLog.settleAtBoot).
    settleMessageLog,
    addSystemNote,
    attachPagerStore,
    setGoneModel,
    setOfficeFreeModel,
    setRefusedFreeModelReplacer,
    setOpenCodeModelLister,
    // The backend agents of `agentType` run on (tests: the injected fake).
    backendFor: (agentType: AgentBackendType): Backend => getBackend(agentType),
    cancelFreeModelSearches,
    openCodeFreeLimit,
    oneShotForUser,
    addApiTokenOutbound,
    addAgentOutbound,
    cancelQueued,
    readQueue,
    sendNow,
    sendMessage,
    runCommand,
    respondToChoiceInteraction,
    abort,
    abortByAgent,
    processesStopped,
    kill,
    revive,
    newConversation,
    handoff,
    resume,
    editMessage,
    setTopic,
    resetTopic,
    openTerminal,
    runAskCommand,
    getTerminalBuffer,
    readTerminal,
    terminalInput,
    terminalResize,
    closeTerminal,
    restartTerminal,
    terminalStatus,
    _testSeedTerminalBuffer,
    _testSetConsumerDrainTimeout,
    _testSetAbortInProgress,
    _testLastForcedRecoveryAt,
    _testAutoHandoffGateHits,
    _testFlushRuns,
    _testHoldQueue,
    _testDormantReason,
    _testWedgeFlush,
    _testSetAbortDenyTimeout,
    _testStrandMessage,
    openEditorFile,
    saveEditorFile,
    resolveEditorPathForAgent,
    refreshSkillMenus,
    skillEngineContexts,
    newSkillDir,
    validateCwd,
    buildEnvForUserId,
    refreshLimitedClaudeFamilies,
    // A sign-in or sign-out at a folder (ProviderAccountManager.onAccountChanged):
    // no reading taken before is its account (usage-readings.ts).
    providerAccountChanged: readingsAccountChanged,
    buildOpenCodeLaunchEnvironmentForUserId,
    openCodeEnvironmentRevisionForUserId,
    openCodeSkillPathsForUserId,
    skillFolderForUserId,
    prepareRunSkillFolder,
    pushOpenCodeSettings,
    environmentSourceKeyForUserId,
    environmentSourceRevisionForUserId,
  };
}

// Production factory: wires today's defaults. Loads the persisted office/agents
// snapshot ONCE, seeds OfficeState rooms from it (synchronous, so getRooms() is
// valid before the async restoreAgents()), injects the real getBackend
// resolver, and registers the office-env-file provider for env-loader. isomux-office.ts
// calls this at boot; tests construct createAgentManager(...) with fakes.
export function createProductionAgentManager(overrides?: {
  runBrowserAction?: ManagerDeps["runBrowserAction"];
  runComputerAction?: ManagerDeps["runComputerAction"];
  resolveBackend?: typeof defaultResolveBackend;
  listProviderAccounts?: (
    userId: string,
    options?: ProviderAccountReadOptions,
  ) => Promise<ProviderAccountWire[]>;
  effectiveProviderAccountTarget?: (
    userId: string,
    provider: ProviderAccountProvider,
  ) => EffectiveProviderAccountTarget;
  storageRoots?: ManagerDeps["storageRoots"];
  onAccessChanged?: ManagerDeps["onAccessChanged"];
  onAgentFitChanged?: ManagerDeps["onAgentFitChanged"];
  canAccess?: ManagerDeps["canAccess"];
  isLobbyRoom?: ManagerDeps["isLobbyRoom"];
  appOwnerUserId?: ManagerDeps["appOwnerUserId"];
  messageLog?: ManagerDeps["messageLog"];
}): AgentManager {
  const initialOfficeConfig = loadOfficeConfig();
  const initialLoadedAgents = loadAgents();
  const officeState = new OfficeState({
    rooms:
      initialLoadedAgents.length > 0
        ? initialLoadedAgents.map((r) => ({
            id: r.id,
            name: r.name,
            prompt: r.prompt,
            pet: r.pet ?? null,
            skin: r.skin ?? null,
            decor: r.decor ?? null,
            ...(r.cwd ? { cwd: r.cwd } : {}),
            type: r.type,
          }))
        : [{ id: generateRoomId(), name: "Room 1", prompt: null }],
    office: {
      prompt: initialOfficeConfig.prompt,
      envFile: initialOfficeConfig.envFile,
      name: initialOfficeConfig.name,
    },
  });
  const manager = createAgentManager({
    resolveBackend: overrides?.resolveBackend ?? defaultResolveBackend,
    runBrowserAction: overrides?.runBrowserAction,
    runComputerAction: overrides?.runComputerAction,
    officeState,
    initialRooms: initialLoadedAgents,
    listProviderAccounts: overrides?.listProviderAccounts,
    effectiveProviderAccountTarget: overrides?.effectiveProviderAccountTarget,
    storageRoots: overrides?.storageRoots ?? (() => productionStorageRoots()),
    onAccessChanged: overrides?.onAccessChanged,
    onAgentFitChanged: overrides?.onAgentFitChanged,
    canAccess: overrides?.canAccess,
    isLobbyRoom: overrides?.isLobbyRoom,
    appOwnerUserId: overrides?.appOwnerUserId,
    messageLog: overrides?.messageLog,
    providerSkillSourceRoots: {
      // A getter, so an office env edit reaches discovery, linking and new
      // skills without a restart.
      get claude() {
        return officeClaudeSourceRoot();
      },
      get codex() {
        return officeCodexSourceRoot();
      },
    },
    bundledSkillsDir: BUNDLED_SKILLS_DIR,
  });
  // Production-only global registration (kept out of createAgentManager so DI
  // tests don't clobber this env-loader process-global).
  setOfficeEnvFileProvider(() => officeState.office.envFile);
  setMemberMoveWiring({
    holdMember: manager.holdMember,
    releaseMember: manager.releaseMember,
    memberAgents: manager.memberAgents,
  });
  // A member's runner connected: their agents' skill lists and folders.
  onMemberConnected(manager.memberSkillsConnected);
  // After the office env provider (the legacy key reads it) and before the
  // cron scheduler or any session reads a key.
  migrateOpenCodeProfileKeys(initialLoadedAgents);
  return manager;
}

// Boot step 1 of the OpenCode profile key migration
// (server/opencode-profile-keys.ts): the first boot of this version pins each
// owner (members in users order, then unowned agents) to the profile the old
// key gave them, where that profile exists. Later boots read the pins.
function migrateOpenCodeProfileKeys(
  rooms: ReturnType<typeof loadAgents>,
): void {
  try {
    // The owner as the restore resolves it (resolveAgentUserId).
    const agents = rooms
      .flatMap((room) => room.agents)
      .map((agent) => ({
        ...agent,
        userId:
          (typeof agent.userId === "string" && agent.userId) ||
          (agent.manager ? getUserByName(agent.manager)?.id : undefined) ||
          null,
      }));
    const owners: (string | null)[] = listUsers().map((user) => user.id);
    for (const agent of agents)
      if (agent.userId && !owners.includes(agent.userId))
        owners.push(agent.userId);
    owners.push(null);
    migrateProfileKeysOnce({
      owners: owners.map((userId) => ({
        userId,
        agents: agents
          .filter((agent) => agent.userId === userId)
          .map((agent) => ({
            agentId: agent.id,
            agentType: agent.agentType ?? "claude",
            lastSessionId: agent.lastSessionId ?? null,
          })),
      })),
      legacyKey: legacyEnvironmentSourceKeyForUserId,
      profileExists: (key) => {
        try {
          statSync(openCodeProfilePaths(key).profileDir);
          return true;
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          // A denied stat is a profile that exists.
          return code !== "ENOENT" && code !== "ENOTDIR";
        }
      },
    });
  } catch (error) {
    // Nothing is written, so the next boot plans again.
    console.error(
      `[opencode] the profile key migration did not run: ${errMessage(error)}`,
    );
  }
}
