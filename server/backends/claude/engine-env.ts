// Which Claude key the engine signs in with (tasks 2abdc171 and 36683fb5,
// GitHub #120).
//
// A model key in the agent's env (ANTHROPIC_API_KEY, or ANTHROPIC_AUTH_TOKEN
// without ANTHROPIC_BASE_URL), from a variable, a secret or the server's own
// environment, is for the agent's commands only. The CLI's own environment
// never gets it, also with no Claude sign-in: the CLI would sign in with it.
// The agent's shell commands get it back through CLAUDE_ENV_FILE, which the
// CLI sources before each Bash command. A cloud (Bedrock, Vertex, Foundry) or
// a base URL is left as it is.
//
// The only key the engine signs in with is the one set on the Model
// providers page (provider-api-keys.ts). The env builder's claude option puts
// it in the env under CLAUDE_PROVIDER_KEY_ENV; the engine signs in with it as
// ANTHROPIC_API_KEY. The private name never reaches the CLI. With a cloud or
// a base URL the provider key is not applied.
//
// The CLI gives its own env to the shells it starts, so the env file sets
// each moved name to the commands' value: an export for a variable key, else
// an unset, which takes the provider key out of the commands' env. Foreground
// and background Bash calls and Monitor scripts source the file (Claude Code
// 2.1.332). The limit: the CLI's hooks and stdio MCP servers get its env
// as it is, and a process of the same OS user can read the CLI's env from
// /proc. The file keeps the key out of what the commands get, not out of
// reach of an agent that looks for it.

import { createHash, randomBytes } from "crypto";
import {
  closeSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  writeSync,
} from "fs";
import { basename, dirname, join } from "path";

import type { AgentHost } from "../../agent-host.ts";

type Env = { [key: string]: string | undefined };

// The only names the move takes out of the engine env. The env file is
// written from this fixed set, so no name check is needed there.
export const CLAUDE_MOVED_KEYS = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
] as const;

export type ClaudeMovedKey = (typeof CLAUDE_MOVED_KEYS)[number];

// The private name the Claude env builder gives the provider key under. Only
// the store sets it (env-loader.ts drops it from every other layer).
export const CLAUDE_PROVIDER_KEY_ENV = "ISOMUX_CLAUDE_PROVIDER_KEY";

// The private name the Claude env builder gives a cloud route's engine
// credentials under (task e1aabe70), as JSON (ClaudeCloudCredentials). Only
// the merge sets it (env-loader.ts drops it from every other layer). The env
// builder sets it whenever the merged env selects Bedrock or Vertex: from a
// card entry, or the merge's base values when the base env selects the
// cloud. So no variable ever chooses the engine's cloud credential.
export const CLAUDE_CLOUD_CREDENTIALS_ENV = "ISOMUX_CLAUDE_CLOUD_CREDENTIALS";

// The names by which the CLI's AWS SDK and google-auth pick a credential
// (Claude Code 2.1.332, read from the binary 2026-12-20). With a cloud route
// the engine gets these only from ClaudeCloudCredentials; the commands keep
// the values their env had, through the env file. Region, endpoint and
// gateway names are not credentials and stay as they are (task item 11).
export const CLAUDE_CLOUD_CREDENTIAL_NAMES = [
  "AWS_BEARER_TOKEN_BEDROCK",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_CREDENTIAL_EXPIRATION",
  "AWS_CREDENTIAL_SCOPE",
  "AWS_ACCOUNT_ID",
  "AWS_PROFILE",
  "AWS_DEFAULT_PROFILE",
  "AWS_CONFIG_FILE",
  "AWS_SHARED_CREDENTIALS_FILE",
  "AWS_LOGIN_CACHE_DIRECTORY",
  "AWS_ROLE_ARN",
  "AWS_ROLE_SESSION_NAME",
  "AWS_WEB_IDENTITY_TOKEN_FILE",
  "AWS_CONTAINER_CREDENTIALS_RELATIVE_URI",
  "AWS_CONTAINER_CREDENTIALS_FULL_URI",
  "AWS_CONTAINER_AUTHORIZATION_TOKEN",
  "AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_OAUTH_ACCESS_TOKEN",
  "GOOGLE_GHA_CREDS_PATH",
  "CLOUDSDK_CONFIG",
  "CLOUDSDK_ACTIVE_CONFIG_NAME",
  "CLOUDSDK_CORE_ACCOUNT",
  "CLOUDSDK_AUTH_ACCESS_TOKEN",
  "CLOUDSDK_AUTH_ACCESS_TOKEN_FILE",
  "CLOUDSDK_AUTH_AUTHORIZATION_TOKEN_FILE",
  "CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE",
] as const;

export type ClaudeCloudCredentialName =
  (typeof CLAUDE_CLOUD_CREDENTIAL_NAMES)[number];

// The value of CLAUDE_CLOUD_CREDENTIALS_ENV.
export interface ClaudeCloudCredentials {
  // The engine's value of each credential name. A name absent here is unset
  // in the engine env.
  env: Partial<Record<ClaudeCloudCredentialName, string>>;
  // A Vertex service account key (JSON text): the move writes it to the
  // step's vertexKeyFile and sets GOOGLE_APPLICATION_CREDENTIALS to that
  // path in the engine env.
  vertexKeyJson?: string;
}

export interface ClaudeEngineEnv {
  // The env the CLI starts with.
  engine: Env;
  // The names moved out, with their values, for the env file. Null when a
  // cloud or a base URL owns the sign-in: nothing moves, and the file sets
  // nothing.
  commands: Partial<Record<ClaudeMovedKey, string>> | null;
  // A cloud route (CLAUDE_CLOUD_CREDENTIALS_ENV was set): the commands'
  // value of each credential name, for the env file. Null with no cloud
  // route.
  cloudCommands: Partial<Record<ClaudeCloudCredentialName, string>> | null;
  // A Vertex service account key the step writes to its key file.
  vertexKeyJson?: string;
}

// What a spawn carries for the step (also the runner spawn field).
export interface ClaudeKeyStep {
  // A session: the env file to write. Absent for a one-shot or a reader.
  envFile?: string;
  // The Vertex key file of this spawn (claudeVertexKeyFilePath): written
  // when the env carries a service account key, removed when it does not.
  // A one-shot names its own and removes it when the run ends.
  vertexKeyFile?: string;
}

// The cloud switches, on by the CLI's rule (claude-install-check.ts
// cloudFlag; kept here so the agent runner does not load that module).
const CLOUD_SWITCHES = [
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
] as const;

function cloudOn(value: string | undefined): boolean {
  return ["1", "true", "yes", "on"].includes(value?.trim().toLowerCase() ?? "");
}

// A cloud or another endpoint owns the sign-in: the move leaves it alone.
function ownRoute(env: Env): boolean {
  return (
    CLOUD_SWITCHES.some((name) => cloudOn(env[name])) ||
    !!env.ANTHROPIC_BASE_URL?.trim()
  );
}

// Whether the engine started on `env` signs in with the provider key: one
// is there, and no cloud or base URL owns the sign-in.
export function claudeProviderKeyApplied(env: Env): boolean {
  return !!env[CLAUDE_PROVIDER_KEY_ENV] && !ownRoute(env);
}

// The move itself. Pure. The private name never stays in the engine env. A
// cloud or a base URL: nothing else changes. Else the variable keys go to
// the commands, and a provider key, when set, is the engine's sign-in.
//
// A cloud route (task e1aabe70): with CLAUDE_CLOUD_CREDENTIALS_ENV set, the
// engine gets exactly its credential values for CLAUDE_CLOUD_CREDENTIAL_NAMES
// (a name it does not hold is unset), and the commands get each name's value
// from `env` back through the env file.
export function claudeEngineEnv(env: Env): ClaudeEngineEnv {
  const engine: Env = { ...env };
  const commands: Partial<Record<ClaudeMovedKey, string>> = {};
  const providerKey = engine[CLAUDE_PROVIDER_KEY_ENV];
  delete engine[CLAUDE_PROVIDER_KEY_ENV];
  const cloud = cloudCredentials(engine[CLAUDE_CLOUD_CREDENTIALS_ENV]);
  delete engine[CLAUDE_CLOUD_CREDENTIALS_ENV];
  let cloudCommands: ClaudeEngineEnv["cloudCommands"] = null;
  if (cloud) {
    cloudCommands = {};
    for (const name of CLAUDE_CLOUD_CREDENTIAL_NAMES) {
      const value = engine[name];
      if (value !== undefined) cloudCommands[name] = value;
      const own = cloud.env[name];
      if (own === undefined) delete engine[name];
      else engine[name] = own;
    }
  }
  const vertexKeyJson = cloud?.vertexKeyJson;
  if (ownRoute(env))
    return {
      engine,
      commands: null,
      cloudCommands,
      ...(vertexKeyJson ? { vertexKeyJson } : {}),
    };
  for (const name of CLAUDE_MOVED_KEYS) {
    if (!(name in engine)) continue;
    const value = engine[name];
    delete engine[name];
    if (value) commands[name] = value;
  }
  if (providerKey) engine.ANTHROPIC_API_KEY = providerKey;
  return {
    engine,
    commands,
    cloudCommands,
    ...(vertexKeyJson ? { vertexKeyJson } : {}),
  };
}

// The private name's value, read. A value that does not parse as
// ClaudeCloudCredentials gives an engine with no cloud credential (an empty
// env), never the variables'. The error is not kept: it may quote the text.
function cloudCredentials(
  value: string | undefined,
): ClaudeCloudCredentials | null {
  if (value === undefined) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return { env: {} };
  }
  const result: ClaudeCloudCredentials = { env: {} };
  if (typeof parsed !== "object" || parsed === null) return result;
  const given = parsed as { env?: unknown; vertexKeyJson?: unknown };
  if (typeof given.env === "object" && given.env !== null)
    for (const name of CLAUDE_CLOUD_CREDENTIAL_NAMES) {
      const own = (given.env as Record<string, unknown>)[name];
      if (typeof own === "string") result.env[name] = own;
    }
  if (typeof given.vertexKeyJson === "string" && given.vertexKeyJson)
    result.vertexKeyJson = given.vertexKeyJson;
  return result;
}

// The readers' answer: whether the CLI started on `env` signs in with a key
// in it (API billing).
export function claudeKeyInEngine(env: Env): boolean {
  const engine = claudeEngineEnvForReaders(env);
  return !!(engine.ANTHROPIC_API_KEY || engine.ANTHROPIC_AUTH_TOKEN);
}

// The env the CLI started on `env` gets, as the readers see it (usage key,
// no-limit check, sign-in check): the spawn's move.
export function claudeEngineEnvForReaders(env: Env): Env {
  return claudeEngineEnv(env).engine;
}

// The env file's text: per moved name, `export NAME='value'` (each '
// written as '\'') when the commands get a value, else `unset NAME`. Empty
// when nothing moves.
// A cloud route adds the same for each cloud credential name.
export function claudeEnvFileText(
  commands: Partial<Record<ClaudeMovedKey, string>> | null,
  cloudCommands: Partial<
    Record<ClaudeCloudCredentialName, string>
  > | null = null,
): string {
  let text = "";
  const lines = (
    names: readonly string[],
    values: Partial<Record<string, string>>,
  ) => {
    for (const name of names) {
      const value = values[name];
      text +=
        value === undefined
          ? `unset ${name}\n`
          : `export ${name}='${value.replaceAll("'", `'\\''`)}'\n`;
    }
  };
  if (commands !== null) lines(CLAUDE_MOVED_KEYS, commands);
  if (cloudCommands !== null)
    lines(CLAUDE_CLOUD_CREDENTIAL_NAMES, cloudCommands);
  return text;
}

const SAFE_AGENT_ID = /^[A-Za-z0-9_-]+$/;

// The folder of the env files in a host's agent space.
export const CLAUDE_ENV_DIR = "claude-env";

// The env file of an agent's sessions, in its host's agent space. An id
// that is not a plain file name (a schedule run's stream id) is hashed.
export function claudeEnvFilePath(agentRoot: string, agentId: string): string {
  const name = SAFE_AGENT_ID.test(agentId)
    ? agentId
    : createHash("sha256").update(agentId).digest("hex").slice(0, 32);
  return join(agentRoot, CLAUDE_ENV_DIR, `${name}.sh`);
}

// The Vertex key file of an agent's sessions (or a one-shot's id), beside
// its env file in the host's agent space, by claudeEnvFilePath's name rule.
export function claudeVertexKeyFilePath(
  agentRoot: string,
  agentId: string,
): string {
  const envFile = claudeEnvFilePath(agentRoot, agentId);
  return `${envFile.slice(0, -".sh".length)}.vertex-key.json`;
}

// Whether `env` carries a Vertex service account key under the private
// name: its spawn needs a key file.
export function claudeEnvCarriesVertexKey(env: Env): boolean {
  return !!cloudCredentials(env[CLAUDE_CLOUD_CREDENTIALS_ENV])?.vertexKeyJson;
}

// The key step of an agent's (or a schedule run's) sessions: its env file
// and its Vertex key file.
export function claudeSessionKeyStep(
  agentRoot: string,
  agentId: string,
): ClaudeKeyStep {
  return {
    envFile: claudeEnvFilePath(agentRoot, agentId),
    vertexKeyFile: claudeVertexKeyFilePath(agentRoot, agentId),
  };
}

// Removes the env file (the variable keys of its sessions' commands) and the
// Vertex key file of an agent or a schedule run. Never rejects.
export async function removeClaudeSessionFiles(
  host: () => AgentHost,
  agentId: string,
): Promise<void> {
  try {
    const at = host();
    const root = at.agentRoot();
    await Promise.allSettled([
      at.fs.rm(claudeEnvFilePath(root, agentId)),
      at.fs.rm(claudeVertexKeyFilePath(root, agentId)),
    ]);
  } catch {
    // No host for the member now: nothing to reach.
  }
}

// Removes a Vertex key file; a missing file is no error.
export function removeClaudeVertexKeyFile(path: string): void {
  rmSync(path, { force: true });
}

// Writes the env file atomically: a temp file in the same folder opened with
// mode 0600, then a rename. Makes the folder (0700) when missing.
export function writeClaudeEnvFile(
  path: string,
  commands: Partial<Record<ClaudeMovedKey, string>> | null,
  cloudCommands: Partial<
    Record<ClaudeCloudCredentialName, string>
  > | null = null,
): void {
  writePrivateFile(path, claudeEnvFileText(commands, cloudCommands));
}

// A file of the agent's private folder, written atomically: a temp file in
// the same folder opened with mode 0600, then a rename. Makes the folder
// (0700) when missing.
function writePrivateFile(path: string, text: string): void {
  const folder = dirname(path);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const temp = join(
    folder,
    `.${basename(path)}.${randomBytes(6).toString("hex")}.tmp`,
  );
  try {
    const fd = openSync(temp, "wx", 0o600);
    try {
      writeSync(fd, text);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, path);
  } catch (err) {
    rmSync(temp, { force: true });
    throw err;
  }
}

// The spawn step, on the host that starts the CLI (the server for the office
// host, the runner for a member or split host): the move, and for a session
// the env file. Returns the engine env.
//
// The Vertex key file: written when the env carries a service account key,
// and the engine's GOOGLE_APPLICATION_CREDENTIALS names it; removed at a
// spawn without one, so a removed key does not stay on disk.
export function applyClaudeKeyMove(env: Env, step: ClaudeKeyStep): Env {
  const { engine, commands, cloudCommands, vertexKeyJson } =
    claudeEngineEnv(env);
  if (vertexKeyJson) {
    // Without a file the engine would fall back to the machine's
    // credentials: refuse instead.
    if (!step.vertexKeyFile)
      throw new Error("A Vertex AI key needs a key file for the spawn.");
    writePrivateFile(step.vertexKeyFile, vertexKeyJson);
    engine.GOOGLE_APPLICATION_CREDENTIALS = step.vertexKeyFile;
  } else if (step.vertexKeyFile) removeClaudeVertexKeyFile(step.vertexKeyFile);
  if (step.envFile) {
    writeClaudeEnvFile(step.envFile, commands, cloudCommands);
    engine.CLAUDE_ENV_FILE = step.envFile;
  }
  return engine;
}
