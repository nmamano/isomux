// The conformance block of a TLA+ spec: the code constants the spec copies,
// written as literals between two marker comments. Each
// formal/*/conformance.test.ts reads its block with this parser and compares
// every value with the code.

// A TLA+ literal: a string, a natural number, a set {..} or a sequence
// <<..>>. The parser reads only these; printTla also writes a boolean and a
// record [k |-> v, ..].
export type TlaValue =
  | { kind: "string"; value: string }
  | { kind: "number"; value: number }
  | { kind: "set"; items: TlaValue[] }
  | { kind: "seq"; items: TlaValue[] }
  | { kind: "bool"; value: boolean }
  | { kind: "record"; fields: Record<string, TlaValue> };

export const BEGIN = "\\* BEGIN CONFORMANCE";
export const END = "\\* END CONFORMANCE";

// TLA+ text without its line comments.
export const withoutComments = (text: string): string =>
  text
    .split("\n")
    .map((line) => line.replace(/\\\*.*$/, ""))
    .join("\n");

// The text of the spec after the block: the model that reads the copies.
export function afterBlock(source: string): string {
  const end = source.indexOf(END);
  if (end < 0) throw new Error("no conformance block");
  return withoutComments(source.slice(end + END.length));
}

// The definitions between the markers, by name. Throws on anything that is
// not a literal, so a definition the test cannot read fails instead of
// passing as empty.
export function parseConformanceBlock(source: string): Map<string, TlaValue> {
  const start = source.indexOf(BEGIN);
  const end = source.indexOf(END);
  if (start < 0 || end < start) throw new Error("no conformance block");
  const body = withoutComments(source.slice(start + BEGIN.length, end));
  const defs = new Map<string, TlaValue>();
  const heads = [...body.matchAll(/^([A-Z][A-Z0-9_]*)\s*==/gm)];
  if (body.slice(0, heads[0]?.index ?? body.length).trim() !== "")
    throw new Error("text before the first definition");
  heads.forEach((head, i) => {
    const name = head[1];
    const from = head.index + head[0].length;
    const to = heads[i + 1]?.index ?? body.length;
    if (defs.has(name)) throw new Error(`${name} is defined twice`);
    defs.set(name, parseLiteral(body.slice(from, to), name));
  });
  return defs;
}

function parseLiteral(text: string, name: string): TlaValue {
  // A bare word stops at a bracket or comma, so {1, 2} splits.
  const tokens = text.match(/<<|>>|[{},]|"[^"\\]*"|[^\s{},"<>]+|\S/g) ?? [];
  let pos = 0;
  const fail = (why: string): never => {
    throw new Error(`${name}: ${why} at token ${pos} (${tokens[pos]})`);
  };
  const value = (): TlaValue => {
    const token = tokens[pos++];
    if (token === undefined) return fail("unexpected end");
    if (/^"[^"\\]*"$/.test(token))
      return { kind: "string", value: token.slice(1, -1) };
    if (/^\d+$/.test(token)) return { kind: "number", value: Number(token) };
    if (token !== "{" && token !== "<<") return fail("not a literal");
    const close = token === "{" ? "}" : ">>";
    const items: TlaValue[] = [];
    if (tokens[pos] === close) {
      pos++;
    } else {
      for (;;) {
        items.push(value());
        const next = tokens[pos++];
        if (next === close) break;
        if (next !== ",") fail(`expected , or ${close}`);
      }
    }
    return { kind: token === "{" ? "set" : "seq", items };
  };
  const result = value();
  if (pos !== tokens.length) fail("text after the literal");
  return result;
}

export function str(v: TlaValue, name: string): string {
  if (v.kind !== "string") throw new Error(`${name}: expected a string`);
  return v.value;
}

export function num(v: TlaValue, name: string): number {
  if (v.kind !== "number") throw new Error(`${name}: expected a number`);
  return v.value;
}

// The strings of a set or sequence, in source order.
export function strings(v: TlaValue, name: string): string[] {
  if (v.kind !== "set" && v.kind !== "seq")
    throw new Error(`${name}: expected a set or sequence`);
  return v.items.map((item) => str(item, name));
}

// A set of strings, sorted, with no element given twice.
export function stringSet(v: TlaValue, name: string): string[] {
  if (v.kind !== "set") throw new Error(`${name}: expected a set`);
  const items = strings(v, name);
  const twice = items.find((item, i) => items.indexOf(item) !== i);
  if (twice !== undefined) throw new Error(`${name}: ${twice} is given twice`);
  return [...items].sort();
}

// A map {<<k, v>>, ..}: each key exactly once.
export function stringMap(v: TlaValue, name: string): Record<string, string> {
  if (v.kind !== "set") throw new Error(`${name}: expected a set of pairs`);
  const out: Record<string, string> = {};
  for (const pair of v.items) {
    if (pair.kind !== "seq" || pair.items.length !== 2)
      throw new Error(`${name}: expected <<key, value>>`);
    const [k, val] = strings(pair, name) as [string, string];
    if (k in out) throw new Error(`${name}: key ${k} is given twice`);
    out[k] = val;
  }
  return out;
}

// The TLA+ text of a value (formal/authority/trace.ts writes its lines with
// it).
export function printTla(v: TlaValue): string {
  switch (v.kind) {
    case "string":
      if (/["\\\n]/.test(v.value))
        throw new Error(`printTla: ${JSON.stringify(v.value)} needs an escape`);
      return `"${v.value}"`;
    case "number":
      return String(v.value);
    case "bool":
      return v.value ? "TRUE" : "FALSE";
    case "set":
      return `{${v.items.map(printTla).join(", ")}}`;
    case "seq":
      return `<<${v.items.map(printTla).join(", ")}>>`;
    case "record": {
      const fields = Object.entries(v.fields);
      // TLA+ has no empty record: a function with an empty domain.
      if (fields.length === 0) return "[x \\in {} |-> TRUE]";
      return `[${fields.map(([k, f]) => `${k} |-> ${printTla(f)}`).join(", ")}]`;
    }
  }
}
