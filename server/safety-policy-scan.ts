/**
 * The character scans of a Bash line: heredocs, brace expansion, where a
 * quote, a substitution, a ${ } or a backtick span ends, and $'…' text.
 */

import {
  ASSIGNMENT,
  assignsDefault,
  PROMPT_REFERENCE,
} from "./safety-policy-words.ts";

// A heredoc body is data on a command's stdin, not command text, so nothing in
// it should ever be matched as a command. Getting that wrong is not theoretical:
// an agent sending a report with `jq -Rs '{text: .}' <<'EOF' … EOF | curl …`
// had it blocked as a write to ~/.isomux/, because the report's prose was read
// as commands.
//
// The shape that got through is the ordinary one: bash starts the body on the
// line AFTER the operator's line, so the operator can be followed by the rest
// of the pipeline. A regex that expects a newline right after the delimiter
// misses exactly that. Bodies are therefore found the way bash finds them -
// per line, with the delimiter matched on a line of its own.

/**
 * A heredoc opened on a line: `<<EOF`, `<<-EOF`, `<<'EOF'`, `<<"EOF"`, `<<\EOF`.
 * `expand` follows bash's rule - quoting any part of the delimiter makes the
 * body literal; an unquoted delimiter leaves substitutions in it live.
 */
/** One heredoc: its delimiter, and where its operator and delimiter word
 *  stand on the line, [start, end). */
type Heredoc = {
  delimiter: string;
  stripTabs: boolean;
  expand: boolean;
  start: number;
  end: number;
  /** In a backtick span: where the span ends in the text. The body ends
   *  there too. */
  until?: number;
};

/**
 * Where the scan stands: `'…'`, `"…"`, `$'…'`, `$( … )`, a bare `( … )`,
 * `${ … }` or a backtick span. A `"` inside `$( … )` within `"…"` opens a new
 * string, so the scan keeps a stack of these, not one quote character. A
 * `$( … )` or `( … )` frame, and the "list" frame of the text itself, read
 * their words for case and [[ (WordScan); a backtick frame holds the frames
 * its body, as bash reads it, leaves open. A "pattern" frame is a ( ) that is
 * part of a word of a [[ ]].
 */
type ShellContext =
  | "single"
  | "double"
  | "ansi"
  | "command"
  | "paren"
  | "brace"
  | "backtick"
  | "pattern"
  | "list";
type ScanFrame = {
  kind: ShellContext;
  words?: WordScan;
  /** The last [[ of this frame's list as conditionEnd reads it, by its place
   *  in the text. */
  test?: Condition | FailedCondition;
  /** Where a backtick span ends in the text. */
  until?: number;
  quoted?: boolean;
  inner?: ScanFrame[];
};

/**
 * The heredocs opened on one line, in the order their bodies follow it, and
 * the contexts still open at its end. `open` is the stack the line starts in:
 * a string that spans lines (`python3 -c "…"`) leaves the next line inside it.
 * The line stands at `offset` of `text`: a [[ ]] may span lines too. `crosses`:
 * the line opens a heredoc and holds a [[ ]] that was read past its end, so
 * with the heredoc's body as part of the test. `atCommand`: a line put after
 * this one is read as a command, not as part of a string, a test or a word.
 *
 * Everything here exists to avoid a phantom: a `<<` read as an operator when
 * it is not one takes the lines below it out of view as though they were data.
 * So quotes are tracked across lines and through `"$( … )"`, `"${ … }"` and
 * backticks (`echo "$(echo "<<X")"`), a comment ends the scan, `<<<` is a
 * here-string with no body, and an arithmetic span is skipped whole because
 * `<<` inside it is a bit shift. A backtick body is read as bash reads it,
 * after backslash removal (backtickBody), and a case pattern's `)` does not
 * close a `$( … )` (CaseScan).
 */
function heredocsOpenedOn(
  line: string,
  open: readonly ScanFrame[] = [listFrame()],
  text = line,
  offset = 0,
): {
  docs: Heredoc[];
  open: ScanFrame[];
  crosses: boolean;
  atCommand: boolean;
} {
  const found: Heredoc[] = [];
  const stack = [...open];
  let continued = false;
  // The body of the backtick span that opens at start (-1: the line goes
  // on in one): its heredocs, at their place on the line. Returns the index
  // after the span, or -1 when it goes on past the line.
  const backtick = (start: number, frame: ScanFrame): number => {
    const { end, body, at } = backtickBody(line, start, frame.quoted === true);
    const inner = heredocsOpenedOn(body, frame.inner);
    const place = (k: number) => (k < at.length ? at[k] : end);
    for (const doc of inner.docs)
      found.push({
        ...doc,
        start: place(doc.start),
        end: place(doc.end),
        until: frame.until,
      });
    // The next line of the span is a text of its own.
    for (const one of inner.open) delete one.test;
    frame.inner = inner.open;
    return end < line.length ? end + 1 : -1;
  };
  // Whether a test was read past the end of the line.
  let past = false;
  const isPast = (test: ScanFrame["test"]) =>
    test !== undefined &&
    ("end" in test ? test.end : test.failed) > offset + line.length;
  // At i, the end of a word: reads a test that starts there.
  const readTest = (at: number) => {
    const frame = stack.at(-1);
    if (!frame?.words?.opensTest()) return;
    frame.test = conditionEnd(text, offset + at);
    if ("end" in frame.test) frame.words.scan.testRead();
    if (isPast(frame.test)) past = true;
  };
  // The test the scan is in at a place of the line. One that fails on a
  // later line counts up to there: a heredoc's body may be why.
  const testAt = (at: number): Condition | FailedCondition | null => {
    const test = stack.at(-1)?.test;
    if (!test) return null;
    const end = "end" in test ? test.end : isPast(test) ? test.failed : 0;
    return offset + at < end ? test : null;
  };
  const result = (atCommand = false) => ({
    docs: found,
    open: stack,
    atCommand,
    crosses:
      found.length > 0 && (past || stack.some((frame) => isPast(frame.test))),
  });
  let i = 0;
  if (stack.at(-1)?.kind === "backtick") {
    i = backtick(-1, stack.at(-1)!);
    if (i === -1) return result();
    stack.pop();
  }
  while (i < line.length) {
    const ch = line[i];
    const frame = stack.at(-1);
    const context = frame?.kind;
    const words = frame?.words;
    if (context === "single") {
      if (ch === "'") stack.pop();
      i++;
      continue;
    }
    if (context === "ansi") {
      if (ch === "\\") i += 2;
      else {
        if (ch === "'") stack.pop();
        i++;
      }
      continue;
    }
    if (ch === "\\") {
      // A backslash at the end of the line joins the next one to it: the
      // word goes on there.
      if (i === line.length - 1) continued = true;
      else words?.part();
      i += 2;
      continue;
    }
    // Arithmetic, where `<<` is a bit shift: `$((1 << 20))`, `$[1 << 20]`.
    // `$((a) && cat <<X)` is a command substitution.
    const arithmetic = arithmeticExpansion(line, i);
    if (arithmetic) {
      words?.part();
      i = arithmetic.end + 1;
      continue;
    }
    if (ch === "$" && line[i + 1] === "(") {
      words?.part();
      stack.push({ kind: "command", words: new WordScan() });
      i += 2;
      continue;
    }
    if (ch === "$" && line[i + 1] === "{") {
      words?.part();
      stack.push({ kind: "brace" });
      i += 2;
      continue;
    }
    if (ch === "`") {
      words?.part();
      const span: ScanFrame = {
        kind: "backtick",
        quoted: context === "double",
        until: backtickEnd(text, offset + i),
        inner: [listFrame()],
      };
      i = backtick(i, span);
      if (i === -1) {
        stack.push(span);
        return result();
      }
      continue;
    }
    if (context === "double") {
      if (ch === '"') stack.pop();
      i++;
      continue;
    }
    // Unquoted from here: the top level or inside a substitution.
    if (ch === "$" && line[i + 1] === "'") {
      words?.part();
      stack.push({ kind: "ansi" });
      i += 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      words?.part();
      stack.push({ kind: ch === "'" ? "single" : "double" });
      i++;
      continue;
    }
    if (context === "brace") {
      // `${x#pat}` and `${x:-<<X}` hold an operator and a word, not a
      // comment or a heredoc.
      if (ch === "}") stack.pop();
      i++;
      continue;
    }
    if (context === "pattern") {
      if (ch === "(") stack.push({ kind: "pattern" });
      else if (ch === ")") stack.pop();
      i++;
      continue;
    }
    if (" \t(".includes(ch)) readTest(i);
    const test = testAt(i);
    if (test && !((ch === "<" || ch === ">") && line[i + 1] === "(")) {
      // No heredoc, and a # or a ( as conditionEnd reads it.
      if (ch === "#" && test.comments.has(offset + i)) break;
      if (ch === "(" && test.parts.has(offset + i))
        stack.push({ kind: "pattern" });
      i++;
      continue;
    }
    if (ch === ")" && words) {
      words.end();
      if (!words.scan.patternClose() && context !== "list") stack.pop();
      i++;
      continue;
    }
    if (ch === "#" && (i === 0 || /[\s;&|()]/.test(line[i - 1]))) {
      break; // a comment: `# heredocs are written <<EOF` opens nothing
    }
    if (ch === " " || ch === "\t") {
      words?.end();
      i++;
      continue;
    }
    if (ch === ";" || ch === "&" || ch === "|") {
      words?.end();
      // &> and &>> redirect.
      if (ch === "&" && line[i + 1] === ">") {
        i++;
        continue;
      }
      const op = OPERATOR.exec(line.slice(i, i + 3))![0];
      words?.scan.operator(op);
      i += op.length;
      continue;
    }
    if ((ch === "<" || ch === ">") && line[i + 1] === "(") {
      // A process substitution is a word that holds a command list.
      words?.part();
      stack.push({ kind: "paren", words: new WordScan() });
      i += 2;
      continue;
    }
    if (ch === "(") {
      const skip = words?.paren(line, i) ?? null;
      if (skip !== null) {
        i = skip;
        continue;
      }
      if (arithmeticEnd(line, i) !== -1) {
        // Arithmetic in the bare `(( x << 2 ))` spelling. `((a) && cat <<X)`
        // is two subshells.
        words?.scan.group();
        i = arithmeticEnd(line, i) + 1;
        continue;
      }
      // An extglob group in a word, or a subshell.
      if (words?.reading()) words.part();
      else words?.scan.group();
      stack.push({ kind: "paren", words: new WordScan() });
      i++;
      continue;
    }
    if (ch !== "<" && ch !== ">") {
      words?.char(ch);
      i++;
      continue;
    }
    words?.end();
    words?.scan.redirect();
    if (ch !== "<" || line[i + 1] !== "<") {
      i++;
      while (/[<>&|]/.test(line[i] ?? "")) i++;
      continue;
    }
    if (line[i + 2] === "<") {
      i += 3; // here-string: its word is data on the same line, not a body
      continue;
    }
    const start = i;
    i += 2;
    let stripTabs = false;
    if (line[i] === "-") {
      stripTabs = true;
      i++;
    }
    while (line[i] === " " || line[i] === "\t") i++;
    // The delimiter word, which may be quoted in whole or in part.
    let delimiter = "";
    let expand = true;
    let inner: string | null = null;
    while (i < line.length) {
      const c = line[i];
      if (inner) {
        if (c === inner) inner = null;
        else delimiter += c;
        i++;
        continue;
      }
      if (c === "'" || c === '"') {
        inner = c;
        expand = false;
        i++;
        continue;
      }
      if (c === "\\") {
        expand = false;
        if (i + 1 < line.length) delimiter += line[i + 1];
        i += 2;
        continue;
      }
      if (/[\s;&|<>()]/.test(c)) break;
      delimiter += c;
      i++;
    }
    words?.scan.word(null);
    if (delimiter) found.push({ delimiter, stripTabs, expand, start, end: i });
  }
  // The end of the line ends a word, and is a newline to the list it is in.
  if (!continued && !testAt(line.length)) {
    readTest(line.length);
    const last = testAt(line.length) ? undefined : stack.at(-1)?.words;
    last?.end();
    last?.scan.operator("\n");
    return result(last !== undefined);
  }
  return result();
}

/** The frame of a text's own command list. */
function listFrame(): ScanFrame {
  return { kind: "list", words: new WordScan() };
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
export function extractSubstitutions(text: string, prefix = ""): string {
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
  return parts.map((part) => prefix + part).join("\n");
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
 * is `heredocsOpenedOn`'s job.
 *
 * A [[ ]] may go on after the body of a heredoc its first line opens. The
 * test is read without the body: the heredoc is replaced, and the text is
 * read again from its start.
 */
export function stripHeredocBodies(cmd: string): string {
  if (!cmd.includes("<<")) return cmd;
  // The live substitutions of each replaced heredoc, by the last line of the
  // text that replaced it. They follow it at the first place for a command.
  const held = new Map<number, string[]>();
  let text = cmd;
  for (let reads = 0; reads <= TEST_HEREDOC_CAP; reads++) {
    const stripped = stripBodies(text, held);
    if (typeof stripped === "string") return stripped;
    held.set(stripped.at, [...(held.get(stripped.at) ?? []), ...stripped.live]);
    text = stripped.text;
  }
  throw new TooDeep();
}

// The lines with a heredoc and a [[ ]] that goes on past them that
// stripHeredocBodies replaces before it refuses the command.
const TEST_HEREDOC_CAP = 32;

/** stripHeredocBodies in one read, or at the first line that opens a heredoc
 *  in or before a test that goes on: the text with that heredoc replaced, the
 *  index of the last line it now takes and the live lines of its body. */
function stripBodies(
  cmd: string,
  held: ReadonlyMap<number, string[]>,
): string | { text: string; at: number; live: string[] } {
  const lines = cmd.split("\n");
  const kept: string[] = [];
  let waiting: string[] = [];
  // Where each line starts in cmd.
  const starts: number[] = [];
  let length = 0;
  for (const line of lines) {
    starts.push(length);
    length += line.length + 1;
  }
  let open: ScanFrame[] = [listFrame()];
  for (let i = 0; i < lines.length; i++) {
    const opened = heredocsOpenedOn(lines[i], open, cmd, starts[i]);
    const at = i;
    open = opened.open;
    const bodies: string[] = [];
    const live: string[] = [];
    let next = i;
    let unterminated = false;
    for (const doc of opened.docs) {
      let end = -1;
      const until = doc.until ?? cmd.length;
      let last = next + 1;
      while (last < lines.length && starts[last] + lines[last].length < until)
        last++;
      // The text before the closing backtick, on the line that holds it.
      const inSpan = doc.until !== undefined && last < lines.length;
      for (let j = next + 1; j < (inSpan ? last : lines.length); j++) {
        const line = doc.stripTabs ? lines[j].replace(/^\t+/, "") : lines[j];
        if (line === doc.delimiter) {
          end = j;
          break;
        }
      }
      const closed = end === -1 && inSpan;
      const bodyEnd = end !== -1 ? end : closed ? last : lines.length;
      const body = lines
        .slice(next + 1, bodyEnd)
        .map((line) => (doc.stripTabs ? line.replace(/^\t+/, "") : line));
      if (closed && until > starts[last]) {
        body.push(lines[last].slice(0, until - starts[last]));
        lines[last] = lines[last].slice(until - starts[last]);
        starts[last] = until;
      }
      bodies.push(body.length ? `${body.join("\n")}\n` : "");
      if (doc.expand) {
        // Each as an argument of `:`, not as a command name: the body's
        // text runs no command of its own (collectVariables reads a command
        // name with an expansion as a possible setter).
        const substitutions = extractSubstitutions(body.join("\n"), ": ");
        if (substitutions) live.push(substitutions);
      }
      // Body and terminator both drop out, not the line that ends a span.
      next = closed ? bodyEnd - 1 : bodyEnd;
      if (end === -1 && !closed) {
        unterminated = true;
        break; // nothing after an unterminated body
      }
    }
    let line = lines[i];
    for (let k = bodies.length - 1; k >= 0; k--) {
      const doc = opened.docs[k];
      const quoted = `'${bodies[k].replaceAll("'", "'\\''")}'`;
      line = `${line.slice(0, doc.start)}<<< ${quoted} ${line.slice(doc.end)}`;
    }
    if (opened.crosses)
      return {
        text: [...lines.slice(0, at), line, ...lines.slice(next + 1)].join(
          "\n",
        ),
        at: at + line.split("\n").length - 1,
        live,
      };
    kept.push(line, ...live);
    waiting.push(...(held.get(at) ?? []));
    if (opened.atCommand) {
      kept.push(...waiting);
      waiting = [];
    }
    i = next;
    if (unterminated) break;
  }
  return [...kept, ...waiting].join("\n");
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
  if (closeDepth >= NESTING_CAP) throw new TooDeep();
  closeDepth++;
  let end: number;
  try {
    end = scanClose(cmd, open, mode);
  } finally {
    closeDepth--;
  }
  closeMemo.ends.set(key, end);
  return end;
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

/**
 * Where a command list stands for bash's case command (task d6c358b2): fed
 * the words and operators of one $( ), <( ) or ( ) body in order, it tells
 * whether a ) ends a case pattern or closes the body. A reserved word counts
 * only at a command start, as bash reads it: the start of the body, after
 * ; & | && || |& ;; ;& ;;& a newline or (, after a reserved word that is
 * itself at a start (if then else elif while until do ! { time, and time's
 * options), after the pattern ) of an arm, after NAME() and function NAME,
 * and after coproc and its NAME. Not after an assignment, a redirection or
 * inside [[ ]], and never a quoted or escaped word (null). A word read as a
 * keyword where bash reads none would pair the quotes after it the other
 * way, so the rule stays exact.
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

  /** A word: its text when it is plain (no quote, escape or expansion). */
  word(text: string | null): void {
    this.named = false;
    this.opened = false;
    if (this.target) {
      this.target = false;
      return;
    }
    if (this.test) {
      if (text === "]]") this.test = false;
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
    const start = this.start;
    this.start = false;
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
    this.start = false;
    this.target = true;
  }

  /** Whether the last word was a [[ that starts a test. */
  opensTest(): boolean {
    return this.opened;
  }

  /** conditionEnd read the test the last word starts: the scan goes on
   *  after its ]]. */
  testRead(): void {
    this.test = false;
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
    this.start = true;
  }

  /** A ( ) subshell or (( )) at this point: what follows is not a start. */
  group(): void {
    this.named = false;
    this.start = false;
    this.time = false;
    this.coproc = false;
  }

  /** A ): true when it ends a case pattern, which starts the arm. */
  patternClose(): boolean {
    if (this.cases.at(-1) !== "pattern" || this.test) return false;
    this.cases[this.cases.length - 1] = "arm";
    this.patternStart = false;
    this.start = true;
    return true;
  }

  private closeCase(): void {
    this.cases.pop();
    this.start = false;
  }

  private isKeyword(text: string): boolean {
    return (
      START_WORDS.includes(text) ||
      ["case", "esac", "function", "coproc", "[[", "fi", "done", "}"].includes(
        text,
      )
    );
  }
}

/** A CaseScan fed one character at a time: it gathers each word. */
class WordScan {
  readonly scan = new CaseScan();
  private text = "";
  private inWord = false;
  private plain = true;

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
    if (this.inWord) this.scan.word(this.plain ? this.text : null);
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
 * close it (CaseScan), and a heredoc body is not read (bash 5.2).
 */
function scanCommandClose(cmd: string, open: number): number {
  const words = new WordScan();
  const scan = words.scan;
  let heredocs: { delimiter: string; stripTabs: boolean }[] = [];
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
    else if ((c === "<" || c === ">") && cmd[i + 1] === "(")
      i = part(matchClose(cmd, i + 1, "command"));
    else if (c === "#" && !words.reading()) {
      const newline = cmd.indexOf("\n", i);
      i = newline === -1 ? cmd.length : newline - 1;
    } else if (c === " " || c === "\t") words.end();
    else if (c === "\n") {
      words.end();
      scan.operator("\n");
      for (const doc of heredocs) i = heredocBodyEnd(cmd, i, doc);
      heredocs = [];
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
        heredocs.push(doc);
        scan.word(null);
        i = doc.end - 1;
      } else while (/[<>&|]/.test(cmd[i + 1] ?? "")) i++;
    } else if (c === "(") {
      const skip = words.paren(cmd, i);
      const arithmetic = arithmeticEnd(cmd, i);
      if (skip !== null) i = skip - 1;
      else if (words.reading()) i = part(matchClose(cmd, i, "word"));
      else {
        i = arithmetic !== -1 ? arithmetic : matchClose(cmd, i, "command");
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

/** The delimiter of the heredoc whose word starts after the << at at (a -
 *  first strips tabs), and the index after the word. */
function heredocDelimiter(
  cmd: string,
  at: number,
): { delimiter: string; stripTabs: boolean; end: number } {
  let i = at;
  const stripTabs = cmd[i] === "-";
  if (stripTabs) i++;
  while (cmd[i] === " " || cmd[i] === "\t") i++;
  let delimiter = "";
  let inner: string | null = null;
  for (; i < cmd.length; i++) {
    const c = cmd[i];
    if (inner) {
      if (c === inner) inner = null;
      else delimiter += c;
    } else if (c === "'" || c === '"') inner = c;
    else if (c === "\\") delimiter += cmd[++i] ?? "";
    else if (/[\s;&|<>()]/.test(c)) break;
    else delimiter += c;
  }
  return { delimiter, stripTabs, end: i };
}

/** The index of the newline that ends the heredoc body whose line ends at
 *  newline (the terminator's line), or the end of cmd. */
function heredocBodyEnd(
  cmd: string,
  newline: number,
  doc: { delimiter: string; stripTabs: boolean },
): number {
  let at = newline;
  while (at < cmd.length) {
    const next = cmd.indexOf("\n", at + 1);
    const end = next === -1 ? cmd.length : next;
    const line = cmd.slice(at + 1, end);
    if ((doc.stripTabs ? line.replace(/^\t+/, "") : line) === doc.delimiter)
      return end;
    at = end;
  }
  return cmd.length;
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
