/**
 * Command lines git runs from a value (task 4261846f): a config value the
 * line gives git (-c, clone -c), a variable git runs as a command
 * (GIT_PAGER and the rest), and an argument of a subcommand that runs a
 * command (rebase -x, submodule foreach and the rest). Each is checked as
 * a line the line runs; a value of that kind the check cannot read is
 * refused (gitCallRefusal, gitVariableRefusal). Config git reads from a
 * file is not read, as a script file is not.
 */

import { expandVariables } from "./safety-policy-expansion.ts";
import {
  parseCommands,
  type Payload,
  type ShellWord,
  type Variable,
  type Variables,
} from "./safety-policy-shell.ts";
import { GIT_GLOBAL_VALUE_OPTIONS } from "./safety-policy-unlisted.ts";

/** The config keys whose value git runs as a command, by section and by
 *  the last part of the key, both lowercased (git reads them without case).
 *  "*": every key of the section. The subsection is not read. */
const COMMAND_KEYS: Record<string, readonly string[] | "*"> = {
  core: [
    "pager",
    "editor",
    "sshcommand",
    "fsmonitor",
    "askpass",
    "gitproxy",
    "alternaterefscommand",
  ],
  pager: "*",
  alias: "*",
  sequence: ["editor"],
  diff: ["external", "command", "textconv"],
  filter: ["clean", "smudge", "process"],
  merge: ["driver"],
  mergetool: ["cmd", "path"],
  difftool: ["cmd", "path"],
  gpg: ["program", "defaultkeycommand"],
  credential: ["helper"],
  sendemail: ["sendmailcmd", "tocmd", "cccmd", "headercmd", "smtpserver"],
  imap: ["tunnel"],
  interactive: ["difffilter"],
  tar: ["command"],
  remote: ["uploadpack", "receivepack"],
  browser: ["cmd", "path"],
  man: ["cmd", "path"],
  guitool: ["cmd"],
  uploadpack: ["packobjectshook"],
  submodule: ["update"],
  trailer: ["command", "cmd"],
};

/** Variables whose value git runs as a command, with git's fallbacks. */
export const GIT_COMMAND_VARIABLES = [
  "GIT_PAGER",
  "PAGER",
  "GIT_EDITOR",
  "EDITOR",
  "VISUAL",
  "GIT_SEQUENCE_EDITOR",
  "GIT_EXTERNAL_DIFF",
  "GIT_SSH_COMMAND",
  "GIT_SSH",
  "GIT_ASKPASS",
  "SSH_ASKPASS",
  "GIT_PROXY_COMMAND",
];

type Key = { section: string; name: string; sub: string };

function splitKey(key: string): Key {
  const parts = key.split(".");
  return {
    section: parts[0].toLowerCase(),
    name: parts.length > 1 ? parts[parts.length - 1].toLowerCase() : "",
    sub: parts.slice(1, -1).join("."),
  };
}

function commandKey(key: string): boolean {
  const { section, name } = splitKey(key);
  if (!name || !Object.hasOwn(COMMAND_KEYS, section)) return false;
  const names = COMMAND_KEYS[section];
  return names === "*" || names.includes(name);
}

/** A key that lets git run an ext:: URL as a command (ext is off by
 *  default), with the value set: protocol.allow or protocol.ext.allow
 *  other than never (protocol.allow applies to ext when protocol.ext.allow
 *  is not set). */
function extKey(key: string, value: string | null): boolean {
  const { section, name, sub } = splitKey(key);
  if (section !== "protocol" || name !== "allow") return false;
  if (sub !== "" && sub !== "ext") return false;
  return value === null || value.toLowerCase() !== "never";
}

/** A key the check refuses when it cannot read the value or the form. */
function runningKey(key: string, value: string | null = null): boolean {
  return commandKey(key) || extKey(key, value);
}

/** The lines git runs for a config key's value, given the words after the
 *  subcommand (an alias gets them when the line calls it). */
function configLines(
  key: string,
  value: string,
  subcommand: ShellWord | undefined,
  rest: ShellWord[],
): string[] {
  if (!commandKey(key) || value === "") return [];
  const { section, name } = splitKey(key);
  const words = rest.map((word) => word.raw ?? word.text);
  if (section === "alias") {
    const alias = key.slice(key.indexOf(".") + 1).toLowerCase();
    const called = subcommand?.text.toLowerCase() === alias;
    const after = called ? words : [];
    if (value.startsWith("!")) return [[value.slice(1), ...after].join(" ")];
    return [["git", value, ...after].join(" ")];
  }
  if (section === "credential" && name === "helper") {
    if (value.startsWith("!")) return [value.slice(1)];
    if (value.startsWith("/")) return [value];
    return [`git credential-${value}`];
  }
  if (section === "submodule")
    return value.startsWith("!") ? [value.slice(1)] : [];
  return [value];
}

/** A word's key and value, split at the first =. */
function keyValue(text: string): { key: string; value: string | null } {
  const eq = text.indexOf("=");
  return eq === -1
    ? { key: text, value: null }
    : { key: text.slice(0, eq), value: text.slice(eq + 1) };
}

/** Whether a word has a reference or command output before offset end. */
function dynamicBefore(word: ShellWord, end: number): boolean {
  return (
    (word.refs ?? []).some((ref) => ref.at < end) ||
    (word.outputAt ?? []).some((output) => output.at < end)
  );
}

function hasExpansion(word: ShellWord): boolean {
  return Boolean(word.refs?.length || word.outputAt?.length);
}

// A long option with a value, written as literal text up to the =: it
// cannot be -c, whatever its value.
const LONG_WITH_VALUE = /^--[A-Za-z][\w-]*=/;

type GitLayout = {
  /** Each -c value (index of the word), and each --config-env value
   *  (index of the word, offset of its key in the word). */
  configs: number[];
  configEnv: { at: number; start: number }[];
  /** Words before the subcommand that may be any option. */
  unknown: number[];
  subcommand: number;
};

/** git's words before the subcommand, as git reads them. */
function gitLayout(args: ShellWord[]): GitLayout {
  const layout: GitLayout = {
    configs: [],
    configEnv: [],
    unknown: [],
    subcommand: args.length,
  };
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (word.redirect) continue;
    if (GIT_GLOBAL_VALUE_OPTIONS.includes(word.text) && !hasExpansion(word)) {
      const value = args[i + 1];
      if (!value) continue;
      if (word.text === "-c") layout.configs.push(i + 1);
      if (word.text === "--config-env")
        layout.configEnv.push({ at: i + 1, start: 0 });
      i++;
      continue;
    }
    if (word.text.startsWith("--config-env=") && !dynamicBefore(word, 13)) {
      layout.configEnv.push({ at: i, start: 13 });
      continue;
    }
    if (hasExpansion(word)) {
      if (LONG_WITH_VALUE.test(word.text) && !dynamicBefore(word, 3)) {
        const eq = word.text.indexOf("=");
        if (!dynamicBefore(word, eq + 1)) continue;
      }
      // An unknown word may be -c, an option or the subcommand.
      layout.unknown.push(i);
      continue;
    }
    if (word.text.startsWith("-")) continue;
    layout.subcommand = i;
    break;
  }
  return layout;
}

type RunGrammar = {
  /** Long options whose value is a command line (a unique prefix counts). */
  long?: readonly string[];
  /** Short options whose value is a command line. */
  short?: string;
  /** Short options whose value, attached only, is a command line. */
  attached?: string;
  /** A verb after which every word is the command (submodule foreach,
   *  bisect run). */
  verb?: string;
  /** Options of that verb before its command. */
  verbFlags?: readonly string[];
};

/** The git subcommands with arguments that are command lines. */
const RUN_ARGUMENTS: Record<string, RunGrammar> = {
  rebase: { long: ["--exec"], short: "x" },
  difftool: { long: ["--extcmd"], short: "x" },
  grep: { long: [], attached: "O" },
  "filter-branch": {
    long: [
      "--env-filter",
      "--tree-filter",
      "--index-filter",
      "--parent-filter",
      "--msg-filter",
      "--commit-filter",
      "--tag-name-filter",
    ],
  },
  fetch: { long: ["--upload-pack"] },
  pull: { long: ["--upload-pack"] },
  clone: { long: ["--upload-pack"], short: "u" },
  "ls-remote": { long: ["--upload-pack"], short: "u" },
  push: { long: ["--receive-pack", "--exec"] },
  "fetch-pack": { long: ["--upload-pack", "--exec"] },
  "send-pack": { long: ["--receive-pack", "--exec"] },
  archive: { long: ["--exec"] },
  "send-email": {
    long: [
      "--to-cmd",
      "--cc-cmd",
      "--header-cmd",
      "--sendmail-cmd",
      "--smtp-server",
    ],
  },
  submodule: { verb: "foreach", verbFlags: ["--recursive", "-q", "--quiet"] },
  bisect: { verb: "run" },
};

/** grep's long option whose value, after = only, is the pager. */
const GREP_PAGER = "--open-files-in-pager";

/** A long option word (`--name` or `--name=value`) read as one of names:
 *  the word's name is a prefix of it, as parse-options reads it. */
function longOption(
  text: string,
  names: readonly string[],
): { value: string | null } | null {
  if (!text.startsWith("--") || text === "--") return null;
  const eq = text.indexOf("=");
  const name = eq === -1 ? text : text.slice(0, eq);
  if (!names.some((full) => full.startsWith(name))) return null;
  return { value: eq === -1 ? null : text.slice(eq + 1) };
}

/** A word list as the command line it is: one word is a line, more are
 *  joined as written. */
function joined(words: ShellWord[]): string {
  if (words.length === 1) return words[0].text;
  return words.map((word) => word.raw ?? word.text).join(" ");
}

/** The command lines a subcommand's own arguments give. */
function argumentPayloads(
  name: string,
  args: ShellWord[],
  from: number,
): Payload[] {
  if (!Object.hasOwn(RUN_ARGUMENTS, name)) return [];
  const grammar = RUN_ARGUMENTS[name];
  const payloads: Payload[] = [];
  const plain: number[] = [];
  for (let i = from; i < args.length; i++) if (!args[i].redirect) plain.push(i);
  for (let p = 0; p < plain.length; p++) {
    const i = plain[p];
    const text = args[i].text;
    if (text === "--") break;
    if (grammar.verb) {
      if (text.startsWith("-")) continue;
      if (text !== grammar.verb) break;
      let start = p + 1;
      while (
        start < plain.length &&
        grammar.verbFlags?.includes(args[plain[start]].text)
      )
        start++;
      const words = plain.slice(start).map((k) => args[k]);
      if (words.length)
        payloads.push({ text: joined(words), at: plain.slice(start) });
      break;
    }
    if (name === "grep") {
      const pager = longOption(text, [GREP_PAGER]);
      if (pager?.value) payloads.push({ text: pager.value, at: [i] });
    }
    const long = grammar.long ? longOption(text, grammar.long) : null;
    if (long) {
      if (long.value !== null) payloads.push({ text: long.value, at: [i] });
      else if (p + 1 < plain.length) {
        payloads.push({ text: args[plain[p + 1]].text, at: [plain[p + 1]] });
        p++;
      }
      continue;
    }
    if (!/^-[^-]/.test(text)) continue;
    for (let k = 1; k < text.length; k++) {
      const letter = text[k];
      const rest = text.slice(k + 1);
      if (grammar.attached?.includes(letter)) {
        if (rest) payloads.push({ text: rest, at: [i] });
        break;
      }
      if (!grammar.short?.includes(letter)) continue;
      if (rest) payloads.push({ text: rest, at: [i] });
      else if (p + 1 < plain.length) {
        payloads.push({ text: args[plain[p + 1]].text, at: [plain[p + 1]] });
        p++;
      }
      break;
    }
  }
  return payloads;
}

/** clone -c KEY=VALUE, --config KEY=VALUE and --config=KEY=VALUE: the
 *  words that hold each setting. */
function cloneConfigs(
  args: ShellWord[],
  from: number,
): { at: number; text: string }[] {
  const out: { at: number; text: string }[] = [];
  for (let i = from; i < args.length; i++) {
    const word = args[i];
    if (word.redirect) continue;
    if (word.text === "--") break;
    // --c is already --config: no other clone option starts with c.
    const long = longOption(word.text, ["--config"]);
    if (long) {
      if (long.value !== null) out.push({ at: i, text: long.value });
      else if (args[i + 1]) {
        out.push({ at: i + 1, text: args[i + 1].text });
        i++;
      }
      continue;
    }
    const short = /^-([A-Za-z]*?)c(.*)$/.exec(word.text);
    if (!short || word.text.startsWith("--")) continue;
    // A short option before c that takes a value holds the rest.
    if (/[obuj]/.test(short[1])) continue;
    if (short[2]) out.push({ at: i, text: short[2] });
    else if (args[i + 1]) {
      out.push({ at: i + 1, text: args[i + 1].text });
      i++;
    }
  }
  return out;
}

/** Every setting a git call gives on its words: global -c values and
 *  clone's -c and --config. */
function callSettings(
  args: ShellWord[],
  layout: GitLayout,
): { at: number; word: ShellWord; text: string }[] {
  const settings = layout.configs.map((at) => ({
    at,
    word: args[at],
    text: args[at].text,
  }));
  if (args[layout.subcommand]?.text === "clone")
    for (const { at, text } of cloneConfigs(args, layout.subcommand + 1))
      settings.push({ at, word: args[at], text });
  return settings;
}

/**
 * The command lines a git call runs from its own words (task 4261846f):
 * the value of each -c (and clone -c) key that runs a command, with an
 * alias's words after it, and each subcommand argument that is a command
 * line (RUN_ARGUMENTS).
 */
export function gitPayloads(
  args: ShellWord[],
  variables?: Variables,
): Payload[] {
  const layout = gitLayout(args);
  const subcommand = args[layout.subcommand];
  const rest = args
    .slice(layout.subcommand + 1)
    .filter((word) => !word.redirect);
  const payloads: Payload[] = [];
  for (const setting of callSettings(args, layout)) {
    const { key, value } = keyValue(setting.text);
    // A value the check cannot read is refused (gitCallRefusal); as a line
    // it would get a reason that does not name the key.
    if (value === null || (variables && unread(setting.word, variables)))
      continue;
    for (const text of configLines(key, value, subcommand, rest))
      payloads.push({ text, at: [setting.at] });
  }
  if (subcommand)
    payloads.push(
      ...argumentPayloads(subcommand.text, args, layout.subcommand + 1),
    );
  return payloads;
}

/** The command lines the line's variables give git (GIT_COMMAND_VARIABLES):
 *  each known value, as a line. */
export function gitVariablePayloads(variables: Variables): string[] {
  const texts: string[] = [];
  for (const name of GIT_COMMAND_VARIABLES)
    for (const value of variables.get(name)?.values ?? [])
      if (value.text && !texts.includes(value.text)) texts.push(value.text);
  return texts;
}

/** Whether a word's expansion is a value the check cannot read. */
function unread(word: ShellWord, variables: Variables): boolean {
  if (word.outputAt?.length) return true;
  if (!word.refs?.length) return false;
  const expansion = expandVariables(word, variables);
  return expansion.unknown || expansion.unresolvable || !expansion.expanded;
}

/** Whether a variable's value holds a reference or command output the
 *  check cannot read: git or the shell would expand it. */
function valueUnread(text: string, variables: Variables): boolean {
  if (!/[$`]/.test(text)) return false;
  return parseCommands(text).some((words) =>
    words.some((word) => unread(word, variables)),
  );
}

const UNREAD_KEY =
  "Isomux could not read which git setting a -c word sets, and a setting " +
  "such as core.pager can run a command. Write the setting name as literal " +
  "text, such as git -c core.pager=less.";

const UNREAD_OPTION =
  "Isomux could not read a word before the git subcommand. It may be -c " +
  "with a setting that runs a command, such as core.pager. Write the " +
  "options before the subcommand as literal text.";

function unreadValue(name: string): string {
  return (
    `Isomux could not read the value of ${name}, and git can run a command ` +
    `from it. Set ${name} to literal text on the same command.`
  );
}

function unreadForm(key: string, form: string): string {
  return (
    `Isomux does not read git settings from ${form}, and ${key} can make ` +
    `git run a command. Pass it as git -c ${key}=VALUE with literal text.`
  );
}

function extAllowed(name: string): string {
  return (
    `${name} lets git run the command in an ext:: URL, which Isomux does ` +
    `not check. Use an https, ssh or file URL and leave ext off.`
  );
}

/** The reason a git call gives a setting the check cannot read, or null:
 *  a key or value of a running key that is not literal, a word before the
 *  subcommand the line does not resolve, --config-env with a running key,
 *  or a setting that turns ext:: on. */
export function gitCallRefusal(
  args: ShellWord[],
  variables: Variables,
): string | null {
  const layout = gitLayout(args);
  for (const at of layout.unknown)
    if (unread(args[at], variables)) return UNREAD_OPTION;
  for (const { word, text } of callSettings(args, layout)) {
    // The setting is the end of its word (--config=KEY=VALUE, -cKEY=VALUE).
    const start = word.text.length - text.length;
    const eq = text.indexOf("=");
    if (dynamicBefore(word, start + (eq === -1 ? text.length : eq + 1))) {
      if (unread(word, variables)) return UNREAD_KEY;
      continue;
    }
    const { key, value } = keyValue(text);
    if (!runningKey(key)) continue;
    if (unread(word, variables)) return unreadValue(key);
    if (!hasExpansion(word) && extKey(key, value))
      return extAllowed(value === null ? key : `${key}=${value}`);
  }
  for (const { at, start } of layout.configEnv) {
    const word = args[at];
    const eq = word.text.indexOf("=", start);
    const end = eq === -1 ? word.text.length : eq;
    if (dynamicBefore(word, end + 1)) {
      if (unread(word, variables)) return UNREAD_KEY;
      continue;
    }
    const key = word.text.slice(start, end);
    if (runningKey(key)) return unreadForm(key, "--config-env");
  }
  return null;
}

const CONFIG_KEY = /^GIT_CONFIG_KEY_\d+$/;

/** The reason the line's variables give git a command the check cannot
 *  read, or null: a GIT_COMMAND_VARIABLES value that is not known, a
 *  GIT_CONFIG_KEY_n that names a running key or is not known,
 *  GIT_CONFIG_PARAMETERS, or GIT_ALLOW_PROTOCOL with ext. */
export function gitVariableRefusal(variables: Variables): string | null {
  const unknown = (name: string) => {
    const variable = variables.get(name);
    return Boolean(
      variable &&
      (variable.unresolvable ||
        variable.opaque ||
        variable.values.some((value) => valueUnread(value.text, variables))),
    );
  };
  for (const name of GIT_COMMAND_VARIABLES)
    if (unknown(name)) return unreadValue(name);
  for (const [name, variable] of variables) {
    if (!CONFIG_KEY.test(name)) continue;
    if (unknown(name)) return unreadValue(name);
    for (const value of variable.values)
      if (runningKey(value.text))
        return unreadForm(value.text, "GIT_CONFIG_KEY_<n>");
  }
  if (variables.has("GIT_CONFIG_PARAMETERS"))
    return (
      "Isomux does not read git settings from GIT_CONFIG_PARAMETERS, and a " +
      "setting can make git run a command. Pass each setting as git -c " +
      "KEY=VALUE."
    );
  const allow = variables.get("GIT_ALLOW_PROTOCOL");
  if (allow) {
    if (unknown("GIT_ALLOW_PROTOCOL")) return unreadValue("GIT_ALLOW_PROTOCOL");
    if (allow.values.some((value) => value.text.split(":").includes("ext")))
      return extAllowed("GIT_ALLOW_PROTOCOL");
  }
  return null;
}

// env's options that take the next word as a value.
const ENV_VALUE_OPTIONS = [
  "-u",
  "--unset",
  "-C",
  "--chdir",
  "-S",
  "--split-string",
];
const ASSIGNMENT_WORD = /^([A-Za-z_][A-Za-z0-9_]*)=/;

/** The names env sets for the command it runs, as variables: a value
 *  with a reference or command output the line cannot resolve is
 *  unresolvable. A find or xargs run is no line of its own, so its env
 *  words are read here (gitVariablePayloads, gitVariableRefusal). */
export function envVariables(
  args: ShellWord[],
  variables?: Variables,
): Variables {
  const out: Variables = new Map<string, Variable>();
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (word.redirect) continue;
    if (ENV_VALUE_OPTIONS.includes(word.text)) {
      i++;
      continue;
    }
    if (word.text.startsWith("-")) continue;
    const match = ASSIGNMENT_WORD.exec(word.text);
    if (!match) break;
    out.set(match[1], {
      values: [{ text: word.text.slice(match[0].length), raws: [] }],
      state: false,
      unresolvable: Boolean(variables && unread(word, variables)),
    });
  }
  return out;
}
