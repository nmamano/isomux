/**
 * The values the positional parameters ($1, "$@") may hold on one line
 * level of the write check (task dc5aeeec). The values come from the
 * literal operands of a set, the literal arguments of every call of a
 * function of the line, and a -c line's literal data words. Every value
 * a use may see must come from one of them; where a use may see another
 * (the parameters the line starts with, a caller the check does not see),
 * the parameters stay unknown.
 */

import {
  DECLARATION_BUILTINS,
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
  type Payload,
  setOperands,
  type ShellSyntax,
  type ShellWord,
  type Variables,
} from "./safety-policy-words.ts";
import { lineFunctions, parseCommands } from "./safety-policy-shell.ts";
import { commandCandidates } from "./safety-policy-wrappers.ts";
import {
  lineDefinitions,
  type LineDefinition,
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

// The function bash calls with a missing command's words.
const NOT_FOUND_HANDLER = "command_not_found_handle";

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
 * True when a set may make every function and name it defines exported
 * (-a, -o allexport): a child shell can then call a function.
 */
function setExports(args: ShellWord[]): boolean {
  return args.some(
    (word) => /^[-+][A-Za-z]*a/.test(word.text) || word.text === "allexport",
  );
}

/**
 * The lists the positional parameters may hold at a use on a line level
 * (Variables.positional), or undefined when a use may see a value the check
 * does not know. inherited: the list a -c line's data words give it.
 *
 * The lists are the union of the inherited list (where the level uses
 * the parameters outside a function), the operands of every set that gives
 * a list, and the arguments of every call of a function of the line. They
 * hold only when:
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
 *   command_not_found_handle, no call has an argument that is not literal,
 *   and nothing may export a function to a child shell (export -f, set -a)
 *   or run one as a coproc.
 */
export function linePositional(
  text: string,
  syntax: ShellSyntax[],
  inherited?: string[] | null,
): string[][] | undefined {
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
        if (setExports(candidate.args)) exports = true;
      }
      if (
        // A declaration may export a function to a child shell (-f with -x).
        DECLARATION_BUILTINS.includes(candidate.name) &&
        candidate.args.some((word) => /^[-+][A-Za-z]*f/.test(word.text))
      )
        exports = true;
    }
  const payloads = linePayloads(text);
  if (payloads.unknown || payloads.texts.length) return undefined;

  // The function bodies: the nodes after each definition's start, up to
  // its end. A definition the check does not find leaves a body unknown.
  const definitions = lineDefinitions(syntax);
  const named = lineFunctions(text);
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
  const bodyOf = (k: number) =>
    definitions.find((one) => one.at < k && k <= one.end);
  // The definitions whose body uses the parameters.
  const used = new Set<LineDefinition>();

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

  // The calls of each function whose body uses the parameters.
  const definitionNodes = new Set(
    definitions.map((one) => syntax[one.at] as WordsNode),
  );
  for (const definition of definitions) {
    if (!used.has(definition)) continue;
    if (exports || definition.name === NOT_FOUND_HANDLER) return undefined;
    for (const node of every(syntax)) {
      if (definitionNodes.has(node)) continue;
      for (const candidate of candidatesOf(node)) {
        if (candidate.name !== definition.name) continue;
        const list = wordValues(candidate.args);
        if (list === null) return undefined;
        add(list);
      }
    }
  }
  if (!lists.size || lists.size > VARIABLE_VALUE_CAP) return undefined;
  return [...lists.values()];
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
  if (!variables.positional || !/^"\$(?:@|\{@\})"$/.test(word.raw ?? ""))
    return null;
  return variables.positional.map((list) =>
    list.map((text) => ({
      text,
      quoted: true,
      dynamic: /[$`*?[\]{}]/.test(text),
      raw: text,
    })),
  );
}
