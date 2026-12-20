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

export interface ClaudeEngineEnv {
  // The env the CLI starts with.
  engine: Env;
  // The names moved out, with their values, for the env file. Null when a
  // cloud or a base URL owns the sign-in: nothing moves, and the file sets
  // nothing.
  commands: Partial<Record<ClaudeMovedKey, string>> | null;
}

// What a spawn carries for the step (also the runner spawn field).
export interface ClaudeKeyStep {
  // A session: the env file to write. Absent for a one-shot or a reader.
  envFile?: string;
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
export function claudeEngineEnv(env: Env): ClaudeEngineEnv {
  const engine: Env = { ...env };
  const commands: Partial<Record<ClaudeMovedKey, string>> = {};
  const providerKey = engine[CLAUDE_PROVIDER_KEY_ENV];
  delete engine[CLAUDE_PROVIDER_KEY_ENV];
  if (ownRoute(env)) return { engine, commands: null };
  for (const name of CLAUDE_MOVED_KEYS) {
    if (!(name in engine)) continue;
    const value = engine[name];
    delete engine[name];
    if (value) commands[name] = value;
  }
  if (providerKey) engine.ANTHROPIC_API_KEY = providerKey;
  return { engine, commands };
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
export function claudeEnvFileText(
  commands: Partial<Record<ClaudeMovedKey, string>> | null,
): string {
  if (commands === null) return "";
  let text = "";
  for (const name of CLAUDE_MOVED_KEYS) {
    const value = commands[name];
    text +=
      value === undefined
        ? `unset ${name}\n`
        : `export ${name}='${value.replaceAll("'", `'\\''`)}'\n`;
  }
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

// Writes the env file atomically: a temp file in the same folder opened with
// mode 0600, then a rename. Makes the folder (0700) when missing.
export function writeClaudeEnvFile(
  path: string,
  commands: Partial<Record<ClaudeMovedKey, string>> | null,
): void {
  const folder = dirname(path);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const temp = join(
    folder,
    `.${basename(path)}.${randomBytes(6).toString("hex")}.tmp`,
  );
  try {
    const fd = openSync(temp, "wx", 0o600);
    try {
      writeSync(fd, claudeEnvFileText(commands));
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
export function applyClaudeKeyMove(env: Env, step: ClaudeKeyStep): Env {
  const { engine, commands } = claudeEngineEnv(env);
  if (step.envFile) {
    writeClaudeEnvFile(step.envFile, commands);
    engine.CLAUDE_ENV_FILE = step.envFile;
  }
  return engine;
}
