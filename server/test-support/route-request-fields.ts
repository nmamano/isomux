// The fields a request of each route can carry: the path parameters, the query
// names of the row (RouteDef.query and plainText) and the body fields of the
// Req type that defineRoute<Req, Res> binds. The Req type has no runtime form,
// so the TypeScript API reads it from the table's source. Only the table, what
// it imports itself and shared/ are loaded, which keeps the read to a few
// seconds.
//
// A type the reader cannot take apart is an error, never a field left out:
// an unresolved import, `any`, a nesting past the limit, an unknown kind.

import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { ALL_ROUTES, type RouteDef } from "../routes/table.ts";

export type FieldPlace = "path" | "query" | "body";

export interface RequestField {
  in: FieldPlace;
  // A dotted path; `[]` for the items of a list, `{key}` and `{*}` for the
  // keys and values of a record.
  name: string;
  // "string" takes any text. "open" is `unknown`: the handler parses it.
  // "closed" is a number, a boolean or a set of literals.
  type: "string" | "open" | "closed";
}

const REPO = resolve(import.meta.dir, "../..");
const TABLE_DIR = join(REPO, "server/routes/table");
const MAX_DEPTH = 8;

function tableProgram(): { program: ts.Program; files: string[] } {
  const files = readdirSync(TABLE_DIR)
    .filter((name) => name.endsWith(".ts"))
    .map((name) => join(TABLE_DIR, name));
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowImportingTsExtensions: true,
    lib: ["lib.es2023.d.ts", "lib.dom.d.ts"],
    types: [],
    strict: true,
    noEmit: true,
  };
  const host = ts.createCompilerHost(options);
  host.resolveModuleNameLiterals = (literals, containing) =>
    literals.map(({ text }) => {
      const path = text.startsWith(".")
        ? resolve(containing, "..", text)
        : text;
      return {
        resolvedModule:
          path.startsWith(join(REPO, "shared/")) ||
          (text.startsWith(".") && resolve(containing, "..") === TABLE_DIR)
            ? { resolvedFileName: path, extension: ts.Extension.Ts }
            : undefined,
      };
    });
  return { program: ts.createProgram(files, options, host), files };
}

function bodyFields(
  checker: ts.TypeChecker,
  root: ts.Type,
  opId: string,
): RequestField[] {
  const out = new Map<string, RequestField>();
  const add = (name: string, type: RequestField["type"]) => {
    const known = out.get(name);
    // Text wins over a closed set in a union.
    if (!known || known.type === "closed")
      out.set(name, { in: "body", name, type });
  };
  const walk = (type: ts.Type, name: string, depth: number): void => {
    const stop = (why: string): never => {
      throw new Error(
        `${opId}: cannot read the request field "${name}": ${why} (${checker.typeToString(type)})`,
      );
    };
    if (depth > MAX_DEPTH) stop("nested too deep");
    const flags = type.flags;
    if (flags & ts.TypeFlags.Any) stop("the type is any, or not resolved");
    if (flags & ts.TypeFlags.Unknown) return add(name, "open");
    if (
      flags &
      (ts.TypeFlags.Void |
        ts.TypeFlags.Undefined |
        ts.TypeFlags.Null |
        ts.TypeFlags.Never)
    )
      return;
    if (type.isUnion()) {
      for (const part of type.types) walk(part, name, depth);
      return;
    }
    if (
      flags &
      (ts.TypeFlags.StringLiteral |
        ts.TypeFlags.NumberLike |
        ts.TypeFlags.BooleanLike)
    )
      return add(name, "closed");
    // A template literal and a branded string take text too.
    if (
      flags & ts.TypeFlags.StringLike ||
      (type.isIntersection() &&
        type.types.some((part) => part.flags & ts.TypeFlags.StringLike))
    )
      return add(name, "string");
    if (checker.isArrayType(type) || checker.isTupleType(type)) {
      for (const item of checker.getTypeArguments(type as ts.TypeReference))
        walk(item, `${name}[]`, depth + 1);
      return;
    }
    // Raw bytes: the route reads the body itself.
    if (type.symbol?.name === "Uint8Array") return add(name, "open");
    // A file of a form: its name is text from the caller.
    if (type.symbol?.name === "File") return add(`${name}.name`, "string");
    if (!(flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)))
      stop("a kind of type this reader does not know");
    const values = type.getStringIndexType();
    if (values) {
      add(`${name}{key}`, "string");
      walk(values, `${name}{*}`, depth + 1);
    }
    for (const property of type.getProperties())
      walk(
        checker.getTypeOfSymbol(property),
        name ? `${name}.${property.name}` : property.name,
        depth + 1,
      );
  };
  walk(root, "", 0);
  return [...out.values()];
}

// The body fields per opId, from the source.
function bodyFieldsByRoute(): Map<string, RequestField[]> {
  const { program, files } = tableProgram();
  const checker = program.getTypeChecker();
  const out = new Map<string, RequestField[]>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "defineRoute"
    ) {
      const row = node.arguments[0];
      const opId =
        row && ts.isObjectLiteralExpression(row)
          ? row.properties.find(
              (p): p is ts.PropertyAssignment =>
                ts.isPropertyAssignment(p) && p.name.getText() === "opId",
            )?.initializer
          : undefined;
      if (!opId || !ts.isStringLiteral(opId))
        throw new Error(
          `a route row with no literal opId: ${node.getText().slice(0, 80)}`,
        );
      const req = node.typeArguments?.[0];
      out.set(
        opId.text,
        req
          ? bodyFields(checker, checker.getTypeFromTypeNode(req), opId.text)
          : [],
      );
      return;
    }
    ts.forEachChild(node, visit);
  };
  for (const file of files) visit(program.getSourceFile(file)!);
  return out;
}

export interface RouteFields {
  route: RouteDef;
  fields: RequestField[];
}

// Every route of the table with its fields. Throws when the source and the
// table do not name the same routes.
export function readRouteFields(): RouteFields[] {
  const bodies = bodyFieldsByRoute();
  const rows = ALL_ROUTES.map((route) => {
    const body = bodies.get(route.opId);
    if (!body) throw new Error(`${route.opId}: no row found in the source`);
    bodies.delete(route.opId);
    const text = (place: FieldPlace, name: string): RequestField => ({
      in: place,
      name,
      type: "string",
    });
    return {
      route,
      fields: [
        ...[...route.path.matchAll(/:(\w+)/g)].map((m) => text("path", m[1])),
        ...(route.query ?? []).map((name) => text("query", name)),
        ...body,
      ],
    };
  });
  if (bodies.size > 0)
    throw new Error(`rows not in the table: ${[...bodies.keys()].join(", ")}`);
  return rows;
}
