/**
 * The { } and if groups of a line that run in a child: after a pipe, or
 * started by coproc. A cd in one holds to its end, and not after it.
 */

import { COMMAND_KEYWORDS } from "./shell-wrappers.ts";
import {
  arrayList,
  type CommandSyntax,
  type ShellSyntax,
  type ShellWord,
} from "./safety-policy-words.ts";

/** A group that runs in a child, by the command that opens it. */
export type ChildGroup = {
  /** The command that closes it, and the index of the } or fi in its words. */
  end: CommandSyntax;
  closer: number;
  /** The walk cannot tell for certain where the group ends, or what is in
   *  it: the folder of its commands is then unknown. */
  unread: boolean;
};
export type ChildGroups = Map<ShellSyntax, ChildGroup>;

/** How deep in one another the groups are that the walk follows. */
export const GROUP_DEPTH = 20;

const CLOSERS: Record<string, string> = { "}": "{", fi: "if" };
const OPENERS = Object.values(CLOSERS);
/** The keywords after which a group may start. */
const BEFORE_GROUP = ["then", "else", "elif", "do", "while", "until"];

/**
 * The child groups of a list. Each opener and closer that stands where bash
 * reads a keyword is counted, over the whole list: when the count does not
 * come out, no group of the list is read, since one may end too early.
 */
export function childGroups(nodes: ShellSyntax[]): ChildGroups {
  const groups: ChildGroups = new Map();
  type Open = { kind: string; group?: ChildGroup };
  const open: Open[] = [];
  let balanced = true;
  // Whether the next command reads a pipe: a newline after the | changes
  // nothing.
  let piped = false;
  const unreadOpen = () => {
    for (const { group } of open) if (group) group.unread = true;
  };

  const readCommand = (node: CommandSyntax) => {
    const { words } = node;
    const plain = (k: number): string | null => {
      const word: ShellWord | undefined = words[k];
      return word &&
        !word.quoted &&
        !word.redirect &&
        !word.afterRedirect &&
        (word.raw ?? word.text).replaceAll("\\\n", "") === word.text
        ? word.text
        : null;
    };
    // The group that the first opener starts: child, when it is one.
    let child = piped;
    let unread = false;
    const closed: ChildGroup[] = [];
    let k = 0;
    for (; k < words.length; k++) {
      const text = plain(k);
      if (text === null) break;
      if (OPENERS.includes(text)) {
        const group = child && { end: node, closer: k, unread };
        // One command that opens two child groups: { coproc {.
        const outer = groups.get(node);
        if (group && outer) outer.unread = true;
        else if (group) groups.set(node, group);
        open.push({ kind: text, ...(group && !outer ? { group } : {}) });
        child = false;
      } else if (Object.hasOwn(CLOSERS, text)) {
        if (open.at(-1)?.kind !== CLOSERS[text]) {
          balanced = false;
          break;
        }
        const { group } = open.pop()!;
        if (group) {
          Object.assign(group, { end: node, closer: k });
          closed.push(group);
        }
      } else if (text === "!" || text === "time") {
        while (text === "time" && ["-p", "--"].includes(plain(k + 1) ?? ""))
          k++;
      } else if (text === "coproc") {
        child = true;
        const name = plain(k + 1) ?? "";
        if (
          OPENERS.includes(plain(k + 2) ?? "") &&
          ![...COMMAND_KEYWORDS, "for", "time"].includes(name)
        ) {
          k++;
          // coproc NAME if: commandCandidates reads NAME as the command.
          if (plain(k + 1) !== "{") unread = true;
        }
      } else if (text === "function") {
        k++;
      } else if (text === "case") {
        unreadOpen();
        break;
      } else if (
        BEFORE_GROUP.includes(text) ||
        // for (( ; ; )) { }: the parse takes the (( )) out.
        (text === "for" && plain(k + 1) === "{")
      )
        // The group is a part of a loop, which holds more commands.
        child = false;
      else break;
    }
    // A command after the closer: } then touch x.
    if (words.slice(k).some((word) => !word.redirect))
      for (const group of closed) group.unread = true;
  };

  for (let k = 0; k < nodes.length; k++) {
    const node = nodes[k];
    if ("words" in node) {
      readCommand(node);
      piped = false;
      // The elements of a list are data.
      const list = arrayList(nodes, k);
      if (list) k = list.end;
    } else if (node.operator === "(") {
      open.push({ kind: "(" });
      piped = false;
    } else if (node.operator === ")") {
      // The ) of a case pattern closes nothing.
      if (open.at(-1)?.kind === "(") open.pop();
      else unreadOpen();
      piped = false;
    } else if (node.operator !== "\n")
      piped = ["|", "|&"].includes(node.operator);
  }
  if (!balanced || open.length)
    for (const group of groups.values()) group.unread = true;
  return groups;
}

/** The commands of a group, from the one that opens it to its closer. The
 *  redirects of the group are not in them. */
export function groupBody(
  nodes: ShellSyntax[],
  from: number,
  { end, closer }: ChildGroup,
): { body: ShellSyntax[]; at: number } {
  // In the body of an outer group that the same command closes, that
  // command is a copy: the last one.
  const found = nodes.indexOf(end, from);
  const at = found === -1 ? nodes.length - 1 : found;
  const last = { words: end.words.slice(0, closer + 1), substitutions: [] };
  return { body: [...nodes.slice(from, at), last], at };
}
