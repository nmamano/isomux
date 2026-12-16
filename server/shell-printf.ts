// What bash's builtin printf prints for literal words (task 071e809f): the
// text a pipe gives the next command (pipedText in safety-policy-shell.ts).

/**
 * The text bash's builtin printf prints for literal words, or null where
 * the hook does not read it: an option (-v), a conversion other than %s,
 * %b and %%, a flag, width or precision, an escape other than \NNN, \xHH,
 * \a \b \e \f \n \r \t \v \\ \" \' and \?, and \c. The format repeats
 * while arguments remain.
 */
export function printfOutput(words: string[]): string | null {
  let k = 0;
  if (words[k] === "--") k++;
  const format = words[k];
  if (format === undefined || (format.startsWith("-") && format !== "-"))
    return null;
  const args = words.slice(k + 1);
  let out = "";
  let used = 0;
  do {
    const start = used;
    for (let i = 0; i < format.length; i++) {
      const c = format[i];
      if (c === "\\") {
        const escape = readEscape(format, i, "format");
        if (!escape) return null;
        out += escape.text;
        i = escape.end - 1;
        continue;
      }
      if (c !== "%") {
        out += c;
        continue;
      }
      const conversion = format[i + 1];
      i++;
      if (conversion === "%") out += "%";
      else if (conversion === "s") out += args[used++] ?? "";
      else if (conversion === "b") {
        const arg = args[used++] ?? "";
        for (let j = 0; j < arg.length; j++) {
          if (arg[j] !== "\\") {
            out += arg[j];
            continue;
          }
          const escape = readEscape(arg, j, "b");
          if (!escape) return null;
          out += escape.text;
          j = escape.end - 1;
        }
      } else return null;
    }
    // A format with no conversion that takes an argument prints once.
    if (used === start) break;
  } while (used < args.length);
  return out;
}

const SIMPLE_ESCAPES: Record<string, string> = {
  a: "\x07",
  b: "\b",
  e: "\x1b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
  v: "\v",
  "\\": "\\",
};

/** The escape at text[at] (a backslash): its text and where it ends. In a
 *  format, \" \' and \? are the character, and \NNN is octal; in a %b
 *  argument, as echo -e reads it, \0NNN and \NNN are octal. */
function readEscape(
  text: string,
  at: number,
  mode: "format" | "b",
): { text: string; end: number } | null {
  const c = text[at + 1];
  if (c === undefined) return null;
  if (SIMPLE_ESCAPES[c] !== undefined)
    return { text: SIMPLE_ESCAPES[c], end: at + 2 };
  if (mode === "format" && (c === '"' || c === "'" || c === "?"))
    return { text: c, end: at + 2 };
  const rest = text.slice(at + 1);
  const hex = /^x([0-9a-fA-F]{1,2})/.exec(rest);
  if (hex)
    return {
      text: String.fromCharCode(parseInt(hex[1], 16)),
      end: at + 1 + hex[0].length,
    };
  const octal = (
    mode === "format" ? /^[0-7]{1,3}/ : /^(?:0[0-7]{0,3}|[1-7][0-7]{0,2})/
  ).exec(rest);
  if (octal) {
    const value = parseInt(octal[0], 8);
    if (value > 0xff) return null;
    return { text: String.fromCharCode(value), end: at + 1 + octal[0].length };
  }
  return null;
}
