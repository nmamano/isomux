// Parser for curl commands that target the isomux server's own API.
//
// The chat transcript is full of Bash tool calls like
//   curl -s -X POST localhost:4000/api/agents/<id>/messages -H 'Content-Type:
//   text/plain' --data-binary @- <<'EOF'
// Since we know the shape of our own API, we can render these as a structured
// card (method badge, route, key payload fields) instead of raw shell text.
//
// This module is deliberately conservative: parseIsomuxCurl() returns null for
// anything it can't FULLY understand (compound commands, command substitution,
// unknown flags, non-isomux hosts), and the caller falls back to the plain
// rendering. A false null costs nothing; a false parse would show a wrong
// summary. Six deliberate tolerances on top of that:
// - side-effect-free redirections (`2>/dev/null`, `>/dev/null`, `2>&1`) are
//   accepted and omitted from the card (see tokenize);
// - saving output to a file (`> file`, `>> file`, `-o file`) is accepted for
//   plain paths, and the path is ALWAYS surfaced on the card (outputFile) -
//   a file write is a side effect the card must not conceal;
// - a leading `jq ... |` producer stage feeding `curl -d @-` is understood,
//   resolving the body when the jq program is a simple literal template (see
//   parseJqInvocation). The producer's input may be a heredoc
//   (`jq -Rs '{text: .}' <<'EOF' | curl ... -d @-` - the standard multiline
//   message shape; quoted delimiters always, unquoted ones for
//   expansion-free bodies) or a single positional file
//   (`jq -Rs '{text: .}' file`); see extractHeredoc and the -Rs handling in
//   parseJqInvocation.
// - a heredoc feeding curl's stdin directly (`curl -d @- <<'EOF' ... EOF` - the
//   standard Codex message-POST shape) supplies the body: literal JSON becomes
//   card fields, anything else a "body from heredoc" note (see
//   resolveHeredocBody). On the routes that take a text/plain body, such a
//   body is the message text, read with the server's own parser (see
//   plainTextParams).
// - trailing `;`/`&&`-chained inspection commands (`curl ... > f; wc -c f`,
//   `curl ... >/dev/null && echo posted`) are accepted for a small allowlist of
//   display/inspection commands, and - like a pipe tail - are ALWAYS shown on
//   the card verbatim (trailingCommand); see splitStatements and
//   TRAILING_COMMANDS.
// - a one-line shell function that wraps one curl and is called once
//   (`B() { curl ... -d "$1"; }; B '{...}' | ...`) is inlined and then parsed
//   like the plain command; see inlineShellFunction.

import { shorten } from "../shorten.ts";
import type {
  MessageKey,
  PlainMessageKey,
  Translator,
} from "../../shared/i18n/translate.ts";
import {
  ASK_CREATE_PLAIN_TEXT_PARAMS,
  ASK_EDIT_PLAIN_TEXT_PARAMS,
  INBOX_PLAIN_TEXT_PARAMS,
  MESSAGE_PLAIN_TEXT_PARAMS,
  isTextPlain,
  readPlainTextForm,
  type PlainTextParamKind,
} from "../../shared/plain-text-form.ts";

export type CurlBodyField = { key: string; value: string };

/**
 * A catalog key under "apiCall.*": what this module returns instead of a
 * sentence. LogEntryCard memoizes the parse on the raw command alone, so a
 * request carrying finished text would keep the language it was parsed in
 * (internal-docs/i18n-loop.md, rulings 7 and 18).
 */
export type ApiCallKey = Extract<MessageKey, `apiCall.${string}`>;

/** An apiCall key that needs no values: what the static route table holds. */
export type RouteLabelKey = Extract<ApiCallKey, PlainMessageKey>;

/**
 * A body the parser accepted but could not resolve into fields. The card words
 * it from the catalog; `readFiles` names any file the jq program reads, so a
 * file read is never concealed.
 */
export type IsomuxCurlBodyNote =
  { kind: "jq"; readFiles: string[] } | { kind: "heredoc" };

export type IsomuxCurlRequest = {
  /** Uppercased HTTP method ("GET", "POST", ...). */
  method: string;
  /** Path + query string, e.g. "/api/memory?scope=agent". Always starts with "/". */
  path: string;
  /** Catalog key for a known route, or null when the route is not in the table. */
  actionKey: RouteLabelKey | null;
  /**
   * Top-level fields of the JSON object body, stringified for display.
   * Empty array for an empty object body ("{}"); null when there is no body
   * or the body isn't a JSON object.
   */
  bodyFields: CurlBodyField[] | null;
  /** Raw body text when present but not parseable as a JSON object. */
  bodyRaw: string | null;
  /** True when an Authorization header is present (value is never surfaced). */
  hasAuth: boolean;
  /**
   * Trailing pipeline, verbatim, e.g. "| jq '.tasks'". Null if none.
   *
   * Accepted tails are shell-checked (each stage must tokenize under the same
   * conservative rules as the curl itself - no compound commands, no file
   * redirections or substitutions; safe stream redirections like
   * `2>/dev/null` are tolerated) and command-gated (see FILTER_COMMANDS).
   * They are NOT semantically validated - a `sed w` script can still write a
   * file - so the collapsed card must never show less of the tail than the raw
   * collapsed rendering would; run it through pipeTailForDisplay(), which is
   * what guarantees that. Length does not gate the parse:
   * dropping the card over a long jq program left the reader with the raw
   * summary, which shows even less.
   */
  pipeTail: string | null;
  /**
   * A body the parser accepted but could not resolve into fields, e.g. a
   * `jq ... | curl -d @-` producer pipeline whose jq program is more than a
   * literal template. Mutually exclusive with bodyFields/bodyRaw. Null
   * otherwise.
   */
  bodyNote: IsomuxCurlBodyNote | null;
  /**
   * Filesystem path the response/output is written to, when the command saves
   * it via a stdout redirection (`> file`, `>> file`) or `-o file`. This is a
   * real side effect, so the UI MUST surface it on the card (it is rendered
   * as an "output → path" note chip); the parser never accepts an output
   * path it cannot display verbatim. Null when output goes to the terminal.
   */
  outputFile: string | null;
  /** True when outputFile is appended to (`>>`) rather than overwritten. */
  outputAppend: boolean;
  /**
   * Trailing statements chained onto the curl with `;`, `&&`, or a matching
   * Isomux-curl `||` fallback, verbatim and
   * including the separator, e.g. `; wc -c /tmp/tasks.json` or
   * `&& echo "posted"`. Null when the command is a single statement.
   *
   * Same contract as pipeTail: the statements are command-gated (see
   * TRAILING_COMMANDS) and shell-checked, but NOT semantically validated, so
   * the collapsed card must show them at least as fully as the raw collapsed
   * row would - run them through pipeTailForDisplay().
   */
  trailingCommand: string | null;
};

type OutputRedirect = { path: string; append: boolean };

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
const REDIRECT_PATH_RE = /^[A-Za-z0-9_\-./~+%:,$]+$/;

/**
 * Tokenize a single simple shell command. Handles single/double quotes,
 * backslash escapes, and backslash-newline continuations. Returns null on any
 * shell construct beyond a simple command optionally piped into something
 * (compound commands, redirections, subshells, command substitution).
 * `$VAR` references are kept literally - they read well in a summary
 * (e.g. a path containing $AGENT_ID).
 */
function tokenize(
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
function splitStatements(command: string): Statement[] | null {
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
type Heredoc = { line: string; body: string; literal: boolean };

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
function extractHeredoc(command: string): Heredoc | null {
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
const TRAILING_COMMANDS = new Set([...FILTER_COMMANDS, "echo", "ls", "stat"]);

// Characters of the raw command an UNCARDED Bash row shows in its collapsed
// summary (extractToolSummary in LogEntryCard.tsx, which imports this).
// It lives here, not there, because MAX_TAIL_DISPLAY below is derived from it
// and the dependency only points this way - LogEntryCard already imports this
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
function isSafePipeTail(tail: string): boolean {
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
function isSafeStage(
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

// Boolean long options that don't change what we display. Not a blanket
// claim that they preserve request semantics: -L/--location can change the
// effective target via server redirects. It's accepted because the target is
// this trusted local service, whose redirects (if any) it controls.
const BOOLEAN_LONG = new Set([
  "--silent",
  "--show-error",
  "--fail",
  "--fail-with-body",
  "--location",
  "--insecure",
  "--include",
  "--verbose",
  "--compressed",
  "--globoff",
  "--no-buffer",
  "--no-progress-meter",
  "--http1.1",
  "--http2",
  "--get",
]);

// Single-letter boolean flags (may appear clustered, e.g. -sS or -fsSL).
const BOOLEAN_SHORT = new Set([
  "s",
  "S",
  "f",
  "L",
  "k",
  "i",
  "v",
  "g",
  "N",
  "G",
  "4",
  "6",
]);

type ArgKind =
  | "method"
  | "header"
  | "data"
  | "dataLiteral"
  | "form"
  | "url"
  | "ignore"
  | "output"
  | "dumpHeader"
  | "writeOut"
  | "socket";

// Single-letter flags that take a value (attached or as the next token).
//
// The "ignore" kind is reserved for options that are transport/presentation
// neutral: they may not name a filesystem path, carry credentials, add
// request headers, or change the request's method/target/body - because the
// card silently omits them, an ignored option must not hide anything the raw
// rendering would reveal. Options with concealed semantics (-T/--upload-file
// changes method and body, -u/--user and -b/--cookie carry credentials,
// -A/-e add request headers) are deliberately ABSENT from these tables, so
// they reject the parse and fall back to raw rendering.
//
// Three options are admitted only under a value restriction (checked in
// applyArg):
// - "output" (-o/--output): only `/dev/null` - discarding the response
//   writes no file; any real path still rejects.
// - "dumpHeader" (-D/--dump-header): only `-` (stdout) - a file path rejects.
// - "writeOut" (-w/--write-out): rejected when the format reads a file
//   (@file) or writes one (%output{file}, curl >= 8.3.0); plain status
//   formats like '%{http_code}' are output-text-only and pass.
//
// "data" vs "dataLiteral": -d/--data/--data-binary/--data-ascii interpret a
// leading `@` as "read the body from this file" (`@-` = stdin), which is what
// lets a `jq ... | curl -d @-` producer pipeline supply the body.
// --data-raw never interprets `@`, and --data-urlencode transforms the
// content, so those are "dataLiteral" and never satisfy a producer.
const ARG_SHORT: Record<string, ArgKind> = {
  X: "method",
  H: "header",
  d: "data",
  F: "form",
  m: "ignore",
  o: "output",
  D: "dumpHeader",
  w: "writeOut",
};

const ARG_LONG: Record<string, ArgKind> = {
  "--request": "method",
  "--header": "header",
  "--data": "data",
  "--data-raw": "dataLiteral",
  "--data-binary": "data",
  "--data-ascii": "data",
  "--data-urlencode": "dataLiteral",
  "--form": "form",
  "--url": "url",
  "--max-time": "ignore",
  "--connect-timeout": "ignore",
  "--retry": "ignore",
  "--output": "output",
  "--dump-header": "dumpHeader",
  "--write-out": "writeOut",
  "--unix-socket": "socket",
};

// Header names the card may silently omit. Anything else (Cookie carries
// credentials, User-Agent/Referer/arbitrary headers add request semantics the
// card doesn't show) rejects the parse - otherwise generic -H would bypass
// the rejection of the dedicated credential/header flags above. Authorization
// is admitted but only surfaced as a boolean (hasAuth); its value is never
// displayed. X-Isomux-Turn is an OpenCode agent's credential (the turn
// handle its office calls carry instead of a bearer token): the same.
const ALLOWED_HEADERS = new Set([
  "content-type",
  "authorization",
  "x-isomux-turn",
]);

// An OpenCode agent reaches the office through the authority socket, at
// http://isomux (server/system-prompt.ts rewriteOpenCodeOfficeCommands).
// Only a socket by that name reads as the office.
const AUTHORITY_SOCKET_RE = /^\/[A-Za-z0-9_./-]*\/authority\/authority\.sock$/;
const AUTHORITY_URL_RE = /^http:\/\/isomux([/?#].*)?$/;

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "0.0.0.0", "[::1]"]);

/**
 * If `url` points at the isomux server (loopback host on one of `ports`),
 * return its path+query (normalized to start with "/"). Otherwise null.
 */
function matchIsomuxUrl(
  url: string,
  ports: ReadonlySet<string>,
): string | null {
  let rest = url;
  let defaultPort = "80";
  const scheme = /^(https?):\/\//i.exec(rest);
  if (scheme) {
    rest = rest.slice(scheme[0].length);
    if (scheme[1].toLowerCase() === "https") defaultPort = "443";
  }
  const m = /^(\[[^\]]*\]|[^/:?#]+)(?::(\d+))?([/?#].*)?$/.exec(rest);
  if (!m) return null;
  if (!LOOPBACK_HOSTS.has(m[1].toLowerCase())) return null;
  if (!ports.has(m[2] ?? defaultPort)) return null;
  const path = m[3] ?? "/";
  return path.startsWith("/") ? path : `/${path}`;
}

// Known isomux routes worth a human label in the card. "*" matches exactly one
// path segment. Kept to the routes agents actually hit from transcripts; an
// unknown isomux path still gets a card, just without the label.
const ROUTE_LABELS: Array<[string, string, RouteLabelKey]> = [
  ["GET", "/api/audit-log", "apiCall.audit.list"],
  ["GET", "/api/terminal-recordings", "apiCall.terminalRecordings.list"],
  ["GET", "/api/terminal-recordings/*", "apiCall.terminalRecordings.get"],
  ["GET", "/api/tasks/*/history", "apiCall.tasks.history"],
  ["POST", "/api/tasks/*/restore", "apiCall.tasks.restore"],
  ["GET", "/api/floors", "apiCall.floors.list"],
  ["POST", "/api/floors", "apiCall.floors.add"],
  ["DELETE", "/api/floors/*", "apiCall.floors.remove"],
  ["GET", "/api/members-chat", "apiCall.membersChat.read"],
  ["POST", "/api/members-chat", "apiCall.membersChat.post"],
  ["PUT", "/api/members-chat/*/pin", "apiCall.membersChat.pin"],
  ["PUT", "/api/members-chat/*/thumbs-up", "apiCall.membersChat.thumbsUp"],
  ["PATCH", "/api/members-chat/*", "apiCall.membersChat.edit"],
  ["DELETE", "/api/members-chat/*", "apiCall.membersChat.delete"],
  ["POST", "/api/members-chat/read", "apiCall.membersChat.markRead"],
  ["GET", "/api/rooms/*/chat", "apiCall.roomChat.read"],
  ["POST", "/api/rooms/*/chat", "apiCall.roomChat.post"],
  ["PUT", "/api/rooms/*/chat/*/pin", "apiCall.roomChat.pin"],
  ["PUT", "/api/rooms/*/chat/*/thumbs-up", "apiCall.roomChat.thumbsUp"],
  ["PATCH", "/api/rooms/*/chat/*", "apiCall.roomChat.edit"],
  ["DELETE", "/api/rooms/*/chat/*", "apiCall.roomChat.delete"],
  ["POST", "/api/rooms/*/chat/read", "apiCall.roomChat.markRead"],
  ["GET", "/api/member-chats", "apiCall.memberDms.list"],
  ["GET", "/api/users/*/chat", "apiCall.memberDms.read"],
  ["POST", "/api/users/*/chat", "apiCall.memberDms.post"],
  ["PUT", "/api/users/*/chat/*/thumbs-up", "apiCall.memberDms.thumbsUp"],
  ["PATCH", "/api/users/*/chat/*", "apiCall.memberDms.edit"],
  ["DELETE", "/api/users/*/chat/*", "apiCall.memberDms.delete"],
  ["POST", "/api/users/*/chat/read", "apiCall.memberDms.markRead"],
  ["GET", "/api/tasks", "apiCall.tasks.list"],
  ["POST", "/api/tasks", "apiCall.tasks.create"],
  ["POST", "/api/tasks/*/claim", "apiCall.tasks.claim"],
  ["POST", "/api/tasks/*/done", "apiCall.tasks.complete"],
  ["PATCH", "/api/tasks/*", "apiCall.tasks.update"],
  ["DELETE", "/api/tasks/*", "apiCall.tasks.delete"],
  ["GET", "/api/pager", "apiCall.pager.list"],
  ["GET", "/api/pager/*", "apiCall.pager.get"],
  ["POST", "/api/pager", "apiCall.pager.raise"],
  ["POST", "/api/pager/*/ack", "apiCall.pager.ack"],
  ["POST", "/api/pager/*/resolve", "apiCall.pager.resolve"],
  ["GET", "/api/voice", "apiCall.voice.status"],
  ["POST", "/api/voice/transcribe", "apiCall.voice.transcribe"],
  ["POST", "/api/voice/speak", "apiCall.voice.speak"],
  ["GET", "/api/users/*/voice", "apiCall.memberVoice.read"],
  ["PATCH", "/api/users/*/voice", "apiCall.memberVoice.save"],
  ["PATCH", "/api/users/*/chat", "apiCall.memberChat.save"],
  ["GET", "/api/users/*/pager-settings", "apiCall.pagerSettings.read"],
  ["PATCH", "/api/users/*/pager-settings", "apiCall.pagerSettings.save"],
  ["POST", "/api/users/*/pager-settings/test", "apiCall.pagerSettings.test"],
  ["GET", "/api/users/*/push-devices", "apiCall.pushDevices.list"],
  ["POST", "/api/users/*/push-devices", "apiCall.pushDevices.add"],
  ["DELETE", "/api/users/*/push-devices/*", "apiCall.pushDevices.remove"],
  ["POST", "/api/users/*/push-devices/*/test", "apiCall.pushDevices.test"],
  // The agent-discovery manifest is exposed both at /agents and /api/agents.
  ["GET", "/agents", "apiCall.agents.list"],
  ["GET", "/api/agents", "apiCall.agents.list"],
  ["GET", "/api/agents/*/avatar.svg", "apiCall.agents.avatar"],
  ["POST", "/api/backends/*/models", "apiCall.backends.listModels"],
  ["POST", "/api/agents/*/messages", "apiCall.agents.sendMessage"],
  ["POST", "/api/agents/*/asks", "apiCall.asks.create"],
  ["GET", "/api/agents/*/asks", "apiCall.asks.list"],
  ["GET", "/api/agents/*/asks/history", "apiCall.asks.history"],
  ["GET", "/api/agents/*/asks/events", "apiCall.asks.events"],
  ["GET", "/api/agents/*/asks/*/files/*", "apiCall.asks.getFile"],
  ["GET", "/api/agents/*/asks/*", "apiCall.asks.get"],
  ["PATCH", "/api/agents/*/asks/*", "apiCall.asks.edit"],
  ["DELETE", "/api/agents/*/asks/*", "apiCall.asks.delete"],
  ["GET", "/api/asks/*", "apiCall.asks.get"],
  ["GET", "/api/me/api-tokens", "apiCall.apiTokens.list"],
  ["POST", "/api/me/api-tokens", "apiCall.apiTokens.create"],
  ["DELETE", "/api/me/api-tokens/*", "apiCall.apiTokens.revoke"],
  ["GET", "/api/me/provider-accounts", "apiCall.providerAccounts.check"],
  ["GET", "/api/me/opencode", "apiCall.openCode.status"],
  ["POST", "/api/users", "apiCall.users.create"],
  ["PATCH", "/api/users/*", "apiCall.users.rename"],
  ["GET", "/api/users/*", "apiCall.users.read"],
  // Old routes, gone in task 744fa64a: cards in old transcripts.
  ["GET", "/api/users/*/member-prompt", "apiCall.users.readMemberPrompt"],
  ["GET", "/api/office/settings", "apiCall.office.readSettings"],
  [
    "GET",
    "/api/office/member-usage-status",
    "apiCall.office.readMemberUsageStatus",
  ],
  ["PUT", "/api/office/settings", "apiCall.office.saveSettings"],
  ["GET", "/api/office/instructions", "apiCall.office.readInstructions"],
  ["PUT", "/api/office/instructions", "apiCall.office.saveInstructions"],
  ["GET", "/api/office/enterprise", "apiCall.office.readEnterprise"],
  ["PUT", "/api/office/enterprise", "apiCall.office.setEnterprise"],
  [
    "POST",
    "/api/office/enterprise/secret",
    "apiCall.office.setEnterpriseSecret",
  ],
  ["POST", "/api/office/enterprise/check", "apiCall.office.checkEnterprise"],
  ["POST", "/api/office/lockdown", "apiCall.office.lockdown"],
  ["POST", "/api/office/restart", "apiCall.office.restart"],
  ["POST", "/api/office/update/check", "apiCall.office.checkForRelease"],
  ["POST", "/api/office/exports", "apiCall.office.startExport"],
  ["GET", "/api/office/exports/*", "apiCall.office.exportStatus"],
  ["GET", "/api/office/move", "apiCall.office.getMove"],
  ["DELETE", "/api/office/move", "apiCall.office.cancelMove"],
  ["GET", "/api/office/move-in", "apiCall.office.getMoveIn"],
  [
    "POST",
    "/api/office/move-in/preflight",
    "apiCall.office.rerunMoveInPreflight",
  ],
  ["POST", "/api/office/move-in/live", "apiCall.office.copyMoveInLive"],
  ["POST", "/api/office/move-in/pull", "apiCall.office.retryMoveIn"],
  ["DELETE", "/api/office/move-in", "apiCall.office.cancelMoveIn"],
  ["GET", "/api/rooms/*/github-link", "apiCall.githubSync.get"],
  ["PUT", "/api/rooms/*/github-link", "apiCall.githubSync.set"],
  ["DELETE", "/api/rooms/*/github-link", "apiCall.githubSync.delete"],
  ["GET", "/api/rooms/*/instructions", "apiCall.rooms.readInstructions"],
  ["PUT", "/api/rooms/*/instructions", "apiCall.rooms.saveInstructions"],
  ["PUT", "/api/agents/*/instructions", "apiCall.agents.saveInstructions"],
  ["GET", "/api/users/*/instructions", "apiCall.users.readInstructions"],
  ["GET", "/api/users/*/os-user", "apiCall.users.readOsUser"],
  ["GET", "/api/users/*/sessions", "apiCall.users.readSessions"],
  ["GET", "/api/users/*/sign-in-links", "apiCall.users.readSignInLinks"],
  ["PUT", "/api/users/*/instructions", "apiCall.users.saveInstructions"],
  ["GET", "/api/users/*/pinned", "apiCall.users.readPinned"],
  ["PUT", "/api/users/*/pinned", "apiCall.users.savePinned"],
  ["GET", "/api/cron-instructions", "apiCall.cronjobs.readInstructions"],
  ["PUT", "/api/cron-instructions", "apiCall.cronjobs.saveInstructions"],
  ["GET", "/api/users/*/env", "apiCall.env.readUser"],
  ["PUT", "/api/users/*/env", "apiCall.env.saveUser"],
  ["GET", "/api/office/env", "apiCall.env.readOffice"],
  ["PUT", "/api/office/env", "apiCall.env.saveOffice"],
  ["GET", "/api/users/*/env/names", "apiCall.env.namesUser"],
  ["PUT", "/api/users/*/env/*", "apiCall.env.setUser"],
  ["DELETE", "/api/users/*/env/*", "apiCall.env.removeUser"],
  ["GET", "/api/office/env/names", "apiCall.env.namesOffice"],
  ["PUT", "/api/office/env/*", "apiCall.env.setOffice"],
  ["DELETE", "/api/office/env/*", "apiCall.env.removeOffice"],
  ["GET", "/api/users/*/secrets", "apiCall.secrets.list"],
  ["POST", "/api/users/*/secrets", "apiCall.secrets.create"],
  ["PUT", "/api/users/*/secrets/*/value", "apiCall.secrets.rotate"],
  ["PATCH", "/api/users/*/secrets/*", "apiCall.secrets.update"],
  ["DELETE", "/api/users/*/secrets/*", "apiCall.secrets.delete"],
  ["POST", "/api/users/*/secrets/*/reissue", "apiCall.secrets.reissue"],
  ["POST", "/api/users/*/secrets/*/test", "apiCall.secrets.test"],
  ["GET", "/api/office/secrets", "apiCall.officeSecrets.list"],
  ["POST", "/api/office/secrets", "apiCall.officeSecrets.create"],
  ["PUT", "/api/office/secrets/*/value", "apiCall.officeSecrets.rotate"],
  ["PATCH", "/api/office/secrets/*", "apiCall.officeSecrets.update"],
  ["DELETE", "/api/office/secrets/*", "apiCall.officeSecrets.delete"],
  ["POST", "/api/office/secrets/*/reissue", "apiCall.officeSecrets.reissue"],
  ["POST", "/api/office/secrets/*/test", "apiCall.officeSecrets.test"],
  ["GET", "/api/users/*/mcp-servers", "apiCall.mcpServers.list"],
  ["POST", "/api/users/*/mcp-servers", "apiCall.mcpServers.create"],
  ["PATCH", "/api/users/*/mcp-servers/*", "apiCall.mcpServers.update"],
  ["DELETE", "/api/users/*/mcp-servers/*", "apiCall.mcpServers.delete"],
  ["POST", "/api/users/*/mcp-servers/*/test", "apiCall.mcpServers.test"],
  ["GET", "/api/office/mcp-servers", "apiCall.officeMcpServers.list"],
  ["POST", "/api/office/mcp-servers", "apiCall.officeMcpServers.create"],
  ["PATCH", "/api/office/mcp-servers/*", "apiCall.officeMcpServers.update"],
  ["DELETE", "/api/office/mcp-servers/*", "apiCall.officeMcpServers.delete"],
  ["POST", "/api/office/mcp-servers/*/test", "apiCall.officeMcpServers.test"],
  [
    "POST",
    "/api/me/provider-accounts/*/login",
    "apiCall.providerAccounts.signInStart",
  ],
  [
    "POST",
    "/api/me/provider-accounts/*/cancel",
    "apiCall.providerAccounts.signInCancel",
  ],
  [
    "POST",
    "/api/me/provider-accounts/*/disconnect",
    "apiCall.providerAccounts.signOut",
  ],
  [
    "POST",
    "/api/me/provider-accounts/*/api-key",
    "apiCall.providerAccounts.setApiKey",
  ],
  [
    "POST",
    "/api/me/provider-accounts/*/api-key/remove",
    "apiCall.providerAccounts.removeApiKey",
  ],
  [
    "POST",
    "/api/me/provider-accounts/*/cloud",
    "apiCall.providerAccounts.setCloud",
  ],
  [
    "POST",
    "/api/me/provider-accounts/*/cloud/remove",
    "apiCall.providerAccounts.removeCloud",
  ],
  [
    "POST",
    "/api/me/provider-accounts/refresh",
    "apiCall.providerAccounts.refresh",
  ],
  [
    "POST",
    "/api/me/provider-accounts/:provider/callback",
    "apiCall.providerAccounts.signInCode",
  ],
  [
    "POST",
    "/api/api-token-inboxes/*/messages",
    "apiCall.inbox.messageTokenInbox",
  ],
  ["POST", "/api/me/api-token-inbox/drain", "apiCall.inbox.drain"],
  ["GET", "/api/agent-reference", "apiCall.agentReference.read"],
  ["GET", "/api/agent-reference/*", "apiCall.agentReference.read"],
  ["POST", "/api/agents/*/handoff", "apiCall.agents.handoff"],
  ["POST", "/api/agents/*/command", "apiCall.agents.runCommand"],
  ["GET", "/api/agents/*/scheduled-messages", "apiCall.agents.scheduledList"],
  [
    "DELETE",
    "/api/agents/*/scheduled-messages/*",
    "apiCall.agents.scheduledCancel",
  ],
  ["POST", "/api/agents/*/read-file", "apiCall.agents.shareFile"],
  ["POST", "/api/agents/*/preview-url", "apiCall.agents.previewUrl"],
  ["POST", "/api/agents/*/browser", "apiCall.agents.browser"],
  ["DELETE", "/api/me/browser/browsers/*", "apiCall.browser.unpairOne"],
  ["GET", "/api/me/browser/extension.zip", "apiCall.browser.download"],
  ["GET", "/api/me/browser", "apiCall.browser.list"],
  ["POST", "/api/me/browser/pair", "apiCall.browser.pair"],
  ["DELETE", "/api/me/browser", "apiCall.browser.unpairAll"],
  ["POST", "/api/me/browser/browsers/*/reload", "apiCall.browser.reload"],
  ["POST", "/api/agents/*/computer", "apiCall.agents.computer"],
  ["DELETE", "/api/me/computer/computers/*", "apiCall.computer.unpairOne"],
  ["GET", "/api/me/computer/companion.exe", "apiCall.computer.download"],
  ["GET", "/api/me/computer/companion-mac.zip", "apiCall.computer.downloadMac"],
  ["GET", "/api/me/computer", "apiCall.computer.list"],
  ["POST", "/api/me/computer/pair", "apiCall.computer.pair"],
  ["POST", "/api/agents/*/diff", "apiCall.agents.showDiff"],
  ["POST", "/api/agents/*/edit-file", "apiCall.agents.offerFile"],
  ["POST", "/api/agents/*/terminal-command", "apiCall.agents.suggestCommand"],
  ["POST", "/api/agents/*/secret-requests", "apiCall.agents.requestSecret"],
  ["POST", "/api/agents/*/sudo-requests", "apiCall.agents.requestSudo"],
  ["GET", "/api/agents/*/context", "apiCall.agents.context"],
  ["GET", "/api/agents/*/subscription", "apiCall.agents.subscription"],
  // One route, three modes (search / retrieve / list). This static label is the
  // fallback; humanizeIsomuxRequest below reads the query and says which.
  ["GET", "/api/agents/*/logs", "apiCall.agents.logsSearch"],
  ["GET", "/api/agents/*/terminal", "apiCall.agents.terminal"],
  ["GET", "/api/agents/*/instructions", "apiCall.agents.instructions"],
  ["POST", "/api/agents/system-prompt-preview", "apiCall.agents.systemPrompt"],
  ["GET", "/api/agents/*/system-prompt", "apiCall.agents.systemPrompt"],
  ["GET", "/api/memory", "apiCall.memory.read"],
  ["POST", "/api/memory", "apiCall.memory.append"],
  ["PUT", "/api/memory", "apiCall.memory.replace"],
  ["GET", "/api/agent-connections", "apiCall.connections.agentList"],
  ["GET", "/api/cronjobs", "apiCall.cronjobs.list"],
  ["GET", "/api/cronjobs/*/system-prompt", "apiCall.cronjobs.systemPrompt"],
  // Agent-built apps (internal-docs/agent-apps-design.md).
  ["GET", "/api/apps", "apiCall.apps.list"],
  ["POST", "/api/apps", "apiCall.apps.register"],
  ["GET", "/api/apps/*", "apiCall.apps.read"],
  ["PUT", "/api/apps/*/thumbnail", "apiCall.apps.setThumbnail"],
  ["GET", "/api/apps/*/thumbnail", "apiCall.apps.getThumbnail"],
  ["PATCH", "/api/apps/*", "apiCall.apps.update"],
  ["DELETE", "/api/apps/*", "apiCall.apps.delete"],
  ["GET", "/api/apps/*/logs", "apiCall.apps.logs"],
  ["POST", "/api/apps/*/start", "apiCall.apps.start"],
  ["POST", "/api/apps/*/stop", "apiCall.apps.stop"],
  ["POST", "/api/apps/*/restart", "apiCall.apps.restart"],
  ["POST", "/api/apps/*/reload", "apiCall.apps.reload"],
  ["POST", "/api/apps/*/archive", "apiCall.apps.archive"],
  ["POST", "/api/apps/*/unarchive", "apiCall.apps.unarchive"],
  ["GET", "/api/webhooks", "apiCall.webhooks.list"],
  ["POST", "/api/webhooks", "apiCall.webhooks.create"],
  ["GET", "/api/webhooks/*", "apiCall.webhooks.read"],
  ["PATCH", "/api/webhooks/*", "apiCall.webhooks.update"],
  ["DELETE", "/api/webhooks/*", "apiCall.webhooks.delete"],
  ["GET", "/api/webhooks/*/deliveries", "apiCall.webhooks.deliveries"],
  ["POST", "/api/webhooks/*/dry-run", "apiCall.webhooks.dryRun"],
  ["POST", "/api/messaging/routes/*/messages", "apiCall.messaging.reply"],
  ["GET", "/api/messaging/routes/*/messages", "apiCall.messaging.read"],
  ["GET", "/api/messaging/routes", "apiCall.messaging.routes"],
  ["GET", "/api/discord", "apiCall.messaging.discordList"],
  ["DELETE", "/api/discord/bots/*", "apiCall.messaging.discordDisconnect"],
  ["GET", "/api/discord/bots/*/guilds", "apiCall.messaging.discordGuilds"],
  ["GET", "/api/discord/routes", "apiCall.messaging.discordRoutesList"],
  ["POST", "/api/discord/routes", "apiCall.messaging.discordRoutesCreate"],
  ["PATCH", "/api/discord/routes/*", "apiCall.messaging.discordRoutesUpdate"],
  ["DELETE", "/api/discord/routes/*", "apiCall.messaging.discordRoutesDelete"],
  ["GET", "/api/telegram", "apiCall.messaging.telegramStatus"],
  ["DELETE", "/api/telegram", "apiCall.messaging.telegramDisconnect"],
  ["GET", "/api/telegram/chats", "apiCall.messaging.telegramChats"],
  ["GET", "/api/telegram/routes", "apiCall.messaging.telegramRoutesList"],
  ["POST", "/api/telegram/routes", "apiCall.messaging.telegramRoutesCreate"],
  ["PATCH", "/api/telegram/routes/*", "apiCall.messaging.telegramRoutesUpdate"],
  [
    "DELETE",
    "/api/telegram/routes/*",
    "apiCall.messaging.telegramRoutesDelete",
  ],
  // Per-user Skill-menu counters (reachable by privileged agent tokens).
  ["GET", "/api/skill-usage", "apiCall.skillUsage.read"],
  // The Skills page routes (server/agent-reference/skills.md).
  ["GET", "/api/skills", "apiCall.skills.list"],
  ["POST", "/api/skills", "apiCall.skills.create"],
  ["GET", "/api/skills/file", "apiCall.skills.read"],
  ["PUT", "/api/skills/file", "apiCall.skills.save"],
  ["DELETE", "/api/skills/file", "apiCall.skills.delete"],
  // Deployment version identity (reachable by privileged agent tokens).
  ["GET", "/api/version", "apiCall.version.check"],
  // Storage breakdown (reachable by privileged agent tokens); the prune is
  // owner-only but still worth a label if an owner runs it from a terminal.
  ["GET", "/api/storage/usage", "apiCall.storage.usage"],
  ["GET", "/api/usage", "apiCall.usage.tokens"],
  ["POST", "/api/storage/prune", "apiCall.storage.prune"],
  ["POST", "/api/storage/compress", "apiCall.storage.compress"],
  ["GET", "/api/storage/retention", "apiCall.storage.retention"],
  ["PUT", "/api/storage/retention", "apiCall.storage.setRetention"],
  ["PUT", "/api/backup/settings", "apiCall.backup.settings"],
];

export function describeIsomuxRoute(
  method: string,
  path: string,
): RouteLabelKey | null {
  const cleanPath = path.split(/[?#]/)[0].replace(/\/+$/, "") || "/";
  const segs = cleanPath.split("/").filter(Boolean);
  for (const [m, pattern, key] of ROUTE_LABELS) {
    if (m !== method) continue;
    const patSegs = pattern.split("/").filter(Boolean);
    if (patSegs.length !== segs.length) continue;
    if (patSegs.every((p, idx) => p === "*" || p === segs[idx])) return key;
  }
  return null;
}

// Cut on the text recording mode shows (ui/shorten.ts).
function truncateLabel(s: string, max: number): string {
  return shorten(s, max);
}

// One whole sentence per scope, never a scope word glued into a frame: word
// order and article differ per language (ruling 16). "boss" is the member
// scope's name before task f41c93e9, kept for curl cards in old transcripts.
const MEMORY_READ_KEYS: Record<string, RouteLabelKey> = {
  agent: "apiCall.memory.readAgent",
  room: "apiCall.memory.readRoom",
  office: "apiCall.memory.readOffice",
  member: "apiCall.memory.readMember",
  boss: "apiCall.memory.readMember",
};
const MEMORY_SAVE_KEYS: Record<string, RouteLabelKey> = {
  agent: "apiCall.memory.saveAgent",
  room: "apiCall.memory.saveRoom",
  office: "apiCall.memory.saveOffice",
  member: "apiCall.memory.saveMember",
  boss: "apiCall.memory.saveMember",
};
const MEMORY_REWRITE_KEYS: Record<string, RouteLabelKey> = {
  agent: "apiCall.memory.rewriteAgent",
  room: "apiCall.memory.rewriteRoom",
  office: "apiCall.memory.rewriteOffice",
  member: "apiCall.memory.rewriteMember",
  boss: "apiCall.memory.rewriteMember",
};

/**
 * Plain-language, parameter-aware description of a parsed request, e.g.
 * "Read memories for this agent" or "Send a message to Isomuxer4". Uses query
 * params, body fields, and (when available) an agent-id -> display-name
 * resolver. Returns null when the route has no specific phrasing; callers
 * fall back to `actionKey` (the static route label) or method + path.
 *
 * The translator is the first argument: this runs inside the card's render and
 * is not a component (internal-docs/i18n-loop.md, ruling 18).
 */
export function humanizeIsomuxRequest(
  i18n: Translator,
  req: IsomuxCurlRequest,
  resolveAgentName?: (id: string) => string | null,
): string | null {
  const t = i18n.t;
  const [pathOnly, queryStr] = req.path.split(/[?#]/);
  const segs = (pathOnly ?? "/").split("/").filter(Boolean);
  if (segs[0] === "api") segs.shift();
  let query: URLSearchParams;
  try {
    query = new URLSearchParams(queryStr ?? "");
  } catch {
    query = new URLSearchParams();
  }
  const field = (key: string): string | null =>
    req.bodyFields?.find((f) => f.key === key)?.value ?? null;
  const agentName = (id: string): string =>
    resolveAgentName?.(id) ?? truncateLabel(id, 18);
  const m = req.method;

  if (segs.length === 1 && segs[0] === "memory") {
    const scope = query.get("scope") ?? field("scope") ?? "";
    const known = Object.hasOwn(MEMORY_READ_KEYS, scope);
    if (m === "GET")
      return t(known ? MEMORY_READ_KEYS[scope] : "apiCall.memory.readAny");
    if (m === "POST")
      return t(known ? MEMORY_SAVE_KEYS[scope] : "apiCall.memory.save");
    if (m === "PUT")
      return t(
        known ? MEMORY_REWRITE_KEYS[scope] : "apiCall.memory.rewriteAny",
      );
  }

  // Task board (/api/tasks; the leading `api` segment was shifted off above)
  if (segs[0] === "tasks") {
    if (segs.length === 1) {
      if (m === "GET") {
        if (query.get("ids") !== null) return t("apiCall.tasks.listByIds");
        const status = query.get("status")?.split(",").join(", ");
        // ?roomId= narrows the board to one room ("" = office-global only). It
        // composes with ?status=, so it qualifies the same phrase rather than
        // replacing it - as a whole sentence per combination, because a
        // suffix glued onto a sentence does not survive translation.
        const room = query.get("roomId");
        const scope = room === null ? "any" : room === "" ? "global" : "room";
        if (status === "all")
          return t(
            scope === "any"
              ? "apiCall.tasks.listAll"
              : scope === "global"
                ? "apiCall.tasks.listAllGlobal"
                : "apiCall.tasks.listAllInRoom",
          );
        if (status)
          return t(
            scope === "any"
              ? "apiCall.tasks.listStatus"
              : scope === "global"
                ? "apiCall.tasks.listStatusGlobal"
                : "apiCall.tasks.listStatusInRoom",
            { status },
          );
        return t(
          scope === "any"
            ? "apiCall.tasks.listOpen"
            : scope === "global"
              ? "apiCall.tasks.listOpenGlobal"
              : "apiCall.tasks.listOpenInRoom",
        );
      }
      if (m === "POST") {
        const title = field("title");
        return title
          ? t("apiCall.tasks.createTitled", {
              title: truncateLabel(title, 40),
            })
          : t("apiCall.tasks.createPlain");
      }
    }
    if (segs.length === 2) {
      if (m === "PATCH") return t("apiCall.tasks.updateOne", { task: segs[1] });
      if (m === "DELETE")
        return t("apiCall.tasks.deleteOne", { task: segs[1] });
      if (m === "GET") return t("apiCall.tasks.readOne", { task: segs[1] });
    }
    if (segs.length === 3 && m === "POST") {
      if (segs[2] === "claim") {
        const assignee = field("assignee");
        return assignee
          ? t("apiCall.tasks.claimFor", { task: segs[1], assignee })
          : t("apiCall.tasks.claimOne", { task: segs[1] });
      }
      if (segs[2] === "done")
        return t("apiCall.tasks.markDone", { task: segs[1] });
    }
  }

  if (segs[0] === "agents") {
    // ?killed=1 flips the roster the route answers with, so it gets its own
    // phrase rather than the live-agent one. The card mirrors the server's
    // exact-value contract: a present non-"1" value is a 400 there, so it must
    // not be labelled as listing EITHER roster - "List office agents" would be
    // just as wrong as "List killed agents", since neither came back.
    if (segs.length === 1 && m === "GET") {
      const killed = query.get("killed");
      // ?back=1 lists back room agents one by one; like killed, only the
      // exact value is a list, and back is never combined with killed.
      const back = query.get("back");
      if (back !== null)
        return back === "1" && killed === null
          ? t("apiCall.agents.listWithBackRooms")
          : t("apiCall.agents.listInvalidBack");
      if (killed === null) return t("apiCall.agents.list");
      return killed === "1"
        ? t("apiCall.agents.listKilled")
        : t("apiCall.agents.listInvalidFilter");
    }
    if (segs.length === 1 && m === "POST") {
      const name = field("name");
      return name
        ? t("apiCall.agents.spawnNamed", { name: truncateLabel(name, 24) })
        : t("apiCall.agents.spawn");
    }
    if (segs.length === 2) {
      const who = agentName(segs[1]);
      if (m === "PATCH") return t("apiCall.agents.editSettings", { who });
      if (m === "DELETE") return t("apiCall.agents.remove", { who });
    }
    if (segs.length >= 3) {
      const who = agentName(segs[1]);
      const sub = segs[2];
      if (segs.length === 3) {
        if (sub === "messages" && m === "POST") {
          if (field("deliverAt"))
            return t("apiCall.agents.scheduleMessage", { who });
          // steer:true reaches the receiver during its current turn, which is
          // a different action to a reader watching the card - and "true" is matched
          // exactly so an explicit steer:false reads as the plain send it is.
          return field("steer") === "true"
            ? t("apiCall.agents.steerMessage", { who })
            : t("apiCall.agents.sendMessageTo", { who });
        }
        if (sub === "scheduled-messages" && m === "GET")
          return t("apiCall.agents.scheduledListFor", { who });
        if (sub === "read-file" && m === "POST")
          return t("apiCall.agents.shareFileDetail");
        if (sub === "preview-url" && m === "POST")
          return t("apiCall.agents.previewUrlDetail");
        if (sub === "browser" && m === "POST")
          return t("apiCall.agents.browserDetail");
        if (sub === "computer" && m === "POST")
          return t("apiCall.agents.computerDetail");
        if (sub === "diff" && m === "POST")
          return t("apiCall.agents.showDiffDetail");
        if (sub === "edit-file" && m === "POST")
          return t("apiCall.agents.offerFileDetail");
        if (sub === "terminal-command" && m === "POST")
          return t("apiCall.agents.suggestCommandDetail");
        if (sub === "secret-requests" && m === "POST")
          return t("apiCall.agents.requestSecret");
        if (sub === "sudo-requests" && m === "POST")
          return t("apiCall.agents.requestSudo");
        if (sub === "new-conversation" && m === "POST")
          return t("apiCall.agents.clearConversation", { who });
        if (sub === "handoff" && m === "POST")
          return t("apiCall.agents.handoffFor", { who });
        if (sub === "command" && m === "POST") {
          const command = field("text")?.trim().split(/\s+/)[0];
          return command
            ? t("apiCall.agents.runCommandOn", {
                command: truncateLabel(command, 32),
                who,
              })
            : t("apiCall.agents.runCommand");
        }
        if (sub === "send-now" && m === "POST")
          return t("apiCall.agents.flushQueue", { who });
        if (sub === "abort" && m === "POST")
          return t("apiCall.agents.interrupt", { who });
        if (sub === "resume" && m === "POST")
          return t("apiCall.agents.resume", { who });
        if (sub === "sessions" && m === "GET")
          return t("apiCall.agents.sessions", { who });
        if (sub === "queue" && m === "GET")
          return t("apiCall.agents.readQueue", { who });
        if (sub === "terminal" && m === "GET")
          return t("apiCall.agents.terminalFor", { who });
        // /logs is one route with three modes, so the label is chosen from the
        // query rather than the path - "Search" would be wrong two thirds of
        // the time.
        if (sub === "logs" && m === "GET") {
          const q = query.get("q");
          if (q)
            return t("apiCall.agents.logsSearchFor", {
              who,
              query: truncateLabel(q, 32),
            });
          if (query.get("around"))
            return t("apiCall.agents.logsAround", { who });
          if (query.get("session"))
            return t("apiCall.agents.logsSession", { who });
          return t("apiCall.agents.logsList", { who });
        }
        if (sub === "move" && m === "POST")
          return t("apiCall.agents.move", { who });
        if (sub === "manager" && m === "PUT")
          return t("apiCall.agents.setManager", { who });
        if (sub === "revive" && m === "POST")
          return t("apiCall.agents.revive", { who });
      }
      if (segs.length === 4) {
        if (sub === "scheduled-messages" && m === "DELETE")
          return t("apiCall.agents.scheduledCancelFor", { who });
        if (sub === "queue" && m === "DELETE")
          return t("apiCall.agents.cancelQueued", { who });
        if (sub === "messages" && m === "PATCH")
          return t("apiCall.agents.editMessage", { who });
      }
    }
  }

  if (segs[0] === "users" && segs.length === 2 && m === "PATCH") {
    const name = field("name");
    if (name)
      return t("apiCall.users.renameNamed", { name: truncateLabel(name, 24) });
    // Before task 744fa64a this route also wrote the member's instructions:
    // cards in old transcripts.
    if (field("memberPrompt") !== null) return t("apiCall.users.updatePrompt");
  }

  if (segs[0] === "users" && segs.length === 1 && m === "POST") {
    const name = field("name");
    return name
      ? t("apiCall.users.createNamed", { name: truncateLabel(name, 24) })
      : t("apiCall.users.create");
  }

  if (segs[0] === "rooms") {
    if (segs.length === 1 && m === "POST") {
      const name = field("name");
      return name
        ? t("apiCall.rooms.createNamed", { name: truncateLabel(name, 24) })
        : t("apiCall.rooms.create");
    }
    if (segs.length === 2) {
      if (m === "PATCH") {
        const name = field("name");
        if (name)
          return t("apiCall.rooms.rename", { name: truncateLabel(name, 24) });
        if (req.bodyFields?.some((f) => f.key === "pet"))
          return t("apiCall.rooms.setPet");
        if (req.bodyFields?.some((f) => f.key === "skin" || f.key === "decor"))
          return t("apiCall.rooms.setSkin");
        return t("apiCall.rooms.update");
      }
      if (m === "DELETE") return t("apiCall.rooms.close");
    }
    if (segs.length === 3) {
      // An old route, gone in task 744fa64a: cards in old transcripts.
      if (segs[2] === "settings" && m === "PUT")
        return t("apiCall.rooms.updateSettings");
      if (segs[2] === "swap-desks" && m === "POST")
        return t("apiCall.rooms.swapDesks");
    }
  }

  if (segs[0] === "cronjobs") {
    if (segs.length === 1) {
      if (m === "GET") return t("apiCall.cronjobs.list");
      if (m === "POST") return t("apiCall.cronjobs.create");
    }
    if (segs.length === 2) {
      if (m === "GET") return t("apiCall.cronjobs.read");
      if (m === "PATCH") return t("apiCall.cronjobs.update");
      if (m === "DELETE") return t("apiCall.cronjobs.delete");
    }
    if (segs.length === 3 && segs[2] === "runs") {
      if (m === "GET") return t("apiCall.cronjobs.listRuns");
      if (m === "POST") return t("apiCall.cronjobs.triggerRun");
    }
    if (segs.length === 4 && segs[2] === "runs" && m === "GET")
      return t("apiCall.cronjobs.readRun");
  }
  if (segs.length === 1 && segs[0] === "cron-runs" && m === "GET")
    return t("apiCall.cronjobs.listRecentRuns");

  // The index keeps the static label; a page read names the page.
  if (segs.length === 2 && segs[0] === "agent-reference" && m === "GET")
    return t("apiCall.agentReference.readPage", {
      page: truncateLabel(segs[1], 32),
    });

  return null;
}

function displayValue(v: unknown): string {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return (s ?? "").replace(/\s+/g, " ");
}

// A request body resolved from something other than an inline `-d` flag -
// either a leading `jq ... |` producer stage or a heredoc feeding curl's
// stdin. Either concrete body fields (the source resolved to a literal object)
// or a note the card words from the catalog (see IsomuxCurlBodyNote).
type ResolvedBody =
  | { kind: "fields"; fields: CurlBodyField[] }
  | { kind: "note"; note: IsomuxCurlBodyNote };

/**
 * Read a JSON string literal starting at s[start] (which must be '"').
 * Returns the decoded value and the index just past the closing quote, or
 * null for anything that isn't a plain literal (jq `\(...)` interpolation,
 * bad escapes, unterminated).
 */
function readJsonString(
  s: string,
  start: number,
): { value: string; end: number } | null {
  let i = start + 1;
  while (i < s.length) {
    if (s[i] === "\\") {
      i += 2;
      continue;
    }
    if (s[i] === '"') {
      const raw = s.slice(start, i + 1);
      // jq string interpolation executes a jq expression - not a literal.
      if (raw.includes("\\(")) return null;
      try {
        const v: unknown = JSON.parse(raw);
        return typeof v === "string" ? { value: v, end: i + 1 } : null;
      } catch {
        return null;
      }
    }
    i++;
  }
  return null;
}

/**
 * Evaluate a jq program of the restricted shape `{key: value, ...}` where
 * each key is a bare identifier or string literal and each value is a $var
 * reference (looked up in `vars`), a string/number/true/false/null literal,
 * or a bare `.` (the whole input) when `dotValue` supplies what `.` holds -
 * the heredoc body or an `@file` marker for the `-Rs` slurp shapes.
 * Anything else - nesting, pipes, functions, interpolation, undefined vars,
 * `.` without a known input, `.foo` field access - returns null and the
 * caller falls back to the "body built with jq" note (or raw rendering).
 */
function resolveJqTemplate(
  program: string,
  vars: Record<string, string>,
  dotValue: string | null = null,
): CurlBodyField[] | null {
  const m = /^\s*\{([\s\S]*)\}\s*$/.exec(program);
  if (!m) return null;
  const inner = m[1];
  const fields: CurlBodyField[] = [];
  let i = 0;
  const n = inner.length;
  const ws = () => {
    while (i < n && /\s/.test(inner[i])) i++;
  };
  ws();
  if (i === n) return fields; // "{}"
  for (;;) {
    ws();
    let key: string;
    const km = /^[A-Za-z_][A-Za-z0-9_]*/.exec(inner.slice(i));
    if (km) {
      key = km[0];
      i += km[0].length;
    } else if (inner[i] === '"') {
      const str = readJsonString(inner, i);
      if (!str) return null;
      key = str.value;
      i = str.end;
    } else return null;
    ws();
    if (inner[i] !== ":") return null;
    i++;
    ws();
    let value: string;
    let vm: RegExpExecArray | null;
    if ((vm = /^\$[A-Za-z_][A-Za-z0-9_]*/.exec(inner.slice(i)))) {
      const name = vm[0].slice(1);
      if (!(name in vars)) return null;
      value = vars[name];
      i += vm[0].length;
    } else if (inner[i] === '"') {
      const str = readJsonString(inner, i);
      if (!str) return null;
      value = str.value;
      i = str.end;
    } else if ((vm = /^-?\d+(\.\d+)?/.exec(inner.slice(i)))) {
      value = vm[0];
      i += vm[0].length;
    } else if ((vm = /^(true|false|null)\b/.exec(inner.slice(i)))) {
      value = vm[1];
      i += vm[1].length;
    } else if (inner[i] === ".") {
      // Bare `.` = the whole slurped input. Only literal when the caller
      // knows what the input is; `.foo` / `.5` / `. | f` fail the parse at
      // the following separator check, which is the conservative outcome.
      if (dotValue === null) return null;
      value = dotValue;
      i++;
    } else return null;
    fields.push({ key, value: displayValue(value) });
    ws();
    if (i === n) return fields;
    if (inner[i] !== ",") return null;
    i++;
  }
}

// jq long flags that only shape output formatting; safe to accept and omit
// from the card.
const JQ_NEUTRAL_LONG = new Set([
  "--compact-output",
  "--raw-output",
  "--join-output",
  "--sort-keys",
  "--ascii-output",
  "--tab",
]);

// The short-flag equivalents (clusterable, e.g. -nc). The input-shaping
// flags n (--null-input), R (--raw-input), and s (--slurp) are handled
// explicitly in the cluster loop, not here.
const JQ_NEUTRAL_SHORT = "crjSa";

/**
 * Parse the tokens of a leading `jq` stage. Accepts only a narrow grammar:
 * neutral output flags, the input-shaping flags -n/--null-input,
 * -R/--raw-input, and -s/--slurp, --arg/--argjson name value,
 * --rawfile name path, exactly one program argument, and (in the -Rs slurp
 * shape only) one positional input file. Returns the body as concrete fields
 * when the program is a literal template and the input is known: with -n
 * there is no input, and with -Rs (raw slurp) `.` is the whole input -
 * either the heredoc body passed in `heredocBody` or an `@file` marker for a
 * positional file. Otherwise a "body built with jq" note; the note names any
 * files read (--rawfile, positional input) so a file read is never
 * concealed. A heredoc whose body can't be shown as fields returns null -
 * the body IS the payload, and a note would conceal it. Unknown flags (e.g.
 * -f reads a program file, --slurpfile) reject the whole parse.
 */
function parseJqInvocation(
  tokens: string[],
  heredocBody: string | null = null,
): ResolvedBody | null {
  let nullInput = false;
  let rawInput = false;
  let slurp = false;
  const vars: Record<string, string> = {};
  const readFiles: string[] = [];
  const inputFiles: string[] = [];
  let program: string | null = null;
  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === "--null-input") {
      nullInput = true;
      continue;
    }
    if (t === "--raw-input") {
      rawInput = true;
      continue;
    }
    if (t === "--slurp") {
      slurp = true;
      continue;
    }
    if (JQ_NEUTRAL_LONG.has(t)) continue;
    if (t === "--arg") {
      const name = tokens[i + 1];
      const value = tokens[i + 2];
      if (name === undefined || value === undefined) return null;
      vars[name] = value;
      i += 2;
      continue;
    }
    if (t === "--argjson") {
      const name = tokens[i + 1];
      const value = tokens[i + 2];
      if (name === undefined || value === undefined) return null;
      // --argjson values are JSON, and jq validates them EAGERLY: one invalid
      // value fails the whole jq invocation (even if the program never
      // references it), so curl would send an empty body. A card here would
      // misrepresent the request either way - reject to raw rendering.
      let parsed: unknown;
      try {
        parsed = JSON.parse(value);
      } catch {
        return null;
      }
      // Store the interpreted value (JSON string "hi" displays as hi, an
      // object as its compact JSON), matching how -d JSON bodies display.
      vars[name] = displayValue(parsed);
      i += 2;
      continue;
    }
    if (t === "--rawfile") {
      const name = tokens[i + 1];
      const path = tokens[i + 2];
      if (name === undefined || path === undefined) return null;
      vars[name] = `@${path}`;
      readFiles.push(path);
      i += 2;
      continue;
    }
    if (/^-[a-zA-Z]+$/.test(t)) {
      for (const ch of t.slice(1)) {
        if (ch === "n") nullInput = true;
        else if (ch === "R") rawInput = true;
        else if (ch === "s") slurp = true;
        else if (!JQ_NEUTRAL_SHORT.includes(ch)) return null;
      }
      continue;
    }
    if (t.startsWith("-")) return null;
    if (program === null) {
      program = t;
      continue;
    }
    inputFiles.push(t);
  }
  if (program === null) return null;

  // -Rs (and no -n): the whole raw input becomes one JSON string bound to
  // `.` - the manager-brief producer shape. Any other combination that
  // involves real input (positional files, a heredoc) models input semantics
  // we don't understand, and rejects.
  const rawSlurp = rawInput && slurp && !nullInput;
  if (heredocBody !== null) {
    // The heredoc body IS the payload: either the card shows it as a field,
    // or the whole parse bails to raw rendering. A note would conceal it.
    if (!rawSlurp || inputFiles.length > 0) return null;
    const fields = resolveJqTemplate(program, vars, heredocBody);
    return fields ? { kind: "fields", fields } : null;
  }
  if (inputFiles.length > 0) {
    if (!rawSlurp || inputFiles.length !== 1) return null;
    const file = inputFiles[0];
    const fields = resolveJqTemplate(program, vars, `@${file}`);
    if (fields) return { kind: "fields", fields };
    // Unresolved program: fall through to the note, which names the file so
    // the read is never concealed.
    readFiles.push(file);
  } else if (nullInput) {
    const fields = resolveJqTemplate(program, vars);
    if (fields) return { kind: "fields", fields };
  }
  return { kind: "note", note: { kind: "jq", readFiles } };
}

/**
 * Resolve a heredoc attached to curl's stdin (`curl -d @- <<'EOF' ... EOF`)
 * into a displayable body. A literal body (see the Heredoc type) is parsed as
 * JSON: a JSON object becomes card fields, mirroring the inline `-d '{...}'`
 * path. Anything else - non-object JSON, non-JSON text, or a non-literal body
 * whose shell expansions the card can't resolve - collapses to the note "body
 * from heredoc", which discloses that a body is present without claiming to
 * show its exact bytes. (A note is honest here because the whole heredoc IS the
 * body; contrast the jq-producer path, where the body seeds a field value and a
 * note would conceal which field it fills.)
 */
function resolveHeredocBody(heredoc: Heredoc): ResolvedBody {
  if (heredoc.literal) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(heredoc.body);
    } catch {
      parsed = undefined;
    }
    if (
      parsed !== undefined &&
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed)
    ) {
      return {
        kind: "fields",
        fields: Object.entries(parsed as Record<string, unknown>).map(
          ([key, value]) => ({ key, value: displayValue(value) }),
        ),
      };
    }
  }
  return { kind: "note", note: { kind: "heredoc" } };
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
function unwrapShellWrapper(command: string): string | null {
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
function outerExpandsBody(command: string): boolean {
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
function inlineShellFunction(command: string): string | null {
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

// The shell tool of each engine: Claude and Codex "Bash", OpenCode "shell"
// (and "bash" in its older builds). Each carries input.command.
const SHELL_TOOL_NAMES: ReadonlySet<string> = new Set([
  "Bash",
  "bash",
  "shell",
]);

/**
 * The office request a tool call makes: a shell tool whose command
 * parseIsomuxCurl reads. The chat's action cards and the server's usage split
 * (server/usage-split.ts) both read tool calls through it.
 */
export function shellIsomuxRequest(
  name: string,
  input: unknown,
  ports: readonly string[],
): IsomuxCurlRequest | null {
  if (!SHELL_TOOL_NAMES.has(name) || !input || typeof input !== "object")
    return null;
  const command = (input as { command?: unknown }).command;
  return typeof command === "string" ? parseIsomuxCurl(command, ports) : null;
}

/**
 * Parse a Bash command string; return a structured request if it is a single
 * curl invocation against the isomux server (optionally piped into a filter),
 * a `jq ... | curl ... -d @-` producer pipeline where jq builds the request
 * body - from --arg templates, a positional input file, or a heredoc
 * (`jq -Rs '{text: .}' <<'EOF' | curl ... -d @-`) - or a heredoc feeding curl
 * directly as its body (`curl ... -d @- <<'EOF'`). The curl may be followed by
 * `;`/`&&`-chained inspection commands (`> /tmp/out.json; wc -c /tmp/out.json`),
 * which are shown verbatim on the card. A single-statement
 * `bash -lc '<script>'` wrapper (how Codex issues every command) is unwrapped
 * and its script re-parsed. Null for everything else. `ports` is the set of
 * local ports the isomux server may listen on (default: the documented 4000).
 */
export function parseIsomuxCurl(
  command: string,
  ports: readonly string[] = ["4000"],
): IsomuxCurlRequest | null {
  return parseIsomuxCurlInner(command, ports, false);
}

/**
 * The recursive worker. `outerExpandedBody` is threaded through the wrapper
 * recursion: true when an outer wrapper's shell may have expanded a
 * `$`/backtick in the heredoc body (see outerExpandsBody). Kept unexported so
 * the public entry point keeps its two-argument contract.
 */
function parseIsomuxCurlInner(
  command: string,
  ports: readonly string[],
  outerExpandedBody: boolean,
): IsomuxCurlRequest | null {
  const inner = unwrapShellWrapper(command);
  if (inner !== null)
    return parseIsomuxCurlInner(
      inner,
      ports,
      outerExpandedBody || outerExpandsBody(command),
    );
  const inlined = inlineShellFunction(command);
  if (inlined !== null)
    return parseIsomuxCurlInner(inlined, ports, outerExpandedBody);
  // A recognized heredoc is stripped off before tokenizing; its body feeds
  // either a jq producer stage or curl's stdin (both checked below). When
  // extractHeredoc returns null, the untouched command's `<`/newline makes
  // tokenize() bail.
  const heredoc = extractHeredoc(command);
  // Peel off any trailing `;`/`&&` statements, but only when no heredoc is in
  // play: a heredoc body is not shell-quoted and may legitimately contain a
  // `;`, so splitting there would corrupt a shape that cards correctly today.
  // (extractHeredoc already requires its terminator to end the command, so a
  // heredoc WITH a trailing statement stays raw either way.)
  let statement = command;
  let trailingCommand: string | null = null;
  if (!heredoc) {
    const statements = splitStatements(command);
    if (statements) {
      const fallbackAt = statements.findIndex((st) => st.sep === "||");
      if (fallbackAt !== -1) {
        // One fallback request is useful in transcripts, but only when both
        // arms assert the same card summary. Keep curl out of the generic
        // trailing-command allowlist so `; curl ...` remains raw.
        if (fallbackAt !== 1 || statements.length !== 2) return null;
        const primary = parseIsomuxCurlInner(
          statements[0].text,
          ports,
          outerExpandedBody,
        );
        const fallback = parseIsomuxCurlInner(
          statements[1].text,
          ports,
          outerExpandedBody,
        );
        if (!primary || !fallback || !sameAssertedSummary(primary, fallback))
          return null;
        return withTrailing(
          primary,
          command.slice(statements[0].text.length).trim(),
        );
      }
      // Every statement after the first must be an allowed inspection command;
      // one stray `&& curl ...` (a second request the card could not describe)
      // or `&& git push` takes the whole command back to raw rendering.
      for (const st of statements.slice(1)) {
        if (!isSafeStage(st.text, TRAILING_COMMANDS, false)) return null;
      }
      statement = statements[0].text;
      // The statements are contiguous slices, so the remainder - separator
      // included - is exactly what the user typed.
      trailingCommand = command.slice(statement.length).trim();
    }
  }
  if (
    heredoc &&
    heredoc.literal &&
    outerExpandedBody &&
    /[$`]/.test(heredoc.body)
  ) {
    // An outer wrapper's shell already had a shot at this body, so the
    // extracted text is pre-expansion and can't be trusted as the sent bytes:
    // treat it as non-literal (curl-fed path notes it; jq-fed path stays raw).
    heredoc.literal = false;
  }
  const tokenized = tokenize(heredoc ? heredoc.line : statement, true);
  if (!tokenized) return null;
  const { tokens, pipeTail } = tokenized;
  if (tokens.length === 0) return null;
  if (tokens[0] === "curl") {
    // A heredoc attached to curl feeds its stdin as the request body
    // (`curl -d @- <<'EOF'`): resolve it to fields (literal JSON object) or a
    // note. parseCurlStage then enforces the single `-d @-` stdin read, so a
    // heredoc the curl never reads still bails to raw. No heredoc -> plain
    // curl, exactly as before.
    const stdinBody = heredoc ? resolveHeredocBody(heredoc) : null;
    return withTrailing(
      parseCurlStage(
        tokens,
        pipeTail,
        ports,
        stdinBody,
        tokenized.outputRedirect,
        heredoc?.literal ? heredoc.body : null,
      ),
      trailingCommand,
    );
  }
  if (tokens[0] === "jq") {
    // Producer pipeline: jq builds the JSON body, curl reads it from stdin.
    // A redirect on the jq stage itself (`jq ... > f | curl`) would starve
    // the pipe - nonsense, bail.
    if (pipeTail === null || tokenized.outputRedirect !== null) return null;
    // A non-literal heredoc would seed jq's `.` with pre-expansion text - the
    // card would misrender the field value. The producer path takes only
    // literal bodies; anything else stays raw.
    if (heredoc && !heredoc.literal) return null;
    const body = parseJqInvocation(tokens, heredoc?.body ?? null);
    if (body === null) return null;
    const next = tokenize(pipeTail.slice(1), true);
    if (!next || next.tokens[0] !== "curl") return null;
    return withTrailing(
      parseCurlStage(
        next.tokens,
        next.pipeTail,
        ports,
        body,
        next.outputRedirect,
      ),
      trailingCommand,
    );
  }
  return null;
}

function sameAssertedSummary(
  a: IsomuxCurlRequest,
  b: IsomuxCurlRequest,
): boolean {
  return (
    a.method === b.method &&
    a.path === b.path &&
    a.actionKey === b.actionKey &&
    JSON.stringify(a.bodyFields) === JSON.stringify(b.bodyFields) &&
    a.bodyRaw === b.bodyRaw &&
    // Structural: the note is an object now, so reference equality would call
    // two identical notes different and drop a card the parser did assert.
    JSON.stringify(a.bodyNote) === JSON.stringify(b.bodyNote) &&
    a.hasAuth === b.hasAuth &&
    a.outputFile === b.outputFile &&
    a.outputAppend === b.outputAppend
  );
}

/** Attach the verbatim trailing statements to a successfully parsed request. */
function withTrailing(
  req: IsomuxCurlRequest | null,
  trailingCommand: string | null,
): IsomuxCurlRequest | null {
  if (!req || !trailingCommand) return req;
  return { ...req, trailingCommand };
}

/**
 * Parse one tokenized curl invocation (plus its optional display pipe tail).
 * `stdinBody` is a body resolved from curl's stdin - a leading jq producer
 * stage or an attached heredoc; when present, the curl must read its body from
 * stdin via an @-interpreting data flag (`-d @-`) and `stdinBody` supplies
 * bodyFields/bodyNote.
 */
// The query parameters of a route that takes a text/plain body (RouteDef
// plainText on the server), or null for every other route.
function plainTextParams(
  method: string,
  path: string,
): Readonly<Record<string, PlainTextParamKind>> | null {
  const key = describeIsomuxRoute(method, path);
  if (key === "apiCall.agents.sendMessage") return MESSAGE_PLAIN_TEXT_PARAMS;
  if (key === "apiCall.inbox.messageTokenInbox") return INBOX_PLAIN_TEXT_PARAMS;
  if (key === "apiCall.asks.create") return ASK_CREATE_PLAIN_TEXT_PARAMS;
  if (key === "apiCall.asks.edit") return ASK_EDIT_PLAIN_TEXT_PARAMS;
  return null;
}

// The exact body bytes curl sends, or null when the card cannot know them: a
// file (`@path`), --data-urlencode, several parts, or stdin through a flag
// other than --data-binary (-d @- strips line breaks from what it reads).
function sentDataBytes(
  dataParts: string[],
  dataFlags: string[],
  formParts: string[],
  stdinText: string | null,
): string | null {
  if (dataParts.length !== 1 || formParts.length !== 0) return null;
  const [value] = dataParts;
  const [flag] = dataFlags;
  if (flag === "--data-urlencode") return null;
  if (flag === "--data-raw") return value;
  if (value === "@-")
    return flag === "--data-binary" && stdinText !== null
      ? `${stdinText}\n`
      : null;
  return value.startsWith("@") ? null : value;
}

function parseCurlStage(
  tokens: string[],
  pipeTail: string | null,
  ports: readonly string[],
  stdinBody: ResolvedBody | null,
  outputRedirect: OutputRedirect | null = null,
  // The literal text of a heredoc on curl's stdin, without the line break
  // that ends it; null when there is none or the shell expands it.
  stdinText: string | null = null,
): IsomuxCurlRequest | null {
  if (pipeTail !== null && !isSafePipeTail(pipeTail)) return null;

  let method: string | null = null;
  let url: string | null = null;
  let hasAuth = false;
  const dataParts: string[] = [];
  const dataFlags: string[] = []; // the flag that supplied each data part
  const formParts: string[] = [];
  let contentType: string | null = null;
  let getStyle = false; // -G/--get sends -d data as query params
  let stdinData = 0; // count of `@-` values seen via @-interpreting data flags
  let outputFromFlag: string | null = null; // -o/--output with a real path
  let viaAuthoritySocket = false; // --unix-socket to the office's

  const applyArg = (kind: ArgKind, value: string, flag = ""): boolean => {
    switch (kind) {
      case "method":
        if (method !== null) return false;
        method = value.toUpperCase();
        return true;
      case "header": {
        const name = value.split(":", 1)[0].trim().toLowerCase();
        if (!ALLOWED_HEADERS.has(name)) return false;
        if (name === "authorization" || name === "x-isomux-turn")
          hasAuth = true;
        if (name === "content-type") {
          // Two Content-Type headers: which one curl sends is not worth
          // modelling.
          if (contentType !== null) return false;
          contentType = value.slice(value.indexOf(":") + 1).trim();
        }
        return true;
      }
      case "data":
        if (value === "@-") stdinData++;
        dataParts.push(value);
        dataFlags.push(flag);
        return true;
      case "dataLiteral":
        dataParts.push(value);
        dataFlags.push(flag);
        return true;
      case "form":
        formParts.push(value);
        return true;
      case "url":
        if (url !== null) return false;
        url = value;
        return true;
      case "ignore":
        return true;
      case "output":
        // `/dev/null` discards silently. A real path is a file write - a
        // side effect - so it is accepted only when displayable verbatim
        // (REDIRECT_PATH_RE) and is surfaced on the card via outputFile.
        // One output target per command.
        if (value === "/dev/null") return true;
        if (outputFromFlag !== null || !REDIRECT_PATH_RE.test(value))
          return false;
        outputFromFlag = value;
        return true;
      case "dumpHeader":
        // Headers to stdout only; a file path rejects.
        return value === "-";
      case "socket":
        if (viaAuthoritySocket || !AUTHORITY_SOCKET_RE.test(value))
          return false;
        viaAuthoritySocket = true;
        return true;
      case "writeOut":
        // @file reads a format file; %output{file} (curl >= 8.3.0) writes
        // one. Plain formats like '%{http_code}' are output-text-only.
        return (
          !value.toLowerCase().includes("%output") && !value.startsWith("@")
        );
    }
  };

  for (let i = 1; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.startsWith("--")) {
      const eq = tok.indexOf("=");
      const name = eq === -1 ? tok : tok.slice(0, eq);
      if (BOOLEAN_LONG.has(name)) {
        if (eq !== -1) return null;
        if (name === "--get") getStyle = true;
        continue;
      }
      const kind = ARG_LONG[name];
      if (!kind) return null;
      const value = eq !== -1 ? tok.slice(eq + 1) : tokens[++i];
      if (value === undefined) return null;
      if (!applyArg(kind, value, name)) return null;
      continue;
    }
    if (tok.startsWith("-") && tok.length > 1) {
      // Cluster of short flags, e.g. -sS, -fsSL, -sXPOST. A value-taking flag
      // ends the cluster: the rest of the token (or the next token) is its
      // value, matching curl's own parsing.
      for (let j = 1; j < tok.length; j++) {
        const ch = tok[j];
        if (BOOLEAN_SHORT.has(ch)) {
          if (ch === "G") getStyle = true;
          continue;
        }
        const kind = ARG_SHORT[ch];
        if (!kind) return null;
        const attached = tok.slice(j + 1);
        const value = attached !== "" ? attached : tokens[++i];
        if (value === undefined) return null;
        if (!applyArg(kind, value, `-${ch}`)) return null;
        break;
      }
      continue;
    }
    // Positional argument: the URL.
    if (!applyArg("url", tok)) return null;
  }

  if (url === null) return null;
  let path: string | null;
  if (viaAuthoritySocket) {
    const m = AUTHORITY_URL_RE.exec(url);
    path = m ? (m[1] ?? "/") : null;
    if (path !== null && !path.startsWith("/")) path = `/${path}`;
  } else path = matchIsomuxUrl(url, new Set(ports));
  if (path === null) return null;

  if (stdinBody !== null) {
    // The stdin body must actually be the request body: exactly one body
    // argument, `@-`, via an @-interpreting data flag, not diverted to the
    // query string by -G. Anything else and the card would attribute the
    // producer/heredoc body to a request that doesn't carry it.
    if (
      stdinData !== 1 ||
      dataParts.length !== 1 ||
      formParts.length !== 0 ||
      getStyle
    )
      return null;
  }

  const hasBody = !getStyle && (dataParts.length > 0 || formParts.length > 0);
  const resolvedMethod = method ?? (hasBody ? "POST" : "GET");

  let bodyFields: CurlBodyField[] | null = null;
  let bodyRaw: string | null = null;
  let bodyNote: IsomuxCurlBodyNote | null = null;
  const plainParams = plainTextParams(resolvedMethod, path);
  if (plainParams !== null) {
    // A plain-text route: read body and query the way the server does
    // (shared/plain-text-form.ts). A request the server refuses stays raw.
    const sent = !hasBody
      ? ""
      : sentDataBytes(dataParts, dataFlags, formParts, stdinText);
    // Unknown bytes on the text/plain form (a file, `-d @-`, which strips
    // line breaks): the card cannot show the message, so the paths below
    // note or show the body as they do for any route.
    if (sent !== null || !isTextPlain(contentType ?? "")) {
      const q = path.indexOf("?");
      const form = readPlainTextForm(
        plainParams,
        contentType ?? "",
        q === -1 ? "" : path.slice(q).split("#")[0],
        sent ?? "",
      );
      if (form.kind === "error") return null;
      if (form.kind === "text")
        bodyFields = Object.entries(form.body).map(([key, value]) => ({
          key,
          value: displayValue(value),
        }));
    }
  }
  if (bodyFields !== null) {
    // The plain-text form above already read the body.
  } else if (stdinBody !== null) {
    if (stdinBody.kind === "fields") bodyFields = stdinBody.fields;
    else bodyNote = stdinBody.note;
  } else if (hasBody) {
    if (formParts.length > 0) {
      bodyFields = formParts.map((part) => {
        const eq = part.indexOf("=");
        return eq === -1
          ? { key: part, value: "" }
          : { key: part.slice(0, eq), value: displayValue(part.slice(eq + 1)) };
      });
    } else {
      const raw = dataParts.length === 1 ? dataParts[0] : dataParts.join("&");
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = undefined;
      }
      if (
        parsed !== undefined &&
        typeof parsed === "object" &&
        parsed !== null &&
        !Array.isArray(parsed)
      ) {
        bodyFields = Object.entries(parsed as Record<string, unknown>).map(
          ([key, value]) => ({ key, value: displayValue(value) }),
        );
      } else {
        bodyRaw = raw;
      }
    }
  }

  // One output target per command, from either the shell redirect or -o.
  if (outputRedirect !== null && outputFromFlag !== null) return null;
  const outputFile = outputRedirect?.path ?? outputFromFlag;
  // Output to a file AND a display pipe is shell-legal but nonsense for the
  // patterns we card (the pipe would receive nothing) - bail to raw.
  if (outputFile !== null && pipeTail !== null) return null;

  return {
    method: resolvedMethod,
    path,
    actionKey: describeIsomuxRoute(resolvedMethod, path),
    bodyFields,
    bodyRaw,
    hasAuth,
    pipeTail,
    bodyNote,
    outputFile,
    outputAppend: outputRedirect?.append ?? false,
    // Filled in by withTrailing() once the whole command has been split; a
    // single curl stage on its own never has trailing statements.
    trailingCommand: null,
  };
}
