// Programs that write what their text says (task 024ad5ad): sqlite3, whose
// SQL and dot commands write and run, and patch, which writes the files
// its diff names. The text is an operand, an option's value or the stdin
// the line gives (a heredoc, a here-string, piped echo or printf); text in a
// file is not read.

import {
  literalPrefix,
  type OptionLayout,
  type ReadWord,
  type WriterGrammar,
} from "./safety-policy-options.ts";
import type { EffectiveCommand, ShellWord } from "./safety-policy-shell.ts";
import { gitCall } from "./safety-policy-unlisted.ts";

/** The string word the line gives a command as its stdin, when the check
 *  can read it. */
function stdinText(args: ShellWord[]): string | null {
  const word = args.find((one) => one.redirect === "string" && one.stdin);
  if (!word || word.refs?.length || word.outputAt?.length) return null;
  return word.text;
}

const plain = (args: ShellWord[]) => args.filter((word) => !word.redirect);

// --- sqlite3 -----------------------------------------------------------

/** sqlite3 3.45 options that take the next word (shell.c main). */
const SQLITE_VALUE_OPTIONS = [
  "-cmd",
  "-init",
  "-separator",
  "-newline",
  "-nullvalue",
  "-heap",
  "-pagecache",
  "-lookaside",
  "-mmap",
  "-maxsize",
  "-vfs",
  "-nonce",
  "-escape",
];

/** sqlite3's words: its options (one dash or two, anywhere before --), the
 *  database, the text it runs and the -A archive words. */
function sqliteCall(args: ShellWord[]) {
  const words = plain(args);
  const layout: OptionLayout = {
    options: [],
    values: new Set(),
    ended: new Set(),
    operands: [],
  };
  const commands: ShellWord[] = [];
  let archive: ShellWord[] | null = null;
  let ended = false;
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (!ended && word.text === "--") {
      ended = true;
      continue;
    }
    if (!ended && word.text.startsWith("-") && word.text.length > 1) {
      const name = word.text.replace(/^--/, "-");
      if (name.startsWith("-A") || name === "-archive") {
        archive = words.slice(name === "-archive" || name === "-A" ? i + 1 : i);
        layout.options.push({ names: [name], at: args.indexOf(word) });
        break;
      }
      const value = SQLITE_VALUE_OPTIONS.includes(name) ? words[i + 1] : null;
      layout.options.push({
        names: [name],
        at: args.indexOf(word),
        ...(value ? { value } : {}),
      });
      if (value) {
        layout.values.add(value);
        if (name === "-cmd") commands.push(value);
        i++;
      }
      continue;
    }
    layout.operands.push(word);
    if (ended) layout.ended.add(word);
  }
  const names = new Set(layout.options.flatMap((option) => option.names));
  const [database, ...sql] = layout.operands;
  return { layout, database, texts: [...commands, ...sql], archive, names };
}

/** The dot commands that write no file and run nothing. Any other one
 *  needs -safe (task 024ad5ad). */
const SQLITE_READ_DOT_COMMANDS = [
  "bail",
  "binary",
  "changes",
  "check",
  "databases",
  "dbinfo",
  "dump",
  "echo",
  "eqp",
  "exit",
  "explain",
  "fullschema",
  "headers",
  "help",
  "indexes",
  "indices",
  "limit",
  "lint",
  "mode",
  "nullvalue",
  "print",
  "prompt",
  "quit",
  "schema",
  "separator",
  "sha3sum",
  "show",
  "stats",
  "tables",
  "timeout",
  "timer",
  "width",
];

/** SQL that writes a file, runs a program or reads one (ATTACH, VACUUM
 *  INTO and the CLI's file functions). */
const SQLITE_FILE_SQL =
  /\battach\b|\bvacuum\b[\s\S]*\binto\b|\b(?:writefile|readfile|edit|load_extension|fsdir|zipfile|sqlar_uncompress)\s*\(/i;

/** Whether sqlite3 text can write or run without -safe: a dot command off
 *  the read list, or SQL that opens a file. */
function sqliteTextWrites(text: string): boolean {
  for (const line of text.split("\n")) {
    const dot = /^\s*\.(\w+)/.exec(line);
    if (dot && !SQLITE_READ_DOT_COMMANDS.includes(dot[1].toLowerCase()))
      return true;
  }
  return SQLITE_FILE_SQL.test(text);
}

/** The files `.trace FILE` writes, which -safe still allows (probed on
 *  3.45). null: a .trace whose file the check cannot read. */
function sqliteTraceFiles(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split("\n")) {
    const trace = /^\s*\.trace\b(.*)$/.exec(line);
    if (!trace) continue;
    const words = trace[1].trim().split(/\s+/).filter(Boolean);
    const file = words.filter((word) => !word.startsWith("-")).at(-1);
    if (file && !["stdout", "stderr", "off"].includes(file))
      out.push(file.replace(/^(['"])(.*)\1$/, "$2"));
  }
  return out;
}

/** The database file a call writes: none with -readonly, -deserialize,
 *  :memory:, an empty name or a URI with mode=ro. */
function sqliteDatabase(
  database: ShellWord | undefined,
  names: Set<string>,
): ShellWord[] {
  if (!database || names.has("-readonly") || names.has("-deserialize"))
    return [];
  if (holds(database)) return [database];
  const text = database.text;
  if (text === "" || text === ":memory:") return [];
  if (text.startsWith("file:")) {
    const [path, query = ""] = text.slice("file:".length).split("?");
    if (/(?:^|&)mode=(?:ro|memory)(?:&|$)/.test(query) || path === ":memory:")
      return [];
    return [{ ...database, text: path.replace(/^\/\/(?=\/)/, "") }];
  }
  return [database];
}

const holds = (word: ShellWord) =>
  Boolean(word.refs?.length || word.outputAt?.length);

/** The database word of a sqlite3 call, as it is in args. */
export function sqliteDatabaseWord(args: ShellWord[]): ShellWord | null {
  return sqliteCall(args).database ?? null;
}

/** Why a sqlite3 call is refused, or null (task 024ad5ad). safe: the
 *  refusal goes away with -safe. */
export function sqliteRefusal(
  args: ShellWord[],
): { why: "archive" | "text" | "nonce"; safe: boolean } | null {
  const { texts, archive, names } = sqliteCall(args);
  if (archive) {
    // -A runs even with -safe; only a listing writes nothing.
    const letters: string[] = [];
    const long: string[] = [];
    for (const word of archive) {
      if (holds(word)) return { why: "archive", safe: false };
      if (word.text.startsWith("--")) long.push(word.text.slice(2));
      else if (word.text.startsWith("-"))
        letters.push(...word.text.replace(/^-A?/, "").replace(/^-/, ""));
    }
    const writes =
      letters.some((letter) => "cxuir".includes(letter)) ||
      long.some((name) =>
        ["create", "extract", "update", "insert", "remove"].some((one) =>
          one.startsWith(name),
        ),
      );
    const list =
      letters.includes("t") || long.some((n) => "list".startsWith(n));
    return list && !writes ? null : { why: "archive", safe: false };
  }
  const escape = names.has("-nonce") || names.has("-unsafe-testing");
  if (names.has("-safe") && !escape) return null;
  const stdin = stdinText(args);
  // With no SQL operand after the database, sqlite3 runs its stdin.
  const operands = sqliteCall(args).layout.operands.length > 1;
  const readable = [
    ...texts.map((word) => (holds(word) ? null : word.text)),
    ...(operands ? [] : [stdin]),
  ];
  if (names.has("-init")) readable.push(null);
  if (readable.some((text) => text === null || sqliteTextWrites(text)))
    return names.has("-safe")
      ? { why: "nonce", safe: false }
      : { why: "text", safe: true };
  return null;
}

const SQLITE: WriterGrammar = {
  layout: (args) => sqliteCall(args).layout,
  writes: (args) => {
    const { database, texts, names } = sqliteCall(args);
    const trace = [...texts.filter((word) => !holds(word)).map((w) => w.text)];
    const stdin = stdinText(args);
    if (stdin !== null) trace.push(stdin);
    return [
      ...sqliteDatabase(database, names),
      ...trace
        .flatMap(sqliteTraceFiles)
        .map((text): ShellWord => ({ text, quoted: true })),
    ];
  },
  reads: (args) => {
    // The SQL and the option values are text, not options; the database
    // is a write.
    const { layout, database } = sqliteCall(args);
    const words = new Map<ShellWord, ReadWord>();
    for (const value of layout.values)
      words.set(value, { from: 0, ended: true });
    for (const operand of layout.operands)
      if (operand !== database)
        words.set(operand, {
          from: literalPrefix(operand),
          ended: layout.ended.has(operand),
        });
    return words;
  },
  stdin: true,
  dash: true,
};

// --- patch -------------------------------------------------------------

/** GNU patch 2.7 and BSD patch options that take the next word. */
const PATCH_VALUE_OPTIONS = [
  "-B",
  "--prefix",
  "-D",
  "--ifdef",
  "-F",
  "--fuzz",
  "-d",
  "--directory",
  "-i",
  "--input",
  "-o",
  "--output",
  "-p",
  "--strip",
  "-r",
  "--reject-file",
  "-V",
  "--version-control",
  "-Y",
  "--basename-prefix",
  "-z",
  "--suffix",
  "-g",
  "--get",
  "-x",
  "--debug",
];

const PATCH_LONG = PATCH_VALUE_OPTIONS.filter((name) => name.startsWith("--"));

/** patch's words: each option with its value, and the operands. */
function patchCall(args: ShellWord[]) {
  const words = plain(args);
  const layout: OptionLayout = {
    options: [],
    values: new Set(),
    ended: new Set(),
    operands: [],
  };
  const values = new Map<string, ShellWord>();
  let ended = false;
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const text = word.text;
    if (!ended && text === "--") {
      ended = true;
      continue;
    }
    if (ended || !text.startsWith("-") || text === "-") {
      layout.operands.push(word);
      if (ended) layout.ended.add(word);
      continue;
    }
    if (text.startsWith("--")) {
      const eq = text.indexOf("=");
      const name = eq === -1 ? text : text.slice(0, eq);
      const full = PATCH_LONG.filter((one) => one.startsWith(name));
      const option = full.length === 1 ? full[0] : name;
      if (eq !== -1) {
        const value = { ...word, text: text.slice(eq + 1) };
        values.set(option, value);
        layout.options.push({ names: [option], at: args.indexOf(word), value });
      } else if (PATCH_VALUE_OPTIONS.includes(option) && words[i + 1]) {
        const value = words[++i];
        values.set(option, value);
        layout.values.add(value);
        layout.options.push({ names: [option], at: args.indexOf(word), value });
      } else layout.options.push({ names: [option], at: args.indexOf(word) });
      continue;
    }
    // A short cluster: a value letter takes the rest, or the next word.
    for (let k = 1; k < text.length; k++) {
      const name = `-${text[k]}`;
      if (!PATCH_VALUE_OPTIONS.includes(name)) {
        layout.options.push({ names: [name], at: args.indexOf(word) });
        continue;
      }
      const rest = text.slice(k + 1);
      const value = rest
        ? { ...word, text: rest }
        : words[i + 1]
          ? words[++i]
          : null;
      if (value) {
        values.set(name, value);
        if (!rest) layout.values.add(value);
      }
      layout.options.push({
        names: [name],
        at: args.indexOf(word),
        ...(value ? { value } : {}),
      });
      break;
    }
  }
  const named = new Set(layout.options.flatMap((option) => option.names));
  const value = (...names: string[]) =>
    names.map((name) => values.get(name)).find(Boolean);
  return { layout, named, value };
}

/** The file names a unified, context or git diff names, or null when the
 *  text holds no such header (an ed or normal diff). */
export function diffNames(text: string): string[] | null {
  const names: string[] = [];
  const unquote = (name: string) =>
    /^".*"$/.test(name) ? name.slice(1, -1).replace(/\\(.)/g, "$1") : name;
  for (const line of text.split("\n")) {
    const header =
      /^(?:---|\+\+\+|\*\*\*) (.+?)(?:\t.*)?$/.exec(line) ??
      /^Index: (.+)$/.exec(line) ??
      /^(?:rename|copy) (?:from|to) (.+)$/.exec(line);
    if (header) {
      const name = unquote(header[1].trim());
      if (name && name !== "/dev/null") names.push(name);
      continue;
    }
    const git = /^diff --git (\S+|"[^"]*") (\S+|"[^"]*")$/.exec(line);
    if (git) names.push(unquote(git[1]), unquote(git[2]));
  }
  return names.length ? names : null;
}

/** Every name patch may write for one diff name: the name with 0, 1, …
 *  leading parts stripped (-p), as BSD patch keeps an absolute name. */
export function strippedNames(name: string): string[] {
  const parts = name.split("/");
  const out = new Set<string>();
  for (let k = 0; k < parts.length; k++) {
    const rest = parts.slice(k).join("/");
    if (rest) out.add(k === 0 ? name : rest);
  }
  return [...out];
}

/** Why a patch call is refused, or null: its diff is in a file or on a
 *  stdin the check cannot read, or it is an ed script. A dry run writes
 *  nothing. */
export function patchRefusal(args: ShellWord[]): "file" | "ed" | null {
  const { layout, named } = patchCall(args);
  if (["--dry-run", "-C", "--check"].some((name) => named.has(name)))
    return null;
  if (named.has("-e") || named.has("--ed")) return "ed";
  const stdin = stdinText(args);
  if (named.has("-i") || named.has("--input") || layout.operands.length > 1)
    return "file";
  if (stdin === null) return "file";
  return diffNames(stdin) === null ? "ed" : null;
}

const PATCH: WriterGrammar = {
  layout: (args) => patchCall(args).layout,
  writeValues: [
    "-d",
    "--directory",
    "-o",
    "--output",
    "-r",
    "--reject-file",
    "-B",
    "--prefix",
    "-Y",
    "--basename-prefix",
    "-z",
    "--suffix",
    "-i",
    "--input",
  ],
  writes: (args) => {
    const { layout, named, value } = patchCall(args);
    if (["--dry-run", "-C", "--check"].some((name) => named.has(name)))
      return [];
    const directory = value("-d", "--directory");
    const stdin = stdinText(args);
    const names = (stdin === null ? null : diffNames(stdin)) ?? [];
    const inFolder = (text: string): ShellWord => {
      if (!directory || text.startsWith("/")) return { text, quoted: true };
      return {
        ...directory,
        text: `${directory.text.replace(/\/+$/, "")}/${text}`,
      };
    };
    const files = names.flatMap(strippedNames);
    const prefix = value("-B", "--prefix")?.text;
    const basePrefix = value("-Y", "--basename-prefix")?.text;
    const suffix = value("-z", "--suffix")?.text;
    const out: ShellWord[] = [];
    for (const file of files) {
      out.push(inFolder(file));
      if (prefix !== undefined) out.push(inFolder(`${prefix}${file}`));
      if (basePrefix !== undefined) {
        const slash = file.lastIndexOf("/");
        out.push(
          inFolder(
            `${file.slice(0, slash + 1)}${basePrefix}${file.slice(slash + 1)}`,
          ),
        );
      }
      if (suffix !== undefined) out.push(inFolder(`${file}${suffix}`));
    }
    // The original file operand, -o and -r; the folder itself.
    const origfile = layout.operands[0];
    if (origfile) out.push(origfile);
    for (const option of ["-o", "--output", "-r", "--reject-file"]) {
      const target = value(option);
      if (target && target.text !== "-") out.push(target);
    }
    if (directory && names.length === 0) out.push(directory);
    return out;
  },
  stdin: true,
  dash: true,
};

// --- git apply, git am --------------------------------------------------

/** The files git apply and git am write from a diff the line gives as
 *  stdin text, below --directory (task 024ad5ad). git keeps them in the
 *  work tree unless --unsafe-paths (gitApplyUnsafe). */
export function gitApplyWrites(command: EffectiveCommand): ShellWord[] {
  if (command.name !== "git") return [];
  const args = command.args.filter((word) => !word.redirect);
  const { subcommand } = gitCall(args);
  if (!["apply", "am"].includes(args[subcommand]?.text ?? "")) return [];
  const rest = args.slice(subcommand + 1);
  if (rest.some((word) => /^--(?:check|stat|numstat|summary)$/.test(word.text)))
    return [];
  const stdin = command.args.find(
    (word) => word.redirect === "string" && word.stdin,
  );
  if (!stdin || stdin.refs?.length || stdin.outputAt?.length) return [];
  const directory = rest
    .find((word) => word.text.startsWith("--directory="))
    ?.text.slice("--directory=".length);
  return (diffNames(stdin.text) ?? []).flatMap((name) =>
    strippedNames(name).map((text): ShellWord => ({
      text: directory ? `${directory.replace(/\/+$/, "")}/${text}` : text,
      quoted: true,
    })),
  );
}

/** Whether a git apply may write outside the work tree, from a diff the
 *  check cannot read. */
export function gitApplyUnsafe(command: EffectiveCommand): boolean {
  if (command.name !== "git") return false;
  const args = command.args.filter((word) => !word.redirect);
  const { subcommand } = gitCall(args);
  return (
    args[subcommand]?.text === "apply" &&
    args.some((word) => word.text === "--unsafe-paths")
  );
}

export const SCRIPTED_GRAMMARS: Record<string, WriterGrammar> = {
  sqlite3: SQLITE,
  patch: PATCH,
};
