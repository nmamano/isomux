/**
 * Code a shell line runs from text: eval, trap, source and `-c` payloads,
 * mapfile callbacks, prompts, history, aliases and find -exec runs, and the
 * commands and variables of a whole line.
 */

import { AWK_COMMANDS, SHELL_COMMANDS, WRAPPERS } from "./shell-wrappers.ts";
import {
  builtinOptions,
  commandCandidates,
  declarationOptions,
  type EffectiveCommand,
  extractSubstitutions,
  type FindBudget,
  type LinePayloads,
  maskBracedReferences,
  memo,
  memoized,
  nestedReferences,
  parseCommands,
  type Payload,
  pipedText,
  PROMPT_REFERENCE,
  referenceAt,
  type ShellSyntax,
  type ShellWord,
  stripHeredocBodies,
  trapPayload,
  type Variables,
  wrapperParse,
} from "./safety-policy-shell.ts";
import {
  childVariables,
  collectVariables,
  DECLARATION_BUILTINS,
  expandVariables,
  spendPayload,
  VARIABLE_VALUE_CAP,
} from "./safety-policy-expansion.ts";
import {
  awkPayloads,
  findExpression,
  perlOpens,
  quotedThroughout,
} from "./safety-policy-programs.ts";

/** A short-option cluster carrying `c`, e.g. `-c`, `-lc`, `-ec`. */
const SHELL_COMMAND_FLAG = /^-[A-Za-z]*c[A-Za-z]*$/;

/**
 * Shells that read their options as POSIX sh does: options up to the first
 * operand, `-c` (or `+c`) a flag that makes that operand the command line.
 * CHECKED_SHELLS were run with each shape in the task 2ecda2ce tests; for
 * the rest the hook also keeps the older reading (the word after -c).
 */
export const CHECKED_SHELLS = ["bash", "rbash", "sh", "dash", "ash"];
export const POSIX_SHELLS = [
  ...CHECKED_SHELLS,
  "zsh",
  "ksh",
  "mksh",
  "yash",
  "posh",
];

/** How a POSIX shell reads its words (shellInvocation). */
export type ShellInvocation = {
  /** A cluster held c: the first operand is the command line. */
  command: boolean;
  /** A cluster held s: the script is stdin and every operand is data. */
  stdin: boolean;
  /** The first operand, or -1. Without -c or -s, the script file. */
  first: number;
  /** `--`, a lone `-` or a lone `+` came before it: it cannot be an option. */
  ended: boolean;
};

/**
 * A POSIX shell's words as written, read as bash, dash and ash read them:
 * options run up to the first operand, `--`, a lone `-` or a lone `+`; a
 * short cluster starts with - or +, and each o and O in it takes the next
 * word. bash's --rcfile and --init-file take the next word (rcValue);
 * busybox ash skips every --word and takes none.
 */
export function shellInvocation(
  args: ShellWord[],
  rcValue = true,
): ShellInvocation {
  const call: ShellInvocation = {
    command: false,
    stdin: false,
    first: -1,
    ended: false,
  };
  let values = 0;
  for (let i = 0; i < args.length; i++) {
    const text = args[i].text;
    if (args[i].redirect) continue;
    if (values > 0) {
      values--;
      continue;
    }
    if (!call.ended && (text === "--" || text === "-" || text === "+")) {
      call.ended = true;
      continue;
    }
    if (!call.ended && /^[-+]./.test(text)) {
      if (text === "--rcfile" || text === "--init-file")
        values = rcValue ? 1 : 0;
      else if (!text.startsWith("--"))
        for (const letter of text.slice(1)) {
          if (letter === "c") call.command = true;
          else if (letter === "s") call.stdin = true;
          else if (letter === "o" || letter === "O") values++;
        }
      continue;
    }
    call.first = i;
    break;
  }
  return call;
}

/**
 * Each reading of a POSIX shell's words: one, or with --rcfile or
 * --init-file both bash's (it takes a value) and busybox ash's (it does
 * not). A check reads every one.
 */
export function shellInvocations(args: ShellWord[]): ShellInvocation[] {
  const bash = shellInvocation(args);
  if (!args.some((w) => w.text === "--rcfile" || w.text === "--init-file"))
    return [bash];
  const ash = shellInvocation(args, false);
  return sameReading(bash, ash) ? [bash] : [bash, ash];
}

function sameReading(a: ShellInvocation, b: ShellInvocation): boolean {
  return (
    a.first === b.first &&
    a.command === b.command &&
    a.stdin === b.stdin &&
    a.ended === b.ended
  );
}

/** A word with no expansion: bash passes it as written. */
export function literal(word: ShellWord): boolean {
  return !word.dynamic && !word.refs?.length && !word.outputAt?.length;
}

/**
 * True when no expansion can make the first operand of a POSIX shell an
 * option, so the words after it keep their places: it is literal, comes
 * after `--` or `-`, or is the last word; or it is quoted throughout and
 * holds a literal / (bash, dash and ash refuse an option word with a / and
 * run nothing). An unknown first operand can be -c and turn the next word
 * into the command line.
 */
export function shellFirstOperandFixed(
  args: ShellWord[],
  call: ShellInvocation,
): boolean {
  if (call.first === -1) return true;
  const word = args[call.first];
  return (
    literal(word) ||
    call.ended ||
    args.slice(call.first + 1).every((after) => after.redirect) ||
    (quotedThroughout(word, 0) && maskBracedReferences(word).includes("/"))
  );
}

/**
 * The index of the first word a checked shell passes on as data ($0 or a
 * positional parameter, never an option, code or a write target) when no
 * expansion can move it: each word before the first operand is literal and
 * the first operand is fixed (shellFirstOperandFixed). Otherwise null.
 */
export function shellDataStart(name: string, args: ShellWord[]): number | null {
  if (!CHECKED_SHELLS.includes(name)) return null;
  // The readings must agree on which word is code and which is data.
  const calls = shellInvocations(args);
  if (calls.length > 1) return null;
  const call = calls[0];
  const end = call.first === -1 ? args.length : call.first;
  if (!args.slice(0, end).every((word) => word.redirect || literal(word)))
    return null;
  if (!shellFirstOperandFixed(args, call)) return null;
  if (call.first === -1) return args.length;
  return call.stdin && !call.command ? call.first : call.first + 1;
}

/**
 * The command lines a command runs through a shell (task e2daebfa), each
 * checked as the line itself is:
 * - a shell's `-c` argument (clustered flags too: `bash -lc '…'`), or with
 *   no `-c` and no script operand its stdin script: a here-string, a
 *   heredoc, or literal text piped from cat or echo (parseCommands);
 * - `eval`: its words, joined by spaces;
 * - `trap LINE SIGNAL…`;
 * - source or `.` of stdin or a process substitution (scriptPayloads);
 * - a wrapper's payload option (su -c, script -c, flock -c, env -S), sg's
 *   command and watch's words, joined;
 * - an awk program's literal command lines (system, print |, | getline);
 * - a perl -n loop operand that opens a command (`cmd|`, `|cmd`).
 */
export function commandPayloads(
  cmd: EffectiveCommand,
  variables?: Variables,
): Payload[] {
  const { args } = cmd;
  const plain = (index: number) => !args[index].redirect;
  if (cmd.name === "eval") {
    const at = args.map((_, i) => i).filter(plain);
    return [{ text: at.map((i) => args[i].text).join(" "), at }];
  }
  if (cmd.name === "trap") return trapPayload(args);
  // An openssl with no subcommand runs each line of its stdin as one
  // (LibreSSL; OpenSSL 3 prints its help).
  if (cmd.name === "openssl" && args.every((word) => word.redirect))
    return args.flatMap((word, i) =>
      word.redirect === "string"
        ? word.text
            .split("\n")
            .filter((line) => line.trim())
            .map((line) => ({ text: `openssl ${line}`, at: [i] }))
        : [],
    );
  if (cmd.name === "source" || cmd.name === ".") {
    const file = args.findIndex((word) => !word.redirect && word.text !== "--");
    return file === -1 ? [] : scriptPayloads(args, file, variables);
  }
  if (cmd.name === "mapfile" || cmd.name === "readarray")
    return mapfilePayloads(args, variables);
  if (cmd.name === "compgen" || cmd.name === "complete")
    return completionPayloads(cmd.name, args);
  if (SHELL_COMMANDS.includes(cmd.name))
    return shellCommandPayloads(cmd.name, args, variables);
  if (AWK_COMMANDS.includes(cmd.name)) return awkPayloads(args);
  if (cmd.name === "perl") return perlOpens(args).commands;
  const spec = WRAPPERS[cmd.name];
  if (!spec || !cmd.wrapper) return [];
  const parse = wrapperParse(cmd.name, args);
  const payloads: Payload[] = [];
  for (const option of parse.options) {
    if (!spec.payload?.includes(option.name) || !option.value) continue;
    let text = option.value.text;
    // env -S splits its value into words that come before the rest.
    if (cmd.name === "env" && parse.starts.length)
      text = [text, ...args.slice(parse.starts[0]).filter((w) => !w.redirect)]
        .map((w) => (typeof w === "string" ? w : w.text))
        .join(" ");
    payloads.push({ text, at: [option.at] });
  }
  const operands = parse.operands.filter((w) => w.text !== "-");
  if (cmd.name === "sg" && operands.length >= 2)
    payloads.push({ text: operands[1].text, at: [args.indexOf(operands[1])] });
  if (cmd.name === "watch" && operands.length)
    payloads.push({
      text: operands.map((w) => w.text).join(" "),
      at: operands.map((w) => args.indexOf(w)),
    });
  return payloads;
}

// A word that stands for a value the hook does not know: a write target
// through it fails closed.
const UNKNOWN_WORD = '"$(:)"';
// Past this many stdin lines, the line a callback gets is unknown.
const CALLBACK_LINE_CAP = 32;

/** A single-quoted shell word for text. */
function singleQuoted(text: string): string {
  return `'${text.replaceAll("'", "'\\''")}'`;
}

/**
 * `mapfile -C CALLBACK` runs CALLBACK with the index and the line read
 * appended. The line comes from a here-string or heredoc when the command
 * has one; otherwise it is unknown.
 */
function mapfilePayloads(args: ShellWord[], variables?: Variables): Payload[] {
  const { options } = builtinOptions(args, "dnOsuCc");
  const lines: string[] = [];
  for (const word of args) {
    if (word.redirect !== "string") continue;
    if (word.refs?.length || word.outputAt?.length || !word.quoted) {
      lines.push(...hereStringLines(word, variables));
      continue;
    }
    // An unquoted heredoc expands its body: a line with $ or ` is unknown.
    for (const line of word.text.replace(/\n$/, "").split("\n"))
      lines.push(/[$`]/.test(line) ? UNKNOWN_WORD : singleQuoted(line));
  }
  const appended =
    !lines.length || lines.length > CALLBACK_LINE_CAP ? [UNKNOWN_WORD] : lines;
  return options
    .filter((option) => option.letter === "C")
    .flatMap((option) =>
      appended.map((line) => ({
        text: `${option.text} 0 ${line}`,
        at: [option.at],
      })),
    );
}

/**
 * The lines a here-string with an expansion gives, as words: the word as
 * written while no value holds a newline, else each line of each value. A
 * value the hook does not know may hold one, so it adds an unknown word.
 */
function hereStringLines(word: ShellWord, variables?: Variables): string[] {
  const raw = word.raw ?? word.text;
  if (!word.refs?.length && !word.outputAt?.length) return [raw];
  if (!variables) return [raw];
  if (word.outputAt?.length) return [raw, UNKNOWN_WORD];
  const expansion = expandVariables(word, variables);
  if (expansion.unknown || expansion.unresolvable) return [raw, UNKNOWN_WORD];
  if (!expansion.results.some((result) => result.text.includes("\n")))
    return [raw];
  const lines = expansion.results.flatMap((result) =>
    result.text
      .split("\n")
      .map((line) =>
        line === "~"
          ? "~"
          : line.startsWith("~/")
            ? `~/${singleQuoted(line.slice(2))}`
            : singleQuoted(line),
      ),
  );
  return lines;
}

/**
 * compgen and complete: `-C COMMAND` runs COMMAND (compgen appends its own
 * name and the word), and the `-W` word list is expanded, so its command
 * substitutions run.
 */
function completionPayloads(name: string, args: ShellWord[]): Payload[] {
  const { options, operands } = builtinOptions(args, "ACFGPSVWXo");
  const word = operands.at(-1);
  const appended =
    name === "compgen"
      ? ` compgen${word === undefined ? "" : ` ${args[word].raw ?? args[word].text}`}`
      : "";
  const payloads: Payload[] = [];
  for (const option of options) {
    if (option.letter === "C")
      payloads.push({ text: option.text + appended, at: [option.at] });
    else if (option.letter === "W") {
      const text = extractSubstitutions(option.text);
      if (text) payloads.push({ text, at: [option.at] });
    }
  }
  return payloads;
}

// Names whose value bash expands as a prompt string, and PROMPT_COMMAND,
// whose value is a command line.
const PROMPT_NAMES = ["PS0", "PS1", "PS2", "PS3", "PS4"];
const PROMPT_COMMAND = "PROMPT_COMMAND";

/**
 * A prompt string as bash decodes it before expanding it: a backslash and
 * three octal digits become that character. The other escapes stay.
 */
function decodePrompt(text: string): string {
  return text.replace(/\\(\\|[0-7]{3})/g, (match, escape: string) =>
    escape === "\\" ? match : String.fromCharCode(parseInt(escape, 8) & 0xff),
  );
}

/** The command lines a prompt string runs when bash expands it. */
function promptLines(text: string): string {
  return extractSubstitutions(decodePrompt(text));
}

/**
 * The command lines a line runs through a value (task ad3a7541): the
 * expansions in a value it gives PS0-PS4, the value it gives
 * PROMPT_COMMAND, the expansions in a value a ${NAME@P} reference reads,
 * and each word list with its aliases replaced by their values. unknown:
 * such a value the hook cannot read.
 */
export function linePayloads(line: string): LinePayloads {
  if (memo)
    return memoized(memo.linePayloads, line, () => uncachedLinePayloads(line));
  return uncachedLinePayloads(line);
}

function uncachedLinePayloads(line: string): LinePayloads {
  const stripped = stripHeredocBodies(line);
  const lists = parseCommands(stripped);
  const variables = lineVariables(stripped);
  const texts: string[] = [];
  let unknown =
    variables.unreadNames === true ||
    dynamicNameSetter(stripped, lists) ||
    historyRuns(line, stripped, lists);
  const add = (text: string) => {
    if (text && !texts.includes(text)) texts.push(text);
  };
  for (const name of [...PROMPT_NAMES, PROMPT_COMMAND]) {
    const variable = variables.get(name);
    if (!variable) continue;
    if (variable.unresolvable || variable.opaque) unknown = true;
    for (const value of variable.values)
      add(name === PROMPT_COMMAND ? value.text : promptLines(value.text));
  }
  for (const words of lists)
    for (const word of words)
      for (const ref of word.refs ?? [])
        for (const reference of promptReferences(
          referenceAt(word.text, ref.at) ?? "",
        )) {
          const match = PROMPT_REFERENCE.exec(reference)!;
          const variable = variables.get(match[2]);
          if (
            match[1] ||
            !/^[A-Za-z_]/.test(match[2]) ||
            !variable ||
            variable.opaque ||
            variable.evalTouched ||
            variable.unresolvable ||
            variable.state
          ) {
            unknown = true;
            continue;
          }
          for (const value of variable.values) add(promptLines(value.text));
        }
  for (const payload of variables.arithmeticPayloads ?? []) add(payload);
  const aliases = new Map<string, string[]>();
  if (collectAliases(stripped, variables, aliases, 0)) unknown = true;
  if (aliases.size)
    for (const words of withNamesExpanded(stripped, lists)) {
      const variants = aliasVariants(words, aliases);
      if (variants === null) unknown = true;
      else variants.forEach(add);
    }
  return { texts, unknown };
}

/** The ${NAME@P} references in text, also those nested in another
 *  reference's operator word. */
function promptReferences(text: string): string[] {
  return nestedReferences(text).filter((ref) => PROMPT_REFERENCE.test(ref));
}

/**
 * True when the line holds a setter whose target name the hook cannot
 * read: it may set a prompt name or a name a ${NAME@P} reads. A nameref
 * (declare -n) counts too.
 */
function dynamicNameSetter(line: string, lists: ShellWord[][]): boolean {
  const dynamic = (word: ShellWord | undefined) =>
    Boolean(word && (word.refs?.length || word.outputAt?.length));
  const nameDynamic = (word: ShellWord) => {
    const eq = word.text.indexOf("=");
    const end = eq === -1 ? word.text.length : eq;
    return (
      (word.refs ?? []).some((ref) => ref.at < end) ||
      (word.outputAt ?? []).some((output) => output.at < end)
    );
  };
  for (const words of withNamesExpanded(line, lists))
    for (const candidate of commandCandidates(words)) {
      const args = candidate.args.filter((word) => !word.redirect);
      switch (candidate.name) {
        case "read": {
          const { options, operands } = builtinOptions(args, "adeinNptu");
          if (
            operands.some((i) => dynamic(args[i])) ||
            options.some((o) => o.letter === "a" && dynamic(args[o.at]))
          )
            return true;
          break;
        }
        case "mapfile":
        case "readarray": {
          const { operands } = builtinOptions(args, "dnOsuCc");
          if (operands.some((i) => dynamic(args[i]))) return true;
          break;
        }
        case "getopts":
          if (dynamic(args[1])) return true;
          break;
        case "printf":
        case "wait": {
          const letter = candidate.name === "printf" ? "v" : "p";
          const { options } = builtinOptions(args, letter);
          if (options.some((o) => o.letter === letter && dynamic(args[o.at])))
            return true;
          break;
        }
        default:
          if (!DECLARATION_BUILTINS.includes(candidate.name)) break;
          // -p prints and -f/-F name functions: no name is set. Options come
          // before the first operand.
          if (declarationOptions(args).some((word) => /[pfF]/.test(word)))
            break;
          if (
            candidate.name !== "export" &&
            candidate.name !== "readonly" &&
            args.some((word) => /^-[A-Za-z]*n/.test(word.text))
          )
            return true;
          if (
            args.some((word) => !word.text.startsWith("-") && nameDynamic(word))
          )
            return true;
      }
    }
  return false;
}

// A history event bash expands while history expansion is on: a ! and a
// character other than a blank, =, ( or a closing " (bash's own
// exceptions), or ^ at the start of a line (^old^new^).
const HISTORY_EVENT = /![^\s=("]|^[ \t]*\^/m;
// An assignment that may turn history expansion on in a shell it starts.
const HISTORY_ENVIRONMENT = /(?:^|[^\w$])(?:SHELLOPTS|BASH_ENV)\+?=/;

/**
 * True when the line may run text from the shell history, which the hook
 * does not model (task 00553c4f): an fc that does more than list (fc -e
 * runs the edited text, so even a harmless editor can write any line), or
 * a history event in text whose shell may have history expansion on (-i,
 * -H, set -H, shopt -o, SHELLOPTS or BASH_ENV).
 */
function historyRuns(
  line: string,
  stripped: string,
  lists: ShellWord[][],
): boolean {
  const dynamic = (word: ShellWord) =>
    Boolean(word.dynamic || word.refs?.length || word.outputAt?.length);
  let turnsOn = HISTORY_ENVIRONMENT.test(line);
  const scripts: string[] = [];
  for (const words of withNamesExpanded(stripped, lists))
    for (const candidate of commandCandidates(words)) {
      const args = candidate.args.filter((word) => !word.redirect);
      const texts = args.map((word) => word.text);
      if (candidate.name === "fc" && !fcOnlyLists(args)) return true;
      // Options end at `--` or the first word that is not one; a word the
      // hook cannot read before that may be any option.
      const end = args.findIndex(
        (word) =>
          word.text === "--" || (!dynamic(word) && !/^[-+]/.test(word.text)),
      );
      const options = end === -1 ? args : args.slice(0, end);
      if (
        (candidate.name === "set" &&
          (options.some(dynamic) ||
            texts.some((text) => /^-[A-Za-z]*H/.test(text)))) ||
        ((candidate.name === "set" || candidate.name === "shopt") &&
          texts.includes("histexpand")) ||
        (candidate.name === "shopt" &&
          args.some(dynamic) &&
          texts.some((text) => /^-[A-Za-z]*o/.test(text)))
      )
        turnsOn = true;
      if (
        SHELL_COMMANDS.includes(candidate.name) &&
        (texts.includes("histexpand") ||
          texts.some((text) => /^-[A-Za-z]*[iH]/.test(text)))
      )
        for (const payload of shellCommandPayloads(
          candidate.name,
          candidate.args,
        ))
          scripts.push(payload.text);
    }
  if (turnsOn) scripts.push(line);
  // histchars sets other event characters, also from the environment.
  if (scripts.length && line.includes("histchars")) return true;
  return scripts.some((text) => HISTORY_EVENT.test(text));
}

/**
 * True when fc only lists: every option word before the first operand or
 * `--` holds only l, n and r, and one holds l. -s and -e run text, also
 * with -l. A word the hook cannot read may be an option.
 */
function fcOnlyLists(args: ShellWord[]): boolean {
  let lists = false;
  for (const word of args) {
    if (word.dynamic || word.refs?.length || word.outputAt?.length)
      return false;
    if (word.text === "--" || !/^-./.test(word.text) || /^-\d/.test(word.text))
      break;
    if (!/^-[lnr]+$/.test(word.text)) return false;
    if (word.text.includes("l")) lists = true;
  }
  return lists;
}

/**
 * The aliases a line defines, and those of its literal eval payloads, into
 * aliases. Returns true when a definition's name or value is unknown.
 */
function collectAliases(
  line: string,
  variables: Variables,
  aliases: Map<string, string[]>,
  depth: number,
): boolean {
  let unknown = false;
  for (const words of withNamesExpanded(line, parseCommands(line)))
    for (const candidate of commandCandidates(words)) {
      const args = candidate.args.filter((word) => !word.redirect);
      if (candidate.name === "eval" && depth < 4) {
        if (args.some((word) => word.dynamic)) continue;
        const payload = stripHeredocBodies(args.map((w) => w.text).join(" "));
        if (collectAliases(payload, lineVariables(payload), aliases, depth + 1))
          unknown = true;
        continue;
      }
      if (candidate.name !== "alias") continue;
      for (const word of args) {
        if (word.text.startsWith("-")) continue;
        const eq = word.text.indexOf("=");
        if (eq === -1) continue;
        if (word.outputAt?.length || (word.refs ?? []).some((r) => r.at < eq)) {
          unknown = true;
          continue;
        }
        let values = [word.text.slice(eq + 1)];
        if (word.refs?.length) {
          const expansion = expandVariables(word, variables);
          if (
            expansion.unknown ||
            expansion.unresolvable ||
            expansion.results.some((result) => result.text.includes("$"))
          ) {
            unknown = true;
            continue;
          }
          values = expansion.results.map((result) =>
            result.text.slice(result.text.indexOf("=") + 1),
          );
        }
        const name = word.text.slice(0, eq);
        const known = aliases.get(name) ?? [];
        for (const value of values)
          if (!known.includes(value)) known.push(value);
        aliases.set(name, known);
      }
    }
  return unknown;
}

// A word an alias value may hold in command position: no quotes, no
// expansions, between blanks or operators.
const ALIAS_WORD = /(^|[\s;&|(){}!])([^\s;&|(){}<>'"`$\\]+)(?=$|[\s;&|()<>])/g;

/** An alias value with the aliases in it replaced, each name once. */
function expandAliasValue(
  value: string,
  aliases: Map<string, string[]>,
  seen: Set<string>,
): string[] {
  let results = [""];
  let last = 0;
  for (const match of value.matchAll(ALIAS_WORD)) {
    const name = match[2];
    if (!aliases.has(name) || seen.has(name)) continue;
    const start = match.index + match[1].length;
    const before = value.slice(last, start);
    const options = aliases
      .get(name)!
      .flatMap((inner) =>
        expandAliasValue(inner, aliases, new Set([...seen, name])),
      );
    results = results.flatMap((r) => options.map((o) => r + before + o));
    last = start + name.length;
    if (results.length > VARIABLE_VALUE_CAP) return results;
  }
  return results.map((r) => r + value.slice(last));
}

/**
 * The texts a word list runs when bash replaces its aliases: each unquoted
 * word that names an alias is replaced by the value (an over-read of where
 * bash looks for one). null: past VARIABLE_VALUE_CAP variants.
 */
function aliasVariants(
  words: ShellWord[],
  aliases: Map<string, string[]>,
): string[] | null {
  let variants = [""];
  let replaced = false;
  const operator = { string: "<<< ", input: "< ", output: "> " };
  for (const word of words) {
    // A redirect stays with the list: `alias b=bash` + `b <<< LINE`.
    const raw =
      (word.redirect ? operator[word.redirect] : "") + (word.raw ?? word.text);
    const options =
      !word.redirect &&
      !word.quoted &&
      (word.raw ?? word.text) === word.text &&
      aliases.has(word.text)
        ? expandAliasValue(word.text, aliases, new Set())
        : [raw];
    if (options.length !== 1 || options[0] !== raw) replaced = true;
    variants = variants.flatMap((v) =>
      options.map((o) => (v ? `${v} ${o}` : o)),
    );
    if (variants.length > VARIABLE_VALUE_CAP) return null;
  }
  return replaced ? variants : [];
}

/** A shell's `-c` lines, or with neither `-c` nor a script operand, its
 *  stdin script. A script operand can be stdin too (scriptPayloads). */
function shellCommandPayloads(
  name: string,
  args: ShellWord[],
  variables?: Variables,
): Payload[] {
  if (!POSIX_SHELLS.includes(name)) return legacyShellPayloads(args, variables);
  const payloads: Payload[] = [];
  const add = (found: Payload[]) => {
    for (const payload of found)
      if (
        !payloads.some(
          (p) => p.at[0] === payload.at[0] && p.text === payload.text,
        )
      )
        payloads.push(payload);
  };
  for (const call of shellInvocations(args)) {
    if (call.command) {
      if (call.first !== -1)
        add([{ text: args[call.first].text, at: [call.first] }]);
    } else if (!call.stdin && call.first !== -1)
      add(scriptPayloads(args, call.first, variables));
    else
      args.forEach((word, i) => {
        if (word.redirect === "string") add([{ text: word.text, at: [i] }]);
      });
  }
  // A shell whose option parse was not checked: read the line both ways.
  if (!CHECKED_SHELLS.includes(name)) add(legacyShellPayloads(args, variables));
  return payloads;
}

/**
 * The payloads of a shell read as fish, csh and tcsh take `-c`: the word
 * after a cluster that holds c. With no `-c`, the first operand is the
 * script file; `-s` and `-` read the script from stdin.
 */
function legacyShellPayloads(
  args: ShellWord[],
  variables?: Variables,
): Payload[] {
  const payloads: Payload[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i].text;
    if (args[i].redirect) continue;
    if (arg === "--") break;
    if (!SHELL_COMMAND_FLAG.test(arg)) continue;
    const payload = args[i + 1];
    if (payload) payloads.push({ text: payload.text, at: [i + 1] });
  }
  if (payloads.length) return payloads;
  // `-s` and `-` read the script from stdin and give the shell the rest as
  // arguments; any other operand is a script file, and stdin is its data.
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (word.redirect) continue;
    const text = word.text;
    if (text === "-" || /^-[A-Za-z]*s[A-Za-z]*$/.test(text)) break;
    if (text === "--") {
      const file = args.findIndex((w, k) => k > i && !w.redirect);
      if (file !== -1) return scriptPayloads(args, file, variables);
      break;
    }
    if (/^[-+]/.test(text)) {
      if (["-o", "+o", "-O", "+O", "--rcfile", "--init-file"].includes(text))
        i++;
      continue;
    }
    return scriptPayloads(args, i, variables);
  }
  args.forEach((word, i) => {
    if (word.redirect === "string") payloads.push({ text: word.text, at: [i] });
  });
  return payloads;
}

// A path that reads a descriptor of the shell. Any descriptor: the parser
// drops the number of `3<<<`, so each here-string may be the one read.
const DESCRIPTOR_PATH =
  /^\/dev\/(?:stdin|fd\/\d+)$|^\/proc\/(?:self|thread-self|\d+|\$\$)\/fd\/\d+$/;

/**
 * The script a script file operand (args[file]) of source, `.` or a shell
 * holds, when the line gives its text: a descriptor path reads each
 * here-string, heredoc or piped text (pipedText), and a process substitution
 * <(BODY) of one command reads what BODY writes, with the line's values.
 * Any other file is not read.
 */
function scriptPayloads(
  args: ShellWord[],
  file: number,
  variables?: Variables,
): Payload[] {
  const word = args[file];
  const raw = word.raw ?? word.text;
  if (raw.startsWith("<(") && raw.endsWith(")")) {
    const lists = parseCommands(raw.slice(2, -1));
    const written = lists.length === 1 ? pipedText(lists[0]) : null;
    if (!written) return [];
    const texts = [written.text];
    if (written.refs?.length && variables) {
      const expansion = expandVariables(written, variables);
      if (!expansion.unresolvable && expansion.expanded)
        for (const result of expansion.results)
          if (!texts.includes(result.text)) texts.push(result.text);
    }
    return texts.map((text) => ({ text, at: [file] }));
  }
  if (!DESCRIPTOR_PATH.test(word.text)) return [];
  const payloads: Payload[] = [];
  args.forEach((arg, i) => {
    if (arg.redirect === "string") payloads.push({ text: arg.text, at: [i] });
  });
  return payloads;
}

/** The command lines a command runs (commandPayloads), as text. */
export function shellPayloads(
  cmd: EffectiveCommand,
  variables?: Variables,
): string[] {
  return commandPayloads(cmd, variables).map((payload) => payload.text);
}
// The find runs one shell line may expand to, across nested finds and bash -c
// payloads, and the text of their words: every check parses each run again.
// Each start path adds runs and each nesting level multiplies them, so past
// either cap the lists are not followed and the line is refused.
const FIND_RUN_CAP = 256;
const FIND_TEXT_CAP = 32 * 1024;
export const findBudget = (): FindBudget => ({
  left: FIND_RUN_CAP,
  text: FIND_TEXT_CAP,
});

type FindRun = { words: ShellWord[]; directory: ShellWord | null };

/**
 * The commands a find runs through its -exec family, each once per start path
 * S with `{}` as S and once as `S/{}`, a path below S: either can be the one a
 * write or read lands on. A -execdir list runs in the directory of each path;
 * `directory` names S then. A list with neither runs once. The runs come out
 * of the line's budget, counted before any is built: past it, null.
 */
export function takeFindRuns(
  command: EffectiveCommand,
  budget: FindBudget,
): FindRun[] | null {
  if (budget.left < 0) return null;
  if (command.name !== "find") return [];
  const { starts, lists } = findExpression(command.args);
  const plans = lists.map((list) => {
    const placeholders = list.words.reduce(
      (count, word) => count + word.text.split("{}").length - 1,
      0,
    );
    return {
      list,
      placeholders,
      text: list.words.reduce((length, word) => length + word.text.length, 0),
      starts: placeholders || list.inDirectory ? starts : starts.slice(0, 1),
      belows: placeholders ? ["", "/{}"] : [""],
    };
  });
  for (const plan of plans)
    for (const start of plan.starts)
      for (const below of plan.belows) {
        budget.left--;
        budget.text -=
          plan.text +
          plan.placeholders * (start.text.length + below.length - 2);
        if (budget.left < 0 || budget.text < 0) {
          budget.left = -1;
          return null;
        }
      }
  return plans.flatMap(({ list, starts, belows }) =>
    starts.flatMap((start) =>
      belows.map((below) => ({
        words: list.words.map((word) =>
          word.text.includes("{}")
            ? {
                ...word,
                text: word.text.replaceAll("{}", start.text + below),
                raw: (word.raw ?? word.text).replaceAll(
                  "{}",
                  (start.raw ?? start.text) + below,
                ),
                // The parser marks the braces of {} as an expansion.
                dynamic: Boolean(
                  start.dynamic ||
                  (word.dynamic &&
                    /[$*?[\]{}`]/.test(word.text.replaceAll("{}", ""))),
                ),
              }
            : word,
        ),
        directory: list.inDirectory ? start : null,
      })),
    ),
  );
}

/** The command, followed by every command its find lists run. */
function withFindRuns(
  command: EffectiveCommand,
  budget: FindBudget,
): EffectiveCommand[] {
  return [
    command,
    ...(takeFindRuns(command, budget) ?? []).flatMap((run) =>
      commandCandidates(run.words).flatMap((nested) =>
        withFindRuns(nested, budget),
      ),
    ),
  ];
}

/** True when the line's find runs pass FIND_RUN_CAP or FIND_TEXT_CAP. */
export function findRunsPastCap(command: string): boolean {
  const budget = findBudget();
  collectCommands(command, false, budget);
  return budget.left < 0;
}

/**
 * commandCandidates, with input-redirection targets lifted out of the word
 * stream first and re-attached to whatever command resolves.
 *
 * A redirection may PRECEDE the command - `< .env cat` and `2<.env cat` both
 * open the file and then run `cat` - so leaving the target in the stream would
 * put it in command position and lose the reader entirely. (The fd number of
 * `2<` never reaches here: parseCommands drops it.) Only used by the reader
 * check.
 */
function candidatesWithRedirects(words: ShellWord[]): EffectiveCommand[] {
  const redirects = words.filter((w) => w.redirect === "input");
  if (redirects.length === 0) return commandCandidates(words);
  const rest = words.filter((w) => w.redirect !== "input");
  return commandCandidates(rest).map((cmd) => ({
    ...cmd,
    args: [...cmd.args, ...redirects],
  }));
}

/**
 * The line and every `bash -c` payload it runs, followed into the payloads
 * they run in turn. Depth-limited because a payload can nest. Past the find
 * budget, find lists are not followed. Each payload takes from the line's
 * payload budget (spendPayload).
 *
 * A payload is read with the values the line sets (task 316b1027): an
 * assignment of each known value comes before it (valuePrefix), so
 * `C=git; eval '$C reset --hard'` reads `C='git'; $C reset --hard`. A value
 * the hook does not know is not written, and the name stays unknown.
 */
export function commandLines(
  command: string,
  depth = 0,
  budget?: FindBudget,
): string[] {
  if (memo && depth === 0 && !budget)
    return memoized(memo.lines, command, () =>
      commandLines(command, 0, findBudget()),
    );
  if (depth > 4) return [];
  budget ??= findBudget();
  if (depth > 0) spendPayload(command);
  const stripped = stripHeredocBodies(command);
  // `C=bash; $C -c 'cat .env'` runs a payload too, so the payloads come from
  // the lists with the line's variables expanded.
  const variables = valuesSetOnLine(lineVariables(stripped));
  const sameShell = valuePrefix(variables);
  const child = valuePrefix(childVariables(variables));
  const payloads = withNamesExpanded(stripped, parseCommands(stripped))
    .flatMap(commandCandidates)
    .flatMap((candidate) => withFindRuns(candidate, budget))
    .flatMap((candidate) => {
      const prefix = SAME_SHELL_PAYLOADS.includes(candidate.name)
        ? sameShell
        : child;
      return shellPayloads(candidate, variables).map((p) => prefix + p);
    });
  payloads.push(...linePayloads(command).texts.map((p) => sameShell + p));
  return [
    command,
    ...payloads.flatMap((p) => commandLines(p, depth + 1, budget)),
  ];
}

// Commands whose payload runs in this shell, with every name the line sets.
// Any other payload runs in a child, which gets a name only if it is
// exported (childVariables).
const SAME_SHELL_PAYLOADS = [
  "eval",
  "trap",
  "mapfile",
  "readarray",
  "source",
  ".",
];

/**
 * An assignment of each known value of each name the line sets, as text to
 * put before a payload: every value a name gets on a line counts
 * (collectVariables), so the payload line holds the same values. A name
 * that is unresolvable, opaque or unknown gets none.
 */
function valuePrefix(variables: Variables): string {
  let prefix = "";
  for (const [name, variable] of variables) {
    if (variable.unknown || variable.opaque || variable.unresolvable) continue;
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue;
    for (const value of variable.values)
      prefix += `${name}=${singleQuoted(value.text)}; `;
  }
  return prefix;
}

/** Every command a line runs, `bash -c` payloads and find lists included. */
export function collectCommands(
  command: string,
  keepInputTargets = false,
  budget?: FindBudget,
): EffectiveCommand[] {
  if (memo && !budget)
    return memoized(memo.commands[Number(keepInputTargets)], command, () =>
      collectCommands(command, keepInputTargets, findBudget()),
    );
  budget ??= findBudget();
  return commandLines(command).flatMap((line) => {
    const stripped = stripHeredocBodies(line);
    return (
      withNamesExpanded(stripped, parseCommands(stripped, keepInputTargets))
        .flatMap(keepInputTargets ? candidatesWithRedirects : commandCandidates)
        // Stdin text is data to these checks; a shell's stdin script is
        // read as a line of its own (commandLines).
        .map((candidate) =>
          candidate.args.some((word) => word.redirect === "string")
            ? {
                ...candidate,
                args: candidate.args.filter((w) => w.redirect !== "string"),
              }
            : candidate,
        )
        .flatMap((candidate) => withFindRuns(candidate, budget))
    );
  });
}

/**
 * The word lists of a line, and each list again with the words that hold a
 * variable the line sets expanded: `C=cat; $C .env` runs cat, and
 * `X=.env; cat $X` reads .env (task e2daebfa). An unquoted reference splits
 * on blanks. A default or alternative word (${N:-w}, ${N:+w}) is one more
 * value. A reference to a name the line does not set, or with a value the
 * hook does not know, stays as written next to the known values; a word the
 * hook cannot expand (unresolvable) and a list past VARIABLE_VALUE_CAP
 * combinations stay as written. A name that
 * eval or source may set keeps the values the line gives it: the expanded
 * list is added, never swapped in, so `P='cat .env'; eval "$P"` is read.
 */
export function withNamesExpanded(
  line: string,
  lists: ShellWord[][],
): ShellWord[][] {
  if (!lists.some((words) => words.some((word) => word.refs?.length)))
    return lists;
  const variables = valuesSetOnLine(lineVariables(line));
  const out: ShellWord[][] = [];
  for (const words of lists) {
    out.push(words);
    if (!words.some((word) => word.refs?.length)) continue;
    let changed = false;
    const alternatives = words.map((word): ShellWord[][] => {
      if (!word.refs?.length) return [[word]];
      const expansion = expandVariables(word, variables);
      // An unknown reference stays as written in each result, next to the
      // known values: `d='$'; eval "\${a:-$d(cmd)} $1"` runs cmd.
      const { results } = expansion;
      if (expansion.unresolvable || !expansion.expanded) return [[word]];
      changed = true;
      const splits = word.refs.some((ref) => !ref.quoted);
      return results.map((result) =>
        (splits ? result.text.split(/\s+/).filter(Boolean) : [result.text]).map(
          (text) => ({
            text,
            quoted: word.quoted,
            raw: text,
            ...(word.redirect ? { redirect: word.redirect } : {}),
          }),
        ),
      );
    });
    if (!changed) continue;
    const combinations = alternatives.reduce((n, a) => n * a.length, 1);
    if (combinations > VARIABLE_VALUE_CAP) continue;
    let expanded: ShellWord[][] = [[]];
    for (const options of alternatives)
      expanded = expanded.flatMap((list) =>
        options.map((option) => [...list, ...option]),
      );
    out.push(...expanded);
  }
  return out;
}

/** variables, with the names eval or source may set known again. */
export function valuesSetOnLine(variables: Variables): Variables {
  if (![...variables.values()].some((variable) => variable.evalMaySet))
    return variables;
  const view: Variables = new Map(
    [...variables].map(([name, variable]) => [
      name,
      variable.evalMaySet ? { ...variable, unknown: false } : variable,
    ]),
  );
  view.untrackedUnknown = variables.untrackedUnknown;
  view.anyName = variables.anyName;
  view.home = variables.home;
  return view;
}

/** The variables a line sets (collectVariables), once per line. */
function lineVariables(line: string): Variables {
  const compute = () => {
    const syntax: ShellSyntax[] = [];
    parseCommands(line, false, true, syntax);
    return collectVariables(syntax, new Map());
  };
  if (!memo) return compute();
  let variables = memo.variables.get(line);
  if (!variables) {
    variables = compute();
    memo.variables.set(line, variables);
  }
  return variables;
}
