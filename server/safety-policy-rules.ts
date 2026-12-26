/**
 * The safety rules by area: secrets, process environments,
 * outbound tunnels, the admin socket, process kills, systemd units, and
 * destructive git and rm.
 */

import { lstatSync, realpathSync } from "fs";
import { homedir } from "os";
import { basename, join, normalize } from "path";
import {
  codexLoginFile,
  isBackendCredentialPath,
} from "./backend-credential-paths.ts";
import {
  isCredentialStorePath,
  realOrNearest,
} from "./credential-store-paths.ts";
import { fixedUnitEntries, isProtectedUnitEntry } from "./office-units.ts";
import {
  GIT_GRAMMARS,
  gitOptions,
  isPathspecOperand,
  RM_LONG_OPTIONS,
} from "./git-options.ts";
import { longReadings } from "./getopt.ts";
import { COMMAND_KEYWORDS, programName, WRAPPERS } from "./shell-wrappers.ts";
import {
  deny,
  denyMessage,
  isAtOrBelow,
  type OfficeUnits,
  type PolicyDecision,
  resolvePath,
} from "./safety-policy-core.ts";
import {
  type EffectiveCommand,
  memoized,
  type ShellWord,
} from "./safety-policy-words.ts";
import { expandBraces, stripHeredocBodies } from "./safety-policy-scan.ts";
import { parseCommands } from "./safety-policy-shell.ts";
import { commandCandidates } from "./safety-policy-wrappers.ts";
import { hasGlob, segmentMayBe } from "./safety-policy-state-glob.ts";
import { withoutBrackets } from "./safety-policy-glob.ts";
import {
  commandReads,
  COPY_VALUE_FLAGS,
  copyOperands,
} from "./safety-policy-programs.ts";
import { curlValues } from "./safety-policy-curl.ts";
import {
  collectCommands,
  commandLines,
  withNamesExpanded,
} from "./safety-policy-payloads.ts";
import { GIT_GLOBAL_VALUE_OPTIONS } from "./safety-policy-unlisted.ts";
import { namedRead } from "./safety-policy-diff-grep.ts";
import { READER_GRAMMAR, readerPathOperands } from "./safety-policy-readers.ts";
import { recursiveSearches } from "./safety-policy-store-search.ts";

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

/** The first sensitive file a bash line would read, or null.
 *
 *  Every input redirection on the line is a read, whatever holds it: a
 *  command, a group, a loop, `exec`, or `$(< f)`. The commands come from
 *  collectCommands(), the same resolution the process-kill guard uses, so a
 *  reader hidden behind a wrapper (`sudo cat .env`), an assignment prefix
 *  (`X=1 cat .env`), a substitution inside double quotes
 *  (`echo "$(cat .env)"`) or a `bash -c` payload is still seen. */
export function bashSensitiveReadTarget(
  command: string,
  cwd: unknown,
  isSensitive: SensitiveFiles,
): string | null {
  for (const line of commandLines(command))
    for (const words of parseCommands(stripHeredocBodies(line), true))
      for (const word of words)
        if (word.redirect === "input" && isSensitive(word.text, cwd))
          return word.text;
  for (const cmd of collectCommands(command, true)) {
    const read = commandReadFiles(cmd, cwd);
    for (const path of read.paths) if (isSensitive(path, read.cwd)) return path;
  }
  return null;
}

/** The files one command reads by its words, and the folder their relative
 *  names start in: cwd, or the one git -C gives. */
export function commandReadFiles(
  cmd: EffectiveCommand,
  cwd: unknown,
): { paths: string[]; cwd: unknown } {
  if (Object.hasOwn(COPY_VALUE_FLAGS, cmd.name))
    return { paths: copyOperands(cmd).sources.map((word) => word.text), cwd };
  // namedRead reads no program that commandReads does.
  const read = namedRead(cmd, cwd);
  if (read) return { paths: read.paths, cwd: read.cwd };
  const grammar = Object.hasOwn(READER_GRAMMAR, cmd.name)
    ? READER_GRAMMAR[cmd.name]
    : null;
  return {
    paths: [
      ...commandReads(cmd),
      ...(grammar ? readerPathOperands(cmd.args, grammar) : []),
    ],
    cwd,
  };
}

/** The refusal of a bash line that reads a sensitive file. */
export function denyBashSecretRead(
  target: string,
  command: string,
): PolicyDecision {
  return denyMessage(
    `"${basename(target)}" may contain secrets. Agents are not allowed ` +
      `to read sensitive files (.env, private keys, credentials, etc.). ` +
      `If you need a value from this file, ask the member to provide it.`,
    command,
    "none",
  );
}

/** The root of the first recursive search under /proc or at /, or null. */
export function bashProcSearchRoot(
  command: string,
  cwd: unknown,
): string | null {
  for (const search of recursiveSearches(command, cwd))
    for (const root of search.roots)
      if (searchReachesProc(root, search.cwd)) return root;
  return null;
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
// Its mark in the text: a * beside it is not a **.
const UNKNOWN = "\0";
// Only a whole ** stands for any number of segments; the expansions beside it
// can be empty. (**.json and $a$b are one segment.)
const ANY_DEPTH = /^\0*\*{2,}\0*$/;
export const ENVIRON_REASON =
  `Another process's environment can hold other agents' office tokens ` +
  `and secrets. Read your own at /proc/self/environ.`;
const PROC_SEARCH_REASON =
  `A recursive search of / or /proc reads other processes' environments, ` +
  `which can hold other agents' office tokens and secrets.`;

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
  if (on === "own")
    return [...OWN_PROCESS].some((name) => segmentMayBe(segment, name));
  return segmentMayBe(segment, on);
}

function reachesForeignEnviron(segments: string[]): boolean {
  let states = new Set<EnvironState>(["start"]);
  for (const segment of segments) {
    const next = new Set<EnvironState>();
    if (ANY_DEPTH.test(segment)) {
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
          if (segmentTakes(segment.replaceAll(UNKNOWN, "*"), edge.on))
            next.add(edge.to);
    }
    states = next;
    if (states.size === 0) return false;
  }
  return states.has("found");
}

/** True when a word could name another process's environment file. */
export function namesForeignEnviron(word: string, cwd: unknown): boolean {
  const text = word
    .replace(OWN_PID_VARIABLE, "self")
    .replace(OTHER_EXPANSION, UNKNOWN);
  // Too many words to list: the braces can hold part of one segment, or a /.
  const words =
    expandBraces(text) ??
    ["*", "*/**/*"].map((any) => text.replace(/\{.*\}/s, any));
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
export function bashForeignEnvironWord(
  command: string,
  cwd: unknown,
): string | null {
  for (const line of commandLines(command)) {
    const stripped = stripHeredocBodies(line);
    // Also with each name the line sets expanded.
    for (const words of withNamesExpanded(
      stripped,
      parseCommands(stripped, true),
    ))
      for (const { text, redirect } of words) {
        if (redirect === "string") continue;
        const parts = [text];
        const eq = text.indexOf("=");
        if (eq !== -1) parts.push(text.slice(eq + 1));
        const slash = text.indexOf("/");
        if (/^-[^-]/.test(text) && slash !== -1) parts.push(text.slice(slash));
        if (parts.some((part) => namesForeignEnviron(part, cwd))) return text;
      }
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

export function bashPrintsEnvironments(command: string): boolean {
  return collectCommands(command).some(
    (cmd) => cmd.name === "ps" && psPrintsEnvironment(cmd.args),
  );
}

// A recursive search under /proc reads every environ below it, and one at /
// reaches /proc. grep -R follows /proc/self/root back to /, so /proc/self is
// no exception, and an exclusion does not help.
export function searchReachesProc(root: string, cwd: unknown): boolean {
  const resolved = resolvePath(root, cwd);
  return (
    resolved !== null && (resolved === "/" || isAtOrBelow(resolved, "/proc"))
  );
}

export function denyEnvironRead(target: string, tool: string): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: ${ENVIRON_REASON}\n\n` +
      `${tool} target: ${target}`,
  );
}

export function denyProcSearch(target: string, tool: string): PolicyDecision {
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
export function checkOutboundTunnel(command: string): TunnelMatch | null {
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
    const pkg = programName(packageName(args[i].text));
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
export function usesAdminSocket(command: string): boolean {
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

export function isSensitiveFile(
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

/** isSensitiveFile for one line, which looks at each path once per folder:
 *  the raw pass and the walk (safety-policy-read-flow.ts) judge the same
 *  paths, and each look asks the disk for symlinks. */
export type SensitiveFiles = (path: string, folder: unknown) => boolean;

export function sensitiveFiles(
  codexHome: string | null | undefined,
): SensitiveFiles {
  const known = new Map<string, boolean>();
  return (path, folder) =>
    memoized(
      known,
      `${/^[/~]/.test(path) ? "" : String(folder)}\0${path}`,
      () => isSensitiveFile(path, folder, codexHome),
    );
}

export function denySecretRead(target: string, tool: string): PolicyDecision {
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
// alone; the name-matching forms are blocked, and so are the kills that reach
// every process of the user (checkKillTargets).
/** Commands that select their victims by name/pattern rather than by PID */
const PATTERN_KILL_COMMANDS = ["pkill", "killall", "killall5"];

/** Commands that turn a name into PIDs, laundering a pattern kill */
const NAME_LOOKUP_COMMANDS = ["pgrep", "pidof"];

export function isWrapperName(name: string): boolean {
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

const KILL_EVERY_PROCESS_REASON =
  "The target -1 is every process of this user, the office and all agents " +
  "included. Target what you started instead: by port or PID.";
const KILL_GROUP_REASON =
  "Without `--` before it, `kill` can read a process group as -1: every " +
  "process of this user, the office and all agents included. " +
  "Use `kill -KILL -- -<pid>`.";

/** A literal PID, a `%1` job spec, or `$$`/`$!` - a target already in hand. */
const LITERAL_PID = /^(?:\d+|%\d*|\$\$|\$!)$/;
/** The same, or the process group of a literal PID. */
const LITERAL_TARGET = /^-?(?:\d+|%\d*|\$\$|\$!)$/;
/** -1 as a target, in the spellings strtol reads as -1. */
const EVERY_PROCESS = /^\s*-0*1\s*$/;
const KNOWN_GROUP = /^-\d+$/;
/** Linux signal numbers end at 64; a larger number is a process group. */
const LAST_SIGNAL = 64;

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

/** A target of a kill. `ended`: a `--` comes before it. */
type KillTarget = { text: string; ended: boolean };

/**
 * The targets in a kill's words, over the grammars of the shells' own kill,
 * procps, util-linux and busybox. Until a signal is given, a dash word is the
 * signal, also after a PID (procps); later ones are process groups. -1 after
 * a PID is a target: only procps reads it as a signal. A dash and an unknown
 * value with no signal before it reads as the signal, so `env kill -$pid`
 * is not seen: `xargs kill -$SIG` has the same shape.
 */
function killTargets(args: ShellWord[]): KillTarget[] {
  const targets: KillTarget[] = [];
  let signalled = false;
  let ended = false;
  for (let i = 0; i < args.length; i++) {
    const { text, redirect } = args[i];
    if (redirect) continue;
    if (ended || !text.startsWith("-")) {
      targets.push({ text, ended });
      continue;
    }
    if (text === "--") {
      ended = true;
      continue;
    }
    if (/^(?:-[lL]|--list(?:=.*)?|--table)$/.test(text)) {
      if (targets.length === 0) return []; // names signals, sends none
      continue;
    }
    if (text === "-s" || text === "-n" || text === "--signal") {
      signalled = true;
      i++;
      continue;
    }
    if (text.startsWith("--")) {
      if (text.startsWith("--signal=")) signalled = true;
      continue;
    }
    if (/^-[A-Za-z]$/.test(text)) continue; // another option
    const number = KNOWN_GROUP.test(text) ? Number(text.slice(1)) : null;
    const mayBeSignal =
      number === null ||
      (number <= LAST_SIGNAL && !(number === 1 && targets.length > 0));
    if (mayBeSignal && !signalled) signalled = true;
    else targets.push({ text, ended });
  }
  return targets;
}

/**
 * A kill whose every target is a literal PID, process group or job spec
 * already names it, so an unrelated process lookup elsewhere in the line does
 * not make it a name match. `kill` with no targets (`… | xargs kill`,
 * `kill $(pgrep …)`) is taking them from somewhere else and does not qualify.
 */
function killsOnlyLiteralPids(cmd: EffectiveCommand): boolean {
  const targets = killTargets(cmd.args);
  return (
    targets.length > 0 && targets.every(({ text }) => LITERAL_TARGET.test(text))
  );
}

/**
 * A kill that reaches every process of the user (task 078d2ae8): the target
 * -1, or a process group with no `--` before it. procps /usr/bin/kill reads
 * only the first digit of such a group, so -1234 becomes -1. The shell's own
 * kill reads it right, so it passes there.
 */
function checkKillTargets(commands: EffectiveCommand[]): string | null {
  const kills = commands
    .filter((cmd) => cmd.name === "kill")
    .map((cmd) => ({
      targets: killTargets(cmd.args),
      external: cmd.child === true || cmd.folder !== undefined,
    }));
  if (
    kills.some(({ targets }) =>
      targets.some(({ text }) => EVERY_PROCESS.test(text)),
    )
  )
    return KILL_EVERY_PROCESS_REASON;
  const groups = kills
    .filter(({ external }) => external)
    .flatMap(({ targets }) =>
      targets.filter(({ text, ended }) => !ended && text.startsWith("-")),
    );
  if (groups.some(({ text }) => KNOWN_GROUP.test(text)))
    return KILL_GROUP_REASON;
  // The number is unknown (a reference, a command's output, the replace
  // string of xargs); the missing `--` is not.
  if (groups.some(({ text }) => !KNOWN_GROUP.test(text)))
    return KILL_GROUP_REASON;
  return null;
}

/** Returns a denial reason, or null if the command kills nothing by name and
 *  no kill in it reaches every process of the user. */
export function checkProcessKill(command: string): string | null {
  const commands = collectCommands(command);
  const targets = checkKillTargets(commands);
  if (targets) return targets;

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
export function protectedSystemdWrite(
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

export function protectedSystemdReason(kind: ProtectedSystemdWrite): string {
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
export function systemctlReason(
  command: string,
  units: OfficeUnits,
): string | null {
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

/** False for a segment of only wildcards (*, ?, a bracket): it can be every
 *  name. */
function pinsName(segment: string): boolean {
  return /[^*?]/.test(withoutBrackets(segment));
}

/**
 * True when the text of a glob names a unit entry anywhere: 4 characters in a
 * row that are no wildcard. `*b.service` does; `*.*`, `i*`
 * and `*.d` can be isomux.service or its drop-in folder only by chance.
 */
function pinsUnitEntry(segment: string): boolean {
  return withoutBrackets(segment)
    .split(/[*?]/)
    .some((run) => run.length >= 4);
}

/**
 * The directories whose systemd/ the user manager reads units and its own
 * environment from (systemd.unit(5) user search path), and those it reads
 * environment.d from (environment.d(5)). The user manager runs in the OS
 * user's home; the shell's home counts too. A folder of the user counts by
 * its real path too: ~/.config can be a link to a dotfiles folder. The XDG
 * variables are read at each call.
 */
function systemdBases(home: string): { unit: string[]; environment: string[] } {
  const env = process.env;
  const absolute = (...values: (string | undefined)[]): string[] =>
    values
      .flatMap((value) => (value ?? "").split(":"))
      .filter((value) => value.startsWith("/"))
      .map((value) => normalize(value).replace(/\/+$/, "") || "/");
  const homes = [...new Set([home, homedir()])];
  const withReal = (paths: string[]): string[] => [
    ...new Set(paths.flatMap((path) => [path, realOrNearest(path)])),
  ];
  const configHomes = withReal([
    ...homes.map((one) => join(one, ".config")),
    ...absolute(env.XDG_CONFIG_HOME),
  ]);
  const dataHomes = withReal([
    ...homes.map((one) => join(one, ".local/share")),
    ...absolute(env.XDG_DATA_HOME),
  ]);
  const runtime = [
    ...(process.getuid ? [`/run/user/${process.getuid()}`] : []),
    ...absolute(env.XDG_RUNTIME_DIR),
  ];
  const system = ["/etc", "/run", "/usr/local/lib", "/usr/lib", "/lib"];
  return {
    unit: [
      ...configHomes,
      ...dataHomes,
      ...runtime,
      ...absolute(env.XDG_CONFIG_DIRS || "/etc/xdg"),
      ...absolute(env.XDG_DATA_DIRS || "/usr/local/share:/usr/share"),
      ...system,
    ],
    environment: [...configHomes, ...system],
  };
}

/**
 * True when a glob segment can match a name isProtectedUnitEntry takes. An
 * app unit has any name between the prefix and the suffix, so there only the
 * text before the first glob character and after the last one is read.
 */
function globMayBeUnitEntry(segment: string, units: OfficeUnits): boolean {
  // An expansion or a brace the check did not resolve can hold any text.
  if (/[$`{}]/.test(segment)) return true;
  if (fixedUnitEntries(units).some((name) => segmentMayBe(segment, name)))
    return true;
  const text = segment.toLowerCase();
  const prefix = units.appPrefix.toLowerCase();
  const head = text.slice(0, text.search(/[*?[]/));
  const tail = text.slice(text.search(/[^*?\]]*$/));
  return (
    (head.startsWith(prefix) || prefix.startsWith(head)) &&
    [".service", ".service.d"].some(
      (suffix) => tail.endsWith(suffix) || suffix.endsWith(tail),
    )
  );
}

/**
 * protectedSystemdWrite for a glob path: the kind of some path it can match.
 * protectedSystemdWrite matches these names at any depth. There a glob must
 * name one of them: `systemd`, `user.conf` or `user.conf.d` in full, or an
 * office unit by its text (pinsUnitEntry). Else `*.*` in any folder would be
 * environment.d (task 7db17d4a) and ** any unit (task 6d7763ff). Below a
 * directory the user manager reads (systemdBases), every glob counts, ** too
 * (task ef364f13); only a glob of wildcards alone directly in it does not
 * count as environment.d. Below a folder named systemd, a glob in the unit
 * entry slot counts whatever its text, since it can match a link to an office
 * unit (default.target.wants/).
 */
export function globSystemdWrite(
  pattern: string,
  units: OfficeUnits,
  home: string,
): ProtectedSystemdWrite | null {
  type Slot = (segment: string) => boolean;
  const name =
    (...names: string[]): Slot =>
    (segment) =>
      names.some((one) => segmentMayBe(segment, one));
  const unitShape = (globFits: Slot): [ProtectedSystemdWrite, Slot[]] => [
    "unit",
    [
      name("systemd"),
      name(...UNIT_DIR_NAMES),
      (segment) =>
        hasGlob(segment)
          ? globFits(segment)
          : isProtectedUnitEntry(segment, units),
    ],
  ];
  const environmentConf: [ProtectedSystemdWrite, Slot[]] = [
    "environment",
    [name("systemd"), name("user.conf", "user.conf.d")],
  ];
  const anyEntry = unitShape(() => true);
  // Each shape with the segments that name it, by slot. `user` and
  // `generator` are ordinary folder names, so a unit folder names nothing;
  // the loop below takes a folder named systemd.
  // protectedSystemdWrite takes an environment.d written in full.
  const inFull: Slot = (segment) => !hasGlob(segment);
  const shapes: [ProtectedSystemdWrite, Slot[], Slot[]][] = [
    [...environmentConf, [inFull, inFull]],
    [
      ...unitShape((segment) => globMayBeUnitEntry(segment, units)),
      [
        () => false,
        () => false,
        (segment) => inFull(segment) || pinsUnitEntry(segment),
      ],
    ],
  ];
  const matches = (parts: string[], slots: Slot[], pins: Slot[]): boolean => {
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
          next.add(`${at + 1}:${pinned || pins[at](part) ? "p" : ""}`);
      }
      states = next;
    }
    return states.has(`${slots.length}:p`);
  };
  // From the root: each slot must match, a pin is not needed.
  const matchesFromRoot = (parts: string[], slots: Slot[]): boolean => {
    let states = new Set<number>([0]);
    for (const part of parts) {
      const next = new Set<number>();
      for (const at of states) {
        if (at === slots.length) next.add(at);
        else if (part.includes("**"))
          for (let k = at; k <= slots.length; k++) next.add(k);
        else if (slots[at](part)) next.add(at + 1);
      }
      states = next;
    }
    return states.has(slots.length);
  };
  const bases = systemdBases(home);
  const below = (base: string, rest: Slot[]): Slot[] => [
    ...base
      .split("/")
      .filter(Boolean)
      .map((segment) => name(segment)),
    ...rest,
  ];
  const environmentFolder = name("environment.d");
  const anchored: [ProtectedSystemdWrite, Slot[]][] = [
    // A file in environment.d. The directory itself counts only where the
    // text of the glob names it: `touch ~/.config/*` passes.
    ...bases.environment.flatMap((base) =>
      [
        [environmentFolder, () => true],
        [(segment: string) => pinsName(segment) && environmentFolder(segment)],
      ].map((slots): [ProtectedSystemdWrite, Slot[]] => [
        "environment",
        below(base, slots),
      ]),
    ),
    ...bases.unit.flatMap((base) =>
      [environmentConf, anyEntry].map(
        ([kind, slots]): [ProtectedSystemdWrite, Slot[]] => [
          kind,
          below(base, slots),
        ],
      ),
    ),
  ];
  for (const candidate of new Set([pattern, realOrNearest(pattern)])) {
    const parts = candidate.split("/").filter(Boolean);
    for (const [kind, slots, pins] of shapes)
      if (matches(parts, slots, pins)) return kind;
    if (
      parts.some(
        (part, i) =>
          part === "systemd" && matchesFromRoot(parts.slice(i), anyEntry[1]),
      )
    )
      return "unit";
    for (const [kind, slots] of anchored)
      if (matchesFromRoot(parts, slots)) return kind;
  }
  return null;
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
      if (
        any("--force", "--mirror") ||
        [...operands, ...paths].some((o) => o.startsWith("+"))
      )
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
  byXargs: boolean,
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
    !byXargs &&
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
export function destructiveReason(
  words: ShellWord[],
  runsLn: boolean,
  // The words are a run xargs makes (takeXargsRuns): xargs stands before
  // its command, out of the words.
  byXargs = false,
): string | null {
  const plain = words.filter((word) => !word.redirect);
  const commands = commandCandidates(plain).filter((cmd) => !cmd.wrapper);
  const gits = commands.filter((cmd) => cmd.name === "git");
  const rms = commands.filter((cmd) => cmd.name === "rm");
  for (const git of gits) {
    const reason = gitDestructiveReason(git.args);
    if (reason) return reason;
  }
  for (const rm of rms) {
    const reason = rmDestructiveReason(rm, plain, runsLn, byXargs);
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
