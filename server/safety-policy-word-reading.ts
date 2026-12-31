/**
 * What a command does with a word whose value the Bash check does not know:
 * whether it may move the command, be an option, or is only read.
 */

import { programName, SHELL_COMMANDS } from "./shell-wrappers.ts";
import {
  ASSIGNMENT,
  type EffectiveCommand,
  type ShellWord,
  type Variables,
} from "./safety-policy-words.ts";
import {
  DIRECTORY_COMMANDS,
  expandVariables,
  expandWord,
  ifsCandidates,
  leadingGlob,
  spendWordReading,
  unreadName,
} from "./safety-policy-expansion.ts";
import { BLOCK_PARTS } from "./safety-policy-variables.ts";
import { startsWithGlob } from "./safety-policy-state-glob.ts";
import { isWrapperName } from "./safety-policy-rules.ts";
import {
  type Advice,
  OPTION_FIXES,
  type OptionFix,
  type Reading,
} from "./safety-policy-denials.ts";
import { commandCandidates } from "./safety-policy-wrappers.ts";
import {
  optionPlace,
  readOnlyWords,
  unlistedGraph,
  unlistedWriter,
  wrapperOwnEnd,
  writesFromWords,
} from "./safety-policy-programs.ts";
import {
  type GitEnd,
  gitEnd,
  knownFlag,
  laterOptions,
  unlistedEndMarker,
} from "./safety-policy-unlisted.ts";
import { DASH_COMMANDS } from "./safety-policy-writers.ts";
import {
  literal,
  shellDataStart,
  shellInvocation,
} from "./safety-policy-payloads.ts";
import { quotedThroughout, quotedWord } from "./safety-policy-quoting.ts";

/** The index of the first word after the assignments that start a simple
 *  command. bash does not split those assignments. A quoted value keeps
 *  the word an assignment (X="$v"); a quoted name does not ("X=1"). */
export function commandStart(words: ShellWord[]): number {
  let first = 0;
  const assignment = (word: ShellWord) =>
    word.quoted
      ? word.raw !== undefined && ASSIGNMENT.test(word.raw)
      : ASSIGNMENT.test(word.text);
  while (first < words.length && assignment(words[first])) first++;
  return first;
}

/** Programs whose long options take their values only as separate words, one
 *  or more, and that run the word after -- as a command: for an unknown
 *  value there, neither --opt=value nor -- is a fix. */
const SEPARATE_VALUES = ["bwrap"];

/** How a command reads its words, with the values the line gives its names. */
export function wordReadings(variables: Variables) {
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
  type Piece = {
    text: string;
    hole?: { absolute?: true };
    glob?: true;
    split?: boolean;
  };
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
    const first = pieces.find((piece) => piece.text || piece.hole);
    return hole && !text && !first?.hole?.absolute;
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
    // For a word of git: how the options of its command end.
    const gitEnds = new Map<ShellWord, GitEnd>();
    // "read": the word adds no write. "quote": it would in double quotes.
    // "dash": it would after -- (and in quotes). "lead": with known text
    // first, where a later word can be an option and -- would make it an
    // operand. Each word is read once: a word reads each word before it, so
    // without readings the time doubles with each word (task 96c5274e).
    const readings = new Map<ShellWord, Reading | false>();
    const reading = (word: ShellWord): Reading | false => {
      const known = readings.get(word);
      if (known !== undefined) return known;
      const read = readWord(word);
      readings.set(word, read);
      return read;
    };
    const readWord = (word: ShellWord): Reading | false => {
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
        spendWordReading(candidate.args.length);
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
          const separate = SEPARATE_VALUES.includes(candidate.name);
          const before: ShellWord | undefined = separate
            ? args
                .slice(0, args.indexOf(word))
                .findLast((one) => /^--./.test(one.text))
            : args[args.indexOf(word) - 1];
          const flag =
            unlisted &&
            before !== undefined &&
            knownFlag(candidate.name, args, before);
          const owner = flag
            ? null
            : unlisted &&
                before &&
                !before.dynamic &&
                (separate || /^-[^-]/.test(before.text))
              ? "value"
              : unlisted &&
                  before &&
                  !before.dynamic &&
                  /^--[^=]+$/.test(before.text) &&
                  before.text !== "--end-of-options"
                ? "join"
                : null;
          if (owner && before) owners.set(word, before);
          if (unlisted && candidate.name === "git")
            gitEnds.set(word, gitEnd(args));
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
            // A later -- moves too, and is the marker.
            markers.set(word, moved.at(-1)?.text === "--" ? "" : marker!);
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
          git: gitEnds.get(word),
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
          git: gitEnds.get(word),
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
          git: gitEnds.get(word),
        });
      return read !== "read";
    });
    unknown.splice(0, unknown.length, ...kept);
    return advice;
  };

  const asLiteral = ({ text, quoted, redirect }: ShellWord): ShellWord => ({
    text,
    quoted,
    ...(redirect ? { redirect } : {}),
  });
  // The commands of a word list that may act on an unknown word: not a
  // checked shell whose words cannot move (shellDataStart), nor what its
  // script file or data words name. Each such word is code the shell runs
  // as a script, or data it passes on.
  // A word before the shell's name that the hook cannot read (a wrapper's
  // option value) can split into a command that takes the shell's words as
  // operands: `timeout $(…) bash x.sh F`. The assignments that start the
  // line are not split.
  // known: the caller also reads each word list bash may make, and a value
  // that moves the shell or its script is judged there.
  const activeCandidates = (
    list: ShellWord[],
    known = false,
  ): EffectiveCommand[] => {
    const candidates = commandCandidates(list);
    const inert = new Set<number>();
    const firstWord = commandStart(list);
    for (const candidate of candidates) {
      const start = list.length - candidate.args.length;
      const data = shellDataStart(
        candidate.name,
        known ? candidate.args.map(asLiteral) : candidate.args,
      );
      if (data === null) continue;
      if (
        !list
          .slice(firstWord, start - 1)
          .every((word) => known || word.redirect || literal(word))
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
  return {
    expandedNameMayMove,
    unknownName,
    mayMove,
    globFirst,
    dropReadWords,
    activeCandidates,
  };
}
