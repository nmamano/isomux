// Which names of a shell line are set before each read of them, so that no
// read finds the value from before the line (safety-policy-variables.ts).

import {
  ASSIGNMENT,
  DECLARATION_OPERAND,
  expands,
  lineFunction,
  LITERAL_NAME,
  type ShellSyntax,
  type ShellWord,
} from "./safety-policy-words.ts";

/**
 * A part of the line that bash runs from its start: once an assignment in
 * it ran, each later command of the part finds the name set.
 *
 * - line, $(, (, {, if, for (each loop) and case: a block. The condition of
 *   an if or a loop is in the block itself.
 * - part: what follows then, elif, else or do, in its block.
 * - branch: the commands of one case pattern.
 * - list: commands joined by && and ||, from an assignment that starts it.
 *   Its names pass to the block when the list ends, but not at a &, which
 *   runs the whole list in a child.
 * - &&: the rest of a list after an assignment that follows &&, up to a ||.
 * - array: the elements of NAME=( ... ), which are no commands.
 */
type Scope = {
  kind:
    | "line"
    | "$("
    | "("
    | "{"
    | "if"
    | "for"
    | "case"
    | "part"
    | "branch"
    | "list"
    | "&&"
    | "array";
  /** The names a list passes on. */
  names: string[];
  /** A { that is the body of `for NAME in ...; { ... }`: its } ends both. */
  loopBody?: boolean;
};

const JOINS = ["&&", "||", "|", "|&"];
const SOFT: Scope["kind"][] = ["part", "branch", "list", "&&"];
// The options with which a declaration builtin still sets its NAME=w
// operands. export -f, declare -p and an option bash refuses set nothing.
const SETTING_OPTIONS: Record<string, RegExp> = {
  declare: /^-[aAgilrtux]+$/,
  typeset: /^-[aAgilrtux]+$/,
  readonly: /^-[aA]+$/,
  export: /^$/,
};
/** A word bash reads as a reserved word: not quoted or escaped, and not
 *  after a redirect. */
const reserved = (word: ShellWord) =>
  !word.quoted && !word.afterRedirect && (word.raw ?? word.text) === word.text;
/** An assignment bash reads as one: "d=w" and "d"=w name a command. */
const assigns = (word: ShellWord) =>
  ASSIGNMENT.test(word.text) && ASSIGNMENT.test(word.raw ?? word.text);
// Every name a text reads, also one nested in an operator word (${x:-$d}).
const NAME_READ = /\$\{?[!#]?([A-Za-z_][A-Za-z0-9_]*)/g;

/**
 * The names each read of which comes after an assignment that ran, in the
 * order bash runs the line. Any other name the line sets may still hold its
 * value from before the line at a read.
 *
 * An assignment counts from a statement of only assignments (not +=), or
 * from export, readonly, declare or typeset with NAME=w words, that always
 * runs when its scope does. It holds for the reads in that scope. The
 * variable of a for loop over literal words holds in the loop. A name may
 * be set in several scopes, but one read outside them all counts it out.
 */
export function setBeforeRead(syntax: ShellSyntax[]): Set<string> {
  const line: Scope = { kind: "line", names: [] };
  const scopes: Scope[] = [line];
  const setIn = new Map<string, Scope>();
  const maybeEmpty = new Set<string>();
  // A closing word with no matching open block, or a block or a [[ with no
  // end: the walk lost the blocks, so it vouches for no name.
  let lost = false;

  const top = () => scopes.at(-1)!;
  const open = (kind: Scope["kind"]) => {
    const scope: Scope = { kind, names: [] };
    scopes.push(scope);
    return scope;
  };
  const isSet = (name: string) => {
    const scope = setIn.get(name);
    return scope !== undefined && scopes.includes(scope);
  };
  const read = (name: string) => {
    if (!isSet(name)) maybeEmpty.add(name);
  };
  const set = (name: string, scope: Scope) => {
    if (isSet(name)) return;
    setIn.set(name, scope);
    scope.names.push(name);
  };
  // Every $NAME in a word's text counts, quoted or not: an eval or trap
  // line, or a shell's -c payload, reads it when it runs.
  const readWord = (word: ShellWord) => {
    for (const match of word.text.matchAll(NAME_READ)) read(match[1]);
  };
  // Ends the scopes inside the innermost block, and gives the block when it
  // is of the kind a closing word needs.
  const block = (...kinds: Scope["kind"][]): Scope | null => {
    while (SOFT.includes(top().kind)) scopes.pop();
    if (kinds.includes(top().kind)) return top();
    lost = true;
    return null;
  };
  const close = (...kinds: Scope["kind"][]) => {
    if (block(...kinds) && scopes.pop()!.loopBody) scopes.pop();
  };
  const endList = (inThisShell: boolean) => {
    while (top().kind === "&&") scopes.pop();
    if (top().kind !== "list") return;
    const { names } = scopes.pop()!;
    if (inThisShell) for (const name of names) setIn.set(name, top());
  };

  const walk = (nodes: ShellSyntax[]) => {
    const outer = top();
    // Inside a [[ ]] that the parser split at its && || ( and ).
    let test = false;
    const operator = (n: number) => {
      const node = nodes[n];
      return node && "operator" in node ? node.operator : undefined;
    };
    // The operator before nodes[n]. A newline after && || or | continues
    // the list.
    const before = (n: number) => {
      let at = n - 1;
      while (operator(at) === "\n") at--;
      const joined = operator(at);
      return joined && JOINS.includes(joined) ? joined : operator(n - 1);
    };
    const visitOperator = (n: number) => {
      const op = operator(n)!;
      if (op === "(") {
        if (top().kind === "case") return;
        const previous = nodes[n - 1];
        const last =
          previous && "words" in previous
            ? previous.words.findLast((word) => !word.redirect)
            : undefined;
        const array =
          last && ASSIGNMENT.exec(last.text)?.[0].length === last.text.length;
        open(array ? "array" : "(");
      } else if (op === ")") {
        if (top().kind === "case") open("branch");
        else close("(", "array");
      } else if (op === "||") {
        while (top().kind === "&&") scopes.pop();
      } else if ([";", "\n", "&"].includes(op)) {
        if (op === "\n" && JOINS.includes(before(n) ?? "")) return;
        endList(op !== "&");
        // ;; ;& and ;;& arrive as single operators.
        if (op !== "\n" && operator(n - 1) === ";" && top().kind === "branch")
          scopes.pop();
      }
    };
    // Follows the reserved words that start a command. at: where they end.
    // opened: the command is the first of a scope one of them opened.
    // piped: the command follows a |, where time is a program.
    const visitKeywords = (words: ShellWord[], piped: boolean) => {
      let opened = false;
      let at = 0;
      for (; at < words.length && reserved(words[at]); at++) {
        const text = words[at].text;
        if (text === "!") continue;
        if (text === "time" && !(piped && at === 0)) {
          while (["-p", "--"].includes(words[at + 1]?.text)) at++;
        } else if (text === "function") {
          // function NAME { ... }: the name is no command.
          at++;
        } else if (text === "{") {
          const loopBody = top().kind === "for";
          open("{").loopBody = loopBody;
          opened = true;
        } else if (text === "if" || text === "while" || text === "until") {
          open(text === "if" ? "if" : "for");
          opened = true;
        } else if (text === "for" || text === "select") {
          const loop = open("for");
          const name = words[at + 1]?.text ?? "";
          if (
            text === "for" &&
            LITERAL_NAME.test(name) &&
            words[at + 2]?.text === "in" &&
            words.length > at + 3 &&
            words
              .slice(at + 3)
              .every(
                (word) =>
                  (word.raw ?? word.text) === word.text &&
                  !/[$`*?[\]{}~]/.test(word.text),
              )
          )
            set(name, loop);
          break;
        } else if (text === "case") {
          open("case");
          break;
        } else if (["then", "elif", "else"].includes(text)) {
          if (block("if")) open("part");
          opened = true;
        } else if (text === "do") {
          if (block("for")) open("part");
          opened = true;
        } else if (text === "fi") close("if");
        else if (text === "done") close("for");
        else if (text === "esac") close("case");
        else if (text === "}") close("{");
        else break;
      }
      return { at, opened };
    };

    for (let n = 0; n < nodes.length; n++) {
      const node = nodes[n];
      if (!("words" in node)) {
        if (!test) visitOperator(n);
        continue;
      }
      const words = node.words.filter((word) => !word.redirect);
      const { kind } = top();
      // No keywords in [[ ]], among array elements and in a case pattern.
      const commands =
        !test &&
        kind !== "array" &&
        (kind !== "case" || words[0]?.text === "esac");
      // First: a redirect on a closing word is outside the block.
      const { at, opened } = commands
        ? visitKeywords(words, ["|", "|&"].includes(before(n) ?? ""))
        : { at: 0, opened: false };
      for (const substitution of node.substitutions) {
        const depth = scopes.length;
        open("$(");
        walk(substitution);
        scopes.length = depth;
      }
      for (const word of node.words) readWord(word);
      for (const body of node.arithmetic ?? [])
        for (const match of body.matchAll(/[A-Za-z_][A-Za-z0-9_]*/g))
          read(match[0]);
      const rest = words.slice(at);
      if (commands && rest[0]?.text === "[[" && reserved(rest[0])) test = true;
      if (test) {
        if (words.some((word) => !word.quoted && word.text === "]]"))
          test = false;
        continue;
      }
      visitAssignments(n, rest, commands, opened);
    }
    // A block still open: what the walk took for a keyword is none.
    while (SOFT.includes(top().kind)) scopes.pop();
    if (test || top() !== outer) lost = true;

    function visitAssignments(
      n: number,
      rest: ShellWord[],
      command: boolean,
      opened: boolean,
    ) {
      const name = expands(rest[0] ?? { text: "", quoted: false })
        ? ""
        : (rest[0]?.text ?? "");
      const declares =
        Object.hasOwn(SETTING_OPTIONS, name) && !lineFunction(name);
      const operands = declares || name === "local" ? rest.slice(1) : rest;
      const assignments = operands.filter((word) =>
        declares ? ASSIGNMENT.test(word.text) : assigns(word),
      );
      const nested = scopes.some(
        ({ kind }) => !["line", "list", "&&"].includes(kind),
      );
      for (const word of operands) {
        const operand = DECLARATION_OPERAND.exec(word.text);
        if (!operand) continue;
        // A name local to a function is empty again after its return, where
        // a trap or another function may read it. bash does not set a name
        // that is readonly.
        if (
          name === "local" ||
          (nested && (name === "declare" || name === "typeset")) ||
          (name === "readonly" && !word.text.includes("="))
        )
          read(operand[1]);
      }
      // NAME=( ... ): the elements are read before NAME is set.
      const elements = nodes[n + 2];
      let after = n + 1;
      if (operator(after) === "(") {
        if (elements && "words" in elements)
          for (const word of elements.words) readWord(word);
        // The command goes on after the ) of the array.
        while (after < nodes.length && operator(after) !== ")") after++;
        after++;
      }

      // d=w cmd: a function gets a d of its own, gone at its return.
      const prefix =
        !declares &&
        (assignments.length !== rest.length ||
          (after < nodes.length && operator(after) === undefined));
      const start = before(n);
      const starts =
        opened ||
        n === 0 ||
        [";", "\n", "&"].includes(start ?? "") ||
        (start === "(" && top().kind === "(") ||
        (start === ")" && top().kind === "branch");
      const runs =
        command &&
        !prefix &&
        (starts || start === "&&") &&
        !["|", "|&"].includes(operator(after) ?? "") &&
        (!declares ||
          operands.every(
            ({ text }) =>
              DECLARATION_OPERAND.test(text) ||
              SETTING_OPTIONS[name].test(text),
          ));
      for (const word of assignments) {
        const match = ASSIGNMENT.exec(word.text)!;
        // NAME[1]=w leaves $NAME empty.
        if (prefix || match[0] !== `${match[1]}=`) read(match[1]);
        else if (runs) {
          const kind = starts ? "list" : "&&";
          set(match[1], top().kind === kind ? top() : open(kind));
        }
      }
    }
  };
  walk(syntax);
  if (lost) return new Set();
  return new Set([...setIn.keys()].filter((name) => !maybeEmpty.has(name)));
}
