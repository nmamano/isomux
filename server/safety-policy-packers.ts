// Programs that write files through a grammar of their own (task
// 62ca8f2b): zip and its tools, 7-Zip, cpio, pax, ar, ranlib, gpg,
// ssh-keygen, uudecode, age, mktemp, dpkg-deb, sdiff, ditto, bsdunzip,
// unshar, and the programs that write their operands (sponge, shred and
// others). Each grammar follows Info-ZIP zip 3.0, 7-Zip 23.01, GNU cpio
// 2.15, bsdcpio 3.7.2, MirOS pax 20201030, GNU ar and ranlib 2.42, GnuPG
// 2.4.4, OpenSSH 9.6, sharutils 4.15, age 1.1, coreutils 9.4 and dpkg
// 1.22, probed on Linux;
// ditto from the macOS man page (not probed). Where telling modes apart
// costs much grammar, every mode writes its outputs. An option the hook
// does not know takes no value, and in a grammar where a word's place sets
// its role it makes each later operand a write target.

import { longReadings } from "./getopt.ts";
import {
  afterUnknown,
  belowDirectory,
  everyPath,
  has,
  layoutReads,
  layoutWith,
  intersectReads,
  mergeLayouts,
  remoteName,
  shownOption,
  stemWord,
  unknownWord,
  withText,
  type OptionLayout,
  type OptionTable,
  type WriterGrammar,
} from "./safety-policy-options.ts";
import type { ShellWord } from "./safety-policy-shell.ts";

const emptyLayout = (): OptionLayout => ({
  options: [],
  values: new Set(),
  ended: new Set(),
  operands: [],
});

const dot = (): ShellWord => ({ text: ".", quoted: false, raw: "." });

/** A word's folder as a word: `a/b` -> `a`, `b` -> `.`. */
function folderOf(word: ShellWord): ShellWord {
  const slash = word.text.lastIndexOf("/");
  if (slash === -1) return dot();
  return withText(word, word.text.slice(0, slash) || "/");
}

/** A file and every name that starts with it: its suffixed siblings
 *  (`a.zip`, `a.z01`, `key.pub`), and the stem's siblings. */
function andSuffixed(word: ShellWord): ShellWord[] {
  return [word, withText(word, `${word.text}*`, true), stemWord(word)];
}

// zip 3.0 (`zip -so`): short name, long name, and whether it takes a value
// ("list" takes words up to the next option or a lone `@`).
const ZIP_OPTIONS: [string, string, "flag" | "value" | "list"][] = [
  ["0", "store", "flag"],
  ..."123456789"
    .split("")
    .map((n): [string, string, "flag"] => [n, `compress-${n}`, "flag"]),
  ["A", "adjust-sfx", "flag"],
  ["b", "temp-path", "value"],
  ["c", "entry-comments", "flag"],
  ["d", "delete", "flag"],
  ["db", "display-bytes", "flag"],
  ["dc", "display-counts", "flag"],
  ["dd", "display-dots", "flag"],
  ["dg", "display-globaldots", "flag"],
  ["ds", "dot-size", "value"],
  ["du", "display-usize", "flag"],
  ["dv", "display-volume", "flag"],
  ["D", "no-dir-entries", "flag"],
  ["DF", "difference-archive", "flag"],
  ["e", "encrypt", "flag"],
  ["F", "fix", "flag"],
  ["FF", "fixfix", "flag"],
  ["FI", "fifo", "flag"],
  ["FS", "filesync", "flag"],
  ["f", "freshen", "flag"],
  ["fd", "force-descriptors", "flag"],
  ["fz", "force-zip64", "flag"],
  ["g", "grow", "flag"],
  ["h", "help", "flag"],
  ["H", "", "flag"],
  ["?", "", "flag"],
  ["h2", "more-help", "flag"],
  ["i", "include", "list"],
  ["j", "junk-paths", "flag"],
  ["J", "junk-sfx", "flag"],
  ["k", "DOS-names", "flag"],
  ["l", "to-crlf", "flag"],
  ["ll", "from-crlf", "flag"],
  ["lf", "logfile-path", "value"],
  ["la", "log-append", "flag"],
  ["li", "log-info", "flag"],
  ["L", "license", "flag"],
  ["m", "move", "flag"],
  ["mm", "", "flag"],
  ["MM", "must-match", "flag"],
  ["n", "suffixes", "value"],
  ["nw", "no-wild", "flag"],
  ["o", "latest-time", "flag"],
  ["O", "output-file", "value"],
  ["p", "paths", "flag"],
  ["P", "password", "value"],
  ["q", "quiet", "flag"],
  ["r", "recurse-paths", "flag"],
  ["R", "recurse-patterns", "flag"],
  ["RE", "regex", "flag"],
  ["s", "split-size", "value"],
  ["sp", "split-pause", "flag"],
  ["sv", "split-verbose", "flag"],
  ["sb", "split-bell", "flag"],
  ["sc", "show-command", "flag"],
  ["sd", "show-debug", "flag"],
  ["sf", "show-files", "flag"],
  ["so", "show-options", "flag"],
  ["su", "show-unicode", "flag"],
  ["sU", "show-just-unicode", "flag"],
  ["t", "from-date", "value"],
  ["tt", "before-date", "value"],
  ["T", "test", "flag"],
  ["TT", "unzip-command", "value"],
  ["u", "update", "flag"],
  ["U", "copy-entries", "flag"],
  ["UN", "unicode", "value"],
  ["v", "verbose", "flag"],
  ["", "version", "flag"],
  ["ws", "wild-stop-dirs", "flag"],
  ["x", "exclude", "list"],
  ["X", "strip-extra", "flag"],
  ["y", "symlinks", "flag"],
  ["z", "archive-comment", "flag"],
  ["Z", "compression-method", "value"],
  ["@", "names-stdin", "flag"],
  // zipcloak, zipnote and zipsplit.
  ["w", "write", "flag"],
  ["decrypt", "decrypt", "flag"],
];
const ZIP_LONG = ZIP_OPTIONS.map(([, long]) => long).filter(Boolean);

const zipNames = (short: string, long: string) =>
  [short && `-${short}`, long && `--${long}`].filter(Boolean);

/** zip's words (Info-ZIP 3.0): options anywhere up to `--`; a short
 *  option is one or two letters, the longest that names one; a value is
 *  the rest of the word (after an `=`) or the next word; a list takes the
 *  words up to the next option or a lone `@`; a trailing `-` negates. */
function zipLayout(args: ShellWord[], extra: string[] = []): OptionLayout {
  const layout = emptyLayout();
  const table = ZIP_OPTIONS.filter(
    ([short]) => !["w", "decrypt"].includes(short) || extra.includes(short),
  );
  let ended = false;
  const unknown = (i: number) => {
    if (layout.unknownAt === undefined) layout.unknownAt = i;
  };
  const take = (
    i: number,
    names: string[],
    kind: "value" | "list",
    attached: string,
    word: ShellWord,
  ): number => {
    if (attached) {
      layout.options.push({
        names,
        value: { ...word, text: attached.replace(/^=/, "") },
        at: i,
      });
      if (kind === "value") return i;
    }
    let j = i + 1;
    if (kind === "value") {
      if (!args[j]) {
        layout.options.push({ names, at: i });
        return i;
      }
      layout.values.add(args[j]);
      layout.options.push({ names, value: args[j], at: j });
      return j;
    }
    for (; args[j] && !args[j].text.startsWith("-"); j++) {
      if (args[j].text === "@") return j;
      layout.values.add(args[j]);
      layout.options.push({ names, value: args[j], at: j });
    }
    return j - 1;
  };
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    const text = word.text;
    if (ended || text.length < 2 || !text.startsWith("-")) {
      if (ended) layout.ended.add(word);
      layout.operands.push(word);
      continue;
    }
    if (text === "--") {
      ended = true;
      continue;
    }
    if (text.startsWith("--")) {
      const eq = text.indexOf("=");
      const bare = (eq === -1 ? text : text.slice(0, eq))
        .slice(2)
        .replace(/-$/, "");
      const found = longReadings(bare, ZIP_LONG).map((long) =>
        table.find(([, l]) => l === long),
      );
      if (!found.length || found.some((row) => !row)) {
        unknown(i);
        layout.options.push({ names: [`--${bare}`], at: i });
        continue;
      }
      const names = found.flatMap((row) => zipNames(row![0], row![1]));
      const kind = found
        .map((row) => row![2])
        .find((k): k is "value" | "list" => k !== "flag");
      if (!kind) layout.options.push({ names, at: i });
      else i = take(i, names, kind, eq === -1 ? "" : text.slice(eq), word);
      continue;
    }
    for (let j = 1; j < text.length; j++) {
      const row =
        table.find(
          ([short]) => short.length === 2 && short === text.slice(j, j + 2),
        ) ?? table.find(([short]) => short === text[j]);
      if (!row) {
        unknown(i);
        layout.options.push({ names: [`-${text[j]}`], at: i });
        continue;
      }
      const [short, long, kind] = row;
      j += short.length - 1;
      const names = zipNames(short, long);
      if (kind === "flag") {
        layout.options.push({ names, at: i });
        if (text[j + 1] === "-") j++;
        continue;
      }
      i = take(i, names, kind, text.slice(j + 1), word);
      break;
    }
  }
  return layout;
}

const ZIP_TEMP = (folder: ShellWord) => belowDirectory(folder, "zi*");

/** What zip writes: the archive (and with no suffix the same name with
 *  .zip), its split volumes and its temp file in its folder or -b; --out;
 *  the log; and with -m each input and, with -r, its tree. */
function zipWrites(args: ShellWord[]): ShellWord[] {
  const layout = zipLayout(args);
  const out: ShellWord[] = [];
  const archive = layout.operands[0];
  const temps = has(layout, ["-b"]).flatMap(({ value }) =>
    value ? [value] : [],
  );
  const outputs = [
    ...(archive && archive.text !== "-" ? [archive] : []),
    ...has(layout, ["-O"]).flatMap(({ value }) =>
      value && value.text !== "-" ? [value] : [],
    ),
  ];
  for (const output of outputs) {
    out.push(...andSuffixed(output));
    out.push(ZIP_TEMP(temps.length ? temps[0] : folderOf(output)));
  }
  for (const folder of temps) out.push(ZIP_TEMP(folder));
  for (const { value } of has(layout, ["-lf"])) if (value) out.push(value);
  if (has(layout, ["-m"]).length) {
    const tree = has(layout, ["-r"]).length > 0;
    for (const input of layout.operands.slice(1)) {
      if (input.text === "-") continue;
      out.push(input);
      if (tree) out.push(belowDirectory(input, "**"));
    }
    if (has(layout, ["-R"]).length) out.push(belowDirectory(dot(), "**"));
    if (has(layout, ["-@"]).length)
      out.push(
        everyPath({
          option: "-m -@",
          fix: "Name the files as operands instead of a list on stdin.",
        }),
      );
  }
  return [...out, ...afterUnknown(layout, args)];
}

/** zipnote -w, zipcloak and zipsplit: the archive (or zipcloak -O) and the
 *  temp file next to it or in -b; zipsplit's parts and index there. */
function zipToolWrites(name: string, args: ShellWord[]): ShellWord[] {
  const layout = zipLayout(args, ["w", "decrypt"]);
  const temps = has(layout, ["-b"]).flatMap(({ value }) =>
    value ? [value] : [],
  );
  const out: ShellWord[] = [...afterUnknown(layout, args)];
  for (const folder of temps) out.push(belowDirectory(folder, "*"));
  if (name === "zipnote" && !has(layout, ["-w"]).length) return out;
  for (const archive of layout.operands) {
    out.push(...andSuffixed(archive), belowDirectory(folderOf(archive), "zi*"));
    if (name === "zipsplit") out.push(belowDirectory(folderOf(archive), "*"));
  }
  if (name === "zipsplit") out.push(belowDirectory(dot(), "*"));
  for (const { value } of has(layout, ["-O"])) if (value) out.push(value);
  return out;
}

// 7-Zip switches (7z --help): the name, matched without case; the rest of
// the word is its value.
const SEVEN_SWITCHES = [
  "ai",
  "ax",
  "ao",
  "an",
  "bb",
  "bd",
  "bs",
  "bt",
  "i",
  "m",
  "o",
  "p",
  "r",
  "sa",
  "scc",
  "scs",
  "scrc",
  "sdel",
  "seml",
  "sfx",
  "si",
  "slp",
  "slt",
  "snh",
  "snl",
  "snld",
  "sni",
  "sns",
  "snr",
  "snc",
  "snt",
  "so",
  "spd",
  "spe",
  "spf",
  "spm",
  "ssc",
  "sse",
  "ssp",
  "ssw",
  "stl",
  "stm",
  "stx",
  "t",
  "u",
  "v",
  "w",
  "x",
  "y",
];
// Switches whose whole word is the name (an option with no value).
const SEVEN_BARE = new Set([
  "an",
  "bd",
  "bt",
  "sdel",
  "slp",
  "slt",
  "snh",
  "snl",
  "snld",
  "sni",
  "snr",
  "snc",
  "snt",
  "so",
  "spd",
  "spe",
  "spm",
  "sse",
  "ssp",
  "ssw",
  "stl",
  "y",
]);

/** 7-Zip's words: switches anywhere up to `--`, each named by the longest
 *  switch name it starts with (any case), its value attached; the first
 *  operand is the command, the second the archive, then the files and
 *  @listfiles. */
function sevenLayout(args: ShellWord[]): OptionLayout {
  const layout = emptyLayout();
  let ended = false;
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    const text = word.text;
    if (ended || text.length < 2 || !text.startsWith("-")) {
      if (ended) layout.ended.add(word);
      layout.operands.push(word);
      continue;
    }
    if (text === "--") {
      ended = true;
      continue;
    }
    const lower = text.slice(1).toLowerCase();
    const name = SEVEN_SWITCHES.filter((s) => lower.startsWith(s)).sort(
      (a, b) => b.length - a.length,
    )[0];
    const rest = name === undefined ? "" : text.slice(1 + name.length);
    // A bare switch takes only `-` (sns-, ssc-): more makes it unknown.
    if (name === undefined || (SEVEN_BARE.has(name) && !/^-?$/.test(rest))) {
      if (layout.unknownAt === undefined) layout.unknownAt = i;
      layout.options.push({ names: [text], at: i });
      continue;
    }
    layout.options.push({
      names: [`-${name}`],
      value: rest ? { ...word, text: rest } : undefined,
      at: i,
    });
  }
  return layout;
}

const SEVEN_ADD = ["a", "u", "d", "rn"];
const SEVEN_EXTRACT = ["e", "x"];
const SEVEN_READ = ["b", "h", "i", "l", "t"];

function sevenWrites(args: ShellWord[]): ShellWord[] {
  const layout = sevenLayout(args);
  const [command, archive, ...files] = layout.operands;
  const out: ShellWord[] = [...afterUnknown(layout, args)];
  const verb =
    command && !unknownWord(command) ? command.text.toLowerCase() : "";
  // A command the hook does not know may be any of them.
  const adds = !SEVEN_READ.includes(verb) && !SEVEN_EXTRACT.includes(verb);
  const extracts = !SEVEN_READ.includes(verb) && !SEVEN_ADD.includes(verb);
  if (adds && archive) {
    out.push(...andSuffixed(archive));
    for (const { value } of has(layout, ["-u"])) {
      const bang = value?.text.indexOf("!") ?? -1;
      if (value && bang !== -1)
        out.push(withText(value, value.text.slice(bang + 1)));
    }
    if (has(layout, ["-sdel"]).length)
      for (const file of files) {
        if (file.text.startsWith("@") && !layout.ended.has(file)) {
          out.push(
            everyPath({
              option: "-sdel",
              fix: "Name the files as operands instead of a list file.",
            }),
          );
          continue;
        }
        out.push(file, belowDirectory(file, "**"));
      }
  }
  if (extracts && !has(layout, ["-so"]).length) {
    const folders = has(layout, ["-o"]).flatMap(({ value }) =>
      value ? [value] : [],
    );
    for (const folder of folders.length ? folders : [dot()])
      out.push(folder, belowDirectory(folder, "**"));
    const keeps = has(layout, ["-spf", "-snld"])[0];
    if (keeps)
      out.push(
        everyPath({
          option: keeps.names[0],
          fix: `Drop ${keeps.names[0]}: 7-Zip then writes below the output folder.`,
        }),
      );
  }
  for (const { value } of has(layout, ["-w"]))
    if (value) out.push(belowDirectory(value, "*"));
  return out;
}

function sevenReads(args: ShellWord[]) {
  const layout = sevenLayout(args);
  return layoutReads({ ...layout, operands: layout.operands.slice(1) }, [
    "-o",
    "-w",
    "-u",
  ]);
}

// GNU cpio 2.15 (argp) and bsdcpio 3.7.2.
const CPIO_LONG_VALUES = [
  "block-size",
  "io-size",
  "directory",
  "format",
  "owner",
  "warning",
  "file",
  "message",
  "rsh-command",
  "pattern-file",
];
const CPIO_LONG_FLAGS = [
  "extract",
  "create",
  "pass-through",
  "list",
  "force-local",
  "quiet",
  "verbose",
  "dot",
  "swap",
  "nonmatching",
  "numeric-uid-gid",
  "rename",
  "rename-batch-file",
  "swap-bytes",
  "swap-halfwords",
  "to-stdout",
  "only-verify-crc",
  "append",
  "device-independent",
  "reproducible",
  "ignore-devno",
  "ignore-dirnlink",
  "renumber-inodes",
  "link",
  "absolute-filenames",
  "no-absolute-filenames",
  "null",
  "reset-access-time",
  "dereference",
  "make-directories",
  "preserve-modification-time",
  "no-preserve-owner",
  "sparse",
  "unconditional",
  "help",
  "usage",
  "version",
];
const CPIO_TABLE: OptionTable = {
  value: new Set([
    ..."CDHRWFMIEO".split("").map((l) => `-${l}`),
    ...CPIO_LONG_VALUES.map((n) => `--${n}`),
  ]),
  long: [...CPIO_LONG_VALUES, ...CPIO_LONG_FLAGS],
  flags: new Set([
    ..."0aAbBcdfilLmnoprsStuvV?".split("").map((l) => `-${l}`),
    ...CPIO_LONG_FLAGS.map((n) => `--${n}`),
  ]),
};
const BSDCPIO_LONG_VALUES = ["format", "passphrase", "file"];
const BSDCPIO_LONG_FLAGS = [
  "create",
  "extract",
  "insecure",
  "list",
  "lrzip",
  "lz4",
  "lzma",
  "lzop",
  "grzip",
  "make-directories",
  "no-preserve-owner",
  "null",
  "numeric-uid-gid",
  "pass-through",
  "preserve-modification-time",
  "quiet",
  "b64encode",
  "uuencode",
  "verbose",
  "version",
  "help",
  "xz",
  "zstd",
  "dot",
];
const BSDCPIO_TABLE: OptionTable = {
  value: new Set([
    ..."CEFHIOR".split("").map((l) => `-${l}`),
    ...BSDCPIO_LONG_VALUES.map((n) => `--${n}`),
  ]),
  long: [...BSDCPIO_LONG_VALUES, ...BSDCPIO_LONG_FLAGS],
  flags: new Set([
    ..."0AaBcdfhiJjLlmnoprtuVvyZz".split("").map((l) => `-${l}`),
    ...BSDCPIO_LONG_FLAGS.map((n) => `--${n}`),
  ]),
};

const CPIO_ARCHIVE = ["-F", "--file", "-I", "-O"];

function cpioWritesWith(
  table: OptionTable,
  args: ShellWord[],
  gnu: boolean,
): ShellWord[] {
  const layout = layoutWith(table, args);
  const out: ShellWord[] = [];
  const extract = has(layout, ["-i", "--extract"]).length > 0;
  const create = has(layout, ["-o", "--create"]).length > 0;
  const pass = has(layout, ["-p", "--pass-through"]).length > 0;
  if (create)
    for (const { value } of has(layout, ["-O", "-F", "--file"]))
      if (value && value.text !== "-") out.push(value);
  const insecure = gnu
    ? !has(layout, ["--no-absolute-filenames"]).length ||
      has(layout, ["--absolute-filenames"]).length > 0
    : has(layout, ["--insecure"]).length > 0;
  const listing =
    has(layout, ["-t", "--list", "--to-stdout", "--only-verify-crc"]).length >
    0;
  if (extract && !listing) {
    if (insecure)
      out.push(
        everyPath(
          gnu
            ? {
                option: "-i",
                fix: "Add --no-absolute-filenames: cpio then writes below the folder it extracts to.",
              }
            : {
                option: "--insecure",
                fix: "Drop --insecure: cpio then writes below the folder it extracts to.",
              },
        ),
      );
    const folders = has(layout, ["-D", "--directory"]).flatMap(({ value }) =>
      value ? [value] : [],
    );
    for (const folder of folders.length ? folders : [dot()])
      out.push(belowDirectory(folder, "**"));
  }
  if (pass) {
    for (const destination of layout.operands)
      out.push(destination, belowDirectory(destination, "**"));
    if (gnu || insecure)
      out.push(
        everyPath({
          option: "-p",
          fix: "Copy the files with cp -a or tar instead.",
        }),
      );
  }
  return out;
}

function cpioCodeWith(table: OptionTable, args: ShellWord[]): string | null {
  const layout = layoutWith(table, args);
  const rsh = has(layout, ["--rsh-command"])[0];
  if (rsh) return shownOption(layout, rsh);
  if (has(layout, ["--force-local"]).length) return null;
  const remote = has(layout, CPIO_ARCHIVE).find(
    ({ value }) => value && remoteName(value),
  );
  return remote ? shownOption(layout, remote) : null;
}

const CPIO_WRITE_VALUES = [
  "-D",
  "--directory",
  "-O",
  "-F",
  "--file",
  "--rsh-command",
];

/** The two readings of the name `cpio` (GNU on Linux, bsdcpio on macOS):
 *  the writes and refusals of each, and the values both read. */
const cpioGrammar = (
  readings: { table: OptionTable; gnu: boolean }[],
): WriterGrammar => ({
  layout: (args) =>
    mergeLayouts(readings.map(({ table }) => layoutWith(table, args))),
  writes: (args) =>
    readings.flatMap(({ table, gnu }) => cpioWritesWith(table, args, gnu)),
  reads: (args) =>
    intersectReads(
      readings.map(({ table }) =>
        layoutReads(layoutWith(table, args), CPIO_WRITE_VALUES),
      ),
    ),
  code: (args) =>
    readings.map(({ table }) => cpioCodeWith(table, args)).find(Boolean) ??
    null,
  dash: true,
});

// pax (MirOS 20201030, getopt "0aB:b:cDdE:f:G:HiJjkLlM:nOo:Pp:rs:T:tU:uvwXx:YZz").
const PAX_TABLE: OptionTable = {
  value: new Set("BbEfGMopsTUx".split("").map((l) => `-${l}`)),
  flags: new Set("0acDdHiJjkLlnOPrtuvwXYZz".split("").map((l) => `-${l}`)),
};

function paxWrites(args: ShellWord[]): ShellWord[] {
  const layout = layoutWith(PAX_TABLE, args);
  const read = has(layout, ["-r"]).length > 0;
  const write = has(layout, ["-w"]).length > 0;
  const out: ShellWord[] = [];
  if (write || layout.unknownAt !== undefined)
    for (const { value } of has(layout, ["-f"]))
      if (value && value.text !== "-") out.push(value);
  if (read || layout.unknownAt !== undefined)
    out.push(everyPath({ option: "-r", fix: "Use tar instead." }));
  return out;
}

// GNU ar 2.42 (getopt "hdmpqrtxl:coOVsSuvabiMNfPTDU"); the key and its
// modifiers may also be the first word without `-`.
const AR_LONG_VALUES = ["plugin", "target", "output", "record-libdeps"];
const AR_LONG_FLAGS = ["help", "version", "thin"];
const AR_OPERATIONS = "dmpqrstx".split("").map((l) => `-${l}`);
const AR_TABLE: OptionTable = {
  value: new Set(["-l", ...AR_LONG_VALUES.map((n) => `--${n}`)]),
  long: [...AR_LONG_VALUES, ...AR_LONG_FLAGS],
  flags: new Set([
    ..."hdmpqrtxcoOVsSuvabiMNfPTDU".split("").map((l) => `-${l}`),
    ...AR_LONG_FLAGS.map((n) => `--${n}`),
  ]),
};

/** ar's words (binutils ar.c decode_options): getopt, and while the
 *  options hold no operation letter, the next operand is a key cluster,
 *  after `--` too (`ar rc a.a`, `ar -v rc a.a`, `ar v rc a.a`). A key
 *  word is never the archive. The relpos (a, b, i) and count (N) operands
 *  come before the archive. */
function arCall(args: ShellWord[]): {
  layout: OptionLayout;
  archive?: ShellWord;
  members: ShellWord[];
} {
  let layout = layoutWith(AR_TABLE, args);
  while (!has(layout, AR_OPERATIONS).length && layout.operands.length) {
    const [key, ...operands] = layout.operands;
    const at = args.indexOf(key);
    const letters = key.text.replace(/^-/, "").split("");
    // An l may or may not take a word, and a letter ar does not know ends
    // the run: each later operand may be the archive.
    const unknown =
      unknownWord(key) ||
      letters.some((l) => l === "l" || !AR_TABLE.flags!.has(`-${l}`));
    layout = {
      ...layout,
      options: [
        ...layout.options,
        ...letters.map((l) => ({ names: [`-${l}`], at })),
      ],
      operands,
      ...(unknown && layout.unknownAt === undefined ? { unknownAt: at } : {}),
    };
  }
  const skip =
    (has(layout, ["-a", "-b", "-i"]).length ? 1 : 0) +
    (has(layout, ["-N"]).length ? 1 : 0);
  return {
    layout,
    archive: layout.operands[skip],
    members: layout.operands.slice(skip + 1),
  };
}

function arWrites(args: ShellWord[]): ShellWord[] {
  const { layout, archive } = arCall(args);
  const out: ShellWord[] = [...afterUnknown(layout, args)];
  const key = (letters: string) =>
    has(
      layout,
      letters.split("").map((l) => `-${l}`),
    ).length > 0;
  if (key("dmqrs") && archive)
    out.push(archive, belowDirectory(folderOf(archive), "st*"));
  if (key("x")) {
    const folders = has(layout, ["--output"]).flatMap(({ value }) =>
      value ? [value] : [],
    );
    for (const folder of folders.length ? folders : [dot()])
      out.push(belowDirectory(folder, "**"));
    if (key("P"))
      out.push(
        everyPath({
          option: "P",
          fix: "Drop the P modifier: ar then writes below the folder it extracts to.",
        }),
      );
  }
  if (key("M"))
    out.push(
      everyPath({
        option: "-M",
        fix: "Use ar's key letters instead of an -M script.",
      }),
    );
  return out;
}

// GNU ranlib 2.42 (ar s): it rewrites each operand archive.
const RANLIB_TABLE: OptionTable = {
  value: new Set(["--plugin"]),
  long: ["plugin", "help", "version"],
  flags: new Set(["-D", "-U", "-t", "-v", "-V", "-h", "--help", "--version"]),
};

function ranlibWrites(args: ShellWord[]): ShellWord[] {
  const layout = layoutWith(RANLIB_TABLE, args);
  return layout.operands.flatMap((archive) => [
    archive,
    belowDirectory(folderOf(archive), "st*"),
  ]);
}

function ranlibCode(args: ShellWord[]): string | null {
  const at = args.find((word) => word.text.startsWith("@"));
  if (at) return at.raw ?? at.text;
  const layout = layoutWith(RANLIB_TABLE, args);
  const plugin = has(layout, ["--plugin"])[0];
  return plugin ? shownOption(layout, plugin) : null;
}

function arCode(args: ShellWord[]): string | null {
  const at = args.find((word) => word.text.startsWith("@"));
  if (at) return at.raw ?? at.text;
  const { layout } = arCall(args);
  const plugin = has(layout, ["--plugin"])[0];
  return plugin ? shownOption(layout, plugin) : null;
}

function arReads(args: ShellWord[]) {
  const { layout, archive } = arCall(args);
  return layoutReads(
    { ...layout, operands: layout.operands.filter((w) => w !== archive) },
    ["--output", "--plugin"],
  );
}

// GnuPG 2.4.4 (`gpg --dump-option-table`): the options that take a value.
const GPG_VALUES =
  `debug debug-level debug-set-iobuf-size debug-allow-large-chunks
display-charset charset options logger-fd log-file logger-file homedir
faked-system-time default-key encrypt-to hidden-encrypt-to default-recipient
group ungroup compliance default-new-key-algo min-rsa-length trust-model
photo-viewer known-notation agent-program keyboxd-program dirmngr-program
limit-card-insert-tries temp-directory exec-path default-sig-expire
default-cert-expire default-cert-level min-cert-level
personal-cipher-preferences personal-digest-preferences
personal-compress-preferences default-preference-list default-keyserver-url
default-cert-check-level tofu-default-policy compress-algo compression-algo
completes-needed marginals-needed max-cert-depth trustdb-name
force-ownertrust add-desig-revoker assert-signer assert-pubkey-algo
input-size-hint set-filesize set-notation sig-notation cert-notation
set-policy-url sig-policy-url cert-policy-url sig-keyserver-url output
max-output comment set-filename chunk-size compress-level
bzip2-compress-level auto-key-locate keyserver keyserver-options key-origin
import-options import-filter export-options export-filter list-options
list-filter keyid-format recipient hidden-recipient recipient-file
hidden-recipient-file remote-user local-user trusted-key sender
try-secret-key keyring primary-keyring secret-keyring override-session-key
override-session-key-fd s2k-mode s2k-digest-algo s2k-cipher-algo s2k-count
weak-digest verify-options disable-cipher-algo disable-pubkey-algo
cipher-algo digest-algo cert-digest-algo status-fd status-file attribute-fd
attribute-file command-fd command-file passphrase-fd passphrase-file
passphrase-repeat pinentry-mode request-origin display ttyname ttytype
lc-ctype lc-messages xauthority chuid compatibility-flags kbx-buffer-size
personal-cipher-prefs personal-compress-prefs sign-with user gpg-agent-info
reader-port ctapi-driver pcsc-driver tofu-db-format aead-algo
personal-aead-preferences`.split(/\s+/);
// The flags, and --passphrase, whose value is optional (`=` only).
const GPG_FLAGS =
  `sign clear-sign clearsign detach-sign encrypt encrypt-files symmetric store
decrypt decrypt-files verify verify-files list-keys list-public-keys list-
signatures list-sigs check-signatures check-sigs fingerprint list-secret-
keys generate-key gen-key quick-generate-key quick-gen-key quick-add-uid
quick-adduid quick-add-key quick-addkey quick-add-adsk quick-revoke-uid
quick-revuid quick-set-expire quick-set-primary-uid quick-update-pref full-
generate-key full-gen-key generate-revocation gen-revoke delete-keys delete-
secret-keys quick-sign-key quick-lsign-key quick-revoke-sig sign-key lsign-
key edit-key key-edit change-passphrase passwd generate-designated-
revocation desig-revoke export send-keys receive-keys recv-keys search-keys
refresh-keys locate-keys locate-external-keys fetch-keys show-keys export-
secret-keys export-secret-subkeys export-ssh-key export-secret-ssh-key
import fast-import card-status edit-card card-edit change-pin list-config
list-gcrypt-config gpgconf-list gpgconf-test list-packets export-ownertrust
import-ownertrust update-trustdb check-trustdb fix-trustdb list-trustdb
dearmor dearmour enarmor enarmour print-md print-mds gen-prime gen-random
server tofu-policy delete-secret-and-public-keys rebuild-keydb-caches list-
key list-sig check-sig show-key Monitor verbose no-verbose quiet no-tty no-
greeting debug-all debug-iolbf no-options log-time Configuration no-encrypt-
to encrypt-to-default-key default-recipient-self no-default-recipient no-
groups gnupg no-pgp2 no-pgp6 no-pgp7 no-pgp8 rfc2440 rfc4880 openpgp pgp6
pgp7 pgp8 always-trust exit-on-status-write-error enable-progress-filter
expert no-expert no-secmem-warning require-secmem no-require-secmem no-
permission-warning dry-run interactive ask-sig-expire no-ask-sig-expire ask-
cert-expire no-ask-cert-expire ask-cert-level no-ask-cert-level only-sign-
text-ids enable-large-rsa disable-large-rsa enable-dsa2 disable-dsa2 no-
expensive-trust-checks allow-non-selfsigned-uid no-allow-non-selfsigned-uid
allow-freeform-uid no-allow-freeform-uid preserve-permissions lock-once
lock-multiple lock-never no-compress bzip2-decompress-lowmem auto-check-
trustdb no-auto-check-trustdb no-auto-trust-new-key Input multifile
utf8-strings no-utf8-strings no-literal Output armor armour no-armor no-
armour default-comment no-comments emit-version no-emit-version no-version
not-dash-escaped escape-from-lines no-escape-from-lines mimemode textmode
no-textmode for-your-eyes-only no-for-your-eyes-only show-notation no-show-
notation show-session-key use-embedded-filename no-use-embedded-filename
unwrap mangle-dos-filenames no-mangle-dos-filenames no-symkey-cache skip-
verify list-only disable-signer-uid ImportExport no-auto-key-locate auto-
key-import no-auto-key-import auto-key-retrieve no-auto-key-retrieve
include-key-block no-include-key-block disable-dirmngr merge-only allow-
secret-key-import Keylist full-timestrings show-photos no-show-photos show-
policy-url no-show-policy-url with-colons with-tofu-info with-key-data with-
sig-list with-sig-check with-v5-fingerprint with-fingerprint with-subkey-
fingerprint with-subkey-fingerprints with-icao-spelling with-keygrip with-
key-screening with-secret with-wkd-hash with-key-origin fast-list-mode
fixed-list-mode legacy-list-mode print-dane-records show-keyring throw-
keyids no-throw-keyids try-all-secrets no-default-keyring no-keyring skip-
hidden-recipients no-skip-hidden-recipients Security force-ocb force-aead
require-backsigs require-cross-certification no-require-backsigs no-require-
cross-certification allow-weak-key-signatures allow-weak-digest-algos allow-
old-cipher-algos enable-special-filenames no-random-seed-file no-sig-cache
ignore-time-conflict ignore-valid-from ignore-crc-error ignore-mdc-error
batch no-batch yes no force-sign-key no-autostart use-keyboxd forbid-gen-key
require-compliance use-only-openpgp-card rfc2440-text no-rfc2440-text debug-
quick-random debug-ignore-expiration use-agent no-use-agent disable-ccid
honor-http-proxy strict no-strict load-extension sk-comments no-sk-comments
compress-keys compress-sigs force-v3-sigs no-force-v3-sigs force-v4-certs
no-force-v4-certs no-mdc-warning force-mdc no-force-mdc disable-mdc no-
disable-mdc allow-multisig-verification allow-multiple-messages no-allow-
multiple-messages rfc4880bis override-compliance-check help version warranty
dump-option-table dump-options passphrase`.split(/\s+/);
const GPG_TABLE: OptionTable = {
  value: new Set([
    ..."oNrRfFuz".split("").map((l) => `-${l}`),
    ...GPG_VALUES.map((n) => `--${n}`),
  ]),
  long: [...GPG_VALUES, ...GPG_FLAGS],
  optional: new Set(["--passphrase"]),
  firstOperandEnds: true,
};
const GPG_FILE_WRITES = [
  "-o",
  "--output",
  "--log-file",
  "--logger-file",
  "--keyring",
  "--primary-keyring",
  "--secret-keyring",
  "--trustdb-name",
  "--status-file",
  "--attribute-file",
];
const GPG_DIRECTORY_WRITES = ["--homedir", "--temp-directory"];
const GPG_CODE = [
  "--exec-path",
  "--photo-viewer",
  "--agent-program",
  "--dirmngr-program",
  "--keyboxd-program",
  "--load-extension",
  "--options",
];

/** What gpg writes: -o and its other files, below --homedir, and next to
 *  each operand the name with any suffix (.gpg, .asc, .sig) or its stem
 *  (a decrypt); any path with --use-embedded-filename. */
function gpgWrites(args: ShellWord[]): ShellWord[] {
  const layout = layoutWith(GPG_TABLE, args);
  const out: ShellWord[] = [];
  for (const { value } of has(layout, GPG_FILE_WRITES))
    if (value && value.text !== "-") out.push(value);
  for (const { value } of has(layout, GPG_DIRECTORY_WRITES))
    if (value) out.push(value, belowDirectory(value, "**"));
  for (const file of layout.operands)
    if (file.text !== "-") out.push(...andSuffixed(file).slice(1));
  if (has(layout, ["--use-embedded-filename"]).length)
    out.push(
      everyPath({
        option: "--use-embedded-filename",
        fix: "Drop it and name the output with -o FILE.",
      }),
    );
  return out;
}

// OpenSSH 9.6 ssh-keygen: getopt
// "ABHKLQUXceghiklopquvyC:D:E:F:I:M:N:O:P:R:V:Y:Z:a:b:f:g:m:n:r:s:t:w:z:".
const SSH_KEYGEN_TABLE: OptionTable = {
  value: new Set("CDEFIMNOPRVYZabfgmnrstwz".split("").map((l) => `-${l}`)),
  flags: new Set("ABHKLQUXceghiklopquvy".split("").map((l) => `-${l}`)),
};
// -O values that name a file ssh-keygen writes.
const SSH_KEYGEN_FILE_OPTION = /^(?:write-attestation|checkpoint)=/;

/** Every mode writes: the -f file and every name that starts with it
 *  (.pub, -cert.pub, .old), ~/.ssh with no -f, each operand and its
 *  siblings (certificates, signatures, moduli), -K's keys in the working
 *  folder, -A's host keys below -f, and the -O files. */
function sshKeygenWrites(args: ShellWord[]): ShellWord[] {
  const layout = layoutWith(SSH_KEYGEN_TABLE, args);
  const out: ShellWord[] = [];
  const files = has(layout, ["-f"]).flatMap(({ value }) =>
    value ? [value] : [],
  );
  for (const file of files) out.push(...andSuffixed(file));
  if (!files.length)
    out.push({ text: "~/.ssh/**", quoted: false, dynamic: true });
  if (has(layout, ["-A"]).length)
    for (const prefix of files.length
      ? files
      : [{ text: "/etc/ssh", quoted: false }])
      out.push(belowDirectory(prefix, "**"));
  if (has(layout, ["-K"]).length) out.push(belowDirectory(dot(), "*"));
  for (const operand of layout.operands) out.push(...andSuffixed(operand));
  for (const { value } of has(layout, ["-O"]))
    if (value && SSH_KEYGEN_FILE_OPTION.test(value.text))
      out.push(withText(value, value.text.slice(value.text.indexOf("=") + 1)));
  return out;
}

// sharutils 4.15 uudecode.
const UUDECODE_TABLE: OptionTable = {
  value: new Set(["-o", "--output-file"]),
  long: ["output-file", "continue", "help", "version", "more-help"],
  flags: new Set([
    "-c",
    "--continue",
    "-h",
    "--help",
    "-!",
    "--more-help",
    "-R",
    "-v",
    "--version",
  ]),
};

function uudecodeWrites(args: ShellWord[]): ShellWord[] {
  const layout = layoutWith(UUDECODE_TABLE, args);
  const outputs = has(layout, ["-o", "--output-file"]).flatMap(({ value }) =>
    value && value.text !== "-" && value.text !== "/dev/stdout" ? [value] : [],
  );
  // Without -o each input names its own file; -c decodes each one after
  // the other.
  if (
    !has(layout, ["-o", "--output-file"]).length ||
    layout.unknownAt !== undefined
  )
    outputs.push(
      everyPath({
        option: "",
        fix: "Add -o FILE: uudecode then writes that file.",
      }),
    );
  return outputs;
}

// age 1.1 (Go flag: options end at the first operand; -x and --x alike).
const AGE_VALUES = [
  "o",
  "output",
  "r",
  "recipient",
  "R",
  "recipients-file",
  "i",
  "identity",
  "j",
];
const AGE_FLAGS = [
  "e",
  "encrypt",
  "d",
  "decrypt",
  "a",
  "armor",
  "p",
  "passphrase",
  "version",
  "h",
  "help",
];

function ageLayout(args: ShellWord[]): OptionLayout {
  const layout = emptyLayout();
  let ended = false;
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    const match = /^--?([^=-][^=]*)(=.*)?$/s.exec(word.text);
    if (ended || !match || word.text === "-") {
      if (ended) layout.ended.add(word);
      layout.operands.push(word);
      ended = true;
      continue;
    }
    if (word.text === "--") {
      ended = true;
      continue;
    }
    const [, name, attached] = match;
    if (!AGE_VALUES.includes(name) && !AGE_FLAGS.includes(name)) {
      if (layout.unknownAt === undefined) layout.unknownAt = i;
    }
    if (attached !== undefined)
      layout.options.push({
        names: [`-${name}`],
        value: { ...word, text: attached.slice(1) },
        at: i,
      });
    else if (AGE_VALUES.includes(name) && args[i + 1]) {
      layout.values.add(args[i + 1]);
      layout.options.push({ names: [`-${name}`], value: args[i + 1], at: ++i });
    } else layout.options.push({ names: [`-${name}`], at: i });
  }
  return layout;
}

function ageWrites(args: ShellWord[]): ShellWord[] {
  const layout = ageLayout(args);
  return [
    ...has(layout, ["-o", "-output"]).flatMap(({ value }) =>
      value && value.text !== "-" ? [value] : [],
    ),
    ...afterUnknown(layout, args),
  ];
}

// coreutils 9.4 mktemp (getopt "dp:qtuV", --tmpdir[=DIR] optional).
const MKTEMP_TABLE: OptionTable = {
  value: new Set(["-p", "--suffix"]),
  long: [
    "directory",
    "dry-run",
    "quiet",
    "suffix",
    "tmpdir",
    "help",
    "version",
  ],
  flags: new Set([
    "-d",
    "-q",
    "-t",
    "-u",
    "-V",
    "--directory",
    "--dry-run",
    "--quiet",
    "--tmpdir",
    "--help",
    "--version",
  ]),
};

/** The file or folder mktemp makes: its template with the X's as any
 *  text, in -p/--tmpdir's folder, in TMPDIR or /tmp with -t or no
 *  template, else as written. */
function mktempWrites(args: ShellWord[]): ShellWord[] {
  const layout = layoutWith(MKTEMP_TABLE, args);
  const template = layout.operands.at(-1);
  const folders = has(layout, ["-p", "--tmpdir"]).flatMap(({ value }) =>
    value?.text ? [value] : [],
  );
  const inTmp = !template || has(layout, ["-t", "-p", "--tmpdir"]).length > 0;
  const name = template
    ? withText(template, template.text.replace(/X+$/, "*"), true)
    : { text: "tmp.*", quoted: false, dynamic: true };
  const out: ShellWord[] = [...afterUnknown(layout, args)];
  if (!inTmp) out.push(name);
  else
    for (const folder of folders.length
      ? folders
      : [{ text: "/tmp", quoted: false }])
      out.push(
        /^\//.test(name.text) ? name : belowDirectory(folder, name.text),
      );
  return out;
}

// dpkg 1.22 dpkg-deb: options end at the first operand.
const DPKG_DEB_TABLE: OptionTable = {
  value: new Set([
    "-Z",
    "-z",
    "-S",
    "--showformat",
    "--deb-format",
    "--threads-max",
  ]),
  long: [
    "build",
    "contents",
    "control",
    "extract",
    "vextract",
    "raw-extract",
    "field",
    "info",
    "show",
    "ctrl-tarfile",
    "fsys-tarfile",
    "showformat",
    "deb-format",
    "threads-max",
    "nocheck",
    "root-owner-group",
    "uniform-compression",
    "verbose",
    "debug",
    "help",
    "version",
  ],
  firstOperandEnds: true,
};

function dpkgDebWrites(args: ShellWord[]): ShellWord[] {
  const layout = layoutWith(DPKG_DEB_TABLE, args);
  const [first, second] = layout.operands;
  const out: ShellWord[] = [];
  if (has(layout, ["-b", "--build"]).length && first) {
    if (second) out.push(second, belowDirectory(second, "*"));
    else out.push(withText(first, `${first.text.replace(/\/+$/, "")}*`, true));
  }
  if (
    has(layout, [
      "-x",
      "--extract",
      "-X",
      "--vextract",
      "-R",
      "--raw-extract",
      "-e",
      "--control",
    ]).length
  ) {
    const folder = second ?? { text: "DEBIAN", quoted: false };
    out.push(folder, belowDirectory(folder, "**"));
  }
  return out;
}

// GNU diffutils 3.10 sdiff (getopt "abBdEHiI:lo:stvw:WZ").
const SDIFF_LONG_VALUES = [
  "output",
  "diff-program",
  "width",
  "ignore-matching-lines",
  "tabsize",
];
const SDIFF_TABLE: OptionTable = {
  value: new Set(["-o", "-w", "-I", ...SDIFF_LONG_VALUES.map((n) => `--${n}`)]),
  long: [
    ...SDIFF_LONG_VALUES,
    "expand-tabs",
    "ignore-all-space",
    "ignore-blank-lines",
    "ignore-case",
    "ignore-space-change",
    "ignore-tab-expansion",
    "ignore-trailing-space",
    "left-column",
    "minimal",
    "speed-large-files",
    "strip-trailing-cr",
    "suppress-common-lines",
    "suppress-blank-empty",
    "text",
    "help",
    "version",
  ],
};

// macOS ditto (man page, not probed): every form writes its last operand
// and what is below it.
const DITTO_TABLE: OptionTable = {
  value: new Set(["--arch", "--bom", "--zlibCompressionLevel", "--password"]),
};

function dittoWrites(args: ShellWord[]): ShellWord[] {
  const layout = layoutWith(DITTO_TABLE, args);
  const last = layout.operands.at(-1);
  return last ? [last, belowDirectory(last, "**")] : [];
}

// bsdunzip 3.7.2 (getopt "aCcd:fI:jLlnO:opP:qtuvx:yZ:"): unzip's grammar
// with its own value letters; it refuses absolute and `..` names.
const BSDUNZIP_TABLE: OptionTable = {
  value: new Set("dIOPxZ".split("").map((l) => `-${l}`)),
  flags: new Set("aCcfjLlnopqtuvy".split("").map((l) => `-${l}`)),
};

function bsdunzipWrites(args: ShellWord[]): ShellWord[] {
  const layout = layoutWith(BSDUNZIP_TABLE, args);
  if (
    layout.unknownAt === undefined &&
    has(layout, ["-l", "-t", "-v", "-c", "-p", "-Z"]).length
  )
    return [];
  const folders = has(layout, ["-d"]).flatMap(({ value }) =>
    value ? [value] : [],
  );
  return (folders.length ? folders : [dot()]).map((folder) =>
    belowDirectory(folder, "**"),
  );
}

const valuesOf = (table: OptionTable, names: string[]) => (args: ShellWord[]) =>
  has(layoutWith(table, args), names).flatMap(({ value }) =>
    value && value.text !== "-" ? [value] : [],
  );

const codeOf =
  (table: OptionTable, names: string[]) =>
  (args: ShellWord[]): string | null => {
    const layout = layoutWith(table, args);
    const option = has(layout, names)[0];
    return option ? shownOption(layout, option) : null;
  };

const ZIP_GRAMMAR: WriterGrammar = {
  layout: (args) => zipLayout(args),
  writes: zipWrites,
  writeValues: ["-b", "-O", "-lf", "-TT"],
  code: (args) => {
    const layout = zipLayout(args);
    const option = has(layout, ["-TT"])[0];
    return option ? shownOption(layout, option) : null;
  },
  variables: ["ZIP", "ZIPOPT"],
  dash: true,
};

const zipTool = (name: string): WriterGrammar => ({
  layout: (args) => zipLayout(args, ["w", "decrypt"]),
  writes: (args) => zipToolWrites(name, args),
  reads: (args) =>
    layoutReads({ ...zipLayout(args, ["w", "decrypt"]), operands: [] }, [
      "-b",
      "-O",
    ]),
  dash: true,
});

const SEVEN_GRAMMAR: WriterGrammar = {
  layout: sevenLayout,
  writes: sevenWrites,
  reads: sevenReads,
  dash: true,
};

const GPG_GRAMMAR: WriterGrammar = {
  layout: (args) => layoutWith(GPG_TABLE, args),
  writes: gpgWrites,
  writeValues: [...GPG_FILE_WRITES, ...GPG_DIRECTORY_WRITES, ...GPG_CODE],
  code: codeOf(GPG_TABLE, GPG_CODE),
  variables: ["GNUPGHOME"],
  dash: true,
};

const PAX_GRAMMAR: WriterGrammar = {
  layout: (args) => layoutWith(PAX_TABLE, args),
  writes: paxWrites,
  writeValues: ["-f", "-s"],
  dash: true,
};

/** A program whose grammar the hook does not follow: it may write any
 *  path. */
const anyPathGrammar = (fix: string): WriterGrammar => ({
  layout: (args) => layoutWith({ value: new Set() }, args),
  writes: () => [everyPath({ option: "", fix })],
  reads: () => new Map(),
  dash: false,
});

// Programs that write their operands: sponge (moreutils 0.69), shred,
// chgrp, unlink, link, mkfifo and mknod (coreutils 9.4), fallocate
// (util-linux 2.39) and mkfile (macOS man page, not probed). A hard link
// writes the file it links too.
const operandWriter = (
  table: OptionTable,
  written: (layout: OptionLayout) => ShellWord[] = (layout) => layout.operands,
): WriterGrammar => ({
  layout: (args) => layoutWith(table, args),
  writes: (args) => written(layoutWith(table, args)),
  dash: true,
});

const COREUTILS = ["help", "version"];
const SHRED_LONG_VALUES = ["iterations", "size", "random-source"];
const CHGRP_LONG = [
  "changes",
  "dereference",
  "no-dereference",
  "no-preserve-root",
  "preserve-root",
  "quiet",
  "recursive",
  "reference",
  "silent",
  "verbose",
  ...COREUTILS,
];
const NODE_TABLE: OptionTable = {
  value: new Set(["-m", "--mode"]),
  long: ["mode", "context", ...COREUTILS],
  optional: new Set(["--context"]),
};
const FALLOCATE_LONG_VALUES = ["length", "offset"];

const OPERAND_WRITERS: Record<string, WriterGrammar> = {
  sponge: operandWriter({ value: new Set() }),
  shred: operandWriter({
    value: new Set(["-n", "-s", ...SHRED_LONG_VALUES.map((n) => `--${n}`)]),
    long: [
      ...SHRED_LONG_VALUES,
      "exact",
      "force",
      "remove",
      "verbose",
      "zero",
      ...COREUTILS,
    ],
    optional: new Set(["--remove"]),
  }),
  // The first operand is the group, unless --reference names it; -R
  // writes each tree.
  chgrp: operandWriter(
    { value: new Set(["--reference"]), long: CHGRP_LONG },
    (layout) => {
      const files = has(layout, ["--reference"]).length
        ? layout.operands
        : layout.operands.slice(1);
      const trees = has(layout, ["-R", "--recursive"]).length
        ? files.map((file) => belowDirectory(file, "**"))
        : [];
      return [...files, ...trees];
    },
  ),
  unlink: operandWriter({ value: new Set(), long: COREUTILS }),
  link: operandWriter({ value: new Set(), long: COREUTILS }),
  mkfifo: operandWriter(NODE_TABLE),
  // mknod NAME TYPE [MAJOR MINOR].
  mknod: operandWriter(NODE_TABLE, (layout) => layout.operands.slice(0, 1)),
  fallocate: operandWriter({
    value: new Set(["-l", "-o", ...FALLOCATE_LONG_VALUES.map((n) => `--${n}`)]),
    long: [
      ...FALLOCATE_LONG_VALUES,
      "collapse-range",
      "dig-holes",
      "insert-range",
      "keep-size",
      "posix",
      "punch-hole",
      "verbose",
      "zero-range",
      ...COREUTILS,
    ],
  }),
  // mkfile SIZE FILE...
  mkfile: operandWriter({ value: new Set() }, (layout) =>
    layout.operands.slice(1),
  ),
};

export const PACKERS: Record<string, WriterGrammar> = {
  ...OPERAND_WRITERS,
  // unshar runs the archive with sh.
  unshar: anyPathGrammar(
    "It runs the archive as a shell script: read the archive and run its commands yourself.",
  ),
  zip: ZIP_GRAMMAR,
  zipnote: zipTool("zipnote"),
  zipcloak: zipTool("zipcloak"),
  zipsplit: zipTool("zipsplit"),
  "7z": SEVEN_GRAMMAR,
  "7za": SEVEN_GRAMMAR,
  "7zr": SEVEN_GRAMMAR,
  "7zz": SEVEN_GRAMMAR,
  cpio: cpioGrammar([
    { table: CPIO_TABLE, gnu: true },
    { table: BSDCPIO_TABLE, gnu: false },
  ]),
  bsdcpio: cpioGrammar([{ table: BSDCPIO_TABLE, gnu: false }]),
  pax: PAX_GRAMMAR,
  paxcpio: anyPathGrammar("Use cpio or tar instead."),
  paxtar: anyPathGrammar("Use tar instead."),
  ar: {
    layout: (args) => arCall(args).layout,
    writes: arWrites,
    reads: arReads,
    code: arCode,
    dash: true,
  },
  ranlib: {
    layout: (args) => layoutWith(RANLIB_TABLE, args),
    writes: ranlibWrites,
    writeValues: ["--plugin"],
    code: ranlibCode,
    dash: true,
  },
  gpg: GPG_GRAMMAR,
  gpg2: GPG_GRAMMAR,
  "ssh-keygen": {
    layout: (args) => layoutWith(SSH_KEYGEN_TABLE, args),
    writes: sshKeygenWrites,
    // An -O value can name a file it writes.
    writeValues: ["-f", "-D", "-w", "-O"],
    code: codeOf(SSH_KEYGEN_TABLE, ["-D", "-w"]),
    variables: ["SSH_SK_PROVIDER", "SSH_SK_HELPER", "SSH_ASKPASS"],
    dash: true,
  },
  uudecode: {
    layout: (args) => layoutWith(UUDECODE_TABLE, args),
    writes: uudecodeWrites,
    writeValues: ["-o", "--output-file"],
    dash: true,
  },
  age: {
    layout: ageLayout,
    writes: ageWrites,
    writeValues: ["-o", "-output"],
    dash: true,
  },
  mktemp: {
    layout: (args) => layoutWith(MKTEMP_TABLE, args),
    writes: mktempWrites,
    writeValues: ["-p", "--tmpdir"],
    variables: ["TMPDIR"],
    dash: true,
  },
  "dpkg-deb": {
    layout: (args) => layoutWith(DPKG_DEB_TABLE, args),
    writes: dpkgDebWrites,
    dash: true,
  },
  sdiff: {
    layout: (args) => layoutWith(SDIFF_TABLE, args),
    writes: valuesOf(SDIFF_TABLE, ["-o", "--output"]),
    writeValues: ["-o", "--output", "--diff-program"],
    code: codeOf(SDIFF_TABLE, ["--diff-program"]),
    dash: true,
  },
  ditto: {
    layout: (args) => layoutWith(DITTO_TABLE, args),
    writes: dittoWrites,
    dash: false,
  },
  bsdunzip: {
    layout: (args) => layoutWith(BSDUNZIP_TABLE, args),
    writes: bsdunzipWrites,
    writeValues: ["-d"],
    dash: true,
  },
};
