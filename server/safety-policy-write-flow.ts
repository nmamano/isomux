/**
 * Where each command of a line writes, and in which directory.
 */

import { basename } from "path";
import {
  COMMAND_KEYWORDS,
  programName,
  SHELL_COMMANDS,
  WRAPPERS,
} from "./shell-wrappers.ts";
import {
  type AgentShell,
  policyCwd,
  type PolicyDecision,
} from "./safety-policy-core.ts";
import { denyUnknownWord } from "./safety-policy-denials.ts";
import {
  callsMove,
  cdOperands,
  callVariables,
  findBudget,
  linePayloads,
} from "./safety-policy-payloads.ts";
import {
  ASSIGNMENT,
  type EffectiveCommand,
  type FindBudget,
  positionalAt,
  type LinePayloads,
  memo,
  type ShellSyntax,
  type Payload,
  type ShellWord,
  type Variables,
  type LinePositional,
} from "./safety-policy-words.ts";
import { stripHeredocBodies } from "./safety-policy-scan.ts";
import { parseCommands } from "./safety-policy-shell.ts";
import { inShellFolder, lineCalls } from "./safety-policy-unlisted.ts";
import { lineRewrites } from "./safety-policy-line-fixes.ts";
import {
  lineMayMove,
  lineMove,
  pwdIsBashs,
  seededVariables,
} from "./safety-policy-expansion.ts";
import { collectVariables, withVariable } from "./safety-policy-variables.ts";
import { linePositional } from "./safety-policy-positional.ts";
import { runsShellText } from "./safety-policy-functions.ts";
import { commandStart, wordReadings } from "./safety-policy-word-reading.ts";
import { commandCandidates } from "./safety-policy-wrappers.ts";
import {
  UNKNOWN_DIRECTORY,
  type ShellDirectory,
  type DirectorySet,
  type DirectoryFlow,
  unchanged,
  unionDirectories,
  readFolderOf,
  lineRemovals,
  PAYLOAD_DEPTH,
  type WriteShell,
  type LineCheck,
} from "./safety-policy-write-line.ts";
import { cdMaySearch, lineFolders } from "./safety-policy-write-folders.ts";
import {
  UNKNOWN_PWD,
  type PwdFolders,
  movesToProtected,
  arrayElements,
  commandNodes,
  givesValue,
} from "./safety-policy-write-pwd.ts";
import { targetChecks } from "./safety-policy-write-targets.ts";
import { commandWrites } from "./safety-policy-write-commands.ts";
import { expandedWordWrites } from "./safety-policy-write-words.ts";
import { lineWalk } from "./safety-policy-write-walk.ts";
import { type ReadCheck, lineReads } from "./safety-policy-read-flow.ts";

/** The most checks of a command with $PWD, one per folder it may be in, for
 *  all commands of a line. Past it the folder is unknown there. */
const FOLDER_CHECK_CAP = 1024;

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

/** The type of shellWriteFlow, which a group in a file of its own gets as an
 *  argument: an import would be a cycle. */
export type ShellWriteFlow = typeof shellWriteFlow;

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
  const rewrites = lineRewrites(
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
  // The commands that read a pipe.
  const pipedNodes = new WeakSet<ShellSyntax>();
  // The first command of each group in a child that the walk is in.
  const entered = new WeakSet<ShellSyntax>();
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
  const ctx: LineCheck = {
    command,
    initialCwd,
    shell,
    depth,
    variables,
    payload,
    cdSearch,
    runBudget,
    decision: null,
    systemdDenial: null,
    runDepth: 0,
    hasInput: false,
  };
  const targets = targetChecks(ctx);
  const { checkTarget, checkVariableFiles } = targets;
  const folders = lineFolders(ctx);
  const { namedMove, unreadFolders, wordFolders, runDirectories } = folders;

  const { checkReads, opensDevice, checkInputs, checkExpandedReads } =
    lineReads(ctx, runDirectories);
  const readings = wordReadings(variables);
  const { expandedNameMayMove, unknownName, mayMove, activeCandidates } =
    readings;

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
    for (let k = moving + 1; k < words.length && !ctx.decision; k++)
      if (!words[k].redirect) checkTarget(words[k], directories);
    if (!ctx.decision) return;
    let owner = moving - 1;
    while (owner > firstWord) {
      const name = programName(basename(words[owner].text));
      if (Object.hasOwn(WRAPPERS, name) || SHELL_COMMANDS.includes(name)) break;
      owner--;
    }
    ctx.decision = denyUnknownWord(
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
      !ctx.runDepth &&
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
      directories.size === 1 && typeof folder === "string" && !ctx.runDepth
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
    if (input && !ctx.decision) {
      checkInputs(input, directories);
      if (ctx.decision) return unchanged(directories);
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
      ctx.hasInput = inputHere;
      for (const candidate of commandCandidates(commandWords.map(inRead)))
        checkReads(candidate, directories);
      if (ctx.decision) return unchanged(directories);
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
      if (!ctx.decision) {
        ctx.hasInput = inputHere;
        checkReads(candidate, directories);
        // Its write check would give its own reason.
        if (ctx.decision) return unchanged(directories);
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
      // such as env or timeout cannot run the shell's own cd. In the group a
      // coproc starts, a cd moves the rest of the group.
      const inCoproc = candidate.coproc && entered.has(written);
      if (candidate.child && !inCoproc) continue;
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
    // coproc { env cd X: the cd may be of a program, which moves nothing.
    if (entered.has(written) && candidates.some((one) => one.coproc))
      success = unionDirectories(success, directories);
    if (!ctx.decision) checkMovingWord(commandWords, activeList, directories);
    ctx.hasInput = inputHere;
    if (!ctx.decision) checkExpandedWords(commandWords, redirects, directories);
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

  const { readsEachList, checkCandidateWrites } = commandWrites(ctx, {
    ...rewrites,
    ...targets,
    ...folders,
    simple,
    shellWriteFlow,
    exactLevel,
    elsewhere,
    inFolders,
  });

  const { checkExpandedWords } = expandedWordWrites(ctx, {
    ...rewrites,
    ...readings,
    checkExpandedReads,
    checkCandidateWrites,
  });

  const { walk } = lineWalk(ctx, {
    ...folders,
    ...readings,
    simple,
    pipedNodes,
    entered,
    arrays,
  });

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
    !ctx.decision &&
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
  if (!ctx.decision && depth < PAYLOAD_DEPTH) {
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
        ctx.decision = nested.decision;
        break;
      }
    }
  }
  return { decision: ctx.decision, flow };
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
