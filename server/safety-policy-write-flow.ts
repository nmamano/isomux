/**
 * Where each command of a line writes, and in which directory.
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
import {
  type AgentShell,
  deny,
  denyMessage,
  denyPastCap,
  isAtOrBelowStateRoot,
  policyCwd,
  type PolicyDecision,
  resolvePath,
} from "./safety-policy-core.ts";
import {
  type Advice,
  denyAnyPath,
  denyCodeOption,
  denyFixableWord,
  denyJoinWord,
  denyLeadWord,
  denyPatchText,
  denyRunnerText,
  denySedScript,
  denyEmptyStart,
  denyShellPath,
  denySqliteArchive,
  denySqliteNonce,
  denySqliteText,
  denyUnknownWord,
  denyValueWord,
  lineFixes,
  writtenBy,
} from "./safety-policy-denials.ts";
import {
  callsMove,
  cdOperands,
  callVariables,
  collectCommands,
  commandPayloads,
  findBudget,
  linePayloads,
  POSIX_SHELLS,
  type DataMove,
  shellDataMoves,
  shellFirstOperandFixed,
  shellInvocations,
  takeFindRuns,
  takeXargsRuns,
  valuesSetOnLine,
} from "./safety-policy-payloads.ts";
import {
  ASSIGNMENT,
  type EffectiveCommand,
  type LineWord,
  type FindBudget,
  positionalAt,
  lineFunction,
  type LinePayloads,
  memo,
  type ShellCall,
  type ShellSyntax,
  type Payload,
  type ShellWord,
  type Variable,
  type Variables,
  type LinePositional,
} from "./safety-policy-words.ts";
import { stripHeredocBodies } from "./safety-policy-scan.ts";
import { parseCommands } from "./safety-policy-shell.ts";
import {
  denyTeeOutput,
  inShellFolder,
  lineCalls,
  unreadTeeOutput,
} from "./safety-policy-unlisted.ts";
import { lineRewrites } from "./safety-policy-line-fixes.ts";
import {
  DIRECTORY_COMMANDS,
  expandTilde,
  expandVariables,
  expandWord,
  spendPayload,
  ifsCandidates,
  leadingGlob,
  lineMayMove,
  lineMove,
  pwdIsBashs,
  seededVariables,
  splitFields,
  takeDotReadings,
  VARIABLE_VALUE_CAP,
} from "./safety-policy-expansion.ts";
import {
  childVariables,
  collectVariables,
  LOOP_KEYWORDS,
  loopStarts,
  withVariable,
} from "./safety-policy-variables.ts";
import {
  dotReadings,
  attributeSelector,
  expandWordBraces,
  globMayHoldStateRoot,
  globMayReachStateRoot,
  hasGlob,
  holdsStateRoot,
  mayBeDotSegment,
  mayNameIsomuxSegment,
  namesIsomuxSegment,
  namesProtectedFolder,
} from "./safety-policy-state-glob.ts";
import {
  linePositional,
  positionalFields,
  shellLinePositional,
} from "./safety-policy-positional.ts";
import type { ReadCheck } from "./safety-policy-read-flow.ts";
import { runsShellText } from "./safety-policy-functions.ts";
import { gitSearchDecision } from "./safety-policy-store-search.ts";
import { literalTilde } from "./safety-policy-quoting.ts";
import {
  containerRefusal,
  mountOpenTargets,
  mountTargets,
} from "./safety-policy-mounts.ts";
import {
  globSystemdWrite,
  protectedSystemdReason,
  protectedSystemdWrite,
} from "./safety-policy-rules.ts";
import {
  codeOption,
  dynamicDirectoryTarget,
  FILE_WRITE_VARIABLES,
  fileWriteValues,
  optionLayout,
  passedAssignments,
  remoteHostName,
  rsyncDestinationWrites,
  sedHoledWords,
  sedScript,
  sedScriptWords,
  strayHoledWord,
  unlistedGraph,
  unlistedReadOnce,
  unlistedWriter,
  wrapperOwnEnd,
  writesFromWords,
  writeTargets,
} from "./safety-policy-programs.ts";
import { commandStart, wordReadings } from "./safety-policy-word-reading.ts";
import { commandCandidates } from "./safety-policy-wrappers.ts";
import {
  gitApplyUnsafe,
  patchRefusal,
  sqliteDatabaseWord,
  sqliteRefusal,
} from "./safety-policy-scripted.ts";
import {
  runnerCode,
  runnerOperands,
  screenCode,
} from "./safety-policy-runners.ts";
import { lineReadings, unreadPaths } from "./safety-policy-line-words.ts";
import { denyRemotePath, unreadRemotePaths } from "./safety-policy-remote.ts";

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

// null means the envelope omitted cwd; UNKNOWN_DIRECTORY means a shell operation
// made it unresolvable; a NamedMove means only a command named by an
// expansion (movedBy, as written) may have moved it. Keep the causes separate
// for the denial message.
const UNKNOWN_DIRECTORY = Symbol("unknown shell directory");
type NamedMove = { movedBy: string };
// A folder a cd or a wrapper names through a value ($HOME, a name of the
// line): unknown to the write rules, which refuse a relative write there,
// and known to the read rules (task ea403755).
type ReadFolder = { reads: string };
// The folder a shell starts in, for a data word of its script, where only
// that script may move first and the check cannot read it (DataMove, task
// 03af12ae).
type UnreadMove = { unreadFrom: string };
type ShellDirectory =
  | string
  | null
  | typeof UNKNOWN_DIRECTORY
  | NamedMove
  | ReadFolder
  | UnreadMove;
type DirectorySet = Set<ShellDirectory>;
type DirectoryFlow = { success: DirectorySet; failure: DirectorySet };

/** The most folders one command may be in: each relative cd before a ;
 *  doubles them. Past it the folder is unknown. */
const DIRECTORY_CAP = 256;

/** The most checks of a command with $PWD, one per folder it may be in, for
 *  all commands of a line. Past it the folder is unknown there. */
const FOLDER_CHECK_CAP = 1024;

function directorySet(directories: ShellDirectory[]): DirectorySet {
  const set = new Set(directories);
  return set.size > DIRECTORY_CAP ? new Set([UNKNOWN_DIRECTORY]) : set;
}

function unionDirectories(...sets: DirectorySet[]): DirectorySet {
  return directorySet(sets.flatMap((set) => [...set]));
}

const unreadFromOf = (directory: ShellDirectory): string | null =>
  directory !== null &&
  typeof directory === "object" &&
  "unreadFrom" in directory
    ? directory.unreadFrom
    : null;

const readFolderOf = (directory: ShellDirectory): string | null =>
  typeof directory === "string"
    ? directory
    : directory !== null &&
        typeof directory === "object" &&
        "reads" in directory
      ? directory.reads
      : null;

/** Commands whose words are code: an unknown word there may run anything.
 *  The commands whose writes the hook reads from their words are
 *  writesFromWords. */
const CODE_COMMANDS = [...SHELL_COMMANDS, "eval"];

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

/** The nesting level from which a line's payloads are not read. */
const PAYLOAD_DEPTH = 4;

type WriteShell = AgentShell & {
  removals: LineRemovals;
  reads: ReadCheck;
  /** One ReadFolder per path, so that sets dedupe. */
  readFolders: Map<string, ReadFolder>;
  /** How many more times a command with $PWD is checked for one folder. */
  folderChecks: { left: number };
  /** The whole line, and whether it names a protected folder, once asked. */
  line: string;
  namesProtected?: boolean;
  /** Whether a cd of the whole line names one, once asked
   *  (movesToProtected). */
  movesToProtected?: boolean;
  /** Set for a line that takes a refusal away (lineMayWrite): whether a
   *  payload past PAYLOAD_DEPTH was not read. */
  unread?: { past: boolean };
};

export function shellWriteDecision(
  command: string,
  initialCwd: unknown,
  shell: AgentShell,
  reads: ReadCheck,
): PolicyDecision | null {
  const removals = lineRemovals(command);
  return shellWriteFlow(
    command,
    initialCwd,
    {
      ...shell,
      removals,
      reads,
      readFolders: new Map(),
      folderChecks: { left: FOLDER_CHECK_CAP },
      line: command,
    },
    0,
  ).decision;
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
  // The second read of the line: the folders $PWD is at each command, by its
  // place in commandNodes.
  pwdAt?: PwdFolders[],
  // The payload the line is, when a command of the line above may run it.
  payload?: Payload,
): { decision: PolicyDecision | null; flow: DirectoryFlow } {
  // CDPATH and cdable_vars can send a relative cd anywhere, so with either
  // named on the line such a cd leaves the directory unresolved.
  const cdSearch =
    inheritedCdSearch || /\b(?:CDPATH|cdable_vars)\b/.test(command);
  const syntax: ShellSyntax[] = [];
  const stripped = stripHeredocBodies(command);
  parseCommands(stripped, true, true, syntax);
  const inputs = takeInputs(syntax);
  if (memo?.calls) lineCalls(stripped, syntax, memo.calls);
  const { rewrite, outerFix, moveRewrite } = lineRewrites(
    command,
    stripped,
    syntax,
    depth === 0 || fixable,
  );
  // The positional parameters' values reach every value the line reads.
  const seed = inheritedVariables ?? seededVariables(shell, initialCwd);
  const readNames = (parameters?: LinePositional, pwd = seed.get("PWD")) =>
    collectVariables(
      syntax,
      Object.assign(pwd ? new Map(seed).set("PWD", pwd) : new Map(seed), {
        untrackedUnknown: seed.untrackedUnknown,
        home: seed.home,
        positional: parameters?.all,
        linePositional: parameters,
      }),
      0,
      undefined,
      false,
      pwdAt && new Map(commandNodes(syntax).map((node, k) => [node, pwdAt[k]])),
    );
  // An argument of a call may be a name the line sets ($t). The names are
  // read for it with the parameters unknown, and PWD too on a line that may
  // move, so a name that gets its value from one of them is unknown there.
  // They are read once more with the parameters it gives.
  const lineMoves = lineMayMove(syntax);
  let named: Variables | undefined;
  const parameters = linePositional(
    stripped,
    syntax,
    () => (named ??= readNames(undefined, lineMoves ? UNKNOWN_PWD : undefined)),
    inheritedPositional,
  );
  const variables = readNames(parameters);
  // A shell's words here are all it gets (shellLinePositional), except in
  // a find or xargs run (runDepth > 0).
  const exactLevel = depth === 0 || inheritedPositional !== undefined;
  let runDepth = 0;
  // The commands that read a pipe.
  const pipedNodes = new WeakSet<ShellSyntax>();
  // Whether PWD holds the shell folder: the line does not set it. Then
  // $PWD in a word of a command is its folder, where the check knows that
  // (inShellFolder, task 024ad5ad).
  const pwdIsFolder = pwdIsBashs(variables);
  // bash sets PWD at each directory change: after one, it is unknown.
  if (lineMoves)
    variables.set("PWD", { ...UNKNOWN_PWD, lineSet: !pwdIsFolder });
  // The folders in which each command that gives a name a value with $PWD in
  // it may run.
  const pwdFolders = new Map<ShellSyntax, Set<string | null>>();
  const arrays = arrayElements(syntax);
  let decision: PolicyDecision | null = null;
  // The last systemd refusal, and the same one with another target line.
  let systemdDenial: {
    decision: PolicyDecision;
    shown: (word: string) => PolicyDecision;
  } | null = null;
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
      if (decision && decision !== before)
        decision =
          decision === systemdDenial?.decision
            ? systemdDenial.shown(target.shown)
            : denyShellPath(target.shown, true, undefined, writer);
      return;
    }
    if (
      target.possible &&
      (target.refs?.length ||
        target.outputAt?.length ||
        target.open !== undefined)
    ) {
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
    // A word of an expanded list tells where its unknown part starts.
    const { open } = target;
    const value =
      open === undefined
        ? expandWord(target, variables)
        : {
            unresolvable: false,
            results: [
              [
                { text: target.text.slice(0, open) },
                { text: target.text.slice(open), hole: true },
              ],
            ],
          };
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
    const globs = new Set<string>();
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
      // A whole known value with a glob character (a for loop over *.pdf)
      // is checked as that glob written in the command. A literal value
      // (F='*', a loop glob with no match) differs only in a segment with
      // a glob character, which cannot be a segment of the state root.
      const special = text.search(/[*?[\]{}]/);
      if (special !== -1 && !hole && !target.mount) {
        add(text, globs);
        continue;
      }
      // A glob character after a hole, or in a mount value: cut there.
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
      // A whole known value of a word keeps the folder rule. An empty one
      // names no file, as an empty word does (unlistedTargets).
      if (!hole) {
        if (text) add(text, target.possible === "word" ? words : texts);
      }
      // An unknown start where options have not ended is refused as a
      // word that may be an option, with its fix (dropReadWords).
      else if (!text) {
        if (target.written) {
          anyPath();
          return;
        }
        if (target.ended) texts.add("*");
      } else {
        // $() in known text is a number (numberEverything).
        const start = text.replaceAll("$()", "0");
        add(`${start}*`);
        add(`${start}*/**`);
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
          ...(target.onlyRead ? { onlyRead: true as const } : {}),
        },
        directories,
        writer,
      );
      if (decision) return;
    }
    for (const text of globs) {
      checkTarget(
        {
          text,
          raw: text,
          quoted: false,
          dynamic: true,
          possible: "word",
          ...(target.ended ? { ended: true as const } : {}),
          ...(target.written ? { written: true as const } : {}),
          ...(target.onlyRead ? { onlyRead: true as const } : {}),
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
          ...(target.onlyRead ? { onlyRead: true as const } : {}),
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
    // reading stays (task 3a80e07f). So is one in a value (D='~').
    const literal = literalTilde(target);
    const named = results
      .filter(
        ({ text: value, raws }) =>
          value.startsWith("~") &&
          (literal ||
            raws.some(
              (raw) =>
                raw.includes("~") &&
                literalTilde({ text: value, quoted: false, raw }),
            )),
      )
      .map((result) => ({ ...result, text: `./${result.text}` }));
    const tilde = expandTilde([...results, ...named], variables);
    if (state || tilde.state) {
      decision = denyStateRoot();
      return;
    }
    if (unresolvable || unknown || tilde.unresolvable) {
      decision = denyShellPath(target.text, true, undefined, writer);
      return;
    }
    // The target when the variable it starts with is empty: only a glob
    // there reaches office state, so its refusal comes after the others.
    const start = /^\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))(?=\/)/.exec(text);
    const afterStart =
      start &&
      variables
        .get(start[1] ?? start[2])
        ?.values.some((value) => value.text === "")
        ? text.slice(start[0].length)
        : null;
    let emptyStart = false;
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
        // In a script's argument the word is more likely a search text
        // (POST .*), so it is refused only where a reading reaches a
        // protected path (task 2ae9da19).
        const readings = payload?.unseen ? dotReadings(result.text) : null;
        if (!readings || !takeDotReadings(readings.length)) {
          decision = denyShellPath(target.text, true, undefined, writer);
          return;
        }
        // A . or .. that is only a folder above the state root is no
        // refusal: in ~/project, .. is one for every such text.
        const dots: ShellWord = target.possible
          ? { ...target, possible: "part" }
          : target;
        for (const text of readings)
          if (
            checkResolved(text, dots, directories, hasGlob(text), false, writer)
          )
            return;
      }
      if (
        glob &&
        result.text === afterStart &&
        !isAtOrBelowStateRoot(afterStart) &&
        globMayReachStateRoot(afterStart, shell.home)
      ) {
        emptyStart = true;
        continue;
      }
      if (checkResolved(result.text, target, directories, glob, false, writer))
        return;
    }
    if (emptyStart) decision = denyEmptyStart(target.text, start![0], writer);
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
      if (target.search) {
        const search = gitSearchDecision(target.search, text, directory);
        if (search?.decision === "deny") {
          decision = search;
          return true;
        }
        // An exclusion is judged in each folder, so one the check does not
        // know leaves the word a write target.
        if (search && [...directories].every((at) => resolvePath(".", at)))
          continue;
      }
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
      // A script the check cannot read may run this argument, after a move
      // or not, or run none of them: the target is judged in the folder the
      // shell starts in (task 03af12ae). A glob in an argument line first,
      // as after a script file; a plain word there is skipped below.
      const from = resolved === null ? unreadFromOf(directory) : null;
      const start = from === null ? null : new Set([from]);
      if (
        start !== null &&
        target.possible &&
        glob &&
        payload?.unseen &&
        checkResolved(text, target, start, glob, knownOnly, writer)
      )
        return true;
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
      // Any other target there is refused only where the start folder makes
      // it protected, or where the line names a protected folder: the
      // script may move to that one.
      if (
        start !== null &&
        !(shell.namesProtected ??= namesProtectedFolder(shell.line))
      ) {
        if (checkResolved(text, target, start, glob, knownOnly, writer))
          return true;
        continue;
      }
      // An arrow in a script's argument is text, unless the script runs it.
      // In a folder the line made unknown, its target is refused where the
      // line names a protected folder, or where it is protected in the
      // agent's folder or in the one the read rules know (task 4f6404e4).
      // A target with an expansion stays refused.
      const cwd = policyCwd(initialCwd);
      if (
        resolved === null &&
        directory !== null &&
        target.arrow &&
        payload?.unseen &&
        cwd !== null &&
        !/[$`]/.test(text) &&
        !(shell.namesProtected ??= namesProtectedFolder(shell.line))
      ) {
        const known = new Set([cwd, readFolderOf(directory) ?? cwd]);
        if (checkResolved(text, target, known, glob, knownOnly, writer))
          return true;
        continue;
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
                  "movedBy" in directory &&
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
        (glob
          ? globMayHoldStateRoot(resolved, shell.home)
          : holdsStateRoot(resolved, shell.home))
      ) {
        decision = denyFolder(
          target.shown ?? target.raw ?? target.text,
          writer,
        );
        return true;
      }
      if (resolved === null || target.onlyRead) continue;
      const named = protectedSystemdWrite(resolved, shell.units);
      const systemd =
        named ??
        (glob ? globSystemdWrite(resolved, shell.units, shell.home) : null);
      if (systemd !== null) {
        // A pattern is refused with its word, and with the reason when only
        // a match of it is protected (task 7db17d4a).
        const shown = (word: string) =>
          denyMessage(
            protectedSystemdReason(systemd),
            command,
            "ask",
            glob
              ? `Bash target: ${word}${writtenBy(writer)}` +
                  (named === null
                    ? `\n\nThis pattern can match a protected file. Write the file names in full.`
                    : "")
              : undefined,
          );
        decision = shown(target.text);
        systemdDenial = { decision, shown };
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
  const unreadMoves = new Map<string, UnreadMove>();
  const namedMove = (word: string, from: DirectorySet): ShellDirectory => {
    for (const one of from)
      if (
        one === UNKNOWN_DIRECTORY ||
        (typeof one === "object" && one !== null && "reads" in one)
      )
        return UNKNOWN_DIRECTORY;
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
          resolvePath(result.text, directory, shell.home) ??
          unreadMove(resolvePath(result.text, unreadFromOf(directory))) ??
          readFolder(resolvePath(result.text, readFolderOf(directory))),
      ),
    );
  };
  const unreadMove = (path: string | null): UnreadMove | null => {
    if (path === null) return null;
    let move = unreadMoves.get(path);
    if (!move) unreadMoves.set(path, (move = { unreadFrom: path }));
    return move;
  };
  const unreadFolders = (directories: DirectorySet): DirectorySet =>
    new Set(
      [...directories].map(
        (directory) =>
          unreadMove(policyCwd(directory) ?? unreadFromOf(directory)) ??
          UNKNOWN_DIRECTORY,
      ),
    );
  const readFolder = (path: string | null): ShellDirectory => {
    if (path === null) return UNKNOWN_DIRECTORY;
    let folder = shell.readFolders.get(path);
    if (!folder) shell.readFolders.set(path, (folder = { reads: path }));
    return folder;
  };
  // The folders a word names. One with an expansion is unknown to the write
  // rules; where each value is known, the read rules get it.
  const wordFolders = (
    word: ShellWord,
    directories: DirectorySet,
  ): DirectorySet => {
    if (!dynamicDirectoryTarget(word))
      return directorySet(resolveDirectory(word.text, directories, word));
    const { unresolvable, unknownValue, results } = expandWord(word, variables);
    const tilde = expandTilde(
      results.map((pieces) => ({
        text: pieces.map((piece) => piece.text).join(""),
        raws: [],
      })),
      variables,
    );
    if (unresolvable) return new Set([UNKNOWN_DIRECTORY]);
    // A name set under a condition keeps its known values, beside the
    // unknown one.
    const known = tilde.results.filter(
      ({ text }) => text && !/[\s$`*?[\]{}]/.test(text),
    );
    const complete =
      !unknownValue &&
      !tilde.state &&
      !tilde.unresolvable &&
      known.length === tilde.results.length;
    const folders = [...directories].flatMap((directory) =>
      known.map(({ text }) =>
        readFolder(resolvePath(text, readFolderOf(directory), shell.home)),
      ),
    );
    return directorySet(complete ? folders : [UNKNOWN_DIRECTORY, ...folders]);
  };

  // What a command reads, before what it writes (task ea403755). hasInput:
  // its stdin is a file or a pipe.
  let hasInput = false;
  const checkReads = (command: EffectiveCommand, directories: DirectorySet) => {
    decision ??= shell.reads.command(
      command,
      [...runDirectories(command, directories)].map(readFolderOf),
      hasInput,
    );
  };
  // A device is no input: rg < /dev/null searches the folder.
  const opensDevice = (word: ShellWord) =>
    expandWord(word, variables).results.some((pieces) =>
      DEVICE.test(pieces.map((piece) => piece.text).join("")),
    );
  const checkInputs = (words: ShellWord[], directories: DirectorySet) => {
    const folders = [...directories].map(readFolderOf);
    for (const word of words)
      for (const pieces of word.refs?.length
        ? expandWord(word, variables).results
        : [[word]])
        decision ??= shell.reads.input(
          pieces.map((piece) => piece.text).join(""),
          folders,
        );
  };
  // The words of a command with the values the line gives them: each at its
  // first value, then each other value in turn. Not every combination, so
  // that a long line stays cheap.
  const checkExpandedReads = (
    alternatives: ShellWord[][][],
    directories: DirectorySet,
  ) => {
    const first = alternatives.map((lists) => lists[0] ?? []);
    const check = (list: ShellWord[]) => {
      for (const command of commandCandidates(list))
        if (!decision) checkReads(command, directories);
    };
    check(first.flat());
    let left = READ_LIST_CAP;
    alternatives.forEach((lists, i) => {
      for (const other of lists.slice(1)) {
        if (decision || left-- <= 0) return;
        check(first.flatMap((words, k) => (k === i ? other : words)));
      }
    });
  };
  const {
    expandedNameMayMove,
    unknownName,
    mayMove,
    globFirst,
    dropReadWords,
    activeCandidates,
  } = wordReadings(variables);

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

  // Each command reads the positional parameters of its own place.
  const simple = (
    written: Extract<ShellSyntax, { words: ShellWord[] }>,
    directories: DirectorySet,
    split = false,
  ): DirectoryFlow => {
    const { positional } = variables;
    variables.positional = positionalAt(variables, written);
    const flow = simpleHere(written, directories, split);
    variables.positional = positional;
    return flow;
  };

  const simpleHere = (
    written: Extract<ShellSyntax, { words: ShellWord[] }>,
    directories: DirectorySet,
    split: boolean,
  ): DirectoryFlow => {
    // Substitutions run in a child shell; their cd cannot move the parent.
    // They are walked once: a walk per folder grows with each nested level.
    if (!split)
      for (const substitution of written.substitutions)
        walk(substitution, directories);
    // In more than one folder, $PWD is each in turn, with the command run
    // there.
    const namesFolder =
      pwdIsFolder &&
      !runDepth &&
      [...written.words, ...(inputs.get(written) ?? [])].some(
        (word) => inShellFolder(word, "/", true) !== word,
      );
    if (directories.size > 1 && namesFolder) {
      const left = (shell.folderChecks.left -= directories.size);
      const each: ShellDirectory[] =
        left < 0 ? [UNKNOWN_DIRECTORY] : [...directories];
      const flows = each.map((one) => simple(written, new Set([one]), true));
      return {
        success: unionDirectories(...flows.map((flow) => flow.success)),
        failure: unionDirectories(...flows.map((flow) => flow.failure)),
      };
    }
    const [folder] = directories;
    const readable = directories.size === 1 ? readFolderOf(folder) : null;
    // null: a folder the check does not know, where the line may be in a
    // protected one (task a40c9aa2). On any other line the name keeps the
    // folder the line starts in: most lines that move so
    // (cd "$(git rev-parse ...)") write nothing protected.
    if (
      namesFolder &&
      (written.words.some(givesValue) || arrays.has(written)) &&
      (readable !== null ||
        (shell.movesToProtected ??= movesToProtected(shell.line)))
    ) {
      const folders = pwdFolders.get(written) ?? new Set();
      pwdFolders.set(written, folders.add(readable));
    }
    // The words of a find or xargs run are as the shell expanded them, in
    // its own folder.
    const node =
      directories.size === 1 && typeof folder === "string" && !runDepth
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
    // Where the write rules do not know the folder, $PWD is for the read
    // rules the one they take for a relative path there.
    const readIn = readable ?? policyCwd(initialCwd);
    const inRead = (word: ShellWord) =>
      readIn === null ? word : inShellFolder(word, readIn, pwdIsFolder);
    const input = inputs.get(written)?.map(inRead);
    if (input && !decision) {
      checkInputs(input, directories);
      if (decision) return unchanged(directories);
    }
    const redirects = node.words.filter((word) => word.redirect === "output");
    const commandWords = node.words.filter(
      (word) => word.redirect !== "output",
    );
    // Its own value: a payload, a find run or an xargs run below reads
    // another input. A redirect replaces the pipe.
    const { stdin } = written;
    const inputHere = !stdin
      ? pipedNodes.has(written)
      : stdin !== "other" &&
        (stdin.redirect !== "input" || !opensDevice(stdin));
    const candidates = commandCandidates(commandWords);
    if (node === written && namesFolder) {
      hasInput = inputHere;
      for (const candidate of commandCandidates(commandWords.map(inRead)))
        checkReads(candidate, directories);
      if (decision) return unchanged(directories);
    }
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
    // checkExpandedWords reads each word list when their values are known.
    const programs = readsEachList(commandWords)
      ? activeCandidates(commandWords, true).map(nameAt)
      : active;
    for (const candidate of candidates) {
      if (!decision) {
        hasInput = inputHere;
        checkReads(candidate, directories);
        // Its write check would give its own reason.
        if (decision) return unchanged(directories);
      }
      const nestedFlows = checkCandidateWrites(
        candidate,
        redirects,
        directories,
        commandWords,
        // A shell's script file or data word: the shell runs it, so it
        // is no unlisted program (task 024ad5ad).
        !programs.includes(nameAt(candidate)),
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
      if (candidate.child) continue;
      if (candidate.name === "popd" || candidate.name === "pushd") {
        success = new Set([UNKNOWN_DIRECTORY]);
      } else if (candidate.name === "cd") {
        const target = candidate.args.find(
          (word) => !word.text.startsWith("-"),
        );
        if (!target)
          // cd with no folder goes home, cd - back.
          success = candidate.args.some((word) => word.text === "-")
            ? new Set([UNKNOWN_DIRECTORY])
            : wordFolders(HOME_WORD, directories);
        else if (cdSearch && cdMaySearch(target.text))
          success = new Set([UNKNOWN_DIRECTORY]);
        // cd ~ goes where a write to ~ does.
        else success = wordFolders(target, directories);
      }
      // eval runs its payload in this shell, so the payload's directory flow
      // becomes this command's; bash -c runs it in a child. An expansion in the
      // payload, or a payload past the nesting limit, can hold any cd.
      const evalFollows =
        candidate.name === "eval" &&
        depth < PAYLOAD_DEPTH &&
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
    hasInput = inputHere;
    if (!decision) checkExpandedWords(commandWords, redirects, directories);
    // A failed cd leaves the old directory in place. && takes only success;
    // || takes only failure; ; and newline must preserve both possibilities.
    return { success, failure };
  };

  // The values for a line that may run in another folder than its $PWD
  // names: there the check does not know $PWD, and it may be an option.
  const elsewhere = (values: Variables): Variables =>
    lineMoves && pwdIsFolder
      ? withVariable(values, "PWD", { ...variables.get("PWD")!, lineSet: true })
      : values;

  // The values for each read of a line that runs in these folders: where the
  // check knows them all, $PWD is each of them. Else the line is read twice,
  // as a line that moves is: with the folder $PWD was, which the read rules
  // take, and with an unknown one.
  const inFolders = (values: Variables, folders: DirectorySet): Variables[] => {
    if (!pwdIsFolder) return [values];
    const texts = [...folders].filter((one) => typeof one === "string");
    if (texts.length < folders.size)
      return values.get("PWD")?.unknown
        ? [values]
        : [values, withVariable(values, "PWD", UNKNOWN_PWD)];
    return [
      withVariable(values, "PWD", {
        values: texts.map((text) => ({ text, raws: [] })),
        state: false,
        unresolvable: false,
      }),
    ];
  };

  // The writes of one command: its write targets, its find runs and the
  // shell payloads it runs. Returns the directory flow of each payload.
  // Where a command runs after its wrappers' directory changes (env -C,
  // sudo -D, su -l, systemd-run). Its redirects still open in the shell's
  // directory.
  const movingShells = new WeakMap<ShellCall, DataMove>();
  const shellMoves = (call: ShellCall): DataMove => {
    let moves = movingShells.get(call);
    if (moves === undefined) {
      moves = shellDataMoves(call.name, call.args, variables);
      movingShells.set(call, moves);
    }
    return moves;
  };
  const runDirectories = (
    candidate: EffectiveCommand,
    directories: DirectorySet,
  ): DirectorySet => {
    // A command a shell's line may start at a data word ("$@") runs
    // where that line may have moved (task 52b95e34).
    const moves = candidate.dataOf?.map(shellMoves) ?? [];
    let current: DirectorySet = moves.includes("unknown")
      ? new Set([UNKNOWN_DIRECTORY])
      : moves.includes("unread")
        ? unreadFolders(directories)
        : directories;
    for (const step of candidate.cwd ?? [])
      current =
        step === "unknown"
          ? new Set([UNKNOWN_DIRECTORY])
          : step === "home"
            ? new Set(resolveDirectory("~", current))
            : wordFolders(step, current);
    return current;
  };
  /** Each text a word may have, or null when the check does not know one. */
  const knownTexts = (word: ShellWord): string[] | null => {
    if (word.open !== undefined || word.outputAt?.length) return null;
    if (!word.refs?.length) return [word.text];
    const { unresolvable, unknownValue, results } = expandWord(word, variables);
    if (unresolvable || unknownValue) return null;
    return [
      ...new Set(results.map((pieces) => pieces.map((p) => p.text).join(""))),
    ];
  };
  /** Whether every value in a command's words is known, and there are few
   *  enough word lists for checkExpandedWords to read each one. */
  const readsEachList = (words: ShellWord[]): boolean => {
    let lists = 1;
    for (const word of words)
      if (word.redirect !== "string")
        lists *= knownTexts(word)?.length ?? Infinity;
    return lists <= VARIABLE_VALUE_CAP;
  };
  /**
   * Whether a command line that a word of an unlisted program holds may write
   * where the check refuses it, or the word may be no such line
   * (safety-policy-line-words.ts). The line is read from the shell's folder
   * and from home, where a shell on another machine starts.
   */
  const lineMayWrite = (line: LineWord, directories: DirectorySet): boolean => {
    if (depth + 1 >= PAYLOAD_DEPTH) return true;
    const readings = lineReadings(line, knownTexts);
    if (!readings) return true;
    const home = new Set(resolveDirectory("~", directories));
    const texts = new Set(readings.map((one) => one.text));
    for (const text of texts) {
      spendPayload(text);
      for (const folders of [directories, home]) {
        const unread = { past: false };
        const nested = shellWriteFlow(
          text,
          initialCwd,
          { ...shell, unread },
          depth + 1,
          folders,
          cdSearch,
          childVariables(variables),
          runBudget,
        );
        if (nested.decision || unread.past) return true;
      }
    }
    for (const { text, shell: sure } of readings) {
      if (sure) continue;
      // The text as one path, with a blank in the state root's own path.
      const path = resolvePath(
        text.replace(/^\$(?:HOME|\{HOME\})(?=\/)/, "~"),
        null,
        shell.home,
      );
      if (path !== null && isAtOrBelowStateRoot(path)) return true;
      for (const one of unreadPaths(text)) {
        const denial = systemdDenial;
        checkTarget(
          {
            text: one,
            quoted: true,
            possible: "part",
            ended: true,
            ...(/[$*?[\]]/.test(one) ? { dynamic: true } : {}),
          },
          directories,
        );
        const refused = decision !== null;
        decision = null;
        systemdDenial = denial;
        if (refused) return true;
      }
    }
    return false;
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
    // Whether each line the words hold may write (lineMayWrite).
    const heldLines = new Map<LineWord, boolean>();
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
      const before = decision;
      const denial = systemdDenial;
      checkTarget(
        target,
        directories,
        target.redirect ? undefined : candidate.name,
      );
      if (target.line && !before && decision) {
        const refusal = decision;
        const refusedUnit = systemdDenial;
        decision = null;
        const holds = heldLines.get(target.line);
        const writes = holds ?? lineMayWrite(target.line, directories);
        heldLines.set(target.line, writes);
        decision = writes ? refusal : null;
        systemdDenial = writes ? refusedUnit : denial;
      }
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
        checkTarget(target, wordFolders(directory, directories), "rsync");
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
    if (text) {
      const word = candidate.args.find((one) => one.text === text);
      decision = denyRunnerText(word?.shown ?? text, candidate.name);
    }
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
    if (depth >= PAYLOAD_DEPTH) {
      if (shell.unread && commandPayloads(candidate, variables).length)
        shell.unread.past = true;
    } else {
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
              : folder === "unknown"
                ? new Set([UNKNOWN_DIRECTORY])
                : folder === "unread"
                  ? unreadFolders(directories)
                  : folder === "home"
                    ? new Set(resolveDirectory("~", directories))
                    : wordFolders(folder, directories);
          // $PWD in the line is the folder it runs in, where bash runs the
          // words as written and at once. Else it may be the folder of the
          // shell that made the words or, for a trap, of a later command.
          const ownFolder =
            (!sameShell || candidate.name === "eval") &&
            payload.at.length > 0 &&
            payload.at.every((k) => {
              const word: ShellWord | undefined = candidate.args[k];
              return (
                word !== undefined &&
                !word.refs?.length &&
                !word.outputAt?.length &&
                word.open === undefined
              );
            });
          const values = sameShell ? variables : childVariables(variables);
          const positional = shellLinePositional(
            candidate,
            payload,
            words,
            exactLevel && !runDepth,
          );
          const read = (given: Variables) =>
            shellWriteFlow(
              payload.text,
              initialCwd,
              shell,
              depth + 1,
              runIn,
              cdSearch,
              given,
              runBudget,
              Boolean(payload.whole),
              positional,
              undefined,
              payload,
            );
          const [first, second] = ownFolder
            ? inFolders(values, runIn)
            : [elsewhere(values)];
          let nested = read(first);
          if (!nested.decision && second) nested = read(second);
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
    const read = commandCandidates(words);
    // A command that only may start at an argument of a call (call) makes
    // its name no code word where a program that can write gets that word:
    // in `run dd if=F "$X"`, "$X" is a word of dd (task d3ee7d1c). The
    // line's own function (run) is no such program.
    const isWriterWord = (at: number) =>
      read.some(
        (one) =>
          at >= words.length - one.args.length &&
          !one.wrapper &&
          writesFromWords({ ...one, call: undefined }) &&
          (memo?.functions === "any" || !lineFunction(one.written ?? "")),
      );
    for (const candidate of read) {
      const start = words.length - candidate.args.length;
      if (!candidate.call || !isWriterWord(start - 1)) codeWords.add(start - 1);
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
    // A CSS attribute selector is no option of a program the check has no
    // grammar of (task 2cdefe82): such a word reaches it from a script's
    // arguments, read as a line. git and gh take a subcommand there.
    const selectorOperand = (word: ShellWord, index: number) => {
      const holders = commandCandidates(words).filter((candidate) =>
        candidate.args.includes(word),
      );
      if (
        !holders.length ||
        !holders.every(
          (candidate) =>
            unlistedWriter(candidate) &&
            !["git", "gh"].includes(candidate.name),
        )
      )
        return null;
      const selector = attributeSelector(word.raw ?? word.text);
      // Nor is any glob in a script's argument, which is more likely a
      // search text (task 2ae9da19), but where a runner may run it as a line.
      return !selector && payload?.unseen && !runnerWords.has(index)
        ? { dash: false }
        : selector;
    };
    // A selector that can match the name -: each word list is read with the
    // - in its place too.
    const dashWords = new Map<number, ShellWord>();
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
      if (!code && !word.refs && leadingGlob(word)) {
        const selector = selectorOperand(word, index);
        if (!selector) unknown.push(word);
        else if (selector.dash) {
          const dash = { text: "-", quoted: false, raw: "-", shown: word.raw };
          origins.set(dash, word);
          dashWords.set(index, dash);
          changed = true;
        }
      }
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
            fields.map(({ text, open }) => {
              const field: ShellWord = {
                text,
                quoted: word.quoted,
                dynamic: /[$`*?[\]{}]/.test(text),
                raw: text,
                ...(word.outputAt ? { outputAt: word.outputAt } : {}),
                ...(open === undefined ? {} : { open }),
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
    if (changed) {
      checkExpandedReads(alternatives, directories);
      if (decision) return;
    }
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
    const countLists = () =>
      alternatives.reduce((count, lists) => count * lists.length, 1);
    // Past the cap, a word that starts with text on the line itself
    // ("/tmp/s/$n") and has a value with an unknown part stays as written:
    // checkPossible reads each start. A word that starts with an expansion
    // is unknown there: the rules that read no word lists past the cap would
    // miss its start (P="+$s$(x)"; git push origin "$r" "$P").
    if (countLists() > VARIABLE_VALUE_CAP)
      alternatives.forEach((lists, i) => {
        const word = words[i];
        const expansions = [...(word.refs ?? []), ...(word.outputAt ?? [])];
        if (
          expansions.every((expansion) => expansion.at > 0) &&
          !word.text.startsWith("-") &&
          lists.some((list) => list[0]?.open !== undefined) &&
          lists.every((list) => list.length === 1)
        )
          alternatives[i] = [[word]];
      });
    const combinations = countLists();
    // Past the cap, a selector that can match - is refused as any glob is.
    if (combinations * (1 + dashWords.size) > VARIABLE_VALUE_CAP) {
      unknown.push(...[...dashWords.keys()].map((i) => words[i]));
      dashWords.clear();
    }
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
      const listsWith = (dashAt?: number) =>
        alternatives.reduce<ShellWord[][]>(
          (lists, options, i) =>
            lists.flatMap((list) =>
              i === dashAt
                ? [[...list, dashWords.get(i)!]]
                : options.map((option) => [...list, ...option]),
            ),
          [[]],
        );
      const lists = [undefined, ...dashWords.keys()].flatMap(listsWith);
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
      // A function of the line gets each word a fix adds or moves as a
      // parameter: only a quoted word stays the same call (task 0c9ee4d8).
      const own = writer?.written !== undefined && lineFunction(writer.written);
      const written = advice.get(unknown[0]);
      const fix = own && written?.kind !== "quote" ? undefined : written;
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
                  fix.git,
                )
              : fix?.kind === "value"
                ? denyValueWord(unknown[0], writer.name, fix.option ?? "")
                : fix?.kind === "lead"
                  ? denyLeadWord(unknown[0], writer.name, fix.git)
                  : fix?.kind === "move"
                    ? denyLeadWord(
                        unknown[0],
                        writer.name,
                        fix.git,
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
      // As in simple(): a shell's script file and data words are no program.
      const active = activeCandidates(list).map((one) => one.args.length);
      for (const candidate of commandCandidates(list)) {
        checkCandidateWrites(
          candidate,
          redirects,
          directories,
          list,
          !active.includes(candidate.args.length),
        );
        if (decision) return;
      }
    }
  };

  // Whether a loop that ended keeps its place on the line (closed, in walk):
  // not in a payload, whose line outside may define a function, nor where a
  // command may run text, which can define one or an alias.
  let ordered: boolean | undefined;
  const loopsEnd = () =>
    (ordered ??= command === memo?.command && !runsShellText(command));

  // top: the nodes are statements of the line, not of a substitution.
  const walk = (
    nodes: ShellSyntax[],
    directories: DirectorySet,
    top = false,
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
    // The same without the loops, and the first case.
    let unreadAt = Infinity;
    const markOpaque = (at: number, loop = false) => {
      opaqueAt = Math.min(opaqueAt, at);
      if (!loop) unreadAt = Math.min(unreadAt, at);
    };
    // The loop words, do and done read so far, and the separators where each
    // loop before them has ended. A loop without do and done never ends here,
    // and one more done than do shows a loop the walk did not see.
    const count = { loop: 0, do: 0, done: 0 };
    let closed: number[] = [];
    let strayDone = false;
    const loopAts: number[] = [];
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
        if (head.some((word) => word.text === "function")) markOpaque(index);
        const loops = Math.max(
          head.filter((word) => LOOP_KEYWORDS.includes(word.text)).length,
          loopStarts(words),
        );
        if (loops) {
          markOpaque(index, true);
          loopAts.push(index);
        }
        count.loop += loops;
        // A case pattern can be the word do or done.
        if (
          candidates.some(
            (one) =>
              one.name === "case" ||
              (one.coproc && one.args[0]?.text === "case"),
          )
        )
          unreadAt = Math.min(unreadAt, index);
        const first = token.words[0]?.raw;
        if (first === "do" || first === "done") count[first]++;
        if (count.done > count.do) strayDone = true;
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
        ) {
          separators.push(index);
          if (count.loop === count.do && count.do === count.done)
            closed.push(index);
        }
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
      const prefix = walk(nodes.slice(0, split), directories, top);
      return walk(
        nodes.slice(split + 1),
        unionDirectories(prefix.success, prefix.failure),
        top,
      );
    }
    // Opaque syntax has no complete command grammar. A keyword list here
    // could hide a directory change behind an unrecognized control word.
    // The shell removes quotes, so 'cd' runs cd; eval can run one. A literal
    // directory command wins over a command name from an expansion.
    let movedBy: string | null = null;
    const changesDirectory = (node: ShellSyntax) => {
      if (!("words" in node)) return false;
      const words = node.words.filter((word) => !word.redirect);
      if (words.some((word) => DIRECTORY_COMMANDS.includes(word.text)))
        return true;
      for (const candidate of commandCandidates(words)) {
        const nameWord = words[words.length - candidate.args.length - 1];
        if (!candidate.child && expandedNameMayMove(nameWord))
          movedBy ??= nameWord.raw ?? nameWord.text;
      }
      return false;
    };
    // A loop runs its body again, but no statement after its end: each such
    // statement is walked on its own, in the folders the ones before it
    // leave (task b264ec06). A loop with a directory command leaves an
    // unknown one.
    closed = closed.filter((at) => at < unreadAt);
    if (closed.length && top && opaque && !strayDone && loopsEnd()) {
      let folders = directories;
      let from = 0;
      for (const at of closed) {
        const statement = nodes.slice(from, at);
        const flow = walk(statement, folders, true);
        folders = unionDirectories(flow.success, flow.failure);
        if (
          loopAts.some((loop) => from <= loop && loop < at) &&
          statement.some(changesDirectory)
        )
          folders = unionDirectories(folders, new Set([UNKNOWN_DIRECTORY]));
        from = at + 1;
      }
      return walk(nodes.slice(from), folders, true);
    }
    const hasDirectoryChange = nodes.some(changesDirectory);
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
              if (node.right.kind === "simple")
                pipedNodes.add(node.right.command);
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
  // Where the argument lines of a function call may run when the line moves
  // only by cd to literal folders: there, or where the line starts. null: not
  // known. Only for the whole command, since a payload does not show the
  // moves of the line outside it, and only where no shell of the line runs
  // text: that text could be a cd made from parts of the arguments.
  const cdFolders = (fromLine: LinePayloads): DirectorySet | null => {
    if (
      command !== memo?.command ||
      fromLine.texts.length ||
      runsShellText(command)
    )
      return null;
    const operands = cdOperands(command, fromLine.calls);
    if (!operands) return null;
    const folders = unionDirectories(
      start,
      ...operands.map((word) => wordFolders(word, start)),
    );
    return [...folders].every((folder) => typeof folder === "string")
      ? unreadFolders(folders)
      : null;
  };
  const flow = walk(syntax, start, true);
  // The names were read with $PWD as the folders the line starts in. Where
  // the line gives one a value from it elsewhere, read the line once more,
  // with $PWD as the folders of each such command. pwdAt stops a third read.
  const seeded = new Set<string | null>(
    seed.get("PWD")?.values.map((value) => value.text),
  );
  if (
    !decision &&
    !pwdAt &&
    [...pwdFolders.values()].some((folders) =>
      [...folders, ...seeded].some(
        (one) => !folders.has(one) || !seeded.has(one),
      ),
    )
  )
    return shellWriteFlow(
      command,
      initialCwd,
      shell,
      depth,
      inheritedDirectories,
      inheritedCdSearch,
      inheritedVariables,
      runBudget,
      fixable,
      inheritedPositional,
      commandNodes(syntax).map((node) => pwdFolders.get(node)),
      payload,
    );
  // A prompt runs at each command and an alias anywhere on the line: after
  // a directory change, in a directory the hook does not know.
  if (!decision && depth < PAYLOAD_DEPTH) {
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
      ? (cdFolders(fromLine) ?? new Set([away ?? UNKNOWN_DIRECTORY]))
      : start;
    const payloads = [
      ...fromLine.texts.map((text) => ({
        text,
        values: elsewhere(variables),
        directories,
      })),
      ...fromLine.calls.map((text) => ({
        text,
        values: elsewhere(callVariables(variables)),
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

/** How many word lists of one command the read rules check
 *  (checkExpandedReads). */
const READ_LIST_CAP = 256;

const DEVICE = /^\/dev\/+(?!shm\/|fd\/|stdin$|tcp\/|udp\/)/;

/** PWD where the check does not know the folder. */
const UNKNOWN_PWD: Variable = {
  values: [],
  state: false,
  unresolvable: false,
  unknown: true,
};

type PwdFolders = ReadonlySet<string | null> | undefined;

/**
 * True when a cd or pushd of the line, also in a loop, a function, a
 * subshell or a line it runs, names a protected folder: as written, or in a
 * value the line gives. A positional parameter may be any argument of a
 * call of a function of the line, or of set.
 */
function movesToProtected(line: string): boolean {
  if (!namesProtectedFolder(line)) return false;
  const commands = collectCommands(line);
  const names = ({ args }: EffectiveCommand) =>
    args.some((word) => namesProtectedFolder(word.raw ?? word.text));
  const moves = commands.filter(({ name }) => ["cd", "pushd"].includes(name));
  return (
    moves.some(names) ||
    (moves.some(({ args }) =>
      args.some((word) => /\$\{?[0-9@*]/.test(word.text)),
    ) &&
      commands.some(
        (command) =>
          (command.name === "set" ||
            (command.written !== undefined && lineFunction(command.written))) &&
          names(command),
      ))
  );
}

/** The elements of each NAME=( ... ) of the line: the command after its (. */
function arrayElements(syntax: ShellSyntax[]): Set<ShellSyntax> {
  const found = new Set<ShellSyntax>();
  const visit = (nodes: ShellSyntax[]) =>
    nodes.forEach((node, k) => {
      if (!("words" in node)) return;
      node.substitutions.forEach(visit);
      const next = nodes[k + 1];
      if (!next || !("operator" in next) || next.operator !== "(") return;
      const name = node.words.at(-1)?.text;
      if (name && ASSIGNMENT.exec(name)?.[0] === name && nodes[k + 2])
        found.add(nodes[k + 2]);
    });
  visit(syntax);
  return found;
}

/** Each command of the line, in one order for each parse of it. */
function commandNodes(syntax: ShellSyntax[]): ShellSyntax[] {
  return syntax.flatMap((node) =>
    "words" in node ? [node, ...node.substitutions.flatMap(commandNodes)] : [],
  );
}

/** True for a word that may give a name a value: NAME=w (also of export and
 *  its kin), ${NAME:=w}, for and select. */
function givesValue(word: ShellWord): boolean {
  return (
    ASSIGNMENT.test(word.text) ||
    /\$\{[^}]*=/.test(word.text) ||
    ["for", "select"].includes(word.text)
  );
}

/** The folder of a cd with no operand. */
const HOME_WORD: ShellWord = {
  text: "$HOME",
  quoted: true,
  dynamic: true,
  refs: [{ at: 0, quoted: true }],
};

/** The input redirects of each command, taken out of its words: the read
 *  rules judge them, and no write rule sees them. */
function takeInputs(syntax: ShellSyntax[]): Map<ShellSyntax, ShellWord[]> {
  const inputs = new Map<ShellSyntax, ShellWord[]>();
  const visit = (nodes: ShellSyntax[]) => {
    for (const node of nodes) {
      if (!("words" in node)) continue;
      node.substitutions.forEach(visit);
      const input = node.words.filter((word) => word.redirect === "input");
      if (!input.length) continue;
      inputs.set(node, input);
      node.words = node.words.filter((word) => word.redirect !== "input");
    }
  };
  visit(syntax);
  return inputs;
}

/** How many values one word a command only reads may expand to (task
 *  84e05fad): the word gives one word list, whatever their number. */
const READ_ONCE_CAP = 1024;
