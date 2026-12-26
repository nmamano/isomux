// The shell side of parseIsomuxCurl (isomux-curl.ts): words, statements,
// heredocs, the commands allowed around the curl, `bash -lc` wrappers and
// one-line functions.

import { shorten } from "../shorten.ts";

export type OutputRedirect = { path: string; append: boolean };

type Tokenized = {
  tokens: string[];
  pipeTail: string | null;
  outputRedirect: OutputRedirect | null;
};

// Conservative allowlist for a redirect target path: plain path characters
// only. Anything outside (quotes, spaces, globs, braces, parens) bails to raw
// rendering. `$` is allowed - an unexpanded `$VAR` in the card is shown
// verbatim, which is honest; `$(` is unreachable because `(` is not in the
// set, so the word fails to end cleanly and the parse bails.
export const REDIRECT_PATH_RE = /^[A-Za-z0-9_\-./~+%:,$]+$/;

/**
 * Tokenize a single simple shell command. Handles single/double quotes,
 * backslash escapes, and backslash-newline continuations. Returns null on any
 * shell construct beyond a simple command optionally piped into something
 * (compound commands, redirections, subshells, command substitution).
 * `$VAR` references are kept literally - they read well in a summary
 * (e.g. a path containing $AGENT_ID).
 */
export function tokenize(
  command: string,
  allowFileRedirect: boolean = false,
): Tokenized | null {
  const src = command.trim();
  let outputRedirect: OutputRedirect | null = null;
  const tokens: string[] = [];
  let cur = "";
  let hasCur = false;
  // True when any part of the current token came from quotes or a backslash
  // escape. Needed at `>`: a bare `2` before `>` is an fd number in shell,
  // but a quoted/escaped one (`'2'>f`) is an argument - we bail on those.
  let curQuoted = false;
  let i = 0;
  const n = src.length;
  const push = () => {
    if (hasCur) {
      tokens.push(cur);
      cur = "";
      hasCur = false;
    }
    curQuoted = false;
  };
  while (i < n) {
    const c = src[i];
    if (c === "'") {
      const end = src.indexOf("'", i + 1);
      if (end === -1) return null;
      cur += src.slice(i + 1, end);
      hasCur = true;
      curQuoted = true;
      i = end + 1;
      continue;
    }
    if (c === '"') {
      i++;
      let closed = false;
      while (i < n) {
        const d = src[i];
        if (d === '"') {
          closed = true;
          i++;
          break;
        }
        if (d === "\\" && i + 1 < n && '"\\$`'.includes(src[i + 1])) {
          cur += src[i + 1];
          i += 2;
          continue;
        }
        // Command substitution inside double quotes actually executes.
        if (d === "`" || (d === "$" && src[i + 1] === "(")) return null;
        cur += d;
        i++;
      }
      if (!closed) return null;
      hasCur = true;
      curQuoted = true;
      continue;
    }
    if (c === "\\") {
      if (i + 1 >= n) return null;
      if (src[i + 1] === "\n") {
        // line continuation
        i += 2;
        continue;
      }
      cur += src[i + 1];
      hasCur = true;
      curQuoted = true;
      i += 2;
      continue;
    }
    if (c === " " || c === "\t" || c === "\r") {
      push();
      i++;
      continue;
    }
    // An unescaped newline separates commands - too complex, bail.
    if (c === "\n") return null;
    if (c === "|") {
      if (src[i + 1] === "|") return null; // `||` is control flow, not a pipe
      push();
      return { tokens, pipeTail: src.slice(i).trim(), outputRedirect };
    }
    if (c === ">") {
      // Tolerate the side-effect-free redirections that transcripts use
      // constantly: `2>/dev/null`, `>/dev/null`, `1>/dev/null` (with or
      // without a space before the target) and `2>&1`. They discard or merge
      // streams - no file is written, no request semantics change - so
      // silently dropping them from the card conceals nothing that matters.
      // With allowFileRedirect (the curl stage of a card-eligible command),
      // additionally accept a stdout redirection to a plain file path
      // (`> file`, `>> file`): saving long output to a file is a legitimate
      // pattern, and the captured path MUST be surfaced on the card since a
      // file write is a real side effect. Everything else (`2> file`, `<`,
      // `2>&2`, quoted fd digits, paths outside REDIRECT_PATH_RE) still
      // bails to raw rendering.
      let fd = "";
      if (hasCur) {
        // In shell an fd number before `>` must be a bare unquoted digit
        // word; anything else (`foo2>`, `'2'>`) is ambiguous - bail.
        if (curQuoted || (cur !== "1" && cur !== "2")) return null;
        fd = cur;
      }
      i++;
      let append = false;
      if (src[i] === ">") {
        append = true;
        i++;
      }
      if (src[i] === "&") {
        if (append || fd !== "2" || src[i + 1] !== "1") return null;
        i += 2;
      } else {
        while (i < n && (src[i] === " " || src[i] === "\t")) i++;
        if (!append && src.startsWith("/dev/null", i)) {
          i += "/dev/null".length;
        } else {
          // A real file target: stdout only, one per command, opt-in.
          if (!allowFileRedirect || fd === "2" || outputRedirect !== null)
            return null;
          let path = "";
          while (i < n && REDIRECT_PATH_RE.test(src[i])) {
            path += src[i];
            i++;
          }
          if (path.length === 0) return null;
          outputRedirect = { path, append };
        }
      }
      // The redirection must end the word cleanly.
      if (i < n && !" \t\r|".includes(src[i])) return null;
      // Drop the consumed fd digit; the redirection itself is not a token.
      cur = "";
      hasCur = false;
      curQuoted = false;
      continue;
    }
    if (";&<`()".includes(c)) return null;
    if (c === "$" && src[i + 1] === "(") return null;
    cur += c;
    hasCur = true;
    i++;
  }
  push();
  return { tokens, pipeTail: null, outputRedirect };
}

type Statement = { sep: string; text: string };

/**
 * Split a command into top-level statements at unquoted `;` / `&&`, so a curl
 * with a trailing inspection command (`curl ... > f; wc -c f`, the shape agent
 * transcripts are full of) can still be carded. Each statement carries the
 * separator that preceded it (`""` for the first), and the statements are
 * contiguous slices of the input, so the caller can recover the remainder
 * verbatim.
 *
 * Returns null when there is nothing to split, or on a separator we don't
 * model: `;;` (case), a lone `&` (backgrounding). Every null path is
 * safe because the caller then hands the UN-split command to tokenize(), which
 * bails on the `;`/`&` it kept: a rejected shape degrades to raw rendering, not
 * to a wrong card.
 *
 * Quoting is tracked so a `;` inside an argument (`-d '{"a":"x; y"}'`) is not a
 * separator. A `;` inside `$(...)`/backticks IS treated as one, which cuts the
 * command mid-substitution - harmless, because the resulting head still carries
 * the `$(`/backtick that makes tokenize() bail.
 */
export function splitStatements(command: string): Statement[] | null {
  const out: Statement[] = [];
  let sep = "";
  let start = 0;
  let i = 0;
  const n = command.length;
  while (i < n) {
    const c = command[i];
    if (c === "'") {
      const end = command.indexOf("'", i + 1);
      if (end === -1) return null;
      i = end + 1;
      continue;
    }
    if (c === '"') {
      i++;
      while (i < n && command[i] !== '"') {
        if (command[i] === "\\") i++;
        i++;
      }
      if (i >= n) return null;
      i++;
      continue;
    }
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === ";" || c === "&" || (c === "|" && command[i + 1] === "|")) {
      let next: string;
      if (c === ";") {
        if (command[i + 1] === ";") return null;
        next = ";";
      } else if (c === "|") {
        next = "||";
      } else if (command[i + 1] === "&") {
        next = "&&";
      } else if (command[i - 1] === ">") {
        // The `&` of a stream-merging redirection (`2>&1`), not a separator.
        // Leave it in the statement and let tokenize() judge the redirection.
        i++;
        continue;
      } else {
        return null; // a lone `&` backgrounds the command
      }
      out.push({ sep, text: command.slice(start, i) });
      sep = next;
      i += next.length;
      start = i;
      continue;
    }
    i++;
  }
  if (out.length === 0) return null;
  out.push({ sep, text: command.slice(start) });
  return out;
}

// A heredoc feeding the command: `line` is the command with the `<<DELIM`
// operator removed, `body` is the heredoc text, and `literal` is true when the
// body is what the shell actually sends verbatim (a quoted delimiter, or an
// unquoted one with no expansions). When `literal` is false the shown text
// would differ from the sent bytes, so callers must note the body, not resolve
// it into fields.
export type Heredoc = { line: string; body: string; literal: boolean };

// Delimiter word for a heredoc: a plain identifier-ish token (EOF, END, MSG1).
const HEREDOC_DELIM_RE = /^[A-Za-z0-9_]+/;

/**
 * Recognize the two heredoc shapes transcripts actually use - a heredoc read
 * by the FIRST stage of the command (a `jq` producer that pipes into curl, or
 * curl itself reading its stdin body), with the body immediately after the
 * command line and nothing after the terminator:
 *
 *   jq -Rs '{text: .}' <<'EOF' | curl ... -d @-        curl ... -d @- <<'EOF'
 *   <body lines...>                                    <body lines...>
 *   EOF                                                EOF
 *
 * Returns the command line with the `<<DELIM` operator removed, the body text,
 * and whether the body is literal (see the Heredoc type). Returns null for
 * anything else - no heredoc, herestrings (`<<<`), tab-stripping heredocs
 * (`<<-`), two heredocs, a heredoc attached past the first `|`, an unterminated
 * body, or trailing commands after the terminator. Callers then tokenize the
 * untouched command, whose stray `<` / newline makes tokenize() bail, so every
 * rejected shape degrades to raw rendering rather than a wrong card.
 *
 * Unquoted delimiters (`<<EOF`) expand `$VAR`/`$(...)`/backticks and process
 * backslashes inside the body; a card would show pre-expansion text as if it
 * were the payload. Such bodies are returned with `literal: false` so callers
 * only note them; quoted delimiters (`<<'EOF'`, `<<"EOF"`), and unquoted ones
 * with no expansion characters, are literal.
 */
export function extractHeredoc(command: string): Heredoc | null {
  const nl = command.indexOf("\n");
  if (nl === -1) return null;
  const head = command.slice(0, nl);
  // A trailing continuation would splice the next body line into the
  // pipeline; too entangled to model.
  if (head.endsWith("\\")) return null;

  // Quote-aware scan of the pipeline line for a single unquoted `<<` that
  // appears before the first unquoted `|`.
  let i = 0;
  const n = head.length;
  let opStart = -1;
  let opEnd = -1;
  let delim: string | null = null;
  let quoted = false;
  let sawPipe = false;
  while (i < n) {
    const c = head[i];
    if (c === "'") {
      const end = head.indexOf("'", i + 1);
      if (end === -1) return null;
      i = end + 1;
      continue;
    }
    if (c === '"') {
      i++;
      while (i < n && head[i] !== '"') {
        if (head[i] === "\\") i++;
        i++;
      }
      if (i >= n) return null;
      i++;
      continue;
    }
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === "|") {
      sawPipe = true;
      i++;
      continue;
    }
    if (c === "<" && head[i + 1] === "<") {
      // Second heredoc, herestring, <<- form, heredoc past the producer
      // stage, or an fd/word glued to the operator: all beyond the grammar.
      if (opStart !== -1) return null;
      if (head[i + 2] === "<" || head[i + 2] === "-") return null;
      if (sawPipe) return null;
      if (i > 0 && head[i - 1] !== " " && head[i - 1] !== "\t") return null;
      opStart = i;
      i += 2;
      while (i < n && (head[i] === " " || head[i] === "\t")) i++;
      const q = head[i];
      if (q === "'" || q === '"') {
        const end = head.indexOf(q, i + 1);
        if (end === -1) return null;
        delim = head.slice(i + 1, end);
        if (!/^[A-Za-z0-9_]+$/.test(delim)) return null;
        quoted = true;
        i = end + 1;
      } else {
        const m = HEREDOC_DELIM_RE.exec(head.slice(i));
        if (!m) return null;
        delim = m[0];
        quoted = false;
        i += m[0].length;
      }
      // The operator must end the word cleanly.
      if (i < n && !" \t|".includes(head[i])) return null;
      opEnd = i;
      continue;
    }
    if (c === "<") return null;
    i++;
  }
  if (opStart === -1 || delim === null) return null;

  const lines = command.slice(nl + 1).split("\n");
  const di = lines.indexOf(delim);
  if (di === -1) return null;
  // The terminator must end the command - a trailing command after the
  // heredoc is a compound shape the card can't summarize.
  for (let k = di + 1; k < lines.length; k++) {
    if (lines[k].trim() !== "") return null;
  }
  const body = lines.slice(0, di).join("\n");
  // A quoted delimiter takes the body verbatim; an unquoted one expands
  // $VAR/$(...)/backticks and processes backslashes, so the shown text would
  // differ from the bytes actually sent. Mark such a body non-literal rather
  // than rejecting it - the curl-fed path can still note it (the jq-producer
  // path, where the body would seed a field value, rejects non-literal).
  const literal = quoted || !/[$`\\]/.test(body);
  return {
    line: head.slice(0, opStart) + " " + head.slice(opEnd),
    body,
    literal,
  };
}

// Commands accepted as pipeline stages after the curl. A coarse gate that
// keeps obviously-active commands (another curl, xargs, tee, sh, ...) out of
// the card. It deliberately does NOT try to prove purity: several of these
// can have side effects through their arguments (sed `w`, sort -o, ...), and
// validating each command's option grammar and mini-language would be brittle
// across implementations. Instead, the card's safety property is display, not
// validation: the collapsed card can never conceal part of the command that
// the raw collapsed rendering would have shown (see pipeTailForDisplay). awk
// is excluded because its program text is arbitrary code (system()) with no
// redeeming common use in these transcripts.
const FILTER_COMMANDS = new Set([
  "jq",
  "sed",
  "grep",
  "head",
  "tail",
  "cat",
  "cut",
  "tr",
  "sort",
  "uniq",
  "wc",
  "column",
]);

// Commands accepted as a trailing `;`/`&&` statement after the curl. A superset
// of FILTER_COMMANDS: a trailing statement reads a file or prints a word rather
// than a stdin stream, so the three additions here (`echo` - by far the most
// common shape in transcripts, `curl ... >/dev/null && echo posted` - plus the
// two file-inspection commands that pair with saving output) would be nonsense
// as pipe stages, which is why FILTER_COMMANDS stays as it is.
//
// The gate is coarse in exactly the same way (see FILTER_COMMANDS): it does not
// prove that an accepted command is read-only, and the card's safety property
// remains display, not validation - a trailing statement is always shown
// verbatim, bounded so the card can never conceal what the raw collapsed row
// would have revealed.
export const TRAILING_COMMANDS = new Set([
  ...FILTER_COMMANDS,
  "echo",
  "ls",
  "stat",
]);

// Characters of the raw command an UNCARDED Bash row shows in its collapsed
// summary (extractToolSummary in ToolCallCards.tsx, which imports this).
// It lives here, not there, because MAX_TAIL_DISPLAY below is derived from it
// and the dependency only points this way - ToolCallCards already imports this
// module, so the reverse would be a cycle.
export const BASH_RAW_SUMMARY_CHARS = 80;

// Characters of pipe tail the collapsed card shows before eliding the rest.
//
// The floor is set by what the card replaces. Everything before the tail eats
// into BASH_RAW_SUMMARY_CHARS, and the shortest curl that parses at all -
// "curl localhost:4000" plus the space before the "|" - spends 20 of it, so
// raw rendering can never reveal more than 60 characters of tail. A card that
// shows 64 therefore always shows more, for every parseable command: the same
// non-concealment property the parse-time length cap used to provide, which is
// why lifting that cap was safe. The bound is enforced by the "displayed tail
// never shows less than the raw collapsed row would" test, not by this
// comment. Anything past this is one click away in the expanded view, exactly
// as it is for a long raw command.
const MAX_TAIL_DISPLAY = 64;

/**
 * A pipe tail - or a trailing `;`/`&&` statement, which carries the same
 * show-it-verbatim obligation - as the collapsed card renders it. Each such
 * segment is bounded independently, which preserves the property above: the raw
 * row's 80-character window starts at least 20 characters into the command, so
 * it can reveal at most 60 characters of any one segment, always as a prefix.
 * See MAX_TAIL_DISPLAY.
 */
export function pipeTailForDisplay(tail: string): string {
  return shorten(tail, MAX_TAIL_DISPLAY + 1);
}

/**
 * Validate a captured pipe tail (starting with "|"). Every stage must
 * tokenize under the same conservative rules as the curl itself (so `; rm x`,
 * file redirections, and substitutions in the tail bail out; the safe stream
 * redirections tokenize() tolerates - `2>/dev/null` and friends - are fine
 * and stay visible in the verbatim tail) and must invoke an allowed filter
 * command. Python is allowed in two shapes: `python -m json.tool`, and
 * `python -c '<script>'` as a pipe stage only (see isSafeStage).
 * See FILTER_COMMANDS for what this does and does not guarantee.
 */
export function isSafePipeTail(tail: string): boolean {
  return isSafeStage(tail.slice(1), FILTER_COMMANDS, true);
}

/**
 * Validate one command plus its own optional `| ...` continuation. `allowed`
 * gates only this command's name; anything past a `|` reads stdin by
 * construction, so the recursion always gates on FILTER_COMMANDS.
 *
 * `pipeStage` admits `python -c '<script>'`, the usual way agents format a
 * JSON response. Like sed, its program can do more than filter, so it gets the
 * same display contract as every tail (shown verbatim, see
 * pipeTailForDisplay), and it is admitted only where it reads the response
 * from stdin, never as a trailing statement.
 */
export function isSafeStage(
  text: string,
  allowed: ReadonlySet<string>,
  pipeStage: boolean,
): boolean {
  const stage = tokenize(text);
  if (!stage || stage.tokens.length === 0) return false;
  const [cmd, ...rest] = stage.tokens;
  const python = cmd === "python" || cmd === "python3";
  const ok =
    allowed.has(cmd) ||
    (python && rest[0] === "-m" && rest[1] === "json.tool") ||
    (python && pipeStage && rest.length === 2 && rest[0] === "-c");
  if (!ok) return false;
  return stage.pipeTail === null || isSafePipeTail(stage.pipeTail);
}

/**
 * Codex (and some other tool harnesses) run every shell command wrapped as
 *   /bin/bash -lc '<script>'
 * so the real curl sits one level down and the raw command never starts with
 * `curl`/`jq`. Recognize a bare, single-statement wrapper and return the inner
 * `<script>` so the caller can re-parse it under the SAME conservative rules.
 * Unwrapping never widens what we card: the inner command must still fully
 * parse as an isomux curl, so anything we don't understand still bails to null.
 *
 * Conservative on purpose - returns null (no unwrap) unless:
 * - the wrapper itself carries no top-level heredoc (a `<<EOF` at the OUTER
 *   level, not one tucked inside the `-c` script string; those DO survive the
 *   quoting and are re-parsed by the recursion, exactly as before);
 * - the wrapper tokenizes cleanly with no outer pipe or file redirect;
 * - the program is bash or sh;
 * - there is exactly one `-c` script operand and no trailing positional args
 *   ($0/$1/... would let the script interpolate values we can't see).
 *
 * A heredoc INSIDE the script (`bash -lc "curl -d @- <<'EOF' ... EOF"`) is left
 * to the recursion. The outer-shell expansion hazard - a double-quoted wrapper
 * expanding a bare `$VAR` in the body before curl reads it - is handled by
 * parseIsomuxCurl via outerExpandsBody, which marks such a body non-literal
 * (tokenize already bails on `$(...)`/backticks inside double quotes).
 */
export function unwrapShellWrapper(command: string): string | null {
  if (extractHeredoc(command)) return null;
  const t = tokenize(command, false);
  if (!t || t.pipeTail !== null || t.outputRedirect !== null) return null;
  const toks = t.tokens;
  if (toks.length < 3) return null;
  const base = toks[0].split("/").pop() ?? "";
  if (base !== "bash" && base !== "sh") return null;
  // Walk option tokens up to the one bearing `-c`; the script is the next
  // token. ONLY `-l` (login) and `-c` (command) are allowed in a cluster -
  // any other flag bails rather than being assumed harmless. `-n` in
  // particular means "syntax-check, do NOT execute" (`bash -nc '<curl>'`
  // never runs the curl), so carding it would be a lie; value-taking and
  // behavior-changing flags are equally unsafe to wave through.
  let i = 1;
  let sawC = false;
  for (; i < toks.length; i++) {
    const tok = toks[i];
    if (!tok.startsWith("-") || tok.length < 2 || tok[1] === "-") return null;
    const flags = tok.slice(1);
    if (![...flags].every((ch) => ch === "l" || ch === "c")) return null;
    if (flags.includes("c")) {
      sawC = true;
      i++;
      break;
    }
  }
  if (!sawC) return null;
  const script = toks[i];
  // Exactly the script and nothing after it.
  if (script === undefined || i !== toks.length - 1) return null;
  if (script === command) return null; // no-op guard against a re-parse loop
  return script;
}

/**
 * Does the OUTER shell of a wrapped command expand a `$VAR`/`${...}`/backtick
 * inside the heredoc body before the inner curl/jq ever reads it? When it does,
 * the body tokenize extracts is the PRE-expansion spelling - the card would
 * show `$LEAKED` where curl actually sends its value - so the caller must treat
 * the body as non-literal.
 *
 * The heredoc header is a single line, so the body is everything after the
 * command's first newline. We scan the raw command's Level-0 quote state
 * (single quotes protect verbatim; double-quoted and unquoted regions expand)
 * and report ANY unescaped, expansion-active `$` or backtick in that body
 * region. "Any `$`" is deliberate - shell expands not just `$VAR`/`${...}` but
 * positional/special parameters (`$1`, `$?`, `$$`, `$@`, ...), so a narrower
 * match would let those through as exact fields. A bare literal `$` (e.g. a
 * price) also trips it; downgrading that to a note is a sound over-
 * approximation, never a wrong card. A `$` in a single-quote breakout (the
 * common Codex `"..."'$x'"..."` shape) or an escaped `\$` reads as inactive, so
 * genuinely-safe bodies keep carding their fields. Only meaningful for a
 * command we actually unwrapped; direct commands never call it.
 */
export function outerExpandsBody(command: string): boolean {
  const bodyStart = command.indexOf("\n");
  if (bodyStart === -1) return false;
  let state: "U" | "S" | "D" = "U";
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    const active = state === "U" || state === "D";
    if (i > bodyStart && active && (c === "$" || c === "`")) return true;
    if (state === "U") {
      if (c === "'") state = "S";
      else if (c === '"') state = "D";
      else if (c === "\\") i++;
    } else if (state === "S") {
      if (c === "'") state = "U";
    } else {
      if (c === '"') state = "U";
      else if (c === "\\" && '"\\$`'.includes(command[i + 1] ?? "")) i++;
    }
  }
  return false;
}

// Names the inliner refuses for a function: anything the parser runs by name.
// A function named like a filter would shadow that filter in the tail
// (`jq() { curl ...; }; jq '...' | jq .` runs the curl twice).
const RESERVED_FUNCTION_NAMES = new Set([
  ...TRAILING_COMMANDS,
  "curl",
  "python",
  "python3",
  "bash",
  "sh",
]);

const FUNCTION_DEF_RE = /^([A-Za-z_][A-Za-z0-9_]*)\s*\(\)\s*\{\s/;

// An active expansion of a positional or special parameter that means
// something else inside a function body ($1..$9, $@, $*, $#, ${...}).
const POSITIONAL_RE = /[0-9@*#{]/;

/**
 * Read one shell word that expands to a literal: single-quoted text,
 * double-quoted text with no `$` or backtick, backslash escapes, and plain
 * path-like characters. Returns null for anything the shell would expand
 * (variables, substitutions, globs, a leading `~`), so a value read here is
 * exactly what the command passes.
 */
function readLiteralWord(
  src: string,
  start: number,
): { value: string; end: number } | null {
  let value = "";
  let i = start;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === "'") {
      const end = src.indexOf("'", i + 1);
      if (end === -1) return null;
      value += src.slice(i + 1, end);
      i = end + 1;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      while (j < n && src[j] !== '"') {
        const d = src[j];
        if (d === "\\" && j + 1 < n && '"\\$`\n'.includes(src[j + 1])) {
          if (src[j + 1] !== "\n") value += src[j + 1];
          j += 2;
          continue;
        }
        if (d === "$" || d === "`") return null;
        value += d;
        j++;
      }
      if (j >= n) return null;
      i = j + 1;
      continue;
    }
    if (c === "\\") {
      if (i + 1 >= n) return null;
      if (src[i + 1] !== "\n") value += src[i + 1];
      i += 2;
      continue;
    }
    if (" \t\r\n|;&<>()".includes(c)) break;
    if (!/[A-Za-z0-9_\-.,:/@%+=]/.test(c)) return null;
    value += c;
    i++;
  }
  return i === start ? null : { value, end: i };
}

/**
 * Inline a one-line shell function that wraps one curl and is called once:
 *
 *   B() { curl ... -d "$1"; }; B '{"action":"snapshot"}' | python3 -c '...'
 *
 * becomes `curl ... -d '{"action":"snapshot"}' | python3 -c '...'`, which the
 * caller parses under the usual rules (the tail and trailing gates included).
 * The whole command must have this shape. The body is one simple curl command
 * with no pipe or redirection; its only parameter is `"$1"` as a whole
 * double-quoted word, replaced by the call's argument re-quoted in single
 * quotes. Any other positional or special expansion in the body, a call
 * argument the shell would expand, a second argument, or a reserved function
 * name returns null. A second call (`B a; B b`, `B a | B`) is a second
 * request: it reaches the trailing-statement or pipe-stage gate, which
 * refuses it, since no function name is on those lists.
 */
export function inlineShellFunction(command: string): string | null {
  const src = command.trim();
  const def = FUNCTION_DEF_RE.exec(src);
  if (!def) return null;
  const name = def[1];
  if (RESERVED_FUNCTION_NAMES.has(name)) return null;
  const n = src.length;
  let i = def[0].length;
  // The body, split around each "$1" so the argument can go in between.
  const parts: string[] = [];
  let cur = "";
  while (i < n && src[i] !== ";") {
    const c = src[i];
    if (c === "'") {
      const end = src.indexOf("'", i + 1);
      if (end === -1) return null;
      cur += src.slice(i, end + 1);
      i = end + 1;
      continue;
    }
    if (c === '"') {
      if (src.startsWith('"$1"', i)) {
        parts.push(cur);
        cur = "";
        i += 4;
        continue;
      }
      let j = i + 1;
      while (j < n && src[j] !== '"') {
        if (src[j] === "\\") {
          j += 2;
          continue;
        }
        if (src[j] === "$" && POSITIONAL_RE.test(src[j + 1] ?? "")) return null;
        j++;
      }
      if (j >= n) return null;
      cur += src.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (c === "\\") {
      cur += src.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (c === "$" && POSITIONAL_RE.test(src[i + 1] ?? "")) return null;
    if (c === "{" || c === "}") return null;
    cur += c;
    i++;
  }
  parts.push(cur);
  // `; }` closes the body and `;` separates the call.
  const close = /^;\s*\}\s*;\s*/.exec(src.slice(i));
  if (!close) return null;
  i += close[0].length;

  if (!src.startsWith(name, i)) return null;
  i += name.length;
  // The name must end the word: `B2>/dev/null` runs a command B2, not B with
  // a redirection.
  if (i < n && !" \t|;&>".includes(src[i])) return null;
  // Whatever follows the call - a pipe, a redirection, trailing statements -
  // must start here, so an extra argument cannot slip into the rewrite.
  const restStart = /^\s*(?:$|[|;&>]|[12]>)/;
  let arg: string | null = null;
  if (!restStart.test(src.slice(i))) {
    if (src[i] !== " " && src[i] !== "\t") return null;
    while (src[i] === " " || src[i] === "\t") i++;
    const word = readLiteralWord(src, i);
    if (!word) return null;
    arg = word.value;
    i = word.end;
    if (!restStart.test(src.slice(i))) return null;
  }
  const rest = src.slice(i).trim();
  const quoted = `'${(arg ?? "").replaceAll("'", "'\\''")}'`;
  const body = parts.join(quoted).trim();
  const stage = tokenize(body);
  if (
    !stage ||
    stage.tokens[0] !== "curl" ||
    stage.pipeTail !== null ||
    stage.outputRedirect !== null
  )
    return null;
  return rest === "" ? body : `${body} ${rest}`;
}
