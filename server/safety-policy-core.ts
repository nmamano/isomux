/**
 * The safety policy's decisions and paths: the decision and action types,
 * deny and allow, the state root, and how a tool's path resolves against the
 * agent's working directory. The entry point is safety-policy.ts.
 */

import { type AgentAccess } from "../shared/agent-access.ts";
import { readFileSync } from "fs";
import { homedir } from "os";
import { isAbsolute, join, posix, resolve } from "path";
import { STATE_ROOT } from "./config.ts";
import { officeUnitFromCgroup, unitPrefixFor } from "./office-units.ts";
import { AGENT_ROOT, AGENT_ROOT_IS_DEFAULT } from "./split/roots.ts";
import { CLAUDE_ENV_DIR } from "./backends/claude/engine-env.ts";

// The write-protection root follows the active state root, so a test that
// redirects ISOMUX_HOME protects its temp dir rather than the real one.
// NOTE: the literal "~/.isomux" patterns in the command-text checks below are
// deliberately NOT derived from this - they match what an agent literally
// typed, not resolved app state. Do not replace those literals with STATE_ROOT.
export const ISOMUX_DIR = STATE_ROOT;

/** The office's secret store. */
export const SECRET_STORE_DIR = join(ISOMUX_DIR, "secrets");

// Variables Isomux sets to paths at or below the state root. A shell write
// target that names one is a write to office state, whatever its value.
export const STATE_PATH_VARIABLES: readonly string[] = [
  "CLAUDE_CONFIG_DIR",
  "CLAUDE_ENV_FILE",
  "CODEX_HOME",
  "ISOMUX_HOME",
  "SSL_CERT_FILE",
  "NODE_EXTRA_CA_CERTS",
  "CODEX_CA_CERTIFICATE",
  "REQUESTS_CA_BUNDLE",
  "CURL_CA_BUNDLE",
  "GIT_SSL_CAINFO",
  "CARGO_HTTP_CAINFO",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "XDG_CACHE_HOME",
];

// Variables Isomux sets under the state root for one engine only, which the
// hook does not treat as state paths, with the reason. The policy context
// gives their values (shellHome, shellTmpDir), so a target resolves through
// them like any path.
export const STATE_PATH_EXCLUSIONS: Readonly<Record<string, string>> = {
  HOME:
    "The OpenCode server runs with a profile home; agent shells on every " +
    "engine get the real home, and agents write there all the time.",
  TMPDIR:
    "Agent shells on every engine get the real one, and agents write " +
    "their scratch files there.",
};

export type PolicyDecision =
  | { decision: "allow" }
  | {
      decision: "deny";
      reason: string;
      /** A shell refusal's fixed line: the command rewritten so that the
       *  check allows it, which the reason shows. Set only when the check
       *  allowed it (task fbfeac7f). */
      fix?: string;
    };

// The reason of a call an engine's hook refuses because its check failed: a
// hook that cannot check a call never lets it run.
export const CHECK_FAILED =
  "Isomux could not check this tool call, so it did not run.";

export type ProposedAction =
  | { kind: "shell"; command: unknown }
  | { kind: "read-files"; toolName: string; input: unknown }
  | { kind: "write-files"; toolName: string; input: unknown }
  | { kind: "read-and-write-files"; toolName: string; input: unknown }
  | { kind: "patch-files"; toolName: string; patch: unknown }
  | { kind: "uncovered-tool"; toolName: string; input: unknown };

// codexHome is the CODEX_HOME the agent runs with; its auth.json is a login
// even when the directory name matches none of the known shapes. shellHome
// and shellTmpDir are the HOME and TMPDIR the agent's shell runs with when
// they can differ from the hook's own (the OpenCode safety plugin runs in a
// server with the profile's).
export type PolicyContext = {
  cwd?: unknown;
  codexHome?: string | null;
  shellHome?: string | null;
  shellTmpDir?: string | null;
  // The office's own systemd user unit (office-units.ts). Undefined: read
  // from /proc/self/cgroup once. A test seam.
  officeUnit?: string | null;
  // An agent below standard: its file tools stay inside its folder.
  confine?: FolderConfinement;
};

// The folder an agent below standard may use. folder: the agent's folder at
// the folder and web stops; null at chat and office, which have no file
// tools. Reads resolve symlinks and stay inside the folder; writes refuse any
// symlink on the way and the engine and repository config at any depth; no
// shell.
export interface FolderConfinement {
  access: AgentAccess;
  folder: string | null;
  // OpenCode: the exact tool names the session allows (the session rules,
  // openCodeAllowedTools). Absent: Claude's list for the stop.
  tools?: readonly string[];
}

const ALLOW: PolicyDecision = Object.freeze({ decision: "allow" });

export function deny(reason: string): PolicyDecision {
  return { decision: "deny", reason };
}

export function allow(): PolicyDecision {
  return ALLOW;
}

/** A line past a cap of the check (the find, xargs or walk budget, the
 *  payload budget or the nesting depth): no check sees every command it
 *  may run. Each cap is per tool call, so the fix is separate calls. */
export function denyPastCap(): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: This command is too long, or has too many nested levels, for Isomux to check every command it can run.\n\n` +
      `Run it as several shorter commands, one per tool call.`,
  );
}

// The way to the member a shell refusal names. "ask": an ask that holds the
// command, which the member runs with one tap (task 0faacc4e). "none": the
// reason says it, as for a read of secrets, whose output a run would give to
// the agent.
type MemberRoute = "ask" | "none";

export function denyMessage(
  reason: string,
  command: string,
  route: MemberRoute = "ask",
  note?: string,
): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: ${reason}\n\n` +
      `Command: ${command}` +
      (note ? `\n\n${note}` : "") +
      (route === "ask"
        ? `\n\nIf this command is truly needed, open an ask with it in ` +
          `\`commands\`: the member can run it with one tap.`
        : ""),
  );
}

export function policyCwd(value: unknown): string | null {
  if (typeof value !== "string" || !value || !isAbsolute(value)) return null;
  return resolve(value);
}

/**
 * Resolve ~ and absolute paths without cwd; relative paths require agent cwd.
 * home is what ~ expands to; a literal ~/.isomux is office state whatever it is.
 */
export function resolvePath(
  filePath: string,
  cwd: unknown,
  home: string = homedir(),
): string | null {
  if (filePath === "~" || filePath.startsWith("~/")) {
    // bash keeps each / of ~//x: the rest is below home all the same.
    // The rest is normalized first: ~/./.isomux is ~/.isomux.
    const rest = posix
      .normalize(filePath.slice(1).replace(/^\/+/, "") || ".")
      .replace(/^\.(?:\/|$)/, "");
    if (rest === ".isomux" || rest.startsWith(".isomux/"))
      return resolve(ISOMUX_DIR, `./${rest.slice(".isomux".length)}`);
    return resolve(home, `./${rest}`);
  }
  const base = isAbsolute(filePath) ? "/" : policyCwd(cwd);
  if (!base) return null;
  const resolvedPath = resolve(base, filePath);
  // The .isomux in a home folder is the state root, as ~/.isomux is: a
  // value with ~ expanded inside a word ($x/..$HOME/.isomux) reaches it.
  for (const literalStateRoot of new Set([
    resolve(homedir(), ".isomux"),
    resolve(home, ".isomux"),
  ]))
    if (isAtOrBelow(resolvedPath, literalStateRoot))
      return resolve(
        ISOMUX_DIR,
        resolvedPath.slice(literalStateRoot.length + 1),
      );
  return resolvedPath;
}

export function isAtOrBelow(filePath: string, root: string): boolean {
  return filePath === root || filePath.startsWith(root + "/");
}

/** Whether a tree holds the secret store. */
export function searchReachesSecretStore(root: string, cwd: unknown): boolean {
  const resolved = resolvePath(root, cwd);
  return resolved !== null && isAtOrBelow(SECRET_STORE_DIR, resolved);
}

// The Claude env files of the agents' sessions (task 2abdc171): the CLI
// runs one before each Bash command, so a write to it is code ahead of every
// later command. They count as office state: in the office's agent space,
// and in a member's (<their home>/.isomux-agent, whose home the hook does
// not know).
const OFFICE_CLAUDE_ENV_DIR = join(AGENT_ROOT, CLAUDE_ENV_DIR);
// agent-host.ts MEMBER_AGENT_DIR; not imported, as the engine hook bundles
// this module.
const MEMBER_CLAUDE_ENV_DIR = new RegExp(
  `/\\.isomux-agent/${CLAUDE_ENV_DIR}(?:/|$)`,
);

export function isAtOrBelowStateRoot(filePath: string): boolean {
  return (
    isAtOrBelow(filePath, ISOMUX_DIR) ||
    isAtOrBelow(filePath, OFFICE_CLAUDE_ENV_DIR) ||
    MEMBER_CLAUDE_ENV_DIR.test(filePath)
  );
}

// The systemd user units the office owns (office-units.ts): an app reads its
// proxy secret and its vault secrets from its environment, so a unit file or
// a drop-in that applies to one, or a change to the user manager's
// environment, would hand them to an agent at the next start. Accident
// protection at the safety-hook level, not a boundary.
export type OfficeUnits = { appPrefix: string; officeUnit: string | null };

const APP_UNIT_PREFIX = unitPrefixFor(AGENT_ROOT, AGENT_ROOT_IS_DEFAULT);

let cgroupOfficeUnit: string | null | undefined;

function officeUnits(context: PolicyContext): OfficeUnits {
  let officeUnit = context.officeUnit;
  if (officeUnit === undefined) {
    if (cgroupOfficeUnit === undefined) {
      try {
        cgroupOfficeUnit = officeUnitFromCgroup(
          readFileSync("/proc/self/cgroup", "utf8"),
        );
      } catch {
        cgroupOfficeUnit = null;
      }
    }
    officeUnit = cgroupOfficeUnit;
  }
  return { appPrefix: APP_UNIT_PREFIX, officeUnit };
}

/**
 * The shell an action runs in. home is where its ~ starts, tmpDir its TMPDIR
 * when the context gives one. units names the systemd units the office owns.
 */
export type AgentShell = {
  home: string;
  tmpDir: string | null;
  units: OfficeUnits;
};

export function agentShell(context: PolicyContext): AgentShell {
  const folder = (value: string | null | undefined): string | null => {
    const trimmed = value?.trim();
    return trimmed && isAbsolute(trimmed) ? resolve(trimmed) : null;
  };
  return {
    home: folder(context.shellHome) ?? homedir(),
    tmpDir: folder(context.shellTmpDir),
    units: officeUnits(context),
  };
}
