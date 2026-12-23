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
//
// The shell reader is isomux-curl-shell.ts, the jq programs and heredoc bodies
// isomux-curl-jq.ts, the route labels isomux-curl-labels.ts, and the card's
// sentences isomux-curl-humanize.ts.

import {
  ASK_CREATE_PLAIN_TEXT_PARAMS,
  ASK_EDIT_PLAIN_TEXT_PARAMS,
  INBOX_PLAIN_TEXT_PARAMS,
  MESSAGE_PLAIN_TEXT_PARAMS,
  isTextPlain,
  readPlainTextForm,
  type PlainTextParamKind,
} from "../../shared/plain-text-form.ts";
import {
  type RouteLabelKey,
  describeIsomuxRoute,
} from "./isomux-curl-labels.ts";
import {
  type OutputRedirect,
  REDIRECT_PATH_RE,
  tokenize,
  splitStatements,
  extractHeredoc,
  TRAILING_COMMANDS,
  isSafePipeTail,
  isSafeStage,
  unwrapShellWrapper,
  outerExpandsBody,
  inlineShellFunction,
} from "./isomux-curl-shell.ts";
import {
  displayValue,
  type ResolvedBody,
  parseJqInvocation,
  resolveHeredocBody,
} from "./isomux-curl-jq.ts";

export type CurlBodyField = { key: string; value: string };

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
