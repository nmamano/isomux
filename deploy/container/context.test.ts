import { expect, test } from "bun:test";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { shipsToImage } from "../../control-plane/deploy/build-context.ts";
import { spawnSync } from "node:child_process";

const exporter = new URL("./context.py", import.meta.url).pathname;
test("production context uses committed regular files and excludes private and untracked files", () => {
  const root = mkdtempSync(join(tmpdir(), "container-context-"));
  const run = (...args: string[]) =>
    spawnSync(args[0], args.slice(1), { cwd: root, encoding: "utf8" });
  try {
    expect(run("git", "init", "-q").status).toBe(0);
    mkdirSync(join(root, "server/private"), { recursive: true });
    writeFileSync(join(root, "server/main.ts"), "committed");
    writeFileSync(join(root, "server/private/note"), "synthetic-private");
    writeFileSync(join(root, ".mcp.json"), "synthetic-private");
    expect(run("git", "add", ".").status).toBe(0);
    expect(
      run(
        "git",
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "commit",
        "-qm",
        "fixture",
      ).status,
    ).toBe(0);
    writeFileSync(join(root, "server/main.ts"), "dirty");
    writeFileSync(join(root, "server/untracked.ts"), "synthetic-untracked");
    expect(run("python3", exporter, "HEAD", "first.tar").status).toBe(0);
    expect(
      run("tar", "tf", "first.tar").stdout.trim().split("\n").sort(),
    ).toEqual(["server/main.ts", "version-info.json"]);
    const identity = JSON.parse(
      run("tar", "xOf", "first.tar", "version-info.json").stdout,
    );
    expect(identity.commit).toBe(run("git", "rev-parse", "HEAD").stdout.trim());
    expect(identity.release).toBeNull();
    expect(identity.version).toBe(identity.commit);
    expect(run("tar", "xOf", "first.tar", "server/main.ts").stdout).toBe(
      "committed",
    );
    expect(run("python3", exporter, "HEAD", "second.tar").status).toBe(0);
    expect(readFileSync(join(root, "first.tar"))).toEqual(
      readFileSync(join(root, "second.tar")),
    );
    const selected = run("git", "rev-parse", "HEAD").stdout.trim();
    expect(run("git", "tag", "v2099.1.2", selected).status).toBe(0);
    expect(run("git", "tag", "v2099.1.10", selected).status).toBe(0);
    expect(run("python3", exporter, selected, "release.tar").status).toBe(0);
    expect(
      JSON.parse(run("tar", "xOf", "release.tar", "version-info.json").stdout),
    ).toEqual({
      commit: selected,
      release: "v2099.1.10",
      version: "v2099.1.10",
    });
    symlinkSync("/outside", join(root, "server/link"));
    expect(run("git", "add", "server/link").status).toBe(0);
    expect(
      run(
        "git",
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "commit",
        "-qm",
        "link",
      ).status,
    ).toBe(0);
    expect(run("python3", exporter, "HEAD", "rejected.tar").status).not.toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("legacy Render build has the same image and context contract", () => {
  for (const name of ["Dockerfile", "Dockerfile.dockerignore"]) {
    expect(
      readFileSync(new URL(`../render/${name}`, import.meta.url), "utf8"),
    ).toBe(readFileSync(new URL(`./${name}`, import.meta.url), "utf8"));
  }
});

const REPO = resolve(import.meta.dir, "../..");

// Repository paths that code builds from its own location (import.meta), also
// through a constant of the same or an imported file: join(REPO, "companion"),
// new URL("./child.ts", import.meta.url). Not seen: a path built from a
// function parameter or an environment value.
class PathReads {
  private parsed = new Map<string, ts.SourceFile>();
  // The names of the exported path constants found so far.
  private names = new Set<string>();

  private source(file: string): ts.SourceFile {
    let source = this.parsed.get(file);
    if (!source) {
      const text = readFileSync(file, "utf8");
      source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
      this.parsed.set(file, source);
    }
    return source;
  }

  // The absolute paths that these files build. Parsing every file is slow, so
  // only a file that names its own location, or joins to a known path
  // constant, is parsed.
  of(files: string[]): Set<string> {
    const paths = new Set<string>();
    const left = new Map(files.map((f) => [f, readFileSync(f, "utf8")]));
    for (let more = true; more;) {
      more = false;
      const known = new RegExp(
        "import\\.meta\\.(dir|url|path|filename)|" +
          `\\b(join|resolve)\\(\\s*(${[...this.names, "-"].join("|")})\\b`,
      );
      for (const [file, text] of left) {
        if (!known.test(text)) continue;
        left.delete(file);
        more = true;
        this.read(file, paths);
      }
    }
    return paths;
  }

  private read(file: string, paths: Set<string>): void {
    for (const statement of this.source(file).statements) {
      if (!ts.isVariableStatement(statement)) continue;
      if (
        !statement.modifiers?.some(
          (m) => m.kind === ts.SyntaxKind.ExportKeyword,
        )
      )
        continue;
      for (const { name, initializer } of statement.declarationList
        .declarations)
        if (ts.isIdentifier(name) && initializer)
          if (this.evaluate(file, initializer)) this.names.add(name.text);
    }
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        const path = this.evaluate(file, node);
        if (path) paths.add(path);
      }
      ts.forEachChild(node, visit);
    };
    visit(this.source(file));
  }

  private constant(file: string, name: string): string | undefined {
    for (const statement of this.source(file).statements) {
      if (ts.isVariableStatement(statement)) {
        for (const d of statement.declarationList.declarations)
          if (ts.isIdentifier(d.name) && d.name.text === name && d.initializer)
            return this.evaluate(file, d.initializer);
      } else if (
        ts.isImportDeclaration(statement) &&
        ts.isStringLiteral(statement.moduleSpecifier) &&
        statement.moduleSpecifier.text.startsWith(".")
      ) {
        const bindings = statement.importClause?.namedBindings;
        if (!bindings || !ts.isNamedImports(bindings)) continue;
        for (const e of bindings.elements)
          if (e.name.text === name)
            return this.constant(
              moduleFile(file, statement.moduleSpecifier.text),
              (e.propertyName ?? e.name).text,
            );
      }
    }
  }

  private evaluate(file: string, node: ts.Expression): string | undefined {
    if (ts.isIdentifier(node)) return this.constant(file, node.text);
    if (ts.isPropertyAccessExpression(node)) {
      const { expression, name } = node;
      if (/^(pathname|href)$/.test(name.text))
        return this.evaluate(file, expression);
      if (!ts.isMetaProperty(expression)) return;
      if (/^(dir|dirname)$/.test(name.text)) return dirname(file);
      return /^(url|path|filename)$/.test(name.text) ? file : undefined;
    }
    // RUNTIME_ROOT: a bundle's folder, else the checkout.
    if (ts.isConditionalExpression(node))
      return (
        this.evaluate(file, node.whenFalse) ??
        this.evaluate(file, node.whenTrue)
      );
    if (!ts.isCallExpression(node) && !ts.isNewExpression(node)) return;
    const args = node.arguments ?? [];
    // join(...) and path.join(...) alike.
    const callee = ts.isPropertyAccessExpression(node.expression)
      ? node.expression.name.text
      : ts.isIdentifier(node.expression)
        ? node.expression.text
        : "";
    if (callee === "URL" && args.length === 2) {
      const base = this.evaluate(file, args[1]);
      return base && ts.isStringLiteralLike(args[0])
        ? resolve(dirname(base), args[0].text)
        : undefined;
    }
    if (args.length === 0) return;
    const first = () => this.evaluate(file, args[0]);
    if (callee === "fileURLToPath" || callee === "realpathSync") return first();
    if (callee === "dirname") {
      const path = first();
      return path && dirname(path);
    }
    if (callee !== "join" && callee !== "resolve") return;
    let path = first();
    for (const part of args.slice(1)) {
      // A name known only at run time: the whole folder is read.
      if (!path || !ts.isStringLiteralLike(part)) break;
      path = resolve(path, part.text);
    }
    return path;
  }
}

function moduleFile(from: string, specifier: string): string {
  const target = resolve(dirname(from), specifier);
  // A folder can share its name with a module: ./auth is auth.ts or
  // auth/index.ts.
  const found = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]
    .map((end) => target + end)
    .find((file) => statSync(file, { throwIfNoEntry: false })?.isFile());
  if (!found) throw new Error(`${from} imports ${specifier}: no such file`);
  return found;
}

// Each file the office reads from its own checkout at run time must be in the
// image by both build paths: the production context (context.py's allowed())
// and the Dockerfile's own rules. The entries are what the image runs
// (entrypoint.sh, the Dockerfile HEALTHCHECK, install-update-support.sh's
// rescue command, the owner export's child).
test("the image holds every file its entries import or read by path", () => {
  const tracked = spawnSync("git", ["ls-files", "-z"], {
    cwd: REPO,
    encoding: "utf8",
  })
    .stdout.split("\0")
    .filter(Boolean);
  const testOnly =
    /\.test\.tsx?$|_test\.py$|(^|\/)(test-support|test-fixtures|fixtures)\//;
  // What a path names in the repository: the file, or the files of the folder
  // without its tests. A build product (ui/dist) names nothing, and the root
  // itself is a working directory, not a read.
  const named = (path: string) => {
    const name = relative(REPO, path);
    if (name === "" || name.startsWith("..")) return [];
    return tracked.filter(
      (f) => f === name || (f.startsWith(`${name}/`) && !testOnly.test(f)),
    );
  };
  const transpilers = {
    ts: new Bun.Transpiler({ loader: "ts" }),
    tsx: new Bun.Transpiler({ loader: "tsx" }),
  };
  const reads = new PathReads();
  const seen = new Set<string>();
  let queue = [
    "deploy/container/office.ts",
    "deploy/container/probe.ts",
    "scripts/rescue.ts",
    "server/office-export-main.ts",
  ];
  // Alternate the import closure and the paths its files read: a file read by
  // path can be code too (a child process entry, the companion's main.ts).
  while (queue.length > 0) {
    const added: string[] = [];
    while (queue.length > 0) {
      const file = queue.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      // Only code imports: not a JSON import, a skill or a prompt.
      if (!/\.tsx?$/.test(file)) continue;
      added.push(join(REPO, file));
      const source = readFileSync(join(REPO, file), "utf8");
      const transpiler = file.endsWith(".tsx")
        ? transpilers.tsx
        : transpilers.ts;
      for (const { path } of transpiler.scanImports(source))
        if (path.startsWith("."))
          queue.push(relative(REPO, moduleFile(join(REPO, file), path)));
    }
    queue = [...reads.of(added)].flatMap(named).filter((f) => !seen.has(f));
  }
  const files = [...seen].sort();
  // The walk reached the office server, and what only a path names: a child
  // built from source and a folder of prompts.
  expect(files).toContain("server/isomux-office.ts");
  expect(files).toContain("companion/main.ts");
  expect(files).toContain("skills/grill-me/SKILL.md");

  const refused = spawnSync(
    "python3",
    [
      "-c",
      "import json, sys; sys.path.insert(0, sys.argv[1]); import context; " +
        "print(json.dumps([p for p in json.load(sys.stdin) if not context.allowed(p)]))",
      dirname(exporter),
    ],
    { encoding: "utf8", input: JSON.stringify(files) },
  );
  expect(refused.status).toBe(0);
  const rules = readFileSync(
    new URL("./Dockerfile.dockerignore", import.meta.url),
    "utf8",
  ).split("\n");
  expect({
    contextPy: JSON.parse(refused.stdout),
    dockerignore: files.filter((file) => !shipsToImage(rules, file)),
  }).toEqual({ contextPy: [], dockerignore: [] });
});
