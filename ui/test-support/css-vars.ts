// A CSS value with each var() replaced by its value in `values`, else by its
// fallback, else by 0px. The fallback may hold parentheses and other var()s,
// as PHONE_TOP's does (ui/safe-area.ts). For tests that evaluate a length the
// UI wrote: happy-dom does no layout.
export function resolveVars(
  value: string,
  values: Record<string, string> = {},
): string {
  let text = value;
  for (;;) {
    const start = text.search(/\bvar\(/);
    if (start < 0) return text;
    const open = start + "var".length;
    let depth = 0;
    let end = open;
    for (; end < text.length; end++) {
      if (text[end] === "(") depth++;
      if (text[end] === ")" && --depth === 0) break;
    }
    if (end === text.length) throw new Error(`unclosed var(): ${value}`);
    const inner = text.slice(open + 1, end);
    const comma = inner.indexOf(",");
    const name = (comma < 0 ? inner : inner.slice(0, comma)).trim();
    const fallback = comma < 0 ? "0px" : inner.slice(comma + 1).trim();
    text =
      text.slice(0, start) + (values[name] ?? fallback) + text.slice(end + 1);
  }
}
