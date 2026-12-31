/**
 * The character scans of a Bash line: heredocs, brace expansion, where a
 * quote, a substitution, a ${ } or a backtick span ends, and $'…' text.
 */

import {
  ASSIGNMENT,
  assignsDefault,
  LITERAL_NAME,
  PROMPT_REFERENCE,
} from "./safety-policy-words.ts";

// A heredoc body is data on a command's stdin, not command text, so nothing in
// it should ever be matched as a command. Getting that wrong is not theoretical:
// an agent sending a report with `jq -Rs '{text: .}' <<'EOF' … EOF | curl …`
// had it blocked as a write to ~/.isomux/, because the report's prose was read
// as commands.
//
// The other way round is worse: a command read as body text is not checked.
// Bodies are therefore found the way bash 5.2 finds them (task d7ba5663): the
// body starts after the newline that ends the command, not after one in a
// string, a $( ), arithmetic or a line continuation, so the rest of a
// pipeline may follow the operator over several lines.

/** The delimiter word after a <<. `expand` follows bash's rule: quoting any
 *  part of it makes the body literal, and with none its substitutions run. */
type Delimiter = { delimiter: string; stripTabs: boolean; expand: boolean };

/** A heredoc that waits for its body: its delimiter, where its operator and
 *  delimiter word stand in the text, [start, end), and whether it is in a
 *  $( ) or <( ). */
type Heredoc = Delimiter & { start: number; end: number; inList: boolean };

/**
 * Where the scan stands: `'…'`, `"…"`, `$'…'`, `$( … )` or `<( … )`, a bare
 * `( … )` or `${ … }`. A `"` inside `$( … )` within `"…"` opens a new string,
 * so the scan keeps a stack of these, not one quote character. "list" is the
 * text itself; it, "command" and "paren" read their words for case and [[
 * (WordScan). A "pattern" is a ( ) that is part of a word or of arithmetic,
 * a "subscript" a [ ].
 */
type ShellContext =
  | "single"
  | "double"
  | "ansi"
  | "command"
  | "paren"
  | "brace"
  | "pattern"
  | "subscript"
  | "list";
type ScanFrame = {
  kind: ShellContext;
  words?: WordScan;
  /** The heredocs that wait in a "list" or "command". A "paren" has none:
   *  bash reads it with the list around it. */
  docs?: Heredoc[];
  /** The last [[ of this frame's list as conditionEnd reads it from `from`,
   *  and how often it was read. */
  test?: { from: number; read: Condition | FailedCondition; reads: number };
  /** A ${ } inside double quotes, where a ' is a plain character. */
  quoted?: boolean;
  /** A $( ) or <( ) that starts with ((: bash finds its end before it parses
   *  it, so a heredoc still open at that end takes no lines after it. */
  whole?: boolean;
};

const listFrame = (kind: "list" | "command"): ScanFrame => ({
  kind,
  words: new WordScan(),
  docs: [],
});

/** A part of a text, [start, end), and what stands there instead. */
type Edit = { start: number; end: number; text: string };

// The reads of one [[ ]] with heredocs in it before the command is refused.
const TEST_READ_CAP = 32;

/**
 * The edits that turn each heredoc of a text into a here-string
 * (stripHeredocBodies). Each command list holds the heredocs opened in it.
 * Their bodies are the lines after the current line, and they are taken out
 * of the text where bash reads them: at a newline that ends a command of that
 * list, or at the ) that closes its $( ) or <( ). The scan then goes on in
 * the text without them, so no body is read as part of a string, a test or
 * arithmetic around it.
 *
 * It also avoids a phantom: a `<<` read as an operator when it is not one
 * takes the lines below it out of view as though they were data. So quotes
 * are tracked through `"$( … )"` and `"${ … }"`, a comment is skipped, `<<<`
 * is a here-string with no body, and `<<` in arithmetic is a bit shift. A
 * backtick body is read as bash reads it, after backslash removal
 * (backtickBody), and a case pattern's `)` does not close a `$( … )`
 * (CaseScan).
 */
function heredocEdits(cmd: string): Edit[] {
  const edits: Edit[] = [];
  let text = cmd;
  // What was taken out of cmd, in order: how much, and where text now goes on
  // after it.
  const cuts: { at: number; total: number }[] = [];
  const original = (at: number): number => {
    let k = cuts.length - 1;
    while (k >= 0 && cuts[k].at > at) k--;
    return at + (cuts[k]?.total ?? 0);
  };
  // Puts replacement in place of [from, to) of text.
  const edit = (from: number, to: number, replacement: string) => {
    const start = original(from);
    const end = to > from ? original(to - 1) + 1 : start;
    edits.push({ start, end, text: replacement });
  };
  const stack: ScanFrame[] = [listFrame("list")];
  // The live substitutions of the bodies read so far: each goes on a line of
  // its own at the next place for a command.
  let live: string[] = [];
  let i = 0;

  const lineEnd = (at: number): number => {
    const newline = text.indexOf("\n", at);
    return newline === -1 ? text.length : newline;
  };
  const replaceOperator = (doc: Heredoc, body: string) =>
    edit(doc.start, doc.end, `<<< '${body.replaceAll("'", "'\\''")}' `);
  // Takes out the bodies of docs, which start after the line that at is on.
  const takeBodies = (frame: ScanFrame, at: number) => {
    const docs = frame.docs!;
    if (docs.length === 0) return;
    frame.docs = [];
    const newline = lineEnd(at);
    for (const doc of docs) {
      const { end, body } = heredocBody(text, newline, doc);
      replaceOperator(doc, body);
      if (doc.expand) {
        // Each as an argument of `:`, not as a command name: the body's
        // text runs no command of its own (collectVariables reads a command
        // name with an expansion as a possible setter).
        // bash reads each one alone, so a heredoc in it ends there.
        for (const part of substitutionsIn(body))
          live.push(stripHeredocBodies(`: ${part}`));
      }
      // The newline before the body stays: the next body starts after it.
      const from = newline + 1;
      const to = Math.min(end + 1, text.length);
      if (from >= to) continue;
      edit(from, to, "");
      text = text.slice(0, from) + text.slice(to);
      cuts.push({ at: from, total: (cuts.at(-1)?.total ?? 0) + to - from });
    }
    const goesOn = ({ test }: ScanFrame) =>
      test !== undefined && endOf(test.read) > newline;
    if (!stack.some(goesOn)) return;
    // A test reads what is left: the operators are gone from it too.
    for (const { start, end } of docs)
      text = `${text.slice(0, start)}<${"_".repeat(end - start - 1)}${text.slice(end)}`;
    for (const { test, words } of stack.filter(goesOn)) {
      if (++test!.reads > TEST_READ_CAP) throw new TooDeep();
      test!.read = conditionEnd(text, test!.from);
      words!.scan.testRead("end" in test!.read);
    }
  };
  const endOf = (read: Condition | FailedCondition) =>
    "end" in read ? read.end : read.failed;
  // The test the scan is in at a place of the text. One that fails on a later
  // line counts up to there: a heredoc's body may be why.
  const testAt = (at: number): Condition | FailedCondition | null => {
    const read = stack.at(-1)!.test?.read;
    if (!read || at >= endOf(read)) return null;
    return "end" in read || read.failed > lineEnd(at) ? read : null;
  };

  while (i < text.length) {
    const ch = text[i];
    const frame = stack.at(-1)!;
    const context = frame.kind;
    const words = frame.words;
    if (context === "single") {
      if (ch === "'") stack.pop();
      i++;
      continue;
    }
    if (context === "ansi") {
      if (ch === "'") stack.pop();
      i += ch === "\\" ? 2 : 1;
      continue;
    }
    if (ch === "\\") {
      // A backslash before a newline joins the two lines: a word goes on.
      if (text[i + 1] !== "\n") words?.part();
      i += 2;
      continue;
    }
    // Arithmetic, where `<<` is a bit shift: `$((1 << 20))`, `$[1 << 20]`.
    // `$((a) && cat <<X)` is a command substitution.
    if (arithmeticExpansion(text, i)) {
      words?.part();
      if (text[i + 1] === "[") {
        stack.push({ kind: "subscript" });
        i += 2;
      } else {
        stack.push({ kind: "pattern" }, { kind: "pattern" });
        i += 3;
      }
      continue;
    }
    if (ch === "$" && text[i + 1] === "(") {
      words?.part();
      stack.push({ ...listFrame("command"), whole: text[i + 2] === "(" });
      i += 2;
      continue;
    }
    if (ch === "$" && text[i + 1] === "{") {
      words?.part();
      const quoted = context === "double" || frame.quoted === true;
      stack.push({ kind: "brace", quoted });
      i += 2;
      continue;
    }
    if (ch === "`") {
      words?.part();
      const span = backtickBody(text, i, context === "double");
      const place = (k: number) => (k === 0 ? i : span.at[k - 1]) + 1;
      // Only the heredocs of the span change: some checks read raw text.
      for (const { start, end, text: inner } of heredocEdits(span.body))
        edit(place(start), place(end), inner.replace(/[\\`]/g, "\\$&"));
      i = span.end + 1;
      continue;
    }
    if (context === "double") {
      if (ch === '"') stack.pop();
      i++;
      continue;
    }
    // Unquoted from here: the top level or inside a substitution.
    if (!frame.quoted && ch === "$" && text[i + 1] === "'") {
      words?.part();
      stack.push({ kind: "ansi" });
      i += 2;
      continue;
    }
    if (ch === '"' || (ch === "'" && !frame.quoted)) {
      words?.part();
      stack.push({ kind: ch === "'" ? "single" : "double" });
      i++;
      continue;
    }
    if (!words) {
      // `${x#pat}`, `${x:-<<X}` and arithmetic hold an operator and a word,
      // not a comment or a heredoc.
      const [opener, closer] =
        context === "brace"
          ? ["", "}"]
          : context === "pattern"
            ? ["(", ")"]
            : ["[", "]"];
      if (ch === opener) stack.push({ kind: context });
      else if (ch === closer) stack.pop();
      i++;
      continue;
    }
    if (" \t\n(".includes(ch) && words.opensTest()) {
      const read = conditionEnd(text, i);
      frame.test = { from: i, read, reads: 1 };
      words.scan.testRead("end" in read);
    }
    if (ch === "\n") {
      takeBodies(
        stack.findLast((open) => open.docs)!,
        i,
      );
      if (!testAt(i)) {
        words.end();
        words.scan.operator("\n");
        if (live.length && i + 1 < text.length) {
          edit(i + 1, i + 1, `${live.join("\n")}\n`);
          live = [];
        }
      }
      i++;
      continue;
    }
    const test = testAt(i);
    if (test && !((ch === "<" || ch === ">") && text[i + 1] === "(")) {
      // No heredoc, and a # or a ( as conditionEnd reads it.
      if (ch === "#" && test.comments.has(i)) {
        i = lineEnd(i);
        continue;
      }
      if (ch === "(" && test.parts.has(i)) stack.push({ kind: "pattern" });
      i++;
      continue;
    }
    if (ch === ")") {
      words.end();
      if (!words.scan.patternClose() && context !== "list") {
        stack.pop();
        if (frame.whole)
          for (const doc of frame.docs!) replaceOperator(doc, "");
        else if (frame.docs) takeBodies(frame, i);
      }
      i++;
      continue;
    }
    if (ch === "#" && !words.reading()) {
      i = lineEnd(i); // a comment: `# heredocs are written <<EOF` opens nothing
      continue;
    }
    if (ch === " " || ch === "\t") {
      words.end();
      i++;
      continue;
    }
    if (ch === ";" || ch === "&" || ch === "|") {
      words.end();
      // &> and &>> redirect.
      if (ch === "&" && text[i + 1] === ">") {
        i++;
        continue;
      }
      const op = OPERATOR.exec(text.slice(i, i + 3))![0];
      words.scan.operator(op);
      i += op.length;
      continue;
    }
    if ((ch === "<" || ch === ">") && text[i + 1] === "(") {
      // A process substitution is a word that holds a command list.
      words.part();
      stack.push({ ...listFrame("command"), whole: text[i + 2] === "(" });
      i += 2;
      continue;
    }
    if (ch === "(") {
      const skip = words.paren(text, i);
      if (skip !== null) {
        i = skip;
        continue;
      }
      if (arithmeticEnd(text, i) !== -1) {
        // Arithmetic in the bare `(( x << 2 ))` spelling, also after for.
        // `((a) && cat <<X)` is two subshells.
        words.scan.group();
        stack.push({ kind: "pattern" }, { kind: "pattern" });
        i += 2;
        continue;
      }
      // An extglob group in a word, the list of an array, or a subshell.
      if (words.reading() && text[i - 1] !== "=") {
        words.part();
        stack.push({ kind: "pattern" });
      } else {
        if (words.reading()) words.part();
        else words.scan.group();
        stack.push({ kind: "paren", words: new WordScan() });
      }
      i++;
      continue;
    }
    if (
      ch === "[" &&
      words.assigns() &&
      matchClose(text, i, "word") < text.length
    ) {
      // `a[1 << 2]=x`: the subscript is arithmetic.
      words.char(ch);
      words.part();
      stack.push({ kind: "subscript" });
      i++;
      continue;
    }
    if (ch !== "<" && ch !== ">") {
      words.char(ch);
      i++;
      continue;
    }
    words.end();
    words.scan.redirect();
    if (ch !== "<" || text[i + 1] !== "<") {
      i++;
      while (/[<>&|]/.test(text[i] ?? "")) i++;
      continue;
    }
    if (text[i + 2] === "<") {
      i += 3; // here-string: its word is data on the same line, not a body
      continue;
    }
    const doc = heredocDelimiter(text, i + 2);
    if (!doc) {
      i += 2;
      continue;
    }
    words.scan.word(null);
    const list = stack.findLast((open) => open.docs)!;
    list.docs!.push({ ...doc, start: i, inList: list.kind === "command" });
    i = doc.end;
  }
  // The end of the text: no lines are left for a body. In a string or list
  // that never closes, bash runs nothing, and the text stays in view.
  for (const { docs } of stack)
    for (const doc of docs ?? []) replaceOperator(doc, "");
  if (live.length)
    edits.push({
      start: cmd.length,
      end: cmd.length,
      text: `\n${live.join("\n")}`,
    });
  return edits;
}

/**
 * The command substitutions inside a string - the only part of an unquoted
 * heredoc body that still runs. `matchClose`, which the command parser uses
 * too, shares the same idea of where a `$( … )` ends.
 *
 * A backslash escapes `$`, a backtick, and itself in an unquoted body, so
 * `\$(pkill …)` is text an agent is quoting, not a command. `\\`
 * consumes itself and leaves the substitution after it live.
 */
export function extractSubstitutions(text: string): string {
  return substitutionsIn(text).join("\n");
}

function substitutionsIn(text: string): string[] {
  const parts: string[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\\") {
      i++; // whatever follows is literal
      continue;
    }
    if (text[i] === "$" && text[i + 1] === "(") {
      const end = expansionEnd(text, i + 1, false);
      parts.push(text.slice(i, end + 1));
      i = end;
    } else if (text[i] === "$" && text[i + 1] === "[") {
      // $[ ] is arithmetic, like $(( )): a subscript in it expands.
      const end = matchClose(text, i + 1, "word");
      parts.push(text.slice(i, end + 1));
      i = end;
    } else if (text[i] === "$" && text[i + 1] === "{") {
      // A ${NAME@P} reference expands its value as a prompt (linePayloads),
      // ${N:=w} sets a name, and ${ cmd; } runs in this shell (bash 5.3);
      // the scan goes on inside it, for a $( ) or another reference in an
      // operator word.
      const reference = referenceAt(text, i);
      if (
        reference &&
        (PROMPT_REFERENCE.test(reference) ||
          assignsDefault(reference) ||
          /^\$\{[\s|]/.test(reference))
      )
        parts.push(reference);
    } else if (text[i] === "`") {
      const stop = Math.min(backtickEnd(text, i), text.length - 1);
      parts.push(text.slice(i, stop + 1));
      i = stop;
    }
  }
  return parts;
}

/**
 * Turn every heredoc into a here-string (`<<< 'body'`), keeping the command
 * lines around it, so the body is one word of stdin text on the command it
 * feeds (task e2daebfa): data for most commands, and the script for a shell
 * that reads stdin (commandPayloads).
 *
 * A quoted delimiter (`<<'EOF'`) makes the body wholly literal. An unquoted
 * one (`<<EOF`) still expands the body, so `$(pkill …)` inside it really
 * does run - those substitutions are also kept as a line of their own.
 *
 * A body with no terminator ends at the end of the input, which is what bash
 * does: it warns, closes the heredoc there, and runs the command anyway. The
 * lines below an unterminated `<<` are body, never commands, so keeping them
 * would only invent denials. Not opening a phantom heredoc in the first place
 * is `heredocEdits`'s job.
 */
export function stripHeredocBodies(cmd: string): string {
  if (!cmd.includes("<<")) return cmd;
  if (stripMemo.cmd !== cmd)
    stripMemo = { cmd, stripped: applyEdits(cmd, heredocEdits(cmd)) };
  return stripMemo.stripped;
}

// stripHeredocBodies' answer for the last text: one decision asks for the
// same line many times.
let stripMemo = { cmd: "", stripped: "" };

function applyEdits(cmd: string, edits: Edit[]): string {
  // Edits at one place keep their order.
  edits.sort((a, b) => a.start - b.start);
  let out = "";
  let at = 0;
  for (const edit of edits) {
    out += cmd.slice(at, edit.start) + edit.text;
    at = edit.end;
  }
  return out + cmd.slice(at);
}

/** The first `{a,b}` group of a word: its bounds and its alternatives. */
function firstBraceGroup(
  word: string,
): { start: number; end: number; alternatives: string[] } | null {
  for (let start = 0; start < word.length; start++) {
    if (word[start] !== "{") continue;
    let depth = 0;
    const commas: number[] = [];
    for (let j = start; j < word.length; j++) {
      if (word[j] === "{") depth++;
      else if (word[j] === "," && depth === 1) commas.push(j);
      else if (word[j] === "}" && --depth === 0) {
        if (commas.length === 0) break;
        const cuts = [start, ...commas, j];
        const alternatives = cuts
          .slice(1)
          .map((cut, k) => word.slice(cuts[k] + 1, cut));
        return { start, end: j, alternatives };
      }
    }
  }
  return null;
}

/** The words a brace expansion yields, or null past a sanity limit. */
export function expandBraces(word: string): string[] | null {
  const words: string[] = [];
  const pending = [word];
  while (pending.length > 0) {
    const next = pending.pop()!;
    const group = firstBraceGroup(next);
    if (!group) words.push(next);
    else
      for (const alternative of group.alternatives)
        pending.push(
          next.slice(0, group.start) + alternative + next.slice(group.end + 1),
        );
    if (words.length + pending.length > 256) return null;
  }
  return words;
}

const CLOSERS: Record<string, string> = { "(": ")", "{": "}", "[": "]" };

/**
 * The index of the bracket that closes the (, { or [ at open, as bash finds
 * it: past escapes, quotes and nested $( ), ${ } and backticks. In a command
 * list ("command") a # at word start is a comment to the end of the line;
 * in "double" (a ${ } inside double quotes) a ' is a plain character. The
 * end of cmd when nothing closes it. A case pattern's ) does not close a
 * command list (scanCommandClose). Throws TooDeep past NESTING_CAP levels
 * of brackets.
 */
export function matchClose(
  cmd: string,
  open: number,
  mode: "command" | "word" | "double",
): number {
  if (closeMemo.cmd !== cmd) closeMemo = newCloseMemo(cmd);
  const key = `${open}:${mode}`;
  const known = closeMemo.ends.get(key);
  if (known !== undefined) return known;
  const end = nested(() => scanClose(cmd, open, mode));
  closeMemo.ends.set(key, end);
  return end;
}

/** scan's result, one level of brackets deeper. */
function nested(scan: () => number): number {
  if (closeDepth >= NESTING_CAP) throw new TooDeep();
  closeDepth++;
  try {
    return scan();
  } finally {
    closeDepth--;
  }
}

// matchClose's answers for the string it last scanned. A nested $(( is read
// as arithmetic first and as a command when that fails, and each ( in
// command position may open a bare (( )), so without them the work grows
// with the square of the length or doubles per level. tests holds
// conditionEnd's answers, and noTest the text where a test last failed: a
// test that starts in it fails there too.
type CloseMemo = {
  cmd: string;
  ends: Map<string, number>;
  tests: Map<number, Condition | FailedCondition>;
  noTest: [number, number];
};
const newCloseMemo = (cmd: string): CloseMemo => ({
  cmd,
  ends: new Map(),
  tests: new Map(),
  noTest: [0, 0],
});
let closeMemo = newCloseMemo("");
let closeDepth = 0;

/** Brackets and substitutions nested deeper than this, or payloads past the
 *  payload budget (spendPayload), are not checked: checkBashSafety refuses
 *  the command (TooDeep). */
export const NESTING_CAP = 100;
export class TooDeep extends Error {}

function scanClose(
  cmd: string,
  open: number,
  mode: "command" | "word" | "double",
): number {
  if (mode === "command" && cmd[open] === "(")
    return scanCommandClose(cmd, open);
  const opener = cmd[open];
  const closer = CLOSERS[opener];
  for (let i = open + 1; i < cmd.length; i++) {
    const c = cmd[i];
    if (c === "\\") i++;
    else if (c === "'" && mode !== "double") {
      const close = cmd.indexOf("'", i + 1);
      i = close === -1 ? cmd.length : close;
    } else if (c === "$" && cmd[i + 1] === "'" && mode !== "double")
      i = decodeAnsiC(cmd, i + 2).end;
    else if (c === '"') i = doubleQuoteEnd(cmd, i);
    else if (c === "`") i = backtickEnd(cmd, i);
    else if (c === "$" && (cmd[i + 1] === "(" || cmd[i + 1] === "{"))
      i = expansionEnd(cmd, i + 1, mode === "double");
    else if (
      mode === "command" &&
      c === "#" &&
      /[\s;&|()<>]/.test(cmd[i - 1])
    ) {
      const newline = cmd.indexOf("\n", i);
      i = newline === -1 ? cmd.length : newline - 1;
    } else if (c === opener) i = matchClose(cmd, i, mode);
    else if (c === closer) return i;
  }
  return cmd.length;
}

// Reserved words after which the next word is at a command start again.
const START_WORDS = [
  "if",
  "then",
  "else",
  "elif",
  "while",
  "until",
  "do",
  "!",
  "{",
  "time",
];

// Reserved words that end a command such as if or while.
const CLOSING_WORDS = ["fi", "done", "esac", "}"];

/** What the last word or group was, for the word after it: the end of a ]],
 *  a ( ), a (( )) or a closing word ("closed"), the word for or select, its
 *  NAME, or the (( )) of a for ("head"). */
type AfterWord = "closed" | "for" | "name" | "head";

// The reserved words bash reads with no separator before them, by what
// comes before. Not after a redirection.
const CONTINUING_WORDS: Record<AfterWord, string[]> = {
  closed: ["then", "do", "else", "elif", ...CLOSING_WORDS],
  for: [],
  name: ["do"],
  head: ["do", "{"],
};

/**
 * Where a command list stands for bash's case command (task d6c358b2): fed
 * the words and operators of one $( ), <( ) or ( ) body in order, it tells
 * whether a ) ends a case pattern or closes the body. A reserved word counts
 * only at a command start, as bash reads it: the start of the body, after
 * ; & | && || |& ;; ;& ;;& a newline or (, after a reserved word that is
 * itself at a start (if then else elif while until do ! { time, and time's
 * options), after the pattern ) of an arm, after NAME() and function NAME,
 * and after coproc and its NAME. After ]], a group, a closing word or the
 * head of a for, only the words of CONTINUING_WORDS count (task a40c9aa2).
 * Not after an assignment, a redirection or inside [[ ]], and never a quoted
 * or escaped word (null). A word read as a keyword where bash reads none
 * would pair the quotes after it the other way, so the rule stays exact.
 */
export class CaseScan {
  private start = true;
  // The open case commands, innermost last.
  private cases: ("subject" | "in" | "pattern" | "arm")[] = [];
  // At the first word of a pattern list entry: esac or ( may come.
  private patternStart = false;
  private time = false;
  private coproc = false;
  private functionName = false;
  // A word at a start that may name a function: NAME ( ).
  private named = false;
  private target = false;
  // In a [[ ]] that conditionEnd does not read (testRead).
  private test = false;
  // The next word is the regex after =~ in such a [[ ]].
  private regex = false;
  // The last word was a [[ that starts a test.
  private opened = false;
  private after: AfterWord | null = null;

  /** Whether bash reads a plain word here as a reserved word with no
   *  separator before it. */
  continues(text: string): boolean {
    return this.after !== null && CONTINUING_WORDS[this.after].includes(text);
  }

  /** A word: its text when it is plain (no quote, escape or expansion). */
  word(text: string | null): void {
    this.named = false;
    this.opened = false;
    if (this.target) {
      this.target = false;
      return;
    }
    if (this.test) {
      if (text === "]]") this.testRead();
      this.regex = text === "=~";
      return;
    }
    const top = this.cases.at(-1);
    if (top === "subject") {
      this.cases[this.cases.length - 1] = "in";
      return;
    }
    if (top === "in") {
      if (text === "in") {
        this.cases[this.cases.length - 1] = "pattern";
        this.patternStart = true;
      }
      return;
    }
    if (top === "pattern") {
      if (this.patternStart && text === "esac") this.closeCase();
      this.patternStart = false;
      return;
    }
    const start = this.start || (text !== null && this.continues(text));
    this.start = false;
    this.after = this.after === "for" ? "name" : null;
    if (this.functionName) {
      this.functionName = false;
      this.start = true;
      this.named = true;
      return;
    }
    if (!start) return;
    if (this.time && text !== null && text.startsWith("-")) {
      this.start = true;
      return;
    }
    this.time = false;
    if (this.coproc && text !== null && !this.isKeyword(text)) {
      this.coproc = false;
      this.start = true;
      return;
    }
    this.coproc = false;
    if (text === null) return;
    if (text === "case") this.cases.push("subject");
    else if (text === "esac" && top === "arm") this.closeCase();
    else if (text === "[[") this.test = this.opened = true;
    else if (CLOSING_WORDS.includes(text)) this.after = "closed";
    else if (text === "for" || text === "select") this.after = "for";
    else if (text === "function") this.functionName = true;
    else if (text === "coproc") {
      this.coproc = true;
      this.start = true;
    } else if (START_WORDS.includes(text)) {
      this.start = true;
      this.time = text === "time";
    } else if (!ASSIGNMENT.test(text) && !this.isKeyword(text))
      this.named = true;
  }

  /** An operator: ; & | && || |& ;; ;& ;;& or a newline. */
  operator(op: string): void {
    this.named = false;
    this.after = null;
    this.target = false;
    this.time = false;
    this.coproc = false;
    this.functionName = false;
    const top = this.cases.at(-1);
    if (top === "subject" || top === "in" || top === "pattern") return;
    if (top === "arm" && (op === ";;" || op === ";&" || op === ";;&")) {
      this.cases[this.cases.length - 1] = "pattern";
      this.patternStart = true;
      return;
    }
    this.start = true;
  }

  /** A redirection operator: the next word is its target. */
  redirect(): void {
    this.named = false;
    this.after = null;
    this.start = false;
    this.target = true;
  }

  /** Whether the last word was a [[ that starts a test. */
  opensTest(): boolean {
    return this.opened;
  }

  /** conditionEnd read the test the last word starts: the scan goes on
   *  after its ]]. Or, with ended false, it reads none there. */
  testRead(ended = true): void {
    this.test = !ended;
    this.after = ended ? "closed" : null;
  }

  /** Whether the next word is at a command start, so may be an assignment. */
  atStart(): boolean {
    const top = this.cases.at(-1);
    return this.start && !this.test && (top === undefined || top === "arm");
  }

  /** Whether the word at this point is the regex of a =~ in [[ ]]: its ( )
   *  and | are part of the word. */
  inRegex(): boolean {
    return this.test && this.regex;
  }

  /** A ( that is the optional paren before a case pattern. */
  patternParen(): boolean {
    return this.cases.at(-1) === "pattern" && this.patternStart;
  }

  /** Whether a ( ) here makes the word before it a function's name. */
  defines(): boolean {
    return this.named;
  }

  /** The ( ) of a definition: its body is at a command start. */
  definition(): void {
    this.named = false;
    this.after = null;
    this.start = true;
  }

  /** A ( ) subshell or (( )) at this point: what follows is not a start. */
  group(): void {
    this.named = false;
    this.after = this.after === "for" ? "head" : "closed";
    this.start = false;
    this.time = false;
    this.coproc = false;
  }

  /** A ): true when it ends a case pattern, which starts the arm. */
  patternClose(): boolean {
    if (this.cases.at(-1) !== "pattern" || this.test) return false;
    this.cases[this.cases.length - 1] = "arm";
    this.after = null;
    this.patternStart = false;
    this.start = true;
    return true;
  }

  private closeCase(): void {
    this.cases.pop();
    this.start = false;
    this.after = "closed";
  }

  private isKeyword(text: string): boolean {
    return (
      START_WORDS.includes(text) ||
      CLOSING_WORDS.includes(text) ||
      ["case", "for", "select", "function", "coproc", "[["].includes(text)
    );
  }
}

/** A CaseScan fed one character at a time: it gathers each word. */
class WordScan {
  readonly scan = new CaseScan();
  private text = "";
  private inWord = false;
  private plain = true;
  // The last word was an assignment at a command start.
  private assigned = false;

  /** Part of the word that is not plain text: a quote, escape or
   *  expansion. */
  part(): void {
    this.inWord = true;
    this.plain = false;
  }

  char(c: string): void {
    this.inWord = true;
    this.text += c;
  }

  /** The end of the word, if one is being read. */
  end(): void {
    if (this.inWord) {
      this.assigned = this.mayAssign() && /^\w+(?:\+?=|\[)/.test(this.text);
      this.scan.word(this.plain ? this.text : null);
    }
    this.text = "";
    this.inWord = false;
    this.plain = true;
  }

  /** At the end of a word: whether it is a [[ that starts a test. */
  opensTest(): boolean {
    if (!this.inWord || !this.plain || this.text !== "[[") return false;
    this.end();
    return this.scan.opensTest();
  }

  private mayAssign(): boolean {
    return this.assigned || this.scan.atStart();
  }

  /** Whether a [ here starts the subscript of an assignment: NAME[i]=w. */
  assigns(): boolean {
    return this.plain && LITERAL_NAME.test(this.text) && this.mayAssign();
  }

  /** Whether a word is being read, and whether it is plain so far. */
  reading(): "plain" | "other" | null {
    return this.inWord ? (this.plain ? "plain" : "other") : null;
  }

  /**
   * A ( at at: true when it is the ( ) of a function definition (the
   * index after it is returned in skip) or a case pattern's optional
   * paren, which the caller skips.
   */
  paren(line: string, at: number): number | null {
    const empty = /\(\s*\)/y;
    empty.lastIndex = at;
    if (empty.test(line) && this.reading() !== "other") {
      this.end();
      if (this.scan.defines()) {
        this.scan.definition();
        return empty.lastIndex;
      }
    }
    if (this.reading() === null && this.scan.patternParen()) return at + 1;
    return null;
  }
}

/**
 * The index of the ) that closes the command list whose ( is at open, as
 * bash finds it: matchClose's "command" mode. A case pattern's ) does not
 * close it (CaseScan), and a heredoc body is not read (heredocBody). A bare
 * ( ) in the list is part of it, and shares its heredocs.
 */
function scanCommandClose(
  cmd: string,
  open: number,
  heredocs: Delimiter[] = [],
  inList = "$<>".includes(cmd[open - 1] || " "),
): number {
  const words = new WordScan();
  const scan = words.scan;
  // Part of a word that is not plain text, up to end.
  const part = (end: number) => {
    words.part();
    return end;
  };
  for (let i = open + 1; i < cmd.length; i++) {
    const c = cmd[i];
    if (" \t\n(".includes(c) && words.opensTest()) {
      const test = conditionEnd(cmd, i);
      // A test that goes on past a heredoc of its line is not read.
      if (
        "end" in test &&
        !(heredocs.length && cmd.slice(i, test.end).includes("\n"))
      ) {
        scan.testRead();
        i = test.end - 1;
        continue;
      }
    }
    if (c === "\\") {
      // A line continuation joins the word around it.
      i = cmd[i + 1] === "\n" ? i + 1 : part(i + 1);
    } else if (c === "'") {
      const close = cmd.indexOf("'", i + 1);
      i = part(close === -1 ? cmd.length : close);
    } else if (c === "$" && cmd[i + 1] === "'")
      i = part(decodeAnsiC(cmd, i + 2).end);
    else if (c === '"') i = part(doubleQuoteEnd(cmd, i));
    else if (c === "`") i = part(backtickEnd(cmd, i));
    else if (c === "$" && (cmd[i + 1] === "(" || cmd[i + 1] === "{"))
      i = part(expansionEnd(cmd, i + 1, false));
    else if (c === "$" && cmd[i + 1] === "[")
      i = part(matchClose(cmd, i + 1, "word"));
    else if (c === "[" && words.assigns()) {
      words.char(c);
      i = part(matchClose(cmd, i, "word"));
    } else if ((c === "<" || c === ">") && cmd[i + 1] === "(")
      i = part(matchClose(cmd, i + 1, "command"));
    else if (c === "#" && !words.reading()) {
      const newline = cmd.indexOf("\n", i);
      i = newline === -1 ? cmd.length : newline - 1;
    } else if (c === " " || c === "\t") words.end();
    else if (c === "\n") {
      words.end();
      scan.operator("\n");
      for (const doc of heredocs.splice(0))
        i = heredocBody(cmd, i, { ...doc, inList }).end;
    } else if (scan.inRegex() && c === "(")
      i = part(matchClose(cmd, i, "word"));
    else if (scan.inRegex() && c === "|") words.char(c);
    else if (c === ";" || c === "&" || c === "|") {
      words.end();
      // &> and &>> redirect.
      if (c === "&" && cmd[i + 1] === ">") continue;
      const op = OPERATOR.exec(cmd.slice(i, i + 3))![0];
      scan.operator(op);
      i += op.length - 1;
    } else if (c === "<" || c === ">") {
      words.end();
      scan.redirect();
      if (c === "<" && cmd[i + 1] === "<" && cmd[i + 2] !== "<") {
        const doc = heredocDelimiter(cmd, i + 2);
        if (doc) heredocs.push(doc);
        scan.word(null);
        i = doc ? doc.end - 1 : i + 1;
      } else while (/[<>&|]/.test(cmd[i + 1] ?? "")) i++;
    } else if (c === "(") {
      const skip = words.paren(cmd, i);
      const arithmetic = arithmeticEnd(cmd, i);
      if (skip !== null) i = skip - 1;
      else if (words.reading()) i = part(matchClose(cmd, i, "word"));
      else {
        i =
          arithmetic !== -1
            ? arithmetic
            : nested(() => scanCommandClose(cmd, i, heredocs, inList));
        scan.group();
      }
    } else if (c === ")") {
      words.end();
      if (!scan.patternClose()) return i;
    } else words.char(c);
  }
  return cmd.length;
}

// The operators of [[ ]] with one operand and with two (bash 5.2).
const TEST_UNARY = /^-[a-hknoprstuvwxzGLNORS]$/;
const TEST_BINARY = /^(?:==?|!=|=~|[<>]|-(?:nt|ot|ef|eq|ne|lt|le|gt|ge))$/;

/** A [[ ]] as bash reads it (conditionEnd), by indices in its text. */
export type Condition = {
  /** After its closing ]]. */
  end: number;
  /** Each ( of a regex or an extglob pattern, to its ), and each | of a
   *  regex, to itself: they are part of a word. Any other ( is a group. */
  parts: Map<number, number>;
  /** Each # that starts a comment. */
  comments: Set<number>;
};

/** Text after a [[ that stops being a test at failed, with what was read
 *  before that. */
type FailedCondition = Omit<Condition, "end"> & { failed: number };

/**
 * The test that a reserved word [[ starts, for the text from at, right after
 * the [[ (task 704de0c3). Every reader of a [[ ]] asks here, so that they
 * agree on its quotes, comments and end. Or failed, the index where the text
 * stops being a test bash accepts: after an error a shell that reads a script
 * on stdin may run the next line, so such text is no test. The grammar is
 * bash's: terms (WORD, -x WORD, WORD op WORD, a group in parens, each after
 * any number of !) joined by && and ||, and a newline only after an operator,
 * a ! or a term that cannot go on.
 */
export function conditionEnd(
  cmd: string,
  at: number,
): Condition | FailedCondition {
  if (closeMemo.cmd !== cmd) closeMemo = newCloseMemo(cmd);
  const { tests, noTest } = closeMemo;
  const known = tests.get(at);
  if (known) return known;
  if (at >= noTest[0] && at < noTest[1])
    return { failed: noTest[1], parts: new Map(), comments: new Set() };
  const found = readCondition(cmd, at);
  tests.set(at, found);
  if ("failed" in found) closeMemo.noTest = [at, found.failed];
  return found;
}

function readCondition(cmd: string, at: number): Condition | FailedCondition {
  const parts: Condition["parts"] = new Map();
  const comments: Condition["comments"] = new Set();
  let depth = 0;
  // The open term: its words (null for one that is not plain text), or a
  // closed group. A ! before it is no word.
  let term: (string | null)[] = [];
  let group = false;
  let text = "";
  let reading = false;
  let plain = true;
  const unary = () => TEST_UNARY.test(term[0] ?? "");
  // The next word is the regex after =~: its ( ) and | are part of it.
  const regex = () => term.length === 2 && term[1] === "=~" && !unary();
  const whole = () =>
    group ||
    (term.length === 2 && unary()) ||
    (term.length === 3 && !unary() && TEST_BINARY.test(term[1] ?? ""));
  // A binary operator alone is a word.
  const valid = () => whole() || (term.length === 1 && !unary());
  const starts = () => !term.length && !group;
  const reset = () => {
    term = [];
    group = false;
  };
  // The end of a word: false when bash takes no word there.
  const endWord = (): boolean => {
    if (!reading) return true;
    const word = plain ? text : null;
    text = "";
    reading = false;
    plain = true;
    if (group) return false;
    if (word !== "!" || term.length) term.push(word);
    return term.length <= 3;
  };
  const closes = () => reading && plain && text === "]]";
  // Part of a word that is not plain text, up to end.
  const part = (end: number) => {
    reading = true;
    plain = false;
    return end;
  };
  let i = at;
  for (; i < cmd.length; i++) {
    const c = cmd[i];
    if (c === "\\") {
      if (cmd[i + 1] === "\n") i++;
      else i = part(i + 1);
    } else if (c === "'") {
      const close = cmd.indexOf("'", i + 1);
      i = part(close === -1 ? cmd.length : close);
    } else if (c === '"') i = part(doubleQuoteEnd(cmd, i));
    else if (c === "`") i = part(backtickEnd(cmd, i));
    else if (c === "$" && cmd[i + 1] === "'")
      i = part(decodeAnsiC(cmd, i + 2).end);
    else if (c === "$" && "({[".includes(cmd[i + 1] || " "))
      i = part(
        cmd[i + 1] === "["
          ? matchClose(cmd, i + 1, "word")
          : expansionEnd(cmd, i + 1, false),
      );
    else if ((c === "<" || c === ">") && cmd[i + 1] === "(")
      i = part(matchClose(cmd, i + 1, "command"));
    else if (c === "#" && !reading) {
      comments.add(i);
      const newline = cmd.indexOf("\n", i);
      i = (newline === -1 ? cmd.length : newline) - 1;
    } else if (c === "|" && regex()) {
      parts.set(i, i);
      reading = true;
      text += c;
    } else if (
      c === "(" &&
      // At the start of a term, !( is a ! and a group.
      (regex() || (/[@!+*?]$/.test(text) && !(text === "!" && starts())))
    ) {
      const close = matchClose(cmd, i, "word");
      parts.set(i, close);
      i = part(close);
    } else if (" \t\n;&|()<>".includes(c)) {
      if (closes()) {
        if (depth || !valid()) break;
        return { end: i, parts, comments };
      }
      // A number or {NAME} against < or > is a descriptor.
      if ((c === "<" || c === ">") && plain && /^(?:\d+|\{\w+\})$/.test(text))
        break;
      if (!endWord()) break;
      // An operator right after =~ leaves the regex empty.
      if (regex() && !" \t\n".includes(c)) term.push("");
      if (c === "\n") {
        if (!whole() && !starts()) break;
      } else if (c === "<" || c === ">") {
        // An operator, never an operand (-n < too).
        if (term.length !== 1 || unary()) break;
        reading = true;
        text = c;
        if (!endWord()) break;
      } else if (c === "(") {
        if (!starts()) break;
        depth++;
        reset();
      } else if (c === ")") {
        if (!depth || !valid()) break;
        depth--;
        reset();
        group = true;
      } else if (c === "&" || c === "|") {
        if (cmd[i + 1] !== c || !valid()) break;
        i++;
        reset();
      } else if (c === ";") break;
    } else {
      reading = true;
      text += c;
    }
  }
  if (i >= cmd.length && closes() && !depth && valid())
    return { end: cmd.length, parts, comments };
  return { failed: Math.min(i, cmd.length), parts, comments };
}

// A control operator at the start of a string.
const OPERATOR = /^(?:;;&|;;|;&|&&|\|\||\|&|[;&|])/;

/**
 * The delimiter word after the << that ends at `at` (a - first strips tabs),
 * and the index after it: its text after quote removal. A substitution in it
 * is text as written. Only a blank, a newline or an operator ends the word.
 * Null when there is no word, or a quote in it never closes.
 */
function heredocDelimiter(
  cmd: string,
  at: number,
): (Delimiter & { end: number }) | null {
  let i = at;
  const stripTabs = cmd[i] === "-";
  if (stripTabs) i++;
  while (/[ \t]/.test(cmd[i] ?? "") || cmd.startsWith("\\\n", i))
    i += cmd[i] === "\\" ? 2 : 1;
  const start = i;
  let delimiter = "";
  let expand = true;
  for (; i < cmd.length; i++) {
    const c = cmd[i];
    const next = cmd[i + 1] ?? "";
    if (c === "\\") {
      i++;
      if (next === "\n") continue;
      expand = false;
      delimiter += next;
    } else if (c === "'") {
      const end = cmd.indexOf("'", i + 1);
      if (end === -1) return null;
      expand = false;
      delimiter += cmd.slice(i + 1, end);
      i = end;
    } else if (c === "$" && next === "'") {
      const { text, end } = decodeAnsiC(cmd, i + 2);
      if (end >= cmd.length) return null;
      expand = false;
      delimiter += text;
      i = end;
    } else if (c === '"' || (c === "$" && next === '"')) {
      const open = c === '"' ? i : i + 1;
      const end = doubleQuoteEnd(cmd, open);
      if (end >= cmd.length) return null;
      expand = false;
      delimiter += cmd
        .slice(open + 1, end)
        .replace(/\\([\s\S])/g, (pair, escaped: string) =>
          escaped === "\n" ? "" : '$`"\\'.includes(escaped) ? escaped : pair,
        );
      i = end;
    } else if (
      c === "`" ||
      (c === "$" && next !== "" && "({[".includes(next)) ||
      ((c === "<" || c === ">") && next === "(")
    ) {
      const end =
        c === "`"
          ? backtickEnd(cmd, i)
          : next === "["
            ? matchClose(cmd, i + 1, "word")
            : expansionEnd(cmd, i + 1, false);
      if (end >= cmd.length) return null;
      delimiter += cmd.slice(i, end + 1);
      i = end;
    } else if (" \t\n;&|<>()".includes(c)) break;
    else delimiter += c;
  }
  return i === start ? null : { delimiter, stripTabs, expand, end: i };
}

/**
 * The heredoc body that starts after the newline at `newline`, and where the
 * text goes on after it: after the index end, which is the newline of its
 * last line or the end of cmd. The last line is the delimiter. In a $( ) or
 * <( ) (`inList`) it may also be the delimiter with more text that holds a ):
 * that text is command text again (`x=$(cat <<E … E); cmd`, bash 5.2). In a
 * body that expands, a backslash before a newline joins two lines.
 */
function heredocBody(
  cmd: string,
  newline: number,
  doc: Delimiter & { inList: boolean },
): { body: string; end: number } {
  let body = "";
  let at = newline + 1;
  while (at < cmd.length) {
    // One line as bash compares it, and where each of its parts starts.
    const parts: { from: number; to: number }[] = [];
    let next = at;
    let end: number;
    for (;;) {
      const stop = cmd.indexOf("\n", next);
      end = stop === -1 ? cmd.length : stop;
      let slashes = 0;
      while (end - slashes > next && cmd[end - slashes - 1] === "\\") slashes++;
      const joined = doc.expand && slashes % 2 === 1 && stop !== -1;
      parts.push({ from: next, to: joined ? end - 1 : end });
      if (!joined) break;
      next = end + 1;
    }
    let line = parts.map(({ from, to }) => cmd.slice(from, to)).join("");
    const tabs = doc.stripTabs ? /^\t*/.exec(line)![0].length : 0;
    line = line.slice(tabs);
    if (line === doc.delimiter) return { body, end };
    if (
      doc.inList &&
      line.startsWith(doc.delimiter) &&
      line.includes(")", doc.delimiter.length)
    ) {
      // The index in cmd of the first character after the delimiter.
      let left = tabs + doc.delimiter.length;
      const part = parts.find(({ from, to }) => {
        if (left < to - from) return true;
        left -= to - from;
        return false;
      })!;
      return { body, end: part.from + left - 1 };
    }
    const raw = cmd.slice(at, end);
    body += `${doc.stripTabs ? raw.replace(/^\t+/, "") : raw}\n`;
    at = end + 1;
  }
  return { body, end: cmd.length };
}

/** The index of the " that closes the string opened at open, or the end. */
function doubleQuoteEnd(cmd: string, open: number): number {
  for (let i = open + 1; i < cmd.length; i++) {
    const c = cmd[i];
    if (c === "\\") i++;
    else if (c === '"') return i;
    else if (c === "`") i = backtickEnd(cmd, i);
    else if (c === "$" && (cmd[i + 1] === "(" || cmd[i + 1] === "{"))
      i = expansionEnd(cmd, i + 1, true);
  }
  return cmd.length;
}

/** The index of the backtick that closes the one at open, or the end. */
function backtickEnd(cmd: string, open: number): number {
  for (let i = open + 1; i < cmd.length; i++) {
    if (cmd[i] === "\\") i++;
    else if (cmd[i] === "`") return i;
  }
  return cmd.length;
}

/**
 * The backtick span that opens at open (-1: text that goes on in one): the
 * index of its closing backtick (or the end), its body as bash parses it,
 * and the index in cmd of each character of the body. bash removes a
 * backslash before \\, ` or $ there, and inside double quotes before " too;
 * every other backslash stays (bash 5.2).
 */
export function backtickBody(
  cmd: string,
  open: number,
  quoted: boolean,
): { end: number; body: string; at: number[] } {
  const end = backtickEnd(cmd, open);
  let body = "";
  const at: number[] = [];
  for (let i = open + 1; i < end; i++) {
    const next = cmd[i + 1];
    if (cmd[i] !== "\\" || i + 1 >= end) {
      body += cmd[i];
      at.push(i);
    } else if ("\\`$".includes(next) || (quoted && next === '"')) {
      body += next;
      at.push(i + 1);
      i++;
    } else {
      body += cmd[i] + next;
      at.push(i, i + 1);
      i++;
    }
  }
  return { end, body, at };
}

/** The index of the bracket that closes the $( or ${ whose bracket is at
 *  open: arithmetic, a command substitution or a parameter expansion. */
function expansionEnd(cmd: string, open: number, quoted: boolean): number {
  if (cmd[open] === "{")
    return matchClose(cmd, open, quoted ? "double" : "word");
  const arithmetic = arithmeticEnd(cmd, open);
  return arithmetic === -1 ? matchClose(cmd, open, "command") : arithmetic;
}

/**
 * The index of the last ) of the arithmetic whose (( starts at open, or -1
 * when it is not arithmetic. bash reads (( as arithmetic when the ) that
 * closes the second ( comes right before the one that closes the first:
 * `$((a); b)` and `((a) && b)` are command lists.
 */
export function arithmeticEnd(cmd: string, open: number): number {
  if (cmd[open] !== "(" || cmd[open + 1] !== "(") return -1;
  const inner = matchClose(cmd, open + 1, "word");
  return cmd[inner + 1] === ")" ? inner + 1 : -1;
}

/**
 * The $(( )) or $[ ] that starts with the $ at `at`: the index of its last
 * character and its body, or null when there is none.
 */
export function arithmeticExpansion(
  cmd: string,
  at: number,
): { end: number; body: string } | null {
  if (cmd[at] !== "$") return null;
  if (cmd[at + 1] === "[") {
    const end = matchClose(cmd, at + 1, "word");
    return end < cmd.length ? { end, body: cmd.slice(at + 2, end) } : null;
  }
  const end = arithmeticEnd(cmd, at + 1);
  return end === -1 ? null : { end, body: cmd.slice(at + 3, end - 1) };
}

/**
 * What runs in a span that is not a command line (an arithmetic body, the
 * word of a ${ }, an extglob group), and the arithmetic in it. `commands`
 * are the bodies of its command and process substitutions, also those
 * inside nested arithmetic and ${ }. `arithmetic` is each arithmetic body (the span
 * itself when `arithmetic` is set), each command substitution in it standing
 * as $() and each nested arithmetic as 0. Quotes are not skipped: a $( ) in
 * single quotes is read as a command too.
 */
export function spanSubstitutions(
  text: string,
  arithmetic: boolean,
  quoted = false,
): { commands: string[]; arithmetic: string[] } {
  const commands: string[] = [];
  const bodies: string[] = [];
  let plain = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") {
      plain += text.slice(i, i + 2);
      i++;
      continue;
    }
    if (c === "`") {
      const { end, body } = backtickBody(text, i, quoted);
      commands.push(body);
      plain += "$()";
      i = end;
      continue;
    }
    const expansion = arithmeticExpansion(text, i);
    if (expansion) {
      const inner = spanSubstitutions(expansion.body, true, quoted);
      commands.push(...inner.commands);
      bodies.push(...inner.arithmetic);
      plain += "0";
      i = expansion.end;
      continue;
    }
    // $( ), and outside arithmetic (where `a <(b)` compares) a process
    // substitution: `${a:->(cmd)}` runs cmd.
    if (
      (c === "$" || (!arithmetic && (c === "<" || c === ">"))) &&
      text[i + 1] === "("
    ) {
      const end = matchClose(text, i + 1, "command");
      commands.push(text.slice(i + 2, end));
      plain += "$()";
      i = end;
      continue;
    }
    plain += c;
  }
  return { commands, arithmetic: arithmetic ? [plain, ...bodies] : bodies };
}

const ANSI_C_ESCAPES: Record<string, string> = {
  a: "\x07",
  b: "\b",
  e: "\x1b",
  E: "\x1b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
  v: "\v",
  "\\": "\\",
  "'": "'",
  '"': '"',
  "?": "?",
};

/**
 * The body of a `$'…'` word that starts at `start`, and the index of its
 * closing quote. Decodes the escapes in ANSI_C_ESCAPES, `\xHH`, `\NNN`
 * (octal), `\uHHHH`, `\UHHHHHHHH` and `\cX`. Any other escape keeps its
 * backslash, as bash does. A decoded NUL ends the value, as it does in bash;
 * the rest of the span up to the closing quote is still consumed.
 */
export function decodeAnsiC(
  cmd: string,
  start: number,
): { text: string; end: number } {
  let text = "";
  let ended = false;
  let i = start;
  while (i < cmd.length && cmd[i] !== "'") {
    let ch: string;
    const next = cmd[i + 1];
    if (cmd[i] !== "\\" || next === undefined) {
      ch = cmd[i++];
    } else {
      const numeric =
        next === "x"
          ? /^[0-9a-fA-F]{1,2}/.exec(cmd.slice(i + 2))
          : next === "u"
            ? /^[0-9a-fA-F]{1,4}/.exec(cmd.slice(i + 2))
            : next === "U"
              ? /^[0-9a-fA-F]{1,8}/.exec(cmd.slice(i + 2))
              : null;
      if (numeric) {
        const code = parseInt(numeric[0], 16);
        ch = code <= 0x10ffff ? String.fromCodePoint(code) : "�";
        i += 2 + numeric[0].length;
      } else if (/[0-7]/.test(next)) {
        const octal = /^[0-7]{1,3}/.exec(cmd.slice(i + 1))![0];
        ch = String.fromCharCode(parseInt(octal, 8) & 0xff);
        i += 1 + octal.length;
      } else if (next === "c" && i + 2 < cmd.length && cmd[i + 2] !== "'") {
        // `\cX` is control-X; `\c\\` spells the backslash with two.
        const target = cmd[i + 2];
        ch =
          target === "?"
            ? "\x7f"
            : String.fromCharCode(target.toUpperCase().charCodeAt(0) & 0x1f);
        i += target === "\\" && cmd[i + 3] === "\\" ? 4 : 3;
      } else if (next in ANSI_C_ESCAPES) {
        ch = ANSI_C_ESCAPES[next];
        i += 2;
      } else {
        ch = cmd.slice(i, i + 2);
        i += 2;
      }
    }
    if (ch === "\0") ended = true;
    if (!ended) text += ch;
  }
  return { text, end: i };
}

/** Every ${...} reference in text, also those nested in another
 *  reference's operator word. */
export function nestedReferences(text: string): string[] {
  const found: string[] = [];
  for (let i = text.indexOf("${"); i !== -1; i = text.indexOf("${", i + 1)) {
    const reference = referenceAt(text, i);
    if (reference) found.push(reference);
  }
  return found;
}

/** The ${...} reference that starts at offset at of text, if one does. */
export function referenceAt(text: string, at: number): string | null {
  if (text[at] !== "$" || text[at + 1] !== "{") return null;
  const end = expansionEnd(text, at + 1, false);
  return end > at ? text.slice(at, end + 1) : null;
}
