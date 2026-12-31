// closure.ts: a part out of functions of a large server file, which read many names around them. For parts/. The names that the file imports, and
// the simple constants at its top, stay the real ones; every other name is asked from the model, and one that the model does not give throws.
import { join } from "node:path";
import ts from "typescript";
import { read } from "./text.ts";

const JS = new Set(
  "Array Boolean Date Error JSON Map Math Number Object Promise Set String Symbol console globalThis undefined arguments".split(
    " ",
  ),
);

/** The names that `body` reads and does not declare. */
const freeNames = (body: string) => {
  const declared = new Set<string>();
  const used = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isTypeNode(node) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeAliasDeclaration(node)
    )
      return;
    if (ts.isIdentifier(node)) {
      const parent = node.parent;
      if (
        (ts.isVariableDeclaration(parent) ||
          ts.isParameter(parent) ||
          ts.isFunctionDeclaration(parent) ||
          ts.isBindingElement(parent)) &&
        parent.name === node
      )
        declared.add(node.text);
      else if (ts.isBindingElement(parent) && parent.propertyName === node)
        return;
      else if (
        (ts.isPropertyAccessExpression(parent) ||
          ts.isPropertyAssignment(parent) ||
          ts.isMethodDeclaration(parent)) &&
        parent.name === node
      )
        return;
      else used.add(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile("body.ts", body, ts.ScriptTarget.Latest, true));
  return [...used]
    .filter((name) => !declared.has(name) && !JS.has(name))
    .sort();
};

const topOf = (path: string) => {
  const imports = new Map<string, { name: string; from: string }>();
  const constants = new Map<string, string>();
  for (const one of ts.createSourceFile(
    path,
    read(path),
    ts.ScriptTarget.Latest,
    true,
  ).statements) {
    if (
      ts.isImportDeclaration(one) &&
      !one.importClause?.isTypeOnly &&
      one.importClause?.namedBindings &&
      ts.isNamedImports(one.importClause.namedBindings)
    )
      for (const each of one.importClause.namedBindings.elements) {
        const from = (one.moduleSpecifier as ts.StringLiteral).text;
        if (!each.isTypeOnly)
          imports.set(each.name.text, {
            name: each.getText(),
            from: from.startsWith(".")
              ? join("../../..", path, "..", from)
              : from,
          });
      }
    if (ts.isVariableStatement(one))
      for (const each of one.declarationList.declarations) {
        const value = each.initializer;
        if (
          value &&
          (ts.isNumericLiteral(value) ||
            ts.isStringLiteral(value) ||
            ts.isBinaryExpression(value) ||
            ts.isRegularExpressionLiteral(value))
        )
          constants.set(each.name.getText(), value.getText());
      }
  }
  return { imports, constants };
};

/**
 * One part: `export const <name> = (office) => ({ <returns> })` with the text `body` inside.
 * `from`: the server files that the text comes from. `given`: names that the model supplies although the file imports them.
 */
export const closure = (part: {
  name: string;
  from: string[];
  body: string;
  returns: string[];
  given?: string[];
}): string => {
  const tops = part.from.map(topOf);
  const imports = new Map<string, string[]>();
  const constants: string[] = [];
  const asked: string[] = [];
  for (const name of freeNames(part.body)) {
    const top = part.given?.includes(name)
      ? undefined
      : tops.find((one) => one.imports.has(name) || one.constants.has(name));
    const real = top?.imports.get(name);
    // The office's own managers (agents, schedules, ...) are always the model's.
    if (real?.from.endsWith("server/office-managers.ts")) asked.push(name);
    else if (real)
      imports.set(real.from, [...(imports.get(real.from) ?? []), real.name]);
    else if (top) constants.push(`const ${name} = ${top.constants.get(name)};`);
    else asked.push(name);
  }
  return `${[...imports].map(([from, names]) => `import { ${names.join(", ")} } from ${JSON.stringify(from)};`).join("\n")}
export const ${part.name} = (office: any): any => {
  const absent = (name: string) => (): never => { throw new Error("the model does not give " + name); };
  ${constants.join("\n  ")}
  let { ${asked.map((name) => `${name} = absent("${name}")`).join(", ")} } = office;
${part.body}
  return { ${part.returns.join(", ")} };
};
`;
};
