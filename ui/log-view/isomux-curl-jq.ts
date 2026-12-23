// Request bodies that parseIsomuxCurl (isomux-curl.ts) reads from curl's stdin: a
// jq program or a heredoc.

import type { CurlBodyField, IsomuxCurlBodyNote } from "./isomux-curl.ts";
import type { Heredoc } from "./isomux-curl-shell.ts";

export function displayValue(v: unknown): string {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return (s ?? "").replace(/\s+/g, " ");
}

// A request body resolved from something other than an inline `-d` flag -
// either a leading `jq ... |` producer stage or a heredoc feeding curl's
// stdin. Either concrete body fields (the source resolved to a literal object)
// or a note the card words from the catalog (see IsomuxCurlBodyNote).
export type ResolvedBody =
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
export function parseJqInvocation(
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
export function resolveHeredocBody(heredoc: Heredoc): ResolvedBody {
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
