/**
 * Code a shell line runs from text: eval, trap, source and `-c` payloads,
 * mapfile callbacks, prompts, history, aliases and find -exec runs, and the
 * commands and variables of a whole line.
 */

import { AWK_COMMANDS, SHELL_COMMANDS, WRAPPERS } from "./shell-wrappers.ts";
import {
  arrayList,
  ASSIGNMENT,
  builtinOptions,
  declarationOptions,
  type EffectiveCommand,
  type FindBudget,
  lineFunction,
  type LinePayloads,
  maskBracedReferences,
  memo,
  memoized,
  type Payload,
  PROMPT_REFERENCE,
  setOperands,
  type ShellSyntax,
  type ShellWord,
  trapPayload,
  type Variables,
} from "./safety-policy-words.ts";
import {
  extractSubstitutions,
  nestedReferences,
  referenceAt,
  stripHeredocBodies,
} from "./safety-policy-scan.ts";
import { parseCommands, pipedText } from "./safety-policy-shell.ts";
import { READER_GRAMMAR, readerPathOperands } from "./safety-policy-readers.ts";
import { commandCandidates, wrapperParse } from "./safety-policy-wrappers.ts";
import {
  DECLARATION_BUILTINS,
  expandVariables,
  spendAliasWork,
  spendPayload,
  unreadName,
  VARIABLE_VALUE_CAP,
} from "./safety-policy-expansion.ts";
import { childVariables, collectVariables } from "./safety-policy-variables.ts";
import {
  awkPayloads,
  findExpression,
  perlOpens,
  rsyncPayloads,
} from "./safety-policy-programs.ts";
import { quotedThroughout } from "./safety-policy-quoting.ts";
import { callTextNeverRuns, FUNCTION_LINE } from "./safety-policy-call-text.ts";
import { type XargsOption, xargsRuns } from "./xargs-input.ts";
import { readerRuns } from "./safety-policy-unlisted.ts";
import {
  descriptorPath,
  folderPrefix,
  runnerPayloads,
  wrapperRunnerPayloads,
} from "./safety-policy-runners.ts";
import {
  gitCallRefusal,
  gitPayloads,
  envVariables,
  commandVariablePayloads,
  SYSTEMD_PAGER_COMMANDS,
  gitVariableRefusal,
} from "./safety-policy-git.ts";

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
 * - a perl -n loop operand that opens a command (`cmd|`, `|cmd`);
 * - a git config value, alias or argument that runs a command (gitPayloads);
 * - the pager a variable gives journalctl and systemctl;
 * - the lines a runner runs from its words: tmux, ssh, at, crontab,
 *   parallel and their kin, screen -X and entr (runnerPayloads).
 */
export function commandPayloads(
  cmd: EffectiveCommand,
  variables?: Variables,
): Payload[] {
  const payloads = payloadsOf(cmd, variables);
  if (memo && payloads.length && !TEST_SHELLS.includes(cmd.name))
    memo.otherShell = true;
  return payloads;
}

// The shells that read [[ as bash does, and bash's own builtins that run a
// line. Any other program may run its line in a shell with no [[ (dash).
const TEST_SHELLS = [
  "bash",
  "rbash",
  "zsh",
  "ksh",
  "mksh",
  "eval",
  "trap",
  "source",
  ".",
  "mapfile",
  "readarray",
  "compgen",
  "complete",
];

function payloadsOf(cmd: EffectiveCommand, variables?: Variables): Payload[] {
  const { args } = cmd;
  const plain = (index: number) => !args[index].redirect;
  // A command named by a value the hook cannot read may be eval, source, a
  // shell or a function: it may run its arguments where it stands (task
  // 52b95e34). A later command may run them too (linePayloads).
  if (cmd.named && (!variables || unreadName(cmd.named, variables)))
    return argumentLines(args, 0, !showsScript(cmd.named, args));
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
    // The words after the file are its positional parameters (task
    // 52b95e34), in this shell.
    if (file === -1) return [];
    const script = scriptPayloads(args, file, variables);
    const unseen = !script.length && !holdsScript(args[file]);
    return [...script, ...argumentLinesFrom(args, file + 1, 0, unseen)];
  }
  if (cmd.name === "mapfile" || cmd.name === "readarray")
    return mapfilePayloads(args, variables);
  if (cmd.name === "compgen" || cmd.name === "complete")
    return completionPayloads(cmd.name, args);
  if (SHELL_COMMANDS.includes(cmd.name))
    return shellCommandPayloads(cmd.name, args, variables);
  if (AWK_COMMANDS.includes(cmd.name)) return awkPayloads(args);
  if (cmd.name === "perl") return perlOpens(args).commands;
  if (cmd.name === "rsync") return rsyncPayloads(args);
  if (cmd.name === "git") return gitPayloads(args, variables);
  // The pager runs where the call runs. linePayloads reads the same values
  // with no known folder, where a relative file is no known target.
  if (cmd.name === "journalctl" || cmd.name === "systemctl")
    return variables
      ? commandVariablePayloads(variables, SYSTEMD_PAGER_COMMANDS).map(
          (text) => ({ text, at: [] }),
        )
      : [];
  if (!cmd.wrapper) {
    const lines = runnerPayloads(cmd, variables);
    if (lines.length) return lines;
  }
  const runs = readerRuns(cmd.name, args);
  if (runs.length) return readerRunPayloads(cmd.name, args, runs);
  const spec = WRAPPERS[cmd.name];
  if (!spec || !cmd.wrapper) return [];
  const parse = wrapperParse(cmd.name, args);
  const payloads: Payload[] = [];
  // A value env gives a variable git runs, also in a find or xargs run.
  if (cmd.name === "env")
    for (const text of commandVariablePayloads(envVariables(args)))
      payloads.push({ text, at: [] });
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
  // pee and mispipe run each operand as a line of its own (task 024ad5ad).
  if (cmd.name === "pee" || cmd.name === "mispipe")
    for (const word of operands)
      payloads.push({ text: word.text, at: [args.indexOf(word)] });
  payloads.push(...wrapperRunnerPayloads(cmd));
  if (cmd.name === "watch" && operands.length)
    payloads.push({
      text: operands.map((w) => w.text).join(" "),
      at: operands.map((w) => args.indexOf(w)),
    });
  return payloads;
}

/** rg --pre PROGRAM runs PROGRAM on each file it searches, rg
 *  --hostname-bin and the pager of ag and bat run it alone (task 024ad5ad).
 *  Each value is read as a command line, with the files rg names after it.
 *  rg runs the value as one program name, so a line of words is a stricter
 *  reading. */
function readerRunPayloads(
  name: string,
  args: ShellWord[],
  runs: ShellWord[],
): Payload[] {
  const files =
    name === "rg"
      ? readerPathOperands(args, READER_GRAMMAR.rg).map(singleQuoted)
      : [];
  return runs.map((value) => ({
    text: [value.text, ...files].join(" "),
    // An --opt=VALUE word holds its value.
    at: [
      args.findIndex(
        (word) => word === value || word.text.endsWith(`=${value.text}`),
      ),
    ],
  }));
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
  listRuns(stripped, lists).forEach(add);
  const fromVariables = commandVariablePayloads(variables);
  if (memo && fromVariables.length) memo.otherShell = true;
  fromVariables.forEach(add);
  const aliases = new Map<string, string[]>();
  if (collectAliases(stripped, variables, aliases, 0)) unknown = true;
  if (aliases.size)
    for (const words of withNamesExpanded(stripped, lists)) {
      const variants = aliasVariants(words, aliases);
      if (variants === null) unknown = true;
      else variants.forEach(add);
    }
  const calls: string[] = [];
  // A function of the line may eval an argument or all of them joined
  // (eval "$1", eval "$*"), with every value the line gives a name, its
  // git prefixes too (task d6c358b2). A plain word is no other line.
  // So may a later "$@" or eval "$1" with set's operands (task ad6eac41),
  // and with the arguments of a command whose name the hook cannot read,
  // which can be set (task 52b95e34). Where it stands, such a command's
  // lines are its payloads (commandPayloads); here they count only when
  // something else on the line may run them later in another folder: a
  // directory command, eval or source, or another name that expands
  // (laterRunner). A name is read with the values the line gives it. A call
  // of a function gives no line when the whole command runs no text it gets
  // (callTextNeverRuns, task 9767e455).
  let lineValues: string | undefined;
  let setValues: Variables | undefined;
  let later: boolean | undefined;
  let neverRuns: ReturnType<typeof callTextNeverRuns> | undefined;
  for (const words of withNamesExpanded(stripped, lists))
    for (const call of commandCandidates(words)) {
      const own = call.written !== undefined && lineFunction(call.written);
      const unread =
        !own &&
        call.name !== "set" &&
        call.named !== undefined &&
        unreadName(call.named, (setValues ??= callVariables(variables))) &&
        (later ??= laterRunner(stripped));
      if (!own && !unread && call.name !== "set") continue;
      const given =
        own || unread ? call.args : call.args.slice(setOperands(call.args));
      // A value the hook does not know is not followed: such an
      // argument gives no line, and the arguments no joined one.
      const lines = argumentLines(given);
      if (!lines.length) continue;
      if (
        own &&
        line === memo?.command &&
        (neverRuns ??= callTextNeverRuns(line))(call)
      )
        continue;
      const prefix = (lineValues ??= valuePrefix(
        (setValues ??= callVariables(variables)),
      ));
      for (const { text } of lines)
        if (!calls.includes(prefix + text)) calls.push(prefix + text);
    }
  return { texts, unknown, calls };
}

/** A command that starts with all elements of a list: ${NAME[@]}. */
const LIST_RUN = /^\s*"?\$\{([A-Za-z_][A-Za-z0-9_]*)\[[@*]\]/;

/**
 * Each list over several lines that the line runs ("${NAME[@]}" as a command
 * name, also of a find -exec, or first in the text of eval or a shell's -c),
 * written on one line: the check reads the elements of such a list as the
 * words of one command. Elsewhere they are no command.
 */
function listRuns(stripped: string, lists: ShellWord[][]): string[] {
  if (!stripped.includes("\n") || !/\[[@*]\]/.test(stripped)) return [];
  const run = new Set<string>();
  const budget = findBudget();
  for (const candidate of lists
    .flatMap(commandCandidates)
    .flatMap((command) => withFindRuns(command, budget))) {
    const texts = [candidate.named?.text ?? ""];
    if (candidate.name === "eval" || SHELL_COMMANDS.includes(candidate.name))
      texts.push(...commandPayloads(candidate).map(({ text }) => text));
    for (const text of texts) {
      const match = LIST_RUN.exec(text);
      if (match) run.add(match[1]);
    }
  }
  if (!run.size) return [];
  const found: string[] = [];
  const visit = (nodes: ShellSyntax[]) =>
    nodes.forEach((node, k) => {
      if (!("words" in node)) return;
      node.substitutions.forEach(visit);
      const list = arrayList(nodes, k);
      if (!list || list.lines.length < 2 || !run.has(list.name)) return;
      const words = list.lines.flatMap((line) => line.words);
      const text = words.map((word) => word.raw ?? word.text).join(" ");
      found.push(`${list.name}=(${text})`);
    });
  const syntax: ShellSyntax[] = [];
  parseCommands(stripped, true, true, syntax);
  visit(syntax);
  return found;
}

/**
 * True when a line may run positional parameters a command set earlier in
 * another folder (linePayloads): something moves (lineMovers), or two
 * command names expand (one gives the values, the other can be cd).
 */
function laterRunner(line: string): boolean {
  const movers = lineMovers([line]);
  return movers.direct || movers.named > 1;
}

/** True when the argument lines of a line's functions, set and unknown
 *  commands (calls) may run in another folder than the line starts in:
 *  the line, a line it runs, or one of them may move (lineMovers). */
export function callsMove(line: string, calls: string[]): boolean {
  if (!calls.length) return false;
  const movers = lineMovers([line, ...calls]);
  return movers.direct || movers.named > 0;
}

// An operand of cd that is a folder from the root or from home, as written.
const ROOTED_OPERAND = /^(?:~(?:\/|$)|["']?\/)/;

/**
 * The operand of each cd in the line and in its argument lines (calls), when
 * nothing else there may move: no other folder command, no command with a
 * folder step or a name that expands, and no command that runs a line of its
 * own, where the parts of an argument could make a cd. null: something else
 * may move, or a cd has no single operand from / or ~.
 */
export function cdOperands(line: string, calls: string[]): ShellWord[] | null {
  const operands: ShellWord[] = [];
  const budget = findBudget();
  for (const one of [line, ...calls]) {
    const stripped = stripHeredocBodies(one);
    for (const words of withNamesExpanded(stripped, parseCommands(stripped)))
      for (const candidate of commandCandidates(words)) {
        if (
          candidate.cwd?.length ||
          (candidate.named !== undefined && !candidate.call) ||
          withFindRuns(candidate, budget).some(
            (run) => commandPayloads(run).length,
          )
        )
          return null;
        if (!FOLDER_MOVERS.includes(candidate.name)) continue;
        const given = candidate.args.filter((word) => !word.redirect);
        const start = given.findIndex(
          (word) => !/^-(?:-|[LPe]+)$/.test(word.text),
        );
        const operand = given[start];
        if (
          candidate.name !== "cd" ||
          start === -1 ||
          start !== given.length - 1 ||
          !ROOTED_OPERAND.test(operand.raw ?? operand.text)
        )
          return null;
        operands.push(operand);
      }
  }
  return operands;
}

// Commands that move the folder of the shell that runs them.
const FOLDER_MOVERS = ["cd", "pushd", "popd", "trap", "source", "."];

// A positional parameter: $1, $@, $*, ${10}, ${@:2}.
const POSITIONAL = /\$(?:[0-9@*]|\{(?:[0-9]+|[@*])(?::[^}]*)?\})/g;

/** A word that holds only positional parameters ("$1", "$@"). */
function positionalOnly(word: ShellWord): boolean {
  return (
    Boolean(word.refs?.length) &&
    !word.outputAt?.length &&
    word.text.replace(POSITIONAL, "") === ""
  );
}

/** What may move a value a line runs to another folder (lineMovers). */
export type Movers = {
  /** A folder command (also in a line run), or a command
   *  with a folder step (env -C, sudo -D, chroot). */
  direct: boolean;
  /** Command names that expand to a value: each may be cd. */
  named: number;
};

/**
 * What in the lines, or in a line they run (a payload such as eval's text,
 * also a value's own line), may move a value they run to another folder
 * (task 52b95e34): a folder command; a command
 * with a folder step; and each command name that expands, except one that
 * is only positional parameters ("$@"). eval "$1" and "$@" run the values
 * the check reads apart, so they move nothing of their own.
 */
export function lineMovers(
  lines: string[],
  depth = 0,
  countNames = true,
): Movers {
  const found: Movers = { direct: false, named: 0 };
  for (const line of lines) {
    const stripped = stripHeredocBodies(line);
    for (const words of withNamesExpanded(stripped, parseCommands(stripped))) {
      for (const candidate of commandCandidates(words)) {
        if (candidate.cwd?.length || FOLDER_MOVERS.includes(candidate.name))
          found.direct = true;
        const named =
          candidate.named !== undefined &&
          !candidate.call &&
          !positionalOnly(candidate.named);
        if (named && countNames) found.named++;
        const payloads = commandPayloads(candidate);
        // Past the depth a line that runs a line may move.
        if (depth >= 4) {
          if (payloads.length) found.direct = true;
          continue;
        }
        // An unknown command's own lines are a guess at what it runs: a
        // name that expands there counts as no second name.
        const inner = lineMovers(
          payloads.map((payload) => payload.text),
          depth + 1,
          countNames && !named,
        );
        found.direct ||= inner.direct;
        found.named += inner.named;
      }
    }
  }
  return found;
}

/**
 * The values a function call's argument lines are read with (linePayloads):
 * those the line gives, without the unknown value a name gets where the
 * line may set any name (an eval, or "$@" in the function's body:
 * evalMaySet).
 */
export function callVariables(variables: Variables): Variables {
  const view: Variables = new Map(
    [...variables].map(([name, variable]) => [
      name,
      variable.evalMaySet
        ? {
            ...variable,
            unknown: false,
            values: variable.values.filter((value) => value.text !== "$()"),
          }
        : variable,
    ]),
  );
  view.untrackedUnknown = variables.untrackedUnknown;
  view.anyName = variables.anyName;
  view.home = variables.home;
  return view;
}

/**
 * The reason a line gives git a command the check cannot read
 * (gitCallRefusal, gitVariableRefusal), or null. Each git the line runs is
 * read, also in its find and xargs runs.
 */
export function gitUnreadSetting(line: string): string | null {
  const stripped = stripHeredocBodies(line);
  const variables = valuesSetOnLine(lineVariables(stripped));
  // A prefix assignment on a git command gives that git its value only
  // (task 974db8ae): the line's own names are read without it, and each
  // such git with it in place of what the line gives the name.
  const own = gitVariableRefusal(valuesSetOnLine(withoutGitPrefixes(stripped)));
  if (own) return own;
  const budget = findBudget();
  for (const words of withNamesExpanded(stripped, parseCommands(stripped))) {
    const prefix = gitPrefix(words);
    const seen = prefix
      ? withPrefix(variables, envVariables(prefix, variables))
      : variables;
    if (prefix) {
      const reason = gitVariableRefusal(seen);
      if (reason) return reason;
    }
    for (const candidate of commandCandidates(words))
      for (const run of withFindRuns(candidate, budget, seen)) {
        const reason =
          run.name === "git"
            ? gitCallRefusal(run.args, seen)
            : run.name === "env"
              ? gitVariableRefusal(envVariables(run.args, seen))
              : null;
        if (reason) return reason;
      }
  }
  return null;
}

/** The assignments before a command's name when the command runs git and
 *  nothing else (wrappers aside), or null. */
function gitPrefix(words: ShellWord[]): ShellWord[] | null {
  const prefix: ShellWord[] = [];
  for (const word of words) {
    if (word.redirect) continue;
    if (!ASSIGNMENT.test(word.text)) break;
    prefix.push(word);
  }
  if (!prefix.length) return null;
  const runs = commandCandidates(words);
  return runs.some((run) => run.name === "git") &&
    runs.every((run) => run.name === "git" || run.wrapper)
    ? prefix
    : null;
}

/** variables, with each name the prefix sets holding its value alone. */
function withPrefix(variables: Variables, prefix: Variables): Variables {
  const view: Variables = new Map([...variables, ...prefix]);
  view.untrackedUnknown = variables.untrackedUnknown;
  view.anyName = variables.anyName;
  view.home = variables.home;
  return view;
}

/** The variables a line sets, without the prefix assignments of its git
 *  commands (gitPrefix). */
function withoutGitPrefixes(line: string): Variables {
  const syntax: ShellSyntax[] = [];
  parseCommands(line, false, true, syntax);
  let found = false;
  const strip = (nodes: ShellSyntax[]): ShellSyntax[] =>
    nodes.map((node) => {
      if (!("words" in node)) return node;
      const prefix = gitPrefix(node.words);
      if (prefix) found = true;
      return {
        ...node,
        words: prefix
          ? node.words.filter((word) => !prefix.includes(word))
          : node.words,
        substitutions: node.substitutions.map(strip),
      };
    });
  const stripped = strip(syntax);
  return found ? collectVariables(stripped, new Map()) : lineVariables(line);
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
      // hash -p PATH NAME… makes each NAME run PATH, as an alias would
      // (task 024ad5ad).
      if (candidate.name === "hash") {
        const at = args.findIndex((word) => /^-[^-]*p/.test(word.text));
        if (at === -1) continue;
        const flags = args[at].text;
        const path = flags.endsWith("p")
          ? args[at + 1]
          : { ...args[at], text: flags.slice(flags.indexOf("p") + 1) };
        const names = args.slice(flags.endsWith("p") ? at + 2 : at + 1);
        if (!path || path.dynamic || names.some((word) => word.dynamic)) {
          unknown = true;
          continue;
        }
        for (const word of names) {
          if (word.text === "--") continue;
          const known = aliases.get(word.text) ?? [];
          if (!known.includes(path.text)) known.push(path.text);
          aliases.set(word.text, known);
        }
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
    if (results.length > VARIABLE_VALUE_CAP) return spendAliasWork(results);
  }
  return spendAliasWork(results.map((r) => r + value.slice(last)));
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
 *  stdin script. A script operand can be stdin too (scriptPayloads). And
 *  the lines its data words give (shellDataPayloads). */
function shellCommandPayloads(
  name: string,
  args: ShellWord[],
  variables?: Variables,
): Payload[] {
  const code = shellCodePayloads(name, args, variables);
  return [...code, ...shellDataPayloads(name, args, code, variables)];
}

/** A shell's `-c` lines, or its stdin script, or the script it reads. */
function shellCodePayloads(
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
        add([{ text: args[call.first].text, at: [call.first], whole: true }]);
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

/** argumentLines of the words from args[from], with indices in args. */
function argumentLinesFrom(
  args: ShellWord[],
  from: number,
  joinFrom = 0,
  unseen = false,
): Payload[] {
  return argumentLines(args.slice(from), joinFrom, unseen).map((line) => ({
    ...line,
    at: line.at.map((k) => k + from),
  }));
}

/**
 * The lines a shell's line or script may run from the words after it, its
 * $0 and positional parameters (task 52b95e34): eval "$1" runs one, eval
 * "$*" the parameters joined (argumentLines). After a -c line the first
 * word is $0; after -s or a script operand, every word is a parameter, as
 * for fish, csh and tcsh after -c, which give no $0. Each reading of the
 * words counts. A script the check does not read can run them too. They
 * run in the shell's folder, or where the shell may move first
 * (dataMoves).
 */
function shellDataPayloads(
  name: string,
  args: ShellWord[],
  code: Payload[],
  variables?: Variables,
): Payload[] {
  const unseen = code.length
    ? code.every((payload) => unreadScript(args, payload, variables))
    : !args.some(holdsScript);
  const lines = shellDataLines(name, args, unseen);
  const move = lines.length ? dataMoves(args, code, lines, variables) : null;
  return move ? lines.map((line) => ({ ...line, folders: [move] })) : lines;
}

/** Where a shell's data words may run, when not in the folder it starts in
 *  (dataMoves). unread: only a script the check cannot read may move there. */
export type DataMove = "unknown" | "unread" | null;

/**
 * True when a shell's -c line is one $NAME that this shell expands and that
 * the line gives no value the check does not know: then nothing on the line
 * shows a part of the script (task 03af12ae). A value known in full is read
 * in place of the name (checkExpandedWords).
 */
function unreadScript(
  args: ShellWord[],
  payload: Payload,
  variables?: Variables,
): boolean {
  const word = args[payload.at[0]];
  if (
    !variables ||
    word.redirect ||
    !word.refs?.length ||
    !/^\$(?:[A-Za-z_]\w*|\{[A-Za-z_]\w*\})$/.test(word.text)
  )
    return false;
  const value = expandVariables(word, valuesSetOnLine(variables));
  return !value.unknown && !value.unresolvable;
}

/**
 * Whether a shell's line or script may run its data words in another folder
 * than the one it starts in (task 52b95e34): what it runs, or a data word's
 * own line, may move (lineMovers), or a word is a folder command. A script
 * file the check does not read is not seen; a -c line it does not read
 * (unreadScript) gives unread, when nothing else moves.
 */
function dataMoves(
  args: ShellWord[],
  code: Payload[],
  data: Payload[],
  variables?: Variables,
): DataMove {
  if (args.some((word) => !word.redirect && FOLDER_MOVERS.includes(word.text)))
    return "unknown";
  const read = code.filter(
    (payload) => !unreadScript(args, payload, variables),
  );
  const movers = lineMovers([...read, ...data].map((payload) => payload.text));
  if (movers.direct || movers.named > 0) return "unknown";
  return read.length < code.length ? "unread" : null;
}

/** dataMoves for a shell's words: a command that starts at a data word
 *  ("$@") runs where its data lines do. */
export function shellDataMoves(
  name: string,
  args: ShellWord[],
  variables?: Variables,
): DataMove {
  return dataMoves(
    args,
    shellCodePayloads(name, args, variables),
    shellDataLines(name, args),
    variables,
  );
}

/** unseen: the line does not show the script (argumentLines). */
function shellDataLines(
  name: string,
  args: ShellWord[],
  unseen = false,
): Payload[] {
  const lines: Payload[] = [];
  if (POSIX_SHELLS.includes(name))
    for (const call of shellInvocations(args)) {
      if (call.first === -1) continue;
      if (call.command)
        lines.push(...argumentLinesFrom(args, call.first + 1, 1, unseen));
      else
        lines.push(
          ...argumentLinesFrom(
            args,
            call.stdin ? call.first : call.first + 1,
            0,
            unseen,
          ),
        );
    }
  if (!CHECKED_SHELLS.includes(name)) {
    const from = legacyShellData(args);
    if (from !== null) lines.push(...argumentLinesFrom(args, from, 0, unseen));
  }
  return lines;
}

/**
 * Where a shell's data words start, read as legacyShellPayloads reads its
 * words: after the word after `-c`, after `-s` or `-`, or after the script
 * operand. null: no data words.
 */
function legacyShellData(args: ShellWord[]): number | null {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i].text;
    if (args[i].redirect) continue;
    if (arg === "--") break;
    if (SHELL_COMMAND_FLAG.test(arg)) return i + 2;
  }
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (word.redirect) continue;
    const text = word.text;
    if (text === "-" || /^-[A-Za-z]*s[A-Za-z]*$/.test(text)) return i + 1;
    if (text === "--") {
      const file = args.findIndex((w, k) => k > i && !w.redirect);
      return file === -1 ? null : file + 1;
    }
    if (/^[-+]/.test(text)) {
      if (["-o", "+o", "-O", "+O", "--rcfile", "--init-file"].includes(text))
        i++;
      continue;
    }
    return i + 1;
  }
  return null;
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
  // Any descriptor: the parser drops the number of `3<<<`, so each
  // here-string may be the one read.
  if (!descriptorPath(word.text)) return [];
  const payloads: Payload[] = [];
  args.forEach((arg, i) => {
    if (arg.redirect === "string") payloads.push({ text: arg.text, at: [i] });
  });
  return payloads;
}

/** The command lines a command runs (commandPayloads), as text: a line
 *  that runs in another folder starts with a cd there. */
export function shellPayloads(
  cmd: EffectiveCommand,
  variables?: Variables,
): string[] {
  return commandPayloads(cmd, variables).flatMap((payload) =>
    (payload.folders ?? ["shell"]).map(
      (folder) => folderPrefix(folder) + payload.text,
    ),
  );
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

/** The command, followed by every command its find lists and xargs runs
 *  run. */
function withFindRuns(
  command: EffectiveCommand,
  budget: FindBudget,
  variables?: Variables,
): EffectiveCommand[] {
  return [
    command,
    ...[
      ...(takeFindRuns(command, budget) ?? []).map((run) => run.words),
      ...(takeXargsRuns(command, budget, variables) ?? []),
    ].flatMap((words) =>
      commandCandidates(words).flatMap((nested) =>
        // find and xargs run a program, never the shell's own builtin.
        withFindRuns({ ...nested, child: true }, budget, variables),
      ),
    ),
  ];
}

/** Each run xargs makes in a word list of `line`, and in those runs, read
 *  with the line's values (the destructive check reads word lists). */
export function xargsRunLists(line: string, words: ShellWord[]): ShellWord[][] {
  const variables = valuesSetOnLine(lineVariables(line));
  const budget = findBudget();
  const out: ShellWord[][] = [];
  const visit = (list: ShellWord[]) => {
    for (const candidate of commandCandidates(list))
      for (const run of takeXargsRuns(candidate, budget, variables) ?? []) {
        out.push(run);
        visit(run);
      }
  };
  visit(words);
  return out;
}

// The name a refusal gives the words xargs reads when the hook cannot read
// them.
const XARGS_INPUT = "the input of xargs";

/**
 * The commands xargs runs (task 071e809f), as word lists: for each place
 * its command may start, the command's words with the items of each run
 * appended, or put in place of the -I string (xargsRuns). The items come
 * from its stdin word (ShellWord.stdin), read with the line's values.
 * Words the hook cannot read are an unknown word, as `$(…)` is: unquoted
 * when appended (any words, options too), one word in place of each word
 * that holds the -I string. The runs come out of the line's find budget;
 * past it, null.
 */
export function takeXargsRuns(
  command: EffectiveCommand,
  budget: FindBudget,
  variables?: Variables,
): ShellWord[][] | null {
  if (budget.left < 0) return null;
  if (command.name !== "xargs" || !command.wrapper) return [];
  const parse = wrapperParse("xargs", command.args);
  if (!parse.starts.length) return [];
  const unread = (word: ShellWord) =>
    Boolean(word.refs?.length || word.outputAt?.length);
  // A word the hook cannot read where an option may stand can be any
  // option, -I among them: the input and the -I string are unknown. A
  // quoted value the grammar takes for certain as an option's value stays
  // in place (parse.held).
  const lastStart = Math.max(...parse.starts);
  const unknownOptions = command.args
    .slice(0, lastStart + 1)
    .some((word) => !word.redirect && mayMove(word, parse.held));
  const unknown = Boolean(parse.unsure || command.stdinRead || unknownOptions);
  // A value bash may expand is unread: the reader knows what its option
  // changes. `-I{}` stays one word.
  const options: XargsOption[] = parse.options.map(({ name, value }) =>
    value === undefined
      ? { name }
      : unread(value) || (value.dynamic && value.text !== "{}")
        ? { name, value: value.text, unread: true }
        : { name, value: value.text },
  );
  const inputs = unknown
    ? [null]
    : stdinTexts(
        command.args.find((word) => word.stdin),
        variables,
      );
  const runs = new Map<string, ReturnType<typeof xargsRuns>[number]>();
  for (const input of inputs)
    for (const run of xargsRuns(options, input))
      runs.set(JSON.stringify(run), run);
  const lists: ShellWord[][] = [];
  const take = (list: ShellWord[]): boolean => {
    budget.left--;
    budget.text -= list.reduce((length, word) => length + word.text.length, 0);
    if (budget.left < 0 || budget.text < 0) {
      budget.left = -1;
      return false;
    }
    lists.push(list);
    return true;
  };
  for (const start of parse.starts) {
    const words = command.args.slice(start).filter((word) => !word.redirect);
    for (const run of runs.values()) {
      const replace = run.replace;
      const list =
        replace === undefined
          ? [...words, ...run.items.map(xargsItem)]
          : // An -I string the hook cannot read may stand in any word.
            replace === null
            ? words.map(unknownWord)
            : words.map((word) =>
                replacedWord(word, replace, run.items[0], variables),
              );
      if (!take(list)) return null;
    }
    if (unknownOptions && !take(words.map(unknownWord))) return null;
  }
  return lists;
}

/** The texts a stdin word may hold: one per value of its references. null
 *  where the hook does not read it: no stdin word, command output, or a
 *  value it does not know. */
function stdinTexts(
  word: ShellWord | undefined,
  variables: Variables | undefined,
): (string | null)[] {
  if (!word || word.outputAt?.length) return [null];
  if (!word.refs?.length) {
    // $(( )) and $[ ] leave a dynamic word with no reference.
    if (word.dynamic && /[$`]/.test(word.raw ?? word.text)) return [null];
    // A heredoc arrives as a quoted here-string (stripHeredocBodies), and an
    // unquoted one expands its body: both readings.
    if (word.quoted && /[$`]/.test(word.text))
      return [word.text, ...bodyTexts(word.text, variables)];
    return [word.text];
  }
  return expandedTexts(word, variables);
}

/** The texts an unquoted heredoc body may expand to: each value of its
 *  $NAME and ${NAME} references; null for any other expansion. */
function bodyTexts(
  text: string,
  variables: Variables | undefined,
): (string | null)[] {
  const refs: { at: number; quoted: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\\") {
      i++;
      continue;
    }
    if (text[i] === "`") return [null];
    if (text[i] !== "$") continue;
    if (!/^\$(?:\{[A-Za-z_][A-Za-z0-9_]*\}|[A-Za-z_])/.test(text.slice(i))) {
      if (/^\$[^\s]/.test(text.slice(i))) return [null];
      continue;
    }
    refs.push({ at: i, quoted: true });
  }
  return refs.length
    ? expandedTexts({ text, quoted: true, refs }, variables)
    : [];
}

/** The texts a word with references holds, one per value; null where a
 *  value is one the hook does not know. */
function expandedTexts(
  word: ShellWord,
  variables: Variables | undefined,
): (string | null)[] {
  if (!variables) return [null];
  const expansion = expandVariables(word, variables);
  if (
    expansion.unknown ||
    expansion.unresolvable ||
    expansion.state ||
    // A name the hook has no value for stays as written.
    expansion.results.some((result) => result.text.includes("$"))
  )
    return [null];
  return expansion.results.map((result) => result.text);
}

/** An item as a word of the run: literal, or the unknown word. */
function xargsItem(item: string | null): ShellWord {
  return item === null
    ? {
        text: "$()",
        quoted: false,
        dynamic: true,
        raw: XARGS_INPUT,
        outputAt: [{ at: 0, quoted: false }],
      }
    : // A ~ xargs reads is a name bash did not expand (literalTilde).
      {
        text: item,
        quoted: true,
        raw: item.startsWith("~") ? singleQuoted(item) : item,
      };
}

/**
 * A word with a value the hook cannot read that bash may split, or that a
 * wrapper may read as an option: an unquoted expansion, or a quoted one at
 * its start that is not certainly an option's value (task b81c835e).
 */
function mayMove(word: ShellWord, held: ShellWord[]): boolean {
  const expansions = [...(word.outputAt ?? []), ...(word.refs ?? [])];
  return (
    expansions.some((expansion) => !expansion.quoted) ||
    (expansions.some((expansion) => expansion.at === 0) && !held.includes(word))
  );
}

/** A word the hook cannot read, in place of a command word: one word,
 *  named as written. */
function unknownWord(word: ShellWord): ShellWord {
  return {
    text: "$()",
    quoted: true,
    dynamic: true,
    raw: word.raw ?? word.text,
    outputAt: [{ at: 0, quoted: true }],
  };
}

/** A command word with each `pattern` replaced by the item. A word with a
 *  reference or a substitution may hold the pattern in its value: unknown,
 *  unless each value the line gives it is known and holds no pattern. */
function replacedWord(
  word: ShellWord,
  pattern: string,
  item: string | null,
  variables: Variables | undefined,
): ShellWord {
  const unknown = unknownWord(word);
  if (word.outputAt?.length) return unknown;
  if (word.refs?.length) {
    if (word.text.includes(pattern)) return unknown;
    const expansion = variables ? expandVariables(word, variables) : null;
    return !expansion ||
      expansion.unknown ||
      expansion.unresolvable ||
      expansion.results.some((result) => result.text.includes(pattern))
      ? unknown
      : word;
  }
  if (!word.text.includes(pattern)) return word;
  if (item === null) return unknown;
  const text = word.text.split(pattern).join(item);
  // The braces of {} mark the word as an expansion; the item is literal.
  const dynamic = Boolean(
    word.dynamic && /[$`*?[\]{}]/.test(word.text.split(pattern).join("")),
  );
  return { text, quoted: word.quoted, dynamic, raw: text };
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
  // A git prefix assignment gives no payload its value (task 974db8ae).
  const shellVariables = valuesSetOnLine(withoutGitPrefixes(stripped));
  const sameShell = valuePrefix(shellVariables);
  const child = valuePrefix(childVariables(shellVariables));
  const payloads = withNamesExpanded(stripped, parseCommands(stripped))
    .flatMap(commandCandidates)
    .flatMap((candidate) => withFindRuns(candidate, budget, variables))
    .flatMap((candidate) => {
      const prefix = SAME_SHELL_PAYLOADS.includes(candidate.name)
        ? sameShell
        : child;
      return shellPayloads(candidate, variables).map((p) => prefix + p);
    });
  const fromLine = linePayloads(command);
  payloads.push(...fromLine.texts.map((p) => sameShell + p), ...fromLine.calls);
  return [
    command,
    ...payloads.flatMap((p) => commandLines(p, depth + 1, budget)),
  ];
}

/**
 * The lines a command that may run its arguments reads from them (tasks
 * d6c358b2, ad6eac41, 52b95e34): eval "$1" runs one argument, eval "$*"
 * all of them joined. Each literal argument with shell syntax is a line,
 * and the arguments from joinFrom joined are one when there are more than
 * one and none holds a value the hook does not know. A plain word is no
 * other line: "$@" runs it as a command (commandCandidates). at: the
 * indices in args. unseen: the line does not show what runs the arguments,
 * so each line is only a guess (Payload.unseen).
 */
function argumentLines(
  args: ShellWord[],
  joinFrom = 0,
  unseen = false,
): Payload[] {
  const at = args.map((_, k) => k).filter((k) => !args[k].redirect);
  const unknown = (k: number) =>
    Boolean(args[k].refs?.length || args[k].outputAt?.length);
  const lines: Payload[] = at
    .filter((k) => !unknown(k) && FUNCTION_LINE.test(args[k].text))
    .map((k) => ({
      text: args[k].text,
      at: [k],
      ...(unseen ? { unseen } : {}),
    }));
  const joined = at.slice(joinFrom);
  if (lines.length && joined.length > 1 && !joined.some(unknown)) {
    lines.unshift({
      text: joined.map((k) => args[k].text).join(" "),
      at: joined,
      ...(unseen ? { unseen } : {}),
    });
  }
  return lines;
}

/** Whether a script operand is a process substitution: its text is on the
 *  line, also where scriptPayloads cannot read it. */
function holdsScript(word: ShellWord): boolean {
  return /^[<>]\(/.test(word.raw ?? word.text);
}

/** Whether a line shows what a command it names by an expansion runs: the
 *  name is command output ($(echo eval)), or the name may be a shell with a
 *  -c line, a script on stdin or a process substitution. */
function showsScript(name: ShellWord, args: ShellWord[]): boolean {
  return (
    Boolean(name.outputAt?.length) ||
    args.some(
      (word) =>
        word.redirect === "string" ||
        SHELL_COMMAND_FLAG.test(word.text) ||
        holdsScript(word),
    )
  );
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
    const variables = valuesSetOnLine(lineVariables(stripped));
    return (
      withNamesExpanded(stripped, parseCommands(stripped, keepInputTargets))
        .flatMap(keepInputTargets ? candidatesWithRedirects : commandCandidates)
        // xargs reads its runs from the stdin word.
        .flatMap((candidate) => withFindRuns(candidate, budget, variables))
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
            ...(word.stdin ? { stdin: true as const } : {}),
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
