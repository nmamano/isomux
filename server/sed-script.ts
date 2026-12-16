import { longReadings } from "./getopt.ts";

// What a GNU sed script reads, writes and runs, read the way GNU sed 4.9 compiles
// it (task 054f00ee). A hole is a range of the script that holds a value the
// hook does not know. It passes only where sed reads data: text (a regex, a
// replacement, a y side, a/i/c text) or a line number in an address.
// Anywhere else it could add a command. A value that ends the text early (it
// holds the delimiter or a newline) is not followed, as unknown code given to
// eval or bash -c is not.

/** A range [start, end) of the script that holds an unknown value. */
export type SedHole = { start: number; end: number };

export type SedScriptEffects = {
  /** The files w, W and the s///w flag write. sed opens each at compile. */
  files: string[];
  /** The files r and R read into the output. */
  reads: string[];
  /** An e command or e flag: sed runs a command the hook cannot read. */
  runs: boolean;
  /** A hole outside data. */
  holeOutsideData: boolean;
};

const PLAIN_COMMANDS = "=dDgGhHnNpPxzF";

// The letters of every sed command that writes, reads or runs a file: w, W,
// r, R, e, and the w and e flags of s (the commands --sandbox refuses).
const FILE_COMMAND_LETTERS = /[wWrRe]/;

/**
 * The effects of one sed script (the -e words joined with newlines, or the
 * script operand), or null when it can have effects the hook cannot read.
 * sed opens each w file when it compiles that command, before a later
 * error, so a script it refuses can still write: null is never a pass. A
 * script sed refuses that holds no letter of a file command and no hole has
 * none, whatever the point where sed stops: sed reports the error itself.
 */
export function sedScriptEffects(
  script: string,
  holes: SedHole[] = [],
): SedScriptEffects | null {
  const effects = compiledEffects(script, holes);
  if (effects || holes.length > 0 || FILE_COMMAND_LETTERS.test(script))
    return effects;
  return { files: [], reads: [], runs: false, holeOutsideData: false };
}

/** The effects of a script read as GNU sed 4.9 compiles it, or null. */
function compiledEffects(
  script: string,
  holes: SedHole[],
): SedScriptEffects | null {
  const n = script.length;
  // The places a hole may take: text and address line numbers.
  const data = new Uint8Array(n);
  const files: string[] = [];
  const reads: string[] = [];
  let runs = false;
  let depth = 0;
  let i = 0;
  const blank = (c: string | undefined) => c === " " || c === "\t";
  const skipBlanks = () => {
    while (i < n && blank(script[i])) i++;
  };
  const digits = () => {
    const start = i;
    while (i < n && script[i] >= "0" && script[i] <= "9") i++;
    return i > start;
  };
  // A line number in an address: a hole may be one.
  const lineNumber = () => {
    const start = i;
    const found = digits();
    data.fill(1, start, i);
    return found;
  };
  // The rest of the line: a file name, an e command or a label.
  const restOfLine = () => {
    const start = i;
    while (i < n && script[i] !== "\n") i++;
    const value = script.slice(start, i);
    if (i < n) i++;
    return value;
  };
  // A regex or a replacement after its opening delimiter, up to the closing
  // one. In a regex, a bracket expression holds the delimiter as a literal.
  const delimited = (delimiter: string, regex: boolean): boolean => {
    while (i < n) {
      const c = script[i];
      if (c === "\\") {
        if (i + 1 >= n) return false;
        data[i] = data[i + 1] = 1;
        i += 2;
        continue;
      }
      if (c === delimiter) {
        i++;
        return true;
      }
      if (c === "\n") return false;
      if (regex && c === "[") {
        const end = bracketEnd(script, i);
        if (end === -1) return false;
        data.fill(1, i, end);
        i = end;
        continue;
      }
      data[i++] = 1;
    }
    return false;
  };
  const regexAddress = (): boolean => {
    let delimiter = "/";
    if (script[i] === "\\") {
      i++;
      delimiter = script[i];
      if (delimiter === undefined || delimiter === "\n" || delimiter === "\\")
        return false;
    }
    i++;
    if (!delimited(delimiter, true)) return false;
    while (script[i] === "I" || script[i] === "M") i++;
    return true;
  };
  // One address, or false when none starts here; null when sed refuses it.
  const address = (): boolean | null => {
    const c = script[i];
    if (c === "/" || c === "\\") return regexAddress() ? true : null;
    if (c === "$") {
      i++;
      return true;
    }
    // sed takes a missing number after + or ~ as none, allows blanks
    // before it, and takes either form as a first address too.
    if (c === "+" || c === "~") {
      i++;
      skipBlanks();
      lineNumber();
      return true;
    }
    if (lineNumber()) {
      if (script[i] === "~") {
        i++;
        skipBlanks();
        lineNumber();
      }
      return true;
    }
    return false;
  };
  // After a command: blanks, then ; or a newline, or a } or # that follows.
  const endOfCommand = (): boolean => {
    skipBlanks();
    if (i >= n) return true;
    const c = script[i];
    if (c === ";" || c === "\n") {
      i++;
      return true;
    }
    return c === "}" || c === "#";
  };
  // a, i and c: one line of text, continued by a backslash at its end.
  const textArgument = (): boolean => {
    skipBlanks();
    if (script[i] === "\\") {
      i++;
      if (script[i] === "\n") i++;
      else skipBlanks();
    } else if (i >= n) return false;
    else if (script[i] === "\n") {
      // GNU takes a/i/c with nothing more on the line as empty text.
      i++;
      return true;
    }
    while (i < n) {
      const c = script[i];
      if (c === "\\") {
        data[i] = 1;
        if (i + 1 < n) data[i + 1] = 1;
        i += 2;
        continue;
      }
      if (c === "\n") {
        i++;
        break;
      }
      data[i++] = 1;
    }
    return true;
  };
  const label = (): boolean => {
    skipBlanks();
    const start = i;
    while (i < n && !" \t\n;}#".includes(script[i])) i++;
    return i > start;
  };
  const fileName = (): string | null => {
    skipBlanks();
    const name = restOfLine();
    return name ? name : null;
  };

  while (i < n) {
    const c = script[i];
    if (blank(c) || c === "\n" || c === ";") {
      i++;
      continue;
    }
    if (c === "#") {
      restOfLine();
      continue;
    }
    const first = address();
    if (first === null) return null;
    if (first) {
      skipBlanks();
      if (script[i] === ",") {
        i++;
        skipBlanks();
        if (address() !== true) return null;
      }
    }
    skipBlanks();
    if (script[i] === "!") {
      i++;
      skipBlanks();
    }
    if (i >= n) return null;
    // GNU reads a # after a bare ! as a comment.
    if (!first && script[i] === "#") continue;
    const command = script[i++];
    switch (command) {
      case "{":
        depth++;
        continue;
      case "}":
        if (depth === 0) return null;
        depth--;
        break;
      case "a":
      case "i":
      case "c":
        if (!textArgument()) return null;
        continue;
      // A label ends at a blank, ;, a newline, } or #, and the next command
      // may follow it at once.
      case ":":
        if (!label()) return null;
        continue;
      case "b":
      case "t":
      case "T":
      case "v":
        label();
        continue;
      case "r":
      case "R": {
        const name = fileName();
        if (name === null) return null;
        reads.push(name);
        continue;
      }
      case "w":
      case "W": {
        const name = fileName();
        if (name === null) return null;
        files.push(name);
        continue;
      }
      case "e":
        runs = true;
        skipBlanks();
        restOfLine();
        continue;
      case "q":
      case "Q":
      case "l":
      case "L":
        skipBlanks();
        digits();
        break;
      case "s": {
        const delimiter = script[i++];
        if (delimiter === undefined || delimiter === "\n" || delimiter === "\\")
          return null;
        if (!delimited(delimiter, true) || !delimited(delimiter, false))
          return null;
        let wrote = false;
        while (i < n && !wrote) {
          const flag = script[i];
          if ("gpiImM0123456789".includes(flag) || blank(flag)) i++;
          else if (flag === "e") {
            runs = true;
            i++;
          } else if (flag === "w") {
            i++;
            const name = fileName();
            if (name === null) return null;
            files.push(name);
            wrote = true;
          } else break;
        }
        if (wrote) continue;
        break;
      }
      case "y": {
        const delimiter = script[i++];
        if (delimiter === undefined || delimiter === "\n" || delimiter === "\\")
          return null;
        if (!delimited(delimiter, false) || !delimited(delimiter, false))
          return null;
        break;
      }
      default:
        if (!PLAIN_COMMANDS.includes(command)) return null;
    }
    if (!endOfCommand()) return null;
  }
  if (depth !== 0) return null;
  const holeOutsideData = holes.some(({ start, end }) => {
    for (let k = start; k < end; k++) if (!data[k]) return true;
    return false;
  });
  return { files, reads, runs, holeOutsideData };
}

/**
 * The index after the bracket expression that opens at `at`, or -1. A ]
 * right after [ or [^ is literal, and [: :], [. .] and [= =] are spans.
 */
function bracketEnd(script: string, at: number): number {
  let j = at + 1;
  if (script[j] === "^") j++;
  if (script[j] === "]") j++;
  while (j < script.length) {
    const c = script[j];
    if (c === "\n") return -1;
    if (c === "[" && ":.=".includes(script[j + 1] ?? "")) {
      const close = script.indexOf(`${script[j + 1]}]`, j + 2);
      if (close === -1) return -1;
      j = close + 2;
      continue;
    }
    if (c === "]") return j + 1;
    j++;
  }
  return -1;
}

/** Where a script word starts: the word's index and the offset in its text. */
export type SedScriptPart = { index: number; offset: number };

// GNU sed's long options (sed 4.9 --help). getopt takes a prefix of one.
export const SED_LONG_OPTIONS = [
  "binary",
  "debug",
  "expression",
  "file",
  "follow-symlinks",
  "help",
  "in-place",
  "line-length",
  "null-data",
  "posix",
  "quiet",
  "regexp-extended",
  "sandbox",
  "separate",
  "silent",
  "unbuffered",
  "version",
  "zero-terminated",
];

/** The GNU sed long options a word can name (getopt.ts): its exact name,
 *  or each option it is a prefix of. */
export function longOptions(name: string): string[] {
  return longReadings(name, SED_LONG_OPTIONS);
}

/**
 * The words that hold sed's script, read as getopt reads argv: quotes are
 * gone, so a quoted flag is a flag, and options may follow operands. The -e
 * values in order; with no -e and no -f, the first operand. A -f file's
 * script is not read, as a script file of bash is not.
 */
export function sedScriptParts(
  args: readonly { text: string; redirect?: string }[],
): SedScriptPart[] {
  const { parts, operands, fromFile } = sedArguments(args);
  if (parts.length || fromFile) return parts;
  return operands.length ? [{ index: operands[0], offset: 0 }] : [];
}

/**
 * The indices of sed's input file operands: each operand but the one that
 * is the script (the first, with no -e and no -f). Option values (-e, -f,
 * -l) are not operands.
 */
export function sedInputFiles(
  args: readonly { text: string; redirect?: string }[],
): number[] {
  const { parts, operands, fromFile } = sedArguments(args);
  return parts.length || fromFile ? operands : operands.slice(1);
}

/** The index of the `--` that ends sed's options, or -1. getopt reads
 *  options after operands too, so only that word ends them. */
export function sedOptionsEnd(
  args: readonly { text: string; redirect?: string }[],
): number {
  return sedArguments(args).end;
}

/** sed's argv as getopt reads it: the -e values, the operands' indices,
 *  and whether a -f file gives the script. */
function sedArguments(args: readonly { text: string; redirect?: string }[]): {
  parts: SedScriptPart[];
  operands: number[];
  fromFile: boolean;
  end: number;
} {
  const parts: SedScriptPart[] = [];
  const operands: number[] = [];
  let fromFile = false;
  let endOfOptions = false;
  let end = -1;
  for (let k = 0; k < args.length; k++) {
    if (args[k].redirect) continue;
    const word = args[k].text;
    if (endOfOptions || word === "-" || !word.startsWith("-")) {
      operands.push(k);
      continue;
    }
    if (word === "--") {
      endOfOptions = true;
      end = k;
      continue;
    }
    if (word.startsWith("--")) {
      const eq = word.indexOf("=");
      const names = longOptions(word.slice(2, eq === -1 ? undefined : eq));
      if (
        !names.some((name) =>
          ["expression", "file", "line-length"].includes(name),
        )
      )
        continue;
      if (names.includes("file")) fromFile = true;
      const part =
        eq !== -1 ? { index: k, offset: eq + 1 } : { index: ++k, offset: 0 };
      if (names.includes("expression") && part.index < args.length)
        parts.push(part);
      continue;
    }
    // A cluster: the first letter that takes a value takes the rest of the
    // word, or the next word. -i takes the rest as its suffix.
    for (let j = 1; j < word.length; j++) {
      const letter = word[j];
      if (letter === "i") break;
      if (letter !== "e" && letter !== "f" && letter !== "l") continue;
      if (letter === "f") fromFile = true;
      const part =
        j + 1 < word.length
          ? { index: k, offset: j + 1 }
          : { index: ++k, offset: 0 };
      if (letter === "e" && part.index < args.length) parts.push(part);
      break;
    }
  }
  return { parts, operands, fromFile, end };
}
