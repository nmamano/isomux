// The files an awk program reads and writes and the command lines it runs,
// where the program names them as literal strings (task e2daebfa):
// - `getline < "f"` reads f, and `@include "f"` reads the program file f;
// - print or printf `> "f"` or `>> "f"` writes f;
// - `system("…")`, print or printf `| "…"` or `|& "…"`, and `"…" | getline`
//   or `"…" |& getline` run a command line through sh.
// A literal is one string, several strings side by side (awk joins them),
// or either in parentheses. `@include "inplace"` turns on gawk's in-place
// edit. A computed name (`print > $1`, `system("rm " f)`) is not followed, as a
// value an interpreter computes is not. The lexer tells a regex literal from
// division and skips comments, so `/print > "x"/` and `# print > "x"` are no
// redirections, and a `>` outside a print statement is a comparison.

export type AwkEffects = {
  reads: string[];
  writes: string[];
  commands: string[];
  /** `@include "inplace"`: gawk edits its file operands in place. */
  inplace: boolean;
};

type Token = {
  kind: "string" | "regex" | "name" | "number" | "op" | "end";
  text: string;
};

// Words after which a `/` starts a regex, not a division.
const KEYWORDS = new Set([
  "print",
  "printf",
  "return",
  "case",
  "in",
  "getline",
  "if",
  "while",
  "for",
  "do",
  "else",
  "delete",
  "exit",
  "next",
  "nextfile",
  "function",
  "func",
  "BEGIN",
  "END",
  "BEGINFILE",
  "ENDFILE",
]);

const TWO_CHAR_OPS = [
  "|&",
  ">>",
  ">=",
  "<=",
  "==",
  "!=",
  "&&",
  "||",
  "++",
  "--",
  "+=",
  "-=",
  "*=",
  "%=",
  "^=",
  "**",
  "!~",
];

function isOperand(token: Token | undefined): boolean {
  if (!token) return false;
  if (token.kind === "name") return !KEYWORDS.has(token.text);
  if (token.kind === "op") return token.text === ")" || token.text === "]";
  return token.kind !== "end";
}

function tokenize(program: string): Token[] {
  const tokens: Token[] = [];
  const n = program.length;
  let i = 0;
  while (i < n) {
    const c = program[i];
    if (c === " " || c === "\t" || c === "\r") {
      i++;
      continue;
    }
    if (c === "\\" && program[i + 1] === "\n") {
      i += 2;
      continue;
    }
    if (c === "\n" || c === ";") {
      tokens.push({ kind: "end", text: c });
      i++;
      continue;
    }
    if (c === "#") {
      while (i < n && program[i] !== "\n") i++;
      continue;
    }
    if (c === '"') {
      let text = "";
      i++;
      while (i < n && program[i] !== '"') {
        if (program[i] === "\\" && i + 1 < n) {
          const next = program[i + 1];
          text += next === "n" ? "\n" : next === "t" ? "\t" : next;
          i += 2;
          continue;
        }
        text += program[i++];
      }
      i++;
      tokens.push({ kind: "string", text });
      continue;
    }
    if (c === "/" && !isOperand(tokens.at(-1))) {
      let text = "";
      let bracket = false;
      i++;
      while (i < n && (bracket || program[i] !== "/") && program[i] !== "\n") {
        if (program[i] === "\\" && i + 1 < n) {
          text += program.slice(i, i + 2);
          i += 2;
          continue;
        }
        if (program[i] === "[") bracket = true;
        else if (program[i] === "]") bracket = false;
        text += program[i++];
      }
      i++;
      tokens.push({ kind: "regex", text });
      continue;
    }
    const name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(program.slice(i))?.[0];
    if (name) {
      tokens.push({ kind: "name", text: name });
      i += name.length;
      continue;
    }
    const number = /^(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/.exec(
      program.slice(i),
    )?.[0];
    if (number) {
      tokens.push({ kind: "number", text: number });
      i += number.length;
      continue;
    }
    const two = program.slice(i, i + 2);
    if (TWO_CHAR_OPS.includes(two)) {
      tokens.push({ kind: "op", text: two });
      i += 2;
      continue;
    }
    tokens.push({ kind: "op", text: c });
    i++;
  }
  return tokens;
}

/** True when the token at `k` ends what came before: no concatenation
 *  follows it. */
function endsExpression(tokens: Token[], k: number): boolean {
  const next = tokens[k];
  if (!next) return true;
  if (next.kind === "string" || next.kind === "number") return false;
  if (next.kind === "name") return KEYWORDS.has(next.text);
  return !(next.kind === "op" && (next.text === "$" || next.text === "("));
}

/**
 * A literal starting at `k`: strings side by side, optionally in
 * parentheses, with the index after it. null when anything but strings
 * makes it up (`"a" x`, `("a" $1)`).
 */
function literalAt(
  tokens: Token[],
  k: number,
): { text: string; next: number } | null {
  const paren = tokens[k]?.kind === "op" && tokens[k].text === "(";
  let j = paren ? k + 1 : k;
  let text = "";
  const start = j;
  while (tokens[j]?.kind === "string") text += tokens[j++].text;
  if (j === start) return null;
  if (paren) {
    if (!(tokens[j]?.kind === "op" && tokens[j].text === ")")) return null;
    j++;
  }
  return endsExpression(tokens, j) ? { text, next: j } : null;
}

/** A literal that ends at `k` (inclusive), read backwards: strings side by
 *  side, with nothing joined before them. */
function literalEndingAt(tokens: Token[], k: number): string | null {
  let j = k;
  let text = "";
  while (tokens[j]?.kind === "string") text = tokens[j--].text + text;
  if (j === k) return null;
  return isOperand(tokens[j]) ? null : text;
}

export function awkProgramEffects(program: string): AwkEffects {
  const tokens = tokenize(program);
  const effects: AwkEffects = {
    reads: [],
    writes: [],
    commands: [],
    inplace: false,
  };
  const isOp = (t: Token | undefined, ...texts: string[]) =>
    t?.kind === "op" && texts.includes(t.text);
  for (let k = 0; k < tokens.length; k++) {
    const token = tokens[k];
    if (
      isOp(token, "@") &&
      tokens[k + 1]?.kind === "name" &&
      tokens[k + 1].text === "include" &&
      tokens[k + 2]?.kind === "string"
    ) {
      const file = tokens[k + 2].text;
      if (/^inplace(?:\.awk)?$/.test(file)) effects.inplace = true;
      effects.reads.push(file);
      continue;
    }
    if (token.kind === "name" && token.text === "getline") {
      // getline [var] < "file"
      let j = k + 1;
      if (tokens[j]?.kind === "name" && !KEYWORDS.has(tokens[j].text)) j++;
      else if (isOp(tokens[j], "$")) j += 2;
      if (isOp(tokens[j], "<")) {
        const file = literalAt(tokens, j + 1);
        if (file) effects.reads.push(file.text);
      }
      // "cmd" | getline, "cmd" |& getline
      if (isOp(tokens[k - 1], "|", "|&")) {
        const line = literalEndingAt(tokens, k - 2);
        if (line !== null) effects.commands.push(line);
      }
      continue;
    }
    if (
      token.kind === "name" &&
      token.text === "system" &&
      isOp(tokens[k + 1], "(")
    ) {
      const line = literalAt(tokens, k + 1);
      if (line) effects.commands.push(line.text);
      continue;
    }
    if (
      token.kind === "name" &&
      (token.text === "print" || token.text === "printf")
    ) {
      // The statement's redirection: > >> | or |& at depth 0, then a
      // literal that ends the statement.
      let depth = 0;
      for (let j = k + 1; j < tokens.length; j++) {
        const t = tokens[j];
        if (t.kind === "end") break;
        if (t.kind !== "op") continue;
        if (t.text === "(" || t.text === "[") depth++;
        else if (t.text === ")" || t.text === "]") depth--;
        else if (depth === 0 && (t.text === "}" || t.text === "{")) break;
        else if (depth === 0 && [">", ">>", "|", "|&"].includes(t.text)) {
          const target = literalAt(tokens, j + 1);
          const after = target ? tokens[target.next] : undefined;
          const ends = !after || after.kind === "end" || isOp(after, "}");
          if (target && ends)
            (t.text.startsWith("|") ? effects.commands : effects.writes).push(
              target.text,
            );
          break;
        }
      }
    }
  }
  return effects;
}
