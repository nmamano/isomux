// Programs that write files through their own grammar (tasks dcfc28eb,
// 62ca8f2b): tar (GNU and bsdtar), unzip, the gzip family and the other
// compressors, split, csplit, uniq, iconv and xxd. Each grammar follows GNU
// tar 1.35, bsdtar 3.7.2, Info-ZIP unzip 6.0, gzip 1.12, pigz 2.8, bzip2
// 1.0.8, xz 5.4.5, zstd 1.5.5, lz4 1.9.4, lzop 1.04, lzip 1.24, plzip
// 1.11, lunzip 1.14, brotli 1.1.0, ncompress 5.0, pbzip2 1.1.13, lbzip2
// 2.5, coreutils 9.4, glibc iconv and xxd 2023-10-25. An archive's
// contents are unknown, so an extract writes any name below its folder.

import {
  afterUnknown,
  belowDirectory,
  everyPath,
  has,
  layoutReads,
  layoutWith,
  mergeLayouts,
  intersectReads,
  remoteName,
  shownOption,
  stemWord,
  unknownWord,
  withText,
  type OptionLayout,
  type OptionTable,
  type ParsedOption,
  type WriterGrammar,
} from "./safety-policy-options.ts";
import type { ShellWord } from "./safety-policy-shell.ts";

export const GZIP_FAMILY = [
  "gzip",
  "gunzip",
  "pigz",
  "unpigz",
  "bzip2",
  "bunzip2",
  "xz",
  "unxz",
  "lzma",
  "unlzma",
  "zstd",
  "unzstd",
  "zstdmt",
  "zstdcat",
];

/** Environment variables a program reads options (or tar its default
 *  archive) from. */
const OPTION_VARIABLES: Record<string, string[]> = {
  tar: ["TAR_OPTIONS", "TAPE"],
  unzip: ["UNZIP", "UNZIPOPT"],
  gzip: ["GZIP"],
  gunzip: ["GZIP"],
  pigz: ["GZIP", "PIGZ"],
  unpigz: ["GZIP", "PIGZ"],
  bzip2: ["BZIP2", "BZIP"],
  bunzip2: ["BZIP2", "BZIP"],
  xz: ["XZ_OPT", "XZ_DEFAULTS"],
  unxz: ["XZ_OPT", "XZ_DEFAULTS"],
  lzma: ["XZ_OPT", "XZ_DEFAULTS"],
  unlzma: ["XZ_OPT", "XZ_DEFAULTS"],
};

/** b below a: b itself when absolute. */
function joinWords(a: ShellWord, b: ShellWord): ShellWord {
  if (/^[/~]/.test(b.text)) return b;
  const head = `${a.text.replace(/\/+$/, "")}/`;
  const shift = (at: number) => at + head.length;
  return {
    text: head + b.text,
    raw: `${(a.raw ?? a.text).replace(/\/+$/, "")}/${b.raw ?? b.text}`,
    quoted: a.quoted,
    dynamic: Boolean(a.dynamic || b.dynamic) || undefined,
    refs: [
      ...(a.refs ?? []),
      ...(b.refs ?? []).map((ref) => ({ ...ref, at: shift(ref.at) })),
    ],
    outputAt: [
      ...(a.outputAt ?? []),
      ...(b.outputAt ?? []).map((o) => ({ ...o, at: shift(o.at) })),
    ],
  };
}

// GNU tar 1.35 (`tar --usage`).
const TAR_VALUE_LONG = [
  "add-file",
  "after-date",
  "blocking-factor",
  "checkpoint-action",
  "directory",
  "exclude",
  "exclude-from",
  "exclude-ignore",
  "exclude-ignore-recursive",
  "exclude-tag",
  "exclude-tag-all",
  "exclude-tag-under",
  "file",
  "files-from",
  "format",
  "group",
  "group-map",
  "hole-detection",
  "index-file",
  "info-script",
  "label",
  "level",
  "listed-incremental",
  "mode",
  "mtime",
  "new-volume-script",
  "newer",
  "newer-mtime",
  "no-quote-chars",
  "owner",
  "owner-map",
  "pax-option",
  "quote-chars",
  "quoting-style",
  "record-size",
  "rmt-command",
  "rsh-command",
  "sort",
  "sparse-version",
  "starting-file",
  "strip-components",
  "suffix",
  "tape-length",
  "to-command",
  "transform",
  "use-compress-program",
  "volno-file",
  "warning",
  "xattrs-exclude",
  "xattrs-include",
  "xform",
];
// Long options that take a value only after `=`, and the flags.
const TAR_OTHER_LONG = [
  "absolute-names",
  "acls",
  "anchored",
  "append",
  "atime-preserve",
  "auto-compress",
  "backup",
  "block-number",
  "bzip2",
  "catenate",
  "check-device",
  "check-links",
  "checkpoint",
  "clamp-mtime",
  "compare",
  "compress",
  "concatenate",
  "confirmation",
  "create",
  "delay-directory-restore",
  "delete",
  "dereference",
  "diff",
  "exclude-backups",
  "exclude-caches",
  "exclude-caches-all",
  "exclude-caches-under",
  "exclude-vcs",
  "exclude-vcs-ignores",
  "extract",
  "force-local",
  "full-time",
  "get",
  "gunzip",
  "gzip",
  "hard-dereference",
  "help",
  "ignore-case",
  "ignore-command-error",
  "ignore-failed-read",
  "ignore-zeros",
  "incremental",
  "interactive",
  "keep-directory-symlink",
  "keep-newer-files",
  "keep-old-files",
  "list",
  "lzip",
  "lzma",
  "lzop",
  "multi-volume",
  "no-acls",
  "no-anchored",
  "no-auto-compress",
  "no-check-device",
  "no-delay-directory-restore",
  "no-ignore-case",
  "no-ignore-command-error",
  "no-null",
  "no-overwrite-dir",
  "no-recursion",
  "no-same-owner",
  "no-same-permissions",
  "no-seek",
  "no-selinux",
  "no-unquote",
  "no-verbatim-files-from",
  "no-wildcards",
  "no-wildcards-match-slash",
  "no-xattrs",
  "null",
  "numeric-owner",
  "occurrence",
  "old-archive",
  "one-file-system",
  "one-top-level",
  "overwrite",
  "overwrite-dir",
  "portability",
  "posix",
  "preserve-order",
  "preserve-permissions",
  "read-full-records",
  "recursion",
  "recursive-unlink",
  "remove-files",
  "restrict",
  "same-order",
  "same-owner",
  "same-permissions",
  "seek",
  "selinux",
  "show-defaults",
  "show-omitted-dirs",
  "show-snapshot-field-ranges",
  "show-stored-names",
  "show-transformed-names",
  "skip-old-files",
  "sparse",
  "test-label",
  "to-stdout",
  "totals",
  "touch",
  "uncompress",
  "ungzip",
  "unlink-first",
  "unquote",
  "update",
  "usage",
  "utc",
  "verbatim-files-from",
  "verbose",
  "verify",
  "version",
  "wildcards",
  "wildcards-match-slash",
  "xattrs",
  "xz",
  "zstd",
];
const TAR_TABLE: OptionTable = {
  value: new Set([
    ..."gCTXfFLbHVIKN".split("").map((letter) => `-${letter}`),
    ...TAR_VALUE_LONG.map((name) => `--${name}`),
  ]),
  long: [...TAR_VALUE_LONG, ...TAR_OTHER_LONG],
};
// bsdtar 3.7.2 (libarchive), the tar of macOS: its own value letters (-s
// takes a pattern, -I is -T, -L is a flag) and long options.
const BSDTAR_VALUE_LONG = [
  "block-size",
  "cd",
  "directory",
  "exclude",
  "exclude-from",
  "file",
  "files-from",
  "format",
  "gid",
  "gname",
  "include",
  "newer",
  "newer-mtime",
  "newer-than",
  "newer-mtime-than",
  "older",
  "older-mtime",
  "older-than",
  "older-mtime-than",
  "options",
  "passphrase",
  "strip-components",
  "uid",
  "uname",
  "use-compress-program",
];
const BSDTAR_OTHER_LONG = [
  "absolute-paths",
  "acls",
  "append",
  "auto-compress",
  "b64encode",
  "bunzip2",
  "bzip",
  "bzip2",
  "check-links",
  "chroot",
  "clear-nochange-fflags",
  "compress",
  "confirmation",
  "create",
  "dereference",
  "exclude-vcs",
  "extract",
  "fast-read",
  "fflags",
  "grzip",
  "gunzip",
  "gzip",
  "help",
  "hfsCompression",
  "ignore-zeros",
  "insecure",
  "interactive",
  "keep-newer-files",
  "keep-old-files",
  "list",
  "lrzip",
  "lz4",
  "lzip",
  "lzma",
  "lzop",
  "mac-metadata",
  "modification-time",
  "no-acls",
  "no-fflags",
  "no-mac-metadata",
  "no-read-sparse",
  "no-recursion",
  "no-safe-writes",
  "no-same-owner",
  "no-same-permissions",
  "no-xattrs",
  "nodump",
  "nopreserveHFSCompression",
  "norecurse",
  "null",
  "numeric-owner",
  "one-file-system",
  "posix",
  "preserve-permissions",
  "read-full-blocks",
  "read-sparse",
  "safe-writes",
  "same-owner",
  "to-stdout",
  "totals",
  "uncompress",
  "unlink",
  "unlink-first",
  "update",
  "uuencode",
  "verbose",
  "version",
  "xattrs",
  "xz",
  "zstd",
];
const BSDTAR_TABLE: OptionTable = {
  value: new Set([
    ..."bCfIsTXW".split("").map((letter) => `-${letter}`),
    ...BSDTAR_VALUE_LONG.map((name) => `--${name}`),
  ]),
  long: [...BSDTAR_VALUE_LONG, ...BSDTAR_OTHER_LONG],
};
type TarReading = { table: OptionTable; gnu: boolean };
const GNU_TAR: TarReading = { table: TAR_TABLE, gnu: true };
const BSD_TAR: TarReading = { table: BSDTAR_TABLE, gnu: false };

const TAR_WRITING = [
  "-c",
  "--create",
  "-r",
  "--append",
  "-u",
  "--update",
  "-A",
  "--catenate",
  "--concatenate",
  "--delete",
];
const TAR_EXTRACT = ["-x", "--extract", "--get"];
const TAR_DIRECTORY = ["-C", "--directory", "--cd"];
const TAR_ARCHIVE = ["-f", "--file"];
const TAR_LIST = ["-T", "--files-from"];
const TAR_ABSOLUTE = [
  "-P",
  "--absolute-names",
  "--absolute-paths",
  "--insecure",
];
// Files tar writes in every mode.
const TAR_FILE_WRITES = [
  "--index-file",
  "-g",
  "--listed-incremental",
  "--volno-file",
];
const TAR_CODE = [
  "--to-command",
  "-I",
  "--use-compress-program",
  "--rsh-command",
  "--rmt-command",
  "-F",
  "--info-script",
  "--new-volume-script",
];
// bsdtar: -W names any long option.
const BSDTAR_CODE = ["--use-compress-program", "-W"];
// --checkpoint-action values that only print or wait.
const TAR_PRINT_ACTION =
  /^(?:bell|dot|\.|totals|echo(?:=.*)?|ttyout=.*|sleep=\d+|wait=\w+)$/s;

/** tar's words: the old-style first word (`tar xzfC a.tgz dir`) gives its
 *  value letters the next words in order; getopt reads the rest. */
function tarLayout(
  args: ShellWord[],
  table: OptionTable = TAR_TABLE,
): OptionLayout {
  const first = args.findIndex((word) => !word.redirect);
  const cluster = args[first];
  if (!cluster || cluster.text.startsWith("-") || !cluster.text)
    return layoutWith(table, args);
  const taken = new Set<number>([first]);
  const old: ParsedOption[] = [];
  const values = new Set<ShellWord>();
  let next = first + 1;
  for (const letter of cluster.text) {
    const flag = `-${letter}`;
    if (!table.value.has(flag)) {
      old.push({ names: [flag], at: first });
      continue;
    }
    while (args[next]?.redirect) next++;
    if (!args[next]) break;
    taken.add(next);
    values.add(args[next]);
    old.push({ names: [flag], value: args[next], at: next });
    next++;
  }
  // The words the old-style cluster took read as nothing to getopt.
  const rest = args.map((word, i) =>
    taken.has(i)
      ? { text: "", quoted: false, redirect: "input" as const }
      : word,
  );
  const layout = layoutWith(table, rest);
  return {
    ...layout,
    options: [...old, ...layout.options],
    values: new Set([...values, ...layout.values]),
  };
}

function tarWrites(args: ShellWord[], { table, gnu }: TarReading): ShellWord[] {
  const layout = tarLayout(args, table);
  const out: ShellWord[] = [];
  for (const { value } of has(layout, TAR_FILE_WRITES))
    if (value) out.push(value);
  const writing = has(layout, TAR_WRITING).length > 0;
  // GNU tar reads a -T list's `-C` lines as options; bsdtar reads -I as -T.
  const list = gnu ? has(layout, TAR_LIST)[0] : undefined;
  const lists = Boolean(list);
  const fromList = () =>
    everyPath({
      option: list!.names[0],
      fix: "Name the members as operands instead of a list file.",
    });
  // The -C in effect at each place: each one is below the one before it.
  const directories: { at: number; word: ShellWord }[] = [];
  for (const option of has(layout, TAR_DIRECTORY)) {
    if (!option.value) continue;
    const before = directories.at(-1)?.word;
    directories.push({
      at: option.at,
      word: before ? joinWords(before, option.value) : option.value,
    });
  }
  const directoryAt = (at: number) =>
    directories.filter((d) => d.at < at).at(-1)?.word;
  const place = (word: ShellWord) => args.indexOf(word);
  if (writing) {
    for (const { value } of has(layout, TAR_ARCHIVE))
      if (value && value.text !== "-") out.push(value);
    if (has(layout, ["--remove-files"]).length) {
      if (lists) out.push(fromList());
      for (const member of layout.operands) {
        const directory = directoryAt(place(member));
        const path = directory ? joinWords(directory, member) : member;
        out.push(path, belowDirectory(path, "**"));
      }
    }
  }
  if (
    has(layout, TAR_EXTRACT).length &&
    !has(layout, ["-O", "--to-stdout"]).length
  ) {
    const absolute = has(layout, TAR_ABSOLUTE)[0];
    if (absolute)
      out.push(
        everyPath({
          option: absolute.names[0],
          fix: `Drop ${absolute.names[0]}: tar then writes below the folder it extracts to.`,
        }),
      );
    if (lists) out.push(fromList());
    const firstDirectory = directories[0]?.at ?? Infinity;
    if (
      !directories.length ||
      layout.operands.some((member) => place(member) < firstDirectory)
    )
      out.push(belowDirectory({ text: ".", quoted: false, raw: "." }, "**"));
    for (const { word } of directories) out.push(belowDirectory(word, "**"));
    const last = directories.at(-1)?.word ?? {
      text: ".",
      quoted: false,
      raw: ".",
    };
    for (const { value } of has(layout, ["--one-top-level"]))
      if (value) out.push(belowDirectory(joinWords(last, value), "**"));
  }
  return out;
}

function tarCode(args: ShellWord[], { table, gnu }: TarReading): string | null {
  const layout = tarLayout(args, table);
  const shown = (option: ParsedOption) => shownOption(layout, option);
  const code = has(layout, gnu ? TAR_CODE : BSDTAR_CODE)[0];
  if (code) return shown(code);
  if (!gnu) return null;
  const action = has(layout, ["--checkpoint-action"]).find(
    ({ value }) =>
      !value || unknownWord(value) || !TAR_PRINT_ACTION.test(value.text),
  );
  if (action) return shown(action);
  if (has(layout, ["--force-local"]).length) return null;
  const remote = has(layout, TAR_ARCHIVE).find(
    ({ value }) => value && remoteName(value),
  );
  return remote ? shown(remote) : null;
}

/** unzip's words (Info-ZIP 6.0): options anywhere before the archive, also
 *  after `--`, where a `-` in a cluster negates the letters after it;
 *  after the archive only -d and -x are options, and -d is read after -x
 *  too. Every -d value is an exdir. */
type UnzipCall = {
  layout: OptionLayout;
  archive?: ShellWord;
  exdirs: ShellWord[];
  /** A -d that unzip reads for certain: the working folder is not one. */
  certain: boolean;
  listing: boolean;
  anywhere: boolean;
  touch: boolean;
};

function unzipCall(args: ShellWord[]): UnzipCall {
  const call: UnzipCall = {
    layout: { options: [], values: new Set(), ended: new Set(), operands: [] },
    exdirs: [],
    certain: false,
    listing: false,
    anywhere: false,
    touch: false,
  };
  const { layout } = call;
  const listed = new Set<string>();
  let negated = false;
  let zipinfo = false;
  let words = 0;
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (word.redirect) continue;
    const text = word.text;
    const value = (rest: string, flag: string): ShellWord | undefined => {
      if (rest) {
        const attached = { ...word, text: rest };
        layout.options.push({ names: [flag], value: attached, at: i });
        return attached;
      }
      let j = i + 1;
      while (args[j]?.redirect) j++;
      if (!args[j]) return undefined;
      layout.values.add(args[j]);
      layout.options.push({ names: [flag], value: args[j], at: j });
      i = j;
      return args[j];
    };
    if (!call.archive) {
      if (words++ === 0 && /^-Z/.test(text)) zipinfo = true;
      if (!text.startsWith("-") || text === "-") {
        call.archive = word;
        layout.operands.push(word);
        continue;
      }
      let off = false;
      for (let j = 1; j < text.length; j++) {
        const letter = text[j];
        if (letter === "-") {
          off = true;
          continue;
        }
        if (off && "ltvzcp".includes(letter)) negated = true;
        if (!off && "ltvzcp".includes(letter)) listed.add(letter);
        if (letter === ":") call.anywhere = true;
        if (letter === "T" && !off) call.touch = true;
        if (letter === "d" || letter === "P") {
          const found = value(text.slice(j + 1), `-${letter}`);
          if (letter === "d" && found) {
            call.exdirs.push(found);
            if (!off) call.certain = true;
          }
          break;
        }
      }
      continue;
    }
    if (/^-d/.test(text)) {
      const found = value(text.slice(2), "-d");
      if (found) {
        call.exdirs.push(found);
        call.certain = true;
      }
      continue;
    }
    if (text === "-x") {
      layout.options.push({ names: ["-x"], at: i });
      continue;
    }
    layout.operands.push(word);
  }
  call.listing = zipinfo || (listed.size > 0 && !negated);
  return call;
}

function unzipWrites(args: ShellWord[]): ShellWord[] {
  const call = unzipCall(args);
  const out: ShellWord[] = [];
  if (call.touch && call.archive) out.push(call.archive);
  if (call.listing) return out;
  if (call.anywhere)
    out.push(
      everyPath({
        option: "-:",
        fix: "Drop the -: option: unzip then writes below the folder it extracts to.",
      }),
    );
  if (!call.certain)
    out.push(belowDirectory({ text: ".", quoted: false, raw: "." }, "**"));
  for (const exdir of call.exdirs) out.push(belowDirectory(exdir, "**"));
  return out;
}

// The gzip family: value options, long names, and the flags that make it
// write no file.
const GZIP_LONG = [
  "best",
  "decompress",
  "fast",
  "force",
  "help",
  "keep",
  "license",
  "list",
  "name",
  "no-name",
  "quiet",
  "recursive",
  "rsyncable",
  "stdout",
  "suffix",
  "synchronous",
  "test",
  "to-stdout",
  "uncompress",
  "verbose",
  "version",
];
const PIGZ_LONG = [
  "alias",
  "blocksize",
  "comment",
  "decompress",
  "fast",
  "best",
  "force",
  "help",
  "huffman",
  "independent",
  "iterations",
  "keep",
  "license",
  "list",
  "maxsplits",
  "name",
  "no-name",
  "no-time",
  "processes",
  "quiet",
  "recursive",
  "rle",
  "rsyncable",
  "stdout",
  "suffix",
  "synchronous",
  "test",
  "time",
  "to-stdout",
  "verbose",
  "version",
  "zip",
  "zlib",
];
const XZ_VALUE_LONG = [
  "block-list",
  "block-size",
  "check",
  "flush-timeout",
  "format",
  "memlimit",
  "memlimit-compress",
  "memlimit-decompress",
  "memlimit-mt-decompress",
  "memory",
  "suffix",
  "threads",
];
const XZ_LONG = [
  ...XZ_VALUE_LONG,
  "arm",
  "arm64",
  "armthumb",
  "compress",
  "decompress",
  "delta",
  "extreme",
  "fast",
  "best",
  "files",
  "files0",
  "force",
  "help",
  "ia64",
  "ignore-check",
  "info-memory",
  "keep",
  "list",
  "long-help",
  "lzma1",
  "lzma2",
  "no-adjust",
  "no-sparse",
  "no-warn",
  "powerpc",
  "quiet",
  "robot",
  "single-stream",
  "sparc",
  "stdout",
  "test",
  "to-stdout",
  "uncompress",
  "verbose",
  "version",
  "x86",
];
const ZSTD_VALUE_LONG = [
  "filelist",
  "output-dir-flat",
  "output-dir-mirror",
  "trace",
];
const ZSTD_LONG = [
  ...ZSTD_VALUE_LONG,
  "adapt",
  "auto-threads",
  "compress",
  "decompress",
  "dict",
  "exclude-compressed",
  "fast",
  "force",
  "format",
  "help",
  "keep",
  "list",
  "long",
  "maxdict",
  "memory",
  "mmap-dict",
  "no-dict",
  "patch-from",
  "priority",
  "quiet",
  "rm",
  "rsyncable",
  "single-thread",
  "size-hint",
  "stdout",
  "stream-size",
  "target-compressed-block-size",
  "test",
  "trace",
  "train",
  "train-cover",
  "train-fastcover",
  "train-legacy",
  "ultra",
  "uncompress",
  "verbose",
  "version",
];
const BZIP2_LONG = [
  "best",
  "compress",
  "decompress",
  "fast",
  "force",
  "help",
  "keep",
  "license",
  "quiet",
  "small",
  "stdout",
  "test",
  "verbose",
  "version",
];

function gzipTable(name: string): OptionTable {
  if (name.includes("pigz"))
    return {
      value: new Set([
        ..."bpSCAIJ".split("").map((letter) => `-${letter}`),
        "--blocksize",
        "--processes",
        "--suffix",
        "--comment",
        "--alias",
        "--iterations",
        "--maxsplits",
      ]),
      long: PIGZ_LONG,
    };
  if (name.includes("bz")) return { value: new Set(), long: BZIP2_LONG };
  if (name.includes("zstd"))
    return {
      value: new Set([
        "-o",
        "-D",
        ...ZSTD_VALUE_LONG.map((option) => `--${option}`),
      ]),
      long: ZSTD_LONG,
      nextWordValues: true,
    };
  if (name.includes("xz") || name.includes("lzma"))
    return {
      value: new Set([
        ..."SFCTM".split("").map((letter) => `-${letter}`),
        ...XZ_VALUE_LONG.map((option) => `--${option}`),
      ]),
      long: XZ_LONG,
    };
  return { value: new Set(["-S", "--suffix"]), long: GZIP_LONG };
}

const GZIP_STDOUT = [
  "-c",
  "--stdout",
  "--to-stdout",
  "-t",
  "--test",
  "-l",
  "--list",
];

/** What a gzip-family call writes: each input it removes, the file it
 *  writes next to it (any suffix when it compresses, the base name's stem
 *  when it decompresses), and zstd's own outputs. */
function gzipWrites(name: string, args: ShellWord[]): ShellWord[] {
  const layout = layoutWith(gzipTable(name), args);
  const out: ShellWord[] = [];
  const zstd = name.includes("zstd");
  if (zstd) {
    for (const { value } of has(layout, ["-o", "--trace"]))
      if (value) out.push(value);
    for (const { value } of has(layout, [
      "--output-dir-flat",
      "--output-dir-mirror",
    ]))
      if (value) out.push(belowDirectory(value, "**"), value);
    if (
      layout.options.some((o) => o.names.some((n) => n.startsWith("--train")))
    ) {
      if (!has(layout, ["-o"]).length)
        out.push({ text: "dictionary", quoted: false, raw: "dictionary" });
      return out;
    }
  }
  const list = has(layout, ["--filelist", "--files", "--files0"])[0];
  if (list)
    out.push(
      everyPath({
        option: list.names[0],
        fix: "Name the files as operands instead of a list file.",
      }),
    );
  if (name === "zstdcat" || has(layout, GZIP_STDOUT).length) return out;
  const decompress =
    name.includes("un") ||
    has(layout, ["-d", "--decompress", "--uncompress"]).length > 0;
  const keep = zstd
    ? !has(layout, ["--rm"]).length
    : has(layout, ["-k", "--keep"]).length > 0;
  const recursive = has(layout, ["-r", "--recursive"]).length > 0;
  const named =
    decompress &&
    !zstd &&
    !name.includes("bz") &&
    !name.includes("xz") &&
    !name.includes("lzma") &&
    has(layout, ["-N", "--name"]).length > 0;
  const suffixWord = has(layout, ["-S", "--suffix"]).at(-1)?.value;
  const suffix =
    suffixWord && !unknownWord(suffixWord) ? suffixWord.text : undefined;
  for (const file of layout.operands) {
    if (file.text === "-") continue;
    if (!keep) out.push(file);
    if (recursive) out.push(belowDirectory(file, "**"));
    const slash = file.text.lastIndexOf("/");
    const folder = file.text.slice(0, slash + 1);
    // A folder: the program skips it without -r.
    if (["", ".", ".."].includes(file.text.slice(slash + 1))) continue;
    // A suffix the hook cannot read can name any file in the folder.
    if (suffixWord && !suffix) out.push(withText(file, `${folder}*`, true));
    if (!decompress) {
      out.push(withText(file, `${file.text}*`, true));
      if (suffix) out.push(withText(file, file.text + suffix));
      continue;
    }
    if (named) out.push(withText(file, `${folder}*`, true));
    // The name without its suffix starts with the base name's stem.
    const base = file.text.slice(slash + 1);
    const unknownBase = [
      ...(file.refs ?? []).map((ref) => ref.at),
      ...(file.outputAt ?? []).map((output) => output.at),
    ].some((at) => at > slash);
    const cut = base.slice(1).search(/[._-]/);
    const stem = unknownBase ? "" : cut === -1 ? base : base.slice(0, cut + 1);
    out.push(withText(file, `${folder}${stem}*`, true));
    if (suffix && file.text.endsWith(suffix) && file.text !== suffix)
      out.push(withText(file, file.text.slice(0, -suffix.length)));
  }
  return out;
}

const SPLIT_TABLE: OptionTable = {
  value: new Set([
    ..."abClnt".split("").map((letter) => `-${letter}`),
    "--suffix-length",
    "--bytes",
    "--line-bytes",
    "--lines",
    "--number",
    "--separator",
    "--additional-suffix",
    "--filter",
  ]),
  long: [
    "additional-suffix",
    "bytes",
    "elide-empty-files",
    "filter",
    "help",
    "hex-suffixes",
    "line-bytes",
    "lines",
    "number",
    "numeric-suffixes",
    "separator",
    "suffix-length",
    "unbuffered",
    "verbose",
    "version",
  ],
};
const CSPLIT_TABLE: OptionTable = {
  value: new Set(["-b", "--suffix-format", "-f", "--prefix", "-n", "--digits"]),
  long: [
    "digits",
    "elide-empty-files",
    "help",
    "keep-files",
    "prefix",
    "quiet",
    "silent",
    "suffix-format",
    "suppress-matched",
    "version",
  ],
};
const UNIQ_TABLE: OptionTable = {
  value: new Set([
    "-f",
    "--skip-fields",
    "-s",
    "--skip-chars",
    "-w",
    "--check-chars",
  ]),
  long: [
    "all-repeated",
    "check-chars",
    "count",
    "group",
    "help",
    "ignore-case",
    "repeated",
    "skip-chars",
    "skip-fields",
    "unique",
    "version",
    "zero-terminated",
  ],
};
const ICONV_TABLE: OptionTable = {
  value: new Set(["-f", "--from-code", "-t", "--to-code", "-o", "--output"]),
  long: [
    "from-code",
    "help",
    "list",
    "output",
    "silent",
    "to-code",
    "usage",
    "verbose",
    "version",
  ],
};

// xxd's value letters and the long name each one also takes
// (`-c 4`, `-cols 4`, `-c4`).
const XXD_VALUES: Record<string, string> = {
  c: "ols",
  g: "roupsize",
  l: "en",
  n: "ame",
  o: "ffset",
  s: "eek",
  R: "",
};

/** xxd's words: options end at the first operand or `--`; `--name` reads
 *  as `-name`; a value letter takes the next word when the word is the
 *  bare letter or its long name, else the rest of the word. */
function xxdLayout(args: ShellWord[]): OptionLayout {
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
    if (ended || !text.startsWith("-") || text === "-") {
      if (ended) layout.ended.add(word);
      layout.operands.push(word);
      ended = true;
      continue;
    }
    if (text === "--") {
      ended = true;
      continue;
    }
    const option = text.startsWith("--") ? text.slice(1) : text;
    const letter = option[1];
    const tail = option.slice(2);
    if (!Object.hasOwn(XXD_VALUES, letter)) {
      layout.options.push({ names: [`-${letter}`], at: i });
      continue;
    }
    const long = XXD_VALUES[letter];
    if (tail && !(long && tail.startsWith(long))) {
      layout.options.push({
        names: [`-${letter}`],
        value: { ...word, text: tail },
        at: i,
      });
      continue;
    }
    let j = i + 1;
    while (args[j]?.redirect) j++;
    if (!args[j]) {
      layout.options.push({ names: [`-${letter}`], at: i });
      continue;
    }
    layout.values.add(args[j]);
    layout.options.push({ names: [`-${letter}`], value: args[j], at: j });
    i = j;
  }
  return layout;
}

/** The output operand of uniq and xxd (`-` is stdout). */
function secondOperand(layout: OptionLayout): ShellWord[] {
  const output = layout.operands[1];
  return output && output.text !== "-" ? [output] : [];
}

function splitWrites(args: ShellWord[]): ShellWord[] {
  const layout = layoutWith(SPLIT_TABLE, args);
  const prefix = layout.operands[1] ?? { text: "x", quoted: false, raw: "x" };
  return [withText(prefix, `${prefix.text}*`, true)];
}

function csplitWrites(args: ShellWord[]): ShellWord[] {
  const layout = layoutWith(CSPLIT_TABLE, args);
  const prefix = has(layout, ["-f", "--prefix"]).at(-1)?.value ?? {
    text: "xx",
    quoted: false,
    raw: "xx",
  };
  // A / in the suffix format names a path from the prefix's folder.
  const format = has(layout, ["-b", "--suffix-format"]).at(-1);
  const suffix = format?.value;
  return [
    withText(prefix, `${prefix.text}*`, true),
    ...(format && suffix && (suffix.text.includes("/") || unknownWord(suffix))
      ? [
          everyPath({
            option: format.names[0],
            fix: "Use a suffix format without a slash.",
          }),
        ]
      : []),
  ];
}

/** The option of split that runs a command line. */
function splitCode(args: ShellWord[]): string | null {
  const filter = has(layoutWith(SPLIT_TABLE, args), ["--filter"])[0];
  return filter
    ? `--filter ${filter.value?.raw ?? filter.value?.text ?? ""}`.trim()
    : null;
}

// lz4 1.9.4 (lz4, unlz4, lz4cat, lz4c): options anywhere until `--`;
// without -m or -r the second operand is the output (lz4 refuses a third).
const LZ4_LONG = [
  "best",
  "compress",
  "content-size",
  "decompress",
  "fast",
  "favor-decSpeed",
  "force",
  "frame-crc",
  "help",
  "keep",
  "list",
  "multiple",
  "no-content-size",
  "no-crc",
  "no-force",
  "no-frame-crc",
  "no-sparse",
  "quiet",
  "rm",
  "sparse",
  "stdout",
  "test",
  "to-stdout",
  "uncompress",
  "verbose",
  "version",
];
const LZ4_TABLE: OptionTable = {
  value: new Set(["-D"]),
  long: LZ4_LONG,
  // -B#, -b#, -e#, -i#: a number in the same word.
  optional: new Set(["-B", "-b", "-e", "-i"]),
  flags: new Set([
    ..."0123456789zdfkctmrlvqhHVys".split("").map((l) => `-${l}`),
    ...LZ4_LONG.map((n) => `--${n}`),
  ]),
};

function lz4Writes(name: string, args: ShellWord[]): ShellWord[] {
  const layout = layoutWith(LZ4_TABLE, args);
  const out: ShellWord[] = afterUnknown(layout, args);
  // lz4c reads -c with a digit as a level.
  const stdout = [
    ...(name === "lz4c" ? [] : ["-c"]),
    "--stdout",
    "--to-stdout",
    "-t",
    "--test",
    "--list",
  ];
  if (name === "lz4cat" || has(layout, stdout).length) return out;
  const remove = has(layout, ["--rm"]).length > 0;
  const many = has(layout, ["-m", "--multiple", "-r"]).length > 0;
  const recursive = has(layout, ["-r"]).length > 0;
  const files = layout.operands.filter((word) => word.text !== "-");
  const special = (word: ShellWord) => ["stdout", "null"].includes(word.text);
  const [input, ...outputs] = many ? [] : layout.operands;
  for (const output of outputs)
    if (output.text !== "-" && !special(output)) out.push(output);
  for (const file of many ? files : input && !outputs.length ? [input] : [])
    out.push(...nextToInput(file, { keep: !remove, recursive }));
  if (!many && remove && input && input.text !== "-") out.push(input);
  return out;
}

/** What a compressor writes next to an input: the input itself unless it
 *  keeps it, its tree with -r, the name with any suffix, and the names
 *  that start with its stem (the name without its suffix, or with the
 *  name the file holds). */
function nextToInput(
  file: ShellWord,
  {
    keep,
    recursive = false,
    suffixWord,
  }: { keep: boolean; recursive?: boolean; suffixWord?: ShellWord },
): ShellWord[] {
  const out: ShellWord[] = [];
  if (file.text === "-") return out;
  if (!keep) out.push(file);
  if (recursive) out.push(belowDirectory(file, "**"));
  const slash = file.text.lastIndexOf("/");
  const folder = file.text.slice(0, slash + 1);
  // A folder: the program skips it without -r.
  if (["", ".", ".."].includes(file.text.slice(slash + 1))) return out;
  const suffix =
    suffixWord && !unknownWord(suffixWord) ? suffixWord.text : undefined;
  // A suffix the hook cannot read can name any file in the folder.
  if (suffixWord && !suffix) out.push(withText(file, `${folder}*`, true));
  out.push(withText(file, `${file.text}*`, true), stemWord(file));
  if (suffix) {
    out.push(withText(file, file.text + suffix));
    if (file.text.endsWith(suffix) && file.text !== suffix)
      out.push(withText(file, file.text.slice(0, -suffix.length)));
  }
  return out;
}

/** A compressor in the gzip model (task 62ca8f2b). */
type Compressor = {
  table: OptionTable;
  /** The input stays unless one of remove; else it goes unless keep. */
  keeps: boolean;
  keep?: string[];
  remove?: string[];
  /** Options that make it write no file (stdout, test, list). */
  quiet: string[];
  recursive?: string[];
  suffix?: string[];
  /** Options whose value is the output file, and folder. */
  output?: string[];
  folder?: string[];
  /** Options that restore a name or path the file holds. */
  named?: string[];
  anywhere?: string[];
};

const LZOP_LONG_VALUES = ["output", "suffix"];
const LZOP_LONG = [
  ...LZOP_LONG_VALUES,
  "best",
  "checksum",
  "color",
  "crc32",
  "decompress",
  "delete",
  "extract",
  "fast",
  "filter",
  "force",
  "help",
  "ignore-warn",
  "info",
  "keep",
  "license",
  "list",
  "ls",
  "mono",
  "name",
  "no-checksum",
  "no-color",
  "no-mode",
  "no-name",
  "no-stdin",
  "no-time",
  "no-warn",
  "path",
  "quiet",
  "silent",
  "stdout",
  "sysinfo",
  "test",
  "to-stdout",
  "uncompress",
  "unlink",
  "verbose",
  "version",
];
const LZIP_LONG_VALUES = [
  "buffer-size",
  "data-size",
  "dictionary-size",
  "in-slots",
  "match-length",
  "member-size",
  "out-slots",
  "output",
  "threads",
  "volume-size",
];
const BROTLI_LONG_VALUES = [
  "dictionary",
  "large_window",
  "lgwin",
  "output",
  "quality",
  "suffix",
];
const BZIP_QUIET = ["-c", "--stdout", "-t", "--test"];

// lzop 1.04, lzip 1.24, plzip 1.11, lunzip 1.14, brotli 1.1.0, ncompress
// 5.0, pbzip2 1.1.13 and lbzip2 2.5.
const COMPRESSORS: Record<string, Compressor> = {
  lzop: {
    table: {
      value: new Set(["-o", "-S", ...LZOP_LONG_VALUES.map((n) => `--${n}`)]),
      long: LZOP_LONG,
      optional: new Set(["-p", "--path", "--ls", "--filter"]),
    },
    keeps: true,
    remove: ["-U", "--unlink", "--delete"],
    quiet: [
      "-c",
      "--stdout",
      "--to-stdout",
      "-t",
      "--test",
      "-l",
      "--list",
      "--ls",
      "--info",
    ],
    suffix: ["-S", "--suffix"],
    output: ["-o", "--output"],
    folder: ["-p", "--path"],
    named: ["-N", "--name"],
    anywhere: ["-P", "-x", "--extract"],
  },
  lzip: {
    table: {
      value: new Set([
        ..."bmosSnBu".split("").map((l) => `-${l}`),
        ...LZIP_LONG_VALUES.map((n) => `--${n}`),
      ]),
      long: [
        ...LZIP_LONG_VALUES,
        "best",
        "check-lib",
        "decompress",
        "empty-error",
        "fast",
        "force",
        "help",
        "keep",
        "list",
        "loose-trailing",
        "marking-error",
        "quiet",
        "recompress",
        "stdout",
        "test",
        "trailing-error",
        "verbose",
        "version",
      ],
    },
    keeps: false,
    // lzip -o keeps its input.
    keep: ["-k", "--keep", "-o", "--output"],
    quiet: ["-c", "--stdout", "-t", "--test", "-l", "--list"],
    output: ["-o", "--output"],
  },
  brotli: {
    table: {
      value: new Set([
        ..."oqwDS".split("").map((l) => `-${l}`),
        ...BROTLI_LONG_VALUES.map((n) => `--${n}`),
      ]),
      long: [
        ...BROTLI_LONG_VALUES,
        "best",
        "decompress",
        "force",
        "help",
        "keep",
        "no-copy-stat",
        "rm",
        "squash",
        "stdout",
        "test",
        "verbose",
        "version",
      ],
      // A long option takes its value only after `=`.
      optional: new Set(BROTLI_LONG_VALUES.map((n) => `--${n}`)),
    },
    keeps: true,
    remove: ["-j", "--rm"],
    quiet: ["-c", "--stdout", "-t", "--test"],
    suffix: ["-S", "--suffix"],
    output: ["-o", "--output"],
  },
  compress: {
    table: { value: new Set(["-b"]) },
    keeps: false,
    quiet: ["-c"],
    recursive: ["-r"],
  },
  pbzip2: {
    table: {
      value: new Set(),
      long: [
        "best",
        "compress",
        "decompress",
        "fast",
        "force",
        "help",
        "ignore-trailing-garbage",
        "keep",
        "loadavg",
        "quiet",
        "read",
        "stdout",
        "test",
        "verbose",
      ],
      // -b#, -m#, -p#, -S#: a number in the same word.
      optional: new Set(["-b", "-m", "-p", "-S"]),
    },
    keeps: false,
    keep: ["-k", "--keep"],
    quiet: BZIP_QUIET,
  },
  lbzip2: {
    table: {
      value: new Set(["-n"]),
      long: [
        "best",
        "compress",
        "decompress",
        "exponential",
        "fast",
        "force",
        "help",
        "keep",
        "license",
        "quiet",
        "repetitive-best",
        "repetitive-fast",
        "sequential",
        "small",
        "stdout",
        "test",
        "verbose",
        "version",
      ],
    },
    keeps: false,
    keep: ["-k", "--keep"],
    quiet: BZIP_QUIET,
  },
};

// Each name: its compressor, and whether the name decompresses or writes
// to stdout.
const COMPRESSOR_NAMES: Record<
  string,
  { kind: string; decompress?: true; stdout?: true }
> = {
  lzop: { kind: "lzop" },
  lzip: { kind: "lzip" },
  plzip: { kind: "lzip" },
  lunzip: { kind: "lzip", decompress: true },
  brotli: { kind: "brotli" },
  compress: { kind: "compress" },
  uncompress: { kind: "compress", decompress: true },
  pbzip2: { kind: "pbzip2" },
  pbunzip2: { kind: "pbzip2", decompress: true },
  pbzcat: { kind: "pbzip2", stdout: true },
  lbzip2: { kind: "lbzip2" },
  lbunzip2: { kind: "lbzip2", decompress: true },
  lbzcat: { kind: "lbzip2", stdout: true },
};

const DECOMPRESS = ["-d", "--decompress", "--uncompress", "-x", "--extract"];

function compressorWrites(name: string, args: ShellWord[]): ShellWord[] {
  const { kind, stdout } = COMPRESSOR_NAMES[name];
  const spec = COMPRESSORS[kind];
  const layout = layoutWith(spec.table, args);
  const out: ShellWord[] = [];
  const values = (names: string[] = []) =>
    has(layout, names).flatMap(({ value }) =>
      value && value.text !== "-" ? [value] : [],
    );
  for (const output of values(spec.output))
    out.push(output, withText(output, `${output.text}*`, true));
  for (const option of has(layout, spec.folder ?? []))
    out.push(belowDirectory(option.value ?? { text: ".", quoted: false }, "*"));
  if (stdout || has(layout, spec.quiet).length) return out;
  const decompress =
    COMPRESSOR_NAMES[name].decompress || has(layout, DECOMPRESS).length > 0;
  const keep = spec.keeps
    ? !has(layout, spec.remove ?? []).length
    : has(layout, spec.keep ?? []).length > 0;
  const recursive = has(layout, spec.recursive ?? []).length > 0;
  const suffixWord = has(layout, spec.suffix ?? []).at(-1)?.value;
  // With an output file, an input only goes.
  const placed = has(layout, [
    ...(spec.output ?? []),
    ...(spec.folder ?? []),
  ]).length;
  for (const file of layout.operands) {
    if (placed) {
      if (!keep && file.text !== "-") out.push(file);
      continue;
    }
    out.push(...nextToInput(file, { keep, recursive, suffixWord }));
    // A name the file holds: any name in its folder.
    if (decompress && has(layout, spec.named ?? []).length)
      out.push(withText(file, file.text.replace(/[^/]*$/, "*"), true));
  }
  const anywhere = decompress && has(layout, spec.anywhere ?? [])[0];
  if (anywhere)
    out.push(
      everyPath({
        option: anywhere.names[0],
        fix: "Decompress with -d alone: lzop then writes next to the input.",
      }),
    );
  return out;
}

const tarGrammar = (readings: TarReading[]): WriterGrammar => ({
  layout: (args) =>
    mergeLayouts(readings.map(({ table }) => tarLayout(args, table))),
  writes: (args) => readings.flatMap((reading) => tarWrites(args, reading)),
  reads: (args) =>
    intersectReads(
      readings.map(({ table }) =>
        layoutReads(tarLayout(args, table), [
          ...TAR_DIRECTORY,
          ...TAR_FILE_WRITES,
          ...TAR_CODE,
          ...BSDTAR_CODE,
          "--one-top-level",
        ]),
      ),
    ),
  code: (args) =>
    readings.map((reading) => tarCode(args, reading)).find(Boolean) ?? null,
  variables: OPTION_VARIABLES.tar,
  dash: true,
});

const gzipGrammar = (name: string): WriterGrammar => ({
  layout: (args) => layoutWith(gzipTable(name), args),
  writes: (args) => gzipWrites(name, args),
  writeValues: name.includes("zstd")
    ? ["-o", "--trace", "--output-dir-flat", "--output-dir-mirror"]
    : [],
  variables: OPTION_VARIABLES[name],
  dash: true,
});

const compressorGrammar = (name: string): WriterGrammar => {
  const spec = COMPRESSORS[COMPRESSOR_NAMES[name].kind];
  return {
    layout: (args) => layoutWith(spec.table, args),
    writes: (args) => compressorWrites(name, args),
    writeValues: [...(spec.output ?? []), ...(spec.folder ?? [])],
    variables:
      COMPRESSOR_NAMES[name].kind === "lzop"
        ? ["LZOP"]
        : COMPRESSOR_NAMES[name].kind === "lbzip2"
          ? ["LBZIP2", "BZIP2", "BZIP"]
          : undefined,
    dash: true,
  };
};

const lz4Grammar = (name: string): WriterGrammar => ({
  layout: (args) => layoutWith(LZ4_TABLE, args),
  writes: (args) => lz4Writes(name, args),
  dash: true,
});

/** The grammar of each program in this module, by name. */
export const ARCHIVER_GRAMMARS: Record<string, WriterGrammar> = {
  tar: tarGrammar([GNU_TAR, BSD_TAR]),
  bsdtar: tarGrammar([BSD_TAR]),
  unzip: {
    layout: (args) => unzipCall(args).layout,
    writes: unzipWrites,
    writeValues: ["-d"],
    variables: OPTION_VARIABLES.unzip,
    // unzip reads -d after `--`.
    dash: false,
  },
  ...Object.fromEntries(GZIP_FAMILY.map((name) => [name, gzipGrammar(name)])),
  ...Object.fromEntries(
    Object.keys(COMPRESSOR_NAMES).map((name) => [
      name,
      compressorGrammar(name),
    ]),
  ),
  ...Object.fromEntries(
    ["lz4", "unlz4", "lz4cat", "lz4c"].map((name) => [name, lz4Grammar(name)]),
  ),
  split: {
    layout: (args) => layoutWith(SPLIT_TABLE, args),
    writes: splitWrites,
    writeValues: ["--filter"],
    code: splitCode,
    dash: true,
  },
  csplit: {
    layout: (args) => layoutWith(CSPLIT_TABLE, args),
    writes: csplitWrites,
    writeValues: ["-f", "--prefix", "-b", "--suffix-format"],
    dash: true,
  },
  uniq: {
    layout: (args) => layoutWith(UNIQ_TABLE, args),
    writes: (args) => secondOperand(layoutWith(UNIQ_TABLE, args)),
    dash: true,
  },
  iconv: {
    layout: (args) => layoutWith(ICONV_TABLE, args),
    writes: (args) =>
      has(layoutWith(ICONV_TABLE, args), ["-o", "--output"]).flatMap(
        ({ value }) => (value ? [value] : []),
      ),
    writeValues: ["-o", "--output"],
    dash: true,
  },
  xxd: {
    layout: xxdLayout,
    writes: (args) => secondOperand(xxdLayout(args)),
    dash: true,
  },
};
