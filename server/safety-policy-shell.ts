/**
 * The Bash command parser: the words of each command of a line, the text a
 * command pipes on, and the functions a line defines.
 */

import { printfOutput } from "./shell-printf.ts";
import { COMMAND_KEYWORDS } from "./shell-wrappers.ts";
import {
  ASSIGNMENT,
  memo,
  memoized,
  type ShellSyntax,
  type ShellWord,
  wholeLine,
} from "./safety-policy-words.ts";
import {
  type Condition,
  arithmeticEnd,
  arithmeticExpansion,
  backtickBody,
  CaseScan,
  conditionEnd,
  decodeAnsiC,
  matchClose,
  NESTING_CAP,
  spanSubstitutions,
  TooDeep,
} from "./safety-policy-scan.ts";

// A function's name as bash 5.2 takes it, written with \ escapes.
const FUNCTION_NAME = String.raw`((?:[^\s;&|()<>'"\`$=\\]|\\.)+)`;
const DEFINITIONS = [
  new RegExp(
    String.raw`(?:^|[\s;&|(){}!])${FUNCTION_NAME}[ \t]*\([ \t]*\)`,
    "g",
  ),
  new RegExp(String.raw`(?:^|[\s;&|(){}!])function[ \t]+${FUNCTION_NAME}`, "g"),
  // A function a child bash imports from its environment.
  /BASH_FUNC_([^\s=%(]+)(?:%%|\(\))=/g,
];
// A definition whose name holds an expansion: $N() or function $N. Not
// ${f() or ${x.y(), JavaScript text that is a bad substitution in bash,
// dash and busybox sh (task 3a4e2b4c).
const UNKNOWN_DEFINITION =
  /(?:\$(?!\{[A-Za-z_][\w.]*[ \t]*\()\{?[\w@*#?!-][^\s;&|()<>'"$]*[ \t]*\([ \t]*\)|(?:^|[\s;&|(){}!])function[ \t]+[^\s;&|()<>]*[$`])/;

/**
 * The names a command may define as functions (task d6c358b2): NAME() and
 * function NAME, in the line as written and in the text of each word it
 * parses to (an eval or bash -c payload, a $'...' word), and
 * BASH_FUNC_NAME%%= in a child's environment. An over-read: text that only
 * looks like a definition adds a name. "any": a definition whose name the
 * hook cannot read, so any command may be a function.
 */
export function lineFunctions(command: string): Set<string> | "any" {
  const names = new Set<string>();
  // A word's text gains a ( only from $'...'.
  if (!/\(|function|BASH_FUNC_|\$'/.test(command)) return names;
  const texts = [
    command,
    ...parseCommands(command).flatMap((words) =>
      words.map((word) => word.text),
    ),
  ];
  for (const text of texts) {
    if (!/\(|function|BASH_FUNC_/.test(text)) continue;
    if (UNKNOWN_DEFINITION.test(text)) return "any";
    for (const pattern of DEFINITIONS)
      for (const match of text.matchAll(pattern))
        names.add(match[1].replace(/\\(.)/g, "$1"));
  }
  return names;
}

/** Moves the word spans of a nested parse (its substitutions too) by
 *  offset, into the text that holds it; null removes them. backquoted
 *  marks the words of a backtick body. A rewrite checks that the line at
 *  a span holds the word as written, so a wrong span gives no fix. */
function placeWords(
  nodes: ShellSyntax[],
  offset: number | null,
  backquoted = false,
): void {
  for (const node of nodes) {
    if (!("words" in node)) continue;
    for (const word of node.words) {
      if (backquoted) word.backquoted = true;
      if (!word.span) continue;
      if (offset === null) delete word.span;
      else word.span = [word.span[0] + offset, word.span[1] + offset];
    }
    for (const nested of node.substitutions)
      placeWords(nested, offset, backquoted);
  }
}

/**
 * Parse a command line into the words of each command it runs, honoring quotes.
 *
 * Quoting is the whole point: a separator inside quotes is DATA, so
 * `echo "prose; pkill -f bun"` must stay one `echo` with one argument, while
 * `bash -c 'pkill -f bun'` really does execute pkill. Deleting quote characters
 * globally cannot tell those apart, so instead quoted spans are consumed into a
 * single word and only `bash -c`-style payloads are re-parsed (by the caller,
 * which knows it is looking at an interpreter).
 *
 * Command substitutions are parsed as commands in their own right - they run.
 * Inside single quotes they don't, which falls out of consuming those spans
 * whole. The substitution leaves a `$()` placeholder in the surrounding word so
 * it still reads as "not a literal PID".
 *
 * A [[ ]] is one command (task 704de0c3): its && || ( ) < and > are words of
 * it, and only the substitutions in it run. See EvaluationMemo.splitTests
 * for a line a shell with no [[ may run.
 */
export function parseCommands(
  cmd: string,
  keepInputTargets = false,
  keepOutputTargets = false,
  syntax?: ShellSyntax[],
): ShellWord[][] {
  return parseText(
    cmd,
    keepInputTargets,
    keepOutputTargets,
    syntax,
    wholeLine(cmd),
  );
}

/** parseCommands. own: the text is the whole command or a substitution in
 *  it, not a line it runs. */
function parseText(
  cmd: string,
  keepInputTargets: boolean,
  keepOutputTargets: boolean,
  syntax: ShellSyntax[] | undefined,
  own: boolean,
): ShellWord[][] {
  // A guard only: each nested parse sits in a span matchClose has already
  // matched to its full depth, and it throws first. Backticks, which skip
  // matchClose, double their escapes per level.
  if (parseDepth >= NESTING_CAP) throw new TooDeep();
  parseDepth++;
  try {
    // A syntax call fills the caller's array, so it always parses.
    if (!memo || syntax)
      return parseUncached(
        cmd,
        keepInputTargets,
        keepOutputTargets,
        syntax,
        own,
      );
    return memoized(
      memo.parses[
        Number(keepInputTargets) +
          2 * Number(keepOutputTargets) +
          4 * Number(own)
      ],
      cmd,
      () =>
        parseUncached(cmd, keepInputTargets, keepOutputTargets, undefined, own),
    );
  } finally {
    parseDepth--;
  }
}
let parseDepth = 0;

/** A reserved word after which a command starts. */
const opensCommand = (word: ShellWord) =>
  !word.quoted &&
  (COMMAND_KEYWORDS.includes(word.text) || word.text === "time");

// The words of a [[ ]] after which a term starts: !( is a ! and a group.
const TERM_OPENERS = ["[[", "&&", "||", "(", "!"];

/** A word as written, with the line continuations bash removes taken out. */
const joinedLines = (raw: string) => raw.replaceAll("\\\n", "");

function parseUncached(
  cmd: string,
  keepInputTargets: boolean,
  keepOutputTargets: boolean,
  syntax: ShellSyntax[] | undefined,
  own: boolean,
): ShellWord[][] {
  const commands: ShellWord[][] = [];
  let words: ShellWord[] = [];
  let cur = "";
  let curQuoted = false;
  let curDynamic = false;
  let curRefs: { at: number; quoted: boolean }[] = [];
  let curQuotedAt: number[] = [];
  let curOutputAt: { at: number; quoted: boolean }[] = [];
  let substitutions: ShellSyntax[][] = [];
  let arithmetic: string[] = [];
  let dropWord = false; // set after a redirection operator: its target is noise
  let redirected = false; // a redirect of this command came before
  let keepAsRedirect: false | "input" | "output" | "string" | "dup" = false;
  let arrow = false; // the redirect's operator ends -> or =>
  // The text the previous command of a pipeline writes (pipedText).
  let pipeInto: ShellWord | null = null;
  // The command's own fd-0 redirect, last one wins: the here-string word,
  // "other" for a file, a descriptor or a heredoc not read, or null.
  let stdinSource: ShellWord | "other" | null = null;
  let stdinPending = false;
  // The same for the syntax node, with the word of a file.
  let stdinRedirect: ShellWord | "other" | undefined;
  let lastWords: ShellWord[] = [];
  // The output of each open { } or ( ) group (groupOutput): what each
  // command whose output is the group's own writes, where the check reads
  // it. closedGroup: the group the last command closed, if a pipe follows.
  const groups: GroupPiece[][] = [];
  let closedGroup: GroupPiece[] | null = null;
  // Whether the last command gave its group a piece: a pipe after it takes
  // that output instead.
  let recorded = false;
  const closeGroup = () => {
    const pieces = groups.pop();
    closedGroup = null;
    if (!pieces) return;
    groups.at(-1)?.push(...pieces);
    closedGroup = pieces;
  };
  // The last [[ ]] read, and whether i is in it, its ]] included.
  let test: Condition | null = null;
  const inTest = () => test !== null && i < test.end;
  // No [[ before this index starts a test: one before it failed here.
  let noTestBefore = 0;
  // Where the command stands for a reserved word, after its first `scanned`
  // words. It takes them where the parser asks. The words of a test that was
  // read are left out: testRead puts the scan after its ]].
  let scan = new CaseScan();
  let scanned = 0;
  const scanWords = (end = words.length) => {
    for (; scanned < end; scanned++) {
      const { quoted, raw, span, text } = words[scanned];
      if (test && span && span[0] < test.end) continue;
      scan.word(!quoted && joinedLines(raw ?? "") === text ? text : null);
    }
  };
  // Whether bash reads a [[ that comes now as a reserved word.
  const startsTest = (): boolean => {
    scanWords();
    scan.word("[[");
    scanned++;
    return scan.opensTest();
  };
  // Whether i is in the ( ) of NAME=( ), whose words are data.
  let inArray = false;
  let wordStart = -1;
  let i = 0;
  const mark = () => {
    if (wordStart < 0) wordStart = i;
  };

  const endWord = () => {
    const raw = wordStart < 0 ? cur : cmd.slice(wordStart, i);
    const span: [number, number] | null = wordStart < 0 ? null : [wordStart, i];
    wordStart = -1;
    // An explicit empty word (`''`, `""`) is still an argument: `git -C ''`
    // gives -C its value rather than the next word.
    if (!cur && !curQuoted) return;
    const plain = !curQuoted && joinedLines(raw) === cur && !dropWord;
    // [[ is a reserved word only where a command starts (not after \if).
    if (
      plain &&
      cur === "[[" &&
      !inTest() &&
      i >= noTestBefore &&
      !redirected &&
      (own || !memo?.splitTests) &&
      startsTest()
    ) {
      const found = conditionEnd(cmd, i);
      if ("end" in found) {
        scan.testRead();
        test = found;
        if (!own && memo) memo.sawTest = true;
      } else noTestBefore = found.failed;
    }
    const expansion = {
      ...(curRefs.length ? { refs: curRefs } : {}),
      ...(curQuotedAt.length ? { quotedAt: curQuotedAt } : {}),
      ...(curOutputAt.length ? { outputAt: curOutputAt } : {}),
    };
    // A word such as `then` after ]] starts a command with no separator
    // before it (task a40c9aa2).
    let next: ShellWord | undefined;
    if (!dropWord) {
      words.push({
        text: cur,
        quoted: curQuoted,
        dynamic: curDynamic,
        raw,
        ...(span ? { span } : {}),
        ...(redirected ? { afterRedirect: true } : {}),
        ...expansion,
      });
      if (plain && words.length > 1 && !redirected && !inTest() && !inArray) {
        scanWords(words.length - 1);
        if (scan.continues(cur)) next = words.pop();
      }
    } else if (
      keepAsRedirect &&
      // `>&WORD` duplicates a descriptor when WORD is a number or `-`, and
      // otherwise writes the file WORD, as `&>` does.
      !(keepAsRedirect === "dup" && !curQuoted && /^(?:\d+-?|-)$/.test(cur))
    ) {
      const word: ShellWord = {
        text: cur,
        quoted: curQuoted,
        dynamic: curDynamic,
        redirect: keepAsRedirect === "dup" ? "output" : keepAsRedirect,
        ...(arrow ? { arrow: true as const } : {}),
        raw,
        ...expansion,
      };
      words.push(word);
      if (stdinPending) stdinRedirect = word;
      if (stdinPending && keepAsRedirect === "string") stdinSource = word;
    }
    stdinPending = false;
    if (dropWord) redirected = true;
    dropWord = false;
    keepAsRedirect = false;
    arrow = false;
    cur = "";
    curQuoted = false;
    curDynamic = false;
    curRefs = [];
    curQuotedAt = [];
    curOutputAt = [];
    if (!next) return;
    endCommand();
    syntax?.push({ operator: ";" });
    words.push(next);
  };
  /** An operator of a [[ ]] at i, as a word of it. */
  const testOperator = (operator: string) => {
    mark();
    cur = operator;
    i += operator.length;
    endWord();
  };
  const endCommand = () => {
    endWord();
    // A redirect with no target ends here (bash refuses it): the first word
    // of the next command is not its target.
    dropWord = false;
    keepAsRedirect = false;
    arrow = false;
    // The pipe is stdin unless an fd-0 redirect of the command replaces it.
    if (pipeInto !== null && words.length) {
      // cat passes on the word that was its own stdin.
      const piped: ShellWord = { ...pipeInto };
      delete piped.stdin;
      if (stdinSource === null) piped.stdin = true;
      words.push(piped);
    }
    if (stdinSource !== null && stdinSource !== "other") {
      const at = words.indexOf(stdinSource);
      if (at !== -1) words[at] = { ...stdinSource, stdin: true };
    }
    stdinSource = null;
    stdinPending = false;
    pipeInto = null;
    // The command after `{`, `then` or `do` writes into the pipe.
    const start = words.findIndex(
      (word) => word.quoted || !COMMAND_KEYWORDS.includes(word.text),
    );
    lastWords = start === -1 ? [] : words.slice(start);
    recorded = false;
    if (words.length) {
      const opens = !words[0].quoted && words[0].text === "{";
      const body = opens ? words.slice(1) : words;
      if (opens) groups.push([]);
      if (body.length && !body[0].quoted && body[0].text === "}") closeGroup();
      else if (body.length) {
        closedGroup = null;
        const piece = groupPiece(body);
        if (piece && groups.length) {
          groups.at(-1)!.push(piece);
          recorded = true;
        }
      }
    }
    if (words.length) commands.push(words);
    if (words.length || substitutions.length || arithmetic.length)
      syntax?.push({
        words,
        substitutions,
        ...(arithmetic.length ? { arithmetic } : {}),
        ...(stdinRedirect ? { stdin: stdinRedirect } : {}),
      });
    stdinRedirect = undefined;
    words = [];
    scan = new CaseScan();
    scanned = 0;
    redirected = false;
    substitutions = [];
    arithmetic = [];
  };
  // A span that is not a command line (spanSubstitutions): its command
  // substitutions run, and its arithmetic may assign names.
  // Its words have no place in cmd: a refusal cannot rewrite them.
  const parseSpan = (text: string, isArithmetic: boolean, quoted = false) => {
    const span = spanSubstitutions(text, isArithmetic, quoted);
    for (const body of span.commands) {
      const nested: ShellSyntax[] = [];
      commands.push(
        ...parseText(
          body,
          keepInputTargets,
          keepOutputTargets,
          syntax ? nested : undefined,
          own,
        ),
      );
      if (syntax) {
        placeWords(nested, null);
        substitutions.push(nested);
      }
    }
    arithmetic.push(...span.arithmetic);
  };
  // A command line in cmd from start to end ($( ), <( ), >( ) or a
  // backtick body): its commands run. With syntax, its word spans are
  // offsets in cmd, so a refusal can rewrite a word in it (task 974db8ae).
  // A backtick body bash reads with backslashes removed (backtickBody)
  // comes as text: its words have no place in cmd.
  const parseBody = (
    start: number,
    end: number,
    backquoted = false,
    text = cmd.slice(start, end),
  ) => {
    const nested: ShellSyntax[] = [];
    commands.push(
      ...parseText(
        text,
        keepInputTargets,
        keepOutputTargets,
        syntax ? nested : undefined,
        own,
      ),
    );
    if (!syntax) return;
    const placed = text === cmd.slice(start, end);
    placeWords(nested, placed ? start : null, backquoted);
    substitutions.push(nested);
  };

  while (i < cmd.length) {
    const ch = cmd[i];
    // A # where a word would start is a comment to the end of the line; in
    // a word, or after an empty quote (a#b, ""#), it is a character.
    if (ch === "#" && wordStart < 0) {
      while (i < cmd.length && cmd[i] !== "\n") i++;
      continue;
    }
    // A line continuation before a word is not part of it.
    const continuation = ch === "\\" && cmd[i + 1] === "\n";
    if (!" \t;|&\n()<>".includes(ch) && !continuation) mark();

    // $(( )) and $[ ] give a number: only the substitutions in them run.
    const expansion = arithmeticExpansion(cmd, i);
    if (expansion) {
      parseSpan(expansion.body, true);
      curDynamic = true;
      cur += "$()";
      i = expansion.end + 1;
      continue;
    }
    if (ch === "$" && cmd[i + 1] === "(") {
      const end = matchClose(cmd, i + 1, "command");
      parseBody(i + 2, end);
      curDynamic = true;
      curOutputAt.push({ at: cur.length, quoted: false });
      cur += "$()";
      i = end + 1;
      continue;
    }
    if (ch === "`") {
      const { end: stop, body } = backtickBody(cmd, i, false);
      parseBody(i + 1, stop, true, body);
      curDynamic = true;
      curOutputAt.push({ at: cur.length, quoted: false });
      cur += "``";
      i = stop + 1;
      continue;
    }
    if (ch === "$" && cmd[i + 1] === "'") {
      // ANSI-C quoting: `$'--hard'` is the word `--hard`. Nothing inside runs.
      const { text, end } = decodeAnsiC(cmd, i + 2);
      curQuotedAt.push(cur.length);
      cur += text;
      curQuoted = true;
      i = end + 1;
      continue;
    }
    if (ch === "'") {
      // Single quotes are literal all the way to the closing quote.
      const end = cmd.indexOf("'", i + 1);
      const stop = end === -1 ? cmd.length : end;
      curQuotedAt.push(cur.length);
      cur += cmd.slice(i + 1, stop);
      curQuoted = true;
      i = stop + 1;
      continue;
    }
    if (ch === '"') {
      // Double quotes keep substitutions live, so walk them rather than slice.
      curQuoted = true;
      curQuotedAt.push(cur.length);
      i++;
      while (i < cmd.length && cmd[i] !== '"') {
        // In double quotes a backslash escapes only $ ` " \ and a newline
        // (which it removes); before any other character it stays.
        if (cmd[i] === "\\") {
          const next = cmd[i + 1];
          if (next !== undefined && '$`"\\\n'.includes(next)) {
            if (next !== "\n") cur += next;
            i += 2;
          } else {
            cur += "\\";
            i++;
          }
          continue;
        }
        const quotedExpansion = arithmeticExpansion(cmd, i);
        if (quotedExpansion) {
          parseSpan(quotedExpansion.body, true, true);
          curDynamic = true;
          cur += "$()";
          i = quotedExpansion.end + 1;
          continue;
        }
        if (cmd[i] === "$" && cmd[i + 1] === "(") {
          const end = matchClose(cmd, i + 1, "command");
          parseBody(i + 2, end);
          curDynamic = true;
          curOutputAt.push({ at: cur.length, quoted: true });
          cur += "$()";
          i = end + 1;
          continue;
        }
        if (cmd[i] === "`") {
          const { end: stop, body } = backtickBody(cmd, i, true);
          parseBody(i + 1, stop, true, body);
          curDynamic = true;
          curOutputAt.push({ at: cur.length, quoted: true });
          cur += "``";
          i = stop + 1;
          continue;
        }
        if (cmd[i] === "$") {
          curDynamic = true;
          curRefs.push(bareReference(cmd, i, cur.length, true));
        }
        cur += cmd[i];
        i++;
      }
      i++;
      continue;
    }
    if (ch === "\\") {
      // An escape only protects the next character; `p\kill` runs pkill.
      if (i + 1 < cmd.length && cmd[i + 1] !== "\n") cur += cmd[i + 1];
      i += 2;
      continue;
    }
    if ((ch === "<" || ch === ">") && cmd[i + 1] === "(") {
      // Process substitution, also inside a word (x=<(cmd)): the command
      // runs, and the /dev/fd path bash gives it is part of the word.
      const end = matchClose(cmd, i + 1, "command");
      parseBody(i + 2, end);
      if (wordStart < 0) wordStart = i;
      cur += "/dev/fd/63";
      i = end + 1;
      continue;
    }
    // A [[ ends at a newline or a ( too, and its test starts there.
    if (cur === "[[" && !curQuoted && (ch === "\n" || ch === "(")) endWord();
    // In a test an operator is a word of it, and a newline ends a word.
    if (inTest() && "\n&|<>".includes(ch)) {
      if (test!.parts.has(i)) {
        mark();
        cur += ch;
        i++;
        continue;
      }
      endWord();
      if (ch === "\n") i++;
      else testOperator(cmd[i + 1] === ch ? ch + ch : ch);
      continue;
    }
    if (ch === ">" || ch === "<") {
      // Skip the operator (`>`, `>>`, `2>&1`, `&>`) and drop its target.
      // A lone `<` is the exception a reader check cares about: its target is a
      // file being read. `<<` / `<<<` are heredoc and here-string, whose bodies
      // are DATA (`cat <<< '.env'` reads no file), and `<&3` names a descriptor.
      // An unquoted number written against the operator (`2>`, `3<`) is the
      // descriptor too, not an operand: `cp a b 2>/dev/null` copies to `b`.
      // The descriptor the operator opens: 0 for < and 1 for > when none
      // is written.
      const descriptor =
        !curQuoted &&
        !dropWord &&
        /^(?:\d+|\{[A-Za-z_][A-Za-z0-9_]*\})$/.test(cur)
          ? cur
          : ch === "<"
            ? "0"
            : "1";
      if (/^\d+$/.test(cur) && !curQuoted && !dropWord) cur = "";
      // The - of `>&->f` is the target of another redirect.
      const afterStem =
        ch === ">" && !dropWord && i > 0 && "-=".includes(cmd[i - 1]);
      endWord();
      // Consume the whole run of the operator character first, so `<<<` is one
      // here-string operator rather than three input redirections.
      let run = 0;
      while (i < cmd.length && cmd[i] === ch) {
        run++;
        i++;
      }
      // `<>` opens its file to read and write; `>|` writes as `>` does.
      const readWrite = ch === "<" && run === 1 && cmd[i] === ">";
      if (readWrite || (ch === ">" && cmd[i] === "|")) i++;
      let toDescriptor = false;
      while (i < cmd.length && (cmd[i] === ">" || cmd[i] === "&")) {
        toDescriptor = true;
        i++;
      }
      arrow = afterStem && run === 1 && cmd[i - 1] === ">"; // not >| or >&
      // The command's stdin (ShellWord.stdin): a here-string on fd 0 is the
      // next word; any other redirect of fd 0 is not text the hook reads.
      if (/^0+$/.test(descriptor)) {
        stdinPending = ch === "<" && !readWrite && !toDescriptor;
        stdinRedirect = "other";
        if (!stdinPending || run !== 3) stdinSource = "other";
      }
      dropWord = true;
      keepAsRedirect = readWrite
        ? keepOutputTargets
          ? "output"
          : keepInputTargets
            ? "input"
            : false
        : ch === "<" && run === 3
          ? "string"
          : keepInputTargets && ch === "<" && run === 1 && !toDescriptor
            ? "input"
            : keepOutputTargets && ch === ">"
              ? toDescriptor
                ? "dup"
                : "output"
              : false;
      continue;
    }
    if (ch === ";" || ch === "|" || ch === "&" || ch === "\n") {
      // &> and &>> redirect both descriptors; their ampersand is not a job.
      if (ch === "&" && cmd[i + 1] === ">") {
        i++;
        continue;
      }
      endCommand();
      const paired = (ch === "&" || ch === "|") && cmd[i + 1] === ch;
      const pipeBoth = ch === "|" && cmd[i + 1] === "&";
      // After a group, a loop or an `if`, lastWords is empty or the closing
      // keyword alone, so the pipe gives no text: what the group writes is
      // all of its commands' output.
      if (ch === "|" && !paired) {
        // The command's output goes into the pipe, not to its group.
        if (recorded) groups.at(-1)?.pop();
        pipeInto = closedGroup
          ? groupOutput(closedGroup)
          : pipedText(lastWords);
      }
      if (ch !== "|" || paired) closedGroup = null;
      syntax?.push({ operator: pipeBoth ? "|&" : paired ? ch + ch : ch });
      i += paired || pipeBoth ? 2 : 1;
      continue;
    }
    // An extglob group (@(a|b), !(x), +( *( ?( ) is part of its word. A
    // lone ! before ( is the negation of a subshell.
    // A substitution in the group runs. An unclosed group is not one.
    // After a command's name, !( opens a group too: bash refuses it
    // without extglob, so it runs no subshell (task fbfeac7f). Keywords,
    // `time` and its options, and assignments come before a name: there
    // `!(` negates a subshell (`time !(…)`, `if !(…)`).
    let named = false;
    let afterTime = false;
    for (const word of words) {
      const text = word.quoted ? null : word.text;
      if (text !== null && COMMAND_KEYWORDS.includes(text)) afterTime = false;
      else if (text === "time") afterTime = true;
      else if (afterTime && text?.startsWith("-")) continue;
      else if (text !== null && ASSIGNMENT.test(text)) afterTime = false;
      else {
        named = true;
        break;
      }
    }
    // Where a term of a [[ ]] starts, too.
    const before = words.at(-1);
    if (before && !before.quoted && TERM_OPENERS.includes(before.text))
      named = false;
    const groupEnd = inTest()
      ? (test!.parts.get(i) ?? cmd.length)
      : ch === "(" &&
          /[@!+*?]$/.test(cur) &&
          (cur !== "!" || (named && !curQuoted))
        ? matchClose(cmd, i, "word")
        : cmd.length;
    if (groupEnd < cmd.length) {
      mark();
      const end = groupEnd;
      parseSpan(cmd.slice(i + 1, end), false);
      curDynamic = true;
      cur += cmd.slice(i, end + 1);
      i = end + 1;
      continue;
    }
    // A bare (( )) where a command starts is arithmetic, as the head of
    // `for (( ; ; ))` is. `time` is a reserved word too.
    if (
      ch === "(" &&
      !cur &&
      !curQuoted &&
      !dropWord &&
      words.every(
        (word) => opensCommand(word) || (!word.quoted && word.text === "for"),
      )
    ) {
      const end = arithmeticEnd(cmd, i);
      if (end !== -1) {
        parseSpan(cmd.slice(i + 2, end - 1), true);
        scanWords();
        scan.group();
        i = end + 1;
        continue;
      }
    }
    if (inTest() && (ch === "(" || ch === ")")) {
      endWord();
      testOperator(ch);
      continue;
    }
    if (ch === "(" || ch === ")") {
      const array =
        ch === "(" && !curQuoted && ASSIGNMENT.exec(cur)?.[0] === cur;
      endCommand();
      inArray = array;
      if (ch === "(") groups.push([]);
      else closeGroup();
      syntax?.push({ operator: ch });
      i++;
      continue;
    }
    if (ch === " " || ch === "\t") {
      endWord();
      i++;
      continue;
    }
    if (ch === "$") {
      curRefs.push(bareReference(cmd, i, cur.length, false));
      // bash keeps ${...} one word, also with blanks or operators inside,
      // and runs the substitutions in its word (${x:-$(cmd)}).
      const end = cmd[i + 1] === "{" ? matchClose(cmd, i + 1, "word") : -1;
      if (end !== -1 && end < cmd.length) {
        parseSpan(cmd.slice(i + 2, end), false);
        curDynamic = true;
        cur += cmd.slice(i, end + 1);
        i = end + 1;
        continue;
      }
    }
    if ("$*?[]{}".includes(ch)) curDynamic = true;
    cur += ch;
    i++;
  }
  endCommand();
  return commands;
}

/**
 * A `$` at cmd[i], at offset `at` in its word's text, with the end of the
 * name when a bare one follows it in cmd. bash removes a backslash-newline
 * before it reads the name, so `$C\<newline>t` names Ct.
 */
function bareReference(
  cmd: string,
  i: number,
  at: number,
  quoted: boolean,
): { at: number; quoted: boolean; end?: number } {
  let length = 0;
  for (let k = i + 1; k < cmd.length;) {
    if (cmd.startsWith("\\\n", k)) {
      k += 2;
      continue;
    }
    if (!(length ? /[A-Za-z0-9_]/ : /[A-Za-z_]/).test(cmd[k])) break;
    length++;
    k++;
  }
  return length ? { at, quoted, end: at + 1 + length } : { at, quoted };
}

/**
 * The text a pipeline's command writes, for the command after it (task
 * e2daebfa), as a string word: `cat` with a here-string or heredoc and no
 * file, `echo`, or `printf` of literal words (printfOutput). A shell that reads stdin runs it as its script. The
 * references in the words stay, so the line's values expand them
 * (withNamesExpanded); echo joins its words with one space, so each one is
 * read as quoted. null: output, a glob or $(( )), or echo -e with a
 * reference (it decodes after the expansion).
 */
export function pipedText(words: ShellWord[]): ShellWord | null {
  const first = words.findIndex(
    (word) => !word.redirect && !ASSIGNMENT.test(word.text),
  );
  if (first === -1) return null;
  const rest = words.slice(first + 1);
  if (words[first].text === "cat") {
    // cat prints its stdin: the string word marked as stdin (endCommand
    // marks it before the next command reads lastWords), not one a later
    // fd-0 redirect replaced.
    const input = rest.find((word) => word.stdin);
    if (
      !input ||
      rest.some(
        (word) =>
          word.redirect === "input" || (!word.redirect && word.text !== "-"),
      )
    )
      return null;
    return input;
  }
  if (words[first].text === "printf") {
    const args = rest.filter((word) => !word.redirect);
    if (
      args.some(
        (word) => word.dynamic || word.refs?.length || word.outputAt?.length,
      )
    )
      return null;
    const text = printfOutput(args.map((word) => word.text));
    return text === null
      ? null
      : { text, quoted: true, redirect: "string", raw: text };
  }
  if (words[first].text === "echo") {
    const args = rest.filter((word) => !word.redirect);
    let k = 0;
    let escapes = false;
    for (; k < args.length && /^-[neE]+$/.test(args[k].text); k++)
      for (const flag of args[k].text.slice(1))
        if (flag !== "n") escapes = flag === "e";
    const out = args.slice(k);
    if (out.some((w) => w.outputAt?.length || (w.dynamic && !w.refs?.length)))
      return null;
    const refs: { at: number; quoted: boolean; end?: number }[] = [];
    let offset = 0;
    for (const word of out) {
      for (const ref of word.refs ?? [])
        refs.push({
          at: ref.at + offset,
          quoted: true,
          ...(ref.end === undefined ? {} : { end: ref.end + offset }),
        });
      offset += word.text.length + 1;
    }
    if (refs.length && escapes) return null;
    const joined = out.map((word) => word.text).join(" ");
    const text = escapes ? decodeEchoEscapes(joined) : joined;
    return {
      text,
      quoted: true,
      redirect: "string",
      raw: text,
      ...(refs.length ? { dynamic: true, refs } : {}),
    };
  }
  return null;
}

/** What one command of a group writes, where the check reads it: the
 *  text, and whether it ends the line (echo with no -n, cat). */
type GroupPiece = { word: ShellWord; newline: boolean };

function groupPiece(words: ShellWord[]): GroupPiece | null {
  const word = pipedText(words);
  if (!word) return null;
  const name = words.find((w) => !w.redirect && !ASSIGNMENT.test(w.text))?.text;
  const args = words.filter((w) => !w.redirect).slice(1);
  let noNewline = name === "printf";
  if (name === "echo")
    for (const arg of args) {
      if (!/^-[neE]+$/.test(arg.text)) break;
      if (arg.text.includes("n")) noNewline = true;
    }
  return { word, newline: !noNewline };
}

/**
 * The text a { } or ( ) group writes into a pipe: the output of each of
 * its commands the check reads, in order (echo, printf, cat of stdin). The
 * output of any other command (crontab -l, cat FILE) is not read, as a
 * file is not. null: no such command.
 */
function groupOutput(pieces: GroupPiece[]): ShellWord | null {
  if (!pieces.length) return null;
  let text = "";
  const refs: { at: number; quoted: boolean; end?: number }[] = [];
  const outputAt: { at: number; quoted: boolean }[] = [];
  for (const { word, newline } of pieces) {
    for (const output of word.outputAt ?? [])
      outputAt.push({ ...output, at: output.at + text.length });
    for (const ref of word.refs ?? [])
      refs.push({
        at: ref.at + text.length,
        quoted: ref.quoted,
        ...(ref.end === undefined ? {} : { end: ref.end + text.length }),
      });
    text += word.text;
    if (newline && !text.endsWith("\n")) text += "\n";
  }
  return {
    text,
    quoted: true,
    redirect: "string",
    raw: text,
    ...(refs.length || outputAt.length ? { dynamic: true } : {}),
    ...(refs.length ? { refs } : {}),
    ...(outputAt.length ? { outputAt } : {}),
  };
}

/**
 * The text bash's `echo -e` prints for `text`: \a \b \e \E \f \n \r \t
 * \v \\, \0nnn (octal), \xHH, \uHHHH and \UHHHHHHHH; \c ends the output.
 */
function decodeEchoEscapes(text: string): string {
  const simple: Record<string, string> = {
    a: "\x07",
    b: "\b",
    e: "\x1b",
    E: "\x1b",
    f: "\f",
    n: "\n",
    r: "\r",
    t: "\t",
    v: "\v",
    "\\": "\\",
  };
  let out = "";
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "\\" || i + 1 >= text.length) {
      out += text[i];
      continue;
    }
    const c = text[i + 1];
    if (c === "c") return out;
    if (simple[c] !== undefined) {
      out += simple[c];
      i++;
      continue;
    }
    const numeric =
      c === "0"
        ? /^[0-7]{0,3}/.exec(text.slice(i + 2))
        : c === "x"
          ? /^[0-9A-Fa-f]{1,2}/.exec(text.slice(i + 2))
          : c === "u"
            ? /^[0-9A-Fa-f]{1,4}/.exec(text.slice(i + 2))
            : c === "U"
              ? /^[0-9A-Fa-f]{1,8}/.exec(text.slice(i + 2))
              : null;
    if (numeric && (c === "0" || numeric[0])) {
      const code = parseInt(numeric[0] || "0", c === "0" ? 8 : 16);
      out += String.fromCodePoint(Math.min(code, 0x10ffff));
      i += 1 + numeric[0].length;
      continue;
    }
    out += text[i];
  }
  return out;
}
