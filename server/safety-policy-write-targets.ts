/**
 * Whether a path that a command of a line may write is refused, in each folder
 * the command may run in.
 */

import { lstatSync, statSync } from "fs";
import { isAbsolute, normalize } from "path";
import {
  deny,
  denyMessage,
  isAtOrBelowStateRoot,
  policyCwd,
  type PolicyDecision,
  resolvePath,
} from "./safety-policy-core.ts";
import {
  denyAnyPath,
  denyEmptyStart,
  denyShellPath,
  writtenBy,
} from "./safety-policy-denials.ts";
import type { EffectiveCommand, ShellWord } from "./safety-policy-words.ts";
import {
  expandTilde,
  expandVariables,
  expandWord,
  takeDotReadings,
} from "./safety-policy-expansion.ts";
import {
  dotReadings,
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
import { gitSearchDecision } from "./safety-policy-store-search.ts";
import { literalTilde } from "./safety-policy-quoting.ts";
import { mountOpenTargets, mountTargets } from "./safety-policy-mounts.ts";
import {
  globSystemdWrite,
  protectedSystemdReason,
  protectedSystemdWrite,
} from "./safety-policy-rules.ts";
import {
  FILE_WRITE_VARIABLES,
  fileWriteValues,
  passedAssignments,
} from "./safety-policy-programs.ts";
import {
  UNKNOWN_DIRECTORY,
  type DirectorySet,
  unreadFromOf,
  readFolderOf,
  type LineCheck,
} from "./safety-policy-write-line.ts";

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

/** True when a directory exists at path now: after symlinks, or with
 *  noLink only a real directory. */
function isDirectory(path: string, noLink = false): boolean {
  try {
    return (noLink ? lstatSync : statSync)(path).isDirectory();
  } catch {
    return false;
  }
}

/** The checks of the write targets of one line. A refusal goes in
 *  ctx.decision. */
export function targetChecks(ctx: LineCheck) {
  const { command, initialCwd, shell, variables, payload } = ctx;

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
      const before = ctx.decision;
      checkTarget({ ...target, anyPath: undefined }, directories, writer);
      if (ctx.decision && ctx.decision !== before)
        ctx.decision = denyAnyPath(target.anyPath, writer);
      return;
    }
    if (target.shown !== undefined) {
      const before = ctx.decision;
      checkTarget({ ...target, shown: undefined }, directories, writer);
      if (ctx.decision && ctx.decision !== before)
        ctx.decision =
          ctx.decision === ctx.systemdDenial?.decision
            ? ctx.systemdDenial.shown(target.shown)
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
      ctx.decision = denyShellPath(
        target.raw ?? target.text,
        true,
        undefined,
        writer,
      );
      return;
    }
    const texts = expandWordBraces(target.text);
    if (!texts) {
      ctx.decision = denyShellPath(target.text, true, undefined, writer);
      return;
    }
    for (const text of texts) {
      checkExpansion(target, text, texts.length > 1, directories, writer);
      if (ctx.decision) return;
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
      ctx.decision = denyShellPath(shown, true, undefined, writer);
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
      ctx.decision = denyShellPath(shown, true, undefined, writer);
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
      if (ctx.decision) return;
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
      if (ctx.decision) return;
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
      if (ctx.decision) return;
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
      ctx.decision = denyStateRoot();
      return;
    }
    if (unresolvable || unknown || tilde.unresolvable) {
      ctx.decision = denyShellPath(target.text, true, undefined, writer);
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
        ctx.decision = denyShellPath(target.text, true, undefined, writer);
        return;
      }
      const glob = dynamic && hasGlob(result.text);
      if (glob && mayBeDotSegment(result.text)) {
        // In a script's argument the word is more likely a search text
        // (POST .*), so it is refused only where a reading reaches a
        // protected path (task 2ae9da19).
        const readings = payload?.unseen ? dotReadings(result.text) : null;
        if (!readings || !takeDotReadings(readings.length)) {
          ctx.decision = denyShellPath(target.text, true, undefined, writer);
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
    if (emptyStart)
      ctx.decision = denyEmptyStart(target.text, start![0], writer);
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
          ctx.decision = search;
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
        ctx.decision = denyShellPath(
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
        ctx.decision =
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
        ctx.decision = denyStateRoot(target.possible ? writer : undefined);
        return true;
      }
      if (
        resolved !== null &&
        target.possible === "word" &&
        (glob
          ? globMayHoldStateRoot(resolved, shell.home)
          : holdsStateRoot(resolved, shell.home))
      ) {
        ctx.decision = denyFolder(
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
        ctx.decision = shown(target.text);
        ctx.systemdDenial = { decision: ctx.decision, shown };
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
      ctx.decision = denyStateRoot();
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
        ctx.decision = denyStateRoot();
        return;
      }
      for (const value of variable.values)
        for (const file of fileWriteValues(name, value.text, command)) {
          checkVariableFile(file, directories);
          if (ctx.decision) return;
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
          ctx.decision = denyShellPath(word.text, true);
        if (ctx.decision) return;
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
            ctx.decision = denyStateRoot();
            return;
          }
          for (const result of results)
            for (const file of fileWriteValues(name, result.text, command)) {
              checkVariableFile(file, directories);
              if (ctx.decision) return;
            }
        }
    }
  };

  return { checkTarget, checkVariableFiles };
}
