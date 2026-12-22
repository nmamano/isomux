/**
 * Bash syntax for the safety policy: shell words, heredocs, substitutions,
 * braces, the command parser, wrappers and the command each word list runs,
 * and the per-line evaluation memo.
 */

import { printfOutput } from "./shell-printf.ts";
import { longReadings } from "./getopt.ts";
import {
  COMMAND_KEYWORDS,
  programName,
  SHELL_COMMANDS,
  SHELL_SPEC,
  WRAPPERS,
  type WrapperSpec,
} from "./shell-wrappers.ts";
import { type SedHole } from "./sed-script.ts";
import { READ_ONLY_PROGRAMS } from "./safety-policy-read-only.ts";
import type { MountKind } from "./safety-policy-mounts.ts";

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
 * heredoc body that still runs. `matchClose` lives with the command parser
 * below; the two share the same idea of where a `$( … )` ends.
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
      // and ${N:=w} sets a name; the scan goes on inside it, for a $( ) or
      // another reference in an operator word.
      const reference = referenceAt(text, i);
      if (
        reference &&
        (PROMPT_REFERENCE.test(reference) || assignsDefault(reference))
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

/** A shell glob segment (`*`, `?`, `[...]`) as an anchored regex. */
export function segmentPattern(segment: string): RegExp {
  let source = "";
  for (let i = 0; i < segment.length; i++) {
    const c = segment[i];
    if (c === "*") source += ".*";
    else if (c === "?") source += ".";
    else if (c === "[" && segment.indexOf("]", i + 2) !== -1) {
      const close = segment.indexOf("]", i + 2);
      const body = segment.slice(i + 1, close).replace(/\\/g, "\\\\");
      source += `[${body.replace(/^[!^]/, "^")}]`;
      i = close;
    } else source += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  try {
    return new RegExp(`^${source}$`);
  } catch {
    return /^.*$/; // a malformed class: assume it can match anything
  }
}

/** One shell word, plus whether any of it arrived inside quotes.
 *
 *  `redirect` marks the target of an input redirection (`< file`), which is a
 *  file the command READS but never a positional operand. Only produced when a
 *  caller opts in (see parseCommands' `keepInputTargets`); the process-kill
 *  guard has no use for it and keeps the default. */
export type ShellWord = {
  text: string;
  quoted: boolean;
  /** `string`: a here-string or heredoc body (stdin data, or a shell's
   *  script), or the literal text piped into the command (parseCommands). */
  redirect?: "input" | "output" | "string";
  /** The string word that is the command's stdin: its last fd-0 here-string
   *  or heredoc, else the piped text when no fd-0 redirect replaces it
   *  (xargs reads it, task 071e809f). */
  stdin?: true;
  dynamic?: boolean;
  /** The word as written, with its quotes and substitution bodies. */
  raw?: string;
  /** Where raw sits in the text the parse read: [start, end) offsets
   *  (task fbfeac7f). */
  span?: [number, number];
  /** A `<dest>/**` target of a tree copy, move or link (the command named)
   *  that makes the destination the copy only when it is not an existing
   *  directory: checked unless it is one, and the line cannot remove or
   *  rename it first (task ef364f13). */
  newTreeBy?: string;
  /** With newTreeBy: the command replaces a link to a directory (ln -n), so
   *  only a real directory counts as existing. */
  replacesLink?: true;
  /** A write target the hook made from a word whose name it does not know,
   *  as a refusal names it: `~/<"$f">` for a copy of "$f" into ~. Or the
   *  selector as written, for the - it can match (attributeSelector). */
  shown?: string;
  /** A write target that may be any path because of one option or mode
   *  (task 62ca8f2b): the refusal names it and tells how to write below a
   *  known folder instead. */
  anyPath?: { option: string; fix: string };
  /** A word an unlisted program may write (task 024ad5ad): a relative one
   *  under a folder the check does not know passes unless it names a
   *  .isomux segment, and an unknown part is read by the known text around
   *  it (checkTarget). */
  possible?: "word" | "part";
  /** With possible: the word comes where its program's options have ended
   *  for certain. */
  ended?: true;
  /** With possible: the value of an option its program writes to (task
   *  84e05fad), so an unknown start is any path, not a name in the
   *  folder. */
  written?: true;
  /** With possible: the word is a mount option's value (task a28a1539),
   *  read as these kinds: each host path it names after expansion is a
   *  write target with the folder rule (mountTargets). */
  mount?: MountKind[];
  /**
   * Each `$` bash expands (in bare text or in "..."), as its offset in text,
   * and whether it was inside quotes. A `$` from '...', $'...' or \$ is none.
   * end: for a bare $NAME, the offset where the name ends; a quote or an
   * escape can end it where the text does not show it ("$C"t, $C\t).
   */
  refs?: { at: number; quoted: boolean; end?: number }[];
  /** The offset in text where each quoted part starts, empty ones too. */
  quotedAt?: number[];
  /**
   * The ranges of text that stand for a value the hook does not know, each
   * one character long. Only a sed script word has them (sedHoledWord).
   */
  holes?: SedHole[];
  /**
   * Each command substitution ($(...) or `...`, not $((...))), as its offset
   * in text, and whether it was inside double quotes.
   */
  outputAt?: { at: number; quoted: boolean }[];
  /** The word is in a backtick body: bash removes a backslash before a
   *  backslash, a backtick or $ there before it parses the body (task
   *  974db8ae). */
  backquoted?: true;
};

/** Optional control-flow view; other policy checks keep their flat command
 *  list. `arithmetic` holds the arithmetic bodies on the command
 *  (spanSubstitutions): they assign names (collectVariables). */
export type ShellSyntax =
  | {
      words: ShellWord[];
      substitutions: ShellSyntax[][];
      arithmetic?: string[];
    }
  | { operator: string };

/**
 * A resolved command: the program being run, and the words after it.
 * `wrapper` marks a wrapper listed for its own payloads and writes (the
 * command it runs is listed too). `cwd` holds the directory changes its
 * wrappers make before it runs, in order.
 */
export type EffectiveCommand = {
  name: string;
  args: ShellWord[];
  wrapper?: true;
  cwd?: CwdStep[];
  /** Run as a coproc. */
  coproc?: true;
  /** Run outside this shell: a coproc, or by a wrapper program (env,
   *  timeout, sudo); builtin and command run the shell's own builtins. */
  child?: true;
  /** The words before the name that a wrapper takes for certain as the
   *  value of an option that takes the next word (WrapperParse.held). */
  held?: ShellWord[];
  /** A wrapper before it reads stdin first (sudo -S). */
  stdinRead?: true;
  /** The folder of a name word with a `/` (`./cat`, `/usr/bin/cat`), as
   *  written before its last `/`; the read list holds only a system folder
   *  (task 024ad5ad). */
  folder?: string;
  /** The name word as the parse gave it (task 024ad5ad). */
  written?: string;
  /** The name word, when it holds an expansion: a value the hook may not
   *  know makes the command any command (task 52b95e34). */
  named?: ShellWord;
  /** The shell whose data word ($0 or a positional parameter) it starts
   *  at ("$@"): it runs where the shell's line runs it (task 52b95e34). */
  dataOf?: { name: string; args: ShellWord[] };
  /** rsync: each RSYNC_RSH value the line gives it (task 33781106). */
  remoteShell?: string[];
  /** A command a function of the line may start at a word after the
   *  call's name: read for what the check knows of the program, not as a
   *  program that may write; the call itself is (task d6c358b2). */
  call?: true;
};

/** A wrapper's directory change: a directory word, a user's home, or unknown. */
type CwdStep = ShellWord | "home" | "unknown";

/**
 * Results shared by the checks of one checkBashSafety call. Each check parses
 * and resolves the line itself, so without this one call parses it about 25
 * times. The memoized functions read only their string and flags: a function
 * that starts to read another input (cwd, shell, home, env) adds it to the
 * key or leaves the memo. Callers must not change a cached result.
 */
type EvaluationMemo = {
  /** Indexed by keepInputTargets + 2 * keepOutputTargets. */
  parses: Map<string, ShellWord[][]>[];
  lines: Map<string, string[]>;
  /** Indexed by keepInputTargets. */
  commands: Map<string, EffectiveCommand[]>[];
  /** lineVariables, by line. */
  variables: Map<string, Variables>;
  /** commandCandidates, by the words of the list: callers pass new arrays of
   *  the same words. Under each first word, the lists that start with it. */
  candidates: WeakMap<
    ShellWord,
    { words: ShellWord[]; found: EffectiveCommand[] }[]
  >;
  /** linePayloads, by line. */
  linePayloads: Map<string, LinePayloads>;
  /** Set when a word list's walk passed WRAPPER_STEP_CAP or
   *  CANDIDATE_WORD_CAP (commandCandidates). */
  pastWalkCap: boolean;
  /** The payloads and payload text the line has left (spendPayload). */
  payloads: FindBudget;
  /** The words of the line's calls of its own functions and its array
   *  elements, each to the name it is called by (lineCalls). */
  calls?: WeakMap<ShellWord, string>;
  /** The names the line may define as functions (lineFunctions). */
  functions?: Set<string> | "any";
};
export let memo: EvaluationMemo | null = null;

// A function's name as bash 5.2 takes it, written with \ escapes.
const FUNCTION_NAME = String.raw`((?:[^\s;&|()<>'"\`$=\\]|\\.)+)`;
const DEFINITIONS = [
  new RegExp(
    String.raw`(?:^|[\s;&|(){}!])${FUNCTION_NAME}[ \t]*\([ \t]*\)`,
    "g",
  ),
  new RegExp(String.raw`(?:^|[\s;&|(){}!])function[ \t]+${FUNCTION_NAME}`, "g"),
  // A function a child bash imports from its environment.
  /BASH_FUNC_([^\s=%(]+)(?:%%|\(\))=/g,
];
// A definition whose name holds an expansion: $N() or function $N.
const UNKNOWN_DEFINITION =
  /(?:\$\{?[\w@*#?!-][^\s;&|()<>'"$]*[ \t]*\([ \t]*\)|(?:^|[\s;&|(){}!])function[ \t]+[^\s;&|()<>]*[$`])/;

/**
 * The names a command may define as functions (task d6c358b2): NAME() and
 * function NAME, in the line as written and in the text of each word it
 * parses to (an eval or bash -c payload, a $'...' word), and
 * BASH_FUNC_NAME%%= in a child's environment. An over-read: text that only
 * looks like a definition adds a name. "any": a definition whose name the
 * hook cannot read, so any command may be a function.
 */
export function lineFunctions(command: string): Set<string> | "any" {
  const names = new Set<string>();
  // A word's text gains a ( only from $'...'.
  if (!/\(|function|BASH_FUNC_|\$'/.test(command)) return names;
  const texts = [
    command,
    ...parseCommands(command).flatMap((words) =>
      words.map((word) => word.text),
    ),
  ];
  for (const text of texts) {
    if (!/\(|function|BASH_FUNC_/.test(text)) continue;
    if (UNKNOWN_DEFINITION.test(text)) return "any";
    for (const pattern of DEFINITIONS)
      for (const match of text.matchAll(pattern))
        names.add(match[1].replace(/\\(.)/g, "$1"));
  }
  return names;
}

/** Whether a name word, as written, may call a function of the line
 *  (lineFunctions). */
export function lineFunction(written: string): boolean {
  const functions = memo?.functions;
  return functions === "any" || Boolean(functions?.has(written));
}

/**
 * Where set's operands, the positional parameters it gives, start in its
 * words (task ad6eac41): after `--` or `-`, at the first word that is no
 * option, or at the first word with an expansion, which can be `--`. Each
 * o of an option word takes the next word as an option name when that word
 * exists, has no expansion and starts with neither - nor +. args.length:
 * no operands.
 */
export function setOperands(args: ShellWord[]): number {
  const known = (word: ShellWord) =>
    !word.dynamic && !word.refs?.length && !word.outputAt?.length;
  let names = 0;
  for (let k = 0; k < args.length; k++) {
    const word = args[k];
    if (word.redirect) continue;
    if (!known(word)) return k;
    const text = word.text;
    if (names > 0 && !/^[-+]/.test(text)) {
      names--;
      continue;
    }
    names = 0;
    if (text === "--" || text === "-") return k + 1;
    if (!/^[-+]/.test(text)) return k;
    names = text.split("o").length - 1;
  }
  return args.length;
}

/** Whether a command is a call of a function the line defines, or an
 *  array's elements (lineCalls): it runs no program of its own. */
export function callOnLine(command: EffectiveCommand): boolean {
  const calls = memo?.calls;
  return Boolean(
    calls &&
    command.args.length &&
    command.args.every((word) => calls.get(word) === command.name),
  );
}

/** checkBashSafety's memo for one call, restored when it returns. */
export function setEvaluationMemo(next: EvaluationMemo | null): void {
  memo = next;
}

export function memoized<T>(
  map: Map<string, T>,
  key: string,
  compute: () => T,
): T {
  let value = map.get(key);
  if (value === undefined) {
    value = compute();
    map.set(key, value);
  }
  return value;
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
function matchClose(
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
const NESTING_CAP = 100;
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

  /** A word: its text when it is plain (no quote, escape or expansion). */
  word(text: string | null): void {
    this.named = false;
    if (this.target) {
      this.target = false;
      return;
    }
    if (this.test) {
      if (text === "]]") this.test = false;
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
    } else if (c === ";" || c === "&" || c === "|") {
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
function backtickBody(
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
function arithmeticEnd(cmd: string, open: number): number {
  if (cmd[open] !== "(" || cmd[open + 1] !== "(") return -1;
  const inner = matchClose(cmd, open + 1, "word");
  return cmd[inner + 1] === ")" ? inner + 1 : -1;
}

/**
 * The $(( )) or $[ ] that starts with the $ at `at`: the index of its last
 * character and its body, or null when there is none.
 */
function arithmeticExpansion(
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
function decodeAnsiC(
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

/** Moves the word spans of a nested parse (its substitutions too) by
 *  offset, into the text that holds it; null removes them. backquoted
 *  marks the words of a backtick body. A rewrite checks that the line at
 *  a span holds the word as written, so a wrong span gives no fix. */
function placeWords(
  nodes: ShellSyntax[],
  offset: number | null,
  backquoted = false,
): void {
  for (const node of nodes) {
    if (!("words" in node)) continue;
    for (const word of node.words) {
      if (backquoted) word.backquoted = true;
      if (!word.span) continue;
      if (offset === null) delete word.span;
      else word.span = [word.span[0] + offset, word.span[1] + offset];
    }
    for (const nested of node.substitutions)
      placeWords(nested, offset, backquoted);
  }
}

/**
 * Parse a command line into the words of each command it runs, honoring quotes.
 *
 * Quoting is the whole point: a separator inside quotes is DATA, so
 * `echo "prose; pkill -f bun"` must stay one `echo` with one argument, while
 * `bash -c 'pkill -f bun'` really does execute pkill. Deleting quote characters
 * globally cannot tell those apart, so instead quoted spans are consumed into a
 * single word and only `bash -c`-style payloads are re-parsed (by the caller,
 * which knows it is looking at an interpreter).
 *
 * Command substitutions are parsed as commands in their own right - they run.
 * Inside single quotes they don't, which falls out of consuming those spans
 * whole. The substitution leaves a `$()` placeholder in the surrounding word so
 * it still reads as "not a literal PID".
 */
export function parseCommands(
  cmd: string,
  keepInputTargets = false,
  keepOutputTargets = false,
  syntax?: ShellSyntax[],
): ShellWord[][] {
  // A guard only: each nested parse sits in a span matchClose has already
  // matched to its full depth, and it throws first. Backticks, which skip
  // matchClose, double their escapes per level.
  if (parseDepth >= NESTING_CAP) throw new TooDeep();
  parseDepth++;
  try {
    // A syntax call fills the caller's array, so it always parses.
    if (!memo || syntax)
      return parseUncached(cmd, keepInputTargets, keepOutputTargets, syntax);
    return memoized(
      memo.parses[Number(keepInputTargets) + 2 * Number(keepOutputTargets)],
      cmd,
      () => parseUncached(cmd, keepInputTargets, keepOutputTargets),
    );
  } finally {
    parseDepth--;
  }
}
let parseDepth = 0;

function parseUncached(
  cmd: string,
  keepInputTargets: boolean,
  keepOutputTargets: boolean,
  syntax?: ShellSyntax[],
): ShellWord[][] {
  const commands: ShellWord[][] = [];
  let words: ShellWord[] = [];
  let cur = "";
  let curQuoted = false;
  let curDynamic = false;
  let curRefs: { at: number; quoted: boolean }[] = [];
  let curQuotedAt: number[] = [];
  let curOutputAt: { at: number; quoted: boolean }[] = [];
  let substitutions: ShellSyntax[][] = [];
  let arithmetic: string[] = [];
  let dropWord = false; // set after a redirection operator: its target is noise
  let keepAsRedirect: false | "input" | "output" | "string" | "dup" = false;
  // The text the previous command of a pipeline writes (pipedText).
  let pipeInto: ShellWord | null = null;
  // The command's own fd-0 redirect, last one wins: the here-string word,
  // "other" for a file, a descriptor or a heredoc not read, or null.
  let stdinSource: ShellWord | "other" | null = null;
  let stdinPending = false;
  let lastWords: ShellWord[] = [];
  // The output of each open { } or ( ) group (groupOutput): what each
  // command whose output is the group's own writes, where the check reads
  // it. closedGroup: the group the last command closed, if a pipe follows.
  const groups: GroupPiece[][] = [];
  let closedGroup: GroupPiece[] | null = null;
  // Whether the last command gave its group a piece: a pipe after it takes
  // that output instead.
  let recorded = false;
  const closeGroup = () => {
    const pieces = groups.pop();
    closedGroup = null;
    if (!pieces) return;
    groups.at(-1)?.push(...pieces);
    closedGroup = pieces;
  };
  let wordStart = -1;
  let i = 0;
  const mark = () => {
    if (wordStart < 0) wordStart = i;
  };

  const endWord = () => {
    const raw = wordStart < 0 ? cur : cmd.slice(wordStart, i);
    const span: [number, number] | null = wordStart < 0 ? null : [wordStart, i];
    wordStart = -1;
    // An explicit empty word (`''`, `""`) is still an argument: `git -C ''`
    // gives -C its value rather than the next word.
    if (!cur && !curQuoted) return;
    const expansion = {
      ...(curRefs.length ? { refs: curRefs } : {}),
      ...(curQuotedAt.length ? { quotedAt: curQuotedAt } : {}),
      ...(curOutputAt.length ? { outputAt: curOutputAt } : {}),
    };
    if (!dropWord)
      words.push({
        text: cur,
        quoted: curQuoted,
        dynamic: curDynamic,
        raw,
        ...(span ? { span } : {}),
        ...expansion,
      });
    else if (
      keepAsRedirect &&
      // `>&WORD` duplicates a descriptor when WORD is a number or `-`, and
      // otherwise writes the file WORD, as `&>` does.
      !(keepAsRedirect === "dup" && !curQuoted && /^(?:\d+-?|-)$/.test(cur))
    ) {
      const word: ShellWord = {
        text: cur,
        quoted: curQuoted,
        dynamic: curDynamic,
        redirect: keepAsRedirect === "dup" ? "output" : keepAsRedirect,
        raw,
        ...expansion,
      };
      words.push(word);
      if (stdinPending && keepAsRedirect === "string") stdinSource = word;
    }
    stdinPending = false;
    dropWord = false;
    keepAsRedirect = false;
    cur = "";
    curQuoted = false;
    curDynamic = false;
    curRefs = [];
    curQuotedAt = [];
    curOutputAt = [];
  };
  const endCommand = () => {
    endWord();
    // The pipe is stdin unless an fd-0 redirect of the command replaces it.
    if (pipeInto !== null && words.length) {
      // cat passes on the word that was its own stdin.
      const piped: ShellWord = { ...pipeInto };
      delete piped.stdin;
      if (stdinSource === null) piped.stdin = true;
      words.push(piped);
    }
    if (stdinSource !== null && stdinSource !== "other") {
      const at = words.indexOf(stdinSource);
      if (at !== -1) words[at] = { ...stdinSource, stdin: true };
    }
    stdinSource = null;
    stdinPending = false;
    pipeInto = null;
    lastWords = words;
    recorded = false;
    if (words.length) {
      const opens = !words[0].quoted && words[0].text === "{";
      const body = opens ? words.slice(1) : words;
      if (opens) groups.push([]);
      if (body.length && !body[0].quoted && body[0].text === "}") closeGroup();
      else if (body.length) {
        closedGroup = null;
        const piece = groupPiece(body);
        if (piece && groups.length) {
          groups.at(-1)!.push(piece);
          recorded = true;
        }
      }
    }
    if (words.length) commands.push(words);
    if (words.length || substitutions.length || arithmetic.length)
      syntax?.push({
        words,
        substitutions,
        ...(arithmetic.length ? { arithmetic } : {}),
      });
    words = [];
    substitutions = [];
    arithmetic = [];
  };
  // A span that is not a command line (spanSubstitutions): its command
  // substitutions run, and its arithmetic may assign names.
  // Its words have no place in cmd: a refusal cannot rewrite them.
  const parseSpan = (text: string, isArithmetic: boolean, quoted = false) => {
    const span = spanSubstitutions(text, isArithmetic, quoted);
    for (const body of span.commands) {
      const nested: ShellSyntax[] = [];
      commands.push(
        ...parseCommands(
          body,
          keepInputTargets,
          keepOutputTargets,
          syntax ? nested : undefined,
        ),
      );
      if (syntax) {
        placeWords(nested, null);
        substitutions.push(nested);
      }
    }
    arithmetic.push(...span.arithmetic);
  };
  // A command line in cmd from start to end ($( ), <( ), >( ) or a
  // backtick body): its commands run. With syntax, its word spans are
  // offsets in cmd, so a refusal can rewrite a word in it (task 974db8ae).
  // A backtick body bash reads with backslashes removed (backtickBody)
  // comes as text: its words have no place in cmd.
  const parseBody = (
    start: number,
    end: number,
    backquoted = false,
    text = cmd.slice(start, end),
  ) => {
    const nested: ShellSyntax[] = [];
    commands.push(
      ...parseCommands(
        text,
        keepInputTargets,
        keepOutputTargets,
        syntax ? nested : undefined,
      ),
    );
    if (!syntax) return;
    const placed = text === cmd.slice(start, end);
    placeWords(nested, placed ? start : null, backquoted);
    substitutions.push(nested);
  };

  while (i < cmd.length) {
    const ch = cmd[i];
    // A line continuation before a word is not part of it.
    const continuation = ch === "\\" && cmd[i + 1] === "\n";
    if (
      !" \t;|&\n()<>".includes(ch) &&
      !(syntax && ch === "#" && !cur) &&
      !continuation
    )
      mark();

    // $(( )) and $[ ] give a number: only the substitutions in them run.
    const expansion = arithmeticExpansion(cmd, i);
    if (expansion) {
      parseSpan(expansion.body, true);
      curDynamic = true;
      cur += "$()";
      i = expansion.end + 1;
      continue;
    }
    if (ch === "$" && cmd[i + 1] === "(") {
      const end = matchClose(cmd, i + 1, "command");
      parseBody(i + 2, end);
      curDynamic = true;
      curOutputAt.push({ at: cur.length, quoted: false });
      cur += "$()";
      i = end + 1;
      continue;
    }
    if (ch === "`") {
      const { end: stop, body } = backtickBody(cmd, i, false);
      parseBody(i + 1, stop, true, body);
      curDynamic = true;
      curOutputAt.push({ at: cur.length, quoted: false });
      cur += "``";
      i = stop + 1;
      continue;
    }
    if (ch === "$" && cmd[i + 1] === "'") {
      // ANSI-C quoting: `$'--hard'` is the word `--hard`. Nothing inside runs.
      const { text, end } = decodeAnsiC(cmd, i + 2);
      curQuotedAt.push(cur.length);
      cur += text;
      curQuoted = true;
      i = end + 1;
      continue;
    }
    if (ch === "'") {
      // Single quotes are literal all the way to the closing quote.
      const end = cmd.indexOf("'", i + 1);
      const stop = end === -1 ? cmd.length : end;
      curQuotedAt.push(cur.length);
      cur += cmd.slice(i + 1, stop);
      curQuoted = true;
      i = stop + 1;
      continue;
    }
    if (ch === '"') {
      // Double quotes keep substitutions live, so walk them rather than slice.
      curQuoted = true;
      curQuotedAt.push(cur.length);
      i++;
      while (i < cmd.length && cmd[i] !== '"') {
        // In double quotes a backslash escapes only $ ` " \ and a newline
        // (which it removes); before any other character it stays.
        if (cmd[i] === "\\") {
          const next = cmd[i + 1];
          if (next !== undefined && '$`"\\\n'.includes(next)) {
            if (next !== "\n") cur += next;
            i += 2;
          } else {
            cur += "\\";
            i++;
          }
          continue;
        }
        const quotedExpansion = arithmeticExpansion(cmd, i);
        if (quotedExpansion) {
          parseSpan(quotedExpansion.body, true, true);
          curDynamic = true;
          cur += "$()";
          i = quotedExpansion.end + 1;
          continue;
        }
        if (cmd[i] === "$" && cmd[i + 1] === "(") {
          const end = matchClose(cmd, i + 1, "command");
          parseBody(i + 2, end);
          curDynamic = true;
          curOutputAt.push({ at: cur.length, quoted: true });
          cur += "$()";
          i = end + 1;
          continue;
        }
        if (cmd[i] === "`") {
          const { end: stop, body } = backtickBody(cmd, i, true);
          parseBody(i + 1, stop, true, body);
          curDynamic = true;
          curOutputAt.push({ at: cur.length, quoted: true });
          cur += "``";
          i = stop + 1;
          continue;
        }
        if (cmd[i] === "$") {
          curDynamic = true;
          curRefs.push(bareReference(cmd, i, cur.length, true));
        }
        cur += cmd[i];
        i++;
      }
      i++;
      continue;
    }
    if (ch === "\\") {
      // An escape only protects the next character; `p\kill` runs pkill.
      if (i + 1 < cmd.length && cmd[i + 1] !== "\n") cur += cmd[i + 1];
      i += 2;
      continue;
    }
    if ((ch === "<" || ch === ">") && cmd[i + 1] === "(" && !cur) {
      // Process substitution: the command runs, and the word is the
      // /dev/fd path bash gives it.
      const end = matchClose(cmd, i + 1, "command");
      parseBody(i + 2, end);
      if (wordStart < 0) wordStart = i;
      cur += "/dev/fd/63";
      i = end + 1;
      continue;
    }
    if (ch === ">" || ch === "<") {
      // Skip the operator (`>`, `>>`, `2>&1`, `&>`) and drop its target.
      // A lone `<` is the exception a reader check cares about: its target is a
      // file being read. `<<` / `<<<` are heredoc and here-string, whose bodies
      // are DATA (`cat <<< '.env'` reads no file), and `<&3` names a descriptor.
      // An unquoted number written against the operator (`2>`, `3<`) is the
      // descriptor too, not an operand: `cp a b 2>/dev/null` copies to `b`.
      // The descriptor the operator opens: 0 for < and 1 for > when none
      // is written.
      const descriptor =
        !curQuoted &&
        !dropWord &&
        /^(?:\d+|\{[A-Za-z_][A-Za-z0-9_]*\})$/.test(cur)
          ? cur
          : ch === "<"
            ? "0"
            : "1";
      if (/^\d+$/.test(cur) && !curQuoted && !dropWord) cur = "";
      endWord();
      // Consume the whole run of the operator character first, so `<<<` is one
      // here-string operator rather than three input redirections.
      let run = 0;
      while (i < cmd.length && cmd[i] === ch) {
        run++;
        i++;
      }
      // `<>` opens its file to read and write; `>|` writes as `>` does.
      const readWrite = ch === "<" && run === 1 && cmd[i] === ">";
      if (readWrite || (ch === ">" && cmd[i] === "|")) i++;
      let toDescriptor = false;
      while (i < cmd.length && (cmd[i] === ">" || cmd[i] === "&")) {
        toDescriptor = true;
        i++;
      }
      // The command's stdin (ShellWord.stdin): a here-string on fd 0 is the
      // next word; any other redirect of fd 0 is not text the hook reads.
      if (/^0+$/.test(descriptor)) {
        if (ch === "<" && run === 3 && !readWrite && !toDescriptor)
          stdinPending = true;
        else stdinSource = "other";
      }
      dropWord = true;
      keepAsRedirect = readWrite
        ? keepOutputTargets
          ? "output"
          : keepInputTargets
            ? "input"
            : false
        : ch === "<" && run === 3
          ? "string"
          : keepInputTargets && ch === "<" && run === 1 && !toDescriptor
            ? "input"
            : keepOutputTargets && ch === ">"
              ? toDescriptor
                ? "dup"
                : "output"
              : false;
      continue;
    }
    if (ch === ";" || ch === "|" || ch === "&" || ch === "\n") {
      // &> and &>> redirect both descriptors; their ampersand is not a job.
      if (ch === "&" && cmd[i + 1] === ">") {
        i++;
        continue;
      }
      endCommand();
      const paired = (ch === "&" || ch === "|") && cmd[i + 1] === ch;
      const pipeBoth = ch === "|" && cmd[i + 1] === "&";
      // After a group, a loop or an `if`, lastWords is empty or the closing
      // keyword alone, so the pipe gives no text: what the group writes is
      // all of its commands' output.
      if (ch === "|" && !paired) {
        // The command's output goes into the pipe, not to its group.
        if (recorded) groups.at(-1)?.pop();
        pipeInto = closedGroup
          ? groupOutput(closedGroup)
          : pipedText(lastWords);
      }
      if (ch !== "|" || paired) closedGroup = null;
      syntax?.push({ operator: pipeBoth ? "|&" : paired ? ch + ch : ch });
      i += paired || pipeBoth ? 2 : 1;
      continue;
    }
    // An extglob group (@(a|b), !(x), +( *( ?( ) is part of its word. A
    // lone ! before ( is the negation of a subshell.
    // A substitution in the group runs. An unclosed group is not one.
    // After a command's name, !( opens a group too: bash refuses it
    // without extglob, so it runs no subshell (task fbfeac7f). Keywords,
    // `time` and its options, and assignments come before a name: there
    // `!(` negates a subshell (`time !(…)`, `if !(…)`).
    let named = false;
    let afterTime = false;
    for (const word of words) {
      const text = word.quoted ? null : word.text;
      if (text !== null && COMMAND_KEYWORDS.includes(text)) afterTime = false;
      else if (text === "time") afterTime = true;
      else if (afterTime && text?.startsWith("-")) continue;
      else if (text !== null && ASSIGNMENT.test(text)) afterTime = false;
      else {
        named = true;
        break;
      }
    }
    const groupEnd =
      ch === "(" &&
      /[@!+*?]$/.test(cur) &&
      (cur !== "!" || (named && !curQuoted))
        ? matchClose(cmd, i, "word")
        : cmd.length;
    if (groupEnd < cmd.length) {
      const end = groupEnd;
      parseSpan(cmd.slice(i + 1, end), false);
      curDynamic = true;
      cur += cmd.slice(i, end + 1);
      i = end + 1;
      continue;
    }
    // A bare (( )) where a command starts is arithmetic, as the head of
    // `for (( ; ; ))` is. `time` is a reserved word too.
    if (
      ch === "(" &&
      !cur &&
      !curQuoted &&
      !dropWord &&
      words.every(
        (word) =>
          !word.quoted &&
          (COMMAND_KEYWORDS.includes(word.text) ||
            word.text === "for" ||
            word.text === "time"),
      )
    ) {
      const end = arithmeticEnd(cmd, i);
      if (end !== -1) {
        parseSpan(cmd.slice(i + 2, end - 1), true);
        i = end + 1;
        continue;
      }
    }
    if (ch === "(" || ch === ")") {
      endCommand();
      if (ch === "(") groups.push([]);
      else closeGroup();
      syntax?.push({ operator: ch });
      i++;
      continue;
    }
    if (ch === " " || ch === "\t") {
      endWord();
      i++;
      continue;
    }
    if (syntax && ch === "#" && !cur) {
      while (i < cmd.length && cmd[i] !== "\n") i++;
      continue;
    }
    if (ch === "$") {
      curRefs.push(bareReference(cmd, i, cur.length, false));
      // bash keeps ${...} one word, also with blanks or operators inside,
      // and runs the substitutions in its word (${x:-$(cmd)}).
      const end = cmd[i + 1] === "{" ? matchClose(cmd, i + 1, "word") : -1;
      if (end !== -1 && end < cmd.length) {
        parseSpan(cmd.slice(i + 2, end), false);
        curDynamic = true;
        cur += cmd.slice(i, end + 1);
        i = end + 1;
        continue;
      }
    }
    if ("$*?[]{}".includes(ch)) curDynamic = true;
    cur += ch;
    i++;
  }
  endCommand();
  return commands;
}

/** One option a wrapper's words hold, with the word that holds its value. */
type WrapperOption = { name: string; value?: ShellWord; at: number };

/** A wrapper's words before the command: its options, its operands, and
 *  each index of `args` where the command may start. `held`: the words it
 *  takes for certain as the value of an option that takes the next word;
 *  none when an option it does not know leaves two readings open. */
type WrapperParse = {
  options: WrapperOption[];
  operands: ShellWord[];
  starts: number[];
  held: ShellWord[];
  /** An option the grammar does not know left two readings open. */
  unsure?: true;
};

/** How one option word reads: the options it names, and its value. */
function readWrapperOption(
  text: string,
  spec: WrapperSpec,
): { names: string[]; value?: string; takesNext: boolean; unsure: boolean } {
  if (spec.numeric && /^-\d+$/.test(text))
    return { names: [text], takesNext: false, unsure: false };
  // A single-dash option of more than one letter (screen -Logfile, -ls).
  if (spec.whole?.flag?.includes(text))
    return { names: [text], takesNext: false, unsure: false };
  if (spec.whole?.value?.includes(text))
    return { names: [text], takesNext: true, unsure: false };
  if (text.startsWith("--")) {
    const eq = text.indexOf("=");
    const bare = text.slice(2, eq === -1 ? undefined : eq);
    const all = [...(spec.longValue ?? []), ...(spec.longFlag ?? [])];
    const readings =
      spec.prefixes === false
        ? all.includes(bare)
          ? [bare]
          : []
        : longReadings(bare, all);
    const names = readings.map((reading) => `--${reading}`);
    if (eq !== -1)
      return {
        names,
        value: text.slice(eq + 1),
        takesNext: false,
        unsure: false,
      };
    // Unknown: it may take the next word. Ambiguous: some readings do.
    const values = readings.filter((r) => spec.longValue?.includes(r));
    if (readings.length && values.length === readings.length)
      return { names, takesNext: true, unsure: false };
    return {
      names,
      takesNext: false,
      unsure: readings.length === 0 || values.length > 0,
    };
  }
  // A cluster: the first letter that takes a value takes the rest of the
  // word, or the next word.
  const names: string[] = [];
  for (let j = 1; j < text.length; j++) {
    const letter = text[j];
    const rest = text.slice(j + 1);
    if (spec.shortValue?.includes(letter)) {
      names.push(`-${letter}`);
      return rest
        ? { names, value: rest, takesNext: false, unsure: false }
        : { names, takesNext: true, unsure: false };
    }
    if (spec.shortOptional?.includes(letter)) {
      names.push(`-${letter}`);
      return {
        names,
        value: rest || undefined,
        takesNext: false,
        unsure: false,
      };
    }
    if (spec.shortFlag?.includes(letter)) {
      names.push(`-${letter}`);
      continue;
    }
    // An unknown letter may take the rest of the word, or the next word.
    return { names, takesNext: false, unsure: !rest };
  }
  return { names, takesNext: false, unsure: false };
}

/**
 * A wrapper's words before the command it runs. An option the grammar does
 * not know may take the next word or not, so the walk takes both readings:
 * the command may start in either place, and an operand count after an
 * unknown option cannot step over the real command
 * (`timeout --made-up 1 5 touch x`).
 */
function parseWrapper(
  spec: WrapperSpec,
  args: ShellWord[],
  permute: boolean,
  budget: WrapperBudget,
  offset: number,
): WrapperParse {
  // The wrapper's words are args[offset..]; positions are relative to it.
  const options: WrapperOption[] = [];
  const operands = new Set<ShellWord>();
  const starts = new Set<number>();
  const held = new Set<ShellWord>();
  let unsure = false;
  const seen = new Set<string>();
  const go = (from: number, left: number, endOfOptions: boolean) => {
    for (let i = from; i < args.length; i++) {
      if (--budget.left < 0) return;
      const key = `${i}:${left}:${endOfOptions}`;
      if (seen.has(key)) return;
      seen.add(key);
      const word = args[i];
      if (word.redirect) continue;
      const text = word.text;
      if (!endOfOptions && text === "--") {
        endOfOptions = true;
        continue;
      }
      const read =
        !endOfOptions && text.length > 1 && text.startsWith("-")
          ? readWrapperOption(text, spec)
          : null;
      const isOption =
        read !== null &&
        !(spec.unknownIsOperand && (read.unsure || !read.names.length));
      if (read && isOption) {
        const value =
          read.value !== undefined
            ? { ...word, text: read.value }
            : read.takesNext
              ? args[i + 1]
              : undefined;
        const at = (read.value !== undefined ? i : i + 1) - offset;
        for (const name of read.names) options.push({ name, value, at });
        if (read.unsure) unsure = true;
        else if (read.takesNext && i + 1 < args.length) held.add(args[i + 1]);
        if (read.unsure && i + 1 < args.length) {
          for (const name of read.names)
            options.push({ name, value: args[i + 1], at: i + 1 - offset });
          go(i + 2, left, endOfOptions);
        }
        if (read.takesNext) i++;
        continue;
      }
      if (spec.runs === false || left > 0) {
        operands.add(word);
        if (left > 0) left--;
        // Without permutation, options end at the first operand.
        if (spec.runs === false && !permute) endOfOptions = true;
        continue;
      }
      starts.add(i - offset);
      return;
    }
  };
  go(offset, spec.operands ?? 0, false);
  const parse = {
    options,
    operands: [...operands],
    starts: [...starts].sort((a, b) => a - b),
    held: unsure ? [] : [...held],
    ...(unsure ? { unsure: true as const } : {}),
  };
  if (options.some((option) => spec.noCommand?.includes(option.name)))
    parse.starts = [];
  return parse;
}

// su, script and sg read their options anywhere among their words.
const PERMUTING_WRAPPERS = ["su", "runuser", "script", "sg"];

/**
 * The steps the wrapper parses of one word list may take. An unknown option
 * leaves two readings open, and each wrapper then reads to the end of the
 * line, so a long chain of wrappers with unknown options costs the square of
 * its length in every check. Past the cap the line is refused
 * (checkBashCommand), as past the find budget.
 */
const WRAPPER_STEP_CAP = 4096;
type WrapperBudget = { left: number };

/**
 * The words the commands listed for one word list may hold in all, each
 * counted with the whole list. Each check reads each listed command's whole
 * word list (its args, and the words before its name), so a chain that lists
 * one command per link (`nice --q x` ..., `sh sh sh` ...) costs the number of
 * links times the line's length in every check, while each wrapper parse
 * stays short. Past the cap the line is refused, as past WRAPPER_STEP_CAP.
 */
const CANDIDATE_WORD_CAP = 32768;

/**
 * The words of the commands a function call may start at its arguments
 * (visit, task d6c358b2), counted on their own: a call with n literal
 * arguments starts up to n commands, n * n / 2 words in all. Past the cap
 * the line is refused, as past CANDIDATE_WORD_CAP.
 */
const CALL_WORD_CAP = 131072;

/**
 * parseWrapper with each program's exceptions. The wrapper's words are
 * args[offset..], so a caller need not copy the rest of a long line.
 */
export function wrapperParse(
  name: string,
  args: ShellWord[],
  budget: WrapperBudget = { left: WRAPPER_STEP_CAP },
  offset = 0,
): WrapperParse {
  // gdb runs a command only after --args.
  if (name === "gdb") {
    let at = -1;
    for (let k = offset; k < args.length && at === -1; k++)
      if (args[k].text === "--args" || args[k].text === "-args") at = k;
    return {
      options: [],
      operands: [],
      starts: at === -1 || at + 1 >= args.length ? [] : [at + 1 - offset],
      held: [],
    };
  }
  const shell = SHELL_COMMANDS.includes(name);
  const spec = shell ? SHELL_SPEC : WRAPPERS[name];
  if (!spec) return { options: [], operands: [], starts: [], held: [] };
  const parse = parseWrapper(
    spec,
    args,
    PERMUTING_WRAPPERS.includes(name),
    budget,
    offset,
  );
  // runuser -u USER runs a command, as a wrapper does.
  if (
    name === "runuser" &&
    parse.options.some((o) => o.name === "-u" || o.name === "--user")
  )
    return parseWrapper(
      { ...spec, runs: undefined },
      args,
      false,
      budget,
      offset,
    );
  return parse;
}

/** The directory changes a wrapper makes before its command runs. */
function wrapperCwd(name: string, parse: WrapperParse): CwdStep[] {
  const spec = WRAPPERS[name];
  if (!spec) return [];
  const has = (...names: string[]) =>
    parse.options.some((option) => names.includes(option.name));
  const steps: CwdStep[] = [];
  if (name === "chroot" && parse.operands[0] && !has("--skip-chdir"))
    steps.push(parse.operands[0]);
  if (name === "pkexec" && !has("--keep-cwd")) steps.push("unknown");
  // A service runs in the user's home (--user) or in / unless told
  // otherwise; --scope and --same-dir keep the caller's directory.
  if (
    name === "systemd-run" &&
    !has("--working-directory", "--scope", "-d", "--same-dir")
  )
    steps.push(has("--user") ? "home" : { text: "/", quoted: false, raw: "/" });
  if (
    has(...(spec.login ?? [])) ||
    ((name === "su" || name === "runuser") &&
      parse.operands.some((w) => w.text === "-"))
  )
    steps.push("unknown");
  for (const option of parse.options)
    if (spec.chdir?.includes(option.name))
      steps.push(option.value ?? "unknown");
  return steps;
}

/**
 * A `$` at cmd[i], at offset `at` in its word's text, with the end of the
 * name when a bare one follows it in cmd. bash removes a backslash-newline
 * before it reads the name, so `$C\<newline>t` names Ct.
 */
function bareReference(
  cmd: string,
  i: number,
  at: number,
  quoted: boolean,
): { at: number; quoted: boolean; end?: number } {
  let length = 0;
  for (let k = i + 1; k < cmd.length;) {
    if (cmd.startsWith("\\\n", k)) {
      k += 2;
      continue;
    }
    if (!(length ? /[A-Za-z0-9_]/ : /[A-Za-z_]/).test(cmd[k])) break;
    length++;
    k++;
  }
  return length ? { at, quoted, end: at + 1 + length } : { at, quoted };
}

/**
 * The text a pipeline's command writes, for the command after it (task
 * e2daebfa), as a string word: `cat` with a here-string or heredoc and no
 * file, `echo`, or `printf` of literal words (printfOutput). A shell that reads stdin runs it as its script. The
 * references in the words stay, so the line's values expand them
 * (withNamesExpanded); echo joins its words with one space, so each one is
 * read as quoted. null: output, a glob or $(( )), or echo -e with a
 * reference (it decodes after the expansion).
 */
export function pipedText(words: ShellWord[]): ShellWord | null {
  const first = words.findIndex(
    (word) => !word.redirect && !ASSIGNMENT.test(word.text),
  );
  if (first === -1) return null;
  const rest = words.slice(first + 1);
  if (words[first].text === "cat") {
    // cat prints its stdin: the string word marked as stdin (endCommand
    // marks it before the next command reads lastWords), not one a later
    // fd-0 redirect replaced.
    const input = rest.find((word) => word.stdin);
    if (
      !input ||
      rest.some(
        (word) =>
          word.redirect === "input" || (!word.redirect && word.text !== "-"),
      )
    )
      return null;
    return input;
  }
  if (words[first].text === "printf") {
    const args = rest.filter((word) => !word.redirect);
    if (
      args.some(
        (word) => word.dynamic || word.refs?.length || word.outputAt?.length,
      )
    )
      return null;
    const text = printfOutput(args.map((word) => word.text));
    return text === null
      ? null
      : { text, quoted: true, redirect: "string", raw: text };
  }
  if (words[first].text === "echo") {
    const args = rest.filter((word) => !word.redirect);
    let k = 0;
    let escapes = false;
    for (; k < args.length && /^-[neE]+$/.test(args[k].text); k++)
      for (const flag of args[k].text.slice(1))
        if (flag !== "n") escapes = flag === "e";
    const out = args.slice(k);
    if (out.some((w) => w.outputAt?.length || (w.dynamic && !w.refs?.length)))
      return null;
    const refs: { at: number; quoted: boolean; end?: number }[] = [];
    let offset = 0;
    for (const word of out) {
      for (const ref of word.refs ?? [])
        refs.push({
          at: ref.at + offset,
          quoted: true,
          ...(ref.end === undefined ? {} : { end: ref.end + offset }),
        });
      offset += word.text.length + 1;
    }
    if (refs.length && escapes) return null;
    const joined = out.map((word) => word.text).join(" ");
    const text = escapes ? decodeEchoEscapes(joined) : joined;
    return {
      text,
      quoted: true,
      redirect: "string",
      raw: text,
      ...(refs.length ? { dynamic: true, refs } : {}),
    };
  }
  return null;
}

/** What one command of a group writes, where the check reads it: the
 *  text, and whether it ends the line (echo with no -n, cat). */
type GroupPiece = { word: ShellWord; newline: boolean };

function groupPiece(words: ShellWord[]): GroupPiece | null {
  const word = pipedText(words);
  if (!word) return null;
  const name = words.find((w) => !w.redirect && !ASSIGNMENT.test(w.text))?.text;
  const args = words.filter((w) => !w.redirect).slice(1);
  let noNewline = name === "printf";
  if (name === "echo")
    for (const arg of args) {
      if (!/^-[neE]+$/.test(arg.text)) break;
      if (arg.text.includes("n")) noNewline = true;
    }
  return { word, newline: !noNewline };
}

/**
 * The text a { } or ( ) group writes into a pipe: the output of each of
 * its commands the check reads, in order (echo, printf, cat of stdin). The
 * output of any other command (crontab -l, cat FILE) is not read, as a
 * file is not. null: no such command.
 */
function groupOutput(pieces: GroupPiece[]): ShellWord | null {
  if (!pieces.length) return null;
  let text = "";
  const refs: { at: number; quoted: boolean; end?: number }[] = [];
  const outputAt: { at: number; quoted: boolean }[] = [];
  for (const { word, newline } of pieces) {
    for (const output of word.outputAt ?? [])
      outputAt.push({ ...output, at: output.at + text.length });
    for (const ref of word.refs ?? [])
      refs.push({
        at: ref.at + text.length,
        quoted: ref.quoted,
        ...(ref.end === undefined ? {} : { end: ref.end + text.length }),
      });
    text += word.text;
    if (newline && !text.endsWith("\n")) text += "\n";
  }
  return {
    text,
    quoted: true,
    redirect: "string",
    raw: text,
    ...(refs.length || outputAt.length ? { dynamic: true } : {}),
    ...(refs.length ? { refs } : {}),
    ...(outputAt.length ? { outputAt } : {}),
  };
}

/**
 * The text bash's `echo -e` prints for `text`: \a \b \e \E \f \n \r \t
 * \v \\, \0nnn (octal), \xHH, \uHHHH and \UHHHHHHHH; \c ends the output.
 */
function decodeEchoEscapes(text: string): string {
  const simple: Record<string, string> = {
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
  };
  let out = "";
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "\\" || i + 1 >= text.length) {
      out += text[i];
      continue;
    }
    const c = text[i + 1];
    if (c === "c") return out;
    if (simple[c] !== undefined) {
      out += simple[c];
      i++;
      continue;
    }
    const numeric =
      c === "0"
        ? /^[0-7]{0,3}/.exec(text.slice(i + 2))
        : c === "x"
          ? /^[0-9A-Fa-f]{1,2}/.exec(text.slice(i + 2))
          : c === "u"
            ? /^[0-9A-Fa-f]{1,4}/.exec(text.slice(i + 2))
            : c === "U"
              ? /^[0-9A-Fa-f]{1,8}/.exec(text.slice(i + 2))
              : null;
    if (numeric && (c === "0" || numeric[0])) {
      const code = parseInt(numeric[0] || "0", c === "0" ? 8 : 16);
      out += String.fromCodePoint(Math.min(code, 0x10ffff));
      i += 1 + numeric[0].length;
      continue;
    }
    out += text[i];
  }
  return out;
}

/**
 * The commands a word list may actually run, looking past flags and
 * wrappers (WRAPPERS). Usually one. A shell is listed and walked past:
 * commandPayloads reads its `-c` line, and a script operand after it is
 * listed too. A wrapper with payloads or writes of its own is listed with
 * `wrapper` set, before the command it runs. Where the wrapper's grammar
 * leaves the command's place open (an unknown option), each place is listed:
 * an extra candidate costs less than a missed command.
 */
export function commandCandidates(words: ShellWord[]): EffectiveCommand[] {
  if (!memo || words.length === 0) return uncachedCandidates(words);
  let lists = memo.candidates.get(words[0]);
  if (!lists) memo.candidates.set(words[0], (lists = []));
  const known = lists.find(
    (list) =>
      list.words.length === words.length &&
      list.words.every((word, i) => word === words[i]),
  );
  if (known) return known.found;
  const found = uncachedCandidates(words);
  lists.push({ words, found });
  return found;
}

function uncachedCandidates(words: ShellWord[]): EffectiveCommand[] {
  const found: EffectiveCommand[] = [];
  const budget: WrapperBudget = { left: WRAPPER_STEP_CAP };
  let wordsLeft = CANDIDATE_WORD_CAP;
  let callWordsLeft = CALL_WORD_CAP;
  // Past either cap the whole walk stops: the list is cut short, and the
  // line is refused (pastWalkCap).
  let cut = false;
  const visited = new Set<number>();
  type Context = {
    cwd: CwdStep[];
    coproc: boolean;
    child: boolean;
    held: ShellWord[];
    stdinRead: boolean;
    call?: true;
    dataOf?: { name: string; args: ShellWord[] };
  };
  const listed = (command: EffectiveCommand, context: Context) => {
    // A command started at a function call's argument costs its own words
    // (task d6c358b2): a call with many arguments starts one per word.
    if (context.call) callWordsLeft -= command.args.length + 1;
    else wordsLeft -= words.length;
    if (wordsLeft < 0 || callWordsLeft < 0) {
      cut = true;
      if (memo) memo.pastWalkCap = true;
      return;
    }
    // rsync's RSYNC_RSH from an assignment before its name: a prefix, or
    // env's, also in a find or xargs run (task 33781106).
    const before = words.slice(0, words.length - command.args.length - 1);
    const remoteShell =
      command.name === "rsync"
        ? before.flatMap((word) =>
            !word.redirect && word.text.startsWith("RSYNC_RSH=")
              ? [word.text.slice("RSYNC_RSH=".length)]
              : [],
          )
        : [];
    found.push({
      ...command,
      ...(remoteShell.length ? { remoteShell } : {}),
      ...(context.cwd.length ? { cwd: context.cwd } : {}),
      ...(context.coproc ? { coproc: true as const } : {}),
      ...(context.child ? { child: true as const } : {}),
      ...(context.held.length ? { held: context.held } : {}),
      ...(context.stdinRead ? { stdinRead: true as const } : {}),
      ...(context.call ? { call: true as const } : {}),
      ...(context.dataOf ? { dataOf: context.dataOf } : {}),
    });
  };
  // A command may start at each literal word from `from` that can name one
  // ("$@", "${@:2}"): a word the hook cannot read gives none.
  const visitLater = (from: number, context: Context) => {
    const starts: number[] = [];
    let cost = 0;
    for (let j = from; j < words.length; j++) {
      const later = words[j];
      if (
        !later.redirect &&
        !later.dynamic &&
        later.text &&
        !later.text.startsWith("-") &&
        !/[\s$`]/.test(later.text)
      ) {
        starts.push(j);
        // Each start that names a command lists the words after it.
        if (
          !ASSIGNMENT.test(later.text) &&
          !COMMAND_KEYWORDS.includes(later.text)
        )
          cost += words.length - j;
      }
    }
    // A list past the cap is cut before its quadratic walk.
    if (cost > callWordsLeft) {
      cut = true;
      if (memo) memo.pastWalkCap = true;
      return;
    }
    for (const j of starts) {
      if (cut) return;
      visit(j, { ...context, call: true });
    }
  };
  const visit = (from: number, context: Context) => {
    for (let i = from; i < words.length; i++) {
      if (cut) return;
      if (visited.has(i)) return;
      visited.add(i);
      const word = words[i];
      if (word.redirect) continue;
      const raw = word.text;
      if (raw === "--" || (raw.startsWith("-") && raw !== "-")) continue;
      if (ASSIGNMENT.test(raw)) continue; // VAR=value, VAR+=value, VAR[i]=value
      // The text after the last / outside a ${...} reference: ${c%/} is a
      // name, not a path.
      const slash = maskBracedReferences(word).lastIndexOf("/");
      const base = raw.slice(slash + 1);
      const folder = slash === -1 ? {} : { folder: raw.slice(0, slash) || "/" };
      if (!base) continue; // a bare directory prefix, e.g. `/usr/bin/ pkill`
      if (COMMAND_KEYWORDS.includes(base)) continue;
      // `function NAME {` and `coproc NAME {` name the body that follows.
      if (base === "function") {
        i++;
        continue;
      }
      if (base === "coproc") {
        if (words[i + 2]?.text === "{") i++;
        context = { ...context, coproc: true, child: true };
        continue;
      }
      const name = programName(base);
      const shell = SHELL_COMMANDS.includes(name);
      const spec = shell ? SHELL_SPEC : WRAPPERS[name];
      if (!spec && name !== "gdb") {
        const expands = Boolean(word.refs?.length || word.outputAt?.length);
        listed(
          {
            name,
            args: words.slice(i + 1),
            ...folder,
            written: raw,
            ...(expands ? { named: word } : {}),
          },
          context,
        );
        // A function of the line may run its arguments as a command
        // ("$@", shift; "$@", "${@:2}"), in this shell: a command may start
        // at each later word that can name one (task d6c358b2). So may a
        // later "$@" or eval "$1" with set's operands (task ad6eac41), the
        // file source runs with its parameters, and a command whose name
        // the hook cannot read: it can be any of them (task 52b95e34).
        const runsFrom =
          lineFunction(raw) || expands
            ? i + 1
            : name === "set"
              ? i + 1 + setOperands(words.slice(i + 1))
              : name === "source" || name === "."
                ? i + 2
                : words.length;
        visitLater(runsFrom, context);
        // A program the check has no model of may run a later shell name
        // with the words after it (`docker exec c sh -c …`, `xvfb-run env
        // sh -c …`): that call is read too (task 00dfd2b1). A program that
        // only reads prints the words.
        if (!READ_ONLY_PROGRAMS.has(name))
          for (let j = i + 1; j < words.length && !cut; j++) {
            const later = words[j];
            if (later.redirect || later.dynamic) continue;
            const slash = later.text.lastIndexOf("/");
            if (
              SHELL_COMMANDS.includes(programName(later.text.slice(slash + 1)))
            )
              visit(j, { ...context, child: true });
          }
        return;
      }
      if (shell) listed({ name, args: words.slice(i + 1) }, context);
      if (cut) return;
      const parse = wrapperParse(name, words, budget, i + 1);
      if (budget.left < 0) {
        cut = true;
        if (memo) memo.pastWalkCap = true;
        return;
      }
      const next: Context = {
        ...context,
        cwd: [...context.cwd, ...wrapperCwd(name, parse)],
        child: context.child || (name !== "builtin" && name !== "command"),
        held: [...context.held, ...parse.held],
        stdinRead:
          context.stdinRead ||
          (name === "sudo" &&
            parse.options.some(
              (option) => option.name === "-S" || option.name === "--stdin",
            )),
      };
      // Its payloads run where its command would (su -l -c).
      if (spec?.report)
        listed({ name, args: words.slice(i + 1), wrapper: true }, next);
      for (const start of parse.starts) visit(i + 1 + start, next);
      // A shell's line or script may run its $0 and parameters, the words
      // after its first operand, as a command ("$@", task 52b95e34).
      if (shell && parse.starts.length)
        visitLater(i + 2 + Math.min(...parse.starts), {
          ...next,
          dataOf: { name, args: words.slice(i + 1) },
        });
      return;
    }
  };
  visit(0, {
    cwd: [],
    coproc: false,
    child: false,
    held: [],
    stdinRead: false,
  });
  return found;
}

/** A command line a command runs, and the indices of the args that hold it. */
export type Payload = {
  text: string;
  at: number[];
  /** A line a runner runs from its words (task 00dfd2b1): tmux, ssh, at
   *  and their kin. Its words are no code words, so an unknown one stays
   *  refused as a word of the runner. */
  runner?: true;
  /** The folders the line runs in: the shell's, home, a folder word
   *  (tmux -c DIR) or one the check does not know. Default: the shell's. */
  folders?: readonly PayloadFolder[];
  /** The line is the whole text of args[at[0]] as written: a fixed line
   *  of the line goes back into that word (task 00dfd2b1). */
  whole?: true;
};

export type PayloadFolder = "shell" | "home" | "unknown" | ShellWord;

/** `trap LINE SIGNAL…` runs LINE; `trap - SIGNAL` and `trap SIGNAL` reset. */
export function trapPayload(args: ShellWord[]): Payload[] {
  const operands: number[] = [];
  let endOfOptions = false;
  args.forEach((word, i) => {
    if (word.redirect) return;
    if (!endOfOptions && word.text === "--") {
      endOfOptions = true;
      return;
    }
    if (!endOfOptions && operands.length === 0 && /^-[lp]+$/.test(word.text))
      return;
    operands.push(i);
  });
  if (operands.length < 2 || args[operands[0]].text === "-") return [];
  return [{ text: args[operands[0]].text, at: [operands[0]] }];
}

/**
 * A builtin's options as getopt reads them: a letter in `values` takes the
 * rest of its word, or the next word. The first operand or `--` ends them.
 */
export function builtinOptions(
  args: ShellWord[],
  values: string,
): {
  options: { letter: string; at: number; text: string }[];
  operands: number[];
} {
  const options: { letter: string; at: number; text: string }[] = [];
  const operands: number[] = [];
  let ended = false;
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (word.redirect) continue;
    if (ended || !/^-./.test(word.text)) {
      ended = true;
      operands.push(i);
      continue;
    }
    if (word.text === "--") {
      ended = true;
      continue;
    }
    for (let k = 1; k < word.text.length; k++) {
      const letter = word.text[k];
      if (!values.includes(letter)) continue;
      const rest = word.text.slice(k + 1);
      if (rest) options.push({ letter, at: i, text: rest });
      else if (args[i + 1]) {
        i++;
        options.push({ letter, at: i, text: args[i].text });
      }
      break;
    }
  }
  return { options, operands };
}
// ${NAME@P}, ${NAME[i]@P}; an indirect or special name is never known.
export const PROMPT_REFERENCE =
  /^\$\{(!?)([A-Za-z_][A-Za-z0-9_]*|[0-9]+|[@*#?$!-])(?:\[[^\]]*\])?@P\}$/;

/** calls: the lines a call of the line's own function may run from its
 *  arguments, each after the values the line gives (linePayloads). */
export type LinePayloads = {
  texts: string[];
  unknown: boolean;
  calls: string[];
};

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

/** ${N=w}, ${N:=w}, ${!N=w} and ${!N:=w}: a reference that sets a name. */
export function assignsDefault(reference: string): boolean {
  const rest = BRACED_REFERENCE.exec(reference)?.[1] ?? "";
  return DEFAULT_OPERATOR.exec(rest)?.[1] === "=";
}

/** The ${...} reference that starts at offset at of text, if one does. */
export function referenceAt(text: string, at: number): string | null {
  if (text[at] !== "$" || text[at + 1] !== "{") return null;
  const end = expansionEnd(text, at + 1, false);
  return end > at ? text.slice(at, end + 1) : null;
}

/** A declaration builtin's option words: those before its first operand
 *  or `--`. */
export function declarationOptions(args: ShellWord[]): string[] {
  const options: string[] = [];
  for (const word of args) {
    if (word.text === "--" || !/^[-+]./.test(word.text)) break;
    options.push(word.text);
  }
  return options;
}
export type FindBudget = { left: number; text: number };

/**
 * What a shell line may have put in each variable, so a write through `$D`
 * is checked like the path D holds. Scope is flat and assignments apply to
 * the whole line, so every value a name gets on the line counts: this fails
 * closed. `state` marks a name Isomux sets to a state path; `unresolvable`
 * one whose value the hook cannot follow (printf -v, a chain past the cap).
 * `unknown` marks a value the line gives that the hook does not compute
 * (read, command output, a positional parameter the line gives no known
 * value: linePositional): a write target through it
 * fails closed, and a quoted reference to it stays one word.
 * `untrackedUnknown` is set when the line holds a setter the hook does not
 * follow: then a name the line does not set may hold anything, too. A name
 * the line never sets otherwise holds what the office gave the shell, and
 * STATE_PATH_VARIABLES lists which of those are state paths.
 */
export type VariableValue = {
  text: string;
  raws: string[];
  /** A glob a for loop walks: the names it matches can start with -
   *  (leadingGlob). */
  glob?: true;
};
/** A word that gives a value: its text after NAME=, and the references bash
 *  expands in it (refs, offsets in text). */
export type ValueWord = {
  text: string;
  raw?: string;
  outputAt?: unknown[];
  refs?: { at: number; end?: number }[];
};
export type Variable = {
  values: VariableValue[];
  state: boolean;
  unresolvable: boolean;
  unknown?: boolean;
  /** Unknown only because eval or source may set the name: the values the
   *  line sets stay possible (withNamesExpanded). */
  evalMaySet?: boolean;
  /** A value the line gives is unknown through a reference bash expands
   *  (not one in '...'), command output or a setter the hook does not
   *  follow (linePayloads). */
  opaque?: boolean;
  /** eval or source may set the name. */
  evalTouched?: boolean;
};
export type Variables = Map<string, Variable> & {
  untrackedUnknown?: boolean;
  anyName?: boolean;
  /** A ${!N:=w} bash expands may set a name the hook cannot read. */
  unreadNames?: boolean;
  /** Arithmetic may give any name a number. */
  numberAny?: boolean;
  /** The command lines arithmetic on the line may run (arithmeticTargets). */
  arithmeticPayloads?: Set<string>;
  /** The shell's home, for a ~ value that lands inside a word. */
  home?: string;
  /** Each list of values the positional parameters may hold at a use on
   *  the line (linePositional, task dc5aeeec). Unset: they are unknown. A
   *  view of the names (childVariables and the like) does not copy it. */
  positional?: string[][];
};
export const ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?\+?=/;

// The parts of a braced reference: ${!NAME[i]<rest>}.
export const BRACED_REFERENCE =
  /^\$\{!?[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?([^]*)\}$/;
// ${N-w} ${N:-w} ${N=w} ${N:=w} ${N?w} ${N:?w} ${N+w} ${N:+w}.
export const DEFAULT_OPERATOR = /^:?([-=?+])([^]*)$/;

/**
 * A word's text with each ${...} reference bash expands masked, nested ones
 * included. A quote or an escape inside one can hide a } from the text
 * (${c%\}/}, "${c%"}"/}"), so such a reference runs to the end of the word.
 */
export function maskBracedReferences(word: ShellWord): string {
  const text = word.text;
  const quotes = word.quotedAt ?? [];
  let masked = text;
  for (const ref of word.refs ?? []) {
    if (text[ref.at + 1] !== "{") continue;
    let depth = 1;
    let end = ref.at + 2;
    for (; end < text.length && depth > 0; end++) {
      if (text.startsWith("${", end)) {
        depth++;
        end++;
      } else if (text[end] === "}") depth--;
    }
    if (
      depth > 0 ||
      /[\\"']/.test(text.slice(ref.at, end)) ||
      quotes.some((at) => at > ref.at && at <= end)
    )
      end = text.length;
    masked =
      masked.slice(0, ref.at) + "_".repeat(end - ref.at) + masked.slice(end);
  }
  return masked;
}
