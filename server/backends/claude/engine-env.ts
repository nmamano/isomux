// Which Claude key the engine signs in with (task 2abdc171, GitHub #120).
//
// A model key a member saves as a variable (ANTHROPIC_API_KEY, or
// ANTHROPIC_AUTH_TOKEN without ANTHROPIC_BASE_URL) is for the agent's
// commands. While a Claude sign-in exists for the agent, the CLI's own
// environment does not get it: the CLI would sign in with the key before the
// subscription. The agent's shell commands get it back through
// CLAUDE_ENV_FILE, which the CLI sources before each Bash command. With no
// Claude sign-in, the key stays and signs in, as today. A cloud (Bedrock,
// Vertex, Foundry) or a base URL is left as it is.
//
// A key set on the Model providers page (part 2, provider-api-keys.ts) is the
// chosen sign-in. The env builder's claude option puts it in the env under
// CLAUDE_PROVIDER_KEY_ENV; the engine signs in with it as ANTHROPIC_API_KEY,
// and the variable keys go to the commands. The private name never reaches
// the CLI. With a cloud or a base URL the provider key is not applied.
//
// The spawn decides from the truth: the credentials file on the agent's host
// (runner side for a member or split host), or on macOS the Keychain verdict
// of `claude auth status`. The readers that decide who pays or what shows
// (usage key, no-limit check, sign-in label, fallback) ask claudeKeyInEngine.

import { createHash, randomBytes } from "crypto";
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from "fs";
import { homedir } from "os";
import { basename, dirname, join, resolve } from "path";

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

// "unknown": never move (today's behavior); a guess must not break a sign-in.
export type ClaudeSignInVerdict = "signed_in" | "signed_out" | "unknown";

export interface ClaudeEngineEnvOptions {
  signedIn: ClaudeSignInVerdict;
}

export interface ClaudeEngineEnv {
  // The env the CLI starts with.
  engine: Env;
  // The names moved out, with their values, for the env file.
  commands: Partial<Record<ClaudeMovedKey, string>>;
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
// cloud or a base URL: nothing else changes. A provider key: the engine
// signs in with it, and the variable keys go to the commands. Else the
// variable keys go to the commands only beside a Claude sign-in.
export function claudeEngineEnv(
  env: Env,
  { signedIn }: ClaudeEngineEnvOptions,
): ClaudeEngineEnv {
  const engine: Env = { ...env };
  const commands: Partial<Record<ClaudeMovedKey, string>> = {};
  const providerKey = engine[CLAUDE_PROVIDER_KEY_ENV];
  delete engine[CLAUDE_PROVIDER_KEY_ENV];
  if (ownRoute(env)) return { engine, commands };
  if (!providerKey && signedIn !== "signed_in") return { engine, commands };
  for (const name of CLAUDE_MOVED_KEYS) {
    if (!(name in engine)) continue;
    const value = engine[name];
    delete engine[name];
    if (value) commands[name] = value;
  }
  if (providerKey) engine.ANTHROPIC_API_KEY = providerKey;
  return { engine, commands };
}

// Whether a .credentials.json text holds a Claude sign-in: it parses and has
// a claudeAiOauth object with a non-empty refreshToken or accessToken. MCP
// OAuth tokens alone (mcpOAuth, pluginSecrets) are no sign-in. A text that
// does not parse is no sign-in; it is never logged or quoted. null: no file.
export function claudeSignInInCredentials(text: string | null): boolean {
  if (text === null) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== "object") return false;
  const oauth = (parsed as { claudeAiOauth?: unknown }).claudeAiOauth;
  if (!oauth || typeof oauth !== "object") return false;
  const { accessToken, refreshToken } = oauth as Record<string, unknown>;
  const set = (v: unknown) => typeof v === "string" && v.length > 0;
  return set(accessToken) || set(refreshToken);
}

// The config folder the CLI reads its sign-in from, on the host that runs
// this code.
function configFolder(env: Env): string {
  const configured = env.CLAUDE_CONFIG_DIR?.trim();
  return resolve(configured || join(homedir(), ".claude"));
}

function readCredentials(folder: string): string | null {
  try {
    return readFileSync(join(folder, ".credentials.json"), "utf8");
  } catch {
    return null;
  }
}

// macOS Keychain verdicts by config folder (refreshClaudeKeychainVerdict).
const keychainVerdicts = new Map<string, ClaudeSignInVerdict>();
// The probes in flight that a cache miss started, by folder.
const missProbes = new Map<string, Promise<ClaudeSignInVerdict>>();

export interface ClaudeSignInVerdictDeps {
  platform?: NodeJS.Platform;
}

// The verdict on the host that runs this code, sync, for `env`:
// CLAUDE_CODE_OAUTH_TOKEN, else the credentials file of its config folder;
// on macOS with no file sign-in, the cached Keychain verdict ("unknown" on a
// miss, which starts a probe for the next spawn).
export function claudeSignInVerdict(
  env: Env,
  deps: ClaudeSignInVerdictDeps = {},
): ClaudeSignInVerdict {
  if (env.CLAUDE_CODE_OAUTH_TOKEN?.trim()) return "signed_in";
  const folder = configFolder(env);
  if (claudeSignInInCredentials(readCredentials(folder))) return "signed_in";
  if ((deps.platform ?? process.platform) !== "darwin") return "signed_out";
  const cached = keychainVerdicts.get(folder);
  if (cached !== undefined) return cached;
  // A miss asks for the next spawn. The CLI runs through the registered
  // runner (setClaudeAuthStatusRunner), which a test replaces.
  if (!missProbes.has(folder)) {
    const probe = refreshClaudeKeychainVerdict(env, {
      platform: "darwin",
    }).finally(() => missProbes.delete(folder));
    missProbes.set(folder, probe);
  }
  return "unknown";
}

export interface ClaudeKeychainDeps {
  platform?: NodeJS.Platform;
  // `claude auth status` on an env without the moved names.
  runAuthStatus?: (env: Env) => Promise<ClaudeSignInVerdict>;
}

// The env `claude auth status` runs on: with a key in it, the CLI reports
// the key as a sign-in.
function withoutMovedKeys(env: Env): Env {
  const probe: Env = { ...env };
  for (const name of CLAUDE_MOVED_KEYS) delete probe[name];
  delete probe[CLAUDE_PROVIDER_KEY_ENV];
  return probe;
}

// `claude auth status`, which claude-install-check.ts registers when it
// loads. Not imported here: the agent runner bundles this module, and never
// runs on macOS.
let authStatusRunner: (env: Env) => Promise<ClaudeSignInVerdict> = async () =>
  "unknown";

export function setClaudeAuthStatusRunner(
  fn: (env: Env) => Promise<ClaudeSignInVerdict>,
): void {
  authStatusRunner = fn;
}

// macOS: ask the CLI, with the moved names removed from its env, whether the
// config folder of `env` is signed in, and keep a signed_in or signed_out
// answer for the sync verdict. `env` is a whole agent env (HOME, USER,
// PATH): the CLI reads the Keychain as that user. Always a new probe, never a reused answer: a sign-in change calls
// it before the release, and boot awaits it for the known folders. Never
// rejects. Elsewhere: "unknown", and nothing is kept.
export async function refreshClaudeKeychainVerdict(
  env: Env,
  deps: ClaudeKeychainDeps = {},
): Promise<ClaudeSignInVerdict> {
  if ((deps.platform ?? process.platform) !== "darwin") return "unknown";
  const folder = configFolder(env);
  let verdict: ClaudeSignInVerdict;
  try {
    const run = deps.runAuthStatus ?? authStatusRunner;
    verdict = await run(withoutMovedKeys(env));
  } catch {
    verdict = "unknown";
  }
  // "unknown" is not kept: the next spawn misses and asks again.
  if (verdict === "unknown") keychainVerdicts.delete(folder);
  else keychainVerdicts.set(folder, verdict);
  return verdict;
}

// The server's answer for an env whose files it cannot read (an isolated
// member's): the account manager's last known status of its folder. Null:
// read the files here.
let signInLookup: (env: Env) => ClaudeSignInVerdict | null = () => null;

export function setClaudeSignInLookup(
  fn: (env: Env) => ClaudeSignInVerdict | null,
): (env: Env) => ClaudeSignInVerdict | null {
  const previous = signInLookup;
  signInLookup = fn;
  return previous;
}

// The readers' answer: whether the CLI started on `env` signs in with a key
// in it (API billing). The same move as the spawn, on the verdict the
// server can give.
export function claudeKeyInEngine(env: Env): boolean {
  const engine = claudeEngineEnvForReaders(env);
  return !!(engine.ANTHROPIC_API_KEY || engine.ANTHROPIC_AUTH_TOKEN);
}

// The env the CLI started on `env` gets, as the readers see it (usage key,
// no-limit check): the spawn's move, on the verdict the server can give.
export function claudeEngineEnvForReaders(env: Env): Env {
  const signedIn = signInLookup(env) ?? claudeSignInVerdict(env);
  return claudeEngineEnv(env, { signedIn }).engine;
}

// The env file's text: one `export NAME='value'` line per moved name, with
// each ' written as '\''.
export function claudeEnvFileText(
  commands: Partial<Record<ClaudeMovedKey, string>>,
): string {
  let text = "";
  for (const name of CLAUDE_MOVED_KEYS) {
    const value = commands[name];
    if (value === undefined) continue;
    text += `export ${name}='${value.replaceAll("'", `'\\''`)}'\n`;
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
  commands: Partial<Record<ClaudeMovedKey, string>>,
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
// host, the runner for a member or split host): the verdict from this host's
// files, the move, and for a session the env file. Returns the engine env.
export function applyClaudeKeyMove(
  env: Env,
  step: ClaudeKeyStep,
  deps: ClaudeSignInVerdictDeps = {},
): Env {
  const { engine, commands } = claudeEngineEnv(env, {
    signedIn: claudeSignInVerdict(env, deps),
  });
  if (step.envFile) {
    writeClaudeEnvFile(step.envFile, commands);
    engine.CLAUDE_ENV_FILE = step.envFile;
  }
  return engine;
}
