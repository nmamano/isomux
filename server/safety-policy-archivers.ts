// Programs that write files through their own grammar (task dcfc28eb): tar,
// unzip, the gzip family, split, csplit, uniq, iconv and xxd. Each grammar
// follows GNU tar 1.35, Info-ZIP unzip 6.0, gzip 1.12, pigz 2.8, bzip2
// 1.0.8, xz 5.4.5, zstd 1.5.5, coreutils 9.4, glibc iconv and xxd
// 2023-10-25. An archive's contents are unknown, so an extract writes any
// name below its folder.

import {
  belowDirectory,
  layoutWith,
  literalPrefix,
  type OptionLayout,
  type OptionTable,
  type ParsedOption,
} from "./safety-policy-options.ts";
import type { EffectiveCommand, ShellWord } from "./safety-policy-shell.ts";

/** A word a command only reads (safety-policy-programs.ts ReadWord). */
type ReadWord = { from: number; ended: boolean };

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

export const ARCHIVERS = [
  "tar",
  "unzip",
  ...GZIP_FAMILY,
  "split",
  "csplit",
  "uniq",
  "iconv",
  "xxd",
];

/** Environment variables a program reads options (or tar its default
 *  archive) from. */
export const OPTION_VARIABLES: Record<string, string[]> = {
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

const everyPath = (): ShellWord => ({
  text: "/**",
  quoted: false,
  dynamic: true,
});

/** The word with a new text: the expansions past its end are dropped. */
function withText(word: ShellWord, text: string, glob = false): ShellWord {
  const out: ShellWord = { ...word, text, raw: text };
  delete out.span;
  delete out.quotedAt;
  if (word.refs) out.refs = word.refs.filter((ref) => ref.at < text.length);
  if (word.outputAt)
    out.outputAt = word.outputAt.filter((output) => output.at < text.length);
  if (glob) Object.assign(out, { quoted: false, dynamic: true });
  return out;
}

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

const unknownWord = (word: ShellWord) =>
  Boolean(word.refs?.length || word.outputAt?.length);

const has = (layout: OptionLayout, names: readonly string[]) =>
  layout.options.filter((o) => o.names.some((n) => names.includes(n)));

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
const TAR_DIRECTORY = ["-C", "--directory"];
const TAR_ARCHIVE = ["-f", "--file"];
const TAR_LIST = ["-T", "--files-from"];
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
// --checkpoint-action values that only print or wait.
const TAR_PRINT_ACTION =
  /^(?:bell|dot|\.|totals|echo(?:=.*)?|ttyout=.*|sleep=\d+|wait=\w+)$/s;

/** tar's words: the old-style first word (`tar xzfC a.tgz dir`) gives its
 *  value letters the next words in order; getopt reads the rest. */
function tarLayout(args: ShellWord[]): OptionLayout {
  const first = args.findIndex((word) => !word.redirect);
  const cluster = args[first];
  if (!cluster || cluster.text.startsWith("-") || !cluster.text)
    return layoutWith(TAR_TABLE, args);
  const taken = new Set<number>([first]);
  const old: ParsedOption[] = [];
  const values = new Set<ShellWord>();
  let next = first + 1;
  for (const letter of cluster.text) {
    const flag = `-${letter}`;
    if (!TAR_TABLE.value.has(flag)) {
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
  const layout = layoutWith(TAR_TABLE, rest);
  return {
    ...layout,
    options: [...old, ...layout.options],
    values: new Set([...values, ...layout.values]),
  };
}

/** Whether an archive name names a remote host (a `:` before the first
 *  `/`) or may: an unknown part before the first `/`. */
function remoteArchive(word: ShellWord): boolean {
  const unknownAt = Math.min(
    ...(word.refs ?? []).map((ref) => ref.at),
    ...(word.outputAt ?? []).map((output) => output.at),
  );
  const known = Number.isFinite(unknownAt)
    ? word.text.slice(0, unknownAt)
    : word.text;
  const slash = known.indexOf("/");
  const colon = known.indexOf(":");
  if (colon !== -1 && (slash === -1 || colon < slash)) return true;
  return Number.isFinite(unknownAt) && slash === -1;
}

function tarWrites(args: ShellWord[]): ShellWord[] {
  const layout = tarLayout(args);
  const out: ShellWord[] = [];
  for (const { value } of has(layout, TAR_FILE_WRITES))
    if (value) out.push(value);
  const writing = has(layout, TAR_WRITING).length > 0;
  const lists = has(layout, TAR_LIST).length > 0;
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
      if (lists) out.push(everyPath());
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
    if (has(layout, ["-P", "--absolute-names"]).length || lists)
      out.push(everyPath());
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

function tarCode(args: ShellWord[]): string | null {
  const layout = tarLayout(args);
  const shown = ({ names, value }: ParsedOption) =>
    !value
      ? names[0]
      : `${names[0]} ${layout.values.has(value) ? (value.raw ?? value.text) : value.text}`;
  const code = has(layout, TAR_CODE)[0];
  if (code) return shown(code);
  const action = has(layout, ["--checkpoint-action"]).find(
    ({ value }) =>
      !value || unknownWord(value) || !TAR_PRINT_ACTION.test(value.text),
  );
  if (action) return shown(action);
  if (has(layout, ["--force-local"]).length) return null;
  const remote = has(layout, TAR_ARCHIVE).find(
    ({ value }) => value && remoteArchive(value),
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
  if (call.anywhere) out.push(everyPath());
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
  if (has(layout, ["--filelist", "--files", "--files0"]).length)
    out.push(everyPath());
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

/** A command's words as its program reads them, or null for none of
 *  these programs. */
export function archiverLayout(
  name: string,
  args: ShellWord[],
): OptionLayout | null {
  if (name === "tar") return tarLayout(args);
  if (name === "unzip") return unzipCall(args).layout;
  if (GZIP_FAMILY.includes(name)) return layoutWith(gzipTable(name), args);
  if (name === "split") return layoutWith(SPLIT_TABLE, args);
  if (name === "csplit") return layoutWith(CSPLIT_TABLE, args);
  if (name === "uniq") return layoutWith(UNIQ_TABLE, args);
  if (name === "iconv") return layoutWith(ICONV_TABLE, args);
  if (name === "xxd") return xxdLayout(args);
  return null;
}

/** The output operand of uniq and xxd (`-` is stdout). */
function secondOperand(layout: OptionLayout): ShellWord[] {
  const output = layout.operands[1];
  return output && output.text !== "-" ? [output] : [];
}

/** The files and trees a call of one of these programs writes. A tree or
 *  any name below a folder is a glob target. */
export function archiverWrites(command: EffectiveCommand): ShellWord[] {
  const name = command.name;
  const args = command.args.filter((word) => !word.redirect);
  if (name === "tar") return tarWrites(args);
  if (name === "unzip") return unzipWrites(args);
  if (GZIP_FAMILY.includes(name)) return gzipWrites(name, args);
  const layout = archiverLayout(name, args);
  if (!layout) return [];
  if (name === "split") {
    const prefix = layout.operands[1] ?? { text: "x", quoted: false, raw: "x" };
    return [withText(prefix, `${prefix.text}*`, true)];
  }
  if (name === "csplit") {
    const prefix = has(layout, ["-f", "--prefix"]).at(-1)?.value ?? {
      text: "xx",
      quoted: false,
      raw: "xx",
    };
    // A / in the suffix format names a path from the prefix's folder.
    const suffix = has(layout, ["-b", "--suffix-format"]).at(-1)?.value;
    return [
      withText(prefix, `${prefix.text}*`, true),
      ...(suffix && (suffix.text.includes("/") || unknownWord(suffix))
        ? [everyPath()]
        : []),
    ];
  }
  if (name === "iconv")
    return has(layout, ["-o", "--output"]).flatMap(({ value }) =>
      value ? [value] : [],
    );
  return secondOperand(layout);
}

// Option values that name a write, a folder or a program: never a read.
const WRITE_VALUES: Record<string, string[]> = {
  tar: [...TAR_DIRECTORY, ...TAR_FILE_WRITES, ...TAR_CODE, "--one-top-level"],
  unzip: ["-d"],
  zstd: ["-o", "--trace", "--output-dir-flat", "--output-dir-mirror"],
  split: ["--filter"],
  csplit: ["-f", "--prefix", "-b", "--suffix-format"],
  iconv: ["-o", "--output"],
};

/** The words a call only reads: inputs, member names, URLs and option
 *  values that name no write. The caller drops its write targets. */
export function archiverReads(
  command: EffectiveCommand,
): Map<ShellWord, ReadWord> {
  const words = new Map<ShellWord, ReadWord>();
  const args = command.args.filter((word) => !word.redirect);
  const layout = archiverLayout(command.name, args);
  if (!layout) return words;
  for (const operand of layout.operands)
    words.set(operand, {
      from: literalPrefix(operand),
      ended: layout.ended.has(operand),
    });
  const skip =
    WRITE_VALUES[command.name.includes("zstd") ? "zstd" : command.name] ?? [];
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

/** The option that makes a call run a program or write where the hook
 *  cannot follow: tar --to-command, a remote tar archive, split --filter. */
export function archiverCode(command: EffectiveCommand): string | null {
  const args = command.args.filter((word) => !word.redirect);
  if (command.name === "tar") return tarCode(args);
  if (command.name !== "split") return null;
  const filter = has(layoutWith(SPLIT_TABLE, args), ["--filter"])[0];
  return filter
    ? `--filter ${filter.value?.raw ?? filter.value?.text ?? ""}`.trim()
    : null;
}
