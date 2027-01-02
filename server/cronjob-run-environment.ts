// What a schedule's run starts with: its system prompt, its environment and
// session access, and the checks before a turn (the folder, the stored session,
// the usage cap).
import {
  claudeSessionRootIsPinnable,
  resolveClaudeSessionRoot,
  resolveClaudeSessionRootOnHost,
} from "./claude-session-root.ts";
import {
  officeAuthFor,
  officeLoginSync as sharedOfficeLoginSync,
  prepareOfficeLoginFor,
} from "./office-login-sync.ts";
import { agentCwdProblem, memberFolderHost } from "./agent-folder.ts";
import {
  msg,
  type LogMessage,
  type LogText,
} from "../shared/i18n/log-message.ts";
import { LocalizedError, errorText } from "./localized-error.ts";
import {
  billingAccountFor,
  directInputCapped,
  memberUsageCap,
  usageCapText,
  type BillingAccount,
} from "./member-usage-cap.ts";
import type { AgentBackendType, Cronjob, CronjobRun } from "../shared/types.ts";
import type { CwdProblem } from "./cwd-utils.ts";
import { loadOfficeConfig } from "./persistence.ts";
import { officeAgentHost } from "./agent-host.ts";
import { cronjobPromptCore } from "./cronjob-prompt-core.ts";
import {
  managerHiddenLine,
  memorySection,
  ownOsUserLine,
  processIsolationPromptLine,
  SECRETS_RULE,
} from "./system-prompt.ts";
import { hasMemberOsUser } from "./member-os-users.ts";
import type { IsolationForm } from "./process-isolation.ts";
import { sessionIsolationForm } from "./process-isolation-state.ts";
import type {
  CreateSessionOptions,
  SessionAccessOptions,
} from "./backends/types.ts";
import { engineEnvOptions, type EnvBuildOptions } from "./env-loader.ts";
import type { FallbackAccount } from "./provider-fallback.ts";
import {
  effectiveProviderDirectory,
  withProviderFolder,
} from "./provider-folders.ts";
import { getUserById } from "./users.ts";
import type { RunSlots } from "./cronjob-run-slots.ts";
import type { CronjobManagerDeps } from "./cronjob-manager-deps.ts";

// Same rationale as system-prompt.ts: hoist PORT once so a non-default isomux
// (e.g. betatest2 on 4001) tells its cronjobs to POST to the right port.
const PORT = process.env.PORT || "4000";

export function openCodeDeletedJobError(): Error {
  return new LocalizedError(
    msg("systemEntries.scheduleRun.openCodeJobDeleted"),
  );
}

// Why a run's cwd cannot start, resume (a follow-up) or take an edit.
export function runCwdText(
  problem: CwdProblem,
  action: "start" | "resume" | "edit",
): LogMessage {
  const path = problem.path;
  const message = problem.message ?? "";
  if (action === "start") {
    if (problem.kind === "missing")
      return msg("systemEntries.scheduleRun.startCwd.missing", { path });
    if (problem.kind === "not_directory")
      return msg("systemEntries.scheduleRun.startCwd.notDirectory", {
        path,
      });
    return msg("systemEntries.scheduleRun.startCwd.inaccessible", {
      path,
      message,
    });
  }
  if (action === "resume") {
    if (problem.kind === "missing")
      return msg("systemEntries.scheduleRun.resumeCwd.missing", { path });
    if (problem.kind === "not_directory")
      return msg("systemEntries.scheduleRun.resumeCwd.notDirectory", {
        path,
      });
    return msg("systemEntries.scheduleRun.resumeCwd.inaccessible", {
      path,
      message,
    });
  }
  if (problem.kind === "missing")
    return msg("systemEntries.scheduleRun.editCwd.missing", { path });
  if (problem.kind === "not_directory")
    return msg("systemEntries.scheduleRun.editCwd.notDirectory", { path });
  return msg("systemEntries.scheduleRun.editCwd.inaccessible", {
    path,
    message,
  });
}

// The account a session with `env` signs in on, as an agent's live session
// (session-accounts.ts liveAccount).
export function sessionAccount(
  agentType: AgentBackendType,
  env: Record<string, string | undefined> | undefined,
): FallbackAccount | null {
  const full = env ?? officeAgentHost().baseEnv();
  if (agentType === "opencode")
    return full.OPENCODE_API_KEY ? { apiKey: full.OPENCODE_API_KEY } : null;
  return { dir: effectiveProviderDirectory(agentType, full) };
}

export type RunEnvironment = ReturnType<typeof createRunEnvironment>;

export function createRunEnvironment(ctx: {
  deps: CronjobManagerDeps;
  slots: RunSlots;
  jobOf: (jobId: string) => Cronjob | undefined;
  schedulePrompt: () => string | null;
}) {
  const { deps, slots, jobOf, schedulePrompt } = ctx;
  const getBackend = deps.resolveBackend;
  const {
    resolveEnv: buildEnvForUserId,
    resolveEnvironmentKey: environmentSourceKeyForUserId,
    resolveEnvironmentRevision: environmentSourceRevisionForUserId,
    resolveUser: getUserByName,
  } = deps;
  const {
    findRun,
    getRunSessionClaudeConfigDir,
    ensureRunSessionClaudeConfigDir,
  } = deps.persistence;

  // The office sign-in in isolated members' own space
  // (server/office-login-sync.ts): the office's, unless a test injects one.
  const runSync = () => deps.officeLoginSync ?? sharedOfficeLoginSync();

  function buildCronjobSystemPrompt(
    cronjob: Cronjob,
    runId?: string,
    trigger?: CronjobRun["trigger"],
    // The run's PID namespace form, the same value its session options get.
    // Inspection takes the form a run starting now would get.
    isolation: IsolationForm | null = sessionIsolationForm({
      agentType: cronjob.agentType,
      codexSandbox: cronjob.codexSandbox,
    }),
    // Inspection by a caller that may not read the maker's special
    // instructions (hidesManagerData). A run always gets them.
    hideOwner = false,
  ): string {
    const officeConfig = loadOfficeConfig();
    let prompt = `${cronjobPromptCore(cronjob, runId, trigger, PORT)}\n\n${SECRETS_RULE}`;

    if (officeConfig.prompt)
      prompt += `\n\n## Office Instructions\n\n${officeConfig.prompt}`;
    const cronjobsPrompt = schedulePrompt();
    if (cronjobsPrompt)
      prompt += `\n\n## Schedule Instructions\n\n${cronjobsPrompt}`;
    // The memberPrompt of the member the job runs for, by id at build time so a
    // rename or a profile edit takes effect on the next fire (legacy: by name).
    const ownerRecord = cronjob.userId
      ? getUserById(cronjob.userId)
      : getUserByName(cronjob.username);
    if (ownerRecord?.memberPrompt) {
      prompt += `\n\n## Special instructions for "${ownerRecord.name}"\n\n${hideOwner ? managerHiddenLine(ownerRecord.name) : ownerRecord.memberPrompt}`;
    }
    prompt += processIsolationPromptLine(isolation);
    if (hasMemberOsUser(cronjob.userId))
      prompt += `\n\n${ownOsUserLine("the member")}`;
    // Auto-loaded OFFICE memory (a cron job has no room or agent identity of its
    // own; member memory is intentionally NOT injected - see the member-memory
    // auto-load boundary in the design doc). Rendered via the injected seam + the
    // shared memorySection helper so tests stay off real state.
    prompt += memorySection(
      deps.renderMemoryForPrompt?.([
        { scope: "office", scopeId: null, label: "Office-wide" },
      ]) ?? null,
    );
    return prompt;
  }

  // The member's env for `run`, on the sign-in the run uses: the office's
  // folder when its row says so (CronjobRun.officeFallback). Every launch,
  // check and preparation of a run goes through it.
  function runEnv(
    run: CronjobRun,
    userId: string | null | undefined,
    opts?: EnvBuildOptions,
  ): Record<string, string | undefined> | undefined {
    const env = buildEnvForUserId(userId, undefined, opts);
    const agentType = run.agentTypeSnapshot;
    if (!run.officeFallback || agentType === "opencode") return env;
    const dir = deps.signInFallback?.officeDir(userId, agentType);
    if (!dir) return env;
    return withProviderFolder(
      agentType,
      env ?? officeAgentHost().baseEnv(),
      dir,
    );
  }

  function resolveRunEnvironment(
    run: CronjobRun,
    userId: string | null | undefined,
  ): Pick<
    CreateSessionOptions,
    | "env"
    | "environmentKey"
    | "environmentRevision"
    | "mcpServers"
    | "skillPaths"
    | "skillFolder"
    | "officeAuth"
  > {
    const agentType = run.agentTypeSnapshot;
    const env = runEnv(run, userId, engineEnvOptions(agentType));
    const mcpServers = deps.resolveMcpServers?.(userId) ?? [];
    if (agentType !== "opencode") {
      const skillFolder = deps.resolveSkillFolder?.(agentType, userId);
      return {
        env,
        mcpServers,
        ...(skillFolder ? { skillFolder } : {}),
        officeAuth: officeAuthFor(runSync(), userId, agentType, env),
      };
    }
    // One OpenCode server serves all of a member's OpenCode work, so a run
    // starts it with the key the member's agents use (on a provider fallback,
    // the office key).
    const launch = deps.resolveOpenCodeLaunch?.(userId);
    return {
      env: launch ? launch.env : env,
      environmentKey: environmentSourceKeyForUserId(userId),
      environmentRevision: launch
        ? launch.environmentRevision
        : environmentSourceRevisionForUserId(userId),
      mcpServers,
      ...openCodeSkillPaths(userId),
    };
  }

  function openCodeSkillPaths(userId: string | null | undefined): {
    skillPaths?: string[];
  } {
    const skillPaths = deps.resolveOpenCodeSkillPaths?.(userId);
    return skillPaths ? { skillPaths } : {};
  }

  function pinRunEnvironment(
    run: CronjobRun,
    sessionId: string,
    env: Record<string, string | undefined> | undefined,
  ) {
    if (run.agentTypeSnapshot !== "claude") return env;
    const job = jobOf(run.cronjobId);
    const root = resolveClaudeSessionRoot(
      sessionId,
      run.cwdSnapshot,
      env,
      getRunSessionClaudeConfigDir(run.cronjobId, run.id, sessionId),
      job?.userId ?? null,
    );
    if (claudeSessionRootIsPinnable(job?.userId ?? null))
      ensureRunSessionClaudeConfigDir(run.cronjobId, run.id, sessionId, root);
    return withProviderFolder(
      "claude",
      env ?? officeAgentHost().baseEnv(),
      root,
    );
  }

  function sessionAccessForRun(run: CronjobRun): SessionAccessOptions {
    const job = jobOf(run.cronjobId);
    if (run.agentTypeSnapshot === "opencode" && !job) {
      throw openCodeDeletedJobError();
    }
    const environment = resolveRunEnvironment(run, job?.userId ?? null);
    environment.env = pinRunEnvironment(
      run,
      run.currentSessionId ?? run.rootSessionId,
      environment.env,
    );
    return {
      cwd: run.cwdSnapshot,
      modelFamily: run.modelFamilySnapshot,
      permissionMode: run.permissionModeSnapshot,
      ...environment,
    };
  }

  // Member usage cap for a follow-up or edited turn in a run: input a human
  // sends directly, capped unless that human is an owner. Runs after the
  // starting claim; the run's leaf session is captured before the provider
  // read and checked after it, and a change abandons the turn. A run whose
  // session access cannot be built is left to the resume path's own error.
  async function runTurnCap(
    run: CronjobRun,
    username: string | undefined,
  ): Promise<
    | { kind: "proceed" }
    | { kind: "abandon" }
    | { kind: "refused"; text: LogText }
  > {
    if (!memberUsageCap().isEnabled() || !directInputCapped(username))
      return { kind: "proceed" };
    let billing: BillingAccount;
    try {
      billing = billingAccountFor(
        run.agentTypeSnapshot,
        sessionAccessForRun(run).env,
      );
    } catch {
      return { kind: "proceed" };
    }
    const leafAtGate = run.currentSessionId ?? run.rootSessionId;
    const admission = await memberUsageCap().admit(billing);
    const current = findRun(run.cronjobId, run.id);
    if (
      !current ||
      (current.currentSessionId ?? current.rootSessionId) !== leafAtGate
    )
      return { kind: "abandon" };
    if (admission.kind !== "refused") return { kind: "proceed" };
    return {
      kind: "refused",
      text: usageCapText(admission),
    };
  }

  // The owner of `run`'s job when they are an isolated member, else null.
  function memberRunUserId(run: CronjobRun): string | null {
    const userId = jobOf(run.cronjobId)?.userId ?? null;
    return memberFolderHost(userId) ? userId : null;
  }

  // The folder check of a follow-up or an edit of an isolated member's run,
  // through their host. The claim comes first, before any await, so a second
  // send or edit meanwhile is busy; the caller releases it on a refusal.
  async function memberRunFolderCheck(
    run: CronjobRun,
    leaf: string,
    userId: string,
  ): Promise<{
    claim: ReturnType<typeof slots.claim>;
    problem: CwdProblem | null;
  }> {
    const claim = slots.claim(run.id);
    return { claim, problem: await prepareMemberResume(run, leaf, userId) };
  }

  // That check with no claim, for a caller that holds the run. A Claude run's
  // session root is searched through the member's host and pinned, so
  // checkResumableSession and the turn's env read the pin.
  async function prepareMemberResume(
    run: CronjobRun,
    leaf: string,
    userId: string,
  ): Promise<CwdProblem | null> {
    const problem = await agentCwdProblem(run.cwdSnapshot, userId);
    if (!problem && run.agentTypeSnapshot === "claude") {
      try {
        const root = await resolveClaudeSessionRootOnHost(
          leaf,
          run.cwdSnapshot,
          runEnv(run, userId),
          getRunSessionClaudeConfigDir(run.cronjobId, run.id, leaf),
          userId,
        );
        ensureRunSessionClaudeConfigDir(run.cronjobId, run.id, leaf, root);
      } catch {
        // No root found (or no env): the precheck reports it.
      }
    }
    if (!problem)
      await prepareOfficeLoginFor(
        runSync(),
        userId,
        run.agentTypeSnapshot,
        () => pinRunEnvironment(run, leaf, runEnv(run, userId)),
      );
    return problem;
  }

  // Per-backend resume-precheck: a moved/renamed cwd or missing on-disk
  // session/rollout surfaces here as a readable error, rather than letting
  // the backend return an opaque "process exited with code 1" later. Returns
  // null when the session looks resumable; otherwise returns the error
  // message to surface in the run transcript.
  //
  // For Codex, CODEX_HOME is honored via the run's env (runEnv), so the
  // rollout-file lookup happens under the *same* sessions/ dir the actual
  // session would use at resume - preventing a precheck pass under
  // process.env's CODEX_HOME and a resume-time failure under the user's.
  function checkResumableSession(
    run: CronjobRun,
    leaf: string,
  ): LogText | null {
    // Build env once for both branches - Claude honors CLAUDE_CONFIG_DIR for
    // its project dir lookup, Codex honors CODEX_HOME for its sessions/ dir.
    // An environment load error is a real precheck failure: fall through to a clear
    // error rather than silently checking the wrong directory.
    const job = jobOf(run.cronjobId);
    if (run.agentTypeSnapshot === "opencode" && !job) {
      return msg("systemEntries.scheduleRun.openCodeJobDeleted");
    }
    let env: { [key: string]: string | undefined } | undefined;
    try {
      env = pinRunEnvironment(run, leaf, runEnv(run, job?.userId ?? null));
    } catch (err) {
      return msg("systemEntries.scheduleRun.envFailed", {
        error: errorText(err),
      });
    }
    return getBackend(run.agentTypeSnapshot).checkSessionResumable(leaf, {
      cwd: run.cwdSnapshot,
      env,
      environmentKey: environmentSourceKeyForUserId(job?.userId ?? null),
    });
  }

  return {
    runSync,
    buildCronjobSystemPrompt,
    runEnv,
    resolveRunEnvironment,
    pinRunEnvironment,
    sessionAccessForRun,
    runTurnCap,
    memberRunUserId,
    memberRunFolderCheck,
    prepareMemberResume,
    checkResumableSession,
  };
}
