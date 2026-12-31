/**
 * The walk of a line: its commands in the order bash runs them, each in the
 * folders that the ones before it leave.
 */

import {
  memo,
  type ShellSyntax,
  type ShellWord,
} from "./safety-policy-words.ts";
import { DIRECTORY_COMMANDS } from "./safety-policy-expansion.ts";
import { LOOP_KEYWORDS, loopStarts } from "./safety-policy-variables.ts";
import { runsShellText } from "./safety-policy-functions.ts";
import type { wordReadings } from "./safety-policy-word-reading.ts";
import { commandCandidates } from "./safety-policy-wrappers.ts";
import {
  UNKNOWN_DIRECTORY,
  type DirectorySet,
  type DirectoryFlow,
  unchanged,
  unionDirectories,
  type LineCheck,
  type SimpleCheck,
} from "./safety-policy-write-line.ts";
import type { lineFolders } from "./safety-policy-write-folders.ts";
import {
  childGroups,
  type ChildGroups,
  GROUP_DEPTH,
  groupBody,
} from "./safety-policy-write-groups.ts";

/** What the walk uses of the line, besides its LineCheck. */
type WalkParts = Pick<ReturnType<typeof lineFolders>, "namedMove"> &
  Pick<ReturnType<typeof wordReadings>, "expandedNameMayMove"> & {
    simple: SimpleCheck;
    /** The walk adds each command that reads a pipe. */
    pipedNodes: WeakSet<ShellSyntax>;
    /** The first command of each child group while the walk is in it. */
    entered: WeakSet<ShellSyntax>;
    /** The elements of the lists of the line. */
    arrays: ReadonlySet<ShellSyntax>;
  };

/** Where a list stands in the line that the walk reads. */
type WalkPlace = {
  /** The child groups of the whole line (childGroups). */
  groups: ChildGroups;
  /** How many of them the list is in. */
  depth: number;
  /** The folder of each command of the list, when the line around it is one
   *  the walk cannot follow: a function there may move this list. */
  held: DirectorySet | null;
};

/** The walk of one line. It stops at the first refusal in ctx.decision. */
export function lineWalk(ctx: LineCheck, parts: WalkParts) {
  const { command } = ctx;
  const { simple, namedMove, expandedNameMayMove, pipedNodes } = parts;
  const { entered, arrays } = parts;

  // Whether a loop that ended keeps its place on the line (closed, in walk):
  // not in a payload, whose line outside may define a function, nor where a
  // command may run text, which can define one or an alias.
  let ordered: boolean | undefined;
  const loopsEnd = () =>
    (ordered ??= command === memo?.command && !runsShellText(command));

  // top: the nodes are statements of the line, not of a substitution.
  const walk = (
    nodes: ShellSyntax[],
    directories: DirectorySet,
    top = false,
    place: WalkPlace = { groups: childGroups(nodes), depth: 0, held: null },
  ): DirectoryFlow => {
    type Node =
      | {
          kind: "simple";
          command: Extract<ShellSyntax, { words: ShellWord[] }>;
        }
      | { kind: "group"; body: Node; redirects: Node[] }
      | { kind: "child"; body: ShellSyntax[]; end: Node }
      | { kind: "job"; body: Node }
      | { kind: "binary"; operator: string; left: Node; right: Node }
      | { kind: "empty" };
    const empty: Node = { kind: "empty" };
    const precedence: Record<string, number> = {
      ";": 1,
      "\n": 1,
      "&&": 2,
      "||": 2,
      "|": 3,
      "|&": 3,
    };
    const values: Node[] = [];
    const operators: string[] = [];
    const starts: number[] = [];
    // Token index of each open (, of each statement separator at depth 0,
    // and of the first syntax this grammar cannot follow.
    const parens: number[] = [];
    const separators: number[] = [];
    let index = 0;
    let needsValue = true;
    let opaqueAt = Infinity;
    // The same without the loops, and the first case.
    let unreadAt = Infinity;
    const markOpaque = (at: number, loop = false) => {
      opaqueAt = Math.min(opaqueAt, at);
      if (!loop) unreadAt = Math.min(unreadAt, at);
    };
    // The loop words, do and done read so far, and the separators where each
    // loop before them has ended. A loop without do and done never ends here,
    // and one more done than do shows a loop the walk did not see.
    const count = { loop: 0, do: 0, done: 0 };
    let closed: number[] = [];
    let strayDone = false;
    const loopAts: number[] = [];
    const reduce = () => {
      const operator = operators.pop()!;
      const right = values.pop() ?? empty;
      const left = values.pop() ?? empty;
      values.push({ kind: "binary", operator, left, right });
    };
    const append = (node: Node) => {
      if (!needsValue) {
        const previous = values.at(-1);
        if (
          previous?.kind === "group" &&
          node.kind === "simple" &&
          node.command.words.every(
            (word) => word.redirect || /^\d+$/.test(word.text),
          )
        ) {
          previous.redirects.push(node);
          return;
        }
        // Functions and other syntax outside this small shell grammar do not
        // establish a trustworthy directory. Still inspect every named target.
        markOpaque(index);
        const left = values.pop() ?? empty;
        values.push({ kind: "binary", operator: ";", left, right: node });
      } else values.push(node);
      needsValue = false;
    };
    // Build the precedence tree with stacks, so long lists and deeply nested
    // groups use linear space instead of recursion and repeated array copies.
    for (; index < nodes.length; index++) {
      const token = nodes[index];
      const group = entered.has(token) ? undefined : place.groups.get(token);
      if (group && !group.unread && place.depth < GROUP_DEPTH) {
        const { body, at } = groupBody(nodes, index, group);
        const end: Node = { kind: "simple", command: group.end };
        append({ kind: "child", body, end });
        index = at;
        continue;
      }
      if (group) markOpaque(index);
      if ("words" in token) {
        const words = token.words.filter((word) => word.redirect !== "output");
        const candidates = commandCandidates(words);
        // A function body runs at the call, not where it is defined, and a
        // loop body can run its cd any number of times.
        const head = candidates.length
          ? words.slice(0, words.length - candidates[0].args.length)
          : words;
        if (head.some((word) => word.text === "function")) markOpaque(index);
        const loops = Math.max(
          head.filter((word) => LOOP_KEYWORDS.includes(word.text)).length,
          loopStarts(words),
        );
        if (loops) {
          markOpaque(index, true);
          loopAts.push(index);
        }
        count.loop += loops;
        // A case pattern can be the word do or done.
        if (
          candidates.some(
            (one) =>
              one.name === "case" ||
              (one.coproc && one.args[0]?.text === "case"),
          )
        )
          unreadAt = Math.min(unreadAt, index);
        const first = token.words[0]?.raw;
        if (first === "do" || first === "done") count[first]++;
        if (count.done > count.do) strayDone = true;
        append({ kind: "simple", command: token });
      } else if (token.operator === "(") {
        if (!needsValue) markOpaque(index);
        operators.push("(");
        starts.push(values.length);
        parens.push(index);
        needsValue = true;
      } else if (token.operator === ")") {
        if (needsValue && operators.at(-1) !== "(") values.push(empty);
        while (operators.length && operators.at(-1) !== "(") reduce();
        if (operators.pop() !== "(") markOpaque(index);
        parens.pop();
        const start = starts.pop() ?? 0;
        const body = values.length > start ? values.pop()! : empty;
        needsValue = true;
        append({ kind: "group", body, redirects: [] });
      } else {
        if (needsValue) {
          // Newlines after &&, ||, or | continue the same command.
          if (token.operator === "\n") continue;
          values.push(empty);
        } else if (
          (token.operator === ";" || token.operator === "\n") &&
          parens.length === 0
        ) {
          separators.push(index);
          if (count.loop === count.do && count.do === count.done)
            closed.push(index);
        }
        // & ends one and-or list and makes it a job; the list after it runs
        // in the parent as after ;.
        let operator = token.operator;
        if (operator === "&") {
          while (
            operators.length &&
            operators.at(-1) !== "(" &&
            precedence[operators.at(-1)!] >= precedence["&&"]
          )
            reduce();
          values.push({ kind: "job", body: values.pop() ?? empty });
          operator = ";";
        }
        while (
          operators.length &&
          operators.at(-1) !== "(" &&
          precedence[operators.at(-1)!] >= precedence[operator]
        )
          reduce();
        operators.push(operator);
        needsValue = true;
      }
    }
    if (needsValue && operators.length) values.push(empty);
    while (operators.length) {
      if (operators.at(-1) === "(") operators.pop();
      else reduce();
    }
    // An unclosed ( is found only here, but its index can come before a
    // function found earlier: take the smallest index of all.
    for (const at of parens) markOpaque(at);
    // A ( after a value leaves an extra value; it is marked where it opens.
    if (values.length > 1 && opaqueAt === Infinity) markOpaque(0);
    const opaque = opaqueAt !== Infinity;
    // Statements before the first opaque one run in order and leave the
    // suffix's input exact. The suffix holds no separator before its opaque
    // token, so it does not split again.
    const split = separators.findLast((at) => at < opaqueAt);
    if (opaque && split !== undefined) {
      const prefix = walk(nodes.slice(0, split), directories, top, place);
      return walk(
        nodes.slice(split + 1),
        unionDirectories(prefix.success, prefix.failure),
        top,
        place,
      );
    }
    // Opaque syntax has no complete command grammar. A keyword list here
    // could hide a directory change behind an unrecognized control word.
    // The shell removes quotes, so 'cd' runs cd; eval can run one. A literal
    // directory command wins over a command name from an expansion.
    let movedBy: string | null = null;
    const changesDirectory = (node: ShellSyntax) => {
      if (!("words" in node)) return false;
      const words = node.words.filter((word) => !word.redirect);
      if (words.some((word) => DIRECTORY_COMMANDS.includes(word.text)))
        return true;
      // An element of a list is no command.
      if (arrays.has(node)) return false;
      for (const candidate of commandCandidates(words)) {
        const nameWord = words[words.length - candidate.args.length - 1];
        if (!candidate.child && expandedNameMayMove(nameWord))
          movedBy ??= nameWord.raw ?? nameWord.text;
      }
      return false;
    };
    // A loop runs its body again, but no statement after its end: each such
    // statement is walked on its own, in the folders the ones before it
    // leave (task b264ec06). A loop with a directory command leaves an
    // unknown one.
    closed = closed.filter((at) => at < unreadAt);
    if (closed.length && top && opaque && !strayDone && loopsEnd()) {
      let folders = directories;
      let from = 0;
      for (const at of closed) {
        const statement = nodes.slice(from, at);
        const flow = walk(statement, folders, true, place);
        folders = unionDirectories(flow.success, flow.failure);
        if (
          loopAts.some((loop) => from <= loop && loop < at) &&
          statement.some(changesDirectory)
        )
          folders = unionDirectories(folders, new Set([UNKNOWN_DIRECTORY]));
        from = at + 1;
      }
      return walk(nodes.slice(from), folders, true, place);
    }
    const hasDirectoryChange = nodes.some(changesDirectory);
    const heldIn = (input: DirectorySet): DirectorySet | null =>
      place.held ??
      (opaque && hasDirectoryChange
        ? new Set([UNKNOWN_DIRECTORY])
        : opaque && movedBy !== null
          ? new Set([namedMove(movedBy, input)])
          : null);
    let result = unchanged(directories);
    const pending: Array<() => void> = [];
    const schedule = (
      node: Node,
      input: DirectorySet,
      receive: (flow: DirectoryFlow) => void,
    ) => {
      const finish = (flow: DirectoryFlow) => pending.push(() => receive(flow));
      pending.push(() => {
        if (ctx.decision || input.size === 0 || node.kind === "empty") {
          finish(unchanged(input));
          return;
        }
        if (node.kind === "simple") {
          finish(simple(node.command, heldIn(input) ?? input));
          return;
        }
        if (node.kind === "child") {
          const held = heldIn(input);
          const [first] = node.body;
          entered.add(first);
          walk(node.body, held ?? input, top, {
            ...place,
            depth: place.depth + 1,
            held,
          });
          entered.delete(first);
          // Its redirects open in the parent.
          schedule(node.end, input, () => finish(unchanged(input)));
          return;
        }
        if (node.kind === "job") {
          // A job runs in a child and returns at once.
          schedule(node.body, input, () => finish(unchanged(input)));
          return;
        }
        if (node.kind === "group") {
          schedule(node.body, input, () => {
            // A group's redirects open in the parent, and cd in the child
            // never changes either parent status branch.
            finish(unchanged(input));
            for (const redirect of node.redirects)
              schedule(redirect, input, () => {});
          });
          return;
        }
        schedule(node.left, input, (left) => {
          switch (node.operator) {
            case "&&":
              schedule(node.right, left.success, (right) =>
                finish({
                  success: right.success,
                  failure: unionDirectories(left.failure, right.failure),
                }),
              );
              break;
            case "||":
              schedule(node.right, left.failure, (right) =>
                finish({
                  success: unionDirectories(left.success, right.success),
                  failure: right.failure,
                }),
              );
              break;
            case "|":
            case "|&":
              if (node.right.kind === "simple")
                pipedNodes.add(node.right.command);
              if (node.right.kind === "child")
                pipedNodes.add(node.right.body[0]);
              schedule(node.right, input, () => finish(unchanged(input)));
              break;
            default: {
              const next = unionDirectories(left.success, left.failure);
              schedule(node.right, next, finish);
            }
          }
        });
      });
    };
    for (const node of values)
      schedule(node, directories, (flow) => {
        result = flow;
      });
    while (pending.length) pending.pop()!();
    return result;
  };

  return { walk };
}
