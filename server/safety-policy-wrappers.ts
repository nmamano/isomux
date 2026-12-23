/**
 * Wrappers (sudo, env, timeout and their kin): how each one's words parse,
 * and the commands a word list may run.
 */

import { longReadings } from "./getopt.ts";
import {
  COMMAND_KEYWORDS,
  programName,
  SHELL_COMMANDS,
  SHELL_SPEC,
  WRAPPERS,
  type WrapperSpec,
} from "./shell-wrappers.ts";
import {
  ASSIGNMENT,
  type CwdStep,
  type EffectiveCommand,
  lineFunction,
  maskBracedReferences,
  memo,
  setOperands,
  type ShellCall,
  type ShellWord,
} from "./safety-policy-words.ts";
import { READ_ONLY_PROGRAMS } from "./safety-policy-read-only.ts";

/** One option a wrapper's words hold, with the word that holds its value. */
type WrapperOption = { name: string; value?: ShellWord; at: number };

/** A wrapper's words before the command: its options, its operands, and
 *  each index of `args` where the command may start. `held`: the words it
 *  takes for certain as the value of an option that takes the next word;
 *  none when an option it does not know leaves two readings open. */
type WrapperParse = {
  options: WrapperOption[];
  operands: ShellWord[];
  starts: number[];
  held: ShellWord[];
  /** An option the grammar does not know left two readings open. */
  unsure?: true;
};

/** How one option word reads: the options it names, and its value. */
function readWrapperOption(
  text: string,
  spec: WrapperSpec,
): { names: string[]; value?: string; takesNext: boolean; unsure: boolean } {
  if (spec.numeric && /^-\d+$/.test(text))
    return { names: [text], takesNext: false, unsure: false };
  // A single-dash option of more than one letter (screen -Logfile, -ls).
  if (spec.whole?.flag?.includes(text))
    return { names: [text], takesNext: false, unsure: false };
  if (spec.whole?.value?.includes(text))
    return { names: [text], takesNext: true, unsure: false };
  if (text.startsWith("--")) {
    const eq = text.indexOf("=");
    const bare = text.slice(2, eq === -1 ? undefined : eq);
    const all = [...(spec.longValue ?? []), ...(spec.longFlag ?? [])];
    const readings =
      spec.prefixes === false
        ? all.includes(bare)
          ? [bare]
          : []
        : longReadings(bare, all);
    const names = readings.map((reading) => `--${reading}`);
    if (eq !== -1)
      return {
        names,
        value: text.slice(eq + 1),
        takesNext: false,
        unsure: false,
      };
    // Unknown: it may take the next word. Ambiguous: some readings do.
    const values = readings.filter((r) => spec.longValue?.includes(r));
    if (readings.length && values.length === readings.length)
      return { names, takesNext: true, unsure: false };
    return {
      names,
      takesNext: false,
      unsure: readings.length === 0 || values.length > 0,
    };
  }
  // A cluster: the first letter that takes a value takes the rest of the
  // word, or the next word.
  const names: string[] = [];
  for (let j = 1; j < text.length; j++) {
    const letter = text[j];
    const rest = text.slice(j + 1);
    if (spec.shortValue?.includes(letter)) {
      names.push(`-${letter}`);
      return rest
        ? { names, value: rest, takesNext: false, unsure: false }
        : { names, takesNext: true, unsure: false };
    }
    if (spec.shortOptional?.includes(letter)) {
      names.push(`-${letter}`);
      return {
        names,
        value: rest || undefined,
        takesNext: false,
        unsure: false,
      };
    }
    if (spec.shortFlag?.includes(letter)) {
      names.push(`-${letter}`);
      continue;
    }
    // An unknown letter may take the rest of the word, or the next word.
    return { names, takesNext: false, unsure: !rest };
  }
  return { names, takesNext: false, unsure: false };
}

/**
 * A wrapper's words before the command it runs. An option the grammar does
 * not know may take the next word or not, so the walk takes both readings:
 * the command may start in either place, and an operand count after an
 * unknown option cannot step over the real command
 * (`timeout --made-up 1 5 touch x`).
 */
function parseWrapper(
  spec: WrapperSpec,
  args: ShellWord[],
  permute: boolean,
  budget: WrapperBudget,
  offset: number,
): WrapperParse {
  // The wrapper's words are args[offset..]; positions are relative to it.
  const options: WrapperOption[] = [];
  const operands = new Set<ShellWord>();
  const starts = new Set<number>();
  const held = new Set<ShellWord>();
  let unsure = false;
  const seen = new Set<string>();
  const go = (from: number, left: number, endOfOptions: boolean) => {
    for (let i = from; i < args.length; i++) {
      if (--budget.left < 0) return;
      const key = `${i}:${left}:${endOfOptions}`;
      if (seen.has(key)) return;
      seen.add(key);
      const word = args[i];
      if (word.redirect) continue;
      const text = word.text;
      if (!endOfOptions && text === "--") {
        endOfOptions = true;
        continue;
      }
      const read =
        !endOfOptions && text.length > 1 && text.startsWith("-")
          ? readWrapperOption(text, spec)
          : null;
      const isOption =
        read !== null &&
        !(spec.unknownIsOperand && (read.unsure || !read.names.length));
      if (read && isOption) {
        const value =
          read.value !== undefined
            ? { ...word, text: read.value }
            : read.takesNext
              ? args[i + 1]
              : undefined;
        const at = (read.value !== undefined ? i : i + 1) - offset;
        for (const name of read.names) options.push({ name, value, at });
        if (read.unsure) unsure = true;
        else if (read.takesNext && i + 1 < args.length) held.add(args[i + 1]);
        if (read.unsure && i + 1 < args.length) {
          for (const name of read.names)
            options.push({ name, value: args[i + 1], at: i + 1 - offset });
          go(i + 2, left, endOfOptions);
        }
        if (read.takesNext) i++;
        continue;
      }
      if (spec.runs === false || left > 0) {
        operands.add(word);
        if (left > 0) left--;
        // Without permutation, options end at the first operand.
        if (spec.runs === false && !permute) endOfOptions = true;
        continue;
      }
      starts.add(i - offset);
      return;
    }
  };
  go(offset, spec.operands ?? 0, false);
  const parse = {
    options,
    operands: [...operands],
    starts: [...starts].sort((a, b) => a - b),
    held: unsure ? [] : [...held],
    ...(unsure ? { unsure: true as const } : {}),
  };
  if (options.some((option) => spec.noCommand?.includes(option.name)))
    parse.starts = [];
  return parse;
}

// su, script and sg read their options anywhere among their words.
const PERMUTING_WRAPPERS = ["su", "runuser", "script", "sg"];

/**
 * The steps the wrapper parses of one word list may take. An unknown option
 * leaves two readings open, and each wrapper then reads to the end of the
 * line, so a long chain of wrappers with unknown options costs the square of
 * its length in every check. Past the cap the line is refused
 * (checkBashCommand), as past the find budget.
 */
const WRAPPER_STEP_CAP = 4096;
type WrapperBudget = { left: number };

/**
 * The words the commands listed for one word list may hold in all, each
 * counted with the whole list. Each check reads each listed command's whole
 * word list (its args, and the words before its name), so a chain that lists
 * one command per link (`nice --q x` ..., `sh sh sh` ...) costs the number of
 * links times the line's length in every check, while each wrapper parse
 * stays short. Past the cap the line is refused, as past WRAPPER_STEP_CAP.
 */
const CANDIDATE_WORD_CAP = 32768;

/**
 * The words of the commands a function call may start at its arguments
 * (visit, task d6c358b2), counted on their own: a call with n literal
 * arguments starts up to n commands, n * n / 2 words in all. Past the cap
 * the line is refused, as past CANDIDATE_WORD_CAP.
 */
const CALL_WORD_CAP = 131072;

/**
 * parseWrapper with each program's exceptions. The wrapper's words are
 * args[offset..], so a caller need not copy the rest of a long line.
 */
export function wrapperParse(
  name: string,
  args: ShellWord[],
  budget: WrapperBudget = { left: WRAPPER_STEP_CAP },
  offset = 0,
): WrapperParse {
  // gdb runs a command only after --args.
  if (name === "gdb") {
    let at = -1;
    for (let k = offset; k < args.length && at === -1; k++)
      if (args[k].text === "--args" || args[k].text === "-args") at = k;
    return {
      options: [],
      operands: [],
      starts: at === -1 || at + 1 >= args.length ? [] : [at + 1 - offset],
      held: [],
    };
  }
  const shell = SHELL_COMMANDS.includes(name);
  const spec = shell ? SHELL_SPEC : WRAPPERS[name];
  if (!spec) return { options: [], operands: [], starts: [], held: [] };
  const parse = parseWrapper(
    spec,
    args,
    PERMUTING_WRAPPERS.includes(name),
    budget,
    offset,
  );
  // runuser -u USER runs a command, as a wrapper does.
  if (
    name === "runuser" &&
    parse.options.some((o) => o.name === "-u" || o.name === "--user")
  )
    return parseWrapper(
      { ...spec, runs: undefined },
      args,
      false,
      budget,
      offset,
    );
  return parse;
}

/** The directory changes a wrapper makes before its command runs. */
function wrapperCwd(name: string, parse: WrapperParse): CwdStep[] {
  const spec = WRAPPERS[name];
  if (!spec) return [];
  const has = (...names: string[]) =>
    parse.options.some((option) => names.includes(option.name));
  const steps: CwdStep[] = [];
  if (name === "chroot" && parse.operands[0] && !has("--skip-chdir"))
    steps.push(parse.operands[0]);
  if (name === "pkexec" && !has("--keep-cwd")) steps.push("unknown");
  // A service runs in the user's home (--user) or in / unless told
  // otherwise; --scope and --same-dir keep the caller's directory.
  if (
    name === "systemd-run" &&
    !has("--working-directory", "--scope", "-d", "--same-dir")
  )
    steps.push(has("--user") ? "home" : { text: "/", quoted: false, raw: "/" });
  if (
    has(...(spec.login ?? [])) ||
    ((name === "su" || name === "runuser") &&
      parse.operands.some((w) => w.text === "-"))
  )
    steps.push("unknown");
  for (const option of parse.options)
    if (spec.chdir?.includes(option.name))
      steps.push(option.value ?? "unknown");
  return steps;
}

/**
 * The commands a word list may actually run, looking past flags and
 * wrappers (WRAPPERS). Usually one. A shell is listed and walked past:
 * commandPayloads reads its `-c` line, and a script operand after it is
 * listed too. A wrapper with payloads or writes of its own is listed with
 * `wrapper` set, before the command it runs. Where the wrapper's grammar
 * leaves the command's place open (an unknown option), each place is listed:
 * an extra candidate costs less than a missed command.
 */
export function commandCandidates(words: ShellWord[]): EffectiveCommand[] {
  if (!memo || words.length === 0) return uncachedCandidates(words);
  let lists = memo.candidates.get(words[0]);
  if (!lists) memo.candidates.set(words[0], (lists = []));
  const known = lists.find(
    (list) =>
      list.words.length === words.length &&
      list.words.every((word, i) => word === words[i]),
  );
  if (known) return known.found;
  const found = uncachedCandidates(words);
  lists.push({ words, found });
  return found;
}

function uncachedCandidates(words: ShellWord[]): EffectiveCommand[] {
  const found: EffectiveCommand[] = [];
  const budget: WrapperBudget = { left: WRAPPER_STEP_CAP };
  let wordsLeft = CANDIDATE_WORD_CAP;
  let callWordsLeft = CALL_WORD_CAP;
  // Past either cap the whole walk stops: the list is cut short, and the
  // line is refused (pastWalkCap).
  let cut = false;
  const visited = new Set<number>();
  type Context = {
    cwd: CwdStep[];
    coproc: boolean;
    child: boolean;
    held: ShellWord[];
    stdinRead: boolean;
    call?: true;
    dataOf?: ShellCall[];
  };
  const listed = (command: EffectiveCommand, context: Context) => {
    // A command started at a function call's argument costs its own words
    // (task d6c358b2): a call with many arguments starts one per word.
    if (context.call) callWordsLeft -= command.args.length + 1;
    else wordsLeft -= words.length;
    if (wordsLeft < 0 || callWordsLeft < 0) {
      cut = true;
      if (memo) memo.pastWalkCap = true;
      return;
    }
    // rsync's RSYNC_RSH from an assignment before its name: a prefix, or
    // env's, also in a find or xargs run (task 33781106).
    const before = words.slice(0, words.length - command.args.length - 1);
    const remoteShell =
      command.name === "rsync"
        ? before.flatMap((word) =>
            !word.redirect && word.text.startsWith("RSYNC_RSH=")
              ? [word.text.slice("RSYNC_RSH=".length)]
              : [],
          )
        : [];
    found.push({
      ...command,
      ...(remoteShell.length ? { remoteShell } : {}),
      ...(context.cwd.length ? { cwd: context.cwd } : {}),
      ...(context.coproc ? { coproc: true as const } : {}),
      ...(context.child ? { child: true as const } : {}),
      ...(context.held.length ? { held: context.held } : {}),
      ...(context.stdinRead ? { stdinRead: true as const } : {}),
      ...(context.call ? { call: true as const } : {}),
      ...(context.dataOf ? { dataOf: context.dataOf } : {}),
    });
  };
  // A command may start at each literal word from `from` that can name one
  // ("$@", "${@:2}"): a word the hook cannot read gives none.
  const visitLater = (from: number, context: Context) => {
    const starts: number[] = [];
    let cost = 0;
    for (let j = from; j < words.length; j++) {
      const later = words[j];
      if (
        !later.redirect &&
        !later.dynamic &&
        later.text &&
        !later.text.startsWith("-") &&
        !/[\s$`]/.test(later.text)
      ) {
        starts.push(j);
        // Each start that names a command lists the words after it.
        if (
          !ASSIGNMENT.test(later.text) &&
          !COMMAND_KEYWORDS.includes(later.text)
        )
          cost += words.length - j;
      }
    }
    // A list past the cap is cut before its quadratic walk.
    if (cost > callWordsLeft) {
      cut = true;
      if (memo) memo.pastWalkCap = true;
      return;
    }
    for (const j of starts) {
      if (cut) return;
      visit(j, { ...context, call: true });
    }
  };
  // keyword: bash reads a keyword at `from`. It does at the start of a
  // command and after another keyword, not after a redirect or an assignment.
  const visit = (from: number, context: Context, keyword = false) => {
    for (let i = from; i < words.length; i++) {
      if (cut) return;
      if (visited.has(i)) return;
      visited.add(i);
      const word = words[i];
      if (word.redirect) continue;
      const raw = word.text;
      if (
        raw === "--" ||
        (raw.startsWith("-") && raw !== "-") ||
        ASSIGNMENT.test(raw) // VAR=value, VAR+=value, VAR[i]=value
      ) {
        keyword = false;
        continue;
      }
      // The text after the last / outside a ${...} reference: ${c%/} is a
      // name, not a path.
      const slash = maskBracedReferences(word).lastIndexOf("/");
      const base = raw.slice(slash + 1);
      const folder = slash === -1 ? {} : { folder: raw.slice(0, slash) || "/" };
      if (!base) continue; // a bare directory prefix, e.g. `/usr/bin/ pkill`
      if (COMMAND_KEYWORDS.includes(base)) continue;
      // `function NAME {` and `coproc NAME {` name the body that follows.
      if (base === "function") {
        i++;
        continue;
      }
      if (base === "coproc") {
        if (words[i + 2]?.text === "{") i++;
        context = { ...context, coproc: true, child: true };
        continue;
      }
      const name = programName(base);
      const shell = SHELL_COMMANDS.includes(name);
      const spec = shell ? SHELL_SPEC : WRAPPERS[name];
      if (!spec && name !== "gdb") {
        const expands = Boolean(word.refs?.length || word.outputAt?.length);
        listed(
          {
            name,
            args: words.slice(i + 1),
            ...folder,
            written: raw,
            ...(expands ? { named: word } : {}),
          },
          context,
        );
        // A function of the line may run its arguments as a command
        // ("$@", shift; "$@", "${@:2}"), in this shell: a command may start
        // at each later word that can name one (task d6c358b2). So may a
        // later "$@" or eval "$1" with set's operands (task ad6eac41), the
        // file source runs with its parameters, and a command whose name
        // the hook cannot read: it can be any of them (task 52b95e34).
        const runsFrom =
          lineFunction(raw) || expands
            ? i + 1
            : name === "set"
              ? i + 1 + setOperands(words.slice(i + 1))
              : name === "source" || name === "."
                ? i + 2
                : words.length;
        visitLater(runsFrom, context);
        // A program the check has no model of may run a later shell name
        // with the words after it (`docker exec c sh -c …`, `xvfb-run env
        // sh -c …`): that call is read too (task 00dfd2b1). A program that
        // only reads prints the words.
        if (!READ_ONLY_PROGRAMS.has(name))
          for (let j = i + 1; j < words.length && !cut; j++) {
            const later = words[j];
            if (later.redirect || later.dynamic) continue;
            const slash = later.text.lastIndexOf("/");
            if (
              SHELL_COMMANDS.includes(programName(later.text.slice(slash + 1)))
            )
              visit(j, { ...context, child: true });
          }
        return;
      }
      if (shell) listed({ name, args: words.slice(i + 1) }, context);
      if (cut) return;
      // A bare `time` is a keyword: what it times runs in this shell.
      const timed =
        keyword && !word.afterRedirect && (word.raw ?? raw) === "time";
      const parse = wrapperParse(name, words, budget, i + 1);
      if (budget.left < 0) {
        cut = true;
        if (memo) memo.pastWalkCap = true;
        return;
      }
      const next: Context = {
        ...context,
        cwd: [...context.cwd, ...wrapperCwd(name, parse)],
        child:
          context.child || (name !== "builtin" && name !== "command" && !timed),
        held: [...context.held, ...parse.held],
        stdinRead:
          context.stdinRead ||
          (name === "sudo" &&
            parse.options.some(
              (option) => option.name === "-S" || option.name === "--stdin",
            )),
      };
      // Its payloads run where its command would (su -l -c).
      if (spec?.report)
        listed({ name, args: words.slice(i + 1), wrapper: true }, next);
      // A shell's line or script may run its $0 and parameters as a command
      // ("$@", task 52b95e34), in the folder it is in by then. The first
      // operand is $0 after a -c line, else the script. Each place is read
      // once, so what the walk reads from there carries the shell too.
      if (shell)
        next.dataOf = [
          ...(context.dataOf ?? []),
          { name, args: words.slice(i + 1) },
        ];
      for (const start of parse.starts) visit(i + 1 + start, next, timed);
      if (shell && parse.starts.length)
        visitLater(i + 2 + Math.min(...parse.starts), next);
      return;
    }
  };
  visit(
    0,
    {
      cwd: [],
      coproc: false,
      child: false,
      held: [],
      stdinRead: false,
    },
    true,
  );
  return found;
}
