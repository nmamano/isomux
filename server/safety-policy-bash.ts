/**
 * The Bash check: where each command of a line writes, in which directory,
 * and which rule denies it.
 */

import { lstatSync, statSync } from "fs";
import { basename, dirname, isAbsolute, normalize } from "path";
import {
  COMMAND_KEYWORDS,
  programName,
  SHELL_COMMANDS,
  WRAPPERS,
} from "./shell-wrappers.ts";
import { sedScriptEffects } from "./sed-script.ts";
import { DASH_COMMANDS, writerVariables } from "./safety-policy-writers.ts";
import {
  knownFlag,
  laterOptions,
  READER_OPTION_VARIABLES,
  unlistedEndMarker,
  inShellFolder,
  lineCalls,
  denyTeeOutput,
  unreadTeeOutput,
} from "./safety-policy-unlisted.ts";
import { denyRemotePath, unreadRemotePaths } from "./safety-policy-remote.ts";
import {
  linePositional,
  positionalFields,
  shellLinePositional,
} from "./safety-policy-positional.ts";
import {
  containerRefusal,
  mountOpenTargets,
  mountTargets,
} from "./safety-policy-mounts.ts";
import {
  gitApplyUnsafe,
  patchRefusal,
  sqliteDatabaseWord,
  sqliteRefusal,
} from "./safety-policy-scripted.ts";
import {
  type AgentShell,
  allow,
  deny,
  denyMessage,
  denyPastCap,
  isAtOrBelowStateRoot,
  policyCwd,
  type PolicyDecision,
  resolvePath,
} from "./safety-policy-core.ts";
import {
  ASSIGNMENT,
  commandCandidates,
  type EffectiveCommand,
  type FindBudget,
  lineFunctions,
  memo,
  setEvaluationMemo,
  parseCommands,
  type ShellSyntax,
  type ShellWord,
  stripHeredocBodies,
  TooDeep,
  type Variables,
} from "./safety-policy-shell.ts";
import {
  BLOCK_PARTS,
  childVariables,
  collectVariables,
  DIRECTORY_COMMANDS,
  expandTilde,
  expandVariables,
  unreadName,
  expandWord,
  expandWordBraces,
  globMayReachStateRoot,
  holdsStateRoot,
  hasGlob,
  ifsCandidates,
  leadingGlob,
  startsWithGlob,
  lineMayMove,
  lineMove,
  LOOP_KEYWORDS,
  mayBeDotSegment,
  mayNameIsomuxSegment,
  namesIsomuxSegment,
  PAYLOAD_READ_CAP,
  PAYLOAD_TEXT_CAP,
  seededVariables,
  splitFields,
  VARIABLE_VALUE_CAP,
} from "./safety-policy-expansion.ts";
import {
  codeOption,
  denyUnreadValue,
  dynamicDirectoryTarget,
  FILE_WRITE_VARIABLES,
  fileWriteValues,
  optionPlace,
  passedAssignments,
  readOnlyWords,
  rsyncDestinationWrites,
  optionLayout,
  remoteHostName,
  sedHoledWords,
  sedScript,
  sedScriptWords,
  strayHoledWord,
  unlistedGraph,
  unlistedReadOnce,
  wrapperOwnEnd,
  writesFromWords,
  unlistedWriter,
  writeTargets,
} from "./safety-policy-programs.ts";
import {
  literalTilde,
  quotedThroughout,
  quotedWord,
} from "./safety-policy-quoting.ts";
import {
  runnerCode,
  runnerOperands,
  screenCode,
  singleQuoted,
} from "./safety-policy-runners.ts";
import {
  collectCommands,
  commandLines,
  commandPayloads,
  findBudget,
  findRunsPastCap,
  gitUnreadSetting,
  callVariables,
  linePayloads,
  callsMove,
  shellDataMoves,
  literal,
  POSIX_SHELLS,
  shellDataStart,
  shellFirstOperandFixed,
  shellInvocation,
  shellInvocations,
  takeFindRuns,
  takeXargsRuns,
  xargsRunLists,
  valuesSetOnLine,
  withNamesExpanded,
} from "./safety-policy-payloads.ts";
import {
  bashForeignEnvironWord,
  bashPrintsEnvironments,
  bashProcSearchRoot,
  bashSensitiveReadTarget,
  bashStoreSearchRoot,
  checkOutboundTunnel,
  checkProcessKill,
  denyProcSearch,
  denyStoreSearch,
  destructiveReason,
  ENVIRON_REASON,
  globSystemdWrite,
  isWrapperName,
  protectedSystemdReason,
  protectedSystemdWrite,
  systemctlReason,
  usesAdminSocket,
} from "./safety-policy-rules.ts";

export function isProtectedRelativeCandidate(filePath: string): boolean {
  if (isAbsolute(filePath) || filePath.startsWith("~/") || filePath === "~") {
    return false;
  }
  return normalize(filePath)
    .split("/")
    .some((segment) => segment === ".isomux");
}

/** writer: the command that writes to the target, when it is one of its
 *  words (not a redirect). */
export function denyMissingCwd(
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

export function denyUnverifiablePath(
  toolName: string,
  rule: string,
): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: Isomux could not tell which file ${toolName} would touch, so it could not check ` +
      `it against ${rule}. Guarded tools are denied rather than waved through when their input ` +
      `shape isn't recognized.\n\n` +
      `Tell the member which tool and which input fields hit this, so the guard can be updated.`,
  );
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

/** Commands whose words are code: an unknown word there may run anything.
 *  The commands whose writes the hook reads from their words are
 *  writesFromWords. */
const CODE_COMMANDS = [...SHELL_COMMANDS, "eval"];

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

/** The index of the first word after the assignments that start a simple
 *  command. bash does not split those assignments. A quoted value keeps
 *  the word an assignment (X="$v"); a quoted name does not ("X=1"). */
function commandStart(words: ShellWord[]): number {
  let first = 0;
  const assignment = (word: ShellWord) =>
    word.quoted
      ? word.raw !== undefined && ASSIGNMENT.test(word.raw)
      : ASSIGNMENT.test(word.text);
  while (first < words.length && assignment(words[first])) first++;
  return first;
}

/** A word the hook cannot read, in a command that may write or run what
 *  it names. The reason is the same for each word, so a caller can compare
 *  it; the word line names the word as written and its command. */
function denyUnknownWord(word: ShellWord, command: string): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: Isomux could not read a word of this command: it holds command output or a value Isomux does not know, and the command may read it as an option, a file to write or a command to run.\n\n` +
      `Bash word: ${word.raw ?? word.text} (in \`${command}\`)\n\n` +
      `Tell the member which word Isomux could not read, and write it as a literal.`,
  );
}

/** How a refused unknown word passes, when one change in how it is
 *  written makes it read only (dropReadWords): `fixed` is the word as
 *  rewritten. pattern: the word is a glob bash expands. */
type Advice =
  | { kind: "quote" | "dash"; fixed: string; pattern: boolean }
  | {
      /** The later options move before the word, and the end of options
       *  goes right before it (laterOptions). */
      kind: "move";
      moved: ShellWord[];
      marker: string;
      pattern: boolean;
      name?: true;
    }
  | {
      kind: "lead" | "value";
      pattern: boolean;
      option?: string;
      /** A git name (a branch, a commit): ./ or -- makes it a path. */
      name?: true;
    }
  | {
      kind: "join";
      fixed: string;
      option: ShellWord;
      operand: string;
      pattern: boolean;
    };

/** How the command may read a word as an option, and the fix: -- before
 *  it, the later options moved before it and the end of options after
 *  them, the pattern quoted (an option's value), the value of curl's --url,
 *  ./ before it, or known text first (no rewrite). Worst last. */
const OPTION_FIXES = [
  "dash",
  "move",
  "pattern",
  "url",
  "dot",
  "join",
  "lead",
  "value",
] as const;
type OptionFix = (typeof OPTION_FIXES)[number];
type Reading = "read" | "quote" | OptionFix;

/** Why an unknown word whose value may start with - is refused. */
const DASH_REASON = `Reason: Isomux could not read a word of this command, and its value may start with -, so the command may read it as an option that writes a file.`;
/** Why a glob is refused where its matches may start with -. */
const GLOB_REASON = `Reason: Bash replaces this word with the names of the files it matches, and the command may read a name that starts with - as an option that writes a file.`;
/** Why a word bash can split is refused. */
const SPLIT_REASON = `Reason: Bash can split a value in this word into more words, and the command may read one as an option or a file to write.`;

/** A refusal of a word with a fix, for the rounds that check the fixed
 *  line (checkBashSafety): the line rewritten, and the refusal that shows
 *  it. */
type LineFix = {
  line: string;
  shown: (line: string, second?: string) => string;
  /** A second way to write the line, shown after the first when the check
   *  allows it too: the word as an operand after --, where the first joins
   *  it to the option before it. */
  second?: string;
};
const lineFixes = new WeakMap<PolicyDecision, LineFix>();

/** The word line of a refusal: the word as written and its command. */
function wordLine(word: ShellWord, command: string): string {
  return `Bash word: ${word.raw ?? word.text} (in \`${command}\`)`;
}

/** A word that one change in how it is written makes pass: in double
 *  quotes (task 8a808f7d), after --, with ./ first, or as curl's --url
 *  value (tasks 19bcd751, fbfeac7f). With `line`, the line rewritten that
 *  way, which checkBashSafety shows once the check allows it; without, the
 *  word rewritten. */
function denyFixableWord(
  word: ShellWord,
  command: string,
  advice: Extract<Advice, { fixed: string }>,
  line: string | null,
): PolicyDecision {
  const reason =
    advice.kind === "quote"
      ? SPLIT_REASON
      : advice.pattern
        ? GLOB_REASON
        : DASH_REASON;
  const head = `BLOCKED by Isomux safety hooks\n\n${reason}\n\n${wordLine(word, command)}\n`;
  const decision =
    advice.kind === "quote"
      ? deny(`${head}Quoted: ${advice.fixed}\n\nWrite the word as quoted.`)
      : deny(`${head}Fixed: ${advice.fixed}\n\nWrite the word as fixed.`);
  if (line !== null)
    lineFixes.set(decision, {
      line,
      shown: (fixed) => `${head}Fixed line: ${fixed}\n\nRun the fixed line.`,
    });
  return decision;
}

/** An unknown word whose value may start with -, where a later word of the
 *  command can be an option, which `--` would turn into an operand. name:
 *  a git name, which ./ and -- make a path. line: the line with the later
 *  options moved before the word and the end of options after them (task
 *  84e05fad), which checkBashSafety shows once the check allows it. */
function denyLeadWord(
  word: ShellWord,
  command: string,
  name = false,
  line: string | null = null,
): PolicyDecision {
  const head = `BLOCKED by Isomux safety hooks\n\n${DASH_REASON}\n\n${wordLine(word, command)}\n`;
  const decision = deny(
    `${head}\n` +
      (name
        ? `Write the word as a literal, such as the branch or commit name. With known text or -- before it, git reads it as a path.`
        : `Start the word with known text, such as ./ for a file or the full URL. Do not add -- before it: the command would then read a later option as an operand.`),
  );
  if (line !== null)
    lineFixes.set(decision, {
      line,
      shown: (fixed) => `${head}Fixed line: ${fixed}\n\nRun the fixed line.`,
    });
  return decision;
}

/** An unknown word after a short option of a program Isomux has no
 *  grammar of (task 024ad5ad): it may be that option's value, so neither
 *  -- nor joining it is sure to keep its meaning. */
function denyValueWord(
  word: ShellWord,
  command: string,
  option: string,
): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `${DASH_REASON}\n\n` +
      `${wordLine(word, command)}\n\n` +
      `Isomux does not know whether the word is the value of ${option}. Write the value as a literal, or start it with known text.`,
  );
}

/** An unknown word after a long option of a program Isomux has no grammar
 *  of: the fix joins it to the option when it is its value, and puts --
 *  before it when it is an operand (task 024ad5ad). */
function denyJoinWord(
  word: ShellWord,
  command: string,
  option: string,
  joined: string,
  operand: string,
  line: string | null,
  second: string | null,
): PolicyDecision {
  const head = `BLOCKED by Isomux safety hooks\n\n${DASH_REASON}\n\n${wordLine(word, command)}\n`;
  const decision = deny(
    operand
      ? `${head}If the word is the value of ${option}, write: ${joined}\nIf it is an operand, write: ${operand}\n\nWrite the word in the form that matches.`
      : `${head}If the word is the value of ${option}, write: ${joined}\n\nOtherwise start the word with known text, such as ./ for a file.`,
  );
  if (line !== null)
    lineFixes.set(decision, {
      line,
      ...(second !== null ? { second } : {}),
      shown: (fixed, other) =>
        `${head}If the word is the value of ${option}, run: ${fixed}\n` +
        (other !== undefined
          ? `If it is an operand, run: ${other}\n\nRun the line that matches.`
          : `\nOtherwise start the word with known text, such as ./ for a file.`),
    });
  return decision;
}

/** A sqlite3 call whose text may write a file or run a command, without
 *  -safe (task 024ad5ad). line: the line with -safe added. */
function denySqliteText(line: string | null): PolicyDecision {
  const head =
    `BLOCKED by Isomux safety hooks\n\n` +
    `Reason: sqlite3 can write files and run commands from its SQL and dot commands, and Isomux cannot check that in this text. With -safe, sqlite3 refuses them itself.\n`;
  const decision = deny(
    `${head}\nAdd -safe after sqlite3. To only read a database, add -readonly too.`,
  );
  if (line !== null)
    lineFixes.set(decision, {
      line,
      shown: (fixed) => `${head}\nFixed line: ${fixed}\n\nRun the fixed line.`,
    });
  return decision;
}

/** sqlite3 -safe with -nonce or -unsafe-testing, which turn it off. */
function denySqliteNonce(): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: sqlite3 can write files and run commands from its SQL and dot commands, and -nonce and -unsafe-testing let it do so with -safe.\n\n` +
      `Remove -nonce and -unsafe-testing.`,
  );
}

/** sqlite3 -A, which writes the files of an archive even with -safe. */
function denySqliteArchive(): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: sqlite3 -A writes the files of an archive, and Isomux cannot check which.\n\n` +
      `Tell the member which command Isomux refused. sqlite3 -At only lists the archive.`,
  );
}

/** A patch run whose diff Isomux cannot read (task 024ad5ad). */
function denyPatchText(why: "file" | "ed"): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      (why === "ed"
        ? `Reason: patch runs an ed script here, which can run commands, and Isomux cannot check it.\n\n` +
          `Give a unified diff (diff -u, git diff) as a heredoc on the same line.`
        : `Reason: patch writes the files its diff names, and Isomux cannot read a diff from a file.\n\n` +
          `Apply the file with git apply, or give the diff as a heredoc on the same line (patch -p1 <<'EOF' … EOF).`),
  );
}

/** An option that runs a program, or sets a write Isomux does not read
 *  (sort --compress-program, wget -e; task fbfeac7f). */
function denyCodeOption(option: string, command: string): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: Isomux cannot check what this option makes the command run or write.\n\n` +
      `Bash option: ${option} (in \`${command}\`)\n\n` +
      `Tell the member which option Isomux refused, and do that step without it.`,
  );
}

/** Text a runner reads as commands in a grammar Isomux does not read: a
 *  makefile, a screenrc or an ssh config on the line, perl in a parallel
 *  replacement string, a tmux format as a command (task 00dfd2b1). */
function denyRunnerText(word: string, command: string): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: Isomux cannot read the commands this text makes \`${command}\` run.\n\n` +
      `Bash word: ${word} (in \`${command}\`)\n\n` +
      `Tell the member which word Isomux refused. Write the text to a file and pass that file instead, or do that step without it.`,
  );
}

/** A write a program may make to any path because of one option or mode
 *  (task 62ca8f2b): the reason names it and tells how to write below a
 *  known folder. */
function denyAnyPath(
  why: { option: string; fix: string },
  writer: string | undefined,
): PolicyDecision {
  const command = [writer, why.option].filter(Boolean).join(" ");
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: Isomux cannot tell which files ${command ? `\`${command}\`` : "this command"} writes: they can be any path. ${why.fix}\n\n` +
      `Tell the member which command Isomux refused, and write it as the reason says.`,
  );
}

/** A variable a program reads options from (TAR_OPTIONS, GZIP; task
 *  dcfc28eb). */
function denyOptionVariable(name: string, command: string): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: Isomux cannot check what this variable makes the command run or write.\n\n` +
      `Bash variable: ${name} (in \`${command}\`)\n\n` +
      `Tell the member which variable Isomux refused, and do that step without it.`,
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

// What on a line can remove or rename a directory before a copy writes it
// (newTreeBy): rm, rmdir, unlink, rename, find -delete or a command whose
// name the hook does not know (other), and how many mv commands run.
type LineRemovals = { other: boolean; moves: number };

function lineRemovals(command: string): LineRemovals {
  let other = false;
  let moves = 0;
  for (const cmd of collectCommands(command)) {
    if (cmd.name === "mv") moves++;
    else if (
      ["rm", "rmdir", "unlink", "rename"].includes(cmd.name) ||
      (cmd.name === "find" &&
        cmd.args.some((word) => word.text === "-delete")) ||
      /[$`]/.test(cmd.name)
    )
      other = true;
  }
  return { other, moves };
}

type WriteShell = AgentShell & { removals: LineRemovals };

function shellWriteDecision(
  command: string,
  initialCwd: unknown,
  shell: AgentShell,
): PolicyDecision | null {
  const removals = lineRemovals(command);
  return shellWriteFlow(command, initialCwd, { ...shell, removals }, 0)
    .decision;
}

/** True when a directory exists at path now: after symlinks, or with
 *  noLink only a real directory. */
function isDirectory(path: string, noLink = false): boolean {
  try {
    return (noLink ? lstatSync : statSync)(path).isDirectory();
  } catch {
    return false;
  }
}

function shellWriteFlow(
  command: string,
  initialCwd: unknown,
  shell: WriteShell,
  depth: number,
  inheritedDirectories?: DirectorySet,
  inheritedCdSearch = false,
  inheritedVariables?: Variables,
  runBudget: FindBudget = findBudget(),
  // The line is the whole text of one word of the line above: a refusal
  // may rewrite its words, and the caller puts the fixed line back into
  // that word (task 00dfd2b1).
  fixable = false,
  // A -c line's positional parameters (shellLinePositional).
  inheritedPositional?: string[] | null,
): { decision: PolicyDecision | null; flow: DirectoryFlow } {
  // CDPATH and cdable_vars can send a relative cd anywhere, so with either
  // named on the line such a cd leaves the directory unresolved.
  const cdSearch =
    inheritedCdSearch || /\b(?:CDPATH|cdable_vars)\b/.test(command);
  const syntax: ShellSyntax[] = [];
  const stripped = stripHeredocBodies(command);
  parseCommands(stripped, false, true, syntax);
  if (memo?.calls) lineCalls(syntax, memo.calls);
  // The words a refusal can rewrite in place: those of the line as the
  // member wrote it, also in its $( ), <( ), >( ) and backtick bodies (task
  // 974db8ae), not of a payload or a line with a heredoc body (task
  // fbfeac7f).
  // In a line with a heredoc, the words before the first body keep their
  // place in the stripped text (task 024ad5ad: sqlite3 -safe <<'EOF').
  const editable = new Set<ShellWord>();
  let same = 0;
  while (same < stripped.length && stripped[same] === command[same]) same++;
  const addEditable = (nodes: ShellSyntax[]) => {
    for (const token of nodes)
      if ("words" in token) {
        for (const word of token.words)
          if (word.span && (stripped === command || word.span[1] <= same))
            editable.add(word);
        token.substitutions.forEach(addEditable);
      }
  };
  if (depth === 0 || fixable) addEditable(syntax);
  // In a backtick body, bash removes a backslash before a backslash, a
  // backtick or $ before it parses the body: a fix with such a pair or a
  // backtick is not placed there, so bash reads the fix as the check does.
  const placeable = (word: ShellWord, fixed: string) =>
    editable.has(word) && !(word.backquoted && /`|\\[\\$`]/.test(fixed));
  // The line with a word as written replaced by `fixed`, or null.
  // from: an earlier word the fix replaces too (an option it joins).
  const rewrite = (
    word: ShellWord,
    fixed: string,
    from?: ShellWord,
  ): string | null => {
    const span = word.span;
    if (!placeable(word, fixed) || !span || word.raw === undefined) return null;
    if (command.slice(span[0], span[1]) !== word.raw) return null;
    let start = span[0];
    if (from) {
      const first = from.span;
      if (!editable.has(from) || !first || from.raw === undefined) return null;
      if (command.slice(first[0], first[1]) !== from.raw) return null;
      start = first[0];
    }
    return command.slice(0, start) + fixed + command.slice(span[1]);
  };
  // A refusal from a line this line runs: its fixed line, if any, goes
  // back into the word that holds the whole line, single-quoted, and the
  // refusal shows the outer line. Any other inner fixed line is dropped:
  // it is not a line of this command (task 00dfd2b1).
  const outerFix = (
    inner: PolicyDecision,
    word: ShellWord | undefined,
  ): PolicyDecision => {
    const fix = lineFixes.get(inner);
    if (!fix) return inner;
    const outer = { ...inner };
    const line = word ? rewrite(word, singleQuoted(fix.line)) : null;
    if (line !== null) {
      const second =
        fix.second === undefined
          ? null
          : rewrite(word!, singleQuoted(fix.second));
      lineFixes.set(outer, {
        line,
        shown: fix.shown,
        ...(second !== null ? { second } : {}),
      });
    }
    return outer;
  };
  // The line with the words `moved` taken from their places and put, with
  // the end of options `marker` after them, right before `word`, or null
  // (task 84e05fad). Each word must be as written on the line.
  const moveRewrite = (
    word: ShellWord,
    moved: ShellWord[],
    marker: string,
  ): string | null => {
    const spans: [number, number][] = [];
    for (const one of [word, ...moved]) {
      const span = one.span;
      if (!editable.has(one) || !span || one.raw === undefined) return null;
      if (command.slice(span[0], span[1]) !== one.raw) return null;
      spans.push(span);
    }
    const at = spans[0][0];
    let line = command;
    // The moved words come after the word: take them from the last, each
    // with the blanks before it.
    for (const [start, end] of spans.slice(1).sort((a, b) => b[0] - a[0])) {
      let from = start;
      while (from > at && /[ \t]/.test(line[from - 1])) from--;
      line = line.slice(0, from) + line.slice(end);
    }
    const head = [...moved.map((one) => one.raw), marker].join(" ");
    return `${line.slice(0, at)}${head} ${line.slice(at)}`;
  };
  // The positional parameters' values reach every value the line reads.
  const seed = inheritedVariables ?? seededVariables(shell, initialCwd);
  const variables = collectVariables(
    syntax,
    Object.assign(new Map(seed), {
      untrackedUnknown: seed.untrackedUnknown,
      home: seed.home,
      positional: linePositional(stripped, syntax, inheritedPositional),
    }),
  );
  // A shell's words here are all it gets (shellLinePositional), except in
  // a find or xargs run (runDepth > 0).
  const exactLevel = depth === 0 || inheritedPositional !== undefined;
  let runDepth = 0;
  // Whether PWD holds the shell folder: the line does not set it. Then
  // $PWD in a word of a command is its folder, where the check knows that
  // (inShellFolder, task 024ad5ad).
  const seededPwd = variables.get("PWD");
  const pwdIsFolder =
    seededPwd !== undefined &&
    !seededPwd.unknown &&
    !seededPwd.unresolvable &&
    seededPwd.values.length === 1 &&
    seededPwd.values[0].text === policyCwd(initialCwd);
  // bash sets PWD at each directory change: after one, it is unknown.
  if (lineMayMove(syntax))
    variables.set("PWD", {
      values: [],
      state: false,
      unresolvable: false,
      unknown: true,
    });
  let decision: PolicyDecision | null = null;
  let systemdDenial: PolicyDecision | null = null;
  const unchanged = (directories: DirectorySet): DirectoryFlow => ({
    success: directories,
    failure: directories,
  });
  // unlisted: a program Isomux treats as one that can write because it is
  // not on the read list (task 024ad5ad).
  const denyStateRoot = (unlisted?: string) =>
    denyMessage(
      "Writing to ~/.isomux/ is not allowed. This directory is managed by the Isomux server. " +
        "Read operations (cat, ls, grep, etc.) are permitted. " +
        "Do not write there another way, such as through a script or a variable.",
      command,
      "ask",
      unlisted
        ? `Isomux treats \`${unlisted}\` as a program that can write: it is not on the list of programs that only read. To only read the file, pipe it in with cat, or copy it to /tmp first.`
        : undefined,
    );
  // A folder above the state root that a program may write below
  // (task 024ad5ad).
  const denyFolder = (word: string, writer?: string) =>
    denyMessage(
      `Writing to \`${word}\` is not allowed: the folder holds ~/.isomux/, which is managed by the Isomux server. ` +
        "Do not write there another way, such as through a script or a variable.",
      command,
      "ask",
      writer
        ? `Isomux treats \`${writer}\` as a program that can write anything below each folder it names.`
        : undefined,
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
  ): void => {
    // A target made from a name the hook does not know is refused as that
    // name, which the member wrote (task fbfeac7f). A systemd refusal keeps
    // its reason, which names what it guards (task ef364f13).
    // A target that is any path because of one option is refused as that
    // option, with the way to write below a known folder (task 62ca8f2b).
    if (target.anyPath !== undefined) {
      const before = decision;
      checkTarget({ ...target, anyPath: undefined }, directories, writer);
      if (decision && decision !== before)
        decision = denyAnyPath(target.anyPath, writer);
      return;
    }
    if (target.shown !== undefined) {
      const before = decision;
      checkTarget({ ...target, shown: undefined }, directories, writer);
      if (decision && decision !== before && decision !== systemdDenial)
        decision = denyShellPath(target.shown, true, undefined, writer);
      return;
    }
    if (target.possible && (target.refs?.length || target.outputAt?.length)) {
      checkPossible(target, directories, writer);
      return;
    }
    if (!target.dynamic) {
      checkExpansion(target, target.text, false, directories, writer);
      return;
    }
    // A substitution is named as written: `$(ls)`, the input of xargs.
    if (target.outputAt?.length) {
      decision = denyShellPath(
        target.raw ?? target.text,
        true,
        undefined,
        writer,
      );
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
  // A word with a value the hook does not know, that an unlisted program
  // may write (task 024ad5ad). The check refuses it where it may be an
  // option (dropReadWords); here its known text is checked as a target.
  // An unknown start where the options have ended is any name in the
  // folder; an unknown part after known text is a glob for every path
  // below the text (`~/"$f"` is `~/*`). A raw text that names a .isomux
  // segment is refused, as for a write target.
  const checkPossible = (
    target: ShellWord,
    directories: DirectorySet,
    writer?: string,
  ) => {
    const shown = target.raw ?? target.text;
    if (namesIsomuxSegment(shown)) {
      decision = denyShellPath(shown, true, undefined, writer);
      return;
    }
    const value = expandWord(target, variables);
    const texts = new Set<string>();
    // A leading ~ is each value HOME may have. A number the line may give
    // any name (numberEverything) holds no / and reads as a relative name.
    const home = variables.get("HOME");
    const literal = literalTilde(target);
    const add = (text: string, into = texts) => {
      if (literal && text.startsWith("~")) into.add(`./${text}`);
      if (!/^~(?:\/|$)/.test(text) || !home || home.unknown) into.add(text);
      else if (!home.state && !home.unresolvable)
        for (const one of home.values)
          into.add(
            (one.text === "~"
              ? shell.home
              : one.text === "$()"
                ? "0"
                : one.text) + text.slice(1),
          );
      else into.add(text);
    };
    // The value of an option the program writes to may be any path.
    const anyPath = () => {
      decision = denyShellPath(shown, true, undefined, writer);
    };
    if (value.unresolvable && target.written) {
      anyPath();
      return;
    }
    if (value.unresolvable && target.ended) texts.add("*");
    // The values that are a whole word, and the host paths a mount value
    // names, keep the folder rule (task a28a1539).
    const words = new Set<string>();
    for (const pieces of value.unresolvable ? [] : value.results) {
      let text = "";
      let hole = false;
      for (const piece of pieces) {
        if (piece.hole) {
          hole = true;
          break;
        }
        text += piece.text;
      }
      // A glob character in the known text stays literal: cut there.
      const special = text.search(/[*?[\]{}]/);
      if (special !== -1) {
        text = text.slice(0, special);
        hole = true;
      }
      if (target.mount) {
        for (const kind of target.mount) {
          if (!hole) {
            for (const one of mountTargets(kind, text)) add(one, words);
            continue;
          }
          const open = mountOpenTargets(kind, text);
          if (open === null) {
            anyPath();
            return;
          }
          for (const one of open.targets) add(one, words);
          if (open.open !== undefined) {
            add(`${open.open}*`);
            add(`${open.open}*/**`);
          }
        }
        continue;
      }
      // A whole known value of a word keeps the folder rule.
      if (!hole) add(text, target.possible === "word" ? words : texts);
      // An unknown start where options have not ended is refused as a
      // word that may be an option, with its fix (dropReadWords).
      else if (!text) {
        if (target.written) {
          anyPath();
          return;
        }
        if (target.ended) texts.add("*");
      } else {
        add(`${text}*`);
        add(`${text}*/**`);
      }
    }
    for (const text of texts) {
      checkTarget(
        {
          text,
          raw: text,
          quoted: false,
          dynamic: /[*?[\]{}]/.test(text),
          possible: "part",
          shown,
        },
        directories,
        writer,
      );
      if (decision) return;
    }
    for (const text of words) {
      checkTarget(
        {
          text,
          quoted: true,
          possible: "word",
          ...(target.ended || target.mount ? { ended: true as const } : {}),
          ...(target.written ? { written: true as const } : {}),
        },
        directories,
        writer,
      );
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
    // A ~ bash leaves as a name is also that name in the folder; the home
    // reading stays (task 3a80e07f).
    const named = literalTilde(target)
      ? results
          .filter((result) => result.text.startsWith("~"))
          .map((result) => ({ ...result, text: `./${result.text}` }))
      : [];
    const tilde = expandTilde([...results, ...named], variables);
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
      // A copy into a directory that is there, and that no command on the
      // line can remove or rename first, writes only below the names
      // namesInDirectory checks. The copy's own mv does not count.
      if (target.newTreeBy !== undefined && resolved?.endsWith("/**")) {
        const destination = resolved.slice(0, -"/**".length) || "/";
        const { other, moves } = shell.removals;
        const own = target.newTreeBy === "mv" ? 1 : 0;
        if (
          !hasGlob(destination) &&
          !other &&
          moves <= own &&
          isDirectory(destination, target.replacesLink)
        )
          continue;
      }
      // null is a missing envelope cwd; any other directory that does not
      // resolve is one the line made unknown, and fails closed. A directory
      // change on the line wins over a command named by an expansion.
      // A relative word an unlisted program may write, in a folder the
      // line made unknown: the program may write nothing, so only a
      // .isomux segment counts (task 024ad5ad).
      if (resolved === null && target.possible && directory !== null) {
        if (!namesIsomuxSegment(text)) continue;
        decision = denyShellPath(
          target.shown ?? target.text,
          true,
          undefined,
          writer,
        );
        return true;
      }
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
      // A folder an unlisted program may write holds what is below it: a
      // folder above the state root counts (prog ~, patch -d ~).
      if (
        resolved !== null &&
        (isAtOrBelowStateRoot(resolved) ||
          (glob && globMayReachStateRoot(resolved, shell.home)))
      ) {
        decision = denyStateRoot(target.possible ? writer : undefined);
        return true;
      }
      if (
        resolved !== null &&
        target.possible === "word" &&
        !glob &&
        holdsStateRoot(resolved, shell.home)
      ) {
        decision = denyFolder(
          target.shown ?? target.raw ?? target.text,
          writer,
        );
        return true;
      }
      const systemd =
        resolved === null
          ? null
          : (protectedSystemdWrite(resolved, shell.units) ??
            (glob
              ? globSystemdWrite(resolved, shell.units, shell.home)
              : null));
      if (systemd !== null) {
        decision = denyMessage(protectedSystemdReason(systemd), command);
        systemdDenial = decision;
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
  // A ~ bash leaves as a name in the word is also that name in each folder.
  const resolveDirectory = (
    text: string,
    directories: DirectorySet,
    word?: ShellWord,
  ): ShellDirectory[] => {
    const texts = [
      { text, raws: [] },
      ...(word && literalTilde(word) ? [{ text: `./${text}`, raws: [] }] : []),
    ];
    const tilde = expandTilde(texts, variables);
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
        const name = programName(result.text.replace(/^.*\//, ""));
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
  const unknownName = (word: ShellWord | undefined): boolean =>
    unreadName(word, variables);

  // A wrapper word before a command's name that holds a value the hook does
  // not have can move the command: unquoted, it can split into a command or
  // vanish (`timeout $(…) ./x.sh F` runs `timeout 5 touch ./x.sh F`); quoted,
  // with an expansion first, a wrapper can read it as an option. A quoted
  // word a wrapper takes for certain as an option's value stays in place.
  const mayMove = (word: ShellWord, held: ShellWord[] = []): boolean => {
    if (word.redirect || !unknownName(word)) return false;
    const expansions = [...(word.outputAt ?? []), ...(word.refs ?? [])];
    if (expansions.some((expansion) => !expansion.quoted)) return true;
    return (
      expansions.some((expansion) => expansion.at === 0) && !held.includes(word)
    );
  };

  // Each word after a moving wrapper word may be an operand of the command
  // it becomes, so each is a possible write target, as for an unknown
  // command name. The refusal names the moving word and its wrapper.
  const checkMovingWord = (
    words: ShellWord[],
    active: EffectiveCommand[],
    directories: DirectorySet,
  ) => {
    const firstWord = commandStart(words);
    let moving = -1;
    for (const candidate of active) {
      const name = words.length - candidate.args.length - 1;
      const end = moving === -1 ? name : Math.min(name, moving);
      for (let k = firstWord; k < end; k++)
        if (mayMove(words[k], candidate.held)) {
          moving = k;
          break;
        }
    }
    if (moving === -1) return;
    for (let k = moving + 1; k < words.length && !decision; k++)
      if (!words[k].redirect) checkTarget(words[k], directories);
    if (!decision) return;
    let owner = moving - 1;
    while (owner > firstWord) {
      const name = programName(basename(words[owner].text));
      if (Object.hasOwn(WRAPPERS, name) || SHELL_COMMANDS.includes(name)) break;
      owner--;
    }
    decision = denyUnknownWord(
      words[moving],
      programName(basename(words[Math.max(owner, firstWord)].text)),
    );
  };

  const simple = (
    written: Extract<ShellSyntax, { words: ShellWord[] }>,
    directories: DirectorySet,
  ): DirectoryFlow => {
    const [folder] = directories;
    const node =
      directories.size === 1 && typeof folder === "string"
        ? {
            ...written,
            words: written.words.map((word) => {
              const same = inShellFolder(word, folder, pwdIsFolder);
              // A call of the line's own function stays one (lineCalls).
              const call = memo?.calls?.get(word);
              if (call !== undefined) memo?.calls?.set(same, call);
              return same;
            }),
          }
        : written;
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
    // Each candidate's name word, by its index in commandWords.
    const nameAt = (candidate: EffectiveCommand) =>
      commandWords.length - candidate.args.length - 1;
    const activeList = activeCandidates(commandWords);
    const active = activeList.map(nameAt);
    for (const candidate of candidates) {
      const nestedFlows = checkCandidateWrites(
        candidate,
        redirects,
        directories,
        commandWords,
        // A shell's script file or data word: the shell runs it, so it
        // is no unlisted program (task 024ad5ad).
        !active.includes(nameAt(candidate)),
      );
      // A command named by a value the hook does not have can be any
      // command, so each of its other words can be a write target. A
      // shell's script file is no command name: the shell runs it.
      if (
        active.includes(nameAt(candidate)) &&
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
          success = new Set(
            resolveDirectory(target!.text, directories, target),
          );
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
    if (!decision) checkMovingWord(commandWords, activeList, directories);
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
    // A command a shell's line may start at a data word ("$@") runs
    // where that line may have moved (task 52b95e34).
    let current: DirectorySet =
      candidate.dataOf &&
      shellDataMoves(candidate.dataOf.name, candidate.dataOf.args, variables)
        ? new Set([UNKNOWN_DIRECTORY])
        : directories;
    for (const step of candidate.cwd ?? [])
      current =
        step === "unknown"
          ? new Set([UNKNOWN_DIRECTORY])
          : step === "home"
            ? new Set(resolveDirectory("~", current))
            : dynamicDirectoryTarget(step)
              ? new Set([UNKNOWN_DIRECTORY])
              : new Set(resolveDirectory(step.text, current, step));
    return current;
  };
  const checkCandidateWrites = (
    candidate: EffectiveCommand,
    redirects: ShellWord[],
    shellDirectories: DirectorySet,
    words?: ShellWord[],
    inert = false,
  ): DirectoryFlow[] => {
    for (const target of redirects) checkTarget(target, shellDirectories);
    // rsync's ssh line from RSYNC_RSH: its HostName is the host.
    const rsh = variables.get("RSYNC_RSH");
    if (candidate.name === "rsync" && rsh?.values.length)
      candidate = {
        ...candidate,
        remoteShell: [
          ...(candidate.remoteShell ?? []),
          ...rsh.values.map((value) => value.text),
        ],
      };
    const directories = runDirectories(candidate, shellDirectories);
    const database =
      candidate.name === "sqlite3" ? sqliteDatabaseWord(candidate.args) : null;
    for (const target of writeTargets(candidate)) {
      if (inert && target.possible) continue;
      // sqlite3 writes its database: with -readonly it only reads it.
      if (target === database && database && !decision) {
        checkTarget(target, directories, candidate.name);
        // checkTarget sets decision; TypeScript does not see it.
        const refusal = decision as PolicyDecision | null;
        const name = words?.[words.length - candidate.args.length - 1];
        const line =
          refusal && name
            ? rewrite(name, `${name.raw ?? name.text} -readonly`)
            : null;
        if (refusal?.decision === "deny" && line !== null) {
          const refused = refusal.reason;
          lineFixes.set(refusal, {
            line,
            shown: (fixed) =>
              `${refused}\n\nTo only read the database, run: ${fixed}`,
          });
        }
        continue;
      }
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
      for (const { target, directory } of rsyncDestinationWrites(candidate))
        checkTarget(
          target,
          dynamicDirectoryTarget(directory)
            ? new Set([UNKNOWN_DIRECTORY])
            : new Set(resolveDirectory(directory.text, directories, directory)),
          "rsync",
        );
    const code = decision ? null : codeOption(candidate);
    if (code) decision = denyCodeOption(code, candidate.name);
    const text = decision
      ? null
      : (runnerCode(
          candidate,
          words?.slice(0, words.length - candidate.args.length - 1),
        ) ??
        (candidate.wrapper && candidate.name === "screen"
          ? screenCode(candidate.args)
          : null));
    if (text) decision = denyRunnerText(text, candidate.name);
    if (!decision && candidate.name === "sqlite3") {
      const refusal = sqliteRefusal(candidate.args);
      if (refusal?.why === "archive") decision = denySqliteArchive();
      else if (refusal?.why === "nonce") decision = denySqliteNonce();
      else if (refusal) {
        const name = words?.[words.length - candidate.args.length - 1];
        decision = denySqliteText(
          name ? rewrite(name, `${name.raw ?? name.text} -safe`) : null,
        );
      }
    }
    if (!decision)
      decision = containerRefusal(candidate, variables, shell.home, (path) =>
        [...directories].map((one) => resolvePath(path, one, shell.home)),
      );
    if (!decision) {
      const unread = unreadRemotePaths(
        candidate,
        optionLayout(candidate.name, candidate.args)?.values,
        remoteHostName(candidate),
      )[0];
      if (unread) decision = denyRemotePath(unread, candidate.name);
    }
    if (!decision) {
      const tee = unreadTeeOutput(candidate.name, candidate.args);
      if (tee) decision = denyTeeOutput(tee);
    }
    if (!decision && gitApplyUnsafe(candidate))
      decision = deny(
        `BLOCKED by Isomux safety hooks\n\n` +
          `Reason: git apply --unsafe-paths writes the files its diff names outside the work tree, and Isomux cannot check which.\n\n` +
          `Remove --unsafe-paths.`,
      );
    if (!decision && candidate.name === "patch") {
      const refusal = patchRefusal(candidate.args);
      if (refusal) decision = denyPatchText(refusal);
    }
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
    if (!runs) decision = denyPastCap();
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
                resolveDirectory(start.text, directories, start).flatMap(
                  (path): ShellDirectory[] =>
                    typeof path === "string" ? [dirname(path), path] : [path],
                ),
              );
        runDepth++;
        simple({ words: run.words, substitutions: [] }, runDirectories);
        runDepth--;
      }
    }
    // Each run xargs makes is a command of its own, run where xargs runs.
    if (!decision) {
      const xargsRuns = takeXargsRuns(candidate, runBudget, variables);
      if (!xargsRuns) decision = denyPastCap();
      else
        for (const words of xargsRuns) {
          if (decision) break;
          runDepth++;
          simple({ words, substitutions: [] }, directories);
          runDepth--;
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
      for (const payload of commandPayloads(candidate, variables))
        for (const folder of payload.folders ?? ["shell"]) {
          // A runner's line may run in home or in a folder it names.
          const runIn: DirectorySet =
            folder === "shell"
              ? directories
              : folder === "unknown" ||
                  (folder !== "home" && dynamicDirectoryTarget(folder))
                ? new Set([UNKNOWN_DIRECTORY])
                : new Set(
                    folder === "home"
                      ? resolveDirectory("~", directories)
                      : resolveDirectory(folder.text, directories, folder),
                  );
          const nested = shellWriteFlow(
            payload.text,
            initialCwd,
            shell,
            depth + 1,
            runIn,
            cdSearch,
            sameShell ? variables : childVariables(variables),
            runBudget,
            Boolean(payload.whole),
            shellLinePositional(
              candidate,
              payload,
              words,
              exactLevel && !runDepth,
            ),
          );
          if (nested.decision)
            decision = outerFix(
              nested.decision,
              payload.whole ? candidate.args[payload.at[0]] : undefined,
            );
          flows.push(nested.flow);
        }
    }
    return flows;
  };

  // Removes from unknown each word that bash keeps as one word (quoted
  // throughout) and that every command holding it only reads (readOnlyWords:
  // a curl URL, a sed input file): whatever its text, it adds no write. A
  // wrapper holds only its own words. Each word before the command must be
  // literal, so the candidates hold every reading of a wrapper's words, and
  // each word before it in the command literal or such a word too, known or
  // not, or an expansion there can move the parse (x=-H; curl $x -d).
  // A known value that starts with - is an option, whatever the parse of
  // the word as written: x=-H; curl "$x" -d "$f". So is an unknown one
  // where the command's options have not ended: curl "$f" with f=-K-.
  // A glob a for loop walks counts as unknown where it comes first: a name
  // it matches can start with - (task fbfeac7f).
  type Piece = { text: string; hole?: unknown; glob?: true; split?: boolean };
  const leadingText = (pieces: Piece[]) => {
    let text = "";
    for (const piece of pieces) {
      if (piece.hole || (piece.glob && !text)) return { text, hole: true };
      text += piece.text;
    }
    return { text, hole: false };
  };
  const leadingDash = (pieces: Piece[]) =>
    leadingText(pieces).text.startsWith("-");
  // A glob value first: its text is known, its first character is not.
  // An unquoted expansion first whose known value bash globs: p='*'; $p.
  const expandsGlob = (pieces: Piece[]) => {
    const first = pieces.find((piece) => piece.text || piece.hole);
    return Boolean(
      first &&
      !first.hole &&
      !first.glob &&
      first.split &&
      startsWithGlob(first.text),
    );
  };
  const globFirst = (pieces: Piece[]) =>
    Boolean(pieces.find((piece) => piece.text || piece.hole)?.glob) ||
    expandsGlob(pieces);
  // A word bash globs at its start: a glob as written, or an unquoted
  // expansion of one. Quotes would change it, so it is never quoted.
  const bashGlobs = (word: ShellWord): boolean =>
    leadingGlob(word) ||
    (Boolean(word.refs) &&
      expandWord(word, variables).results.some(expandsGlob));
  // A word whose value is a known glob that may start with -: a glob as
  // written, or a value a for loop takes from one.
  const patternWord = (word: ShellWord): boolean =>
    leadingGlob(word) ||
    (Boolean(word.refs) && expandWord(word, variables).results.some(globFirst));
  const leadingUnknown = (pieces: Piece[]) => {
    const { text, hole } = leadingText(pieces);
    return hole && !text;
  };
  // Whether a word may be an option: it starts with -, or with a value the
  // hook does not know.
  const mayBeOption = (word: ShellWord): boolean => {
    if (word.redirect) return false;
    if (leadingGlob(word)) return true;
    if (!word.dynamic && !word.refs && !word.outputAt)
      return word.text.length > 1 && word.text.startsWith("-");
    if (word.outputAt?.length) return true;
    const value = expandWord(word, variables);
    return (
      value.unresolvable ||
      value.results.some(
        (pieces) =>
          leadingUnknown(pieces) ||
          (leadingText(pieces).text.length > 1 && leadingDash(pieces)),
      )
    );
  };
  // Returns the advice for each word it keeps that a change in how it is
  // written makes read only: in double quotes, where bash can split or glob
  // it (task 8a808f7d); after --, or with known text first, where its value
  // may start with - (task 19bcd751).
  const dropReadWords = (
    words: ShellWord[],
    unknown: ShellWord[],
    firstWord: number,
  ): Map<ShellWord, Advice> => {
    const candidates = commandCandidates(words);
    const suggestions = new Map<ShellWord, string>();
    // Whether bash may split or glob a known value: it holds a character
    // of an IFS the line may have, or a glob character.
    const ifs = ifsCandidates(variables);
    const mayField = (text: string) =>
      ifs === null ||
      /[*?[]/.test(text) ||
      ifs.some((one) => [...one].some((ch) => text.includes(ch)));
    // For a word of an unlisted program: the word that ends its options
    // (-- or git's --end-of-options), and the option it may be the value
    // of (task 024ad5ad).
    const markers = new Map<ShellWord, string>();
    const owners = new Map<ShellWord, ShellWord>();
    // For a word of git or gh before a later option: the later options a
    // fix moves before it (task 84e05fad).
    const moves = new Map<ShellWord, ShellWord[]>();
    // A word of a git subcommand with no end of options the check knows:
    // a name, never a path (lead advice).
    const gitNames = new Set<ShellWord>();
    // "read": the word adds no write. "quote": it would in double quotes.
    // "dash": it would after -- (and in quotes). "lead": with known text
    // first, where a later word can be an option and -- would make it an
    // operand.
    const reading = (word: ShellWord): Reading | false => {
      const at = words.indexOf(word);
      let held = false;
      let result: "read" | "quote" = "read";
      let option: OptionFix | null = null;
      let quoted: string | null = null;
      // A known glob: the command may read a name it matches as an option,
      // and a glob as an option's value gives its later matches as words
      // of their own. bash must glob it, so it is never quoted.
      const pattern = patternWord(word);
      const glob = bashGlobs(word);
      for (const candidate of candidates) {
        const start = words.length - candidate.args.length;
        if (at < start) continue;
        if (candidate.wrapper && at - start >= wrapperOwnEnd(candidate))
          continue;
        held = true;
        // An unknown part of a filter graph may add a filter that writes.
        if (unlistedGraph(candidate, word)) return false;
        let entry = readOnlyWords(candidate).get(word);
        const place = pattern ? optionPlace(candidate, word) : null;
        if (entry === undefined) {
          if (!pattern) return false;
          // A command that cannot write through its words reads a name.
          if (!writesFromWords(candidate)) continue;
          // A write target's pattern is checked as a target.
          entry = { from: 0, ended: false };
        }
        // A name a loop took is one word: as an option's value it is no
        // option.
        if (pattern)
          entry = {
            ...entry,
            ended: Boolean(place?.ended) || (!glob && Boolean(place?.value)),
          };
        const value = expandWord(word, variables);
        if (
          value.unresolvable ||
          (entry.from === 0 && value.results.some(leadingDash))
        )
          return false;
        const unlisted = unlistedWriter(candidate);
        if (!entry.ended && (pattern || value.results.some(leadingUnknown))) {
          const index = at - start;
          // A later word that -- or git's --end-of-options would make an
          // operand. A later -- stays one after --end-of-options.
          const later = candidate.args.slice(index + 1).some(
            (one) =>
              mayBeOption(one) &&
              !(
                unlistedWriter(candidate) &&
                one.text === "--" &&
                !one.dynamic &&
                unlistedEndMarker(
                  candidate.name,
                  candidate.args.filter((two) => !two.redirect),
                ) === "--end-of-options"
              ),
          );
          // An unlisted program: the word before may be an option that
          // takes it as its value. A long one can take it joined with =; a
          // short one can read a joined word as more flags.
          const args = candidate.args.filter((one) => !one.redirect);
          const marker = unlisted
            ? unlistedEndMarker(candidate.name, args)
            : "--";
          const before = args[args.indexOf(word) - 1];
          const flag =
            unlisted &&
            before !== undefined &&
            knownFlag(candidate.name, args, before);
          const owner = flag
            ? null
            : unlisted &&
                before &&
                !before.dynamic &&
                /^-[^-]/.test(before.text)
              ? "value"
              : unlisted &&
                  before &&
                  !before.dynamic &&
                  /^--[^=]+$/.test(before.text)
                ? "join"
                : null;
          if (owner) owners.set(word, before);
          // A git word is a name or a path: ./ and -- make it a path.
          if (unlisted && candidate.name === "git") gitNames.add(word);
          // The operand form of a joined word puts the marker before it,
          // which a later option cannot take.
          if (marker && !later) markers.set(word, marker);
          const dash =
            (DASH_COMMANDS.includes(candidate.name) ||
              (unlisted && marker !== null && owner === null)) &&
            !place?.value &&
            !later;
          // git and gh read a later option before the end of options too.
          const moved =
            unlisted && marker !== null && owner === null && later
              ? laterOptions(candidate.name, args, args.indexOf(word))
              : null;
          if (moved) {
            moves.set(word, moved);
            markers.set(word, marker!);
          }
          // A glob as an option's value gives its later matches as words of
          // their own; the program wants the pattern: quote it.
          const fix: OptionFix | null = dash
            ? "dash"
            : moved
              ? "move"
              : pattern && place?.value
                ? "pattern"
                : pattern
                  ? "dot"
                  : candidate.name === "curl"
                    ? "url"
                    : owner === "join"
                      ? "join"
                      : owner === "value"
                        ? "value"
                        : DASH_COMMANDS.includes(candidate.name) || unlisted
                          ? "lead"
                          : null;
          if (!fix) return false;
          if (
            !option ||
            OPTION_FIXES.indexOf(fix) > OPTION_FIXES.indexOf(option)
          )
            option = fix;
        }
        // A wrapper's words before the command can change which word runs,
        // unless each is literal, or unknown and stays in place (mayMove: a
        // held option value, or a quoted word with known text first).
        if (
          words
            .slice(firstWord, start - 1)
            .some(
              (earlier) =>
                !earlier.redirect &&
                !literal(earlier) &&
                (earlier.quoted ||
                  ![...BLOCK_PARTS, "{"].includes(earlier.text)) &&
                (!unknownName(earlier) || mayMove(earlier, candidate.held)),
            )
        )
          return false;
        for (const earlier of candidate.args.slice(0, at - start)) {
          if (earlier.redirect || !earlier.dynamic) continue;
          const read = reading(earlier);
          if (read !== "read" && read !== "quote") return false;
          if (read === "quote") result = "quote";
        }
        // "$@" and ${A[@]} make a word per value, even quoted.
        if (glob) continue;
        // After the end of an unlisted program's options every word is an
        // operand, so bash may split the word there. An option's value is
        // no option, but a word split from it may be one.
        if (
          unlisted &&
          (optionPlace(candidate, word)?.ended ||
            option === "dash" ||
            option === "move")
        )
          continue;
        // An unlisted program's word whose bare expansions are its only
        // unquoted parts (quotedWord gives each its own quotes) is one
        // word where each known value it splits has no IFS or glob
        // character (task 84e05fad).
        const bare = unlisted && quotedWord(word, entry.from, true) !== null;
        if (
          (!quotedThroughout(word, entry.from, unlisted) && !bare) ||
          value.results.some((pieces) =>
            pieces.some(
              (piece) =>
                (piece.hole && !piece.hole.quoted) ||
                (piece.split && piece.text && (!bare || mayField(piece.text))),
            ),
          )
        ) {
          quoted = quotedWord(word, entry.from, unlisted);
          if (!quoted) return false;
          result = "quote";
        }
      }
      if (held && quoted) suggestions.set(word, quoted);
      else suggestions.delete(word);
      // No candidate holds a word of a wrapper that is not one: it has no
      // write or payload of its own, so its word only reads where it stays
      // in place (sudo -u "$u" curl …), and an option value it holds for
      // certain does once quoted.
      if (!held) {
        if (pattern) return "read";
        const next = candidates.find(
          (candidate) => words.length - candidate.args.length > at,
        );
        if (!next || !unknownName(word)) return false;
        if (!mayMove(word, next.held)) return "read";
        const inQuotes = next.held?.includes(word) && quotedWord(word, 0);
        if (!inQuotes) return false;
        suggestions.set(word, inQuotes);
        return "quote";
      }
      return option ?? result;
    };
    const advice = new Map<ShellWord, Advice>();
    const kept = unknown.filter((word) => {
      const read = reading(word);
      const quoted = suggestions.get(word);
      const written = quoted ?? word.raw ?? word.text;
      const pattern = bashGlobs(word);
      if (read === "quote" && quoted)
        advice.set(word, { kind: "quote", fixed: quoted, pattern });
      if (read === "dash")
        advice.set(word, {
          kind: "dash",
          fixed: `${markers.get(word) ?? "--"} ${written}`,
          pattern,
        });
      if (read === "dot")
        advice.set(word, { kind: "dash", fixed: `./${written}`, pattern });
      const moved = moves.get(word);
      if (read === "move" && moved)
        advice.set(word, {
          kind: "move",
          moved,
          marker: markers.get(word) ?? "--",
          pattern,
          ...(gitNames.has(word) ? { name: true as const } : {}),
        });
      if (read === "pattern") {
        const raw = word.raw ?? word.text;
        const fixed = leadingGlob(word)
          ? /^[^'"$`\\]*$/.test(raw)
            ? `'${raw}'`
            : null
          : quotedWord(word, 0);
        if (fixed) advice.set(word, { kind: "dash", fixed, pattern });
      }
      if (read === "url")
        advice.set(word, { kind: "dash", fixed: `--url ${written}`, pattern });
      if (read === "lead")
        advice.set(word, {
          kind: "lead",
          pattern,
          ...(gitNames.has(word) ? { name: true as const } : {}),
        });
      const owner = owners.get(word);
      if (read === "value" && owner)
        advice.set(word, { kind: "value", pattern, option: owner.text });
      if (read === "join" && owner)
        advice.set(word, {
          kind: "join",
          fixed: `${owner.text}=${quotedWord(word, 0) ?? written}`,
          option: owner,
          operand: markers.has(word)
            ? `${owner.text} ${markers.get(word)} ${word.raw ?? word.text}`
            : "",
          pattern,
        });
      return read !== "read";
    });
    unknown.splice(0, unknown.length, ...kept);
    return advice;
  };

  // The commands of a word list that may act on an unknown word: not a
  // checked shell whose words cannot move (shellDataStart), nor what its
  // script file or data words name. Each such word is code the shell runs
  // as a script, or data it passes on.
  // A word before the shell's name that the hook cannot read (a wrapper's
  // option value) can split into a command that takes the shell's words as
  // operands: `timeout $(…) bash x.sh F`. The assignments that start the
  // line are not split.
  const activeCandidates = (list: ShellWord[]): EffectiveCommand[] => {
    const candidates = commandCandidates(list);
    const inert = new Set<number>();
    const firstWord = commandStart(list);
    for (const candidate of candidates) {
      const start = list.length - candidate.args.length;
      const data = shellDataStart(candidate.name, candidate.args);
      if (data === null) continue;
      if (
        !list
          .slice(firstWord, start - 1)
          .every((word) => word.redirect || literal(word))
      )
        continue;
      inert.add(start - 1);
      const { first } = shellInvocation(candidate.args);
      for (let k = start + (first === -1 ? data : first); k < list.length; k++)
        inert.add(k);
    }
    return candidates.filter(
      (candidate) => !inert.has(list.length - candidate.args.length - 1),
    );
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
    const firstWord = commandStart(words);
    const ifs = ifsCandidates(variables);
    const unknown: ShellWord[] = [];
    // The word as written that each word of an expanded list comes from.
    const origins = new Map<ShellWord, ShellWord>();
    let changed = false;
    // Words that are code, not arguments: a command's name (simple checks
    // the words after an unknown one), eval's words and a shell's -c
    // payload. Unknown code is not covered, as a script is not.
    const codeWords = new Set<number>();
    const notCode: number[] = [];
    // The words that hold text of a line a runner runs, and the runner: a
    // value the check does not know there is code no reading can check,
    // and no rewrite makes it known (task 00dfd2b1).
    const runnerWords = new Map<number, string>();
    for (const candidate of commandCandidates(words)) {
      const start = words.length - candidate.args.length;
      codeWords.add(start - 1);
      // A runner's line is no code word: an unknown word there stays
      // refused as a word of the runner (task 00dfd2b1).
      for (const payload of commandPayloads(candidate, variables))
        for (const k of payload.at)
          if (!payload.runner) codeWords.add(start + k);
          else runnerWords.set(start + k, candidate.name);
      for (const k of runnerOperands(candidate))
        runnerWords.set(start + k, candidate.name);
      // An unknown first operand of a shell may be an option: then a later
      // word is the code, and it is no code word itself.
      if (POSIX_SHELLS.includes(candidate.name)) {
        for (const call of shellInvocations(candidate.args))
          if (!shellFirstOperandFixed(candidate.args, call))
            notCode.push(start + call.first);
      }
    }
    for (const k of notCode) codeWords.delete(k);
    const sedWords = sedScriptWords(words);
    // The words a command only reads whatever their value, and the filter
    // graphs, whose pieces are targets of their own (see below).
    const readOnce = new Set<ShellWord>();
    const graphs = new Set<ShellWord>();
    for (const candidate of commandCandidates(words)) {
      for (const word of unlistedReadOnce(candidate)) readOnce.add(word);
      for (const word of candidate.args)
        if (unlistedGraph(candidate, word)) graphs.add(word);
    }
    const unknownText = (word: ShellWord): boolean => {
      if (word.outputAt?.length) return true;
      if (!word.refs?.length) return false;
      const { unresolvable, unknownValue } = expandWord(word, variables);
      return unresolvable || unknownValue;
    };
    const runnerUnknown: { word: ShellWord; name: string }[] = [];
    const alternatives = words.map((word, index): ShellWord[][] => {
      const runner = runnerWords.get(index);
      if (runner !== undefined && unknownText(word))
        runnerUnknown.push({ word, name: runner });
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
      // A glob can match a name that starts with - (task fbfeac7f).
      if (!code && !word.refs && leadingGlob(word)) unknown.push(word);
      if (!word.refs) return [[word]];
      const all = code ? null : positionalFields(word, variables);
      if (all) {
        changed = true;
        for (const field of all.flat()) {
          origins.set(field, word);
          const call = memo?.calls?.get(word);
          if (call !== undefined) memo?.calls?.set(field, call);
        }
        return all;
      }
      // Code is checked with the values the line sets even where eval or
      // source may change them: `P='touch …'; eval "$P"`.
      // A word read once may hold more values than the cap of a word list
      // (`$l,$l` over a loop of 7).
      const expansion = expandWord(
        word,
        code ? valuesSetOnLine(variables) : variables,
        !code && readOnce.has(word) ? READ_ONCE_CAP : VARIABLE_VALUE_CAP,
      );
      if (
        expansion.unresolvable ||
        (!code && (expansion.unknownValue || expansion.results.some(globFirst)))
      )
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
            fields.map((text) => {
              const field: ShellWord = {
                text,
                quoted: word.quoted,
                dynamic: /[$`*?[\]{}]/.test(text),
                raw: text,
                ...(word.outputAt ? { outputAt: word.outputAt } : {}),
              };
              origins.set(field, word);
              // A word of a call of the line's own function (lineCalls).
              const call = memo?.calls?.get(word);
              if (call !== undefined) memo?.calls?.set(field, call);
              return field;
            }),
          );
        }
      }
      return [...lists.values()];
    });
    // A word a command only reads whatever its value (an option's read
    // value, an operand it only reads) gives one word list where each
    // known value is one field that cannot start with - (task 84e05fad).
    // Such a filter graph is checked with each value in one more list,
    // the other words at their first value: its pieces are targets of
    // their own, and it changes no other word.
    const varying = new Map<number, ShellWord[][]>();
    alternatives.forEach((lists, i) => {
      if (
        lists.length > 1 &&
        (readOnce.has(words[i]) || graphs.has(words[i])) &&
        lists.every(
          (list) =>
            list.length === 1 &&
            !list[0].dynamic &&
            !list[0].text.startsWith("-"),
        )
      ) {
        if (graphs.has(words[i])) varying.set(i, lists.slice(1));
        alternatives[i] = [lists[0]];
      }
    });
    const combinations = alternatives.reduce(
      (count, lists) => count * lists.length,
      1,
    );
    let advice = new Map<ShellWord, Advice>();
    if (combinations > VARIABLE_VALUE_CAP) {
      unknown.push(...words.filter((_, i) => alternatives[i].length > 1));
      // Past the cap, a word one rewrite makes read still shows that line,
      // which the check then reads again: -ss "$t" counts once.
      advice = dropReadWords(words, [...unknown], firstWord);
    } else advice = dropReadWords(words, unknown, firstWord);
    // In a runner's line, -- before a word is a word of the line, not the
    // runner's end of options (`parallel gzip ::: -- "$f"` runs `gzip
    // --`): such a word shows no fix that moves it after one.
    for (const k of runnerWords.keys()) {
      const kind = advice.get(words[k])?.kind;
      if (kind === "dash" || kind === "move") advice.delete(words[k]);
    }
    // Each word list bash may make, when there are at most the cap.
    const expandedLists = (): ShellWord[][] | null => {
      if (combinations > VARIABLE_VALUE_CAP) return null;
      let lists: ShellWord[][] = [[]];
      for (const options of alternatives)
        lists = lists.flatMap((list) =>
          options.map((option) => [...list, ...option]),
        );
      for (const [i, others] of varying)
        for (const other of others)
          lists.push(
            alternatives.flatMap((options, j) =>
              j === i ? other : options[0],
            ),
          );
      return lists;
    };
    if (runnerUnknown.length) {
      decision = denyUnknownWord(runnerUnknown[0].word, runnerUnknown[0].name);
      return;
    }
    if (unknown.length) {
      // A name word with an expansion may name any command. A command
      // whose writes the hook reads from its words may write through an
      // unknown word even where it writes nothing as written:
      // read i; curl localhost/$i with i='x -o /path'. A wrapper counts
      // only for an unknown word among its own words; the command it runs
      // is a candidate of its own.
      const isUnknown = (word: ShellWord) =>
        unknown.includes(origins.get(word) ?? word);
      const mayWrite = (list: ShellWord[]) =>
        activeCandidates(list).find((candidate) => {
          const start = list.length - candidate.args.length;
          const nameWord = list[start - 1];
          return (
            unknown.includes(nameWord) ||
            Boolean(nameWord?.refs) ||
            Boolean(nameWord?.outputAt) ||
            CODE_COMMANDS.includes(candidate.name) ||
            writeTargets(candidate).length > 0 ||
            (writesFromWords(candidate) &&
              (!candidate.wrapper ||
                candidate.args
                  .slice(0, wrapperOwnEnd(candidate))
                  .some(isUnknown)))
          );
        });
      // An expansion can make the write: x=-o; curl $x "$f". Past the cap
      // of word lists, a command that writes through its words may.
      const lists = changed ? expandedLists() : [];
      const writer =
        mayWrite(words) ??
        (lists === null
          ? activeCandidates(words).find(writesFromWords)
          : lists.map(mayWrite).find(Boolean));
      const fix = advice.get(unknown[0]);
      if (writer)
        decision =
          fix?.kind === "quote" || fix?.kind === "dash"
            ? denyFixableWord(
                unknown[0],
                writer.name,
                fix,
                rewrite(unknown[0], fix.fixed),
              )
            : fix?.kind === "join"
              ? denyJoinWord(
                  unknown[0],
                  writer.name,
                  fix.option.text,
                  fix.fixed,
                  fix.operand,
                  rewrite(unknown[0], fix.fixed, fix.option),
                  fix.operand
                    ? rewrite(unknown[0], fix.operand, fix.option)
                    : null,
                )
              : fix?.kind === "value"
                ? denyValueWord(unknown[0], writer.name, fix.option ?? "")
                : fix?.kind === "lead"
                  ? denyLeadWord(unknown[0], writer.name, Boolean(fix.name))
                  : fix?.kind === "move"
                    ? denyLeadWord(
                        unknown[0],
                        writer.name,
                        Boolean(fix.name),
                        moveRewrite(unknown[0], fix.moved, fix.marker),
                      )
                    : denyUnknownWord(unknown[0], writer.name);
      return;
    }
    if (!changed) return;
    const lists = expandedLists() ?? [];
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
    const fromLine = linePayloads(command);
    // A function call's argument lines carry the values the line gives,
    // and run where the line may move them (callsMove, task 52b95e34).
    const away = typeof move === "string" ? namedMove(move, start) : null;
    const calls: DirectorySet = callsMove(command, fromLine.calls)
      ? new Set([away ?? UNKNOWN_DIRECTORY])
      : start;
    const payloads = [
      ...fromLine.texts.map((text) => ({
        text,
        values: variables,
        directories,
      })),
      ...fromLine.calls.map((text) => ({
        text,
        values: callVariables(variables),
        directories: calls,
      })),
    ];
    for (const payload of payloads) {
      const nested = shellWriteFlow(
        payload.text,
        initialCwd,
        shell,
        depth + 1,
        payload.directories,
        cdSearch,
        payload.values,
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

/** How many values one word a command only reads may expand to (task
 *  84e05fad): the word gives one word list, whatever their number. */
const READ_ONCE_CAP = 1024;

/** How many words of one line a refusal fixes in turn. */
const FIX_ROUNDS = 8;

/**
 * The check of a Bash command. A refusal of a word that one change in how
 * it is written makes pass shows the line with that change, once the check
 * allows the line: each round fixes the next refused word. When no round
 * gives a line the check allows, the refusal is the one that stopped the
 * rounds, which names what no rewrite fixes (task fbfeac7f).
 */
export function checkBashSafety(
  commandValue: unknown,
  cwd: unknown,
  codexHome: string | null | undefined,
  shell: AgentShell,
): PolicyDecision {
  const first = checkBashOnce(commandValue, cwd, codexHome, shell);
  const pending = lineFixes.get(first);
  if (!pending) return first;
  // The line each round of fixes ends at, and the check's last word on it.
  const settle = (start: string) => {
    let line = start;
    let last: PolicyDecision = first;
    for (let round = 0; round < FIX_ROUNDS; round++) {
      const next = checkBashOnce(line, cwd, codexHome, shell);
      if (next.decision === "allow") return { line, last: null };
      last = next;
      const more = lineFixes.get(next);
      if (!more) break;
      line = more.line;
    }
    return { line, last };
  };
  const { line, last } = settle(pending.line);
  if (last === null) {
    const second = pending.second === undefined ? null : settle(pending.second);
    return {
      decision: "deny",
      reason: pending.shown(
        line,
        second && second.last === null ? second.line : undefined,
      ),
      fix: line,
    };
  }
  // The refusal no rewrite fixes holds for the line as written too: it
  // names the word or target that blocks it. Its echo shows that line.
  if (last.decision !== "deny") return last;
  return {
    decision: "deny",
    reason: last.reason.replaceAll(
      `\n\nCommand: ${line}`,
      `\n\nCommand: ${String(commandValue)}`,
    ),
  };
}

function checkBashOnce(
  commandValue: unknown,
  cwd: unknown,
  codexHome: string | null | undefined,
  shell: AgentShell,
): PolicyDecision {
  const outer = memo;
  setEvaluationMemo({
    parses: [0, 1, 2, 3].map(() => new Map<string, ShellWord[][]>()),
    lines: new Map(),
    commands: [0, 1].map(() => new Map<string, EffectiveCommand[]>()),
    candidates: new WeakMap(),
    variables: new Map(),
    linePayloads: new Map(),
    pastWalkCap: false,
    calls: new WeakMap(),
    payloads: {
      left: PAYLOAD_READ_CAP,
      text: PAYLOAD_TEXT_CAP + 4 * String(commandValue).length,
    },
  });
  try {
    if (typeof commandValue === "string")
      memo!.functions = lineFunctions(commandValue);
    return checkBashCommand(commandValue, cwd, codexHome, shell);
  } catch (error) {
    // Nested past NESTING_CAP, or past the payload budget: no check sees
    // every command the line may run.
    if (error instanceof TooDeep) return denyPastCap();
    throw error;
  } finally {
    setEvaluationMemo(outer);
  }
}

/** The first offset in a word where a value the hook does not know
 *  starts, or Infinity. */
function unknownOffset(word: ShellWord): number {
  return Math.min(
    ...(word.refs ?? []).map((ref) => ref.at),
    ...(word.outputAt ?? []).map((output) => output.at),
  );
}

/**
 * A word of env the hook cannot read (task dcfc28eb): before the command,
 * it may be an option (-S runs a split string, -C changes the folder) or
 * set any name, and an -S value is a command line. A value of a literal
 * NAME= sets only that name. -a/--argv0 takes a value (coreutils 9.5).
 */
function envUnreadWord(args: ShellWord[]): ShellWord | null {
  const words = args.filter((word) => !word.redirect);
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const text = word.text;
    const unknownAt = unknownOffset(word);
    if (text === "--") {
      const next = words[i + 1];
      return next && Number.isFinite(unknownOffset(next)) ? next : null;
    }
    // A bare - is -i.
    if (text === "-") continue;
    if (text.startsWith("-")) {
      if (Number.isFinite(unknownAt)) return word;
      let value: ShellWord | undefined;
      let split = false;
      if (text.startsWith("--")) {
        const eq = text.indexOf("=");
        const bare = (eq === -1 ? text : text.slice(0, eq)).slice(2);
        const long = ["unset", "chdir", "split-string", "argv0"].find((name) =>
          name.startsWith(bare),
        );
        if (!long) continue;
        split = long === "split-string";
        value = eq === -1 ? words[++i] : undefined;
      } else
        for (let j = 1; j < text.length; j++) {
          if (!"uCSa".includes(text[j])) continue;
          split = text[j] === "S";
          if (j === text.length - 1) value = words[++i];
          break;
        }
      if (split && value && Number.isFinite(unknownOffset(value))) return value;
      continue;
    }
    const eq = text.indexOf("=");
    if (unknownAt < (eq === -1 ? text.length : eq)) return word;
    if (eq !== -1 && ASSIGNMENT.test(text)) continue;
    return null;
  }
  return null;
}

/**
 * A variable a program on the line reads options from, that the line
 * names in any word as bash gives it (TAR_OPTIONS=..., export, read; task
 * dcfc28eb), and an env word the hook cannot read.
 */
function environmentDecision(command: string): PolicyDecision | null {
  const texts = new Set<string>();
  for (const line of commandLines(command)) {
    const stripped = stripHeredocBodies(line);
    for (const words of withNamesExpanded(
      stripped,
      parseCommands(stripped, true, true),
    ))
      for (const word of words) texts.add(word.text);
  }
  // Every command the line runs, also through find -exec and xargs.
  const programs = new Set<string>();
  for (const candidate of collectCommands(command)) {
    programs.add(candidate.name);
    if (candidate.name !== "env") continue;
    const word = envUnreadWord(candidate.args);
    if (word) return denyUnknownWord(word, "env");
  }
  for (const program of programs)
    for (const name of [
      ...writerVariables(program),
      ...(READER_OPTION_VARIABLES[program] ?? []),
    ])
      for (const text of texts)
        if (
          text === name ||
          text.startsWith(`${name}=`) ||
          text.startsWith(`${name}+=`)
        )
          return denyOptionVariable(name, program);
  return null;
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
  if (findRunsPastCap(command)) return denyPastCap();
  // Past the wrapper or candidate budget no check sees every command the
  // line may run.
  if (memo?.pastWalkCap) return denyPastCap();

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

  const environment = environmentDecision(command);
  if (environment) return environment;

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
      const reason =
        destructiveReason(words, runsLn) ??
        xargsRunLists(stripped, words)
          .map((run) => destructiveReason(run, runsLn, true))
          .find(Boolean);
      if (reason) return denyMessage(reason, command);
    }
  }

  // The checks above can build lists the first walk did not (an expanded
  // payload, for example), and each list has its own walk budgets. Read
  // the flag again so that no check order can let a cut walk through.
  if (memo?.pastWalkCap) return denyPastCap();
  // Last, so that a check that reads the line gives its own reason first.
  const gitReason = commandLines(command).map(gitUnreadSetting).find(Boolean);
  if (gitReason) return denyMessage(gitReason, command);
  if (commandLines(command).some((line) => linePayloads(line).unknown))
    return denyUnreadValue(command);
  return allow();
}
