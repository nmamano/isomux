// scripts/gate-tests.ts: which test files a diff selects for the hand-off
// gate. Each case is a small synthetic tree, so a case names the one edge
// (import, path literal, whole-tree glob) that selects a test.

import { describe, expect, it } from "bun:test";
import { spawnSync } from "child_process";
import { join, posix } from "path";
import { readFileSync } from "fs";
import {
  HUB_IMPORTERS,
  NOT_WHOLE_TREE,
  PATH_LIST_TESTS,
  WHOLE_TREE_TESTS,
  selectGateTests,
  treeWalkers,
  type GateTests,
} from "./gate-tests.ts";

type Tree = Record<string, string | undefined>;

function select(
  tree: Tree,
  changed: string[],
  wholeTree: Record<string, string[]> = {},
  pathLists: Record<string, string[]> = {},
): GateTests {
  return selectGateTests({
    files: Object.keys(tree),
    read: (path) => tree[path],
    changed,
    wholeTree,
    pathLists,
  });
}

/** n modules that import `target`, each with its own test. */
function importers(n: number, target: string): Tree {
  const tree: Tree = {};
  for (let i = 0; i < n; i++) {
    tree[`ui/m${i}.ts`] =
      `import { t } from "../${target}";\nexport const m = t;\n`;
    tree[`ui/m${i}.test.ts`] = `import { m } from "./m${i}";\n`;
  }
  return tree;
}

const moduleTests = (n: number) =>
  Array.from({ length: n }, (_, i) => `ui/m${i}.test.ts`).sort();

describe("selectGateTests, imports", () => {
  // Each row: a tree, the changed path, the tests it selects. The tree also
  // holds a test that imports nothing changed, and a file read() cannot
  // read, so every row also proves those stay out.
  const rows: [string, Tree, string, string[]][] = [
    [
      "a direct import, with an explicit extension",
      {
        "server/a.ts": "export const a = 1;\n",
        "server/a.test.ts": 'import { a } from "./a.ts";\n',
      },
      "server/a.ts",
      ["server/a.test.ts"],
    ],
    [
      "an import with no extension, of a .tsx file",
      {
        "ui/view.tsx": "export const View = () => null;\n",
        "ui/view.dom.test.tsx": 'import { View } from "./view";\n',
      },
      "ui/view.tsx",
      ["ui/view.dom.test.tsx"],
    ],
    [
      "the @shared/ alias of the root tsconfig",
      {
        "shared/form.ts": "export const form = 1;\n",
        "ui/form.test.ts": 'import { form } from "@shared/form";\n',
      },
      "shared/form.ts",
      ["ui/form.test.ts"],
    ],
    [
      "a directory import, through its index file",
      {
        "server/lib/index.ts": "export const lib = 1;\n",
        "server/lib.test.ts": 'import { lib } from "./lib";\n',
      },
      "server/lib/index.ts",
      ["server/lib.test.ts"],
    ],
    [
      // Task 995fc76a: a test that reaches plain-text-form.ts only through the
      // route table.
      "two hops through a module few files import",
      {
        "shared/plain-text-form.ts": "export const form = 1;\n",
        "server/routes/table.ts":
          'import { form } from "../../shared/plain-text-form.ts";\nexport const table = form;\n',
        "server/test-support/routes-table.test.ts":
          'import { table } from "../routes/table.ts";\n',
      },
      "shared/plain-text-form.ts",
      ["server/test-support/routes-table.test.ts"],
    ],
    [
      "a re-export",
      {
        "server/x.ts": "export const x = 1;\n",
        "server/y.ts": "export const y = 2;\n",
        "server/barrel.ts": 'export { x } from "./x";\nexport * from "./y";\n',
        "server/barrel.test.ts": 'import { x, y } from "./barrel";\n',
      },
      "server/y.ts",
      ["server/barrel.test.ts"],
    ],
    [
      "a dynamic import with a literal",
      {
        "ui/lazy.tsx": "export default () => null;\n",
        "ui/lazy.test.ts": 'const m = await import("./lazy.tsx");\n',
      },
      "ui/lazy.tsx",
      ["ui/lazy.test.ts"],
    ],
    [
      "a require call",
      {
        "scripts/old.cjs": "module.exports = 1;\n",
        "scripts/old.test.ts": 'const old = require("./old.cjs");\n',
      },
      "scripts/old.cjs",
      ["scripts/old.test.ts"],
    ],
    [
      // tsc checks types on every gate; only runtime edges select tests.
      "no import that names types only",
      {
        "server/types.ts": "export type T = number;\n",
        "server/a.test.ts": 'import type { T } from "./types";\n',
        "server/b.test.ts": 'import { type T } from "./types";\n',
      },
      "server/types.ts",
      [],
    ],
    [
      "a changed test file, which selects itself",
      { "server/new.test.ts": "// new\n" },
      "server/new.test.ts",
      ["server/new.test.ts"],
    ],
  ];
  it.each(rows)("selects through %s", (_, tree, changed, tests) => {
    const result = select(
      {
        ...tree,
        "server/other.ts": "export const other = 1;\n",
        "server/other.test.ts": 'import { other } from "./other";\n',
        "ui/logo.png": undefined,
      },
      [changed],
    );
    expect({ ...result, lint: undefined }).toEqual({
      tests,
      controlPlaneTests: [],
      web: false,
      shell: false,
      lint: undefined,
    });
  });

  it("selects a test reached by two routes once", () => {
    const result = select(
      {
        "server/a.ts": "export const a = 1;\n",
        "server/b.ts": 'import { a } from "./a";\nexport const b = a;\n',
        "server/a.test.ts":
          'import { a } from "./a";\nimport { b } from "./b";\n',
      },
      ["server/a.ts", "server/b.ts"],
    );
    expect(result.tests).toStrictEqual(["server/a.test.ts"]);
  });

  it("does not select a test whose file the diff deletes", () => {
    const result = select({ "server/a.ts": "" }, ["server/gone.test.ts"]);
    expect(result.tests).toStrictEqual([]);
  });
});

describe("selectGateTests, hubs", () => {
  // A hub: shared/i18n/translate.ts, which a copy edit in en.ts reaches. It
  // has n module importers and its own test, n + 1 importers in all.
  const hub = (n: number, extra: Tree = {}): Tree => ({
    "shared/i18n/en.ts": 'export const en = { hi: "Hi" };\n',
    "shared/i18n/translate.ts":
      'import { en } from "./en";\nexport const t = en;\n',
    "shared/i18n/translate.test.ts": 'import { t } from "./translate";\n',
    ...importers(n, "shared/i18n/translate"),
    ...extra,
  });

  it(`walks through a module that ${HUB_IMPORTERS} files import`, () => {
    expect(select(hub(HUB_IMPORTERS - 1), ["shared/i18n/en.ts"]).tests).toEqual(
      [
        ...moduleTests(HUB_IMPORTERS - 1),
        "shared/i18n/translate.test.ts",
      ].sort(),
    );
  });

  // translate.ts imports the changed en.ts, so its own tests run.
  it("stops at a module with one importer more, but selects its own tests", () => {
    expect(select(hub(HUB_IMPORTERS), ["shared/i18n/en.ts"]).tests).toEqual([
      "shared/i18n/translate.test.ts",
    ]);
  });

  it("counts test files as importers of a hub", () => {
    const tree = hub(HUB_IMPORTERS - 1, {
      "shared/i18n/more.test.ts": 'import { t } from "./translate";\n',
    });
    expect(select(tree, ["shared/i18n/en.ts"]).tests).toEqual([
      "shared/i18n/more.test.ts",
      "shared/i18n/translate.test.ts",
    ]);
  });

  // server/test-support/harness.ts: 2 modules and 147 tests import it, and a
  // copy edit reaches it through server/isomux-office.ts (2026-11-04).
  it("selects nothing at a hub that does not import a changed file", () => {
    const tree: Tree = {
      "server/templates.ts": "export const templates = [];\n",
      "server/office.ts":
        'import { templates } from "./templates";\nexport const office = templates;\n',
      "server/office.test.ts": 'import { office } from "./office";\n',
      "server/harness.ts":
        'import { office } from "./office";\nexport const harness = office;\n',
    };
    for (let i = 0; i <= HUB_IMPORTERS; i++)
      tree[`server/h${i}.test.ts`] = 'import { harness } from "./harness";\n';
    expect(select(tree, ["server/templates.ts"]).tests).toEqual([
      "server/office.test.ts",
    ]);
  });

  it("walks on from a hub the diff changes", () => {
    expect(
      select(hub(HUB_IMPORTERS), ["shared/i18n/translate.ts"]).tests,
    ).toEqual(
      [...moduleTests(HUB_IMPORTERS), "shared/i18n/translate.test.ts"].sort(),
    );
  });

  // control-plane/web/lib/services.server.ts (task 3924f913): many routes
  // import it, but few tests stand behind them, so it is no hub.
  // m0..m{n-1} import server/facade.ts, which imports the changed
  // server/dep.ts; `tests` adds the test files behind them.
  const facade = (n: number, tests: Tree = {}): Tree => {
    const tree: Tree = {
      "server/dep.ts": "export const dep = 1;\n",
      "server/facade.ts":
        'import { dep } from "./dep";\nexport const facade = dep;\n',
      ...tests,
    };
    for (let i = 0; i < n; i++)
      tree[`server/m${i}.ts`] =
        `import { facade } from "./facade";\nexport const m = facade;\n`;
    return tree;
  };
  const ownTests = (n: number): Tree =>
    Object.fromEntries(
      Array.from({ length: n }, (_, i) => [
        `server/m${i}.test.ts`,
        `import { m } from "./m${i}";\n`,
      ]),
    );
  const ownTestNames = (n: number) => Object.keys(ownTests(n)).sort();

  it(`walks through a module with ${HUB_IMPORTERS + 1} importers and ${HUB_IMPORTERS} tests behind them`, () => {
    expect(
      select(facade(HUB_IMPORTERS + 1, ownTests(HUB_IMPORTERS)), [
        "server/dep.ts",
      ]).tests,
    ).toEqual(ownTestNames(HUB_IMPORTERS));
  });

  it("stops at that module with one test more behind it", () => {
    expect(
      select(facade(HUB_IMPORTERS + 1, ownTests(HUB_IMPORTERS + 1)), [
        "server/dep.ts",
      ]).tests,
    ).toEqual([]);
  });

  it("counts a test behind several of its importers once", () => {
    const all = Array.from(
      { length: HUB_IMPORTERS + 1 },
      (_, i) => `import { m as m${i} } from "./m${i}";\n`,
    ).join("");
    expect(
      select(facade(HUB_IMPORTERS + 1, { "server/all.test.ts": all }), [
        "server/dep.ts",
      ]).tests,
    ).toEqual(["server/all.test.ts"]);
  });

  it("counts the tests behind it at any depth", () => {
    // Each m{i} has no test of its own; n{i} imports it, and n{i}'s test
    // imports n{i}: the tests stand two modules away.
    const far: Tree = {};
    for (let i = 0; i <= HUB_IMPORTERS; i++) {
      far[`server/n${i}.ts`] =
        `import { m } from "./m${i}";\nexport const n = m;\n`;
      far[`server/n${i}.test.ts`] = `import { n } from "./n${i}";\n`;
    }
    expect(
      select(facade(HUB_IMPORTERS + 1, far), ["server/dep.ts"]).tests,
    ).toEqual([]);
  });

  it(`walks through a module that ${HUB_IMPORTERS} files import, with more tests behind them`, () => {
    // Two tests per module: 2 * (HUB_IMPORTERS - 1) + 1 tests behind
    // translate.ts, but only HUB_IMPORTERS importers.
    const twice: Tree = {};
    for (let i = 0; i < HUB_IMPORTERS - 1; i++)
      twice[`ui/m${i}.more.test.ts`] = `import { m } from "./m${i}";\n`;
    expect(
      select(hub(HUB_IMPORTERS - 1, twice), ["shared/i18n/en.ts"]).tests,
    ).toEqual(
      [
        ...moduleTests(HUB_IMPORTERS - 1),
        ...Object.keys(twice),
        "shared/i18n/translate.test.ts",
      ].sort(),
    );
  });

  // A load edge must not make a hub that stops a walk the import edges let
  // through: translate.ts has HUB_IMPORTERS import edges and one load edge.
  it("does not count a test that loads the module by a computed path as an importer", () => {
    const tree = hub(HUB_IMPORTERS - 1, {
      "shared/i18n/load.test.ts":
        'const t = await import(join(import.meta.dir, "translate.ts"));\n',
    });
    expect(select(tree, ["shared/i18n/en.ts"]).tests).toEqual(
      [
        ...moduleTests(HUB_IMPORTERS - 1),
        "shared/i18n/load.test.ts",
        "shared/i18n/translate.test.ts",
      ].sort(),
    );
  });
});

describe("selectGateTests, path literals", () => {
  const tree: Tree = {
    "docs/features.md": "# Features\n",
    "ui/page.html": "<html></html>\n",
    "scripts/docs.test.ts":
      'const text = readFileSync("docs/features.md", "utf8");\n',
    "ui/page.test.ts":
      'const html = readFileSync(join(import.meta.dir, "page.html"), "utf8");\n',
    "server/readme.test.ts": 'const p = join(root, "../README.md");\n',
    "scripts/name.test.ts": 'const name = "features.md";\n',
  };

  it.each([
    ["repo-relative", "docs/features.md", ["scripts/docs.test.ts"]],
    ["relative to the test's directory", "ui/page.html", ["ui/page.test.ts"]],
    [
      "with ../, relative to the test's directory",
      "README.md",
      ["server/readme.test.ts"],
    ],
    // A test that reads a file the diff deletes must run, and go red.
    ["of a deleted file", "docs/old.md", ["scripts/old.test.ts"]],
  ])("selects a test with a literal path, %s", (_, changed, tests) => {
    const result = select(
      {
        ...tree,
        "scripts/old.test.ts": 'readFileSync("docs/old.md", "utf8");\n',
      },
      [changed],
    );
    expect(result.tests).toEqual(tests);
  });

  // Task b4e5a3a0: control-plane/signin-return.test.ts read
  // web/app/api/session/route.ts through join() with one piece per argument,
  // so no single literal named the path and the gate did not select it.
  const route = "control-plane/web/app/api/session/route.ts";
  const reader = "control-plane/signin-return.test.ts";
  const joined = (...pieces: string[]) =>
    `const p = path.join(import.meta.dir, ${pieces.map((p) => `"${p}"`).join(", ")});\n`;
  const rows: [string, Tree, string, string[]][] = [
    [
      "selects a path joined from one piece per argument",
      { [reader]: joined("web", "app", "api", "session", "route.ts") },
      route,
      [reader],
    ],
    [
      "selects a path in a template literal with a placeholder",
      { "server/docs.test.ts": "const p = `${root}/docs/features.md`;\n" },
      "docs/features.md",
      ["server/docs.test.ts"],
    ],
    [
      "selects the pieces of a path in two literals of the file",
      {
        "server/docs.test.ts":
          'const DOCS = join(ROOT, "docs");\nconst text = readFileSync(join(DOCS, "features.md"), "utf8");\n',
      },
      "docs/features.md",
      ["server/docs.test.ts"],
    ],
    [
      "selects the file name alone, in the test's own directory",
      { "server/a/x.test.ts": 'const p = join(import.meta.dir, "f.ts");\n' },
      "server/a/f.ts",
      ["server/a/x.test.ts"],
    ],
    [
      // Next.js names a dynamic route directory in brackets.
      "selects a path through a dynamic route directory",
      {
        [reader]: joined("web", "app", "api", "progress", "[id]", "route.ts"),
      },
      "control-plane/web/app/api/progress/[id]/route.ts",
      [reader],
    ],
    [
      "does not select a path with one directory piece missing",
      { [reader]: joined("web", "app", "api", "route.ts") },
      route,
      [],
    ],
    [
      // server/ab and server/a share the directory server, not server/a.
      "does not select the file name alone from a directory whose name starts the same",
      { "server/ab/x.test.ts": 'const p = join(import.meta.dir, "f.ts");\n' },
      "server/a/f.ts",
      [],
    ],
    [
      "does not select a piece that only contains the file name",
      { [reader]: joined("web", "app", "api", "session", "old-route.ts") },
      route,
      [],
    ],
    [
      // An import is an edge, not a path the test reads; a type-only one
      // selects nothing (see "no import that names types only").
      "does not select a type-only import with an explicit extension",
      { "server/a.test.ts": 'import type { T } from "./types.ts";\n' },
      "server/types.ts",
      [],
    ],
  ];
  it.each(rows)("%s", (_, tests, changed, expected) => {
    const result = select({ ...tests, [changed]: "export const x = 1;\n" }, [
      changed,
    ]);
    expect([...result.tests, ...result.controlPlaneTests].sort()).toEqual(
      expected,
    );
  });
});

// Task 8d95b62c: the split of scripts/ci-remote.test.ts moved the paths it
// copies and runs (ci-remote.sh, the pre-push hook) into
// scripts/ci-remote-fixture.ts, which is not a test. A test names what a
// module it imports directly names, unless that module is a hub.
describe("selectGateTests, path literals of an imported module", () => {
  const fixture = (name: string) =>
    `export const S = join(import.meta.dir, "${name}");\n`;
  /** n tests in scripts/ that import scripts/fix.ts. */
  const users = (n: number): Tree =>
    Object.fromEntries(
      Array.from({ length: n }, (_, i) => [
        `scripts/u${i}.test.ts`,
        'import { S } from "./fix.ts";\n',
      ]),
    );
  const userTests = (n: number) =>
    Array.from({ length: n }, (_, i) => `scripts/u${i}.test.ts`).sort();

  const rows: [string, Tree, string, string[]][] = [
    [
      "selects each test that imports a module naming the changed path",
      {
        "scripts/fix.ts": fixture("run.sh"),
        ...users(2),
        "scripts/other.test.ts": 'import { x } from "./other.ts";\n',
        "scripts/other.ts": "export const x = 1;\n",
      },
      "scripts/run.sh",
      userTests(2),
    ],
    [
      // ui/x/a.test.ts names no test-support piece: only the module's own
      // directory places page.html.
      "reads the module's path from the module's directory, not the test's",
      {
        "ui/test-support/fix.ts": fixture("page.html"),
        "ui/x/a.test.ts": 'import { S } from "../test-support/fix.ts";\n',
      },
      "ui/test-support/page.html",
      ["ui/x/a.test.ts"],
    ],
    [
      "does not select a test two imports away from the module",
      {
        "scripts/fix.ts": fixture("run.sh"),
        "scripts/mid.ts":
          'import { S } from "./fix.ts";\nexport const m = S;\n',
        "scripts/far.test.ts": 'import { m } from "./mid.ts";\n',
      },
      "scripts/run.sh",
      [],
    ],
    [
      // The walk skips a type-only import; the module's import strings are
      // not paths it names.
      "does not select through an import string of the module",
      {
        "scripts/fix.ts":
          'import type { T } from "./types.ts";\nexport const x = 1;\n',
        "scripts/u0.test.ts": 'import { x } from "./fix.ts";\n',
      },
      "scripts/types.ts",
      [],
    ],
    [
      `selects the tests of a module that ${HUB_IMPORTERS} tests import`,
      {
        "scripts/fix.ts": fixture("run.sh"),
        ...users(HUB_IMPORTERS),
      },
      "scripts/run.sh",
      userTests(HUB_IMPORTERS),
    ],
    [
      "selects nothing through a hub",
      {
        "scripts/fix.ts": fixture("run.sh"),
        ...users(HUB_IMPORTERS + 1),
      },
      "scripts/run.sh",
      [],
    ],
  ];
  it.each(rows)("%s", (_, tree, changed, expected) => {
    const result = select({ ...tree, [changed]: "x\n" }, [changed]);
    expect(result.tests).toEqual(expected);
  });
});

// Task 3924f913: control-plane/web-enterprise.test.ts loads each route by
// `await import(path.join(WEB, "app/api/enterprise", rel, "route.ts"))`. A
// test that loads a module by a computed path imports each source file it
// names; a test that only reads files as text imports none of them.
describe("selectGateTests, load edges", () => {
  const tree: Tree = {
    "server/lib.ts": "export const lib = 1;\n",
    "server/web/route.ts":
      'import { lib } from "../lib";\nexport const route = lib;\n',
    "server/other.ts": "export const other = 1;\n",
    "server/web2/route.ts":
      'import { other } from "../other";\nexport const route = other;\n',
  };
  const at = 'join(import.meta.dir, "web", "route.ts")';
  const rows: [string, string, string, string[]][] = [
    [
      "selects a test that loads the module by import()",
      `const m = await import(${at});\n`,
      "server/lib.ts",
      ["server/t.test.ts"],
    ],
    [
      "selects a test that loads the module by require()",
      `const m = require(${at});\n`,
      "server/lib.ts",
      ["server/t.test.ts"],
    ],
    [
      "selects a test that loads the module by a require function of createRequire",
      `const nodeRequire = createRequire(import.meta.url);\nconst m = nodeRequire(${at});\n`,
      "server/lib.ts",
      ["server/t.test.ts"],
    ],
    [
      "selects a test that loads the module through a variable",
      `const ROUTE = ${at};\nconst m = await import(ROUTE);\n`,
      "server/lib.ts",
      ["server/t.test.ts"],
    ],
    [
      "does not select a test that only reads the module as text",
      `const text = readFileSync(${at}, "utf8");\n`,
      "server/lib.ts",
      [],
    ],
    [
      // A literal import is an edge of its own, not a load by a computed
      // path, so the path the test reads stays text.
      "does not select a test whose only import() takes a literal",
      `const m = await import("./x.ts");\nconst text = readFileSync(${at}, "utf8");\n`,
      "server/lib.ts",
      [],
    ],
    [
      "does not select a test for a module it loads no importer of",
      `const m = await import(${at});\n`,
      "server/other.ts",
      [],
    ],
  ];
  it.each(rows)("%s", (_, test, changed, expected) => {
    const result = select(
      {
        ...tree,
        "server/x.ts": "export const x = 1;\n",
        "server/t.test.ts": test,
      },
      [changed],
    );
    expect(result.tests).toEqual(expected);
  });

  // The 8cc2862f path: enterprise-invoices.ts -> services.server.ts (a
  // dynamic import) -> the portal route -> web-enterprise.test.ts.
  it("selects a test that loads a route for a change two modules behind it", () => {
    const test = [
      'const WEB = path.join(import.meta.dir, "web");',
      "const route = async (rel: string) =>",
      '  await import(path.join(WEB, "app/api/enterprise", rel, "route.ts"));',
      'const portal = await route("billing/portal");',
      "",
    ].join("\n");
    const result = select(
      {
        "control-plane/enterprise-invoices.ts": "export const inv = 1;\n",
        "control-plane/web/lib/services.server.ts":
          'export const load = () => import("../../enterprise-invoices");\n',
        "control-plane/web/app/api/enterprise/billing/portal/route.ts":
          'import { load } from "../../../../../lib/services.server";\nexport const POST = load;\n',
        "control-plane/web-enterprise.test.ts": test,
      },
      ["control-plane/enterprise-invoices.ts"],
    );
    expect(result.controlPlaneTests).toEqual([
      "control-plane/web-enterprise.test.ts",
    ]);
  });
});

describe("selectGateTests, whole-tree tests", () => {
  const tree: Tree = {
    "ui/first-bundle.test.ts": "// walks ui/\n",
    "ui/deep/style.css": "a {}\n",
    "server/a.ts": "export const a = 1;\n",
  };
  const table = { "ui/first-bundle.test.ts": ["ui/**"] };

  it.each([
    ["a changed file", "ui/deep/style.css", ["ui/first-bundle.test.ts"]],
    ["a deleted file", "ui/deep/gone.css", ["ui/first-bundle.test.ts"]],
    ["no file", "server/a.ts", []],
  ])("selects a test whose glob matches %s", (_, changed, tests) => {
    expect(select(tree, [changed], table).tests).toEqual(tests);
  });

  // A rename of a whole-tree test or of the directory it reads must fail
  // the gate, not drop the test from every later gate.
  it.each([
    [
      "a key that is not tracked",
      { "ui/gone.test.ts": ["ui/**"] },
      "ui/gone.test.ts",
    ],
    [
      "a key that is not a test file",
      { "server/a.ts": ["ui/**"] },
      "server/a.ts",
    ],
    [
      "a glob that matches no tracked file",
      { "ui/first-bundle.test.ts": ["web/**"] },
      "web/**",
    ],
  ])("throws, naming it, on %s", (_, wholeTree, offender) => {
    expect(() => select(tree, ["server/a.ts"], wholeTree)).toThrow(offender);
  });

  it("has a table that holds at the current HEAD", () => {
    const root = join(import.meta.dir, "..");
    const ls = spawnSync("git", ["ls-files", "-z"], {
      cwd: root,
      encoding: "utf8",
    });
    expect(ls.status, ls.stderr).toBe(0);
    const files = ls.stdout.split("\0").filter(Boolean);
    expect(Object.keys(WHOLE_TREE_TESTS).length).toBeGreaterThan(0);
    // The table checks need the paths only: no file is read.
    const result = selectGateTests({
      files,
      read: () => "",
      changed: Object.keys(WHOLE_TREE_TESTS),
      wholeTree: WHOLE_TREE_TESTS,
      pathLists: {},
    });
    // Each key is a changed test here, so each one selects itself.
    expect([...result.tests, ...result.controlPlaneTests].sort()).toEqual(
      Object.keys(WHOLE_TREE_TESTS).sort(),
    );
  });
});

// The tracked files at HEAD and their text, for the checks of the real table.
function headTree(): { files: string[]; read: (path: string) => string } {
  const root = join(import.meta.dir, "..");
  const ls = spawnSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "utf8",
  });
  expect(ls.status, ls.stderr).toBe(0);
  return {
    files: ls.stdout.split("\0").filter(Boolean),
    read: (path) => {
      try {
        return readFileSync(join(root, path), "utf8");
      } catch {
        return "";
      }
    },
  };
}

describe("selectGateTests, whole-tree table at HEAD", () => {
  // A diff that touches what a tree-walking test reads selects that test.
  // Task 6d35d677 changed formal/sign-in/check.sh and the gate did not run
  // scripts/shell-pipe-grep.test.ts. No file is read: only the table selects.
  const { files } = headTree();
  it.each([
    [
      "a tracked shell script",
      "formal/sign-in/check.sh",
      "scripts/shell-pipe-grep.test.ts",
    ],
    [
      "a new script with no suffix",
      "scripts/new-tool",
      "scripts/shell-pipe-grep.test.ts",
    ],
    [
      "a workflow",
      ".github/workflows/build.yml",
      "scripts/workflow-pins.test.ts",
    ],
    [
      "a composite action",
      "tools/setup/action.yml",
      "scripts/workflow-pins.test.ts",
    ],
    [
      "a control-plane module",
      "control-plane/new-module.ts",
      "formal/provisioning/conformance.test.ts",
    ],
    [
      "a TypeScript file",
      "server/new-module.ts",
      "scripts/eslint-config.test.ts",
    ],
    ["an .mjs file", "scripts/new-tool.mjs", "scripts/eslint-config.test.ts"],
    ["a TypeScript file", "server/new-module.ts", "scripts/gate-tests.test.ts"],
    ["an .mjs file", "scripts/new-tool.mjs", "scripts/gate-tests.test.ts"],
  ])("a change to %s (%s) selects %s", (_, changed, test) => {
    const result = selectGateTests({
      files,
      read: () => "",
      changed: [changed],
      wholeTree: WHOLE_TREE_TESTS,
      pathLists: {},
    });
    expect([...result.tests, ...result.controlPlaneTests]).toContain(test);
  });
});

describe("selectGateTests, path-list tests", () => {
  // formal/sources.test.ts resolves each path and symbol that a manifest
  // lists. Task c77c2bc2 moved a listed symbol out of a listed file, and the
  // gate did not run the test.
  const manifest = JSON.stringify(
    {
      sources: [
        { path: "server/a.ts" },
        { path: "server/gone.ts" },
        { path: "server/c.tsx" },
      ],
    },
    null,
    2,
  );
  const tree: Tree = {
    "formal/sources.test.ts": "// reads every manifest\n",
    "formal/m/sources.json": manifest,
    // Names server/b.ts, but no glob matches it.
    "formal/m/notes.json": '{ "path": "server/b.ts" }\n',
    "server/a.ts": "export const a = 1;\n",
    "server/c.ts": "export const c = 1;\n",
    "server/c.tsx": "export const x = 1;\n",
    "server/b.ts": "export const b = 1;\n",
    "a.ts": "export const r = 1;\n",
  };
  const table = { "formal/sources.test.ts": ["formal/*/sources.json"] };

  it.each([
    ["an edit to a listed file", ["server/a.ts"], ["formal/sources.test.ts"]],
    // --no-renames: a move gives the old path, which the manifest still names.
    [
      "a move of a listed file",
      ["server/gone.ts", "server/new.ts"],
      ["formal/sources.test.ts"],
    ],
    [
      "a change to a list file",
      ["formal/m/sources.json"],
      ["formal/sources.test.ts"],
    ],
    ["a new list file", ["formal/n/sources.json"], ["formal/sources.test.ts"]],
    ["a file named only outside the list glob", ["server/b.ts"], []],
    ["a file whose path is the start of a listed path", ["server/c.ts"], []],
    ["a file whose path is the end of a listed path", ["a.ts"], []],
  ])("%s", (_, changed, tests) => {
    expect(select(tree, changed, {}, table).tests).toEqual(tests);
  });

  it("selects nothing without the table", () => {
    expect(select(tree, ["server/a.ts"]).tests).toEqual([]);
  });

  // A rename of the test or of its lists must fail the gate, not drop the
  // test from every later gate. The error names the path-list table.
  it.each([
    [
      "a key that is not tracked",
      { "formal/gone.test.ts": ["formal/*/sources.json"] },
      "formal/gone.test.ts",
    ],
    [
      "a key that is not a test file",
      { "server/a.ts": ["formal/*/sources.json"] },
      "server/a.ts",
    ],
    [
      "a glob that matches no tracked file",
      { "formal/sources.test.ts": ["formal/*/manifest.json"] },
      "formal/*/manifest.json",
    ],
  ])("throws, naming it, on %s", (_, pathLists, offender) => {
    let message = "";
    try {
      select(tree, ["server/b.ts"], {}, pathLists);
    } catch (error) {
      message = String(error);
    }
    expect(message).toContain(offender);
    expect(message).not.toContain("whole-tree");
  });
});

describe("selectGateTests, path-list table at HEAD", () => {
  const { files, read } = headTree();
  const lists = files.filter((f) => /^formal\/[^/]+\/sources\.json$/.test(f));
  // A path of this repository that a manifest lists today.
  const listed = lists
    .map(
      (f) =>
        JSON.parse(read(f)) as { repo?: string; sources: { path: string }[] },
    )
    .find((m) => m.repo === undefined)!.sources[0]!.path;
  // Only the manifests are read: the cases need no import edge.
  const manifestsOnly = (path: string) =>
    lists.includes(path) ? read(path) : "";

  it("holds at the current HEAD", () => {
    expect(Object.keys(PATH_LIST_TESTS)).toContain("formal/sources.test.ts");
    // A key or glob that does not hold throws here.
    selectGateTests({
      files,
      read: () => "",
      changed: [],
      wholeTree: {},
      pathLists: PATH_LIST_TESTS,
    });
  });

  // An edit keeps the file at HEAD; a deletion or a move takes it out.
  it.each([
    ["an edit to", files],
    ["the deletion of", files.filter((f) => f !== listed)],
  ])(`%s ${listed} selects formal/sources.test.ts`, (_, tracked) => {
    const result = selectGateTests({
      files: tracked,
      read: manifestsOnly,
      changed: [listed],
      wholeTree: {},
      pathLists: PATH_LIST_TESTS,
    });
    expect(result.tests).toContain("formal/sources.test.ts");
  });

  it("does not select formal/sources.test.ts on an unlisted file", () => {
    const unlisted = "server/no-manifest-lists-this.ts";
    expect(lists.some((f) => read(f).includes(JSON.stringify(unlisted)))).toBe(
      false,
    );
    const result = selectGateTests({
      files,
      read: manifestsOnly,
      changed: [unlisted],
      wholeTree: {},
      pathLists: PATH_LIST_TESTS,
    });
    expect(result.tests).not.toContain("formal/sources.test.ts");
  });
});

describe("treeWalkers", () => {
  const tree: Tree = {
    // Listed last in the tree, first in the result: the result is sorted.
    "ui/z-own.test.ts":
      'const files = Bun.spawnSync(["git", "ls-files", "-z"]);\n',
    "scripts/ls-tree.test.ts":
      'spawnSync("git", ["ls-tree", "--name-only", "HEAD"]);\n',
    "scripts/git-grep-array.test.ts":
      'Bun.spawnSync(["git", "grep", "-lF", URL], { cwd: ROOT });\n',
    "scripts/git-grep-args.test.ts":
      'spawnSync("git", ["grep", "-n", pattern], { cwd: ROOT });\n',
    "scripts/git-grep-shell.test.ts": "$`git grep -l ${pattern}`;\n",
    "scripts/glob.test.ts":
      'new Bun.Glob("control-plane/**/*.ts").scanSync(ROOT);\n',
    "scripts/glob-import.test.ts":
      'import { Glob } from "bun";\nnew Glob("**").scanSync(ROOT);\n',
    "scripts/readdir-root.test.ts":
      'const slugs = readdirSync(join(ROOT, "docs"));\n',
    "site/readdir-repo.test.ts": "for (const e of readdirSync(REPO)) {}\n",
    "scripts/readdir-repo-root.test.ts":
      "readdirSync(resolve(REPO_ROOT, 'site'));\n",
    "ui/view.dom.test.tsx": 'spawnSync("git", ["ls-files"]);\n',
    // One hop: a non-test helper that walks, by a relative path and by the
    // @shared/ alias.
    "scripts/walk.ts":
      'export const all = () => execFileSync("git", ["ls-files", "-z"]);\n',
    "scripts/helper.test.ts": 'import { all } from "./walk.ts";\n',
    "shared/walk.ts":
      'export const all = () => new Glob("**").scanSync(".");\n',
    "ui/alias.test.ts": 'import { all } from "@shared/walk";\n',
    // Two hops: not seen.
    "scripts/mid.ts": 'export { all } from "./walk.ts";\n',
    "scripts/two-hops.test.ts": 'import { all } from "./mid";\n',
    // A test file it imports does not count: that test is listed itself.
    "scripts/imports-test.test.ts": 'import "./glob.test.ts";\n',
    // Not a walk of the repository.
    "scripts/readdir-temp.test.ts":
      "readdirSync(dir);\nreaddirSync(root, { recursive: true });\n",
    "scripts/plain-grep.test.ts": 'spawnSync("grep", ["-qx", p, FILE]);\n',
    "scripts/plain.test.ts": 'import { x } from "./plain.ts";\n',
    "scripts/plain.ts": "export const x = 1;\n",
    "scripts/unread.test.ts": undefined,
  };

  it("lists the tests that walk the tree, directly or through one helper", () => {
    expect(treeWalkers(Object.keys(tree), (path) => tree[path])).toEqual([
      "scripts/git-grep-args.test.ts",
      "scripts/git-grep-array.test.ts",
      "scripts/git-grep-shell.test.ts",
      "scripts/glob-import.test.ts",
      "scripts/glob.test.ts",
      "scripts/helper.test.ts",
      "scripts/ls-tree.test.ts",
      "scripts/readdir-repo-root.test.ts",
      "scripts/readdir-root.test.ts",
      "site/readdir-repo.test.ts",
      "ui/alias.test.ts",
      "ui/view.dom.test.tsx",
      "ui/z-own.test.ts",
    ]);
  });

  // The guard: a test that walks the tree and is in no table fails the gate,
  // so a new walker cannot hide from the selector (task 99ceabb6).
  it("finds every tree walker at HEAD in one of the two tables", () => {
    const { files, read } = headTree();
    const walkers = treeWalkers(files, read);
    // The scan sees a walker through a helper (shell-pipe-grep.ts) and a
    // direct one.
    expect(walkers).toContain("scripts/shell-pipe-grep.test.ts");
    expect(walkers).toContain("scripts/workflow-pins.test.ts");
    const unlisted = walkers.filter(
      (test) => !(test in WHOLE_TREE_TESTS) && !(test in NOT_WHOLE_TREE),
    );
    expect(unlisted).toEqual([]);
    // An exemption for a test that no longer matches, or that is gone, is
    // stale.
    const stale = Object.keys(NOT_WHOLE_TREE).filter(
      (test) => !walkers.includes(test),
    );
    expect(stale).toEqual([]);
    const both = Object.keys(NOT_WHOLE_TREE).filter(
      (test) => test in WHOLE_TREE_TESTS,
    );
    expect(both).toEqual([]);
    for (const [test, why] of Object.entries(NOT_WHOLE_TREE))
      expect(why.trim(), test).not.toBe("");
  });
});

describe("selectGateTests, control-plane", () => {
  const tree: Tree = {
    "shared/x.ts": "export const x = 1;\n",
    "shared/i18n/en.ts": "export const en = {};\n",
    "shared/i18n/translate.ts":
      'import { en } from "./en";\nexport const t = en;\n',
    ...importers(HUB_IMPORTERS + 1, "shared/i18n/translate"),
    "control-plane/plans.ts":
      'import { x } from "../shared/x";\nexport const plans = x;\n',
    "control-plane/store.test.ts": 'import { plans } from "./plans";\n',
    "control-plane/web/app/page.tsx":
      'import { plans } from "../../plans";\nimport { t } from "../../../shared/i18n/translate";\n',
    "control-plane/web/package.json": "{}\n",
    "server/y.ts": "export const y = 1;\n",
    "server/y.test.ts": 'import { y } from "./y";\n',
  };

  it("puts a selected control-plane test apart from the gate's tests", () => {
    expect(select(tree, ["shared/x.ts"])).toEqual({
      tests: [],
      controlPlaneTests: ["control-plane/store.test.ts"],
      web: true,
      shell: false,
      lint: ["shared/x.ts"],
    });
  });

  it.each([
    ["a module control-plane/web reaches", "shared/x.ts", true],
    // The web walk is one yes or no: no hub stops it.
    [
      "a module control-plane/web reaches through a hub",
      "shared/i18n/en.ts",
      true,
    ],
    ["a file under control-plane/web", "control-plane/web/package.json", true],
    ["a module control-plane/web does not reach", "server/y.ts", false],
  ])("asks for ci:web for a change to %s: %p", (_, changed, web) => {
    expect(select(tree, [changed]).web).toBe(web);
  });
});

describe("selectGateTests, lint", () => {
  // The gate lints what the diff left in the tree; ci:web lints its package
  // whole, and a change there always asks for it.
  it("lists the changed source files at HEAD, less those of control-plane/web", () => {
    const tree: Tree = {
      "server/a.ts": "export const a = 1;\n",
      "server/a.test.ts": 'import { a } from "./a";\n',
      "ui/view.tsx": "export const View = () => null;\n",
      "eslint.config.js": "export default [];\n",
      "control-plane/plans.ts": "export const plans = 1;\n",
      "control-plane/web/page.tsx": "export const Page = () => null;\n",
      "docs/a.md": "# a\n",
      "scripts/run.sh": "exit 0\n",
      "server/same.ts": "export const same = 1;\n",
    };
    const changed = Object.keys(tree).filter((f) => f !== "server/same.ts");
    const { lint } = select(tree, [...changed, "server/deleted.ts"]);
    expect([...lint].sort()).toEqual([
      "control-plane/plans.ts",
      "eslint.config.js",
      "server/a.test.ts",
      "server/a.ts",
      "ui/view.tsx",
    ]);
  });
});

describe("selectGateTests, shell", () => {
  const tree: Tree = {
    "scripts/run.sh": "exit 0\n",
    ".githooks/pre-push": "#!/usr/bin/env bash\nexit 0\n",
    "scripts/tool.py": "#!/usr/bin/env python3\n",
    ".shellcheckrc": "disable=SC2015\n",
    "scripts/shellcheck.ts": "export const check = 1;\n",
    "scripts/shell-pipe-grep.ts": "export const scripts = 1;\n",
    "scripts/lint.ts": "export const lint = 1;\n",
    "docs/a.md": "```\n#!/bin/sh\n```\n",
  };
  it.each([
    ["scripts/run.sh", true],
    [".githooks/pre-push", true],
    // Another script can source it.
    ["scripts/deleted.sh", true],
    // The check, its rules, and the module that lists the scripts.
    [".shellcheckrc", true],
    ["scripts/shellcheck.ts", true],
    ["scripts/shell-pipe-grep.ts", true],
    ["scripts/tool.py", false],
    ["scripts/lint.ts", false],
    ["docs/a.md", false],
  ])("asks for ShellCheck for a change to %s: %p", (changed, shell) => {
    expect(select(tree, [changed]).shell).toBe(shell);
  });
});

// Task ac49d858: server/test-support/queue-reliability.test.ts reaches
// message-queue.ts only through harness.ts, a hub, so the walk stopped there.
// A test behind a hub runs when it reaches a changed source file and its name
// shares a word with that file's name.
describe("selectGateTests, name affinity", () => {
  // server/harness.ts: a hub over HUB_IMPORTERS + 1 tests whose names share
  // no word with any changed file, and that reaches each target through
  // server/core.ts, which imports nothing else. `tests` also import it.
  const rel = (from: string, to: string) => {
    const r = posix.relative(posix.dirname(from), to);
    return r.startsWith(".") ? r : `./${r}`;
  };
  const behindHub = (targets: string[], tests: string[]): Tree => {
    const tree: Tree = {
      "server/core.ts": `${targets.map((t, i) => `import * as m${i} from "${rel("server/core.ts", t)}";\n`).join("")}export const core = 1;\n`,
      "server/harness.ts":
        'import { core } from "./core";\nexport const harness = core;\n',
    };
    for (const t of targets) tree[t] = "export const x = 1;\n";
    const fillers = Array.from(
      { length: HUB_IMPORTERS + 1 },
      (_, i) => `server/h${i}.test.ts`,
    );
    for (const t of [...fillers, ...tests])
      tree[t] = `import { harness } from "${rel(t, "server/harness.ts")}";\n`;
    return tree;
  };

  // Each row: the changed file, a test behind the hub, whether it runs.
  const rows: [string, string, string, boolean][] = [
    [
      "shares a word",
      "server/message-queue.ts",
      "server/queue-reliability.test.ts",
      true,
    ],
    [
      "shares no word",
      "server/message-queue.ts",
      "server/session-lifecycle.test.ts",
      false,
    ],
    [
      "holds a word of the changed file only as part of a longer word",
      "server/queue.ts",
      "server/queued-item.test.ts",
      false,
    ],
    [
      "shares a word of a camelCase changed file",
      "ui/AppWidgetPage.tsx",
      "ui/app-shell.test.ts",
      true,
    ],
    [
      "has a camelCase name that shares a word",
      "ui/panel-frame.ts",
      "ui/widgetPanel.test.ts",
      true,
    ],
    [
      "shares the acronym of a changed file",
      "ui/URLBar.tsx",
      "ui/url-parse.test.ts",
      true,
    ],
    [
      "shares the word after the acronym of a changed file",
      "ui/URLBar.tsx",
      "ui/bar-chart.test.ts",
      true,
    ],
    [
      "shares a word split by an underscore",
      "server/message_queue.ts",
      "server/queue.test.ts",
      true,
    ],
    [
      "shares only a directory name with the changed file",
      "ui/office/chair.ts",
      "ui/office-map.test.ts",
      false,
    ],
    // File-kind words name no subject.
    ["shares only test", "server/test-env.ts", "server/session.test.ts", false],
    ["shares only dom", "ui/dom-helper.ts", "ui/chat.dom.test.tsx", false],
    ["shares only di", "server/di-wire.ts", "server/chat.di.test.ts", false],
    [
      "shares only live",
      "server/live-feed.ts",
      "server/agent.live.test.ts",
      false,
    ],
    ["shares only e2e", "ui/e2e-runner.ts", "ui/flow.e2e.test.ts", false],
    ["shares only index", "ui/lib/index.ts", "ui/index-page.test.ts", false],
    [
      "shares only an extension",
      "ui/tsx-loader.ts",
      "ui/panel.test.tsx",
      false,
    ],
  ];
  it.each(rows)(
    "a test behind a hub that %s: %s, %s, selected: %p",
    (_, changed, test, runs) => {
      expect(select(behindHub([changed], [test]), [changed]).tests).toEqual(
        runs ? [test] : [],
      );
    },
  );

  it("does not select a test that shares a word but does not reach the changed file", () => {
    const tree: Tree = {
      ...behindHub(["server/message-queue.ts"], []),
      "server/other.ts": "export const other = 1;\n",
      "server/queue-other.test.ts": 'import { other } from "./other";\n',
    };
    expect(select(tree, ["server/message-queue.ts"]).tests).toEqual([]);
  });

  // The word must be shared with a changed file the test reaches, not with
  // any changed file: queue-reliability reaches agent-manager.ts, not
  // queue-store.ts.
  it("pairs each changed file with the tests that reach it", () => {
    const tree: Tree = {
      ...behindHub(
        ["server/agent-manager.ts"],
        ["server/queue-reliability.test.ts", "server/agent-restore.test.ts"],
      ),
      "server/queue-store.ts": "export const store = 1;\n",
    };
    expect(
      select(tree, ["server/agent-manager.ts", "server/queue-store.ts"]).tests,
    ).toEqual(["server/agent-restore.test.ts"]);
  });

  it("selects a test two hubs away", () => {
    // server/harness.ts reaches server/outer.ts, a second hub over its own
    // HUB_IMPORTERS + 1 tests; queue-flow.test.ts imports outer.ts.
    const tree: Tree = {
      ...behindHub(["server/message-queue.ts"], []),
      "server/outer.ts":
        'import { harness } from "./harness";\nexport const outer = harness;\n',
      "server/queue-flow.test.ts": 'import { outer } from "./outer";\n',
    };
    for (let i = 0; i <= HUB_IMPORTERS; i++)
      tree[`server/o${i}.test.ts`] = 'import { outer } from "./outer";\n';
    expect(select(tree, ["server/message-queue.ts"]).tests).toEqual([
      "server/queue-flow.test.ts",
    ]);
  });
});
