/**
 * What one command of a line writes: its write targets, its find and xargs
 * runs, and the lines it runs.
 */

import { dirname } from "path";
import { sedScriptEffects } from "./sed-script.ts";
import {
  deny,
  denyPastCap,
  isAtOrBelowStateRoot,
  type PolicyDecision,
  resolvePath,
} from "./safety-policy-core.ts";
import {
  denyCodeOption,
  denyPatchText,
  denyRunnerText,
  denySedScript,
  denySqliteArchive,
  denySqliteNonce,
  denySqliteText,
  lineFixes,
} from "./safety-policy-denials.ts";
import {
  commandPayloads,
  takeFindRuns,
  takeXargsRuns,
} from "./safety-policy-payloads.ts";
import type {
  EffectiveCommand,
  LineWord,
  ShellWord,
  Variables,
} from "./safety-policy-words.ts";
import { denyTeeOutput, unreadTeeOutput } from "./safety-policy-unlisted.ts";
import type { lineRewrites } from "./safety-policy-line-fixes.ts";
import {
  expandWord,
  spendPayload,
  VARIABLE_VALUE_CAP,
} from "./safety-policy-expansion.ts";
import { childVariables } from "./safety-policy-variables.ts";
import { shellLinePositional } from "./safety-policy-positional.ts";
import { containerRefusal } from "./safety-policy-mounts.ts";
import {
  codeOption,
  dynamicDirectoryTarget,
  optionLayout,
  remoteHostName,
  rsyncDestinationWrites,
  sedScript,
  writeTargets,
} from "./safety-policy-programs.ts";
import {
  gitApplyUnsafe,
  patchRefusal,
  sqliteDatabaseWord,
  sqliteRefusal,
} from "./safety-policy-scripted.ts";
import { runnerCode, screenCode } from "./safety-policy-runners.ts";
import { lineReadings, unreadPaths } from "./safety-policy-line-words.ts";
import { denyRemotePath, unreadRemotePaths } from "./safety-policy-remote.ts";
import {
  UNKNOWN_DIRECTORY,
  type ShellDirectory,
  type DirectorySet,
  type DirectoryFlow,
  PAYLOAD_DEPTH,
  type LineCheck,
  type SimpleCheck,
} from "./safety-policy-write-line.ts";
import type { lineFolders } from "./safety-policy-write-folders.ts";
import type { targetChecks } from "./safety-policy-write-targets.ts";
import type { ShellWriteFlow } from "./safety-policy-write-flow.ts";

/** What the write checks of a command use of the line, besides its LineCheck. */
type CommandParts = ReturnType<typeof lineRewrites> &
  ReturnType<typeof targetChecks> &
  ReturnType<typeof lineFolders> & {
    simple: SimpleCheck;
    shellWriteFlow: ShellWriteFlow;
    /** Whether a shell's words here are all it gets, outside a find or xargs
     *  run. */
    exactLevel: boolean;
    elsewhere: (values: Variables) => Variables;
    inFolders: (values: Variables, folders: DirectorySet) => Variables[];
  };

/** The write checks of the commands of one line. A refusal goes in
 *  ctx.decision. */
export function commandWrites(ctx: LineCheck, parts: CommandParts) {
  const { initialCwd, shell, depth, variables, cdSearch, runBudget } = ctx;
  const {
    rewrite,
    outerFix,
    checkTarget,
    checkVariableFiles,
    resolveDirectory,
    unreadFolders,
    wordFolders,
    runDirectories,
    simple,
    shellWriteFlow,
    exactLevel,
    elsewhere,
    inFolders,
  } = parts;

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
        const denial = ctx.systemdDenial;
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
        const refused = ctx.decision !== null;
        ctx.decision = null;
        ctx.systemdDenial = denial;
        if (refused) return true;
      }
    }
    return false;
  };
  // The writes of one command: its write targets, its find runs and the
  // shell payloads it runs. Returns the directory flow of each payload.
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
      if (target === database && database && !ctx.decision) {
        checkTarget(target, directories, candidate.name);
        // checkTarget sets decision; TypeScript does not see it.
        const refusal = ctx.decision as PolicyDecision | null;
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
      const before = ctx.decision;
      const denial = ctx.systemdDenial;
      checkTarget(
        target,
        directories,
        target.redirect ? undefined : candidate.name,
      );
      if (target.line && !before && ctx.decision) {
        const refusal = ctx.decision;
        const refusedUnit = ctx.systemdDenial;
        ctx.decision = null;
        const holds = heldLines.get(target.line);
        const writes = holds ?? lineMayWrite(target.line, directories);
        heldLines.set(target.line, writes);
        ctx.decision = writes ? refusal : null;
        ctx.systemdDenial = writes ? refusedUnit : denial;
      }
    }
    if (!ctx.decision)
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
    const code = ctx.decision ? null : codeOption(candidate);
    if (code) ctx.decision = denyCodeOption(code, candidate.name);
    const text = ctx.decision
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
      ctx.decision = denyRunnerText(word?.shown ?? text, candidate.name);
    }
    if (!ctx.decision && candidate.name === "sqlite3") {
      const refusal = sqliteRefusal(candidate.args);
      if (refusal?.why === "archive") ctx.decision = denySqliteArchive();
      else if (refusal?.why === "nonce") ctx.decision = denySqliteNonce();
      else if (refusal) {
        const name = words?.[words.length - candidate.args.length - 1];
        ctx.decision = denySqliteText(
          name ? rewrite(name, `${name.raw ?? name.text} -safe`) : null,
        );
      }
    }
    if (!ctx.decision)
      ctx.decision = containerRefusal(
        candidate,
        variables,
        shell.home,
        (path) =>
          [...directories].map((one) => resolvePath(path, one, shell.home)),
      );
    if (!ctx.decision) {
      const unread = unreadRemotePaths(
        candidate,
        optionLayout(candidate.name, candidate.args)?.values,
        remoteHostName(candidate),
      )[0];
      if (unread) ctx.decision = denyRemotePath(unread, candidate.name);
    }
    if (!ctx.decision) {
      const tee = unreadTeeOutput(candidate.name, candidate.args);
      if (tee) ctx.decision = denyTeeOutput(tee);
    }
    if (!ctx.decision && gitApplyUnsafe(candidate))
      ctx.decision = deny(
        `BLOCKED by Isomux safety hooks\n\n` +
          `Reason: git apply --unsafe-paths writes the files its diff names outside the work tree, and Isomux cannot check which.\n\n` +
          `Remove --unsafe-paths.`,
      );
    if (!ctx.decision && candidate.name === "patch") {
      const refusal = patchRefusal(candidate.args);
      if (refusal) ctx.decision = denyPatchText(refusal);
    }
    // A refusal of the write targets above stands: it names the target.
    if (candidate.name === "sed" && !ctx.decision) {
      const script = sedScript(candidate.args);
      if (script) {
        const effects = sedScriptEffects(script.text, script.holes);
        // An e command, a script sed refuses that may hold a file command
        // (it opens each w file as it compiles it) or an unknown value
        // outside data.
        if (!effects || effects.runs || effects.holeOutsideData)
          ctx.decision = denySedScript(script.text);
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
    if (!runs) ctx.decision = denyPastCap();
    else {
      for (const run of runs) {
        if (ctx.decision) break;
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
        ctx.runDepth++;
        simple({ words: run.words, substitutions: [] }, runDirectories);
        ctx.runDepth--;
      }
    }
    // Each run xargs makes is a command of its own, run where xargs runs.
    if (!ctx.decision) {
      const xargsRuns = takeXargsRuns(candidate, runBudget, variables);
      if (!xargsRuns) ctx.decision = denyPastCap();
      else
        for (const words of xargsRuns) {
          if (ctx.decision) break;
          ctx.runDepth++;
          simple({ words, substitutions: [] }, directories);
          ctx.runDepth--;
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
            exactLevel && !ctx.runDepth,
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
            ctx.decision = outerFix(
              nested.decision,
              payload.whole ? candidate.args[payload.at[0]] : undefined,
            );
          flows.push(nested.flow);
        }
    }
    return flows;
  };

  return { readsEachList, checkCandidateWrites };
}
