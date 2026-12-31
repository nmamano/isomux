// text.ts: finds pieces of the server's text by their name, and changes them. For parts/ and changes/. A piece that is not there exactly once is
// an error (Stale), never a guess.
import ts from "typescript";
import { type Edit, Stale, applyEdits } from "./code.ts";

export { read } from "./code.ts";

const parsed = new Map<string, ts.SourceFile>();
const parse = (text: string) => {
  let file = parsed.get(text);
  if (!file)
    parsed.set(
      text,
      (file = ts.createSourceFile("f.ts", text, ts.ScriptTarget.Latest, true)),
    );
  return file;
};

/** The only node for which `test` gives a node. */
export const find = (
  text: string,
  what: string,
  test: (node: ts.Node) => ts.Node | undefined | false,
): ts.Node => {
  const all: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    const hit = test(node);
    if (hit) all.push(hit);
    ts.forEachChild(node, visit);
  };
  visit(parse(text));
  if (all.length !== 1) throw new Stale(`${what} is there ${all.length} times`);
  return all[0];
};

const named = (node: ts.Node, name: string) =>
  (ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isClassDeclaration(node)) &&
  node.name?.getText() === name;
const functionNode = (text: string, name: string) =>
  find(
    text,
    name,
    (node) =>
      named(node, name) &&
      !!(
        (node as ts.FunctionDeclaration).body ?? ts.isClassDeclaration(node)
      ) &&
      node,
  );

/** The text of a function, a method or a class. */
export const functionText = (text: string, name: string) =>
  functionNode(text, name).getText();
/** The value of a constant. */
export const constant = (text: string, name: string) =>
  find(
    text,
    name,
    (node) =>
      ts.isVariableDeclaration(node) &&
      node.name.getText() === name &&
      node.initializer,
  ).getText();
/** The value of a member of an object: `name: value` or `name(...) { }`. `within`: the start of the text of the object's own member. */
export const member = (text: string, name: string, within = "") =>
  find(
    text,
    name,
    (node) =>
      (ts.isPropertyAssignment(node) || ts.isMethodDeclaration(node)) &&
      ts.isObjectLiteralExpression(node.parent) &&
      node.name.getText() === name &&
      (!within || node.parent.parent.getText().startsWith(within)) &&
      node,
  ).getText();
/** The n-th argument of the only call of `name`. */
export const argument = (text: string, name: string, n = 0) =>
  find(
    text,
    `the call of ${name}`,
    (node) =>
      ts.isCallExpression(node) &&
      node.expression.getText() === name &&
      node.arguments[n],
  ).getText();
/** The text from `from` up to and with the next `to`. `from` must be there once. */
export const between = (text: string, from: string, to: string) => {
  const at = text.indexOf(from);
  if (at < 0 || text.indexOf(from, at + 1) >= 0)
    throw new Stale(
      `${at < 0 ? "not there" : "there more than once"}: ${JSON.stringify(from.slice(0, 160))}`,
    );
  const end = text.indexOf(to, at + from.length);
  if (end < 0)
    throw new Stale(`no end after ${JSON.stringify(from.slice(0, 160))}`);
  return text.slice(at, end + to.length);
};

type Change = (text: string) => string;
/** Several changes of one file, in order. */
export const all =
  (...changes: Change[]): Change =>
  (text) =>
    changes.reduce((now, change) => change(now), text);
export const edit =
  (...edits: Edit[]): Change =>
  (text) =>
    applyEdits(text, edits, "a change of the model");
/** Another text for a whole function, method or class, with its `export`. */
export const replaceFunction =
  (name: string, by: string | ((old: string) => string)): Change =>
  (text) => {
    const node = functionNode(text, name);
    return (
      text.slice(0, node.getStart()) +
      (typeof by === "string" ? by : by(node.getText())) +
      text.slice(node.getEnd())
    );
  };
/** A private function that the model calls. */
export const exported = (...names: string[]): Change =>
  all(
    ...names.map((name) => (text: string) => {
      const at = functionNode(text, name).getStart();
      return `${text.slice(0, at)}export ${text.slice(at)}`;
    }),
  );
