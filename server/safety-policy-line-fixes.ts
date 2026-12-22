/**
 * How a refusal rewrites a line: a word replaced, words moved, and the fixed
 * line of a payload put back into the word that holds it.
 */

import type { ShellSyntax, ShellWord } from "./safety-policy-words.ts";
import type { PolicyDecision } from "./safety-policy-core.ts";
import { lineFixes } from "./safety-policy-denials.ts";
import { singleQuoted } from "./safety-policy-runners.ts";

/**
 * The rewrites of a line that a refusal may show. rewritable: the line is
 * the member's own, or the whole text of one word of it.
 */
export function lineRewrites(
  command: string,
  stripped: string,
  syntax: ShellSyntax[],
  rewritable: boolean,
) {
  // The words a refusal can rewrite in place: those of the line as the
  // member wrote it, also in its $( ), <( ), >( ) and backtick bodies (task
  // 974db8ae), not of a payload or a line with a heredoc body (task
  // fbfeac7f).
  // In a line with a heredoc, the words before the first body keep their
  // place in the stripped text (task 024ad5ad: sqlite3 -safe <<'EOF').
  const editable = new Set<ShellWord>();
  let same = 0;
  while (same < stripped.length && stripped[same] === command[same]) same++;
  const addEditable = (nodes: ShellSyntax[]) => {
    for (const token of nodes)
      if ("words" in token) {
        for (const word of token.words)
          if (word.span && (stripped === command || word.span[1] <= same))
            editable.add(word);
        token.substitutions.forEach(addEditable);
      }
  };
  if (rewritable) addEditable(syntax);
  // In a backtick body, bash removes a backslash before a backslash, a
  // backtick or $ before it parses the body: a fix with such a pair or a
  // backtick is not placed there, so bash reads the fix as the check does.
  const placeable = (word: ShellWord, fixed: string) =>
    editable.has(word) && !(word.backquoted && /`|\\[\\$`]/.test(fixed));
  // The line with a word as written replaced by `fixed`, or null.
  // from: an earlier word the fix replaces too (an option it joins).
  const rewrite = (
    word: ShellWord,
    fixed: string,
    from?: ShellWord,
  ): string | null => {
    const span = word.span;
    if (!placeable(word, fixed) || !span || word.raw === undefined) return null;
    if (command.slice(span[0], span[1]) !== word.raw) return null;
    let start = span[0];
    if (from) {
      const first = from.span;
      if (!editable.has(from) || !first || from.raw === undefined) return null;
      if (command.slice(first[0], first[1]) !== from.raw) return null;
      start = first[0];
    }
    return command.slice(0, start) + fixed + command.slice(span[1]);
  };
  // A refusal from a line this line runs: its fixed line, if any, goes
  // back into the word that holds the whole line, single-quoted, and the
  // refusal shows the outer line. Any other inner fixed line is dropped:
  // it is not a line of this command (task 00dfd2b1).
  const outerFix = (
    inner: PolicyDecision,
    word: ShellWord | undefined,
  ): PolicyDecision => {
    const fix = lineFixes.get(inner);
    if (!fix) return inner;
    const outer = { ...inner };
    const line = word ? rewrite(word, singleQuoted(fix.line)) : null;
    if (line !== null) {
      const second =
        fix.second === undefined
          ? null
          : rewrite(word!, singleQuoted(fix.second));
      lineFixes.set(outer, {
        line,
        shown: fix.shown,
        ...(second !== null ? { second } : {}),
      });
    }
    return outer;
  };
  // The line with the words `moved` taken from their places and put, with
  // the end of options `marker` after them (empty when the last moved word
  // is one), right before `word`, or null
  // (task 84e05fad). Each word must be as written on the line.
  const moveRewrite = (
    word: ShellWord,
    moved: ShellWord[],
    marker: string,
  ): string | null => {
    const spans: [number, number][] = [];
    for (const one of [word, ...moved]) {
      const span = one.span;
      if (!editable.has(one) || !span || one.raw === undefined) return null;
      if (command.slice(span[0], span[1]) !== one.raw) return null;
      spans.push(span);
    }
    const at = spans[0][0];
    let line = command;
    // The moved words come after the word: take them from the last, each
    // with the blanks before it.
    for (const [start, end] of spans.slice(1).sort((a, b) => b[0] - a[0])) {
      let from = start;
      while (from > at && /[ \t]/.test(line[from - 1])) from--;
      line = line.slice(0, from) + line.slice(end);
    }
    const head = [...moved.map((one) => one.raw), marker]
      .filter(Boolean)
      .join(" ");
    return `${line.slice(0, at)}${head} ${line.slice(at)}`;
  };
  return { rewrite, outerFix, moveRewrite };
}
