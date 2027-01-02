import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { ProviderAccountProvider } from "../shared/types.ts";
import type { UserSkillRoot } from "./skills.ts";
import { personalProviderHome } from "./provider-homes.ts";
import { buildOfficeEnv } from "./env-loader.ts";
import { officeAgentHost } from "./agent-host.ts";
import { hostForEnv, isMemberEnv } from "./member-hosts.ts";

// The Claude and Codex homes of an engine started with `env`. With no env the
// engine inherits the host's base env, so CLAUDE_CONFIG_DIR or CODEX_HOME
// there wins over the box ~/.claude or ~/.codex.
// An isolated member's engine runs in their home; the office's in this
// box's.
function engineHome(env: object | undefined): string {
  return hostForEnv(env).home();
}

export function claudeConfigDirOf(
  env?: { [key: string]: string | undefined },
  home = engineHome(env),
): string {
  return (
    (env ?? officeAgentHost().baseEnv()).CLAUDE_CONFIG_DIR?.trim() ||
    join(home, ".claude")
  );
}

export function codexUserHomeOf(
  env?: { [key: string]: string | undefined },
  home = engineHome(env),
): string {
  return (
    (env ?? officeAgentHost().baseEnv()).CODEX_HOME?.trim() ||
    join(home, ".codex")
  );
}

// The folder in `home` whose skills every engine loads.
export function agentsHomeIn(home: string): string {
  return join(home, ".agents");
}

function officeEnvOrNull(): { [key: string]: string | undefined } | null {
  try {
    return buildOfficeEnv();
  } catch {
    return null;
  }
}

// The office's Claude root: CLAUDE_CONFIG_DIR from the office env, else the
// box ~/.claude. Skill discovery reads it as the Claude source root, member
// skill folders link its skills, and the skills page creates new skills in it,
// so a skill there reaches every engine with or without a personal account.
// Read on each call, so an office env edit takes effect without a restart.
export function officeClaudeSourceRoot(): string {
  return (
    officeEnvOrNull()?.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), ".claude")
  );
}

// The office's Codex root, by the same rule: CODEX_HOME from the office env,
// else the box ~/.codex.
export function officeCodexSourceRoot(): string {
  return officeEnvOrNull()?.CODEX_HOME?.trim() || join(homedir(), ".codex");
}

export function providerUserSkillRoots(
  provider: ProviderAccountProvider,
  userId: string | null | undefined,
  effectiveRoot: string,
  sourceRoot = join(homedir(), provider === "claude" ? ".claude" : ".codex"),
  personalRoot = userId ? personalProviderHome(userId, provider) : null,
): UserSkillRoot[] {
  const includeCommands = provider === "claude";
  const roots = [{ root: effectiveRoot, includeCommands }];
  if (
    userId &&
    personalRoot &&
    resolve(effectiveRoot) === resolve(personalRoot) &&
    resolve(sourceRoot) !== resolve(personalRoot)
  ) {
    roots.push({ root: sourceRoot, includeCommands });
  }
  return roots;
}

export function agentUserSkillRoots(
  agentType: "claude" | "codex" | "opencode",
  userId: string | null | undefined,
  env: { [key: string]: string | undefined } | undefined,
  claudeSourceRoot = join(homedir(), ".claude"),
  codexSourceRoot = join(homedir(), ".codex"),
  personalClaudeRoot = userId ? personalProviderHome(userId, "claude") : null,
  personalCodexRoot = userId ? personalProviderHome(userId, "codex") : null,
): UserSkillRoot[] {
  // Every backend sees the same user skills from every source (Nil's
  // backend-independence rule, 2026-09-13): the agent's own provider roots
  // first, then ~/.agents/skills (Codex and OpenCode read it themselves),
  // then the other provider's. The own provider's effective root comes
  // from the launch env; the other provider's defaults to the member's
  // personal home when there is one, so its box root joins too.
  // A Claude agent's env with no CLAUDE_CONFIG_DIR runs on ~/.claude, also
  // when the office's own root is elsewhere (withProviderFolder).
  const claudeRoot =
    agentType === "claude" && env
      ? claudeConfigDirOf(env)
      : env?.CLAUDE_CONFIG_DIR ||
        (agentType !== "codex"
          ? claudeSourceRoot
          : (personalClaudeRoot ?? claudeSourceRoot));
  const claudeRoots = providerUserSkillRoots(
    "claude",
    userId,
    claudeRoot,
    claudeSourceRoot,
    personalClaudeRoot,
  );
  const codexRoot =
    env?.CODEX_HOME ||
    (agentType === "codex"
      ? codexSourceRoot
      : (personalCodexRoot ?? codexSourceRoot));
  const codexRoots = providerUserSkillRoots(
    "codex",
    userId,
    codexRoot,
    codexSourceRoot,
    personalCodexRoot,
  );
  // The HOME the engine process gets: a member with no env file runs on the
  // host's base env (os.homedir() does not follow a HOME change).
  const home = (env ?? officeAgentHost().baseEnv()).HOME || homedir();
  const agentsRoot = { root: agentsHomeIn(home), includeCommands: false };
  const roots =
    agentType === "codex"
      ? [...codexRoots, agentsRoot, ...claudeRoots]
      : [...claudeRoots, agentsRoot, ...codexRoots];
  const unique: UserSkillRoot[] = [];
  for (const source of roots) {
    const existing = unique.find(
      (candidate) => resolve(candidate.root) === resolve(source.root),
    );
    if (!existing) unique.push(source);
    else existing.includeCommands ||= source.includeCommands;
  }
  return unique;
}

// An isolated member's user roots: their own homes only (part 2d-iii-a).
// Their ~/.claude and ~/.codex stand in for the box roots, so no office
// root joins; STATE_ROOT/skills is not a root (userSkillFolders adds it,
// and no member path calls that). Strings only: the office never stats or
// reads them; the member's runner does. Empty without a member env or while
// their host has no home (not ready).
export function memberUserSkillRoots(
  agentType: "claude" | "codex" | "opencode",
  userId: string,
  env: { [key: string]: string | undefined } | undefined,
): UserSkillRoot[] {
  if (!env || !isMemberEnv(env)) return [];
  let home: string;
  try {
    home = hostForEnv(env).home();
  } catch {
    return [];
  }
  return agentUserSkillRoots(
    agentType,
    userId,
    env,
    join(home, ".claude"),
    join(home, ".codex"),
  );
}
