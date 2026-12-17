// Option layout of the commands that can write through their words
// (task fbfeac7f): which words are an option's value, and which come after
// the `--` that ends the options. A value is never an option, and only a
// literal `--` that is no value ends the options: getopt reads options
// after operands too. A flag in no value set takes nothing, which can only
// over-block.

import { longReadings } from "./getopt.ts";
import { type ShellWord } from "./safety-policy-shell.ts";

export type OptionTable = {
  /** Short and long options that take the next word as their value. */
  value: ReadonlySet<string>;
  /** Every long option name, for its prefixes (getopt.ts). */
  long?: readonly string[];
  /** Options end at the first operand (POSIX awk), not only at `--`. */
  firstOperandEnds?: true;
  /** A value letter in a cluster takes `=rest`, or else the next word and
   *  the cluster goes on (zstd `-o=out`, `-qo out`). */
  nextWordValues?: true;
  /** Every option that takes no value. With it, an option in neither set
   *  is unknown: the layout records where (OptionLayout.unknownAt). */
  flags?: ReadonlySet<string>;
  /** Short options that take only the rest of their word (lzop `-pDIR`),
   *  and long options that take a value only after `=`. */
  optional?: ReadonlySet<string>;
};

// GNU coreutils sort 9.
const SORT_LONG_OPTIONS = [
  "batch-size",
  "buffer-size",
  "check",
  "compress-program",
  "debug",
  "dictionary-order",
  "field-separator",
  "files0-from",
  "general-numeric-sort",
  "help",
  "human-numeric-sort",
  "ignore-case",
  "ignore-leading-blanks",
  "ignore-nonprinting",
  "key",
  "merge",
  "month-sort",
  "numeric-sort",
  "output",
  "parallel",
  "random-sort",
  "random-source",
  "reverse",
  "sort",
  "stable",
  "temporary-directory",
  "unique",
  "version",
  "version-sort",
  "zero-terminated",
];
export const SORT_TABLE: OptionTable = {
  value: new Set([
    "-k",
    "--key",
    "-o",
    "--output",
    "-S",
    "--buffer-size",
    "-t",
    "--field-separator",
    "-T",
    "--temporary-directory",
    "--batch-size",
    "--compress-program",
    "--files0-from",
    "--random-source",
    "--parallel",
    "--sort",
  ]),
  long: SORT_LONG_OPTIONS,
};

export const SHUF_TABLE: OptionTable = {
  value: new Set([
    "-i",
    "--input-range",
    "-n",
    "--head-count",
    "-o",
    "--output",
    "--random-source",
  ]),
  long: [
    "echo",
    "head-count",
    "help",
    "input-range",
    "output",
    "random-source",
    "repeat",
    "version",
    "zero-terminated",
  ],
};

// GNU wget 1.21: the options that take a value, and the flags, for prefixes.
const WGET_VALUE_LONG = [
  "accept",
  "accept-regex",
  "append-output",
  "base",
  "bind-address",
  "body-data",
  "body-file",
  "ca-certificate",
  "ca-directory",
  "certificate",
  "certificate-type",
  "ciphers",
  "compression",
  "config",
  "connect-timeout",
  "crl-file",
  "cut-dirs",
  "default-page",
  "directory-prefix",
  "dns-timeout",
  "domains",
  "egd-file",
  "exclude-directories",
  "exclude-domains",
  "execute",
  "ftp-password",
  "ftp-user",
  "header",
  "hsts-file",
  "http-password",
  "http-user",
  "include-directories",
  "input-file",
  "level",
  "limit-rate",
  "load-cookies",
  "local-encoding",
  "max-redirect",
  "method",
  "output-document",
  "output-file",
  "password",
  "pinnedpubkey",
  "post-data",
  "post-file",
  "prefer-family",
  "private-key",
  "private-key-type",
  "progress",
  "proxy-password",
  "proxy-user",
  "quota",
  "random-file",
  "read-timeout",
  "referer",
  "reject",
  "reject-regex",
  "rejected-log",
  "remote-encoding",
  "restrict-file-names",
  "retry-on-http-error",
  "save-cookies",
  "secure-protocol",
  "start-pos",
  "timeout",
  "tries",
  "use-askpass",
  "user",
  "user-agent",
  "wait",
  "waitretry",
  "warc-file",
  "warc-header",
  "warc-max-size",
  "warc-tempdir",
];
const WGET_FLAG_LONG = [
  "adjust-extension",
  "ask-password",
  "auth-no-challenge",
  "background",
  "backup-converted",
  "content-disposition",
  "continue",
  "convert-file-only",
  "convert-links",
  "debug",
  "delete-after",
  "follow-ftp",
  "force-directories",
  "force-html",
  "help",
  "https-only",
  "ignore-case",
  "ignore-length",
  "inet4-only",
  "inet6-only",
  "keep-session-cookies",
  "mirror",
  "no-cache",
  "no-check-certificate",
  "no-clobber",
  "no-config",
  "no-cookies",
  "no-directories",
  "no-host-directories",
  "no-hsts",
  "no-parent",
  "no-proxy",
  "no-verbose",
  "page-requisites",
  "protocol-directories",
  "quiet",
  "recursive",
  "relative",
  "save-headers",
  "server-response",
  "show-progress",
  "span-hosts",
  "spider",
  "timestamping",
  "trust-server-names",
  "verbose",
  "version",
  "warc-cdx",
];
export const WGET_TABLE: OptionTable = {
  value: new Set([
    ..."oaeiBtOTwQPUlARDIX".split("").map((letter) => `-${letter}`),
    ...WGET_VALUE_LONG.map((name) => `--${name}`),
  ]),
  long: [...WGET_VALUE_LONG, ...WGET_FLAG_LONG],
};

/** One option a command's words give: its name (each reading of a long
 *  prefix), its value word, and the index of the word that holds it. */
export type ParsedOption = { names: string[]; value?: ShellWord; at: number };

export type OptionLayout = {
  options: ParsedOption[];
  /** The words that are an option's value. */
  values: Set<ShellWord>;
  /** The operands after the options ended for certain. */
  ended: Set<ShellWord>;
  operands: ShellWord[];
  /** The index in the args of the first option the table does not know
   *  (only with OptionTable.flags). It may take the next word. */
  unknownAt?: number;
};

/**
 * A command's words as getopt reads them with a table. A program reads its
 * options after the shell removed the quotes, so a quoted `-o` is an
 * option too.
 */
export function layoutWith(
  table: OptionTable,
  args: ShellWord[],
): OptionLayout {
  const layout: OptionLayout = {
    options: [],
    values: new Set(),
    ended: new Set(),
    operands: [],
  };
  let ended = false;
  const unknown = (i: number) => {
    if (layout.unknownAt === undefined) layout.unknownAt = i;
  };
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (word.redirect) continue;
    const text = word.text;
    if (ended || text.length < 2 || !text.startsWith("-")) {
      if (ended) layout.ended.add(word);
      layout.operands.push(word);
      if (table.firstOperandEnds) ended = true;
      continue;
    }
    if (text === "--") {
      ended = true;
      continue;
    }
    if (text.startsWith("--")) {
      const eq = text.indexOf("=");
      const bare = (eq === -1 ? text : text.slice(0, eq)).slice(2);
      const found = table.long ? longReadings(bare, table.long) : [];
      const names = found.length ? found.map((n) => `--${n}`) : [`--${bare}`];
      if (
        table.flags &&
        !names.some((n) => table.value.has(n) || table.flags!.has(n))
      )
        unknown(i);
      if (eq !== -1) {
        layout.options.push({
          names,
          value: { ...word, text: text.slice(eq + 1) },
          at: i,
        });
        continue;
      }
      if (
        names.some((n) => table.value.has(n) && !table.optional?.has(n)) &&
        args[i + 1]
      ) {
        layout.values.add(args[i + 1]);
        layout.options.push({ names, value: args[i + 1], at: i + 1 });
        i++;
      } else layout.options.push({ names, at: i });
      continue;
    }
    // A cluster's first value letter takes the rest of it, or the next word.
    let next = i + 1;
    for (let j = 1; j < text.length; j++) {
      const flag = `-${text[j]}`;
      if (table.optional?.has(flag)) {
        const attached = text.slice(j + 1);
        layout.options.push({
          names: [flag],
          ...(attached ? { value: { ...word, text: attached } } : {}),
          at: i,
        });
        break;
      }
      if (!table.value.has(flag)) {
        if (table.flags && !table.flags.has(flag)) unknown(i);
        layout.options.push({ names: [flag], at: i });
        continue;
      }
      if (table.nextWordValues && text[j + 1] === "=") {
        layout.options.push({
          names: [flag],
          value: { ...word, text: text.slice(j + 2) },
          at: i,
        });
        break;
      }
      if (table.nextWordValues) {
        while (args[next]?.redirect) next++;
        if (args[next]) {
          layout.values.add(args[next]);
          layout.options.push({ names: [flag], value: args[next], at: next });
          next++;
        }
        continue;
      }
      const attached = text.slice(j + 1);
      if (attached)
        layout.options.push({
          names: [flag],
          value: { ...word, text: attached },
          at: i,
        });
      else if (args[i + 1]) {
        layout.values.add(args[i + 1]);
        layout.options.push({ names: [flag], value: args[i + 1], at: ++i });
      }
      break;
    }
    if (table.nextWordValues) i = Math.max(i, next - 1);
  }
  return layout;
}

// The options of sort, shuf and wget that write a file, that write in a
// directory, and that run a program or set a write the hook does not read
// (wget -e and --config take wgetrc lines).
export const OPTION_WRITES: Record<string, string[]> = {
  sort: ["-o", "--output"],
  shuf: ["-o", "--output"],
  wget: [
    "-O",
    "--output-document",
    "-o",
    "--output-file",
    "-a",
    "--append-output",
    "--save-cookies",
    "--hsts-file",
    "--rejected-log",
  ],
};
export const OPTION_DIRECTORY_WRITES: Record<string, string[]> = {
  sort: ["-T", "--temporary-directory"],
  wget: ["--warc-tempdir"],
};
export const WGET_TREE_OPTIONS = [
  "-r",
  "--recursive",
  "-m",
  "--mirror",
  "-x",
  "--force-directories",
  "--protocol-directories",
  "-p",
  "--page-requisites",
];
// wget options that take a saved file's name from the server or a list.
export const WGET_NAMING_OPTIONS = [
  "--content-disposition",
  "--trust-server-names",
  "-i",
  "--input-file",
];
export const CODE_OPTIONS: Record<string, string[]> = {
  sort: ["--compress-program"],
  wget: ["-e", "--execute", "--config", "--use-askpass"],
};

/** The offset in a word's raw text where its first quote, expansion or
 *  escape starts: the text before it is known as written. */
export function literalPrefix(word: ShellWord): number {
  const raw = word.raw ?? word.text;
  const literal = raw.search(/["'$`\\]/);
  return literal === -1 ? raw.length : literal;
}

/** A word for every path below a directory word: `<dir>/<pattern>`, read
 *  as a glob target. */
export function belowDirectory(
  directory: ShellWord,
  pattern: string,
): ShellWord {
  return {
    ...directory,
    text: `${directory.text.replace(/\/+$/, "") || "/"}/${pattern}`.replace(
      /^\/\//,
      "/",
    ),
    quoted: false,
    dynamic: true,
  };
}

/** A word a command only reads (safety-policy-programs.ts ReadWord). */
export type ReadWord = { from: number; ended: boolean };

/** How a program that writes through its own grammar reads a call (tasks
 *  dcfc28eb, 62ca8f2b). Each function takes the call's words without its
 *  redirects. */
export type WriterGrammar = {
  /** The words as the program reads them. */
  layout: (args: ShellWord[]) => OptionLayout;
  /** The files and trees the call writes. A tree or any name below a
   *  folder is a glob target. */
  writes: (args: ShellWord[]) => ShellWord[];
  /** The words the call only reads. Default: every operand, and every
   *  option value but those of writeValues. The caller drops its write
   *  targets. */
  reads?: (args: ShellWord[]) => Map<ShellWord, ReadWord>;
  /** Options whose value names a write, a folder or a program. */
  writeValues?: readonly string[];
  /** The option, as written, that runs a program or writes where the hook
   *  cannot follow. */
  code?: (args: ShellWord[]) => string | null;
  /** Environment variables that add options or name a program it runs. */
  variables?: readonly string[];
  /** The program takes `--` to end its options. */
  dash: boolean;
  /** Each function gets the call's stdin word too (a heredoc, a
   *  here-string or piped text; ShellWord.stdin), whose text it reads. */
  stdin?: true;
};

/** Why a write target is any path: the option or mode as written, and
 *  the sentence that tells how to write below a known folder instead. */
export type AnyPath = { option: string; fix: string };

/** Every path: a write the hook cannot pin to a folder. */
export function everyPath(why?: AnyPath): ShellWord {
  return {
    text: "/**",
    quoted: false,
    dynamic: true,
    ...(why ? { anyPath: why } : {}),
  };
}

/** The word with a new text: the expansions past its end are dropped. */
export function withText(
  word: ShellWord,
  text: string,
  glob = false,
): ShellWord {
  const out: ShellWord = { ...word, text, raw: text };
  delete out.span;
  delete out.quotedAt;
  if (word.refs) out.refs = word.refs.filter((ref) => ref.at < text.length);
  if (word.outputAt)
    out.outputAt = word.outputAt.filter((output) => output.at < text.length);
  if (glob) Object.assign(out, { quoted: false, dynamic: true });
  return out;
}

/** Whether a word holds a value the hook does not know. */
export const unknownWord = (word: ShellWord) =>
  Boolean(word.refs?.length || word.outputAt?.length);

/** The options a layout holds under any of these names. */
export const has = (layout: OptionLayout, names: readonly string[]) =>
  layout.options.filter((o) => o.names.some((n) => names.includes(n)));

/** The offset of the first part of a word the hook does not know. */
function unknownOffset(word: ShellWord): number {
  return Math.min(
    ...(word.refs ?? []).map((ref) => ref.at),
    ...(word.outputAt ?? []).map((output) => output.at),
  );
}

/** Whether a file name names a remote host (a `:` before the first `/`)
 *  or may: an unknown part before the first `/`. */
export function remoteName(word: ShellWord): boolean {
  const unknownAt = unknownOffset(word);
  const known = Number.isFinite(unknownAt)
    ? word.text.slice(0, unknownAt)
    : word.text;
  const slash = known.indexOf("/");
  const colon = known.indexOf(":");
  if (colon !== -1 && (slash === -1 || colon < slash)) return true;
  return Number.isFinite(unknownAt) && slash === -1;
}

/** Every name in a file's folder that starts with the stem of its base
 *  name (the text before its first `.`, `_` or `-` after the first
 *  character): the name a program writes when it drops a suffix. */
export function stemWord(file: ShellWord): ShellWord {
  const slash = file.text.lastIndexOf("/");
  const folder = file.text.slice(0, slash + 1);
  const base = file.text.slice(slash + 1);
  const unknownBase = [
    ...(file.refs ?? []).map((ref) => ref.at),
    ...(file.outputAt ?? []).map((output) => output.at),
  ].some((at) => at > slash);
  const cut = base.slice(1).search(/[._-]/);
  const stem = unknownBase ? "" : cut === -1 ? base : base.slice(0, cut + 1);
  return withText(file, `${folder}${stem}*`, true);
}

/** The words a layout only reads: its operands, and the values of the
 *  options not named in skip. */
export function layoutReads(
  layout: OptionLayout,
  skip: readonly string[] = [],
): Map<ShellWord, ReadWord> {
  const words = new Map<ShellWord, ReadWord>();
  for (const operand of layout.operands)
    words.set(operand, {
      from: literalPrefix(operand),
      ended: layout.ended.has(operand),
    });
  for (const option of layout.options)
    if (
      option.value &&
      layout.values.has(option.value) &&
      !option.names.some((n) => skip.includes(n))
    )
      words.set(option.value, {
        from: literalPrefix(option.value),
        ended: true,
      });
  return words;
}

/** An option as a refusal shows it: its name, and its value as written. */
export function shownOption(
  layout: OptionLayout,
  { names, value }: ParsedOption,
): string {
  if (!value) return names[0];
  return `${names[0]} ${layout.values.has(value) ? (value.raw ?? value.text) : value.text}`;
}

/** Several readings of one call (the name tar on Linux and on macOS) as
 *  one layout: a word is a value, or after the end of the options, only
 *  when every reading says so. */
export function mergeLayouts(layouts: OptionLayout[]): OptionLayout {
  const [first, ...rest] = layouts;
  const unknowns = layouts.flatMap((layout) =>
    layout.unknownAt === undefined ? [] : [layout.unknownAt],
  );
  return {
    options: layouts.flatMap((layout) => layout.options),
    values: new Set(
      [...first.values].filter((word) =>
        rest.every((layout) => layout.values.has(word)),
      ),
    ),
    ended: new Set(
      [...first.ended].filter((word) =>
        rest.every((layout) => layout.ended.has(word)),
      ),
    ),
    operands: [...new Set(layouts.flatMap((layout) => layout.operands))],
    ...(unknowns.length ? { unknownAt: Math.min(...unknowns) } : {}),
  };
}

/** The words every reading of a call only reads, as the first reads them. */
export function intersectReads(
  readings: Map<ShellWord, ReadWord>[],
): Map<ShellWord, ReadWord> {
  const [first, ...rest] = readings;
  return new Map(
    [...first].filter(([word]) => rest.every((reads) => reads.has(word))),
  );
}

/** The operands from a layout's first unknown option on, in a grammar
 *  where a word's place sets its role: that option may take the next
 *  word, so each later operand may be an output, its siblings or a tree. */
export function afterUnknown(
  layout: OptionLayout,
  args: ShellWord[],
): ShellWord[] {
  const unknownAt = layout.unknownAt;
  if (unknownAt === undefined) return [];
  return layout.operands
    .filter((word) => args.indexOf(word) > unknownAt)
    .flatMap((word) => [
      word,
      withText(word, `${word.text}*`, true),
      stemWord(word),
      belowDirectory(word, "**"),
    ]);
}
