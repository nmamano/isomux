/**
 * How a word expands with the values of a line's names: arithmetic
 * assignments, parameter and tilde expansion, word splitting, and where a line
 * may change its directory. The names a line sets are in
 * safety-policy-variables.ts.
 */

import { homedir, userInfo } from "os";
import { isAbsolute, resolve } from "path";
import {
  type AgentShell,
  policyCwd,
  STATE_PATH_VARIABLES,
} from "./safety-policy-core.ts";
import {
  BRACED_REFERENCE,
  DEFAULT_OPERATOR,
  memo,
  type ShellSyntax,
  type ShellWord,
  type Variable,
  type Variables,
  type VariableValue,
} from "./safety-policy-words.ts";
import { spanSubstitutions, TooDeep } from "./safety-policy-scan.ts";
import { commandCandidates } from "./safety-policy-wrappers.ts";
import {
  expandWordBraces,
  startsWithGlob,
} from "./safety-policy-state-glob.ts";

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
export function subscripts(text: string): string[] {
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
export function substringParts(text: string): string[] {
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
export function elementSubscripts(text: string): string[] {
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
export const INDIRECT_REFERENCE = /\$\{!([A-Za-z_]\w*)(?!\w|[*@]\})/g;
// Command output in a part of a word, as written (`$(cmd)`, a backtick) or
// as the parser leaves it (`$()`); not an arithmetic $(( )).
export const OUTPUT = /\$\((?!\()|`/;
// An integer operator of [[ ]]: both operands are arithmetic.
export const TEST_INTEGER_OPERATORS = [
  "-eq",
  "-ne",
  "-lt",
  "-le",
  "-gt",
  "-ge",
];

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
export function arithmeticTargets(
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
export const BASH_SET_NAMES = new Set([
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
export const ANY_NAME_SETTERS = ["eval", "source", "."];

// Past this many values a name, or combinations a target, are unresolvable.
export const VARIABLE_VALUE_CAP = 32;
// Past this many values with an unknown part, a name is unknown from its
// start (Variable.unknown).
export const OPEN_VALUE_CAP = 8;

/** How many values a word may expand to when the check only looks for the
 *  array elements it may name (assignWordArithmetic). */
export const NAME_WORD_CAP = 1024;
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

/**
 * The steps dropReadWords may take for one tool call: each word it reads
 * costs the words of each command that holds it. Past the cap the line is
 * refused, as past the payload budget (task 96c5274e).
 */
export const WORD_READING_CAP = 131072;

/** Takes steps of WORD_READING_CAP; past it, TooDeep. */
export function spendWordReading(steps: number): void {
  if (memo && (memo.wordReadingLeft -= steps) < 0) throw new TooDeep();
}

/** The readings with . and .. the globs of one tool call may have
 *  (dotReadings, task 2ae9da19). */
export const DOT_READING_CAP = 1024;

/** Takes count of DOT_READING_CAP; false past it. */
export function takeDotReadings(count: number): boolean {
  return !memo || (memo.dotReadingsLeft -= count) >= 0;
}

/**
 * The aliases expandAliasValue may read for one tool call, and the text it
 * may build, in one count: aliases of aliases double both (task 96c5274e).
 */
export const ALIAS_WORK_CAP = 262144;

/** Takes one alias value and the texts it gave of ALIAS_WORK_CAP; past it,
 *  TooDeep. Returns the texts. */
export function spendAliasWork(texts: string[]): string[] {
  if (!memo) return texts;
  memo.aliasWorkLeft -= texts.reduce((sum, text) => sum + text.length, 1);
  if (memo.aliasWorkLeft < 0) throw new TooDeep();
  return texts;
}

/** Refuses the line (TooDeep) where a text the check builds from known
 *  values is longer than the payload text of the line may be: V="$V$V"
 *  doubles it at each step (task 96c5274e). */
export function limitText(text: string): void {
  if (memo && text.length > PAYLOAD_TEXT_CAP + 4 * (memo.command?.length ?? 0))
    throw new TooDeep();
}
export const DECLARATION_BUILTINS = [
  "export",
  "declare",
  "local",
  "readonly",
  "typeset",
];
// $NAME, ${NAME}, ${NAME[i]}, ${NAME<op>...}, ${!...}, ${N...}, and the
// positional and special parameters $0-$9 $@ $* $# $? $$ $! $-.
export const VARIABLE_REFERENCE =
  /\$(?:\{(!?)([A-Za-z_][A-Za-z0-9_]*)?(?:\[[^\]]*\])?[^}]*\}|([A-Za-z_][A-Za-z0-9_]*|[0-9@*#?$!-]))/g;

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
export function unknownReference(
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
 * expands, as written; null when nothing can. A child's name moves nothing.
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
        if (nameWord?.dynamic && !candidate.child)
          named ??= nameWord.raw ?? nameWord.text;
      }
      return false;
    });
  return visit(syntax) ? true : named;
}

/** The reference bash expands at ref.at in text, cut at the end of its
 *  name (ref.end). null: a $ bash keeps as text. */
export function referenceAtRef(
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
export function joinValues(first: VariableValue, second: VariableValue) {
  const open =
    first.open ??
    (second.open === undefined ? undefined : first.text.length + second.open);
  const text = first.text + second.text;
  limitText(text);
  return {
    text,
    raws: [...new Set([...first.raws, ...second.raws])],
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
export function tildeInWord(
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
  // read IFS. Not where only an eval may set it.
  if (ifs.unknown && !ifs.evalMaySet) return null;
  if (ifs.values.some((value) => /[$`]/.test(value.text))) return null;
  return [
    ...new Set([
      DEFAULT_IFS,
      ...ifs.values.flatMap((value) => [value.text, value.text + DEFAULT_IFS]),
    ]),
  ];
}

/** Commands that can move the shell they run in: trap through its payload. */
export const DIRECTORY_COMMANDS = ["cd", "pushd", "popd", "eval", "trap"];
