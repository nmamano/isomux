/**
 * The Bash check: which rule denies a line, and the fixed line a refusal
 * shows.
 */

import {
  type AgentShell,
  allow,
  deny,
  denyMessage,
  denyPastCap,
  type PolicyDecision,
} from "./safety-policy-core.ts";
import {
  denyOptionVariable,
  denyUnknownWord,
  lineFixes,
} from "./safety-policy-denials.ts";
import {
  ASSIGNMENT,
  type EffectiveCommand,
  type EvaluationMemo,
  memo,
  setEvaluationMemo,
  type ShellWord,
} from "./safety-policy-words.ts";
import {
  ALIAS_WORK_CAP,
  DOT_READING_CAP,
  PAYLOAD_READ_CAP,
  PAYLOAD_TEXT_CAP,
  WORD_READING_CAP,
} from "./safety-policy-expansion.ts";
import { commandFunctions } from "./safety-policy-functions.ts";
import { parseCommands } from "./safety-policy-shell.ts";
import { stripHeredocBodies, TooDeep } from "./safety-policy-scan.ts";
import {
  collectCommands,
  commandLines,
  findRunsPastCap,
  gitUnreadSetting,
  linePayloads,
  withNamesExpanded,
  xargsRunLists,
} from "./safety-policy-payloads.ts";
import { writerVariables } from "./safety-policy-writers.ts";
import { READER_OPTION_VARIABLES } from "./safety-policy-unlisted.ts";
import { shellWriteDecision } from "./safety-policy-write-flow.ts";
import {
  bashForeignEnvironWord,
  bashPrintsEnvironments,
  bashProcSearchRoot,
  bashSensitiveReadTarget,
  checkOutboundTunnel,
  checkProcessKill,
  denyBashSecretRead,
  denyProcSearch,
  destructiveReason,
  ENVIRON_REASON,
  type SensitiveFiles,
  sensitiveFiles,
  systemctlReason,
  usesAdminSocket,
} from "./safety-policy-rules.ts";
import { readCheck } from "./safety-policy-read-flow.ts";
import { denyUnreadValue } from "./safety-policy-programs.ts";

export function denyUnverifiablePath(
  toolName: string,
  rule: string,
): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: Isomux could not tell which file ${toolName} would touch, so it could not check ` +
      `it against ${rule}. Guarded tools are denied rather than waved through when their input ` +
      `shape isn't recognized.\n\n` +
      `Tell the member which tool and which input fields hit this, so the guard can be updated.`,
  );
}

/** How many words of one line a refusal fixes in turn. */
const FIX_ROUNDS = 8;

/**
 * The check of a Bash command. A refusal of a word that one change in how
 * it is written makes pass shows the line with that change, once the check
 * allows the line: each round fixes the next refused word. When no round
 * gives a line the check allows, the refusal is the one that stopped the
 * rounds, which names what no rewrite fixes (task fbfeac7f).
 */
export function checkBashSafety(
  commandValue: unknown,
  cwd: unknown,
  codexHome: string | null | undefined,
  shell: AgentShell,
): PolicyDecision {
  const first = checkBashOnce(commandValue, cwd, codexHome, shell);
  const pending = lineFixes.get(first);
  if (!pending) return first;
  // The line each round of fixes ends at, and the check's last word on it.
  const settle = (start: string) => {
    let line = start;
    let last: PolicyDecision = first;
    for (let round = 0; round < FIX_ROUNDS; round++) {
      const next = checkBashOnce(line, cwd, codexHome, shell);
      if (next.decision === "allow") return { line, last: null };
      last = next;
      const more = lineFixes.get(next);
      if (!more) break;
      line = more.line;
    }
    return { line, last };
  };
  const { line, last } = settle(pending.line);
  if (last === null) {
    const second = pending.second === undefined ? null : settle(pending.second);
    return {
      decision: "deny",
      reason: pending.shown(
        line,
        second && second.last === null ? second.line : undefined,
      ),
      fix: line,
    };
  }
  // The refusal no rewrite fixes holds for the line as written too: it
  // names the word or target that blocks it. Its echo shows that line.
  if (last.decision !== "deny") return last;
  return {
    decision: "deny",
    reason: last.reason.replaceAll(
      `\n\nCommand: ${line}`,
      `\n\nCommand: ${String(commandValue)}`,
    ),
  };
}

/** The check of one line as bash reads it. When a program that may have no
 *  [[ (dash) runs a line with a test in it, also as that program reads it
 *  (EvaluationMemo.splitTests). */
function checkBashOnce(
  commandValue: unknown,
  cwd: unknown,
  codexHome: string | null | undefined,
  shell: AgentShell,
): PolicyDecision {
  const { decision, splits } = checkBashReading(
    commandValue,
    cwd,
    codexHome,
    shell,
    false,
  );
  return decision.decision === "allow" && splits
    ? checkBashReading(commandValue, cwd, codexHome, shell, true).decision
    : decision;
}

function checkBashReading(
  commandValue: unknown,
  cwd: unknown,
  codexHome: string | null | undefined,
  shell: AgentShell,
  splitTests: boolean,
): { decision: PolicyDecision; splits: boolean } {
  const outer = memo;
  const line = typeof commandValue === "string" ? commandValue : undefined;
  const fresh = (): EvaluationMemo => ({
    command: line,
    ...(splitTests ? { splitTests } : {}),
    parses: Array.from({ length: 8 }, () => new Map<string, ShellWord[][]>()),
    lines: new Map(),
    commands: [0, 1].map(() => new Map<string, EffectiveCommand[]>()),
    candidates: new WeakMap(),
    variables: new Map(),
    linePayloads: new Map(),
    pastWalkCap: false,
    calls: new WeakMap(),
    payloads: {
      left: PAYLOAD_READ_CAP,
      text: PAYLOAD_TEXT_CAP + 4 * String(commandValue).length,
    },
    wordReadingLeft: WORD_READING_CAP,
    dotReadingsLeft: DOT_READING_CAP,
    aliasWorkLeft: ALIAS_WORK_CAP,
  });
  setEvaluationMemo(fresh());
  try {
    if (line !== undefined) {
      memo!.functions = commandFunctions(line, fresh);
      memo!.stripped = stripHeredocBodies(line);
    }
    const decision = checkBashCommand(commandValue, cwd, codexHome, shell);
    return {
      decision,
      splits: Boolean(memo!.sawTest && memo!.otherShell),
    };
  } catch (error) {
    // Nested past NESTING_CAP, or past a budget of the line: no check sees
    // every command the line may run.
    if (error instanceof TooDeep)
      return { decision: denyPastCap(), splits: false };
    throw error;
  } finally {
    setEvaluationMemo(outer);
  }
}

/** The first offset in a word where a value the hook does not know
 *  starts, or Infinity. */
function unknownOffset(word: ShellWord): number {
  return Math.min(
    ...(word.refs ?? []).map((ref) => ref.at),
    ...(word.outputAt ?? []).map((output) => output.at),
  );
}

/**
 * A word of env the hook cannot read (task dcfc28eb): before the command,
 * it may be an option (-S runs a split string, -C changes the folder) or
 * set any name, and an -S value is a command line. A value of a literal
 * NAME= sets only that name. -a/--argv0 takes a value (coreutils 9.5).
 */
function envUnreadWord(args: ShellWord[]): ShellWord | null {
  const words = args.filter((word) => !word.redirect);
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const text = word.text;
    const unknownAt = unknownOffset(word);
    if (text === "--") {
      const next = words[i + 1];
      return next && Number.isFinite(unknownOffset(next)) ? next : null;
    }
    // A bare - is -i.
    if (text === "-") continue;
    if (text.startsWith("-")) {
      if (Number.isFinite(unknownAt)) return word;
      let value: ShellWord | undefined;
      let split = false;
      if (text.startsWith("--")) {
        const eq = text.indexOf("=");
        const bare = (eq === -1 ? text : text.slice(0, eq)).slice(2);
        const long = ["unset", "chdir", "split-string", "argv0"].find((name) =>
          name.startsWith(bare),
        );
        if (!long) continue;
        split = long === "split-string";
        value = eq === -1 ? words[++i] : undefined;
      } else
        for (let j = 1; j < text.length; j++) {
          if (!"uCSa".includes(text[j])) continue;
          split = text[j] === "S";
          if (j === text.length - 1) value = words[++i];
          break;
        }
      if (split && value && Number.isFinite(unknownOffset(value))) return value;
      continue;
    }
    const eq = text.indexOf("=");
    if (unknownAt < (eq === -1 ? text.length : eq)) return word;
    if (eq !== -1 && ASSIGNMENT.test(text)) continue;
    return null;
  }
  return null;
}

/**
 * A variable a program on the line reads options from, that the line
 * names in any word as bash gives it (TAR_OPTIONS=..., export, read; task
 * dcfc28eb), and an env word the hook cannot read.
 */
function environmentDecision(command: string): PolicyDecision | null {
  const texts = new Set<string>();
  for (const line of commandLines(command)) {
    const stripped = stripHeredocBodies(line);
    for (const words of withNamesExpanded(
      stripped,
      parseCommands(stripped, true, true),
    ))
      for (const word of words) texts.add(word.text);
  }
  // Every command the line runs, also through find -exec and xargs.
  const programs = new Set<string>();
  for (const candidate of collectCommands(command)) {
    programs.add(candidate.name);
    if (candidate.name !== "env") continue;
    const word = envUnreadWord(candidate.args);
    if (word) return denyUnknownWord(word, "env");
  }
  for (const program of programs)
    for (const name of [
      ...writerVariables(program),
      ...(READER_OPTION_VARIABLES[program] ?? []),
    ])
      for (const text of texts)
        if (
          text === name ||
          text.startsWith(`${name}=`) ||
          text.startsWith(`${name}+=`)
        )
          return denyOptionVariable(name, program);
  return null;
}

/** The refusal of a line that reads a secret or another process's
 *  environment, or null. */
function readDecision(
  command: string,
  cwd: unknown,
  isSensitive: SensitiveFiles,
): PolicyDecision | null {
  // Check sensitive file reads via shell commands (cat .env, grep KEY .env,
  // sed -n 1p id_rsa, ...). Runs on the RAW command, not quote-blanked text: the
  // reader grammar needs the words themselves, quotes resolved rather than
  // blanked, and a wrapper or `bash -c` payload hides the reader entirely.
  const environWord = bashForeignEnvironWord(command, cwd);
  if (environWord !== null || bashPrintsEnvironments(command))
    return denyMessage(ENVIRON_REASON, command, "none");

  const procSearch = bashProcSearchRoot(command, cwd);
  if (procSearch !== null) return denyProcSearch(procSearch, "Bash");

  const secretTarget = bashSensitiveReadTarget(command, cwd, isSensitive);
  return secretTarget ? denyBashSecretRead(secretTarget, command) : null;
}

function checkBashCommand(
  commandValue: unknown,
  cwd: unknown,
  codexHome: string | null | undefined,
  shell: AgentShell,
): PolicyDecision {
  const command = commandValue;
  if (typeof command !== "string" || !command) return allow();

  // Past the budget no check follows every find list, so refuse first.
  if (findRunsPastCap(command)) return denyPastCap();
  // Past the wrapper or candidate budget no check sees every command the
  // line may run.
  if (memo?.pastWalkCap) return denyPastCap();

  // Before the write check: a git call that reads a secret also names it as
  // a word the write check refuses, with the wrong reason.
  const isSensitive = sensitiveFiles(codexHome);
  const read = readDecision(command, cwd, isSensitive);
  if (read) return read;

  // The walk of the write check judges each command's reads too, in the
  // folders and with the values it knows, and before the command's writes.
  const reads = readCheck(command, cwd, isSensitive, shell.home);
  const walked = shellWriteDecision(command, cwd, shell, reads);
  if (walked) return walked;
  const search = reads.unjudged();
  if (search) return search;

  const systemctl = systemctlReason(command, shell.units);
  if (systemctl) return denyMessage(systemctl, command);

  // Check process kills. This one gets the raw command: it does its own
  // quote handling (quoted payloads hide a command word, quoted prose does not
  // reach command position), which blanket quote stripping would defeat.
  const killReason = checkProcessKill(command);
  if (killReason) return denyMessage(killReason, command);

  if (usesAdminSocket(command)) {
    return denyMessage(
      `The Isomux admin socket mints owner sign-in links, and an ` +
        `agent may not use it. This text check covers recognized command ` +
        `forms only.`,
      command,
      "none",
    );
  }

  const tunnel = checkOutboundTunnel(command);
  if (tunnel) {
    return denyMessage(
      `An agent may not open a tunnel (\`${tunnel.form}\`). ` +
        `This text check covers recognized command forms only; a renamed binary ` +
        `or interpreter can bypass it.`,
      command,
    );
  }

  const environment = environmentDecision(command);
  if (environment) return environment;

  // Each command is judged on its own: a safe fragment such as
  // `git checkout -b x` must not let `&& git reset --hard` through with it.
  // The parser supplies the commands, so a `bash -c` payload and a
  // substitution inside double quotes are judged as well, and a quoted
  // flag reads as the flag.
  const runsLn = collectCommands(command).some((cmd) => cmd.name === "ln");
  for (const line of commandLines(command)) {
    const stripped = stripHeredocBodies(line);
    for (const words of withNamesExpanded(
      stripped,
      parseCommands(stripped, true, true),
    )) {
      const reason =
        destructiveReason(words, runsLn) ??
        xargsRunLists(stripped, words)
          .map((run) => destructiveReason(run, runsLn, true))
          .find(Boolean);
      if (reason) return denyMessage(reason, command);
    }
  }

  // The checks above can build lists the first walk did not (an expanded
  // payload, for example), and each list has its own walk budgets. Read
  // the flag again so that no check order can let a cut walk through.
  if (memo?.pastWalkCap) return denyPastCap();
  // Last, so that a check that reads the line gives its own reason first.
  const gitReason = commandLines(command).map(gitUnreadSetting).find(Boolean);
  if (gitReason) return denyMessage(gitReason, command);
  if (commandLines(command).some((line) => linePayloads(line).unknown))
    return denyUnreadValue(command);
  return allow();
}
