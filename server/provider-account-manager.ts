import { homedir } from "node:os";
import {
  memberOfficeFolder,
  effectiveProviderDirectory,
} from "./provider-folders.ts";
import { unlinkSync } from "node:fs";
import type { MemberProviderStatus } from "../shared/contract-shapes.ts";
import { isAbsolute, resolve } from "node:path";
import { assertMemberOpen, MemberClosedError } from "./member-removal.ts";
import { managedUserEnvExists, readManagedUserEnv } from "./user-env.ts";
import { listUsers } from "./users.ts";
import {
  buildEnvForUserId,
  buildOfficeEnv,
  claudeCloudSelectionEnv,
  cloudVariableForScope,
  envSourceForUserId,
  environmentSourceRevisionForUserId,
  readOfficeEnvFile,
} from "./env-loader.ts";
import {
  claudeCloudEntryProblem,
  readClaudeCloudEntry,
  removeClaudeCloudEntry,
  saveClaudeCloudEntry,
} from "./claude-cloud-entries.ts";
import {
  ISOMUX_CODEX_HOME,
  withIsomuxCodexHome,
} from "./backends/codex/native-bin.ts";
import { CodexAccountClient } from "./backends/codex/account.ts";
import { ClaudeAccountClient } from "./backends/claude/account.ts";
import {
  claudeEnvSignedIn,
  cloudFlag,
  isClaudeCloudSelected,
  isClaudeCodeAuthenticatedOnHost,
} from "./backends/claude-install-check.ts";
import { isCodexAuthenticatedOnHost } from "./backends/codex/native-bin.ts";
import {
  CLAUDE_MOVED_KEYS,
  claudeKeyInEngine,
  claudeProviderKeyApplied,
} from "./backends/claude/engine-env.ts";
import type { HandlerErrorStatus } from "./routes/executor.ts";
import type {
  ClaudeCloudEntry,
  EnvVariableSource,
  ProviderCloudWire,
  ProviderAccountProvider,
  ProviderAccountScope,
  ProviderAccountWire,
  ProviderLoginStartRes,
} from "../shared/types.ts";
import {
  activatePersonalProvider,
  deactivatePersonalProvider,
  ensurePersonalProviderHomeOnHost,
  isPersonalProviderActive,
  personalProviderActivation,
  personalProviderHome,
} from "./provider-homes.ts";
import {
  providerApiKeyProblem,
  readProviderApiKey,
  PROVIDER_API_KEY_PROVIDERS,
  removeProviderApiKey,
  saveProviderApiKey,
  type ProviderApiKeyProvider,
} from "./provider-api-keys.ts";
import type { SecretSetChange } from "./secret-proxy/runtime.ts";
import { providerFallback } from "./provider-fallback.ts";
import { memberUsageCap } from "./member-usage-cap.ts";
import { clearClaudeConnectors } from "./claude-connectors.ts";
import { memberEnvOwner, officeAgentHost } from "./agent-host.ts";
import {
  AgentMovingError,
  memberHostWork,
  memberSwitchRunning,
} from "./agent-host-work.ts";
import { hostFor } from "./member-hosts.ts";
import type {
  ClaudeSignIn,
  ClaudeSignInEnd,
  ClaudeSignInEnds,
  ListedClaudeSignIn,
} from "./claude-sign-in-end.ts";

// Never an entry's credential, nor a parser's message.
const INVALID_CLOUD_ENTRY =
  "The Bedrock or Vertex AI settings are not valid. Check the region, the project ID and the key.";
const CLOUD_UNAVAILABLE =
  "The Bedrock or Vertex AI settings could not be saved.";

const CLAUDE_CONFIG_INVALID =
  "CLAUDE_CONFIG_DIR must be an absolute directory.";
const CODEX_HOME_INVALID = "CODEX_HOME must be an absolute directory.";
const ACCOUNT_STATUS_TTL_MS = 30_000;
const LOGIN_TIMEOUT_MS = 10 * 60_000;
// Five isolated probes per provider on 2026-09-16 took 648-2,609 ms for Codex
// and 1,007-1,295 ms for Claude. This is about 5.7x the slowest healthy probe.
const ACCOUNT_STATUS_TIMEOUT_MS = 15_000;
const ACCOUNT_BEFORE_TIMEOUT_MS = 1_000;

type ScheduleAccountStatusTimeout = (onTimeout: () => void) => () => void;
const PROBE_TIMED_OUT = Symbol("probeTimedOut");
type ProbedAccountWire = ProviderAccountWire & {
  [PROBE_TIMED_OUT]?: true;
};
// Keep the message empty: probe() exposes Error.message on the wire, and the
// card would otherwise render uncatalogued server English.
class AccountStatusTimeout extends Error {}

export interface ProviderAccountReadOptions {
  provider: ProviderAccountProvider;
  scope: ProviderAccountScope;
  refresh: true;
  signal: AbortSignal;
}

type AccountClient = CodexAccountClient | ClaudeAccountClient;

export type CreateCodexAccountClient = (
  env?: Record<string, string | undefined>,
) => CodexAccountClient;
export type CreateClaudeAccountClient = (
  env?: Record<string, string | undefined>,
) => ClaudeAccountClient;
type Target = {
  // The member whose host a personal scope's process runs on.
  member?: string;
  provider: ProviderAccountProvider;
  scope: ProviderAccountScope;
  key: string;
  dir: string;
  shared: boolean;
  env: Record<string, string | undefined>;
  autoPersonal?: boolean;
  externalCli: boolean;
  explicitDirectory: boolean;
};

export type EffectiveProviderAccountTarget = Pick<
  Target,
  "provider" | "scope" | "dir"
>;

type LoginStartOutcome =
  | { ok: true; value: ProviderLoginStartRes }
  | {
      ok: false;
      status: HandlerErrorStatus;
      code: string;
      message?: string;
      detail?: Record<string, unknown>;
    };

// A login holds its directory from the first call to startLogin: while it is
// "starting" it waits for running probes and has no client or URL yet. Then
// it waits for the member (the link, the Claude code, the device code), then
// verifies the account, then ends with an outcome that one push carries
// before the directory is free again. The phase is the only sign-in state:
// every wire of a running sign-in comes from activeWire.
type LoginOutcome = {
  loginStatus: "succeeded" | "failed" | "interrupted";
  accountStatus: ProviderAccountWire["accountStatus"];
  accountLabel?: string;
  error?: string;
};
type LoginClient = {
  client: AccountClient;
  loginId?: string;
  authUrl: string;
  userCode?: string;
};
type LoginState =
  | { phase: "starting"; started: Promise<LoginStartOutcome> }
  | (LoginClient & { phase: "waiting" | "verifying" })
  | {
      phase: "ended";
      client: AccountClient;
      loginId?: string;
      outcome: LoginOutcome;
    };
type Active = {
  userId: string;
  // What the account was when the sign-in started, and still is until it
  // completes: Claude keeps the old sign-in while a new one waits.
  before: Pick<ProviderAccountWire, "accountStatus" | "accountLabel">;
  holderName: string;
  startedAt: number;
  target: Target;
  cacheKey: string;
  state: LoginState;
};

export class ProviderAccountManager {
  private active = new Map<string, Active>();
  private statusCache = new Map<
    string,
    { checkedAt: number; wire: ProviderAccountWire }
  >();
  private probes = new Map<string, Promise<ProviderAccountWire>>();
  // Running probes per directory (target.key), for startLogin to wait on.
  private inflight = new Map<string, Set<Promise<unknown>>>();
  private cacheGenerations = new Map<string, number>();
  // Moves at every change to the sign-in on a directory (target.key), so a
  // read that overlapped one reads that directory again before it answers.
  private loginRevisions = new Map<string, number>();
  // Told when a sign-in or sign-out changes the account at `dir`; signedIn:
  // there is one now. The office points it at the agent manager.
  onAccountChanged: (
    provider: ProviderAccountProvider,
    dir: string,
    signedIn: boolean,
  ) => void = () => {};
  // Told when a Claude API key of the Model providers page is saved or
  // removed (task 2abdc171): the office points it at envChanged.
  onApiKeyChanged: (change: SecretSetChange) => void = () => {};

  // The end of the Claude sign-ins (server/claude-sign-in-end.ts); the office
  // sets it. changed() is awaited after a completed sign-in and a sign-out,
  // before the accounts are published.
  signInEnds: Pick<ClaudeSignInEnds, "changed" | "endOf"> = {
    changed: async () => {},
    endOf: () => null,
  };

  constructor(
    private readonly emit: (
      userId: string,
      accounts: ProviderAccountWire[],
    ) => void,
    private readonly createCodex: CreateCodexAccountClient = (env) =>
      new CodexAccountClient(env),
    private readonly loginTimeoutMs = LOGIN_TIMEOUT_MS,
    // The cache key part for a member's environment: its revision, so a
    // changed env file or secret reads the status again.
    private readonly environmentKeyForUser: (
      userId: string,
    ) => string = environmentSourceRevisionForUserId,
    private readonly envForUser: (
      userId: string,
    ) => Record<string, string | undefined> | undefined = buildEnvForUserId,
    private readonly createClaude: CreateClaudeAccountClient = (env) =>
      new ClaudeAccountClient(env),
    private readonly officeEnv: () => Record<
      string,
      string | undefined
    > = buildOfficeEnv,
    private readonly officeFileEnv: () => Record<
      string,
      string
    > = readOfficeEnvFile,
    private readonly userEnv: (userId: string) => Record<string, string> = (
      userId,
    ) =>
      managedUserEnvExists(userId) ? (readManagedUserEnv(userId) ?? {}) : {},
    private readonly users: () => Array<{
      id: string;
      name?: string;
    }> = listUsers,
    private readonly personalHome: typeof personalProviderHome = personalProviderHome,
    // A test may answer at once; the real one is async for a member's host.
    private readonly ensurePersonalHome: (
      userId: string,
      provider: ProviderAccountProvider,
    ) => string | Promise<string> = ensurePersonalProviderHomeOnHost,
    private readonly personalActive: typeof isPersonalProviderActive = isPersonalProviderActive,
    private readonly activatePersonal: typeof activatePersonalProvider = activatePersonalProvider,
    private readonly deactivatePersonal: typeof deactivatePersonalProvider = deactivatePersonalProvider,
    private readonly scheduleAccountStatusTimeout: ScheduleAccountStatusTimeout = (
      onTimeout,
    ) => {
      const timer = setTimeout(onTimeout, ACCOUNT_STATUS_TIMEOUT_MS);
      return () => clearTimeout(timer);
    },
    // Where the member's agents get a name: a Claude model key
    // (ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN), or CLAUDE_CONFIG_DIR. Read
    // on every read, never cached.
    private readonly apiKeySource: (
      userId: string,
      name: string,
    ) => EnvVariableSource | null = (userId, name) =>
      envSourceForUserId(userId, name),
    // Whether a Claude key in `env` reaches the CLI (engine-env.ts).
    private readonly claudeKeyWins: (
      env: Record<string, string | undefined>,
    ) => boolean = claudeKeyInEngine,
    // The env a Claude engine of the member starts on, with the provider key
    // of the Model providers page (env-loader.ts, the provider option).
    private readonly claudeEnvForUser: (
      userId: string,
    ) => Record<string, string | undefined> | undefined = (userId) =>
      buildEnvForUserId(userId, undefined, { provider: "claude" }),
    // The Claude cloud entry of a scope (claude-cloud-entries.ts, task
    // e1aabe70). Read on every read, never cached.
    private readonly cloudEntry: (
      owner: { office: true } | { userId: string },
    ) => ClaudeCloudEntry | null = readClaudeCloudEntry,
    // The cloud switch a scope's own variables or secrets still turn on.
    private readonly cloudVariable: (
      userId: string,
      scope: ProviderAccountScope,
    ) => string | null = cloudVariableForScope,
  ) {}

  effectiveTarget(
    userId: string,
    provider: ProviderAccountProvider,
  ): EffectiveProviderAccountTarget {
    const office = this.target(userId, provider, "office");
    const env = this.envForUser(userId) ?? officeAgentHost().baseEnv();
    if (provider === "claude" && isClaudeCloudSelected(env)) {
      // The member's own entry, when it is the route; else the office's
      // entry or the server's own cloud.
      // (the merge's personal scope rule, env-loader.ts: active, or their
      // own config folder from a variable or a secret).
      const folder = this.apiKeySource(userId, "CLAUDE_CONFIG_DIR");
      const personal =
        this.cloudEntry({ userId }) !== null &&
        (this.personalActive(userId, "claude") ||
          folder === "member_variable" ||
          folder === "member_secret");
      const target = personal
        ? this.target(userId, provider, "personal")
        : office;
      return { provider, scope: target.scope, dir: target.dir };
    }
    const effectiveDir = effectiveProviderDirectory(provider, env);
    // A member with their own OS user runs on the office sign-in in their
    // own space (server/office-login-sync.ts): the office's scope.
    if (
      effectiveDir === resolve(office.dir) ||
      effectiveDir === memberOfficeFolder(userId, provider)
    ) {
      return { provider, scope: "office", dir: effectiveDir };
    }
    const personal = this.target(userId, provider, "personal");
    if (effectiveDir !== resolve(personal.dir)) {
      throw new Error(
        `Cannot map the active ${provider} directory to a scope.`,
      );
    }
    return {
      provider,
      scope: "personal",
      dir: effectiveDir,
    };
  }

  // The office's Claude sign-in and each member's own, for the end monitor.
  claudeSignIns(): ListedClaudeSignIn[] {
    const users = this.users();
    // Any member resolves the office's.
    const office = users[0]
      ? [this.listedClaudeSignIn(users[0].id, "office")]
      : [];
    return [
      ...office,
      ...users.map((user) => this.listedClaudeSignIn(user.id, "personal")),
    ];
  }

  private listedClaudeSignIn(
    userId: string,
    accountScope: ProviderAccountScope,
  ): ListedClaudeSignIn {
    const office = accountScope === "office";
    const scope: ClaudeSignIn["scope"] = office
      ? { kind: "office" }
      : { kind: "member", userId };
    try {
      const target = this.target(userId, "claude", accountScope);
      const owner = office ? { office: true as const } : { userId };
      const on =
        (office ||
          !target.autoPersonal ||
          this.personalActive(userId, "claude") ||
          // A first own sign-in, before it turns the scope on.
          this.active.has(target.key)) &&
        !claudeEnvSignedIn(target.env) &&
        readProviderApiKey("claude", owner) === null &&
        this.cloudEntry(owner) === null;
      return on
        ? { state: "on", scope, dir: target.dir, env: target.env }
        : { state: "off", scope };
    } catch {
      return { state: "unresolved", scope };
    }
  }

  // Whether the office, or a member's own scope, has a way in to a provider:
  // a key or a cloud entry of the Model providers page, or a sign-in in the
  // folder of its card. Reads files, through the member's host, and starts no
  // client. For the page "Finish the copy" (task 63490736).
  async signedIn(
    owner: { office: true } | { userId: string },
    provider: ProviderAccountProvider,
  ): Promise<boolean> {
    const office = "office" in owner;
    if (readProviderApiKey(provider, owner) !== null) return true;
    if (provider === "claude" && this.cloudEntry(owner) !== null) return true;
    const userId = office ? this.users()[0]?.id : owner.userId;
    if (userId === undefined) return false;
    try {
      const scope = office ? "office" : "personal";
      const { env } = this.target(userId, provider, scope);
      return await (provider === "claude"
        ? isClaudeCodeAuthenticatedOnHost(env)
        : isCodexAuthenticatedOnHost(env));
    } catch {
      // Their host does not answer, or their folder is not theirs alone.
      return false;
    }
  }

  // The email of one of those sign-ins, from the status read of the cards.
  // Null when it has none, the read fails or a sign-in runs on the folder.
  async claudeSignInEmail({ scope }: ClaudeSignIn): Promise<string | null> {
    const office = scope.kind === "office";
    const userId = office ? this.users()[0]?.id : scope.userId;
    if (userId === undefined) return null;
    try {
      const target = this.target(
        userId,
        "claude",
        office ? "office" : "personal",
      );
      if (this.active.has(target.key)) return null;
      return (await this.probe(target)).accountLabel ?? null;
    } catch {
      return null;
    }
  }

  // The directory whose claude.ai connectors a scope's Claude sign-in carries,
  // for the integrations list. Null when the scope cannot be resolved (a
  // collision) or runs on Bedrock or Vertex, which has no claude.ai login.
  claudeConnectorDir(
    userId: string,
    scope: ProviderAccountScope,
  ): string | null {
    let target: Target;
    try {
      target = this.target(userId, "claude", scope);
    } catch {
      return null;
    }
    return isClaudeCloudSelected(target.env) ? null : resolve(target.dir);
  }

  // The directory of the member's personal sign-in for a provider, for the
  // owners' account usage card. Null when it cannot be resolved (a
  // collision).
  personalDirectory(
    userId: string,
    provider: ProviderAccountProvider,
  ): string | null {
    try {
      return resolve(this.target(userId, provider, "personal").dir);
    } catch {
      return null;
    }
  }

  // The Claude config directory of a scope's sign-in for this member, cloud
  // or not: Claude's own settings live there. Null when the scope has none.
  claudeConfigDir(userId: string, scope: ProviderAccountScope): string | null {
    try {
      return resolve(this.target(userId, "claude", scope).dir);
    } catch {
      return null;
    }
  }

  private normalizePersonal(
    value: string | undefined,
    invalid: string,
  ): string {
    const trimmed = value?.trim();
    if (!trimmed || !isAbsolute(trimmed)) throw new Error(invalid);
    return resolve(trimmed);
  }

  private collision(
    provider: ProviderAccountProvider,
    kind: "office" | "member" | "external",
  ): Error {
    const variable = provider === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME";
    const name = provider === "claude" ? "Claude" : "Codex";
    const target =
      kind === "office"
        ? `the office ${name} account directory`
        : kind === "member"
          ? `another member's ${name} account directory`
          : `the box's external ${name} CLI directory`;
    return new Error(
      `${variable} collides with ${target}. Choose a different directory.`,
    );
  }

  private target(
    userId: string,
    provider: ProviderAccountProvider,
    scope: ProviderAccountScope,
  ): Target {
    const own = this.userEnv(userId);
    const officeEnv = this.officeEnv();
    if (provider === "codex") {
      const officeDir = resolve(
        withIsomuxCodexHome(officeEnv).CODEX_HOME ?? ISOMUX_CODEX_HOME,
      );
      if (scope === "office") {
        return {
          provider,
          scope,
          key: `codex:${officeDir}`,
          dir: officeDir,
          shared: this.users().length > 1,
          // The office's env, as for Claude: a member's env would start the
          // reader on their host, which cannot reach the office's folder.
          env: { ...officeEnv, CODEX_HOME: officeDir },
          externalCli: officeDir === resolve(homedir(), ".codex"),
          explicitDirectory: false,
        };
      }
      const explicit = own.CODEX_HOME?.trim();
      const autoPersonal = !explicit;
      const dir = explicit
        ? this.normalizePersonal(explicit, CODEX_HOME_INVALID)
        : resolve(this.personalHome(userId, "codex"));
      if (explicit && dir === officeDir)
        throw this.collision("codex", "office");
      if (explicit && dir === resolve(ISOMUX_CODEX_HOME))
        throw this.collision("codex", "office");
      if (explicit && dir === resolve(homedir(), ".codex"))
        throw this.collision("codex", "external");
      const officeValue = this.officeFileEnv().CODEX_HOME?.trim();
      if (explicit && officeValue && resolve(officeValue) === dir)
        throw this.collision("codex", "office");
      const processValue = process.env.CODEX_HOME?.trim();
      if (explicit && processValue && resolve(processValue) === dir)
        throw this.collision("codex", "office");
      for (const other of this.users()) {
        if (other.id === userId) continue;
        const otherValue = this.userEnv(other.id).CODEX_HOME?.trim();
        if (otherValue && isAbsolute(otherValue) && resolve(otherValue) === dir)
          throw this.collision("codex", "member");
        if (resolve(this.personalHome(other.id, "codex")) === dir)
          throw this.collision("codex", "member");
      }
      return {
        member: userId,
        provider,
        scope,
        key: `codex:${dir}`,
        dir,
        shared: false,
        env: {
          ...(this.envForUser(userId) ?? officeAgentHost().baseEnv()),
          CODEX_HOME: dir,
        },
        autoPersonal,
        externalCli: false,
        explicitDirectory: Boolean(explicit),
      };
    }

    const officeDir = resolve(
      officeEnv.CLAUDE_CONFIG_DIR?.trim() || resolve(homedir(), ".claude"),
    );
    if (scope === "office") {
      return {
        provider,
        scope,
        key: `claude:${officeDir}`,
        dir: officeDir,
        shared: this.users().length > 1,
        env: { ...officeEnv, CLAUDE_CONFIG_DIR: officeDir },
        externalCli: officeDir === resolve(homedir(), ".claude"),
        explicitDirectory: false,
      };
    }

    // This is an accident barrier, not hostile-member isolation. Comparisons
    // are lexical; authenticated members already have shell-equivalent access.
    const explicit = own.CLAUDE_CONFIG_DIR?.trim();
    const autoPersonal = !explicit;
    const dir = explicit
      ? this.normalizePersonal(explicit, CLAUDE_CONFIG_INVALID)
      : resolve(this.personalHome(userId, "claude"));
    if (explicit && dir === resolve(homedir(), ".claude"))
      throw this.collision("claude", "external");
    if (explicit && dir === officeDir) throw this.collision("claude", "office");
    const officeValue = this.officeFileEnv().CLAUDE_CONFIG_DIR?.trim();
    if (explicit && officeValue && resolve(officeValue) === dir)
      throw this.collision("claude", "office");
    const processValue = process.env.CLAUDE_CONFIG_DIR?.trim();
    if (explicit && processValue && resolve(processValue) === dir)
      throw this.collision("claude", "office");
    for (const other of this.users()) {
      if (other.id === userId) continue;
      const otherValue = this.userEnv(other.id).CLAUDE_CONFIG_DIR?.trim();
      if (explicit && otherValue && resolve(otherValue) === dir)
        throw this.collision("claude", "member");
      if (explicit && resolve(this.personalHome(other.id, "claude")) === dir)
        throw this.collision("claude", "member");
    }
    return {
      member: userId,
      provider,
      scope,
      key: `claude:${dir}`,
      dir,
      shared: false,
      env: {
        ...(this.envForUser(userId) ?? officeAgentHost().baseEnv()),
        CLAUDE_CONFIG_DIR: dir,
        // This card measures the member's connection, like its personal home:
        // their own cloud entry or none. Office cloud selection belongs to
        // the office card.
        ...claudeCloudSelectionEnv(this.cloudEntry({ userId })),
      },
      autoPersonal,
      externalCli: false,
      explicitDirectory: Boolean(explicit),
    };
  }

  async list(
    userId: string,
    refresh = false,
    selection?: ProviderAccountReadOptions,
  ): Promise<ProviderAccountWire[]> {
    const pairs = (
      [
        ["codex", "office"],
        ["codex", "personal"],
        ["claude", "office"],
        ["claude", "personal"],
      ] as const
    ).filter(
      ([provider, scope]) =>
        !selection ||
        (provider === selection.provider && scope === selection.scope),
    );
    const seen: Array<{ key: string; revision: number } | undefined> = [];
    let wires = await this.withViewerFields(
      userId,
      await Promise.all(
        pairs.map(([provider, scope], index) =>
          this.wireFor(
            userId,
            provider,
            scope,
            refresh,
            selection?.signal,
            (key) => {
              seen[index] = { key, revision: this.loginRevision(key) };
            },
          ),
        ),
      ),
    );
    // A forced read takes seconds. A sign-in that started, finished or was
    // cancelled meanwhile has published its new state, which this read's
    // older wire must not follow: read those pairs once more.
    const moved = seen.map(
      (at) => at !== undefined && this.loginRevision(at.key) !== at.revision,
    );
    if (moved.some(Boolean))
      wires = await this.withViewerFields(
        userId,
        await Promise.all(
          pairs.map(([provider, scope], index) =>
            moved[index]
              ? this.wireFor(userId, provider, scope, false, selection?.signal)
              : Promise.resolve(wires[index]),
          ),
        ),
      );
    return wires;
  }

  private loginRevision(key: string): number {
    return this.loginRevisions.get(key) ?? 0;
  }

  // Every write of this.active or of an active wire goes through these two.
  private setActive(key: string, value: Active | null): void {
    if (value) this.active.set(key, value);
    else this.active.delete(key);
    this.touchLogin(key);
  }

  private touchLogin(key: string): void {
    this.loginRevisions.set(key, this.loginRevision(key) + 1);
  }

  // The viewer's own fields on each wire, read now: a cached or queued wire
  // may carry another read's or member's. Every wire that leaves the manager
  // goes through here.
  private async withViewerFields(
    userId: string,
    wires: ProviderAccountWire[],
  ): Promise<ProviderAccountWire[]> {
    return this.withCloud(
      userId,
      this.withSignInEnd(
        userId,
        this.withEffective(userId, await this.withApiKeySource(userId, wires)),
      ),
    );
  }

  // signInEnd on the Claude wires: may_end on a connected account; expired on
  // one that is not, with the last email as its label.
  private withSignInEnd(
    userId: string,
    wires: ProviderAccountWire[],
  ): ProviderAccountWire[] {
    return wires.map((wire) => {
      if (wire.provider !== "claude") return wire;
      let end: ClaudeSignInEnd | null;
      try {
        end = this.signInEnds.endOf(
          this.target(userId, "claude", wire.scope).dir,
        );
      } catch {
        return wire;
      }
      if (end?.state === "may_end" && wire.accountStatus === "connected")
        return { ...wire, signInEnd: end };
      if (end?.state === "expired" && wire.accountStatus === "not_connected")
        return {
          ...wire,
          signInEnd: { state: "expired" },
          ...(end.email !== null ? { accountLabel: end.email } : {}),
        };
      return wire;
    });
  }

  // The Claude wires' cloud and cloudVariable (task e1aabe70): the scope's
  // entry, or on the office wire the cloud the server's own env selects;
  // the switch the scope's own variables still turn on.
  private withCloud(
    userId: string,
    wires: ProviderAccountWire[],
  ): ProviderAccountWire[] {
    return wires.map((wire) => {
      if (wire.provider !== "claude") return wire;
      const next = { ...wire };
      delete next.cloud;
      delete next.cloudVariable;
      const cloud = this.cloudWire(userId, wire.scope);
      if (cloud) next.cloud = cloud;
      const variable = this.cloudVariable(userId, wire.scope);
      if (variable) next.cloudVariable = variable;
      return next;
    });
  }

  private cloudWire(
    userId: string,
    scope: ProviderAccountScope,
  ): ProviderCloudWire | null {
    const entry = this.cloudEntry(
      scope === "office" ? { office: true } : { userId },
    );
    if (entry)
      return entry.cloud === "bedrock"
        ? { name: "bedrock", region: entry.region, from: "entry" }
        : {
            name: "vertex",
            region: entry.region,
            projectId: entry.projectId,
            from: "entry",
          };
    if (scope !== "office") return null;
    const env = officeAgentHost().baseEnv();
    if (cloudFlag(env.CLAUDE_CODE_USE_BEDROCK))
      return {
        name: "bedrock",
        region: env.AWS_REGION || env.AWS_DEFAULT_REGION || "",
        from: "server",
      };
    if (cloudFlag(env.CLAUDE_CODE_USE_VERTEX))
      return {
        name: "vertex",
        region: env.CLOUD_ML_REGION || "",
        ...(env.ANTHROPIC_VERTEX_PROJECT_ID
          ? { projectId: env.ANTHROPIC_VERTEX_PROJECT_ID }
          : {}),
        from: "server",
      };
    return null;
  }

  // A route the member stored for the engine's personal scope: a key, or a
  // Claude cloud entry. It keeps the scope on (activation "api_key").
  private storedRoute(
    userId: string,
    provider: ProviderAccountProvider,
  ): boolean {
    return (
      readProviderApiKey(provider, { userId }) !== null ||
      (provider === "claude" && this.cloudEntry({ userId }) !== null)
    );
  }

  // `effective` on the one wire per provider that the viewer's agents use
  // now. A personal sign-in stays active after it expires, so a connected
  // wire alone does not say it. None when the directory maps to no scope.
  private withEffective(
    userId: string,
    wires: ProviderAccountWire[],
  ): ProviderAccountWire[] {
    const scopes = new Map<ProviderAccountProvider, ProviderAccountScope>();
    for (const provider of ["claude", "codex"] as const) {
      try {
        scopes.set(provider, this.effectiveTarget(userId, provider).scope);
      } catch {
        // A collision or an unmapped directory: no account is the one.
      }
    }
    return wires.map((wire) => {
      const next = { ...wire };
      delete next.effective;
      if (scopes.get(wire.provider) === wire.scope) next.effective = true;
      return next;
    });
  }

  // The viewer's model key source on the Claude wire, only when the key is
  // what the viewer's agents use: the key reaches the CLI (engine-env.ts:
  // behind a base URL). Codex signs in with no env key. The apiKey flag on
  // each wire: a key of the Model providers page is set for its scope.
  private async withApiKeySource(
    userId: string,
    wires: ProviderAccountWire[],
  ): Promise<ProviderAccountWire[]> {
    const keys: Partial<
      Record<
        ProviderAccountProvider,
        { source: EnvVariableSource; name: string }
      >
    > = {};
    try {
      // A provider key the engine signs in with is no variable key: the
      // wire says so with apiKey.
      const claudeEnv =
        this.claudeEnvForUser(userId) ?? officeAgentHost().baseEnv();
      if (!claudeProviderKeyApplied(claudeEnv) && this.claudeKeyWins(claudeEnv))
        for (const name of CLAUDE_MOVED_KEYS) {
          const source = this.apiKeySource(userId, name);
          if (source) {
            keys.claude = { source, name };
            break;
          }
        }
    } catch {
      // An env file waiting for import: the wires say so on their own.
    }
    return wires.map((wire) => {
      if (wire.provider !== "codex" && wire.provider !== "claude") return wire;
      const next = { ...wire };
      delete next.apiKeySource;
      delete next.apiKeyName;
      delete next.apiKey;
      if (
        readProviderApiKey(
          wire.provider,
          wire.scope === "office" ? { office: true } : { userId },
        ) !== null
      )
        next.apiKey = true;
      const key = keys[wire.provider];
      if (key) {
        next.apiKeySource = key.source;
        next.apiKeyName = key.name;
      }
      return next;
    });
  }

  // Assemble an existing full snapshot without starting unrelated providers.
  // If any scope is still unknown, leave the browser's current snapshot alone.
  async cachedList(
    userId: string,
    fresh: ProviderAccountWire[] = [],
  ): Promise<ProviderAccountWire[] | null> {
    const accounts: ProviderAccountWire[] = [];
    for (const provider of ["codex", "claude"] as const) {
      for (const scope of ["office", "personal"] as const) {
        let target: Target;
        try {
          target = this.target(userId, provider, scope);
        } catch {
          return null;
        }
        if (
          scope === "personal" &&
          target.autoPersonal &&
          !this.personalActive(userId, provider) &&
          !(provider === "claude" && isClaudeCloudSelected(target.env))
        ) {
          accounts.push(this.inactivePersonal(target));
          continue;
        }
        const running = this.active.get(target.key);
        const cached = this.statusCache.get(this.cacheKey(userId, target));
        const wire =
          running?.userId === userId
            ? this.activeWire(running)
            : running
              ? this.queuedWire(running)
              : cached && Date.now() - cached.checkedAt < ACCOUNT_STATUS_TTL_MS
                ? cached.wire
                : null;
        const refreshed = fresh.find(
          (value) => value.provider === provider && value.scope === scope,
        );
        if (!wire && !refreshed) return null;
        // The holder's running sign-in wins over a read that began before it.
        accounts.push(
          running?.userId === userId || !refreshed ? wire! : refreshed,
        );
      }
    }
    return this.withViewerFields(userId, accounts);
  }

  private inactivePersonal(target: Target): ProviderAccountWire {
    return {
      provider: target.provider,
      scope: target.scope,
      accountStatus: "not_connected",
      loginStatus: "idle",
      shared: false,
      canBrowserLogin: true,
      externalCli: target.externalCli,
      explicitDirectory: target.explicitDirectory,
    };
  }

  // The last status read of a directory, by any reader.
  private lastRead(
    target: Target,
  ): { checkedAt: number; wire: ProviderAccountWire } | undefined {
    const prefix = `${target.key}:${target.scope}:`;
    let last: { checkedAt: number; wire: ProviderAccountWire } | undefined;
    for (const [key, cached] of this.statusCache)
      if (
        key.startsWith(prefix) &&
        (!last || cached.checkedAt > last.checkedAt)
      )
        last = cached;
    return last;
  }

  // The account a starting Claude sign-in stands over, when the last read of
  // it is old or missing; null when that read will do, or this one gives no
  // answer. start() has asked the same already, so it answers at once: a
  // client that does not must not hold the sign-in up.
  private async accountBefore(
    target: Target,
    client: AccountClient,
  ): Promise<Active["before"] | null> {
    if (target.provider !== "claude") return null;
    const last = this.lastRead(target);
    if (last && Date.now() - last.checkedAt < ACCOUNT_STATUS_TTL_MS)
      return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const now = await Promise.race([
        client.read(),
        new Promise<null>((resolvePromise) => {
          timer = setTimeout(resolvePromise, ACCOUNT_BEFORE_TIMEOUT_MS, null);
        }),
      ]);
      return (
        now && {
          accountStatus: now.connected ? "connected" : "not_connected",
          accountLabel: now.label,
        }
      );
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  // The last status read, whatever its age.
  private lastStatus(target: Target): Active["before"] {
    const last = this.lastRead(target);
    return last?.wire.accountStatus === "connected"
      ? {
          accountStatus: "connected",
          accountLabel: last.wire.accountLabel,
        }
      : { accountStatus: "not_connected" };
  }

  // The holder's wire of a running sign-in, built from its phase.
  private activeWire(active: Active): ProviderAccountWire {
    const { target, state } = active;
    const wire: ProviderAccountWire = {
      provider: target.provider,
      scope: target.scope,
      ...active.before,
      loginStatus: "waiting_external",
      shared: target.shared,
      canBrowserLogin: true,
      externalCli: target.externalCli,
      explicitDirectory: target.explicitDirectory,
    };
    if (state.phase === "ended") return { ...wire, ...state.outcome };
    wire.login =
      state.phase === "waiting"
        ? {
            phase: "waiting",
            authUrl: state.authUrl,
            ...(state.userCode ? { userCode: state.userCode } : {}),
          }
        : { phase: state.phase };
    return wire;
  }

  // Another member's view of a running sign-in: the holder's wire without
  // its login, so the link and the code never leave the holder. The derived
  // loginStatus stays, so the viewer still sees it wait.
  private queuedWire(active: Active): ProviderAccountWire {
    const { login: _login, ...wire } = this.activeWire(active);
    return {
      ...wire,
      loginQueue: {
        holderName: active.holderName,
        startedAt: active.startedAt,
      },
    };
  }

  // Reuse personal resolution and its cache, but expose no account metadata.
  async memberStatuses(userId: string): Promise<MemberProviderStatus[]> {
    return Promise.all(
      (["claude", "codex"] as const).map(async (provider) => {
        // A rejected probe maps to unknown like an unavailable one: one
        // provider failing never drops the other provider or the names.
        let wire: ProviderAccountWire;
        try {
          wire = await this.wireFor(userId, provider, "personal", false);
        } catch {
          return { provider, status: "unknown" as const };
        }
        return {
          provider,
          status:
            wire.accountStatus === "unavailable"
              ? "unknown"
              : wire.accountStatus,
        };
      }),
    );
  }

  private async wireFor(
    userId: string,
    provider: ProviderAccountProvider,
    scope: ProviderAccountScope,
    refresh: boolean,
    signal?: AbortSignal,
    onTarget?: (key: string) => void,
  ): Promise<ProviderAccountWire> {
    let target: Target;
    try {
      target = this.target(userId, provider, scope);
    } catch (err) {
      return {
        provider,
        scope,
        accountStatus: "unavailable",
        loginStatus: "idle",
        shared: false,
        canBrowserLogin: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
    onTarget?.(target.key);
    if (
      scope === "personal" &&
      target.autoPersonal &&
      !this.personalActive(userId, provider) &&
      !(provider === "claude" && isClaudeCloudSelected(target.env))
    ) {
      return this.inactivePersonal(target);
    }
    const running = this.active.get(target.key);
    if (running && running.userId !== userId) return this.queuedWire(running);
    // No read starts a second Claude or Codex process on a directory whose
    // login is running.
    if (running) return this.activeWire(running);
    const cacheKey = this.cacheKey(userId, target);
    const cacheGeneration = refresh
      ? (this.cacheGenerations.get(cacheKey) ?? 0) + 1
      : (this.cacheGenerations.get(cacheKey) ?? 0);
    if (refresh) this.cacheGenerations.set(cacheKey, cacheGeneration);
    const cached = this.statusCache.get(cacheKey);
    if (
      !refresh &&
      cached &&
      Date.now() - cached.checkedAt < ACCOUNT_STATUS_TTL_MS
    )
      return cached.wire;
    let probe = refresh ? undefined : this.probes.get(cacheKey);
    if (!probe && !refresh) {
      probe = this.probe(target).finally(() => this.probes.delete(cacheKey));
      this.probes.set(cacheKey, probe);
    }
    probe ??= this.probe(target, signal);
    const wire = (await probe) as ProbedAccountWire;
    if (signal?.aborted) return wire;
    if (wire[PROBE_TIMED_OUT]) return wire;
    if ((this.cacheGenerations.get(cacheKey) ?? 0) === cacheGeneration) {
      this.statusCache.set(cacheKey, { checkedAt: Date.now(), wire });
      return wire;
    }
    // A full-list read started before this scope's forced refresh must not
    // publish its older result after the refreshed snapshot.
    return this.statusCache.get(cacheKey)?.wire ?? wire;
  }

  private cacheKey(userId: string, target: Target): string {
    return `${target.key}:${target.scope}:${this.environmentKeyForUser(userId)}`;
  }

  private probe(
    target: Target,
    signal?: AbortSignal,
  ): Promise<ProviderAccountWire> {
    const running = this.probeOnce(target, signal);
    let onDirectory = this.inflight.get(target.key);
    if (!onDirectory) {
      onDirectory = new Set();
      this.inflight.set(target.key, onDirectory);
    }
    const tracked = onDirectory;
    tracked.add(running);
    const done = () => {
      tracked.delete(running);
      if (tracked.size === 0 && this.inflight.get(target.key) === tracked)
        this.inflight.delete(target.key);
    };
    running.then(done, done);
    return running;
  }

  private async probeOnce(
    target: Target,
    signal?: AbortSignal,
  ): Promise<ProviderAccountWire> {
    let client: AccountClient | null = null;
    let closed: Promise<void> | undefined;
    const close = (): Promise<void> => {
      if (!client) return Promise.resolve();
      return (closed ??= client.close());
    };
    let onAbort: (() => void) | undefined;
    let cancelTimeout = () => {};
    try {
      signal?.throwIfAborted();
      client = this.openClient(target);
      // A factory can abort synchronously; close the returned client too.
      signal?.throwIfAborted();
      const cancelled = new Promise<never>((_resolve, reject) => {
        if (!signal) return;
        onAbort = () => {
          void close().catch(() => {});
          reject(new Error("Account check cancelled"));
        };
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
      });
      const read = async () => {
        await client!.start();
        signal?.throwIfAborted();
        return client!.read();
      };
      const timedOut = new Promise<never>((_resolve, reject) => {
        cancelTimeout = this.scheduleAccountStatusTimeout(() => {
          void close().catch(() => {});
          reject(new AccountStatusTimeout());
        });
      });
      const status = await Promise.race([read(), cancelled, timedOut]);
      signal?.throwIfAborted();
      const wire: ProbedAccountWire = {
        provider: target.provider,
        scope: target.scope,
        accountStatus: status.connected ? "connected" : "not_connected",
        loginStatus: "idle",
        accountLabel: status.label,
        shared: target.shared,
        canBrowserLogin: true,
        externalCli: target.externalCli,
        explicitDirectory: target.explicitDirectory,
      };
      return wire;
    } catch (err) {
      const timedOut = err instanceof AccountStatusTimeout;
      const wire: ProbedAccountWire = {
        provider: target.provider,
        scope: target.scope,
        accountStatus: "unavailable",
        loginStatus: "idle",
        shared: target.shared,
        canBrowserLogin: timedOut,
        externalCli: target.externalCli,
        explicitDirectory: target.explicitDirectory,
        error: err instanceof Error ? err.message : String(err),
      };
      // A read that a switch of the member's host refused or cut says
      // nothing about the account either.
      if (timedOut || memberSwitchRunning(target.member))
        wire[PROBE_TIMED_OUT] = true;
      return wire;
    } finally {
      cancelTimeout();
      if (signal && onAbort) signal.removeEventListener("abort", onAbort);
      await close();
    }
  }

  async startLogin(
    userId: string,
    provider: ProviderAccountProvider,
    scope: ProviderAccountScope,
    method: "browser" | "device",
  ): Promise<LoginStartOutcome> {
    const switching = this.hostSwitching(userId, scope);
    if (switching) return switching;
    let target: Target;
    try {
      target = this.target(userId, provider, scope);
    } catch (err) {
      return this.failure(422, "browser_login_unavailable", err);
    }
    if (target.autoPersonal) await this.ensurePersonalHome(userId, provider);
    assertMemberOpen(userId);
    const existing = this.active.get(target.key);
    if (existing && existing.userId !== userId)
      return {
        ok: false,
        status: 409,
        code: "shared_login_in_progress",
        detail: {
          holderName: existing.holderName,
          startedAt: existing.startedAt,
        },
      };
    // A second start by the same member shares the first one's outcome.
    if (existing?.state.phase === "starting") return existing.state.started;
    if (existing)
      return {
        ok: true,
        value: {
          account: (
            await this.withViewerFields(userId, [this.activeWire(existing)])
          )[0],
          ...(existing.state.phase === "ended"
            ? {}
            : {
                authUrl: existing.state.authUrl,
                userCode: existing.state.userCode,
              }),
        },
      };
    // Hold the directory before any await, so no probe and no second login
    // starts on it while this one gets going.
    let settle!: (outcome: LoginStartOutcome) => void;
    const reservation: Active = {
      userId,
      holderName:
        this.users().find((user) => user.id === userId)?.name ?? userId,
      startedAt: Date.now(),
      // Codex replaces its sign-in: no old one stands behind a new one.
      before:
        provider === "claude"
          ? this.lastStatus(target)
          : { accountStatus: "not_connected" },
      target,
      cacheKey: this.cacheKey(userId, target),
      state: {
        phase: "starting",
        started: new Promise((resolvePromise) => {
          settle = resolvePromise;
        }),
      },
    };
    this.setActive(target.key, reservation);
    const outcome = await this.runLogin(reservation, method);
    settle(outcome);
    return outcome;
  }

  private async runLogin(
    reservation: Active,
    method: "browser" | "device",
  ): Promise<LoginStartOutcome> {
    const { target } = reservation;
    const key = target.key;
    const cancelled = () =>
      this.failure(409, "login_cancelled", "Sign-in was cancelled.");
    // A probe always settles: ACCOUNT_STATUS_TIMEOUT_MS ends its read and it
    // then closes its client. So this wait has an end.
    await Promise.allSettled([...(this.inflight.get(key) ?? [])]);
    if (this.active.get(key) !== reservation) return cancelled();
    let client: AccountClient | undefined;
    try {
      client = this.openClient(target);
      await client.start();
      if (this.active.get(key) !== reservation) {
        await client.close();
        return cancelled();
      }
      const accountNow = this.accountBefore(target, client);
      // Widened annotation: TS narrows `"loginId" in start` on the raw union
      // to `unknown` for the member that lacks the field; both starts are
      // assignable to this shape, so the reads below stay string | undefined.
      const start: { authUrl: string; loginId?: string; userCode?: string } =
        target.provider === "codex"
          ? await (client as CodexAccountClient).login(method)
          : await (client as ClaudeAccountClient).login();
      reservation.before = (await accountNow) ?? reservation.before;
      if (this.active.get(key) !== reservation) {
        await client.close();
        return cancelled();
      }
      const userCode = "userCode" in start ? start.userCode : undefined;
      const active: Active = {
        userId: reservation.userId,
        holderName: reservation.holderName,
        startedAt: reservation.startedAt,
        before: reservation.before,
        target,
        cacheKey: reservation.cacheKey,
        state: {
          phase: "waiting",
          client,
          loginId: "loginId" in start ? start.loginId : undefined,
          authUrl: start.authUrl,
          userCode,
        },
      };
      this.setActive(key, active);
      this.emit(active.userId, await this.list(active.userId));
      void this.finish(key);
      return {
        ok: true,
        value: {
          account: (
            await this.withViewerFields(active.userId, [
              this.activeWire(active),
            ])
          )[0],
          authUrl: start.authUrl,
          userCode,
        },
      };
    } catch (err) {
      if (this.active.get(key) === reservation) this.setActive(key, null);
      await client?.close();
      return err instanceof AgentMovingError
        ? this.failure(409, "move_in_progress", err)
        : this.failure(502, "provider_error", err);
    }
  }

  async submitCode(
    userId: string,
    provider: ProviderAccountProvider,
    scope: ProviderAccountScope,
    code: string,
  ): Promise<
    | { ok: true; value: { submitted: true } }
    | { ok: false; status: HandlerErrorStatus; code: string; message: string }
  > {
    let target: Target;
    try {
      target = this.target(userId, provider, scope);
    } catch (err) {
      return this.failure(422, "browser_login_unavailable", err);
    }
    const active = this.active.get(target.key);
    if (provider !== "claude" || !active || active.userId !== userId)
      return this.failure(
        409,
        "no_login_in_progress",
        "No sign-in is in progress.",
      );
    const { state } = active;
    if (state.phase === "starting")
      return this.failure(
        409,
        "no_login_in_progress",
        "No sign-in is in progress.",
      );
    try {
      await (state.client as ClaudeAccountClient).submitCode(code);
    } catch (err) {
      return this.failure(502, "provider_error", err);
    }
    // Claude has the code. The sign-in may have ended meanwhile: only the
    // same one, still waiting, moves on.
    if (
      this.active.get(target.key) === active &&
      active.state.phase === "waiting"
    ) {
      active.state = { ...active.state, phase: "verifying" };
      this.touchLogin(target.key);
      this.emit(userId, await this.list(userId));
    }
    return { ok: true, value: { submitted: true } };
  }

  private async finish(key: string): Promise<void> {
    const active = this.active.get(key);
    if (active?.state.phase !== "waiting") return;
    const { client } = active.state;
    try {
      const done = await this.withLoginDeadline(client.waitForCompletion());
      if (this.active.get(key) !== active) return;
      if (active.state.phase === "waiting") {
        active.state = { ...active.state, phase: "verifying" };
        this.touchLogin(key);
        this.emit(active.userId, await this.list(active.userId));
        if (this.active.get(key) !== active) return;
      }
      let account;
      if (active.target.provider === "claude") {
        // accountInfo() belongs to the query initialization snapshot. Verify
        // the provider-owned credential by opening a fresh query after OAuth.
        await client.close();
        const verifier = this.openClient(active.target);
        try {
          await verifier.start();
          account = await verifier.read();
        } finally {
          await verifier.close();
        }
      } else {
        await client.close();
        const verifier = this.openClient(active.target);
        try {
          await verifier.start();
          account = await verifier.read();
        } finally {
          await verifier.close();
        }
      }
      const providerSucceeded =
        active.target.provider === "claude" ||
        Boolean((done as { success?: boolean }).success);
      if (active.target.provider === "claude" && account.connected)
        await this.signInEnds.changed(active.target.dir, {
          email: account.label ?? null,
        });
      // A cancel or a removed member's sign-out during the verify.
      if (this.active.get(key) !== active) return;
      active.state = {
        client,
        phase: "ended",
        outcome: {
          accountStatus: account.connected ? "connected" : "not_connected",
          accountLabel: account.label,
          loginStatus:
            providerSucceeded && account.connected ? "succeeded" : "failed",
          error:
            providerSucceeded && account.connected
              ? undefined
              : ((done as { error?: string | null }).error ??
                `${active.target.provider === "codex" ? "Codex" : "Claude"} did not report a connected account.`),
        },
      };
      this.touchLogin(key);
      if (
        active.target.scope === "personal" &&
        active.target.autoPersonal &&
        providerSucceeded &&
        account.connected
      ) {
        this.activatePersonal(active.userId, active.target.provider);
      }
      this.statusCache.set(active.cacheKey, {
        checkedAt: Date.now(),
        wire: this.activeWire(active),
      });
      // The office may now be a different account: drop the cap's reading.
      if (active.target.scope === "office")
        memberUsageCap().invalidate(active.target.provider);
      // A member's own account may be another one now: a fallback for the
      // old one's limit no longer applies.
      else
        providerFallback().accountChanged(
          active.userId,
          active.target.provider,
        );
      if (active.target.provider === "claude")
        clearClaudeConnectors(active.target.dir);
      this.onAccountChanged(
        active.target.provider,
        active.target.dir,
        account.connected,
      );
      this.emit(active.userId, await this.list(active.userId));
    } catch (err) {
      if (this.active.get(key) === active) {
        const { accountStatus, accountLabel } = this.activeWire(active);
        active.state = {
          client,
          phase: "ended",
          outcome: {
            accountStatus,
            accountLabel,
            loginStatus: "interrupted",
            error:
              err instanceof Error
                ? err.message
                : "Sign-in was interrupted. Start again.",
          },
        };
        this.touchLogin(key);
        this.emit(active.userId, await this.list(active.userId));
      }
    } finally {
      if (this.active.get(key) === active) this.setActive(key, null);
      await client.close();
    }
  }

  private withLoginDeadline<T>(promise: Promise<T>): Promise<T> {
    return new Promise<T>((resolvePromise, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Sign-in timed out. Start again.")),
        this.loginTimeoutMs,
      );
      timer.unref?.();
      promise.then(resolvePromise, reject).finally(() => clearTimeout(timer));
    });
  }

  async cancel(
    userId: string,
    provider: ProviderAccountProvider,
    scope: ProviderAccountScope,
    allowForeign = false,
  ): Promise<boolean> {
    const target = this.target(userId, provider, scope);
    const active = this.active.get(target.key);
    if (
      !active ||
      (active.userId !== userId &&
        !(allowForeign && active.target.scope === "office"))
    )
      return false;
    this.setActive(target.key, null);
    const publish = async () => {
      this.emit(userId, await this.list(userId));
      if (active.userId !== userId)
        this.emit(active.userId, await this.list(active.userId));
    };
    const { state } = active;
    if (state.phase === "starting") {
      // The start sees its reservation gone and closes its own client. The
      // list may probe the directory, so it waits until that client is closed.
      void state.started.then(publish).catch(() => {});
      return true;
    }
    if (provider === "codex" && state.loginId)
      await (state.client as CodexAccountClient)
        .cancel(state.loginId)
        .catch(() => {});
    await state.client.close();
    await publish();
    return true;
  }

  // The Claude or Codex API key of a scope (tasks 2abdc171, b34bf45c,
  // provider-api-keys.ts). A personal save activates the member's personal
  // scope of that engine when it is not active (activation value
  // "api_key"); the office scope needs the office rule the route checks.
  // Both release the agents through onApiKeyChanged.
  async setApiKey(
    userId: string,
    provider: ProviderApiKeyProvider,
    scope: ProviderAccountScope,
    key: string,
  ): Promise<
    | { ok: true; value: { accounts: ProviderAccountWire[] } }
    | { ok: false; status: HandlerErrorStatus; code: string; message: string }
  > {
    if (providerApiKeyProblem(key) !== null)
      return this.failure(
        422,
        "invalid_api_key",
        "An API key is 1 to 512 characters, with no spaces or control characters.",
      );
    let target: Target;
    try {
      target = this.target(userId, provider, scope);
      if (scope === "personal" && target.autoPersonal)
        await this.ensurePersonalHome(userId, provider);
      assertMemberOpen(userId);
      saveProviderApiKey(
        provider,
        scope === "office" ? { office: true } : { userId },
        key,
      );
    } catch (err) {
      if (err instanceof MemberClosedError) throw err;
      return this.failure(422, "api_key_unavailable", err);
    }
    if (scope === "personal" && target.autoPersonal)
      this.activatePersonal(userId, provider, "api_key");
    return this.apiKeyChanged(userId, provider, scope);
  }

  // The Claude cloud route of a scope (task e1aabe70,
  // claude-cloud-entries.ts). A personal save activates the member's
  // personal Claude scope as a key save does; the office scope needs the
  // office rule the route checks. Both release the agents.
  async setCloud(
    userId: string,
    scope: ProviderAccountScope,
    entry: ClaudeCloudEntry,
  ): Promise<
    | { ok: true; value: { accounts: ProviderAccountWire[] } }
    | { ok: false; status: HandlerErrorStatus; code: string; message: string }
  > {
    if (claudeCloudEntryProblem(entry) !== null)
      return this.failure(422, "invalid_cloud_entry", INVALID_CLOUD_ENTRY);
    let target: Target;
    try {
      target = this.target(userId, "claude", scope);
      if (scope === "personal" && target.autoPersonal)
        await this.ensurePersonalHome(userId, "claude");
      assertMemberOpen(userId);
      saveClaudeCloudEntry(
        scope === "office" ? { office: true } : { userId },
        entry,
      );
    } catch (err) {
      if (err instanceof MemberClosedError) throw err;
      // The store's message never holds a credential; a fixed one is
      // still safer.
      return this.failure(422, "cloud_entry_unavailable", CLOUD_UNAVAILABLE);
    }
    if (scope === "personal" && target.autoPersonal)
      this.activatePersonal(userId, "claude", "api_key");
    return this.apiKeyChanged(userId, "claude", scope);
  }

  // Removes the scope's cloud route. A personal remove deactivates as a key
  // remove does (provider-homes.ts).
  async removeCloud(
    userId: string,
    scope: ProviderAccountScope,
  ): Promise<
    | { ok: true; value: { accounts: ProviderAccountWire[] } }
    | { ok: false; status: HandlerErrorStatus; code: string; message: string }
  > {
    try {
      removeClaudeCloudEntry(
        scope === "office" ? { office: true } : { userId },
      );
    } catch {
      return this.failure(422, "cloud_entry_unavailable", CLOUD_UNAVAILABLE);
    }
    if (
      scope === "personal" &&
      personalProviderActivation(userId, "claude") === "api_key" &&
      !this.storedRoute(userId, "claude")
    )
      this.deactivatePersonal(userId, "claude");
    return this.apiKeyChanged(userId, "claude", scope);
  }

  // Removes the scope's key. A personal remove deactivates the personal
  // scope of the engine only when its activation value is "api_key".
  async removeApiKey(
    userId: string,
    provider: ProviderApiKeyProvider,
    scope: ProviderAccountScope,
  ): Promise<
    | { ok: true; value: { accounts: ProviderAccountWire[] } }
    | { ok: false; status: HandlerErrorStatus; code: string; message: string }
  > {
    try {
      removeProviderApiKey(
        provider,
        scope === "office" ? { office: true } : { userId },
      );
    } catch (err) {
      return this.failure(422, "api_key_unavailable", err);
    }
    if (
      scope === "personal" &&
      personalProviderActivation(userId, provider) === "api_key" &&
      !this.storedRoute(userId, provider)
    )
      this.deactivatePersonal(userId, provider);
    return this.apiKeyChanged(userId, provider, scope);
  }

  // After a key save or remove: the agents it reaches are released, the
  // readings of the scope are dropped, and the affected members get their
  // wires.
  private async apiKeyChanged(
    userId: string,
    provider: ProviderApiKeyProvider,
    scope: ProviderAccountScope,
  ): Promise<{ ok: true; value: { accounts: ProviderAccountWire[] } }> {
    if (scope === "office") memberUsageCap().invalidate(provider);
    else providerFallback().accountChanged(userId, provider);
    this.onApiKeyChanged(
      scope === "office" ? [{ kind: "office" }] : [{ kind: "user", userId }],
    );
    const affectedUsers = scope === "office" ? this.users() : [{ id: userId }];
    let actorAccounts: ProviderAccountWire[] = [];
    for (const affected of affectedUsers) {
      const accounts = await this.list(affected.id);
      this.emit(affected.id, accounts);
      if (affected.id === userId) actorAccounts = accounts;
    }
    return { ok: true, value: { accounts: actorAccounts } };
  }

  // A personal Claude sign-out leaves the personal scope active while a
  // personal API key exists, and writes the activation value back to
  // "api_key" (task 2abdc171).
  async disconnect(
    userId: string,
    provider: ProviderAccountProvider,
    scope: ProviderAccountScope,
  ): Promise<
    | { ok: true; value: { accounts: ProviderAccountWire[] } }
    | { ok: false; status: HandlerErrorStatus; code: string; message: string }
  > {
    const switching = this.hostSwitching(userId, scope);
    if (switching) return switching;
    let target: Target;
    try {
      target = this.target(userId, provider, scope);
    } catch (err) {
      return this.failure(422, "disconnect_unavailable", err);
    }
    if (this.active.has(target.key))
      return this.failure(
        409,
        "login_in_progress",
        "A sign-in is already in progress. Cancel it before signing out.",
      );

    let client: AccountClient | null = null;
    try {
      if (provider === "codex") {
        const codex = this.openClient(target) as CodexAccountClient;
        client = codex;
        await codex.start();
        await codex.logout();
        const account = await client.read();
        if (account.connected)
          throw new Error("Codex still reports a connected account.");
      } else {
        try {
          unlinkSync(resolve(target.dir, ".credentials.json"));
        } catch (err) {
          if (
            !err ||
            typeof err !== "object" ||
            !("code" in err) ||
            err.code !== "ENOENT"
          )
            throw err;
        }
        client = this.openClient(target);
        await client.start();
        const account = await client.read();
        if (account.connected)
          throw new Error("Claude still reports a connected account.");
      }
    } catch (err) {
      return this.failure(502, "provider_error", err);
    } finally {
      await client?.close();
    }

    // Before the scope goes off: the monitor reads only one that is on.
    if (provider === "claude") await this.signInEnds.changed(target.dir);

    // A personal API key or cloud entry keeps the scope on (tasks
    // 2abdc171, b34bf45c, e1aabe70): the activation goes back to theirs.
    if (scope === "personal" && target.autoPersonal) {
      this.deactivatePersonal(userId, provider);
      if (this.storedRoute(userId, provider))
        this.activatePersonal(userId, provider, "api_key");
    }
    if (scope === "office") memberUsageCap().invalidate(provider);
    else providerFallback().accountChanged(userId, provider);
    if (provider === "claude") clearClaudeConnectors(target.dir);
    this.onAccountChanged(provider, target.dir, false);

    const affectedUsers = scope === "office" ? this.users() : [{ id: userId }];
    this.dropCachedStatus(target.key, scope);

    let actorAccounts: ProviderAccountWire[] = [];
    for (const affected of affectedUsers) {
      const accounts = await this.list(affected.id, true);
      this.emit(affected.id, accounts);
      if (affected.id === userId) actorAccounts = accounts;
    }
    return { ok: true, value: { accounts: actorAccounts } };
  }

  // A removed member's own Claude and Codex sign-ins (task 548d607b): their
  // sign-ins in progress are cancelled, and their API keys, their cloud entry
  // and the credential files in their provider homes are deleted. No provider
  // process runs.
  async signOutRemovedMember(userId: string): Promise<void> {
    const providers = ["claude", "codex"] as const;
    const homes = providers.map((provider) =>
      resolve(this.personalHome(userId, provider)),
    );
    // First the sign-ins in progress: none may finish after the delete. A
    // client that hangs is left after the bound; its close still runs.
    const closing: Promise<void>[] = [];
    for (const [key, active] of [...this.active])
      if (active.userId === userId && active.target.scope === "personal") {
        this.setActive(key, null);
        const { state } = active;
        if (state.phase === "starting") continue;
        if (active.target.provider === "codex" && state.loginId)
          closing.push(
            this.bounded(
              (state.client as CodexAccountClient).cancel(state.loginId),
            ),
          );
        closing.push(this.bounded(state.client.close()));
      }
    await Promise.all(closing);
    for (const provider of PROVIDER_API_KEY_PROVIDERS)
      removeProviderApiKey(provider, { userId });
    removeClaudeCloudEntry({ userId });
    providers.forEach((provider, i) => {
      const home = homes[i];
      try {
        unlinkSync(
          resolve(
            home,
            provider === "claude" ? ".credentials.json" : "auth.json",
          ),
        );
      } catch (err) {
        if ((err as NodeJS.ErrnoException | null)?.code !== "ENOENT") throw err;
      }
      this.deactivatePersonal(userId, provider);
      providerFallback().accountChanged(userId, provider);
      if (provider === "claude") clearClaudeConnectors(home);
      this.onAccountChanged(provider, home, false);
      this.dropCachedStatus(`${provider}:${home}`, "personal");
    });
  }

  // Waits for `promise` up to the account status timeout, and never fails.
  private bounded(promise: Promise<unknown>): Promise<void> {
    let cancelTimeout = () => {};
    const timedOut = new Promise<void>((resolveTimeout) => {
      cancelTimeout = this.scheduleAccountStatusTimeout(resolveTimeout);
    });
    return Promise.race([
      promise.then(
        () => {},
        () => {},
      ),
      timedOut,
    ]).finally(() => cancelTimeout());
  }

  private dropCachedStatus(key: string, scope: ProviderAccountScope): void {
    const prefix = `${key}:${scope}:`;
    for (const cached of this.statusCache.keys())
      if (cached.startsWith(prefix)) this.statusCache.delete(cached);
  }

  // The one place that makes a client, which starts an engine process. A
  // personal scope's process runs on its member's host: none starts while
  // that host is switched, or with an env built for the one before, and the
  // switch ends a running one (agent-host-work.ts).
  private openClient(target: Target): AccountClient {
    const { member, env } = target;
    if (member !== undefined) {
      memberHostWork.assertMayStart(member);
      if (memberEnvOwner(env) !== hostFor(member).member)
        throw new AgentMovingError();
    }
    const client =
      target.provider === "codex"
        ? this.createCodex(env)
        : this.createClaude(env);
    // Absent on the clients of most tests, which start no process.
    const { processEnded }: { processEnded?: () => Promise<void> } = client;
    if (member !== undefined && processEnded)
      memberHostWork.track(member, {
        what: "a sign-in",
        done: processEnded.call(client),
        end: () => void client.close().catch(() => {}),
      });
    return client;
  }

  // The refusal of a personal sign-in or sign-out while the member's host is
  // switched, else null.
  private hostSwitching(userId: string, scope: ProviderAccountScope) {
    return scope === "personal" && memberSwitchRunning(userId)
      ? this.failure(409, "move_in_progress", new AgentMovingError())
      : null;
  }

  private failure(
    status: HandlerErrorStatus,
    code: string,
    value: unknown,
  ): { ok: false; status: HandlerErrorStatus; code: string; message: string } {
    return {
      ok: false,
      status,
      code,
      message: value instanceof Error ? value.message : String(value),
    };
  }
}
