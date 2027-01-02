// The provider folders the account, sign-in and usage code all name: the
// folder a launch's env points a provider at, and an isolated member's
// office account folder (office-login-sync.ts). It imports none of
// provider-account-manager, office-login-sync, member-usage-cap or
// usage-account, so they can all use it.

import { resolve } from "node:path";
import type {
  AgentBackendType,
  ProviderAccountProvider,
} from "../shared/types.ts";
import {
  ISOMUX_CODEX_HOME,
  withIsomuxCodexHome,
} from "./backends/codex/native-bin.ts";
import { buildOfficeEnv } from "./env-loader.ts";
import { hostFor as memberHostFor, hostForEnv } from "./member-hosts.ts";
import { hasMemberOsUser, memberOsUserIds } from "./member-os-users.ts";

export type OfficeLoginProvider = "claude" | "codex";

export function effectiveProviderDirectory(
  provider: ProviderAccountProvider,
  env: Record<string, string | undefined>,
): string {
  return provider === "claude"
    ? resolve(
        env.CLAUDE_CONFIG_DIR?.trim() ||
          resolve(hostForEnv(env).home(), ".claude"),
      )
    : resolve(withIsomuxCodexHome(env).CODEX_HOME ?? ISOMUX_CODEX_HOME);
}

// A copy of `env` in which `provider` runs on the folder `dir`.
//
// For Claude Code, ~/.claude with CLAUDE_CONFIG_DIR set and ~/.claude with it
// unset are two setups: set, it reads <folder>/.claude.json and not
// ~/.claude.json (MCP servers, the account's email), and on macOS its sign-in
// has another Keychain name. So the default folder gets no variable, unless an
// env file names it: the env's own, or the office's when `env` is on another
// folder. Every Claude process on a chosen folder takes its env from here, so
// that conversations, schedule runs and the office sign-in share one setup.
export function withProviderFolder(
  provider: ProviderAccountProvider,
  env: Record<string, string | undefined>,
  dir: string,
): Record<string, string | undefined> {
  if (provider === "codex") return { ...env, CODEX_HOME: dir };
  const wanted = resolve(dir);
  const names = (value: string | undefined) =>
    !!value?.trim() && resolve(value.trim()) === wanted;
  if (names(env.CLAUDE_CONFIG_DIR)) return { ...env };
  // Where the CLI itself looks with no variable.
  const byDefault = resolve(env.HOME || hostForEnv(env).home(), ".claude");
  if (
    wanted !== byDefault ||
    (env.CLAUDE_CONFIG_DIR?.trim() && names(buildOfficeEnv().CLAUDE_CONFIG_DIR))
  )
    return { ...env, CLAUDE_CONFIG_DIR: dir };
  // A spread keeps the tag of a member's env.
  const unnamed = { ...env };
  delete unnamed.CLAUDE_CONFIG_DIR;
  return unnamed;
}

// The member office folder of an isolated member for `provider`, or null
// for a member without their own OS user (they use the office's folder).
export function memberOfficeFolder(
  userId: string | null | undefined,
  provider: AgentBackendType,
): string | null {
  if (!userId || !hasMemberOsUser(userId)) return null;
  const host = memberHostFor(userId);
  if (provider === "claude") return resolve(host.home(), ".claude");
  if (provider === "codex") return resolve(host.agentRoot(), "codex-home");
  return null;
}

// The isolated member and provider whose member office folder `dir` is, or
// null. Billing, the usage key and the sign-in label map such a folder to
// the office account. Members on one OS user share the folder (task
// 12c796b2): `userId` is the first of them, and the callers read only
// `provider`.
export function memberOfficeFolderOwner(
  dir: string,
): { userId: string; provider: OfficeLoginProvider } | null {
  const wanted = resolve(dir);
  for (const userId of memberOsUserIds())
    for (const provider of ["claude", "codex"] as const)
      if (memberOfficeFolder(userId, provider) === wanted)
        return { userId, provider };
  return null;
}
