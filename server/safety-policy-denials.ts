/**
 * The refusals the Bash check builds: their reasons, the fix each one
 * shows, and the fixed line a fix round checks (lineFixes).
 */

import { deny, type PolicyDecision } from "./safety-policy-core.ts";
import type { ShellWord } from "./safety-policy-words.ts";
import type { GitEnd } from "./safety-policy-unlisted.ts";

/** The target line's note on the command that writes to the target. */
export function writtenBy(writer: string | undefined): string {
  return writer === undefined ? "" : ` (written by \`${writer}\`)`;
}

/** movedBy: the command name word (as written) that alone left the
 *  directory unknown. writer: the command that writes to the target, when
 *  it is one of its words (not a redirect). */
export function denyShellPath(
  filePath: string,
  nonLiteral: boolean,
  movedBy?: string,
  writer?: string,
): PolicyDecision {
  const named = !nonLiteral && movedBy !== undefined;
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      (nonLiteral
        ? `Reason: Isomux could not resolve the write target because it is not a literal path.\n\n`
        : named
          ? `Reason: Isomux could not resolve the relative write target because the command named by \`${movedBy}\` may change the shell directory.\n\n`
          : `Reason: Isomux could not resolve the relative write target after a shell directory change.\n\n`) +
      `Bash target: ${filePath}${writtenBy(writer)}\n\n` +
      `Tell the member which shell target could not be resolved, and use an absolute write target` +
      (named ? ` or a literal command name.` : `.`),
  );
}

/** A target that starts with a variable a read may find empty
 *  (setBeforeRead): with it empty, the command writes anywhere below /.
 *  name: the reference as written. */
export function denyEmptyStart(
  filePath: string,
  name: string,
  writer?: string,
): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: ${name} may be empty when this command runs, and the command would then write below /.\n\n` +
      `Bash target: ${filePath}${writtenBy(writer)}\n\n` +
      `Set the variable right before the command, in the same block and without \`local\`, or write a literal path.`,
  );
}

/** A word the hook cannot read, in a command that may write or run what
 *  it names. The reason is the same for each word, so a caller can compare
 *  it; the word line names the word as written and its command. */
export function denyUnknownWord(
  word: ShellWord,
  command: string,
): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: Isomux could not read a word of this command: it holds command output or a value Isomux does not know, and the command may read it as an option, a file to write or a command to run.\n\n` +
      `Bash word: ${word.raw ?? word.text} (in \`${command}\`)\n\n` +
      `Tell the member which word Isomux could not read, and write it as a literal.`,
  );
}

/** How a refused unknown word passes, when one change in how it is
 *  written makes it read only (dropReadWords): `fixed` is the word as
 *  rewritten. pattern: the word is a glob bash expands. */
export type Advice =
  | { kind: "quote" | "dash"; fixed: string; pattern: boolean }
  | {
      /** The later options move before the word, and the end of options
       *  goes right before it (laterOptions). */
      kind: "move";
      moved: ShellWord[];
      marker: string;
      pattern: boolean;
      git?: GitEnd;
    }
  | {
      kind: "lead" | "value";
      pattern: boolean;
      option?: string;
      /** A word of git: a name (a branch, a commit) or a path. */
      git?: GitEnd;
    }
  | {
      kind: "join";
      fixed: string;
      option: ShellWord;
      operand: string;
      pattern: boolean;
      git?: GitEnd;
    };

/** How the command may read a word as an option, and the fix: -- before
 *  it, the later options moved before it and the end of options after
 *  them, the pattern quoted (an option's value), the value of curl's --url,
 *  ./ before it, or known text first (no rewrite). Worst last. */
export const OPTION_FIXES = [
  "dash",
  "move",
  "pattern",
  "url",
  "dot",
  "join",
  "lead",
  "value",
] as const;
export type OptionFix = (typeof OPTION_FIXES)[number];
export type Reading = "read" | "quote" | OptionFix;

/** Why an unknown word whose value may start with - is refused. */
const DASH_REASON = `Reason: Isomux could not read a word of this command, and its value may start with -, so the command may read it as an option that writes a file.`;
/** Why a glob is refused where its matches may start with -. */
const GLOB_REASON = `Reason: Bash replaces this word with the names of the files it matches, and the command may read a name that starts with - as an option that writes a file.`;
/** Why a word bash can split is refused. */
const SPLIT_REASON = `Reason: Bash can split a value in this word into more words, and the command may read one as an option or a file to write.`;

/** A refusal of a word with a fix, for the rounds that check the fixed
 *  line (checkBashSafety): the line rewritten, and the refusal that shows
 *  it. */
type LineFix = {
  line: string;
  shown: (line: string, second?: string) => string;
  /** A second way to write the line, shown after the first when the check
   *  allows it too: the word as an operand after --, where the first joins
   *  it to the option before it. */
  second?: string;
};
export const lineFixes = new WeakMap<PolicyDecision, LineFix>();

/** The word line of a refusal: the word as written and its command. */
function wordLine(word: ShellWord, command: string): string {
  return `Bash word: ${word.raw ?? word.text} (in \`${command}\`)`;
}

/** A word that one change in how it is written makes pass: in double
 *  quotes (task 8a808f7d), after --, with ./ first, or as curl's --url
 *  value (tasks 19bcd751, fbfeac7f). With `line`, the line rewritten that
 *  way, which checkBashSafety shows once the check allows it; without, the
 *  word rewritten. */
export function denyFixableWord(
  word: ShellWord,
  command: string,
  advice: Extract<Advice, { fixed: string }>,
  line: string | null,
): PolicyDecision {
  const reason =
    advice.kind === "quote"
      ? SPLIT_REASON
      : advice.pattern
        ? GLOB_REASON
        : DASH_REASON;
  const head = `BLOCKED by Isomux safety hooks\n\n${reason}\n\n${wordLine(word, command)}\n`;
  const decision =
    advice.kind === "quote"
      ? deny(`${head}Quoted: ${advice.fixed}\n\nWrite the word as quoted.`)
      : deny(`${head}Fixed: ${advice.fixed}\n\nWrite the word as fixed.`);
  if (line !== null)
    lineFixes.set(decision, {
      line,
      shown: (fixed) => `${head}Fixed line: ${fixed}\n\nRun the fixed line.`,
    });
  return decision;
}

/** What to do with a word of git the check shows no line for. */
function gitAdvice(end: GitEnd): string {
  if (end === "unnamed")
    return `Write the git command as literal text, such as git push or git remote add. With an expansion there, Isomux cannot tell which command runs and where its options end.`;
  const literal = `Write the word as a literal, such as the branch or commit name`;
  if (end === "path" || end === "--end-of-options")
    return `${literal}. Known text or -- before it can make git read it as a path.`;
  if (end === "none")
    return `${literal}, or start it with known text, such as refs/heads/ for a branch. This git command has no end of options.`;
  return `Write each option of the command before the word, and ${end} right before the word.`;
}

/** An unknown word whose value may start with -, where a later word of the
 *  command can be an option, which `--` would turn into an operand. git:
 *  how the options of a git command end. line: the line with the later
 *  options moved before the word and the end of options after them (task
 *  84e05fad), which checkBashSafety shows once the check allows it. */
export function denyLeadWord(
  word: ShellWord,
  command: string,
  git?: GitEnd,
  line: string | null = null,
): PolicyDecision {
  const head = `BLOCKED by Isomux safety hooks\n\n${DASH_REASON}\n\n${wordLine(word, command)}\n`;
  const decision = deny(
    `${head}\n` +
      (git !== undefined
        ? gitAdvice(git)
        : `Start the word with known text, such as ./ for a file or the full URL. Do not add -- before it: the command would then read a later option as an operand.`),
  );
  if (line !== null)
    lineFixes.set(decision, {
      line,
      shown: (fixed) => `${head}Fixed line: ${fixed}\n\nRun the fixed line.`,
    });
  return decision;
}

/** An unknown word after a short option of a program Isomux has no
 *  grammar of (task 024ad5ad): it may be that option's value, so neither
 *  -- nor joining it is sure to keep its meaning. */
export function denyValueWord(
  word: ShellWord,
  command: string,
  option: string,
): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `${DASH_REASON}\n\n` +
      `${wordLine(word, command)}\n\n` +
      `Isomux does not know whether the word is the value of ${option}. Write the value as a literal, or start it with known text.`,
  );
}

/** An unknown word after a long option of a program Isomux has no grammar
 *  of: the fix joins it to the option when it is its value, and puts --
 *  before it when it is an operand (task 024ad5ad). */
export function denyJoinWord(
  word: ShellWord,
  command: string,
  option: string,
  joined: string,
  operand: string,
  line: string | null,
  second: string | null,
  git?: GitEnd,
): PolicyDecision {
  // A git word is often a name, which ./ would make a path.
  const otherwise =
    git !== undefined
      ? `Otherwise write the word as a literal.`
      : `Otherwise start the word with known text, such as ./ for a file.`;
  const head = `BLOCKED by Isomux safety hooks\n\n${DASH_REASON}\n\n${wordLine(word, command)}\n`;
  const decision = deny(
    operand
      ? `${head}If the word is the value of ${option}, write: ${joined}\nIf it is an operand, write: ${operand}\n\nWrite the word in the form that matches.`
      : `${head}If the word is the value of ${option}, write: ${joined}\n\n${otherwise}`,
  );
  if (line !== null)
    lineFixes.set(decision, {
      line,
      ...(second !== null ? { second } : {}),
      shown: (fixed, other) =>
        `${head}If the word is the value of ${option}, run: ${fixed}\n` +
        (other !== undefined
          ? `If it is an operand, run: ${other}\n\nRun the line that matches.`
          : `\n${otherwise}`),
    });
  return decision;
}

/** A sqlite3 call whose text may write a file or run a command, without
 *  -safe (task 024ad5ad). line: the line with -safe added. */
export function denySqliteText(line: string | null): PolicyDecision {
  const head =
    `BLOCKED by Isomux safety hooks\n\n` +
    `Reason: sqlite3 can write files and run commands from its SQL and dot commands, and Isomux cannot check that in this text. With -safe, sqlite3 refuses them itself.\n`;
  const decision = deny(
    `${head}\nAdd -safe after sqlite3. To only read a database, add -readonly too.`,
  );
  if (line !== null)
    lineFixes.set(decision, {
      line,
      shown: (fixed) => `${head}\nFixed line: ${fixed}\n\nRun the fixed line.`,
    });
  return decision;
}

/** sqlite3 -safe with -nonce or -unsafe-testing, which turn it off. */
export function denySqliteNonce(): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: sqlite3 can write files and run commands from its SQL and dot commands, and -nonce and -unsafe-testing let it do so with -safe.\n\n` +
      `Remove -nonce and -unsafe-testing.`,
  );
}

/** sqlite3 -A, which writes the files of an archive even with -safe. */
export function denySqliteArchive(): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: sqlite3 -A writes the files of an archive, and Isomux cannot check which.\n\n` +
      `Tell the member which command Isomux refused. sqlite3 -At only lists the archive.`,
  );
}

/** A patch run whose diff Isomux cannot read (task 024ad5ad). */
export function denyPatchText(why: "file" | "ed"): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      (why === "ed"
        ? `Reason: patch runs an ed script here, which can run commands, and Isomux cannot check it.\n\n` +
          `Give a unified diff (diff -u, git diff) as a heredoc on the same line.`
        : `Reason: patch writes the files its diff names, and Isomux cannot read a diff from a file.\n\n` +
          `Apply the file with git apply, or give the diff as a heredoc on the same line (patch -p1 <<'EOF' … EOF).`),
  );
}

/** An option that runs a program, or sets a write Isomux does not read
 *  (sort --compress-program, wget -e; task fbfeac7f). */
export function denyCodeOption(
  option: string,
  command: string,
): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: Isomux cannot check what this option makes the command run or write.\n\n` +
      `Bash option: ${option} (in \`${command}\`)\n\n` +
      `Tell the member which option Isomux refused, and do that step without it.`,
  );
}

/** Text a runner reads as commands in a grammar Isomux does not read: a
 *  makefile, a screenrc or an ssh config on the line, perl in a parallel
 *  replacement string, a tmux format as a command (task 00dfd2b1). */
export function denyRunnerText(word: string, command: string): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: Isomux cannot read the commands this text makes \`${command}\` run.\n\n` +
      `Bash word: ${word} (in \`${command}\`)\n\n` +
      `Tell the member which word Isomux refused. Write the text to a file and pass that file instead, or do that step without it.`,
  );
}

/** A write a program may make to any path because of one option or mode
 *  (task 62ca8f2b): the reason names it and tells how to write below a
 *  known folder. */
export function denyAnyPath(
  why: { option: string; fix: string },
  writer: string | undefined,
): PolicyDecision {
  const command = [writer, why.option].filter(Boolean).join(" ");
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: Isomux cannot tell which files ${command ? `\`${command}\`` : "this command"} writes: they can be any path. ${why.fix}\n\n` +
      `Tell the member which command Isomux refused, and write it as the reason says.`,
  );
}

/** A variable a program reads options from (TAR_OPTIONS, GZIP; task
 *  dcfc28eb). */
export function denyOptionVariable(
  name: string,
  command: string,
): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: Isomux cannot check what this variable makes the command run or write.\n\n` +
      `Bash variable: ${name} (in \`${command}\`)\n\n` +
      `Tell the member which variable Isomux refused, and do that step without it.`,
  );
}

export function denySedScript(script: string): PolicyDecision {
  return deny(
    `BLOCKED by Isomux safety hooks\n\n` +
      `Reason: Isomux cannot check what this sed script writes, reads or runs.\n\n` +
      `Bash target: ${script}\n\n` +
      `Tell the member which sed script Isomux refused, and do that step without sed.`,
  );
}
