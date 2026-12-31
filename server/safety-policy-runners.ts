/**
 * Programs that run a shell line from their words (task 00dfd2b1): tmux,
 * ssh, at, crontab, parallel and their kin. Each line is a payload that
 * every check reads as if it ran alone (commandPayloads). A runner whose
 * text the check cannot read (a makefile, a screenrc or an ssh config given
 * on the line, perl in a parallel replacement string) is refused
 * (runnerCode).
 */

import type {
  EffectiveCommand,
  LineWord,
  Payload,
  PayloadFolder,
  ShellWord,
  Variables,
} from "./safety-policy-words.ts";
import { parseCommands, pipedText } from "./safety-policy-shell.ts";
import { expandVariables, spendPayload } from "./safety-policy-expansion.ts";
import { readFileSync } from "fs";
import { SHELL_COMMANDS } from "./shell-wrappers.ts";
import { hostname, networkInterfaces } from "os";
import { posix } from "path";

/** A word that stands for a value the check does not know. */
export const UNKNOWN_WORD = '"$(:)"';

/** A single-quoted shell word for text. */
export function singleQuoted(text: string): string {
  return `'${text.replaceAll("'", "'\\''")}'`;
}

/** A file name as a shell word: a leading ~/ stays home. */
function nameWord(text: string): string {
  if (text === "~") return "~";
  if (text.startsWith("~/")) return `~/${singleQuoted(text.slice(2))}`;
  return singleQuoted(text);
}

/** A file name entr reads, as shell words: a leading ~ is a name, so it
 *  is also that name in the folder; the home reading stays (task
 *  3a80e07f). */
function dataNameWords(text: string): string[] {
  return text.startsWith("~")
    ? [nameWord(text), `./${singleQuoted(text)}`]
    : [nameWord(text)];
}

/** Whether a path reads a descriptor of the shell (/dev/stdin, /dev/fd/N,
 *  /proc/self/fd/N), in any spelling of it (/dev//stdin, /dev/./stdin). */
export function descriptorPath(text: string): boolean {
  return /^\/dev\/(?:stdin|fd\/\d+)$|^\/proc\/(?:self|thread-self|\d+|\$\$)\/fd\/\d+$/.test(
    text.startsWith("/") ? posix.normalize(text) : text,
  );
}

/** Whether a file word reads text the line gives: stdin (-), a descriptor
 *  path or a process substitution. */
function fromLine(word: ShellWord | undefined, dash = true): boolean {
  if (!word) return false;
  const raw = word.raw ?? word.text;
  return (
    (dash && word.text === "-") ||
    descriptorPath(word.text) ||
    raw.startsWith("<(")
  );
}

/** The texts the command's stdin gets on the line (here-strings, heredocs
 *  and literal piped text), and the args that hold them. */
function stdinWords(args: ShellWord[]): { text: string; at: number }[] {
  return args.flatMap((word, at) =>
    word.redirect === "string" ? [{ text: word.text, at }] : [],
  );
}

function stdinTexts(args: ShellWord[]): string[] {
  return stdinWords(args).map((word) => word.text);
}

/**
 * The text a file word gives the program, when the line gives it: stdin
 * (each here-string, heredoc or piped text) for - or a descriptor path, or
 * what a process substitution <(BODY) of one command with no value the
 * check does not know prints. null: a file the check does not read, as it
 * does not read a script file.
 */
function lineFileTexts(
  word: ShellWord | undefined,
  args: ShellWord[],
  dash = true,
): { text: string; at: number | null }[] | null {
  if (!word) return null;
  const raw = word.raw ?? word.text;
  if (raw.startsWith("<(") && raw.endsWith(")")) {
    const lists = parseCommands(raw.slice(2, -1));
    const written = lists.length === 1 ? pipedText(lists[0]) : null;
    if (!written || written.refs?.length || written.dynamic) return null;
    return [{ text: written.text, at: args.indexOf(word) }];
  }
  if ((dash && word.text === "-") || descriptorPath(word.text))
    return stdinWords(args);
  return null;
}

const plainArgs = (args: ShellWord[]) => args.filter((word) => !word.redirect);

/** A cd to a line's folder, as text to put before the line. */
export function folderPrefix(folder: PayloadFolder): string {
  if (folder === "shell") return "";
  if (folder === "home") return "cd ~; ";
  if (folder === "unknown" || folder === "unread")
    return `cd ${UNKNOWN_WORD}; `;
  return `cd ${nameWord(folder.text)}; `;
}

const BOTH: readonly PayloadFolder[] = ["shell", "home"];
const HOME: readonly PayloadFolder[] = ["home"];

/** What a runner runs: its lines, and a word whose text the check cannot
 *  read, if any. remote: the lines it runs on its destination host, which
 *  count only when that host may be this one (mayBeThisHost), and the
 *  args that hold them. */
type Reading = {
  payloads: Payload[];
  code: string | null;
  remote?: { host: ShellWord | undefined; payloads: Payload[]; at: number[] };
  /** Args the runner may read as a line, whatever they hold (a make
   *  operand may be NAME!=LINE). */
  operands?: number[];
};

/** The lines a runner runs from its words. variables: the line's values,
 *  which tell whether a destination host named by one is this host. */
export function runnerPayloads(
  command: EffectiveCommand,
  variables?: Variables,
): Payload[] {
  const reading = readRunner(command);
  if (!reading) return [];
  const remote = reading.remote;
  return remote && mayBeThisHost(remote.host, variables)
    ? [...reading.payloads, ...remote.payloads]
    : reading.payloads;
}

/**
 * A word of a runner whose text the check cannot read, as written: it
 * runs lines in a grammar too wide to read. before: the words before the
 * command's name (its assignments, env's).
 */
export function runnerCode(
  command: EffectiveCommand,
  before: ShellWord[] = [],
): string | null {
  const variable = before.find((word) => {
    switch (command.name) {
      case "make":
      case "gmake":
        return makeVariableCode(word.text, false);
      // A screenrc on the line's text.
      case "screen": {
        const match = /^(?:SCREENRC|SYSSCREENRC)=([\s\S]*)$/.exec(word.text);
        return Boolean(
          match && fromLine({ ...word, text: match[1], raw: match[1] }),
        );
      }
      // Options parallel reads from its environment.
      case "parallel":
      case "sem":
        return /^PARALLEL(?:_CSH)?=/.test(word.text);
      default:
        return false;
    }
  });
  if (variable) return variable.raw ?? variable.text;
  return readRunner(command)?.code ?? null;
}

/** The indices of a runner's args it may read as a line beyond its
 *  payloads: a value the check does not know there is refused. */
export function runnerOperands(command: EffectiveCommand): number[] {
  return readRunner(command)?.operands ?? [];
}

/** The indices of a runner's args that hold a whole line it runs: the
 *  check reads that line, not the word (rule A skips it). */
export function runnerLineWords(command: EffectiveCommand): Set<number> {
  const reading = readRunner(command);
  const out = new Set<number>(reading?.remote?.at ?? []);
  for (const payload of reading?.payloads ?? [])
    if (payload.whole) out.add(payload.at[0]);
  return out;
}

/** The words ssh, autossh or mosh runs on its host, as one line, or null. */
export function remoteLine(command: EffectiveCommand): LineWord | null {
  const at = readRunner(command)?.remote?.at;
  if (!at?.length) return null;
  return {
    args: at.map((k) => command.args[k]),
    at: 0,
    remote: command.name === "mosh" ? "argv" : "joined",
  };
}

// Each reading once per word list: the checks ask for it several times,
// and a reading spends from the line's payload budget.
const readings = new WeakMap<
  ShellWord[],
  { name: string; reading: Reading | null }
>();

function readRunner(command: EffectiveCommand): Reading | null {
  const cached = readings.get(command.args);
  if (cached?.name === command.name) return cached.reading;
  const reading = uncachedReading(command);
  readings.set(command.args, { name: command.name, reading });
  return reading;
}

function uncachedReading(command: EffectiveCommand): Reading | null {
  const { name, args } = command;
  switch (name) {
    case "tmux":
    case "byobu":
    case "byobu-tmux":
      return readTmux(args);
    case "ssh":
    case "autossh":
      return readSsh(args, name === "autossh");
    case "scp":
    case "sftp":
      return readSshOptions(args);
    case "mosh":
      return readMosh(args);
    case "at":
    case "batch":
      return readAt(args);
    case "crontab":
      return readCrontab(args);
    case "make":
    case "gmake":
      return readMake(args);
    case "parallel":
    case "sem":
      return readParallel(args, name === "sem");
    case "watchexec":
      return readWatchexec(args);
    case "nix-shell":
      return readValueLines(args, ["--run", "--command"]);
    case "nix":
      return readNix(args);
    case "npx":
      return readValueLines(args, ["-c", "--call"]);
    case "npm":
      return plainArgs(args).some((w) => w.text === "exec" || w.text === "x")
        ? readValueLines(args, ["-c", "--call"])
        : null;
    case "nodemon":
      return readValueLines(args, ["--exec", "-x"]);
    case "pnpm":
    case "pnpx":
      return readPnpm(args, name === "pnpx");
    default:
      return null;
  }
}

/** The payloads of a wrapper runner the walk lists for its own payloads:
 *  screen -X typed text, entr -s and entr's /_. */
export function wrapperRunnerPayloads(command: EffectiveCommand): Payload[] {
  if (command.name === "screen") return readScreen(command.args).payloads;
  if (command.name === "entr") return entrPayloads(command.args);
  return [];
}

/** A line from words a program runs as a command (argv): each word quoted. */
function argvLine(words: readonly { text: string }[]): string {
  return words.map((word) => singleQuoted(word.text)).join(" ");
}

/** A payload for a line held by `words`; whole when one word holds it. */
function linePayload(
  text: string,
  words: { at: number | null; text: string }[],
  folders: readonly PayloadFolder[] = ["shell"],
): Payload {
  const at = [...new Set(words.flatMap((w) => (w.at === null ? [] : [w.at])))];
  const whole =
    words.length === 1 && words[0].at !== null && words[0].text === text;
  return {
    text,
    at,
    runner: true,
    ...(folders.length === 1 && folders[0] === "shell" ? {} : { folders }),
    ...(whole ? { whole: true as const } : {}),
  };
}

/**
 * The line typed text gives a shell, or null: its lines run in one shell,
 * in order. A line typed with no end key still waits at the prompt, and a
 * later call can end it, so it counts too.
 */
function typedLine(text: string): string | null {
  const lines = text
    .split(/[\r\n]/)
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.length ? lines.join("\n") : null;
}

// ---------------------------------------------------------------- tmux

/** tmux 3.4's commands: name, alias, flags, options that take a value. */
const TMUX_COMMANDS: readonly [string, string, string, string][] = [
  ["attach-session", "attach", "dErx", "cft"],
  ["bind-key", "bind", "nr", "TN"],
  ["break-pane", "breakp", "abdP", "Fnst"],
  ["capture-pane", "capturep", "aCeJNpPqT", "bESt"],
  ["choose-buffer", "", "NrZ", "FfKOt"],
  ["choose-client", "", "NrZ", "FfKOt"],
  ["choose-tree", "", "GNrswZ", "FfKOt"],
  ["clear-history", "clearhist", "H", "t"],
  ["clear-prompt-history", "clearphist", "", "T"],
  ["clock-mode", "", "", "t"],
  ["command-prompt", "", "1bFkiN", "IptT"],
  ["confirm-before", "confirm", "by", "cpt"],
  ["copy-mode", "", "eHMuq", "st"],
  ["customize-mode", "", "NZ", "Fft"],
  ["delete-buffer", "deleteb", "", "b"],
  ["detach-client", "detach", "aP", "Est"],
  ["display-menu", "menu", "O", "bcCHsStTxy"],
  ["display-message", "display", "aIlNpv", "cdFt"],
  ["display-popup", "popup", "BCE", "bcdehsStTwxy"],
  ["display-panes", "displayp", "bN", "dt"],
  ["find-window", "findw", "CiNrTZ", "t"],
  ["has-session", "has", "", "t"],
  ["if-shell", "if", "bF", "t"],
  ["join-pane", "joinp", "bdfhv", "lst"],
  ["kill-pane", "killp", "a", "t"],
  ["kill-server", "", "", ""],
  ["kill-session", "", "aC", "t"],
  ["kill-window", "killw", "a", "t"],
  ["last-pane", "lastp", "deZ", "t"],
  ["last-window", "last", "", "t"],
  ["link-window", "linkw", "abdk", "st"],
  ["list-buffers", "lsb", "", "Ff"],
  ["list-clients", "lsc", "", "Fft"],
  ["list-commands", "lscm", "", "F"],
  ["list-keys", "lsk", "1aN", "PT"],
  ["list-panes", "lsp", "as", "Fft"],
  ["list-sessions", "ls", "", "Ff"],
  ["list-windows", "lsw", "a", "Fft"],
  ["load-buffer", "loadb", "", "bt"],
  ["lock-client", "lockc", "", "t"],
  ["lock-server", "lock", "", ""],
  ["lock-session", "locks", "", "t"],
  ["move-pane", "movep", "bdfhv", "lst"],
  ["move-window", "movew", "abdkr", "st"],
  ["new-session", "new", "AdDEPX", "ceFfnstxy"],
  ["new-window", "neww", "abdkPS", "ceFnt"],
  ["next-layout", "nextl", "", "t"],
  ["next-window", "next", "a", "t"],
  ["paste-buffer", "pasteb", "dpr", "sbt"],
  ["pipe-pane", "pipep", "IOo", "t"],
  ["previous-layout", "prevl", "", "t"],
  ["previous-window", "prev", "a", "t"],
  ["refresh-client", "refresh", "cDlLRSU", "ABCft"],
  ["rename-session", "rename", "", "t"],
  ["rename-window", "renamew", "", "t"],
  ["resize-pane", "resizep", "DLMRTUZ", "xyt"],
  ["resize-window", "resizew", "aADLRU", "xyt"],
  ["respawn-pane", "respawnp", "k", "cet"],
  ["respawn-window", "respawnw", "k", "cet"],
  ["rotate-window", "rotatew", "DUZ", "t"],
  ["run-shell", "run", "bC", "cdt"],
  ["save-buffer", "saveb", "a", "b"],
  ["select-layout", "selectl", "Enop", "t"],
  ["select-pane", "selectp", "DdeLlMmRUZ", "Tt"],
  ["select-window", "selectw", "lnpT", "t"],
  ["send-keys", "send", "FHKlMRX", "cNt"],
  ["send-prefix", "", "2", "t"],
  ["server-access", "", "adlrw", "t"],
  ["set-buffer", "setb", "aw", "bnt"],
  ["set-environment", "setenv", "Fhgru", "t"],
  ["set-hook", "", "agpRuw", "t"],
  ["set-option", "set", "aFgopqsuUw", "t"],
  ["set-window-option", "setw", "aFgoqu", "t"],
  ["show-buffer", "showb", "", "b"],
  ["show-environment", "showenv", "hgs", "t"],
  ["show-hooks", "", "gpw", "t"],
  ["show-messages", "showmsgs", "JT", "t"],
  ["show-options", "show", "AgHpqsvw", "t"],
  ["show-prompt-history", "showphist", "", "T"],
  ["show-window-options", "showw", "gv", "t"],
  ["source-file", "source", "Fnqv", "t"],
  ["split-window", "splitw", "bdefhIPvZ", "celFt"],
  ["start-server", "start", "", ""],
  ["suspend-client", "suspendc", "", "t"],
  ["swap-pane", "swapp", "dDUZ", "st"],
  ["swap-window", "swapw", "d", "st"],
  ["switch-client", "switchc", "ElnprZ", "ctT"],
  ["unbind-key", "unbind", "anq", "T"],
  ["unlink-window", "unlinkw", "k", "t"],
  ["wait-for", "wait", "LSU", ""],
];

/** The command a tmux name runs: an alias, a full name, or a prefix of
 *  exactly one full name. null: no command of the table. */
function tmuxCommand(name: string) {
  const exact = TMUX_COMMANDS.find(
    ([full, alias]) => full === name || alias === name,
  );
  if (exact) return exact;
  const prefixed = TMUX_COMMANDS.filter(([full]) => full.startsWith(name));
  return name && prefixed.length === 1 ? prefixed[0] : null;
}

// tmux 3.4's hooks: an option of this name holds tmux commands.
const TMUX_HOOK =
  /^(?:after-[a-z-]+|alert-(?:activity|bell|silence)|client-(?:active|attached|detached|focus-in|focus-out|resized|session-changed)|command-error|pane-(?:died|exited|focus-in|focus-out|mode-changed|set-clipboard|title-changed)|session-(?:closed|created|renamed|window-changed)|window-(?:layout-changed|linked|pane-changed|renamed|resized|unlinked))$/;
// The options whose value is a line tmux gives a shell.
const TMUX_LINE_OPTIONS = ["default-command", "lock-command", "copy-command"];

// The copy-mode commands that pipe the selection to a shell command.
const COPY_PIPES =
  /^(?:copy-pipe(?:-and-cancel|-no-clear|-end-of-line(?:-and-cancel)?)?|pipe(?:-and-cancel|-no-clear)?)$/;

// The keys that end a typed line, and other key names, which end it too.
const END_KEYS = /^(?:Enter|KPEnter|C-m|C-j|\^M|\^J|C-M|C-J)$/;
const KEY_NAME =
  /^(?:[CMS]-.+|\^.|F\d{1,2}|Up|Down|Left|Right|Home|End|PageUp|PgUp|PageDown|PgDn|NPage|PPage|Escape|BSpace|BTab|DC|IC|Insert|Delete|KP\w+)$/;

/** A tmux word: its text and the arg it comes from (null: none). */
type TmuxWord = { text: string; at: number | null };

/** tmux text with each #{...} format in place of a value the check does
 *  not know, so a line that expands one is unknown there. */
function withFormats(text: string): string {
  let out = "";
  for (let k = 0; k < text.length; k++) {
    // tmux replaces an alias such as #S, #(...), #, and #}, so sh sees no
    // comment there.
    if (/^#[DFHIPSTWh(,}]/.test(text.slice(k, k + 2))) out += "\\";
    if (text.startsWith("#{", k)) {
      let depth = 0;
      let j = k;
      for (; j < text.length; j++) {
        if (text[j] === "{") depth++;
        else if (text[j] === "}" && --depth === 0) break;
      }
      out += UNKNOWN_WORD;
      k = j;
      continue;
    }
    out += text[k];
  }
  return out;
}

/** The #(...) commands in a tmux word, which tmux runs as it expands it. */
function formatCommands(text: string): string[] {
  const out: string[] = [];
  for (let k = text.indexOf("#("); k !== -1; k = text.indexOf("#(", k + 2)) {
    let depth = 0;
    let j = k + 1;
    for (; j < text.length; j++) {
      if (text[j] === "(") depth++;
      else if (text[j] === ")" && --depth === 0) break;
    }
    out.push(text.slice(k + 2, j));
  }
  return out;
}

/** Splits a tmux argument list into commands at ;. */
function tmuxSequence(words: TmuxWord[]): TmuxWord[][] {
  const out: TmuxWord[][] = [[]];
  for (const word of words) {
    const text = word.text;
    if (text === ";") {
      out.push([]);
      continue;
    }
    if (text.endsWith("\\;")) {
      out.at(-1)!.push({ ...word, text: `${text.slice(0, -2)};` });
      continue;
    }
    if (text.endsWith(";")) {
      out.at(-1)!.push({ ...word, text: text.slice(0, -1) });
      out.push([]);
      continue;
    }
    out.at(-1)!.push(word);
  }
  return out.filter((list) => list.length);
}

/** The tmux commands in a command string (if-shell, bind-key, a config),
 *  as words: tmux splits them as a shell does, at ; and new lines. A { }
 *  block is refused as unread. */
function tmuxStringCommands(
  text: string,
  at: number | null,
): TmuxWord[][] | "block" {
  spendPayload(text);
  const lists = parseCommands(text.replace(/\\;/g, ";"));
  const out: TmuxWord[][] = [];
  for (const words of lists) {
    if (words.some((word) => word.text === "{" || word.text === "}"))
      return "block";
    const plain = words.filter((word) => !word.redirect);
    if (plain.length) out.push(plain.map((word) => ({ text: word.text, at })));
  }
  return out;
}

function readTmux(args: ShellWord[]): Reading {
  const payloads: Payload[] = [];
  let code: string | null = null;
  const pending: TmuxWord[][] = [];
  const addString = (text: string, at: number | null) => {
    const commands = tmuxStringCommands(text, at);
    if (commands === "block") code ??= text;
    else pending.push(...commands);
  };
  const line = (
    text: string,
    words: TmuxWord[],
    folders: readonly PayloadFolder[],
  ) => {
    const formatted = withFormats(text);
    // A format where a command name stands runs a command the check
    // cannot read.
    if (
      formatted !== text &&
      parseCommands(formatted).some((words) =>
        (
          words.find(
            (word) =>
              !word.redirect && !/^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(word.text),
          )?.raw ?? ""
        ).includes(UNKNOWN_WORD),
      )
    )
      code ??= text;
    payloads.push(
      linePayload(
        formatted,
        formatted === text ? words : words.map((w) => ({ ...w, at: null })),
        folders,
      ),
    );
  };
  // The lines of one call's text run in one shell, in order.
  const typed = (text: string, words: TmuxWord[]) => {
    const one = typedLine(text);
    if (one !== null) payloads.push(linePayload(one, words, BOTH));
  };
  // The global options before the first command.
  const plain = args.flatMap((word, at) =>
    word.redirect ? [] : [{ word, at }],
  );
  let k = 0;
  let control = false;
  for (; k < plain.length; k++) {
    const text = plain[k].word.text;
    if (text === "--") {
      k++;
      break;
    }
    if (!/^-./.test(text)) break;
    for (let j = 1; j < text.length; j++) {
      const letter = text[j];
      if (letter === "C") control = true;
      if (!"cfLST".includes(letter)) continue;
      const inline = text.slice(j + 1);
      const value = inline ? plain[k].word : plain[++k]?.word;
      const valueText = inline || value?.text;
      if (value && valueText !== undefined) {
        if (letter === "c")
          line(valueText, [{ text: valueText, at: plain[k].at }], ["shell"]);
        if (letter === "f")
          for (const t of lineFileTexts(value, args) ?? [])
            addString(t.text, t.at);
      }
      break;
    }
  }
  if (control) for (const t of stdinWords(args)) addString(t.text, t.at);
  pending.push(
    ...tmuxSequence(
      plain.slice(k).map(({ word, at }) => ({ text: word.text, at })),
    ),
  );
  // Each command, and each command its words hold, in turn.
  while (pending.length && code === null) {
    const words = pending.shift()!;
    spendPayload(words.map((w) => w.text).join(" "));
    // #(...) in any word runs as tmux expands it.
    for (const word of words)
      for (const inner of formatCommands(word.text)) line(inner, [], BOTH);
    const found = tmuxCommand(words[0].text);
    if (!found) {
      // A command alias or a newer tmux: each operand may be a line.
      for (const word of words.slice(1))
        if (!word.text.startsWith("-")) line(word.text, [word], BOTH);
      continue;
    }
    const [name, , flags, values] = found;
    const options = new Map<string, TmuxWord>();
    const seen = new Set<string>();
    let i = 1;
    for (; i < words.length; i++) {
      const text = words[i].text;
      if (text === "--") {
        i++;
        break;
      }
      if (!/^-./.test(text)) break;
      for (let j = 1; j < text.length; j++) {
        const letter = text[j];
        seen.add(letter);
        if (values.includes(letter)) {
          const inline = text.slice(j + 1);
          const value = inline ? { text: inline, at: words[i].at } : words[++i];
          if (value) options.set(letter, value);
          break;
        }
        if (!flags.includes(letter)) break;
      }
    }
    const operands = words.slice(i);
    const shellLine = (from: number, folders: readonly PayloadFolder[]) => {
      const rest = operands.slice(from);
      if (!rest.length) return;
      const text = rest.length === 1 ? rest[0].text : argvLine(rest);
      line(text, rest, folders);
    };
    const startIn = (fallback: readonly PayloadFolder[], letter = "c") => {
      const dir = options.get(letter);
      return dir ? [tmuxFolder(dir, args)] : fallback;
    };
    switch (name) {
      case "new-session":
        shellLine(0, startIn(["shell"]));
        break;
      case "new-window":
      case "split-window":
      case "respawn-pane":
      case "respawn-window":
        shellLine(0, startIn(BOTH));
        break;
      case "run-shell":
        if (seen.has("C"))
          for (const word of operands) addString(word.text, word.at);
        else shellLine(0, startIn(BOTH));
        break;
      case "display-popup":
        shellLine(0, startIn(BOTH, "d"));
        break;
      case "pipe-pane":
        shellLine(0, BOTH);
        break;
      case "detach-client": {
        const value = options.get("E");
        if (value) line(value.text, [value], BOTH);
        break;
      }
      case "if-shell":
        if (operands[0] && !seen.has("F"))
          line(operands[0].text, [operands[0]], BOTH);
        for (const word of operands.slice(1)) addString(word.text, word.at);
        break;
      case "send-keys": {
        if (seen.has("X")) {
          if (operands[0] && COPY_PIPES.test(operands[0].text))
            shellLine(1, BOTH);
          break;
        }
        let text = "";
        for (const word of operands) {
          if (seen.has("H"))
            text += word.text
              .split(/\s+/)
              .filter(Boolean)
              .map((hex) =>
                /^[0-9a-fA-F]{1,2}$/.test(hex)
                  ? String.fromCharCode(parseInt(hex, 16))
                  : "\n",
              )
              .join("");
          else if (seen.has("l")) text += word.text;
          else if (END_KEYS.test(word.text)) text += "\n";
          else if (word.text === "Space") text += " ";
          else if (word.text === "Tab") text += "\t";
          else if (KEY_NAME.test(word.text)) text += "\n";
          else text += word.text;
        }
        typed(text, operands);
        break;
      }
      case "set-buffer":
        if (operands[0]) typed(operands[0].text, [operands[0]]);
        break;
      case "load-buffer": {
        const file = operands[0] && args[operands[0].at ?? -1];
        for (const t of lineFileTexts(file, args) ?? [])
          typed(t.text, [{ text: t.text, at: t.at }]);
        break;
      }
      case "set-option":
      case "set-window-option": {
        const [option, value] = operands;
        if (!option || !value) break;
        const key = option.text.replace(/\[\d*\]$/, "");
        // A hook is an option whose value holds tmux commands; a command
        // alias holds one after its name and =.
        if (TMUX_HOOK.test(key)) addString(value.text, value.at);
        else if (key === "command-alias") {
          const eq = value.text.indexOf("=");
          if (eq !== -1) addString(value.text.slice(eq + 1), value.at);
        } else if (TMUX_LINE_OPTIONS.includes(key))
          line(value.text, [value], BOTH);
        break;
      }
      case "bind-key": {
        const command = operands.slice(1);
        if (command.length === 1) addString(command[0].text, command[0].at);
        else if (command.length) pending.push(command);
        break;
      }
      case "set-hook":
        if (operands[1]) addString(operands[1].text, operands[1].at);
        break;
      case "confirm-before":
      case "command-prompt":
      case "choose-buffer":
      case "choose-client":
      case "choose-tree":
      case "display-panes":
        if (operands[0]) addString(operands[0].text, operands[0].at);
        break;
      case "display-menu":
        for (let m = 2; m < operands.length; m += 3)
          addString(operands[m].text, operands[m].at);
        break;
      case "source-file": {
        const seenText = new Set<number | null>();
        for (const word of operands)
          for (const t of lineFileTexts(args[word.at ?? -1], args) ?? [])
            if (!seenText.has(t.at)) {
              seenText.add(t.at);
              addString(t.text, t.at);
            }
        break;
      }
    }
  }
  return { payloads, code };
}

/** The folder a tmux -c or -d value names: unknown where it holds a
 *  format or a value the check does not know. */
function tmuxFolder(word: TmuxWord, args: ShellWord[]): PayloadFolder {
  const from = word.at === null ? undefined : args[word.at];
  if (!from || from.dynamic || word.text.includes("#{")) return "unknown";
  return { text: word.text, quoted: from.quoted, raw: word.text };
}

/** The indices of tmux's args that are an option's value (a target, a
 *  name, a folder, a format): values, not options or files it writes. */
export function tmuxOptionValues(args: ShellWord[]): Set<number> {
  const out = new Set<number>();
  // -S names the socket tmux creates: a file it writes.
  let flags = "2CDlNuvV";
  let values = "cfLT";
  let global = true;
  let state: "options" | "name" | "operands" = "options";
  for (let k = 0; k < args.length; k++) {
    const word = args[k];
    const text = word.text;
    const ends = text !== ";" && text.endsWith(";") && !text.endsWith("\\;");
    if (text === ";") {
      state = "name";
      continue;
    }
    if (
      state === "name" ||
      (state === "options" && global && !/^-./.test(text))
    ) {
      if (global && text === "--") continue;
      global = false;
      const found = tmuxCommand(ends ? text.slice(0, -1) : text);
      flags = found?.[2] ?? "";
      values = found?.[3] ?? "";
      state = ends ? "name" : "options";
      continue;
    }
    if (state === "options" && text === "--") {
      state = "operands";
      continue;
    }
    if (state === "options" && /^-./.test(text) && !word.dynamic) {
      if (global && text.length > 1 && "S".includes(text.at(-1)!)) k++;
      for (let j = 1; j < text.length; j++) {
        if (values.includes(text[j])) {
          if (j === text.length - 1 && k + 1 < args.length) out.add(++k);
          break;
        }
        if (!flags.includes(text[j])) break;
      }
      if (ends) state = "name";
      continue;
    }
    state = ends ? "name" : "operands";
  }
  return out;
}

// ---------------------------------------------------------------- ssh

const SSH_FLAGS = "46AaCfGgKkMNnqsTtVvXxYy";
const SSH_VALUES = "BbcDEeFIiJLlmOoPpQRSWw";
const LOCAL_COMMANDS = ["proxycommand", "localcommand", "knownhostscommand"];

/** An -o value's key (lower case) and value: Key=Value or Key Value. */
export function sshOption(text: string): { key: string; value: string } | null {
  const match = /^\s*([A-Za-z]+)\s*(?:=\s*|\s+)([\s\S]*)$/.exec(text);
  return match ? { key: match[1].toLowerCase(), value: match[2] } : null;
}

/** An IPv4 address as getaddrinfo reads it (inet_aton: 127.1, 0x7f.1,
 *  0177.0.0.1, 2130706433), as a 32-bit number, or null. */
function inetAton(text: string): number | null {
  const parts = text.split(".");
  if (parts.length > 4) return null;
  const numbers: number[] = [];
  for (const part of parts) {
    if (!/^(?:0x[0-9a-f]*|0[0-7]*|[1-9][0-9]*)$/.test(part)) return null;
    const value = part.startsWith("0x")
      ? parseInt(part.slice(2) || "0", 16)
      : part.length > 1 && part.startsWith("0")
        ? parseInt(part, 8)
        : parseInt(part, 10);
    numbers.push(value);
  }
  const last = numbers.pop()!;
  if (numbers.some((n) => n > 255) || last >= 2 ** (8 * (4 - numbers.length)))
    return null;
  return numbers.reduce((sum, n, k) => sum + n * 2 ** (8 * (3 - k)), 0) + last;
}

/** An IPv6 address in its full form (eight groups of four hex digits),
 *  or null. */
function expandIpv6(text: string): string | null {
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const groups = (half: string) => (half ? half.split(":") : []);
  const head = groups(halves[0]);
  const tail = halves.length === 2 ? groups(halves[1]) : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const all = [
    ...head,
    ...Array<string>(halves.length === 2 ? missing : 0).fill("0"),
    ...tail,
  ];
  if (!all.every((group) => /^[0-9a-f]{1,4}$/.test(group))) return null;
  return all.map((group) => group.padStart(4, "0")).join(":");
}

/** The addresses of this host's interfaces, IPv4 as numbers and IPv6 as
 *  lower-case text. */
function ownAddresses(): { v4: Set<number>; v6: Set<string> } {
  const v4 = new Set<number>();
  const v6 = new Set<string>();
  for (const list of Object.values(networkInterfaces()))
    for (const one of list ?? []) {
      if (one.family === "IPv4") {
        const value = inetAton(one.address);
        if (value !== null) v4.add(value);
      } else v6.add(one.address.toLowerCase().replace(/%.*$/, ""));
    }
  return { v4, v6 };
}

/**
 * Whether an ssh destination may be this host: localhost, a loopback or
 * any-address, this host's own name or one of its addresses (any form
 * getaddrinfo reads), or a name the check does not know. A line run on
 * another host cannot reach this one's files, so it is not read there, as
 * a script on that host is not. Not seen: a host alias in ~/.ssh/config, a
 * DNS name of this host, an address the interfaces do not list.
 */
export function mayBeThisHost(
  word: ShellWord | undefined,
  variables?: Variables,
): boolean {
  if (!word) return false;
  if (word.dynamic || /[$`]/.test(word.text)) {
    // A value the line gives the name: each one it may hold.
    if (!variables || word.outputAt?.length || !word.refs?.length) return true;
    const expansion = expandVariables(word, variables);
    if (expansion.unknown || expansion.unresolvable || expansion.state)
      return true;
    return expansion.results.some((result) =>
      /[$`*?[{]/.test(result.text)
        ? true
        : mayBeThisHost({ text: result.text, quoted: true }),
    );
  }
  let host = word.text.toLowerCase();
  if (host.startsWith("ssh://"))
    host = host.slice("ssh://".length).replace(/\/.*$/, "");
  host = host.replace(/^[^@]*@/, "");
  if (word.text.toLowerCase().startsWith("ssh://"))
    host = host.replace(/^(\[[^\]]*\]|[^:]*):\d*$/, "$1");
  host = host.replace(/^\[(.*)\]$/, "$1").replace(/\.$/, "");
  const own = hostname().toLowerCase();
  const label = own.split(".")[0];
  if (
    LOCAL_NAMES.has(host) ||
    hostsAddresses(host).some((one) => localAddress(one) === true) ||
    host === own ||
    host === label ||
    host.startsWith(`${label}.`)
  )
    return true;
  const address = localAddress(host);
  if (address !== null) return address;
  // Digits, dots and hex the reading above does not take: any address.
  return /^[0-9a-fx.]+$/.test(host) && /^[0-9]/.test(host);
}

/** Whether an address is a loopback, the any-address or one of this
 *  host's own (any form getaddrinfo reads; an IPv6 form the reading does
 *  not take may be any), or null: no address. */
function localAddress(host: string): boolean | null {
  const addresses = ownAddresses();
  const local4 = (v4: number) =>
    v4 >>> 24 === 127 || v4 === 0 || addresses.v4.has(v4);
  const v4 = inetAton(host);
  if (v4 !== null) return local4(v4);
  if (!host.includes(":")) return null;
  const mapped = /^(?:0*:)*:?ffff:([0-9.]+)$/.exec(host);
  if (mapped) {
    const inner = inetAton(mapped[1]);
    return inner === null || local4(inner);
  }
  const full = expandIpv6(host);
  // A form the reading does not take may be any address.
  if (full === null) return true;
  // An IPv4-mapped address in hex (::ffff:7f00:1).
  if (full.startsWith("0000:0000:0000:0000:0000:ffff:")) {
    const [high, low] = full.split(":").slice(6);
    return local4(parseInt(high, 16) * 65536 + parseInt(low, 16));
  }
  return (
    full === expandIpv6("::1") ||
    full === expandIpv6("::") ||
    [...addresses.v6].some((one) => expandIpv6(one) === full)
  );
}

/** The usual names of a loopback. */
const LOCAL_NAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "localhost6",
  "localhost6.localdomain6",
  "ip6-localhost",
  "ip6-loopback",
]);

let hostsFile: Map<string, string[]> | null = null;

/** The addresses /etc/hosts gives a name. The file is read once per
 *  process; whether an address is this host's own is judged at each check,
 *  since the addresses change while the process lives. */
function hostsAddresses(name: string): string[] {
  if (!hostsFile) {
    hostsFile = new Map();
    let text = "";
    try {
      text = readFileSync("/etc/hosts", "utf8");
    } catch {
      // No hosts file: the usual names only.
    }
    for (const line of text.split("\n")) {
      const [address, ...aliases] = line.replace(/#.*/, "").trim().split(/\s+/);
      for (const alias of aliases) {
        const key = alias.toLowerCase().replace(/\.$/, "");
        const addresses = hostsFile.get(key);
        if (addresses) addresses.push(address.toLowerCase());
        else hostsFile.set(key, [address.toLowerCase()]);
      }
    }
  }
  return hostsFile.get(name) ?? [];
}

/** The lines of ssh's -o values, and a -F config the line gives. */
function sshOptionValue(
  letter: string,
  value: ShellWord,
  text: string,
  at: number,
  reading: Reading,
  remote: { lines: Payload[]; host?: ShellWord },
) {
  if (letter === "F" && fromLine(value, false))
    reading.code ??= value.raw ?? value.text;
  if (letter !== "o") return;
  const option = sshOption(text);
  if (!option) return;
  // HostName sends the connection to that host, whatever the destination.
  if (option.key === "hostname")
    remote.host =
      value.dynamic || value.refs?.length || value.outputAt?.length
        ? { text: option.value, quoted: true, dynamic: true }
        : { text: option.value, quoted: true };
  const words = [{ text: option.value, at }];
  if (LOCAL_COMMANDS.includes(option.key))
    reading.payloads.push(linePayload(option.value, words));
  if (option.key === "remotecommand")
    remote.lines.push(linePayload(option.value, words, HOME));
}

function readSsh(args: ShellWord[], autossh: boolean): Reading {
  const reading: Reading = { payloads: [], code: null };
  const remote: { lines: Payload[]; host?: ShellWord } = { lines: [] };
  const values = autossh ? `${SSH_VALUES}M` : SSH_VALUES;
  let destination = false;
  let target: ShellWord | undefined;
  let command = -1;
  let noCommand = false;
  for (let k = 0; k < args.length; k++) {
    const word = args[k];
    if (word.redirect) continue;
    const text = word.text;
    if (text === "--") {
      for (let j = k + 1; j < args.length; j++)
        if (!args[j].redirect) {
          if (!destination) {
            destination = true;
            target = args[j];
          } else {
            command = j;
            break;
          }
        }
      break;
    }
    if (/^-./.test(text) && !word.dynamic) {
      for (let j = 1; j < text.length; j++) {
        const letter = text[j];
        if (letter === "N" || letter === "s") noCommand = true;
        if (values.includes(letter)) {
          const inline = text.slice(j + 1);
          let value = word;
          let at = k;
          if (!inline) {
            while (args[k + 1]?.redirect) k++;
            at = k + 1;
            value = args[++k];
          }
          if (value)
            sshOptionValue(
              letter,
              value,
              inline || value.text,
              at,
              reading,
              remote,
            );
          break;
        }
        if (!SSH_FLAGS.includes(letter)) break;
      }
      continue;
    }
    if (!destination) {
      destination = true;
      target = word;
      continue;
    }
    command = k;
    break;
  }
  const words =
    command === -1
      ? []
      : args.flatMap((word, at) =>
          at >= command && !word.redirect ? [{ text: word.text, at }] : [],
        );
  const lines = [...remote.lines];
  if (words.length && !noCommand)
    lines.push(linePayload(words.map((w) => w.text).join(" "), words, HOME));
  const payloads = [...lines];
  // The remote shell, or the remote command, reads stdin.
  for (const { text, at } of stdinWords(args)) {
    const held = [{ text: "", at }];
    if (!lines.length && !noCommand)
      payloads.push(linePayload(text, held, HOME));
    for (const one of lines)
      payloads.push(
        linePayload(`${one.text} <<< ${singleQuoted(text)}`, held, HOME),
      );
  }
  return {
    ...reading,
    remote: {
      host: remote.host ?? target,
      payloads,
      at: words.map((w) => w.at),
    },
  };
}

/** scp and sftp: the commands of their -o values, and a -F config. */
function readSshOptions(args: ShellWord[]): Reading {
  const reading: Reading = { payloads: [], code: null };
  const remote: { lines: Payload[]; host?: ShellWord } = { lines: [] };
  for (let k = 0; k < args.length; k++) {
    const text = args[k].text;
    if (args[k].redirect || args[k].dynamic) continue;
    if (text === "--") break;
    const match = /^-([oF])(.*)$/s.exec(text);
    if (!match) continue;
    const value = match[2] ? args[k] : args[k + 1];
    if (!value) continue;
    sshOptionValue(
      match[1],
      value,
      match[2] || value.text,
      match[2] ? k : k + 1,
      reading,
      remote,
    );
    if (!match[2]) k++;
  }
  reading.payloads.push(...remote.lines);
  return reading;
}

/** mosh [options] [--] HOST [--] [COMMAND...]: the command runs on the
 *  host as words, --ssh=COMMAND here. */
function readMosh(args: ShellWord[]): Reading {
  const payloads: Payload[] = [];
  const plain = args.flatMap((word, at) =>
    word.redirect ? [] : [{ word, at }],
  );
  let host = -1;
  let k = 0;
  for (; k < plain.length; k++) {
    const { word, at } = plain[k];
    const text = word.text;
    if (text === "--") continue;
    if (text.startsWith("--ssh=")) {
      const value = text.slice("--ssh=".length);
      payloads.push(linePayload(value, [{ text: value, at }]));
      continue;
    }
    if (text === "--ssh" && plain[k + 1]) {
      const next = plain[++k];
      payloads.push(
        linePayload(next.word.text, [{ text: next.word.text, at: next.at }]),
      );
      continue;
    }
    if (/^-./.test(text)) {
      if (
        [
          "-p",
          "--port",
          "--client",
          "--server",
          "--predict",
          "--family",
          "--bind-server",
          "--experimental-remote-ip",
        ].includes(text)
      )
        k++;
      continue;
    }
    host = k;
    break;
  }
  if (host !== -1) {
    let from = host + 1;
    if (plain[from]?.word.text === "--") from++;
    const rest = plain.slice(from);
    return {
      payloads,
      code: null,
      remote: {
        host: plain[host].word,
        payloads: rest.length
          ? [
              linePayload(
                argvLine(rest.map((r) => r.word)),
                rest.map((r) => ({ text: r.word.text, at: r.at })),
                HOME,
              ),
            ]
          : [],
        at: rest.map((r) => r.at),
      },
    };
  }
  return { payloads, code: null };
}

// ---------------------------------------------------------------- at, cron

/** at and batch: the job is the script on stdin, or -f FILE. */
function readAt(args: ShellWord[]): Reading {
  const plain = plainArgs(args);
  const file = plain.findIndex((word) => /^-[^-]*f/.test(word.text));
  let texts: { text: string; at: number | null }[] | null = stdinWords(args);
  if (file !== -1) {
    const inline = plain[file].text.replace(/^-[^f]*f/, "");
    const value = inline
      ? { ...plain[file], text: inline, raw: inline }
      : plain[file + 1];
    texts = lineFileTexts(value, args);
  }
  return {
    payloads: (texts ?? []).map(({ text, at }) =>
      linePayload(text, [{ text: "", at }]),
    ),
    code: null,
  };
}

/** The command of one crontab line, or null: a comment, a blank line or
 *  a name a job gets. % ends the command; the rest is its stdin. */
function cronCommand(line: string): string | null {
  const text = line.trim();
  if (!text || text.startsWith("#")) return null;
  if (/^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(text)) return null;
  let rest: string;
  if (text.startsWith("@")) {
    const match = /^@\S+\s+([\s\S]*)$/.exec(text);
    if (!match) return null;
    rest = match[1];
  } else {
    const match = /^(?:\S+\s+){5}([\s\S]*)$/.exec(text);
    if (!match) return null;
    rest = match[1];
  }
  let command = "";
  for (let k = 0; k < rest.length; k++) {
    if (rest[k] === "\\" && rest[k + 1] === "%") {
      command += "%";
      k++;
      continue;
    }
    if (rest[k] === "%") {
      const input = rest
        .slice(k + 1)
        .replace(/(?<!\\)%/g, "\n")
        .replace(/\\%/g, "%");
      return `${command} <<< ${singleQuoted(input)}`;
    }
    command += rest[k];
  }
  return command;
}

/** crontab - or crontab with no file: each job of its stdin runs in
 *  home. A file operand is not read, as a script file is not. */
function readCrontab(args: ShellWord[]): Reading {
  const plain = plainArgs(args);
  const operands: ShellWord[] = [];
  for (let k = 0; k < plain.length; k++) {
    const text = plain[k].text;
    if (text === "-u" || text === "-c") {
      k++;
      continue;
    }
    if (text === "-" || !text.startsWith("-")) operands.push(plain[k]);
  }
  const listOnly = plain.some((word) => /^-[lre]/.test(word.text));
  if (listOnly) return { payloads: [], code: null };
  const texts = operands.length
    ? lineFileTexts(operands[0], args)
    : stdinWords(args);
  const payloads: Payload[] = [];
  for (const { text, at } of texts ?? [])
    for (const line of text.split("\n")) {
      const command = cronCommand(line);
      if (command)
        payloads.push(linePayload(command, [{ text: "", at }], HOME));
    }
  return { payloads, code: null };
}

// ---------------------------------------------------------------- make

const MAKE_ASSIGNMENT = /^([^\s=:!?+]+)\s*(::?:?=|\+=|\?=|!=|=)([\s\S]*)$/;

// GNU make's long options (4.3, and 4.4's new ones), each with the option
// it stands for. getopt takes a prefix that stands for one option only.
const MAKE_LONG: Record<string, string> = {
  "always-make": "B",
  directory: "C",
  debug: "debug",
  "environment-overrides": "e",
  eval: "E",
  help: "h",
  "ignore-errors": "i",
  "keep-going": "k",
  "check-symlink-times": "L",
  "just-print": "n",
  "dry-run": "n",
  recon: "n",
  "print-data-base": "p",
  question: "q",
  "no-builtin-rules": "r",
  "no-builtin-variables": "R",
  silent: "s",
  quiet: "s",
  "no-silent": "no-silent",
  "no-keep-going": "S",
  stop: "S",
  touch: "t",
  trace: "trace",
  version: "v",
  "print-directory": "w",
  "no-print-directory": "no-print-directory",
  file: "f",
  makefile: "f",
  "include-dir": "I",
  jobs: "j",
  "jobserver-auth": "jobserver-auth",
  "jobserver-fds": "jobserver-fds",
  "jobserver-style": "jobserver-style",
  "load-average": "l",
  "max-load": "l",
  "old-file": "o",
  "assume-old": "o",
  "output-sync": "O",
  "what-if": "W",
  "new-file": "W",
  "assume-new": "W",
  "warn-undefined-variables": "warn-undefined-variables",
  shuffle: "shuffle",
  "sync-mutex": "sync-mutex",
  "temp-stdin": "temp-stdin",
};
// The options that take a value, joined or the next word; j and l take
// the next word only where it is a number.
const MAKE_VALUES = new Set([
  "C",
  "E",
  "f",
  "I",
  "o",
  "W",
  "jobserver-auth",
  "jobserver-fds",
  "jobserver-style",
  "sync-mutex",
  "temp-stdin",
]);

/** The option a make long option name (no --) stands for, as getopt reads
 *  a prefix, or null: none, or more than one. */
function makeLong(name: string): string | null {
  if (MAKE_LONG[name]) return MAKE_LONG[name];
  const found = new Set(
    Object.entries(MAKE_LONG)
      .filter(([full]) => full.startsWith(name))
      .map(([, option]) => option),
  );
  return name && found.size === 1 ? [...found][0] : null;
}

/** Whether a make value calls a function as make expands it: $(name ...)
 *  or ${name,...}. A plain $(NAME) is a variable. */
function makeCalls(value: string): boolean {
  return /\$[({][^\s(){}$:=,#]+[\s,]/.test(value);
}

/** Whether MAKEFLAGS text gives make a makefile or text it reads as one:
 *  -E, -f or their long names, a variable that runs a line or a function. */
function makeFlagsCode(value: string): boolean {
  if (/!=/.test(value) || makeCalls(value)) return true;
  return value.split(/\s+/).some((piece, k) => {
    if (piece.startsWith("--")) {
      const option = makeLong(piece.slice(2).replace(/=[\s\S]*$/, ""));
      return option === "E" || option === "f";
    }
    // make reads a first word with no - as one-letter options.
    if (piece.startsWith("-") || k === 0) return /^-?[A-Za-z]*[Ef]/.test(piece);
    return /^(?:SHELL|\.SHELLFLAGS|MAKEFILES)\s*[:!?+]*=/.test(piece);
  });
}

/** Whether a make variable word gives make text it runs or reads as a
 *  makefile: MAKEFILES or MAKEFLAGS naming the line's text, --eval or a
 *  makefile, a value that calls a function as make reads it, or (on the
 *  command line) a SHELL that is no shell or .SHELLFLAGS, which every
 *  recipe runs with. */
function makeVariableCode(text: string, commandLine: boolean): boolean {
  const match = MAKE_ASSIGNMENT.exec(text);
  if (!match) return false;
  const [, name, , value] = match;
  if (name === "MAKEFILES")
    return value
      .split(/\s+/)
      .some(
        (file) => file === "-" || descriptorPath(file) || file.startsWith("<("),
      );
  if (name === "MAKEFLAGS" || name === "MFLAGS" || name === "GNUMAKEFLAGS")
    return makeFlagsCode(value);
  if (name === ".SHELLFLAGS") return true;
  // make takes SHELL from the command line, not from the environment.
  if (name === "SHELL" && commandLine) {
    const shell = value.trim();
    if (!SHELL_COMMANDS.includes(shell.slice(shell.lastIndexOf("/") + 1)))
      return true;
  }
  return makeCalls(value);
}

function readMake(args: ShellWord[]): Reading {
  const payloads: Payload[] = [];
  const operands: number[] = [];
  const plain = args.flatMap((word, at) =>
    word.redirect ? [] : [{ word, at }],
  );
  const code = (word: ShellWord): Reading => ({
    payloads,
    code: word.raw ?? word.text,
  });
  let ended = false;
  for (let k = 0; k < plain.length; k++) {
    const { word, at } = plain[k];
    const text = word.text;
    if (!ended && text === "--") {
      ended = true;
      continue;
    }
    if (!ended && /^-./.test(text)) {
      // Each option and its value, if any. A value the check does not know
      // where an option's name stands may be any option or a definition:
      // the word is an operand.
      let option: string | null = null;
      let value: ShellWord | undefined;
      let unknown = false;
      if (text.startsWith("--")) {
        const eq = text.indexOf("=");
        const name = text.slice(2, eq === -1 ? undefined : eq);
        unknown = /[$`]/.test(name);
        option = makeLong(name);
        if (eq !== -1)
          value = {
            ...word,
            text: text.slice(eq + 1),
            raw: text.slice(eq + 1),
          };
        else if (option && MAKE_VALUES.has(option)) value = plain[++k]?.word;
        else if (
          (option === "j" || option === "l") &&
          /^[\d.]/.test(plain[k + 1]?.word.text ?? "")
        )
          k++;
      } else
        for (let j = 1; j < text.length; j++) {
          const letter = text[j];
          const inline = text.slice(j + 1);
          if (letter === "$" || letter === "`") {
            unknown = true;
            break;
          }
          if (MAKE_VALUES.has(letter)) {
            option = letter;
            value = inline
              ? { ...word, text: inline, raw: inline }
              : plain[++k]?.word;
            break;
          }
          if (letter === "E" || letter === "f") option = letter;
          if (letter === "O") break;
          if (letter === "j" || letter === "l") {
            if (!inline && /^[\d.]/.test(plain[k + 1]?.word.text ?? "")) k++;
            break;
          }
        }
      // --eval TEXT, -E TEXT: make reads TEXT as a makefile.
      if (option === "E") return code(word);
      if (option === "f" && fromLine(value)) return code(value ?? word);
      if (!unknown) continue;
    }
    // A target, or a variable as NAME=VALUE: NAME!=LINE runs LINE.
    operands.push(at);
    if (makeVariableCode(text, true)) return code(word);
    const match = MAKE_ASSIGNMENT.exec(text);
    if (match?.[2] === "!=")
      payloads.push(linePayload(match[3], [{ text: match[3], at }]));
  }
  return { payloads, code: null, operands };
}

// ---------------------------------------------------------------- parallel

// GNU parallel's Getopt table (20231122): the names of each option, and
// =s, =i, =f (a value) or :s, :f (a value it may take).
const PARALLEL_OPTIONS = (
  "B=s E=s H=i I=s L=s T U=s W=s X Y _bug _parset=s " +
  "_pipe-means-argfiles _test=s _unsafe arg-file-sep|argfilesep=s " +
  "arg-file|argfile|a=s arg-sep|argsep=s bar basefile|bf=s " +
  "basenameextensionreplace|bner=s basenamereplace|bnr=s bg bin=s " +
  "block-size|blocksize|block=s block-timeout|blocktimeout|bt=s cat " +
  "cleanup col-sep|colsep|C=s " +
  "color-failed|colour-failed|colorfailed|colourfailed|color-fail|colour-fail|colorfail|colourfail|cf " +
  "color|colour compress controlmaster|M csv " +
  "ctag-string|ctagstring=s ctag ctrl-c|ctrlc debug|D=s delay=s " +
  "delimiter|d=s dirnamereplace|dnr=s dry-run|dryrun|dr embed env=s " +
  "eof|e:s eta exit|x extensionreplace|er=s fg fifo " +
  "filter-hosts|filterhosts|filter-host filter=s g gnu " +
  "group-by|groupby=s group halt-on-error|haltonerror|halt=s " +
  "header=s help|h hgrp|hostgrp|hostgroup|hostgroups interactive|p " +
  "joblog|jl=s keep-order|keeporder|k latest-line|latestline|ll " +
  "limit=s line-buffer|line-buffered|linebuffer|linebuffered|lb " +
  "linkinputsource|xapplyinputsource=i link|xapply load=s m " +
  "max-args|maxargs|n=s max-chars|maxchars|s=s " +
  "max-line-length-allowed|maxlinelengthallowed " +
  "max-lines|maxlines|l:f max-procs|maxprocs|P|jobs|j=s " +
  "max-replace-args|maxreplaceargs|N=s memfree=s memsuspend=s " +
  "min-version|minversion=i nice=i no-ctrl-c|no-ctrlc|noctrlc " +
  "no-keep-order|nokeeporder|nok|no-k no-run-if-empty|norunifempty|r " +
  "nonall noswap null|0 number-of-cores|numberofcores " +
  "number-of-cpus|numberofcpus number-of-sockets|numberofsockets " +
  "number-of-threads|numberofthreads onall open-tty|o " +
  "output-as-files0|outputasfiles0|files0 " +
  "output-as-files|outputasfiles|files parens=s pipe-part|pipepart " +
  "pipe|spreadstdin plain plus process-slot-var|processslotvar=s " +
  "profile|J=s progress quote|q recend=s recordenv|record-env " +
  "recstart=s regexp|regex remove-rec-sep|removerecsep|rrs " +
  "replace|i:s results|result|res=s resume-failed|resumefailed " +
  "resume retries=s retry-failed|retryfailed return=s " +
  "round-robin|roundrobin|round rpl=s rsync-opts|rsyncopts=s " +
  "semaphore-name|semaphorename|id=s " +
  "semaphore-timeout|semaphoretimeout|st=s semaphore seqreplace=s " +
  "session shard=s shebang|hashbang " +
  "shell-completion|shellcompletion=s " +
  "shell-quote|shellquote|shell_quote show-limits|showlimits shuf " +
  "silent skip-first-line|skipfirstline slotreplace=s " +
  "sql-and-worker|sqlandworker=s sql-master|sqlmaster=s " +
  "sql-worker|sqlworker=s sql=s ssh-delay|sshdelay=f ssh=s " +
  "sshloginfile|slf=s sshlogin|S=s tag-string|tagstring=s tag tee " +
  "template|tmpl=s term-seq|termseq=s timeout=s tmpdir|tempdir=s " +
  "tmux-pane|tmuxpane tmux tollef total-jobs|totaljobs|total=s " +
  "transfer-file|transferfile|transfer-files|transferfiles|tf=s " +
  "transfer trc=s trim=s tty ungroup|u " +
  "use-compress-program|compress-program|usecompressprogram|compressprogram=s " +
  "use-cores-instead-of-threads|usecoresinsteadofthreads " +
  "use-cpus-instead-of-cores|usecpusinsteadofcores " +
  "use-decompress-program|decompress-program|usedecompressprogram|decompressprogram=s " +
  "use-sockets-instead-of-threads|usesocketsinsteadofthreads v " +
  "verbose|t version|V wait will-cite|willcite|nn|nonotice|no-notice " +
  "work-dir|workdir|wd=s xargs "
).trim();

type ParallelOption = { name: string; value: "" | "=" | ":s" | ":f" };
const PARALLEL_NAMES = new Map<string, ParallelOption>();
for (const entry of PARALLEL_OPTIONS.split(" ")) {
  const [, names, type] = /^([^=:]+)([=:][sif])?$/.exec(entry)!;
  const value = !type ? "" : type.startsWith("=") ? "=" : (type as ":s" | ":f");
  const option: ParallelOption = { name: names.split("|")[0], value };
  for (const name of names.split("|")) PARALLEL_NAMES.set(name, option);
}

/** The option a long name stands for, as Getopt::Long reads it (any case,
 *  a prefix of one option's names), or null. */
function parallelLong(name: string): ParallelOption | null {
  const lower = name.toLowerCase();
  const exact = PARALLEL_NAMES.get(lower);
  if (exact) return exact;
  const found = new Set(
    [...PARALLEL_NAMES]
      .filter(([full]) => full.startsWith(lower))
      .map(([, o]) => o),
  );
  return lower && found.size === 1 ? [...found][0] : null;
}

// The replacement strings GNU parallel fills with an argument.
const PARALLEL_REPLACEMENT = /\{(?:\d+)?(?:\.|\/|\/\/|\/\.|#|%)?\}/g;
// Past this many arguments the rest of them is unknown.
const PARALLEL_ARGUMENT_CAP = 32;
// Options whose value is perl or changes what parallel reads as perl.
const PARALLEL_CODE = ["rpl", "filter", "parens"];
// Options whose value is a line parallel runs here.
const PARALLEL_LINES = [
  "ssh",
  "use-compress-program",
  "use-decompress-program",
];

function readParallel(args: ShellWord[], sem: boolean): Reading {
  const payloads: Payload[] = [];
  const plain = args.flatMap((word, at) =>
    word.redirect ? [] : [{ word, at }],
  );
  const command: { word: ShellWord; at: number }[] = [];
  const sources: { text: string; at: number | null }[] = [];
  let unknownSource = false;
  let hasSource = false;
  let replace: string | null = null;
  const code = (word: ShellWord): Reading => ({
    payloads,
    code: word.raw ?? word.text,
  });
  // A file of arguments: read where the line gives its text.
  const argumentFile = (word: ShellWord | undefined) => {
    hasSource = true;
    const texts = lineFileTexts(word, args);
    if (!texts) unknownSource = true;
    else
      for (const { text, at } of texts)
        for (const line of text.split("\n"))
          if (line) sources.push({ text: line, at });
  };
  let k = 0;
  // The options, up to the first word that is none (require_order).
  for (; k < plain.length; k++) {
    const { word, at } = plain[k];
    const text = word.text;
    if (text === "--") {
      k++;
      break;
    }
    if (!/^(?:-|\+)./.test(text) || /^::::?\+?$/.test(text)) break;
    const take = (option: ParallelOption, inline: string | null) => {
      let value: { word: ShellWord; at: number } | undefined;
      if (inline !== null && inline !== "")
        value = { word: { ...word, text: inline, raw: inline }, at };
      else if (option.value === "=") value = plain[++k];
      else if (option.value === ":s") {
        const next = plain[k + 1]?.word.text;
        if (next !== undefined && next !== "--" && !/^(?:--|-|\+)./.test(next))
          value = plain[++k];
      } else if (option.value === ":f") {
        if (
          /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(
            plain[k + 1]?.word.text ?? "",
          )
        )
          value = plain[++k];
      }
      return value;
    };
    // -- and + start a long option; - starts a bundle.
    if (text.startsWith("--") || text.startsWith("+")) {
      const body = text.replace(/^(?:--|\+)/, "");
      const eq = body.indexOf("=");
      const option = parallelLong(eq === -1 ? body : body.slice(0, eq));
      // An option this table does not have: its words cannot be read.
      if (!option) return code(word);
      const value = take(option, eq === -1 ? null : body.slice(eq + 1));
      if (PARALLEL_CODE.includes(option.name)) return code(value?.word ?? word);
      if (value && PARALLEL_LINES.includes(option.name))
        payloads.push(
          linePayload(value.word.text, [
            { text: value.word.text, at: value.at },
          ]),
        );
      if (value && option.name === "sshlogin" && /\s/.test(value.word.text))
        return code(value.word);
      if (option.name === "arg-file") argumentFile(value?.word);
      if (option.name === "replace") replace = value?.word.text || "{}";
      if (value && option.name === "I") replace = value.word.text;
      continue;
    }
    // A bundle of one-letter options; one that takes a value ends it.
    for (let j = 1; j < text.length; j++) {
      const option = PARALLEL_NAMES.get(text[j]);
      if (!option) return code(word);
      if (!option.value) continue;
      const value = take(option, text.slice(j + 1));
      if (option.name === "arg-file") argumentFile(value?.word);
      if (option.name === "replace") replace = value?.word.text || "{}";
      if (value && option.name === "I") replace = value.word.text;
      if (value && option.name === "sshlogin" && /\s/.test(value.word.text))
        return code(value.word);
      break;
    }
  }
  for (; k < plain.length && !/^::::?\+?$/.test(plain[k].word.text); k++)
    command.push(plain[k]);
  // The argument sources after ::: (words) and :::: (files).
  let files = false;
  for (; k < plain.length; k++) {
    const { word, at } = plain[k];
    const text = word.text;
    if (/^:::\+?$/.test(text)) {
      hasSource = true;
      files = false;
      continue;
    }
    if (/^::::\+?$/.test(text)) {
      hasSource = true;
      files = true;
      continue;
    }
    if (files) argumentFile(word);
    else sources.push({ text, at });
  }
  if (!hasSource && !sem) {
    const stdin = stdinWords(args);
    if (stdin.length)
      for (const { text, at } of stdin)
        for (const line of text.split("\n"))
          if (line) sources.push({ text: line, at });
          else unknownSource = true;
  }
  // {= perl =} in any word.
  const perl = plain.find(({ word }) => word.text.includes("{="));
  if (perl || sources.some((s) => s.text.includes("{=")))
    return code(perl?.word ?? command[0]?.word ?? plain[0].word);
  const commandText = command.map((c) => c.word.text).join(" ");
  const sourceWords = sources.map(({ at }) => ({ text: "", at }));
  if (!command.length) {
    for (const source of sources)
      payloads.push(
        linePayload(source.text, [{ text: source.text, at: source.at }]),
      );
    return { payloads, code: null };
  }
  const values = [
    ...sources.slice(0, PARALLEL_ARGUMENT_CAP).map((s) => nameWord(s.text)),
    ...(unknownSource || sources.length > PARALLEL_ARGUMENT_CAP
      ? [UNKNOWN_WORD]
      : []),
  ];
  const fill = (value: string) => {
    let filled = commandText.replace(PARALLEL_REPLACEMENT, value);
    if (replace) filled = filled.split(replace).join(value);
    return filled === commandText ? `${commandText} ${value}` : filled;
  };
  const words = command.map((c) => ({ text: c.word.text, at: c.at }));
  const held = [
    ...command.map((c) => ({ text: "", at: c.at })),
    ...sourceWords,
  ];
  if (!values.length || sem) payloads.push(linePayload(commandText, words));
  for (const value of values) payloads.push(linePayload(fill(value), held));
  return { payloads, code: null };
}

// ---------------------------------------------------------------- others

// watchexec's options that take a value.
const WATCHEXEC_VALUES = new Set([
  "-e",
  "--exts",
  "-w",
  "--watch",
  "-W",
  "--watch-non-recursive",
  "-i",
  "--ignore",
  "-f",
  "--filter",
  "-d",
  "--debounce",
  "-s",
  "--signal",
  "--stop-signal",
  "--stop-timeout",
  "--shell",
  "--project-origin",
  "--workdir",
  "-E",
  "--env",
  "--emit-events-to",
  "--on-busy-update",
  "--delay-run",
  "--poll",
  "--color",
  "--filter-file",
  "--ignore-file",
  "--socket",
  "--wrap-process",
  "-o",
  "--fs-events",
  "--notify",
  "-j",
]);

/** watchexec [options] [--] COMMAND...: the words, joined, are a line a
 *  shell runs. */
function readWatchexec(args: ShellWord[]): Reading {
  const plain = args.flatMap((word, at) =>
    word.redirect ? [] : [{ word, at }],
  );
  let k = 0;
  for (; k < plain.length; k++) {
    const text = plain[k].word.text;
    if (text === "--") {
      k++;
      break;
    }
    if (!text.startsWith("-")) break;
    if (WATCHEXEC_VALUES.has(text)) k++;
  }
  const rest = plain.slice(k);
  if (!rest.length) return { payloads: [], code: null };
  const words = rest.map((r) => ({ text: r.word.text, at: r.at }));
  return {
    payloads: [linePayload(words.map((w) => w.text).join(" "), words)],
    code: null,
  };
}

/** nix develop|shell -c|--command CMD...: the words run as a command. */
function readNix(args: ShellWord[]): Reading {
  const plain = args.flatMap((word, at) =>
    word.redirect ? [] : [{ word, at }],
  );
  const k = plain.findIndex(
    ({ word }) => word.text === "-c" || word.text === "--command",
  );
  if (k === -1 || !["develop", "shell"].includes(plain[0]?.word.text ?? ""))
    return { payloads: [], code: null };
  const rest = plain.slice(k + 1);
  if (!rest.length) return { payloads: [], code: null };
  return {
    payloads: [
      linePayload(
        argvLine(rest.map((r) => r.word)),
        rest.map((r) => ({ text: r.word.text, at: r.at })),
      ),
    ],
    code: null,
  };
}

// pnpm's options that take the next word as a value.
const PNPM_VALUES = new Set([
  "--package",
  "--filter",
  "-F",
  "--dir",
  "-C",
  "--reporter",
  "--resume-from",
  "--workspace-concurrency",
  "--loglevel",
]);

/** pnpm dlx|exec -c/--shell-mode CMD...: the words after the options,
 *  joined, are a line a shell runs. pnpx is pnpm dlx. */
function readPnpm(args: ShellWord[], pnpx: boolean): Reading {
  const plain = args.flatMap((word, at) =>
    word.redirect ? [] : [{ word, at }],
  );
  let command = pnpx;
  let shell = false;
  let k = 0;
  for (; k < plain.length; k++) {
    const text = plain[k].word.text;
    if (text === "--") {
      k++;
      break;
    }
    if (text === "-c" || text === "--shell-mode") {
      shell = true;
      continue;
    }
    if (text.startsWith("-")) {
      if (PNPM_VALUES.has(text)) k++;
      continue;
    }
    if (!command && (text === "dlx" || text === "exec")) {
      command = true;
      continue;
    }
    break;
  }
  const rest = plain.slice(k);
  if (!command || !shell || !rest.length) return { payloads: [], code: null };
  const words = rest.map((r) => ({ text: r.word.text, at: r.at }));
  return {
    payloads: [linePayload(words.map((w) => w.text).join(" "), words)],
    code: null,
  };
}

/** The lines the values of the given options hold: `--opt VALUE`,
 *  `--opt=VALUE`, `-x VALUE`. */
function readValueLines(args: ShellWord[], names: string[]): Reading {
  const payloads: Payload[] = [];
  for (let k = 0; k < args.length; k++) {
    const word = args[k];
    if (word.redirect || word.dynamic) continue;
    const eq = word.text.indexOf("=");
    if (
      eq !== -1 &&
      word.text.startsWith("--") &&
      names.includes(word.text.slice(0, eq))
    ) {
      const value = word.text.slice(eq + 1);
      payloads.push(linePayload(value, [{ text: value, at: k }]));
      continue;
    }
    if (!names.includes(word.text)) continue;
    let next = k + 1;
    while (args[next]?.redirect) next++;
    if (!args[next]) continue;
    payloads.push(
      linePayload(args[next].text, [{ text: args[next].text, at: next }]),
    );
    k = next;
  }
  return { payloads, code: null };
}

// ---------------------------------------------------------------- screen

/** Screen's typed text with its escapes decoded: ^X, \n, \r, \0NN, \\. */
function screenText(text: string): string {
  const decode = (
    _: string,
    caret: string | undefined,
    escape: string,
  ): string => {
    if (caret !== undefined)
      return caret === "?"
        ? ""
        : String.fromCharCode(caret.toUpperCase().charCodeAt(0) & 0x1f);
    if (escape === "n") return "\n";
    if (escape === "r") return "\r";
    if (escape === "t") return "\t";
    if (escape.startsWith("0")) return String.fromCharCode(parseInt(escape, 8));
    return escape;
  };
  return text.replace(/\^(.)|\\(0[0-7]{1,3}|[nrt\\^])/g, decode);
}

/** The words of screen's command after its options, when -X sends them
 *  to a session as a screen command, or null. */
function screenSent(args: ShellWord[]): { text: string; at: number }[] | null {
  const plain = args.flatMap((word, at) =>
    word.redirect ? [] : [{ word, at }],
  );
  let sent = false;
  let k = 0;
  for (; k < plain.length; k++) {
    const text = plain[k].word.text;
    if (text === "--") {
      k++;
      break;
    }
    if (!/^-./.test(text)) break;
    if (["-ls", "-list", "-wipe", "-version"].includes(text)) return null;
    if (text === "-Logfile") {
      k++;
      continue;
    }
    for (let j = 1; j < text.length; j++) {
      const letter = text[j];
      if (letter === "X") sent = true;
      if ("cehpsStT".includes(letter)) {
        if (j === text.length - 1) k++;
        break;
      }
      // -d, -r, -x and their kin take a session name that follows them.
      if (
        "dDrRx".includes(letter) &&
        j === text.length - 1 &&
        plain[k + 1] &&
        !plain[k + 1].word.text.startsWith("-")
      ) {
        k++;
        break;
      }
    }
  }
  return sent
    ? plain.slice(k).map(({ word, at }) => ({ text: word.text, at }))
    : null;
}

/**
 * screen -X CMD...: the text stuff, register, readbuf and readreg give a
 * window to type, and each screen command eval, at, bind and bindkey
 * hold. code: a screenrc source reads from the line.
 */
function readScreen(args: ShellWord[]): Reading {
  const payloads: Payload[] = [];
  const sent = screenSent(args);
  if (!sent) return { payloads, code: null };
  const commands: { text: string; at: number | null }[][] = [sent];
  // A file a screen command reads, and the text the line gives it.
  const fileTexts = (word: { text: string; at: number | null } | undefined) =>
    word
      ? lineFileTexts(
          word.at !== null && args[word.at]?.text === word.text
            ? args[word.at]
            : { text: word.text, quoted: true },
          args,
        )
      : null;
  const typed = (text: string, at: number | null) => {
    const line = typedLine(screenText(text));
    if (line !== null)
      payloads.push(linePayload(line, [{ text: "", at }], BOTH));
  };
  while (commands.length) {
    const words = commands.shift()!;
    if (!words.length) continue;
    spendPayload(words.map((w) => w.text).join(" "));
    const [name, ...rest] = words;
    // Leading -e ENCODING of readbuf, readreg and register.
    const operands = rest[0]?.text === "-e" ? rest.slice(2) : rest;
    switch (name.text) {
      case "stuff":
      case "register":
        if (rest.length) typed(rest.at(-1)!.text, rest.at(-1)!.at);
        break;
      case "readbuf":
      case "readreg": {
        const file = name.text === "readbuf" ? operands[0] : operands[1];
        for (const t of fileTexts(file) ?? []) typed(t.text, t.at);
        break;
      }
      case "source":
        if (fileTexts(rest[0])) return { payloads, code: rest[0].text };
        break;
      case "eval":
        for (const word of rest)
          for (const list of parseCommands(word.text))
            commands.push(
              list
                .filter((w) => !w.redirect)
                .map((w) => ({ text: w.text, at: word.at })),
            );
        break;
      case "at":
        commands.push(rest.slice(1));
        break;
      case "bind": {
        const from = rest[0]?.text === "-c" ? 2 : 0;
        commands.push(rest.slice(from + 1));
        break;
      }
      case "bindkey": {
        let k = 0;
        while (["-d", "-m", "-a"].includes(rest[k]?.text ?? "")) k++;
        if (rest[k]?.text === "-k" || rest[k]?.text === "-t") k++;
        commands.push(rest.slice(k + 1));
        break;
      }
    }
  }
  return { payloads, code: null };
}

/** A screenrc the line gives screen: -c on stdin, a descriptor or a
 *  process substitution, or one a -X source command reads. */
export function screenCode(args: ShellWord[]): string | null {
  const plain = plainArgs(args);
  for (let k = 0; k < plain.length; k++) {
    const match = /^-[A-Za-z]*c(.*)$/s.exec(plain[k].text);
    if (!match || plain[k].text.startsWith("--")) continue;
    const value = match[1]
      ? { ...plain[k], text: match[1], raw: match[1] }
      : plain[k + 1];
    if (value && fromLine(value)) return value.raw ?? value.text;
  }
  return readScreen(args).code;
}

/** entr: with -s its command is a line; /_ is each file of its stdin
 *  list, or a name the check does not know. */
function entrPayloads(args: ShellWord[]): Payload[] {
  const plain = args.flatMap((word, at) =>
    word.redirect ? [] : [{ word, at }],
  );
  let k = 0;
  let shell = false;
  for (; k < plain.length; k++) {
    const text = plain[k].word.text;
    if (text === "--") {
      k++;
      break;
    }
    if (!/^-./.test(text)) break;
    if (text.includes("s")) shell = true;
  }
  const rest = plain.slice(k);
  if (!rest.length) return [];
  const files = stdinTexts(args)
    .flatMap((text) => text.split("\n"))
    .map((file) => file.trim())
    .filter(Boolean);
  const names = files.length ? files.flatMap(dataNameWords) : [UNKNOWN_WORD];
  const text = shell ? rest[0].word.text : argvLine(rest.map((r) => r.word));
  const words = (shell ? rest.slice(0, 1) : rest).map((r) => ({
    text: r.word.text,
    at: r.at,
  }));
  if (!text.includes("/_")) return shell ? [linePayload(text, words)] : [];
  const lineFor = (name: string) =>
    shell
      ? text.split("/_").join(name)
      : rest
          .map((r) => (r.word.text === "/_" ? name : singleQuoted(r.word.text)))
          .join(" ");
  return names.map((name) =>
    linePayload(
      lineFor(name),
      words.map((w) => ({ ...w, text: "" })),
    ),
  );
}
