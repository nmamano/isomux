/**
 * The values the positional parameters ($1, "$@") may hold on one line
 * level of the write check (task dc5aeeec). The values come from the
 * literal operands of a set, the arguments of every call of a function of
 * the line, and a -c line's literal data words. An argument is literal, or
 * made of the caller's own parameters: then it has a value for each list of
 * the caller (task 2e62149a). Or it is made of names with known values: then
 * it has each of them (task 4998c206). Every value a use may see must come
 * from one of them; where a use may see another (the parameters the line
 * starts with, a caller the check does not see), the parameters stay unknown.
 */

import {
  expandWord,
  ifsCandidates,
  NAME_WORD_CAP,
  PAYLOAD_TEXT_CAP,
  referenceAtRef,
  splitFields,
  VARIABLE_VALUE_CAP,
} from "./safety-policy-expansion.ts";
import { literalTilde } from "./safety-policy-quoting.ts";
import {
  CHECKED_SHELLS,
  linePayloads,
  literal,
  shellDataStart,
  shellInvocations,
} from "./safety-policy-payloads.ts";
import {
  ASSIGNMENT,
  type EffectiveCommand,
  type LinePositional,
  type Payload,
  setOperands,
  type ShellSyntax,
  type ShellWord,
  type Variables,
  wholeLineFunctions,
} from "./safety-policy-words.ts";
import { lineFunctions, parseCommands } from "./safety-policy-shell.ts";
import { commandCandidates } from "./safety-policy-wrappers.ts";
import {
  lineDefinitions,
  type LineDefinition,
  mayExportFunctions,
  NOT_FOUND_HANDLER,
} from "./safety-policy-unlisted.ts";
import { COMMAND_KEYWORDS } from "./shell-wrappers.ts";

type WordsNode = Extract<ShellSyntax, { words: ShellWord[] }>;

// A mention of a positional parameter: $1, $@, $*, ${1}, ${@:2}, ${#1}.
const MENTION = /\$\{?#?[0-9@*]/;

// Commands after which the parameters may hold a value the check does not
// see: they change them (shift, eval, source, a trap or mapfile callback),
// or they may call a function of the line (an alias, a completion, coproc).
const UNFOLLOWED = [
  "shift",
  "eval",
  "source",
  ".",
  "trap",
  "alias",
  "mapfile",
  "readarray",
  "compgen",
  "complete",
  "coproc",
  "enable",
];

// Each word that closes a block, and the words that open one it closes.
const BLOCK_CLOSERS: Record<string, string[]> = {
  fi: ["if"],
  esac: ["case"],
  done: ["for", "select", "while", "until"],
  "}": ["{"],
};
const BLOCK_OPENERS = Object.values(BLOCK_CLOSERS).flat();
// The reserved words that can start a node: the leading run of a node.
const LEADING = new Set([
  ...COMMAND_KEYWORDS,
  ...BLOCK_OPENERS,
  ...Object.keys(BLOCK_CLOSERS),
]);

/**
 * The value bash gives a literal word: its text. A ~ that bash does not
 * expand (quoted or escaped) gets ./ first, so the check reads it as a
 * name in the folder, not as home. null: the word is not literal.
 */
function wordValue(word: ShellWord): string | null {
  if (!literal(word)) return null;
  return literalTilde(word) ? `./${word.text}` : word.text;
}

/** The values of literal words, or null when one is not literal. */
function wordValues(words: ShellWord[]): string[] | null {
  const values: string[] = [];
  for (const word of words) {
    if (word.redirect) continue;
    const value = wordValue(word);
    if (value === null) return null;
    values.push(value);
  }
  return values;
}

// A reference to one positional parameter in "...": $1 or ${1}. bash reads
// $10 as ${1}0.
const PARAMETER = /\$(?:([1-9])|\{([1-9])\})/g;
const WHOLE_LIST = /^"\$(?:@|\{@\})"$/;
// A word of quoted parameters and literal text, with nothing bash splits,
// globs or expands in another way: "$1", "${1}/x", ~/"$1"/x.
const PASSED_WORD =
  /^(?:~(?=\/))?(?:"(?:[^"\\$`]|\$[1-9]|\$\{[1-9]\})*"|[\w./:=@%+,-])*$/;

/** True for a word passedValues can compute. */
function passes(word: ShellWord): boolean {
  if (wordValue(word) !== null) return true;
  const raw = word.raw ?? "";
  return WHOLE_LIST.test(raw) || PASSED_WORD.test(raw);
}

// A word of plain names, in or outside "...", and literal text: $t, "${t}/x",
// ~/$t, "{\"a\":\"$t\"}". Nothing else in it splits, globs or expands.
const NAMED_WORD =
  /^(?:~(?=\/))?(?:"(?:[^"\\$`]|\\["\\]|\$[A-Za-z_]\w*(?!\w)|\$\{[A-Za-z_]\w*\})*"|\$[A-Za-z_]\w*(?!\w)|\$\{[A-Za-z_]\w*\}|[\w./:=@%+,-])*$/;

/**
 * The arguments a word of names (NAMED_WORD) may give a call: one literal
 * word for each value, or none for an empty unquoted one (task 4998c206).
 * null: a name the check does not know, a value with a blank, a glob, a
 * brace (a for list keeps {-i,x} as written), a backslash or an expansion,
 * a value that starts with ~ after other text, a line that sets IFS, or an
 * argument that starts with a dash.
 */
function namedArguments(
  word: ShellWord,
  variables: Variables,
): ShellWord[][] | null {
  if (!word.refs?.length || !NAMED_WORD.test(word.raw ?? "")) return null;
  for (const ref of word.refs) {
    const match = referenceAtRef(word.text, ref);
    const variable = variables.get(match?.[2] ?? match?.[3] ?? "");
    if (
      !variable ||
      variable.state ||
      variable.values.some(
        ({ text, glob }) =>
          glob ||
          /[\s$`*?[\]{}\\]/.test(text) ||
          (ref.at > 0 && text[0] === "~"),
      )
    )
      return null;
  }
  const ifs = ifsCandidates(variables);
  if (ifs?.length !== 1) return null;
  const { unresolvable, unknownValue, results } = expandWord(word, variables);
  if (unresolvable || unknownValue) return null;
  const found: ShellWord[][] = [];
  for (const pieces of results) {
    const fields = splitFields(pieces, ifs[0]).map(({ text }) => text);
    if (fields.some((text) => text.startsWith("-"))) return null;
    // At the start, a ~ from a value is home (t=~/a) or a name (t='~/a'),
    // a quoted one is a name, and one with no quote is home.
    const tilde = fields[0]?.startsWith("~") && !word.raw?.startsWith("~");
    const texts = tilde && literalTilde(word) ? [] : [fields];
    if (tilde) texts.push([`./${fields[0]}`]);
    for (const list of texts)
      found.push(list.map((text) => ({ text, quoted: true, dynamic: false })));
  }
  return found;
}

/**
 * The lists of arguments a call may get: a word that passes stays as it is,
 * and one made of known names has each of its values (namedArguments).
 * null: another word, or more lists than VARIABLE_VALUE_CAP.
 */
function argumentLists(
  args: ShellWord[],
  names: () => Variables,
): ShellWord[][] | null {
  let lists: ShellWord[][] = [[]];
  for (const word of args) {
    if (word.redirect) continue;
    const found = passes(word) ? [[word]] : namedArguments(word, names());
    if (!found || lists.length * found.length > VARIABLE_VALUE_CAP) return null;
    lists = lists.flatMap((list) => found.map((one) => [...list, ...one]));
  }
  return lists;
}

/**
 * The list a call gives its function when it stands where the parameters
 * hold `from`: each word is one that passes. null: more words
 * (NAME_WORD_CAP) or text (PAYLOAD_TEXT_CAP) than the check keeps, as when
 * a function calls itself with "$@" "$@".
 */
function passedValues(args: ShellWord[], from: string[]): string[] | null {
  const values: string[] = [];
  let left = PAYLOAD_TEXT_CAP;
  const push = (value: string): boolean => {
    left -= value.length;
    return left >= 0 && values.push(value) <= NAME_WORD_CAP;
  };
  for (const word of args) {
    if (word.redirect) continue;
    const raw = word.raw ?? "";
    const known = wordValue(word);
    if (known !== null) {
      if (!push(known)) return null;
    } else if (WHOLE_LIST.test(raw)) {
      for (const value of from) if (!push(value)) return null;
    } else {
      let size = raw.length;
      for (const [, bare, braced] of raw.matchAll(PARAMETER))
        size += (from[Number(bare ?? braced) - 1] ?? "").length;
      if (size > left) return null;
      const text = raw
        .replaceAll('"', "")
        .replace(
          PARAMETER,
          (_, bare, braced) => from[Number(bare ?? braced) - 1] ?? "",
        );
      if (!push(literalTilde(word) ? `./${text}` : text)) return null;
    }
  }
  return values;
}

/**
 * The list a set gives the positional parameters: its operands (setOperands),
 * or no values after a bare `--`. undefined: the set keeps them (`set -e`,
 * `set -`, a bare set). null: an operand that is not literal.
 */
function setList(args: ShellWord[]): string[] | null | undefined {
  const at = setOperands(args);
  const operands = args.slice(at).filter((word) => !word.redirect);
  if (!operands.length) {
    const before = args.slice(0, at).filter((word) => !word.redirect);
    return before.at(-1)?.text === "--" ? [] : undefined;
  }
  return wordValues(operands);
}

// The option letters bash's set takes. Another letter, and -o with any
// name, can fail, and a set that fails keeps the parameters.
const SET_OPTION = /^[-+][abefhkmnptuvxBCEHPT]+$/;

/**
 * True when a node is a set that gives a list and runs for certain once
 * bash reaches it: the builtin by its literal name, with no assignment
 * before it, no redirect (one that fails stops it), and only option
 * letters bash takes before its operands. The line must not define a
 * function named set (linePositional).
 */
function certainSet(node: WordsNode): boolean {
  if (!("words" in node)) return false;
  const [name, ...args] = node.words;
  if (name?.raw !== "set" || node.words.some((word) => word.redirect))
    return false;
  const at = setOperands(args);
  return (
    args
      .slice(0, at)
      .every(
        (word) =>
          word.text === "--" || word.text === "-" || SET_OPTION.test(word.text),
      ) && Boolean(setList(args))
  );
}

/**
 * The lists the positional parameters may hold at a use on a line level
 * (Variables.positional), or undefined when a use may see a value the check
 * does not know. names: the names of the line, read with the parameters
 * unknown; asked for only when an argument needs them. inherited: the list
 * a -c line's data words give it.
 *
 * Each command reads the lists of its place (at). For the top level they are
 * the inherited list and the operands of each set there; for a function's
 * body, the operands of each set in it and the arguments of every call of
 * its name. A call that passes on the parameters of its own place gives a
 * list for each list of that place (passedValues), through any number of
 * functions, up to VARIABLE_VALUE_CAP lists. all: the lists of every place,
 * for a body no call reaches. They hold only when:
 * - no command on the level may change the parameters where the check
 *   cannot see (shift, eval, source, trap, mapfile, a set with an operand
 *   that is not literal, a command named by an expansion), and the line
 *   runs no prompt, alias or other line of its own (linePayloads);
 * - a use outside every function body sees the inherited list, or comes
 *   after a set that gives a list and always runs first: at the top level,
 *   not after && or ||, not in a pipeline, group, subshell, compound
 *   command or function, and one that cannot fail (certainSet);
 * - a use in a function's body sees only calls the check reads: the line's
 *   definitions are all ones lineDefinitions finds, the function is not
 *   command_not_found_handle, each argument of a call is literal, passes
 *   parameters on or is made of known names (argumentLists), and nothing
 *   may export a function to a child shell (export -f, set -a) or run one
 *   as a coproc.
 */
export function linePositional(
  text: string,
  syntax: ShellSyntax[],
  names: () => Variables,
  inherited?: string[] | null,
): LinePositional | undefined {
  const lists = new Map<string, string[]>();
  const add = (list: string[]) => lists.set(JSON.stringify(list), list);
  const every = (list: ShellSyntax[]): WordsNode[] =>
    list.flatMap((node) =>
      "words" in node ? [node, ...node.substitutions.flatMap(every)] : [],
    );
  const candidatesOf = (node: WordsNode): EffectiveCommand[] =>
    commandCandidates(node.words.filter((word) => word.redirect !== "output"));
  const mentions = (node: WordsNode): boolean =>
    every([node]).some(
      (one) =>
        one.words.some((word) => MENTION.test(word.text)) ||
        (one.arithmetic ?? []).some((body) => MENTION.test(body)),
    );

  let exports = false;
  for (const node of every(syntax))
    for (const candidate of candidatesOf(node)) {
      if (
        candidate.named !== undefined ||
        /[$`]/.test(candidate.name) ||
        candidate.coproc ||
        UNFOLLOWED.includes(candidate.name)
      )
        return undefined;
      if (candidate.name === "set") {
        const list = setList(candidate.args);
        if (list === null) return undefined;
        if (list) add(list);
      }
      if (mayExportFunctions(candidate)) exports = true;
    }
  const payloads = linePayloads(text);
  if (payloads.unknown || payloads.texts.length) return undefined;

  // The function bodies: the nodes after each definition's start, up to
  // its end. A definition the check does not find leaves a body unknown.
  const definitions = lineDefinitions(syntax);
  const named = wholeLineFunctions(text) ?? lineFunctions(text);
  if (
    definitions === null ||
    named === "any" ||
    [...named].some((name) => !definitions.some((one) => one.name === name))
  )
    return undefined;
  // A function named set shadows the builtin.
  const ownSet = named.has("set");
  // A redirect neither parse keeps as a word (a copy or close of a file
  // descriptor, <&7, 2>&7, 7<&-): a < or > in the text around node k,
  // outside its words, from the last word before it to the first after.
  const spanned = (node: ShellSyntax | undefined) =>
    node && "words" in node
      ? node.words.flatMap((word) => (word.span ? [word.span] : []))
      : [];
  const redirectAround = (k: number): boolean => {
    let from = 0;
    for (let j = k - 1; j >= 0 && !from; j--)
      from = spanned(syntax[j]).at(-1)?.[1] ?? 0;
    let to = text.length;
    for (let j = k + 1; j < syntax.length && to === text.length; j++)
      to = spanned(syntax[j])[0]?.[0] ?? text.length;
    let gap = "";
    for (const [start, end] of spanned(syntax[k])) {
      gap += text.slice(from, start);
      from = end;
    }
    return /[<>]/.test(gap + text.slice(from, to));
  };
  // The nodes again with their input redirects, which the write check's
  // parse leaves out: a redirect that fails stops a set (certainSet).
  const withInputs: ShellSyntax[] = [];
  parseCommands(text, true, true, withInputs);
  if (withInputs.length !== syntax.length) return undefined;
  // `function NAME { cmd` holds the body's first command in the node that
  // starts the definition.
  const inlineBody = (one: LineDefinition): boolean =>
    (syntax[one.at] as WordsNode).words.length > 3;
  const bodyOf = (k: number) =>
    definitions.find(
      (one) =>
        k <= one.end && (one.at < k || (one.at === k && inlineBody(one))),
    );
  // The definitions whose body uses the parameters, and those that use them
  // only in an input redirect, which the write check's parse leaves out.
  const used = new Set<LineDefinition>();
  const usedAsInput = new Set<LineDefinition>();

  // Where the parameters are used outside every body, and the first set at
  // the top level that always runs and gives a list.
  let firstUse = Infinity;
  let anchor = Infinity;
  // The open subshells and blocks (a stack of the words that open them).
  // A case pattern ends with a ) of its own, so no ( or ) counts inside a
  // case. A count below 0 or a closer that does not match means the walk
  // lost the nesting: no set after that is an anchor.
  let parens = 0;
  const blocks: string[] = [];
  let lost = false;
  const operator = (k: number) => {
    const node = syntax[k];
    return node && "operator" in node ? node.operator : undefined;
  };
  syntax.forEach((node, k) => {
    if (!("words" in node)) {
      if (blocks.includes("case")) return;
      if (node.operator === "(") parens++;
      else if (node.operator === ")" && --parens < 0) lost = true;
      return;
    }
    const body = bodyOf(k);
    let lead = 0;
    for (; lead < node.words.length; lead++) {
      const word = node.words[lead];
      if (word.quoted || !LEADING.has(word.text)) break;
      if (BLOCK_OPENERS.includes(word.text)) blocks.push(word.text);
      else if (
        Object.hasOwn(BLOCK_CLOSERS, word.text) &&
        !BLOCK_CLOSERS[word.text].includes(blocks.pop() ?? "")
      )
        lost = true;
    }
    if (body) {
      if (mentions(node)) used.add(body);
      else if (mentions(withInputs[k] as WordsNode)) usedAsInput.add(body);
      return;
    }
    if (mentions(node)) firstUse = Math.min(firstUse, k);
    const before = operator(k - 1);
    const after = operator(k + 1);
    if (
      anchor === Infinity &&
      !lost &&
      lead === 0 &&
      parens === 0 &&
      !blocks.length &&
      (before === undefined || [";", "\n", "&"].includes(before)) &&
      !["|", "|&", "&"].includes(after ?? "") &&
      !ownSet &&
      certainSet(withInputs[k] as WordsNode) &&
      !redirectAround(k)
    )
      anchor = k;
  });
  if (firstUse !== Infinity) {
    if (inherited) add(inherited);
    else if (anchor >= firstUse) return undefined;
  }

  // The lists of each place: a body, or the top level (null). A node reads
  // those of its own place.
  type Place = LineDefinition | null;
  const own = new Map<Place, Map<string, string[]>>();
  // The places with a list their calls have not passed on yet.
  const fresh: { place: Place; list: string[] }[] = [];
  const give = (place: Place, list: string[]): void => {
    const known = own.get(place) ?? new Map<string, string[]>();
    own.set(place, known);
    const key = JSON.stringify(list);
    if (known.has(key)) return;
    known.set(key, list);
    fresh.push({ place, list });
  };
  if (inherited) give(null, inherited);
  syntax.forEach((node, k) => {
    for (const one of every([node]))
      for (const candidate of candidatesOf(one)) {
        const list = candidate.name === "set" && setList(candidate.args);
        if (list) give(bodyOf(k) ?? null, list);
      }
  });

  // The calls of each function whose body uses the parameters. A call in a
  // place whose lists change gives its function a list for each of them.
  const calls = new Map<Place, { to: LineDefinition; args: ShellWord[] }[]>();
  const unread = new Set<LineDefinition>();
  const targets = new Map<string, LineDefinition[]>();
  for (const one of definitions) {
    if (!used.has(one) && !usedAsInput.has(one)) continue;
    if (exports || one.name === NOT_FOUND_HANDLER) {
      if (used.has(one)) return undefined;
      continue;
    }
    targets.set(one.name, [...(targets.get(one.name) ?? []), one]);
  }
  const starts = new Map(definitions.map((one) => [one.at, one]));
  for (const [k, node] of targets.size ? syntax.entries() : []) {
    if (!("words" in node)) continue;
    const start = starts.get(k);
    if (start && !inlineBody(start)) continue;
    const place = bodyOf(k) ?? null;
    for (const one of every([
      start ? { ...node, words: node.words.slice(3) } : node,
    ]))
      for (const candidate of candidatesOf(one))
        for (const to of targets.get(candidate.name) ?? []) {
          const found = argumentLists(candidate.args, names);
          if (!found && used.has(to)) return undefined;
          if (!found) unread.add(to);
          for (const args of found ?? []) {
            const list = wordValues(args);
            if (list) give(to, list);
            else calls.set(place, [...(calls.get(place) ?? []), { to, args }]);
          }
        }
  }
  // Each list goes once through each call of its place, so recursion ends
  // where it gives no new list, or at the cap.
  for (let next = fresh.pop(); next; next = fresh.pop())
    for (const { to, args } of calls.get(next.place) ?? []) {
      const list = passedValues(args, next.list);
      if (list) give(to, list);
      if (list && own.get(to)!.size <= VARIABLE_VALUE_CAP) continue;
      if (used.has(to)) return undefined;
      // It passes nothing on: that is a use outside a redirect.
      unread.add(to);
    }
  for (const [place, known] of own)
    if (place && used.has(place)) known.forEach(add);
  if (lists.size > VARIABLE_VALUE_CAP) return undefined;
  const all = lists.size ? [...lists.values()] : undefined;
  // A body no call reaches, and one with a call the check cannot read, keep
  // what any place of the line may hold.
  const at = new Map<ShellSyntax, string[][] | undefined>();
  syntax.forEach((node, k) => {
    const place = bodyOf(k) ?? null;
    const known = place && unread.has(place) ? undefined : own.get(place);
    const values = known ? [...known.values()] : all;
    for (const one of every([node])) at.set(one, values);
  });
  return { all, at };
}

/**
 * What a shell's -c line gets as its positional parameters (task
 * dc5aeeec): its literal data words after $0 (shellDataStart), when the
 * shell's name is the first command word of a list the level runs as
 * written (exact: no find or xargs run, no line of a runner, which may
 * add words). null: a -c line with no list the check knows. undefined:
 * the payload is no shell's -c line.
 */
export function shellLinePositional(
  candidate: EffectiveCommand,
  payload: Payload,
  words: ShellWord[] | undefined,
  exact: boolean,
): string[] | null | undefined {
  if (!payload.whole || !CHECKED_SHELLS.includes(candidate.name))
    return undefined;
  const calls = shellInvocations(candidate.args);
  if (!calls.some((call) => call.command && call.first === payload.at[0]))
    return undefined;
  // A wrapper before the shell (xargs) may add words.
  const first = words?.findIndex(
    (word) => !word.redirect && !ASSIGNMENT.test(word.raw ?? word.text),
  );
  if (
    !exact ||
    !words ||
    calls.length !== 1 ||
    first !== words.length - candidate.args.length - 1
  )
    return null;
  const start = shellDataStart(candidate.name, candidate.args);
  if (start !== calls[0].first + 1) return null;
  return wordValues(candidate.args.slice(start + 1));
}

/**
 * The words a whole "$@" makes, one list per list of values the line gives
 * the positional parameters (task dc5aeeec): a quoted word per value, and
 * none for an empty list. null: another word, or no known values.
 */
export function positionalFields(
  word: ShellWord,
  variables: Variables,
): ShellWord[][] | null {
  if (!variables.positional || !WHOLE_LIST.test(word.raw ?? "")) return null;
  return variables.positional.map((list) =>
    list.map((text) => ({
      text,
      quoted: true,
      dynamic: /[$`*?[\]{}]/.test(text),
      raw: text,
    })),
  );
}
