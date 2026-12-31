// The environment of each agent's sessions and the fallback to the office
// sign-in (server/provider-fallback.ts): which account a session starts on,
// and the account check that moves a conversation at a turn start. Moved out
// of createAgentManager (server/agent-manager.ts), which wires it.
import { hasMemberOsUser } from "./member-os-users.ts";
import {
  membersOnOfficeClaude,
  officeAuthFor as officeAuthOf,
  prepareOfficeLogin as prepareOfficeLoginIn,
  type OfficeAuth,
  type OfficeLoginSync,
} from "./office-login-sync.ts";
import {
  memberOfficeFolder,
  effectiveProviderDirectory,
} from "./provider-folders.ts";
import { resolve } from "path";
import { waitOn, type DeliveryAttempt } from "./delivery-attempt.ts";
import type {
  AgentBackendType,
  Attachment,
  LogEntry,
  QueuedMessage,
} from "../shared/types.ts";
import type { AgentAuth, SignIn } from "../shared/contract-shapes.ts";
import type { OfficeState } from "../shared/office-state.ts";
import { errMessage } from "../shared/errors.ts";
import { msg, type LogText } from "../shared/i18n/log-message.ts";
import type { LimitResumeClock, ManagerDeps } from "./agent-manager.ts";
import type { OpenCodeKeys } from "./opencode-outages.ts";
import { providerDisplayName } from "./agent-auth.ts";
import { officeAgentHost } from "./agent-host.ts";
import { isClaudeCodeAuthenticated } from "./backends/claude-install-check.ts";
import {
  CLAUDE_MOVED_KEYS,
  claudeKeyInEngine,
  claudeProviderKeyApplied,
} from "./backends/claude/engine-env.ts";
import { codexProviderKeyApplied } from "./backends/codex/engine-env.ts";
import { isCodexAuthenticated } from "./backends/codex/native-bin.ts";
import type { Backend, BackendSession } from "./backends/types.ts";
import {
  isolatedMemberClaudeRoots,
  claudeSessionRootIsPinnable,
  resolveClaudeSessionRoot,
  resolveClaudeSessionRootOnHost,
} from "./claude-session-root.ts";
import {
  buildEnvForUserId,
  engineEnvOptions,
  claudeFamilyModelsForUserId,
  environmentSourceKeyForUserId,
  envSourceForUserId,
  limitedClaudeFamiliesForUserId,
  PROVIDER_KEY_ENV,
} from "./env-loader.ts";
import { getAgentTokenRaw } from "./identity/tokens.ts";
import { prepareRelease } from "./idle-release.ts";
import {
  inMultiStepFlow,
  type AgentEvent,
  type EnqueueResult,
  type ManagedAgent,
} from "./internal-types.ts";
import type { mcpServersForUserId } from "./mcp-servers.ts";
import { officeUsageTarget } from "./member-usage-cap.ts";
import {
  ensureSessionClaudeConfigDir,
  getSessionClaudeConfigDir,
  setSessionClaudeConfigDir,
} from "./persistence.ts";
import {
  FALLBACK_CONTINUE_TEXT,
  keyFingerprint,
  OPENCODE_FALLBACK_RETRY_MS,
  OPENCODE_KEY_RETRY_MS,
  providerFallback,
  type FallbackAccount,
  type FallbackEntry,
  type FallbackProvider,
  type FallbackStop,
  type ProviderFallback,
  type ScheduleFallback,
  type SignInNotice,
} from "./provider-fallback.ts";
import { personalProviderHome } from "./provider-homes.ts";
import type { DormantReason } from "./session-manager.ts";
import {
  codexHomeOfThread,
  copySessionFilesInAgentSpace,
  removeSessionSourceInAgentSpace,
  type SessionFileMover,
  type SessionMove,
} from "./session-account-move.ts";
import { CREDENTIAL_VARIABLES } from "./usage-account.ts";

export interface SessionAccountsDeps {
  // Whether `work` ended within the limit of a delivery's step
  // (delivery-attempt.ts DELIVERY_STEP_LIMIT_MS). Rejects when it failed.
  endsInTime: (work: Promise<unknown>) => Promise<boolean>;
  sessionFileMover?: SessionFileMover;
  agents: Map<string, ManagedAgent>;
  officeState: OfficeState;
  emit: (event: AgentEvent) => void;
  addLogEntry: (
    agentId: string,
    kind: LogEntry["kind"],
    content: LogText,
    metadata?: Record<string, unknown>,
    attachments?: Attachment[],
  ) => unknown;
  persistAll: () => void;
  getBackend: (agentType: AgentBackendType) => Backend;
  createSession: (
    managed: ManagedAgent,
    resumeSessionId?: string,
  ) => BackendSession;
  // The session id a new session resumes, or null after the office dropped
  // a session the engine never saved (agent-manager resumeIdOrDrop).
  resumeIdOrDrop: (agentId: string, managed: ManagedAgent) => string | null;
  getAgentDisplay: (
    agentId: string,
  ) => { name: string; roomName: string } | null;
  enqueueMessage: (
    agentId: string,
    msg: {
      sender: QueuedMessage["sender"];
      text: string;
      fallbackContinue?: boolean;
      limitResumeMemberIds?: string[];
    },
  ) => EnqueueResult;
  agentMcpServers: (
    userId: string | null | undefined,
  ) => ReturnType<typeof mcpServersForUserId>;
  buildOpenCodeLaunchEnvironmentForUserId: (
    userId: string | null | undefined,
  ) => { [key: string]: string | undefined } | undefined;
  openCodeEnvironmentRevisionForUserId: (
    userId: string | null | undefined,
  ) => string;
  limitResumeClock: LimitResumeClock;
  // The office switch for the resume after a usage limit.
  limitResumeEnabled: () => boolean;
  providerFallback: ManagerDeps["providerFallback"];
  // Puts the sign-in on the agent's info (server/usage-readings.ts).
  refreshSignIn: (managed: ManagedAgent) => void;
  // Points the agent's reading at its usage account
  // (server/usage-readings.ts).
  syncUsageKey: (managed: ManagedAgent) => void;
  fallbackOfficeAccount: ManagerDeps["fallbackOfficeAccount"];
  // After the switch installs the new process: what its close carried (an
  // environment change, ended background work) reaches the agent.
  noteSwitchRelease: (managed: ManagedAgent, reason: DormantReason) => void;
  // The office sign-in in the own space of members with their own OS user
  // (server/office-login-sync.ts). Null: no member has one to keep.
  officeLoginSync: () => OfficeLoginSync | null;
}

export function createSessionAccounts(deps: SessionAccountsDeps) {
  const {
    agents,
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
    buildOpenCodeLaunchEnvironmentForUserId,
    openCodeEnvironmentRevisionForUserId,
    limitResumeClock,
    limitResumeEnabled,
  } = deps;

  // A member with their own OS user (server/member-os-users.ts) never gets
  // the office account folder: their office sign-in is a folder in their
  // own space that Isomux keeps signed in (server/office-login-sync.ts).
  // Their default folders are that folder, so a member with no sign-in of
  // their own runs there, as any member runs in the office's.

  // Before a launch or a turn in `dir` (server/office-login-sync.ts).
  const prepareOfficeLogin = (
    userId: string | null | undefined,
    provider: AgentBackendType,
    dir: string | null,
  ): Promise<void> =>
    prepareOfficeLoginIn(deps.officeLoginSync(), userId, provider, dir);

  // The Codex office login of the agent's launch with `env`.
  const officeAuthFor = (
    managed: ManagedAgent,
    env: { [key: string]: string | undefined } | undefined,
  ): OfficeAuth | undefined =>
    officeAuthOf(
      deps.officeLoginSync(),
      managed.info.userId,
      managed.info.agentType,
      env,
    );

  // Isolated members whose live Claude session runs in their member office
  // folder: an office token change is written to them at once.
  const officeClaudeMembers = (): string[] =>
    membersOnOfficeClaude(
      [...agents.values()]
        .filter((managed) => managed.sessionManager.session)
        .map((managed) => ({
          userId: managed.info.userId,
          dir: managed.launchedClaudeConfigDir,
        })),
    );

  // The folder the agent's next turn runs in: the live session's, else the
  // one its session launches with. Null when unknown.
  function turnFolder(managed: ManagedAgent): string | null {
    const live = liveAccount(managed);
    if (live) return "dir" in live ? live.dir : null;
    const provider = managed.info.agentType;
    if (provider === "opencode") return null;
    try {
      return effectiveProviderDirectory(
        provider,
        buildSessionEnv(managed) ?? officeAgentHost().baseEnv(),
      );
    } catch {
      return null;
    }
  }

  // Merge process.env with office variables and the agent owner's managed personal variables.
  // User overrides office; office overrides process.env. Spawn-time failure
  // mode: if a configured env file is missing or fails to parse, throw - the
  // caller is responsible for surfacing the error to the agent log.
  //
  // The shared implementation lives in env-loader.ts so cronjob-manager can
  // import it without dragging in agent-manager (which would create an import
  // cycle through command-handlers). The office-env-file provider is registered
  // by createAgentManager (setOfficeEnvFileProvider in server/agent-manager.ts)
  // so env-loader can read its `officeState` without importing it directly.
  function buildSessionEnv(
    managed: ManagedAgent,
    sessionId: string | null = managed.sessionManager.sessionId,
  ): { [key: string]: string | undefined } | undefined {
    const provider = managed.info.agentType;
    let base = launchEnv(managed);
    if (provider === "codex" && sessionId) {
      const env = base ?? officeAgentHost().baseEnv();
      const home = codexThreadHome(managed, sessionId, env);
      if (home !== effectiveProviderDirectory("codex", env))
        base = { ...env, CODEX_HOME: home };
    }
    if (provider === "claude" && sessionId) {
      const root = resolveClaudeSessionRoot(
        sessionId,
        managed.info.cwd,
        base,
        getSessionClaudeConfigDir(managed.info.id, sessionId),
        managed.info.userId,
        managed.info.id,
      );
      if (claudeSessionRootIsPinnable(managed.info.userId))
        ensureSessionClaudeConfigDir(managed.info.id, sessionId, root);
      base = {
        ...(base ?? officeAgentHost().baseEnv()),
        CLAUDE_CONFIG_DIR: root,
      };
    }
    const token = getAgentTokenRaw(managed.info.id);
    if (!token) return base;
    // Inject the agent's own bearer token so its self-affordance /
    // inter-agent message curls authenticate as itself. In-memory secret, never
    // persisted/logged; spread process.env when there's no env-file base so the
    // subprocess keeps PATH/HOME/etc. Redaction tests assert it stays out of
    // prompts, logs, errors, diffs, and the WS.
    return {
      ...(base ?? officeAgentHost().baseEnv()),
      ISOMUX_AGENT_TOKEN: token,
    };
  }

  // The env a session of the agent launches with, before the session's own
  // folder and the agent token. On the office sign-in (alignAccount): new
  // sessions start there. A Claude session's pin still wins, and a Codex
  // thread is looked up in both homes (codexThreadHome), so a conversation
  // runs where its files are. Throws when an env file cannot load.
  function launchEnv(
    managed: ManagedAgent,
  ): { [key: string]: string | undefined } | undefined {
    const provider = managed.info.agentType;
    if (provider === "opencode")
      return buildOpenCodeLaunchEnvironmentForUserId(managed.info.userId);
    const base = buildEnvForUserId(
      managed.info.userId,
      undefined,
      engineEnvOptions(provider),
    );
    const office = managed.officeFallback
      ? officeAccountDir(provider, managed.info.userId)
      : null;
    if (!office) return base;
    const name = provider === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME";
    return { ...(base ?? officeAgentHost().baseEnv()), [name]: office };
  }

  // The Codex home thread `sessionId` resumes from with `env`: the one the
  // env picks, or, while a fallback is in play, the home that holds the
  // thread.
  function codexThreadHome(
    managed: ManagedAgent,
    sessionId: string,
    env: { [key: string]: string | undefined },
  ): string {
    const chosen = effectiveProviderDirectory("codex", env);
    if (!fallbackInPlay(managed)) return chosen;
    return (
      codexHomeOfThread(
        sessionId,
        [chosen, ...fallbackHomes(managed)].filter(
          (dir, i, all) => all.indexOf(dir) === i,
        ),
      ) ?? chosen
    );
  }

  // The env of a Claude or Codex one-shot prompt (topic, conversation
  // summary) on `modelFamily`: the office sign-in while the agent's turns
  // run there or the member's fallback covers that family, else the
  // member's own. No agent token: a one-shot has no tools. No session pin:
  // it resumes no conversation. OpenCode one-shots use the member's server,
  // which follows the fallback by itself.
  function oneShotEnv(
    managed: ManagedAgent,
    modelFamily: string,
  ): { [key: string]: string | undefined } | undefined {
    const { userId, agentType: provider } = managed.info;
    const base = buildEnvForUserId(
      userId,
      undefined,
      engineEnvOptions(provider),
    );
    if (provider === "opencode") return base;
    const office =
      managed.officeFallback || officeWanted(userId, provider, modelFamily)
        ? officeAccountDir(provider, userId)
        : null;
    if (!office) return base;
    const name = provider === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME";
    return { ...(base ?? officeAgentHost().baseEnv()), [name]: office };
  }

  // Fallback to the office sign-in (server/provider-fallback.ts). The state
  // is per member and provider. Each agent follows it at its next turn start
  // (alignAccount), which moves the conversation to the account it wants.
  const fallbackState = (): ProviderFallback =>
    deps.providerFallback ?? providerFallback();

  // The office sign-in a member's agents fall back to, or null when the
  // office has none for the provider.
  // A member with their own OS user: their member office folder, while the
  // office's own sign-in is there to keep it signed in.
  function officeFallbackAccount(
    provider: FallbackProvider,
    userId?: string | null,
  ): FallbackAccount | null {
    const office = officeOwnFallbackAccount(provider);
    if (provider === "opencode" || !office || !("dir" in office)) return office;
    const folder = memberOfficeFolder(userId, provider);
    return folder ? { dir: folder } : office;
  }

  function officeOwnFallbackAccount(
    provider: FallbackProvider,
  ): FallbackAccount | null {
    if (deps.fallbackOfficeAccount) return deps.fallbackOfficeAccount(provider);
    try {
      if (provider === "opencode") {
        const source = envSourceForUserId(null, "OPENCODE_API_KEY");
        const key = buildEnvForUserId(null)?.OPENCODE_API_KEY;
        return key &&
          (source === "office_variable" || source === "office_secret")
          ? { apiKey: key }
          : null;
      }
      // An office API key has no plan windows for the member usage cap to
      // meter: no member's agents move to it (tasks 2abdc171, b34bf45c).
      if (
        envSourceForUserId(null, PROVIDER_KEY_ENV[provider], { provider }) ===
        "office_provider_key"
      )
        return null;
      const target = officeUsageTarget(provider);
      const signedIn =
        provider === "claude"
          ? isClaudeCodeAuthenticated(target.env)
          : isCodexAuthenticated(target.env);
      return signedIn ? { dir: target.dir } : null;
    } catch {
      return null;
    }
  }

  // The office account folder, signed in or not: where an agent on the
  // office sign-in keeps its conversation.
  // A member with their own OS user: their member office folder.
  function officeAccountDir(
    provider: "claude" | "codex",
    userId: string | null | undefined,
  ): string | null {
    return (
      memberOfficeFolder(userId, provider) ?? officeOwnAccountDir(provider)
    );
  }

  function officeOwnAccountDir(provider: "claude" | "codex"): string | null {
    if (deps.fallbackOfficeAccount) {
      const account = deps.fallbackOfficeAccount(provider);
      return account && "dir" in account ? account.dir : null;
    }
    try {
      return officeUsageTarget(provider).dir;
    } catch {
      return null;
    }
  }

  // The account the member's agents use without a fallback, and whether it
  // is the member's own sign-in: a personal provider home, or an
  // OPENCODE_API_KEY the member set.
  function ownAccount(
    userId: string | null | undefined,
    provider: FallbackProvider,
  ): { account: FallbackAccount; own: boolean } | null {
    let env: { [key: string]: string | undefined } | undefined;
    try {
      env = buildEnvForUserId(userId);
    } catch {
      return null;
    }
    if (provider === "opencode") {
      const key = env?.OPENCODE_API_KEY;
      if (!key) return null;
      const source = userId
        ? envSourceForUserId(userId, "OPENCODE_API_KEY")
        : null;
      return {
        account: { apiKey: key },
        own: source === "member_variable" || source === "member_secret",
      };
    }
    const dir = effectiveProviderDirectory(
      provider,
      env ?? officeAgentHost().baseEnv(),
    );
    let own = false;
    try {
      own =
        !!userId &&
        resolve(dir) === resolve(personalProviderHome(userId, provider));
    } catch {
      own = false;
    }
    return { account: { dir }, own };
  }

  function sameAccount(a: FallbackAccount, b: FallbackAccount): boolean {
    if ("dir" in a && "dir" in b) return resolve(a.dir) === resolve(b.dir);
    if ("apiKey" in a && "apiKey" in b) return a.apiKey === b.apiKey;
    return false;
  }

  // The member's own sign-in and the office's, while a fallback from one to
  // the other can apply: the switch is on, the member's agents run on their
  // own sign-in, and the office has another one.
  function fallbackPair(
    userId: string | null | undefined,
    provider: FallbackProvider,
  ): { member: FallbackAccount; office: FallbackAccount } | null {
    if (!userId || !fallbackState().isEnabled()) return null;
    const own = ownAccount(userId, provider);
    if (!own?.own) return null;
    const office = officeFallbackAccount(provider, userId);
    if (!office || sameAccount(own.account, office)) return null;
    return { member: own.account, office };
  }

  // The fallback the member's sessions on `modelFamily` run on now, or null.
  // The one reader of an entry that decides an account: an entry about an
  // OpenCode key counts only while the member has that key.
  function officeWanted(
    userId: string | null | undefined,
    provider: FallbackProvider,
    modelFamily: string | undefined,
  ): { office: FallbackAccount; entry: FallbackEntry } | null {
    // The entry first: it is nearly always absent, and the pair reads the
    // member's and the office's env.
    if (!userId || !fallbackState().isEnabled()) return null;
    const entry = fallbackState().entry(userId, provider, modelFamily);
    if (!entry) return null;
    const pair = fallbackPair(userId, provider);
    if (!pair) return null;
    if (entry.key !== undefined && entry.key !== keyOf(pair.member))
      return null;
    return { office: pair.office, entry };
  }

  const keyOf = (account: FallbackAccount): string | undefined =>
    "apiKey" in account ? keyFingerprint(account.apiKey) : undefined;

  // The OPENCODE_API_KEY of the member's work, before the fallback, and the
  // office key it can go to (server/opencode-outages.ts). Throws when the
  // member's variables cannot be read.
  function openCodeKeys(userId: string): OpenCodeKeys {
    const env = buildEnvForUserId(userId) ?? officeAgentHost().baseEnv();
    const source = envSourceForUserId(userId, "OPENCODE_API_KEY");
    const key = env.OPENCODE_API_KEY;
    const office = fallbackPair(userId, "opencode")?.office;
    return {
      key: key ? keyFingerprint(key) : null,
      office: source !== "member_variable" && source !== "member_secret",
      fallback: (office && keyOf(office)) ?? null,
    };
  }

  // Whether a Codex thread may be in either home.
  function fallbackInPlay(managed: ManagedAgent): boolean {
    return managed.officeFallback || fallbackState().isEnabled();
  }

  // The homes a Codex thread of the agent can be in, besides the one its
  // env picks.
  function fallbackHomes(managed: ManagedAgent): string[] {
    const own = ownAccount(managed.info.userId, "codex");
    const office = officeAccountDir("codex", managed.info.userId);
    return [
      ...(own && "dir" in own.account ? [own.account.dir] : []),
      ...(office ? [office] : []),
    ];
  }

  // The account the live session started on.
  function liveAccount(managed: ManagedAgent): FallbackAccount | null {
    if (!managed.sessionManager.session) return null;
    if (managed.info.agentType === "opencode")
      return managed.launchedOpenCodeKey
        ? { apiKey: managed.launchedOpenCodeKey }
        : null;
    if (managed.info.agentType === "claude") {
      return managed.launchedClaudeConfigDir
        ? { dir: managed.launchedClaudeConfigDir }
        : null;
    }
    return managed.billingAccount ? { dir: managed.billingAccount.dir } : null;
  }

  // The folder that holds the agent's conversation now, or null when it
  // has none on disk.
  function conversationDir(
    managed: ManagedAgent,
    sessionId: string,
  ): string | null {
    const live = liveAccount(managed);
    const liveDir = live && "dir" in live ? live.dir : undefined;
    if (managed.info.agentType === "claude")
      return (
        getSessionClaudeConfigDir(managed.info.id, sessionId) ?? liveDir ?? null
      );
    const homes = [...(liveDir ? [liveDir] : []), ...fallbackHomes(managed)];
    return codexHomeOfThread(sessionId, homes) ?? liveDir ?? null;
  }

  // Busy work on the live session: it is not replaced for an account check.
  function accountSwitchBlocked(managed: ManagedAgent): boolean {
    const sm = managed.sessionManager;
    return (
      sm.session !== null &&
      (sm.pendingTurn !== null ||
        sm.abortPromise !== null ||
        managed.info.sessionSwapping ||
        inMultiStepFlow(managed))
    );
  }

  // The account check at a turn start, before the turn captures its session
  // (design: task 2008c993). The agent's sessions go to the office sign-in
  // while its member's fallback wants that, and back otherwise. A live
  // session on the other account is closed, the conversation moves, and a
  // new session resumes it there. One chat line at each switch. "failed":
  // the move failed, and the agent stays where it was.
  // null: nothing to check, decided without yielding, so a turn start with
  // no fallback in play keeps its timing.
  const accountChecks = new Map<
    string,
    Promise<"same" | "switched" | "failed">
  >();
  // One check runs at a time for an agent. The wait for the OpenCode server is
  // each caller's own: the attempt's signal ends it, and the next attempt
  // waits again (serverOwed).
  function alignAccount(
    agentId: string,
    managed: ManagedAgent,
    attempt?: DeliveryAttempt,
  ): Promise<"same" | "switched" | "failed"> | null {
    const pin = pinIsolatedClaudeRoot(agentId, managed);
    const ownSpace = inOwnSpace(managed);
    const first = pin ? null : alignOfficeAccount(agentId, managed);
    if (!pin && !first && !ownSpace && !owesServer(managed)) return null;
    return (async () => {
      waitOn(attempt, "account_move");
      if (pin) await pin;
      const result =
        (await (pin ? alignOfficeAccount(agentId, managed) : first)) ?? "same";
      if (owesServer(managed) && !attempt?.signal.aborted) {
        waitOn(attempt, "account_server");
        await awaitOpenCodeServer(managed, attempt?.signal);
        if (!attempt?.signal.aborted) serverOwed.delete(managed);
      }
      if (ownSpace && !attempt?.signal.aborted) {
        waitOn(attempt, "office_login");
        await prepareOfficeLogin(
          managed.info.userId,
          managed.info.agentType,
          turnFolder(managed),
        );
      }
      return result;
    })();
  }

  const fileMover: SessionFileMover = deps.sessionFileMover ?? {
    copy: copySessionFilesInAgentSpace,
    remove: removeSessionSourceInAgentSpace,
  };

  // Agents whose OpenCode key changed and whose member's server was not yet
  // seen to run with the new one: no turn of theirs starts until then.
  const serverOwed = new WeakSet<ManagedAgent>();
  const owesServer = (managed: ManagedAgent) =>
    managed.info.agentType === "opencode" && serverOwed.has(managed);

  // Conversations with a step of a move that did not end within its limit.
  // It cannot be stopped, so no other move of them runs beside it.
  const lateMoves = new Set<string>();
  // A copy that ends late is removed: the conversation went on where it was.
  // When that removal fails, the conversation stays on its account until the
  // server restarts.
  function dropLateCopy(key: string, copy: Promise<void>, move: SessionMove) {
    lateMoves.add(key);
    const copied: SessionMove =
      move.engine === "claude"
        ? { ...move, fromRoot: move.toRoot, toRoot: move.fromRoot }
        : { ...move, fromHome: move.toHome, toHome: move.fromHome };
    void copy
      .then(
        () => fileMover.remove(copied),
        () => undefined,
      )
      .then(
        () => void lateMoves.delete(key),
        (err: unknown) =>
          console.error(
            `[provider-fallback] a conversation's late copy at the other account stays:`,
            errMessage(err),
          ),
      );
  }

  // Whether the agent's member has their own OS user and the engine has an
  // office sign-in there to keep ready (server/office-login-sync.ts).
  const inOwnSpace = (managed: ManagedAgent) =>
    !!deps.officeLoginSync() &&
    managed.info.agentType !== "opencode" &&
    hasMemberOsUser(managed.info.userId);

  // An isolated member's Claude session: the root that holds its transcript,
  // searched through their host before the turn and pinned, so that
  // buildSessionEnv (sync) only reads the pin. Null when there is nothing to
  // search: another engine or member, no session, or a pin that counts. A
  // failed search pins nothing; buildSessionEnv then uses the current root.
  function pinIsolatedClaudeRoot(
    agentId: string,
    managed: ManagedAgent,
  ): Promise<void> | null {
    const { agentType, userId, cwd } = managed.info;
    const sessionId = managed.sessionManager.sessionId;
    if (agentType !== "claude" || !sessionId || !hasMemberOsUser(userId))
      return null;
    let env: { [key: string]: string | undefined } | undefined;
    try {
      env = launchEnv(managed);
    } catch {
      return null;
    }
    const pinned = getSessionClaudeConfigDir(agentId, sessionId);
    if (pinned && isolatedMemberClaudeRoots(env, userId).includes(pinned))
      return null;
    return resolveClaudeSessionRootOnHost(sessionId, cwd, env, pinned, userId)
      .then((root) => setSessionClaudeConfigDir(agentId, sessionId, root))
      .catch(() => {});
  }

  function alignOfficeAccount(
    agentId: string,
    managed: ManagedAgent,
  ): Promise<"same" | "switched" | "failed"> | null {
    const running = accountChecks.get(agentId);
    if (running) return running;
    const wanted = officeWanted(
      managed.info.userId,
      managed.info.agentType,
      managed.info.modelFamily,
    );
    const stranded = !wanted && onOfficeFolder(managed);
    if (!wanted && !managed.officeFallback && !stranded) return null;
    const check = alignAccountNow(agentId, managed, wanted, stranded).finally(
      () => accountChecks.delete(agentId),
    );
    accountChecks.set(agentId, check);
    return check;
  }

  // Conversations of this server whose move from the office folder failed
  // (key: agentId and session id). They stay there until the server
  // restarts: the failure is often lasting (a pin whose transcript is
  // gone), and a retry would close the live session at every turn.
  const failedOfficeMoves = new Set<string>();
  const conversationKey = (agentId: string, sessionId: string) =>
    `${agentId}\n${sessionId}`;

  // Whether the agent's conversation sits in the office folder while no
  // fallback holds it there, and its member now has their own sign-in. The
  // callers check first that no fallback is wanted (officeWanted). It is a
  // conversation started before that sign-in, whose session pin keeps it
  // on the office account at every resume. The account check at the next
  // turn start moves it to the member's own folder (alignAccount), and the
  // sign-in names that folder before the turn (findNextAccount). A
  // conversation in any other folder stays. Cheapest checks first: it runs
  // at every turn start. An old unpinned Claude session that /resume picks
  // is pinned at its launch, so it moves one turn later.
  function onOfficeFolder(managed: ManagedAgent): boolean {
    const { id: agentId, userId, agentType: provider } = managed.info;
    if (provider !== "claude" && provider !== "codex") return false;
    const sessionId = managed.sessionManager.sessionId;
    if (!sessionId || !userId || managed.officeFallback) return false;
    if (failedOfficeMoves.has(conversationKey(agentId, sessionId)))
      return false;
    let mine: string;
    try {
      mine = resolve(personalProviderHome(userId, provider));
    } catch {
      return false;
    }
    // The folder the conversation is in, when it is known without a walk.
    let folder: string | null = null;
    if (managed.sessionManager.session) {
      const live = liveAccount(managed);
      if (!live || !("dir" in live)) return false;
      folder = resolve(live.dir);
    } else if (provider === "claude") {
      const pinned = getSessionClaudeConfigDir(agentId, sessionId);
      if (!pinned) return false;
      folder = resolve(pinned);
    }
    if (folder === mine) return false;
    const office = officeAccountDir(provider, userId);
    if (!office || resolve(office) === mine) return false;
    if (folder !== null && folder !== resolve(office)) return false;
    if (!ownAccount(userId, provider)?.own) return false;
    // A Codex thread with no live session: look for it last.
    return folder !== null || codexHomeOfThread(sessionId, [office]) !== null;
  }

  // The account the account check moves the agent to, or null when it has
  // none: the office's while `wanted`, else the member's own.
  function moveTarget(
    managed: ManagedAgent,
    wanted: { office: FallbackAccount } | null,
  ): FallbackAccount | null {
    return (
      wanted?.office ??
      ownAccount(managed.info.userId, managed.info.agentType)?.account ??
      null
    );
  }

  // The account the agent's next turn runs on when it has no live session:
  // where the account check at its start moves it (alignAccount), else
  // where its session launches (buildSessionEnv). Null when that is unknown:
  // a Claude session with no recorded root, or an env that cannot load.
  // The sign-in and the usage key both read it, so they name one account.
  // Cached per session id and nextAccountStamp, because a Codex answer walks
  // the thread folders; usage-readings.ts forgetIdleAccount clears it where
  // the answer can change under the same stamp. No side effects but the
  // cache.
  function nextAccount(managed: ManagedAgent): FallbackAccount | null {
    const sessionId = managed.sessionManager.sessionId ?? null;
    const stamp = nextAccountStamp(managed);
    const cached = managed.idleNextAccount;
    if (cached?.sessionId === sessionId && cached.stamp === stamp)
      return cached.account;
    let account: FallbackAccount | null;
    try {
      account = findNextAccount(managed, sessionId);
    } catch {
      // Not cached: an env that cannot load now is retried at the next use.
      return null;
    }
    managed.idleNextAccount = { sessionId, stamp, account };
    return account;
  }

  function findNextAccount(
    managed: ManagedAgent,
    sessionId: string | null,
  ): FallbackAccount | null {
    const { userId, agentType: provider, modelFamily } = managed.info;
    const wanted = officeWanted(userId, provider, modelFamily);
    if (wanted || managed.officeFallback || onOfficeFolder(managed)) {
      const target = moveTarget(managed, wanted);
      if (target) return target;
    }
    if (provider === "opencode")
      return ownAccount(userId, provider)?.account ?? null;
    const env = launchEnv(managed) ?? officeAgentHost().baseEnv();
    if (provider === "claude") {
      if (!sessionId) return { dir: effectiveProviderDirectory("claude", env) };
      const pinned = getSessionClaudeConfigDir(managed.info.id, sessionId);
      return pinned ? { dir: pinned } : null;
    }
    return {
      dir: sessionId
        ? codexThreadHome(managed, sessionId, env)
        : effectiveProviderDirectory("codex", env),
    };
  }

  // The folder of nextAccount, for the usage account key of an agent with
  // no session; null for an API key or an unknown account.
  function nextAccountDir(managed: ManagedAgent): string | null {
    const next = nextAccount(managed);
    return next && "dir" in next ? next.dir : null;
  }

  // What nextAccount depends on besides the agent's session and env, read
  // from memory only: a change here can move the next account with no
  // event (an entry ends by time, or the member gets an OS user, which moves
  // their office sign-in to their own space). The idle usage key is cached
  // under it.
  function nextAccountStamp(managed: ManagedAgent): string {
    const { userId, agentType: provider, modelFamily } = managed.info;
    const state = fallbackState();
    const enabled = state.isEnabled();
    const entry =
      userId && enabled ? state.entry(userId, provider, modelFamily) : null;
    const sessionId = managed.sessionManager.sessionId;
    return JSON.stringify([
      managed.officeFallback,
      enabled,
      entry,
      modelFamily ?? null,
      hasMemberOsUser(userId),
      !!sessionId &&
        failedOfficeMoves.has(conversationKey(managed.info.id, sessionId)),
    ]);
  }

  async function alignAccountNow(
    agentId: string,
    managed: ManagedAgent,
    wanted: { office: FallbackAccount; entry: FallbackEntry } | null,
    // The conversation is in the office folder from before the member's
    // own sign-in (onOfficeFolder): it moves to that sign-in.
    stranded: boolean,
  ): Promise<"same" | "switched" | "failed"> {
    const provider = managed.info.agentType;
    const toOffice = wanted !== null;
    const target = moveTarget(managed, wanted);
    if (!target) return "same";
    const sm = managed.sessionManager;
    const live = liveAccount(managed);
    const liveMoves =
      sm.session !== null && !(live && sameAccount(live, target));
    if (!stranded && !liveMoves && managed.officeFallback === toOffice)
      return "same";
    if (accountSwitchBlocked(managed)) return "same";
    const sessionId = sm.sessionId;
    if (sessionId && lateMoves.has(conversationKey(agentId, sessionId)))
      return "failed";
    let moved = liveMoves;
    if (liveMoves)
      await sm.closeAndDrainSession(managed, {
        reason: prepareRelease(managed, "idle"),
      });
    // Claude and Codex keep the conversation in the account folder.
    if (sessionId && "dir" in target && provider !== "opencode") {
      const from = conversationDir(managed, sessionId);
      if (from && resolve(from) !== resolve(target.dir)) {
        const move: SessionMove =
          provider === "claude"
            ? {
                engine: "claude",
                sessionId,
                cwd: managed.info.cwd,
                fromRoot: from,
                toRoot: target.dir,
              }
            : {
                engine: "codex",
                threadId: sessionId,
                fromHome: from,
                toHome: target.dir,
              };
        try {
          const copy = fileMover.copy(move);
          if (!(await deps.endsInTime(copy))) {
            dropLateCopy(conversationKey(agentId, sessionId), copy, move);
            throw new Error("the copy of its files took too long");
          }
          if (provider === "claude")
            setSessionClaudeConfigDir(agentId, sessionId, target.dir);
        } catch (err) {
          console.error(
            `[provider-fallback] ${agentId}: the conversation stays on its account; its move failed:`,
            errMessage(err),
          );
          if (stranded && !lateMoves.has(conversationKey(agentId, sessionId)))
            failedOfficeMoves.add(conversationKey(agentId, sessionId));
          if (liveMoves) reinstallAfterAccountCheck(managed);
          return "failed";
        }
        moved = true;
        const removal = fileMover
          .remove(move)
          .catch((err: unknown) =>
            console.error(
              `[provider-fallback] ${agentId}: the moved conversation's old files stay:`,
              errMessage(err),
            ),
          );
        if (!(await deps.endsInTime(removal))) {
          const key = conversationKey(agentId, sessionId);
          lateMoves.add(key);
          void removal.then(() => lateMoves.delete(key));
        }
      }
    }
    if (managed.officeFallback !== toOffice) {
      managed.officeFallback = toOffice;
      // A member who removed their own sign-in meanwhile has none to go back
      // to: the agent stays on the office's, with nothing to tell.
      if (toOffice || ownAccount(managed.info.userId, provider)?.own)
        noteAccountMove(agentId, managed, wanted?.entry ?? null);
      if (agents.get(agentId) === managed) persistAll();
    } else if (stranded && moved) {
      managed.signInNotice = "individual";
      addLogEntry(
        agentId,
        "system",
        msg("systemEntries.providerFallback.toOwn", {
          provider: providerDisplayName(provider),
        }),
      );
    }
    // One OpenCode server serves all of the member's OpenCode work: no turn
    // starts until it runs with the key this agent now wants (alignAccount).
    // The session starts no server before it sends.
    if (provider === "opencode") serverOwed.add(managed);
    if (liveMoves) {
      await deps.endsInTime(
        prepareOfficeLogin(managed.info.userId, provider, turnFolder(managed)),
      );
      reinstallAfterAccountCheck(managed);
    }
    return "switched";
  }

  // A move to the office sign-in (`entry`) or back (null): the chat gets one
  // line, and the next send tells the agent.
  function noteAccountMove(
    agentId: string,
    managed: ManagedAgent,
    entry: FallbackEntry | null,
  ): void {
    // The reason is stored now: another stop can replace the entry before
    // that send.
    const notice: SignInNotice = !entry
      ? "individual"
      : entry.cannotPay
        ? "office_key_cannot_pay"
        : "office";
    // A move back before the send withdraws the notice: the agent never
    // learned it had moved.
    const waiting = managed.signInNotice;
    managed.signInNotice =
      waiting && (waiting === "individual") !== (notice === "individual")
        ? null
        : notice;
    const provider = providerDisplayName(managed.info.agentType);
    addLogEntry(
      agentId,
      "system",
      entry
        ? msg(
            entry.cannotPay
              ? "systemEntries.providerFallback.toOfficeCannotPay"
              : "systemEntries.providerFallback.toOffice",
            {
              provider,
              at: { time: entry.until, shape: "weekdayDateTime" },
              relative: { relative: entry.until },
            },
          )
        : msg("systemEntries.providerFallback.backToOwn", { provider }),
    );
  }

  // Never rejects: a replacement that failed ends the wait too.
  async function awaitOpenCodeServer(
    managed: ManagedAgent,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const backend = getBackend("opencode");
    if (!backend.awaitCurrentServer) return;
    const userId = managed.info.userId;
    try {
      await backend.awaitCurrentServer({
        environmentKey: environmentSourceKeyForUserId(userId),
        env: buildOpenCodeLaunchEnvironmentForUserId(userId),
        environmentRevision: openCodeEnvironmentRevisionForUserId(userId),
        mcpServers: agentMcpServers(userId),
        signal,
      });
    } catch (err) {
      if (signal?.aborted) return;
      console.error(
        `[provider-fallback] ${managed.info.id}: the OpenCode server did not move to the new key:`,
        errMessage(err),
      );
    }
  }

  // The check closed the live session: the conversation resumes at once,
  // with no wake line unless the close carried an environment change or
  // ended background work (noteSwitchRelease). A failure leaves no session;
  // the wake that follows reports it.
  function reinstallAfterAccountCheck(managed: ManagedAgent): void {
    if (managed.sessionManager.session) return;
    try {
      const sessionId = resumeIdOrDrop(managed.info.id, managed);
      // Read before installSession moves the slot.
      const reason = managed.sessionManager.releasedReason;
      managed.sessionManager.installSession(
        managed,
        sessionId ? createSession(managed, sessionId) : createSession(managed),
      );
      deps.noteSwitchRelease(managed, reason);
    } catch (err) {
      console.error(
        `[provider-fallback] ${managed.info.id}: no session after the account check:`,
        errMessage(err),
      );
    }
  }

  // The sign-in the agent runs on: its member's own ("individual") or the
  // office's ("office"). Read by GET /api/agents/:id/subscription. A key or
  // token in the env decides first: the CLI uses it over the account folder,
  // and whoever set it pays. Else the live session's account, and with no
  // live account the one the next turn runs on (nextAccount).
  const CLAUDE_MOVED_NAMES: ReadonlySet<string> = new Set(CLAUDE_MOVED_KEYS);

  function signInOf(managed: ManagedAgent): SignIn {
    const { userId, agentType: provider } = managed.info;
    if (provider === "opencode") return ownOrOffice(managed);
    // An API key of the Model providers page the engine signs in with:
    // whoever's scope it is pays (tasks 2abdc171, b34bf45c).
    if (providerKeyInTurnEnv(managed)) {
      const source = envSourceForUserId(userId, PROVIDER_KEY_ENV[provider], {
        provider,
      });
      return source === "member_provider_key" ? "individual" : "office";
    }
    // Codex signs in with no env key. A Claude key the engine leaves out
    // (no base URL) reaches only the agent's commands: it is not what the
    // agent runs on.
    if (provider === "claude") {
      const keyOut = !claudeKeyInTurnEnv(managed);
      for (const name of CREDENTIAL_VARIABLES.claude) {
        if (keyOut && CLAUDE_MOVED_NAMES.has(name)) continue;
        let source: ReturnType<typeof envSourceForUserId> = null;
        try {
          source = envSourceForUserId(userId, name);
        } catch {
          source = null;
        }
        if (!source) continue;
        return source === "member_variable" || source === "member_secret"
          ? "individual"
          : "office";
      }
    }
    return ownOrOffice(managed);
  }

  // The member's own sign-in or the office's, by the live session's account
  // and, with no live account, the one the next turn runs on.
  function ownOrOffice(managed: ManagedAgent): SignIn {
    const { userId, agentType: provider } = managed.info;
    const own = ownAccount(userId, provider);
    if (!own?.own) return "office";
    const live = liveAccount(managed);
    if (live) return sameAccount(live, own.account) ? "individual" : "office";
    const next = nextAccount(managed);
    return next && !sameAccount(next, own.account) ? "office" : "individual";
  }

  // How the agent's engine signs in: "api_key" when a key reaches the Claude
  // CLI (engine-env.ts) or a Codex card key signs Codex in
  // (codex/engine-env.ts), else "subscription". Undefined for OpenCode.
  function authOf(managed: ManagedAgent): AgentAuth | undefined {
    const provider = managed.info.agentType;
    if (provider === "opencode") return undefined;
    const keyed =
      provider === "claude"
        ? claudeKeyInTurnEnv(managed)
        : providerKeyInTurnEnv(managed);
    return keyed ? "api_key" : "subscription";
  }

  // Whether the CLI of the agent's next or live turn gets a Claude key: its
  // env, on the folder that turn runs in. Throws when an env file cannot
  // load.
  function claudeKeyInTurnEnv(managed: ManagedAgent): boolean {
    return claudeKeyInEngine(turnEnv(managed));
  }

  // Whether the engine of the agent's next or live turn signs in with an API
  // key of the Model providers page.
  function providerKeyInTurnEnv(managed: ManagedAgent): boolean {
    const env = turnEnv(managed);
    return managed.info.agentType === "claude"
      ? claudeProviderKeyApplied(env)
      : codexProviderKeyApplied(env);
  }

  // The env the engine of the agent's next or live turn starts on, with the
  // provider key, on the folder that turn runs in.
  function turnEnv(managed: ManagedAgent): {
    [key: string]: string | undefined;
  } {
    const provider = managed.info.agentType;
    const env = {
      ...(buildEnvForUserId(
        managed.info.userId,
        undefined,
        engineEnvOptions(provider),
      ) ?? officeAgentHost().baseEnv()),
    };
    const folder = turnFolder(managed);
    if (folder)
      env[provider === "codex" ? "CODEX_HOME" : "CLAUDE_CONFIG_DIR"] = folder;
    return env;
  }

  // A usage limit stopped the running turn. On the member's own sign-in,
  // with a fallback to go to, the member's entry starts and the turn's end
  // queues the continue (turnFlags.limitStopFallback). On the office
  // sign-in, the resume waits for the earlier of the two resets. Returns the
  // reset time the turn's end arms the resume at, or null. An OpenCode key
  // that cannot pay is such a stop with no reset.
  function fallbackStop(
    managed: ManagedAgent,
    stop: FallbackStop,
  ): number | null {
    const today = stop.resetsAtMs ?? null;
    const provider = managed.info.agentType;
    const userId = managed.info.userId;
    const pair = fallbackPair(userId, provider);
    const live = liveAccount(managed);
    if (!pair || !live || !userId) return today;
    if (sameAccount(live, pair.member)) {
      startFallback(userId, provider, live, stop);
      managed.turnFlags.limitStopFallback = true;
      return today;
    }
    if (managed.officeFallback && sameAccount(live, pair.office)) {
      // No third key to go to. Without this line the member would look for
      // the fault in their own key.
      if (stop.keyCannotPay) {
        addLogEntry(
          managed.info.id,
          "system",
          msg("systemEntries.providerFallback.officeCannotPay", {
            provider: providerDisplayName(provider),
          }),
        );
        return today;
      }
      // A guessed time is no reset: a resume armed from it would meet the
      // same limit every hour.
      const entry = officeWanted(
        userId,
        provider,
        managed.info.modelFamily,
      )?.entry;
      if (entry && !entry.guessed)
        return today === null ? entry.until : Math.min(today, entry.until);
    }
    return today;
  }

  // The member's own sign-in, `account`, is at its limit or cannot pay: their
  // entry starts.
  function startFallback(
    userId: string,
    provider: FallbackProvider,
    account: FallbackAccount,
    stop: FallbackStop,
  ): void {
    const cannotPay = stop.keyCannotPay !== undefined;
    const resetsAtMs = cannotPay ? undefined : stop.resetsAtMs;
    const retry = cannotPay
      ? OPENCODE_KEY_RETRY_MS
      : OPENCODE_FALLBACK_RETRY_MS;
    const key = keyOf(account);
    fallbackState().start(userId, provider, {
      until: resetsAtMs ?? limitResumeClock.now() + retry,
      ...(provider === "claude" && stop.family ? { family: stop.family } : {}),
      ...(resetsAtMs === undefined ? { guessed: true as const } : {}),
      ...(cannotPay ? { cannotPay: true as const } : {}),
      ...(key !== undefined ? { key } : {}),
    });
    // Her agents on this engine with no live session start their next turn on
    // the office sign-in from now on: their reading and label move together.
    for (const other of agents.values())
      if (other.info.userId === userId && other.info.agentType === provider) {
        deps.syncUsageKey(other);
        deps.refreshSignIn(other);
      }
  }

  // The fallback as the schedules use it (server/cronjob-manager.ts).
  const scheduleFallback: ScheduleFallback = {
    signIn(userId, provider, modelFamily) {
      const pair = fallbackPair(userId, provider);
      if (!pair || !userId) return { kind: "none" };
      const wanted = officeWanted(userId, provider, modelFamily);
      return wanted ? { kind: "office", entry: wanted.entry } : { kind: "own" };
    },
    officeDir: (userId, provider) => officeAccountDir(provider, userId),
    stopped(userId, provider, account, stop) {
      const own = ownAccount(userId, provider);
      if (!userId || !account || !own?.own) return "other";
      if (sameAccount(account, own.account)) {
        // Also with the switch off: the entry covers the member's work from
        // the moment the owner turns it on.
        startFallback(userId, provider, account, stop);
        return "member";
      }
      const office = officeAccount(userId, provider);
      return office && sameAccount(account, office) ? "office" : "other";
    },
  };

  // The office account of the member's sessions, signed in or not.
  function officeAccount(
    userId: string,
    provider: FallbackProvider,
  ): FallbackAccount | null {
    if (provider === "opencode") return officeFallbackAccount(provider, userId);
    const dir = officeAccountDir(provider, userId);
    return dir ? { dir } : null;
  }

  // The turn the fallback continues on the office sign-in. With the
  // office's resume after a limit off, none: its next turn moves.
  function queueFallbackContinue(agentId: string, managed: ManagedAgent): void {
    if (!limitResumeEnabled()) return;
    const self = getAgentDisplay(agentId);
    if (!self) return;
    const result = enqueueMessage(agentId, {
      sender: {
        kind: "agent",
        agentId,
        agentName: self.name,
        roomName: self.roomName,
      },
      text: FALLBACK_CONTINUE_TEXT,
      fallbackContinue: true,
      limitResumeMemberIds: [...managed.info.turnMemberIds],
    });
    if (!result.ok)
      console.warn(
        `Continue on the office sign-in not queued for ${agentId}: ${result.status} ${result.error}`,
      );
  }

  // Re-derive each agent's limitedClaudeFamilies and claudeFamilyModels after
  // office variables (userId undefined: every agent) or one member's personal
  // variables were saved, and send the agents where either changed.
  function refreshLimitedClaudeFamilies(userId?: string): void {
    for (const [agentId, managed] of agents) {
      if (userId !== undefined && managed.info.userId !== userId) continue;
      const limited = limitedClaudeFamiliesForUserId(managed.info.userId);
      const models = claudeFamilyModelsForUserId(managed.info.userId);
      if (
        (managed.info.limitedClaudeFamilies ?? []).join(",") ===
          limited.join(",") &&
        JSON.stringify(managed.info.claudeFamilyModels ?? {}) ===
          JSON.stringify(models)
      )
        continue;
      for (const event of officeState.updateAgent(agentId, {
        limitedClaudeFamilies: limited,
        claudeFamilyModels: models,
      }))
        emit(event);
    }
  }

  return {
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
    openCodeKeys,
    queueFallbackContinue,
    refreshLimitedClaudeFamilies,
    prepareOfficeLogin,
    officeAuthFor,
    officeClaudeMembers,
  };
}
