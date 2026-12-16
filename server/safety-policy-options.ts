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
      if (eq !== -1) {
        layout.options.push({
          names,
          value: { ...word, text: text.slice(eq + 1) },
          at: i,
        });
        continue;
      }
      if (names.some((n) => table.value.has(n)) && args[i + 1]) {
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
      if (!table.value.has(flag)) {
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
