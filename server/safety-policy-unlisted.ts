// How the safety check reads the words of a program it does not know to
// only read (task 024ad5ad): a program off the read list
// (safety-policy-read-only.ts) and with no grammar of its own counts as one
// that can write (unlistedWriter in safety-policy-programs.ts). This module
// holds the parts of such a call the check can still read: where its
// options end, where an interpreter's script data starts, the git words it
// knows, and the paths inside a word's text.

import {
  ASSIGNMENT,
  type EffectiveCommand,
  type ShellSyntax,
  type ShellWord,
  wholeLineFunctions,
} from "./safety-policy-words.ts";
import { lineFunctions, parseCommands } from "./safety-policy-shell.ts";
import { commandCandidates } from "./safety-policy-wrappers.ts";
import { COMMAND_KEYWORDS } from "./shell-wrappers.ts";
import { READ_ONLY_PROGRAMS } from "./safety-policy-read-only.ts";
import { optionReaderCall } from "./safety-policy-option-readers.ts";
import {
  deny,
  ISOMUX_DIR,
  type PolicyDecision,
  STATE_PATH_VARIABLES,
} from "./safety-policy-core.ts";
import { DECLARATION_BUILTINS, limitText } from "./safety-policy-expansion.ts";
import { GIT_OPTIONS } from "./safety-policy-git-options.ts";
import { tmuxOptionValues } from "./safety-policy-runners.ts";
import { basename } from "path";

export { READ_ONLY_PROGRAMS };

/** The folders a program named by a path may be in and still be the
 *  program the read list means: `./cat` or `/tmp/x/cat` can be anything. */
const SYSTEM_BIN_FOLDERS = [
  "/bin",
  "/sbin",
  "/usr/bin",
  "/usr/sbin",
  "/usr/local/bin",
  "/usr/local/sbin",
  "/opt/homebrew/bin",
  "/opt/homebrew/sbin",
];

/** The options whose value is a program the reader runs: rg's
 *  preprocessor and hostname program, the pager of ag and bat. */
const RUN_OPTIONS: Record<string, readonly string[]> = {
  rg: ["--pre", "--hostname-bin"],
  ag: ["--pager"],
  bat: ["--pager"],
  batcat: ["--pager"],
};

/** The program values of a reader's run options (RUN_OPTIONS), as the
 *  words that hold them. Each is checked as a command line the line runs. */
export function readerRuns(name: string, args: ShellWord[]): ShellWord[] {
  const options = Object.hasOwn(RUN_OPTIONS, name) ? RUN_OPTIONS[name] : [];
  const out: ShellWord[] = [];
  if (!options.length) return out;
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (word.redirect) continue;
    if (word.text === "--") break;
    const eq = word.text.indexOf("=");
    const name = eq === -1 ? word.text : word.text.slice(0, eq);
    if (!options.includes(name)) continue;
    if (eq !== -1)
      out.push({
        text: word.text.slice(eq + 1),
        quoted: word.quoted,
        ...(word.dynamic ? { dynamic: true } : {}),
      });
    else if (args[i + 1]) out.push(args[++i]);
  }
  return out;
}

/** Whether a call only reads through its words: the program is on the read
 *  list and uses no option that runs a program, or its options only read
 *  (optionReaderCall). It is named by its name or from a system folder. */
export function readOnlyCall(command: EffectiveCommand): boolean {
  if (command.folder !== undefined && !systemFolder(command.folder))
    return false;
  if (!READ_ONLY_PROGRAMS.has(command.name))
    return optionReaderCall(command.name, command.args);
  return readerRuns(command.name, command.args).length === 0;
}

export function systemFolder(folder: string): boolean {
  const clean = folder.replace(/\/+$/, "") || "/";
  return SYSTEM_BIN_FOLDERS.includes(clean);
}

// systemd gives SYSTEMD_LESS to less as its options, and a lesskey file or
// text can set them too: less -o writes a file.
const SYSTEMD_PAGER_VARIABLES = [
  "SYSTEMD_LESS",
  "LESSKEYIN",
  "LESSKEY",
  "LESSKEY_CONTENT",
];

/** Variables that give a program that only reads an option or a file, so a
 *  line that names one can make it run a program (rg --pre in a config file)
 *  or write or print a file. */
export const READER_OPTION_VARIABLES: Record<string, readonly string[]> = {
  rg: ["RIPGREP_CONFIG_PATH"],
  // gzip's z*grep scripts run the program GREP names through eval.
  zgrep: ["GREP"],
  zegrep: ["GREP"],
  zfgrep: ["GREP"],
  journalctl: SYSTEMD_PAGER_VARIABLES,
  systemctl: SYSTEMD_PAGER_VARIABLES,
  // libblkid writes its cache to BLKID_FILE. The other two name the table
  // findmnt prints, as -F does.
  findmnt: ["BLKID_FILE", "LIBMOUNT_FSTAB", "LIBMOUNT_MTAB"],
};

const GIT_MESSAGE = ["-m", "--message"];

/** What an option takes as the next word: `read`, a value the program only
 *  reads (text, a number, a time, an input), `write`, a value that may name
 *  a file it writes, and `graph`, an ffmpeg filter graph, whose filters may
 *  name files to write (metadata=mode=print:file=F). */
type ValueKind = "read" | "write" | "graph";
type ValueOptions = {
  read?: readonly string[];
  write?: readonly string[];
  graph?: readonly string[];
};

// The git commands that read revisions (git help on git 2.43).
const GIT_LOG_VALUES: ValueOptions = {
  read: [
    "-n",
    "--max-count",
    "--skip",
    "--author",
    "--committer",
    "--grep",
    "--since",
    "--until",
    "--after",
    "--before",
    "-S",
    "-G",
    "-O",
  ],
  write: ["--output"],
};
const GIT_DIFF_VALUES: ValueOptions = {
  read: ["-S", "-G", "-O"],
  write: ["--output"],
};

/** The options of an unlisted program that take the next word as their
 *  value (task 84e05fad), by program, or by `git <subcommand>` and
 *  `gh <command> [<subcommand>]` where the same letter means another
 *  option elsewhere (gh -w is --web in `gh pr view` and --workflow in
 *  `gh run list`). ffmpeg, ffprobe and ffplay match a name before its
 *  stream specifier (-frames:v). A message (git commit -m, gh --body) is
 *  text, and ffmpeg, ffprobe and ffplay read every -i value as an input. */
const VALUE_OPTIONS: Record<string, ValueOptions> = {
  ffmpeg: {
    read: [
      "-i",
      "-ss",
      "-sseof",
      "-t",
      "-to",
      "-itsoffset",
      "-v",
      "-loglevel",
      "-r",
      "-framerate",
      "-s",
      "-aspect",
      "-c",
      "-codec",
      "-vcodec",
      "-acodec",
      "-b",
      "-crf",
      "-preset",
      "-tune",
      "-profile",
      "-pix_fmt",
      "-ar",
      "-ac",
      "-q",
      "-qscale",
      "-frames",
      "-vframes",
      "-aframes",
      "-g",
      "-map",
      "-threads",
      "-fps_mode",
      "-vsync",
      "-movflags",
      "-start_number",
      "-stream_loop",
      "-loop",
    ],
    graph: ["-vf", "-af", "-filter", "-filter_complex", "-lavfi"],
    write: ["-f", "-progress", "-passlogfile", "-vstats_file", "-sdp_file"],
  },
  ffprobe: {
    read: [
      "-i",
      "-v",
      "-loglevel",
      "-show_entries",
      "-of",
      "-print_format",
      "-select_streams",
      "-read_intervals",
    ],
    write: ["-o", "-f"],
  },
  ffplay: {
    read: ["-i", "-f", "-ss", "-t", "-v", "-loglevel", "-x", "-y"],
    graph: ["-vf", "-af"],
  },
  "git stash": { read: GIT_MESSAGE },
  "git notes": { read: GIT_MESSAGE },
  "git log": GIT_LOG_VALUES,
  "git show": GIT_LOG_VALUES,
  "git whatchanged": GIT_LOG_VALUES,
  "git rev-list": GIT_LOG_VALUES,
  "git diff": GIT_DIFF_VALUES,
  "git diff-tree": GIT_DIFF_VALUES,
  "git grep": { read: ["-e", "-f", "-m", "--max-count"] },
  "git cherry-pick": { read: ["-m", "--mainline"] },
  "git blame": { read: ["-L"] },
  "git archive": {
    read: ["--format", "--prefix"],
    write: ["-o", "--output"],
  },
  "git format-patch": {
    read: ["-v", "--reroll-count", "--subject-prefix"],
    write: ["-o", "--output-directory", "--output"],
  },
  gh: {
    read: [
      "--body",
      "--title",
      "-R",
      "--repo",
      "-q",
      "--jq",
      "-L",
      "--limit",
      "--json",
      "-t",
      "--template",
    ],
  },
  "gh api": {
    read: [
      "-H",
      "--header",
      "-X",
      "--method",
      "-f",
      "--raw-field",
      "-F",
      "--field",
    ],
  },
  "gh run list": {
    read: [
      "-w",
      "--workflow",
      "-b",
      "--branch",
      "-s",
      "--status",
      "-u",
      "--user",
      "-e",
      "--event",
    ],
  },
  "gh run view": { read: ["-a", "--attempt", "-j", "--job"] },
  "gh pr list": {
    read: [
      "-s",
      "--state",
      "-A",
      "--author",
      "-a",
      "--assignee",
      "-l",
      "--label",
      "-S",
      "--search",
      "-B",
      "--base",
      "-H",
      "--head",
    ],
  },
  "gh issue list": {
    read: [
      "-s",
      "--state",
      "-A",
      "--author",
      "-a",
      "--assignee",
      "-l",
      "--label",
      "-S",
      "--search",
      "-m",
      "--milestone",
    ],
  },
};

/** The keys of a call in VALUE_OPTIONS, KNOWN_FLAGS and GIT_OPTIONS (git's
 *  subcommand, also with its second word: git worktree add), and the index
 *  of its first word that may be an option: after git's subcommand, after
 *  gh's command words. */
function callKeys(
  name: string,
  args: ShellWord[],
): { keys: string[]; from: number } {
  if (name === "git") {
    const { subcommand } = gitCall(args);
    return {
      keys: ["git", ...gitNames(args).map((sub) => `git ${sub}`)],
      from: subcommand + 1,
    };
  }
  if (name === "gh") {
    const keys = ["gh"];
    let k = 0;
    for (; k < 2 && k < args.length; k++) {
      const word = args[k];
      if (word.dynamic || word.text.startsWith("-")) break;
      keys.push(`${keys.at(-1)} ${word.text}`);
    }
    return { keys, from: k };
  }
  return { keys: [optionProgram(name, args)], from: 0 };
}

/** The programs of the ffmpeg family: they read filter graphs. */
const FF_PROGRAMS = ["ffmpeg", "ffprobe", "ffplay"];

/** An option word as VALUE_OPTIONS names it: an ffmpeg-family program
 *  without the stream specifier. */
function optionName(name: string, text: string): string {
  return FF_PROGRAMS.includes(name) ? text.split(":")[0] : text;
}

/** What the option word at k takes as the next word, by VALUE_OPTIONS:
 *  "read", "write" or null (no value the check knows). */
export function valueOption(
  name: string,
  args: ShellWord[],
  k: number,
): ValueKind | null {
  const word = args[k];
  if (!word || word.dynamic) return null;
  return optionKind(name, args, word.text);
}

/** The entry of a table by key, if it has one. */
const entryOf = <T>(table: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(table, key) ? table[key] : undefined;

/** Whether each letter is a short option of a git command that takes no
 *  value, so git reads the next letter of the cluster as an option too. */
const gitFlagLetters = (key: string, letters: string): boolean =>
  [...letters].every(
    (letter) =>
      !entryOf(GIT_OPTIONS, key)?.joined?.includes(letter) &&
      (entryOf(GIT_OPTIONS, key)?.flags?.includes(`-${letter}`) ||
        entryOf(KNOWN_FLAGS, key)?.includes(`-${letter}`)),
  );

/** What an option, by its name, takes as its value (VALUE_OPTIONS). With
 *  `-f lavfi`, an ffmpeg-family input is a filter graph. */
export function optionKind(
  name: string,
  args: ShellWord[],
  text: string,
): ValueKind | null {
  if (!text.startsWith("-")) return null;
  const option = optionName(name, text);
  if (option === "-i" && lavfi(name, args)) return "graph";
  let kind: ValueKind | null = null;
  const keys = callKeys(name, args).keys;
  for (const key of keys) {
    if (entryOf(GIT_OPTIONS, key)?.read?.includes(option)) kind = "read";
    const table = entryOf(VALUE_OPTIONS, key);
    if (!table) continue;
    if (table.write?.includes(option)) return "write";
    if (table.graph?.includes(option)) return "graph";
    if (table.read?.includes(option)) kind = "read";
  }
  if (kind) return kind;
  // A cluster of flags that ends in an option with a value (git commit
  // -qam), read as git does: the last letter takes the next word.
  const cluster = /^-([a-zA-Z]+)([a-zA-Z])$/.exec(text);
  if (!cluster) return null;
  return keys.some((key) => gitFlagLetters(key, cluster[1]))
    ? optionKind(name, args, `-${cluster[2]}`)
    : null;
}

/** Whether an ffmpeg-family call reads a filter graph as an input
 *  (`-f lavfi`; task 84e05fad). */
export function lavfi(name: string, args: ShellWord[]): boolean {
  return (
    FF_PROGRAMS.includes(name) &&
    args.some(
      (word, k) =>
        word.text === "-f" &&
        !word.dynamic &&
        (args[k + 1]?.dynamic || args[k + 1]?.text === "lavfi"),
    )
  );
}

/**
 * The parts of an ffmpeg filter graph that may name a file (task
 * 84e05fad): each piece between an unescaped = : , ; [ or ], with ffmpeg's
 * '...' quotes and \ escapes removed. A filter takes a file as a named
 * option (metadata file=F) or by its place (metadata's sixth), so each
 * piece counts. ffmpeg skips the blanks at both ends of a name and a value
 * (av_get_token), and a quote or an escape at one level of its parse does
 * not keep them at the next, so each piece loses them.
 */
export function graphPieces(text: string): string[] {
  const pieces: string[] = [];
  let piece = "";
  for (let k = 0; k < text.length; k++) {
    const ch = text[k];
    if (ch === "\\") piece += text[++k] ?? "";
    else if (ch === "'") {
      const end = text.indexOf("'", k + 1);
      piece += end === -1 ? text.slice(k + 1) : text.slice(k + 1, end);
      k = end === -1 ? text.length : end;
    } else if ("=:,;[]".includes(ch)) {
      pieces.push(piece);
      piece = "";
    } else piece += ch;
  }
  pieces.push(piece);
  return pieces
    .map((one) => one.replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, ""))
    .filter((one) => one !== "");
}

/** Whether an ffmpeg call may write with the tee muxer: -f tee, or -f with
 *  a value the check cannot read (task 33781106). */
function teeMuxer(args: ShellWord[]): boolean {
  return args.some(
    (word, k) =>
      word.text === "-f" &&
      !word.dynamic &&
      args[k + 1] !== undefined &&
      (args[k + 1].text === "tee" ||
        Boolean(args[k + 1].refs?.length || args[k + 1].outputAt?.length)),
  );
}

/** text cut at each unescaped delimiter, as ffmpeg's av_get_token reads
 *  it: a \ escapes the next character, '...' quotes, and the blanks at
 *  both ends of a token that no escape or quote keeps are dropped. */
function ffmpegTokens(text: string, delimiter: string): string[] {
  const out: string[] = [];
  let token = "";
  // The length of token up to its last kept character.
  let kept = 0;
  const blank = (ch: string) => " \t\n\r".includes(ch);
  for (let k = 0; k < text.length; k++) {
    const ch = text[k];
    if (ch === "\\") {
      token += text[++k] ?? "";
      kept = token.length;
    } else if (ch === "'") {
      const end = text.indexOf("'", k + 1);
      token += end === -1 ? text.slice(k + 1) : text.slice(k + 1, end);
      kept = token.length;
      k = end === -1 ? text.length : end;
    } else if (ch === delimiter) {
      out.push(token.slice(0, kept));
      token = "";
      kept = 0;
    } else if (blank(ch) && !token) continue;
    else {
      token += ch;
      if (!blank(ch)) kept = token.length;
    }
  }
  out.push(token.slice(0, kept));
  return out;
}

/** The end of a tee output's [opt=val:...] block: the first ] that no \
 *  or '...' escapes, or -1. */
function optionsEnd(part: string): number {
  for (let k = 1; k < part.length; k++) {
    if (part[k] === "\\") k++;
    else if (part[k] === "'") {
      const end = part.indexOf("'", k + 1);
      if (end === -1) return -1;
      k = end;
    } else if (part[k] === "]") return k;
  }
  return -1;
}

/**
 * The files an ffmpeg output word names through the tee muxer or the tee:
 * protocol (task 33781106): each part between unescaped |, after an
 * optional [opt=val:...] block and a file: prefix. null: a part the check
 * cannot read (a [ block with no end). [] when the word is no tee output.
 */
export function teeOutputs(
  name: string,
  args: ShellWord[],
  word: ShellWord,
): string[] | null {
  if (name !== "ffmpeg") return [];
  let text = word.text;
  if (text.startsWith("tee:")) text = text.slice("tee:".length);
  else if (!teeMuxer(args)) return [];
  const out: string[] = [];
  for (let part of ffmpegTokens(text, "|")) {
    if (part.startsWith("[")) {
      const end = optionsEnd(part);
      if (end === -1) return null;
      part = part.slice(end + 1);
    }
    if (part.startsWith("file:")) part = part.slice("file:".length);
    if (part) out.push(part);
  }
  return out;
}

/** An ffmpeg output word whose tee outputs the check cannot read. */
export function unreadTeeOutput(
  name: string,
  words: ShellWord[],
): ShellWord | null {
  if (name !== "ffmpeg") return null;
  const args = words.filter((word) => !word.redirect);
  const values = optionValues(name, args);
  return (
    args.find(
      (word, k) =>
        !values.has(k) &&
        !word.refs?.length &&
        !word.outputAt?.length &&
        teeOutputs(name, args, word) === null,
    ) ?? null
  );
}

/** An ffmpeg tee output word with a part Isomux cannot read. */
export function denyTeeOutput(word: ShellWord): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: Isomux could not read which files the ffmpeg tee output \`${word.raw ?? word.text}\` writes: a [ options block has no closing ].\n\n` +
      `Close each [ options block with ].`,
  );
}

/** The words an unlisted program takes as an option's value
 *  (VALUE_OPTIONS), by their index in args: the value of a read option
 *  (read) or of a write option (write). No word after a literal -- is an
 *  option. */
export function optionValues(
  name: string,
  args: ShellWord[],
): Map<number, ValueKind> {
  const out = new Map<number, ValueKind>();
  // tmux: a target, a name, a folder, a format (task 00dfd2b1).
  if (name === "tmux" || name === "byobu" || name === "byobu-tmux") {
    for (const k of tmuxOptionValues(args)) out.set(k, "read");
    return out;
  }
  let k = name === "git" ? gitCall(args).subcommand + 1 : 0;
  for (; k + 1 < args.length; k++) {
    if (args[k].text === "--" && !args[k].dynamic) break;
    const kind = valueOption(name, args, k);
    if (kind) out.set(++k, kind);
  }
  return out;
}

// Flags of the git commands that read revisions and diffs.
const GIT_DIFF_FLAGS = ["-p", "-s", "-u", "-w", "-b", "-r", "-z", "-R"];

/** Options of common programs that take no value (probed on each
 *  program), so an unknown word after one is an operand: its fix is the
 *  end of options, not a join (task 024ad5ad). Picked from the agent lines
 *  the check refuses most. Keyed as VALUE_OPTIONS: -n is a count in git log
 *  and a flag in git format-patch. */
const KNOWN_FLAGS: Record<string, readonly string[]> = {
  prettier: ["--write", "--check", "--list-different", "--ignore-unknown"],
  git: [
    "--oneline",
    "--stat",
    "--name-only",
    "--name-status",
    "--no-merges",
    "--reverse",
    "--graph",
    "--cached",
    "--staged",
    "-q",
  ],
  "git log": GIT_DIFF_FLAGS,
  "git show": GIT_DIFF_FLAGS,
  "git whatchanged": GIT_DIFF_FLAGS,
  "git diff": GIT_DIFF_FLAGS,
  "git diff-tree": GIT_DIFF_FLAGS,
  "git format-patch": ["-n", "-p", "-s", "-k", "-N"],
  "git shortlog": ["-n", "-s", "-e", "-c"],
  "git ls-tree": ["-r", "-d", "-t", "-z", "-l"],
  "git cherry-pick": ["-n", "-x", "-s", "-e"],
  "git describe": ["--tags", "--all", "--always", "--long", "--contains"],
  "git cat-file": ["-e", "-p", "-s", "-t"],
  ffprobe: [
    "-hide_banner",
    "-show_streams",
    "-show_format",
    "-show_frames",
    "-show_packets",
    "-show_chapters",
    "-show_programs",
    "-show_error",
    "-show_data",
    "-show_private_data",
    "-count_frames",
    "-count_packets",
    "-pretty",
    "-unit",
    "-prefix",
    "-sexagesimal",
    "-byte_binary_prefix",
    "-bitexact",
  ],
  "git grep": ["-n", "-E", "-F", "-P", "-i", "-l", "-L", "-w", "-I", "-h"],
  "gh pr view": ["-w", "--web", "-c", "--comments"],
  "gh issue view": ["-w", "--web", "-c", "--comments"],
  "gh run view": ["-w", "--web", "-v", "--verbose", "--log", "--log-failed"],
  "gh repo view": ["-w", "--web"],
};

/** The program whose options a call's words are: the package bunx and npx
 *  run, or the program itself. */
function optionProgram(name: string, args: ShellWord[]): string {
  if (name !== "bunx" && name !== "npx") return name;
  const first = args.find(
    (word) => !word.redirect && !word.text.startsWith("-"),
  );
  return first ? first.text.replace(/@[^/]*$/, "") : name;
}

/** Whether an option word is a flag that takes no value: KNOWN_FLAGS and
 *  GIT_OPTIONS, a long option with its value joined, and git's -<n>, -U<n>,
 *  --no-<name> and a cluster of flags. */
export function knownFlag(
  name: string,
  args: ShellWord[],
  option: ShellWord,
): boolean {
  if (option.dynamic) return false;
  const text = option.text;
  if (/^--[^=]+=/.test(text)) return true;
  if (name === "git" && /^-(?:U?\d+)$/.test(text)) return true;
  // git branch --no-contains takes a commit.
  if (optionKind(name, args, text)) return false;
  if (name === "git" && text.startsWith("--no-")) return true;
  return callKeys(name, args).keys.some(
    (key) =>
      entryOf(KNOWN_FLAGS, key)?.includes(text) ||
      entryOf(GIT_OPTIONS, key)?.flags?.includes(text) ||
      (/^-[a-zA-Z]{2,}$/.test(text) && gitFlagLetters(key, text.slice(1))),
  );
}

/** git(1) options before the subcommand that take the next word as a
 *  value. */
export const GIT_GLOBAL_VALUE_OPTIONS = [
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--config-env",
  "--attr-source",
  "--super-prefix",
];

/** The git subcommands that only read the words that are not options:
 *  revisions, and paths they read (task 84e05fad). They write only through
 *  an option (--output). */
const GIT_READ_OPERANDS = [
  "log",
  "diff",
  "show",
  "rev-list",
  "merge-base",
  "cat-file",
  "ls-tree",
  "archive",
  "shortlog",
  "describe",
  "name-rev",
  "show-branch",
  "diff-tree",
  "whatchanged",
  "format-patch",
];

/** The git commands that read options after `--` and `--end-of-options` too
 *  (probed on git 2.43), so nothing ends their options: pull and remote
 *  update give the words to git fetch, which runs --upload-pack, and revert
 *  and cherry-pick to the diff options, which write --output. So does
 *  remote add with -f (remoteAddFetches). */
const GIT_NO_END: readonly string[] = [
  "pull",
  "revert",
  "cherry-pick",
  "remote update",
];

/** The git commands that take `--` as the end of their options and read the
 *  words after it as they do before it (probed on git 2.43): no path and
 *  no pattern starts there. checkout and reset read a path after it. */
export const GIT_DASH_END: readonly string[] = [
  "add",
  "am",
  "apply",
  "branch",
  "clone",
  "commit",
  "fetch",
  "init",
  "ls-files",
  "ls-remote",
  "merge",
  "mv",
  "push",
  "rebase",
  "remote add",
  "remote get-url",
  "remote remove",
  "remote rename",
  "remote set-url",
  "restore",
  "rm",
  "stash apply",
  "stash pop",
  "stash push",
  "status",
  "switch",
  "tag",
  "worktree add",
  "worktree lock",
  "worktree move",
  "worktree remove",
  "worktree unlock",
];

/** The git subcommands that only read the paths they get, on top of
 *  GIT_READ_OPERANDS. Their words keep the office state check, but the words
 *  of a git grep that the read checks judge (gitGrepWords). git grep reads
 *  --end-of-options as an operand (gitEnd). */
const GIT_PATH_READERS = ["grep", "ls-files", "status", "blame"];

/** Whether the word at k of a git call (its args) names only paths git
 *  reads (task 6d7763ff). git grep -O runs a program on each file that
 *  matches, so no word of a git grep that may hold -O does. A first `--` is
 *  no end there: it can be the value of -e. */
export function gitReadsPath(
  command: EffectiveCommand,
  args: ShellWord[],
  k: number,
): boolean {
  if (command.name !== "git") return false;
  if (command.folder !== undefined && !systemFolder(command.folder))
    return false;
  const { subcommand } = gitCall(args);
  const sub = args[subcommand];
  if (k <= subcommand || !sub || expands(sub)) return false;
  if (!GIT_PATH_READERS.includes(sub.text)) return false;
  return (
    sub.text !== "grep" || !args.slice(subcommand + 1).some(mayBeGrepPager)
  );
}

/** Whether a word of a git grep call may be -O or --open-files-in-pager:
 *  alone, in a cluster (-n3Orm; -e and -f take the rest as their value), as
 *  a prefix, or from an expansion or a brace with nothing before it that
 *  makes the word an operand. */
function mayBeGrepPager(word: ShellWord): boolean {
  if (/^-(?:[^-ef][^ef]*)?O|^--o/.test(word.text)) return true;
  return expands(word) && /^(?:-[^$`{]*)?[$`{]/.test(word.text);
}

/** Whether bash may give the word another text than it shows. */
export const expands = (word: ShellWord): boolean =>
  Boolean(
    word.dynamic ||
    word.refs?.length ||
    word.outputAt?.length ||
    word.open !== undefined,
  );

/** Whether the word at k of a call (its args) is an operand the program
 *  only reads, so no write target: of a git subcommand that only reads its
 *  operands (GIT_READ_OPERANDS), or ffprobe's input (with no `-f lavfi`).
 *  Such a word comes after the end of the options, or is no option after
 *  a literal word that takes no value (the subcommand, an operand, a known
 *  flag, the value of a known value option). The word after an option of
 *  unknown arity may be its value: a file it writes. git rev-parse only
 *  prints: no word after it is a target. */
export function readOperand(
  name: string,
  args: ShellWord[],
  k: number,
): boolean {
  let first = 0;
  if (name === "git") {
    const { subcommand } = gitCall(args);
    const sub = args[subcommand]?.text ?? "";
    if (k <= subcommand || args[subcommand]?.dynamic) return false;
    if (sub === "rev-parse") return true;
    if (!GIT_READ_OPERANDS.includes(sub)) return false;
    first = subcommand + 1;
  } else if (name !== "ffprobe" || lavfi(name, args)) return false;
  const end = unlistedEnd(name, args);
  if (end !== -1 && k > end) return true;
  if (args[k].text.startsWith("-")) return false;
  if (k === first) return true;
  const before = args[k - 1];
  if (before.dynamic) return false;
  if (!before.text.startsWith("-")) return true;
  return knownFlag(name, args, before);
}

/** The words of a git call the check knows: the values of its global
 *  options (a value is never an option) and its subcommand. */
export function gitCall(args: ShellWord[]): {
  values: Set<ShellWord>;
  subcommand: number;
} {
  const values = new Set<ShellWord>();
  let i = 0;
  for (; i < args.length; i++) {
    const word = args[i];
    if (word.redirect) continue;
    if (GIT_GLOBAL_VALUE_OPTIONS.includes(word.text)) {
      if (args[i + 1]) values.add(args[++i]);
      continue;
    }
    if (word.text.startsWith("-") && !word.dynamic) continue;
    break;
  }
  return { values, subcommand: i };
}

/** The word after a git call's subcommand that is no literal option. */
function secondWord(
  args: ShellWord[],
  subcommand: number,
): ShellWord | undefined {
  return args
    .slice(subcommand + 1)
    .find(
      (word) => word.dynamic || !/^-./.test(word.text) || word.text === "--",
    );
}

/** A git call's subcommand, and with its second word, as the lists above
 *  name it: `worktree`, `worktree add`. Only literal words count, and an
 *  option before the second one does not (git remote -v update). */
function gitNames(args: ShellWord[]): string[] {
  const { subcommand } = gitCall(args);
  const sub = args[subcommand];
  if (!sub || sub.dynamic) return [];
  const second = secondWord(args, subcommand);
  return second && !second.dynamic
    ? [sub.text, `${sub.text} ${second.text}`]
    : [sub.text];
}

/** Whether a git remote add call may fetch: -f, --fetch or an option the
 *  check does not know, before a literal end of options. A word with an
 *  unknown value there is refused on its own. */
function remoteAddFetches(args: ShellWord[]): boolean {
  const { subcommand } = gitCall(args);
  const add = args.findIndex(
    (word, k) => k > subcommand && word.text === "add",
  );
  for (let k = add + 1; k < args.length; k++) {
    const word = args[k];
    if (word.dynamic || !word.text.startsWith("-")) continue;
    if (["--", "--end-of-options"].includes(word.text)) return false;
    if (word.text === "--fetch" || /^-[a-zA-Z]*f/.test(word.text)) return true;
    if (valueOption("git", args, k)) k++;
    else if (!knownFlag("git", args, word)) return true;
  }
  return false;
}

/** How a word of a git call can be kept from being an option: after a
 *  marker that ends the options and keeps the meaning of the words after
 *  it, after no word ("none": GIT_NO_END), not that the check knows
 *  ("path": `--` starts paths there), or in a way the check cannot tell
 *  ("unnamed": an expansion may name the command, as in S=pull; git $S). */
export type GitEnd = "--" | "--end-of-options" | "none" | "path" | "unnamed";

/** Whether an expansion may name a git call's command, or the second word
 *  of a git remote. */
function gitUnnamed(args: ShellWord[]): boolean {
  const { subcommand } = gitCall(args);
  const mayBeAny = (word: ShellWord | undefined) =>
    word !== undefined && expands(word);
  return (
    mayBeAny(args[subcommand]) ||
    (args[subcommand]?.text === "remote" &&
      mayBeAny(secondWord(args, subcommand)))
  );
}

export function gitEnd(args: ShellWord[]): GitEnd {
  if (gitUnnamed(args)) return "unnamed";
  const names = gitNames(args);
  const listed = (list: readonly string[]) =>
    names.some((name) => list.includes(name));
  if (
    listed(GIT_NO_END) ||
    (names.includes("remote add") && remoteAddFetches(args))
  )
    return "none";
  // They read revisions, and -- would start paths there. rev-parse prints
  // --end-of-options, checkout refuses it, and range-diff and grep read it
  // as an operand.
  if (listed(GIT_READ_OPERANDS)) return "--end-of-options";
  return listed(GIT_DASH_END) ? "--" : "path";
}

/** The word that ends an unlisted program's options for certain, as its
 *  index in args (without redirects), or -1: a literal `--`, and for the
 *  git subcommands that read revisions after it, `--end-of-options`. No
 *  word does for a git command that reads options after both, or that an
 *  expansion names. */
export function unlistedEnd(name: string, args: ShellWord[]): number {
  let from = 0;
  let marker = "--";
  if (name === "git") {
    const end = gitEnd(args);
    if (end === "none" || end === "unnamed") return -1;
    if (end !== "path") marker = end;
    from = gitCall(args).subcommand + 1;
  }
  for (let k = from; k < args.length; k++) {
    const word = args[k];
    if (word.dynamic || word.refs || word.outputAt) continue;
    if (word.text === "--" || word.text === marker) return k;
  }
  return -1;
}

/** The word a refusal puts before an unknown word to end the options, or
 *  null when the program has none the check knows (gitEnd). */
export function unlistedEndMarker(
  name: string,
  args: ShellWord[],
): string | null {
  if (name !== "git") return "--";
  const end = gitEnd(args);
  return end === "--" || end === "--end-of-options" ? end : null;
}

/**
 * The later words a fix moves before an unknown word of git or gh (task
 * 84e05fad), which read options anywhere before the end of their options:
 * each later literal option, with its value where VALUE_OPTIONS says it
 * takes one. Other words stay in place after the end of options, where
 * they are operands; so do a literal -- and the words after it, except
 * where -- is the marker: then that word moves too, as the last one, and is
 * the end of options. Null when the program reads its options in place, or
 * when an option of unknown arity comes before a word that may be its value.
 * args: the call's words without redirects; at: the unknown word.
 */
export function laterOptions(
  name: string,
  args: ShellWord[],
  at: number,
): ShellWord[] | null {
  const marker = unlistedEndMarker(name, args);
  if (!(name === "gh" || (name === "git" && marker !== null))) return null;
  const option = (word: ShellWord | undefined) =>
    word !== undefined &&
    !word.dynamic &&
    word.text.length > 1 &&
    word.text.startsWith("-");
  const moved: ShellWord[] = [];
  for (let k = at + 1; k < args.length; k++) {
    const word = args[k];
    if (!option(word)) continue;
    if (word.text === "--") {
      if (name === "git" && marker === "--") moved.push(word);
      break;
    }
    moved.push(word);
    if (knownFlag(name, args, word)) continue;
    if (valueOption(name, args, k)) {
      if (k + 1 < args.length) moved.push(args[++k]);
      continue;
    }
    if (k + 1 < args.length && !option(args[k + 1])) return null;
  }
  return moved;
}

/** Interpreters whose script's words are its data. */
type InterpreterGrammar = {
  /** Short options that take a value. */
  shortValue: string;
  /** Short options whose value is the code or module to run. */
  shortCode: string;
  longValue: readonly string[];
  longCode: readonly string[];
  /** Words before the options: `run` for deno. */
  verb?: string;
};

const PYTHON: InterpreterGrammar = {
  shortValue: "WX",
  shortCode: "cm",
  longValue: ["--check-hash-based-pycs"],
  longCode: [],
};

const INTERPRETERS: Record<string, InterpreterGrammar> = {
  python: PYTHON,
  python2: PYTHON,
  python3: PYTHON,
  node: {
    shortValue: "rC",
    shortCode: "ep",
    longValue: [
      "--require",
      "--import",
      "--loader",
      "--experimental-loader",
      "--conditions",
      "--input-type",
      "--env-file",
      "--title",
    ],
    longCode: ["--eval", "--print"],
  },
  bun: {
    shortValue: "rcdl",
    shortCode: "e",
    longValue: [
      "--cwd",
      "--preload",
      "--env-file",
      "--config",
      "--define",
      "--loader",
      "--tsconfig-override",
    ],
    longCode: ["--eval", "--print"],
  },
  // ruby 3: -e code, -r LIB, -I DIR, -C DIR, -E ENC, -F SEP.
  ruby: {
    shortValue: "rICEF",
    shortCode: "e",
    longValue: ["--encoding", "--external-encoding", "--internal-encoding"],
    longCode: [],
  },
  deno: {
    shortValue: "rcL",
    shortCode: "",
    longValue: ["--config", "--import-map", "--location", "--reload"],
    longCode: [],
    verb: "run",
  },
};

/**
 * Where a script call's data starts (task 024ad5ad): the words after the
 * script file, `-` (stdin), or the code of -c / -e / -m are the script's
 * argv, never the interpreter's options or write targets, as for a
 * shell's data words (task 2ecda2ce). code: the index of the script word,
 * which stays a word of the interpreter unless it is an option's code
 * value (value). Null when any word before it is not literal, since then
 * an expansion can move the script.
 */
export function interpreterCall(
  name: string,
  args: ShellWord[],
): { code: number; data: number; value: boolean } | null {
  const base = /^python\d+(?:\.\d+)*$/.test(name) ? "python3" : name;
  const grammar = Object.hasOwn(INTERPRETERS, base) ? INTERPRETERS[base] : null;
  if (!grammar) return null;
  const words = args.filter((word) => !word.redirect);
  let k = 0;
  if (grammar.verb) {
    if (words[0]?.text !== grammar.verb) return null;
    k = 1;
  } else if (base === "bun") {
    // bun runs a file, or `bun run` a file or a package script; its other
    // subcommands (test, x, build, install) are programs of their own.
    const first = words[0];
    if (first?.text === "run") k = 1;
    else if (!first || first.dynamic || !/[./]/.test(first.text)) return null;
  }
  for (; k < words.length; k++) {
    const word = words[k];
    if (word.dynamic || word.refs || word.outputAt) return null;
    const text = word.text;
    if (text === "--")
      return k + 1 < words.length
        ? { code: k + 1, data: k + 2, value: false }
        : null;
    if (text === "-") return { code: k, data: k + 1, value: false };
    if (text.startsWith("--")) {
      const option = text.split("=")[0];
      if (grammar.longCode.includes(option))
        return text.includes("=")
          ? { code: k, data: k + 1, value: true }
          : { code: k + 1, data: k + 2, value: true };
      if (grammar.longValue.includes(option) && !text.includes("=")) k++;
      continue;
    }
    if (text.startsWith("-")) {
      for (let i = 1; i < text.length; i++) {
        if (grammar.shortCode.includes(text[i]))
          return i + 1 < text.length
            ? { code: k, data: k + 1, value: true }
            : { code: k + 1, data: k + 2, value: true };
        if (grammar.shortValue.includes(text[i])) {
          if (i + 1 === text.length) k++;
          break;
        }
      }
      continue;
    }
    return { code: k, data: k + 1, value: false };
  }
  return null;
}

/** The part of a word from offset `start`, with its references, after
 *  `prefix` (literal text). Its raw is kept where the word is written as
 *  its text up to `start`. */
export function wordFrom(
  word: ShellWord,
  start: number,
  prefix = "",
): ShellWord {
  const at = (n: number) => n - start + prefix.length;
  const head = word.text.slice(0, start);
  const part: ShellWord = {
    text: prefix + word.text.slice(start),
    quoted: word.quoted,
    ...(word.dynamic ? { dynamic: true } : {}),
    ...(word.raw?.startsWith(head)
      ? { raw: prefix + word.raw.slice(start) }
      : {}),
  };
  const refs = word.refs?.filter((ref) => ref.at >= start);
  if (refs?.length)
    part.refs = refs.map((ref) => ({
      ...ref,
      at: at(ref.at),
      ...(ref.end === undefined ? {} : { end: at(ref.end) }),
    }));
  if (word.open !== undefined) part.open = at(Math.max(word.open, start));
  const quotes = word.quotedAt?.filter((n) => n >= start);
  if (quotes?.length) part.quotedAt = quotes.map(at);
  const outputs = word.outputAt?.filter((output) => output.at >= start);
  if (outputs?.length)
    part.outputAt = outputs.map((output) => ({ ...output, at: at(output.at) }));
  return part;
}

/**
 * The parts of a word in which an unlisted program may name a file (task
 * 024ad5ad): the word, the value of NAME=VALUE, the value of --opt=VALUE
 * (bash keeps a ~ there as written), and the value of a short option
 * joined to it. A short option word may be a cluster of flags, so its value
 * may start after each letter. Where the word has an unknown part before
 * the value can start, the value may start there. An option's value is no
 * option: its part is marked ended. ended: the program's options have
 * ended before the word.
 */
export function unlistedParts(word: ShellWord, ended: boolean): ShellWord[] {
  const text = word.text;
  const hole = Math.min(
    text.length,
    ...(word.refs ?? []).map((ref) => ref.at),
    ...(word.outputAt ?? []).map((output) => output.at),
    ...(word.open === undefined ? [] : [word.open]),
  );
  const value = (start: number, prefix = ""): ShellWord => ({
    ...wordFrom(word, start, prefix),
    ended: true,
  });
  if (ended || !text.startsWith("-")) {
    const name = ASSIGNMENT.exec(text)?.[0].length;
    if (name !== undefined && name <= hole) return [value(name)];
    return [ended ? { ...word, ended: true } : word];
  }
  if (text.startsWith("--")) {
    const eq = text.indexOf("=");
    if (eq !== -1 && eq < hole)
      return [value(eq + 1, text[eq + 1] === "~" ? "./" : "")];
    return hole < text.length ? [value(hole)] : [];
  }
  const parts: ShellWord[] = [];
  for (let k = 2; k < text.length; k++) {
    parts.push(value(k));
    if (k >= hole || !/[A-Za-z0-9]/.test(text[k])) break;
  }
  return parts;
}

/**
 * A word with each $(pwd) and `pwd` in it replaced by the shell folder,
 * which the caller knows (task 024ad5ad), and each $PWD and ${PWD} when
 * `pwd` is set: the line leaves PWD as bash sets it. Else the word as it
 * is, as for a here-string, a word with other command output, and a
 * folder whose text would change in the quotes the word gives it. pwd
 * prints the folder whatever PWD holds.
 */
export function inShellFolder(
  word: ShellWord,
  folder: string,
  pwd: boolean,
): ShellWord {
  const raw = word.raw;
  if (
    raw === undefined ||
    word.redirect === "string" ||
    !(word.refs?.length || word.outputAt?.length) ||
    !/^\/[^"$`\\]*$/.test(folder)
  )
    return word;
  const plain = /^[\w/.,+@%:-]*$/.test(folder);
  let text = "";
  let changed = false;
  let single = false;
  let double = false;
  for (let k = 0; k < raw.length;) {
    const ch = raw[k];
    if (single) {
      single = ch !== "'";
    } else if (ch === "\\") {
      text += raw.slice(k, k + 2);
      k += 2;
      continue;
    } else if (ch === "'" && !double) single = true;
    else if (ch === '"') double = !double;
    else if (ch === "$" || ch === "`") {
      const found = (
        pwd
          ? /^(?:\$PWD(?![A-Za-z0-9_])|\$\{PWD\}|\$\(pwd\)|`pwd`)/
          : /^(?:\$\(pwd\)|`pwd`)/
      ).exec(raw.slice(k));
      if (found) {
        // bash splits an unquoted folder, and expands a glob in it.
        if (!double && !plain) return word;
        text += folder;
        limitText(text);
        k += found[0].length;
        changed = true;
        continue;
      }
      if (ch === "`" || raw[k + 1] === "(") return word;
    }
    text += ch;
    k++;
  }
  if (!changed) return word;
  const words = parseCommands(`: ${text}`, false, true)[0];
  if (words?.length !== 2) return word;
  return {
    ...words[1],
    ...(word.redirect ? { redirect: word.redirect } : {}),
    beforeFolder: word.text,
  };
}

type WordsNode = Extract<ShellSyntax, { words: ShellWord[] }>;

/** An unquoted literal word's text, else null. A lone brace is one. */
const literalText = (word: ShellWord | undefined) =>
  word &&
  (word.raw ?? word.text) === word.text &&
  (!word.dynamic || word.text === "{" || word.text === "}")
    ? word.text
    : null;

/** The first word of a node that names a command: after redirects,
 *  assignments, reserved words and `function NAME`. */
function nameWord(node: WordsNode): ShellWord | undefined {
  const from = literalText(node.words[0]) === "function" ? 2 : 0;
  return node.words
    .slice(from)
    .find(
      (word) =>
        !word.redirect &&
        !ASSIGNMENT.test(word.raw ?? word.text) &&
        !COMMAND_KEYWORDS.includes(literalText(word) ?? ""),
    );
}

// The operator of nodes[k], or null.
function operatorAt(nodes: ShellSyntax[], k: number): string | null {
  const node = nodes[k];
  return node && "operator" in node ? node.operator : null;
}

// nodes[k] when it is a words node, or null.
function wordsAt(nodes: ShellSyntax[], k: number): WordsNode | null {
  const node = nodes[k];
  return node && "words" in node ? node : null;
}

// Each words node, in substitutions too.
function wordsNodes(list: ShellSyntax[]): WordsNode[] {
  return list.flatMap((node) =>
    "words" in node ? [node, ...node.substitutions.flatMap(wordsNodes)] : [],
  );
}

/** The function bash calls with a missing command's words. */
export const NOT_FOUND_HANDLER = "command_not_found_handle";

// A declaration with -f names functions.
const FUNCTION_FLAG = /^[-+][A-Za-z]*f/;

/** Whether a command is a set or shopt that may turn allexport on or off:
 *  bash then exports each function the line defines after it. */
function setsAllExport(command: EffectiveCommand): boolean {
  return command.args.some(
    (word) =>
      word.text === "allexport" ||
      (command.name === "set" && /^[-+][A-Za-z]*a/.test(word.text)),
  );
}

/** Whether a command may export a function of the line to a child shell:
 *  a declaration with -f (-x exports), or allexport. */
export function mayExportFunctions(command: EffectiveCommand): boolean {
  if (["set", "shopt"].includes(command.name)) return setsAllExport(command);
  return (
    DECLARATION_BUILTINS.includes(command.name) &&
    command.args.some((word) => FUNCTION_FLAG.test(word.text))
  );
}

/** The functions a line may export: those it names, those it defines after
 *  node allFrom (allexport), and any one when unknown. */
type FunctionExports = {
  names: Set<string>;
  allFrom: number;
  unknown: boolean;
};

/** The functions a line may export, or null when it exports none. */
function functionExports(nodes: ShellSyntax[]): FunctionExports | null {
  const names = new Set<string>();
  let allFrom = Infinity;
  let unknown = false;
  nodes.forEach((top, k) => {
    for (const node of wordsNodes([top]))
      for (const command of commandCandidates(node.words)) {
        const args = command.args.filter((word) => !word.redirect);
        if (DECLARATION_BUILTINS.includes(command.name)) {
          const flags = args.filter((word) => /^[-+]/.test(word.text));
          const has = (letter: string) =>
            flags.some((word) => word.text.includes(letter));
          if (!has("f") || (command.name !== "export" && !has("x"))) continue;
          // -n and + take the export away.
          if (args.some(expands) || flags.some((w) => /^\+|n/.test(w.text)))
            unknown = true;
          for (const word of args)
            if (!flags.includes(word)) names.add(word.text);
        } else if (mayExportFunctions(command)) allFrom = Math.min(allFrom, k);
      }
  });
  return names.size || unknown || allFrom < Infinity
    ? { names, allFrom, unknown }
    : null;
}

/**
 * The functions that bash may run before it reaches node k: a node before
 * k outside the bodies of `defined` mentions the name, in any text (`a`,
 * $(a), PS4='$(a)'), or the body of such a function does. bash calls
 * NOT_FOUND_HANDLER with no mention. "any": a brace or a glob makes the
 * name of a command there.
 */
function runBefore(
  nodes: ShellSyntax[],
  defined: LineDefinition[],
  k: number,
): Set<string> | "any" {
  const before = defined.filter((one) => one.at < k);
  const names = new Set(before.map((one) => one.name));
  const reached = new Set<string>();
  let any = false;
  const read = (list: ShellSyntax[]) => {
    const parts: string[] = [];
    for (const node of wordsNodes(list)) {
      any ||= commandCandidates(node.words).some(
        ({ name, call }) =>
          !call && !["{", "[", "[["].includes(name) && /[{*?[]/.test(name),
      );
      parts.push(...(node.arithmetic ?? []));
      for (const word of node.words) parts.push(word.text, word.raw ?? "");
    }
    const written = parts.join("\n");
    // The text as a later parse of it reads a name: 'a""a' names aa.
    const text = `${written}\n${written.replace(/\\\n|["'\\]/g, "")}`;
    for (const name of names) {
      if (reached.has(name) || !text.includes(name)) continue;
      const literal = name.replace(/[^\w\s]/g, "\\$&");
      if (new RegExp(`(?<!\\w)${literal}(?!\\w)`).test(text)) reached.add(name);
    }
  };
  read(
    nodes
      .slice(0, k)
      .filter((_, j) => !before.some((one) => one.at <= j && j <= one.end)),
  );
  if (names.has(NOT_FOUND_HANDLER)) reached.add(NOT_FOUND_HANDLER);
  // A Set also visits the names added on the way.
  for (const name of reached)
    for (const one of before)
      if (one.name === name) read(nodes.slice(one.at, one.end + 1));
  return any ? "any" : reached;
}

/**
 * The calls of a line's own functions, and its array elements (task
 * 024ad5ad): each maps the words after the name to the name. A program
 * named in one runs no program of its own. A function counts when its
 * definition (`NAME() BODY`, `function NAME BODY`) runs for certain
 * (lineDefinitions). A call is a command whose name is NAME, not through a
 * runner (sudo, command, env, xargs, a child shell), where bash has the
 * definition by then (task 0c9ee4d8):
 * - after the definition, in the same list of an if or a loop;
 * - in the function's own body;
 * - in the body of another function of the line that nothing before the
 *   definition may run (runBefore).
 * A child shell has only the exported functions, so a call in the body of
 * one is a call only of a function the line exports too. A line with any
 * unset, eval, source, . or trap, or a command named by an expansion, has
 * no calls.
 * The parse reads an array (`A=(x y)`) as a command in parentheses.
 */
export function lineCalls(
  line: string,
  nodes: ShellSyntax[],
  into: WeakMap<ShellWord, string>,
): void {
  const mark = (node: WordsNode, name: string) => {
    const at = node.words.indexOf(nameWord(node)!);
    for (const word of node.words.slice(at + 1)) into.set(word, name);
  };
  // The array elements.
  nodes.forEach((node, k) => {
    if (!("words" in node)) return;
    const last = node.words.at(-1)?.text ?? "";
    if (
      !/^[A-Za-z_]\w*(?:\[[^\]]*\])?\+?=$/.test(last) ||
      operatorAt(nodes, k + 1) !== "("
    )
      return;
    for (let j = k + 2; j < nodes.length && operatorAt(nodes, j) !== ")"; j++) {
      const element = wordsAt(nodes, j);
      const first = element?.words[0];
      if (element && first) {
        for (const word of element.words) into.set(word, first.text);
      }
    }
  });
  const defined = lineDefinitions(nodes);
  if (!defined?.length) return;
  const exported = functionExports(nodes);
  if (exported) {
    // An exported function may have a body the check does not find.
    const named = wholeLineFunctions(line) ?? lineFunctions(line);
    if (
      named === "any" ||
      [...named].some((name) => !defined.some((one) => one.name === name))
    )
      return;
  }
  const childRuns = (one: LineDefinition) =>
    exported !== null &&
    (exported.unknown ||
      exported.names.has(one.name) ||
      one.at > exported.allFrom);
  const childHas = (one: LineDefinition) =>
    exported !== null && !exported.unknown && exported.names.has(one.name);
  const early = new Map<LineDefinition, Set<string> | "any">();
  const runsEarly = (outer: LineDefinition, one: LineDefinition) => {
    let found = early.get(one);
    if (!found) early.set(one, (found = runBefore(nodes, defined, one.at)));
    return found === "any" || found.has(outer.name);
  };
  // Whether bash has the definition when it runs a command of node k.
  const hasAt = (one: LineDefinition, k: number): boolean => {
    const outer = defined.find((other) => other.at <= k && k <= other.end);
    if (outer === one) return true;
    if (outer && childRuns(outer) && !childHas(one)) return false;
    if (k > one.end) return k < one.until;
    return (
      outer !== undefined &&
      exported === null &&
      one.until === Infinity &&
      !runsEarly(outer, one)
    );
  };
  // A substitution's shell has the line's functions too.
  nodes.forEach((top, k) => {
    for (const call of wordsNodes([top])) {
      const name = literalText(nameWord(call));
      if (name === null) continue;
      if (defined.some((one) => one.name === name && hasAt(one, k)))
        mark(call, name);
    }
  });
}

/** A definition of a line function (lineDefinitions): its name, the index
 *  of the node that starts it and of its body's last token. until: the
 *  index of the node that ends its list in an if or a loop, which may not
 *  run; Infinity outside them. */
export type LineDefinition = {
  name: string;
  at: number;
  end: number;
  until: number;
};

// The words that open an if or a loop, and those that end a list in one.
const LOOPS = ["for", "select", "while", "until"];
const BLOCK_STARTS = ["if", ...LOOPS];
const LIST_ENDS: Record<string, string[]> = {
  then: ["if"],
  elif: ["if"],
  else: ["if"],
  fi: ["if"],
  do: LOOPS,
  done: LOOPS,
};

/**
 * The definitions of a line's own functions that run for certain once bash
 * runs their list, as lineCalls reads them, or null when the line may
 * remove or redefine a function in a way the check does not follow. Such a
 * definition starts the line or follows a ; or a newline, outside any group
 * and case, and its body is followed by the end, ;, a newline or &&.
 */
export function lineDefinitions(nodes: ShellSyntax[]): LineDefinition[] | null {
  const defined: LineDefinition[] = [];
  // A line that may remove or redefine a function through a command the
  // check reads as bash does (quotes removed, past runners such as builtin
  // and command), or through a command it cannot name, has no calls.
  for (const node of wordsNodes(nodes))
    for (const candidate of commandCandidates(
      node.words.filter((word) => word.redirect !== "output"),
    ))
      if (
        /[$`]/.test(candidate.name) ||
        ["unset", "eval", "source", ".", "trap"].includes(candidate.name)
      )
        return null;
  // The braces a node opens (+) and closes (-): those in its leading run
  // of reserved words. A brace word anywhere else leaves the line with no
  // function the check can follow.
  const BLOCK_ENDS = ["fi", "done", "esac"];
  let strayBrace = false;
  const braceCount = (node: WordsNode | null): number => {
    let count = 0;
    const all = node?.words ?? [];
    // `function NAME {` opens its body in the same node.
    const from = literalText(all[0]) === "function" ? 2 : 0;
    let leading = true;
    for (const word of all.slice(from)) {
      const text = literalText(word) ?? "";
      if (
        leading &&
        (COMMAND_KEYWORDS.includes(text) || BLOCK_ENDS.includes(text))
      ) {
        if (text === "{") count++;
        if (text === "}") count--;
        continue;
      }
      leading = false;
      if (text === "{" || text === "}") strayBrace = true;
    }
    return count;
  };
  nodes.forEach((_, k) => braceCount(wordsAt(nodes, k)));
  if (strayBrace) return null;
  // The body of a definition that starts at k: the index of its last
  // token, or -1.
  const bodyEnd = (k: number, open: number): number => {
    if (operatorAt(nodes, k) === "(") {
      let depth = 0;
      for (let j = k; j < nodes.length; j++) {
        if (operatorAt(nodes, j) === "(") depth++;
        else if (operatorAt(nodes, j) === ")" && --depth === 0) return j;
      }
      return -1;
    }
    if (open === 0 && literalText(wordsAt(nodes, k)?.words[0]) !== "{")
      return -1;
    let depth = open;
    for (let j = k; j < nodes.length; j++) {
      depth += braceCount(wordsAt(nodes, j));
      if (depth <= 0) return depth === 0 ? j : -1;
    }
    return -1;
  };
  // A definition that starts at node k, outside any group and after a ;
  // or a newline: its name and the index of its body's last token.
  const definition = (k: number): { name: string; end: number } | null => {
    const node = wordsAt(nodes, k)!;
    const first = literalText(node.words[0]);
    const parensAfter =
      operatorAt(nodes, k + 1) === "(" && operatorAt(nodes, k + 2) === ")";
    if (node.words.length === 1 && first !== null && parensAfter)
      return { name: first, end: bodyEnd(k + 3, 0) };
    const name = literalText(node.words[1]);
    if (first !== "function" || name === null) return null;
    if (node.words.length === 2)
      return { name, end: bodyEnd(parensAfter ? k + 3 : k + 1, 0) };
    if (literalText(node.words[2]) === "{")
      return { name, end: bodyEnd(k + 1, braceCount(node)) };
    return null;
  };
  let parens = 0;
  let braces = 0;
  // The open case commands: a case pattern ends with a ) of its own, so no
  // ( or ) counts inside one, and no definition there runs for certain.
  let cases = 0;
  // The open ifs and loops, each with the index in `defined` of the first
  // definition in it.
  const blocks: { word: string; from: number }[] = [];
  const endList = (from: number, k: number) => {
    for (const one of defined.slice(from)) one.until = Math.min(one.until, k);
  };
  const blockWord = (text: string, k: number) => {
    if (BLOCK_STARTS.includes(text)) {
      blocks.push({ word: text, from: defined.length });
      return;
    }
    if (!Object.hasOwn(LIST_ENDS, text)) return;
    const block = blocks.at(-1);
    if (!block || !LIST_ENDS[text].includes(block.word)) {
      // It closes a block the walk did not see (coproc NAME for …), and any
      // definition may be in it.
      endList(0, k);
      return;
    }
    endList(block.from, k);
    if (text === "fi" || text === "done") blocks.pop();
  };
  let before: string | null = null;
  for (let k = 0; k < nodes.length; k++) {
    const op = operatorAt(nodes, k);
    if (op !== null) {
      if (cases > 0 && (op === "(" || op === ")")) continue;
      if (op === "(") parens++;
      else if (op === ")" && --parens < 0) return null;
      else if (parens === 0 && braces === 0) {
        // A newline right after && or | does not end the list.
        const joined =
          op === "\n" &&
          operatorAt(nodes, k - 1) !== null &&
          ["&&", "||", "|", "|&"].includes(before ?? "");
        if (!joined) before = op;
      }
      continue;
    }
    const written = wordsAt(nodes, k)!.words;
    const from = literalText(written[0]) === "function" ? 2 : 0;
    const outside = blocks.length;
    for (const word of written.slice(from)) {
      const text = literalText(word) ?? "";
      // These may stand before a block.
      if (["time", "-p", "coproc"].includes(text)) continue;
      // The blocks inside a case close there.
      if (cases === 0) blockWord(text, k);
      if (text === "case") cases++;
      else if (text === "esac" && --cases < 0) return null;
      if (!COMMAND_KEYWORDS.includes(text) && !BLOCK_ENDS.includes(text)) break;
    }
    const atTop =
      parens === 0 &&
      braces === 0 &&
      cases === 0 &&
      (before === null || before === ";" || before === "\n");
    braces += braceCount(wordsAt(nodes, k));
    const found = atTop ? definition(k) : null;
    if (!found || found.end === -1) continue;
    const after = operatorAt(nodes, found.end + 1);
    if (
      found.end + 1 < nodes.length &&
      !(after === ";" || after === "\n" || after === "&&")
    )
      continue;
    defined.push({ name: found.name, at: k, end: found.end, until: Infinity });
    // A block that the first node of a body opens is in the body.
    for (const block of blocks.slice(outside)) block.from = defined.length;
  }
  return defined;
}

/** The pieces of a text as embeddedPaths cuts it, with $HOME as ~. */
export const textPieces = (text: string): string[] =>
  text
    .replace(/['"`\\]/g, "")
    .replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, "$$$1")
    .replace(/\$HOME(?![A-Za-z0-9_])/g, "~")
    .split(/[\s;|&()<>=:,{}]+/)
    .filter(Boolean);

/** embeddedPaths, and each relative piece that names a folder: a unit's
 *  folder is one at any depth (protectedSystemdWrite). */
export function textPaths(text: string): string[] {
  return [
    ...embeddedPaths(text),
    ...textPieces(text).filter((piece) => /^[^~/$].*\//.test(piece)),
  ];
}

/**
 * The paths inside the text of a word of an unlisted program (task
 * 00dfd2b1): the program may hand the text to a shell, which removes its
 * quotes and backslashes and splits it at its delimiters. Each piece that
 * starts with ~ (any user's: home), $HOME or / is a path; a piece that
 * starts with a name Isomux sets to a state path is one; a relative piece
 * with a segment named as the state root is read from the shell folder and
 * from home, where an inner shell often starts. Other pieces are not
 * paths the check reads.
 */
export function embeddedPaths(text: string): string[] {
  const names = new Set([".isomux", basename(ISOMUX_DIR)]);
  const out: string[] = [];
  for (const piece of textPieces(text)) {
    const variable = /^\$([A-Za-z_][A-Za-z0-9_]*)/.exec(piece);
    if (variable) {
      if (STATE_PATH_VARIABLES.includes(variable[1])) out.push(piece);
      continue;
    }
    if (piece.startsWith("~")) out.push(piece.replace(/^~[^/]*/, "~"));
    else if (piece.startsWith("/")) out.push(piece);
    else if (piece.split("/").some((segment) => names.has(segment)))
      out.push(piece, `~/${piece}`);
  }
  return out;
}
