/**
 * Provider-neutral safety policy for isomux agents.
 *
 * Evaluates provider-neutral proposed actions. Eight concerns:
 *
 *   1. Git safety - block destructive git commands (checkout --, reset --hard, etc.)
 *   2. Filesystem safety - block rm -rf and similar
 *   3. Isomux config protection - block all writes to ~/.isomux/
 *   4. Secrets protection - block reads of .env, private keys, credentials, etc.
 *   5. Network safety - block recognized outbound tunnel launch commands
 *   6. Process safety - block killing processes by name pattern (pkill/killall)
 *   7. Admin socket - block using admin.sock, which mints owner sign-in links
 *   8. Process environments - block reads of another process's environment
 *
 * Read operations on ~/.isomux/ are always allowed (agents need discovery/logs).
 */

import {
  claudeToolsForStop,
  stopHasPack,
  type AgentAccess,
} from "../shared/agent-access.ts";
import { lstatSync, readFileSync, realpathSync } from "fs";
import { homedir, userInfo } from "os";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  normalize,
  relative,
  resolve,
  sep,
} from "path";
import {
  codexLoginFile,
  isBackendCredentialPath,
} from "./backend-credential-paths.ts";
import {
  isCredentialStorePath,
  realOrNearest,
} from "./credential-store-paths.ts";
import { STATE_ROOT } from "./config.ts";
import {
  isProtectedUnitEntry,
  officeUnitFromCgroup,
  unitPrefixFor,
} from "./office-units.ts";
import { awkProgramEffects } from "./awk-script.ts";
import { CURL_LONG_OPTIONS, CURL_VALUE_OPTIONS } from "./curl-options.ts";
import {
  GIT_GRAMMARS,
  gitOptions,
  isPathspecOperand,
  RM_LONG_OPTIONS,
} from "./git-options.ts";
import { longReadings } from "./getopt.ts";
import {
  COMMAND_KEYWORDS,
  SHELL_COMMANDS,
  SHELL_SPEC,
  WRAPPERS,
  type WrapperSpec,
} from "./shell-wrappers.ts";
import {
  longOptions,
  SED_LONG_OPTIONS,
  sedScriptEffects,
  sedScriptParts,
  type SedHole,
} from "./sed-script.ts";
import { AGENT_ROOT, AGENT_ROOT_IS_DEFAULT } from "./split/roots.ts";

// The write-protection root follows the active state root, so a test that
// redirects ISOMUX_HOME protects its temp dir rather than the real one.
// NOTE: the literal "~/.isomux" patterns in the command-text checks below are
// deliberately NOT derived from this - they match what an agent literally
// typed, not resolved app state. Do not replace those literals with STATE_ROOT.
const ISOMUX_DIR = STATE_ROOT;

// Variables Isomux sets to paths at or below the state root. A shell write
// target that names one is a write to office state, whatever its value.
export const STATE_PATH_VARIABLES: readonly string[] = [
  "CLAUDE_CONFIG_DIR",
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

// Variables that name a file a program writes: a key log, a history, a
// trace, an index, or a config file a subcommand changes. A folder a program
// writes below is not in this class. Each value a line gives one of these to
// a command is a write target of that command, and a value the hook does not
// know passes. "absolute": the program writes only an absolute value (git
// writes 1, 2 and true to stderr). "list": a colon list of files.
// "rehash": a colon list of directories that only rehash and c_rehash with
// no directory operand write names in (every TLS client reads it).
const FILE_WRITE_VARIABLES: Readonly<
  Record<string, "any" | "absolute" | "list" | "rehash">
> = {
  SSLKEYLOGFILE: "any",
  HISTFILE: "any",
  LESSHISTFILE: "any",
  GIT_INDEX_FILE: "any",
  LD_DEBUG_OUTPUT: "any",
  NODE_REPL_HISTORY: "any",
  PYTHON_HISTORY: "any",
  PSQL_HISTORY: "any",
  MYSQL_HISTFILE: "any",
  SQLITE_HISTORY: "any",
  REDISCLI_HISTFILE: "any",
  GDBHISTFILE: "any",
  CCACHE_LOGFILE: "any",
  GIT_CONFIG_GLOBAL: "any",
  GIT_CONFIG_SYSTEM: "any",
  GIT_CONFIG: "any",
  AWS_CONFIG_FILE: "any",
  AWS_SHARED_CREDENTIALS_FILE: "any",
  KUBECONFIG: "list",
  GIT_TRACE: "absolute",
  GIT_TRACE2: "absolute",
  GIT_TRACE2_EVENT: "absolute",
  GIT_TRACE2_PERF: "absolute",
  GIT_TRACE_PACKET: "absolute",
  GIT_TRACE_PACK_ACCESS: "absolute",
  GIT_TRACE_PERFORMANCE: "absolute",
  GIT_TRACE_SETUP: "absolute",
  GIT_TRACE_SHALLOW: "absolute",
  GIT_TRACE_CURL: "absolute",
  GIT_TRACE_REFS: "absolute",
  GIT_TRACE_FSMONITOR: "absolute",
  SSL_CERT_DIR: "rehash",
};

// The NAME=value assignments of a listed name a word passes to a command, as
// the name and the value's offsets in the word: NAME=value as env and sudo
// take it, and systemd-run's -E NAME=value, -ENAME=value, --setenv=NAME=value
// and -p Environment=NAME=value ... (several, split on spaces).
function passedAssignments(
  text: string,
): { name: string; start: number; end: number }[] {
  const option =
    /^(?:--setenv=|-E|(?:--property=|-p)?Environment=)/.exec(text)?.[0] ?? "";
  const found: { name: string; start: number; end: number }[] = [];
  const parts = option.endsWith("Environment=")
    ? text.slice(option.length).matchAll(/\S+/g)
    : [Object.assign([text.slice(option.length)], { index: 0 })];
  for (const part of parts) {
    const match = ASSIGNMENT.exec(part[0]);
    if (!match || !Object.hasOwn(FILE_WRITE_VARIABLES, match[1])) continue;
    const at = option.length + part.index;
    found.push({
      name: match[1],
      start: at + match[0].length,
      end: at + part[0].length,
    });
  }
  return found;
}

/** The files a value of `name` makes a program write, as written. */
function fileWriteValues(
  name: string,
  text: string,
  command?: EffectiveCommand,
): string[] {
  if (!Object.hasOwn(FILE_WRITE_VARIABLES, name)) return [];
  const rule = FILE_WRITE_VARIABLES[name];
  if (rule === "rehash")
    return command && rehashesCertDirectories(command)
      ? text
          .split(":")
          .filter((part) => part !== "")
          .map((part) => `${part}/*`)
      : [];
  // bash expands a ~ after each : of an assignment too.
  const parts = rule === "list" ? text.split(":") : [text];
  return parts.filter(
    (part) => part !== "" && (rule !== "absolute" || /^[/~]/.test(part)),
  );
}

export type PolicyDecision =
  { decision: "allow" } | { decision: "deny"; reason: string };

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

// Names that configure an engine, a repository or a shell when they sit in a
// folder: a write never reaches them, at any depth. Held in the form
// confinedName gives.
const CONFINED_WRITE_DENY: ReadonlySet<string> = new Set(
  [
    ".claude",
    ".codex",
    ".opencode",
    ".agents",
    ".git",
    ".vscode",
    ".mcp.json",
    "opencode.json",
    "opencode.jsonc",
    "CLAUDE.md",
    "CLAUDE.local.md",
    "AGENTS.md",
    "AGENTS.override.md",
    ".envrc",
  ].map(confinedName),
);

// A path part as a case-insensitive file system (macOS) matches it: without
// the code points HFS+ ignores in names, and case folded. Upper then lower
// case also folds the long s and the Kelvin sign to ASCII.
function confinedName(part: string): string {
  return part
    .replace(/[\u200C-\u200F\u202A-\u202E\u206A-\u206F\uFEFF]/g, "")
    .toUpperCase()
    .toLowerCase();
}

const OFFICE_MCP_TOOL_PREFIX = "mcp__isomux__";

// The decision for `action` under `confine`, before the ordinary checks. A
// tool off the stop's list is denied, whatever else lets it through.
export function checkConfinedAction(
  action: ProposedAction,
  confine: FolderConfinement,
): PolicyDecision {
  const toolName = action.kind === "shell" ? "Bash" : action.toolName;
  // OpenCode's names are lower case; its adapter keeps Claude's case for
  // the policy's tool entries (Grep, Glob).
  const listed = confine.tools
    ? confine.tools.includes(toolName.toLowerCase())
    : toolName.startsWith(OFFICE_MCP_TOOL_PREFIX)
      ? stopHasPack(confine.access)
      : (claudeToolsForStop(confine.access) ?? []).includes(toolName);
  if (!listed)
    return deny(
      `${toolName} is not available to this agent. Use the tools you have.`,
    );
  switch (action.kind) {
    case "uncovered-tool":
      return allow();
    case "shell":
      return deny(`${toolName} is not available to this agent.`);
    case "patch-files":
      return confine.tools
        ? confinedPatch(toolName, action.patch, confine.folder)
        : deny(`${toolName} is not available to this agent.`);
    case "read-files":
      return confinedRead(action.toolName, action.input, confine.folder);
    case "write-files":
    case "read-and-write-files":
      return confinedWrite(action.toolName, action.input, confine.folder);
  }
}

function outsideFolder(toolName: string): PolicyDecision {
  return deny(`${toolName} reaches only files inside your folder.`);
}

// The real path of `path`, or of its nearest existing ancestor with the rest
// appended, so a missing file is judged by the folder it would be in.
function realPathOrAncestor(path: string): string {
  let current = path;
  const rest: string[] = [];
  for (;;) {
    try {
      return join(realpathSync(current), ...rest.reverse());
    } catch {
      const parent = dirname(current);
      if (parent === current) return path;
      rest.push(basename(current));
      current = parent;
    }
  }
}

function within(child: string, parent: string): boolean {
  return (
    child === parent ||
    child.startsWith(parent.endsWith(sep) ? parent : parent + sep)
  );
}

function stringField(input: unknown, key: string): string | undefined {
  const value = (input as Record<string, unknown> | null)?.[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

// The fixed directory before the first glob character of an absolute
// pattern.
function globPrefix(pattern: string): string {
  const parts = pattern.split("/");
  const fixed: string[] = [];
  for (const part of parts) {
    if (/[*?[\]{}]/.test(part)) break;
    fixed.push(part);
  }
  return fixed.join("/") || "/";
}

function confinedRead(
  toolName: string,
  input: unknown,
  folder: string | null,
): PolicyDecision {
  if (folder === null) return outsideFolder(toolName);
  const realFolder = realPathOrAncestor(resolve(folder));
  const paths: string[] = [];
  for (const key of ["file_path", "notebook_path", "path"]) {
    const value = stringField(input, key);
    if (value) paths.push(value);
  }
  // Glob's pattern, and Grep's file pattern, which OpenCode's grep names
  // include and its adapter passes as glob.
  const pattern =
    toolName === "Glob"
      ? stringField(input, "pattern")
      : toolName === "Grep"
        ? stringField(input, "glob")
        : undefined;
  if (pattern) {
    // Glob expands braces, so "{..,sub}" goes up and "{/etc,sub}" is an
    // absolute path: any ".." and any brace alternative that starts at a
    // root or at home is denied.
    if (pattern.includes("..") || /(^~)|([{,]\s*[/\\~])/.test(pattern))
      return outsideFolder(toolName);
    if (isAbsolute(pattern)) paths.push(globPrefix(pattern));
  }
  for (const path of paths) {
    if (path.startsWith("~")) return outsideFolder(toolName);
    if (!within(realPathOrAncestor(resolve(folder, path)), realFolder))
      return outsideFolder(toolName);
  }
  return allow();
}

function confinedWrite(
  toolName: string,
  input: unknown,
  folder: string | null,
): PolicyDecision {
  if (folder === null) return outsideFolder(toolName);
  const path =
    stringField(input, "file_path") ??
    stringField(input, "notebook_path") ??
    stringField(input, "path");
  if (!path || path.startsWith("~")) return outsideFolder(toolName);
  const given = resolve(folder);
  const realFolder = realPathOrAncestor(given);
  const target = resolve(folder, path);
  const rel = within(target, given)
    ? relative(given, target)
    : within(target, realFolder)
      ? relative(realFolder, target)
      : null;
  if (rel === null || rel === "") return outsideFolder(toolName);
  const parts = rel.split(sep);
  const settings = parts.find((part) =>
    CONFINED_WRITE_DENY.has(confinedName(part)),
  );
  if (settings !== undefined)
    return deny(
      `${toolName} may not write engine or repository settings (${settings}).`,
    );
  // No symlink on the way: each existing component is a real file or folder.
  let current = realFolder;
  for (const part of parts) {
    current = join(current, part);
    let stat;
    try {
      stat = lstatSync(current);
    } catch {
      break;
    }
    if (stat.isSymbolicLink())
      return deny(
        `${toolName} may not write through a symlink in your folder.`,
      );
  }
  return allow();
}

// A patch (OpenCode's patch, Codex's apply_patch envelope): every file it
// names, the target of a move included, under the folder write rule. A patch
// whose files cannot be read is denied.
function confinedPatch(
  toolName: string,
  patch: unknown,
  folder: string | null,
): PolicyDecision {
  const paths = extractApplyPatchPaths(patch);
  if (!paths || paths.length === 0) return outsideFolder(toolName);
  for (const path of paths) {
    const decision = confinedWrite(toolName, { file_path: path }, folder);
    if (decision.decision === "deny") return decision;
  }
  return allow();
}

const ALLOW: PolicyDecision = Object.freeze({ decision: "allow" });

function deny(reason: string): PolicyDecision {
  return { decision: "deny", reason };
}

function allow(): PolicyDecision {
  return ALLOW;
}

// The way to the member a shell refusal names. "ask": an ask that holds the
// command, which the member runs with one tap (task 0faacc4e). "none": the
// reason says it, as for a read of secrets, whose output a run would give to
// the agent.
type MemberRoute = "ask" | "none";

function denyMessage(
  reason: string,
  command: string,
  route: MemberRoute = "ask",
): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: ${reason}\n\n` +
      `Command: ${command}` +
      (route === "ask"
        ? `\n\nIf this command is truly needed, open an ask with it in ` +
          `\`commands\`: the member can run it with one tap.`
        : ""),
  );
}

// The root-or-home rm pattern. destructiveReason skips it when no operand is
// a root or home path, so a mixed temp line gets the generic rm reason.
const RM_ROOT_OR_HOME = /rm\s+-(?=[a-zA-Z]*[rR])(?=[a-zA-Z]*f)[a-zA-Z]*\s+[/~]/;

const DESTRUCTIVE_PATTERNS: [RegExp, string][] = [
  [
    /git\s+checkout\s+--\s+/,
    "git checkout -- discards uncommitted changes permanently. Use 'git stash' first.",
  ],
  [
    /git\s+checkout\s+(?!-b\b)(?!--orphan\b)[^\s]+\s+--\s+/,
    "git checkout <ref> -- <path> overwrites working tree. Use 'git stash' first.",
  ],
  [
    /git\s+restore\s+(?!--staged\b)(?!-S\b)/,
    "git restore discards uncommitted changes. Use 'git stash' or 'git diff' first.",
  ],
  [
    /git\s+restore\s+.*(?:--worktree|-W\b)/,
    "git restore --worktree/-W discards uncommitted changes permanently.",
  ],
  [
    /git\s+reset\s+--hard/,
    "git reset --hard destroys uncommitted changes. Use 'git stash' first.",
  ],
  [/git\s+reset\s+--merge/, "git reset --merge can lose uncommitted changes."],
  [
    /git\s+clean\s+-[a-z]*f/,
    "git clean -f removes untracked files permanently. Review with 'git clean -n' first.",
  ],
  // Force operations
  // Note: (?![-a-z]) ensures we only block bare --force, not --force-with-lease
  [
    /git\s+push\s+.*--force(?![-a-z])/,
    "Force push can destroy remote history. Use --force-with-lease if necessary.",
  ],
  [
    /git\s+push\s+.*-f\b/,
    "Force push (-f) can destroy remote history. Use --force-with-lease if necessary.",
  ],
  [
    /git\s+branch\s+-D\b/,
    "git branch -D force-deletes without merge check. Use -d for safety.",
  ],
  // 2. Filesystem safety - destructive rm commands
  // Note: [rR] because both -r and -R mean recursive in GNU coreutils
  // Specific root/home pattern MUST come before generic pattern
  [
    RM_ROOT_OR_HOME,
    "rm -rf on root or home paths is EXTREMELY DANGEROUS. This command will NOT be executed.",
  ],
  [
    /rm\s+-(?=[a-zA-Z]*[rR])(?=[a-zA-Z]*f)[a-zA-Z]*/,
    "rm -rf is destructive and requires human approval. Tell the member what you want to delete and why.",
  ],
  // Catch rm with separate -r and -f flags (e.g., rm -r -f, rm -f -r)
  [
    /rm\s+(-[a-zA-Z]+\s+)*-[rR]\s+(-[a-zA-Z]+\s+)*-f|rm\s+(-[a-zA-Z]+\s+)*-f\s+(-[a-zA-Z]+\s+)*-[rR]/,
    "rm with separate -r -f flags is destructive and requires human approval.",
  ],
  // Catch rm with long options (--recursive, --force)
  [
    /rm\s+.*--recursive.*--force|rm\s+.*--force.*--recursive/,
    "rm --recursive --force is destructive and requires human approval.",
  ],
  [
    /git\s+stash\s+drop/,
    "git stash drop permanently deletes stashed changes. List stashes first.",
  ],
  [
    /git\s+stash\s+clear/,
    "git stash clear permanently deletes ALL stashed changes.",
  ],
];

function normalizeAbsolutePaths(cmd: string): string {
  if (!cmd) return cmd;
  let result = cmd.replace(/^\/(?:[^\s/]*\/)*s?bin\/rm(?=\s|$)/, "rm");
  result = result.replace(/^\/(?:[^\s/]*\/)*s?bin\/git(?=\s|$)/, "git");
  return result;
}

// A heredoc body is data on a command's stdin, not command text, so nothing in
// it should ever be matched as a command. Getting that wrong is not theoretical:
// an agent sending a report with `jq -Rs '{text: .}' <<'EOF' … EOF | curl …`
// had it blocked as a write to ~/.isomux/, because the report's prose was read
// as commands.
//
// The shape that got through is the ordinary one: bash starts the body on the
// line AFTER the operator's line, so the operator can be followed by the rest
// of the pipeline. A regex that expects a newline right after the delimiter
// misses exactly that. Bodies are therefore found the way bash finds them -
// per line, with the delimiter matched on a line of its own.

/**
 * A heredoc opened on a line: `<<EOF`, `<<-EOF`, `<<'EOF'`, `<<"EOF"`, `<<\EOF`.
 * `expand` follows bash's rule - quoting any part of the delimiter makes the
 * body literal; an unquoted delimiter leaves substitutions in it live.
 */
/** One heredoc: its delimiter, and where its operator and delimiter word
 *  stand on the line, [start, end). */
type Heredoc = {
  delimiter: string;
  stripTabs: boolean;
  expand: boolean;
  start: number;
  end: number;
};

/**
 * Where the scan stands: `'…'`, `"…"`, `$'…'`, `$( … )`, a bare `( … )`,
 * `${ … }` or a backtick span. A `"` inside `$( … )` within `"…"` opens a new
 * string, so the scan keeps a stack of these, not one quote character.
 */
type ShellContext =
  "single" | "double" | "ansi" | "command" | "paren" | "brace" | "backtick";

/**
 * The heredocs opened on one line, in the order their bodies follow it, and
 * the contexts still open at its end. `open` is the stack the line starts in:
 * a string that spans lines (`python3 -c "…"`) leaves the next line inside it.
 *
 * Everything here exists to avoid a phantom: a `<<` read as an operator when
 * it is not one takes the lines below it out of view as though they were data.
 * So quotes are tracked across lines and through `"$( … )"`, `"${ … }"` and
 * backticks (`echo "$(echo "<<X")"`), a comment ends the scan, `<<<` is a
 * here-string with no body, and an arithmetic span is skipped whole because
 * `<<` inside it is a bit shift.
 *
 * A known fail-open limit: a case pattern's bare `)` inside `$( … )` closes
 * the substitution early, as matchClose does. In `"$(case a in a) …)"` a
 * later `"` is then read as the end of the outer string, and a `<<X` after it
 * opens a phantom heredoc that hides the lines below.
 */
function heredocsOpenedOn(
  line: string,
  open: readonly ShellContext[] = [],
): { docs: Heredoc[]; open: ShellContext[] } {
  const found: Heredoc[] = [];
  const stack = [...open];
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    const context = stack[stack.length - 1];
    if (context === "single") {
      if (ch === "'") stack.pop();
      i++;
      continue;
    }
    if (context === "ansi") {
      if (ch === "\\") i += 2;
      else {
        if (ch === "'") stack.pop();
        i++;
      }
      continue;
    }
    if (ch === "\\") {
      i += 2;
      continue;
    }
    // Arithmetic, where `<<` is a bit shift: `$((1 << 20))`, `$[1 << 20]`.
    // `$((a) && cat <<X)` is a command substitution.
    const arithmetic = arithmeticExpansion(line, i);
    if (arithmetic) {
      i = arithmetic.end + 1;
      continue;
    }
    if (ch === "$" && line[i + 1] === "(") {
      stack.push("command");
      i += 2;
      continue;
    }
    if (ch === "$" && line[i + 1] === "{") {
      stack.push("brace");
      i += 2;
      continue;
    }
    if (ch === "`") {
      if (context === "backtick") stack.pop();
      else stack.push("backtick");
      i++;
      continue;
    }
    if (context === "double") {
      if (ch === '"') stack.pop();
      i++;
      continue;
    }
    // Unquoted from here: the top level or inside a substitution.
    if (ch === "$" && line[i + 1] === "'") {
      stack.push("ansi");
      i += 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      stack.push(ch === "'" ? "single" : "double");
      i++;
      continue;
    }
    if (context === "brace") {
      // `${x#pat}` and `${x:-<<X}` hold an operator and a word, not a
      // comment or a heredoc.
      if (ch === "}") stack.pop();
      i++;
      continue;
    }
    if (ch === ")" && (context === "command" || context === "paren")) {
      stack.pop();
      i++;
      continue;
    }
    if (ch === "#" && (i === 0 || /[\s;&|()]/.test(line[i - 1]))) {
      break; // a comment: `# heredocs are written <<EOF` opens nothing
    }
    if (ch === "(" && arithmeticEnd(line, i) !== -1) {
      // Arithmetic in the bare `(( x << 2 ))` spelling. `((a) && cat <<X)`
      // is two subshells.
      i = arithmeticEnd(line, i) + 1;
      continue;
    }
    if (ch === "(") {
      stack.push("paren");
      i++;
      continue;
    }
    if (ch !== "<" || line[i + 1] !== "<") {
      i++;
      continue;
    }
    if (line[i + 2] === "<") {
      i += 3; // here-string: its word is data on the same line, not a body
      continue;
    }
    const start = i;
    i += 2;
    let stripTabs = false;
    if (line[i] === "-") {
      stripTabs = true;
      i++;
    }
    while (line[i] === " " || line[i] === "\t") i++;
    // The delimiter word, which may be quoted in whole or in part.
    let delimiter = "";
    let expand = true;
    let inner: string | null = null;
    while (i < line.length) {
      const c = line[i];
      if (inner) {
        if (c === inner) inner = null;
        else delimiter += c;
        i++;
        continue;
      }
      if (c === "'" || c === '"') {
        inner = c;
        expand = false;
        i++;
        continue;
      }
      if (c === "\\") {
        expand = false;
        if (i + 1 < line.length) delimiter += line[i + 1];
        i += 2;
        continue;
      }
      if (/[\s;&|<>()]/.test(c)) break;
      delimiter += c;
      i++;
    }
    if (delimiter) found.push({ delimiter, stripTabs, expand, start, end: i });
  }
  return { docs: found, open: stack };
}

/**
 * The command substitutions inside a string - the only part of an unquoted
 * heredoc body that still runs. `matchClose` lives with the command parser
 * below; the two share the same idea of where a `$( … )` ends.
 *
 * A backslash escapes `$`, a backtick, and itself in an unquoted body, so
 * `\$(pkill …)` is text an agent is quoting, not a command. `\\`
 * consumes itself and leaves the substitution after it live.
 */
function extractSubstitutions(text: string, prefix = ""): string {
  const parts: string[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\\") {
      i++; // whatever follows is literal
      continue;
    }
    if (text[i] === "$" && text[i + 1] === "(") {
      const end = expansionEnd(text, i + 1, false);
      parts.push(text.slice(i, end + 1));
      i = end;
    } else if (text[i] === "$" && text[i + 1] === "[") {
      // $[ ] is arithmetic, like $(( )): a subscript in it expands.
      const end = matchClose(text, i + 1, "word");
      parts.push(text.slice(i, end + 1));
      i = end;
    } else if (text[i] === "$" && text[i + 1] === "{") {
      // A ${NAME@P} reference expands its value as a prompt (linePayloads),
      // and ${N:=w} sets a name; the scan goes on inside it, for a $( ) or
      // another reference in an operator word.
      const reference = referenceAt(text, i);
      if (
        reference &&
        (PROMPT_REFERENCE.test(reference) || assignsDefault(reference))
      )
        parts.push(reference);
    } else if (text[i] === "`") {
      const end = text.indexOf("`", i + 1);
      const stop = end === -1 ? text.length - 1 : end;
      parts.push(text.slice(i, stop + 1));
      i = stop;
    }
  }
  return parts.map((part) => prefix + part).join("\n");
}

/**
 * Turn every heredoc into a here-string (`<<< 'body'`), keeping the command
 * lines around it, so the body is one word of stdin text on the command it
 * feeds (task e2daebfa): data for most commands, and the script for a shell
 * that reads stdin (commandPayloads).
 *
 * A quoted delimiter (`<<'EOF'`) makes the body wholly literal. An unquoted
 * one (`<<EOF`) still expands the body, so `$(pkill …)` inside it really
 * does run - those substitutions are also kept as a line of their own.
 *
 * A body with no terminator ends at the end of the input, which is what bash
 * does: it warns, closes the heredoc there, and runs the command anyway. The
 * lines below an unterminated `<<` are body, never commands, so keeping them
 * would only invent denials. Not opening a phantom heredoc in the first place
 * is `heredocsOpenedOn`'s job.
 */
function stripHeredocBodies(cmd: string): string {
  if (!cmd.includes("<<")) return cmd;
  const lines = cmd.split("\n");
  const kept: string[] = [];
  let open: ShellContext[] = [];
  for (let i = 0; i < lines.length; i++) {
    const opened = heredocsOpenedOn(lines[i], open);
    open = opened.open;
    const bodies: string[] = [];
    const live: string[] = [];
    let next = i;
    let unterminated = false;
    for (const doc of opened.docs) {
      let end = -1;
      for (let j = next + 1; j < lines.length; j++) {
        const line = doc.stripTabs ? lines[j].replace(/^\t+/, "") : lines[j];
        if (line === doc.delimiter) {
          end = j;
          break;
        }
      }
      const bodyEnd = end === -1 ? lines.length : end;
      const body = lines
        .slice(next + 1, bodyEnd)
        .map((line) => (doc.stripTabs ? line.replace(/^\t+/, "") : line));
      bodies.push(body.length ? `${body.join("\n")}\n` : "");
      if (doc.expand) {
        // Each as an argument of `:`, not as a command name: the body's
        // text runs no command of its own (collectVariables reads a command
        // name with an expansion as a possible setter).
        const substitutions = extractSubstitutions(body.join("\n"), ": ");
        if (substitutions) live.push(substitutions);
      }
      next = bodyEnd; // body and terminator both drop out
      if (end === -1) {
        unterminated = true;
        break; // nothing after an unterminated body
      }
    }
    let line = lines[i];
    for (let k = bodies.length - 1; k >= 0; k--) {
      const doc = opened.docs[k];
      const quoted = `'${bodies[k].replaceAll("'", "'\\''")}'`;
      line = `${line.slice(0, doc.start)}<<< ${quoted} ${line.slice(doc.end)}`;
    }
    kept.push(line, ...live);
    i = next;
    if (unterminated) break;
  }
  return kept.join("\n");
}

// Copy-like commands: only the destination (copyOperands) is a write target.
// Reading from ~/.isomux/ via these is fine; only writing to it should be
// blocked. A source that is a sensitive file is a read of it, as `cat` is.
const COPY_COMMANDS = ["cp", "rsync", "scp", "install"];

// Per command, the flags that take the next word as their value, so the value
// is not taken for a source. A flag in no set takes nothing, which can only
// over-block. Optional-argument long options (`--backup`, `--preserve`) take
// a value only with `=`, so they stay out. mv and ln give a file a new name
// the way a copy does: their sources are reads too.
const SAME_NAME_FLAGS = ["-S", "--suffix", "-t", "--target-directory"];
const COPY_VALUE_FLAGS: Record<string, Set<string>> = {
  cp: new Set([...SAME_NAME_FLAGS, "--sparse", "--no-preserve"]),
  mv: new Set(SAME_NAME_FLAGS),
  ln: new Set(SAME_NAME_FLAGS),
  install: new Set([
    ...SAME_NAME_FLAGS,
    "-m",
    "--mode",
    "-o",
    "--owner",
    "-g",
    "--group",
    "--strip-program",
  ]),
  scp: new Set(["-c", "-F", "-i", "-J", "-l", "-o", "-P", "-S", "-D", "-X"]),
  rsync: new Set([
    "-e",
    "--rsh",
    "-f",
    "--filter",
    "-T",
    "--temp-dir",
    "-B",
    "--block-size",
    "-M",
    "--remote-option",
    "-@",
    "--modify-window",
    "--exclude",
    "--include",
    "--exclude-from",
    "--include-from",
    "--files-from",
    "--rsync-path",
    "--partial-dir",
    "--backup-dir",
    "--suffix",
    "--compare-dest",
    "--copy-dest",
    "--link-dest",
    "--chmod",
    "--chown",
    "--usermap",
    "--groupmap",
    "--port",
    "--password-file",
    "--log-file",
    "--log-file-format",
    "--out-format",
    "--bwlimit",
    "--timeout",
    "--contimeout",
    "--max-size",
    "--min-size",
    "--max-delete",
    "--info",
    "--debug",
    "--iconv",
    "--address",
    "--sockopts",
    "--outbuf",
    "--skip-compress",
    "--compress-level",
    "--compress-choice",
    "--checksum-choice",
    "--stop-after",
    "--stop-at",
    "--write-batch",
    "--only-write-batch",
    "--read-batch",
    "--max-alloc",
    "--copy-as",
    "--early-input",
    "--protocol",
    "--checksum-seed",
    "--stderr",
    "--cc",
    "--zc",
    "--zl",
  ]),
};
const TARGET_DIRECTORY_FLAGS = new Set(["-t", "--target-directory"]);

// GNU cp, mv, ln and install take any unambiguous prefix of a long option
// (`cp --targ=dir`), so a name is resolved against the full list of each
// (coreutils 9.4 `--help`). rsync and scp take no prefixes.
const GNU_LONG_OPTIONS: Record<string, string[]> = {
  cp: [
    "archive",
    "attributes-only",
    "backup",
    "context",
    "copy-contents",
    "debug",
    "dereference",
    "force",
    "help",
    "interactive",
    "link",
    "no-clobber",
    "no-dereference",
    "no-preserve",
    "no-target-directory",
    "one-file-system",
    "parents",
    "preserve",
    "recursive",
    "reflink",
    "remove-destination",
    "sparse",
    "strip-trailing-slashes",
    "suffix",
    "symbolic-link",
    "target-directory",
    "update",
    "verbose",
    "version",
  ],
  mv: [
    "backup",
    "context",
    "debug",
    "force",
    "help",
    "interactive",
    "no-clobber",
    "no-copy",
    "no-target-directory",
    "strip-trailing-slashes",
    "suffix",
    "target-directory",
    "update",
    "verbose",
    "version",
  ],
  ln: [
    "backup",
    "directory",
    "force",
    "help",
    "interactive",
    "logical",
    "no-dereference",
    "no-target-directory",
    "physical",
    "relative",
    "suffix",
    "symbolic",
    "target-directory",
    "verbose",
    "version",
  ],
  install: [
    "backup",
    "compare",
    "context",
    "debug",
    "directory",
    "group",
    "help",
    "mode",
    "no-target-directory",
    "owner",
    "preserve-context",
    "preserve-timestamps",
    "strip",
    "strip-program",
    "suffix",
    "target-directory",
    "verbose",
    "version",
  ],
};

/** The long option a word names: an exact name, else the one option it is a
 *  prefix of. An ambiguous or unknown prefix makes the program exit with an
 *  error, so it names nothing. */
function longOptionName(command: string, name: string): string | null {
  const options = GNU_LONG_OPTIONS[command];
  if (!options) return name;
  const bare = name.slice(2);
  if (options.includes(bare)) return name;
  const matches = options.filter((option) => option.startsWith(bare));
  return matches.length === 1 ? `--${matches[0]}` : null;
}

/** What one copy-like command reads and writes. Only `--` ends the options:
 *  these programs parse options after the shell removed the quotes, so
 *  `cp '-t' dir file` is a -t. An input redirection is read; an output
 *  redirection is neither (writeTargets adds it on its own). */
function copyOperands(command: EffectiveCommand): {
  sources: ShellWord[];
  destinations: ShellWord[];
} {
  const valueFlags = COPY_VALUE_FLAGS[command.name] ?? new Set<string>();
  const args = command.args;
  const inputs: ShellWord[] = [];
  const operands: ShellWord[] = [];
  let target: ShellWord | undefined;
  let directories = false;
  let endOfOptions = false;
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (word.redirect) {
      if (word.redirect === "input") inputs.push(word);
      continue;
    }
    const tok = word.text;
    if (endOfOptions || tok.length < 2 || !tok.startsWith("-")) {
      operands.push(word);
      continue;
    }
    if (tok === "--") {
      endOfOptions = true;
      continue;
    }
    if (tok.startsWith("--")) {
      const eq = tok.indexOf("=");
      const name = longOptionName(
        command.name,
        eq === -1 ? tok : tok.slice(0, eq),
      );
      if (name === null) continue;
      if (command.name === "install" && name === "--directory")
        directories = true;
      let value: ShellWord | undefined;
      if (eq !== -1) value = { ...word, text: tok.slice(eq + 1) };
      else if (valueFlags.has(name)) value = args[++i];
      if (value && TARGET_DIRECTORY_FLAGS.has(name)) target = value;
      continue;
    }
    // A cluster's first value letter takes the rest of it, or the next word.
    for (let j = 1; j < tok.length; j++) {
      const flag = `-${tok[j]}`;
      if (command.name === "install" && flag === "-d") directories = true;
      if (!valueFlags.has(flag)) continue;
      const attached = tok.slice(j + 1);
      const value = attached ? { ...word, text: attached } : args[++i];
      if (value && TARGET_DIRECTORY_FLAGS.has(flag)) target = value;
      break;
    }
  }
  // install -d creates every operand as a directory and reads nothing.
  if (directories) return { sources: inputs, destinations: operands };
  if (target)
    return { sources: [...inputs, ...operands], destinations: [target] };
  // With one operand ln links it into the cwd, so it is read; for the others
  // it stays the write target it always was.
  if (operands.length === 1 && command.name === "ln")
    return { sources: [...inputs, ...operands], destinations: [] };
  return {
    sources: [...inputs, ...operands.slice(0, -1)],
    destinations: operands.slice(-1),
  };
}

// scp and rsync send an operand to a remote host when it names one: a colon
// before the first slash, or a bracketed host (`[::1]:/x`, `u@[::1]:x`). The
// rule is the one both programs share (OpenSSH colon(), rsync
// parse_hostspec()): a leading colon, or a bracket in any other form, makes a
// local path. An expanded word is never remote: an expansion can hold a slash
// before the colon, or split the word into a local last operand.
const REMOTE_COPY_COMMANDS = ["scp", "rsync"];
const BRACKETED_HOST = /^(?:[^/[\]:]*@)?\[[^\]/]+\]:/;

function isRemoteOperand(command: string, word: ShellWord): boolean {
  if (!REMOTE_COPY_COMMANDS.includes(command)) return false;
  if (word.redirect || word.dynamic) return false;
  const text = word.text;
  const colon = text.indexOf(":");
  if (colon <= 0) return false;
  if (BRACKETED_HOST.test(text)) return true;
  const slash = text.indexOf("/");
  return (slash === -1 || colon < slash) && !/[[\]]/.test(text.slice(0, colon));
}

/** The path part of a remote operand: what follows its host part. */
function remotePath(text: string): string {
  const bracketed = BRACKETED_HOST.exec(text);
  return text.slice(bracketed ? bracketed[0].length : text.indexOf(":") + 1);
}

// Commands whose positional operands are write targets. Interpreters, text
// processors, dd and truncate need command-specific handling in writeTargets:
// their operands are programs, input files or option values, not destinations.
const WRITE_COMMANDS = [
  "cp",
  "mv",
  "rm",
  "mkdir",
  "rmdir",
  "touch",
  "chmod",
  "chown",
  "tee",
  "install",
  "rsync",
  "scp",
  "ln",
];

/** Exact basenames that are always sensitive */
const SENSITIVE_EXACT: Set<string> = new Set([
  ".env",
  ".netrc",
  ".pgpass",
  ".my.cnf",
  "credentials.json",
  "service-account.json",
  "service_account.json",
]);

/** SSH private key names, also for a glob prefix (id_*, id_ed*) */
const SSH_KEY_STEMS = ["id_rsa", "id_ed25519", "id_ecdsa", "id_dsa"];

/** Patterns matched against the basename */
const SENSITIVE_PATTERNS: RegExp[] = [
  /^\.env\./, // .env.local, .env.production, .env.development, etc.
  /\.pem$/, // TLS/SSH private keys
  /\.key$/, // private key files
  /\.p12$/, // PKCS#12 keystores
  /\.pfx$/, // PKCS#12 (Windows naming)
  /\.jks$/, // Java keystores
  // SSH private keys. The public half (id_ed25519.pub) holds no secret, so a
  // name that ends in .pub passes. The name is matched after the trailing-*
  // strip, and a name whose fixed part ends in .pub cannot select the private
  // key: id_ed25519.pub* passes, id_ed25519.p* and id_ed25519* do not.
  new RegExp(`^(?:${SSH_KEY_STEMS.join("|")})(?!.*\\.pub$)`),
];

/** Bash commands that read file contents. Every bare operand is a path. */
const FILE_READ_COMMANDS = [
  "cat",
  "head",
  "tail",
  "less",
  "more",
  "bat",
  "batcat",
  "strings",
  "xxd",
  "hexdump",
  "od",
  "base64",
  "nl",
  "tac",
  "cut",
  // Every operand counts, SQL included: a statement is never a sensitive name.
  "sqlite3",
];

// Per-command grammar for the Bash-side readers.
// `cat .env` is easy: every bare operand is a path. `grep`, `rg`, `sed` and
// `awk` are not - their FIRST bare operand is the pattern or the script, so the
// naive "check every non-flag word" rule denies `grep id_rsa ~/.ssh/config` for
// something the agent was searching FOR, not reading.
//
// Telling the two apart needs to know, per command, which flags eat the next
// token: `rg -r id_rsa KEY notes.txt` names no path at all (`-r` is rg's
// --replace), while `grep -r id_rsa notes.txt` does (grep's -r is boolean
// --recursive). The same letter, opposite arity, which is why this is keyed by
// command name - the same reasoning as WRAPPERS below.
//
// A flag in no set is UNKNOWN and treated as consuming NOTHING. That direction
// is deliberate: guessing "consumes a value" would step over a real path and
// miss a secret read, while guessing "stands alone" at worst checks a flag's
// value as if it were a path, which can only over-block.
type ReaderGrammar = {
  /** Flags that consume the next token as their value. */
  value: Set<string>;
  /** Value flags whose value names a file the command reads - a pattern file
   *  (`grep -f patterns`) or a file SELECTOR (`grep --include=.env`, which is
   *  the same request as naming the file, and the same thing isSensitiveFile
   *  already checks for the Grep tool's `glob` field). */
  pathValue: Set<string>;
  /** True when the first bare operand is a pattern/script rather than a path. */
  firstOperandIsPattern: boolean;
  /** Flags that SUPPLY the pattern/script, so every bare operand is a path. */
  patternFlags: Set<string>;
  /** pathValue flags whose value is a GLOB with rg's negation grammar, where a
   *  leading `!` means "exclude". Only these: everywhere else a leading `!` is
   *  an ordinary first character of a filename (`grep -f '!patterns.pem'`). */
  negatableGlobs: Set<string>;
  /** Every long option name of the program, for its prefixes (getopt.ts).
   *  Absent: the program reads only the full names. */
  long?: readonly string[];
};

function plainReader(): ReaderGrammar {
  // Deliberately empty flag sets: with no first-operand ambiguity to resolve,
  // every non-flag token is a path candidate, exactly as it was before this
  // table existed. A value that is not a path (`head -n 5 .env`: the `5`) gets
  // checked and simply isn't sensitive.
  return {
    value: new Set(),
    pathValue: new Set(),
    firstOperandIsPattern: false,
    patternFlags: new Set(),
    negatableGlobs: new Set(),
  };
}

const GREP_GRAMMAR: ReaderGrammar = {
  value: new Set([
    "-e",
    "--regexp",
    "-f",
    "--file",
    "-m",
    "--max-count",
    "-A",
    "--after-context",
    "-B",
    "--before-context",
    "-C",
    "--context",
    "-d",
    "--directories",
    "-D",
    "--devices",
    "--include",
    "--exclude",
    "--exclude-from",
    "--exclude-dir",
    "--label",
    "--binary-files",
    "--group-separator",
  ]),
  pathValue: new Set(["-f", "--file", "--exclude-from", "--include"]),
  firstOperandIsPattern: true,
  patternFlags: new Set(["-e", "--regexp", "-f", "--file"]),
  // grep's --include has no negation grammar; --exclude is the negative form
  // and is not a pathValue at all.
  negatableGlobs: new Set(),
  // GNU grep 3.11 --help.
  long: [
    "after-context",
    "basic-regexp",
    "before-context",
    "binary",
    "binary-files",
    "byte-offset",
    "color",
    "colour",
    "context",
    "count",
    "dereference-recursive",
    "devices",
    "directories",
    "exclude",
    "exclude-dir",
    "exclude-from",
    "extended-regexp",
    "file",
    "files-with-matches",
    "files-without-match",
    "fixed-strings",
    "group-separator",
    "help",
    "ignore-case",
    "include",
    "initial-tab",
    "invert-match",
    "label",
    "line-buffered",
    "line-number",
    "line-regexp",
    "max-count",
    "no-filename",
    "no-group-separator",
    "no-ignore-case",
    "no-messages",
    "null",
    "null-data",
    "only-matching",
    "perl-regexp",
    "quiet",
    "recursive",
    "regexp",
    "silent",
    "text",
    "version",
    "with-filename",
    "word-regexp",
  ],
};

const RG_GRAMMAR: ReaderGrammar = {
  value: new Set([
    "-e",
    "--regexp",
    "-f",
    "--file",
    "-g",
    "--glob",
    "--iglob",
    "-t",
    "--type",
    "-T",
    "--type-not",
    "--type-add",
    "-m",
    "--max-count",
    "-A",
    "--after-context",
    "-B",
    "--before-context",
    "-C",
    "--context",
    "-M",
    "--max-columns",
    // rg's -r is --replace and takes a value; grep's -r is boolean --recursive.
    "-r",
    "--replace",
    "-d",
    "--max-depth",
    "--max-filesize",
    "--ignore-file",
    "--path-separator",
    "--sort",
    "--sortr",
    "--pre",
    "--colors",
    "-j",
    "--threads",
    "-E",
    "--encoding",
    "--context-separator",
    "--field-match-separator",
  ]),
  pathValue: new Set([
    "-f",
    "--file",
    "--ignore-file",
    "-g",
    "--glob",
    "--iglob",
  ]),
  firstOperandIsPattern: true,
  patternFlags: new Set(["-e", "--regexp", "-f", "--file"]),
  negatableGlobs: new Set(["-g", "--glob", "--iglob"]),
};

const AG_GRAMMAR: ReaderGrammar = {
  value: new Set([
    "-A",
    "--after",
    "-B",
    "--before",
    "-C",
    "--context",
    "-m",
    "--max-count",
    "-G",
    "--file-search-regex",
    "--ignore",
    "--path-to-ignore",
    "--workers",
  ]),
  pathValue: new Set(["--path-to-ignore"]),
  firstOperandIsPattern: true,
  patternFlags: new Set(),
  negatableGlobs: new Set(),
  // ag 2.2 (getopt_long).
  long: [
    "ackmate",
    "after",
    "all-text",
    "all-types",
    "before",
    "break",
    "case-sensitive",
    "color",
    "color-line-number",
    "color-match",
    "color-path",
    "column",
    "context",
    "count",
    "debug",
    "depth",
    "file-search-regex",
    "filename",
    "filename-pattern",
    "files-with-matches",
    "files-without-matches",
    "fixed-strings",
    "follow",
    "group",
    "heading",
    "help",
    "hidden",
    "ignore",
    "ignore-case",
    "ignore-dir",
    "invert-match",
    "line-numbers",
    "list-file-types",
    "literal",
    "max-count",
    "multiline",
    "nobreak",
    "nocolor",
    "nofilename",
    "nogroup",
    "noheading",
    "nomultiline",
    "nopager",
    "norecurse",
    "one-device",
    "only-matching",
    "pager",
    "parallel",
    "passthrough",
    "passthru",
    "path-to-ignore",
    "print-long-lines",
    "print0",
    "recurse",
    "search-binary",
    "search-files",
    "search-zip",
    "silent",
    "skip-vcs-ignores",
    "smart-case",
    "stats",
    "unrestricted",
    "version",
    "vimgrep",
    "width",
    "word-regexp",
    "workers",
  ],
};

const SED_GRAMMAR: ReaderGrammar = {
  // `-i` takes an OPTIONAL suffix that GNU sed only accepts attached (`-i.bak`),
  // so on its own it consumes nothing and stays out of `value`.
  value: new Set(["-e", "--expression", "-f", "--file", "-l", "--line-length"]),
  pathValue: new Set(["-f", "--file"]),
  firstOperandIsPattern: true,
  patternFlags: new Set(["-e", "--expression", "-f", "--file"]),
  negatableGlobs: new Set(),
  long: SED_LONG_OPTIONS,
};

// GNU awk 5.2 --help.
const GAWK_LONG_OPTIONS = [
  "assign",
  "bignum",
  "characters-as-bytes",
  "copyright",
  "debug",
  "dump-variables",
  "exec",
  "field-separator",
  "file",
  "gen-pot",
  "help",
  "include",
  "lint",
  "lint-old",
  "load",
  "no-optimize",
  "non-decimal-data",
  "optimize",
  "posix",
  "pretty-print",
  "profile",
  "re-interval",
  "sandbox",
  "source",
  "trace",
  "traditional",
  "use-lc-numeric",
  "version",
];

const AWK_GRAMMAR: ReaderGrammar = {
  value: new Set([
    "-F",
    "--field-separator",
    "-v",
    "--assign",
    "-f",
    "--file",
    "--source",
    "-e",
    "--include",
    "-i",
    "-E",
    "--exec",
    "-l",
    "--load",
  ]),
  pathValue: new Set(["-f", "--file", "--include", "-i", "-E", "--exec"]),
  firstOperandIsPattern: true,
  patternFlags: new Set(["-f", "--file", "--source", "-e", "-E", "--exec"]),
  negatableGlobs: new Set(),
  long: GAWK_LONG_OPTIONS,
};

const READER_GRAMMAR: Record<string, ReaderGrammar> = {
  ...Object.fromEntries(FILE_READ_COMMANDS.map((c) => [c, plainReader()])),
  grep: GREP_GRAMMAR,
  egrep: GREP_GRAMMAR,
  fgrep: GREP_GRAMMAR,
  rgrep: GREP_GRAMMAR,
  rg: RG_GRAMMAR,
  ag: AG_GRAMMAR,
  sed: SED_GRAMMAR,
  awk: AWK_GRAMMAR,
  gawk: AWK_GRAMMAR,
  mawk: AWK_GRAMMAR,
  nawk: AWK_GRAMMAR,
};

/**
 * The path-valued arguments of one reader invocation.
 *
 * `args` comes from the shared shell parser (parseCommands -> commandCandidates),
 * so quoting, wrappers, assignment prefixes, command substitutions and `bash -c`
 * payloads are already resolved before we get here.
 *
 * One left-to-right pass collects operands and notes whether a pattern-supplying
 * flag appeared; the first-operand drop happens at the END so it survives GNU's
 * option permutation (`grep .env -e KEY` really does read .env).
 */
function readerPathOperands(args: ShellWord[], g: ReaderGrammar): string[] {
  const out = new Set<string>();
  let branches = 0;
  // rg spells an EXCLUSION as `-g '!*.pem'`. Excluding a file is not reading
  // it, and treating it as a path would deny the safest form of the command.
  // Scoped to the flags that actually have that grammar: for anything else a
  // leading `!` is just the first character of a filename, and a redirect
  // target (no flag) is never a glob.
  type State = { operands: string[]; paths: string[]; saw: boolean };
  const pushPath = (state: State, v: string, flag?: string) => {
    if (flag && g.negatableGlobs.has(flag) && v.startsWith("!")) return;
    state.paths.push(v);
  };
  // A long option names each option it is a prefix of (getopt.ts). Readings
  // that act alike walk on together; each other way to act walks on its own.
  const readings = (name: string): string[] => {
    const bare = name.slice(2);
    const options = g.long ?? [];
    const found = g.long ? longReadings(bare, options) : [];
    if (found.length) return found.map((r) => `--${r}`);
    return g.value.has(name) || g.patternFlags.has(name) ? [name] : [];
  };
  const walk = (from: number, state: State, endOfOptions: boolean) => {
    if (++branches > 64) {
      // Past the bound, every word may be a path.
      for (const arg of args) out.add(arg.text);
      return;
    }
    for (let i = from; i < args.length; i++) {
      const arg = args[i];
      // `cat < .env`: a file the command reads, but never a positional
      // operand, so it must not be mistaken for the pattern slot.
      if (arg.redirect) {
        if (arg.redirect === "input") pushPath(state, arg.text);
        continue;
      }
      const tok = arg.text;
      if (!endOfOptions && tok === "--") {
        endOfOptions = true;
        continue;
      }
      // A quoted word is data the shell handed over whole, never option
      // syntax: `grep -- '-v'` and `sed 's/-x/y/'` are operands even though
      // they start with a dash.
      if (
        !endOfOptions &&
        !arg.quoted &&
        tok.length > 1 &&
        tok.startsWith("-")
      ) {
        if (tok.startsWith("--")) {
          const eq = tok.indexOf("=");
          const names = readings(eq === -1 ? tok : tok.slice(0, eq));
          const ways = new Map<string, string>();
          for (const name of names) {
            const key = [
              g.value.has(name),
              g.pathValue.has(name),
              g.patternFlags.has(name),
            ].join();
            if (!ways.has(key)) ways.set(key, name);
          }
          const [first, ...others] = [...ways.values()];
          const apply = (name: string | undefined, s: State): number => {
            if (name === undefined) return 0;
            if (g.patternFlags.has(name)) s.saw = true;
            if (eq !== -1) {
              if (g.pathValue.has(name)) pushPath(s, tok.slice(eq + 1), name);
              return 0;
            }
            if (!g.value.has(name)) return 0;
            const v = args[i + 1];
            if (v !== undefined && g.pathValue.has(name))
              pushPath(s, v.text, name);
            return 1;
          };
          for (const name of others) {
            const copy = {
              operands: [...state.operands],
              paths: [...state.paths],
              saw: state.saw,
            };
            walk(i + 1 + apply(name, copy), copy, endOfOptions);
          }
          i += apply(first, state);
          continue;
        }
        // Short-option cluster: `-rn`, `-ie`, `-A3`. The first value-taking
        // letter takes the rest of the cluster if non-empty, else the next
        // token - GNU behaviour, and what makes `-ne PATTERN` read PATTERN as
        // -e's value.
        for (let j = 1; j < tok.length; j++) {
          const f = `-${tok[j]}`;
          if (g.patternFlags.has(f)) state.saw = true;
          if (!g.value.has(f)) continue;
          const attached = tok.slice(j + 1);
          const v = attached.length ? attached : args[++i]?.text;
          if (v !== undefined && g.pathValue.has(f)) pushPath(state, v, f);
          break;
        }
        continue;
      }
      state.operands.push(tok);
    }
    const operands = [...state.operands];
    if (g.firstOperandIsPattern && !state.saw) operands.shift();
    for (const path of [...state.paths, ...operands]) out.add(path);
  };
  walk(0, { operands: [], paths: [], saw: false }, false);
  return [...out];
}

const AWK_COMMANDS = ["awk", "gawk", "mawk", "nawk"];

/**
 * An awk call's program words, its file operands, and whether gawk's inplace
 * extension (`-i inplace`) edits those files. The program is each -e or
 * --source value, or else the first operand; a -f file is not read, as a
 * script file of bash is not. A program word that holds an expansion is not
 * read: bash computes it.
 */
function awkCall(args: ShellWord[]): {
  programs: { word: ShellWord; at: number }[];
  files: ShellWord[];
  inplace: boolean;
} {
  const programs: { word: ShellWord; at: number }[] = [];
  const operands: { word: ShellWord; at: number }[] = [];
  let fromFile = false;
  let inplace = false;
  let endOfOptions = false;
  const takeValue = (names: string[], value: ShellWord, at: number) => {
    if (names.some((n) => ["-e", "--source"].includes(n)))
      programs.push({ word: value, at });
    if (names.some((n) => ["-f", "--file", "-E", "--exec"].includes(n)))
      fromFile = true;
    if (
      names.some((n) => ["-i", "--include"].includes(n)) &&
      /^inplace(?:\.awk)?$/.test(value.text)
    )
      inplace = true;
  };
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (word.redirect) continue;
    const text = word.text;
    if (endOfOptions || text.length < 2 || !text.startsWith("-")) {
      operands.push({ word, at: i });
      // Options end at the first operand.
      endOfOptions = true;
      continue;
    }
    if (text === "--") {
      endOfOptions = true;
      continue;
    }
    if (text.startsWith("--")) {
      const eq = text.indexOf("=");
      const names = longReadings(
        text.slice(2, eq === -1 ? undefined : eq),
        GAWK_LONG_OPTIONS,
      ).map((name) => `--${name}`);
      const value =
        eq !== -1
          ? { ...word, text: text.slice(eq + 1) }
          : names.some((n) => AWK_GRAMMAR.value.has(n))
            ? args[++i]
            : undefined;
      if (value) takeValue(names, value, eq !== -1 ? i : i);
      continue;
    }
    for (let j = 1; j < text.length; j++) {
      const flag = `-${text[j]}`;
      if (!AWK_GRAMMAR.value.has(flag)) continue;
      const rest = text.slice(j + 1);
      const at = rest ? i : i + 1;
      const value = rest ? { ...word, text: rest } : args[++i];
      if (value) takeValue([flag], value, at);
      break;
    }
  }
  if (!programs.length && !fromFile && operands.length)
    programs.push(operands.shift()!);
  const literal = programs.filter(
    ({ word }) => !word.refs?.length && !word.outputAt?.length,
  );
  // `@include "inplace"` in the program edits in place too.
  if (literal.some(({ word }) => awkProgramEffects(word.text).inplace))
    inplace = true;
  return {
    programs: literal,
    files: operands
      .map(({ word }) => word)
      .filter((word) => word.text !== "-" && !ASSIGNMENT.test(word.text)),
    inplace,
  };
}

/** The command lines an awk program runs (system, print |, | getline). */
function awkPayloads(args: ShellWord[]): Payload[] {
  return awkCall(args).programs.flatMap(({ word, at }) =>
    awkProgramEffects(word.text).commands.map((text) => ({ text, at: [at] })),
  );
}

type CurlValue = {
  name: string;
  value: ShellWord;
  /** The argument word that holds the value, and where the value starts in
   *  its text: 0 for a word of its own, after the = or the option letter
   *  for an attached value. */
  word: ShellWord;
  from: number;
  /** curl takes the word as this value under every reading. */
  sure: boolean;
  /** Read through --expand-<option>. */
  expand: boolean;
};

/**
 * A curl call as getopt reads it (getopt.ts): each option value under every
 * option it can belong to, the options that take no value, and the operands
 * (URLs). A word an ambiguous option may take is still read as a word of its
 * own, so the scan stays on every reading. --expand-<option> (curl 8.3) reads
 * as <option>; a value that holds {{name}} is filled in from --variable, a
 * value the hook does not know.
 */
function curlParse(args: ShellWord[]): {
  values: CurlValue[];
  flags: string[];
  operands: ShellWord[];
} {
  const values: CurlValue[] = [];
  const flags: string[] = [];
  const operands: ShellWord[] = [];
  const unknownExpansion = (value: ShellWord): ShellWord =>
    value.text.includes("{{")
      ? { ...value, dynamic: true, outputAt: [{ at: 0, quoted: true }] }
      : value;
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (word.redirect) continue;
    const text = word.text;
    if (text === "--") {
      operands.push(...args.slice(i + 1).filter((w) => !w.redirect));
      break;
    }
    if (text.startsWith("--")) {
      const eq = text.indexOf("=");
      let name = text.slice(2, eq === -1 ? undefined : eq);
      const expand = name.startsWith("expand-");
      if (expand) name = name.slice("expand-".length);
      const names = longReadings(name, CURL_LONG_OPTIONS);
      const takes = names
        .filter((name) => CURL_VALUE_OPTIONS.includes(name))
        .map((name) => `--${name}`);
      flags.push(
        ...names
          .filter((name) => !CURL_VALUE_OPTIONS.includes(name))
          .map((name) => `--${name}`),
      );
      const sure = takes.length > 0 && takes.length === names.length;
      if (eq !== -1) {
        const value = { ...word, text: text.slice(eq + 1) };
        for (const name of takes)
          values.push({
            name,
            value: expand ? unknownExpansion(value) : value,
            word,
            from: eq + 1,
            sure,
            expand,
          });
        continue;
      }
      const next = args[i + 1];
      if (!takes.length || !next) continue;
      for (const name of takes)
        values.push({
          name,
          value: expand ? unknownExpansion(next) : next,
          word: next,
          from: 0,
          sure,
          expand,
        });
      if (sure) i++;
      continue;
    }
    if (text.length < 2 || !text.startsWith("-")) {
      if (text !== "-") operands.push(word);
      continue;
    }
    for (let j = 1; j < text.length; j++) {
      if (!CURL_VALUE_SHORT.has(text[j])) {
        flags.push(`-${text[j]}`);
        continue;
      }
      const rest = text.slice(j + 1);
      const value = rest ? { ...word, text: rest } : args[++i];
      if (value)
        values.push({
          name: `-${text[j]}`,
          value,
          word: rest ? word : value,
          from: rest ? j + 1 : 0,
          sure: true,
          expand: false,
        });
      break;
    }
  }
  return { values, flags, operands };
}

function curlValues(args: ShellWord[]): { name: string; value: ShellWord }[] {
  return curlParse(args).values;
}

// Values that are a file curl sends, or whose text it prints.
const CURL_DATA_OPTIONS = [
  "-d",
  "--data",
  "--data-ascii",
  "--data-binary",
  "--json",
  "-H",
  "--header",
  "--proxy-header",
  "-w",
  "--write-out",
];
const CURL_FILE_OPTIONS = [
  "-T",
  "--upload-file",
  "-K",
  "--config",
  "--etag-compare",
];
// `[name]@file`: an = before the @ makes the rest content.
const CURL_NAMED_FILE_OPTIONS = [
  "--data-urlencode",
  "--url-query",
  "--variable",
];
const CURL_WRITE_OPTIONS = [
  "-o",
  "--output",
  "--output-dir",
  "-D",
  "--dump-header",
  "-c",
  "--cookie-jar",
  "--trace",
  "--trace-ascii",
  "--stderr",
  "--libcurl",
  "--etag-save",
  "--hsts",
  "--alt-svc",
  "--ssl-sessions",
];

/** The files a curl call sends, or prints (-w @file). */
function curlReads(args: ShellWord[]): string[] {
  const files: string[] = [];
  for (const { name, value } of curlValues(args)) {
    const text = value.text;
    if (CURL_FILE_OPTIONS.includes(name)) files.push(text);
    else if (CURL_DATA_OPTIONS.includes(name)) {
      if (text.startsWith("@")) files.push(text.slice(1));
    } else if (CURL_NAMED_FILE_OPTIONS.includes(name)) {
      const at = text.indexOf("@");
      if (at !== -1 && !text.slice(0, at).includes("="))
        files.push(text.slice(at + 1));
    } else if (name === "-b" || name === "--cookie") {
      // A value without = is a cookie file.
      if (!text.includes("=")) files.push(text);
    } else if (name === "-F" || name === "--form") {
      // name=@file or name=<file, with ;type= and the like after it.
      const content = text.slice(text.indexOf("=") + 1);
      if (text.includes("=") && /^[@<]/.test(content))
        files.push(content.slice(1).split(";")[0]);
    }
  }
  return files;
}

/** The files a curl call writes, -w's %output{FILE} and %output{>>FILE}
 *  included, the file -O names in its directory, and an upload's file:
 *  URL. */
function curlWrites(args: ShellWord[]): ShellWord[] {
  const out: ShellWord[] = [];
  const { values, flags, operands } = curlParse(args);
  for (const { name, value } of values) {
    // #1 in -o is the text a URL glob ({a,b}, [1-3]) matched, which may hold
    // a / and ..: a name the hook does not know.
    if ((name === "-o" || name === "--output") && /#\d/.test(value.text))
      out.push({
        ...value,
        dynamic: true,
        outputAt: [{ at: 0, quoted: true }],
      });
    else if (CURL_WRITE_OPTIONS.includes(name) && value.text !== "-")
      out.push(value);
    if (name === "-w" || name === "--write-out")
      for (const match of value.text.matchAll(/%output\{(?:>>)?([^}]*)\}/g))
        out.push({
          ...value,
          text: match[1],
          dynamic: /[$`*?[\]{}]/.test(match[1]),
          ...(value.outputAt ? { outputAt: value.outputAt } : {}),
        });
  }
  const urls = [
    ...operands,
    ...values.filter(({ name }) => name === "--url").map((v) => v.value),
  ];
  // An upload to a file: URL writes that file; a URL that ends in / gets
  // the uploaded file's name. Every URL is taken as an upload target.
  const uploads = values
    .filter(({ name }) => name === "-T" || name === "--upload-file")
    .map((v) => v.value);
  for (const url of uploads.length ? urls : [])
    out.push(...curlFileUploads(url, uploads));
  // -O saves each URL under its last path segment, -J under a name the
  // server picks, in --output-dir or the current directory. Every URL is
  // taken as saved, whatever -O it pairs with.
  if (!flags.some((flag) => CURL_REMOTE_NAME_OPTIONS.includes(flag)))
    return out;
  const headerName = flags.some((flag) =>
    ["-J", "--remote-header-name"].includes(flag),
  );
  const directories = values
    .filter(({ name }) => name === "--output-dir")
    .map((v) => v.value);
  for (const url of urls) {
    const name = headerName ? null : curlRemoteName(url);
    // An unknown name is any name in the directory.
    const file = name ?? "*";
    if (!directories.length)
      out.push({ text: `./${file}`, quoted: true, dynamic: name === null });
    for (const directory of directories)
      out.push({
        ...directory,
        text: `${directory.text}/${file}`,
        raw: `${directory.raw ?? directory.text}/${file}`,
        dynamic: Boolean(directory.dynamic) || name === null,
      });
  }
  return out;
}

/** The files an upload to `url` writes: its path when it is a file: URL
 *  (with the uploaded file's name after a trailing /), an unknown target
 *  when the hook cannot tell its scheme or path, else none. */
function curlFileUploads(url: ShellWord, uploads: ShellWord[]): ShellWord[] {
  const unknown: ShellWord = {
    ...url,
    dynamic: true,
    outputAt: [{ at: 0, quoted: true }],
  };
  const expansions = [
    ...(url.refs ?? []).map((ref) => ref.at),
    ...(url.outputAt ?? []).map((output) => output.at),
  ];
  const first = expansions.length ? Math.min(...expansions) : url.text.length;
  // The scheme is the text before the first :. An expansion before it can
  // make it file:, unless the text before the expansion already rules that
  // out.
  const known = url.text.slice(0, first);
  const colon = known.indexOf(":");
  if (colon === -1)
    return first < url.text.length && "file:".startsWith(known.toLowerCase())
      ? [unknown]
      : [];
  if (known.slice(0, colon).toLowerCase() !== "file") return [];
  // A URL glob ({a,b}, [1-3]) can name any file, .. included.
  if (expansions.length || /[{}[\]]/.test(url.text)) return [unknown];
  // file:/path or file://[host]/path; curl decodes %XX in the path.
  let rest = url.text.slice(colon + 1);
  if (rest.startsWith("//")) {
    const slash = rest.indexOf("/", 2);
    rest = slash === -1 ? "" : rest.slice(slash);
  }
  if (!rest.startsWith("/")) return [unknown];
  let path: string;
  try {
    path = decodeURIComponent(rest.split(/[?#]/)[0]);
  } catch {
    return [unknown];
  }
  if (!path.endsWith("/")) return [{ text: path, quoted: true }];
  return uploads.map((upload) => {
    const name = upload.text.split("/").pop() ?? "";
    const literal =
      name &&
      name !== "-" &&
      name !== "." &&
      name !== ".." &&
      !/[$`*?[\]{}]/.test(name);
    return literal
      ? { text: path + name, quoted: true }
      : { text: `${path}*`, quoted: true, dynamic: true };
  });
}

const CURL_REMOTE_NAME_OPTIONS = ["-O", "--remote-name", "--remote-name-all"];

/** The file name -O gives a URL: its last path segment, or null when the
 *  hook does not know it (an expansion, a URL glob, no segment). */
function curlRemoteName(url: ShellWord): string | null {
  if (url.refs?.length || url.outputAt?.length) return null;
  const path = url.text
    .split("#")[0]
    .split("?")[0]
    .replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, "");
  if (/[{}[\]]/.test(path)) return null;
  const slash = path.indexOf("/");
  if (slash === -1) return null;
  const name = path.slice(path.lastIndexOf("/") + 1);
  return name && name !== "." && name !== ".." ? name : null;
}

// curl options whose value is text curl sends, or a file it reads; never a
// file it writes. An unknown value of one adds no write.
const CURL_SENT_OPTIONS = [
  "-d",
  "--data",
  "--data-ascii",
  "--data-binary",
  "--data-raw",
  "--data-urlencode",
  "--json",
  "-H",
  "--header",
  "--proxy-header",
  "-F",
  "--form",
  "--form-string",
  "--url-query",
];

/**
 * The argument words curl takes, under every reading, as the value of an
 * option in CURL_SENT_OPTIONS (not through --expand-, whose value can name a
 * variable), or as a URL that cannot be an option: its first character is
 * literal (curlParse reads a word that starts with - as options). Each maps
 * to the offset where quotedThroughout starts to read it.
 */
function curlInertWords(args: ShellWord[]): Map<ShellWord, number> {
  const words = new Map<ShellWord, number>();
  const { values, operands } = curlParse(args);
  const unsure = new Set<ShellWord>();
  for (const { name, word, from, sure, expand } of values) {
    if (sure && !expand && CURL_SENT_OPTIONS.includes(name))
      words.set(word, from);
    else unsure.add(word);
  }
  for (const word of unsure) words.delete(word);
  for (const word of operands) {
    const raw = word.raw ?? word.text;
    if (
      unsure.has(word) ||
      words.has(word) ||
      !word.text ||
      word.refs?.some((ref) => ref.at === 0) ||
      word.outputAt?.some((output) => output.at === 0)
    )
      continue;
    // The literal text before the first quote, $ or escape.
    const literal = raw.search(/["'$`\\]/);
    words.set(word, literal === -1 ? raw.length : literal);
  }
  return words;
}

/**
 * Whether the text of a word from offset `from` is all inside quotes as
 * written: "..." (with its $ and $() inside) or '...', after a literal
 * prefix bash does not change. bash then makes it one word, with no field
 * splitting and no glob.
 */
function quotedThroughout(word: ShellWord, from: number): boolean {
  const raw = word.raw;
  const prefix = word.text.slice(0, from);
  if (raw === undefined || raw.slice(0, from) !== prefix) return false;
  if (/[$`*?[\]{}]/.test(prefix)) return false;
  let k = from;
  if (k === raw.length) return false;
  while (k < raw.length) {
    const quote = raw[k];
    if (quote === "'") {
      const end = raw.indexOf("'", k + 1);
      if (end === -1) return false;
      k = end + 1;
      continue;
    }
    if (quote !== '"') return false;
    k++;
    for (;;) {
      if (k >= raw.length) return false;
      const ch = raw[k];
      if (ch === '"') break;
      if (ch === "\\") k += 2;
      else if (ch === "`") {
        const end = raw.indexOf("`", k + 1);
        if (end === -1) return false;
        k = end + 1;
      } else if (raw.startsWith("$(", k)) {
        let depth = 0;
        for (; k < raw.length; k++) {
          if (raw[k] === "(") depth++;
          else if (raw[k] === ")" && --depth === 0) break;
        }
        k++;
      } else k++;
    }
    k++;
  }
  return true;
}

/**
 * The files a command reads that are not its operands: a wrapper's own
 * (xargs -a), a sed script's r and R files, an awk program's getline and
 * @include files, dd's if= and the files curl sends.
 */
function commandReads(cmd: EffectiveCommand): string[] {
  if (cmd.wrapper) {
    const spec = WRAPPERS[cmd.name];
    return wrapperParse(cmd.name, cmd.args)
      .options.filter((o) => spec?.reads?.includes(o.name) && o.value)
      .map((o) => o.value!.text);
  }
  if (cmd.name === "sed") {
    const script = sedScript(cmd.args);
    return script
      ? (sedScriptEffects(script.text, script.holes)?.reads ?? [])
      : [];
  }
  if (AWK_COMMANDS.includes(cmd.name))
    return awkCall(cmd.args).programs.flatMap(
      ({ word }) => awkProgramEffects(word.text).reads,
    );
  if (cmd.name === "dd")
    return cmd.args
      .filter((word) => !word.redirect && word.text.startsWith("if="))
      .map((word) => word.text.slice("if=".length));
  if (cmd.name === "curl") return curlReads(cmd.args);
  return [];
}

/** The first sensitive file a bash line would read, or null.
 *
 *  Every input redirection on the line is a read, whatever holds it: a
 *  command, a group, a loop, `exec`, or `$(< f)`. The commands come from
 *  collectCommands(), the same resolution the process-kill guard uses, so a
 *  reader hidden behind a wrapper (`sudo cat .env`), an assignment prefix
 *  (`X=1 cat .env`), a substitution inside double quotes
 *  (`echo "$(cat .env)"`) or a `bash -c` payload is still seen. */
function bashSensitiveReadTarget(
  command: string,
  cwd: unknown,
  codexHome: string | null | undefined,
): string | null {
  for (const line of commandLines(command))
    for (const words of parseCommands(stripHeredocBodies(line), true))
      for (const word of words)
        if (
          word.redirect === "input" &&
          isSensitiveFile(word.text, cwd, codexHome)
        )
          return word.text;
  for (const cmd of collectCommands(command, true)) {
    if (Object.hasOwn(COPY_VALUE_FLAGS, cmd.name)) {
      for (const source of copyOperands(cmd).sources) {
        if (isSensitiveFile(source.text, cwd, codexHome)) return source.text;
      }
      continue;
    }
    for (const path of commandReads(cmd))
      if (isSensitiveFile(path, cwd, codexHome)) return path;
    const grammar = READER_GRAMMAR[cmd.name];
    if (!grammar) continue;
    for (const path of readerPathOperands(cmd.args, grammar)) {
      if (isSensitiveFile(path, cwd, codexHome)) return path;
    }
  }
  return null;
}

// A recursive search rooted at the secret store or above it (the state root,
// the home directory, /) reads the store. Accident protection, as for the
// direct reads above: the search is refused unless it excludes secrets/.
const SECRET_STORE_DIR = join(ISOMUX_DIR, "secrets");

function searchReachesSecretStore(root: string, cwd: unknown): boolean {
  const resolved = resolvePath(root, cwd);
  return resolved !== null && isAtOrBelow(SECRET_STORE_DIR, resolved);
}

const GREP_FAMILY = new Set(["grep", "egrep", "fgrep"]);
// Recursive with no flag.
const RECURSIVE_SEARCHERS = new Set(["rgrep", "rg", "ag"]);

function isRecursiveGrep(args: ShellWord[]): boolean {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.quoted) continue;
    const tok = arg.text;
    if (tok === "--") return false;
    if (
      tok === "--recursive" ||
      tok === "--dereference-recursive" ||
      tok === "--directories=recurse" ||
      ((tok === "-d" || tok === "--directories") &&
        args[i + 1]?.text === "recurse")
    )
      return true;
    if (/^-[A-Za-z]+$/.test(tok) && /[rR]/.test(tok.slice(1))) {
      // A cluster's value-taking letter ends it: `-e`, `-f`, `-m` and the
      // context flags take the rest, so an `r` after one is not the flag.
      const cut = tok.slice(1).search(/[efmABCdD]/);
      const flags = cut === -1 ? tok.slice(1) : tok.slice(1, cut + 1);
      if (/[rR]/.test(flags)) return true;
    }
  }
  return false;
}

// True when the command names secrets/ in an exclusion: grep's
// --exclude-dir, or an rg or ag glob or ignore that starts with "!".
function excludesSecretStore(args: ShellWord[]): boolean {
  for (let i = 0; i < args.length; i++) {
    const tok = args[i].text;
    const next = args[i + 1]?.text ?? "";
    const eq = tok.indexOf("=");
    const name = tok.startsWith("--") && eq !== -1 ? tok.slice(0, eq) : tok;
    const value = tok.startsWith("--") && eq !== -1 ? tok.slice(eq + 1) : next;
    if (
      (name === "--exclude-dir" || name === "--ignore-dir") &&
      value.includes("secrets")
    )
      return true;
    if (
      (name === "-g" || name === "--glob" || name === "--iglob") &&
      value.startsWith("!") &&
      value.includes("secrets")
    )
      return true;
    if (/^-g!/.test(tok) && tok.includes("secrets")) return true;
  }
  return false;
}

/** Each recursive search a bash line runs, with its roots. */
function recursiveSearches(
  command: string,
): { args: ShellWord[]; roots: string[] }[] {
  const searches: { args: ShellWord[]; roots: string[] }[] = [];
  for (const cmd of collectCommands(command, true)) {
    const grammar = READER_GRAMMAR[cmd.name];
    if (!grammar) continue;
    const recursive =
      RECURSIVE_SEARCHERS.has(cmd.name) ||
      (GREP_FAMILY.has(cmd.name) && isRecursiveGrep(cmd.args));
    if (!recursive) continue;
    const roots = readerPathOperands(cmd.args, grammar).filter(
      (path) => !path.startsWith("!"),
    );
    searches.push({ args: cmd.args, roots: roots.length > 0 ? roots : ["."] });
  }
  return searches;
}

/** The root of the first recursive search that would read the secret store,
 *  or null. */
function bashStoreSearchRoot(command: string, cwd: unknown): string | null {
  for (const { args, roots } of recursiveSearches(command)) {
    if (excludesSecretStore(args)) continue;
    for (const root of roots)
      if (searchReachesSecretStore(root, cwd)) return root;
  }
  return null;
}

/** The root of the first recursive search under /proc or at /, or null. */
function bashProcSearchRoot(command: string, cwd: unknown): string | null {
  for (const { roots } of recursiveSearches(command))
    for (const root of roots) if (searchReachesProc(root, cwd)) return root;
  return null;
}

function denyStoreSearch(target: string, tool: string): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: this search would read the office's secret store ` +
      `(${SECRET_STORE_DIR}). Agents are not allowed to read it.\n\n` +
      `${tool} target: ${target}\n\n` +
      `Exclude the store and run it again: grep --exclude-dir=secrets, ` +
      `rg -g '!secrets/**', or Grep with glob "!**/secrets/**".`,
  );
}

// Another process's environment. All agents run as one OS user, so another
// agent's /proc/<pid>/environ holds its office token and secret placeholders
// (internal-docs/secrets-design.md, section 3). Accident protection like the
// rules above: an interpreter or a script still reads it.
//
// "Own" is what the text names. The policy has no pid to walk a process tree
// from: Claude's hook runs in the server, and OpenCode's in one server that all
// agents of a profile share. So a literal pid counts as another process.
const OWN_PROCESS = new Set(["self", "thread-self"]);
const OWN_PID_VARIABLE =
  /\$\{(?:\$|BASHPID|!)\}|\$(?:\$|!|BASHPID(?![A-Za-z0-9_]))/g;
// Any other expansion stands for one unknown path segment.
const OTHER_EXPANSION =
  /\$\{[^}]*\}|\$\(\)|``|\$(?:[A-Za-z_][A-Za-z0-9_]*|[0-9@*#?!-])/g;
const ENVIRON_REASON =
  `Another process's environment can hold other agents' office tokens ` +
  `and secrets. Read your own at /proc/self/environ.`;
const PROC_SEARCH_REASON =
  `A recursive search of / or /proc reads other processes' environments, ` +
  `which can hold other agents' office tokens and secrets.`;

/** The first `{a,b}` group of a word: its bounds and its alternatives. */
function firstBraceGroup(
  word: string,
): { start: number; end: number; alternatives: string[] } | null {
  for (let start = 0; start < word.length; start++) {
    if (word[start] !== "{") continue;
    let depth = 0;
    const commas: number[] = [];
    for (let j = start; j < word.length; j++) {
      if (word[j] === "{") depth++;
      else if (word[j] === "," && depth === 1) commas.push(j);
      else if (word[j] === "}" && --depth === 0) {
        if (commas.length === 0) break;
        const cuts = [start, ...commas, j];
        const alternatives = cuts
          .slice(1)
          .map((cut, k) => word.slice(cuts[k] + 1, cut));
        return { start, end: j, alternatives };
      }
    }
  }
  return null;
}

/** The words a brace expansion yields, or null past a sanity limit. */
function expandBraces(word: string): string[] | null {
  const words: string[] = [];
  const pending = [word];
  while (pending.length > 0) {
    const next = pending.pop()!;
    const group = firstBraceGroup(next);
    if (!group) words.push(next);
    else
      for (const alternative of group.alternatives)
        pending.push(
          next.slice(0, group.start) + alternative + next.slice(group.end + 1),
        );
    if (words.length + pending.length > 256) return null;
  }
  return words;
}

/** A shell glob segment (`*`, `?`, `[...]`) as an anchored regex. */
function segmentPattern(segment: string): RegExp {
  let source = "";
  for (let i = 0; i < segment.length; i++) {
    const c = segment[i];
    if (c === "*") source += ".*";
    else if (c === "?") source += ".";
    else if (c === "[" && segment.indexOf("]", i + 2) !== -1) {
      const close = segment.indexOf("]", i + 2);
      const body = segment.slice(i + 1, close).replace(/\\/g, "\\\\");
      source += `[${body.replace(/^[!^]/, "^")}]`;
      i = close;
    } else source += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  try {
    return new RegExp(`^${source}$`);
  } catch {
    return /^.*$/; // a malformed class: assume it can match anything
  }
}

// The paths that name another process's environment, as a small automaton
// over path segments: proc <pid> (environ | task <tid> environ), where
// <pid>/root and <pid>/task/<tid>/root lead back to the start.
type EnvironState =
  | "start"
  | "pid"
  | "own"
  | "other"
  | "task"
  | "tid"
  | "ownTask"
  | "ownTid"
  | "found";
// `on` is a literal segment name, or "own", "other" or "any" for the pid and
// tid slots.
type EnvironEdge = { to: EnvironState; on: string };
const ENVIRON_EDGES: Record<EnvironState, EnvironEdge[]> = {
  start: [{ to: "pid", on: "proc" }],
  pid: [
    { to: "own", on: "own" },
    { to: "other", on: "other" },
  ],
  own: [
    { to: "start", on: "root" },
    { to: "ownTask", on: "task" },
  ],
  ownTask: [{ to: "ownTid", on: "any" }],
  ownTid: [{ to: "start", on: "root" }],
  other: [
    { to: "found", on: "environ" },
    { to: "start", on: "root" },
    { to: "task", on: "task" },
  ],
  task: [{ to: "tid", on: "any" }],
  tid: [
    { to: "found", on: "environ" },
    { to: "start", on: "root" },
  ],
  found: [],
};

function segmentTakes(segment: string, on: string): boolean {
  if (on === "any") return true;
  // Only an exact own name is surely own; a glob or a number can be another.
  if (on === "other") return !OWN_PROCESS.has(segment);
  const pattern = segmentPattern(segment);
  if (on === "own") return [...OWN_PROCESS].some((name) => pattern.test(name));
  return pattern.test(on);
}

function reachesForeignEnviron(segments: string[]): boolean {
  let states = new Set<EnvironState>(["start"]);
  for (const segment of segments) {
    const next = new Set<EnvironState>();
    if (segment.includes("**")) {
      // Any number of segments, none included.
      const queue = [...states];
      for (const state of queue) {
        next.add(state);
        for (const edge of ENVIRON_EDGES[state])
          if (!next.has(edge.to)) queue.push(edge.to);
      }
    } else {
      for (const state of states)
        for (const edge of ENVIRON_EDGES[state])
          if (segmentTakes(segment, edge.on)) next.add(edge.to);
    }
    states = next;
    if (states.size === 0) return false;
  }
  return states.has("found");
}

/** True when a word could name another process's environment file. */
function namesForeignEnviron(word: string, cwd: unknown): boolean {
  const text = word
    .replace(OWN_PID_VARIABLE, "self")
    .replace(OTHER_EXPANSION, "*");
  const words = expandBraces(text) ?? [text.replace(/\{.*\}/s, "**")];
  return words.some((candidate) => {
    const path = resolvePath(candidate, cwd);
    return (
      path !== null && reachesForeignEnviron(path.split("/").filter(Boolean))
    );
  });
}

/** The first shell word that names another process's environment, or null.
 *  Every word of every command counts, assignments and input redirections
 *  included, and so do the part after a word's first `=` (`dd if=...`) and a
 *  path attached to a short option (`grep -f/proc/1/environ`). */
function bashForeignEnvironWord(command: string, cwd: unknown): string | null {
  for (const line of commandLines(command))
    for (const words of parseCommands(stripHeredocBodies(line), true))
      for (const { text, redirect } of words) {
        if (redirect === "string") continue;
        const parts = [text];
        const eq = text.indexOf("=");
        if (eq !== -1) parts.push(text.slice(eq + 1));
        const slash = text.indexOf("/");
        if (/^-[^-]/.test(text) && slash !== -1) parts.push(text.slice(slash));
        if (parts.some((part) => namesForeignEnviron(part, cwd))) return text;
      }
  return null;
}

// ps prints environments with BSD `e` or BSD/macOS `-E`. Unix `-e` selects
// every process and is fine. The values of these options are skipped, so
// `ps axo etime` and `ps -C sleeper` are not read as `e`.
const PS_UNIX_VALUE_LETTERS = new Set("CGgkOopqstUu");
const PS_BSD_VALUE_LETTERS = new Set("kOopqtU");
const PS_LONG_VALUE_OPTIONS = new Set([
  "--cols",
  "--columns",
  "--format",
  "--group",
  "--Group",
  "--lines",
  "--pid",
  "--ppid",
  "--quick-pid",
  "--rows",
  "--sid",
  "--sort",
  "--tty",
  "--user",
  "--User",
  "--width",
]);

function psPrintsEnvironment(args: ShellWord[]): boolean {
  for (let i = 0; i < args.length; i++) {
    const tok = args[i].text;
    if (tok.startsWith("--")) {
      if (PS_LONG_VALUE_OPTIONS.has(tok)) i++;
      continue;
    }
    const dashed = tok.startsWith("-");
    const letters = dashed ? tok.slice(1) : tok;
    if (!/^[A-Za-z]+$/.test(letters)) continue;
    const valueLetters = dashed ? PS_UNIX_VALUE_LETTERS : PS_BSD_VALUE_LETTERS;
    const cut = [...letters].findIndex((c) => valueLetters.has(c));
    const flags = cut === -1 ? letters : letters.slice(0, cut + 1);
    if (cut === letters.length - 1) i++;
    if (flags.includes(dashed ? "E" : "e")) return true;
  }
  return false;
}

function bashPrintsEnvironments(command: string): boolean {
  return collectCommands(command).some(
    (cmd) => cmd.name === "ps" && psPrintsEnvironment(cmd.args),
  );
}

// A recursive search under /proc reads every environ below it, and one at /
// reaches /proc. grep -R follows /proc/self/root back to /, so /proc/self is
// no exception, and an exclusion does not help.
function searchReachesProc(root: string, cwd: unknown): boolean {
  const resolved = resolvePath(root, cwd);
  return (
    resolved !== null && (resolved === "/" || isAtOrBelow(resolved, "/proc"))
  );
}

function denyEnvironRead(target: string, tool: string): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: ${ENVIRON_REASON}\n\n` +
      `${tool} target: ${target}`,
  );
}

function denyProcSearch(target: string, tool: string): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: ${PROC_SEARCH_REASON}\n\n` +
      `${tool} target: ${target}`,
  );
}

// This is deliberately a text tripwire, not complete enforcement. It inspects
// parsed command words so quoted prose, heredoc data, and ordinary arguments do
// not trigger it. A renamed binary, a non-shell interpreter, a package runner
// other than the direct npx/bunx forms below, or an indirect service start can
// still bypass it.
type TunnelMatch = { form: string };

function cloudflaredTunnel(cmd: EffectiveCommand): TunnelMatch | null {
  if (cmd.name !== "cloudflared") return null;
  const tunnel = cmd.args.findIndex((arg) => arg.text === "tunnel");
  if (tunnel === -1) return null;
  const rest = cmd.args.slice(tunnel + 1).map((arg) => arg.text);
  if (rest.some((arg) => arg === "--url" || arg.startsWith("--url=")))
    return { form: "cloudflared tunnel --url" };
  if (rest.includes("run")) return { form: "cloudflared tunnel run" };
  return null;
}

function firstOperandIndex(
  cmd: EffectiveCommand,
  grammar: FlagGrammar,
): number {
  for (let i = 0; i < cmd.args.length; i++) {
    const arg = cmd.args[i].text;
    if (arg === "--") return i + 1;
    if (!arg.startsWith("-") || arg === "-") return i;
    if (classifyFlag(arg, grammar) === "value") i++;
  }
  return -1;
}

function ngrokTunnel(cmd: EffectiveCommand): TunnelMatch | null {
  if (cmd.name !== "ngrok") return null;
  const index = firstOperandIndex(cmd, NGROK_FLAGS);
  const subcommand = cmd.args[index]?.text;
  if (["http", "tcp", "tls", "start"].includes(subcommand ?? ""))
    return { form: `ngrok ${subcommand}` };
  if (
    subcommand === "service" &&
    ["start", "restart"].includes(cmd.args[index + 1]?.text ?? "")
  )
    return { form: `ngrok service ${cmd.args[index + 1].text}` };
  return null;
}

function looksLikeRemoteForward(value: string | undefined): boolean {
  const listen = value?.trim().split(/\s+/, 1)[0];
  return listen !== undefined && (/^\d+$/.test(listen) || listen.includes(":"));
}

function sshRemoteForward(cmd: EffectiveCommand): TunnelMatch | null {
  if (cmd.name !== "ssh") return null;
  for (let i = 0; i < cmd.args.length; i++) {
    const arg = cmd.args[i].text;
    if (arg === "--") return null;
    if (!arg.startsWith("-") || arg === "-") return null;

    if (arg === "-o") {
      const option = cmd.args[i + 1]?.text ?? "";
      const spec = /^RemoteForward(?:=|\s+)(.+)$/i.exec(option)?.[1];
      if (looksLikeRemoteForward(spec)) return { form: "ssh RemoteForward" };
    } else {
      const option = /^-oRemoteForward(?:=|\s+)(.+)$/i.exec(arg)?.[1];
      if (looksLikeRemoteForward(option)) return { form: "ssh RemoteForward" };
    }

    const remote = /^-([A-Za-z0-9]*)R(.*)$/.exec(arg);
    if (
      remote &&
      [...remote[1]].every((flag) => SSH_FLAGS.boolean.has(`-${flag}`))
    ) {
      const spec = remote[2] || cmd.args[i + 1]?.text;
      if (looksLikeRemoteForward(spec))
        return { form: "ssh -R remote forwarding" };
    }

    if (classifyFlag(arg, SSH_FLAGS) === "value") i++;
  }
  return null;
}

const TAILSCALE_READ_OR_CLOSE = new Set([
  "status",
  "reset",
  "get-config",
  "drain",
]);

function tailscaleTunnel(cmd: EffectiveCommand): TunnelMatch | null {
  if (cmd.name !== "tailscale") return null;
  const index = firstOperandIndex(cmd, TAILSCALE_FLAGS);
  const kind = cmd.args[index]?.text;
  if (kind !== "funnel" && kind !== "serve") return null;
  const rest = cmd.args.slice(index + 1).map((arg) => arg.text);
  if (rest.length === 0 || rest.includes("--help") || rest.includes("-h"))
    return null;
  if (TAILSCALE_READ_OR_CLOSE.has(rest[0]) || rest.at(-1) === "off")
    return null;
  return { form: `tailscale ${kind}` };
}

function directPackageRunnerCommand(
  cmd: EffectiveCommand,
): EffectiveCommand | null {
  if (cmd.name !== "npx" && cmd.name !== "bunx") return null;
  let i = 0;
  while (["-y", "--yes", "--no-install"].includes(cmd.args[i]?.text ?? "")) i++;
  const name = cmd.args[i]?.text;
  if (name !== "cloudflared" && name !== "ngrok") return null;
  return { name, args: cmd.args.slice(i + 1) };
}

/** The first recognized command form that opens an outbound tunnel. */
function checkOutboundTunnel(command: string): TunnelMatch | null {
  for (const parsed of collectCommands(command)) {
    const cmd = directPackageRunnerCommand(parsed) ?? parsed;
    const match =
      cloudflaredTunnel(cmd) ??
      ngrokTunnel(cmd) ??
      sshRemoteForward(cmd) ??
      tailscaleTunnel(cmd);
    if (match) return match;
  }
  return null;
}

const SOCKET_CLIENTS = ["nc", "ncat", "netcat", "socat"];
const SCRIPT_RUNNERS = ["bun", "bunx", "node", "npx", "tsx", "ts-node", "deno"];
const PACKAGE_RUNNERS = ["bunx", "npx"];
const ADMIN_CLI_SCRIPT = /(?:^|\/)admin-cli(?:\.[cm]?[jt]s)?$/;

// curl short options that take the next word as their value (curl 8.5.0
// `--help all`). The long ones are in server/curl-options.ts.
const CURL_VALUE_SHORT = new Set("EKCbcdDFPHmoxUQreXYytzTuAw");
const CURL_SOCKET_OPTIONS = ["--unix-socket", "--abstract-unix-socket"];

/** The socket paths a curl command may connect through. */
function curlSocketPaths(args: ShellWord[]): string[] {
  return curlValues(args)
    .filter(({ name }) => CURL_SOCKET_OPTIONS.includes(name))
    .map(({ value }) => value.text);
}

// Package-runner options of bunx and npx, by how many words they take.
const PACKAGE_RUNNER_VALUE_OPTIONS = ["-p", "--package"];
const PACKAGE_RUNNER_CALL_OPTIONS = ["-c", "--call"];
const PACKAGE_RUNNER_FLAGS = [
  "--bun",
  "--no-install",
  "--verbose",
  "--silent",
  "-y",
  "--yes",
  "--no",
  "-q",
  "--quiet",
];

/** `tsx@4` and `node_modules/.bin/tsx` both name `tsx`. */
function packageName(spec: string): string {
  const name = basename(spec);
  const version = name.lastIndexOf("@");
  return version > 0 ? name.slice(0, version) : name;
}

/** True when a script runner, given these words, may run admin-cli. */
function runnerRunsAdminCli(name: string, args: ShellWord[]): boolean {
  if (name === "bun" && args[0]?.text === "x")
    return runnerRunsAdminCli("bunx", args.slice(1));
  if (!PACKAGE_RUNNERS.includes(name))
    return args.some(
      (arg) => arg.text === "owner-login" || ADMIN_CLI_SCRIPT.test(arg.text),
    );
  return packageRunnerRunsAdminCli(args, 0, new Map());
}

/**
 * A package runner runs the first word after its options. `bunx eslint
 * server/admin-cli.ts` lints that file and does not run it; `npx tsx
 * server/admin-cli.ts` runs it. An option this scan does not know may or may
 * not take the next word, so both readings are judged and either one can
 * refuse. `-c` runs its value as a command line.
 */
function packageRunnerRunsAdminCli(
  args: ShellWord[],
  start: number,
  seen: Map<number, boolean>,
): boolean {
  const known = seen.get(start);
  if (known !== undefined) return known;
  let result = false;
  let i = start;
  for (; i < args.length && args[i].text.startsWith("-"); i++) {
    const [name, value] = args[i].text.split(/=(.*)/s);
    if (PACKAGE_RUNNER_CALL_OPTIONS.includes(name)) {
      const call = value ?? args[++i]?.text ?? "";
      if (usesAdminSocket(call)) result = true;
    } else if (PACKAGE_RUNNER_VALUE_OPTIONS.includes(name)) {
      if (value === undefined) i++;
    } else if (!PACKAGE_RUNNER_FLAGS.includes(name) && value === undefined) {
      if (packageRunnerRunsAdminCli(args, i + 2, seen)) result = true;
    }
  }
  if (!result && i < args.length) {
    const pkg = packageName(args[i].text);
    result =
      ADMIN_CLI_SCRIPT.test(pkg) ||
      (SCRIPT_RUNNERS.includes(pkg) &&
        runnerRunsAdminCli(pkg, args.slice(i + 1)));
  }
  seen.set(start, result);
  return result;
}

/**
 * The admin socket mints an owner sign-in link for anyone who can connect,
 * and every agent runs as the server's OS user. Refuse the recognized ways to
 * use it: a socket client pointed at admin.sock, or a script runner starting
 * admin-cli or the `owner-login` subcommand. A mention is not a use: curl
 * counts only its socket option, so a message body that names admin.sock
 * passes, and a package run on admin-cli as a file (`bunx eslint`) passes.
 */
function usesAdminSocket(command: string): boolean {
  return collectCommands(command).some((cmd) => {
    if (cmd.name === "curl")
      return curlSocketPaths(cmd.args).some((p) => p.includes("admin.sock"));
    if (SOCKET_CLIENTS.includes(cmd.name))
      return cmd.args.some((arg) => arg.text.includes("admin.sock"));
    return (
      SCRIPT_RUNNERS.includes(cmd.name) &&
      runnerRunsAdminCli(cmd.name, cmd.args)
    );
  });
}

/** Suffixes that indicate a template/example file, not real secrets */
const SAFE_SUFFIXES = [".example", ".template", ".sample", ".dist"];

// The shell form an agent most often uses for the Codex login. Only this
// variable is expanded: the other checks match names, not values.
const CODEX_HOME_PREFIX = /^\$(?:CODEX_HOME|\{CODEX_HOME\})(?=\/|$)/;

// The Codex login in the agent's own CODEX_HOME, whatever the directory is
// called (backend-credential-paths.ts), also through a symlink.
function isCodexLogin(
  path: string,
  cwd: unknown,
  codexHome: string | null | undefined,
): boolean {
  const login = codexLoginFile(codexHome);
  if (login === null) return false;
  const expanded = path.replace(CODEX_HOME_PREFIX, () => codexHome!.trim());
  const resolved = resolvePath(expanded, cwd);
  if (resolved === null) return false;
  return resolved === login || realOrNearest(resolved) === realOrNearest(login);
}

function isSensitiveFile(
  filePath: string,
  cwd: unknown,
  codexHome: string | null | undefined,
): boolean {
  // A glob arrives here too (Grep's `glob: "*.pem"` selects the same files a
  // path would). A trailing wildcard is not part of any real name, so drop it
  // and match what is left: `.env*` is a request for `.env`. This is still
  // name matching and not glob analysis - a brace or character-class pattern
  // can name a sensitive file without looking like one.
  const name = basename(filePath).replace(/\*+$/, "");
  const path = filePath.replace(/\*+$/, "");
  // Checked before SAFE_SUFFIXES: a backend login is never a template, and the
  // suffix check returns early, so anything it matched could never be reached.
  if (isBackendCredentialPath(path)) return true;
  if (isCodexLogin(path, cwd, codexHome)) return true;
  // The secret store and the managed variable files. Accident protection, not
  // a boundary: see credential-store-paths.ts.
  const resolved = resolvePath(path, cwd);
  if (resolved !== null && isCredentialStorePath(resolved)) return true;
  if (SAFE_SUFFIXES.some((s) => name.endsWith(s))) return false;
  if (SENSITIVE_EXACT.has(name)) return true;
  // id_* and id_e* select a private key too. Only when a * was stripped: a
  // file named id_e is not a key. Still name matching, so id*, i* and * pass,
  // the same limit as ~/.ssh/*.
  if (
    name !== basename(filePath) &&
    name.startsWith("id_") &&
    SSH_KEY_STEMS.some((stem) => stem.startsWith(name))
  )
    return true;
  return SENSITIVE_PATTERNS.some((p) => p.test(name));
}

function denySecretRead(target: string, tool: string): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: "${basename(target)}" may contain secrets. Agents are not allowed ` +
      `to read sensitive files (.env, private keys, credentials, etc.).\n\n` +
      `${tool} target: ${target}\n\n` +
      `If you need a value from this file, ask the member to provide it.`,
  );
}

// Every agent backend on the box runs under a generic command line (`bun`,
// `node`, `claude`). A pattern aimed at one project's dev server therefore
// matches the office and every other agent too - that is not hypothetical, it
// is how the office has been taken down, by a `pkill -f "server/index.ts"`
// meant for an unrelated project.
//
// This rule is deliberately pattern-independent: it denies name-matching kills
// whatever they are searching for, so it protects offices booted under the old
// `server/index.ts` command line and the current `server/isomux-office.ts` one
// alike, with no list to keep in sync. Kills that name a PID or a port are left
// alone; only the name-matching forms are blocked.
/** Commands that select their victims by name/pattern rather than by PID */
const PATTERN_KILL_COMMANDS = ["pkill", "killall", "killall5"];

/** Commands that turn a name into PIDs, laundering a pattern kill */
const NAME_LOOKUP_COMMANDS = ["pgrep", "pidof"];

function isWrapperName(name: string): boolean {
  return Object.hasOwn(WRAPPERS, name) || COMMAND_KEYWORDS.includes(name);
}

type FlagGrammar = { value: Set<string>; boolean: Set<string> };

// These grammars delimit each binary's own options from its first operand.
// They are local to the tunnel guard and do not make the binaries wrappers for
// the process-kill parser.
const NGROK_FLAGS: FlagGrammar = {
  value: new Set(["--config", "--log", "--log-format", "--log-level"]),
  boolean: new Set(["--help", "--version"]),
};

const TAILSCALE_FLAGS: FlagGrammar = {
  value: new Set(["--socket", "--timeout"]),
  boolean: new Set(),
};

const SSH_FLAGS: FlagGrammar = {
  value: new Set([
    "-B",
    "-b",
    "-c",
    "-D",
    "-E",
    "-e",
    "-F",
    "-I",
    "-i",
    "-J",
    "-L",
    "-l",
    "-m",
    "-O",
    "-o",
    "-P",
    "-p",
    "-Q",
    "-R",
    "-S",
    "-W",
    "-w",
  ]),
  boolean: new Set([
    "-4",
    "-6",
    "-A",
    "-a",
    "-C",
    "-f",
    "-G",
    "-g",
    "-K",
    "-k",
    "-M",
    "-N",
    "-n",
    "-q",
    "-s",
    "-T",
    "-t",
    "-V",
    "-v",
    "-X",
    "-x",
    "-Y",
    "-y",
  ]),
};

/** Does this flag take the next token, stand alone, or is it unrecognized? */
function classifyFlag(
  flag: string,
  grammar: FlagGrammar | undefined,
): "value" | "boolean" | "unknown" {
  if (!grammar) return "unknown";
  if (grammar.value.has(flag)) return "value";
  if (grammar.boolean.has(flag)) return "boolean";
  // `--user=nil` carries its own value.
  if (flag.startsWith("--")) return flag.includes("=") ? "boolean" : "unknown";
  // A short cluster (`-rt`, `-lc`) is every letter at once. Only the last
  // letter can take a value; anything unrecognized makes the whole thing so.
  const letters = flag.slice(1);
  if (!/^[A-Za-z0-9]+$/.test(letters)) return "unknown";
  for (let i = 0; i < letters.length; i++) {
    const single = `-${letters[i]}`;
    if (grammar.boolean.has(single)) continue;
    if (grammar.value.has(single))
      return i === letters.length - 1 ? "value" : "unknown";
    return "unknown";
  }
  return "boolean";
}

const PATTERN_KILL_REASON =
  "Killing processes by name pattern also hits processes you don't own. " +
  "Target what you started instead: by port or PID.";

/** One shell word, plus whether any of it arrived inside quotes.
 *
 *  `redirect` marks the target of an input redirection (`< file`), which is a
 *  file the command READS but never a positional operand. Only produced when a
 *  caller opts in (see parseCommands' `keepInputTargets`); the process-kill
 *  guard has no use for it and keeps the default. */
type ShellWord = {
  text: string;
  quoted: boolean;
  /** `string`: a here-string or heredoc body (stdin data, or a shell's
   *  script), or the literal text piped into the command (parseCommands). */
  redirect?: "input" | "output" | "string";
  dynamic?: boolean;
  /** The word as written, with its quotes and substitution bodies. */
  raw?: string;
  /**
   * Each `$` bash expands (in bare text or in "..."), as its offset in text,
   * and whether it was inside quotes. A `$` from '...', $'...' or \$ is none.
   * end: for a bare $NAME, the offset where the name ends; a quote or an
   * escape can end it where the text does not show it ("$C"t, $C\t).
   */
  refs?: { at: number; quoted: boolean; end?: number }[];
  /** The offset in text where each quoted part starts, empty ones too. */
  quotedAt?: number[];
  /**
   * The ranges of text that stand for a value the hook does not know, each
   * one character long. Only a sed script word has them (sedHoledWord).
   */
  holes?: SedHole[];
  /**
   * Each command substitution ($(...) or `...`, not $((...))), as its offset
   * in text, and whether it was inside double quotes.
   */
  outputAt?: { at: number; quoted: boolean }[];
};

/** Optional control-flow view; other policy checks keep their flat command
 *  list. `arithmetic` holds the arithmetic bodies on the command
 *  (spanSubstitutions): they assign names (collectVariables). */
type ShellSyntax =
  | {
      words: ShellWord[];
      substitutions: ShellSyntax[][];
      arithmetic?: string[];
    }
  | { operator: string };

/**
 * A resolved command: the program being run, and the words after it.
 * `wrapper` marks a wrapper listed for its own payloads and writes (the
 * command it runs is listed too). `cwd` holds the directory changes its
 * wrappers make before it runs, in order.
 */
type EffectiveCommand = {
  name: string;
  args: ShellWord[];
  wrapper?: true;
  cwd?: CwdStep[];
  /** Run as a coproc. */
  coproc?: true;
  /** Run outside this shell: a coproc, or by a wrapper program (env,
   *  timeout, sudo); builtin and command run the shell's own builtins. */
  child?: true;
};

/** A wrapper's directory change: a directory word, a user's home, or unknown. */
type CwdStep = ShellWord | "home" | "unknown";

/**
 * Results shared by the checks of one checkBashSafety call. Each check parses
 * and resolves the line itself, so without this one call parses it about 25
 * times. The memoized functions read only their string and flags: a function
 * that starts to read another input (cwd, shell, home, env) adds it to the
 * key or leaves the memo. Callers must not change a cached result.
 */
type EvaluationMemo = {
  /** Indexed by keepInputTargets + 2 * keepOutputTargets. */
  parses: Map<string, ShellWord[][]>[];
  lines: Map<string, string[]>;
  /** Indexed by keepInputTargets. */
  commands: Map<string, EffectiveCommand[]>[];
  /** lineVariables, by line. */
  variables: Map<string, Variables>;
  /** commandCandidates, by word list. */
  candidates: WeakMap<ShellWord[], EffectiveCommand[]>;
  /** linePayloads, by line. */
  linePayloads: Map<string, LinePayloads>;
  /** Set when a word list's wrappers took more than WRAPPER_STEP_CAP steps. */
  pastWrapperCap: boolean;
  /** The payloads and payload text the line has left (spendPayload). */
  payloads: FindBudget;
};
let memo: EvaluationMemo | null = null;

function memoized<T>(map: Map<string, T>, key: string, compute: () => T): T {
  let value = map.get(key);
  if (value === undefined) {
    value = compute();
    map.set(key, value);
  }
  return value;
}

const CLOSERS: Record<string, string> = { "(": ")", "{": "}", "[": "]" };

/**
 * The index of the bracket that closes the (, { or [ at open, as bash finds
 * it: past escapes, quotes and nested $( ), ${ } and backticks. In a command
 * list ("command") a # at word start is a comment to the end of the line;
 * in "double" (a ${ } inside double quotes) a ' is a plain character. The
 * end of cmd when nothing closes it. A case pattern's bare ) still closes
 * early. Throws TooDeep past NESTING_CAP levels of brackets.
 */
function matchClose(
  cmd: string,
  open: number,
  mode: "command" | "word" | "double",
): number {
  if (closeMemo.cmd !== cmd) closeMemo = { cmd, ends: new Map() };
  const key = `${open}:${mode}`;
  const known = closeMemo.ends.get(key);
  if (known !== undefined) return known;
  if (closeDepth >= NESTING_CAP) throw new TooDeep();
  closeDepth++;
  let end: number;
  try {
    end = scanClose(cmd, open, mode);
  } finally {
    closeDepth--;
  }
  closeMemo.ends.set(key, end);
  return end;
}

// matchClose's answers for the string it last scanned. A nested $(( is read
// as arithmetic first and as a command when that fails, and each ( in
// command position may open a bare (( )), so without them the work grows
// with the square of the length or doubles per level.
let closeMemo: { cmd: string; ends: Map<string, number> } = {
  cmd: "",
  ends: new Map(),
};
let closeDepth = 0;

/** Brackets and substitutions nested deeper than this, or payloads past the
 *  payload budget (spendPayload), are not checked: checkBashSafety refuses
 *  the command (TooDeep). */
const NESTING_CAP = 100;
class TooDeep extends Error {}

function scanClose(
  cmd: string,
  open: number,
  mode: "command" | "word" | "double",
): number {
  const opener = cmd[open];
  const closer = CLOSERS[opener];
  for (let i = open + 1; i < cmd.length; i++) {
    const c = cmd[i];
    if (c === "\\") i++;
    else if (c === "'" && mode !== "double") {
      const close = cmd.indexOf("'", i + 1);
      i = close === -1 ? cmd.length : close;
    } else if (c === "$" && cmd[i + 1] === "'" && mode !== "double")
      i = decodeAnsiC(cmd, i + 2).end;
    else if (c === '"') i = doubleQuoteEnd(cmd, i);
    else if (c === "`") i = backtickEnd(cmd, i);
    else if (c === "$" && (cmd[i + 1] === "(" || cmd[i + 1] === "{"))
      i = expansionEnd(cmd, i + 1, mode === "double");
    else if (
      mode === "command" &&
      c === "#" &&
      /[\s;&|()<>]/.test(cmd[i - 1])
    ) {
      const newline = cmd.indexOf("\n", i);
      i = newline === -1 ? cmd.length : newline - 1;
    } else if (c === opener) i = matchClose(cmd, i, mode);
    else if (c === closer) return i;
  }
  return cmd.length;
}

/** The index of the " that closes the string opened at open, or the end. */
function doubleQuoteEnd(cmd: string, open: number): number {
  for (let i = open + 1; i < cmd.length; i++) {
    const c = cmd[i];
    if (c === "\\") i++;
    else if (c === '"') return i;
    else if (c === "`") i = backtickEnd(cmd, i);
    else if (c === "$" && (cmd[i + 1] === "(" || cmd[i + 1] === "{"))
      i = expansionEnd(cmd, i + 1, true);
  }
  return cmd.length;
}

/** The index of the backtick that closes the one at open, or the end. */
function backtickEnd(cmd: string, open: number): number {
  for (let i = open + 1; i < cmd.length; i++) {
    if (cmd[i] === "\\") i++;
    else if (cmd[i] === "`") return i;
  }
  return cmd.length;
}

/** The index of the bracket that closes the $( or ${ whose bracket is at
 *  open: arithmetic, a command substitution or a parameter expansion. */
function expansionEnd(cmd: string, open: number, quoted: boolean): number {
  if (cmd[open] === "{")
    return matchClose(cmd, open, quoted ? "double" : "word");
  const arithmetic = arithmeticEnd(cmd, open);
  return arithmetic === -1 ? matchClose(cmd, open, "command") : arithmetic;
}

/**
 * The index of the last ) of the arithmetic whose (( starts at open, or -1
 * when it is not arithmetic. bash reads (( as arithmetic when the ) that
 * closes the second ( comes right before the one that closes the first:
 * `$((a); b)` and `((a) && b)` are command lists.
 */
function arithmeticEnd(cmd: string, open: number): number {
  if (cmd[open] !== "(" || cmd[open + 1] !== "(") return -1;
  const inner = matchClose(cmd, open + 1, "word");
  return cmd[inner + 1] === ")" ? inner + 1 : -1;
}

/**
 * The $(( )) or $[ ] that starts with the $ at `at`: the index of its last
 * character and its body, or null when there is none.
 */
function arithmeticExpansion(
  cmd: string,
  at: number,
): { end: number; body: string } | null {
  if (cmd[at] !== "$") return null;
  if (cmd[at + 1] === "[") {
    const end = matchClose(cmd, at + 1, "word");
    return end < cmd.length ? { end, body: cmd.slice(at + 2, end) } : null;
  }
  const end = arithmeticEnd(cmd, at + 1);
  return end === -1 ? null : { end, body: cmd.slice(at + 3, end - 1) };
}

/**
 * What runs in a span that is not a command line (an arithmetic body, the
 * word of a ${ }, an extglob group), and the arithmetic in it. `commands`
 * are the bodies of its command and process substitutions, also those
 * inside nested arithmetic and ${ }. `arithmetic` is each arithmetic body (the span
 * itself when `arithmetic` is set), each command substitution in it standing
 * as $() and each nested arithmetic as 0. Quotes are not skipped: a $( ) in
 * single quotes is read as a command too.
 */
function spanSubstitutions(
  text: string,
  arithmetic: boolean,
): { commands: string[]; arithmetic: string[] } {
  const commands: string[] = [];
  const bodies: string[] = [];
  let plain = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") {
      plain += text.slice(i, i + 2);
      i++;
      continue;
    }
    if (c === "`") {
      const end = backtickEnd(text, i);
      commands.push(text.slice(i + 1, end));
      plain += "$()";
      i = end;
      continue;
    }
    const expansion = arithmeticExpansion(text, i);
    if (expansion) {
      const inner = spanSubstitutions(expansion.body, true);
      commands.push(...inner.commands);
      bodies.push(...inner.arithmetic);
      plain += "0";
      i = expansion.end;
      continue;
    }
    // $( ), and outside arithmetic (where `a <(b)` compares) a process
    // substitution: `${a:->(cmd)}` runs cmd.
    if (
      (c === "$" || (!arithmetic && (c === "<" || c === ">"))) &&
      text[i + 1] === "("
    ) {
      const end = matchClose(text, i + 1, "command");
      commands.push(text.slice(i + 2, end));
      plain += "$()";
      i = end;
      continue;
    }
    plain += c;
  }
  return { commands, arithmetic: arithmetic ? [plain, ...bodies] : bodies };
}

// A name an arithmetic expression assigns: `x = 1`, `x += 1`, `x <<= 1`,
// `x++`, `--x`. `==`, `<=`, `>=` and `!=` compare. An element, `x[i] = 1`,
// is an assignment after a ] (ELEMENT_ASSIGNMENT).
const ARITHMETIC_ASSIGNMENT =
  /(?<![\w$])([A-Za-z_]\w*)\s*(?:(?:[-+*/%&^|]|<<|>>)?=(?!=)|\+\+|--)|(?:\+\+|--)\s*([A-Za-z_]\w*)/g;
const ELEMENT_ASSIGNMENT = /\]\s*(?:(?:[-+*/%&^|]|<<|>>)?=(?!=)|\+\+|--)/g;

/** The names an arithmetic expression may assign. Linear in the text. */
function arithmeticAssignments(text: string): string[] {
  const names = [...text.matchAll(ARITHMETIC_ASSIGNMENT)].map(
    (match) => match[1] ?? match[2],
  );
  if (!text.includes("]")) return names;
  const { openOf } = bracketPairs(text, "[", "]");
  for (const match of text.matchAll(ELEMENT_ASSIGNMENT)) {
    // The name before the [ that this ] closes. Each [ has its own run of
    // name characters, so the walks do not overlap.
    let start = openOf[match.index];
    while (start > 0 && /\s/.test(text[start - 1])) start--;
    const end = start;
    while (start > 0 && /\w/.test(text[start - 1])) start--;
    if (/^[A-Za-z_]/.test(text.slice(start, end)))
      names.push(text.slice(start, end));
  }
  return names;
}

/**
 * Where each open and close bracket of a kind pairs, in one pass. Quotes
 * are not skipped. An open with no close pairs with the end of the text
 * (closeOf), a close with no open with -1 (openOf).
 */
function bracketPairs(
  text: string,
  open: string,
  close: string,
): { closeOf: Int32Array; openOf: Int32Array } {
  const closeOf = new Int32Array(text.length).fill(text.length);
  const openOf = new Int32Array(text.length).fill(-1);
  const stack: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === open) stack.push(i);
    else if (text[i] === close && stack.length) {
      const at = stack.pop()!;
      closeOf[at] = i;
      openOf[i] = at;
    }
  }
  return { closeOf, openOf };
}

/**
 * The element subscripts in a word: the text in a [ ] after a name, or at
 * the start of the word (an element of a=([i]=v)). A nested one is part of
 * the outer one; a [ with no ] runs to the end of the word.
 */
function subscripts(text: string): string[] {
  if (!text.includes("[")) return [];
  const { closeOf } = bracketPairs(text, "[", "]");
  const parts: string[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "[" || (i > 0 && !/\w/.test(text[i - 1]))) continue;
    parts.push(text.slice(i + 1, closeOf[i]));
    i = closeOf[i];
  }
  return parts;
}

/**
 * The offset and length text of each ${NAME:offset:length} in a word, also
 * ${@:...} and ${a[i]:...}; not the ${NAME:-w} operators. A nested one is
 * part of the outer one; a ${ with no } runs to the end of the word.
 */
function substringParts(text: string): string[] {
  if (!text.includes("${")) return [];
  const braces = bracketPairs(text, "{", "}");
  const brackets = bracketPairs(text, "[", "]");
  const name = /[A-Za-z_]\w*|[0-9]+|[@*]/y;
  const parts: string[] = [];
  for (let i = 0; i < text.length - 1; i++) {
    if (text[i] !== "$" || text[i + 1] !== "{") continue;
    name.lastIndex = i + 2;
    const match = name.exec(text);
    if (!match) continue;
    let at = name.lastIndex;
    if (text[at] === "[") at = brackets.closeOf[at] + 1;
    if (text[at] !== ":" || /^[-=?+]?$/.test(text[at + 1] ?? "")) continue;
    const end = braces.closeOf[i + 1];
    parts.push(text.slice(at + 1, end));
    i = end;
  }
  return parts;
}

/** Arithmetic text as bash evaluates it: without quotes and line
 *  continuations. Removing more only finds more names. */
function arithmeticText(text: string): string {
  return text.replace(/\\\n/g, "").replace(/["'\\]/g, "");
}

// A name arithmetic reads: not part of a number such as 0x1f or 16#ff, and
// not a reference such as $x, which is expanded first.
const ARITHMETIC_NAME = /(?<![\w$#])[A-Za-z_]\w*/g;
// ${!NAME}, ${!NAME[i]} and ${!NAME<operator>...} (${!NAME@Q} too): bash
// reads the value of NAME as a name. Not ${!NAME*} or ${!NAME@}, which
// list names.
const INDIRECT_REFERENCE = /\$\{!([A-Za-z_]\w*)(?!\w|[*@]\})/g;
// An integer operator of [[ ]]: both operands are arithmetic.
const TEST_INTEGER_OPERATORS = ["-eq", "-ne", "-lt", "-le", "-gt", "-ge"];

/**
 * The names an arithmetic text may assign: those it writes (`x = 1`), and,
 * as bash evaluates the value of a name it reads as an expression, those the
 * values it reads assign, followed through values of values (`y=x=5;
 * $((y))`). `text` holds references as written; `output` marks command output
 * in it. `any`: the text may assign any name, as it holds text the hook does
 * not know (command output, an unknown value). `texts`: each text it
 * evaluates that the hook knows, the expanded text and the values it
 * follows, also when another part is unknown: bash expands the references in
 * their subscripts, ${N:=w} included.
 * `payloads` (task 00553c4f): bash expands the subscript of an element it
 * reads (a[$(cmd)]), so each $( ) and backtick body in a subscript of the
 * text, its expansion and the values it reads is a command line that may
 * run; with `subscript`, the text is itself a subscript, so all of it.
 */
function arithmeticTargets(
  text: string,
  output: boolean,
  variables: Variables,
  subscript = true,
): { names: Set<string>; any: boolean; texts: string[]; payloads: string[] } {
  const names = new Set<string>();
  const seen = new Set<string>();
  const texts: string[] = [];
  const followed = new Set<string>();
  const payloads: string[] = [];
  let any = output;
  const collect = (part: string) => {
    for (const body of spanSubstitutions(part, true).commands)
      if (body.trim()) payloads.push(body);
  };
  if (subscript) collect(text);
  const follow = (expanded: string) => {
    texts.push(expanded);
    for (const part of subscripts(expanded)) collect(part);
    // A reference the expansion left as written (its name may hold a
    // value the hook does not know) still gives each value it knows.
    for (const match of expanded.matchAll(VARIABLE_REFERENCE)) {
      const name = match[2] ?? match[3];
      if (!name || followed.has(name)) continue;
      followed.add(name);
      for (const value of variables.get(name)?.values ?? []) follow(value.text);
    }
    const plain = arithmeticText(expanded);
    for (const name of arithmeticAssignments(plain)) names.add(name);
    for (const [name] of plain.matchAll(ARITHMETIC_NAME)) {
      if (seen.has(name)) continue;
      seen.add(name);
      const variable = variables.get(name);
      if (
        BASH_SET_NAMES.has(name) ||
        (variable
          ? variable.unknown || variable.unresolvable
          : variables.untrackedUnknown)
      )
        any = true;
      // The known values of an unknown name may still be read.
      for (const value of variable?.values ?? []) follow(value.text);
    }
  };
  const expansion = expandVariables({ text }, variables);
  if (expansion.unknown || expansion.unresolvable) any = true;
  for (const result of expansion.results) follow(result.text);
  return { names, any, texts, payloads };
}

const ANSI_C_ESCAPES: Record<string, string> = {
  a: "\x07",
  b: "\b",
  e: "\x1b",
  E: "\x1b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
  v: "\v",
  "\\": "\\",
  "'": "'",
  '"': '"',
  "?": "?",
};

/**
 * The body of a `$'…'` word that starts at `start`, and the index of its
 * closing quote. Decodes the escapes in ANSI_C_ESCAPES, `\xHH`, `\NNN`
 * (octal), `\uHHHH`, `\UHHHHHHHH` and `\cX`. Any other escape keeps its
 * backslash, as bash does. A decoded NUL ends the value, as it does in bash;
 * the rest of the span up to the closing quote is still consumed.
 */
function decodeAnsiC(
  cmd: string,
  start: number,
): { text: string; end: number } {
  let text = "";
  let ended = false;
  let i = start;
  while (i < cmd.length && cmd[i] !== "'") {
    let ch: string;
    const next = cmd[i + 1];
    if (cmd[i] !== "\\" || next === undefined) {
      ch = cmd[i++];
    } else {
      const numeric =
        next === "x"
          ? /^[0-9a-fA-F]{1,2}/.exec(cmd.slice(i + 2))
          : next === "u"
            ? /^[0-9a-fA-F]{1,4}/.exec(cmd.slice(i + 2))
            : next === "U"
              ? /^[0-9a-fA-F]{1,8}/.exec(cmd.slice(i + 2))
              : null;
      if (numeric) {
        const code = parseInt(numeric[0], 16);
        ch = code <= 0x10ffff ? String.fromCodePoint(code) : "�";
        i += 2 + numeric[0].length;
      } else if (/[0-7]/.test(next)) {
        const octal = /^[0-7]{1,3}/.exec(cmd.slice(i + 1))![0];
        ch = String.fromCharCode(parseInt(octal, 8) & 0xff);
        i += 1 + octal.length;
      } else if (next === "c" && i + 2 < cmd.length && cmd[i + 2] !== "'") {
        // `\cX` is control-X; `\c\\` spells the backslash with two.
        const target = cmd[i + 2];
        ch =
          target === "?"
            ? "\x7f"
            : String.fromCharCode(target.toUpperCase().charCodeAt(0) & 0x1f);
        i += target === "\\" && cmd[i + 3] === "\\" ? 4 : 3;
      } else if (next in ANSI_C_ESCAPES) {
        ch = ANSI_C_ESCAPES[next];
        i += 2;
      } else {
        ch = cmd.slice(i, i + 2);
        i += 2;
      }
    }
    if (ch === "\0") ended = true;
    if (!ended) text += ch;
  }
  return { text, end: i };
}

/**
 * Parse a command line into the words of each command it runs, honoring quotes.
 *
 * Quoting is the whole point: a separator inside quotes is DATA, so
 * `echo "prose; pkill -f bun"` must stay one `echo` with one argument, while
 * `bash -c 'pkill -f bun'` really does execute pkill. Deleting quote characters
 * globally cannot tell those apart, so instead quoted spans are consumed into a
 * single word and only `bash -c`-style payloads are re-parsed (by the caller,
 * which knows it is looking at an interpreter).
 *
 * Command substitutions are parsed as commands in their own right - they run.
 * Inside single quotes they don't, which falls out of consuming those spans
 * whole. The substitution leaves a `$()` placeholder in the surrounding word so
 * it still reads as "not a literal PID".
 */
function parseCommands(
  cmd: string,
  keepInputTargets = false,
  keepOutputTargets = false,
  syntax?: ShellSyntax[],
): ShellWord[][] {
  // A guard only: each nested parse sits in a span matchClose has already
  // matched to its full depth, and it throws first. Backticks, which skip
  // matchClose, double their escapes per level.
  if (parseDepth >= NESTING_CAP) throw new TooDeep();
  parseDepth++;
  try {
    // A syntax call fills the caller's array, so it always parses.
    if (!memo || syntax)
      return parseUncached(cmd, keepInputTargets, keepOutputTargets, syntax);
    return memoized(
      memo.parses[Number(keepInputTargets) + 2 * Number(keepOutputTargets)],
      cmd,
      () => parseUncached(cmd, keepInputTargets, keepOutputTargets),
    );
  } finally {
    parseDepth--;
  }
}
let parseDepth = 0;

function parseUncached(
  cmd: string,
  keepInputTargets: boolean,
  keepOutputTargets: boolean,
  syntax?: ShellSyntax[],
): ShellWord[][] {
  const commands: ShellWord[][] = [];
  let words: ShellWord[] = [];
  let cur = "";
  let curQuoted = false;
  let curDynamic = false;
  let curRefs: { at: number; quoted: boolean }[] = [];
  let curQuotedAt: number[] = [];
  let curOutputAt: { at: number; quoted: boolean }[] = [];
  let substitutions: ShellSyntax[][] = [];
  let arithmetic: string[] = [];
  let dropWord = false; // set after a redirection operator: its target is noise
  let keepAsRedirect: false | "input" | "output" | "string" | "dup" = false;
  // The text the previous command of a pipeline writes (pipedText).
  let pipeInto: ShellWord | null = null;
  let lastWords: ShellWord[] = [];
  let wordStart = -1;
  let i = 0;
  const mark = () => {
    if (wordStart < 0) wordStart = i;
  };

  const endWord = () => {
    const raw = wordStart < 0 ? cur : cmd.slice(wordStart, i);
    wordStart = -1;
    // An explicit empty word (`''`, `""`) is still an argument: `git -C ''`
    // gives -C its value rather than the next word.
    if (!cur && !curQuoted) return;
    const expansion = {
      ...(curRefs.length ? { refs: curRefs } : {}),
      ...(curQuotedAt.length ? { quotedAt: curQuotedAt } : {}),
      ...(curOutputAt.length ? { outputAt: curOutputAt } : {}),
    };
    if (!dropWord)
      words.push({
        text: cur,
        quoted: curQuoted,
        dynamic: curDynamic,
        raw,
        ...expansion,
      });
    else if (
      keepAsRedirect &&
      // `>&WORD` duplicates a descriptor when WORD is a number or `-`, and
      // otherwise writes the file WORD, as `&>` does.
      !(keepAsRedirect === "dup" && !curQuoted && /^(?:\d+-?|-)$/.test(cur))
    )
      words.push({
        text: cur,
        quoted: curQuoted,
        dynamic: curDynamic,
        redirect: keepAsRedirect === "dup" ? "output" : keepAsRedirect,
        raw,
        ...expansion,
      });
    dropWord = false;
    keepAsRedirect = false;
    cur = "";
    curQuoted = false;
    curDynamic = false;
    curRefs = [];
    curQuotedAt = [];
    curOutputAt = [];
  };
  const endCommand = () => {
    endWord();
    if (pipeInto !== null && words.length) words.push(pipeInto);
    pipeInto = null;
    lastWords = words;
    if (words.length) commands.push(words);
    if (words.length || substitutions.length || arithmetic.length)
      syntax?.push({
        words,
        substitutions,
        ...(arithmetic.length ? { arithmetic } : {}),
      });
    words = [];
    substitutions = [];
    arithmetic = [];
  };
  // A span that is not a command line (spanSubstitutions): its command
  // substitutions run, and its arithmetic may assign names.
  const parseSpan = (text: string, isArithmetic: boolean) => {
    const span = spanSubstitutions(text, isArithmetic);
    for (const body of span.commands) {
      const nested: ShellSyntax[] = [];
      commands.push(
        ...parseCommands(
          body,
          keepInputTargets,
          keepOutputTargets,
          syntax ? nested : undefined,
        ),
      );
      if (syntax) substitutions.push(nested);
    }
    arithmetic.push(...span.arithmetic);
  };

  while (i < cmd.length) {
    const ch = cmd[i];
    if (!" \t;|&\n()<>".includes(ch) && !(syntax && ch === "#" && !cur)) mark();

    // $(( )) and $[ ] give a number: only the substitutions in them run.
    const expansion = arithmeticExpansion(cmd, i);
    if (expansion) {
      parseSpan(expansion.body, true);
      curDynamic = true;
      cur += "$()";
      i = expansion.end + 1;
      continue;
    }
    if (ch === "$" && cmd[i + 1] === "(") {
      const end = matchClose(cmd, i + 1, "command");
      const nested: ShellSyntax[] = [];
      commands.push(
        ...parseCommands(
          cmd.slice(i + 2, end),
          keepInputTargets,
          keepOutputTargets,
          syntax ? nested : undefined,
        ),
      );
      if (syntax) substitutions.push(nested);
      curDynamic = true;
      curOutputAt.push({ at: cur.length, quoted: false });
      cur += "$()";
      i = end + 1;
      continue;
    }
    if (ch === "`") {
      const end = cmd.indexOf("`", i + 1);
      const stop = end === -1 ? cmd.length : end;
      const nested: ShellSyntax[] = [];
      commands.push(
        ...parseCommands(
          cmd.slice(i + 1, stop),
          keepInputTargets,
          keepOutputTargets,
          syntax ? nested : undefined,
        ),
      );
      if (syntax) substitutions.push(nested);
      curDynamic = true;
      curOutputAt.push({ at: cur.length, quoted: false });
      cur += "``";
      i = stop + 1;
      continue;
    }
    if (ch === "$" && cmd[i + 1] === "'") {
      // ANSI-C quoting: `$'--hard'` is the word `--hard`. Nothing inside runs.
      const { text, end } = decodeAnsiC(cmd, i + 2);
      curQuotedAt.push(cur.length);
      cur += text;
      curQuoted = true;
      i = end + 1;
      continue;
    }
    if (ch === "'") {
      // Single quotes are literal all the way to the closing quote.
      const end = cmd.indexOf("'", i + 1);
      const stop = end === -1 ? cmd.length : end;
      curQuotedAt.push(cur.length);
      cur += cmd.slice(i + 1, stop);
      curQuoted = true;
      i = stop + 1;
      continue;
    }
    if (ch === '"') {
      // Double quotes keep substitutions live, so walk them rather than slice.
      curQuoted = true;
      curQuotedAt.push(cur.length);
      i++;
      while (i < cmd.length && cmd[i] !== '"') {
        // In double quotes a backslash escapes only $ ` " \ and a newline
        // (which it removes); before any other character it stays.
        if (cmd[i] === "\\") {
          const next = cmd[i + 1];
          if (next !== undefined && '$`"\\\n'.includes(next)) {
            if (next !== "\n") cur += next;
            i += 2;
          } else {
            cur += "\\";
            i++;
          }
          continue;
        }
        const quotedExpansion = arithmeticExpansion(cmd, i);
        if (quotedExpansion) {
          parseSpan(quotedExpansion.body, true);
          curDynamic = true;
          cur += "$()";
          i = quotedExpansion.end + 1;
          continue;
        }
        if (cmd[i] === "$" && cmd[i + 1] === "(") {
          const end = matchClose(cmd, i + 1, "command");
          const nested: ShellSyntax[] = [];
          commands.push(
            ...parseCommands(
              cmd.slice(i + 2, end),
              keepInputTargets,
              keepOutputTargets,
              syntax ? nested : undefined,
            ),
          );
          if (syntax) substitutions.push(nested);
          curDynamic = true;
          curOutputAt.push({ at: cur.length, quoted: true });
          cur += "$()";
          i = end + 1;
          continue;
        }
        if (cmd[i] === "`") {
          const end = cmd.indexOf("`", i + 1);
          const stop = end === -1 ? cmd.length : end;
          const nested: ShellSyntax[] = [];
          commands.push(
            ...parseCommands(
              cmd.slice(i + 1, stop),
              keepInputTargets,
              keepOutputTargets,
              syntax ? nested : undefined,
            ),
          );
          if (syntax) substitutions.push(nested);
          curDynamic = true;
          curOutputAt.push({ at: cur.length, quoted: true });
          cur += "``";
          i = stop + 1;
          continue;
        }
        if (cmd[i] === "$") {
          curDynamic = true;
          curRefs.push(bareReference(cmd, i, cur.length, true));
        }
        cur += cmd[i];
        i++;
      }
      i++;
      continue;
    }
    if (ch === "\\") {
      // An escape only protects the next character; `p\kill` runs pkill.
      if (i + 1 < cmd.length && cmd[i + 1] !== "\n") cur += cmd[i + 1];
      i += 2;
      continue;
    }
    if ((ch === "<" || ch === ">") && cmd[i + 1] === "(" && !cur) {
      // Process substitution: the command runs, and the word is the
      // /dev/fd path bash gives it.
      const end = matchClose(cmd, i + 1, "command");
      const nested: ShellSyntax[] = [];
      commands.push(
        ...parseCommands(
          cmd.slice(i + 2, end),
          keepInputTargets,
          keepOutputTargets,
          syntax ? nested : undefined,
        ),
      );
      if (syntax) substitutions.push(nested);
      if (wordStart < 0) wordStart = i;
      cur += "/dev/fd/63";
      i = end + 1;
      continue;
    }
    if (ch === ">" || ch === "<") {
      // Skip the operator (`>`, `>>`, `2>&1`, `&>`) and drop its target.
      // A lone `<` is the exception a reader check cares about: its target is a
      // file being read. `<<` / `<<<` are heredoc and here-string, whose bodies
      // are DATA (`cat <<< '.env'` reads no file), and `<&3` names a descriptor.
      // An unquoted number written against the operator (`2>`, `3<`) is the
      // descriptor too, not an operand: `cp a b 2>/dev/null` copies to `b`.
      if (/^\d+$/.test(cur) && !curQuoted && !dropWord) cur = "";
      endWord();
      // Consume the whole run of the operator character first, so `<<<` is one
      // here-string operator rather than three input redirections.
      let run = 0;
      while (i < cmd.length && cmd[i] === ch) {
        run++;
        i++;
      }
      // `<>` opens its file to read and write; `>|` writes as `>` does.
      const readWrite = ch === "<" && run === 1 && cmd[i] === ">";
      if (readWrite || (ch === ">" && cmd[i] === "|")) i++;
      let toDescriptor = false;
      while (i < cmd.length && (cmd[i] === ">" || cmd[i] === "&")) {
        toDescriptor = true;
        i++;
      }
      dropWord = true;
      keepAsRedirect = readWrite
        ? keepOutputTargets
          ? "output"
          : keepInputTargets
            ? "input"
            : false
        : ch === "<" && run === 3
          ? "string"
          : keepInputTargets && ch === "<" && run === 1 && !toDescriptor
            ? "input"
            : keepOutputTargets && ch === ">"
              ? toDescriptor
                ? "dup"
                : "output"
              : false;
      continue;
    }
    if (ch === ";" || ch === "|" || ch === "&" || ch === "\n") {
      // &> and &>> redirect both descriptors; their ampersand is not a job.
      if (ch === "&" && cmd[i + 1] === ">") {
        i++;
        continue;
      }
      endCommand();
      const paired = (ch === "&" || ch === "|") && cmd[i + 1] === ch;
      const pipeBoth = ch === "|" && cmd[i + 1] === "&";
      if (ch === "|" && !paired) pipeInto = pipedText(lastWords);
      syntax?.push({ operator: pipeBoth ? "|&" : paired ? ch + ch : ch });
      i += paired || pipeBoth ? 2 : 1;
      continue;
    }
    // An extglob group (@(a|b), !(x), +( *( ?( ) is part of its word. A
    // lone ! before ( is the negation of a subshell.
    // A substitution in the group runs. An unclosed group is not one.
    const groupEnd =
      ch === "(" && /[@!+*?]$/.test(cur) && cur !== "!"
        ? matchClose(cmd, i, "word")
        : cmd.length;
    if (groupEnd < cmd.length) {
      const end = groupEnd;
      parseSpan(cmd.slice(i + 1, end), false);
      curDynamic = true;
      cur += cmd.slice(i, end + 1);
      i = end + 1;
      continue;
    }
    // A bare (( )) where a command starts is arithmetic, as the head of
    // `for (( ; ; ))` is. `time` is a reserved word too.
    if (
      ch === "(" &&
      !cur &&
      !curQuoted &&
      !dropWord &&
      words.every(
        (word) =>
          !word.quoted &&
          (COMMAND_KEYWORDS.includes(word.text) ||
            word.text === "for" ||
            word.text === "time"),
      )
    ) {
      const end = arithmeticEnd(cmd, i);
      if (end !== -1) {
        parseSpan(cmd.slice(i + 2, end - 1), true);
        i = end + 1;
        continue;
      }
    }
    if (ch === "(" || ch === ")") {
      endCommand();
      syntax?.push({ operator: ch });
      i++;
      continue;
    }
    if (ch === " " || ch === "\t") {
      endWord();
      i++;
      continue;
    }
    if (syntax && ch === "#" && !cur) {
      while (i < cmd.length && cmd[i] !== "\n") i++;
      continue;
    }
    if (ch === "$") {
      curRefs.push(bareReference(cmd, i, cur.length, false));
      // bash keeps ${...} one word, also with blanks or operators inside,
      // and runs the substitutions in its word (${x:-$(cmd)}).
      const end = cmd[i + 1] === "{" ? matchClose(cmd, i + 1, "word") : -1;
      if (end !== -1 && end < cmd.length) {
        parseSpan(cmd.slice(i + 2, end), false);
        curDynamic = true;
        cur += cmd.slice(i, end + 1);
        i = end + 1;
        continue;
      }
    }
    if ("$*?[]{}".includes(ch)) curDynamic = true;
    cur += ch;
    i++;
  }
  endCommand();
  return commands;
}

/** One option a wrapper's words hold, with the word that holds its value. */
type WrapperOption = { name: string; value?: ShellWord; at: number };

/** A wrapper's words before the command: its options, its operands, and
 *  each index of `args` where the command may start. */
type WrapperParse = {
  options: WrapperOption[];
  operands: ShellWord[];
  starts: number[];
};

/** How one option word reads: the options it names, and its value. */
function readWrapperOption(
  text: string,
  spec: WrapperSpec,
): { names: string[]; value?: string; takesNext: boolean; unsure: boolean } {
  if (spec.numeric && /^-\d+$/.test(text))
    return { names: [text], takesNext: false, unsure: false };
  if (text.startsWith("--")) {
    const eq = text.indexOf("=");
    const bare = text.slice(2, eq === -1 ? undefined : eq);
    const all = [...(spec.longValue ?? []), ...(spec.longFlag ?? [])];
    const readings =
      spec.prefixes === false
        ? all.includes(bare)
          ? [bare]
          : []
        : longReadings(bare, all);
    const names = readings.map((reading) => `--${reading}`);
    if (eq !== -1)
      return {
        names,
        value: text.slice(eq + 1),
        takesNext: false,
        unsure: false,
      };
    // Unknown: it may take the next word. Ambiguous: some readings do.
    const values = readings.filter((r) => spec.longValue?.includes(r));
    if (readings.length && values.length === readings.length)
      return { names, takesNext: true, unsure: false };
    return {
      names,
      takesNext: false,
      unsure: readings.length === 0 || values.length > 0,
    };
  }
  // A cluster: the first letter that takes a value takes the rest of the
  // word, or the next word.
  const names: string[] = [];
  for (let j = 1; j < text.length; j++) {
    const letter = text[j];
    const rest = text.slice(j + 1);
    if (spec.shortValue?.includes(letter)) {
      names.push(`-${letter}`);
      return rest
        ? { names, value: rest, takesNext: false, unsure: false }
        : { names, takesNext: true, unsure: false };
    }
    if (spec.shortOptional?.includes(letter)) {
      names.push(`-${letter}`);
      return {
        names,
        value: rest || undefined,
        takesNext: false,
        unsure: false,
      };
    }
    if (spec.shortFlag?.includes(letter)) {
      names.push(`-${letter}`);
      continue;
    }
    // An unknown letter may take the rest of the word, or the next word.
    return { names, takesNext: false, unsure: !rest };
  }
  return { names, takesNext: false, unsure: false };
}

/**
 * A wrapper's words before the command it runs. An option the grammar does
 * not know may take the next word or not, so the walk takes both readings:
 * the command may start in either place, and an operand count after an
 * unknown option cannot step over the real command
 * (`timeout --made-up 1 5 touch x`).
 */
function parseWrapper(
  spec: WrapperSpec,
  args: ShellWord[],
  permute: boolean,
  budget: WrapperBudget,
  offset: number,
): WrapperParse {
  // The wrapper's words are args[offset..]; positions are relative to it.
  const options: WrapperOption[] = [];
  const operands = new Set<ShellWord>();
  const starts = new Set<number>();
  const seen = new Set<string>();
  const go = (from: number, left: number, endOfOptions: boolean) => {
    for (let i = from; i < args.length; i++) {
      if (--budget.left < 0) return;
      const key = `${i}:${left}:${endOfOptions}`;
      if (seen.has(key)) return;
      seen.add(key);
      const word = args[i];
      if (word.redirect) continue;
      const text = word.text;
      if (!endOfOptions && text === "--") {
        endOfOptions = true;
        continue;
      }
      const read =
        !endOfOptions && text.length > 1 && text.startsWith("-")
          ? readWrapperOption(text, spec)
          : null;
      const isOption =
        read !== null &&
        !(spec.unknownIsOperand && (read.unsure || !read.names.length));
      if (read && isOption) {
        const value =
          read.value !== undefined
            ? { ...word, text: read.value }
            : read.takesNext
              ? args[i + 1]
              : undefined;
        const at = (read.value !== undefined ? i : i + 1) - offset;
        for (const name of read.names) options.push({ name, value, at });
        if (read.unsure && i + 1 < args.length) {
          for (const name of read.names)
            options.push({ name, value: args[i + 1], at: i + 1 - offset });
          go(i + 2, left, endOfOptions);
        }
        if (read.takesNext) i++;
        continue;
      }
      if (spec.runs === false || left > 0) {
        operands.add(word);
        if (left > 0) left--;
        // Without permutation, options end at the first operand.
        if (spec.runs === false && !permute) endOfOptions = true;
        continue;
      }
      starts.add(i - offset);
      return;
    }
  };
  go(offset, spec.operands ?? 0, false);
  const parse = {
    options,
    operands: [...operands],
    starts: [...starts].sort((a, b) => a - b),
  };
  if (options.some((option) => spec.noCommand?.includes(option.name)))
    parse.starts = [];
  return parse;
}

// su, script and sg read their options anywhere among their words.
const PERMUTING_WRAPPERS = ["su", "runuser", "script", "sg"];

/**
 * The steps the wrapper parses of one word list may take. An unknown option
 * leaves two readings open, and each wrapper then reads to the end of the
 * line, so a long chain of wrappers with unknown options costs the square of
 * its length in every check. Past the cap the line is refused
 * (checkBashCommand), as past the find budget.
 */
const WRAPPER_STEP_CAP = 4096;
type WrapperBudget = { left: number };

/**
 * parseWrapper with each program's exceptions. The wrapper's words are
 * args[offset..], so a caller need not copy the rest of a long line.
 */
function wrapperParse(
  name: string,
  args: ShellWord[],
  budget: WrapperBudget = { left: WRAPPER_STEP_CAP },
  offset = 0,
): WrapperParse {
  // gdb runs a command only after --args.
  if (name === "gdb") {
    let at = -1;
    for (let k = offset; k < args.length && at === -1; k++)
      if (args[k].text === "--args" || args[k].text === "-args") at = k;
    return {
      options: [],
      operands: [],
      starts: at === -1 || at + 1 >= args.length ? [] : [at + 1 - offset],
    };
  }
  const shell = SHELL_COMMANDS.includes(name);
  const spec = shell ? SHELL_SPEC : WRAPPERS[name];
  if (!spec) return { options: [], operands: [], starts: [] };
  const parse = parseWrapper(
    spec,
    args,
    PERMUTING_WRAPPERS.includes(name),
    budget,
    offset,
  );
  // runuser -u USER runs a command, as a wrapper does.
  if (
    name === "runuser" &&
    parse.options.some((o) => o.name === "-u" || o.name === "--user")
  )
    return parseWrapper(
      { ...spec, runs: undefined },
      args,
      false,
      budget,
      offset,
    );
  return parse;
}

/** The directory changes a wrapper makes before its command runs. */
function wrapperCwd(name: string, parse: WrapperParse): CwdStep[] {
  const spec = WRAPPERS[name];
  if (!spec) return [];
  const has = (...names: string[]) =>
    parse.options.some((option) => names.includes(option.name));
  const steps: CwdStep[] = [];
  if (name === "chroot" && parse.operands[0] && !has("--skip-chdir"))
    steps.push(parse.operands[0]);
  if (name === "pkexec" && !has("--keep-cwd")) steps.push("unknown");
  // A service runs in the user's home (--user) or in / unless told
  // otherwise; --scope and --same-dir keep the caller's directory.
  if (
    name === "systemd-run" &&
    !has("--working-directory", "--scope", "-d", "--same-dir")
  )
    steps.push(has("--user") ? "home" : { text: "/", quoted: false, raw: "/" });
  if (
    has(...(spec.login ?? [])) ||
    ((name === "su" || name === "runuser") &&
      parse.operands.some((w) => w.text === "-"))
  )
    steps.push("unknown");
  for (const option of parse.options)
    if (spec.chdir?.includes(option.name))
      steps.push(option.value ?? "unknown");
  return steps;
}

/**
 * A `$` at cmd[i], at offset `at` in its word's text, with the end of the
 * name when a bare one follows it in cmd. bash removes a backslash-newline
 * before it reads the name, so `$C\<newline>t` names Ct.
 */
function bareReference(
  cmd: string,
  i: number,
  at: number,
  quoted: boolean,
): { at: number; quoted: boolean; end?: number } {
  let length = 0;
  for (let k = i + 1; k < cmd.length;) {
    if (cmd.startsWith("\\\n", k)) {
      k += 2;
      continue;
    }
    if (!(length ? /[A-Za-z0-9_]/ : /[A-Za-z_]/).test(cmd[k])) break;
    length++;
    k++;
  }
  return length ? { at, quoted, end: at + 1 + length } : { at, quoted };
}

/**
 * The text a pipeline's command writes, for the command after it (task
 * e2daebfa), as a string word: `cat` with a here-string or heredoc and no
 * file, or `echo`. A shell that reads stdin runs it as its script. The
 * references in the words stay, so the line's values expand them
 * (withNamesExpanded); echo joins its words with one space, so each one is
 * read as quoted. null: output, a glob or $(( )), or echo -e with a
 * reference (it decodes after the expansion).
 */
function pipedText(words: ShellWord[]): ShellWord | null {
  const first = words.findIndex(
    (word) => !word.redirect && !ASSIGNMENT.test(word.text),
  );
  if (first === -1) return null;
  const rest = words.slice(first + 1);
  if (words[first].text === "cat") {
    const strings = rest.filter((word) => word.redirect === "string");
    if (
      strings.length !== 1 ||
      rest.some(
        (word) =>
          word.redirect === "input" || (!word.redirect && word.text !== "-"),
      )
    )
      return null;
    return strings[0];
  }
  if (words[first].text === "echo") {
    const args = rest.filter((word) => !word.redirect);
    let k = 0;
    let escapes = false;
    for (; k < args.length && /^-[neE]+$/.test(args[k].text); k++)
      for (const flag of args[k].text.slice(1))
        if (flag !== "n") escapes = flag === "e";
    const out = args.slice(k);
    if (out.some((w) => w.outputAt?.length || (w.dynamic && !w.refs?.length)))
      return null;
    const refs: { at: number; quoted: boolean; end?: number }[] = [];
    let offset = 0;
    for (const word of out) {
      for (const ref of word.refs ?? [])
        refs.push({
          at: ref.at + offset,
          quoted: true,
          ...(ref.end === undefined ? {} : { end: ref.end + offset }),
        });
      offset += word.text.length + 1;
    }
    if (refs.length && escapes) return null;
    const joined = out.map((word) => word.text).join(" ");
    const text = escapes ? decodeEchoEscapes(joined) : joined;
    return {
      text,
      quoted: true,
      redirect: "string",
      raw: text,
      ...(refs.length ? { dynamic: true, refs } : {}),
    };
  }
  return null;
}

/**
 * The text bash's `echo -e` prints for `text`: \a \b \e \E \f \n \r \t
 * \v \\, \0nnn (octal), \xHH, \uHHHH and \UHHHHHHHH; \c ends the output.
 */
function decodeEchoEscapes(text: string): string {
  const simple: Record<string, string> = {
    a: "\x07",
    b: "\b",
    e: "\x1b",
    E: "\x1b",
    f: "\f",
    n: "\n",
    r: "\r",
    t: "\t",
    v: "\v",
    "\\": "\\",
  };
  let out = "";
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "\\" || i + 1 >= text.length) {
      out += text[i];
      continue;
    }
    const c = text[i + 1];
    if (c === "c") return out;
    if (simple[c] !== undefined) {
      out += simple[c];
      i++;
      continue;
    }
    const numeric =
      c === "0"
        ? /^[0-7]{0,3}/.exec(text.slice(i + 2))
        : c === "x"
          ? /^[0-9A-Fa-f]{1,2}/.exec(text.slice(i + 2))
          : c === "u"
            ? /^[0-9A-Fa-f]{1,4}/.exec(text.slice(i + 2))
            : c === "U"
              ? /^[0-9A-Fa-f]{1,8}/.exec(text.slice(i + 2))
              : null;
    if (numeric && (c === "0" || numeric[0])) {
      const code = parseInt(numeric[0] || "0", c === "0" ? 8 : 16);
      out += String.fromCodePoint(Math.min(code, 0x10ffff));
      i += 1 + numeric[0].length;
      continue;
    }
    out += text[i];
  }
  return out;
}

/**
 * The commands a word list may actually run, looking past flags and
 * wrappers (WRAPPERS). Usually one. A shell is listed and walked past:
 * commandPayloads reads its `-c` line, and a script operand after it is
 * listed too. A wrapper with payloads or writes of its own is listed with
 * `wrapper` set, before the command it runs. Where the wrapper's grammar
 * leaves the command's place open (an unknown option), each place is listed:
 * an extra candidate costs less than a missed command.
 */
function commandCandidates(words: ShellWord[]): EffectiveCommand[] {
  const cached = memo?.candidates.get(words);
  if (cached) return cached;
  const found = uncachedCandidates(words);
  memo?.candidates.set(words, found);
  return found;
}

function uncachedCandidates(words: ShellWord[]): EffectiveCommand[] {
  const found: EffectiveCommand[] = [];
  const budget: WrapperBudget = { left: WRAPPER_STEP_CAP };
  const visited = new Set<number>();
  type Context = { cwd: CwdStep[]; coproc: boolean; child: boolean };
  const listed = (command: EffectiveCommand, context: Context) =>
    found.push({
      ...command,
      ...(context.cwd.length ? { cwd: context.cwd } : {}),
      ...(context.coproc ? { coproc: true as const } : {}),
      ...(context.child ? { child: true as const } : {}),
    });
  const visit = (from: number, context: Context) => {
    for (let i = from; i < words.length; i++) {
      if (visited.has(i)) return;
      visited.add(i);
      const word = words[i];
      if (word.redirect) continue;
      const raw = word.text;
      if (raw === "--" || (raw.startsWith("-") && raw !== "-")) continue;
      if (ASSIGNMENT.test(raw)) continue; // VAR=value, VAR+=value, VAR[i]=value
      // The text after the last / outside a ${...} reference: ${c%/} is a
      // name, not a path.
      const name = raw.slice(maskBracedReferences(word).lastIndexOf("/") + 1);
      if (!name) continue; // a bare directory prefix, e.g. `/usr/bin/ pkill`
      if (COMMAND_KEYWORDS.includes(name)) continue;
      // `function NAME {` and `coproc NAME {` name the body that follows.
      if (name === "function") {
        i++;
        continue;
      }
      if (name === "coproc") {
        if (words[i + 2]?.text === "{") i++;
        context = { ...context, coproc: true, child: true };
        continue;
      }
      const shell = SHELL_COMMANDS.includes(name);
      const spec = shell ? SHELL_SPEC : WRAPPERS[name];
      if (!spec && name !== "gdb") {
        listed({ name, args: words.slice(i + 1) }, context);
        return;
      }
      if (shell) listed({ name, args: words.slice(i + 1) }, context);
      const parse = wrapperParse(name, words, budget, i + 1);
      if (budget.left < 0) {
        if (memo) memo.pastWrapperCap = true;
        return;
      }
      const next: Context = {
        ...context,
        cwd: [...context.cwd, ...wrapperCwd(name, parse)],
        child: context.child || (name !== "builtin" && name !== "command"),
      };
      // Its payloads run where its command would (su -l -c).
      if (spec?.report)
        listed({ name, args: words.slice(i + 1), wrapper: true }, next);
      for (const start of parse.starts) visit(i + 1 + start, next);
      return;
    }
  };
  visit(0, { cwd: [], coproc: false, child: false });
  return found;
}

/** A short-option cluster carrying `c`, e.g. `-c`, `-lc`, `-ec`. */
const SHELL_COMMAND_FLAG = /^-[A-Za-z]*c[A-Za-z]*$/;

/** A command line a command runs, and the indices of the args that hold it. */
type Payload = { text: string; at: number[] };

/**
 * The command lines a command runs through a shell (task e2daebfa), each
 * checked as the line itself is:
 * - a shell's `-c` argument (clustered flags too: `bash -lc '…'`), or with
 *   no `-c` and no script operand its stdin script: a here-string, a
 *   heredoc, or literal text piped from cat or echo (parseCommands);
 * - `eval`: its words, joined by spaces;
 * - `trap LINE SIGNAL…`;
 * - source or `.` of stdin or a process substitution (scriptPayloads);
 * - a wrapper's payload option (su -c, script -c, flock -c, env -S), sg's
 *   command and watch's words, joined;
 * - an awk program's literal command lines (system, print |, | getline).
 */
function commandPayloads(
  cmd: EffectiveCommand,
  variables?: Variables,
): Payload[] {
  const { args } = cmd;
  const plain = (index: number) => !args[index].redirect;
  if (cmd.name === "eval") {
    const at = args.map((_, i) => i).filter(plain);
    return [{ text: at.map((i) => args[i].text).join(" "), at }];
  }
  if (cmd.name === "trap") return trapPayload(args);
  // An openssl with no subcommand runs each line of its stdin as one
  // (LibreSSL; OpenSSL 3 prints its help).
  if (cmd.name === "openssl" && args.every((word) => word.redirect))
    return args.flatMap((word, i) =>
      word.redirect === "string"
        ? word.text
            .split("\n")
            .filter((line) => line.trim())
            .map((line) => ({ text: `openssl ${line}`, at: [i] }))
        : [],
    );
  if (cmd.name === "source" || cmd.name === ".") {
    const file = args.findIndex((word) => !word.redirect && word.text !== "--");
    return file === -1 ? [] : scriptPayloads(args, file, variables);
  }
  if (cmd.name === "mapfile" || cmd.name === "readarray")
    return mapfilePayloads(args, variables);
  if (cmd.name === "compgen" || cmd.name === "complete")
    return completionPayloads(cmd.name, args);
  if (SHELL_COMMANDS.includes(cmd.name))
    return shellCommandPayloads(args, variables);
  if (AWK_COMMANDS.includes(cmd.name)) return awkPayloads(args);
  const spec = WRAPPERS[cmd.name];
  if (!spec || !cmd.wrapper) return [];
  const parse = wrapperParse(cmd.name, args);
  const payloads: Payload[] = [];
  for (const option of parse.options) {
    if (!spec.payload?.includes(option.name) || !option.value) continue;
    let text = option.value.text;
    // env -S splits its value into words that come before the rest.
    if (cmd.name === "env" && parse.starts.length)
      text = [text, ...args.slice(parse.starts[0]).filter((w) => !w.redirect)]
        .map((w) => (typeof w === "string" ? w : w.text))
        .join(" ");
    payloads.push({ text, at: [option.at] });
  }
  const operands = parse.operands.filter((w) => w.text !== "-");
  if (cmd.name === "sg" && operands.length >= 2)
    payloads.push({ text: operands[1].text, at: [args.indexOf(operands[1])] });
  if (cmd.name === "watch" && operands.length)
    payloads.push({
      text: operands.map((w) => w.text).join(" "),
      at: operands.map((w) => args.indexOf(w)),
    });
  return payloads;
}

/** `trap LINE SIGNAL…` runs LINE; `trap - SIGNAL` and `trap SIGNAL` reset. */
function trapPayload(args: ShellWord[]): Payload[] {
  const operands: number[] = [];
  let endOfOptions = false;
  args.forEach((word, i) => {
    if (word.redirect) return;
    if (!endOfOptions && word.text === "--") {
      endOfOptions = true;
      return;
    }
    if (!endOfOptions && operands.length === 0 && /^-[lp]+$/.test(word.text))
      return;
    operands.push(i);
  });
  if (operands.length < 2 || args[operands[0]].text === "-") return [];
  return [{ text: args[operands[0]].text, at: [operands[0]] }];
}

/**
 * A builtin's options as getopt reads them: a letter in `values` takes the
 * rest of its word, or the next word. The first operand or `--` ends them.
 */
function builtinOptions(
  args: ShellWord[],
  values: string,
): {
  options: { letter: string; at: number; text: string }[];
  operands: number[];
} {
  const options: { letter: string; at: number; text: string }[] = [];
  const operands: number[] = [];
  let ended = false;
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (word.redirect) continue;
    if (ended || !/^-./.test(word.text)) {
      ended = true;
      operands.push(i);
      continue;
    }
    if (word.text === "--") {
      ended = true;
      continue;
    }
    for (let k = 1; k < word.text.length; k++) {
      const letter = word.text[k];
      if (!values.includes(letter)) continue;
      const rest = word.text.slice(k + 1);
      if (rest) options.push({ letter, at: i, text: rest });
      else if (args[i + 1]) {
        i++;
        options.push({ letter, at: i, text: args[i].text });
      }
      break;
    }
  }
  return { options, operands };
}

// A word that stands for a value the hook does not know: a write target
// through it fails closed.
const UNKNOWN_WORD = '"$(:)"';
// Past this many stdin lines, the line a callback gets is unknown.
const CALLBACK_LINE_CAP = 32;

/** A single-quoted shell word for text. */
function singleQuoted(text: string): string {
  return `'${text.replaceAll("'", "'\\''")}'`;
}

/**
 * `mapfile -C CALLBACK` runs CALLBACK with the index and the line read
 * appended. The line comes from a here-string or heredoc when the command
 * has one; otherwise it is unknown.
 */
function mapfilePayloads(args: ShellWord[], variables?: Variables): Payload[] {
  const { options } = builtinOptions(args, "dnOsuCc");
  const lines: string[] = [];
  for (const word of args) {
    if (word.redirect !== "string") continue;
    if (word.refs?.length || word.outputAt?.length || !word.quoted) {
      lines.push(...hereStringLines(word, variables));
      continue;
    }
    // An unquoted heredoc expands its body: a line with $ or ` is unknown.
    for (const line of word.text.replace(/\n$/, "").split("\n"))
      lines.push(/[$`]/.test(line) ? UNKNOWN_WORD : singleQuoted(line));
  }
  const appended =
    !lines.length || lines.length > CALLBACK_LINE_CAP ? [UNKNOWN_WORD] : lines;
  return options
    .filter((option) => option.letter === "C")
    .flatMap((option) =>
      appended.map((line) => ({
        text: `${option.text} 0 ${line}`,
        at: [option.at],
      })),
    );
}

/**
 * The lines a here-string with an expansion gives, as words: the word as
 * written while no value holds a newline, else each line of each value. A
 * value the hook does not know may hold one, so it adds an unknown word.
 */
function hereStringLines(word: ShellWord, variables?: Variables): string[] {
  const raw = word.raw ?? word.text;
  if (!word.refs?.length && !word.outputAt?.length) return [raw];
  if (!variables) return [raw];
  if (word.outputAt?.length) return [raw, UNKNOWN_WORD];
  const expansion = expandVariables(word, variables);
  if (expansion.unknown || expansion.unresolvable) return [raw, UNKNOWN_WORD];
  if (!expansion.results.some((result) => result.text.includes("\n")))
    return [raw];
  const lines = expansion.results.flatMap((result) =>
    result.text
      .split("\n")
      .map((line) =>
        line === "~"
          ? "~"
          : line.startsWith("~/")
            ? `~/${singleQuoted(line.slice(2))}`
            : singleQuoted(line),
      ),
  );
  return lines;
}

/**
 * compgen and complete: `-C COMMAND` runs COMMAND (compgen appends its own
 * name and the word), and the `-W` word list is expanded, so its command
 * substitutions run.
 */
function completionPayloads(name: string, args: ShellWord[]): Payload[] {
  const { options, operands } = builtinOptions(args, "ACFGPSVWXo");
  const word = operands.at(-1);
  const appended =
    name === "compgen"
      ? ` compgen${word === undefined ? "" : ` ${args[word].raw ?? args[word].text}`}`
      : "";
  const payloads: Payload[] = [];
  for (const option of options) {
    if (option.letter === "C")
      payloads.push({ text: option.text + appended, at: [option.at] });
    else if (option.letter === "W") {
      const text = extractSubstitutions(option.text);
      if (text) payloads.push({ text, at: [option.at] });
    }
  }
  return payloads;
}

// Names whose value bash expands as a prompt string, and PROMPT_COMMAND,
// whose value is a command line.
const PROMPT_NAMES = ["PS0", "PS1", "PS2", "PS3", "PS4"];
const PROMPT_COMMAND = "PROMPT_COMMAND";
// ${NAME@P}, ${NAME[i]@P}; an indirect or special name is never known.
const PROMPT_REFERENCE =
  /^\$\{(!?)([A-Za-z_][A-Za-z0-9_]*|[0-9]+|[@*#?$!-])(?:\[[^\]]*\])?@P\}$/;

/**
 * A prompt string as bash decodes it before expanding it: a backslash and
 * three octal digits become that character. The other escapes stay.
 */
function decodePrompt(text: string): string {
  return text.replace(/\\(\\|[0-7]{3})/g, (match, escape: string) =>
    escape === "\\" ? match : String.fromCharCode(parseInt(escape, 8) & 0xff),
  );
}

/** The command lines a prompt string runs when bash expands it. */
function promptLines(text: string): string {
  return extractSubstitutions(decodePrompt(text));
}

type LinePayloads = { texts: string[]; unknown: boolean };

/**
 * The command lines a line runs through a value (task ad3a7541): the
 * expansions in a value it gives PS0-PS4, the value it gives
 * PROMPT_COMMAND, the expansions in a value a ${NAME@P} reference reads,
 * and each word list with its aliases replaced by their values. unknown:
 * such a value the hook cannot read.
 */
function linePayloads(line: string): LinePayloads {
  if (memo)
    return memoized(memo.linePayloads, line, () => uncachedLinePayloads(line));
  return uncachedLinePayloads(line);
}

function uncachedLinePayloads(line: string): LinePayloads {
  const stripped = stripHeredocBodies(line);
  const lists = parseCommands(stripped);
  const variables = lineVariables(stripped);
  const texts: string[] = [];
  let unknown =
    variables.unreadNames === true ||
    dynamicNameSetter(stripped, lists) ||
    historyRuns(line, stripped, lists);
  const add = (text: string) => {
    if (text && !texts.includes(text)) texts.push(text);
  };
  for (const name of [...PROMPT_NAMES, PROMPT_COMMAND]) {
    const variable = variables.get(name);
    if (!variable) continue;
    if (variable.unresolvable || variable.opaque) unknown = true;
    for (const value of variable.values)
      add(name === PROMPT_COMMAND ? value.text : promptLines(value.text));
  }
  for (const words of lists)
    for (const word of words)
      for (const ref of word.refs ?? [])
        for (const reference of promptReferences(
          referenceAt(word.text, ref.at) ?? "",
        )) {
          const match = PROMPT_REFERENCE.exec(reference)!;
          const variable = variables.get(match[2]);
          if (
            match[1] ||
            !/^[A-Za-z_]/.test(match[2]) ||
            !variable ||
            variable.opaque ||
            variable.evalTouched ||
            variable.unresolvable ||
            variable.state
          ) {
            unknown = true;
            continue;
          }
          for (const value of variable.values) add(promptLines(value.text));
        }
  for (const payload of variables.arithmeticPayloads ?? []) add(payload);
  const aliases = new Map<string, string[]>();
  if (collectAliases(stripped, variables, aliases, 0)) unknown = true;
  if (aliases.size)
    for (const words of withNamesExpanded(stripped, lists)) {
      const variants = aliasVariants(words, aliases);
      if (variants === null) unknown = true;
      else variants.forEach(add);
    }
  return { texts, unknown };
}

/** The ${NAME@P} references in text, also those nested in another
 *  reference's operator word. */
function promptReferences(text: string): string[] {
  return nestedReferences(text).filter((ref) => PROMPT_REFERENCE.test(ref));
}

/** Every ${...} reference in text, also those nested in another
 *  reference's operator word. */
function nestedReferences(text: string): string[] {
  const found: string[] = [];
  for (let i = text.indexOf("${"); i !== -1; i = text.indexOf("${", i + 1)) {
    const reference = referenceAt(text, i);
    if (reference) found.push(reference);
  }
  return found;
}

/** ${N=w}, ${N:=w}, ${!N=w} and ${!N:=w}: a reference that sets a name. */
function assignsDefault(reference: string): boolean {
  const rest = BRACED_REFERENCE.exec(reference)?.[1] ?? "";
  return DEFAULT_OPERATOR.exec(rest)?.[1] === "=";
}

/** The ${...} reference that starts at offset at of text, if one does. */
function referenceAt(text: string, at: number): string | null {
  if (text[at] !== "$" || text[at + 1] !== "{") return null;
  const end = expansionEnd(text, at + 1, false);
  return end > at ? text.slice(at, end + 1) : null;
}

/**
 * True when the line holds a setter whose target name the hook cannot
 * read: it may set a prompt name or a name a ${NAME@P} reads. A nameref
 * (declare -n) counts too.
 */
function dynamicNameSetter(line: string, lists: ShellWord[][]): boolean {
  const dynamic = (word: ShellWord | undefined) =>
    Boolean(word && (word.refs?.length || word.outputAt?.length));
  const nameDynamic = (word: ShellWord) => {
    const eq = word.text.indexOf("=");
    const end = eq === -1 ? word.text.length : eq;
    return (
      (word.refs ?? []).some((ref) => ref.at < end) ||
      (word.outputAt ?? []).some((output) => output.at < end)
    );
  };
  for (const words of withNamesExpanded(line, lists))
    for (const candidate of commandCandidates(words)) {
      const args = candidate.args.filter((word) => !word.redirect);
      switch (candidate.name) {
        case "read": {
          const { options, operands } = builtinOptions(args, "adeinNptu");
          if (
            operands.some((i) => dynamic(args[i])) ||
            options.some((o) => o.letter === "a" && dynamic(args[o.at]))
          )
            return true;
          break;
        }
        case "mapfile":
        case "readarray": {
          const { operands } = builtinOptions(args, "dnOsuCc");
          if (operands.some((i) => dynamic(args[i]))) return true;
          break;
        }
        case "getopts":
          if (dynamic(args[1])) return true;
          break;
        case "printf":
        case "wait": {
          const letter = candidate.name === "printf" ? "v" : "p";
          const { options } = builtinOptions(args, letter);
          if (options.some((o) => o.letter === letter && dynamic(args[o.at])))
            return true;
          break;
        }
        default:
          if (!DECLARATION_BUILTINS.includes(candidate.name)) break;
          // -p prints and -f/-F name functions: no name is set. Options come
          // before the first operand.
          if (declarationOptions(args).some((word) => /[pfF]/.test(word)))
            break;
          if (
            candidate.name !== "export" &&
            candidate.name !== "readonly" &&
            args.some((word) => /^-[A-Za-z]*n/.test(word.text))
          )
            return true;
          if (
            args.some((word) => !word.text.startsWith("-") && nameDynamic(word))
          )
            return true;
      }
    }
  return false;
}

// A history event bash expands while history expansion is on: a ! and a
// character other than a blank, =, ( or a closing " (bash's own
// exceptions), or ^ at the start of a line (^old^new^).
const HISTORY_EVENT = /![^\s=("]|^[ \t]*\^/m;
// An assignment that may turn history expansion on in a shell it starts.
const HISTORY_ENVIRONMENT = /(?:^|[^\w$])(?:SHELLOPTS|BASH_ENV)\+?=/;

/**
 * True when the line may run text from the shell history, which the hook
 * does not model (task 00553c4f): an fc that does more than list (fc -e
 * runs the edited text, so even a harmless editor can write any line), or
 * a history event in text whose shell may have history expansion on (-i,
 * -H, set -H, shopt -o, SHELLOPTS or BASH_ENV).
 */
function historyRuns(
  line: string,
  stripped: string,
  lists: ShellWord[][],
): boolean {
  const dynamic = (word: ShellWord) =>
    Boolean(word.dynamic || word.refs?.length || word.outputAt?.length);
  let turnsOn = HISTORY_ENVIRONMENT.test(line);
  const scripts: string[] = [];
  for (const words of withNamesExpanded(stripped, lists))
    for (const candidate of commandCandidates(words)) {
      const args = candidate.args.filter((word) => !word.redirect);
      const texts = args.map((word) => word.text);
      if (candidate.name === "fc" && !fcOnlyLists(args)) return true;
      // Options end at `--` or the first word that is not one; a word the
      // hook cannot read before that may be any option.
      const end = args.findIndex(
        (word) =>
          word.text === "--" || (!dynamic(word) && !/^[-+]/.test(word.text)),
      );
      const options = end === -1 ? args : args.slice(0, end);
      if (
        (candidate.name === "set" &&
          (options.some(dynamic) ||
            texts.some((text) => /^-[A-Za-z]*H/.test(text)))) ||
        ((candidate.name === "set" || candidate.name === "shopt") &&
          texts.includes("histexpand")) ||
        (candidate.name === "shopt" &&
          args.some(dynamic) &&
          texts.some((text) => /^-[A-Za-z]*o/.test(text)))
      )
        turnsOn = true;
      if (
        SHELL_COMMANDS.includes(candidate.name) &&
        (texts.includes("histexpand") ||
          texts.some((text) => /^-[A-Za-z]*[iH]/.test(text)))
      )
        for (const payload of shellCommandPayloads(candidate.args))
          scripts.push(payload.text);
    }
  if (turnsOn) scripts.push(line);
  // histchars sets other event characters, also from the environment.
  if (scripts.length && line.includes("histchars")) return true;
  return scripts.some((text) => HISTORY_EVENT.test(text));
}

/**
 * True when fc only lists: every option word before the first operand or
 * `--` holds only l, n and r, and one holds l. -s and -e run text, also
 * with -l. A word the hook cannot read may be an option.
 */
function fcOnlyLists(args: ShellWord[]): boolean {
  let lists = false;
  for (const word of args) {
    if (word.dynamic || word.refs?.length || word.outputAt?.length)
      return false;
    if (word.text === "--" || !/^-./.test(word.text) || /^-\d/.test(word.text))
      break;
    if (!/^-[lnr]+$/.test(word.text)) return false;
    if (word.text.includes("l")) lists = true;
  }
  return lists;
}

/** A declaration builtin's option words: those before its first operand
 *  or `--`. */
function declarationOptions(args: ShellWord[]): string[] {
  const options: string[] = [];
  for (const word of args) {
    if (word.text === "--" || !/^[-+]./.test(word.text)) break;
    options.push(word.text);
  }
  return options;
}

/**
 * The aliases a line defines, and those of its literal eval payloads, into
 * aliases. Returns true when a definition's name or value is unknown.
 */
function collectAliases(
  line: string,
  variables: Variables,
  aliases: Map<string, string[]>,
  depth: number,
): boolean {
  let unknown = false;
  for (const words of withNamesExpanded(line, parseCommands(line)))
    for (const candidate of commandCandidates(words)) {
      const args = candidate.args.filter((word) => !word.redirect);
      if (candidate.name === "eval" && depth < 4) {
        if (args.some((word) => word.dynamic)) continue;
        const payload = stripHeredocBodies(args.map((w) => w.text).join(" "));
        if (collectAliases(payload, lineVariables(payload), aliases, depth + 1))
          unknown = true;
        continue;
      }
      if (candidate.name !== "alias") continue;
      for (const word of args) {
        if (word.text.startsWith("-")) continue;
        const eq = word.text.indexOf("=");
        if (eq === -1) continue;
        if (word.outputAt?.length || (word.refs ?? []).some((r) => r.at < eq)) {
          unknown = true;
          continue;
        }
        let values = [word.text.slice(eq + 1)];
        if (word.refs?.length) {
          const expansion = expandVariables(word, variables);
          if (
            expansion.unknown ||
            expansion.unresolvable ||
            expansion.results.some((result) => result.text.includes("$"))
          ) {
            unknown = true;
            continue;
          }
          values = expansion.results.map((result) =>
            result.text.slice(result.text.indexOf("=") + 1),
          );
        }
        const name = word.text.slice(0, eq);
        const known = aliases.get(name) ?? [];
        for (const value of values)
          if (!known.includes(value)) known.push(value);
        aliases.set(name, known);
      }
    }
  return unknown;
}

// A word an alias value may hold in command position: no quotes, no
// expansions, between blanks or operators.
const ALIAS_WORD = /(^|[\s;&|(){}!])([^\s;&|(){}<>'"`$\\]+)(?=$|[\s;&|()<>])/g;

/** An alias value with the aliases in it replaced, each name once. */
function expandAliasValue(
  value: string,
  aliases: Map<string, string[]>,
  seen: Set<string>,
): string[] {
  let results = [""];
  let last = 0;
  for (const match of value.matchAll(ALIAS_WORD)) {
    const name = match[2];
    if (!aliases.has(name) || seen.has(name)) continue;
    const start = match.index + match[1].length;
    const before = value.slice(last, start);
    const options = aliases
      .get(name)!
      .flatMap((inner) =>
        expandAliasValue(inner, aliases, new Set([...seen, name])),
      );
    results = results.flatMap((r) => options.map((o) => r + before + o));
    last = start + name.length;
    if (results.length > VARIABLE_VALUE_CAP) return results;
  }
  return results.map((r) => r + value.slice(last));
}

/**
 * The texts a word list runs when bash replaces its aliases: each unquoted
 * word that names an alias is replaced by the value (an over-read of where
 * bash looks for one). null: past VARIABLE_VALUE_CAP variants.
 */
function aliasVariants(
  words: ShellWord[],
  aliases: Map<string, string[]>,
): string[] | null {
  let variants = [""];
  let replaced = false;
  const operator = { string: "<<< ", input: "< ", output: "> " };
  for (const word of words) {
    // A redirect stays with the list: `alias b=bash` + `b <<< LINE`.
    const raw =
      (word.redirect ? operator[word.redirect] : "") + (word.raw ?? word.text);
    const options =
      !word.redirect &&
      !word.quoted &&
      (word.raw ?? word.text) === word.text &&
      aliases.has(word.text)
        ? expandAliasValue(word.text, aliases, new Set())
        : [raw];
    if (options.length !== 1 || options[0] !== raw) replaced = true;
    variants = variants.flatMap((v) =>
      options.map((o) => (v ? `${v} ${o}` : o)),
    );
    if (variants.length > VARIABLE_VALUE_CAP) return null;
  }
  return replaced ? variants : [];
}

/** A shell's `-c` lines, or with neither `-c` nor a script operand, its
 *  stdin script. A script operand can be stdin too (scriptPayloads). */
function shellCommandPayloads(
  args: ShellWord[],
  variables?: Variables,
): Payload[] {
  const payloads: Payload[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i].text;
    if (args[i].redirect) continue;
    if (arg === "--") break;
    if (!SHELL_COMMAND_FLAG.test(arg)) continue;
    const payload = args[i + 1];
    if (payload) payloads.push({ text: payload.text, at: [i + 1] });
  }
  if (payloads.length) return payloads;
  // `-s` and `-` read the script from stdin and give the shell the rest as
  // arguments; any other operand is a script file, and stdin is its data.
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (word.redirect) continue;
    const text = word.text;
    if (text === "-" || /^-[A-Za-z]*s[A-Za-z]*$/.test(text)) break;
    if (text === "--") {
      const file = args.findIndex((w, k) => k > i && !w.redirect);
      if (file !== -1) return scriptPayloads(args, file, variables);
      break;
    }
    if (/^[-+]/.test(text)) {
      if (["-o", "+o", "-O", "+O", "--rcfile", "--init-file"].includes(text))
        i++;
      continue;
    }
    return scriptPayloads(args, i, variables);
  }
  args.forEach((word, i) => {
    if (word.redirect === "string") payloads.push({ text: word.text, at: [i] });
  });
  return payloads;
}

// A path that reads a descriptor of the shell. Any descriptor: the parser
// drops the number of `3<<<`, so each here-string may be the one read.
const DESCRIPTOR_PATH =
  /^\/dev\/(?:stdin|fd\/\d+)$|^\/proc\/(?:self|thread-self|\d+|\$\$)\/fd\/\d+$/;

/**
 * The script a script file operand (args[file]) of source, `.` or a shell
 * holds, when the line gives its text: a descriptor path reads each
 * here-string, heredoc or piped text (pipedText), and a process substitution
 * <(BODY) of one command reads what BODY writes, with the line's values.
 * Any other file is not read.
 */
function scriptPayloads(
  args: ShellWord[],
  file: number,
  variables?: Variables,
): Payload[] {
  const word = args[file];
  const raw = word.raw ?? word.text;
  if (raw.startsWith("<(") && raw.endsWith(")")) {
    const lists = parseCommands(raw.slice(2, -1));
    const written = lists.length === 1 ? pipedText(lists[0]) : null;
    if (!written) return [];
    const texts = [written.text];
    if (written.refs?.length && variables) {
      const expansion = expandVariables(written, variables);
      if (!expansion.unresolvable && expansion.expanded)
        for (const result of expansion.results)
          if (!texts.includes(result.text)) texts.push(result.text);
    }
    return texts.map((text) => ({ text, at: [file] }));
  }
  if (!DESCRIPTOR_PATH.test(word.text)) return [];
  const payloads: Payload[] = [];
  args.forEach((arg, i) => {
    if (arg.redirect === "string") payloads.push({ text: arg.text, at: [i] });
  });
  return payloads;
}

/** The command lines a command runs (commandPayloads), as text. */
function shellPayloads(cmd: EffectiveCommand, variables?: Variables): string[] {
  return commandPayloads(cmd, variables).map((payload) => payload.text);
}

const FIND_EXEC_ACTIONS = new Set(["-exec", "-execdir", "-ok", "-okdir"]);
const FIND_FILE_ACTIONS = new Set(["-fprint", "-fprint0", "-fls", "-fprintf"]);
const FIND_EXPRESSION_START = new Set(["(", "!", ","]);
// The find runs one shell line may expand to, across nested finds and bash -c
// payloads, and the text of their words: every check parses each run again.
// Each start path adds runs and each nesting level multiplies them, so past
// either cap the lists are not followed and the line is refused.
const FIND_RUN_CAP = 256;
const FIND_TEXT_CAP = 32 * 1024;
type FindBudget = { left: number; text: number };
const findBudget = (): FindBudget => ({
  left: FIND_RUN_CAP,
  text: FIND_TEXT_CAP,
});

/**
 * What a find invocation names: its start paths (`.` when it names none), the
 * command lists its -exec family runs, whether it has -delete, and the files
 * the -fprint family creates or truncates. A list ends at `;`, or at `+`
 * right after `{}`; with no end it runs to the last word.
 */
function findExpression(args: ShellWord[]): {
  starts: ShellWord[];
  lists: { words: ShellWord[]; inDirectory: boolean }[];
  deletes: boolean;
  files: ShellWord[];
} {
  const words = args.filter((word) => !word.redirect);
  let i = 0;
  while (i < words.length) {
    const text = words[i].text;
    if (["-H", "-L", "-P"].includes(text) || /^-O\d*$/.test(text)) i++;
    else if (text === "-D") i += 2;
    else break;
  }
  const starts: ShellWord[] = [];
  for (; i < words.length; i++) {
    const text = words[i].text;
    if (text.startsWith("-") || FIND_EXPRESSION_START.has(text)) break;
    starts.push(words[i]);
  }
  if (starts.length === 0) starts.push({ text: ".", quoted: false });
  const lists: { words: ShellWord[]; inDirectory: boolean }[] = [];
  const files: ShellWord[] = [];
  let deletes = false;
  for (; i < words.length; i++) {
    const text = words[i].text;
    if (text === "-delete") deletes = true;
    else if (FIND_FILE_ACTIONS.has(text)) {
      if (words[i + 1]) files.push(words[i + 1]);
      i += text === "-fprintf" ? 2 : 1;
    } else if (FIND_EXEC_ACTIONS.has(text)) {
      const list: ShellWord[] = [];
      for (i++; i < words.length; i++) {
        const word = words[i].text;
        if (word === ";" || (word === "+" && list.at(-1)?.text === "{}")) break;
        list.push(words[i]);
      }
      lists.push({ words: list, inDirectory: text.endsWith("dir") });
    }
  }
  return { starts, lists, deletes, files };
}

type FindRun = { words: ShellWord[]; directory: ShellWord | null };

/**
 * The commands a find runs through its -exec family, each once per start path
 * S with `{}` as S and once as `S/{}`, a path below S: either can be the one a
 * write or read lands on. A -execdir list runs in the directory of each path;
 * `directory` names S then. A list with neither runs once. The runs come out
 * of the line's budget, counted before any is built: past it, null.
 */
function takeFindRuns(
  command: EffectiveCommand,
  budget: FindBudget,
): FindRun[] | null {
  if (budget.left < 0) return null;
  if (command.name !== "find") return [];
  const { starts, lists } = findExpression(command.args);
  const plans = lists.map((list) => {
    const placeholders = list.words.reduce(
      (count, word) => count + word.text.split("{}").length - 1,
      0,
    );
    return {
      list,
      placeholders,
      text: list.words.reduce((length, word) => length + word.text.length, 0),
      starts: placeholders || list.inDirectory ? starts : starts.slice(0, 1),
      belows: placeholders ? ["", "/{}"] : [""],
    };
  });
  for (const plan of plans)
    for (const start of plan.starts)
      for (const below of plan.belows) {
        budget.left--;
        budget.text -=
          plan.text +
          plan.placeholders * (start.text.length + below.length - 2);
        if (budget.left < 0 || budget.text < 0) {
          budget.left = -1;
          return null;
        }
      }
  return plans.flatMap(({ list, starts, belows }) =>
    starts.flatMap((start) =>
      belows.map((below) => ({
        words: list.words.map((word) =>
          word.text.includes("{}")
            ? {
                ...word,
                text: word.text.replaceAll("{}", start.text + below),
                raw: (word.raw ?? word.text).replaceAll(
                  "{}",
                  (start.raw ?? start.text) + below,
                ),
                // The parser marks the braces of {} as an expansion.
                dynamic: Boolean(
                  start.dynamic ||
                  (word.dynamic &&
                    /[$*?[\]{}`]/.test(word.text.replaceAll("{}", ""))),
                ),
              }
            : word,
        ),
        directory: list.inDirectory ? start : null,
      })),
    ),
  );
}

/** The command, followed by every command its find lists run. */
function withFindRuns(
  command: EffectiveCommand,
  budget: FindBudget,
): EffectiveCommand[] {
  return [
    command,
    ...(takeFindRuns(command, budget) ?? []).flatMap((run) =>
      commandCandidates(run.words).flatMap((nested) =>
        withFindRuns(nested, budget),
      ),
    ),
  ];
}

/** True when the line's find runs pass FIND_RUN_CAP or FIND_TEXT_CAP. */
function findRunsPastCap(command: string): boolean {
  const budget = findBudget();
  collectCommands(command, false, budget);
  return budget.left < 0;
}

/** A literal PID, a `%1` job spec, or `$$`/`$!` - a target already in hand. */
const LITERAL_PID = /^(?:\d+|%\d*|\$\$|\$!)$/;

/**
 * `pkill -P <pid>` and `pgrep -P <pid>` select the children of one process the
 * agent already has a PID for, so they carry none of the name-matching risk.
 * The PID has to be a literal: `pkill -P "$(pgrep -f bun)"` is a name match
 * wearing the carve-out's clothes. Any other flag (-f, -u, …) or a bare
 * pattern operand also puts it back in scope.
 */
function isParentScoped(
  cmd: EffectiveCommand,
  name: "pkill" | "pgrep",
): boolean {
  if (cmd.name !== name) return false;
  let sawParent = false;
  for (let i = 0; i < cmd.args.length; i++) {
    const arg = cmd.args[i].text;
    if (arg === "-P") {
      const pid = cmd.args[i + 1]?.text;
      if (pid === undefined || !LITERAL_PID.test(pid)) return false;
      sawParent = true;
      i++; // the PID operand belongs to -P
      continue;
    }
    if (/^-P\d+$/.test(arg)) {
      sawParent = true;
      continue;
    }
    return false; // another flag, or a name pattern
  }
  return sawParent;
}

/**
 * A kill whose every operand is a literal PID or job spec already names its
 * target, so an unrelated process lookup elsewhere in the line does not make it
 * a name match. `kill` with no operands (`… | xargs kill`, `kill $(pgrep …)`)
 * is taking its targets from somewhere else and does not qualify.
 */
function killsOnlyLiteralPids(cmd: EffectiveCommand): boolean {
  const operands: string[] = [];
  for (let i = 0; i < cmd.args.length; i++) {
    const arg = cmd.args[i].text;
    if (arg.startsWith("-")) {
      if (arg === "-s" || arg === "-n") i++; // the signal is not a target
      continue;
    }
    operands.push(arg);
  }
  return operands.length > 0 && operands.every((a) => LITERAL_PID.test(a));
}

/**
 * commandCandidates, with input-redirection targets lifted out of the word
 * stream first and re-attached to whatever command resolves.
 *
 * A redirection may PRECEDE the command - `< .env cat` and `2<.env cat` both
 * open the file and then run `cat` - so leaving the target in the stream would
 * put it in command position and lose the reader entirely. (The fd number of
 * `2<` never reaches here: parseCommands drops it.) Only used by the reader
 * check.
 */
function candidatesWithRedirects(words: ShellWord[]): EffectiveCommand[] {
  const redirects = words.filter((w) => w.redirect === "input");
  if (redirects.length === 0) return commandCandidates(words);
  const rest = words.filter((w) => w.redirect !== "input");
  return commandCandidates(rest).map((cmd) => ({
    ...cmd,
    args: [...cmd.args, ...redirects],
  }));
}

/**
 * The line and every `bash -c` payload it runs, followed into the payloads
 * they run in turn. Depth-limited because a payload can nest. Past the find
 * budget, find lists are not followed. Each payload takes from the line's
 * payload budget (spendPayload).
 *
 * A payload is read with the values the line sets (task 316b1027): an
 * assignment of each known value comes before it (valuePrefix), so
 * `C=git; eval '$C reset --hard'` reads `C='git'; $C reset --hard`. A value
 * the hook does not know is not written, and the name stays unknown.
 */
function commandLines(
  command: string,
  depth = 0,
  budget?: FindBudget,
): string[] {
  if (memo && depth === 0 && !budget)
    return memoized(memo.lines, command, () =>
      commandLines(command, 0, findBudget()),
    );
  if (depth > 4) return [];
  budget ??= findBudget();
  if (depth > 0) spendPayload(command);
  const stripped = stripHeredocBodies(command);
  // `C=bash; $C -c 'cat .env'` runs a payload too, so the payloads come from
  // the lists with the line's variables expanded.
  const variables = valuesSetOnLine(lineVariables(stripped));
  const sameShell = valuePrefix(variables);
  const child = valuePrefix(childVariables(variables));
  const payloads = withNamesExpanded(stripped, parseCommands(stripped))
    .flatMap(commandCandidates)
    .flatMap((candidate) => withFindRuns(candidate, budget))
    .flatMap((candidate) => {
      const prefix = SAME_SHELL_PAYLOADS.includes(candidate.name)
        ? sameShell
        : child;
      return shellPayloads(candidate, variables).map((p) => prefix + p);
    });
  payloads.push(...linePayloads(command).texts.map((p) => sameShell + p));
  return [
    command,
    ...payloads.flatMap((p) => commandLines(p, depth + 1, budget)),
  ];
}

// Commands whose payload runs in this shell, with every name the line sets.
// Any other payload runs in a child, which gets a name only if it is
// exported (childVariables).
const SAME_SHELL_PAYLOADS = [
  "eval",
  "trap",
  "mapfile",
  "readarray",
  "source",
  ".",
];

/**
 * An assignment of each known value of each name the line sets, as text to
 * put before a payload: every value a name gets on a line counts
 * (collectVariables), so the payload line holds the same values. A name
 * that is unresolvable, opaque or unknown gets none.
 */
function valuePrefix(variables: Variables): string {
  let prefix = "";
  for (const [name, variable] of variables) {
    if (variable.unknown || variable.opaque || variable.unresolvable) continue;
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue;
    for (const value of variable.values)
      prefix += `${name}=${singleQuoted(value.text)}; `;
  }
  return prefix;
}

/** Every command a line runs, `bash -c` payloads and find lists included. */
function collectCommands(
  command: string,
  keepInputTargets = false,
  budget?: FindBudget,
): EffectiveCommand[] {
  if (memo && !budget)
    return memoized(memo.commands[Number(keepInputTargets)], command, () =>
      collectCommands(command, keepInputTargets, findBudget()),
    );
  budget ??= findBudget();
  return commandLines(command).flatMap((line) => {
    const stripped = stripHeredocBodies(line);
    return (
      withNamesExpanded(stripped, parseCommands(stripped, keepInputTargets))
        .flatMap(keepInputTargets ? candidatesWithRedirects : commandCandidates)
        // Stdin text is data to these checks; a shell's stdin script is
        // read as a line of its own (commandLines).
        .map((candidate) =>
          candidate.args.some((word) => word.redirect === "string")
            ? {
                ...candidate,
                args: candidate.args.filter((w) => w.redirect !== "string"),
              }
            : candidate,
        )
        .flatMap((candidate) => withFindRuns(candidate, budget))
    );
  });
}

/**
 * The word lists of a line, and each list again with the words that hold a
 * variable the line sets expanded: `C=cat; $C .env` runs cat, and
 * `X=.env; cat $X` reads .env (task e2daebfa). An unquoted reference splits
 * on blanks. A default or alternative word (${N:-w}, ${N:+w}) is one more
 * value. A reference to a name the line does not set, or with a value the
 * hook does not know, stays as written next to the known values; a word the
 * hook cannot expand (unresolvable) and a list past VARIABLE_VALUE_CAP
 * combinations stay as written. A name that
 * eval or source may set keeps the values the line gives it: the expanded
 * list is added, never swapped in, so `P='cat .env'; eval "$P"` is read.
 */
function withNamesExpanded(line: string, lists: ShellWord[][]): ShellWord[][] {
  if (!lists.some((words) => words.some((word) => word.refs?.length)))
    return lists;
  const variables = valuesSetOnLine(lineVariables(line));
  const out: ShellWord[][] = [];
  for (const words of lists) {
    out.push(words);
    if (!words.some((word) => word.refs?.length)) continue;
    let changed = false;
    const alternatives = words.map((word): ShellWord[][] => {
      if (!word.refs?.length) return [[word]];
      const expansion = expandVariables(word, variables);
      // An unknown reference stays as written in each result, next to the
      // known values: `d='$'; eval "\${a:-$d(cmd)} $1"` runs cmd.
      const { results } = expansion;
      if (expansion.unresolvable || !expansion.expanded) return [[word]];
      changed = true;
      const splits = word.refs.some((ref) => !ref.quoted);
      return results.map((result) =>
        (splits ? result.text.split(/\s+/).filter(Boolean) : [result.text]).map(
          (text) => ({
            text,
            quoted: word.quoted,
            raw: text,
            ...(word.redirect ? { redirect: word.redirect } : {}),
          }),
        ),
      );
    });
    if (!changed) continue;
    const combinations = alternatives.reduce((n, a) => n * a.length, 1);
    if (combinations > VARIABLE_VALUE_CAP) continue;
    let expanded: ShellWord[][] = [[]];
    for (const options of alternatives)
      expanded = expanded.flatMap((list) =>
        options.map((option) => [...list, ...option]),
      );
    out.push(...expanded);
  }
  return out;
}

/** variables, with the names eval or source may set known again. */
function valuesSetOnLine(variables: Variables): Variables {
  if (![...variables.values()].some((variable) => variable.evalMaySet))
    return variables;
  const view: Variables = new Map(
    [...variables].map(([name, variable]) => [
      name,
      variable.evalMaySet ? { ...variable, unknown: false } : variable,
    ]),
  );
  view.untrackedUnknown = variables.untrackedUnknown;
  view.anyName = variables.anyName;
  view.home = variables.home;
  return view;
}

/** The variables a line sets (collectVariables), once per line. */
function lineVariables(line: string): Variables {
  const compute = () => {
    const syntax: ShellSyntax[] = [];
    parseCommands(line, false, true, syntax);
    return collectVariables(syntax, new Map());
  };
  if (!memo) return compute();
  let variables = memo.variables.get(line);
  if (!variables) {
    variables = compute();
    memo.variables.set(line, variables);
  }
  return variables;
}

/** Returns a denial reason, or null if the command kills nothing by name. */
function checkProcessKill(command: string): string | null {
  const commands = collectCommands(command);

  for (const cmd of commands) {
    if (
      PATTERN_KILL_COMMANDS.includes(cmd.name) &&
      !isParentScoped(cmd, "pkill")
    )
      return PATTERN_KILL_REASON;
  }

  // `pgrep -f X | xargs kill`, `kill $(pidof bun)`, and the read-loop spelling
  // are the same kill with the name matching moved one step upstream. Judged
  // across the whole command rather than per statement: shell loops and `;`
  // scatter the two halves into separate statements, so a tighter window only
  // moves the hole. Three things keep that width honest - `ps` counts as a
  // lookup only alongside `grep`, the step that turns it into a name match;
  // `pgrep -P <pid>` selects by parent, not by name; and a kill that names
  // literal PIDs is left alone however the line reads.
  const names = new Set(commands.map((c) => c.name));
  const kills = commands.filter(
    (c) => c.name === "kill" || PATTERN_KILL_COMMANDS.includes(c.name),
  );
  const lookups =
    commands.some(
      (c) =>
        NAME_LOOKUP_COMMANDS.includes(c.name) && !isParentScoped(c, "pgrep"),
    ) ||
    (names.has("ps") && names.has("grep"));
  if (lookups && kills.some((c) => !killsOnlyLiteralPids(c)))
    return PATTERN_KILL_REASON;

  return null;
}

// Tool inputs name their file under different keys: Read/Write/Edit use
// `file_path`, NotebookEdit uses `notebook_path`, Grep uses `path` and `glob`.
// The published SDK types offer
// no tool-name -> input-shape registry (`ToolInputSchemas` is an untagged union
// of shape-named interfaces), so the table below is maintained by hand - and
// because a hand-maintained table goes stale, extraction falls back to a
// key-name heuristic and finally fails CLOSED. A guarded tool whose path we
// cannot find is denied, not waved through.
type ToolPathSpec = {
  /** Input keys naming what the call would touch, in check order. */
  keys: readonly string[];
  /**
   * True for a tool whose target is optional and defaults to the working
   * directory. An input with none of `keys` set is then "no particular file",
   * which is a shape we DO recognize, so it is allowed rather than denied -
   * fail-closed still covers every tool and every input we cannot read.
   */
  targetOptional?: boolean;
};

const TOOL_PATH_SPECS: Record<string, ToolPathSpec> = {
  Read: { keys: ["file_path"] },
  Write: { keys: ["file_path"] },
  Edit: { keys: ["file_path"] },
  MultiEdit: { keys: ["file_path"] },
  NotebookRead: { keys: ["notebook_path"] },
  NotebookEdit: { keys: ["notebook_path"] },
  // Grep returns file contents, so it reads secrets as surely as Read does.
  // `glob` counts alongside `path`: `glob: "*.pem"` picks out the same files.
  // Both are optional - a Grep with neither is a search of the working
  // directory, which this name-based rule has nothing to say about.
  Grep: { keys: ["path", "glob"], targetOptional: true },
  // Glob lists file names and reads no contents, so only its root counts.
  // Hooked only below Standard (safety-hooks.ts).
  Glob: { keys: ["path"], targetOptional: true },
};

/** Key names that carry a filesystem path, for tools not in the table above */
const PATH_KEY_PATTERN = /path|file|dir/i;

/**
 * Every path a tool call would touch, or null when the input shape gives no
 * answer - callers must treat null as "cannot verify" and deny. An empty array
 * means the opposite: a recognized input that names no particular file.
 */
function collectToolPaths(
  toolName: string,
  toolInput: unknown,
): string[] | null {
  if (!toolInput || typeof toolInput !== "object") return null;
  const record = toolInput as Record<string, unknown>;
  const spec = TOOL_PATH_SPECS[toolName];

  const paths: string[] = [];
  for (const key of spec?.keys ?? []) {
    const value = record[key];
    if (typeof value === "string" && value) paths.push(value);
  }
  if (paths.length > 0) return paths;

  // Unrecognized shape: take any string under a path-shaped key, so a tool that
  // renames or adds a path field is still checked. This runs for an
  // optional-target tool too, so a renamed `path` is caught rather than read as
  // "no target given".
  for (const [key, value] of Object.entries(record)) {
    if (typeof value !== "string" || !value) continue;
    if (PATH_KEY_PATTERN.test(key)) paths.push(value);
  }
  if (paths.length > 0) return paths;

  return spec?.targetOptional ? [] : null;
}

function policyCwd(value: unknown): string | null {
  if (typeof value !== "string" || !value || !isAbsolute(value)) return null;
  return resolve(value);
}

/**
 * Resolve ~ and absolute paths without cwd; relative paths require agent cwd.
 * home is what ~ expands to; a literal ~/.isomux is office state whatever it is.
 */
function resolvePath(
  filePath: string,
  cwd: unknown,
  home: string = homedir(),
): string | null {
  if (filePath === "~/.isomux") return ISOMUX_DIR;
  if (filePath.startsWith("~/.isomux/")) {
    return resolve(ISOMUX_DIR, filePath.slice("~/.isomux/".length));
  }
  if (filePath.startsWith("~/")) return resolve(home, filePath.slice(2));
  if (filePath === "~") return resolve(home);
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

function isAtOrBelow(filePath: string, root: string): boolean {
  return filePath === root || filePath.startsWith(root + "/");
}

function isAtOrBelowStateRoot(filePath: string): boolean {
  return isAtOrBelow(filePath, ISOMUX_DIR);
}

// The systemd user units the office owns (office-units.ts): an app reads its
// proxy secret and its vault secrets from its environment, so a unit file or
// a drop-in that applies to one, or a change to the user manager's
// environment, would hand them to an agent at the next start. Accident
// protection at the safety-hook level, not a boundary.
type OfficeUnits = { appPrefix: string; officeUnit: string | null };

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

// Every directory systemd reads user units and drop-ins from has one of these
// names under a directory named systemd, so a name match covers them all,
// XDG_CONFIG_DIRS and XDG_DATA_DIRS too, without the user manager's
// environment.
const UNIT_DIR_NAMES = new Set([
  "user",
  "user.control",
  "transient",
  "generator",
  "generator.early",
  "generator.late",
]);

type ProtectedSystemdWrite = "unit" | "environment";

// What a write to `path` would change that the hooks protect: a unit or
// drop-in of an office unit, the user manager's environment (systemd's
// user.conf and user.conf.d, read at daemon-reexec, or an environment.d
// file, read at each daemon-reload), or nothing. Checked as written and
// after symlinks.
function protectedSystemdWrite(
  path: string,
  units: OfficeUnits,
): ProtectedSystemdWrite | null {
  for (const candidate of new Set([path, realOrNearest(path)])) {
    const parts = candidate.split("/");
    for (let i = 0; i < parts.length; i++) {
      if (parts[i] === "environment.d") return "environment";
      if (parts[i - 1] !== "systemd") continue;
      if (parts[i] === "user.conf" || parts[i] === "user.conf.d")
        return "environment";
      const entry = parts[i + 1];
      if (
        UNIT_DIR_NAMES.has(parts[i]) &&
        entry !== undefined &&
        isProtectedUnitEntry(entry, units)
      )
        return "unit";
    }
  }
  return null;
}

const UNIT_WRITE_REASON =
  "Writing a systemd unit or drop-in for the Isomux office or its apps is not allowed: " +
  "it changes how they start, and apps keep secrets in their environment.";
const MANAGER_ENVIRONMENT_REASON =
  "Changing the environment of the systemd user manager (`user.conf`, `user.conf.d`, " +
  "`environment.d`, `systemctl set-environment`) is not allowed: it reaches every Isomux app " +
  "at its next start, and apps keep secrets in their environment.";

function protectedSystemdReason(kind: ProtectedSystemdWrite): string {
  return kind === "unit" ? UNIT_WRITE_REASON : MANAGER_ENVIRONMENT_REASON;
}

// systemctl options that take the next word as their value (systemd 255
// `systemctl --help`), so the value is not taken for the verb. With `=` they
// take nothing more.
const SYSTEMCTL_VALUE_OPTIONS = new Set([
  "-H",
  "--host",
  "-M",
  "--machine",
  "-t",
  "--type",
  "-p",
  "--property",
  "-P",
  "-s",
  "--signal",
  "-n",
  "--lines",
  "-o",
  "--output",
  "--state",
  "--kill-whom",
  "--kill-value",
  "--root",
  "--image",
  "--image-policy",
  "--job-mode",
  "--what",
  "--timestamp",
  "--preset-mode",
  "--drop-in",
  "--message",
  "--boot-loader-entry",
  "--boot-loader-menu",
  "--reboot-argument",
  "--when",
  "--check-inhibitors",
]);

const UNIT_TYPE_SUFFIX =
  /\.(?:service|socket|target|timer|path|mount|automount|swap|slice|scope|device)$/;

// A systemctl call that changes the user manager's environment (every unit it
// starts later) or a unit the office owns, or null.
function systemctlReason(command: string, units: OfficeUnits): string | null {
  for (const cmd of collectCommands(command)) {
    if (cmd.name !== "systemctl") continue;
    const operands: ShellWord[] = [];
    for (let i = 0; i < cmd.args.length; i++) {
      const word = cmd.args[i];
      if (word.redirect) continue;
      if (word.text.startsWith("-") && word.text.length > 1) {
        if (SYSTEMCTL_VALUE_OPTIONS.has(word.text)) i++;
        continue;
      }
      operands.push(word);
    }
    const [verb, ...rest] = operands;
    if (verb === undefined) continue;
    if (verb.text === "set-environment" || verb.text === "import-environment")
      return MANAGER_ENVIRONMENT_REASON;
    if (verb.text !== "edit" && verb.text !== "set-property") continue;
    // edit takes units; set-property one unit, then its assignments.
    const names = verb.text === "edit" ? rest : rest.slice(0, 1);
    for (const name of names) {
      if (name.dynamic || /[$`*?[\]{}]/.test(name.text))
        return UNIT_WRITE_REASON;
      // systemctl adds .service to a name without a unit type.
      const unit = UNIT_TYPE_SUFFIX.test(name.text)
        ? name.text
        : `${name.text}.service`;
      if (isProtectedUnitEntry(unit, units)) return UNIT_WRITE_REASON;
    }
  }
  return null;
}

/**
 * The shell an action runs in. home is where its ~ starts, tmpDir its TMPDIR
 * when the context gives one. units names the systemd units the office owns.
 */
type AgentShell = {
  home: string;
  tmpDir: string | null;
  units: OfficeUnits;
};

function agentShell(context: PolicyContext): AgentShell {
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

function isProtectedRelativeCandidate(filePath: string): boolean {
  if (isAbsolute(filePath) || filePath.startsWith("~/") || filePath === "~") {
    return false;
  }
  return normalize(filePath)
    .split("/")
    .some((segment) => segment === ".isomux");
}

/** writer: the command that writes to the target, when it is one of its
 *  words (not a redirect). */
function denyMissingCwd(
  toolName: string,
  filePath: string,
  writer?: string,
): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: Isomux could not resolve the relative path because the tool call ` +
      `did not include a non-empty absolute agent cwd.\n\n` +
      `${toolName} target: ${filePath}${writtenBy(writer)}\n\n` +
      `Tell the member that the safety hook received a missing or invalid cwd, ` +
      `and use an absolute write target.`,
  );
}

function denyUnverifiablePath(toolName: string, rule: string): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: Isomux could not tell which file ${toolName} would touch, so it could not check ` +
      `it against ${rule}. Guarded tools are denied rather than waved through when their input ` +
      `shape isn't recognized.\n\n` +
      `Tell the member which tool and which input fields hit this, so the guard can be updated.`,
  );
}

// Whitespace an engine may strip around a patch line: JS \s, plus U+0085,
// which Rust's str::trim (Codex's parser) strips and JS does not. To find a
// line's kind, stripping more than an engine only adds paths or accepts a
// patch it then rejects; a path itself is read both ways (patchHeaderPaths).
const PATCH_TRIM = /^[\s\u0085]+|[\s\u0085]+$/g;
const patchTrim = (text: string) => text.replace(PATCH_TRIM, "");
// The file a header names, as each engine reads it: OpenCode trims the path
// with JS trim, Codex with Rust's. Both are checked when they differ, for
// example around a U+0085. Null when one is empty or holds a NUL.
function patchHeaderPaths(rest: string): string[] | null {
  const paths = [...new Set([rest.trim(), patchTrim(rest)])];
  return paths.every((path) => path && !path.includes("\0")) ? paths : null;
}
// OpenCode's heredoc wrapper: `<<'EOF'` or `cat <<EOF` around the patch.
const PATCH_HEREDOC = /^(?:cat\s+)?<<(['"]?)(\w+)\1\s*\n([\s\S]*?)\n\2\s*$/;

/**
 * Paths named by a patch: Codex's apply_patch envelope and OpenCode's patch
 * tool.
 *
 * Patch content is data, not shell text. The text is read as the engines
 * read it: trimmed, unwrapped from a heredoc, one "\r" dropped per line, and
 * each control line matched after its leading whitespace is stripped, so an
 * indented header cannot hide a file. A move touches both its Update source and
 * destination. Null means the envelope does not identify a complete,
 * supported path set; the caller denies that as unverifiable rather than
 * treating it as a runtime checker fault.
 */
function extractApplyPatchPaths(patch: unknown): string[] | null {
  if (typeof patch !== "string") return null;
  const text = patchTrim(patch);
  const lines = (text.match(PATCH_HEREDOC)?.[3] ?? text)
    .split("\n")
    .map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  if (patchTrim(lines[0]) !== "*** Begin Patch") return null;
  if (lines.length < 2 || patchTrim(lines.at(-1)!) !== "*** End Patch")
    return null;
  const paths: string[] = [];
  let section: "add" | "delete" | "update" | null = null;
  let movedCurrentUpdate = false;
  for (const raw of lines.slice(1, -1)) {
    const line = raw.replace(/^[\s\u0085]+/, "");
    const header = line.match(/^\*\*\* (Add|Delete|Update) File: ([^]+)$/);
    if (header) {
      const named = patchHeaderPaths(header[2]);
      if (!named) return null;
      const operation = header[1];
      if (operation === "Add") section = "add";
      else if (operation === "Delete") section = "delete";
      else if (operation === "Update") section = "update";
      else return null;
      movedCurrentUpdate = false;
      paths.push(...named);
      continue;
    }
    const move = line.match(/^\*\*\* Move to: ([^]+)$/);
    if (move) {
      const named = patchHeaderPaths(move[1]);
      if (section !== "update" || movedCurrentUpdate || !named) return null;
      movedCurrentUpdate = true;
      paths.push(...named);
      continue;
    }
    const control = raw.trimEnd();
    if (control.startsWith("*** ") && control !== "*** End of File")
      return null;
  }
  return paths.length > 0 ? paths : null;
}

// openssl options that name a file openssl writes. Every subcommand, and
// each cipher and digest name, parses its options with one parser, and an
// option a subcommand does not take ends the run before it writes, so the
// list holds for every subcommand.
const OPENSSL_WRITE_OPTIONS = [
  "out",
  "keyout",
  "keylogfile",
  "sess_out",
  "msgfile",
  "writerand",
  "outdir",
  "certsout",
  "CAserial",
  "srpvfile",
  "outpubkey",
  "reqout",
  "respout",
  "certout",
  "chainout",
  "extracertsout",
  "cacertsout",
  "newkeyout",
  "srvcertout",
  "newwithnew",
  "newwithold",
  "oldwithnew",
  "crlout",
  "template",
  "keyspec",
  "reqout_only",
  "rspout",
];
// The options that write stdout for the value `-`; every other option opens
// a file named `-`.
const OPENSSL_STDOUT_OPTIONS = ["out", "keyout"];
// cmp's options that take a list of files, split on commas and whitespace.
const OPENSSL_LIST_OPTIONS = ["reqout", "rspout"];

/** The part of a word from start to end, with its references. */
function wordPart(word: ShellWord, start: number, end: number): ShellWord {
  const inside = (at: number) => at >= start && at < end;
  return {
    text: word.text.slice(start, end),
    quoted: word.quoted,
    ...(word.dynamic ? { dynamic: true } : {}),
    ...(word.refs
      ? {
          refs: word.refs
            .filter((ref) => inside(ref.at))
            .map((ref) => ({
              ...ref,
              at: ref.at - start,
              ...(ref.end === undefined ? {} : { end: ref.end - start }),
            })),
        }
      : {}),
    ...(word.quotedAt
      ? { quotedAt: word.quotedAt.filter(inside).map((at) => at - start) }
      : {}),
    ...(word.outputAt
      ? {
          outputAt: word.outputAt
            .filter((o) => inside(o.at))
            .map((o) => ({ ...o, at: o.at - start })),
        }
      : {}),
  };
}

/** Each option of an openssl call (`-name v`, `-name=v`, `--name v`,
 *  `--name=v`) with its value. Every word is read: options after an operand
 *  or `--` make openssl fail, so reading them only over-reads. */
function opensslOptions(
  args: ShellWord[],
): { name: string; value: ShellWord | undefined }[] {
  const found: { name: string; value: ShellWord | undefined }[] = [];
  args.forEach((word, i) => {
    const match = /^--?([A-Za-z0-9_-]+)(=?)/.exec(word.text);
    if (!match) return;
    const next = args[i + 1];
    const value = match[2]
      ? wordPart(word, match[0].length, word.text.length)
      : next && !next.redirect
        ? next
        : undefined;
    found.push({ name: match[1], value });
  });
  return found;
}

/**
 * The files an openssl call writes from its words: each write option's
 * value, x509's serial file named from -CA, cms and smime -signer under
 * -verify, and the names rehash makes in each directory it is given.
 */
function opensslWrites(args: ShellWord[]): ShellWord[] {
  const plain = args.filter((word) => !word.redirect);
  const subcommand = plain[0]?.text;
  if (subcommand === "rehash") return rehashWrites(plain.slice(1));
  const options = opensslOptions(plain);
  const out: ShellWord[] = [];
  const value = (name: string) =>
    options.filter((o) => o.name === name && o.value).map((o) => o.value!);
  for (const { name, value: word } of options) {
    if (!word || !OPENSSL_WRITE_OPTIONS.includes(name)) continue;
    if (word.text === "-" && OPENSSL_STDOUT_OPTIONS.includes(name)) continue;
    if (!OPENSSL_LIST_OPTIONS.includes(name)) {
      out.push(word);
      continue;
    }
    for (const part of word.text.matchAll(/[^,\s]+/g))
      out.push(wordPart(word, part.index, part.index + part[0].length));
  }
  // x509 -CA keeps its serial in a file named from the CA's: openssl cuts
  // the name at its last `.`, anywhere in the path, and adds `.srl`.
  if (subcommand === "x509" && !value("CAserial").length)
    for (const ca of value("CA")) {
      const dot = ca.text.lastIndexOf(".");
      const stem = wordPart(ca, 0, dot === -1 ? ca.text.length : dot);
      out.push({ ...stem, text: `${stem.text}.srl` });
    }
  // Under -verify, -signer names the file the signer certificates go to.
  if (
    (subcommand === "cms" || subcommand === "smime") &&
    options.some((o) => o.name === "verify")
  )
    out.push(...value("signer"));
  return out;
}

/** rehash and c_rehash make names in each directory operand. */
function rehashWrites(args: ShellWord[]): ShellWord[] {
  return args
    .filter((word) => !word.redirect && !word.text.startsWith("-"))
    .map((directory) => ({
      ...directory,
      text: `${directory.text}/*`,
      ...(directory.raw ? { raw: `${directory.raw}/*` } : {}),
      dynamic: true,
    }));
}

/** rehash or c_rehash with no directory operand: it links into each
 *  directory of SSL_CERT_DIR. */
function rehashesCertDirectories(command: EffectiveCommand): boolean {
  const plain = command.args.filter((word) => !word.redirect);
  if (command.name === "openssl") {
    if (plain[0]?.text !== "rehash") return false;
    plain.shift();
  } else if (command.name !== "c_rehash") return false;
  return rehashWrites(plain).length === 0;
}

function writeTargets(command: EffectiveCommand): ShellWord[] {
  const redirects = command.args.filter((word) => word.redirect === "output");
  const args = command.args.filter((word) => !word.redirect);
  if (command.name === "dd") {
    const outputs = args.filter((word) => word.text.startsWith("of="));
    return [
      ...redirects,
      ...outputs.map((output) => ({
        ...output,
        text: output.text.slice("of=".length),
      })),
    ];
  }
  if (command.name === "truncate")
    return [...redirects, ...truncateFileOperands(args)];
  // -delete removes each start path and what is below it.
  if (command.name === "find") {
    const { starts, deletes, files } = findExpression(args);
    return [...redirects, ...files, ...(deletes ? starts : [])];
  }
  if (command.wrapper) return [...redirects, ...wrapperWrites(command)];
  if (command.name === "curl") return [...redirects, ...curlWrites(args)];
  if (command.name === "openssl") return [...redirects, ...opensslWrites(args)];
  if (command.name === "c_rehash") return [...redirects, ...rehashWrites(args)];
  if (AWK_COMMANDS.includes(command.name)) {
    const { programs, files, inplace } = awkCall(args);
    // awk opens a literal name as written: no ~ or glob expansion.
    const literal = (text: string): ShellWord => ({
      text,
      quoted: true,
      dynamic: text.includes("$"),
    });
    return [
      ...redirects,
      ...programs.flatMap(({ word }) =>
        awkProgramEffects(word.text).writes.map(literal),
      ),
      ...(inplace ? files : []),
    ];
  }
  if (COPY_COMMANDS.includes(command.name))
    return [
      ...redirects,
      ...[
        ...copyOperands({ ...command, args }).destinations,
        ...namesInDirectory({ ...command, args }),
        ...(command.name === "rsync" ? rsyncWrites(args) : []),
      ].filter((word) => !isRemoteOperand(command.name, word)),
    ];
  if (command.name === "mv" || command.name === "ln")
    return [
      ...redirects,
      ...args.filter((word) => !word.text.startsWith("-")),
      ...namesInDirectory({ ...command, args }),
    ];
  // A program parses its options after the shell removed the quotes, so a
  // quoted flag (`sed '-i'`) is still a flag.
  if (command.name === "sed") {
    const inPlace = args.some(
      (word) =>
        /^-[^-]*i/.test(word.text) ||
        (word.text.startsWith("--") &&
          longOptions(word.text.slice(2).split("=")[0]).includes("in-place")),
    );
    return inPlace
      ? [
          ...redirects,
          ...readerPathOperands(args, SED_GRAMMAR).map(
            (text) =>
              args.find((word) => word.text === text) ?? {
                text,
                quoted: false,
              },
          ),
        ]
      : redirects;
  }
  if (command.name === "perl") {
    const { inPlace, files } = perlSwitches(args);
    return inPlace ? [...redirects, ...files] : redirects;
  }
  if (!WRITE_COMMANDS.includes(command.name)) return redirects;
  return [...redirects, ...args.filter((word) => !word.text.startsWith("-"))];
}

// rsync's options that name a file or directory it writes (rsync takes
// only full long names). A relative backup, partial or temp directory is
// below the destination, so it counts there as well as in the cwd.
const RSYNC_WRITE_OPTIONS = [
  "--backup-dir",
  "--log-file",
  "-T",
  "--temp-dir",
  "--partial-dir",
  "--write-batch",
  "--only-write-batch",
];
const RSYNC_DESTINATION_RELATIVE = [
  "--backup-dir",
  "-T",
  "--temp-dir",
  "--partial-dir",
];

function rsyncOptionWrites(
  args: ShellWord[],
): { name: string; value: ShellWord }[] {
  const found: { name: string; value: ShellWord }[] = [];
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (word.redirect) continue;
    const text = word.text;
    if (text === "--") break;
    if (text.startsWith("--")) {
      const eq = text.indexOf("=");
      const name = eq === -1 ? text : text.slice(0, eq);
      if (!RSYNC_WRITE_OPTIONS.includes(name)) continue;
      const value =
        eq !== -1 ? { ...word, text: text.slice(eq + 1) } : args[i + 1];
      if (value) found.push({ name, value });
      continue;
    }
    if (text.length < 2 || !text.startsWith("-")) continue;
    // A cluster: -T takes the rest of the word or the next word; the other
    // value letters end the cluster too (COPY_VALUE_FLAGS).
    for (let j = 1; j < text.length; j++) {
      const flag = `-${text[j]}`;
      if (!COPY_VALUE_FLAGS.rsync.has(flag)) continue;
      const rest = text.slice(j + 1);
      if (flag === "-T") {
        const value = rest ? { ...word, text: rest } : args[i + 1];
        if (value) found.push({ name: flag, value });
      }
      break;
    }
  }
  return found;
}

/** The files and directories rsync's options write, as written. */
function rsyncWrites(args: ShellWord[]): ShellWord[] {
  return rsyncOptionWrites(args).map(({ value }) => value);
}

/** A relative backup, partial or temp directory, with each destination it
 *  can be below. */
function rsyncDestinationWrites(
  args: ShellWord[],
): { target: ShellWord; directory: ShellWord }[] {
  const destinations = copyOperands({ name: "rsync", args }).destinations;
  return rsyncOptionWrites(args)
    .filter(
      ({ name, value }) =>
        RSYNC_DESTINATION_RELATIVE.includes(name) &&
        !isAbsolute(value.text) &&
        !value.text.startsWith("~"),
    )
    .flatMap(({ value }) =>
      destinations
        .filter((d) => !isRemoteOperand("rsync", d))
        .map((directory) => ({ target: value, directory })),
    );
}

/**
 * The files a wrapper writes itself: an option's file (strace -o, time -o,
 * script -O), flock's lock file, and script's typescript (./typescript when
 * it names none).
 */
function wrapperWrites(command: EffectiveCommand): ShellWord[] {
  const spec = WRAPPERS[command.name];
  if (!spec) return [];
  const parse = wrapperParse(command.name, command.args);
  const out = parse.options
    .filter((option) => spec.writes?.includes(option.name) && option.value)
    .map((option) => option.value!);
  const operand = parse.operands[0];
  if (command.name === "flock" && operand && !/^\d+$/.test(operand.text))
    out.push(operand);
  if (
    command.name === "script" &&
    !parse.options.some((o) =>
      ["-h", "-V", "--help", "--version"].includes(o.name),
    )
  )
    out.push(
      operand ?? { text: "typescript", quoted: false, raw: "typescript" },
    );
  return out;
}

// The paths a copy, move or link makes when its destination is a directory:
// each literal source's name below it. A name can be what makes a write
// protected (a systemd unit, protectedSystemdWrite). A source that is not
// literal adds nothing, as its name is unknown.
function namesInDirectory(command: EffectiveCommand): ShellWord[] {
  const { sources, destinations } = copyOperands(command);
  const out: ShellWord[] = [];
  for (const destination of destinations)
    for (const source of sources) {
      if (source.redirect || source.dynamic || /[$`*?[\]{}]/.test(source.text))
        continue;
      // A remote source keeps its name on the path after the host part.
      const path = isRemoteOperand(command.name, source)
        ? remotePath(source.text)
        : source.text;
      const name = basename(path);
      if (!name || name === "." || name === "..") continue;
      out.push({
        ...destination,
        text: `${destination.text.replace(/\/+$/, "")}/${name}`,
      });
    }
  return out;
}

/** Output operands of truncate, excluding option values that are only read. */
function truncateFileOperands(args: ShellWord[]): ShellWord[] {
  const operands: ShellWord[] = [];
  let endOfOptions = false;
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (!endOfOptions && word.text === "--") {
      endOfOptions = true;
      continue;
    }
    if (
      !endOfOptions &&
      ["-r", "--reference", "-s", "--size"].includes(word.text)
    ) {
      i++;
      continue;
    }
    if (!endOfOptions && word.text.startsWith("-")) continue;
    operands.push(word);
  }
  return operands;
}

/**
 * Perl's switch walk: whether the one-liner edits in place, and its input
 * files without the program text. A switch that takes the rest of its cluster
 * as a value ends the cluster, so `-MList::Util` and the program after `-e`
 * never read as `-i`.
 */
function perlSwitches(args: ShellWord[]): {
  inPlace: boolean;
  files: ShellWord[];
} {
  const files: ShellWord[] = [];
  let inPlace = false;
  let programFromFlag = false;
  let endOfOptions = false;
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    const text = word.text;
    if (!endOfOptions && text === "--") {
      endOfOptions = true;
      continue;
    }
    if (endOfOptions || !/^-[^-]/.test(text)) {
      files.push(word);
      continue;
    }
    for (let j = 1; j < text.length; j++) {
      const flag = text[j];
      const rest = text.slice(j + 1);
      if (flag === "e" || flag === "E") {
        programFromFlag = true;
        if (!rest) i++;
        break;
      }
      // The rest of the cluster is the backup extension (`-pi.bak`).
      if (flag === "i") {
        inPlace = true;
        break;
      }
      if (flag === "I") {
        if (!rest) i++;
        break;
      }
      if ("MmxFDV".includes(flag)) break;
      if (flag === "d" && /^[t:]/.test(rest)) break;
      if (flag === "0") j += /^(?:x[0-9a-fA-F]*|[0-7]*)/.exec(rest)![0].length;
      else if (flag === "l") j += /^[0-7]*/.exec(rest)![0].length;
      else if (flag === "C")
        j += /^(?:\d+|[IOEioeSDALa]*)/.exec(rest)![0].length;
    }
  }
  if (!programFromFlag) files.shift();
  return { inPlace, files };
}

function dynamicDirectoryTarget(target: ShellWord | undefined): boolean {
  return (
    !target ||
    target.dynamic ||
    target.text.includes("$") ||
    target.text.includes("``")
  );
}

/**
 * What a shell line may have put in each variable, so a write through `$D`
 * is checked like the path D holds. Scope is flat and assignments apply to
 * the whole line, so every value a name gets on the line counts: this fails
 * closed. `state` marks a name Isomux sets to a state path; `unresolvable`
 * one whose value the hook cannot follow (printf -v, a chain past the cap).
 * `unknown` marks a value the line gives that the hook does not compute
 * (read, command output, a positional parameter): a write target through it
 * fails closed, and a quoted reference to it stays one word.
 * `untrackedUnknown` is set when the line holds a setter the hook does not
 * follow: then a name the line does not set may hold anything, too. A name
 * the line never sets otherwise holds what the office gave the shell, and
 * STATE_PATH_VARIABLES lists which of those are state paths.
 */
type VariableValue = { text: string; raws: string[] };
/** A word that gives a value: its text after NAME=, and the references bash
 *  expands in it (refs, offsets in text). */
type ValueWord = {
  text: string;
  raw?: string;
  outputAt?: unknown[];
  refs?: { at: number; end?: number }[];
};
type Variable = {
  values: VariableValue[];
  state: boolean;
  unresolvable: boolean;
  unknown?: boolean;
  /** Unknown only because eval or source may set the name: the values the
   *  line sets stay possible (withNamesExpanded). */
  evalMaySet?: boolean;
  /** A value the line gives is unknown through a reference bash expands
   *  (not one in '...'), command output or a setter the hook does not
   *  follow (linePayloads). */
  opaque?: boolean;
  /** eval or source may set the name. */
  evalTouched?: boolean;
};
type Variables = Map<string, Variable> & {
  untrackedUnknown?: boolean;
  anyName?: boolean;
  /** A ${!N:=w} bash expands may set a name the hook cannot read. */
  unreadNames?: boolean;
  /** Arithmetic may give any name a number. */
  numberAny?: boolean;
  /** The command lines arithmetic on the line may run (arithmeticTargets). */
  arithmeticPayloads?: Set<string>;
  /** The shell's home, for a ~ value that lands inside a word. */
  home?: string;
};

/**
 * Names bash sets by itself to text that can hold a path (bash 5.2 manual,
 * "Shell Variables"). PWD is followed while the line does not move.
 */
const BASH_SET_NAMES = new Set([
  "_",
  "OLDPWD",
  "DIRSTACK",
  "BASH_REMATCH",
  "REPLY",
  "OPTARG",
  "MAPFILE",
  "COPROC",
  "BASH_ARGV",
  "BASH_ARGV0",
  "BASH_SOURCE",
  "BASH_COMMAND",
  "BASH_EXECUTION_STRING",
  "FUNCNAME",
  "READLINE_LINE",
  "COMP_LINE",
  "COMP_WORDS",
  "COMPREPLY",
]);

/**
 * Builtins that set names the hook does not follow. eval and source can set
 * any name, tracked ones too.
 */
const UNFOLLOWED_SETTERS = [
  "read",
  "mapfile",
  "readarray",
  "getopts",
  "coproc",
];
const ANY_NAME_SETTERS = ["eval", "source", "."];

// Past this many values a name, or combinations a target, are unresolvable.
const VARIABLE_VALUE_CAP = 32;
// The payloads every check of one line reads, at every depth (eval, trap,
// bash -c, callbacks), and their text; checkBashSafety adds 4 times the
// line's length to the text. Each value of a payload that runs a payload is
// a line, so reads grow as values^depth; past either cap, the line is refused.
const PAYLOAD_READ_CAP = 256;
const PAYLOAD_TEXT_CAP = 32 * 1024;

/** Takes a payload of `text` from the line's budget; past it, TooDeep. */
function spendPayload(text: string): void {
  const budget = memo?.payloads;
  if (!budget) return;
  budget.left--;
  budget.text -= text.length;
  if (budget.left < 0 || budget.text < 0) throw new TooDeep();
}
const ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?\+?=/;
const DECLARATION_BUILTINS = [
  "export",
  "declare",
  "local",
  "readonly",
  "typeset",
];
const LITERAL_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
// NAME or an element NAME[i].
const ELEMENT_NAME = /^([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?$/;
// A declaration operand: NAME, NAME[i], NAME=w, NAME+=w, NAME[i]=w.
const DECLARATION_OPERAND =
  /^([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?(?:\+?=|$)/;
/**
 * Commands that set a name or run a line in this shell. A command named by
 * an expansion that may be one of them may set any name.
 */
const NAME_SETTING_COMMANDS = [
  ...DECLARATION_BUILTINS,
  ...UNFOLLOWED_SETTERS,
  ...ANY_NAME_SETTERS,
  "printf",
  "wait",
  "let",
  "unset",
  "builtin",
  "command",
  "trap",
  "alias",
];
/**
 * The options of a builtin that sets names and that take a value: `value`
 * lists them, `name` the one whose value is a name, `callback` the one whose
 * value is a line. `operands` is true when its operands are names.
 */
const SETTER_OPTIONS: Record<
  string,
  { value: string; name: string; callback?: string; operands: boolean }
> = {
  read: { value: "adinNptu", name: "a", operands: true },
  mapfile: { value: "dnOsuCc", name: "", callback: "C", operands: true },
  readarray: { value: "dnOsuCc", name: "", callback: "C", operands: true },
  wait: { value: "p", name: "p", operands: false },
  printf: { value: "v", name: "v", operands: false },
};
// $NAME, ${NAME}, ${NAME[i]}, ${NAME<op>...}, ${!...}, ${N...}, and the
// positional and special parameters $0-$9 $@ $* $# $? $$ $! $-.
const VARIABLE_REFERENCE =
  /\$(?:\{(!?)([A-Za-z_][A-Za-z0-9_]*)?(?:\[[^\]]*\])?[^}]*\}|([A-Za-z_][A-Za-z0-9_]*|[0-9@*#?$!-]))/g;
const PATH_DELIMITERS = /[/)"'}\s(=`;|&<>]/;

// HOME starts as "~", so $HOME and a leading ~ both resolve from the shell's
// home (resolvePath), and through every value HOME gets on the line. TMPDIR
// is followed only when the context gives the shell's own.
function seededVariables(shell: AgentShell, cwd: unknown): Variables {
  const variables: Variables = new Map(
    STATE_PATH_VARIABLES.map((name) => [
      name,
      { values: [], state: true, unresolvable: false },
    ]),
  );
  variables.set("HOME", {
    values: [{ text: "~", raws: [] }],
    state: false,
    unresolvable: false,
  });
  variables.home = shell.home;
  if (shell.tmpDir)
    variables.set("TMPDIR", {
      values: [{ text: shell.tmpDir, raws: [] }],
      state: false,
      unresolvable: false,
    });
  const directory = policyCwd(cwd);
  variables.set("PWD", {
    values: directory ? [{ text: directory, raws: [] }] : [],
    state: false,
    unresolvable: false,
    unknown: !directory,
  });
  return variables;
}

/**
 * True when a reference stands for a value the hook does not know: a
 * positional parameter, a name bash sets, an operator the hook does not
 * compute, or a name the line fills in a way the hook does not follow.
 * $# $? $$ $! $- and ${#NAME} give numbers or flags, never a path.
 */
function unknownReference(
  match: RegExpMatchArray,
  variables: Variables,
): boolean {
  if (match[3]) {
    if (/^[0-9@*]$/.test(match[3])) return true;
    if (/^[#?$!-]$/.test(match[3])) return false;
  } else {
    const inner = match[0].slice(2, -1);
    if (
      /^(?:[#?$!-]|#[0-9@*]?|#[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?)$/.test(
        inner,
      )
    )
      return false;
    if (!match[2] || match[1] === "!") return true;
    const rest = BRACED_REFERENCE.exec(match[0])?.[1] ?? "";
    if (rest && !DEFAULT_OPERATOR.test(rest)) return true;
  }
  const name = match[2] ?? match[3];
  if (BASH_SET_NAMES.has(name)) return true;
  const variable = variables.get(name);
  return variable
    ? Boolean(variable.unknown)
    : Boolean(variables.untrackedUnknown);
}

/**
 * The path segments of a target. An unbraced $NAME ends where its name ends,
 * like ${NAME}: the name may be unset, so $x.isomux can be .isomux.
 */
function pathSegments(text: string): string[] {
  return text
    .replace(/\$(?:[A-Za-z_][A-Za-z0-9_]*|[0-9@*#?$!-])/g, "$&/")
    .split(PATH_DELIMITERS);
}

function namesIsomuxSegment(text: string): boolean {
  return pathSegments(text).includes(".isomux");
}

// A glob segment: *, ?, [...] or an extglob group @( !( +( *( ?(.
const GLOB_SYNTAX = /[*?[]|[@!+]\(/;
const EXTGLOB = /[@!+*?]\(/;

function hasGlob(text: string): boolean {
  return GLOB_SYNTAX.test(text);
}

/**
 * True when a path segment can be `name`. A glob matches ignoring case
 * (nocaseglob can be on), and its * a leading dot (dotglob); an extglob
 * group can be any name. A literal segment matches only itself.
 */
function segmentMayBe(segment: string, name: string): boolean {
  if (segment === name) return true;
  if (!hasGlob(segment)) return false;
  if (EXTGLOB.test(segment)) return true;
  return new RegExp(segmentPattern(segment).source, "i").test(name);
}

/** Like namesIsomuxSegment, for a segment that is a glob. */
function mayNameIsomuxSegment(text: string): boolean {
  return pathSegments(text).some((segment) => segmentMayBe(segment, ".isomux"));
}

/**
 * True when a glob segment can match . or .., which the lexical resolve cannot
 * fold: only one that starts with a literal dot can (globskipdots off).
 */
function mayBeDotSegment(text: string): boolean {
  return text
    .split("/")
    .some(
      (segment) =>
        segment.startsWith(".") &&
        !/^\.[^.*?[@!+]/.test(segment) &&
        hasGlob(segment) &&
        (segmentMayBe(segment, ".") || segmentMayBe(segment, "..")),
    );
}

/**
 * The words bash makes of a word's brace expansion. A ${...} reference is no
 * brace group. null past the sanity limit.
 */
function expandWordBraces(text: string): string[] | null {
  const references: string[] = [];
  const masked = text.replace(/\$\{[^}]*\}/g, (reference) => {
    references.push(reference);
    return `\uE000${references.length - 1}\uE000`;
  });
  if (!/\{[^}]*,/.test(masked)) return [text];
  const words = expandBraces(masked);
  return (
    words?.map((word) =>
      word.replace(/\uE000(\d+)\uE000/g, (_, index) => references[+index]),
    ) ?? null
  );
}

/**
 * True when a glob path can match a path at or below the state root: the
 * state root itself, or the .isomux in the home folder that resolvePath maps
 * to it. `**` spans any number of segments.
 */
function globMayReachStateRoot(pattern: string, home: string): boolean {
  const parts = pattern.split("/").filter(Boolean);
  return [
    ...new Set([
      ISOMUX_DIR,
      resolve(homedir(), ".isomux"),
      resolve(home, ".isomux"),
    ]),
  ].some((root) => {
    const names = root.split("/").filter(Boolean);
    let reached = new Set([0]);
    for (const part of parts) {
      const next = new Set<number>();
      for (const at of reached) {
        if (at === names.length) next.add(at);
        else if (part.includes("**"))
          for (let k = at; k <= names.length; k++) next.add(k);
        else if (segmentMayBe(part, names[at])) next.add(at + 1);
      }
      reached = next;
      if (reached.size === 0) return false;
    }
    return reached.has(names.length);
  });
}

/**
 * True when some segment can be `name` and its text names it: a segment of
 * only wildcards (*, ?, a bracket) can be every name.
 */
function pinsName(segment: string): boolean {
  return /[^*?]/.test(segment.replace(/\[[^\]]*\]/g, ""));
}

/**
 * protectedSystemdWrite for a glob path: the kind of some path it can match.
 * protectedSystemdWrite matches these names at any depth, so a glob counts
 * only where its own text names one of them; else every glob would match
 * environment.d. A glob in the unit entry slot can be an office unit.
 */
function globSystemdWrite(
  pattern: string,
  units: OfficeUnits,
): ProtectedSystemdWrite | null {
  type Slot = (segment: string) => boolean;
  const name =
    (...names: string[]): Slot =>
    (segment) =>
      names.some((one) => segmentMayBe(segment, one));
  const shapes: [ProtectedSystemdWrite, Slot[]][] = [
    ["environment", [name("environment.d")]],
    ["environment", [name("systemd"), name("user.conf", "user.conf.d")]],
    [
      "unit",
      [
        name("systemd"),
        name(...UNIT_DIR_NAMES),
        (segment) => hasGlob(segment) || isProtectedUnitEntry(segment, units),
      ],
    ],
  ];
  const matches = (parts: string[], slots: Slot[]): boolean => {
    // A state: how many slots are matched, and whether the text names one.
    let states = new Set<string>();
    for (const part of parts) {
      const next = new Set<string>(["0:"]);
      for (const state of [...states, "0:"]) {
        const at = parseInt(state);
        const pinned = state.endsWith("p");
        if (at === slots.length) next.add(state);
        else if (part.includes("**"))
          for (let k = at; k <= slots.length; k++)
            next.add(`${k}:${pinned ? "p" : ""}`);
        else if (slots[at](part))
          next.add(`${at + 1}:${pinned || pinsName(part) ? "p" : ""}`);
      }
      states = next;
    }
    return states.has(`${slots.length}:p`);
  };
  for (const candidate of new Set([pattern, realOrNearest(pattern)])) {
    const parts = candidate.split("/").filter(Boolean);
    for (const [kind, slots] of shapes) if (matches(parts, slots)) return kind;
  }
  return null;
}

/**
 * True when the line may change the shell's directory, and with it PWD: a
 * directory command, eval or source, or a command named by an expansion.
 */
function lineMayMove(syntax: ShellSyntax[]): boolean {
  return lineMove(syntax) !== null;
}

/**
 * What may change the shell's directory on the line (lineMayMove): true for
 * a directory command, eval or source; else the first command name word that
 * expands, as written; null when nothing can.
 */
function lineMove(syntax: ShellSyntax[]): true | string | null {
  const moves = [...DIRECTORY_COMMANDS, ...ANY_NAME_SETTERS];
  let named: string | null = null;
  const visit = (nodes: ShellSyntax[]): boolean =>
    nodes.some((node) => {
      if (!("words" in node)) return false;
      if (node.substitutions.some(visit)) return true;
      const words = node.words.filter((word) => !word.redirect);
      if (words.some((word) => moves.includes(word.text) && word.text !== "."))
        return true;
      for (const candidate of commandCandidates(words)) {
        if (candidate.name === ".") return true;
        const nameWord = words[words.length - candidate.args.length - 1];
        if (nameWord?.dynamic) named ??= nameWord.raw ?? nameWord.text;
      }
      return false;
    });
  return visit(syntax) ? true : named;
}

/** The reference bash expands at ref.at in text, cut at the end of its
 *  name (ref.end). null: a $ bash keeps as text. */
function referenceAtRef(
  text: string,
  ref: { at: number; end?: number },
): RegExpExecArray | null {
  const pattern = new RegExp(VARIABLE_REFERENCE.source, "y");
  pattern.lastIndex = ref.at;
  const match = pattern.exec(text);
  if (!match?.[3] || ref.end === undefined) return match;
  if (ref.at + match[0].length <= ref.end) return match;
  pattern.lastIndex = ref.at;
  return pattern.exec(text.slice(0, ref.end));
}

/**
 * The references bash expands in a word: one at each offset in refs, except
 * one nested in the word of an earlier one. A $ from '...', $'...' or \$ is
 * text, so a reference it opens (\${a:-$d}) is no match, and the one nested
 * in it ($d) is. Without refs, every match in the text.
 */
function wordReferences(word: {
  text: string;
  refs?: { at: number; end?: number }[];
}): RegExpExecArray[] {
  if (!word.refs) return [...word.text.matchAll(VARIABLE_REFERENCE)];
  const matches: RegExpExecArray[] = [];
  let end = 0;
  for (const ref of [...word.refs].sort((a, b) => a.at - b.at)) {
    if (ref.at < end) continue;
    const match = referenceAtRef(word.text, ref);
    if (!match) continue;
    matches.push(match);
    end = ref.at + match[0].length;
  }
  return matches;
}

/**
 * The texts a word may expand to with the names tracked so far. A reference
 * to an untracked name stays as written. The word of a default or
 * alternative operator (${N:-w}, ${N:+w}) is one more value. unknown: a
 * reference or an operator word the hook does not know the value of
 * (unknownReference, unknownOperand).
 */
function expandVariables(
  word: { text: string; raw?: string; refs?: { at: number; end?: number }[] },
  variables: Variables,
): {
  state: boolean;
  unresolvable: boolean;
  unknown: boolean;
  expanded: boolean;
  results: VariableValue[];
} {
  let state = false;
  let unresolvable = false;
  let unknown = false;
  let expanded = false;
  let results: VariableValue[] = [{ text: "", raws: [word.raw ?? word.text] }];
  let last = 0;
  const append = (text: string) => {
    for (const result of results) result.text += text;
  };
  for (const match of wordReferences(word)) {
    append(word.text.slice(last, match.index));
    last = match.index + match[0].length;
    const name = match[2] ?? match[3];
    if (match[1] === "!") {
      unresolvable = true;
      append(match[0]);
      continue;
    }
    if (unknownReference(match, variables)) {
      unknown = true;
      append(match[0]);
      continue;
    }
    const variable = name ? variables.get(name) : undefined;
    const rest = match[3] ? "" : (BRACED_REFERENCE.exec(match[0])?.[1] ?? "");
    const operator = DEFAULT_OPERATOR.exec(rest);
    // The word of ${N?w} is only an error message.
    const operand = operator?.[1] === "?" ? undefined : operator?.[2];
    if (operand !== undefined && unknownOperand(operand, match.index === 0)) {
      unknown = true;
      append(match[0]);
      continue;
    }
    if (!variable && operand === undefined) {
      append(match[0]);
      continue;
    }
    expanded = true;
    if (variable?.state) state = true;
    if (variable?.unresolvable) unresolvable = true;
    if (!variable?.values.length && operand === undefined) {
      append(match[0]);
      continue;
    }
    // The name stays as written when the hook has no value for it.
    const values: VariableValue[] = variable?.values.length
      ? variable.values
      : [{ text: `\${${name}}`, raws: [] }];
    // ${N-w} and ${N=w} give N or w, ${N+w} gives w or nothing. w comes
    // first: a write check stops at the first denial, and w is a known path.
    const alternatives: VariableValue[] =
      operand === undefined
        ? values
        : [
            { text: operand, raws: [] },
            ...(operator![1] === "+" ? [{ text: "", raws: [] }] : values),
          ];
    if (results.length * alternatives.length > VARIABLE_VALUE_CAP) {
      unresolvable = true;
      append(match[0]);
      continue;
    }
    // A value with a tilde prefix after other text: tildeInWord.
    results = results.flatMap((result) =>
      alternatives.flatMap((value) => {
        const inWord = result.text ? tildeInWord(value, variables) : null;
        if (inWord?.state) state = true;
        if (inWord?.unresolvable) unresolvable = true;
        return (inWord?.values ?? [value]).map((one) => ({
          text: result.text + one.text,
          raws: [...result.raws, ...one.raws],
        }));
      }),
    );
    if (results.length > VARIABLE_VALUE_CAP) unresolvable = true;
  }
  append(word.text.slice(last));
  return { state, unresolvable, unknown, expanded, results };
}

/** The hook's own OS user and its passwd home, read once. null where the
 *  uid has no passwd entry: then no ~name is known. */
let ownOsUser: { name: string; home: string } | null | undefined;
function hookOsUser(): { name: string; home: string } | null {
  if (ownOsUser === undefined) {
    try {
      const info = userInfo();
      ownOsUser =
        info.username && isAbsolute(info.homedir)
          ? { name: info.username, home: resolve(info.homedir) }
          : null;
    } catch {
      ownOsUser = null;
    }
  }
  return ownOsUser;
}

/**
 * A leading ~ expands as bash expands its tilde prefix, the text up to the
 * first /. ~ expands from HOME: the shell's home (the seeded "~", which
 * resolvePath resolves) and every value HOME gets on the line. ~+ expands
 * from PWD, and ~name, for the hook's own OS user, to that user's passwd
 * home. Any other prefix (~-, ~N, ~+N, another user) is a value the hook
 * does not know, as is a HOME or PWD it does not know: unresolvable. A shell
 * that runs as a member's OS user gets its own ~name refused, which fails
 * closed.
 */
function expandTilde(
  results: VariableValue[],
  variables: Variables,
): {
  state: boolean;
  unresolvable: boolean;
  expanded: boolean;
  results: VariableValue[];
} {
  const prefixOf = (text: string) => /^~([^/]*)/.exec(text)?.[1];
  let state = false;
  let unresolvable = false;
  let expanded = false;
  const valuesOf = (prefix: string): VariableValue[] | null => {
    if (prefix === "" || prefix === "+") {
      const variable = variables.get(prefix ? "PWD" : "HOME");
      if (!variable) return prefix ? null : [{ text: "~", raws: [] }];
      if (variable.state) state = true;
      if (variable.unresolvable) unresolvable = true;
      if (variable.unknown || variable.values.length === 0) return null;
      return variable.values;
    }
    const user = hookOsUser();
    return user && prefix === user.name
      ? [{ text: user.home, raws: [] }]
      : null;
  };
  const expansions = results.flatMap((result) => {
    const prefix = prefixOf(result.text);
    if (prefix === undefined) return [result];
    const values = valuesOf(prefix);
    if (!values) {
      unresolvable = true;
      return [];
    }
    return values.map((value) => {
      if (value.text !== "~") expanded = true;
      return {
        text: value.text + result.text.slice(prefix.length + 1),
        raws: [...result.raws, ...value.raws],
      };
    });
  });
  return {
    state,
    unresolvable: unresolvable || expansions.length > VARIABLE_VALUE_CAP,
    expanded,
    results: expansions,
  };
}

/**
 * A value bash got with its tilde prefix expanded (HOME, x=~/a, x=~+/a),
 * landing after other text in a word: there it is that folder too, so
 * /tmp/..$HOME is the home folder. The prefix reads as expandTilde reads
 * it; one it cannot read (~-, ~N, another user, an unknown HOME or PWD) is
 * unresolvable, and the value stays as written.
 */
function tildeInWord(
  value: VariableValue,
  variables: Variables,
): { values: VariableValue[]; state: boolean; unresolvable: boolean } {
  if (!value.text.startsWith("~"))
    return { values: [value], state: false, unresolvable: false };
  const tilde = expandTilde([value], variables);
  if (tilde.unresolvable)
    return { values: [value], state: tilde.state, unresolvable: true };
  // The seeded HOME is "~": the shell's home.
  const home = variables.home ?? homedir();
  return {
    values: tilde.results.map((one) =>
      /^~(?:\/|$)/.test(one.text)
        ? { text: home + one.text.slice(1), raws: one.raws }
        : one,
    ),
    state: tilde.state,
    unresolvable: false,
  };
}

// The parts of a braced reference: ${!NAME[i]<rest>}.
const BRACED_REFERENCE =
  /^\$\{!?[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?([^]*)\}$/;
// ${N-w} ${N:-w} ${N=w} ${N:=w} ${N?w} ${N:?w} ${N+w} ${N:+w}.
const DEFAULT_OPERATOR = /^:?([-=?+])([^]*)$/;

/**
 * True when bash may give the word of ${N<op>w} a value the hook does not
 * follow: an expansion, a quote or an escape, a process substitution, or a ~
 * that expandTilde does not read (~user, ~+, one mid-word or after a colon).
 * atStart: the reference opens the word, so a leading ~ or ~/ is followed.
 */
function unknownOperand(operand: string, atStart: boolean): boolean {
  if (/[$`"'\\]|[<>]\(/.test(operand)) return true;
  return operand.includes("~") && !(atStart && /^~(?:\/[^~]*)?$/.test(operand));
}
const DEFAULT_IFS = " \t\n";

/**
 * Text bash expanded from a word. A piece with split set came from an
 * unquoted expansion, so bash splits it on IFS; a quote piece marks where a
 * quoted part starts, which starts a field even when it is empty.
 */
type ExpansionPiece = {
  text: string;
  split: boolean;
  quote?: true;
  /** A value the hook does not know, as written: a reference or `$()`. */
  hole?: { quoted: boolean };
};

/**
 * The texts bash may make of a word before it splits them, with the names
 * tracked so far. Unlike expandVariables, it expands only the references bash
 * expands and reads the operators that give a default or an alternative.
 * changed is false when every result is the word as written. unresolvable
 * means a value the hook cannot follow: its words are unknown. Each unknown
 * reference and command output stays as written, in a piece of its own
 * marked a hole.
 */
function expandWord(
  word: ShellWord,
  variables: Variables,
): {
  unresolvable: boolean;
  unknownValue: boolean;
  changed: boolean;
  results: ExpansionPiece[][];
} {
  const refs = new Map((word.refs ?? []).map((ref) => [ref.at, ref.quoted]));
  const outputs = new Map(
    (word.outputAt ?? []).map((output) => [output.at, output.quoted]),
  );
  const quotes = new Set(word.quotedAt ?? []);
  const text = word.text;
  // A word with no refs has no reference bash expands.
  const matches = new Map(
    wordReferences({ text, refs: word.refs ?? [] }).map((match) => [
      match.index,
      match,
    ]),
  );
  let unresolvable = false;
  // A value the hook does not know (unknownReference).
  let unknownValue = false;
  let changed = false;
  let results: ExpansionPiece[][] = [[]];
  const push = (pieces: ExpansionPiece[], piece: ExpansionPiece) => {
    const last = pieces.at(-1);
    if (
      last &&
      !last.quote &&
      !piece.quote &&
      !last.hole &&
      !piece.hole &&
      last.split === piece.split
    )
      last.text += piece.text;
    else pieces.push({ ...piece });
  };
  const literal = (value: string, hole?: { quoted: boolean }) => {
    for (const pieces of results)
      push(pieces, { text: value, split: false, ...(hole ? { hole } : {}) });
  };
  for (let k = 0; k <= text.length;) {
    if (quotes.has(k))
      for (const pieces of results)
        push(pieces, { text: "", split: false, quote: true });
    if (k === text.length) break;
    const match = matches.get(k);
    if (!match) {
      // A command output stands as $() or `` in the text.
      const output = outputs.get(k);
      if (output !== undefined) {
        const length = text[k] === "$" ? 3 : 2;
        literal(text.slice(k, k + length), { quoted: output });
        k += length;
        continue;
      }
      literal(text[k]);
      k++;
      continue;
    }
    k += match[0].length;
    const split = !refs.get(match.index);
    const name = match[2] ?? match[3];
    if (match[1] === "!") {
      unresolvable = true;
      literal(match[0]);
      continue;
    }
    if (unknownReference(match, variables)) {
      // Quoted or not, the text can be a flag, an operand or a script.
      if (name && variables.get(name)?.unresolvable) unresolvable = true;
      else unknownValue = true;
      // "$@" and "${A[@]}" make a word per value, even quoted.
      literal(match[0], { quoted: !split && !match[0].includes("@") });
      continue;
    }
    const variable = name ? variables.get(name) : undefined;
    if (!name || variable?.unresolvable) {
      if (variable?.unresolvable) unresolvable = true;
      literal(match[0]);
      continue;
    }
    const rest = match[3] ? "" : (BRACED_REFERENCE.exec(match[0])?.[1] ?? "");
    const operator = DEFAULT_OPERATOR.exec(rest);
    const hasValues = Boolean(variable?.values.length);
    if (!operator && !hasValues) {
      literal(match[0]);
      continue;
    }
    // The name as written stands for a value the hook does not know: an
    // untracked name, or one Isomux sets to a state path.
    const asWritten: ExpansionPiece = { text: `\${${name}}`, split: false };
    const values: ExpansionPiece[] = hasValues
      ? [
          ...variable!.values.map((value) => ({ text: value.text, split })),
          ...(variable!.state ? [asWritten] : []),
        ]
      : [asWritten];
    let alternatives = values;
    if (operator) {
      const operand = operator[2];
      if (unknownOperand(operand, match.index === 0)) {
        unresolvable = true;
        literal(match[0]);
        continue;
      }
      alternatives =
        operator[1] === "+"
          ? [
              { text: operand, split },
              { text: "", split },
            ]
          : operator[1] === "?"
            ? values
            : [...values, { text: operand, split }];
    }
    if (results.length * alternatives.length > VARIABLE_VALUE_CAP) {
      unresolvable = true;
      literal(match[0]);
      continue;
    }
    changed = true;
    results = results.flatMap((pieces) =>
      alternatives.map((alternative) => {
        const next = pieces.map((piece) => ({ ...piece }));
        push(next, alternative);
        return next;
      }),
    );
  }
  return { unresolvable, unknownValue, changed, results };
}

/**
 * The words bash makes of an expanded word with this IFS. IFS characters
 * count only inside split pieces. IFS blanks collapse and are ignored at both
 * ends; each other IFS character ends a field, also an empty one, except at
 * the very end. An unquoted word that expands to nothing is removed.
 */
function splitFields(pieces: ExpansionPiece[], ifs: string): string[] {
  const blank = (c: string) => ifs.includes(c) && DEFAULT_IFS.includes(c);
  const hard = (c: string) => ifs.includes(c) && !DEFAULT_IFS.includes(c);
  type Unit = { c: string; split: boolean } | null; // null: a quote start
  const units: Unit[] = pieces.flatMap((piece): Unit[] =>
    piece.quote
      ? [null]
      : [...piece.text].map((c) => ({ c, split: piece.split })),
  );
  const isBlank = (unit: Unit) => unit !== null && unit.split && blank(unit.c);
  const isHard = (unit: Unit) => unit !== null && unit.split && hard(unit.c);
  const fields: string[] = [];
  let field = "";
  let started = false;
  for (let i = 0; i < units.length;) {
    const unit = units[i];
    if (unit === null) {
      started = true;
      i++;
      continue;
    }
    if (!isBlank(unit) && !isHard(unit)) {
      field += unit.c;
      started = true;
      i++;
      continue;
    }
    while (i < units.length && isBlank(units[i])) i++;
    let delimited = false;
    if (i < units.length && isHard(units[i])) {
      delimited = true;
      i++;
      while (i < units.length && isBlank(units[i])) i++;
    }
    if (delimited || started) fields.push(field);
    field = "";
    started = false;
  }
  if (started) fields.push(field);
  return fields;
}

/**
 * The IFS values the line may split with: the default and, for each value the
 * line gives IFS, that value alone and with the default added (IFS+=). null
 * when the hook cannot read one.
 */
function ifsCandidates(variables: Variables): string[] | null {
  const ifs = variables.get("IFS");
  if (!ifs) return [DEFAULT_IFS];
  if (ifs.unresolvable || ifs.state) return null;
  if (ifs.values.some((value) => /[$`]/.test(value.text))) return null;
  return [
    ...new Set([
      DEFAULT_IFS,
      ...ifs.values.flatMap((value) => [value.text, value.text + DEFAULT_IFS]),
    ]),
  ];
}

/** How bash reads a word as a variable name: all of it, or the name part
 *  of an assignment. */
type NameUse = "name" | "assignment" | undefined;

// Builtins that read every operand as a variable name (an assignment for a
// declaration builtin).
const NAME_OPERAND_BUILTINS = [
  "unset",
  "read",
  "wait",
  ...DECLARATION_BUILTINS,
];

/**
 * True when the hook cannot read the command name: a word up to it, as
 * written, holds a $ or a backtick. The name is cut at its last /, and
 * ${c%/} gives `}`, which is skipped as a keyword (commandCandidates).
 */
function dynamicCommandName(
  words: ShellWord[],
  candidate: EffectiveCommand,
): boolean {
  return words
    .slice(0, words.length - candidate.args.length)
    .some((word) => !ASSIGNMENT.test(word.text) && /[$`]/.test(word.text));
}

/**
 * The words of a command that bash reads as a variable name, where an
 * element's subscript is arithmetic (task 00553c4f): assignments, the
 * operands of unset, read, wait and the declaration builtins, the value of
 * printf -v, the operand of a test -v or -R, and the stdin text read,
 * mapfile and readarray store (an integer name evaluates it). A command name
 * the hook cannot read may be any of them. `integer`: a declaration gives a
 * name the integer attribute.
 */
function nameOperands(nodeWords: ShellWord[]): {
  words: Map<ShellWord, NameUse>;
  values: string[];
} {
  const words = nodeWords.filter((word) => !word.redirect);
  const found = new Map<ShellWord, NameUse>();
  // The text bash may assign to a name: assignment values, the stdin of
  // read, mapfile and readarray, and the words of printf -v.
  const values: string[] = [];
  const candidates = commandCandidates(words);
  const commandStart = candidates.length
    ? words.length - candidates.at(-1)!.args.length - 1
    : words.length;
  for (const word of words.slice(0, commandStart))
    found.set(word, "assignment");
  for (const candidate of candidates) {
    const args = candidate.args.filter((word) => !word.redirect);
    const name = candidate.name;
    const options = DECLARATION_BUILTINS.includes(name)
      ? declarationOptions(args)
      : [];
    // A nameref's value is a name too.
    const use: NameUse = options.some((option) => /^-\w*n/.test(option))
      ? "name"
      : "assignment";
    const dynamicName = dynamicCommandName(words, candidate);
    // A name the hook cannot read can make any later word an operand,
    // also one commandCandidates took as the name.
    if (dynamicName)
      for (const word of words) if (!found.has(word)) found.set(word, "name");
    if (NAME_OPERAND_BUILTINS.includes(name))
      for (const word of args)
        found.set(word, DECLARATION_BUILTINS.includes(name) ? use : "name");
    if (["read", "mapfile", "readarray"].includes(name) || dynamicName)
      for (const word of nodeWords)
        if (word.redirect === "string") values.push(word.text);
    if (name === "printf" && args.some((word) => /^-v/.test(word.text)))
      values.push(...args.map((word) => word.text));
    args.forEach((word, i) => {
      const previous = args[i - 1]?.text;
      if (name === "printf" && (previous === "-v" || /^-v./.test(word.text)))
        found.set(word, "name");
      if (
        ["test", "[", "[["].includes(name) &&
        (previous === "-v" || previous === "-R")
      )
        found.set(word, "name");
    });
  }
  for (const [word, use] of found)
    if (use === "assignment") {
      const match = ASSIGNMENT.exec(word.text);
      if (match) values.push(word.text.slice(match[0].length));
    }
  return { words: found, values };
}

/**
 * True when the syntax may give a name the integer attribute anywhere
 * (task 00553c4f): a declaration option with i or one the hook cannot
 * read, also in an eval payload. Bash then evaluates each value the name
 * gets as arithmetic, wherever the assignment is on the line (a function
 * body, a loop). A command name the hook cannot read ($c, ${c:-x}) may
 * be a declaration, as may an alias the line defines.
 */
function mayDeclareInteger(syntax: ShellSyntax[], depth = 0): boolean {
  for (const node of syntax) {
    if (!("words" in node)) continue;
    if (node.substitutions.some((nested) => mayDeclareInteger(nested, depth)))
      return true;
    const words = node.words.filter((word) => !word.redirect);
    for (const candidate of commandCandidates(words)) {
      if (dynamicCommandName(words, candidate)) return true;
      const args = candidate.args.filter((word) => !word.redirect);
      // An alias whose value holds a declaration, or a value the hook
      // cannot read.
      if (
        candidate.name === "alias" &&
        args.some(
          (word) =>
            word.text.includes("=") &&
            (word.dynamic ||
              /[$`]/.test(word.text) ||
              word.text
                .slice(word.text.indexOf("=") + 1)
                .split(/[\s;&|()]+/)
                .some((part) => DECLARATION_BUILTINS.includes(part))),
        )
      )
        return true;
      if (candidate.name === "eval") {
        if (args.some((word) => word.dynamic)) return true;
        if (depth >= 4) continue;
        const payload: ShellSyntax[] = [];
        parseCommands(
          stripHeredocBodies(args.map((word) => word.text).join(" ")),
          false,
          true,
          payload,
        );
        if (mayDeclareInteger(payload, depth + 1)) return true;
      }
      if (!DECLARATION_BUILTINS.includes(candidate.name)) continue;
      // A word the hook cannot read, but an assignment, may be -i.
      if (
        args.some((word) => word.dynamic && !word.text.includes("=")) ||
        declarationOptions(args).some((option) => /^-\w*i/.test(option))
      )
        return true;
    }
  }
  return false;
}

/** Every value given to a variable on the line. `outer`: the line an eval
 *  payload runs in, whose names its arithmetic reads.
 *  The line is read in source order. A name the line sets also holds its
 *  value from before the line, the empty value, unless its first mention is
 *  an assignment that always runs (alwaysSetFirst). A line with a loop or a
 *  function is read again until no name gains a value or a flag: a body can
 *  run after a later command of the line. The whole line is read again, not
 *  only the bodies, so a name derived from itself (d=$d/x) on such a line
 *  grows to VARIABLE_VALUE_CAP and is unresolvable. */
function collectVariables(
  syntax: ShellSyntax[],
  inherited: Variables,
  depth = 0,
  outer?: Variables,
  outerInteger = false,
): Variables {
  const variables: Variables = new Map();
  let anyName = false;
  let unreadNames = false;
  // A name arithmetic assigns may hold a number, which stands as the $()
  // that x=$(( )) gives. When arithmetic may assign any name, every name the
  // line sets may, here and in the end pass (a loop runs it again).
  let numberAny = false;
  const reset = (empty: string[]) => {
    variables.clear();
    for (const [name, variable] of inherited)
      variables.set(name, { ...variable, values: [...variable.values] });
    for (const name of empty)
      variables.set(name, {
        values: [{ text: "", raws: [] }],
        state: false,
        unresolvable: false,
      });
    variables.untrackedUnknown = inherited.untrackedUnknown;
    variables.home = inherited.home;
    anyName = false;
    unreadNames = false;
    numberAny = false;
  };
  reset([]);
  const entry = (name: string): Variable => {
    let variable = variables.get(name);
    if (!variable) {
      variable = { values: [], state: false, unresolvable: false };
      variables.set(name, variable);
    }
    return variable;
  };
  const push = (variable: Variable, value: VariableValue) => {
    if (variable.values.some((known) => known.text === value.text)) return;
    if (variable.values.length >= VARIABLE_VALUE_CAP) {
      variable.unresolvable = true;
      return;
    }
    variable.values.push(value);
  };
  // The values a word gives, with the flags of the names it reads.
  // In a payload (eval, trap, a callback) the names of the line it runs in
  // are visible too.
  const valuesOf = (name: string, word: ValueWord): VariableValue[] => {
    const names = lookup();
    const { state, unresolvable, unknown, results } = expandVariables(
      word,
      names,
    );
    const variable = entry(name);
    if (state) variable.state = true;
    if (unresolvable) variable.unresolvable = true;
    if (unknown || word.outputAt?.length)
      markUnknown(
        variable,
        Boolean(word.outputAt?.length) ||
          (word.refs ? expandsUnknown(word.text, word.refs, names) : unknown),
      );
    return results;
  };
  const assign = (name: string, word: ValueWord) => {
    const results = valuesOf(name, word);
    const variable = entry(name);
    for (const result of results) push(variable, result);
  };
  // NAME+=w joins w to each value NAME had; w alone covers an empty NAME.
  const append = (name: string, word: ValueWord) => {
    const old = [...entry(name).values];
    const results = valuesOf(name, word);
    const variable = entry(name);
    for (const result of results) push(variable, result);
    if (old.length * results.length > VARIABLE_VALUE_CAP) {
      variable.unresolvable = true;
      return;
    }
    // bash expands a tilde prefix after += too.
    for (const value of old)
      for (const result of results) {
        const inWord = value.text ? tildeInWord(result, variables) : null;
        if (inWord?.state) variable.state = true;
        if (inWord?.unresolvable) variable.unresolvable = true;
        for (const one of inWord?.values ?? [result])
          push(variable, {
            text: value.text + one.text,
            raws: [...value.raws, ...one.raws],
          });
      }
  };
  const assignWord = (word: ShellWord) => {
    const match = ASSIGNMENT.exec(word.text);
    if (!match) return false;
    const raw = word.raw ?? word.text;
    const offset = match[0].length;
    const value = {
      text: word.text.slice(offset),
      raw: raw.slice(raw.indexOf("=") + 1),
      outputAt: word.outputAt,
      refs: (word.refs ?? [])
        .filter((ref) => ref.at >= offset)
        .map((ref) => ({
          at: ref.at - offset,
          ...(ref.end === undefined ? {} : { end: ref.end - offset }),
        })),
    };
    if (match[0].endsWith("+=")) append(match[1], value);
    else assign(match[1], value);
    return true;
  };
  // A for list word or an array element: bash splits an unquoted expansion
  // on IFS, and each field is a value.
  const assignFields = (name: string, word: ShellWord) => {
    if (!word.refs?.some((ref) => !ref.quoted)) {
      assign(name, word);
      return;
    }
    const ifs = ifsCandidates(variables);
    const expansion = expandVariables(word, variables);
    const fields = expandWord(word, variables);
    if (
      !ifs ||
      expansion.unknown ||
      expansion.unresolvable ||
      fields.unresolvable ||
      fields.unknownValue ||
      word.outputAt?.length ||
      fields.results.some((pieces) => pieces.some((piece) => piece.hole))
    ) {
      if (!ifs) entry(name).unresolvable = true;
      assign(name, word);
      return;
    }
    const variable = entry(name);
    if (expansion.state) variable.state = true;
    const raws = [...new Set(expansion.results.flatMap((r) => r.raws))];
    for (const pieces of fields.results)
      for (const one of ifs)
        for (const field of splitFields(pieces, one))
          push(variable, { text: field, raws });
  };
  // ${N:=w} and ${N=w} give N the value w for the rest of the line;
  // ${!N:=w} gives it to the name N holds. Only the references bash
  // expands count, also those nested in an operator word: one in '...' or
  // a quoted heredoc is data.
  const assignDefaults = (references: string[]) => {
    for (const reference of references) {
      const match = /^\$\{(!?)([A-Za-z_][A-Za-z0-9_]*)/.exec(reference);
      if (!match || !assignsDefault(reference)) continue;
      const value = DEFAULT_OPERATOR.exec(
        BRACED_REFERENCE.exec(reference)![1],
      )![2];
      if (match[1] === "!") anyName = unreadNames = true;
      else if (/\$\(|`/.test(value)) markUnknown(entry(match[2]));
      else assign(match[2], { text: value });
    }
  };
  // The references bash expands in a word, with those nested in them.
  const wordReferences = (word: ShellWord) => {
    const found = new Set<number>();
    for (const ref of word.refs ?? []) {
      const reference = referenceAt(word.text, ref.at);
      if (!reference) continue;
      const end = ref.at + reference.length;
      for (
        let i = ref.at;
        i !== -1 && i < end;
        i = word.text.indexOf("${", i + 1)
      )
        found.add(i);
    }
    return [...found].flatMap((at) => referenceAt(word.text, at) ?? []);
  };
  const numberEverything = () => {
    numberAny = true;
    for (const name of [...variables.keys()]) assign(name, { text: "$()" });
  };
  const lookup = () => (outer ? withOuter(variables, outer) : variables);
  // Bash expands a subscript in arithmetic text also when the text was
  // quoted (unset 'a[${N:=w}]'), and in each value arithmetic reads.
  // The command lines arithmetic may run (arithmeticTargets), and whether
  // the line may give a name the integer attribute anywhere, which makes
  // each value a name gets arithmetic (mayDeclareInteger).
  const arithmeticPayloads = new Set<string>();
  const integerDeclared = outerInteger || mayDeclareInteger(syntax);
  const assignArithmetic = (text: string, output: boolean, payloads = true) => {
    const targets = arithmeticTargets(text, output, lookup());
    for (const evaluated of [text, ...targets.texts])
      assignDefaults(nestedReferences(evaluated));
    for (const name of targets.names) assign(name, { text: "$()" });
    if (payloads)
      for (const payload of targets.payloads) arithmeticPayloads.add(payload);
    if (targets.any) numberEverything();
  };
  // The arithmetic in a word: its subscripts and substring offsets and
  // lengths, also the subscripts in the values it expands to. Bash reads a
  // word as a name in many places (test -v, unset, read, ${!y}), so a word
  // whose value the hook does not know (command output, an unknown name,
  // ${!y}) may name an element that assigns any name. That cost is taken:
  // then every name the line tracks may hold a number.
  // `name`: how bash reads the word as a name (nameOperands); only then do
  // the command lines in its own subscripts count. Those in the references
  // bash expands in it always do.
  const assignWordArithmetic = (word: ShellWord, name: NameUse) => {
    if (word.outputAt?.length) numberEverything();
    // The text bash reads as a name (an integer name's value: visit).
    const named =
      name === "assignment"
        ? word.text.slice(0, ASSIGNMENT.exec(word.text)?.[0].length ?? 0)
        : name
          ? word.text
          : "";
    const live = new Set(subscripts(named));
    for (const part of substringParts(word.text))
      assignArithmetic(part, false, false);
    for (const part of subscripts(word.text))
      assignArithmetic(part, false, live.has(part));
    if (!word.refs?.length) return;
    for (const { at } of word.refs) {
      const reference = referenceAt(word.text, at);
      if (!reference) continue;
      for (const part of substringParts(reference))
        assignArithmetic(part, false);
      for (const part of subscripts(reference.slice(2)))
        assignArithmetic(part, false);
      // ${!NAME} reads the value of NAME as a name, subscript included.
      for (const [, indirect] of reference.matchAll(INDIRECT_REFERENCE))
        for (const value of lookup().get(indirect)?.values ?? [])
          for (const part of subscripts(value.text))
            assignArithmetic(part, false);
    }
    const names = lookup();
    const expansion = expandVariables(word, names);
    if (
      expansion.unresolvable ||
      (expansion.unknown && unknownMayNameElement(word.text, names))
    )
      numberEverything();
    // The subscripts of the values the hook knows still count: they may
    // hold a ${N:=w}.
    for (const result of expansion.results)
      for (const part of subscripts(result.text))
        assignArithmetic(part, false, Boolean(name));
  };
  // A line bash runs later in this shell (an eval payload, a trap, a mapfile
  // callback): the names it sets may hold anything, and its setters count.
  // A word that expands may run any text, so any name may be set. Its text
  // as written and each value the hook knows of a name it references are
  // still read as lines, for the ${N:=w} in them: a value left unknown
  // (cmd='${N:=w}', read as a reference) still gives the text bash runs.
  const readLine = (
    word: ShellWord | undefined,
    text?: string,
    expanding = word && expands(word),
  ) => {
    if (!word) return;
    if (depth >= 4) {
      anyName = true;
      return;
    }
    const written = text ?? word.text;
    const lines = [written];
    if (expanding) {
      anyName = true;
      const names = lookup();
      for (const match of written.matchAll(VARIABLE_REFERENCE))
        for (const value of names.get(match[2] ?? match[3] ?? "")?.values ?? [])
          if (!lines.includes(value.text)) lines.push(value.text);
    }
    for (const line of lines) readPayload(line);
  };
  const readPayload = (line: string) => {
    spendPayload(line);
    const payload: ShellSyntax[] = [];
    parseCommands(stripHeredocBodies(line), false, true, payload);
    const inner = collectVariables(
      payload,
      new Map(),
      depth + 1,
      outer ? withOuter(variables, outer) : variables,
      integerDeclared,
    );
    // The payload runs in this shell: the values it gives stay possible.
    for (const [name, set] of inner) {
      const variable = entry(name);
      evalMaySet(variable);
      if (set.opaque) markUnknown(variable);
      if (set.state) variable.state = true;
      if (set.unresolvable) variable.unresolvable = true;
      for (const value of set.values) push(variable, value);
    }
    if (inner.numberAny) numberEverything();
    for (const payload of inner.arithmeticPayloads ?? [])
      arithmeticPayloads.add(payload);
    if (inner.untrackedUnknown) variables.untrackedUnknown = true;
    if (inner.anyName) anyName = true;
    if (inner.unreadNames) unreadNames = true;
  };
  // NAME=( ... ) arrives as `NAME=`, then a ( operator, then the elements.
  const visit = (nodes: ShellSyntax[]) => {
    for (let n = 0; n < nodes.length; n++) {
      const node = nodes[n];
      if (!("words" in node)) continue;
      for (const substitution of node.substitutions) visit(substitution);
      const uses = nameOperands(node.words);
      // A value an integer name gets is arithmetic as a whole: the command
      // lines in its subscripts run. The names it may assign are covered:
      // a literal -i already lets every name hold a number (below).
      if (integerDeclared)
        for (const value of uses.values)
          for (const payload of arithmeticTargets(value, false, lookup(), false)
            .payloads)
            arithmeticPayloads.add(payload);
      for (const word of node.words) {
        assignDefaults(wordReferences(word));
        assignWordArithmetic(word, uses.words.get(word));
        // {NAME}> and the like give NAME a file descriptor number.
        const fd = /^\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(word.text);
        if (fd && !word.quoted && !word.redirect)
          assign(fd[1], { text: "$()" });
      }
      for (const body of node.arithmetic ?? []) {
        assignArithmetic(body, body.includes("$()"));
      }
      const words = node.words.filter((word) => !word.redirect);
      // [[ ]] evaluates both operands of an integer operator as arithmetic.
      // The parser splits [[ at && || ( and a keyword may come first, so
      // the operator is read in every command: `[ 1 -eq x ]` reads a little
      // too much, which fails closed.
      words.forEach((word, index) => {
        if (word.quoted || !TEST_INTEGER_OPERATORS.includes(word.text)) return;
        for (const operand of [words[index - 1], words[index + 1]])
          if (operand)
            assignArithmetic(operand.text, Boolean(operand.outputAt?.length));
      });
      const lastWord = words.at(-1);
      const next = nodes[n + 1];
      const opensArray =
        lastWord &&
        !lastWord.quoted &&
        next &&
        "operator" in next &&
        next.operator === "(" &&
        ASSIGNMENT.exec(lastWord.text)?.[0].length === lastWord.text.length;
      const candidates = commandCandidates(words);
      // Assignments before the command, also those a wrapper passes on
      // (`env D=x sh -c ...`, `sudo D=x ...`).
      const commandStart = candidates.length
        ? words.length - candidates.at(-1)!.args.length - 1
        : words.length;
      for (const word of words.slice(0, commandStart)) assignWord(word);
      for (const candidate of candidates) {
        // A command named by an expansion may be declare, read or eval.
        const nameWord = words[words.length - candidate.args.length - 1];
        if (
          nameWord &&
          expands(nameWord) &&
          commandMaySetNames(nameWord, variables)
        )
          anyName = true;
        const setter = setterOperands(candidate);
        // A name operand the hook cannot read may be any name; an element
        // (a[i]) sets its array.
        for (const word of setter.names) {
          const element = ELEMENT_NAME.exec(word.text);
          if (expands(word) || !element) anyName = true;
          else markUnknown(entry(element[1]));
        }
        for (const callback of setter.callbacks) readLine(callback);
        if (DECLARATION_BUILTINS.includes(candidate.name)) {
          const options = candidate.args.filter((word) =>
            /^[-+]/.test(word.text),
          );
          if (options.some(expands)) anyName = true;
          // An integer attribute (-i) makes each later assignment to the
          // name arithmetic, also one read or printf -v makes.
          if (options.some((word) => /^-[A-Za-z]*i/.test(word.text)))
            numberEverything();
          // A nameref (-n) reads and writes another name. export -n only
          // un-exports.
          const nameref =
            candidate.name !== "export" &&
            options.some((word) => /^[-+][A-Za-z]*n/.test(word.text));
          if (nameref) anyName = true;
          // A case attribute (-l, -u, -c) changes each later value.
          const folds = options.some((word) =>
            /^[-+][A-Za-z]*[luc]/.test(word.text),
          );
          // declare, typeset and local with no value make an empty name
          // (a function's own); not -f, -F or -p, which name functions or
          // print.
          const empties =
            ["declare", "typeset", "local"].includes(candidate.name) &&
            !options.some((word) => /^[-+][A-Za-z]*[fFp]/.test(word.text));
          for (const word of candidate.args) {
            if (/^[-+]/.test(word.text)) continue;
            const operand = DECLARATION_OPERAND.exec(word.text);
            if (!operand) {
              anyName = true;
              continue;
            }
            if (nameref) entry(operand[1]).unresolvable = true;
            else if (!assignWord(word) && empties)
              assign(operand[1], { text: "" });
            if (folds) markUnknown(entry(operand[1]));
          }
        } else if (
          (candidate.name === "for" || candidate.name === "select") &&
          LITERAL_NAME.test(candidate.args[0]?.text ?? "")
        ) {
          // With no `in` list, the loop walks "$@".
          if (candidate.args[1]?.text !== "in")
            markUnknown(entry(candidate.args[0].text));
          else
            for (const word of candidate.args.slice(2))
              assignFields(candidate.args[0].text, word);
        } else if (candidate.name === "let") {
          for (const word of candidate.args)
            assignArithmetic(word.text, Boolean(word.outputAt?.length));
        } else if (candidate.name === "printf") {
          candidate.args.forEach((word, index) => {
            const name =
              word.text === "-v"
                ? candidate.args[index + 1]?.text
                : /^-v./.test(word.text)
                  ? word.text.slice(2)
                  : undefined;
            if (name) entry(name).unresolvable = true;
          });
        } else if (candidate.name === "unset") {
          // An unset name is empty for the rest of the line.
          const functions = candidate.args.some((word) =>
            /^-[A-Za-z]*f/.test(word.text),
          );
          for (const word of candidate.args) {
            if (/^-/.test(word.text) && !expands(word)) continue;
            const operand = ELEMENT_NAME.exec(word.text);
            if (!operand || expands(word)) anyName = true;
            else if (!functions) assign(operand[1], { text: "" });
          }
        } else if (candidate.name === "trap") {
          for (const payload of trapPayload(candidate.args))
            readLine(candidate.args[payload.at[0]], payload.text);
        } else if (
          candidate.name === "alias" &&
          candidate.args.some(
            (word) => word.text.includes("=") || expands(word),
          )
        )
          // An alias can make any word a setter.
          anyName = true;
        if (unfollowedSetter(candidate) || candidate.coproc) {
          variables.untrackedUnknown = true;
          for (const word of candidate.args)
            if (LITERAL_NAME.test(word.text)) markUnknown(entry(word.text));
        }
        if (candidate.name === "eval") {
          // A literal payload: the names it sets, and its setters.
          const args = candidate.args.filter((word) => !word.redirect);
          readLine(
            args[0] ?? { text: "", quoted: false },
            args.map((word) => word.text).join(" "),
            args.some((word) => word.dynamic || expands(word)),
          );
        } else if (ANY_NAME_SETTERS.includes(candidate.name)) anyName = true;
      }
      if (opensArray) {
        n++; // the ( operator
        const elements = nodes[n + 1];
        if (elements && "words" in elements) {
          const name = ASSIGNMENT.exec(lastWord.text)![1];
          for (const word of elements.words) {
            assignWordArithmetic(word, "name");
            // [k]=v gives element k the value v, not split; [k]+=v joins.
            const keyed = /^\[[^\]]*\](\+?)=/.exec(word.text);
            if (!keyed) {
              assignFields(name, word);
              continue;
            }
            const raw = word.raw ?? word.text;
            const value = {
              text: word.text.slice(keyed[0].length),
              raw: raw.slice(raw.indexOf("=") + 1),
              outputAt: word.outputAt,
            };
            if (keyed[1]) append(name, value);
            else assign(name, value);
          }
          n++;
        }
      }
    }
  };
  visit(syntax);
  // The names the line sets whose first mention may come before a value.
  const safe = alwaysSetFirst(syntax);
  const empty = [...variables.keys()].filter(
    (name) => !inherited.has(name) && !safe.has(name),
  );
  const loops = runsOutOfOrder(syntax);
  if (empty.length || loops) {
    reset(empty);
    visit(syntax);
  }
  if (loops) {
    // Values and flags only grow, so equal totals mean nothing changed.
    const totals = () => {
      let values = 0;
      let flags = 0;
      for (const variable of variables.values()) {
        values += variable.values.length;
        flags +=
          Number(variable.unknown) +
          Number(variable.unresolvable) +
          Number(variable.state);
      }
      return `${variables.size}:${values}:${flags}:${anyName}:${numberAny}:${variables.untrackedUnknown}`;
    };
    let passes = 1;
    let before: string;
    do {
      before = totals();
      visit(syntax);
      passes++;
    } while (totals() !== before && passes < VARIABLE_VALUE_CAP);
    if (totals() !== before)
      for (const [name, variable] of variables)
        if (
          !inherited.has(name) ||
          inherited.get(name)!.values.length !== variable.values.length
        )
          variable.unresolvable = true;
  }
  if (numberAny) numberEverything();
  variables.numberAny = numberAny;
  variables.arithmeticPayloads = arithmeticPayloads;
  variables.unreadNames = unreadNames;
  if (anyName) {
    // eval and source can set any name: only the names Isomux sets and the
    // shell's own HOME and TMPDIR keep what the hook knows of them.
    variables.anyName = true;
    variables.untrackedUnknown = true;
    for (const [name, variable] of variables)
      if (!variable.state && name !== "HOME" && name !== "TMPDIR")
        evalMaySet(variable);
  }
  return variables;
}

/**
 * True when a reference in a word that the hook does not compute may give
 * an element name, such as a[x=5]. An operator on a name the hook knows
 * (${p:1:2}, ${p%.txt}) gives text made of its values and the word, so
 * with no [ in either it names no element. ${p@E} and ${p@P} can make a [.
 * An operator word with a reference in it may hold one.
 */
function unknownMayNameElement(text: string, variables: Variables): boolean {
  for (const match of text.matchAll(VARIABLE_REFERENCE)) {
    if (!unknownReference(match, variables)) continue;
    // A reference nested in the operator's word (${p/a/a$q}) is not read
    // here: it may add a [.
    const name = match[2];
    if (!name || BASH_SET_NAMES.has(name) || /[@$`]/.test(match[0].slice(1)))
      return true;
    const variable = variables.get(name);
    if (
      variable
        ? variable.unknown ||
          variable.unresolvable ||
          variable.values.some((value) => value.text.includes("["))
        : variables.untrackedUnknown
    )
      return true;
    if (text.includes("[")) return true;
  }
  return false;
}

/**
 * The names a child shell sees: each name the line sets may be empty there,
 * unless exported. The names the office sets (state names, HOME, TMPDIR,
 * PWD) are in its environment.
 */
function childVariables(variables: Variables): Variables {
  const view: Variables = new Map(
    [...variables].map(([name, variable]) => [
      name,
      variable.state || ["HOME", "TMPDIR", "PWD"].includes(name)
        ? variable
        : {
            ...variable,
            values: variable.values.some((value) => value.text === "")
              ? variable.values
              : [...variable.values, { text: "", raws: [] }],
          },
    ]),
  );
  view.untrackedUnknown = variables.untrackedUnknown;
  view.anyName = variables.anyName;
  view.numberAny = variables.numberAny;
  view.home = variables.home;
  return view;
}

/** The names of an eval payload's line, under the payload's own. */
function withOuter(variables: Variables, outer: Variables): Variables {
  const view: Variables = new Map([...outer, ...variables]);
  view.untrackedUnknown = variables.untrackedUnknown || outer.untrackedUnknown;
  view.home = variables.home ?? outer.home;
  return view;
}

/** The name gets a value the hook does not know. */
function markUnknown(variable: Variable, opaque = true): void {
  variable.unknown = true;
  variable.evalMaySet = false;
  if (opaque) variable.opaque = true;
}

/** True when a reference bash expands in text (refs) has a value the hook
 *  does not know. */
function expandsUnknown(
  text: string,
  refs: { at: number; end?: number }[],
  variables: Variables,
): boolean {
  return refs.some((ref) => {
    const match = referenceAtRef(text, ref);
    return Boolean(
      match && (match[1] === "!" || unknownReference(match, variables)),
    );
  });
}

/** eval or source may set the name; a value it had stays possible. */
function evalMaySet(variable: Variable): void {
  variable.evalTouched = true;
  if (!variable.unknown) variable.evalMaySet = true;
  variable.unknown = true;
}

/** A builtin that sets names the hook does not follow (UNFOLLOWED_SETTERS). */
function unfollowedSetter(candidate: EffectiveCommand): boolean {
  const flag = (letter: string) =>
    candidate.args.some((word) =>
      new RegExp(`^[-+][A-Za-z]*${letter}`).test(word.text),
    );
  return (
    UNFOLLOWED_SETTERS.includes(candidate.name) ||
    (candidate.name === "printf" && flag("v")) ||
    (candidate.name === "wait" && flag("p")) ||
    (DECLARATION_BUILTINS.includes(candidate.name) && flag("n"))
  );
}

/**
 * A word's text with each ${...} reference bash expands masked, nested ones
 * included. A quote or an escape inside one can hide a } from the text
 * (${c%\}/}, "${c%"}"/}"), so such a reference runs to the end of the word.
 */
function maskBracedReferences(word: ShellWord): string {
  const text = word.text;
  const quotes = word.quotedAt ?? [];
  let masked = text;
  for (const ref of word.refs ?? []) {
    if (text[ref.at + 1] !== "{") continue;
    let depth = 1;
    let end = ref.at + 2;
    for (; end < text.length && depth > 0; end++) {
      if (text.startsWith("${", end)) {
        depth++;
        end++;
      } else if (text[end] === "}") depth--;
    }
    if (
      depth > 0 ||
      /[\\"']/.test(text.slice(ref.at, end)) ||
      quotes.some((at) => at > ref.at && at <= end)
    )
      end = text.length;
    masked =
      masked.slice(0, ref.at) + "_".repeat(end - ref.at) + masked.slice(end);
  }
  return masked;
}

/** True when a word has an expansion or a command output in it. */
function expands(word: ShellWord): boolean {
  return Boolean(word.refs?.length || word.outputAt?.length);
}

/**
 * The words a builtin reads as names it sets (read, mapfile, readarray,
 * getopts, wait -p, printf -v), and its -C callback lines.
 */
function setterOperands(candidate: EffectiveCommand): {
  names: ShellWord[];
  callbacks: ShellWord[];
} {
  const args = candidate.args.filter((word) => !word.redirect);
  if (candidate.name === "getopts")
    return { names: args.slice(1, 2), callbacks: [] };
  const spec = SETTER_OPTIONS[candidate.name];
  const names: ShellWord[] = [];
  const callbacks: ShellWord[] = [];
  if (!spec) return { names, callbacks };
  for (let i = 0; i < args.length; i++) {
    const text = args[i].text;
    if (text === "--" || !/^-./.test(text)) {
      if (spec.operands) names.push(...args.slice(text === "--" ? i + 1 : i));
      break;
    }
    for (let k = 1; k < text.length; k++) {
      if (!spec.value.includes(text[k])) continue;
      const value =
        k + 1 < text.length
          ? { ...args[i], text: text.slice(k + 1) }
          : args[++i];
      if (value && text[k] === spec.name) names.push(value);
      if (value && text[k] === spec.callback) callbacks.push(value);
      break;
    }
  }
  return { names, callbacks };
}

/**
 * True when a command name with an expansion in it may be a builtin that sets
 * a name or runs a line. A name with a literal / is a path, never a builtin.
 */
function commandMaySetNames(word: ShellWord, variables: Variables): boolean {
  if (maskBracedReferences(word).replace(VARIABLE_REFERENCE, "").includes("/"))
    return false;
  if (word.outputAt?.length) return true;
  const { unresolvable, unknownValue, results } = expandWord(word, variables);
  if (unresolvable || unknownValue) return true;
  return results.some((pieces) => {
    if (pieces.some((piece) => piece.hole || piece.text.includes("$")))
      return true;
    return pieces
      .map((piece) => piece.text)
      .join("")
      .split(/\s+/)
      .some((field) => NAME_SETTING_COMMANDS.includes(field));
  });
}

const BLOCK_OPENERS = ["if", "case", "for", "select", "while", "until", "{"];
const BLOCK_CLOSERS = ["fi", "esac", "done", "}"];
const BLOCK_PARTS = ["then", "else", "elif", "do", "!"];

/**
 * The names whose first mention on the line, in the order bash runs it, is
 * an assignment that always runs in this shell: a statement of only
 * assignments (not +=), or declare, typeset, export or readonly with NAME=w
 * words, at the top level (not in ( ), $( ), { }, a compound command or a
 * function), not after && or ||, and not a pipeline part or a background job.
 * A reference in a statement comes before the names it sets. Any other name
 * the line sets may still hold its value from before the line at a use.
 */
function alwaysSetFirst(syntax: ShellSyntax[]): Set<string> {
  const mentioned = new Set<string>();
  const safe = new Set<string>();
  // Every $NAME in a word's text counts, quoted or not: an eval or trap
  // line, or a shell's -c payload, reads it when it runs.
  const readWord = (word: ShellWord) => {
    for (const match of word.text.matchAll(VARIABLE_REFERENCE)) {
      const name = match[2] ?? match[3];
      if (name) mentioned.add(name);
    }
  };
  const walk = (nodes: ShellSyntax[], nested: boolean) => {
    const blocks: string[] = [];
    let parens = 0;
    for (let n = 0; n < nodes.length; n++) {
      const node = nodes[n];
      if (!("words" in node)) {
        // A case pattern ends with a ) of its own.
        if (blocks.at(-1) === "case") continue;
        if (node.operator === "(") parens++;
        else if (node.operator === ")") parens--;
        continue;
      }
      for (const substitution of node.substitutions) walk(substitution, true);
      for (const word of node.words) readWord(word);
      for (const body of node.arithmetic ?? [])
        for (const match of body.matchAll(/[A-Za-z_][A-Za-z0-9_]*/g))
          mentioned.add(match[0]);
      const words = node.words.filter((word) => !word.redirect);
      let k = 0;
      for (; k < words.length && !words[k].quoted; k++) {
        const text = words[k].text;
        if (BLOCK_OPENERS.includes(text) || text === "function")
          blocks.push(text);
        else if (BLOCK_CLOSERS.includes(text)) blocks.pop();
        else if (!BLOCK_PARTS.includes(text)) break;
      }
      const rest = words.slice(k);
      const operator = (other: ShellSyntax | undefined) =>
        other && "operator" in other ? other.operator : undefined;
      const before = operator(nodes[n - 1]);
      const after = operator(nodes[n + 1]);
      // NAME=( ... ): the elements are read before NAME is set.
      const elements = nodes[n + 2];
      if (after === "(" && elements && "words" in elements)
        for (const word of elements.words) readWord(word);
      let always =
        !nested &&
        parens === 0 &&
        blocks.length === 0 &&
        (before === undefined || [";", "\n", "&"].includes(before)) &&
        !["|", "|&", "&"].includes(after ?? "");
      let assignments = rest.filter((word) => ASSIGNMENT.test(word.text));
      if (
        ["declare", "typeset", "export", "readonly"].includes(
          rest[0]?.text ?? "",
        ) &&
        !expands(rest[0])
      ) {
        assignments = rest
          .slice(1)
          .filter((word) => ASSIGNMENT.test(word.text));
        if (rest.slice(1).some((word) => /^[-+][A-Za-z]*n/.test(word.text)))
          always = false;
      } else if (assignments.length !== rest.length) always = false;
      for (const word of assignments) {
        const match = ASSIGNMENT.exec(word.text)!;
        if (always && !mentioned.has(match[1]) && !match[0].endsWith("+="))
          safe.add(match[1]);
        mentioned.add(match[1]);
      }
    }
  };
  walk(syntax, false);
  return safe;
}

/**
 * True when the line may run a command after one that comes later in it: a
 * loop runs its body again, and a function body runs at each call.
 */
function runsOutOfOrder(syntax: ShellSyntax[]): boolean {
  return syntax.some((node, n) => {
    if (!("words" in node)) return false;
    if (node.substitutions.some(runsOutOfOrder)) return true;
    const words = node.words.filter((word) => !word.redirect);
    for (const word of words) {
      if (word.quoted) break;
      if (LOOP_KEYWORDS.includes(word.text) || word.text === "function")
        return true;
      if (!COMMAND_KEYWORDS.includes(word.text)) break;
    }
    // NAME ( ) defines a function; NAME=( ) is an empty array.
    const open = syntax[n + 1];
    const close = syntax[n + 2];
    return (
      words.length > 0 &&
      !ASSIGNMENT.test(words.at(-1)!.text) &&
      Boolean(open && "operator" in open && open.operator === "(") &&
      Boolean(close && "operator" in close && close.operator === ")")
    );
  });
}

// null means the envelope omitted cwd; UNKNOWN_DIRECTORY means a shell operation
// made it unresolvable; a NamedMove means only a command named by an
// expansion (movedBy, as written) may have moved it. Keep the causes separate
// for the denial message.
const UNKNOWN_DIRECTORY = Symbol("unknown shell directory");
type NamedMove = { movedBy: string };
type ShellDirectory = string | null | typeof UNKNOWN_DIRECTORY | NamedMove;
type DirectorySet = Set<ShellDirectory>;
type DirectoryFlow = { success: DirectorySet; failure: DirectorySet };

function unionDirectories(...sets: DirectorySet[]): DirectorySet {
  return new Set(sets.flatMap((set) => [...set]));
}

/** Commands that can move the shell they run in: trap through its payload. */
const DIRECTORY_COMMANDS = ["cd", "pushd", "popd", "eval", "trap"];

const LOOP_KEYWORDS = ["for", "select", "while", "until"];

/** Commands whose writes the hook reads from their words, besides writeTargets. */
const EXPANSION_CHECKED_COMMANDS = [
  ...WRITE_COMMANDS,
  ...COPY_COMMANDS,
  ...SHELL_COMMANDS,
  "mv",
  "ln",
  "sed",
  "perl",
  "dd",
  "truncate",
  "find",
  "eval",
];

/**
 * The script of a sed command and its holes: the script words joined with
 * newlines. null when there is none, or a script word still holds a
 * reference: checkExpandedWords reads that one after expansion. An
 * arithmetic $(( )) stands as $() in a word; it is a number, read as 1.
 */
function sedScript(
  args: ShellWord[],
): { text: string; holes: SedHole[] } | null {
  const parts = sedScriptParts(args);
  if (
    parts.length === 0 ||
    parts.some(
      ({ index }) => args[index].refs?.length || args[index].outputAt?.length,
    )
  )
    return null;
  let text = "";
  const holes: SedHole[] = [];
  parts.forEach(({ index, offset }, n) => {
    if (n > 0) text += "\n";
    const word = args[index];
    const starts = new Set((word.holes ?? []).map((hole) => hole.start));
    for (let k = offset; k < word.text.length;) {
      if (starts.has(k)) {
        holes.push({ start: text.length, end: text.length + 1 });
        text += word.text[k++];
      } else if (word.text.startsWith("$()", k)) {
        text += "1";
        k += 3;
      } else text += word.text[k++];
    }
  });
  return { text, holes };
}

/**
 * The indices of the words that hold a sed script, for each sed the words
 * name as written. A name from a value can be any command: its words get no
 * sed reading.
 */
function sedScriptWords(words: ShellWord[]): Set<number> {
  const indices = new Set<number>();
  for (const candidate of commandCandidates(words)) {
    if (candidate.name !== "sed") continue;
    const start = words.length - candidate.args.length;
    for (const { index } of sedScriptParts(candidate.args))
      indices.add(start + index);
  }
  return indices;
}

/**
 * The words bash may give a sed script word that holds an unknown value,
 * each hole as one character, or null when the value can be more than text:
 * a reference or output not in double quotes (bash splits it, and a word
 * can be -i), "$@", or a value the hook cannot follow.
 */
function sedHoledWords(
  word: ShellWord,
  expansion: ReturnType<typeof expandWord>,
): ShellWord[] | null {
  if (expansion.unresolvable) return null;
  // A known value outside quotes is split by bash: "s/a/$P/"$K with
  // K="g -i" gives -i a word of its own.
  if (word.refs?.some((ref) => !ref.quoted)) return null;
  const out: ShellWord[] = [];
  for (const pieces of expansion.results) {
    let text = "";
    const holes: SedHole[] = [];
    for (const piece of pieces) {
      if (piece.hole) {
        if (!piece.hole.quoted) return null;
        holes.push({ start: text.length, end: text.length + 1 });
        text += "1";
      } else text += piece.text;
    }
    out.push({
      text,
      quoted: word.quoted,
      dynamic: /[$`*?[\]{}]/.test(text),
      raw: word.raw ?? word.text,
      holes,
    });
  }
  return out;
}

/**
 * A word with holes that no sed of the list reads as its script, from its
 * start: after expansion it is an operand or an option, where the value is
 * unknown.
 */
function strayHoledWord(list: ShellWord[]): ShellWord | null {
  const read = new Set<ShellWord>();
  for (const candidate of commandCandidates(list)) {
    if (candidate.name !== "sed") continue;
    for (const { index, offset } of sedScriptParts(candidate.args)) {
      const word = candidate.args[index];
      if ((word.holes ?? []).every((hole) => hole.start >= offset))
        read.add(word);
    }
  }
  return list.find((word) => word.holes && !read.has(word)) ?? null;
}

/** A value bash runs as code (linePayloads) that the hook cannot read. */
function denyUnreadValue(command: string): PolicyDecision {
  return denyMessage(
    "Isomux could not read a command that bash runs from a value (a prompt " +
      "variable such as PS4, ${NAME@P}, or an alias) because the value or its " +
      "name is not literal. Set both to literal text on the same command.",
    command,
  );
}

/** The target line's note on the command that writes to the target. */
function writtenBy(writer: string | undefined): string {
  return writer === undefined ? "" : ` (written by \`${writer}\`)`;
}

/** movedBy: the command name word (as written) that alone left the
 *  directory unknown. writer: the command that writes to the target, when
 *  it is one of its words (not a redirect). */
function denyShellPath(
  filePath: string,
  nonLiteral: boolean,
  movedBy?: string,
  writer?: string,
): PolicyDecision {
  const named = !nonLiteral && movedBy !== undefined;
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      (nonLiteral
        ? `Reason: Isomux could not resolve the write target because it is not a literal path.\n\n`
        : named
          ? `Reason: Isomux could not resolve the relative write target because the command named by \`${movedBy}\` may change the shell directory.\n\n`
          : `Reason: Isomux could not resolve the relative write target after a shell directory change.\n\n`) +
      `Bash target: ${filePath}${writtenBy(writer)}\n\n` +
      `Tell the member which shell target could not be resolved, and use an absolute write target` +
      (named ? ` or a literal command name.` : `.`),
  );
}

function denySedScript(script: string): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: Isomux cannot check what this sed script writes, reads or runs.\n\n` +
      `Bash target: ${script}\n\n` +
      `Tell the member which sed script Isomux refused, and do that step without sed.`,
  );
}

/**
 * True when bash may look a relative cd target up through CDPATH or a
 * cdable_vars variable. It never does for an absolute, `~`, `.` or `..` target.
 */
function cdMaySearch(target: string): boolean {
  return !(
    isAbsolute(target) ||
    target === "~" ||
    target.startsWith("~/") ||
    /^\.\.?(?:\/|$)/.test(target)
  );
}

function shellWriteDecision(
  command: string,
  initialCwd: unknown,
  shell: AgentShell,
): PolicyDecision | null {
  return shellWriteFlow(command, initialCwd, shell, 0).decision;
}

function shellWriteFlow(
  command: string,
  initialCwd: unknown,
  shell: AgentShell,
  depth: number,
  inheritedDirectories?: DirectorySet,
  inheritedCdSearch = false,
  inheritedVariables?: Variables,
  runBudget: FindBudget = findBudget(),
): { decision: PolicyDecision | null; flow: DirectoryFlow } {
  // CDPATH and cdable_vars can send a relative cd anywhere, so with either
  // named on the line such a cd leaves the directory unresolved.
  const cdSearch =
    inheritedCdSearch || /\b(?:CDPATH|cdable_vars)\b/.test(command);
  const syntax: ShellSyntax[] = [];
  parseCommands(stripHeredocBodies(command), false, true, syntax);
  const variables = collectVariables(
    syntax,
    inheritedVariables ?? seededVariables(shell, initialCwd),
  );
  // bash sets PWD at each directory change: after one, it is unknown.
  if (lineMayMove(syntax))
    variables.set("PWD", {
      values: [],
      state: false,
      unresolvable: false,
      unknown: true,
    });
  let decision: PolicyDecision | null = null;
  const unchanged = (directories: DirectorySet): DirectoryFlow => ({
    success: directories,
    failure: directories,
  });
  const denyStateRoot = () =>
    denyMessage(
      "Writing to ~/.isomux/ is not allowed. This directory is managed by the Isomux server. " +
        "Read operations (cat, ls, grep, etc.) are permitted. " +
        "Do not write there another way, such as through a script or a variable.",
      command,
    );
  // A write target passes only when the hook knows every value bash can give
  // it. bash expands braces, then parameters and ~, then globs. A value the
  // hook does not know (command output, unknownReference) fails closed; a
  // glob is denied when some path it can match would be denied. writer:
  // the command that writes to the target, when it is one of its words; a
  // refusal names it.
  const checkTarget = (
    target: ShellWord,
    directories: DirectorySet,
    writer?: string,
  ) => {
    if (!target.dynamic) {
      checkExpansion(target, target.text, false, directories, writer);
      return;
    }
    if (target.outputAt?.length) {
      decision = denyShellPath(target.text, true, undefined, writer);
      return;
    }
    const texts = expandWordBraces(target.text);
    if (!texts) {
      decision = denyShellPath(target.text, true, undefined, writer);
      return;
    }
    for (const text of texts) {
      checkExpansion(target, text, texts.length > 1, directories, writer);
      if (decision) return;
    }
  };
  // text is the target, or one word of its brace expansion.
  const checkExpansion = (
    target: ShellWord,
    text: string,
    braced: boolean,
    directories: DirectorySet,
    writer?: string,
  ) => {
    const { state, unresolvable, unknown, expanded, results } = target.dynamic
      ? expandVariables({ text, raw: target.raw }, variables)
      : {
          state: false,
          unresolvable: false,
          unknown: false,
          expanded: false,
          results: [{ text, raws: [] }],
        };
    const tilde = expandTilde(results, variables);
    if (state || tilde.state) {
      decision = denyStateRoot();
      return;
    }
    if (unresolvable || unknown || tilde.unresolvable) {
      decision = denyShellPath(target.text, true, undefined, writer);
      return;
    }
    for (const result of tilde.results) {
      // Do not turn a shell expansion into a fictitious literal directory.
      // This tightening is bounded to .isomux; a variable that holds a path
      // outside the state root stays allowed.
      const dynamic =
        expanded || tilde.expanded || braced
          ? /[$`*?[\]{}]/.test(result.text)
          : Boolean(target.dynamic);
      if (
        dynamic &&
        (result.raws.some(namesIsomuxSegment) ||
          (/[$`]/.test(result.text)
            ? mayNameIsomuxSegment(result.text)
            : namesIsomuxSegment(result.text)))
      ) {
        decision = denyShellPath(target.text, true, undefined, writer);
        return;
      }
      const glob = dynamic && hasGlob(result.text);
      if (glob && mayBeDotSegment(result.text)) {
        decision = denyShellPath(target.text, true, undefined, writer);
        return;
      }
      if (checkResolved(result.text, target, directories, glob, false, writer))
        return;
    }
  };
  // text is the target after expansion; messages name the target as written.
  const checkResolved = (
    text: string,
    target: ShellWord,
    directories: DirectorySet,
    glob = false,
    // A value the hook does not know passes: a directory it cannot
    // resolve is skipped, not denied.
    knownOnly = false,
    writer?: string,
  ): boolean => {
    for (const directory of directories) {
      const resolved = resolvePath(text, directory, shell.home);
      if (resolved === null && knownOnly) continue;
      // null is a missing envelope cwd; any other directory that does not
      // resolve is one the line made unknown, and fails closed. A directory
      // change on the line wins over a command named by an expansion.
      if (
        resolved === null &&
        (directory !== null || isProtectedRelativeCandidate(text))
      ) {
        decision =
          directory === null
            ? denyMissingCwd("Bash", target.text, writer)
            : denyShellPath(
                target.text,
                Boolean(target.dynamic),
                typeof directory === "object" &&
                  !directories.has(UNKNOWN_DIRECTORY)
                  ? directory.movedBy
                  : undefined,
                writer,
              );
        return true;
      }
      if (
        resolved !== null &&
        (isAtOrBelowStateRoot(resolved) ||
          (glob && globMayReachStateRoot(resolved, shell.home)))
      ) {
        decision = denyStateRoot();
        return true;
      }
      const systemd =
        resolved === null
          ? null
          : (protectedSystemdWrite(resolved, shell.units) ??
            (glob ? globSystemdWrite(resolved, shell.units) : null));
      if (systemd !== null) {
        decision = denyMessage(protectedSystemdReason(systemd), command);
        return true;
      }
    }
    return false;
  };

  // A file a variable makes a program write (FILE_WRITE_VARIABLES), in each
  // directory the program may run in. bash does not glob an assignment, but
  // the hook does not know whether the value came from one or from a word
  // env takes, so a glob is read as the paths it can match.
  const checkVariableFile = (text: string, directories: DirectorySet) => {
    const tilde = expandTilde([{ text, raws: [] }], variables);
    if (tilde.state) {
      decision = denyStateRoot();
      return;
    }
    const target: ShellWord = { text, quoted: true };
    for (const result of tilde.results)
      if (
        checkResolved(
          result.text,
          target,
          directories,
          hasGlob(result.text),
          true,
        )
      )
        return;
  };
  // The files the listed variables make a command write: each value a
  // listed name holds on this line or an outer one (a flat scope, as for
  // every name), and each NAME=value word that passes it to this command
  // (`env V=x`, `systemd-run --setenv=V=x`), which a find run does not
  // assign. passed: the words up to the command's name.
  const checkVariableFiles = (
    passed: ShellWord[],
    directories: DirectorySet,
    command?: EffectiveCommand,
  ) => {
    for (const name of Object.keys(FILE_WRITE_VARIABLES)) {
      const variable = variables.get(name);
      if (!variable) continue;
      if (variable.state) {
        decision = denyStateRoot();
        return;
      }
      for (const value of variable.values)
        for (const file of fileWriteValues(name, value.text, command)) {
          checkVariableFile(file, directories);
          if (decision) return;
        }
    }
    for (const word of passed) {
      if (word.redirect) continue;
      // bash expands braces in an argument word before the program reads
      // it; a reference keeps its offset only in a word braces leave as is.
      const texts = expandWordBraces(word.text);
      if (!texts) {
        if (
          Object.keys(FILE_WRITE_VARIABLES).some((n) => word.text.includes(n))
        )
          decision = denyShellPath(word.text, true);
        if (decision) return;
        continue;
      }
      const braced = texts.length !== 1 || texts[0] !== word.text;
      for (const text of texts)
        for (const { name, start, end } of passedAssignments(text)) {
          const { state, results } = expandVariables(
            {
              text: text.slice(start, end),
              ...(braced
                ? {}
                : {
                    refs: (word.refs ?? [])
                      .filter((ref) => ref.at >= start && ref.at < end)
                      .map((ref) => ({
                        at: ref.at - start,
                        ...(ref.end === undefined
                          ? {}
                          : { end: ref.end - start }),
                      })),
                  }),
            },
            variables,
          );
          if (state) {
            decision = denyStateRoot();
            return;
          }
          for (const result of results)
            for (const file of fileWriteValues(name, result.text, command)) {
              checkVariableFile(file, directories);
              if (decision) return;
            }
        }
    }
  };

  // The directory after a command named by expansion (as written), one per
  // word so sets dedupe. An unknown directory already in place stays.
  const namedMoves = new Map<string, NamedMove>();
  const namedMove = (word: string, from: DirectorySet): ShellDirectory => {
    if (from.has(UNKNOWN_DIRECTORY)) return UNKNOWN_DIRECTORY;
    let move = namedMoves.get(word);
    if (!move) namedMoves.set(word, (move = { movedBy: word }));
    return move;
  };

  // Where a literal directory operand leads from each directory, as cd goes:
  // ~ expands from HOME as the line sets it.
  const resolveDirectory = (
    text: string,
    directories: DirectorySet,
  ): ShellDirectory[] => {
    const tilde = expandTilde([{ text, raws: [] }], variables);
    if (tilde.state || tilde.unresolvable) return [UNKNOWN_DIRECTORY];
    return [...directories].flatMap((directory) =>
      tilde.results.map(
        (result) =>
          resolvePath(result.text, directory, shell.home) ?? UNKNOWN_DIRECTORY,
      ),
    );
  };

  // A command name with an expansion runs whatever it expands to: a variable,
  // a substitution, a glob or a brace expansion ({cd,~}). It is known only
  // when each value is a plain name; ${X:-cd} and the like are not read. The
  // keywords [, [[ and { are no expansion.
  const expandedNameMayMove = (word: ShellWord): boolean => {
    if (!/[$`*?[{]/.test(word.text) || ["[", "[[", "{"].includes(word.text))
      return false;
    if (
      !/^(?:[^$`*?[{]|\$[A-Za-z_][A-Za-z0-9_]*(?![A-Za-z0-9_])|\$\{[A-Za-z_][A-Za-z0-9_]*\})*$/.test(
        word.text,
      )
    )
      return true;
    const { state, unresolvable, results } = expandVariables(word, variables);
    return (
      state ||
      unresolvable ||
      results.some((result) => {
        const name = result.text.replace(/^.*\//, "");
        return (
          !/^[A-Za-z0-9_.+/-]+$/.test(result.text) ||
          DIRECTORY_COMMANDS.includes(name) ||
          isWrapperName(name) ||
          SHELL_COMMANDS.includes(name)
        );
      })
    );
  };

  // True when a command name word holds command output, or a value the hook
  // does not have: unknown, or a name the line never sets.
  const unknownName = (word: ShellWord | undefined): boolean => {
    if (!word?.dynamic) return false;
    if (word.outputAt?.length) return true;
    if (!word.refs) return false;
    const { unresolvable, unknown, results } = expandVariables(word, variables);
    return (
      unresolvable ||
      unknown ||
      results.some((result) => /\$/.test(result.text))
    );
  };

  const simple = (
    node: Extract<ShellSyntax, { words: ShellWord[] }>,
    directories: DirectorySet,
  ): DirectoryFlow => {
    for (const substitution of node.substitutions) {
      // Substitutions run in a child shell; their cd cannot move the parent.
      walk(substitution, directories);
    }
    const redirects = node.words.filter((word) => word.redirect === "output");
    const commandWords = node.words.filter(
      (word) => word.redirect !== "output",
    );
    const candidates = commandCandidates(commandWords);
    if (candidates.length === 0) {
      for (const target of redirects) checkTarget(target, directories);
      // A program no candidate stands for: gdb with no --args.
      if (
        commandWords.some(
          (word) =>
            !ASSIGNMENT.test(word.text) &&
            !COMMAND_KEYWORDS.includes(word.text),
        )
      )
        checkVariableFiles(commandWords, directories);
    }
    let success = directories;
    let failure = directories;
    for (const candidate of candidates) {
      const nestedFlows = checkCandidateWrites(
        candidate,
        redirects,
        directories,
        commandWords,
      );
      // A command named by a value the hook does not have can be any
      // command, so each of its other words can be a write target.
      if (
        unknownName(
          commandWords[commandWords.length - candidate.args.length - 1],
        )
      )
        for (const word of candidate.args)
          if (!word.redirect) checkTarget(word, directories);
      // A coproc runs in a child, as a background job does, and a program
      // such as env or timeout cannot run the shell's own cd.
      if (candidate.child) {
        // its cd cannot move this shell
      } else if (candidate.name === "popd" || candidate.name === "pushd") {
        success = new Set([UNKNOWN_DIRECTORY]);
      } else if (candidate.name === "cd") {
        const target = candidate.args.find(
          (word) => !word.text.startsWith("-"),
        );
        if (
          dynamicDirectoryTarget(target) ||
          (cdSearch && cdMaySearch(target!.text))
        ) {
          success = new Set([UNKNOWN_DIRECTORY]);
        } else {
          // cd ~ goes where a write to ~ does.
          success = new Set(resolveDirectory(target!.text, directories));
        }
      }
      // eval runs its payload in this shell, so the payload's directory flow
      // becomes this command's; bash -c runs it in a child. An expansion in the
      // payload, or a payload past the nesting limit, can hold any cd.
      const evalFollows =
        candidate.name === "eval" &&
        depth < 4 &&
        !candidate.args.some((word) => !word.redirect && word.dynamic);
      if (candidate.name === "eval" && !evalFollows) {
        success = failure = new Set([UNKNOWN_DIRECTORY]);
      }
      if (evalFollows && nestedFlows.length)
        ({ success, failure } = nestedFlows.at(-1)!);
      // A trap payload runs in this shell before later commands (DEBUG), and
      // a command name from an expansion can be cd.
      const nameWord =
        commandWords[commandWords.length - candidate.args.length - 1];
      if (
        candidate.name === "trap" &&
        candidate.args.some(
          (word) => !word.redirect && !word.text.startsWith("-"),
        )
      ) {
        success = failure = new Set([UNKNOWN_DIRECTORY]);
      } else if (expandedNameMayMove(nameWord)) {
        success = failure = new Set([
          namedMove(
            nameWord.raw ?? nameWord.text,
            unionDirectories(directories, success),
          ),
        ]);
      }
    }
    if (!decision) checkExpandedWords(commandWords, redirects, directories);
    // A failed cd leaves the old directory in place. && takes only success;
    // || takes only failure; ; and newline must preserve both possibilities.
    return { success, failure };
  };

  // The writes of one command: its write targets, its find runs and the
  // shell payloads it runs. Returns the directory flow of each payload.
  // Where a command runs after its wrappers' directory changes (env -C,
  // sudo -D, su -l, systemd-run). Its redirects still open in the shell's
  // directory.
  const runDirectories = (
    candidate: EffectiveCommand,
    directories: DirectorySet,
  ): DirectorySet => {
    let current = directories;
    for (const step of candidate.cwd ?? [])
      current =
        step === "unknown"
          ? new Set([UNKNOWN_DIRECTORY])
          : step === "home"
            ? new Set(resolveDirectory("~", current))
            : dynamicDirectoryTarget(step)
              ? new Set([UNKNOWN_DIRECTORY])
              : new Set(resolveDirectory(step.text, current));
    return current;
  };
  const checkCandidateWrites = (
    candidate: EffectiveCommand,
    redirects: ShellWord[],
    shellDirectories: DirectorySet,
    words?: ShellWord[],
  ): DirectoryFlow[] => {
    for (const target of redirects) checkTarget(target, shellDirectories);
    const directories = runDirectories(candidate, shellDirectories);
    for (const target of writeTargets(candidate)) {
      checkTarget(
        target,
        directories,
        target.redirect ? undefined : candidate.name,
      );
    }
    if (!decision)
      checkVariableFiles(
        // The name too: braces can make it an assignment, as
        // `env {X,V}=... cmd` runs cmd.
        words?.slice(0, words.length - candidate.args.length) ?? [],
        directories,
        candidate,
      );
    if (candidate.name === "rsync")
      for (const { target, directory } of rsyncDestinationWrites(
        candidate.args,
      ))
        checkTarget(
          target,
          dynamicDirectoryTarget(directory)
            ? new Set([UNKNOWN_DIRECTORY])
            : new Set(resolveDirectory(directory.text, directories)),
          "rsync",
        );
    // A refusal of the write targets above stands: it names the target.
    if (candidate.name === "sed" && !decision) {
      const script = sedScript(candidate.args);
      if (script) {
        const effects = sedScriptEffects(script.text, script.holes);
        // An e command, a script sed refuses that may hold a file command
        // (it opens each w file as it compiles it) or an unknown value
        // outside data.
        if (!effects || effects.runs || effects.holeOutsideData)
          decision = denySedScript(script.text);
        // sed does no ~ or glob expansion on a file name. A name Isomux
        // sets to a state path stays as written (${NAME}) in the text.
        else
          for (const file of effects.files)
            checkTarget(
              { text: file, quoted: true, dynamic: file.includes("$") },
              directories,
              "sed",
            );
      }
    }
    // A find list is a command of its own, run in a child. The first
    // refusal stands: a later run would only name the same write again.
    const runs = takeFindRuns(candidate, runBudget);
    if (!runs) decision = denyShellPath("{}", true);
    else {
      for (const run of runs) {
        if (decision) break;
        // -execdir runs in the directory of each path: the one that holds
        // S for S itself, and S or below it for the rest.
        const start = run.directory;
        const runDirectories = !start
          ? directories
          : dynamicDirectoryTarget(start)
            ? new Set<ShellDirectory>([UNKNOWN_DIRECTORY])
            : new Set<ShellDirectory>(
                // dirname of the text would turn `~` and `..` into `.`.
                resolveDirectory(start.text, directories).flatMap(
                  (path): ShellDirectory[] =>
                    typeof path === "string" ? [dirname(path), path] : [path],
                ),
              );
        simple({ words: run.words, substitutions: [] }, runDirectories);
      }
    }
    const flows: DirectoryFlow[] = [];
    if (depth < 4) {
      // eval, trap and a mapfile callback run their line in this shell; any
      // other payload runs in a child shell, which gets a name only if it is
      // exported, so each name may be empty there.
      const sameShell = ["eval", "trap", "mapfile", "readarray"].includes(
        candidate.name,
      );
      for (const payload of shellPayloads(candidate, variables)) {
        const nested = shellWriteFlow(
          payload,
          initialCwd,
          shell,
          depth + 1,
          directories,
          cdSearch,
          sameShell ? variables : childVariables(variables),
          runBudget,
        );
        if (nested.decision) decision = nested.decision;
        flows.push(nested.flow);
      }
    }
    return flows;
  };

  // Removes from unknown each word that bash keeps as one word (quoted
  // throughout) and that curl takes as a value it sends or a URL
  // (curlInertWords): whatever its text, it adds no write. curl must be the
  // command, not a wrapper's, and each word before it must be literal or such
  // a word too, known or not, or an expansion there can move the parse
  // (x=-H; curl $x -d).
  const dropSentValues = (
    words: ShellWord[],
    unknown: ShellWord[],
    firstWord: number,
  ) => {
    const candidates = commandCandidates(words);
    const sent = (word: ShellWord): boolean => {
      const at = words.indexOf(word);
      let held = false;
      for (const candidate of candidates) {
        const start = words.length - candidate.args.length;
        if (at < start) continue;
        held = true;
        if (candidate.name !== "curl") return false;
        const from = curlInertWords(candidate.args).get(word);
        if (from === undefined || !quotedThroughout(word, from)) return false;
        // "$@" and ${A[@]} make a word per value, even quoted.
        const value = expandWord(word, variables);
        if (
          value.unresolvable ||
          value.results.some((pieces) =>
            pieces.some(
              (piece) =>
                (piece.hole && !piece.hole.quoted) ||
                (piece.split && piece.text),
            ),
          )
        )
          return false;
        // A wrapper's words before curl can change which word runs.
        if (
          words
            .slice(firstWord, start - 1)
            .some(
              (earlier) =>
                !earlier.redirect &&
                (earlier.quoted ||
                  ![...BLOCK_PARTS, "{"].includes(earlier.text)),
            )
        )
          return false;
        const before = candidate.args.slice(0, at - start);
        if (
          before.some(
            (earlier) => !earlier.redirect && earlier.dynamic && !sent(earlier),
          )
        )
          return false;
      }
      return held;
    };
    const kept = unknown.filter((word) => !sent(word));
    unknown.splice(0, unknown.length, ...kept);
  };

  // bash expands, splits and removes empty words before a command reads its
  // arguments, so an expansion can change the command, its flags and which
  // word it writes. Check the writes of each word list bash may make, on top
  // of the words as written. Where the words are unknown, a command that may
  // write fails closed.
  const checkExpandedWords = (
    words: ShellWord[],
    redirects: ShellWord[],
    directories: DirectorySet,
  ) => {
    // bash does not split the assignments before the command.
    let firstWord = 0;
    while (
      firstWord < words.length &&
      !words[firstWord].quoted &&
      ASSIGNMENT.test(words[firstWord].text)
    )
      firstWord++;
    const ifs = ifsCandidates(variables);
    const unknown: ShellWord[] = [];
    let changed = false;
    // Words that are code, not arguments: a command's name (simple checks
    // the words after an unknown one), eval's words and a shell's -c
    // payload. Unknown code is not covered, as a script is not.
    const codeWords = new Set<number>();
    for (const candidate of commandCandidates(words)) {
      const start = words.length - candidate.args.length;
      codeWords.add(start - 1);
      for (const payload of commandPayloads(candidate))
        for (const k of payload.at) codeWords.add(start + k);
    }
    const sedWords = sedScriptWords(words);
    const alternatives = words.map((word, index): ShellWord[][] => {
      // Stdin text is no argument; a shell's stdin script is code.
      if (index < firstWord || word.redirect === "string") return [[word]];
      const code = codeWords.has(index);
      // A sed script word is read as sed gets it: checkCandidateWrites
      // reads no script word that still holds a reference.
      const sed =
        sedWords.has(index) &&
        Boolean(word.refs?.length || word.outputAt?.length);
      if (sed) {
        const expansion = expandWord(word, variables);
        if (expansion.results.some((pieces) => pieces.some((p) => p.hole))) {
          const holed = sedHoledWords(word, expansion);
          if (!holed) {
            unknown.push(word);
            return [[word]];
          }
          changed = true;
          return holed.map((alternative) => [alternative]);
        }
      }
      // Command output can be any words, quoted or not.
      if (!code && word.outputAt?.length) unknown.push(word);
      if (!word.refs) return [[word]];
      // Code is checked with the values the line sets even where eval or
      // source may change them: `P='touch …'; eval "$P"`.
      const expansion = expandWord(
        word,
        code ? valuesSetOnLine(variables) : variables,
      );
      if (expansion.unresolvable || (expansion.unknownValue && !code))
        unknown.push(word);
      if (!expansion.changed && !sed) return [[word]];
      changed = true;
      const lists = new Map<string, ShellWord[]>();
      for (const pieces of expansion.results) {
        const splits = pieces.some((piece) => piece.split && piece.text);
        if (splits && !ifs) unknown.push(word);
        for (const value of splits && ifs ? ifs : [""]) {
          const fields = splitFields(pieces, value);
          lists.set(
            JSON.stringify(fields),
            fields.map((text) => ({
              text,
              quoted: word.quoted,
              dynamic: /[$`*?[\]{}]/.test(text),
              raw: text,
              ...(word.outputAt ? { outputAt: word.outputAt } : {}),
            })),
          );
        }
      }
      return [...lists.values()];
    });
    const combinations = alternatives.reduce(
      (count, lists) => count * lists.length,
      1,
    );
    if (combinations > VARIABLE_VALUE_CAP)
      unknown.push(...words.filter((_, i) => alternatives[i].length > 1));
    else dropSentValues(words, unknown, firstWord);
    if (unknown.length) {
      const candidates = commandCandidates(words);
      // A name word with an expansion may name any command.
      const mayWrite = candidates.some((candidate) => {
        const nameWord = words[words.length - candidate.args.length - 1];
        return (
          unknown.includes(nameWord) ||
          Boolean(nameWord?.refs) ||
          Boolean(nameWord?.outputAt) ||
          EXPANSION_CHECKED_COMMANDS.includes(candidate.name) ||
          writeTargets(candidate).length > 0
        );
      });
      if (mayWrite) decision = denyShellPath(unknown[0].text, true);
      return;
    }
    if (!changed) return;
    let lists: ShellWord[][] = [[]];
    for (const options of alternatives)
      lists = lists.flatMap((list) =>
        options.map((option) => [...list, ...option]),
      );
    for (const list of lists) {
      const stray = strayHoledWord(list);
      if (stray) {
        decision = denyShellPath(stray.raw ?? stray.text, true);
        return;
      }
      for (const candidate of commandCandidates(list)) {
        checkCandidateWrites(candidate, redirects, directories, list);
        if (decision) return;
      }
    }
  };

  const walk = (
    nodes: ShellSyntax[],
    directories: DirectorySet,
  ): DirectoryFlow => {
    type Node =
      | {
          kind: "simple";
          command: Extract<ShellSyntax, { words: ShellWord[] }>;
        }
      | { kind: "group"; body: Node; redirects: Node[] }
      | { kind: "job"; body: Node }
      | { kind: "binary"; operator: string; left: Node; right: Node }
      | { kind: "empty" };
    const empty: Node = { kind: "empty" };
    const precedence: Record<string, number> = {
      ";": 1,
      "\n": 1,
      "&&": 2,
      "||": 2,
      "|": 3,
      "|&": 3,
    };
    const values: Node[] = [];
    const operators: string[] = [];
    const starts: number[] = [];
    // Token index of each open (, of each statement separator at depth 0,
    // and of the first syntax this grammar cannot follow.
    const parens: number[] = [];
    const separators: number[] = [];
    let index = 0;
    let needsValue = true;
    let opaqueAt = Infinity;
    const markOpaque = (at: number) => {
      opaqueAt = Math.min(opaqueAt, at);
    };
    const reduce = () => {
      const operator = operators.pop()!;
      const right = values.pop() ?? empty;
      const left = values.pop() ?? empty;
      values.push({ kind: "binary", operator, left, right });
    };
    const append = (node: Node) => {
      if (!needsValue) {
        const previous = values.at(-1);
        if (
          previous?.kind === "group" &&
          node.kind === "simple" &&
          node.command.words.every(
            (word) => word.redirect || /^\d+$/.test(word.text),
          )
        ) {
          previous.redirects.push(node);
          return;
        }
        // Functions and other syntax outside this small shell grammar do not
        // establish a trustworthy directory. Still inspect every named target.
        markOpaque(index);
        const left = values.pop() ?? empty;
        values.push({ kind: "binary", operator: ";", left, right: node });
      } else values.push(node);
      needsValue = false;
    };
    // Build the precedence tree with stacks, so long lists and deeply nested
    // groups use linear space instead of recursion and repeated array copies.
    for (; index < nodes.length; index++) {
      const token = nodes[index];
      if ("words" in token) {
        const words = token.words.filter((word) => word.redirect !== "output");
        const candidates = commandCandidates(words);
        // A function body runs at the call, not where it is defined, and a
        // loop body can run its cd any number of times.
        const head = candidates.length
          ? words.slice(0, words.length - candidates[0].args.length)
          : words;
        if (
          head.some(
            (word) =>
              word.text === "function" || LOOP_KEYWORDS.includes(word.text),
          )
        )
          markOpaque(index);
        append({ kind: "simple", command: token });
      } else if (token.operator === "(") {
        if (!needsValue) markOpaque(index);
        operators.push("(");
        starts.push(values.length);
        parens.push(index);
        needsValue = true;
      } else if (token.operator === ")") {
        if (needsValue && operators.at(-1) !== "(") values.push(empty);
        while (operators.length && operators.at(-1) !== "(") reduce();
        if (operators.pop() !== "(") markOpaque(index);
        parens.pop();
        const start = starts.pop() ?? 0;
        const body = values.length > start ? values.pop()! : empty;
        needsValue = true;
        append({ kind: "group", body, redirects: [] });
      } else {
        if (needsValue) {
          // Newlines after &&, ||, or | continue the same command.
          if (token.operator === "\n") continue;
          values.push(empty);
        } else if (
          (token.operator === ";" || token.operator === "\n") &&
          parens.length === 0
        )
          separators.push(index);
        // & ends one and-or list and makes it a job; the list after it runs
        // in the parent as after ;.
        let operator = token.operator;
        if (operator === "&") {
          while (
            operators.length &&
            operators.at(-1) !== "(" &&
            precedence[operators.at(-1)!] >= precedence["&&"]
          )
            reduce();
          values.push({ kind: "job", body: values.pop() ?? empty });
          operator = ";";
        }
        while (
          operators.length &&
          operators.at(-1) !== "(" &&
          precedence[operators.at(-1)!] >= precedence[operator]
        )
          reduce();
        operators.push(operator);
        needsValue = true;
      }
    }
    if (needsValue && operators.length) values.push(empty);
    while (operators.length) {
      if (operators.at(-1) === "(") operators.pop();
      else reduce();
    }
    // An unclosed ( is found only here, but its index can come before a
    // function found earlier: take the smallest index of all.
    for (const at of parens) markOpaque(at);
    // A ( after a value leaves an extra value; it is marked where it opens.
    if (values.length > 1 && opaqueAt === Infinity) markOpaque(0);
    const opaque = opaqueAt !== Infinity;
    // Statements before the first opaque one run in order and leave the
    // suffix's input exact. The suffix holds no separator before its opaque
    // token, so it does not split again.
    const split = separators.findLast((at) => at < opaqueAt);
    if (opaque && split !== undefined) {
      const prefix = walk(nodes.slice(0, split), directories);
      return walk(
        nodes.slice(split + 1),
        unionDirectories(prefix.success, prefix.failure),
      );
    }
    // Opaque syntax has no complete command grammar. A keyword list here
    // could hide a directory change behind an unrecognized control word.
    // The shell removes quotes, so 'cd' runs cd; eval can run one. A literal
    // directory command wins over a command name from an expansion.
    let movedBy: string | null = null;
    const hasDirectoryChange = nodes.some((node) => {
      if (!("words" in node)) return false;
      const words = node.words.filter((word) => !word.redirect);
      if (words.some((word) => DIRECTORY_COMMANDS.includes(word.text)))
        return true;
      for (const candidate of commandCandidates(words)) {
        const nameWord = words[words.length - candidate.args.length - 1];
        if (expandedNameMayMove(nameWord))
          movedBy ??= nameWord.raw ?? nameWord.text;
      }
      return false;
    });
    let result = unchanged(directories);
    const pending: Array<() => void> = [];
    const schedule = (
      node: Node,
      input: DirectorySet,
      receive: (flow: DirectoryFlow) => void,
    ) => {
      const finish = (flow: DirectoryFlow) => pending.push(() => receive(flow));
      pending.push(() => {
        if (decision || input.size === 0 || node.kind === "empty") {
          finish(unchanged(input));
          return;
        }
        if (node.kind === "simple") {
          finish(
            simple(
              node.command,
              opaque && hasDirectoryChange
                ? new Set([UNKNOWN_DIRECTORY])
                : opaque && movedBy !== null
                  ? new Set([namedMove(movedBy, input)])
                  : input,
            ),
          );
          return;
        }
        if (node.kind === "job") {
          // A job runs in a child and returns at once.
          schedule(node.body, input, () => finish(unchanged(input)));
          return;
        }
        if (node.kind === "group") {
          schedule(node.body, input, () => {
            // A group's redirects open in the parent, and cd in the child
            // never changes either parent status branch.
            finish(unchanged(input));
            for (const redirect of node.redirects)
              schedule(redirect, input, () => {});
          });
          return;
        }
        schedule(node.left, input, (left) => {
          switch (node.operator) {
            case "&&":
              schedule(node.right, left.success, (right) =>
                finish({
                  success: right.success,
                  failure: unionDirectories(left.failure, right.failure),
                }),
              );
              break;
            case "||":
              schedule(node.right, left.failure, (right) =>
                finish({
                  success: unionDirectories(left.success, right.success),
                  failure: right.failure,
                }),
              );
              break;
            case "|":
            case "|&":
              schedule(node.right, input, () => finish(unchanged(input)));
              break;
            default: {
              const next = unionDirectories(left.success, left.failure);
              schedule(node.right, next, finish);
            }
          }
        });
      });
    };
    for (const node of values)
      schedule(node, directories, (flow) => {
        result = flow;
      });
    while (pending.length) pending.pop()!();
    return result;
  };

  const start: DirectorySet =
    inheritedDirectories ?? new Set([policyCwd(initialCwd)]);
  const flow = walk(syntax, start);
  // A prompt runs at each command and an alias anywhere on the line: after
  // a directory change, in a directory the hook does not know.
  if (!decision && depth < 4) {
    const move = lineMove(syntax);
    const directories: DirectorySet =
      move === null
        ? start
        : new Set([move === true ? UNKNOWN_DIRECTORY : namedMove(move, start)]);
    for (const payload of linePayloads(command).texts) {
      const nested = shellWriteFlow(
        payload,
        initialCwd,
        shell,
        depth + 1,
        directories,
        cdSearch,
        variables,
        runBudget,
      );
      if (nested.decision) {
        decision = nested.decision;
        break;
      }
    }
  }
  return { decision, flow };
}

function checkBashSafety(
  commandValue: unknown,
  cwd: unknown,
  codexHome: string | null | undefined,
  shell: AgentShell,
): PolicyDecision {
  const outer = memo;
  memo = {
    parses: [0, 1, 2, 3].map(() => new Map<string, ShellWord[][]>()),
    lines: new Map(),
    commands: [0, 1].map(() => new Map<string, EffectiveCommand[]>()),
    candidates: new WeakMap(),
    variables: new Map(),
    linePayloads: new Map(),
    pastWrapperCap: false,
    payloads: {
      left: PAYLOAD_READ_CAP,
      text: PAYLOAD_TEXT_CAP + 4 * String(commandValue).length,
    },
  };
  try {
    return checkBashCommand(commandValue, cwd, codexHome, shell);
  } catch (error) {
    // Nested past NESTING_CAP, or past the payload budget: no check sees
    // every command the line may run.
    if (error instanceof TooDeep) return denyShellPath("{}", true);
    throw error;
  } finally {
    memo = outer;
  }
}

function checkBashCommand(
  commandValue: unknown,
  cwd: unknown,
  codexHome: string | null | undefined,
  shell: AgentShell,
): PolicyDecision {
  const command = commandValue;
  if (typeof command !== "string" || !command) return allow();

  // Past the budget no check follows every find list, so refuse first.
  if (findRunsPastCap(command)) return denyShellPath("{}", true);
  // Past the wrapper budget no check sees every command the line may run.
  if (memo?.pastWrapperCap) return denyShellPath("{}", true);

  const protectedWrite = shellWriteDecision(command, cwd, shell);
  if (protectedWrite) return protectedWrite;

  const systemctl = systemctlReason(command, shell.units);
  if (systemctl) return denyMessage(systemctl, command);

  // Check process kills. This one gets the raw command: it does its own
  // quote handling (quoted payloads hide a command word, quoted prose does not
  // reach command position), which blanket quote stripping would defeat.
  const killReason = checkProcessKill(command);
  if (killReason) return denyMessage(killReason, command);

  if (usesAdminSocket(command)) {
    return denyMessage(
      `The Isomux admin socket mints owner sign-in links, and an ` +
        `agent may not use it. This text check covers recognized command ` +
        `forms only.`,
      command,
      "none",
    );
  }

  const tunnel = checkOutboundTunnel(command);
  if (tunnel) {
    return denyMessage(
      `An agent may not open a tunnel (\`${tunnel.form}\`). ` +
        `This text check covers recognized command forms only; a renamed binary ` +
        `or interpreter can bypass it.`,
      command,
    );
  }

  // Check sensitive file reads via shell commands (cat .env, grep KEY .env,
  // sed -n 1p id_rsa, ...). Runs on the RAW command, not quote-blanked text: the
  // reader grammar needs the words themselves, quotes resolved rather than
  // blanked, and a wrapper or `bash -c` payload hides the reader entirely.
  const storeSearch = bashStoreSearchRoot(command, cwd);
  if (storeSearch !== null) return denyStoreSearch(storeSearch, "Bash");

  const environWord = bashForeignEnvironWord(command, cwd);
  if (environWord !== null || bashPrintsEnvironments(command))
    return denyMessage(ENVIRON_REASON, command, "none");

  const procSearch = bashProcSearchRoot(command, cwd);
  if (procSearch !== null) return denyProcSearch(procSearch, "Bash");

  const secretTarget = bashSensitiveReadTarget(command, cwd, codexHome);
  if (secretTarget) {
    return denyMessage(
      `"${basename(secretTarget)}" may contain secrets. Agents are not allowed ` +
        `to read sensitive files (.env, private keys, credentials, etc.). ` +
        `If you need a value from this file, ask the member to provide it.`,
      command,
      "none",
    );
  }

  // Each command is judged on its own: a safe fragment such as
  // `git checkout -b x` must not let `&& git reset --hard` through with it.
  // The parser supplies the commands, so a `bash -c` payload and a
  // substitution inside double quotes are judged as well, and a quoted
  // flag reads as the flag.
  const runsLn = collectCommands(command).some((cmd) => cmd.name === "ln");
  for (const line of commandLines(command)) {
    const stripped = stripHeredocBodies(line);
    for (const words of withNamesExpanded(
      stripped,
      parseCommands(stripped, true, true),
    )) {
      const reason = destructiveReason(words, runsLn);
      if (reason) return denyMessage(reason, command);
    }
  }

  // The checks above can build lists the first walk did not (an expanded
  // payload, for example), and each list has its own wrapper budget. Read
  // the flag again so that no check order can let a cut walk through.
  if (memo?.pastWrapperCap) return denyShellPath("{}", true);
  // Last, so that a check that reads the line gives its own reason first.
  if (commandLines(command).some((line) => linePayloads(line).unknown))
    return denyUnreadValue(command);
  return allow();
}

/**
 * Words as the text the DESTRUCTIVE and SAFE patterns read: one space between
 * words. A word that holds whitespace, quoted or escaped, is one argument and
 * never a token sequence, so it is blanked: `git commit -m 'git reset --hard'`
 * and `git\ clean\ -n` match nothing.
 */
function patternText(words: ShellWord[]): string {
  return words
    .map((word) => (/\s/.test(word.text) ? "''" : word.text))
    .join(" ");
}

const TEMP_ROOTS = ["/tmp/", "/var/tmp/"];

/**
 * The operand names a path in a temp root, and rm cannot reach outside it
 * through a symlink. rm does not follow the entry it removes, but it follows
 * every directory above that entry, and the entry too when a trailing slash
 * is written. Each of those must be a real directory, a missing one, or a
 * link whose real path keeps the entry strictly below a temp root (task
 * 0faacc4e). A line that runs `ln` can make the link before rm runs, so
 * there only one entry directly in the temp root qualifies (task a447b095
 * kept every deeper path out for that reason).
 *
 * An expansion (`$x`), an empty part, `.` and `..` never qualify. A glob may
 * stand only in the entry that rm does not follow, and not with a leading
 * dot, where it could match `..`. bash expands an unquoted brace before rm
 * runs, so each word it yields must qualify.
 */
function isTempOperand(word: ShellWord, runsLn: boolean): boolean {
  // raw equal to text: no quote and no escape.
  if (word.raw === word.text && !/[$`]/.test(word.text)) {
    const words = expandBraces(word.text);
    if (words === null) return false;
    if (words.length > 1 || words[0] !== word.text)
      return words.every((text) => isTempPath(text, runsLn));
  }
  return isTempPath(word.text, runsLn);
}

function isTempPath(text: string, runsLn: boolean): boolean {
  const root = TEMP_ROOTS.find((r) => text.startsWith(r));
  if (!root) return false;
  const rest = text.slice(root.length);
  const trailingSlash = rest.endsWith("/");
  const parts = (trailingSlash ? rest.slice(0, -1) : rest).split("/");
  if (parts.some((p) => !p || p === "." || p === ".." || /[$`{}]/.test(p)))
    return false;
  const followed = trailingSlash ? parts : parts.slice(0, -1);
  if (followed.some((p) => /[*?[]/.test(p))) return false;
  if (!trailingSlash && /^\.[^/]*[*?[]/.test(parts[parts.length - 1]))
    return false;
  if (followed.length === 0) return true;
  if (runsLn) return false;
  const reached = followedDirectory(root, followed);
  if (reached === null) return false;
  if (reached === true) return true;
  const entry = trailingSlash ? reached : `${reached}/${parts.at(-1)}`;
  return TEMP_ROOTS.some((temp) => {
    let real: string;
    try {
      real = realpathSync(temp);
    } catch {
      return false;
    }
    return entry.startsWith(`${real}/`);
  });
}

/**
 * Walks the followed directories down from the temp root. true: each is a
 * real directory or missing (only ENOENT counts as missing, and then the
 * rest is missing too). A string: a link stands on the way, and this is the
 * real path the walk reaches, missing parts appended. null: something else,
 * or any other error; a link that leads nowhere fails closed.
 */
function followedDirectory(
  root: string,
  parts: string[],
): string | true | null {
  let path = root.slice(0, -1);
  let linked = false;
  let missing: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    path += `/${parts[i]}`;
    try {
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) linked = true;
      else if (!stat.isDirectory()) return null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null;
      path = path.slice(0, path.length - parts[i].length - 1);
      missing = parts.slice(i);
      break;
    }
  }
  if (!linked) return true;
  try {
    const real = realpathSync(path);
    if (!lstatSync(real).isDirectory()) return null;
    return [real, ...missing].join("/");
  } catch {
    return null;
  }
}

/**
 * A root or home path, as the root-or-home reason means it: absolute or
 * `~`-relative, and not inside a temp root once normalized.
 */
function isRootOrHomeOperand(word: ShellWord): boolean {
  if (!/^[/~]/.test(word.text)) return false;
  const normal = normalize(word.text);
  return !TEMP_ROOTS.some((root) => normal.startsWith(root));
}

/**
 * The operands of every `rm` in the words. Empty when the words name no rm;
 * null when a word names rm but the parser resolves no rm command, so a
 * caller fails closed.
 */
function rmOperands(words: ShellWord[]): ShellWord[] | null {
  const rms = commandCandidates(words.filter((w) => !w.redirect)).filter(
    (cmd) => cmd.name === "rm",
  );
  if (rms.length === 0)
    return words.some((w) => w.text.replace(/^.*\//, "") === "rm") ? null : [];
  return rms.flatMap(({ args }) => {
    let optionsEnded = false;
    return args.filter((arg) => {
      if (!optionsEnded && arg.text === "--") {
        optionsEnded = true;
        return false;
      }
      return optionsEnded || !arg.text.startsWith("-");
    });
  });
}

/** git(1) options before the subcommand that take the next word as a value. */
const GIT_GLOBAL_VALUE_OPTIONS = [
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--config-env",
  "--attr-source",
  "--super-prefix",
];

/**
 * The words with the global options of the git that runs removed, so
 * `git -C dir reset --hard` reads as `git reset --hard` for the git patterns
 * and SAFE exceptions. Only git in command position (past wrappers) counts,
 * and the scan stops at its subcommand: an operand named `git` starts
 * nothing. Any other option before the subcommand (`--no-pager`,
 * `--git-dir=x`, an unknown one) goes alone: git refuses an option it does
 * not know, so dropping it can only add a match.
 */
function withoutGitGlobalOptions(words: ShellWord[]): ShellWord[] {
  const dropped = new Set<number>();
  for (const cmd of commandCandidates(words)) {
    if (cmd.name !== "git") continue;
    let i = words.length - cmd.args.length;
    while (i < words.length && words[i].text.startsWith("-")) {
      dropped.add(i);
      if (GIT_GLOBAL_VALUE_OPTIONS.includes(words[i].text)) dropped.add(++i);
      i++;
    }
  }
  return words.filter((_, i) => !dropped.has(i));
}

const DESTRUCTIVE_REASONS = {
  checkoutPaths:
    "git checkout -- discards uncommitted changes permanently. Use 'git stash' first.",
  checkoutRefPaths:
    "git checkout <ref> -- <path> overwrites working tree. Use 'git stash' first.",
  restore:
    "git restore discards uncommitted changes. Use 'git stash' or 'git diff' first.",
  restoreWorktree:
    "git restore --worktree/-W discards uncommitted changes permanently.",
  resetHard:
    "git reset --hard destroys uncommitted changes. Use 'git stash' first.",
  resetMerge: "git reset --merge can lose uncommitted changes.",
  clean:
    "git clean -f removes untracked files permanently. Review with 'git clean -n' first.",
  pushForce:
    "Force push can destroy remote history. Use --force-with-lease if necessary.",
  pushShortForce:
    "Force push (-f) can destroy remote history. Use --force-with-lease if necessary.",
  branchForceDelete:
    "git branch -D force-deletes without merge check. Use -d for safety.",
  rmRootOrHome:
    "rm -rf on root or home paths is EXTREMELY DANGEROUS. This command will NOT be executed.",
  rmCluster:
    "rm -rf is destructive and requires human approval. Tell the member what you want to delete and why.",
  rmSeparate:
    "rm with separate -r -f flags is destructive and requires human approval.",
  rmLong: "rm --recursive --force is destructive and requires human approval.",
  stashDrop:
    "git stash drop permanently deletes stashed changes. List stashes first.",
  stashClear: "git stash clear permanently deletes ALL stashed changes.",
};

/** The destructive reason of one git command, or null. */
function gitDestructiveReason(args: ShellWord[]): string | null {
  let i = 0;
  while (i < args.length && args[i].text.startsWith("-")) {
    if (GIT_GLOBAL_VALUE_OPTIONS.includes(args[i].text)) i++;
    i++;
  }
  const subcommand = args[i]?.text;
  const rest = args.slice(i + 1);
  if (subcommand === "stash") {
    if (rest[0]?.text === "drop") return DESTRUCTIVE_REASONS.stashDrop;
    if (rest[0]?.text === "clear") return DESTRUCTIVE_REASONS.stashClear;
    return null;
  }
  const grammar = subcommand ? GIT_GRAMMARS[subcommand] : undefined;
  if (!grammar) return null;
  const { some, sure, operands, paths } = gitOptions(rest, grammar);
  const any = (...names: string[]) => names.some((name) => some.has(name));
  switch (subcommand) {
    case "reset":
      if (any("--hard")) return DESTRUCTIVE_REASONS.resetHard;
      if (any("--merge")) return DESTRUCTIVE_REASONS.resetMerge;
      return null;
    case "clean":
      return any("-f", "--force") && !sure.has("-n") && !sure.has("--dry-run")
        ? DESTRUCTIVE_REASONS.clean
        : null;
    case "push":
      if (any("-f")) return DESTRUCTIVE_REASONS.pushShortForce;
      // --mirror force-updates and deletes remote refs.
      if (any("--force", "--mirror") || operands.some((o) => o.startsWith("+")))
        return DESTRUCTIVE_REASONS.pushForce;
      return null;
    case "branch":
      return any("-D") || (any("-d", "--delete") && any("-f", "--force"))
        ? DESTRUCTIVE_REASONS.branchForceDelete
        : null;
    case "switch":
      return any("-f", "--force", "--discard-changes")
        ? DESTRUCTIVE_REASONS.checkoutPaths
        : null;
    case "checkout": {
      if (any("-f", "--force")) return DESTRUCTIVE_REASONS.checkoutPaths;
      // A new branch keeps the working tree.
      if (any("-b", "-B", "--orphan")) return null;
      const pathspecs = [...paths, ...operands.filter(isPathspecOperand)];
      if (!pathspecs.length && !any("--pathspec-from-file")) return null;
      const refs = operands.filter((o) => !isPathspecOperand(o));
      return refs.length
        ? DESTRUCTIVE_REASONS.checkoutRefPaths
        : DESTRUCTIVE_REASONS.checkoutPaths;
    }
    case "restore":
      if (!rest.length) return null;
      if (any("-W", "--worktree")) return DESTRUCTIVE_REASONS.restoreWorktree;
      return sure.has("-S") || sure.has("--staged")
        ? null
        : DESTRUCTIVE_REASONS.restore;
  }
  return null;
}

/**
 * The destructive reason of one rm command, or null. rm reads its options
 * in any order before `--` (GNU getopt), long ones by any prefix, and none
 * takes a separate value. Recursive and forced together is destructive,
 * unless every operand is a temp path (isTempOperand).
 */
function rmDestructiveReason(
  rm: EffectiveCommand,
  words: ShellWord[],
  runsLn: boolean,
): string | null {
  const operands: ShellWord[] = [];
  let recursive = false;
  let force = false;
  let cluster = false;
  let longOnly = true;
  let endOfOptions = false;
  for (const word of rm.args) {
    if (word.redirect) continue;
    const text = word.text;
    if (endOfOptions || text === "-" || !text.startsWith("-")) {
      operands.push(word);
      continue;
    }
    if (text === "--") {
      endOfOptions = true;
      continue;
    }
    if (text.startsWith("--")) {
      const readings = longReadings(
        text.slice(2).split("=")[0],
        RM_LONG_OPTIONS,
      );
      if (readings.includes("recursive")) recursive = true;
      if (readings.includes("force")) force = true;
      continue;
    }
    const letters = text.slice(1);
    const r = /[rR]/.test(letters);
    const f = letters.includes("f");
    if (r || f) longOnly = false;
    if (r && f) cluster = true;
    recursive ||= r;
    force ||= f;
  }
  if (!recursive || !force) return null;
  if (
    !runByXargs(words, rm) &&
    operands.length > 0 &&
    operands.every((word) => isTempOperand(word, runsLn))
  )
    return null;
  const reason = operands.some(isRootOrHomeOperand)
    ? DESTRUCTIVE_REASONS.rmRootOrHome
    : cluster
      ? DESTRUCTIVE_REASONS.rmCluster
      : longOnly
        ? DESTRUCTIVE_REASONS.rmLong
        : DESTRUCTIVE_REASONS.rmSeparate;
  // A relative path is refused on purpose (task b5194917): the shell can
  // move between the check and the run.
  return operands.some(isRelativeOperand) ? withTempHint(reason) : reason;
}

function withTempHint(reason: string): string {
  return (
    `${reason} To remove your scratch in /tmp, write its absolute path, ` +
    `for example \`rm -rf /tmp/<folder>\`.`
  );
}

/**
 * The denial reason for one command, or null when it is safe or neutral.
 * git and rm are read by their options (gitDestructiveReason,
 * rmDestructiveReason) wherever the parser finds them as the command that
 * runs. The DESTRUCTIVE patterns still read the text, for a git or rm the
 * parser does not resolve as a command (behind a runner it does not know,
 * such as `uv run git reset --hard`).
 */
function destructiveReason(words: ShellWord[], runsLn: boolean): string | null {
  const plain = words.filter((word) => !word.redirect);
  const commands = commandCandidates(plain).filter((cmd) => !cmd.wrapper);
  const gits = commands.filter((cmd) => cmd.name === "git");
  const rms = commands.filter((cmd) => cmd.name === "rm");
  for (const git of gits) {
    const reason = gitDestructiveReason(git.args);
    if (reason) return reason;
  }
  for (const rm of rms) {
    const reason = rmDestructiveReason(rm, plain, runsLn);
    if (reason) return reason;
  }
  const text = normalizeAbsolutePaths(
    patternText(withoutGitGlobalOptions(plain)),
  );
  const operands = rmOperands(words);
  for (const [pattern, reason] of DESTRUCTIVE_PATTERNS) {
    if (!pattern.test(text)) continue;
    // The parsed command decides for its own kind.
    if (pattern.source.startsWith("git") ? gits.length : rms.length) continue;
    // `rm -rf /tmp/a ./src` is not a root or home deletion.
    if (
      pattern === RM_ROOT_OR_HOME &&
      operands !== null &&
      !operands.some(isRootOrHomeOperand)
    )
      continue;
    return operands?.some(isRelativeOperand) ? withTempHint(reason) : reason;
  }
  return null;
}

/** xargs stands before the command in the wrapper chain. */
function runByXargs(words: ShellWord[], cmd: EffectiveCommand): boolean {
  return words
    .slice(0, words.length - cmd.args.length - 1)
    .some((word) => word.text.replace(/^.*\//, "") === "xargs");
}

function isRelativeOperand(word: ShellWord): boolean {
  return !/^[/~$`]/.test(word.text);
}

function checkWritePaths(
  toolName: string,
  filePaths: string[],
  cwd: unknown,
  units: OfficeUnits,
): PolicyDecision {
  for (const filePath of filePaths) {
    const resolved = resolvePath(filePath, cwd);
    if (resolved === null) {
      if (isProtectedRelativeCandidate(filePath)) {
        return denyMissingCwd(toolName, filePath);
      }
      continue;
    }
    if (isAtOrBelowStateRoot(resolved)) {
      return deny(
        `BLOCKED by Isomux safety hooks\n\n` +
          `Reason: Writing to ~/.isomux/ is not allowed. This directory is managed by the Isomux server. ` +
          `Do not write there another way, such as through a shell command or a script.\n\n` +
          `${toolName} target: ${filePath}\n\n` +
          `If this operation is truly needed, ask the member for explicit ` +
          `permission and have them run the command manually.`,
      );
    }
    const systemd = protectedSystemdWrite(resolved, units);
    if (systemd !== null)
      return deny(
        `BLOCKED by Isomux safety hooks\n\n` +
          `Reason: ${protectedSystemdReason(systemd)}\n\n` +
          `${toolName} target: ${filePath}\n\n` +
          `If this change is truly needed, ask the member to make it.`,
      );
  }

  return allow();
}

function checkWriteEditSafety(
  toolName: string,
  toolInput: unknown,
  cwd: unknown,
  units: OfficeUnits,
): PolicyDecision {
  const filePaths = collectToolPaths(toolName, toolInput);
  if (filePaths === null)
    return denyUnverifiablePath(toolName, "the protected ~/.isomux/ directory");
  return checkWritePaths(toolName, filePaths, cwd, units);
}

function checkPatchSafety(
  toolName: string,
  patch: unknown,
  cwd: unknown,
  units: OfficeUnits,
): PolicyDecision {
  const filePaths = extractApplyPatchPaths(patch);
  if (filePaths === null)
    return denyUnverifiablePath(toolName, "the protected ~/.isomux/ directory");
  return checkWritePaths(toolName, filePaths, cwd, units);
}

function checkSensitiveFileRead(
  toolName: string,
  toolInput: unknown,
  cwd: unknown,
  codexHome: string | null | undefined,
): PolicyDecision {
  const filePaths = collectToolPaths(toolName, toolInput);
  if (filePaths === null)
    return denyUnverifiablePath(
      toolName,
      "the sensitive-file rules (.env, private keys, credentials)",
    );

  for (const filePath of filePaths) {
    if (isSensitiveFile(filePath, cwd, codexHome))
      return denySecretRead(filePath, toolName);
    if (namesForeignEnviron(filePath, cwd))
      return denyEnvironRead(filePath, toolName);
  }

  // A search tool reads every file below its root, which is the working
  // directory when no path is given.
  if (toolName.toLowerCase() === "grep") {
    const record = toolInput as Record<string, unknown>;
    const root =
      typeof record.path === "string" && record.path ? record.path : ".";
    const glob = typeof record.glob === "string" ? record.glob : "";
    const excluded = glob.startsWith("!") && glob.includes("secrets");
    if (!excluded && searchReachesSecretStore(root, cwd))
      return denyStoreSearch(root, toolName);
    if (searchReachesProc(root, cwd)) return denyProcSearch(root, toolName);
  }

  return allow();
}

// Provider-neutral routing. Adapters translate engine tool names to these
// action kinds; the core owns which policy checks each kind runs.
export function evaluateProposedAction(
  action: ProposedAction,
  context: PolicyContext = {},
): PolicyDecision {
  if (context.confine) {
    const confined = checkConfinedAction(action, context.confine);
    if (confined.decision === "deny") return confined;
  }
  const shell = agentShell(context);
  switch (action.kind) {
    case "shell":
      return checkBashSafety(
        action.command,
        context.cwd,
        context.codexHome,
        shell,
      );
    case "read-files":
      return checkSensitiveFileRead(
        action.toolName,
        action.input,
        context.cwd,
        context.codexHome,
      );
    case "write-files":
      return checkWriteEditSafety(
        action.toolName,
        action.input,
        context.cwd,
        shell.units,
      );
    case "read-and-write-files": {
      const writeDecision = checkWriteEditSafety(
        action.toolName,
        action.input,
        context.cwd,
        shell.units,
      );
      return writeDecision.decision === "deny"
        ? writeDecision
        : checkSensitiveFileRead(
            action.toolName,
            action.input,
            context.cwd,
            context.codexHome,
          );
    }
    case "patch-files":
      return checkPatchSafety(
        action.toolName,
        action.patch,
        context.cwd,
        shell.units,
      );
    case "uncovered-tool":
      return allow();
  }
}
