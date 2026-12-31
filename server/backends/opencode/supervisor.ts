import { join } from "node:path";
import { homedir, userInfo } from "node:os";
import { createHash, randomBytes } from "node:crypto";
import {
  memberEnvOwner,
  officeAgentHost,
  tagMemberEnv,
  type AgentHost,
  markedEnv,
} from "../../agent-host.ts";
import {
  hostFor,
  hostForEnv,
  MEMBER_HOST_NOT_READY,
  NOT_READY_PATH,
} from "../../member-hosts.ts";
import { OPENCODE_HELPER_PATH } from "../../engine-binaries.ts";
import { AgentMovingError, switchingMembers } from "../../agent-host-work.ts";
import { closedMembers, MemberClosedError } from "../../member-removal.ts";
import {
  otherUsesOfKey,
  profileKeyForOwner,
} from "../../opencode-profile-keys.ts";
import { errCode, errMessage } from "../../../shared/errors.ts";
import { ADMIN_SOCKET_PATH, STATE_ROOT } from "../../config.ts";
import { AGENT_ROOT } from "../../split/roots.ts";
import { runAtServerStop, serverStopping } from "../../server-stop.ts";
import { logOpenCodeStartFailure } from "./errors.ts";
import {
  OpenCodeUnsupportedHostError,
  openCodeUnsupportedReason,
} from "./runtime.ts";
import {
  OpenCodeStartFailure,
  readStartFailure,
  startErrorText,
  startFailureReport,
  unexpectedStartFailure,
} from "./start-failure.ts";
import { openCodeStartHelper } from "./start-helper-build.ts";
import { OpenCodeTurnFailure } from "./transport-failures.ts";
import {
  openCodeConfigFilePath,
  openCodeProfileOwner,
  openCodeProfilePaths,
} from "./profile-paths.ts";
import type { AgentMcpServer } from "../../mcp-servers.ts";
import type { SharedServer, SharedServerOwner } from "../types.ts";
import {
  OPENCODE_PLACEHOLDER_CHECKED_KEYS,
  OPENCODE_PLACEHOLDER_KEYS_ENV,
  openCodeToolEnvironment,
  openCodeUserConfigDir,
} from "./config-layers.ts";
import {
  OPENCODE_ISOLATE_ENV,
  OPENCODE_TASK_CAP_ENV,
  openCodeAuthHeader,
} from "./server-startup.ts";
import { ISOLATION_SETUP_FAILED } from "../../process-isolation.ts";
import {
  processIsolationNow,
  reportIsolationSetupFailure,
  isolatedSpawnOptions,
} from "../../process-isolation-state.ts";
import type { AgentAccess } from "../../../shared/agent-access.ts";
import {
  OPENCODE_STOP_AGENTS,
  openCodeStopAgentRules,
  type OpenCodeRule,
} from "./stop-rules.ts";
import {
  processIdentityMatches,
  processIsRunning,
} from "./process-identity.ts";
import {
  openCodeServerHealth,
  type OpenCodeServerEndpoint,
  type OpenCodeServerHealth,
} from "./server-health.ts";

export const OPENCODE_IDLE_SHUTDOWN_MS = 10 * 60 * 1000;
// How long a server may still end after the stop helper answered.
const STOP_SETTLE_MS = 1_000;

// Thrown by a supervisor that close() stopped: it starts no server and grants
// no lease or turn.
export class OpenCodeSupervisorClosedError extends Error {}

interface ServerRecord {
  pid: number;
  port: number;
  password: string;
  binary: string;
  profileDir: string;
  environmentRevision: string;
  configRevision: string;
  // The member's config folder of the env the server started with.
  userConfigDir: string;
  startTicks?: string;
  // pid is the outer bwrap of a PID namespace (server/process-isolation.ts).
  isolated?: boolean;
}

// A failure of a start that already has its line, or that other code tells
// apart by its class or code.
function startErrorPasses(error: unknown): boolean {
  return (
    error instanceof OpenCodeTurnFailure ||
    error instanceof OpenCodeUnsupportedHostError ||
    error instanceof OpenCodeSupervisorClosedError ||
    error instanceof AgentMovingError ||
    errCode(error) === MEMBER_HOST_NOT_READY
  );
}

// One server process: a start or a replacement gets a new identity, an
// adoption keeps it.
function recordIdentity(record: ServerRecord): string {
  return `${record.pid}:${record.startTicks ?? ""}`;
}

function recordedServerRuns(record: ServerRecord): boolean {
  return (
    processIdentityMatches(record.pid, record.startTicks) &&
    processIsRunning(record.pid)
  );
}

// The record file is agent space: its pid becomes a path under /proc in this
// process, and its port part of a URL. startTicks is digits on Linux and
// "<seconds>.<6 digits>" on macOS (process-identity.ts).
function isServerRecord(value: unknown): value is ServerRecord {
  const { pid, port, startTicks } = (value ?? {}) as Partial<ServerRecord>;
  return (
    Number.isSafeInteger(pid) &&
    pid! > 0 &&
    Number.isSafeInteger(port) &&
    port! > 0 &&
    port! <= 65_535 &&
    (startTicks === undefined ||
      (typeof startTicks === "string" && /^\d+(\.\d{6})?$/.test(startTicks)))
  );
}

// This process's OS user and passwd home, as the safety policy's ~<user>
// reads them in Claude's hook; null where the uid has no passwd entry.
function serverOsUser(): { username: string; homedir: string } | null {
  try {
    const { username, homedir: home } = userInfo();
    return { username, homedir: home };
  } catch {
    return null;
  }
}

// The revision a server record carries: the session environment's, with the
// wrap form folded in, so turning isolation on or off replaces an idle
// server (adopted ones too) as a changed environment does.
export function openCodeServerRevision(
  environmentRevision: string,
  isolate: boolean,
): string {
  return isolate ? `${environmentRevision}:pid-namespace` : environmentRevision;
}

export const OPENCODE_CRON_AGENT = "isomux-cron";
export const OPENCODE_INTERACTIVE_BYPASS_AGENT = "isomux-interactive-bypass";

export type { OpenCodeRule };
const rule = (
  action: string,
  effect: OpenCodeRule["effect"],
): OpenCodeRule => ({
  action,
  resource: "*",
  effect,
});
// OpenCode asks before shell and edit, so Isomux can apply the office policy
// and the member's approval mode, and before a path outside the folder,
// which 1.18.35 asked by default and a key-for-key rename loses (gate C1).
// OpenCode's own automations (on by default since 2.3) start turns on the
// OpenCode server that Isomux does not show, and a shell automation runs
// later with no check, so agents use Isomux schedules instead. A deny takes
// the tool out of the catalog (a tool's id is <namespace>_<name>: Code
// Mode's tools.automation.create has the id automation_create). Resume
// would make a paused automation fire again; list, pause and delete stay,
// so an agent can stop one made before this rule (2.4.4 copies a live
// 2.2.x schedule into an automation). Update (new in 2.6) can change what a
// live one does. Code Mode's session tools reach every session on the
// shared server: an agent could prompt or stop another agent's, or start one
// that Isomux does not show (task d4f350f0).
const BASE_RULES: OpenCodeRule[] = [
  rule("shell", "ask"),
  rule("edit", "ask"),
  rule("question", "deny"),
  rule("external_directory", "ask"),
  rule("automation_create", "deny"),
  rule("automation_resume", "deny"),
  rule("automation_update", "deny"),
  rule("opencode_session_create", "deny"),
  rule("opencode_session_prompt", "deny"),
  rule("opencode_session_interrupt", "deny"),
];

// The full rule list of an agent Isomux runs sessions with. The transport
// sends it at session create and when it switches the agent: rules set on a
// session come after the agent's own (core/src/permission.ts), so a session
// created in another mode would keep that mode's rules.
export function openCodeAgentRules(agent: string): OpenCodeRule[] {
  if (agent === OPENCODE_INTERACTIVE_BYPASS_AGENT)
    return [...BASE_RULES, rule("subagent", "allow")];
  if (agent === OPENCODE_CRON_AGENT)
    return [...BASE_RULES, rule("subagent", "deny")];
  return [...BASE_RULES];
}

// Isomux's config in the OpenCode 2 keys. Every agent Isomux starts sessions with
// carries its rules in its own block too: a user or project default_agent
// would otherwise pick the agent, and its block applies after the top-level
// rules. MCP servers are not here: the transport adds them at run time
// (config-layers.ts).
export function openCodeDefaultConfig(): Record<string, unknown> {
  return {
    update: "disable",
    share: "disabled",
    default_agent: "build",
    permissions: openCodeAgentRules("build"),
    agents: {
      build: { permissions: openCodeAgentRules("build") },
      [OPENCODE_INTERACTIVE_BYPASS_AGENT]: {
        description: "Isomux interactive non-asking agent",
        mode: "primary",
        permissions: openCodeAgentRules(OPENCODE_INTERACTIVE_BYPASS_AGENT),
      },
      [OPENCODE_CRON_AGENT]: {
        description: "Isomux unattended cron run",
        mode: "primary",
        permissions: openCodeAgentRules(OPENCODE_CRON_AGENT),
      },
      // The stops below standard (task e77304b1). The session's rules add
      // the office tools by exact name.
      ...Object.fromEntries(
        Object.entries(OPENCODE_STOP_AGENTS).map(([stop, agent]) => [
          agent,
          {
            description: `Isomux agent at the ${stop} access level`,
            mode: "primary",
            permissions: openCodeStopAgentRules(stop as AgentAccess),
          },
        ]),
      ),
    },
  };
}

function stableConfigValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableConfigValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, stableConfigValue(entry)]),
  );
}

export function openCodeConfigRevision(
  config: Record<string, unknown>,
): string {
  return createHash("sha256")
    .update(JSON.stringify(stableConfigValue(config)))
    .digest("hex");
}

export interface OpenCodeLease {
  baseUrl: string;
  authHeader: string;
  profileDir: string;
  pid: number;
  // One server process: a replacement gets a new key, an adoption keeps it.
  serverKey: string;
  // The running server has older revisions than the current env, secrets or
  // MCP config, the rule replaceServerIfRequested uses: its replacement
  // waits for this server's turns and held work, so a turn that runs now
  // uses the previous settings. False while only a member's reload waits:
  // the /reload-plugins reply says that wait. The server.replace marker is
  // not read here: this getter is sync.
  readonly replacementPending: boolean;
  // A non-empty value for this variable in the env this server process was
  // started with. A saved variable reaches the server only when it is replaced.
  hasLaunchVariable(name: string): boolean;
  // The supervisor's current Isomux MCP servers, read at each turn: a change
  // needs no new server (the transport adds them at run time).
  readonly mcpServers: AgentMcpServer[];
  // The member's config folder this server started with. A start that could
  // not make it left it out, and OpenCode then lists another one.
  readonly configDir: string;
  // Ends the hold acquire() takes. Until then, or until beginTurn counts the
  // turn, or release(), a pending replacement does not stop this server.
  settle(): void;
  release(): void;
  // release(), and when this acquire started the server and no lease, turn
  // or hold is left on it, stop it now instead of after the idle wait: for
  // work no member waits on (the model check).
  releaseAndStopIfStarted(): void;
  beginTurn(entry?: OpenCodeTurnEntry): Promise<void>;
  recoverBeforePrompt(): Promise<void>;
  endTurn(): void;
  // True when the server process with this pid is gone or was replaced.
  serverStopped(pid: number): boolean;
  // A turn on this pid missed its deadline. After the prompt was submitted,
  // the next turn entry or acquisition replaces that server. Before it, the
  // server is replaced only while no other turn is active on it.
  markUnresponsive(pid: number, afterPrompt: boolean): void;
}

// A turn as it enters the server.
export interface OpenCodeTurnEntry {
  // The turn runs in the engine already: it never waits.
  running?: true;
  // Ends the wait below; beginTurn then rejects.
  signal?: AbortSignal;
  // Called with true when the turn starts to wait behind a caller of
  // waitUntilCurrent, and with false when it goes on.
  onWait?: (waiting: boolean) => void;
  owner?: SharedServerOwner;
  // Whether the turn makes progress (SharedServer.describe).
  progressing?: () => boolean;
}

export interface OpenCodeSupervisorOptions {
  profileDir?: string;
  binary?: string;
  platform?: NodeJS.Platform;
  config?: Record<string, unknown>;
  serverCwd?: string;
  idleShutdownMs?: number;
  // Tests only: how long a stop waits after the SIGTERM before it kills the
  // server's tree (3 s in the office).
  stopGraceMsForTests?: number;
  launchEnv?: Record<string, string | undefined>;
  // A models.dev-shaped catalog file the server reads in place of models.dev,
  // with no fetch: for tests and offline use. Production needs the real one.
  modelsCatalog?: string;
  environmentRevision?: string;
  // The Isomux MCP servers the transport adds to each folder at run time.
  mcpServers?: AgentMcpServer[];
  // The skill folders the Isomux config lists under `skills`.
  skillPaths?: string[];
  idleScheduler?: {
    setTimeout(
      callback: () => void | Promise<void>,
      delayMs: number,
    ): ReturnType<typeof setTimeout>;
    clearTimeout(timer: ReturnType<typeof setTimeout>): void;
  };
  turnHealthCheck?: (
    record: OpenCodeServerEndpoint,
  ) => Promise<OpenCodeServerHealth>;
  ensureServerSink?: () => void;
}

// The work on a supervisor's server. Leases outlive a server (a replacement
// gives retained leases the new one), and holds exist while a start runs.
interface ServerUse {
  leases: number;
  turns: number;
  // Work on the server that no turn counts yet: an acquired lease until its
  // caller settles it, and a turn entry until the turn counts. A pending
  // replacement waits for it as it waits for turns.
  holds: number;
}

// The server process of a supervisor, with at most one start or stop in
// flight. `running` holds the last server a start gave; whether its process
// still lives is checked at each use. Its idle timer is armed exactly while
// nothing uses it (reconcileIdleTimer).
type ServerPhase =
  | { phase: "none" }
  | {
      phase: "starting";
      // The server the start replaces or adopts, until the start ends.
      previous: ServerRecord | null;
      done: Promise<void>;
      // A stop asked during the start: it runs as the start ends.
      stopAfter: boolean;
    }
  | {
      phase: "running";
      record: ServerRecord;
      idleTimer: ReturnType<typeof setTimeout> | null;
    }
  | {
      phase: "stopping";
      record: ServerRecord | null;
      // A replacement: done also covers the marker and the reload request.
      replace: boolean;
      done: Promise<void>;
    };

// The agents and runs with a session on each server, by the server's guardKey:
// who hears when the process guard stops it.
const sessionsOnServers = new Set<{ server: string; owner: string }>();

// Returns the function that ends the entry.
export function openCodeSessionStarted(
  server: string,
  owner: string,
): () => void {
  const entry = { server, owner };
  sessionsOnServers.add(entry);
  return () => sessionsOnServers.delete(entry);
}

export function sessionsOnOpenCodeServer(server: string): string[] {
  return [
    ...new Set(
      [...sessionsOnServers]
        .filter((entry) => entry.server === server)
        .map((entry) => entry.owner),
    ),
  ];
}

export class OpenCodeSupervisor {
  private readonly use: ServerUse = { leases: 0, turns: 0, holds: 0 };
  private server: ServerPhase = { phase: "none" };
  // The variables with a value in the env each server process started with.
  // An adopted server matched the environment revision, so it has that env.
  private readonly recordLaunchVariables = new WeakMap<
    ServerRecord,
    ReadonlySet<string>
  >();
  private unresponsive: { pid: number; afterPrompt: boolean } | null = null;
  // The leases the current server process has had, keyed by its identity:
  // each acquire reads the record again, so the object changes.
  private serverLeaseCount: { key: string; count: number } | null = null;
  // A member's reload waits for the replacement, like a stale record.
  private reloadRequested = false;
  // Set by close(); reset only by reopen().
  private closed = false;
  // Set by leaveHost(); never reset.
  private leaving = false;
  readonly profileDir: string;
  readonly recordPath: string;
  private resolvedBinary: string | undefined;
  private readonly platform: NodeJS.Platform;
  private config: Record<string, unknown>;
  private configRevision: string;
  private readonly serverCwdOption: string | undefined;
  private readonly idleShutdownMs: number;
  private readonly stopGraceMsForTests: number | undefined;
  private launchEnv: Record<string, string | undefined>;
  private readonly modelsCatalog: string | undefined;
  private environmentRevision: string;
  // The member whose host this supervisor uses, undefined for the office's:
  // an isolated member's launch env names them (launchEnvFor keeps the tag),
  // and the profile is theirs alone. Fixed: after a change of the member's
  // host, their key gets another supervisor (supervisorOf).
  readonly hostMember: string | undefined;
  // A member with no OS user any more has the office's host, which must run
  // nothing for a profile in their space.
  private get host(): AgentHost {
    if (this.hostGone)
      throw new OpenCodeSupervisorClosedError(
        "OpenCode server closed: the member runs as another OS user now.",
      );
    return hostForEnv(this.launchEnv);
  }
  private get hostGone(): boolean {
    return hostForEnv(this.launchEnv).member !== this.hostMember;
  }
  // The folder the server and its helper start in: the agent space of the
  // host. A member's user cannot enter the office's.
  private get serverCwd(): string {
    return this.serverCwdOption ?? this.host.agentRoot();
  }
  // Callers of waitUntilCurrent, woken after each replacement try. The set is
  // empty between a wake and the caller's next look, so waiterCount has the
  // calls themselves.
  private currentWaiters = new Set<() => void>();
  private waiterCount = 0;
  // New turns that wait behind those callers (waitBehindWaiters).
  private turnsBehindWaiters = new Set<() => void>();
  // The turns of use.turns, for describe().
  private readonly turnEntries = new Set<OpenCodeTurnEntry>();
  // When this process started the server with this identity; 0 for one that
  // an earlier office started.
  private serverStart: { key: string; at: number } | null = null;
  private currentMcpServers: AgentMcpServer[];
  private readonly idleScheduler: NonNullable<
    OpenCodeSupervisorOptions["idleScheduler"]
  >;
  private readonly turnHealthCheck: NonNullable<
    OpenCodeSupervisorOptions["turnHealthCheck"]
  >;
  private readonly ensureServerSink: NonNullable<
    OpenCodeSupervisorOptions["ensureServerSink"]
  >;

  // The server's name in its process marker.
  readonly guardKey: string;

  constructor(options: OpenCodeSupervisorOptions = {}) {
    this.profileDir =
      options.profileDir ?? join(AGENT_ROOT, "opencode", "profiles", "default");
    this.guardKey = createHash("sha256")
      .update(this.profileDir)
      .digest("hex")
      .slice(0, 16);
    this.recordPath = join(this.profileDir, "server.lock");
    // Resolved on first use, not here: the default supervisor is built at
    // import time, and a host without OpenCode must still boot the office.
    this.resolvedBinary = options.binary;
    this.platform = options.platform ?? process.platform;
    this.config = {
      ...(options.config ?? openCodeDefaultConfig()),
      ...(options.skillPaths ? { skills: [...options.skillPaths] } : {}),
      update: "disable",
    };
    this.configRevision = this.computeConfigRevision(this.config);
    this.serverCwdOption = options.serverCwd;
    this.idleShutdownMs = options.idleShutdownMs ?? OPENCODE_IDLE_SHUTDOWN_MS;
    this.stopGraceMsForTests = options.stopGraceMsForTests;
    this.launchEnv = options.launchEnv ?? {};
    this.hostMember = memberEnvOwner(this.launchEnv);
    this.modelsCatalog = options.modelsCatalog;
    this.environmentRevision = options.environmentRevision ?? "default";
    this.currentMcpServers = options.mcpServers ?? [];
    this.idleScheduler = options.idleScheduler ?? {
      setTimeout: (callback, delayMs) =>
        setTimeout(() => void callback(), delayMs),
      clearTimeout,
    };
    this.turnHealthCheck = options.turnHealthCheck ?? openCodeServerHealth;
    this.ensureServerSink = options.ensureServerSink ?? (() => undefined);
  }

  async acquire(): Promise<OpenCodeLease> {
    this.assertOpen();
    // Taken before the first wait, so no replacement can start between the
    // check below and the caller's work.
    let entry: (() => void) | null = this.hold();
    try {
      await this.stopInFlight();
      const replacement = await this.replaceServerIfRequested(1);
      const replaceMarked = this.markReplaceable(this.use.turns > 0);
      // A pending replacement: the helper would not adopt the server under
      // its new revisions and would stop it, so use it as it is.
      const record = this.record;
      if (
        replacement !== "pending" ||
        replaceMarked ||
        !record ||
        !processIdentityMatches(record.pid, record.startTicks)
      )
        await this.ensureServer(replaceMarked);
      // A close() during the waits: no lease on a stopping server.
      this.assertOpen();
    } catch (error) {
      entry();
      throw error;
    }
    this.changeUse("leases", 1);
    const serverIdentity = recordIdentity(this.record!);
    if (this.serverLeaseCount?.key !== serverIdentity)
      this.serverLeaseCount = { key: serverIdentity, count: 0 };
    this.serverLeaseCount.count++;
    let released = false;
    let turnActive = false;
    let activeEntry: OpenCodeTurnEntry | null = null;
    const initialRecord = this.record!;
    const currentRecord = () => this.record ?? initialRecord;
    const replacementPending = () => this.recordStale();
    const currentMcpServers = () => this.currentMcpServers;
    const lease: OpenCodeLease = {
      get baseUrl() {
        return `http://127.0.0.1:${currentRecord().port}`;
      },
      get authHeader() {
        return openCodeAuthHeader(currentRecord().password);
      },
      profileDir: this.profileDir,
      get pid() {
        return currentRecord().pid;
      },
      get serverKey() {
        const record = currentRecord();
        return `${record.pid}:${record.startTicks ?? ""}:${record.port}`;
      },
      get replacementPending() {
        return replacementPending();
      },
      hasLaunchVariable: (name: string): boolean =>
        this.recordLaunchVariables.get(currentRecord())?.has(name) === true,
      get mcpServers() {
        return currentMcpServers();
      },
      get configDir() {
        return currentRecord().userConfigDir;
      },
      settle: () => {
        entry?.();
        entry = null;
      },
      release: () => {
        entry?.();
        entry = null;
        if (released) return;
        released = true;
        this.changeUse("leases", -1);
      },
      releaseAndStopIfStarted: () => {
        if (released) return;
        lease.release();
        // Only this lease ever used the server, and nothing is on it now.
        const record = this.record;
        if (
          !record ||
          recordIdentity(record) !== serverIdentity ||
          this.serverLeaseCount?.key !== serverIdentity ||
          this.serverLeaseCount.count !== 1 ||
          this.inUse()
        )
          return;
        this.shutdown().catch(() => {
          console.error("[opencode] Server stop after a listing failed.");
        });
      },
      beginTurn: async (turnEntry = {}) => {
        if (released || turnActive) return;
        // The acquire's hold, or a new one, ends once the turn counts.
        let drop = entry ?? this.hold();
        entry = null;
        if (!turnEntry.running && this.mustWaitBehindWaiters()) {
          await this.waitBehindWaiters(turnEntry, drop);
          drop = this.hold();
        }
        try {
          await this.replaceServerIfRequested(1);
          await this.stopInFlight();
          await this.validateServerForTurn(this.use.turns > 0);
          // A start this entry joined, or a turn that ended during it, can
          // leave a stale server that only this entry holds: replace it now.
          if (
            this.replacementRequested() &&
            (await this.replaceServerIfRequested(1)) === "replaced"
          )
            await this.validateServerForTurn(this.use.turns > 0);
          // A close() during the health check: the turn does not count.
          this.assertOpen();
          // Released during the waits: nothing would end the turn, and one
          // that counts for ever keeps the server from each replacement.
          if (released) return;
          turnActive = true;
          activeEntry = turnEntry;
          this.turnEntries.add(turnEntry);
          this.changeUse("turns", 1);
        } finally {
          drop();
        }
      },
      recoverBeforePrompt: async () => {
        if (released || !turnActive) return;
        await this.validateServerForTurn(this.use.turns > 1, true);
      },
      endTurn: () => {
        if (!turnActive) return;
        turnActive = false;
        if (activeEntry) this.turnEntries.delete(activeEntry);
        this.changeUse("turns", -1);
        this.replaceOnceIdle();
      },
      serverStopped: (pid) => {
        const record = this.record;
        return (
          record?.pid !== pid ||
          !processIdentityMatches(pid, record.startTicks) ||
          !processIsRunning(pid)
        );
      },
      markUnresponsive: (pid, afterPrompt) => {
        if (this.record?.pid !== pid) return;
        this.unresponsive = {
          pid,
          afterPrompt:
            afterPrompt ||
            (this.unresponsive?.pid === pid && this.unresponsive.afterPrompt),
        };
      },
    };
    return lease;
  }

  // True when the revision changed: a running server is then stale.
  updateLaunchEnvironment(
    launchEnv: Record<string, string | undefined>,
    environmentRevision: string,
  ): boolean {
    if (environmentRevision === this.environmentRevision) return false;
    this.launchEnv = launchEnv;
    this.environmentRevision = environmentRevision;
    return true;
  }

  // The Isomux MCP servers the transport adds at its next turn.
  get mcpServers(): AgentMcpServer[] {
    return this.currentMcpServers;
  }

  updateMcpServers(mcpServers: AgentMcpServer[]): void {
    this.currentMcpServers = mcpServers;
  }

  // A session's shell commands get the environment the server would start
  // with from this env, without the server's secrets (1010dd4b): the
  // member's variables reach an agent at its next conversation, while the
  // server keeps the env it started with.
  async toolEnvironment(
    env: Record<string, string | undefined> | undefined,
  ): Promise<Record<string, string>> {
    const launchEnv = this.serverLaunchEnv(launchEnvFor(env));
    return openCodeToolEnvironment(
      launchEnv,
      this.profileDir,
      await this.userConfigDir(launchEnv),
    );
  }

  // The OpenCode config dir of `env`, or null when it does not exist. The
  // host answers: the office cannot see into a member's home.
  private async userConfigDir(
    env: Record<string, string | undefined>,
  ): Promise<string | null> {
    const dir = openCodeUserConfigDir(env);
    return (await this.host.fs.exists(dir)) ? dir : null;
  }

  // The env the helper starts a server from: the agent user's own and the
  // member's variables. An agent token is a per-agent capability and never
  // part of the shared server's env.
  private serverLaunchEnv(
    launchEnv: Record<string, string | undefined>,
  ): Record<string, string | undefined> {
    return {
      ...this.host.baseEnv(),
      ...launchEnv,
      ISOMUX_AGENT_TOKEN: undefined,
    };
  }

  // The skill folders OpenCode's own skill tool reads. A changed list
  // changes the config revision, so the next acquire replaces the server.
  updateSkillPaths(paths: string[]): boolean {
    return this.updateConfiguration({ ...this.config, skills: [...paths] });
  }

  updateConfiguration(config: Record<string, unknown>): boolean {
    const next = { ...config, update: "disable" };
    const revision = this.computeConfigRevision(next);
    if (revision === this.configRevision) return false;
    this.config = next;
    this.configRevision = revision;
    return true;
  }

  // Saved settings, with the env and MCP servers the next session start
  // passes. An MCP change reaches the next turn without a new server. A
  // changed env requests a replacement, for what OpenCode itself reads from
  // its environment (provider keys, {env:} in configs, local MCP commands);
  // it runs now on a server where nothing runs, else when the last turn or
  // hold ends.
  updateSettings(
    launchEnv: Record<string, string | undefined>,
    environmentRevision: string,
    mcpServers: AgentMcpServer[],
  ): void {
    this.updateMcpServers(mcpServers);
    if (this.updateLaunchEnvironment(launchEnv, environmentRevision))
      this.replaceOnceIdle();
  }

  // Resolves once no running server has older revisions than the current
  // ones: at once when none runs, else after the replacement that the last
  // turn or hold to end runs. A replacement that failed ends the wait too, and
  // so does the signal. New turns wait behind this call: turns that overlap
  // would keep the old server in use without an end.
  async waitUntilCurrent({
    signal,
  }: { signal?: AbortSignal } = {}): Promise<void> {
    if (signal?.aborted || !this.recordStale()) return;
    this.waiterCount++;
    try {
      while (this.recordStale() && !signal?.aborted) {
        const { promise, resolve } = Promise.withResolvers<void>();
        this.currentWaiters.add(resolve);
        signal?.addEventListener("abort", () => resolve(), { once: true });
        this.replaceOnceIdle();
        await promise;
        this.currentWaiters.delete(resolve);
        if (this.use.turns === 0 && this.use.holds === 0) return;
      }
    } finally {
      this.waiterCount--;
      if (this.waiterCount === 0) this.wakeTurnsBehindWaiters();
    }
  }

  private mustWaitBehindWaiters(): boolean {
    return this.waiterCount > 0 && this.recordStale() && !this.closed;
  }

  // A new turn lets the callers of waitUntilCurrent go first: until the next
  // replacement try ends, also a failed one, or until no caller is left. It
  // gives its hold back meanwhile, which can start that try. Rejects at the
  // turn's signal.
  private async waitBehindWaiters(
    { signal, onWait }: OpenCodeTurnEntry,
    dropHold: () => void,
  ): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.turnsBehindWaiters.add(resolve);
    const onAbort = () => resolve();
    signal?.addEventListener("abort", onAbort, { once: true });
    onWait?.(true);
    dropHold();
    try {
      if (!signal?.aborted) await promise;
      signal?.throwIfAborted();
    } finally {
      this.turnsBehindWaiters.delete(resolve);
      signal?.removeEventListener("abort", onAbort);
      onWait?.(false);
    }
  }

  // Backend.sharedServer.
  describe(): ReturnType<SharedServer["describe"]> {
    return {
      phase: this.server.phase,
      startedAt: this.serverStartedAt(),
      stale: this.recordStale(),
      waiters: this.waiterCount,
      holds: this.use.holds,
      turns: [...this.turnEntries].map((entry) => ({
        owner: entry.owner ?? null,
        progressing: entry.progressing?.() ?? true,
      })),
    };
  }

  // Backend.sharedServer. Also with stuck turns and holds on the server, which
  // lose it. Its waiters and the turns behind them go on after it.
  async replace({
    olderThan,
  }: {
    olderThan: number;
  }): ReturnType<SharedServer["replace"]> {
    try {
      while (
        this.server.phase === "starting" ||
        this.server.phase === "stopping"
      )
        await this.server.done.catch(() => undefined);
      this.assertOpen();
      if (this.serverStartedAt() > olderThan) return "newer";
      if (this.describe().turns.some((turn) => turn.progressing))
        return "in_use";
      if (this.server.phase === "running") await this.beginStop(true);
      await this.ensureServer();
      return "replaced";
    } catch (err) {
      console.error(
        "[opencode] The replacement of a server that did not answer failed:",
        errMessage(err),
      );
      return "failed";
    } finally {
      this.wakeCurrentWaiters();
      this.wakeTurnsBehindWaiters();
    }
  }

  private serverStartedAt(): number {
    const record = this.record;
    return record && this.serverStart?.key === recordIdentity(record)
      ? this.serverStart.at
      : 0;
  }

  private wakeCurrentWaiters(): void {
    const waiters = [...this.currentWaiters];
    this.currentWaiters.clear();
    for (const wake of waiters) wake();
  }

  private wakeTurnsBehindWaiters(): void {
    const turns = [...this.turnsBehindWaiters];
    this.turnsBehindWaiters.clear();
    for (const wake of turns) wake();
  }

  // A member's reload: a new server process. OpenCode also reloads a folder's
  // plugins and config when their files change (core/src/config/watch.ts),
  // but only a new process starts again what OpenCode reads at start.
  // "reloaded": the server stopped, and retained leases have a new one.
  // "pending": the last turn or hold to end replaces it.
  async requestReload(): Promise<"reloaded" | "pending"> {
    this.reloadRequested = true;
    if (this.use.turns > 0 || this.use.holds > 0) return "pending";
    return (await this.replaceIdleServer()) ? "reloaded" : "pending";
  }

  // As close(), for a supervisor whose member runs on another host now. With
  // no server it leaves that host alone: the profile folder has moved.
  async leaveHost(): Promise<void> {
    this.leaving = true;
    this.closed = true;
    if (this.hasServer) await this.shutdown();
  }

  // Set by close(): nothing starts on it until reopen().
  get isClosed(): boolean {
    return this.closed;
  }

  // Whether this process has a server here: starting, running or stopping.
  get hasServer(): boolean {
    return this.server.phase !== "none";
  }

  // Joins a stop in flight. A stop asked during a start runs as that start
  // ends, so no server from it outlives the stop.
  shutdown(): Promise<void> {
    const server = this.server;
    if (server.phase === "stopping") return server.done;
    if (server.phase === "starting") {
      server.stopAfter = true;
      return server.done
        .catch(() => undefined)
        .then(() => {
          const next = this.server;
          return next.phase === "stopping" ? next.done : this.shutdown();
        });
    }
    return this.beginStop(false);
  }

  // A stop for good (the office stops, the member moves): no server, lease
  // or turn starts after it.
  close(): Promise<void> {
    this.closed = true;
    return this.shutdown();
  }

  // After a change of host that failed: the member stays on this host. Not
  // another supervisor beside this one: each would stop the other's server.
  reopen(): void {
    if (!this.leaving) this.closed = false;
  }

  private assertOpen(): void {
    if (this.closed)
      throw new OpenCodeSupervisorClosedError(
        "OpenCode server closed: the office is stopping, or the member moved to their own OS user.",
      );
  }

  // The server phase changes only through the methods below.

  // The last server a start gave, until a stop ends: during a start, the one
  // it replaces or adopts.
  private get record(): ServerRecord | null {
    const server = this.server;
    if (server.phase === "running" || server.phase === "stopping")
      return server.record;
    if (server.phase === "starting") return server.previous;
    return null;
  }

  private setServer(next: ServerPhase): void {
    const current = this.server;
    if (current.phase === "running" && current !== next && current.idleTimer)
      this.idleScheduler.clearTimeout(current.idleTimer);
    this.server = next;
    this.reconcileIdleTimer();
    // A start of any caller can end the wait for a current server, and after a
    // close nothing else does.
    if (
      (next.phase === "running" && !this.recordStale()) ||
      (next.phase === "none" && this.closed)
    ) {
      this.wakeCurrentWaiters();
      this.wakeTurnsBehindWaiters();
    }
  }

  private inUse(): boolean {
    return this.use.leases > 0 || this.use.turns > 0 || this.use.holds > 0;
  }

  private changeUse(kind: keyof ServerUse, by: 1 | -1): void {
    this.use[kind] += by;
    this.reconcileIdleTimer();
  }

  // The idle timer is armed exactly while a server runs and nothing uses it.
  private reconcileIdleTimer(): void {
    const server = this.server;
    // On a host that is gone, a stop can only fail again.
    if (server.phase !== "running" || this.hostGone) return;
    if (this.inUse()) {
      if (server.idleTimer) this.idleScheduler.clearTimeout(server.idleTimer);
      server.idleTimer = null;
    } else {
      // A failed stop leaves the server running, with its idle stop armed
      // again; the scheduler does not handle a rejection.
      server.idleTimer ??= this.idleScheduler.setTimeout(
        () =>
          this.shutdown().catch(() => {
            console.error("[opencode] Idle server stop failed.");
          }),
        this.idleShutdownMs,
      );
    }
  }

  // A stop that failed is not the caller's failure: the server still runs, and
  // the start helper adopts or replaces it.
  private async stopInFlight(): Promise<void> {
    const server = this.server;
    if (server.phase === "stopping") await server.done.catch(() => undefined);
  }

  private beginStart(replaceMarked: boolean): Promise<void> {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const previous = this.record;
    const starting: Extract<ServerPhase, { phase: "starting" }> = {
      phase: "starting",
      previous,
      done: promise,
      stopAfter: false,
    };
    this.setServer(starting);
    this.startServer(replaceMarked).then(
      (record) => {
        this.setServer({ phase: "running", record, idleTimer: null });
        this.stopAfterStart(starting);
        resolve();
      },
      (error: unknown) => {
        // As before the start: the helper may have stopped that server; its
        // liveness is checked at use.
        this.setServer(
          previous
            ? { phase: "running", record: previous, idleTimer: null }
            : { phase: "none" },
        );
        this.stopAfterStart(starting);
        reject(error);
      },
    );
    return promise;
  }

  private stopAfterStart(
    starting: Extract<ServerPhase, { phase: "starting" }>,
  ): void {
    if (!starting.stopAfter) return;
    // shutdown() waits on this stop and reports its failure.
    this.beginStop(false).catch(() => undefined);
  }

  // A replacement also ends the reload request and removes the marker
  // before the phase leaves stopping, so no caller sees it unmet.
  private beginStop(replace: boolean): Promise<void> {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const record = this.record;
    this.setServer({ phase: "stopping", record, replace, done: promise });
    void (async () => {
      try {
        await this.performShutdown();
      } catch (error) {
        this.setServer(
          record
            ? { phase: "running", record, idleTimer: null }
            : { phase: "none" },
        );
        throw error;
      }
      try {
        if (replace) {
          // A reload asked for during the stop is met too: the next server
          // starts after it.
          this.reloadRequested = false;
          await this.host.fs.rm(this.replaceMarkerPath);
        }
      } finally {
        this.setServer({ phase: "none" });
      }
    })().then(resolve, reject);
    return promise;
  }

  private async performShutdown(): Promise<void> {
    if (openCodeUnsupportedReason(this.platform)) return;
    // The profile, its record and the helper are agent space (design
    // section 3.2): the agent host does all of it as the agent user.
    const host = this.host;
    const record = this.record;
    // The helper stops the server that the record file names, which can be
    // another one than this process knows: one that an earlier office left.
    // Read first: the helper empties the file, also when that server lives on.
    const filed = await this.readRecord();
    await host.fs.mkdir(this.profileDir, 0o777);
    // The file can have moved with the profile.
    if (this.leaving && record && !filed) await this.writeRecord(record);
    await host.run(this.helperCommand(), {
      env: {
        ...host.baseEnv(),
        ...this.helperLockEnvironment(),
        ISOMUX_AGENT_TOKEN: undefined,
        OPENCODE_SERVER_ACTION: "stop",
        OPENCODE_PROFILE_DIR: this.profileDir,
        OPENCODE_SERVER_RECORD: this.recordPath,
        ISOMUX_TEST_OPENCODE_STOP_GRACE_MS:
          this.stopGraceMsForTests === undefined
            ? undefined
            : String(this.stopGraceMsForTests),
      },
      output: "ignore",
    });
    // The helper's own failure is not read. A server that still runs is a
    // failed stop: a member's files may move after a stop for good, and after
    // another one the next server would run beside it on the same profile.
    const running = () =>
      [filed, record].filter(
        (one): one is ServerRecord => one !== null && recordedServerRuns(one),
      );
    // While the threads of a process end, it can read as gone and then as
    // running: the helper can answer before the last one ended.
    const deadline = performance.now() + STOP_SETTLE_MS;
    let left = running();
    while (left.length > 0 && performance.now() < deadline) {
      await Bun.sleep(10);
      left = running();
    }
    if (left.length === 0) return;
    const pids = [...new Set(left.map(({ pid }) => pid))].join(" and ");
    // The next stop finds it by the file.
    const now = await this.readRecord();
    if (
      !now ||
      !left.some((one) => recordIdentity(one) === recordIdentity(now))
    )
      await this.writeRecord(left[0]).catch((err: unknown) => {
        console.error(
          `[opencode] The record of server process ${pids} was not written back:`,
          errMessage(err),
        );
      });
    throw new Error(`OpenCode server process ${pids} still runs`);
  }

  // Every start and stop runs under an exclusive lock on the record file:
  // flock(1) on Linux, and the helper's own flock(2) on macOS, which has no
  // flock CLI.
  private helperCommand(helper = this.host.openCodeHelperArgv()): string[] {
    return this.platform === "darwin"
      ? helper
      : ["flock", "--exclusive", this.recordPath, ...helper];
  }

  // The helper of a start: the one built from the code that this office runs
  // (start-helper-build.ts), in the profile, where the agent user can read it.
  // Written at each start, since an earlier office can have left another one.
  // A member's runtime brings its own. A stop runs the source file: it uses
  // none of the values that the helper compares, and it needs no build.
  private async startHelperArgv(): Promise<string[]> {
    const argv = this.host.openCodeHelperArgv();
    if (!argv.includes(OPENCODE_HELPER_PATH)) return argv;
    const path = join(this.profileDir, "start-server.js");
    await this.host.fs.writeText(path, await openCodeStartHelper(), {
      mode: 0o600,
      atomic: true,
    });
    return argv.map((arg) => (arg === OPENCODE_HELPER_PATH ? path : arg));
  }

  private helperLockEnvironment(): Record<string, string | undefined> {
    return {
      OPENCODE_SERVER_LOCK: this.platform === "darwin" ? "self" : undefined,
    };
  }

  private get binary(): string {
    this.resolvedBinary ??= this.host.openCodeBin(this.platform);
    return this.resolvedBinary;
  }

  private markReplaceable(otherTurnActive: boolean): boolean {
    const mark = this.unresponsive;
    return (
      mark !== null &&
      mark.pid === this.record?.pid &&
      (mark.afterPrompt || !otherTurnActive)
    );
  }

  // One start at a time: a second start with other revisions would stop the
  // server the first brings up, which a lease can already hold. A caller
  // joins the start in flight and takes its server; older revisions on it
  // are a pending replacement, made when the last turn or hold ends. A start
  // waits for a stop in flight. Without a start or stop to join, it starts.
  private async ensureServer(replaceMarked = false): Promise<void> {
    this.ensureServerSink();
    let joined = false;
    for (;;) {
      const server = this.server;
      if (server.phase === "starting" || server.phase === "stopping") {
        await server.done.catch(() => undefined);
        joined = true;
        continue;
      }
      const record = this.record;
      if (
        joined &&
        record &&
        processIdentityMatches(record.pid, record.startTicks) &&
        !(replaceMarked && record.pid === this.unresponsive?.pid)
      )
        return;
      this.assertOpen();
      await this.beginStart(replaceMarked);
      // A stop asked during this start runs now: start again after it.
      if (this.server.phase === "running") return;
      joined = true;
    }
  }

  // The revision a server started now gets: the shared server of a member's
  // OpenCode agents runs in its own PID namespace while isolation is on.
  private serverRevision(): string {
    return openCodeServerRevision(
      this.environmentRevision,
      processIsolationNow().state === "on",
    );
  }

  // Every failure has a line that a member can read, and the service log has
  // the whole error.
  private async startServer(replaceMarked: boolean): Promise<ServerRecord> {
    try {
      return await this.launchServer(replaceMarked);
    } catch (error) {
      if (startErrorPasses(error)) throw error;
      const { failure } = startFailureReport(error);
      logOpenCodeStartFailure({ failure, stderr: startErrorText(error) });
      throw new OpenCodeStartFailure(failure, { cause: error });
    }
  }

  private async launchServer(
    replaceMarked: boolean,
    retried = false,
  ): Promise<ServerRecord> {
    const binary = this.binary;
    const isolate = processIsolationNow().state === "on";
    const host = this.host;
    await host.fs.mkdir(this.profileDir, 0o777);
    const configPath = openCodeConfigFilePath(this.profileDir);
    await host.fs.writeText(configPath, `${JSON.stringify(this.config)}\n`, {
      mode: 0o600,
    });
    await host.fs.chmod(configPath, 0o600);
    const command = this.helperCommand(await this.startHelperArgv());
    const password = randomBytes(32).toString("base64url");
    // The server and what it starts carry a marker of their own; each
    // session's shells carry their session's (adapter.ts).
    const launchEnv = markedEnv(
      this.serverLaunchEnv(this.launchEnv),
      this.guardKey,
      "server",
    );
    const cwd = this.serverCwd;
    const startedAt = Date.now();
    const { stdout, stderr, exitCode } = await host.run(command, {
      cwd,
      env: {
        ...launchEnv,
        ...this.helperLockEnvironment(),
        // Debug capture is an operator-only process setting. An agent's
        // configured environment cannot enable secret-bearing output.
        ISOMUX_OPENCODE_DEBUG: process.env.ISOMUX_OPENCODE_DEBUG,
        OPENCODE_PROFILE_DIR: this.profileDir,
        OPENCODE_SERVER_RECORD: this.recordPath,
        OPENCODE_BINARY: binary,
        OPENCODE_SERVER_PASSWORD: password,
        OPENCODE_SERVER_CWD: cwd,
        OPENCODE_CONFIG: configPath,
        // Set even when unset: a member's variable of this name never
        // reaches the helper.
        OPENCODE_MODELS_PATH: this.modelsCatalog,
        // Set even when unset, as above. Facts only: the config layer
        // decides what they hide (config-layers.ts).
        [OPENCODE_PLACEHOLDER_KEYS_ENV]: placeholderKeysIn(launchEnv),
        // After the launch env, which holds the member's variables: the
        // safety plugin uses this process's roots, as Claude's hook does.
        OPENCODE_SAFETY_ROOTS: JSON.stringify({
          home: homedir(),
          env: {
            ISOMUX_HOME: STATE_ROOT,
            ISOMUX_ADMIN_SOCKET: ADMIN_SOCKET_PATH,
          },
          user: serverOsUser(),
        }),
        OPENCODE_ENVIRONMENT_REVISION: openCodeServerRevision(
          this.environmentRevision,
          isolate,
        ),
        [OPENCODE_ISOLATE_ENV]: isolate ? "1" : undefined,
        [OPENCODE_TASK_CAP_ENV]: isolate
          ? isolatedSpawnOptions(true).processCap?.toString()
          : undefined,
        OPENCODE_CONFIG_REVISION: this.configRevision,
        OPENCODE_SERVER_UNRESPONSIVE_PID:
          replaceMarked && this.unresponsive
            ? String(this.unresponsive.pid)
            : undefined,
      },
    });
    if (exitCode !== 0) {
      // "(code 143)" is the form deathCouldBeServerStop reads.
      const { failure, code } = readStartFailure(stdout) ?? {
        failure: unexpectedStartFailure(` (code ${exitCode})`),
      };
      logOpenCodeStartFailure({ failure, exitCode, stderr });
      // A wrap that the probe passed but bwrap could not set up: probe again,
      // and start once more in the form the new result gives.
      if (isolate && !retried && code === ISOLATION_SETUP_FAILED) {
        await reportIsolationSetupFailure();
        return this.launchServer(replaceMarked, true);
      }
      throw new OpenCodeStartFailure(failure, {
        code,
        cause: new Error(`The OpenCode start helper ended with ${exitCode}.`),
      });
    }
    const { adopted } = JSON.parse(stdout) as { adopted?: boolean };
    const record = await this.readRecord();
    if (!record)
      throw new Error("OpenCode startup did not write its server record.");
    // Each acquire adopts the server it finds: one of this process keeps its
    // time.
    const key = recordIdentity(record);
    if (!adopted || this.serverStart?.key !== key)
      this.serverStart = { key, at: adopted ? 0 : startedAt };
    this.recordLaunchVariables.set(
      record,
      new Set(
        Object.entries(launchEnv)
          .filter(([, value]) => value)
          .map(([name]) => name),
      ),
    );
    if (record.pid !== this.unresponsive?.pid) this.unresponsive = null;
    return record;
  }

  private async validateServerForTurn(
    otherTurnActive: boolean,
    beforePrompt = false,
  ): Promise<void> {
    const record = this.record;
    if (!record || !processIdentityMatches(record.pid, record.startTicks)) {
      await this.ensureServer();
      return;
    }
    // A missed mid-turn stream deadline replaces the server at the next
    // entry even while other turns run on it. A missed pre-prompt deadline
    // keeps the guard: a live server another turn is on is never stopped.
    if (this.unresponsive?.pid === record.pid) {
      if (this.markReplaceable(otherTurnActive)) {
        await this.ensureServer(true);
        return;
      }
      if (beforePrompt)
        throw new Error(
          "OpenCode server missed a deadline during another active turn.",
        );
    }
    // A busy server answers late but is alive; only an unreachable one is
    // replaced.
    if ((await this.turnHealthCheck(record)) !== "unreachable") return;
    if (otherTurnActive)
      throw new Error(
        "OpenCode server health check failed during an active turn.",
      );
    await this.ensureServer();
  }

  private computeConfigRevision(config: Record<string, unknown>): string {
    return (
      createHash("sha256")
        .update(openCodeConfigRevision(config))
        // Do not adopt a server started with the layers of OpenCode 1. Its
        // binary path differs too; this keeps the rule if that ever changes.
        .update("opencode 2 layers")
        .digest("hex")
    );
  }

  // A replacement is requested while the running server has other revisions
  // than the current ones, after a member's reload, or while the marker
  // exists. It never stops a running turn or held work and never waits for
  // them: meanwhile it stays pending, and new turns and acquires use the
  // current server. The last turn or hold to end replaces it
  // (replaceOnceIdle). A start or stop in flight ends first, and the request
  // is read again after it. ownHolds: the caller's own holds, which do not
  // count.
  private async replaceServerIfRequested(
    ownHolds = 0,
  ): Promise<"none" | "pending" | "replaced"> {
    for (;;) {
      if (!this.replacing()) {
        if (
          !this.replacementRequested() &&
          !(await this.host.fs.exists(this.replaceMarkerPath))
        )
          return "none";
      }
      // Another caller can have started the replacement during that await.
      const server = this.server;
      if (server.phase === "stopping" && server.replace) {
        await server.done;
        return "replaced";
      }
      if (this.use.turns > 0 || this.use.holds > ownHolds) return "pending";
      if (server.phase === "starting" || server.phase === "stopping") {
        await server.done.catch(() => undefined);
        continue;
      }
      await this.beginStop(true);
      return "replaced";
    }
  }

  private replacing(): boolean {
    return this.server.phase === "stopping" && this.server.replace;
  }

  private get replaceMarkerPath(): string {
    return join(this.profileDir, "server.replace");
  }

  // From the record, not a flag: a server that any start gave the current
  // revisions satisfies a request, and one that a start in flight brought up
  // with older revisions does not. No running server is not stale.
  private recordStale(): boolean {
    const record = this.record;
    return (
      record !== null &&
      (record.environmentRevision !== this.serverRevision() ||
        record.configRevision !== this.configRevision)
    );
  }

  private replacementRequested(): boolean {
    return this.recordStale() || this.reloadRequested;
  }

  private hold(): () => void {
    this.changeUse("holds", 1);
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      this.changeUse("holds", -1);
      this.replaceOnceIdle();
    };
  }

  // At the end of a turn or hold: a pending replacement runs once neither is
  // left. Retained leases get the new server at once, as after a replacement
  // at acquire.
  private replaceOnceIdle(): void {
    if (this.use.turns > 0 || this.use.holds > 0) return;
    void this.replaceIdleServer()
      .catch(() => {
        console.error(
          "[opencode] Server replacement after the last turn failed.",
        );
        return true;
      })
      .then((tried) => {
        this.wakeCurrentWaiters();
        if (tried) this.wakeTurnsBehindWaiters();
      });
  }

  // True when the replacement ran.
  private async replaceIdleServer(): Promise<boolean> {
    if ((await this.replaceServerIfRequested()) !== "replaced") return false;
    if (this.use.leases > 0 && !this.record) await this.ensureServer();
    return true;
  }

  private async readRecord(): Promise<ServerRecord | null> {
    try {
      const record: unknown = JSON.parse(
        await this.host.fs.readText(this.recordPath),
      );
      return isServerRecord(record) ? record : null;
    } catch {
      return null;
    }
  }

  private async writeRecord(record: ServerRecord): Promise<void> {
    await this.host.fs.writeText(this.recordPath, JSON.stringify(record), {
      mode: 0o600,
    });
  }
}

// Whether `value` is a secret's placeholder for `name` (the secrets runtime,
// wired by the office). Returns the check it replaced, so a test can put it
// back.
let isSecretPlaceholder: (name: string, value: string) => boolean = () => false;

export function setOpenCodePlaceholderCheck(
  fn: typeof isSecretPlaceholder,
): typeof isSecretPlaceholder {
  const previous = isSecretPlaceholder;
  isSecretPlaceholder = fn;
  return previous;
}

// The checked key names whose value in `env` is a secret's placeholder, as
// the helper variable's JSON list; undefined when none is.
function placeholderKeysIn(
  env: Record<string, string | undefined>,
): string | undefined {
  const names = OPENCODE_PLACEHOLDER_CHECKED_KEYS.filter((name) => {
    const value = env[name];
    return !!value && isSecretPlaceholder(name, value);
  });
  return names.length > 0 ? JSON.stringify(names) : undefined;
}

export const openCodeSupervisor = new OpenCodeSupervisor();

const environmentSupervisors = new Map<string, OpenCodeSupervisor>();

// An isolated member's tag (server/agent-host.ts) is kept: it picks the host.
function launchEnvFor(
  env: Record<string, string | undefined> | undefined,
): Record<string, string> {
  const owner = memberEnvOwner(env);
  const out: Record<string, string> = Object.fromEntries(
    Object.entries(env ?? {})
      // Agent tokens are per-agent capabilities. A shared OpenCode server must
      // never inherit one agent's token or use it as a profile discriminator.
      // Per-turn tool authority reaches the agent through the authority broker
      // (authority-broker.ts), never through the shared process env.
      .filter(([name]) => name !== "ISOMUX_AGENT_TOKEN")
      .filter((entry): entry is [string, string] => entry[1] !== undefined)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
  return owner === undefined ? out : tagMemberEnv(out, owner);
}

function supervisorKey(environmentKey: string): string {
  const profileDir = openCodeProfilePaths(environmentKey).profileDir;
  return profileDir.slice(profileDir.lastIndexOf("/") + 1);
}

// Whether `member` (undefined: the office) is still the one whose host the
// profile of this key is on. A member with an OS user keeps their host, also
// one that is not ready or whose record is broken: that host refuses each
// call with its own reason.
function onHostNow(
  environmentKey: string,
  member: string | undefined,
): boolean {
  if (member !== undefined) return hostFor(member).member === member;
  const owner = openCodeProfileOwner(environmentKey);
  return owner === undefined || hostFor(owner).member === undefined;
}

// True while the OS user of the key's member is switched on or off. The
// member may have none yet, so openCodeProfileOwner does not know them.
function profileHostSwitching(environmentKey: string): boolean {
  return switchingMembers().some((userId) => {
    const key = profileKeyForOwner(userId);
    return environmentKey === key || environmentKey.startsWith(`${key}\0`);
  });
}

// True when the key's member is being removed or is gone: a request that
// waited since before the removal starts no server for them.
function profileOwnerClosed(environmentKey: string): boolean {
  return closedMembers().some((userId) => {
    const key = profileKeyForOwner(userId);
    return (
      (environmentKey === key || environmentKey.startsWith(`${key}\0`)) &&
      !otherUsesOfKey(key, userId).pin
    );
  });
}

// The supervisors that supervisorOf took out of the map, until their servers
// ended. Never rejects.
const leavingSupervisors = new Set<Promise<void>>();

// The one lookup of environmentSupervisors. A supervisor of the host before,
// or with the profile folder of that host, closes and leaves the map: it
// would run the member's turns there. One that a failed change of host closed
// opens again after the change, so a profile never has two on one host.
function supervisorOf(environmentKey: string): OpenCodeSupervisor | undefined {
  const key = supervisorKey(environmentKey);
  const supervisor = environmentSupervisors.get(key);
  if (!supervisor) return undefined;
  const { profileDir } = openCodeProfilePaths(environmentKey);
  // A host that is not ready, or a broken record, tells no folder: the
  // supervisor stays.
  const sameFolder =
    supervisor.profileDir === profileDir ||
    profileDir.startsWith(`${NOT_READY_PATH}/`) ||
    openCodeProfileOwner(environmentKey) !== supervisor.hostMember;
  if (onHostNow(environmentKey, supervisor.hostMember) && sameFolder) {
    if (!supervisor.isClosed) return supervisor;
    // It waits for its stop (stopOpenCodeServers, or the office's).
    if (
      profileHostSwitching(environmentKey) ||
      serverStopping() ||
      profileOwnerClosed(environmentKey)
    )
      return undefined;
    supervisor.reopen();
    return supervisor;
  }
  environmentSupervisors.delete(key);
  const left: Promise<void> = supervisor
    .leaveHost()
    .catch((err: unknown) => {
      console.error(
        "[opencode] An OpenCode server on the host that its member left was not stopped:",
        errMessage(err),
      );
    })
    .finally(() => leavingSupervisors.delete(left));
  leavingSupervisors.add(left);
  return undefined;
}

// A saved env variable, secret or MCP server, with the inputs a session start
// passes to openCodeSupervisorForEnvironment. Only an existing supervisor
// takes it; none is created.
export function updateOpenCodeSupervisorSettings(
  environmentKey: string,
  env: Record<string, string | undefined> | undefined,
  environmentRevision: string,
  mcpServers: AgentMcpServer[],
): void {
  const supervisor = supervisorOf(environmentKey);
  if (!supervisor || memberEnvOwner(env) !== supervisor.hostMember) return;
  supervisor.updateSettings(launchEnvFor(env), environmentRevision, mcpServers);
}

// A change a turn must not start without (the office sign-in fallback): the
// existing supervisor takes the new inputs and the caller waits until its
// server runs with them. No supervisor in this process: no server of this
// process runs, and the next acquire starts one with the new inputs.
export async function awaitOpenCodeServerSettings(
  environmentKey: string,
  env: Record<string, string | undefined> | undefined,
  environmentRevision: string,
  mcpServers: AgentMcpServer[],
  signal?: AbortSignal,
): Promise<void> {
  const supervisor = supervisorOf(environmentKey);
  if (!supervisor || memberEnvOwner(env) !== supervisor.hostMember) {
    await Promise.all(leavingSupervisors);
    return;
  }
  supervisor.updateSettings(launchEnvFor(env), environmentRevision, mcpServers);
  await supervisor.waitUntilCurrent({ signal });
}

// Backend.sharedServer: the supervisor of this key, if this process has one.
export function sharedOpenCodeServer(
  environmentKey: string,
): SharedServer | null {
  return supervisorOf(environmentKey) ?? null;
}

// Where the profile of this key is now: an isolated member's is in their agent
// space.
function profilePlace(environmentKey: string): {
  owner: string | undefined;
  host: AgentHost;
  profileDir: string;
} {
  const owner = openCodeProfileOwner(environmentKey);
  return {
    owner,
    host: owner === undefined ? officeAgentHost() : hostFor(owner),
    profileDir: openCodeProfilePaths(environmentKey).profileDir,
  };
}

// A member's /reload-plugins for the server of this environment key. With no
// supervisor in this process, no server of this process runs, but one an
// earlier process left would be adopted with the old plugins: the
// server.replace marker makes the next acquire stop it instead. No profile
// folder: nothing ever ran, and none is created.
export async function reloadOpenCodeServer(
  environmentKey: string,
): Promise<"reloaded" | "pending"> {
  const supervisor = supervisorOf(environmentKey);
  if (supervisor) return supervisor.requestReload();
  const { profileDir, host } = profilePlace(environmentKey);
  if (await host.fs.exists(profileDir))
    await host.fs.writeText(join(profileDir, "server.replace"), "", {
      mode: 0o600,
    });
  return "reloaded";
}

// Throws AgentMovingError while the member's OS user is switched and no
// server runs for them, and for an env of another host than theirs now.
// Throws OpenCodeSupervisorClosedError while the office stops and none is open,
// and MemberClosedError for a removed member with none open.
// `mcpServers` undefined keeps the list the profile's supervisor has: callers
// that do not start an agent session (a model list, a transcript read) must
// not drop the servers.
export function openCodeSupervisorForEnvironment(
  environmentKey: string | undefined,
  env: Record<string, string | undefined> | undefined,
  environmentRevision = "default",
  mcpServers?: AgentMcpServer[],
  // Undefined keeps the list the supervisor has, as for mcpServers.
  skillPaths?: string[],
): OpenCodeSupervisor {
  const launchEnv = launchEnvFor(env);
  if (!environmentKey) {
    throw new Error("OpenCode session environment identity is required.");
  }
  // An env built before the member's host changed, and used after it.
  if (!onHostNow(environmentKey, memberEnvOwner(env)))
    throw new AgentMovingError();
  const profileDir = openCodeProfilePaths(environmentKey).profileDir;
  const key = supervisorKey(environmentKey);
  let supervisor = supervisorOf(environmentKey);
  if (!supervisor) {
    // Its server would outlive the office.
    if (serverStopping())
      throw new OpenCodeSupervisorClosedError(
        "OpenCode server closed: the office is stopping.",
      );
    // The one that runs serves until the switch stops it (the stop of a turn
    // needs it); a new one could outlive the switch on the host before.
    if (profileHostSwitching(environmentKey)) throw new AgentMovingError();
    if (profileOwnerClosed(environmentKey)) throw new MemberClosedError();
    supervisor = new OpenCodeSupervisor({
      profileDir,
      launchEnv,
      environmentRevision,
      mcpServers: mcpServers ?? [],
      skillPaths,
    });
    environmentSupervisors.set(key, supervisor);
  } else {
    if (mcpServers) supervisor.updateMcpServers(mcpServers);
    if (skillPaths) supervisor.updateSkillPaths(skillPaths);
    supervisor.updateLaunchEnvironment(launchEnv, environmentRevision);
  }
  return supervisor;
}

// The servers of these environment keys stop and their supervisors close and
// go, so the next acquire starts one where the profile is now (a member's
// move to their own OS user, server/member-move.ts). Also a server that an
// earlier office process left, which no supervisor knows. Rejects when one
// still runs, once every stop has ended: nothing is stopped after it.
export async function stopOpenCodeServers(
  environmentKeys: string[],
): Promise<void> {
  const stops = await Promise.allSettled(environmentKeys.map(stopServerOf));
  await Promise.all(leavingSupervisors);
  const errors = stops.flatMap((stop) =>
    stop.status === "rejected" ? [stop.reason as unknown] : [],
  );
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1)
    throw new Error(errors.map((err) => errMessage(err)).join("; "));
}

async function stopServerOf(environmentKey: string): Promise<void> {
  // One of another host leaves here.
  supervisorOf(environmentKey);
  const key = supervisorKey(environmentKey);
  const supervisor = environmentSupervisors.get(key);
  if (!supervisor) return stopLeftServer(environmentKey);
  // Out of the map only once its server stopped: after a failed stop, the
  // next switch stops it again.
  await supervisor.close();
  if (supervisor.isClosed && environmentSupervisors.get(key) === supervisor)
    environmentSupervisors.delete(key);
}

// The server that the record file names, with no supervisor in this process.
// An empty file runs the helper too: a start can hold its lock.
async function stopLeftServer(environmentKey: string): Promise<void> {
  const { owner, host, profileDir } = profilePlace(environmentKey);
  // A host that is not ready has no folder and runs nothing. An error would
  // stop the rerun of a switch that did not finish.
  if (profileDir.startsWith(`${NOT_READY_PATH}/`)) return;
  const left = new OpenCodeSupervisor({
    profileDir,
    launchEnv: owner === undefined ? {} : tagMemberEnv({}, owner),
  });
  if (await host.fs.exists(left.recordPath)) await left.close();
}

// Tests: stop every OpenCode server this process's supervisors run, as the
// office's stop does (below), and leave them usable for the next boot in the
// same process. A test office stops in process, where no stop hook runs.
export async function _testStopOpenCodeServers(): Promise<void> {
  const supervisors = [...environmentSupervisors.values()];
  environmentSupervisors.clear();
  await Promise.all([
    // It always exists: its stop helper would cost every test office stop
    // about 0.1 s and make a profile folder, so only when it has a server.
    openCodeSupervisor.hasServer ? openCodeSupervisor.shutdown() : undefined,
    ...supervisors.map((supervisor) => supervisor.close()),
    ...leavingSupervisors,
  ]);
}

// Reap the OpenCode servers before the office process exits. Closed, so a
// turn or one-shot still in flight starts no server that outlives the office.
runAtServerStop(() =>
  Promise.all([
    openCodeSupervisor.close(),
    ...[...environmentSupervisors.values()].map((supervisor) =>
      supervisor.close(),
    ),
    ...leavingSupervisors,
  ]),
);
