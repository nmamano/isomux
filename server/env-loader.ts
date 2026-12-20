// Shared env file resolver. Used by agent spawn/resume AND cronjob fire/
// resume to merge process.env with office and managed personal variables, so the same
// env reaches the model picker (`backends.listModels`), the actual session
// (`createSession`), and any session-file prechecks (Codex `CODEX_HOME`).
//
// Lives in its own module to avoid a `cronjob-manager → agent-manager →
// command-handlers → cronjob-manager` import cycle. agent-manager owns the
// in-memory `officeState` and registers an env-file provider at boot via
// setOfficeEnvFileProvider; callers (agent-manager,
// cronjob-manager, server/index) all import `buildEnvFor` from here.
//
// User overrides office; office overrides process.env. Spawn-time failure
// mode: if a configured env file is missing or fails to parse, throw - the
// caller is responsible for surfacing the error to the agent/run log.

import { officeAgentHost, tagMemberEnv } from "./agent-host.ts";
import { hostFor, memberShareOf } from "./member-hosts.ts";
import { memberCaBundlePath } from "./member-runtime.ts";
import { CA_BUNDLE_VARIABLES } from "./secret-proxy/material.ts";
import {
  claudeFamilyModels,
  cloudFlag,
  limitedClaudeFamilies,
} from "./backends/claude-install-check.ts";
import type {
  ClaudeCloudEntry,
  ClaudeEnvSource,
  ClaudeFamilyModels,
  EnvVariableSource,
  ProviderAccountScope,
} from "../shared/types.ts";
import { readEnvFile } from "./persistence.ts";
import { logicalAgentPath } from "./split/roots.ts";
import {
  CLAUDE_CLOUD_CREDENTIAL_NAMES,
  CLAUDE_CLOUD_CREDENTIALS_ENV,
  CLAUDE_PROVIDER_KEY_ENV,
  type ClaudeCloudCredentials,
} from "./backends/claude/engine-env.ts";
import { readClaudeCloudEntry } from "./claude-cloud-entries.ts";
import { CODEX_PROVIDER_KEY_ENV } from "./backends/codex/engine-env.ts";
import {
  readProviderApiKey,
  type ProviderApiKeyProvider,
} from "./provider-api-keys.ts";
import { getUserById, getUserByName, listUsers } from "./users.ts";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { STATE_ROOT } from "./config.ts";
import { MCP_SERVERS_DIR } from "./mcp-server-store.ts";
import { profileKeyForOwner } from "./opencode-profile-keys.ts";
import type { SecretEnvironment } from "./secret-proxy/runtime.ts";
import {
  isPersonalProviderActive,
  personalProviderHome,
} from "./provider-homes.ts";
import {
  managedOfficeEnvExists,
  managedOfficeEnvPath,
  managedUserEnvExists,
  managedUserEnvPath,
} from "./user-env.ts";

// Provider lookup for the current office env file path.
// createProductionAgentManager sets it at boot from its
// `officeState.office.envFile` so we can resolve env without coupling this
// module to OfficeState directly, and stopServer clears it. While no provider
// is registered, `buildEnvFor` behaves as if no office env file is
// configured.
let getOfficeEnvFile: () => string | null = () => null;
let getPersonalProviderActive: typeof isPersonalProviderActive =
  isPersonalProviderActive;

export function setOfficeEnvFileProvider(fn: () => string | null): void {
  getOfficeEnvFile = fn;
}

// The secrets runtime (server/secret-proxy/runtime.ts) registers this at
// boot. Until then, and in an office without a secret in scope, it answers
// null and nothing below changes (ruling 8). Returns the provider it
// replaced, so a test can put it back.
let getSecretEnvironment: (
  userId: string | null | undefined,
) => SecretEnvironment | null = () => null;

export function setSecretEnvironmentProvider(
  fn: typeof getSecretEnvironment,
): typeof getSecretEnvironment {
  const previous = getSecretEnvironment;
  getSecretEnvironment = fn;
  return previous;
}

// Returns the provider it replaced so a test can put back exactly what it
// found. Two suites once installed `() => false` here and never restored it,
// which disabled personal-provider resolution for every later file in the
// same process (53f6a397).
export function setPersonalProviderActiveProvider(
  fn: typeof isPersonalProviderActive,
): typeof isPersonalProviderActive {
  const previous = getPersonalProviderActive;
  getPersonalProviderActive = fn;
  return previous;
}

function resolveUserEnvSource(
  userId: string | null | undefined,
): string | null {
  if (!userId) return null;
  return managedUserEnvExists(userId) ? managedUserEnvPath(userId) : null;
}

const SAFE_USER_ID = /^[A-Za-z0-9_-]+$/;

// The member's secrets and MCP servers files that exist, for the legacy
// profile key.
function memberStoreFiles(userId: string | null | undefined): string[] {
  if (!userId || !SAFE_USER_ID.test(userId)) return [];
  return [
    join(STATE_ROOT, "secrets", "users", `${userId}.json`),
    join(STATE_ROOT, MCP_SERVERS_DIR, "users", `${userId}.json`),
  ].filter((path) => existsSync(path));
}

function resolveOfficeEnvSource(): string | null {
  const pendingImport = getOfficeEnvFile();
  if (pendingImport) throw pendingImportError(pendingImport);
  return managedOfficeEnvExists() ? managedOfficeEnvPath() : null;
}

function pendingImportError(path: string): Error {
  return new Error(
    `The env file ${path} could not be imported into managed variables: fix it so it parses (one NAME=value per line) or delete it, then restart Isomux.`,
  );
}

// Build the spawn-time env merge for a given user identity. `userId` is
// the stable user record id; pass null for an unowned context (agents
// with no spawning user, cronjobs not bound to a user). Returns
// `undefined` when no managed variables or personal provider are active - the
// SDK then inherits process.env as-is. `base` is the environment the merge
// starts from: the agent host's own (server/agent-host.ts). In split mode the
// result is never undefined, so no agent process inherits the server's
// process.env.
//
// An isolated member (own OS user, server/member-hosts.ts): the base is their
// runner's env, and the result is tagged with the member (tagMemberEnv), so
// only their host starts a process with it.
//
// opts.provider (tasks 2abdc171 and b34bf45c): the env starts a Claude or
// Codex engine (a launch, a one-shot, a cronjob run, a model list) or
// answers for one (the readers). Only then does the merge add that engine's
// API key of the Model providers page, under its private name
// (CLAUDE_PROVIDER_KEY_ENV, CODEX_PROVIDER_KEY_ENV). Without it, no consumer
// gets either name, whatever layer holds it.
export function buildEnvForUserId(
  userId: string | null | undefined,
  base?: { [key: string]: string | undefined },
  opts: EnvBuildOptions = {},
): { [key: string]: string | undefined } | undefined {
  const host = hostFor(userId);
  // A caller's base would be tagged as the member's env and accepted by
  // their host: an isolated member's env starts only from their runner's.
  if (host.member !== undefined && base !== undefined)
    throw new Error(
      "an isolated member's environment starts from their own host; no base can be given",
    );
  const from = base ?? host.baseEnv();
  const merge = mergeEnvForUserId(userId, from, opts);
  if (host.member !== undefined) {
    const env = merge ? merge.env : { ...from };
    // Their Codex home is in their agent space, never the office's
    // ISOMUX_CODEX_HOME: only a personal sign-in or their own variable
    // names another.
    const source = merge?.sources.get("CODEX_HOME");
    if (
      source !== "member_variable" &&
      source !== "member_secret" &&
      source !== "server"
    )
      env.CODEX_HOME = join(host.agentRoot(), "codex-home");
    // The office's bundle is not readable by the member: their share holds
    // a copy (member-hosts.ts, writeCaBundleTo).
    const share = memberShareOf(userId!);
    if (share)
      for (const name of CA_BUNDLE_VARIABLES)
        if (merge?.sources.get(name) === "server")
          env[name] = memberCaBundlePath(share);
    return tagMemberEnv(env, host.member);
  }
  if (merge) return merge.env;
  return host.kind === "runner" ? { ...from } : undefined;
}

// Where the env of `userId`'s agents gets `name` from, by the merge order of
// buildEnvForUserId. Null when the merged value is unset or empty. A cloud
// entry's selection names can come from the entry (task e1aabe70) in every
// env.
export function envSourceForUserId(
  userId: string | null | undefined,
  name: ClaudeCloudSelectionName,
): ClaudeEnvSource | null;
export function envSourceForUserId(
  userId: string | null | undefined,
  name: string,
): EnvVariableSource | null;
export function envSourceForUserId(
  userId: string | null | undefined,
  name: string,
  opts: EnvBuildOptions,
): ClaudeEnvSource | null;
export function envSourceForUserId(
  userId: string | null | undefined,
  name: string,
  opts: EnvBuildOptions = {},
): ClaudeEnvSource | null {
  const base = hostFor(userId).baseEnv();
  const merge = mergeEnvForUserId(userId, base, opts);
  const value = merge ? merge.env[name] : base[name];
  if (!value) return null;
  return merge?.sources.get(name) ?? "server";
}

// The TZ the agents of `userId` get (task 2f7ee072), by the merge order of
// buildEnvForUserId: their TZ variable or secret, their browser's zone, the
// office TZ variable or secret, the zone of the oldest office owner whose
// browser reported one. Null when none is set: the server's own zone.
// `userId` null: an unowned context, from the office variable on.
export function timeZoneForUserId(
  userId: string | null | undefined,
): string | null {
  try {
    return mergeEnvForUserId(userId, {})?.env.TZ || null;
  } catch {
    // An env file that does not parse: the launch reports it.
    return null;
  }
}

// The zone of the oldest office owner whose browser reported one (ties by
// id, as heirOwnerFor in office-users-routes.ts), or null.
function oldestOwnerZone(): string | null {
  const owner = listUsers()
    .filter((u) => u.role === "owner" && u.timeZone)
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))[0];
  return owner?.timeZone ?? null;
}

// The private name of each engine's provider key.
export const PROVIDER_KEY_ENV: Record<ProviderApiKeyProvider, string> = {
  claude: CLAUDE_PROVIDER_KEY_ENV,
  codex: CODEX_PROVIDER_KEY_ENV,
};
// The private names only the store and the merge set.
const PROVIDER_KEY_NAMES = [
  ...Object.values(PROVIDER_KEY_ENV),
  CLAUDE_CLOUD_CREDENTIALS_ENV,
];

// The cloud switches no variable or secret sets any more (task e1aabe70):
// only a card entry or the base env selects Bedrock or Vertex.
const CLOUD_SWITCHES = ["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"];
const ALL_CLOUD_SWITCHES = [...CLOUD_SWITCHES, "CLAUDE_CODE_USE_FOUNDRY"];

// The names a cloud entry's selection sets.
export type ClaudeCloudSelectionName =
  | "CLAUDE_CODE_USE_BEDROCK"
  | "CLAUDE_CODE_USE_VERTEX"
  | "AWS_REGION"
  | "ANTHROPIC_VERTEX_PROJECT_ID"
  | "CLOUD_ML_REGION";

// An entry's selection: the switch and where the cloud runs. Not secret, so
// it goes into every env of the scope (the readers judge the route on a
// plain env, as they did with a variable). The cost: the entry's AWS_REGION
// also reaches the commands and the Codex and OpenCode envs, over a
// variable's, as a variable AWS_REGION did before.
function cloudSelection(
  entry: ClaudeCloudEntry,
): Partial<Record<ClaudeCloudSelectionName, string>> {
  return entry.cloud === "bedrock"
    ? { CLAUDE_CODE_USE_BEDROCK: "1", AWS_REGION: entry.region }
    : {
        CLAUDE_CODE_USE_VERTEX: "1",
        ANTHROPIC_VERTEX_PROJECT_ID: entry.projectId,
        CLOUD_ML_REGION: entry.region,
      };
}

// The cloud names a Claude account reader of one scope starts on: the
// scope's entry selection, else every switch off (the scope's own card
// measures its own route; the office card's env is buildOfficeEnv).
export function claudeCloudSelectionEnv(
  entry: ClaudeCloudEntry | null,
): Record<string, string> {
  const off: Record<string, string> = {};
  for (const name of ALL_CLOUD_SWITCHES) off[name] = "";
  return entry ? { ...off, ...cloudSelection(entry) } : off;
}

// The engine's credential names of the base env: "No key", and a cloud the
// base env selects. For an isolated member the base is their runner's env.
function baseCloudCredentials(base: {
  [key: string]: string | undefined;
}): ClaudeCloudCredentials["env"] {
  const env: ClaudeCloudCredentials["env"] = {};
  for (const name of CLAUDE_CLOUD_CREDENTIAL_NAMES) {
    const value = base[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

function entryCredentials(
  entry: ClaudeCloudEntry,
  base: { [key: string]: string | undefined },
): ClaudeCloudCredentials {
  const credential = entry.credential;
  switch (credential.kind) {
    case "bedrock_api_key":
      return { env: { AWS_BEARER_TOKEN_BEDROCK: credential.apiKey } };
    case "access_key":
      return {
        env: {
          AWS_ACCESS_KEY_ID: credential.accessKeyId,
          AWS_SECRET_ACCESS_KEY: credential.secretAccessKey,
        },
      };
    case "service_account":
      return { env: {}, vertexKeyJson: credential.json };
    case "machine":
      return { env: baseCloudCredentials(base) };
  }
}

// The cloud switch (CLAUDE_CODE_USE_BEDROCK or CLAUDE_CODE_USE_VERTEX) that a
// scope's own variables or secrets still turn on, or null. It selects
// nothing; the card names it. An env file waiting for import: null.
export function cloudVariableForScope(
  userId: string,
  scope: ProviderAccountScope,
): string | null {
  let layers: Array<Record<string, string | undefined>>;
  try {
    const secrets = getSecretEnvironment(userId);
    if (scope === "office") {
      const file = resolveOfficeEnvSource();
      layers = [file ? readEnvFile(file) : {}, secrets?.office ?? {}];
    } else {
      const file = resolveUserEnvSource(userId);
      layers = [file ? readEnvFile(file) : {}, secrets?.member ?? {}];
    }
  } catch {
    return null;
  }
  for (const name of CLOUD_SWITCHES)
    if (layers.some((layer) => cloudFlag(layer[name]))) return name;
  return null;
}

export interface EnvBuildOptions {
  // The env is this engine's: it gets the engine's provider key (see
  // buildEnvForUserId).
  provider?: ProviderApiKeyProvider;
}

// The options for the env an engine of `agentType` starts on.
export function engineEnvOptions(agentType: string): EnvBuildOptions {
  return agentType === "claude" || agentType === "codex"
    ? { provider: agentType }
    : {};
}

// The one merge behind buildEnvForUserId and envSourceForUserId, with the
// layer each name came from. Null when nothing is in scope.
function mergeEnvForUserId(
  userId: string | null | undefined,
  base: { [key: string]: string | undefined },
  opts: EnvBuildOptions = {},
): {
  env: { [key: string]: string | undefined };
  sources: Map<string, ClaudeEnvSource>;
} | null {
  const officeEnvFile = resolveOfficeEnvSource();
  const userEnvFile = resolveUserEnvSource(userId);
  const personalClaude = Boolean(
    userId && getPersonalProviderActive(userId, "claude"),
  );
  const personalCodex = Boolean(
    userId && getPersonalProviderActive(userId, "codex"),
  );
  const secrets = getSecretEnvironment(userId);
  // The browser zones behind TZ (task 2f7ee072).
  const memberZone = userId ? (getUserById(userId)?.timeZone ?? null) : null;
  const officeZone = oldestOwnerZone();
  // The API keys of the Model providers page (tasks 2abdc171, b34bf45c):
  // the env of that engine only.
  const provider = opts.provider;
  const memberKey =
    provider && userId ? readProviderApiKey(provider, { userId }) : null;
  const officeKey = provider
    ? readProviderApiKey(provider, { office: true })
    : null;
  // The Claude cloud entries (task e1aabe70): in every env.
  const memberCloud = userId ? readClaudeCloudEntry({ userId }) : null;
  const officeCloud = readClaudeCloudEntry({ office: true });
  if (
    !memberKey &&
    !officeKey &&
    !memberCloud &&
    !officeCloud &&
    !(
      provider === "claude" && CLOUD_SWITCHES.some((n) => cloudFlag(base[n]))
    ) &&
    !PROVIDER_KEY_NAMES.some((name) => name in base) &&
    !officeEnvFile &&
    !userEnvFile &&
    !personalClaude &&
    !personalCodex &&
    !secrets &&
    !memberZone &&
    !officeZone
  )
    return null;

  const env: { [key: string]: string | undefined } = { ...base };
  const sources = new Map<string, ClaudeEnvSource>();
  const layer = (
    source: ClaudeEnvSource,
    vars: { [key: string]: string | undefined },
  ) => {
    for (const [name, value] of Object.entries(vars)) {
      env[name] = value;
      sources.set(name, source);
    }
  };
  // Order (secrets design 2.1): office variable, office secret, member
  // variable, member secret; then the proxy and trust variables over all.
  // TZ (task 2f7ee072): the oldest owner's browser zone under the office
  // layers, the member's browser zone under the member layers.
  if (officeZone) layer("server", { TZ: officeZone });
  if (officeEnvFile) layer("office_variable", readEnvFile(officeEnvFile));
  if (secrets) layer("office_secret", secrets.office);
  if (memberZone) layer("server", { TZ: memberZone });
  const userEnv = userEnvFile ? readEnvFile(userEnvFile) : {};
  if (userEnvFile) layer("member_variable", userEnv);
  if (secrets) layer("member_secret", secrets.member);
  // The server sets the rest.
  if (userId && personalClaude && !userEnv.CLAUDE_CONFIG_DIR?.trim()) {
    layer("server", {
      CLAUDE_CONFIG_DIR: personalProviderHome(userId, "claude"),
    });
  }
  if (userId && personalCodex && !userEnv.CODEX_HOME?.trim()) {
    layer("server", { CODEX_HOME: personalProviderHome(userId, "codex") });
  }
  if (secrets) {
    layer("server", secrets.fixed);
    layer(
      "server",
      gitCredentialHelpers(
        env,
        secrets.fixed.HTTPS_PROXY,
        secrets.gitCredentials,
      ),
    );
  }
  // Only the store sets the private names: from any other layer (the
  // server's own env, a variable, a secret) they are dropped.
  for (const name of PROVIDER_KEY_NAMES) {
    delete env[name];
    sources.delete(name);
  }
  // No variable or secret selects a cloud (task e1aabe70): a switch from
  // them goes back to the base env's value.
  for (const name of CLOUD_SWITCHES) {
    if (!sources.has(name) || sources.get(name) === "server") continue;
    sources.delete(name);
    if (base[name] === undefined) delete env[name];
    else env[name] = base[name];
  }
  // The member's personal scope of an engine (activated, or their own
  // config folder) takes their own key, cloud entry or none; else the
  // office's applies.
  const personalScopeOf = (engine: ProviderApiKeyProvider) => {
    const folderSource = sources.get(
      engine === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME",
    );
    return (
      (engine === "claude" ? personalClaude : personalCodex) ||
      folderSource === "member_variable" ||
      folderSource === "member_secret"
    );
  };
  const claudePersonal = personalScopeOf("claude");
  const cloud = claudePersonal ? memberCloud : officeCloud;
  const cloudSource: ClaudeEnvSource = claudePersonal
    ? "member_provider_key"
    : "office_provider_key";
  if (cloud) {
    for (const name of ALL_CLOUD_SWITCHES) {
      delete env[name];
      sources.delete(name);
    }
    layer(cloudSource, cloudSelection(cloud));
  }
  // A Claude engine on a cloud route (an entry, or the base env's switch):
  // its credential comes from the entry or the base env, never a variable.
  if (
    provider === "claude" &&
    CLOUD_SWITCHES.some((name) => cloudFlag(env[name]))
  ) {
    const credentials = cloud
      ? entryCredentials(cloud, base)
      : { env: baseCloudCredentials(base) };
    layer(cloud ? cloudSource : "server", {
      [CLAUDE_CLOUD_CREDENTIALS_ENV]: JSON.stringify(credentials),
    });
  }
  if (!provider) return { env, sources };
  const keyName = PROVIDER_KEY_ENV[provider];
  const personalScope = personalScopeOf(provider);
  if (personalScope) {
    if (memberKey) layer("member_provider_key", { [keyName]: memberKey });
  } else if (officeKey) layer("office_provider_key", { [keyName]: officeKey });
  return { env, sources };
}

// The office git credential helper (secrets design 2.4): for each listed
// host, git asks it and gets the placeholder as the Basic password, which the
// proxy swaps. The entries go after any GIT_CONFIG_* already set. An empty
// helper first resets the host's helper list: else the system and global
// helpers answer first (with the member's own token), and git's store and
// erase calls would reach them with the placeholder.
// The proxy's address gets an empty helper list too: git hands the password
// in HTTPS_PROXY to the helpers after each request, and a store helper would
// keep it.
export function gitCredentialHelpers(
  env: { [key: string]: string | undefined },
  proxy: string | undefined,
  hosts: { host: string; placeholder: string }[],
): Record<string, string> {
  const added: Record<string, string> = {};
  const count = Number(env.GIT_CONFIG_COUNT ?? "0");
  let next = Number.isSafeInteger(count) && count > 0 ? count : 0;
  if (proxy && URL.canParse(proxy)) {
    added[`GIT_CONFIG_KEY_${next}`] =
      `credential.${new URL(proxy).origin}.helper`;
    added[`GIT_CONFIG_VALUE_${next}`] = "";
    next++;
  }
  for (const { host, placeholder } of hosts) {
    added[`GIT_CONFIG_KEY_${next}`] = `credential.https://${host}.helper`;
    added[`GIT_CONFIG_VALUE_${next}`] = "";
    next++;
    added[`GIT_CONFIG_KEY_${next}`] = `credential.https://${host}.helper`;
    // A placeholder is base62 after a known prefix: no quote can occur.
    added[`GIT_CONFIG_VALUE_${next}`] =
      `!f() { test "$1" = get && printf 'username=x-access-token\\npassword=%s\\n' '${placeholder}'; }; f`;
    next++;
  }
  if (Object.keys(added).length === 0) return {};
  added.GIT_CONFIG_COUNT = String(next);
  return added;
}

// A member's effective env (office plus personal variables) for the Claude
// model checks below. An env file that fails to parse leaves the host env; the
// launch reports that failure.
function claudeEnvForUserId(userId: string | null | undefined): {
  [key: string]: string | undefined;
} {
  try {
    return buildEnvForUserId(userId) ?? hostFor(userId).baseEnv();
  } catch {
    return hostFor(userId).baseEnv();
  }
}

// The Claude families limited in a member's effective env.
export function limitedClaudeFamiliesForUserId(
  userId: string | null | undefined,
): string[] {
  return limitedClaudeFamilies(claudeEnvForUserId(userId));
}

// The models Claude families run in a member's effective env, where they
// differ from FAMILY_TO_MODEL.
export function claudeFamilyModelsForUserId(
  userId: string | null | undefined,
): ClaudeFamilyModels {
  return claudeFamilyModels(claudeEnvForUserId(userId));
}

// Build the environment used by office-scoped provider operations. This is
// deliberately separate from buildEnvForUserId(): a user's override must not
// change the directory behind an "office" sign-in choice.
export function buildOfficeEnv(): {
  [key: string]: string | undefined;
} {
  const base = officeAgentHost().baseEnv();
  const merged: { [key: string]: string | undefined } = { ...base };
  const officeEnvFile = resolveOfficeEnvSource();
  if (officeEnvFile) Object.assign(merged, readEnvFile(officeEnvFile));
  // As buildEnvForUserId: no variable selects a cloud; the office entry
  // does (task e1aabe70).
  for (const name of CLOUD_SWITCHES) {
    if (base[name] === undefined) delete merged[name];
    else merged[name] = base[name];
  }
  const entry = readClaudeCloudEntry({ office: true });
  if (entry) {
    for (const name of ALL_CLOUD_SWITCHES) delete merged[name];
    Object.assign(merged, cloudSelection(entry));
  }
  return merged;
}

export function readOfficeEnvFile(): Record<string, string> {
  const officeEnvFile = resolveOfficeEnvSource();
  return officeEnvFile ? readEnvFile(officeEnvFile) : {};
}

// The identity of an owner's environment: the OpenCode profile (its server
// and its conversations) and the provider caches are keyed on it. It belongs
// to the owner, so no env, secrets or MCP servers file that appears or goes
// moves it, and two members never share a profile
// (server/opencode-profile-keys.ts, task df0e7b51). Contents are not identity
// either: environmentSourceRevisionForUserId carries them.
export function environmentSourceKeyForUserId(
  userId: string | null | undefined,
): string {
  return profileKeyForOwner(userId);
}

// The key before task df0e7b51: it hashed which env files existed, so a file
// that appeared or went moved the owner to another profile. Only the profile
// key migration (server/opencode-profile-keys.ts) calls it, to find the
// profile each owner had.
export function legacyEnvironmentSourceKeyForUserId(
  userId: string | null | undefined,
): string {
  const userEnvFile = resolveUserEnvSource(userId);
  const sources = [
    resolveOfficeEnvSource(),
    userEnvFile,
    ...memberStoreFiles(userId),
  ].filter((path): path is string => Boolean(path));
  if (sources.length === 0) return "default";
  // In split mode the files moved with the server state; the key hashes the
  // paths they had before (design section 3.1.2), so it does not change.
  const identity = sources.map((path) => logicalAgentPath(resolve(path)));
  return createHash("sha256")
    .update(JSON.stringify(identity))
    .digest("hex")
    .slice(0, 16);
}

// Revision of configured environment-file contents. This is replacement
// state, not profile identity: a value change keeps the same profile and
// durable sessions but prevents adoption of a server with the old env.
// Process values are excluded so an Isomux restart can adopt the same server.
export function environmentSourceRevisionForUserId(
  userId: string | null | undefined,
): string {
  const officeEnvFile = resolveOfficeEnvSource();
  const userEnvFile = resolveUserEnvSource(userId);
  const configured: Record<string, string> = {};
  if (officeEnvFile) Object.assign(configured, readEnvFile(officeEnvFile));
  if (userEnvFile) Object.assign(configured, readEnvFile(userEnvFile));
  const entries = Object.entries(configured).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  const hash = createHash("sha256").update(JSON.stringify(entries));
  // The non-value secret state, the proxy address and the git helper hosts: an
  // add, a delete, a new placeholder, a new proxy address, or a hosts or form edit
  // that changes the git helpers replaces the server; a value rotation does
  // not. No secret in scope: the hash is as before.
  const secrets = getSecretEnvironment(userId);
  if (secrets) hash.update(`\0secrets\0${secrets.revision}`);
  // The browser zones behind TZ (task 2f7ee072): a new zone replaces the
  // server, so OpenCode's own date line follows it. No zone: as before.
  const timeZone = timeZoneForUserId(userId);
  if (timeZone) hash.update(`\0tz\0${timeZone}`);
  return hash.digest("hex");
}

// Compatibility wrapper. New code should use `buildEnvForUserId(userId)`
// directly. This resolves a username string (display name) to a userId
// via case-insensitive lookup so legacy call sites that only carry a
// username snapshot keep working. After a rename, the snapshot may no
// longer match - those call sites should be migrated to carry userId.
export function buildEnvFor(
  username?: string,
): { [key: string]: string | undefined } | undefined {
  const userId = username ? (getUserByName(username)?.id ?? null) : null;
  return buildEnvForUserId(userId);
}
