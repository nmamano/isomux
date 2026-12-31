/**
 * The writes of a command with the values the line gives its words: each word
 * list bash may make of them, and the words whose value the check does not
 * know.
 */

import { SHELL_COMMANDS } from "./shell-wrappers.ts";
import {
  type Advice,
  denyFixableWord,
  denyJoinWord,
  denyLeadWord,
  denyShellPath,
  denyUnknownWord,
  denyValueWord,
} from "./safety-policy-denials.ts";
import {
  commandPayloads,
  POSIX_SHELLS,
  shellFirstOperandFixed,
  shellInvocations,
  valuesSetOnLine,
} from "./safety-policy-payloads.ts";
import { lineFunction, memo, type ShellWord } from "./safety-policy-words.ts";
import type { lineRewrites } from "./safety-policy-line-fixes.ts";
import {
  expandWord,
  ifsCandidates,
  leadingGlob,
  splitFields,
  VARIABLE_VALUE_CAP,
} from "./safety-policy-expansion.ts";
import { attributeSelector } from "./safety-policy-state-glob.ts";
import { positionalFields } from "./safety-policy-positional.ts";
import {
  sedHoledWords,
  sedScriptWords,
  strayHoledWord,
  unlistedGraph,
  unlistedReadOnce,
  unlistedWriter,
  wrapperOwnEnd,
  writesFromWords,
  writeTargets,
} from "./safety-policy-programs.ts";
import {
  commandStart,
  type wordReadings,
} from "./safety-policy-word-reading.ts";
import { commandCandidates } from "./safety-policy-wrappers.ts";
import { runnerOperands } from "./safety-policy-runners.ts";
import type { DirectorySet, LineCheck } from "./safety-policy-write-line.ts";
import type { commandWrites } from "./safety-policy-write-commands.ts";
import type { lineReads } from "./safety-policy-read-flow.ts";

/** Commands whose words are code: an unknown word there may run anything.
 *  The commands whose writes the hook reads from their words are
 *  writesFromWords. */
const CODE_COMMANDS = [...SHELL_COMMANDS, "eval"];

/** How many values one word a command only reads may expand to (task
 *  84e05fad): the word gives one word list, whatever their number. */
const READ_ONCE_CAP = 1024;

/** What the check of the word lists uses of the line, besides its LineCheck. */
type WordParts = ReturnType<typeof lineRewrites> &
  ReturnType<typeof wordReadings> &
  Pick<ReturnType<typeof lineReads>, "checkExpandedReads"> &
  Pick<ReturnType<typeof commandWrites>, "checkCandidateWrites">;

/** The check of the word lists of one line. A refusal goes in ctx.decision. */
export function expandedWordWrites(ctx: LineCheck, parts: WordParts) {
  const { variables, payload } = ctx;
  const {
    rewrite,
    moveRewrite,
    globFirst,
    dropReadWords,
    activeCandidates,
    checkExpandedReads,
    checkCandidateWrites,
  } = parts;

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
      if (ctx.decision) return;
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
      ctx.decision = denyUnknownWord(
        runnerUnknown[0].word,
        runnerUnknown[0].name,
      );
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
        ctx.decision =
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
        ctx.decision = denyShellPath(stray.raw ?? stray.text, true);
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
        if (ctx.decision) return;
      }
    }
  };

  return { checkExpandedWords };
}
