/**
 * The values a shell line gives its names: arithmetic assignments, parameter
 * and tilde expansion, word splitting, the setters the hook follows, and where
 * a line may change its directory.
 */

import { homedir, userInfo } from "os";
import { isAbsolute, resolve } from "path";
import { COMMAND_KEYWORDS } from "./shell-wrappers.ts";
import {
  type AgentShell,
  ISOMUX_DIR,
  policyCwd,
  STATE_PATH_VARIABLES,
} from "./safety-policy-core.ts";
import {
  ASSIGNMENT,
  assignsDefault,
  BRACED_REFERENCE,
  declarationOptions,
  DEFAULT_OPERATOR,
  type EffectiveCommand,
  maskBracedReferences,
  memo,
  type ShellSyntax,
  type ShellWord,
  trapPayload,
  type ValueWord,
  type Variable,
  type Variables,
  type VariableValue,
} from "./safety-policy-words.ts";
import {
  expandBraces,
  nestedReferences,
  referenceAt,
  spanSubstitutions,
  stripHeredocBodies,
  TooDeep,
} from "./safety-policy-scan.ts";
import { parseCommands } from "./safety-policy-shell.ts";
import { commandCandidates } from "./safety-policy-wrappers.ts";
import { globMatches } from "./safety-policy-glob.ts";

// A name an arithmetic expression assigns: `x = 1`, `x += 1`, `x <<= 1`,
// `x++`, `--x`. `==`, `<=`, `>=` and `!=` compare. An element, `x[i] = 1`,
// is an assignment after a ] (ELEMENT_ASSIGNMENT).
const ARITHMETIC_ASSIGNMENT =
  /(?<![\w$])([A-Za-z_]\w*)\s*(?:(?:[-+*/%&^|]|<<|>>)?=(?!=)|\+\+|--)|(?:\+\+|--)\s*([A-Za-z_]\w*)/g;
const ELEMENT_ASSIGNMENT = /\]\s*(?:(?:[-+*/%&^|]|<<|>>)?=(?!=)|\+\+|--)/g;

/** The names an arithmetic expression may assign. Linear in the text. */
function arithmeticAssignments(text: string): string[] {
  const names = [...text.matchAll(ARITHMETIC_ASSIGNMENT)].map(
    (match) => match[1] ?? match[2],
  );
  if (!text.includes("]")) return names;
  const { openOf } = bracketPairs(text, "[", "]");
  for (const match of text.matchAll(ELEMENT_ASSIGNMENT)) {
    // The name before the [ that this ] closes. Each [ has its own run of
    // name characters, so the walks do not overlap.
    let start = openOf[match.index];
    while (start > 0 && /\s/.test(text[start - 1])) start--;
    const end = start;
    while (start > 0 && /\w/.test(text[start - 1])) start--;
    if (/^[A-Za-z_]/.test(text.slice(start, end)))
      names.push(text.slice(start, end));
  }
  return names;
}

/**
 * Where each open and close bracket of a kind pairs, in one pass. Quotes
 * are not skipped. An open with no close pairs with the end of the text
 * (closeOf), a close with no open with -1 (openOf).
 */
function bracketPairs(
  text: string,
  open: string,
  close: string,
): { closeOf: Int32Array; openOf: Int32Array } {
  const closeOf = new Int32Array(text.length).fill(text.length);
  const openOf = new Int32Array(text.length).fill(-1);
  const stack: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === open) stack.push(i);
    else if (text[i] === close && stack.length) {
      const at = stack.pop()!;
      closeOf[at] = i;
      openOf[i] = at;
    }
  }
  return { closeOf, openOf };
}

/**
 * The element subscripts in a word: the text in a [ ] after a name, or at
 * the start of the word (an element of a=([i]=v)). A nested one is part of
 * the outer one; a [ with no ] runs to the end of the word.
 */
function subscripts(text: string): string[] {
  if (!text.includes("[")) return [];
  const { closeOf } = bracketPairs(text, "[", "]");
  const parts: string[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "[" || (i > 0 && !/\w/.test(text[i - 1]))) continue;
    parts.push(text.slice(i + 1, closeOf[i]));
    i = closeOf[i];
  }
  return parts;
}

/**
 * The offset and length text of each ${NAME:offset:length} in a word, also
 * ${@:...} and ${a[i]:...}; not the ${NAME:-w} operators. A nested one is
 * part of the outer one; a ${ with no } runs to the end of the word.
 */
function substringParts(text: string): string[] {
  if (!text.includes("${")) return [];
  const braces = bracketPairs(text, "{", "}");
  const brackets = bracketPairs(text, "[", "]");
  const name = /[A-Za-z_]\w*|[0-9]+|[@*]/y;
  const parts: string[] = [];
  for (let i = 0; i < text.length - 1; i++) {
    if (text[i] !== "$" || text[i + 1] !== "{") continue;
    name.lastIndex = i + 2;
    const match = name.exec(text);
    if (!match) continue;
    let at = name.lastIndex;
    if (text[at] === "[") at = brackets.closeOf[at] + 1;
    if (text[at] !== ":" || /^[-=?+]?$/.test(text[at + 1] ?? "")) continue;
    const end = braces.closeOf[i + 1];
    parts.push(text.slice(at + 1, end));
    i = end;
  }
  return parts;
}

/**
 * The subscript of each element of an array literal, `(...)` text that a
 * declaration reparses: a [ ] at the start of an element, also those
 * subscripts() finds after a name. A [ with no ] runs to the end.
 */
function elementSubscripts(text: string): string[] {
  const { closeOf } = bracketPairs(text, "[", "]");
  const parts = subscripts(text);
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "[" || (i > 0 && !/[\s(]/.test(text[i - 1]))) continue;
    parts.push(text.slice(i + 1, closeOf[i]));
    i = closeOf[i];
  }
  return parts;
}

/** Arithmetic text as bash evaluates it: without quotes and line
 *  continuations. Removing more only finds more names. */
function arithmeticText(text: string): string {
  return text.replace(/\\\n/g, "").replace(/["'\\]/g, "");
}

// A name arithmetic reads: not part of a number such as 0x1f or 16#ff, and
// not a reference such as $x, which is expanded first.
const ARITHMETIC_NAME = /(?<![\w$#])[A-Za-z_]\w*/g;
// ${!NAME}, ${!NAME[i]} and ${!NAME<operator>...} (${!NAME@Q} too): bash
// reads the value of NAME as a name. Not ${!NAME*} or ${!NAME@}, which
// list names.
const INDIRECT_REFERENCE = /\$\{!([A-Za-z_]\w*)(?!\w|[*@]\})/g;
// Command output in a part of a word, as written (`$(cmd)`, a backtick) or
// as the parser leaves it (`$()`); not an arithmetic $(( )).
const OUTPUT = /\$\((?!\()|`/;
// An integer operator of [[ ]]: both operands are arithmetic.
const TEST_INTEGER_OPERATORS = ["-eq", "-ne", "-lt", "-le", "-gt", "-ge"];

/**
 * The names an arithmetic text may assign: those it writes (`x = 1`), and,
 * as bash evaluates the value of a name it reads as an expression, those the
 * values it reads assign, followed through values of values (`y=x=5;
 * $((y))`). `text` holds references as written; `output` marks command output
 * in it. `any`: the text may assign any name, as it holds text the hook does
 * not know (command output, an unknown value). `texts`: each text it
 * evaluates that the hook knows, the expanded text and the values it
 * follows, also when another part is unknown: bash expands the references in
 * their subscripts, ${N:=w} included.
 * `payloads` (task 00553c4f): bash expands the subscript of an element it
 * reads (a[$(cmd)]), so each $( ) and backtick body in a subscript of the
 * text, its expansion and the values it reads is a command line that may
 * run; with `subscript`, the text is itself a subscript, so all of it.
 */
function arithmeticTargets(
  text: string,
  output: boolean,
  variables: Variables,
  subscript = true,
): { names: Set<string>; any: boolean; texts: string[]; payloads: string[] } {
  const names = new Set<string>();
  const seen = new Set<string>();
  const texts: string[] = [];
  const followed = new Set<string>();
  const payloads: string[] = [];
  let any = output;
  const collect = (part: string) => {
    for (const body of spanSubstitutions(part, true).commands)
      if (body.trim()) payloads.push(body);
  };
  if (subscript) collect(text);
  const follow = (expanded: string) => {
    texts.push(expanded);
    for (const part of subscripts(expanded)) collect(part);
    // A reference the expansion left as written (its name may hold a
    // value the hook does not know) still gives each value it knows.
    for (const match of expanded.matchAll(VARIABLE_REFERENCE)) {
      const name = match[2] ?? match[3];
      if (!name || followed.has(name)) continue;
      followed.add(name);
      for (const value of variables.get(name)?.values ?? []) follow(value.text);
    }
    const plain = arithmeticText(expanded);
    for (const name of arithmeticAssignments(plain)) names.add(name);
    for (const [name] of plain.matchAll(ARITHMETIC_NAME)) {
      if (seen.has(name)) continue;
      seen.add(name);
      const variable = variables.get(name);
      if (
        BASH_SET_NAMES.has(name) ||
        (variable
          ? variable.unknown || variable.unresolvable
          : variables.untrackedUnknown)
      )
        any = true;
      // The known values of an unknown name may still be read.
      for (const value of variable?.values ?? []) follow(value.text);
    }
  };
  const expansion = expandVariables({ text }, variables);
  if (expansion.unknown || expansion.unresolvable) any = true;
  for (const result of expansion.results) follow(result.text);
  return { names, any, texts, payloads };
}

/**
 * Names bash sets by itself to text that can hold a path (bash 5.2 manual,
 * "Shell Variables"). PWD is followed while the line does not move.
 */
const BASH_SET_NAMES = new Set([
  "_",
  "OLDPWD",
  "DIRSTACK",
  "BASH_REMATCH",
  "REPLY",
  "OPTARG",
  "MAPFILE",
  "COPROC",
  "BASH_ARGV",
  "BASH_ARGV0",
  "BASH_SOURCE",
  "BASH_COMMAND",
  "BASH_EXECUTION_STRING",
  "FUNCNAME",
  "READLINE_LINE",
  "COMP_LINE",
  "COMP_WORDS",
  "COMPREPLY",
]);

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
const ANY_NAME_SETTERS = ["eval", "source", "."];

// Past this many values a name, or combinations a target, are unresolvable.
export const VARIABLE_VALUE_CAP = 32;
// Past this many values with an unknown part, a name is unknown from its
// start (Variable.unknown).
const OPEN_VALUE_CAP = 8;

/** How many values a word may expand to when the check only looks for the
 *  array elements it may name (assignWordArithmetic). */
const NAME_WORD_CAP = 1024;
// The payloads every check of one line reads, at every depth (eval, trap,
// bash -c, callbacks), and their text; checkBashSafety adds 4 times the
// line's length to the text. Each value of a payload that runs a payload is
// a line, so reads grow as values^depth; past either cap, the line is refused.
export const PAYLOAD_READ_CAP = 256;
export const PAYLOAD_TEXT_CAP = 32 * 1024;

/** Takes a payload of `text` from the line's budget; past it, TooDeep. */
export function spendPayload(text: string): void {
  const budget = memo?.payloads;
  if (!budget) return;
  budget.left--;
  budget.text -= text.length;
  if (budget.left < 0 || budget.text < 0) throw new TooDeep();
}
export const DECLARATION_BUILTINS = [
  "export",
  "declare",
  "local",
  "readonly",
  "typeset",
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
// $NAME, ${NAME}, ${NAME[i]}, ${NAME<op>...}, ${!...}, ${N...}, and the
// positional and special parameters $0-$9 $@ $* $# $? $$ $! $-.
const VARIABLE_REFERENCE =
  /\$(?:\{(!?)([A-Za-z_][A-Za-z0-9_]*)?(?:\[[^\]]*\])?[^}]*\}|([A-Za-z_][A-Za-z0-9_]*|[0-9@*#?$!-]))/g;
const PATH_DELIMITERS = /[/)"'}\s(=`;|&<>]/;

// HOME starts as "~", so $HOME and a leading ~ both resolve from the shell's
// home (resolvePath), and through every value HOME gets on the line. TMPDIR
// is followed only when the context gives the shell's own.
export function seededVariables(shell: AgentShell, cwd: unknown): Variables {
  const variables: Variables = new Map(
    STATE_PATH_VARIABLES.map((name) => [
      name,
      { values: [], state: true, unresolvable: false },
    ]),
  );
  variables.set("HOME", {
    values: [{ text: "~", raws: [] }],
    state: false,
    unresolvable: false,
  });
  variables.home = shell.home;
  if (shell.tmpDir)
    variables.set("TMPDIR", {
      values: [{ text: shell.tmpDir, raws: [] }],
      state: false,
      unresolvable: false,
    });
  const directory = policyCwd(cwd);
  variables.set("PWD", {
    values: directory ? [{ text: directory, raws: [] }] : [],
    state: false,
    unresolvable: false,
    unknown: !directory,
  });
  return variables;
}

/**
 * The values of $N or ${N} (N from 1 to 9) where the line gives the
 * positional parameters known values (Variables.positional, task
 * dc5aeeec): the Nth value of each list, or "" where a list is shorter.
 * Any other form ($0, ${10}, an operator) stays unknown: undefined.
 */
function positionalVariable(
  match: RegExpMatchArray,
  variables: Variables,
): Variable | undefined {
  const lists = variables.positional;
  if (!lists) return undefined;
  const digit = match[3] ?? /^\$\{([1-9])\}$/.exec(match[0])?.[1];
  if (!digit || !/^[1-9]$/.test(digit)) return undefined;
  const texts = new Set(lists.map((list) => list[Number(digit) - 1] ?? ""));
  return {
    values: [...texts].map((text) => ({ text, raws: [] })),
    state: false,
    unresolvable: false,
  };
}

/**
 * True when a reference stands for a value the hook does not know: a
 * positional parameter with no known value (positionalVariable), a name
 * bash sets, an operator the hook does not compute, or a name the line
 * fills in a way the hook does not follow.
 * $# $? $$ $! $- and ${#NAME} give numbers or flags, never a path.
 */
function unknownReference(
  match: RegExpMatchArray,
  variables: Variables,
): boolean {
  if (positionalVariable(match, variables)) return false;
  if (match[3]) {
    if (/^[0-9@*]$/.test(match[3])) return true;
    if (/^[#?$!-]$/.test(match[3])) return false;
  } else {
    const inner = match[0].slice(2, -1);
    if (
      /^(?:[#?$!-]|#[0-9@*]?|#[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?)$/.test(
        inner,
      )
    )
      return false;
    if (!match[2] || match[1] === "!") return true;
    const rest = BRACED_REFERENCE.exec(match[0])?.[1] ?? "";
    if (rest && !DEFAULT_OPERATOR.test(rest)) return true;
  }
  const name = match[2] ?? match[3];
  if (BASH_SET_NAMES.has(name)) return true;
  const variable = variables.get(name);
  return variable
    ? Boolean(variable.unknown)
    : Boolean(variables.untrackedUnknown);
}

/**
 * The variable of a plain $NAME or ${NAME} that is unknown only after known
 * text (Variable.unknown "tail"), or null: an operator or a subscript, a
 * name bash sets, and a name with a state path or a value the hook cannot
 * follow have no known start.
 */
function tailVariable(
  match: RegExpMatchArray,
  variables: Variables,
): Variable | null {
  const name =
    match[3] ?? /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(match[0])?.[1];
  if (name === undefined || BASH_SET_NAMES.has(name)) return null;
  const variable = variables.get(name);
  return variable?.unknown === "tail" &&
    !variable.state &&
    !variable.unresolvable
    ? variable
    : null;
}

/**
 * The path segments of a target. An unbraced $NAME ends where its name ends,
 * like ${NAME}: the name may be unset, so $x.isomux can be .isomux.
 */
function pathSegments(text: string): string[] {
  return text
    .replace(/\$(?:[A-Za-z_][A-Za-z0-9_]*|[0-9@*#?$!-])/g, "$&/")
    .split(PATH_DELIMITERS);
}

export function namesIsomuxSegment(text: string): boolean {
  return pathSegments(text).includes(".isomux");
}

// A glob segment: *, ?, [...] or an extglob group @( !( +( *( ?(.
const GLOB_SYNTAX = /[*?[]|[@!+]\(/;
const EXTGLOB = /[@!+*?]\(/;

export function hasGlob(text: string): boolean {
  return GLOB_SYNTAX.test(text);
}

/**
 * True when a path segment can be `name`. A glob matches with case or
 * without (nocaseglob can be on), and its * a leading dot (dotglob); an
 * extglob group can be any name. A literal segment matches only itself.
 */
export function segmentMayBe(segment: string, name: string): boolean {
  if (segment === name) return true;
  if (!hasGlob(segment)) return false;
  if (EXTGLOB.test(segment)) return true;
  return globMatches(segment, name);
}

/** Like namesIsomuxSegment, for a segment that is a glob. */
export function mayNameIsomuxSegment(text: string): boolean {
  return pathSegments(text).some((segment) => segmentMayBe(segment, ".isomux"));
}

/**
 * True when a glob segment can match . or .., which the lexical resolve cannot
 * fold: only one that starts with a literal dot can (globskipdots off).
 */
export function mayBeDotSegment(text: string): boolean {
  return text
    .split("/")
    .some(
      (segment) =>
        segment.startsWith(".") &&
        !/^\.[^.*?[@!+]/.test(segment) &&
        hasGlob(segment) &&
        (segmentMayBe(segment, ".") || segmentMayBe(segment, "..")),
    );
}

/**
 * The words bash makes of a word's brace expansion. A ${...} reference is no
 * brace group. null past the sanity limit.
 */
export function expandWordBraces(text: string): string[] | null {
  const references: string[] = [];
  const masked = text.replace(/\$\{[^}]*\}/g, (reference) => {
    references.push(reference);
    return `\uE000${references.length - 1}\uE000`;
  });
  if (!/\{[^}]*,/.test(masked)) return [text];
  const words = expandBraces(masked);
  return (
    words?.map((word) =>
      word.replace(/\uE000(\d+)\uE000/g, (_, index) => references[+index]),
    ) ?? null
  );
}

/**
 * True when bash may glob a word into words whose first character it does
 * not know: the word as written starts with an unquoted glob, also inside
 * a brace group (`*`, `?x`, `[-]x`, `{*,x}`, `@(x)`). Such a word can match
 * a file named like an option, -i (task fbfeac7f).
 */
export function leadingGlob(word: ShellWord): boolean {
  if (word.redirect || word.raw === undefined) return false;
  return (expandWordBraces(word.raw) ?? [word.raw]).some((text) =>
    startsWithGlob(text.replace(/^(?:''|""|\$'')+/, "")),
  );
}

// One [name], [name op value] of a CSS attribute selector: the name, and the
// quoted value.
const SELECTOR_BRACKET =
  /^\[([A-Za-z][A-Za-z0-9_]*(?:-[A-Za-z0-9][A-Za-z0-9_]*)*)(?:[~|^$*]?=(?:"([^"'\\$`[\]]*)"|'([^"'\\$`[\]]*)'|[A-Za-z0-9_]+))?\]/;

/**
 * A word that is, as a whole, a CSS attribute selector (`[data-ask="a"]`,
 * `[role="tab"]:hover,`) and that bash cannot match to a name of two or
 * more characters that starts with - or + (task 2cdefe82). null: any other
 * word. dash: it can match the name `-`. Only listed shapes count: text
 * after a bracket could make a key or a subcommand (dd [o]f=x, git [p]ush),
 * and an empty quote can hide a negation ([""!a]x).
 */
export function attributeSelector(raw: string): { dash: boolean } | null {
  const first = SELECTOR_BRACKET.exec(raw);
  if (!first) return null;
  const value = (match: RegExpExecArray) => match[2] ?? match[3];
  let rest = raw.slice(first[0].length);
  // A - in the name is a range, or itself after a range (a-b-c). After _ it
  // counts as itself, to be careful.
  const sign =
    /_-|[A-Za-z0-9]-[A-Za-z0-9]-/.test(first[1]) ||
    /[-+]/.test(value(first) ?? "");
  if (!rest) return { dash: sign };
  const second = SELECTOR_BRACKET.exec(rest);
  if (second) {
    if (value(first) === undefined || value(second) === undefined) return null;
    rest = rest.slice(second[0].length);
  }
  return !sign && /^(?::[a-z-]+)*,?$/.test(rest) ? { dash: false } : null;
}

/** Whether text starts with a glob: * ?, a [...] class or an extglob. */
export function startsWithGlob(text: string): boolean {
  return /^(?:[*?]|[@!+]\()/.test(text) || /^\[[^]*\]/.test(text);
}

/**
 * True when a glob path can match a path at or below the state root: the
 * state root itself, or the .isomux in the home folder that resolvePath maps
 * to it. `**` spans any number of segments.
 */
export function globMayReachStateRoot(pattern: string, home: string): boolean {
  return stateRoots(home).some((root) =>
    globDepths(pattern, root).has(root.split("/").filter(Boolean).length),
  );
}

/**
 * True when a glob path can match a folder above the state root, which a
 * program that writes below each folder it names may write into
 * (holdsStateRoot for a literal path).
 */
export function globMayHoldStateRoot(pattern: string, home: string): boolean {
  return stateRoots(home).some((root) => {
    const depth = root.split("/").filter(Boolean).length;
    return [...globDepths(pattern, root)].some((at) => at < depth);
  });
}

/** How many leading segments of root a match of the glob path can be:
 *  root's length for a match at or below root. `**` spans any number of
 *  segments. */
function globDepths(pattern: string, root: string): Set<number> {
  const parts = pattern.split("/").filter(Boolean);
  const names = root.split("/").filter(Boolean);
  let reached = new Set([0]);
  for (const part of parts) {
    const next = new Set<number>();
    for (const at of reached) {
      if (at === names.length) next.add(at);
      else if (part.includes("**"))
        for (let k = at; k <= names.length; k++) next.add(k);
      else if (segmentMayBe(part, names[at])) next.add(at + 1);
    }
    reached = next;
    if (reached.size === 0) break;
  }
  return reached;
}

/** The paths that hold office state (globMayReachStateRoot). */
function stateRoots(home: string): string[] {
  return [
    ...new Set([
      ISOMUX_DIR,
      resolve(homedir(), ".isomux"),
      resolve(home, ".isomux"),
    ]),
  ];
}

/** True when a literal absolute path is a folder above office state:
 *  the state root is below it (task 024ad5ad). */
export function holdsStateRoot(path: string, home: string): boolean {
  const folder = path.replace(/\/+$/, "");
  return stateRoots(home).some((root) => root.startsWith(`${folder}/`));
}

/**
 * True when the line may change the shell's directory, and with it PWD: a
 * directory command, eval or source, or a command named by an expansion.
 */
export function lineMayMove(syntax: ShellSyntax[]): boolean {
  return lineMove(syntax) !== null;
}

/**
 * What may change the shell's directory on the line (lineMayMove): true for
 * a directory command, eval or source; else the first command name word that
 * expands, as written; null when nothing can.
 */
export function lineMove(syntax: ShellSyntax[]): true | string | null {
  const moves = [...DIRECTORY_COMMANDS, ...ANY_NAME_SETTERS];
  let named: string | null = null;
  const visit = (nodes: ShellSyntax[]): boolean =>
    nodes.some((node) => {
      if (!("words" in node)) return false;
      if (node.substitutions.some(visit)) return true;
      const words = node.words.filter((word) => !word.redirect);
      if (words.some((word) => moves.includes(word.text) && word.text !== "."))
        return true;
      for (const candidate of commandCandidates(words)) {
        if (candidate.name === ".") return true;
        const nameWord = words[words.length - candidate.args.length - 1];
        if (nameWord?.dynamic) named ??= nameWord.raw ?? nameWord.text;
      }
      return false;
    });
  return visit(syntax) ? true : named;
}

/** The reference bash expands at ref.at in text, cut at the end of its
 *  name (ref.end). null: a $ bash keeps as text. */
function referenceAtRef(
  text: string,
  ref: { at: number; end?: number },
): RegExpExecArray | null {
  const pattern = new RegExp(VARIABLE_REFERENCE.source, "y");
  pattern.lastIndex = ref.at;
  const match = pattern.exec(text);
  if (!match?.[3] || ref.end === undefined) return match;
  if (ref.at + match[0].length <= ref.end) return match;
  pattern.lastIndex = ref.at;
  return pattern.exec(text.slice(0, ref.end));
}

/**
 * The references bash expands in a word: one at each offset in refs, except
 * one nested in the word of an earlier one. A $ from '...', $'...' or \$ is
 * text, so a reference it opens (\${a:-$d}) is no match, and the one nested
 * in it ($d) is. Without refs, every match in the text.
 */
function wordReferences(word: {
  text: string;
  refs?: { at: number; end?: number }[];
}): RegExpExecArray[] {
  if (!word.refs) return [...word.text.matchAll(VARIABLE_REFERENCE)];
  const matches: RegExpExecArray[] = [];
  let end = 0;
  for (const ref of [...word.refs].sort((a, b) => a.at - b.at)) {
    if (ref.at < end) continue;
    const match = referenceAtRef(word.text, ref);
    if (!match) continue;
    matches.push(match);
    end = ref.at + match[0].length;
  }
  return matches;
}

/**
 * True when the hook cannot read a command name word: it holds command
 * output, or a reference whose value it does not have (unknown, or a name
 * the line never sets). Such a command can be any command, eval and set
 * too (task 52b95e34).
 */
export function unreadName(
  word: ShellWord | undefined,
  variables: Variables,
): boolean {
  if (!word?.dynamic) return false;
  if (word.outputAt?.length) return true;
  if (!word.refs) return false;
  const { unresolvable, unknown, results } = expandVariables(word, variables);
  return (
    unresolvable || unknown || results.some((result) => /\$/.test(result.text))
  );
}

/**
 * The texts a word may expand to with the names tracked so far. A reference
 * to an untracked name stays as written. The word of a default or
 * alternative operator (${N:-w}, ${N:+w}) is one more value. unknown: a
 * reference or an operator word the hook does not know the value of
 * (unknownReference, unknownOperand). A name whose values start with known
 * text (tailVariable) gives those values, and is unknown too. open, in a
 * result: where its first unknown part starts.
 */
export function expandVariables(
  word: {
    text: string;
    raw?: string;
    refs?: { at: number; end?: number }[];
    outputAt?: { at: number }[];
  },
  variables: Variables,
  cap = VARIABLE_VALUE_CAP,
): {
  state: boolean;
  unresolvable: boolean;
  unknown: boolean;
  expanded: boolean;
  results: VariableValue[];
} {
  // "$@" as a whole word: each value of each list the line gives the
  // positional parameters is one word (task dc5aeeec). An empty list
  // gives none; it stands as "" here.
  const all = variables.positional;
  if (all && /^"\$(?:@|\{@\})"$/.test(word.raw ?? "")) {
    const texts = new Set(all.flat());
    if (all.some((list) => !list.length)) texts.add("");
    return {
      state: false,
      unresolvable: false,
      unknown: false,
      expanded: true,
      results: [...texts].map((text) => ({ text, raws: [word.raw ?? ""] })),
    };
  }
  let state = false;
  let unresolvable = false;
  let unknown = false;
  let expanded = false;
  let results: VariableValue[] = [{ text: "", raws: [word.raw ?? word.text] }];
  let last = 0;
  // hole: where in text a value the hook does not know starts.
  const append = (text: string, hole = -1) => {
    for (const result of results) {
      if (hole !== -1) result.open ??= result.text.length + hole;
      result.text += text;
    }
  };
  // The text up to `end`, with the first command output in it a hole.
  const appendLiteral = (end: number) => {
    const output = Math.min(
      ...(word.outputAt ?? [])
        .map(({ at }) => at)
        .filter((at) => at >= last && at < end),
    );
    append(
      word.text.slice(last, end),
      Number.isFinite(output) ? output - last : -1,
    );
  };
  for (const match of wordReferences(word)) {
    appendLiteral(match.index);
    last = match.index + match[0].length;
    const name = match[2] ?? match[3];
    if (match[1] === "!") {
      unresolvable = true;
      append(match[0], 0);
      continue;
    }
    if (unknownReference(match, variables)) {
      unknown = true;
      const tail = tailVariable(match, variables);
      if (!tail || results.length * tail.values.length > cap) {
        append(match[0], 0);
        continue;
      }
    }
    const variable =
      positionalVariable(match, variables) ??
      (name ? variables.get(name) : undefined);
    const rest = match[3] ? "" : (BRACED_REFERENCE.exec(match[0])?.[1] ?? "");
    const operator = DEFAULT_OPERATOR.exec(rest);
    // The word of ${N?w} is only an error message.
    const operand = operator?.[1] === "?" ? undefined : operator?.[2];
    if (operand !== undefined && unknownOperand(operand, match.index === 0)) {
      unknown = true;
      append(match[0], 0);
      continue;
    }
    if (!variable && operand === undefined) {
      append(match[0]);
      continue;
    }
    expanded = true;
    if (variable?.state) state = true;
    if (variable?.unresolvable) unresolvable = true;
    if (!variable?.values.length && operand === undefined) {
      append(match[0]);
      continue;
    }
    // The name stays as written when the hook has no value for it.
    const values: VariableValue[] = variable?.values.length
      ? variable.values
      : [{ text: `\${${name}}`, raws: [] }];
    // ${N-w} and ${N=w} give N or w, ${N+w} gives w or nothing. w comes
    // first: a write check stops at the first denial, and w is a known path.
    const alternatives: VariableValue[] =
      operand === undefined
        ? values
        : [
            { text: operand, raws: [] },
            ...(operator![1] === "+" ? [{ text: "", raws: [] }] : values),
          ];
    if (results.length * alternatives.length > cap) {
      unresolvable = true;
      append(match[0]);
      continue;
    }
    // A value with a tilde prefix after other text: tildeInWord.
    results = results.flatMap((result) =>
      alternatives.flatMap((value) => {
        const inWord = result.text ? tildeInWord(value, variables) : null;
        if (inWord?.state) state = true;
        if (inWord?.unresolvable) unresolvable = true;
        return (inWord?.values ?? [value]).map((one) =>
          joinValues(result, one),
        );
      }),
    );
    if (results.length > cap) unresolvable = true;
  }
  appendLiteral(word.text.length);
  return { state, unresolvable, unknown, expanded, results };
}

/** The value of two values written one after the other. */
function joinValues(first: VariableValue, second: VariableValue) {
  const open =
    first.open ??
    (second.open === undefined ? undefined : first.text.length + second.open);
  return {
    text: first.text + second.text,
    raws: [...first.raws, ...second.raws],
    ...(open === undefined ? {} : { open }),
  };
}

/** The hook's own OS user and its passwd home, read once. null where the
 *  uid has no passwd entry: then no ~name is known. */
let ownOsUser: { name: string; home: string } | null | undefined;
function hookOsUser(): { name: string; home: string } | null {
  if (ownOsUser === undefined) {
    try {
      const info = userInfo();
      ownOsUser =
        info.username && isAbsolute(info.homedir)
          ? { name: info.username, home: resolve(info.homedir) }
          : null;
    } catch {
      ownOsUser = null;
    }
  }
  return ownOsUser;
}

/**
 * A leading ~ expands as bash expands its tilde prefix, the text up to the
 * first /. ~ expands from HOME: the shell's home (the seeded "~", which
 * resolvePath resolves) and every value HOME gets on the line. ~+ expands
 * from PWD, and ~name, for the hook's own OS user, to that user's passwd
 * home. Any other prefix (~-, ~N, ~+N, another user) is a value the hook
 * does not know, as is a HOME or PWD it does not know: unresolvable. A shell
 * that runs as a member's OS user gets its own ~name refused, which fails
 * closed.
 */
export function expandTilde(
  results: VariableValue[],
  variables: Variables,
): {
  state: boolean;
  unresolvable: boolean;
  expanded: boolean;
  results: VariableValue[];
} {
  const prefixOf = (text: string) => /^~([^/]*)/.exec(text)?.[1];
  let state = false;
  let unresolvable = false;
  let expanded = false;
  const valuesOf = (prefix: string): VariableValue[] | null => {
    if (prefix === "" || prefix === "+") {
      const variable = variables.get(prefix ? "PWD" : "HOME");
      if (!variable) return prefix ? null : [{ text: "~", raws: [] }];
      if (variable.state) state = true;
      if (variable.unresolvable) unresolvable = true;
      if (variable.unknown || variable.values.length === 0) return null;
      return variable.values;
    }
    const user = hookOsUser();
    return user && prefix === user.name
      ? [{ text: user.home, raws: [] }]
      : null;
  };
  const expansions = results.flatMap((result) => {
    const prefix = prefixOf(result.text);
    if (prefix === undefined) return [result];
    const values = valuesOf(prefix);
    if (!values) {
      unresolvable = true;
      return [];
    }
    return values.map((value) => {
      if (value.text !== "~") expanded = true;
      return {
        text: value.text + result.text.slice(prefix.length + 1),
        raws: [...result.raws, ...value.raws],
        ...(result.open === undefined
          ? {}
          : { open: result.open + value.text.length - prefix.length - 1 }),
      };
    });
  });
  return {
    state,
    unresolvable: unresolvable || expansions.length > VARIABLE_VALUE_CAP,
    expanded,
    results: expansions,
  };
}

/**
 * A value bash got with its tilde prefix expanded (HOME, x=~/a, x=~+/a),
 * landing after other text in a word: there it is that folder too, so
 * /tmp/..$HOME is the home folder. The prefix reads as expandTilde reads
 * it; one it cannot read (~-, ~N, another user, an unknown HOME or PWD) is
 * unresolvable, and the value stays as written.
 */
function tildeInWord(
  value: VariableValue,
  variables: Variables,
): { values: VariableValue[]; state: boolean; unresolvable: boolean } {
  if (!value.text.startsWith("~"))
    return { values: [value], state: false, unresolvable: false };
  const tilde = expandTilde([value], variables);
  if (tilde.unresolvable)
    return { values: [value], state: tilde.state, unresolvable: true };
  // The seeded HOME is "~": the shell's home.
  const home = variables.home ?? homedir();
  return {
    values: tilde.results.map((one) =>
      /^~(?:\/|$)/.test(one.text)
        ? {
            text: home + one.text.slice(1),
            raws: one.raws,
            ...(one.open === undefined
              ? {}
              : { open: one.open + home.length - 1 }),
          }
        : one,
    ),
    state: tilde.state,
    unresolvable: false,
  };
}

/**
 * True when bash may give the word of ${N<op>w} a value the hook does not
 * follow: an expansion, a quote or an escape, a process substitution, or a ~
 * that expandTilde does not read (~user, ~+, one mid-word or after a colon).
 * atStart: the reference opens the word, so a leading ~ or ~/ is followed.
 */
function unknownOperand(operand: string, atStart: boolean): boolean {
  if (/[$`"'\\]|[<>]\(/.test(operand)) return true;
  return operand.includes("~") && !(atStart && /^~(?:\/[^~]*)?$/.test(operand));
}
const DEFAULT_IFS = " \t\n";

/** A value the hook does not know, as written: a reference or `$()`.
 *  absolute: it starts with /, so it is no option (isShellFolder). */
type Hole = { quoted: boolean; absolute?: true };

/** True when only bash sets PWD on the line: then it holds the shell
 *  folder, an absolute path, also where the hook does not know which. */
export function pwdIsBashs(variables: Variables): boolean {
  const pwd = variables.get("PWD");
  return Boolean(
    pwd && !pwd.lineSet && !pwd.evalTouched && !pwd.unresolvable && !pwd.state,
  );
}

/** $PWD or ${PWD}, with no operator, where only bash sets it. */
function isShellFolder(reference: string, variables: Variables): boolean {
  return /^\$(?:PWD|\{PWD\})$/.test(reference) && pwdIsBashs(variables);
}

/**
 * Text bash expanded from a word. A piece with split set came from an
 * unquoted expansion, so bash splits it on IFS; a quote piece marks where a
 * quoted part starts, which starts a field even when it is empty.
 */
type ExpansionPiece = {
  text: string;
  split: boolean;
  quote?: true;
  /** A value the hook does not know, as written: a reference or `$()`. */
  hole?: Hole;
  /** A glob a for loop walks: a name it matches can start with -. */
  glob?: true;
};

/**
 * The texts bash may make of a word before it splits them, with the names
 * tracked so far. Unlike expandVariables, it expands only the references bash
 * expands and reads the operators that give a default or an alternative.
 * changed is false when every result is the word as written. unresolvable
 * means a value the hook cannot follow: its words are unknown. Each unknown
 * reference and command output stays as written, in a piece of its own
 * marked a hole. A name whose values start with known text (tailVariable)
 * gives that text, then a hole; unknownValue is true for it too.
 */
export function expandWord(
  word: ShellWord,
  variables: Variables,
  cap = VARIABLE_VALUE_CAP,
): {
  unresolvable: boolean;
  unknownValue: boolean;
  changed: boolean;
  results: ExpansionPiece[][];
} {
  const refs = new Map((word.refs ?? []).map((ref) => [ref.at, ref.quoted]));
  const outputs = new Map(
    (word.outputAt ?? []).map((output) => [output.at, output.quoted]),
  );
  const quotes = new Set(word.quotedAt ?? []);
  const text = word.text;
  // A word with no refs has no reference bash expands.
  const matches = new Map(
    wordReferences({ text, refs: word.refs ?? [] }).map((match) => [
      match.index,
      match,
    ]),
  );
  let unresolvable = false;
  // A value the hook does not know (unknownReference).
  let unknownValue = false;
  let changed = false;
  let results: ExpansionPiece[][] = [[]];
  const push = (pieces: ExpansionPiece[], piece: ExpansionPiece) => {
    const last = pieces.at(-1);
    if (
      last &&
      !last.quote &&
      !piece.quote &&
      !last.hole &&
      !piece.hole &&
      last.split === piece.split
    )
      last.text += piece.text;
    else pieces.push({ ...piece });
  };
  const literal = (value: string, hole?: Hole) => {
    for (const pieces of results)
      push(pieces, { text: value, split: false, ...(hole ? { hole } : {}) });
  };
  for (let k = 0; k <= text.length;) {
    if (quotes.has(k))
      for (const pieces of results)
        push(pieces, { text: "", split: false, quote: true });
    if (k === text.length) break;
    const match = matches.get(k);
    if (!match) {
      // A command output stands as $() or `` in the text.
      const output = outputs.get(k);
      if (output !== undefined) {
        const length = text[k] === "$" ? 3 : 2;
        literal(text.slice(k, k + length), { quoted: output });
        k += length;
        continue;
      }
      literal(text[k]);
      k++;
      continue;
    }
    k += match[0].length;
    const split = !refs.get(match.index);
    const name = match[2] ?? match[3];
    if (match[1] === "!") {
      unresolvable = true;
      literal(match[0]);
      continue;
    }
    if (unknownReference(match, variables)) {
      // Quoted or not, the text can be a flag, an operand or a script.
      if (name && variables.get(name)?.unresolvable) unresolvable = true;
      else unknownValue = true;
      // Values with an unknown part and the same known start are one.
      const starts = new Map(
        tailVariable(match, variables)?.values.map((value) => [
          `${value.open}:${value.text.slice(0, value.open)}`,
          value,
        ]),
      );
      if (starts.size && results.length * starts.size <= cap) {
        changed = true;
        results = results.flatMap((pieces) =>
          [...starts.values()].map((value) => {
            const next = pieces.map((piece) => ({ ...piece }));
            push(next, {
              text: value.text.slice(0, value.open),
              split,
              ...(value.glob ? { glob: true as const } : {}),
            });
            if (value.open !== undefined)
              push(next, {
                text: value.text.slice(value.open),
                split: false,
                hole: { quoted: !split },
              });
            return next;
          }),
        );
        continue;
      }
      // "$@" and "${A[@]}" make a word per value, even quoted.
      literal(match[0], {
        quoted: !split && !match[0].includes("@"),
        ...(isShellFolder(match[0], variables) ? { absolute: true } : {}),
      });
      continue;
    }
    const positional = positionalVariable(match, variables);
    const variable = positional ?? (name ? variables.get(name) : undefined);
    if ((!name && !positional) || variable?.unresolvable) {
      if (variable?.unresolvable) unresolvable = true;
      literal(match[0]);
      continue;
    }
    const rest = match[3] ? "" : (BRACED_REFERENCE.exec(match[0])?.[1] ?? "");
    const operator = DEFAULT_OPERATOR.exec(rest);
    const hasValues = Boolean(variable?.values.length);
    if (!operator && !hasValues) {
      literal(match[0]);
      continue;
    }
    // The name as written stands for a value the hook does not know: an
    // untracked name, or one Isomux sets to a state path.
    const asWritten: ExpansionPiece = { text: `\${${name}}`, split: false };
    const values: ExpansionPiece[] = hasValues
      ? [
          ...variable!.values.map((value): ExpansionPiece => ({
            text: value.text,
            split,
            ...(value.glob ? { glob: true as const } : {}),
          })),
          ...(variable!.state ? [asWritten] : []),
        ]
      : [asWritten];
    let alternatives = values;
    if (operator) {
      const operand = operator[2];
      if (unknownOperand(operand, match.index === 0)) {
        unresolvable = true;
        literal(match[0]);
        continue;
      }
      alternatives =
        operator[1] === "+"
          ? [
              { text: operand, split },
              { text: "", split },
            ]
          : operator[1] === "?"
            ? values
            : [...values, { text: operand, split }];
    }
    if (results.length * alternatives.length > cap) {
      unresolvable = true;
      literal(match[0]);
      continue;
    }
    changed = true;
    results = results.flatMap((pieces) =>
      alternatives.map((alternative) => {
        const next = pieces.map((piece) => ({ ...piece }));
        push(next, alternative);
        return next;
      }),
    );
  }
  return { unresolvable, unknownValue, changed, results };
}

/**
 * The words bash makes of an expanded word with this IFS. IFS characters
 * count only inside split pieces. IFS blanks collapse and are ignored at both
 * ends; each other IFS character ends a field, also an empty one, except at
 * the very end. An unquoted word that expands to nothing is removed. open:
 * where in a field a value the hook does not know starts.
 */
export function splitFields(
  pieces: ExpansionPiece[],
  ifs: string,
): { text: string; open?: number }[] {
  const blank = (c: string) => ifs.includes(c) && DEFAULT_IFS.includes(c);
  const hard = (c: string) => ifs.includes(c) && !DEFAULT_IFS.includes(c);
  // null: a quote start
  type Unit = { c: string; split: boolean; hole: boolean } | null;
  const units: Unit[] = pieces.flatMap((piece): Unit[] =>
    piece.quote
      ? [null]
      : [...piece.text].map((c) => ({
          c,
          split: piece.split,
          hole: piece.hole !== undefined,
        })),
  );
  const isBlank = (unit: Unit) => unit !== null && unit.split && blank(unit.c);
  const isHard = (unit: Unit) => unit !== null && unit.split && hard(unit.c);
  const fields: { text: string; open?: number }[] = [];
  let field: { text: string; open?: number } = { text: "" };
  let started = false;
  for (let i = 0; i < units.length;) {
    const unit = units[i];
    if (unit === null) {
      started = true;
      i++;
      continue;
    }
    if (!isBlank(unit) && !isHard(unit)) {
      if (unit.hole) field.open ??= field.text.length;
      field.text += unit.c;
      started = true;
      i++;
      continue;
    }
    while (i < units.length && isBlank(units[i])) i++;
    let delimited = false;
    if (i < units.length && isHard(units[i])) {
      delimited = true;
      i++;
      while (i < units.length && isBlank(units[i])) i++;
    }
    if (delimited || started) fields.push(field);
    field = { text: "" };
    started = false;
  }
  if (started) fields.push(field);
  return fields;
}

/**
 * The IFS values the line may split with: the default and, for each value the
 * line gives IFS, that value alone and with the default added (IFS+=). null
 * when the hook cannot read one.
 */
export function ifsCandidates(variables: Variables): string[] | null {
  const ifs = variables.get("IFS");
  if (!ifs) return [DEFAULT_IFS];
  if (ifs.unresolvable || ifs.state) return null;
  if (ifs.values.some((value) => /[$`]/.test(value.text))) return null;
  return [
    ...new Set([
      DEFAULT_IFS,
      ...ifs.values.flatMap((value) => [value.text, value.text + DEFAULT_IFS]),
    ]),
  ];
}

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

/** Commands that can move the shell they run in: trap through its payload. */
export const DIRECTORY_COMMANDS = ["cd", "pushd", "popd", "eval", "trap"];

export const LOOP_KEYWORDS = ["for", "select", "while", "until"];
