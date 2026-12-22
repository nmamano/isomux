// How a word is quoted as written, and the same word quoted so bash makes
// it one word (task 8a808f7d; per expansion: task 84e05fad).

import type { ShellWord } from "./safety-policy-words.ts";

// The offset after the quoted part that opens at k in raw ('...' or "...",
// with its $(), backticks and escapes), or -1.
function quotedPartEnd(raw: string, k: number): number {
  if (raw[k] === "'") {
    const end = raw.indexOf("'", k + 1);
    return end === -1 ? -1 : end + 1;
  }
  if (raw[k] !== '"') return -1;
  k++;
  for (;;) {
    if (k >= raw.length) return -1;
    const ch = raw[k];
    if (ch === '"') return k + 1;
    if (ch === "\\") k += 2;
    else if (ch === "`") {
      const end = raw.indexOf("`", k + 1);
      if (end === -1) return -1;
      k = end + 1;
    } else if (raw.startsWith("$(", k)) {
      let depth = 0;
      for (; k < raw.length; k++) {
        if (raw[k] === "(") depth++;
        else if (raw[k] === ")" && --depth === 0) break;
      }
      k++;
    } else k++;
  }
}

/**
 * Whether the text of a word from offset `from` is all inside quotes as
 * written: "..." (with its $ and $() inside) or '...', after a literal
 * prefix bash does not change. bash then makes it one word, with no field
 * splitting and no glob. plain: unquoted text that bash does not change
 * (no space, quote, expansion, glob, brace or ~) may come between the
 * quoted parts, as in a/"$f".png.
 */
export function quotedThroughout(
  word: ShellWord,
  from: number,
  plain = false,
): boolean {
  const raw = word.raw;
  const prefix = word.text.slice(0, from);
  if (raw === undefined || raw.slice(0, from) !== prefix) return false;
  if (/[$`*?[\]{}]/.test(prefix)) return false;
  let k = from;
  if (k === raw.length) return false;
  while (k < raw.length) {
    if (plain && /[^\s"'$`\\*?[\]{}~]/.test(raw[k])) k++;
    else k = quotedPartEnd(raw, k);
    if (k === -1) return false;
  }
  return true;
}

/**
 * The word as written with its unquoted rest in double quotes, where that
 * makes it quoted throughout from `from` with the same text: the rest is
 * plain text and expansions that give one word in quotes (no "$@"), with
 * no quote, escape, glob, brace or tilde. plain: plain text may stay
 * between quoted parts (quotedThroughout); where the rest is not all
 * unquoted, each bare expansion goes in double quotes of its own
 * ('{"t":"'"$T"'"}', task 84e05fad). Else null.
 */
export function quotedWord(
  word: ShellWord,
  from: number,
  plain = false,
): string | null {
  const whole = quotedRest(word, from);
  return whole ?? (plain ? quotedExpansions(word, from) : null);
}

/** The end of the expansion that starts at j in text ($NAME, ${...},
 *  $(...), `...`), or -1 where it is none, or where it gives a word per
 *  value even in quotes ("$@", "$*", "${a[@]}"). */
function bareExpansionEnd(text: string, j: number): number {
  const closing = (open: string, close: string) => {
    let depth = 0;
    for (let i = j + 1; i < text.length; i++) {
      if (text[i] === open) depth++;
      else if (text[i] === close && --depth === 0) return i + 1;
    }
    return -1;
  };
  if (text[j] === "`") {
    const end = text.indexOf("`", j + 1);
    return end === -1 ? -1 : end + 1;
  }
  const next = text[j + 1] ?? "";
  if (next === "(") return closing("(", ")");
  if (next === "{") {
    const end = closing("{", "}");
    return end === -1 || /[@*]\]/.test(text.slice(j, end)) ? -1 : end;
  }
  const name = /^[A-Za-z_]\w*|^[0-9#?$!-]/.exec(text.slice(j + 1));
  return name ? j + 1 + name[0].length : -1;
}

/** The word as written with each bare expansion from `from` in double
 *  quotes of its own, where the rest is quoted parts and plain text bash
 *  does not change (quotedThroughout with plain). Else null. */
function quotedExpansions(word: ShellWord, from: number): string | null {
  const raw = word.raw;
  if (raw === undefined) return null;
  let out = raw.slice(0, from);
  let changed = false;
  for (let k = from; k < raw.length;) {
    const ch = raw[k];
    if (ch === "'" || ch === '"') {
      const end = quotedPartEnd(raw, k);
      if (end === -1) return null;
      out += raw.slice(k, end);
      k = end;
    } else if (ch === "$" || ch === "`") {
      const end = bareExpansionEnd(raw, k);
      if (end === -1) return null;
      out += `"${raw.slice(k, end)}"`;
      changed = true;
      k = end;
    } else {
      out += ch;
      k++;
    }
  }
  return changed && quotedThroughout({ ...word, raw: out }, from, true)
    ? out
    : null;
}

/** quotedWord with the whole unquoted rest in one pair of quotes. */
function quotedRest(word: ShellWord, from: number): string | null {
  const raw = word.raw;
  if (raw === undefined) return null;
  let k = from;
  while (raw[k] === "'" || raw[k] === '"') {
    k = quotedPartEnd(raw, k);
    if (k === -1) return null;
  }
  const rest = raw.slice(k);
  if (!rest.startsWith("$") && !rest.startsWith("`")) return null;
  // The end of the $(...) or ${...} that opens at j, or -1.
  const closing = (j: number, open: string, close: string) => {
    let depth = 0;
    for (let i = j + 1; i < rest.length; i++) {
      if (rest[i] === open) depth++;
      else if (rest[i] === close && --depth === 0) return i;
    }
    return -1;
  };
  for (let j = 0; j < rest.length;) {
    const ch = rest[j];
    if (ch === "$") {
      const next = rest[j + 1] ?? "";
      if (next === "(" || next === "{") {
        const end = closing(j, next, next === "(" ? ")" : "}");
        // ${a[@]} makes a word per value, even quoted.
        if (end === -1 || (next === "{" && rest.slice(j, end).includes("@")))
          return null;
        j = end + 1;
      } else if (/[A-Za-z_]/.test(next)) {
        j += 2;
        while (j < rest.length && /\w/.test(rest[j])) j++;
      } else if (/[0-9#?$!-]/.test(next)) j += 2;
      // "$@" makes a word per value; $'...' and $"..." are quotes.
      else return null;
    } else if (ch === "`") {
      const end = rest.indexOf("`", j + 1);
      if (end === -1) return null;
      j = end + 1;
    } else if (/["'\\*?[\]{}~\s]/.test(ch)) return null;
    else j++;
  }
  const quoted = `${raw.slice(0, k)}"${rest}"`;
  return quotedThroughout({ ...word, raw: quoted }, from) ? quoted : null;
}

/**
 * Whether the word's text opens with a ~ that bash leaves as a name (task
 * 3a80e07f). true: bash leaves the ~ as a name, as the raw word does not
 * open with a tilde prefix bash expands (an unquoted ~ at the start, or
 * after NAME= of a word that looks like an assignment, with no quote or
 * backslash before the first /). A raw that opens with a brace ({~,x})
 * reads as true while bash expands it: the caller only adds the name
 * reading and keeps the home one. No raw: false.
 */
export function literalTilde(word: ShellWord): boolean {
  if (!word.text.startsWith("~") || word.raw === undefined) return false;
  return !/^(?:[A-Za-z_][A-Za-z0-9_]*=)?~[^/'"\\]*(?:\/|$)/.test(word.raw);
}
