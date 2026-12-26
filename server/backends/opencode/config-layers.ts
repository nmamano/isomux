import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type { AgentMcpServer } from "../../mcp-servers.ts";
import {
  OPENCODE_SERVER_ONLY_VARIABLES,
  type OpenCodeShellVariable,
} from "./safety-plugin-tool.ts";

// A member's user-level OpenCode plugins and config: their OPENCODE_CONFIG_DIR
// when it is an absolute path, else the directory a stock OpenCode install
// reads for the OS user. The server's own XDG directories stay per profile,
// so start-server.ts hands this one to OpenCode as OPENCODE_CONFIG_DIR.
// Resolved: OpenCode names a document of "/x/" as "/x/opencode.json", and the
// check of its layers (access.ts) compares paths.
export function openCodeUserConfigDir(
  env: Record<string, string | undefined>,
): string {
  const explicit = env.OPENCODE_CONFIG_DIR?.trim();
  if (explicit && isAbsolute(explicit)) return resolve(explicit);
  const xdg = env.XDG_CONFIG_HOME?.trim();
  // The env's HOME, not this process's: the supervisor builds a session's
  // tool environment from the same env the helper gets (split mode).
  const home = env.HOME?.trim();
  return join(
    xdg && isAbsolute(xdg)
      ? xdg
      : join(home && isAbsolute(home) ? home : homedir(), ".config"),
    "opencode",
  );
}

// The helper variable that names the provider key names whose value in the
// launch env is a secret's placeholder (a JSON list). The supervisor sets it
// from the server's secrets; the config layer below decides what it hides.
export const OPENCODE_PLACEHOLDER_KEYS_ENV = "OPENCODE_PLACEHOLDER_KEYS";

// The names the supervisor checks: generic names a member can hold a
// non-model key under, as a secret whose placeholder never reaches a model
// host.
export const OPENCODE_PLACEHOLDER_CHECKED_KEYS: readonly string[] = [
  "GOOGLE_API_KEY",
];

// Isomux's config also goes in OPENCODE_CONFIG_CONTENT, the layer OpenCode
// loads after user and project config, so Isomux's permissions and agents win
// over theirs, and its plugin loads last. MCP servers are in neither layer:
// 2.1.4 takes each server whole from the last layer that names it
// (config/plugin/mcp.ts:46-50), and the environment, which holds this layer,
// is readable in /proc. The transport adds them at run time instead.
export function openCodeConfigOverride(
  config: Record<string, unknown>,
  safetyPlugin: string,
  // The helper's launch env: the member's variables and secret placeholders.
  env: Record<string, string | undefined>,
): Record<string, unknown> {
  return {
    ...config,
    ...googleKeyOrder(config, env),
    ...googleBehindSecret(config, env),
    plugins: [
      ...(Array.isArray(config.plugins) ? (config.plugins as unknown[]) : []),
      safetyPlugin,
    ],
  };
}

// The names OpenCode reads Google's key from, the Gemini ones first. 2.2.5
// takes GOOGLE_API_KEY first (models.dev order), and that generic name can
// hold a Maps key, or a secret's placeholder that the proxy never swaps for
// Google's model hosts: Gemini then fails although GEMINI_API_KEY is set.
// providers.google.settings.apiKey does not help (the env key wins over it);
// the env list does. It goes in only when a Gemini name has a value: with no
// key, the list makes OpenCode show google models that cannot run, and a
// blank name first would beat a working GOOGLE_API_KEY. This layer replaces
// a member's own providers.google.env then; their other google settings stay.
const GOOGLE_KEY_ORDER = [
  "GEMINI_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "GOOGLE_API_KEY",
];

function googleKeyOrder(
  config: Record<string, unknown>,
  env: Record<string, string | undefined>,
): { providers?: Record<string, unknown> } {
  if (!env.GEMINI_API_KEY?.trim() && !env.GOOGLE_GENERATIVE_AI_API_KEY?.trim())
    return {};
  const providers = isRecord(config.providers) ? config.providers : {};
  const google = isRecord(providers.google) ? providers.google : {};
  return {
    providers: {
      ...providers,
      google: { ...google, env: [...GOOGLE_KEY_ORDER] },
    },
  };
}

// A GOOGLE_API_KEY secret puts a placeholder in the env that the proxy never
// swaps for Google's model hosts (the never-list). With no Gemini name set,
// OpenCode would list google models that fail every turn, so the layer
// disables the provider. disabled_providers adds up across config layers
// (2.2.5), so a member's own list stays in force. A malformed list counts as
// none: google stays on, as before.
function googleBehindSecret(
  config: Record<string, unknown>,
  env: Record<string, string | undefined>,
): { disabled_providers?: unknown[] } {
  if (
    env.GEMINI_API_KEY?.trim() ||
    env.GOOGLE_GENERATIVE_AI_API_KEY?.trim() ||
    !placeholderKeys(env).includes("GOOGLE_API_KEY")
  )
    return {};
  const own = Array.isArray(config.disabled_providers)
    ? (config.disabled_providers as unknown[])
    : [];
  return {
    disabled_providers: own.includes("google") ? [...own] : [...own, "google"],
  };
}

function placeholderKeys(env: Record<string, string | undefined>): string[] {
  try {
    const value: unknown = JSON.parse(env[OPENCODE_PLACEHOLDER_KEYS_ENV] ?? "");
    return Array.isArray(value)
      ? value.filter((name): name is string => typeof name === "string")
      : [];
  } catch {
    return [];
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// An Isomux MCP server as the transport gives it to a folder at run time
// (PUT /api/experimental/mcp/:name). codemode false keeps its tools direct,
// with their own names in tool events and permission asks (core/src/tool.ts
// puts every other tool behind "execute").
export function openCodeMcpServerConfig(
  server: AgentMcpServer,
): Record<string, unknown> {
  return {
    type: "remote",
    url: server.url,
    headers: { ...server.headers },
    oauth: false,
    codemode: false,
  };
}

// The variables the server needs from Isomux, not from the member.
export interface OpenCodeServerVariables {
  profileDir: string;
  configPath: string;
  configContent: string;
  password: string;
  // openCodeUserConfigDir of the same env when that folder exists, else null:
  // the caller asks the host that owns the folder, since the office cannot
  // see into a member's home.
  userConfigDir: string | null;
  // OpenCodeSupervisorOptions.modelsCatalog.
  modelsPath?: string;
}

// The database 2.1.4 opens, relative to XDG_DATA_HOME/opencode: a copy of
// the version 1 opencode.db (openCodeDatabasePath in profile-paths.ts). A
// shell tool that starts opencode gets it too, so no OpenCode 2 process
// migrates opencode.db in place.
export const OPENCODE_V2_DATABASE = "opencode-v2.db";

// The server's environment, built from the helper's environment (the agent
// user's own plus the member's variables). The server's shell tool starts
// from it, so openCodeToolEnvironment derives from this one builder: a
// variable added here reaches a session's shell commands too, except the
// shell variables (OPENCODE_SHELL_VARIABLES), which a shell takes from the
// agents' OS user.
export function openCodeServerEnvironment(
  env: Record<string, string | undefined>,
  server: OpenCodeServerVariables,
): Record<string, string> {
  const variables: Record<string, string | undefined> = {
    ...Object.fromEntries(
      Object.entries(env).filter(
        ([name]) =>
          (name === "OPENCODE_API_KEY" || !name.startsWith("OPENCODE_")) &&
          name !== "ISOMUX_OPENCODE_DEBUG",
      ),
    ),
    // 2.4.4's machines flag lets a tool path name a machine ("local:/abs"),
    // which reads outside the folder under a name the policy does not see
    // as a path. The flag is read first from OPENCODE_FLAGS, then from the
    // `experimental` block of the highest config layer that has one
    // (core/src/flag/resolve.ts). An `experimental` object in Isomux's layer
    // would replace the member's whole block, so the flag goes off here.
    // The member's own OPENCODE_FLAGS is dropped above.
    OPENCODE_FLAGS: "-machines",
    PATH: env.PATH ?? "/usr/bin:/bin",
    LANG: "C.UTF-8",
    // HOME, the XDG folders, TMPDIR and OPENCODE_DB. TMPDIR: E5, 2.1.4's
    // persistent-terminal daemon ignores it (a fixed /tmp/opencode-pty-<uid>/),
    // and Isomux creates no persistent terminal.
    ...openCodeShellProfileValues(server.profileDir, env),
    OPENCODE_CONFIG: server.configPath,
    OPENCODE_CONFIG_CONTENT: server.configContent,
    // E1: in 2.1.4 OPENCODE_CONFIG_DIR replaces the global config folder.
    // 2.6.6 does not start with a folder it cannot make or use, so
    // start-server.ts makes a missing one and leaves out one it cannot.
    OPENCODE_CONFIG_DIR: server.userConfigDir ?? undefined,
    // Read by the 2.1.4 updater; serve itself makes no update request (S10).
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    // The limited server's (task e77304b1, access.ts): project config off.
    // Only "1" passes; a value that turns project config on is dropped with
    // every other OPENCODE_ variable.
    OPENCODE_DISABLE_PROJECT_CONFIG:
      env.OPENCODE_DISABLE_PROJECT_CONFIG === "1" ? "1" : undefined,
    OPENCODE_SERVER_PASSWORD: server.password,
    // A catalog file in place of models.dev, with no fetch.
    OPENCODE_MODELS_PATH: server.modelsPath,
    OPENCODE_DISABLE_MODELS_FETCH: server.modelsPath ? "1" : undefined,
  };
  return Object.fromEntries(
    Object.entries(variables).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
}

// The environment of a session's shell commands (PUT
// /api/session/:id/environment, which replaces the server's for them): the
// server's without its secrets, and with the agents' OS user's HOME, XDG
// folders and TMPDIR, as a Claude agent's shell has them.
export function openCodeToolEnvironment(
  env: Record<string, string | undefined>,
  profileDir: string,
  // As OpenCodeServerVariables.userConfigDir.
  userConfigDir: string | null,
): Record<string, string> {
  const variables = openCodeServerEnvironment(env, {
    profileDir,
    userConfigDir,
    configPath: "",
    configContent: "",
    password: "",
  });
  for (const name of OPENCODE_SERVER_ONLY_VARIABLES) delete variables[name];
  for (const [name, value] of Object.entries(openCodeShellUserValues(env))) {
    if (value === null) delete variables[name];
    else variables[name] = value;
  }
  return variables;
}

export function openCodeProfileHome(profileDir: string): string {
  return join(profileDir, "home");
}

// start-server.ts keeps each start's stdout and stderr in its own
// <start time ms>-<pid> folder here, owner-only.
export function openCodeStartupOutputDir(profileDir: string): string {
  return join(profileDir, "startup-output");
}

// Scratch for Isomux's own export and import runs of the OpenCode CLI
// (session-transfer.ts); no agent sees it.
export function openCodeCliTmpDir(profileDir: string): string {
  return join(profileDir, "tmp");
}

// The OpenCode server's TMPDIR: a folder per profile in the agents' OS
// user's temp folder. OpenCode tells each session to prefer
// join(TMPDIR, "opencode") over /tmp, and the safety hook denies writes under
// the state root, so this folder is outside it. The hash of the full profile
// path keeps two offices' same-named profiles apart. start-server.ts creates
// it owner-only and refuses one it does not own.
export function openCodeServerTmpDir(
  profileDir: string,
  env: Record<string, string | undefined>,
): string {
  const base = env.TMPDIR?.trim();
  const id = createHash("sha256").update(profileDir).digest("hex").slice(0, 16);
  return join(
    base && isAbsolute(base) ? base : "/tmp",
    `isomux-opencode-${id}`,
  );
}

// The value the server sets for each shell variable from the profile.
export function openCodeShellProfileValues(
  profileDir: string,
  env: Record<string, string | undefined>,
): Record<OpenCodeShellVariable, string> {
  return {
    HOME: openCodeProfileHome(profileDir),
    XDG_CONFIG_HOME: join(profileDir, "config"),
    XDG_DATA_HOME: join(profileDir, "data"),
    XDG_STATE_HOME: join(profileDir, "state"),
    XDG_CACHE_HOME: join(profileDir, "cache"),
    TMPDIR: openCodeServerTmpDir(profileDir, env),
    OPENCODE_DB: OPENCODE_V2_DATABASE,
  };
}

// The value each shell variable takes from the agents' OS user (the env the
// server starts from), or null when it has none. OPENCODE_DB is always null:
// a shell's opencode reads the user's data folder, not the profile's.
export function openCodeShellUserValues(
  env: Record<string, string | undefined>,
): Record<OpenCodeShellVariable, string | null> {
  const value = (name: string) => env[name]?.trim() || null;
  return {
    HOME: value("HOME"),
    XDG_CONFIG_HOME: value("XDG_CONFIG_HOME"),
    XDG_DATA_HOME: value("XDG_DATA_HOME"),
    XDG_STATE_HOME: value("XDG_STATE_HOME"),
    XDG_CACHE_HOME: value("XDG_CACHE_HOME"),
    TMPDIR: value("TMPDIR"),
    OPENCODE_DB: null,
  };
}

// 2.1.4 runs on opencode-v2.db (OPENCODE_DB), a copy that start-server.ts
// makes of the version 1 database at a profile's first 2.1.4 start.
// opencode.db stays as OpenCode 1 left it, for a rollback.
export function openCodeDatabasePath(
  profileDir: string,
  version: "v1" | "v2",
): string {
  return join(
    profileDir,
    "data",
    "opencode",
    version === "v2" ? OPENCODE_V2_DATABASE : "opencode.db",
  );
}
