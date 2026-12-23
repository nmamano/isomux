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
};

/**
 * Where the scan stands: `'…'`, `"…"`, `$'…'`, `$( … )`, a bare `( … )`,
 * `${ … }` or a backtick span. A `"` inside `$( … )` within `"…"` opens a new
 * string, so the scan keeps a stack of these, not one quote character. A
 * `$( … )` or `( … )` frame reads its words for case (WordScan); a backtick
 * frame holds the frames its body, as bash reads it, leaves open.
 */
type ShellContext =
  "single" | "double" | "ansi" | "command" | "paren" | "brace" | "backtick";
type ScanFrame = {
  kind: ShellContext;
  words?: WordScan;
  quoted?: boolean;
  inner?: ScanFrame[];
};

/**
 * The heredocs opened on one line, in the order their bodies follow it, and
 * the contexts still open at its end. `open` is the stack the line starts in:
 * a string that spans lines (`python3 -c "…"`) leaves the next line inside it.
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
  open: readonly ScanFrame[] = [],
): { docs: Heredoc[]; open: ScanFrame[] } {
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
      found.push({ ...doc, start: place(doc.start), end: place(doc.end) });
    frame.inner = inner.open;
    return end < line.length ? end + 1 : -1;
  };
  let i = 0;
  if (stack.at(-1)?.kind === "backtick") {
    i = backtick(-1, stack.at(-1)!);
    if (i === -1) return { docs: found, open: stack };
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
        inner: [],
      };
      i = backtick(i, span);
      if (i === -1) {
        stack.push(span);
        return { docs: found, open: stack };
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
    if (ch === ")" && words) {
      words.end();
      if (!words.scan.patternClose()) stack.pop();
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
  const last = continued ? undefined : stack.at(-1)?.words;
  last?.end();
  last?.scan.operator("\n");
  return { docs: found, open: stack };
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
 */
export function stripHeredocBodies(cmd: string): string {
  if (!cmd.includes("<<")) return cmd;
  const lines = cmd.split("\n");
  const kept: string[] = [];
  let open: ScanFrame[] = [];
  for (let i = 0; i < lines.length; i++) {
    const opened = heredocsOpenedOn(lines[i], open);
    open = opened.open;
    const bodies: string[] = [];
    const live: string[] = [];
    let next = i;
    let unterminated = false;
    for (const doc of opened.docs) {
      let end = -1;
      for (let j = next + 1; j < lines.length; j++) {
        const line = doc.stripTabs ? lines[j].replace(/^\t+/, "") : lines[j];
        if (line === doc.delimiter) {
          end = j;
          break;
        }
      }
      const bodyEnd = end === -1 ? lines.length : end;
      const body = lines
        .slice(next + 1, bodyEnd)
        .map((line) => (doc.stripTabs ? line.replace(/^\t+/, "") : line));
      bodies.push(body.length ? `${body.join("\n")}\n` : "");
      if (doc.expand) {
        // Each as an argument of `:`, not as a command name: the body's
        // text runs no command of its own (collectVariables reads a command
        // name with an expansion as a possible setter).
        const substitutions = extractSubstitutions(body.join("\n"), ": ");
        if (substitutions) live.push(substitutions);
      }
      next = bodyEnd; // body and terminator both drop out
      if (end === -1) {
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
    kept.push(line, ...live);
    i = next;
    if (unterminated) break;
  }
  return kept.join("\n");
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
  if (closeMemo.cmd !== cmd) closeMemo = { cmd, ends: new Map() };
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
// with the square of the length or doubles per level.
let closeMemo: { cmd: string; ends: Map<string, number> } = {
  cmd: "",
  ends: new Map(),
};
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
class CaseScan {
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
  private test = false;
  // The next word is the regex after =~ in [[ ]].
  private regex = false;

  /** A word: its text when it is plain (no quote, escape or expansion). */
  word(text: string | null): void {
    this.named = false;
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
    else if (text === "[[") this.test = true;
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
    else if ((c === "<" || c === ">") && cmd[i + 1] === "(" && !words.reading())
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
