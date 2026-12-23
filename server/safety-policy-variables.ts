// The names a shell line sets: assignments, the setters the hook follows, and
// the order they run in. Their values are read in safety-policy-expansion.ts.

import { COMMAND_KEYWORDS } from "./shell-wrappers.ts";
import {
  ASSIGNMENT,
  assignsDefault,
  BRACED_REFERENCE,
  declarationOptions,
  DEFAULT_OPERATOR,
  type EffectiveCommand,
  positionalAt,
  maskBracedReferences,
  type ShellSyntax,
  type ShellWord,
  trapPayload,
  type ValueWord,
  type Variable,
  type Variables,
  type VariableValue,
} from "./safety-policy-words.ts";
import {
  nestedReferences,
  referenceAt,
  spanSubstitutions,
  stripHeredocBodies,
} from "./safety-policy-scan.ts";
import { parseCommands } from "./safety-policy-shell.ts";
import { commandCandidates } from "./safety-policy-wrappers.ts";
import {
  DECLARATION_BUILTINS,
  ANY_NAME_SETTERS,
  OPEN_VALUE_CAP,
  VARIABLE_VALUE_CAP,
  expandVariables,
  joinValues,
  tildeInWord,
  ifsCandidates,
  expandWord,
  splitFields,
  leadingGlob,
  arithmeticTargets,
  subscripts,
  substringParts,
  OUTPUT,
  INDIRECT_REFERENCE,
  NAME_WORD_CAP,
  elementSubscripts,
  VARIABLE_REFERENCE,
  spendPayload,
  TEST_INTEGER_OPERATORS,
  unknownReference,
  BASH_SET_NAMES,
  referenceAtRef,
} from "./safety-policy-expansion.ts";

/**
 * Builtins that set names the hook does not follow. eval and source can set
 * any name, tracked ones too.
 */
const UNFOLLOWED_SETTERS = [
  "read",
  "mapfile",
  "readarray",
  "getopts",
  "coproc",
];
const LITERAL_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
// NAME or an element NAME[i].
const ELEMENT_NAME = /^([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?$/;
// A declaration operand: NAME, NAME[i], NAME=w, NAME+=w, NAME[i]=w.
const DECLARATION_OPERAND =
  /^([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?(?:\+?=|$)/;
/**
 * Commands that set a name or run a line in this shell. A command named by
 * an expansion that may be one of them may set any name.
 */
const NAME_SETTING_COMMANDS = [
  ...DECLARATION_BUILTINS,
  ...UNFOLLOWED_SETTERS,
  ...ANY_NAME_SETTERS,
  "printf",
  "wait",
  "let",
  "unset",
  "builtin",
  "command",
  "trap",
  "alias",
];
/**
 * The options of a builtin that sets names and that take a value: `value`
 * lists them, `name` the one whose value is a name, `callback` the one whose
 * value is a line. `operands` is true when its operands are names.
 */
const SETTER_OPTIONS: Record<
  string,
  { value: string; name: string; callback?: string; operands: boolean }
> = {
  read: { value: "adinNptu", name: "a", operands: true },
  mapfile: { value: "dnOsuCc", name: "", callback: "C", operands: true },
  readarray: { value: "dnOsuCc", name: "", callback: "C", operands: true },
  wait: { value: "p", name: "p", operands: false },
  printf: { value: "v", name: "v", operands: false },
};

// The names whose every value bash evaluates as arithmetic, also without
// the integer attribute (bash 5.2, task 2427f95b).
const ARITHMETIC_NAMES = ["RANDOM", "SRANDOM", "OPTIND", "HISTCMD"];

/** The value part of an assignment word, as a word: its text, raw text,
 *  command output and references after the `=` at `offset`. */
function valueWord(word: ShellWord, offset: number): ValueWord {
  const raw = word.raw ?? word.text;
  return {
    text: word.text.slice(offset),
    raw: raw.slice(raw.indexOf("=") + 1),
    outputAt: word.outputAt?.map(({ at }) => ({ at: at - offset })),
    refs: (word.refs ?? [])
      .filter((ref) => ref.at >= offset)
      .map((ref) => ({
        at: ref.at - offset,
        ...(ref.end === undefined ? {} : { end: ref.end - offset }),
      })),
  };
}

/**
 * The names the line may make an array, by their text, or true when it
 * may make any name one (task 2427f95b): NAME=( and every empty
 * NAME=, NAME[...], the operands of a declaration with an a or A option,
 * and every name read, mapfile and readarray get. eval, source, an alias
 * and a command name the hook cannot read may make any.
 */
function arrayNames(syntax: ShellSyntax[]): Set<string> | true {
  const names = new Set<string>();
  const scan = (nodes: ShellSyntax[]): boolean => {
    for (const node of nodes) {
      if (!("words" in node)) continue;
      if (node.substitutions.some(scan)) return true;
      const words = node.words.filter((word) => !word.redirect);
      for (const word of words) {
        const match = /^([A-Za-z_][A-Za-z0-9_]*)(?:\+?=$|\[)/.exec(word.text);
        if (match) names.add(match[1]);
      }
      for (const candidate of commandCandidates(words)) {
        if (
          dynamicCommandName(words, candidate) ||
          ["eval", "source", ".", "alias"].includes(candidate.name)
        )
          return true;
        const args = candidate.args.filter((word) => !word.redirect);
        const named = ["read", "mapfile", "readarray"].includes(candidate.name)
          ? args
          : DECLARATION_BUILTINS.includes(candidate.name) &&
              declarationOptions(args).some((option) =>
                /^-\w*[aA]/.test(option),
              )
            ? args
            : [];
        for (const word of named) {
          const operand = DECLARATION_OPERAND.exec(word.text);
          if (operand) names.add(operand[1]);
        }
      }
    }
    return false;
  };
  return scan(syntax) || names;
}

/** How bash reads a word as a variable name: all of it, or the name part
 *  of an assignment. */
type NameUse = "name" | "assignment" | undefined;

// Builtins that read every operand as a variable name (an assignment for a
// declaration builtin).
const NAME_OPERAND_BUILTINS = [
  "unset",
  "read",
  "wait",
  ...DECLARATION_BUILTINS,
];

/**
 * True when the hook cannot read the command name: a word up to it, as
 * written, holds a $ or a backtick. The name is cut at its last /, and
 * ${c%/} gives `}`, which is skipped as a keyword (commandCandidates).
 */
function dynamicCommandName(
  words: ShellWord[],
  candidate: EffectiveCommand,
): boolean {
  return words
    .slice(0, words.length - candidate.args.length)
    .some((word) => !ASSIGNMENT.test(word.text) && /[$`]/.test(word.text));
}

/**
 * The words of a command that bash reads as a variable name, where an
 * element's subscript is arithmetic (task 00553c4f): assignments, the
 * operands of unset, read, wait and the declaration builtins, the value of
 * printf -v, the operand of a test -v or -R, and the stdin text read,
 * mapfile and readarray store (an integer name evaluates it). A command name
 * the hook cannot read may be any of them. `integer`: a declaration gives a
 * name the integer attribute.
 */
function nameOperands(nodeWords: ShellWord[]): {
  words: Map<ShellWord, NameUse>;
  values: string[];
} {
  const words = nodeWords.filter((word) => !word.redirect);
  const found = new Map<ShellWord, NameUse>();
  // The text bash may assign to a name: assignment values, the stdin of
  // read, mapfile and readarray, and the words of printf -v.
  const values: string[] = [];
  const candidates = commandCandidates(words);
  // A command that may start at an argument ("$@", task d6c358b2) is no
  // end of the assignments.
  const last = candidates.findLast((candidate) => !candidate.call);
  const commandStart = last
    ? words.length - last.args.length - 1
    : words.length;
  for (const word of words.slice(0, commandStart))
    found.set(word, "assignment");
  for (const candidate of candidates) {
    const args = candidate.args.filter((word) => !word.redirect);
    const name = candidate.name;
    const options = DECLARATION_BUILTINS.includes(name)
      ? declarationOptions(args)
      : [];
    // A nameref's value is a name too.
    const use: NameUse = options.some((option) => /^-\w*n/.test(option))
      ? "name"
      : "assignment";
    const dynamicName = dynamicCommandName(words, candidate);
    // A name the hook cannot read can make any later word an operand,
    // also one commandCandidates took as the name.
    if (dynamicName)
      for (const word of words) if (!found.has(word)) found.set(word, "name");
    if (NAME_OPERAND_BUILTINS.includes(name))
      for (const word of args)
        found.set(word, DECLARATION_BUILTINS.includes(name) ? use : "name");
    if (["read", "mapfile", "readarray"].includes(name) || dynamicName)
      for (const word of nodeWords)
        if (word.redirect === "string") values.push(word.text);
    if (name === "printf" && args.some((word) => /^-v/.test(word.text)))
      values.push(...args.map((word) => word.text));
    args.forEach((word, i) => {
      const previous = args[i - 1]?.text;
      if (name === "printf" && (previous === "-v" || /^-v./.test(word.text)))
        found.set(word, "name");
      if (
        ["test", "[", "[["].includes(name) &&
        (previous === "-v" || previous === "-R")
      )
        found.set(word, "name");
    });
  }
  for (const [word, use] of found)
    if (use === "assignment") {
      const match = ASSIGNMENT.exec(word.text);
      if (match) values.push(word.text.slice(match[0].length));
    }
  return { words: found, values };
}

/**
 * True when the syntax may give a name the integer attribute anywhere
 * (task 00553c4f): a declaration option with i or one the hook cannot
 * read, also in an eval payload. Bash then evaluates each value the name
 * gets as arithmetic, wherever the assignment is on the line (a function
 * body, a loop). A command name the hook cannot read ($c, ${c:-x}) may
 * be a declaration, as may an alias the line defines.
 */
function mayDeclareInteger(syntax: ShellSyntax[], depth = 0): boolean {
  for (const node of syntax) {
    if (!("words" in node)) continue;
    if (node.substitutions.some((nested) => mayDeclareInteger(nested, depth)))
      return true;
    const words = node.words.filter((word) => !word.redirect);
    for (const candidate of commandCandidates(words)) {
      if (dynamicCommandName(words, candidate)) return true;
      const args = candidate.args.filter((word) => !word.redirect);
      // An alias whose value holds a declaration, or a value the hook
      // cannot read.
      if (
        candidate.name === "alias" &&
        args.some(
          (word) =>
            word.text.includes("=") &&
            (word.dynamic ||
              /[$`]/.test(word.text) ||
              word.text
                .slice(word.text.indexOf("=") + 1)
                .split(/[\s;&|()]+/)
                .some((part) => DECLARATION_BUILTINS.includes(part))),
        )
      )
        return true;
      if (candidate.name === "eval") {
        if (args.some((word) => word.dynamic)) return true;
        if (depth >= 4) continue;
        const payload: ShellSyntax[] = [];
        parseCommands(
          stripHeredocBodies(args.map((word) => word.text).join(" ")),
          false,
          true,
          payload,
        );
        if (mayDeclareInteger(payload, depth + 1)) return true;
      }
      if (!DECLARATION_BUILTINS.includes(candidate.name)) continue;
      // A word the hook cannot read, but an assignment, may be -i.
      if (
        args.some((word) => word.dynamic && !word.text.includes("=")) ||
        declarationOptions(args).some((option) => /^-\w*i/.test(option))
      )
        return true;
    }
  }
  return false;
}

/** Every value given to a variable on the line. `outer`: the line an eval
 *  payload runs in, whose names its arithmetic reads.
 *  The line is read in source order. A name the line sets also holds its
 *  value from before the line, the empty value, unless its first mention is
 *  an assignment that always runs (alwaysSetFirst). A line with a loop or a
 *  function is read again until no name gains a value or a flag: a body can
 *  run after a later command of the line. The whole line is read again, not
 *  only the bodies, so a name derived from itself (d=$d/x) on such a line
 *  grows to VARIABLE_VALUE_CAP and is unresolvable.
 *  pwdAt: the folders $PWD is at a command, where they are not inherited's.
 *  Only for a line where only bash sets PWD. */
export function collectVariables(
  syntax: ShellSyntax[],
  inherited: Variables,
  depth = 0,
  outer?: Variables,
  outerInteger = false,
  pwdAt?: ReadonlyMap<ShellSyntax, ReadonlySet<string> | undefined>,
): Variables {
  const variables: Variables = new Map();
  let anyName = false;
  let unreadNames = false;
  // A name arithmetic assigns may hold a number, which stands as the $()
  // that x=$(( )) gives. When arithmetic may assign any name, every name the
  // line sets may, here and in the end pass (a loop runs it again).
  let numberAny = false;
  const reset = (empty: string[]) => {
    variables.clear();
    for (const [name, variable] of inherited)
      variables.set(name, { ...variable, values: [...variable.values] });
    for (const name of empty)
      variables.set(name, {
        values: [{ text: "", raws: [] }],
        state: false,
        unresolvable: false,
      });
    variables.untrackedUnknown = inherited.untrackedUnknown;
    variables.home = inherited.home;
    variables.positional = inherited.positional;
    variables.linePositional = inherited.linePositional;
    anyName = false;
    unreadNames = false;
    numberAny = false;
  };
  reset([]);
  let sweeping = false;
  const entry = (name: string): Variable => {
    let variable = variables.get(name);
    if (!variable) {
      variable = { values: [], state: false, unresolvable: false };
      variables.set(name, variable);
    }
    if (!sweeping) variable.lineSet = true;
    return variable;
  };
  const push = (variable: Variable, value: VariableValue) => {
    const at = variable.values.findIndex((known) => known.text === value.text);
    if (at !== -1) {
      // One text, two values ('$()' is text): the shorter known start.
      const known = variable.values[at];
      if (
        value.open !== undefined &&
        (known.open === undefined || known.open > value.open)
      )
        variable.values[at] = { ...known, open: value.open };
      return;
    }
    // Past this cap (OUT="$OUT $(x)" in a loop) the name is unknown from
    // its start, and no more such values are kept.
    if (
      value.open !== undefined &&
      variable.values.filter((one) => one.open !== undefined).length >=
        OPEN_VALUE_CAP
    ) {
      variable.unknown = true;
      return;
    }
    if (variable.values.length >= VARIABLE_VALUE_CAP) {
      variable.unresolvable = true;
      return;
    }
    variable.values.push(value);
  };
  // The values a word gives, with the flags of the names it reads.
  // In a payload (eval, trap, a callback) the names of the line it runs in
  // are visible too. before: the values += joins the word to. whole: the
  // word is one value (no split), with its references and outputs marked,
  // so each value it gives may keep its known start.
  const valuesOf = (
    name: string,
    word: ValueWord,
    whole: boolean,
    before: VariableValue[] = [],
  ): VariableValue[] => {
    const names = lookup();
    const { state, unresolvable, unknown, results } = expandVariables(
      word,
      names,
    );
    const variable = entry(name);
    if (state) variable.state = true;
    if (unresolvable) variable.unresolvable = true;
    if (unknown || word.outputAt?.length) {
      const output = Boolean(word.outputAt?.length);
      const starts = before.length
        ? before.flatMap((old) => results.map((one) => joinValues(old, one)))
        : results;
      const isOpen = (one: VariableValue) => one.open !== undefined;
      const tail =
        whole &&
        (output ? results.every(isOpen) : results.some(isOpen)) &&
        starts.every((one) => one.open !== 0);
      markUnknown(
        variable,
        output ||
          (word.refs ? expandsUnknown(word.text, word.refs, names) : unknown),
        tail ? "tail" : true,
      );
    }
    return results;
  };
  const assign = (name: string, word: ValueWord, whole = false) => {
    const results = valuesOf(name, word, whole);
    const variable = entry(name);
    for (const result of results) push(variable, result);
  };
  // NAME+=w joins w to each value NAME had; w alone covers an empty NAME.
  // An empty value is one of the values NAME had, so a w with an unknown
  // part counts alone only where NAME had none.
  const append = (name: string, word: ValueWord, whole = false) => {
    const old = [...entry(name).values];
    const results = valuesOf(name, word, whole, old);
    const variable = entry(name);
    for (const result of results)
      if (!old.length || result.open === undefined) push(variable, result);
    if (old.length * results.length > VARIABLE_VALUE_CAP) {
      variable.unresolvable = true;
      return;
    }
    // bash expands a tilde prefix after += too.
    for (const value of old)
      for (const result of results) {
        const inWord = value.text ? tildeInWord(result, variables) : null;
        if (inWord?.state) variable.state = true;
        if (inWord?.unresolvable) variable.unresolvable = true;
        for (const one of inWord?.values ?? [result])
          push(variable, joinValues(value, one));
      }
  };
  const assignWord = (word: ShellWord) => {
    const match = ASSIGNMENT.exec(word.text);
    if (!match) return false;
    const value = valueWord(word, match[0].length);
    if (match[0].endsWith("+=")) append(match[1], value, true);
    else assign(match[1], value, true);
    return true;
  };
  // A for list word or an array element: bash splits an unquoted expansion
  // on IFS, and each field is a value.
  const assignFields = (name: string, word: ShellWord) => {
    if (!word.refs?.some((ref) => !ref.quoted)) {
      // Unquoted output splits, and "$@" gives a word per value.
      const whole =
        !word.outputAt?.some((output) => !output.quoted) &&
        !word.text.includes("@");
      assign(name, word, whole);
      return;
    }
    const ifs = ifsCandidates(variables);
    const expansion = expandVariables(word, variables);
    const fields = expandWord(word, variables);
    if (
      !ifs ||
      expansion.unknown ||
      expansion.unresolvable ||
      fields.unresolvable ||
      fields.unknownValue ||
      word.outputAt?.length ||
      fields.results.some((pieces) => pieces.some((piece) => piece.hole))
    ) {
      if (!ifs) entry(name).unresolvable = true;
      assign(name, word);
      return;
    }
    const variable = entry(name);
    if (expansion.state) variable.state = true;
    const raws = [...new Set(expansion.results.flatMap((r) => r.raws))];
    for (const pieces of fields.results)
      for (const one of ifs)
        for (const { text } of splitFields(pieces, one))
          push(variable, { text, raws });
  };
  // A for list word or an array element that is a glob gives the names it
  // matches, which can start with - (leadingGlob, task fbfeac7f).
  const assignListWord = (name: string, word: ShellWord) => {
    assignFields(name, word);
    if (leadingGlob(word))
      for (const value of entry(name).values)
        if (value.text === word.text) value.glob = true;
  };
  // ${N:=w} and ${N=w} give N the value w for the rest of the line;
  // ${!N:=w} gives it to the name N holds. Only the references bash
  // expands count, also those nested in an operator word: one in '...' or
  // a quoted heredoc is data.
  const assignDefaults = (references: string[]) => {
    for (const reference of references) {
      const match = /^\$\{(!?)([A-Za-z_][A-Za-z0-9_]*)/.exec(reference);
      if (!match || !assignsDefault(reference)) continue;
      const value = DEFAULT_OPERATOR.exec(
        BRACED_REFERENCE.exec(reference)![1],
      )![2];
      if (match[1] === "!") anyName = unreadNames = true;
      else if (/\$\(|`/.test(value)) markUnknown(entry(match[2]));
      else assign(match[2], { text: value });
    }
  };
  // The references bash expands in a word, with those nested in them.
  const wordReferences = (word: ShellWord) => {
    const found = new Set<number>();
    for (const ref of word.refs ?? []) {
      const reference = referenceAt(word.text, ref.at);
      if (!reference) continue;
      const end = ref.at + reference.length;
      for (
        let i = ref.at;
        i !== -1 && i < end;
        i = word.text.indexOf("${", i + 1)
      )
        found.add(i);
    }
    return [...found].flatMap((at) => referenceAt(word.text, at) ?? []);
  };
  const numberEverything = () => {
    numberAny = true;
    sweeping = true;
    for (const name of [...variables.keys()]) assign(name, { text: "$()" });
    sweeping = false;
  };
  const lookup = () => (outer ? withOuter(variables, outer) : variables);
  // Bash expands a subscript in arithmetic text also when the text was
  // quoted (unset 'a[${N:=w}]'), and in each value arithmetic reads.
  // The command lines arithmetic may run (arithmeticTargets), and whether
  // the line may give a name the integer attribute anywhere, which makes
  // each value a name gets arithmetic (mayDeclareInteger).
  const arithmeticPayloads = new Set<string>();
  const integerDeclared = outerInteger || mayDeclareInteger(syntax);
  const arrays = arrayNames(syntax);
  const assignArithmetic = (
    text: string,
    output: boolean,
    payloads = true,
    subscript = true,
  ) => {
    const targets = arithmeticTargets(text, output, lookup(), subscript);
    for (const evaluated of [text, ...targets.texts])
      assignDefaults(nestedReferences(evaluated));
    for (const name of targets.names) assign(name, { text: "$()" });
    if (payloads)
      for (const payload of targets.payloads) arithmeticPayloads.add(payload);
    if (targets.any) numberEverything();
  };
  // The arithmetic in a word: its subscripts and substring offsets and
  // lengths, also the subscripts in the values it expands to. Bash reads a
  // word as a name in many places (test -v, unset, read, ${!y}), so a word
  // whose value the hook does not know (command output, an unknown name,
  // ${!y}) may name an element that assigns any name. That cost is taken:
  // then every name the line tracks may hold a number. Command output is
  // arithmetic only where bash reads it so: in the part of a word read as
  // a name, a subscript or a substring part (here), an arithmetic body, an
  // integer name's value, a value of RANDOM, SRANDOM, OPTIND or HISTCMD
  // (readArithmeticNames) and an array literal a declaration reparses
  // (readReparsed). Elsewhere (echo $(date), x=$(cmd)) it sets no name
  // (task 2427f95b).
  // `name`: how bash reads the word as a name (nameOperands); only then do
  // the command lines in its own subscripts count. Those in the references
  // bash expands in it always do.
  const assignWordArithmetic = (word: ShellWord, name: NameUse) => {
    // The text bash reads as a name (an integer name's value: visit).
    const named =
      name === "assignment"
        ? word.text.slice(0, ASSIGNMENT.exec(word.text)?.[0].length ?? 0)
        : name
          ? word.text
          : "";
    if (word.outputAt?.some(({ at }) => at < named.length)) numberEverything();
    const live = new Set(subscripts(named));
    for (const part of substringParts(word.text))
      assignArithmetic(part, OUTPUT.test(part), false);
    for (const part of subscripts(word.text))
      assignArithmetic(part, OUTPUT.test(part), live.has(part));
    if (!word.refs?.length) return;
    for (const { at } of word.refs) {
      const reference = referenceAt(word.text, at);
      if (!reference) continue;
      for (const part of substringParts(reference))
        assignArithmetic(part, false);
      for (const part of subscripts(reference.slice(2)))
        assignArithmetic(part, false);
      // ${!NAME} reads the value of NAME as a name, subscript included.
      for (const [, indirect] of reference.matchAll(INDIRECT_REFERENCE))
        for (const value of lookup().get(indirect)?.values ?? [])
          for (const part of subscripts(value.text))
            assignArithmetic(part, false);
    }
    const names = lookup();
    // A word with more known values than a word list holds names no
    // element by that alone (`$l,$l` over a loop of 6; task 84e05fad).
    const expansion = expandVariables(word, names, NAME_WORD_CAP);
    if (
      expansion.unresolvable ||
      (expansion.unknown && unknownMayNameElement(word.text, names))
    )
      numberEverything();
    // The subscripts of the values the hook knows still count: they may
    // hold a ${N:=w}.
    for (const result of expansion.results)
      for (const part of subscripts(result.text))
        assignArithmetic(part, false, Boolean(name));
  };
  // Bash evaluates each value of RANDOM, SRANDOM, OPTIND and HISTCMD as
  // arithmetic, whichever setter gives it (task 2427f95b): a value the
  // hook does not know may assign any name.
  const readArithmeticNames = () => {
    for (const name of ARITHMETIC_NAMES) {
      const variable = variables.get(name);
      if (!variable) continue;
      if (
        variable.unknown ||
        variable.opaque ||
        variable.unresolvable ||
        variable.values.some((value) => value.glob)
      )
        numberEverything();
      for (const value of [...variable.values])
        assignArithmetic(value.text, false, true, false);
    }
  };
  // A declaration reparses a value that starts with ( as an array literal
  // when the name is an array (an a or A option, or an array the line may
  // make): command output there is arithmetic, each element's [ ] is a
  // subscript, and the bodies of its $( ) and backticks run, in the value
  // as written and in each value the hook knows it expands to.
  const readReparsed = (word: ShellWord) => {
    const match = ASSIGNMENT.exec(word.text);
    if (!match) return;
    const offset = match[0].length;
    if (word.outputAt?.some(({ at }) => at >= offset)) numberEverything();
    const value = valueWord(word, offset);
    const texts = [
      value.text,
      ...expandVariables(value, lookup()).results.map((result) => result.text),
    ];
    for (const text of new Set(texts)) {
      if (!text.startsWith("(")) continue;
      for (const body of spanSubstitutions(text, true).commands)
        if (body.trim()) arithmeticPayloads.add(body);
      for (const part of elementSubscripts(text))
        assignArithmetic(part, OUTPUT.test(part));
    }
  };
  // A line bash runs later in this shell (an eval payload, a trap, a mapfile
  // callback): the names it sets may hold anything, and its setters count.
  // A word that expands may run any text, so any name may be set. Its text
  // as written and each value the hook knows of a name it references are
  // still read as lines, for the ${N:=w} in them: a value left unknown
  // (cmd='${N:=w}', read as a reference) still gives the text bash runs.
  const readLine = (
    word: ShellWord | undefined,
    text?: string,
    expanding = word && expands(word),
  ) => {
    if (!word) return;
    if (depth >= 4) {
      anyName = true;
      return;
    }
    const written = text ?? word.text;
    const lines = [written];
    if (expanding) {
      anyName = true;
      const names = lookup();
      for (const match of written.matchAll(VARIABLE_REFERENCE))
        for (const value of names.get(match[2] ?? match[3] ?? "")?.values ?? [])
          if (!lines.includes(value.text)) lines.push(value.text);
    }
    for (const line of lines) readPayload(line);
  };
  const readPayload = (line: string) => {
    spendPayload(line);
    const payload: ShellSyntax[] = [];
    parseCommands(stripHeredocBodies(line), false, true, payload);
    const inner = collectVariables(
      payload,
      new Map(),
      depth + 1,
      outer ? withOuter(variables, outer) : variables,
      integerDeclared,
    );
    // The payload runs in this shell: the values it gives stay possible.
    for (const [name, set] of inner) {
      const variable = entry(name);
      evalMaySet(variable);
      if (set.opaque) markUnknown(variable);
      if (set.state) variable.state = true;
      if (set.unresolvable) variable.unresolvable = true;
      for (const value of set.values) push(variable, value);
    }
    if (inner.numberAny) numberEverything();
    for (const payload of inner.arithmeticPayloads ?? [])
      arithmeticPayloads.add(payload);
    if (inner.untrackedUnknown) variables.untrackedUnknown = true;
    if (inner.anyName) anyName = true;
    if (inner.unreadNames) unreadNames = true;
  };
  // PWD is the folders a command runs in (pwdAt), else what it was.
  const pwd = inherited.get("PWD");
  const setPwd = (folders?: ReadonlySet<string>) => {
    if (!pwdAt || !pwd) return;
    const values = [...(folders ?? [])].map((text) => ({ text, raws: [] }));
    variables.set("PWD", {
      ...pwd,
      ...(folders ? { values, unknown: false } : {}),
    });
  };
  // NAME=( ... ) arrives as `NAME=`, then a ( operator, then the elements.
  const visit = (nodes: ShellSyntax[]) => {
    for (let n = 0; n < nodes.length; n++) {
      const node = nodes[n];
      if (!("words" in node)) continue;
      for (const substitution of node.substitutions) visit(substitution);
      setPwd(pwdAt?.get(node));
      variables.positional = positionalAt(variables, node);
      const uses = nameOperands(node.words);
      // A value an integer name gets is arithmetic as a whole: the command
      // lines in its subscripts run. The names it may assign are covered:
      // a literal -i already lets every name hold a number (below).
      if (integerDeclared)
        for (const value of uses.values)
          for (const payload of arithmeticTargets(value, false, lookup(), false)
            .payloads)
            arithmeticPayloads.add(payload);
      for (const word of node.words) {
        assignDefaults(wordReferences(word));
        assignWordArithmetic(word, uses.words.get(word));
        // {NAME}> and the like give NAME a file descriptor number.
        const fd = /^\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(word.text);
        if (fd && !word.quoted && !word.redirect)
          assign(fd[1], { text: "$()" });
      }
      for (const body of node.arithmetic ?? []) {
        assignArithmetic(body, body.includes("$()"));
      }
      const words = node.words.filter((word) => !word.redirect);
      // [[ ]] evaluates both operands of an integer operator as arithmetic.
      // The parser splits [[ at && || ( and a keyword may come first, so
      // the operator is read in every command: `[ 1 -eq x ]` reads a little
      // too much, which fails closed.
      words.forEach((word, index) => {
        if (word.quoted || !TEST_INTEGER_OPERATORS.includes(word.text)) return;
        for (const operand of [words[index - 1], words[index + 1]])
          if (operand)
            assignArithmetic(operand.text, Boolean(operand.outputAt?.length));
      });
      const lastWord = words.at(-1);
      const next = nodes[n + 1];
      const opensArray =
        lastWord &&
        !lastWord.quoted &&
        next &&
        "operator" in next &&
        next.operator === "(" &&
        ASSIGNMENT.exec(lastWord.text)?.[0].length === lastWord.text.length;
      const candidates = commandCandidates(words);
      // Assignments before the command, also those a wrapper passes on
      // (`env D=x sh -c ...`, `sudo D=x ...`).
      // A command that may start at an argument ("$@") ends none.
      const last = candidates.findLast((candidate) => !candidate.call);
      const commandStart = last
        ? words.length - last.args.length - 1
        : words.length;
      for (const word of words.slice(0, commandStart)) assignWord(word);
      for (const candidate of candidates) {
        // A command named by an expansion may be declare, read or eval.
        const nameWord = words[words.length - candidate.args.length - 1];
        if (
          nameWord &&
          expands(nameWord) &&
          commandMaySetNames(nameWord, variables)
        )
          anyName = true;
        const setter = setterOperands(candidate);
        // A name operand the hook cannot read may be any name; an element
        // (a[i]) sets its array.
        for (const word of setter.names) {
          const element = ELEMENT_NAME.exec(word.text);
          if (expands(word) || !element) anyName = true;
          else markUnknown(entry(element[1]));
        }
        for (const callback of setter.callbacks) readLine(callback);
        if (DECLARATION_BUILTINS.includes(candidate.name)) {
          const options = candidate.args.filter((word) =>
            /^[-+]/.test(word.text),
          );
          if (options.some(expands)) anyName = true;
          // An integer attribute (-i) makes each later assignment to the
          // name arithmetic, also one read or printf -v makes.
          if (options.some((word) => /^-[A-Za-z]*i/.test(word.text)))
            numberEverything();
          // A nameref (-n) reads and writes another name. export -n only
          // un-exports.
          const nameref =
            candidate.name !== "export" &&
            options.some((word) => /^[-+][A-Za-z]*n/.test(word.text));
          if (nameref) anyName = true;
          const arrayOption = options.some(
            (word) => expands(word) || /^-[A-Za-z]*[aA]/.test(word.text),
          );
          // A case attribute (-l, -u, -c) changes each later value.
          const folds = options.some((word) =>
            /^[-+][A-Za-z]*[luc]/.test(word.text),
          );
          // declare, typeset and local with no value make an empty name
          // (a function's own); not -f, -F or -p, which name functions or
          // print.
          const empties =
            ["declare", "typeset", "local"].includes(candidate.name) &&
            !options.some((word) => /^[-+][A-Za-z]*[fFp]/.test(word.text));
          for (const word of candidate.args) {
            if (/^[-+]/.test(word.text)) continue;
            const operand = DECLARATION_OPERAND.exec(word.text);
            if (!operand) {
              anyName = true;
              continue;
            }
            // cd cannot set a readonly PWD: it keeps the old folder.
            if (candidate.name === "readonly" && variables.has(operand[1]))
              entry(operand[1]);
            if (nameref) entry(operand[1]).unresolvable = true;
            else if (!assignWord(word) && empties)
              assign(operand[1], { text: "" });
            if (folds) markUnknown(entry(operand[1]));
            if (
              arrayOption ||
              depth > 0 ||
              arrays === true ||
              arrays.has(operand[1])
            )
              readReparsed(word);
          }
        } else if (
          (candidate.name === "for" || candidate.name === "select") &&
          LITERAL_NAME.test(candidate.args[0]?.text ?? "")
        ) {
          // With no `in` list, the loop walks "$@".
          if (candidate.args[1]?.text !== "in")
            markUnknown(entry(candidate.args[0].text));
          else
            for (const word of candidate.args.slice(2))
              assignListWord(candidate.args[0].text, word);
        } else if (candidate.name === "let") {
          for (const word of candidate.args)
            assignArithmetic(word.text, Boolean(word.outputAt?.length));
        } else if (candidate.name === "printf") {
          candidate.args.forEach((word, index) => {
            const name =
              word.text === "-v"
                ? candidate.args[index + 1]?.text
                : /^-v./.test(word.text)
                  ? word.text.slice(2)
                  : undefined;
            if (name) entry(name).unresolvable = true;
          });
        } else if (candidate.name === "unset") {
          // An unset name is empty for the rest of the line.
          const functions = candidate.args.some((word) =>
            /^-[A-Za-z]*f/.test(word.text),
          );
          for (const word of candidate.args) {
            if (/^-/.test(word.text) && !expands(word)) continue;
            const operand = ELEMENT_NAME.exec(word.text);
            if (!operand || expands(word)) anyName = true;
            else if (!functions) assign(operand[1], { text: "" });
          }
        } else if (candidate.name === "trap") {
          for (const payload of trapPayload(candidate.args))
            readLine(candidate.args[payload.at[0]], payload.text);
        } else if (
          candidate.name === "alias" &&
          candidate.args.some(
            (word) => word.text.includes("=") || expands(word),
          )
        )
          // An alias can make any word a setter.
          anyName = true;
        if (unfollowedSetter(candidate) || candidate.coproc) {
          variables.untrackedUnknown = true;
          for (const word of candidate.args)
            if (LITERAL_NAME.test(word.text)) markUnknown(entry(word.text));
        }
        if (candidate.name === "eval") {
          // A literal payload: the names it sets, and its setters.
          const args = candidate.args.filter((word) => !word.redirect);
          readLine(
            args[0] ?? { text: "", quoted: false },
            args.map((word) => word.text).join(" "),
            args.some((word) => word.dynamic || expands(word)),
          );
        } else if (ANY_NAME_SETTERS.includes(candidate.name)) anyName = true;
      }
      if (opensArray) {
        n++; // the ( operator
        const elements = nodes[n + 1];
        if (elements && "words" in elements) {
          const name = ASSIGNMENT.exec(lastWord.text)![1];
          for (const word of elements.words) {
            assignWordArithmetic(word, "name");
            // [k]=v gives element k the value v, not split; [k]+=v joins.
            const keyed = /^\[[^\]]*\](\+?)=/.exec(word.text);
            if (!keyed) {
              assignListWord(name, word);
              continue;
            }
            const raw = word.raw ?? word.text;
            const value = {
              text: word.text.slice(keyed[0].length),
              raw: raw.slice(raw.indexOf("=") + 1),
              outputAt: word.outputAt,
            };
            if (keyed[1]) append(name, value);
            else assign(name, value);
          }
          n++;
        }
      }
    }
  };
  const pass = () => {
    visit(syntax);
    readArithmeticNames();
  };
  pass();
  // The names the line sets whose first mention may come before a value.
  const safe = alwaysSetFirst(syntax);
  const empty = [...variables.keys()].filter(
    (name) => !inherited.has(name) && !safe.has(name),
  );
  const loops = runsOutOfOrder(syntax);
  if (empty.length || loops) {
    reset(empty);
    pass();
  }
  if (loops) {
    // Values and flags only grow and a start only gets shorter, so equal
    // totals mean nothing changed.
    const totals = () => {
      let values = 0;
      let flags = 0;
      // The known starts: a value gets one, or a shorter one.
      let opens = 0;
      let starts = 0;
      for (const variable of variables.values()) {
        values += variable.values.length;
        flags +=
          (variable.unknown === "tail" ? 1 : variable.unknown ? 2 : 0) +
          Number(variable.unresolvable) +
          Number(variable.state);
        for (const { open } of variable.values)
          if (open !== undefined) {
            opens++;
            starts += open;
          }
      }
      return `${variables.size}:${values}:${flags}:${opens}:${starts}:${anyName}:${numberAny}:${variables.untrackedUnknown}`;
    };
    let passes = 1;
    let before: string;
    do {
      before = totals();
      pass();
      passes++;
    } while (totals() !== before && passes < VARIABLE_VALUE_CAP);
    if (totals() !== before)
      for (const [name, variable] of variables)
        if (
          !inherited.has(name) ||
          inherited.get(name)!.values.length !== variable.values.length
        )
          variable.unresolvable = true;
  }
  setPwd();
  variables.positional = inherited.positional;
  if (numberAny) numberEverything();
  variables.numberAny = numberAny;
  variables.arithmeticPayloads = arithmeticPayloads;
  variables.unreadNames = unreadNames;
  if (anyName) {
    // eval and source can set any name: only the names Isomux sets and the
    // shell's own HOME and TMPDIR keep what the hook knows of them.
    variables.anyName = true;
    variables.untrackedUnknown = true;
    for (const [name, variable] of variables)
      if (!variable.state && name !== "HOME" && name !== "TMPDIR")
        evalMaySet(variable);
  }
  return variables;
}

/**
 * True when a reference in a word that the hook does not compute may give
 * an element name, such as a[x=5]. An operator on a name the hook knows
 * (${p:1:2}, ${p%.txt}) gives text made of its values and the word, so
 * with no [ in either it names no element. ${p@E} and ${p@P} can make a [.
 * An operator word with a reference in it may hold one.
 */
function unknownMayNameElement(text: string, variables: Variables): boolean {
  for (const match of text.matchAll(VARIABLE_REFERENCE)) {
    if (!unknownReference(match, variables)) continue;
    // A reference nested in the operator's word (${p/a/a$q}) is not read
    // here: it may add a [.
    const name = match[2];
    if (!name || BASH_SET_NAMES.has(name) || /[@$`]/.test(match[0].slice(1)))
      return true;
    const variable = variables.get(name);
    if (
      variable
        ? variable.unknown ||
          variable.unresolvable ||
          variable.values.some((value) => value.text.includes("["))
        : variables.untrackedUnknown
    )
      return true;
    if (text.includes("[")) return true;
  }
  return false;
}

/**
 * The names a child shell sees: each name the line sets may be empty there,
 * unless exported. The names the office sets (state names, HOME, TMPDIR,
 * PWD) are in its environment.
 */
export function childVariables(variables: Variables): Variables {
  const view: Variables = new Map(
    [...variables].map(([name, variable]) => [
      name,
      variable.state || ["HOME", "TMPDIR", "PWD"].includes(name)
        ? variable
        : {
            ...variable,
            values: variable.values.some((value) => value.text === "")
              ? variable.values
              : [...variable.values, { text: "", raws: [] }],
          },
    ]),
  );
  view.untrackedUnknown = variables.untrackedUnknown;
  view.anyName = variables.anyName;
  view.numberAny = variables.numberAny;
  view.home = variables.home;
  return view;
}

/** The same names, with one variable replaced. */
export function withVariable(
  variables: Variables,
  name: string,
  variable: Variable,
): Variables {
  const view: Variables = new Map(variables).set(name, variable);
  const { untrackedUnknown, anyName, numberAny, home } = variables;
  return Object.assign(view, { untrackedUnknown, anyName, numberAny, home });
}

/** The names of an eval payload's line, under the payload's own. */
function withOuter(variables: Variables, outer: Variables): Variables {
  const view: Variables = new Map([...outer, ...variables]);
  view.untrackedUnknown = variables.untrackedUnknown || outer.untrackedUnknown;
  view.home = variables.home ?? outer.home;
  return view;
}

/** The name gets a value the hook does not know: from its start, or
 *  ("tail") only after known text. */
function markUnknown(
  variable: Variable,
  opaque = true,
  unknown: true | "tail" = true,
): void {
  if (variable.unknown !== true) variable.unknown = unknown;
  variable.evalMaySet = false;
  if (opaque) variable.opaque = true;
}

/** True when a reference bash expands in text (refs) has a value the hook
 *  does not know. */
function expandsUnknown(
  text: string,
  refs: { at: number; end?: number }[],
  variables: Variables,
): boolean {
  return refs.some((ref) => {
    const match = referenceAtRef(text, ref);
    return Boolean(
      match && (match[1] === "!" || unknownReference(match, variables)),
    );
  });
}

/** eval or source may set the name; a value it had stays possible. */
function evalMaySet(variable: Variable): void {
  variable.evalTouched = true;
  if (!variable.unknown) variable.evalMaySet = true;
  variable.unknown = true;
}

/** A builtin that sets names the hook does not follow (UNFOLLOWED_SETTERS). */
function unfollowedSetter(candidate: EffectiveCommand): boolean {
  const flag = (letter: string) =>
    candidate.args.some((word) =>
      new RegExp(`^[-+][A-Za-z]*${letter}`).test(word.text),
    );
  return (
    UNFOLLOWED_SETTERS.includes(candidate.name) ||
    (candidate.name === "printf" && flag("v")) ||
    (candidate.name === "wait" && flag("p")) ||
    (DECLARATION_BUILTINS.includes(candidate.name) && flag("n"))
  );
}

/** True when a word has an expansion or a command output in it. */
function expands(word: ShellWord): boolean {
  return Boolean(word.refs?.length || word.outputAt?.length);
}

/**
 * The words a builtin reads as names it sets (read, mapfile, readarray,
 * getopts, wait -p, printf -v), and its -C callback lines.
 */
function setterOperands(candidate: EffectiveCommand): {
  names: ShellWord[];
  callbacks: ShellWord[];
} {
  const args = candidate.args.filter((word) => !word.redirect);
  if (candidate.name === "getopts")
    return { names: args.slice(1, 2), callbacks: [] };
  const spec = SETTER_OPTIONS[candidate.name];
  const names: ShellWord[] = [];
  const callbacks: ShellWord[] = [];
  if (!spec) return { names, callbacks };
  for (let i = 0; i < args.length; i++) {
    const text = args[i].text;
    if (text === "--" || !/^-./.test(text)) {
      if (spec.operands) names.push(...args.slice(text === "--" ? i + 1 : i));
      break;
    }
    for (let k = 1; k < text.length; k++) {
      if (!spec.value.includes(text[k])) continue;
      const value =
        k + 1 < text.length
          ? { ...args[i], text: text.slice(k + 1) }
          : args[++i];
      if (value && text[k] === spec.name) names.push(value);
      if (value && text[k] === spec.callback) callbacks.push(value);
      break;
    }
  }
  return { names, callbacks };
}

/**
 * True when a command name with an expansion in it may be a builtin that sets
 * a name or runs a line. A name with a literal / is a path, never a builtin.
 */
function commandMaySetNames(word: ShellWord, variables: Variables): boolean {
  if (maskBracedReferences(word).replace(VARIABLE_REFERENCE, "").includes("/"))
    return false;
  if (word.outputAt?.length) return true;
  const { unresolvable, unknownValue, results } = expandWord(word, variables);
  if (unresolvable || unknownValue) return true;
  return results.some((pieces) => {
    if (pieces.some((piece) => piece.hole || piece.text.includes("$")))
      return true;
    return pieces
      .map((piece) => piece.text)
      .join("")
      .split(/\s+/)
      .some((field) => NAME_SETTING_COMMANDS.includes(field));
  });
}

const BLOCK_OPENERS = ["if", "case", "for", "select", "while", "until", "{"];
const BLOCK_CLOSERS = ["fi", "esac", "done", "}"];
export const BLOCK_PARTS = ["then", "else", "elif", "do", "!"];

/**
 * The names whose first mention on the line, in the order bash runs it, is
 * an assignment that always runs in this shell: a statement of only
 * assignments (not +=), or declare, typeset, export or readonly with NAME=w
 * words, at the top level (not in ( ), $( ), { }, a compound command or a
 * function), not after && or ||, and not a pipeline part or a background job.
 * A reference in a statement comes before the names it sets. The variable of
 * a for loop over literal words counts too where each mention of it is in
 * the loop's body. Any other name the line sets may still hold its value
 * from before the line at a use.
 */
function alwaysSetFirst(syntax: ShellSyntax[]): Set<string> {
  const mentioned = new Set<string>();
  const safe = new Set<string>();
  // The variables of for loops over literal words (the first mention of
  // each): open, how many of its loops the walk is in; outside, a mention
  // outside them, where it may hold its value from before the line.
  const loops = new Map<string, { open: number; outside: boolean }>();
  const mention = (name: string) => {
    mentioned.add(name);
    const body = loops.get(name);
    if (body && body.open === 0) body.outside = true;
  };
  // Every $NAME in a word's text counts, quoted or not: an eval or trap
  // line, or a shell's -c payload, reads it when it runs.
  const readWord = (word: ShellWord) => {
    for (const match of word.text.matchAll(VARIABLE_REFERENCE)) {
      const name = match[2] ?? match[3];
      if (name) mention(name);
    }
  };
  const operator = (other: ShellSyntax | undefined) =>
    other && "operator" in other ? other.operator : undefined;
  const walk = (nodes: ShellSyntax[], nested: boolean) => {
    const blocks: string[] = [];
    // The loop variable each open block sets (loops), or null.
    const loopNames: (string | null)[] = [];
    let parens = 0;
    for (let n = 0; n < nodes.length; n++) {
      const node = nodes[n];
      if (!("words" in node)) {
        // A case pattern ends with a ) of its own.
        if (blocks.at(-1) === "case") continue;
        if (node.operator === "(") parens++;
        else if (node.operator === ")") parens--;
        continue;
      }
      for (const substitution of node.substitutions) walk(substitution, true);
      for (const word of node.words) readWord(word);
      for (const body of node.arithmetic ?? [])
        for (const match of body.matchAll(/[A-Za-z_][A-Za-z0-9_]*/g))
          mention(match[0]);
      const words = node.words.filter((word) => !word.redirect);
      const before = operator(nodes[n - 1]);
      // `for NAME in WORD...` with literal words, NAME's first mention:
      // NAME holds one of them in the body (task 84e05fad).
      // The loop may follow `do`, `then` or the like: `do for f in a b`.
      const at = words.findIndex(
        (word) => word.quoted || !BLOCK_PARTS.includes(word.text),
      );
      const loop =
        at !== -1 &&
        words[at].text === "for" &&
        !words[at].quoted &&
        LITERAL_NAME.test(words[at + 1]?.text ?? "") &&
        words[at + 2]?.text === "in" &&
        words.length > at + 3 &&
        words
          .slice(at + 3)
          .every(
            (word) =>
              (word.raw ?? word.text) === word.text &&
              !/[$`*?[\]{}~]/.test(word.text),
          )
          ? words[at + 1].text
          : null;
      if (loop !== null && !mentioned.has(loop) && !loops.has(loop))
        loops.set(loop, { open: 0, outside: false });
      let k = 0;
      for (; k < words.length && !words[k].quoted; k++) {
        const text = words[k].text;
        if (BLOCK_OPENERS.includes(text) || text === "function") {
          blocks.push(text);
          const body = k === at && loop !== null ? loops.get(loop) : undefined;
          if (body) body.open++;
          loopNames.push(body ? loop : null);
        } else if (BLOCK_CLOSERS.includes(text)) {
          blocks.pop();
          const name = loopNames.pop();
          const body = name ? loops.get(name) : undefined;
          if (body) body.open--;
        } else if (!BLOCK_PARTS.includes(text)) break;
      }
      const rest = words.slice(k);
      const after = operator(nodes[n + 1]);
      // NAME=( ... ): the elements are read before NAME is set.
      const elements = nodes[n + 2];
      if (after === "(" && elements && "words" in elements)
        for (const word of elements.words) readWord(word);
      let always =
        !nested &&
        parens === 0 &&
        blocks.length === 0 &&
        (before === undefined || [";", "\n", "&"].includes(before)) &&
        !["|", "|&", "&"].includes(after ?? "");
      let assignments = rest.filter((word) => ASSIGNMENT.test(word.text));
      if (
        ["declare", "typeset", "export", "readonly"].includes(
          rest[0]?.text ?? "",
        ) &&
        !expands(rest[0])
      ) {
        assignments = rest
          .slice(1)
          .filter((word) => ASSIGNMENT.test(word.text));
        if (rest.slice(1).some((word) => /^[-+][A-Za-z]*n/.test(word.text)))
          always = false;
      } else if (assignments.length !== rest.length) always = false;
      for (const word of assignments) {
        const match = ASSIGNMENT.exec(word.text)!;
        if (always && !mentioned.has(match[1]) && !match[0].endsWith("+="))
          safe.add(match[1]);
        mentioned.add(match[1]);
      }
    }
  };
  walk(syntax, false);
  for (const [name, body] of loops) if (!body.outside) safe.add(name);
  return safe;
}

/**
 * True when the line may run a command after one that comes later in it: a
 * loop runs its body again, and a function body runs at each call.
 */
function runsOutOfOrder(syntax: ShellSyntax[]): boolean {
  return syntax.some((node, n) => {
    if (!("words" in node)) return false;
    if (node.substitutions.some(runsOutOfOrder)) return true;
    const words = node.words.filter((word) => !word.redirect);
    for (const word of words) {
      if (word.quoted) break;
      if (LOOP_KEYWORDS.includes(word.text) || word.text === "function")
        return true;
      if (!COMMAND_KEYWORDS.includes(word.text)) break;
    }
    // NAME ( ) defines a function; NAME=( ) is an empty array.
    const open = syntax[n + 1];
    const close = syntax[n + 2];
    return (
      words.length > 0 &&
      !ASSIGNMENT.test(words.at(-1)!.text) &&
      Boolean(open && "operator" in open && open.operator === "(") &&
      Boolean(close && "operator" in close && close.operator === ")")
    );
  });
}

export const LOOP_KEYWORDS = ["for", "select", "while", "until"];
