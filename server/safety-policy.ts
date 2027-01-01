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
 *   6. Process safety - block killing processes by name pattern (pkill/killall),
 *      and a kill that reaches every process of the user (kill -1)
 *   7. Admin socket - block using admin.sock, which mints owner sign-in links
 *   8. Process environments - block reads of another process's environment
 *
 * Read operations on ~/.isomux/ are always allowed (agents need discovery/logs).
 *
 * Scope: the policy stops mistakes of honest agents. It is not a boundary
 * against a determined attacker (docs/security-audit.md, section 6.3). Routes
 * it closes stay closed, also the eval and `bash -c` payloads it reads today,
 * and the write targets it reads stay strict: a line whose own words it
 * misreads as safe is a bug. It does not chase new routes that hide a write
 * inside eval, a shell, or the code or argv of an interpreter (perl -e,
 * python -c, awk). Do not file such a route as a gap.
 */

import { claudeToolsForStop, stopHasPack } from "../shared/agent-access.ts";
import { lstatSync, realpathSync } from "fs";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "path";
import {
  agentShell,
  allow,
  deny,
  type FolderConfinement,
  isAtOrBelowStateRoot,
  type OfficeUnits,
  type PolicyContext,
  type PolicyDecision,
  type ProposedAction,
  resolvePath,
  searchReachesSecretStore,
} from "./safety-policy-core.ts";
import { extractApplyPatchPaths } from "./safety-policy-programs.ts";
import {
  denyEnvironRead,
  denyProcSearch,
  denySecretRead,
  isSensitiveFile,
  namesForeignEnviron,
  protectedSystemdReason,
  protectedSystemdWrite,
  searchReachesProc,
} from "./safety-policy-rules.ts";
import {
  denyStoreSearch,
  globsExcludeStore,
} from "./safety-policy-store-search.ts";
import {
  denyMissingCwd,
  isProtectedRelativeCandidate,
} from "./safety-policy-write-targets.ts";
import { checkBashSafety, denyUnverifiablePath } from "./safety-policy-bash.ts";
export {
  CHECK_FAILED,
  STATE_PATH_EXCLUSIONS,
  STATE_PATH_VARIABLES,
} from "./safety-policy-core.ts";
export type {
  FolderConfinement,
  PolicyContext,
  PolicyDecision,
  ProposedAction,
} from "./safety-policy-core.ts";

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
  // OpenCode lists read at chat and office too (stop-rules.ts, LISTED_READ):
  // "use the tools you have" would send the model back to it.
  if (!listed && toolName === "read" && confine.folder === null)
    return deny("This agent cannot open files. Answer without them.");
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
    // Its glob counts from the folder it searches.
    const excluded = globsExcludeStore([glob], ".", resolvePath(root, cwd));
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
