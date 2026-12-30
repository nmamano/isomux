// The type check of every gate (tasks 382fe948, 53a41bd9): the CI tsc stage
// runs `bun run typecheck`, and scripts/typecheck.ts runs the native compiler
// (TypeScript 7) once per partition of tsconfig.json's include entries, one
// after another, so the peak memory is one partition's, not the whole tree's.
// Each run case runs the tsc stage's own command in a small fixture package
// whose typecheck script is the repository's. The table against the
// repository's own files: scripts/typecheck-partitions.test.ts.
import { afterEach, describe, expect, it } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { stages } from "./ci";
import { PARTITIONS, type Program, partitions } from "./typecheck";

const ROOT = join(import.meta.dir, "..");
const tsc = stages.find((s) => s.name === "tsc")!;
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

/**
 * Every entry of the partition table, and lib, which has no program of its
 * own. An entry is a folder, a file or a glob (server/*.test.ts).
 */
const AREAS = [...PARTITIONS.flat(), "lib"];

/** The include entries of the fixture: the top-level folder of each area. */
const TOPS = [...new Set(AREAS.map((area) => area.split("/")[0]))];

/** A file that `area` holds: `name`.ts in a folder, a glob's `*` as `name`. */
function fileIn(area: string, name: string): string {
  if (area.includes("*")) return area.replaceAll("*", name);
  return /\.tsx?$/.test(area) ? area : `${area}/${name}.ts`;
}

/** A file in each area that imports lib/shared.ts: no program is empty. */
const CLEAN: Record<string, string> = {
  ...Object.fromEntries(
    AREAS.map((area) => {
      const file = fileIn(area, "a");
      return [
        file,
        `import { s } from "${relative(dirname(file), "lib") || "."}/shared";\nexport const n = s;\n`,
      ];
    }),
  ),
  "lib/shared.ts": "export const s: number = 1;\n",
};

/**
 * A package with the repository's typecheck script (or `script`), a
 * tsconfig.json with a comment (as the repository's has), the include entries
 * TOPS, lib/skip excluded, and no ambient types and the ES5 standard library
 * (or `compilerOptions`).
 */
function fixture(
  files: Record<string, string> = {},
  script?: string,
  include: string[] | null = TOPS,
  compilerOptions: Record<string, unknown> = {
    target: "ESNext",
    module: "ESNext",
    moduleResolution: "bundler",
    strict: true,
    skipLibCheck: true,
    types: [],
    // The smallest standard library: tsc reads lib.esnext and lib.dom in
    // about a second per program, and a run case runs one program per
    // partition.
    lib: ["ES5"],
  },
): string {
  const dir = mkdtempSync(join(tmpdir(), "typecheck-test-"));
  roots.push(dir);
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
    scripts: Record<string, string>;
  };
  // The fixture has no scripts/ folder: run the repository's scripts by path.
  const repoScript = pkg.scripts.typecheck.replaceAll(
    "scripts/",
    `${ROOT}/scripts/`,
  );
  expect(repoScript).not.toBe(pkg.scripts.typecheck);
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ scripts: { typecheck: script ?? repoScript } }),
  );
  symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"));
  const config = {
    compilerOptions,
    ...(include ? { include } : {}),
    exclude: ["lib/skip"],
  };
  writeFileSync(
    join(dir, "tsconfig.json"),
    `// A comment, as in the repository's tsconfig.json.\n${JSON.stringify(config, null, 2)}\n`,
  );
  for (const [path, source] of Object.entries({ ...CLEAN, ...files })) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), source);
  }
  return dir;
}

/** Every file and folder under `dir`, node_modules left out. */
function tree(dir: string): string[] {
  return readdirSync(dir, { recursive: true })
    .map(String)
    .filter((path) => !path.startsWith("node_modules"))
    .sort();
}

async function run(
  dir: string,
  extra: string[] = [],
): Promise<{ code: number; out: string }> {
  const child = Bun.spawn([...tsc.command, ...extra], {
    cwd: dir,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, out: out + err };
}

/** The nested entries (a/b) of a partition table, not the top-level ones. */
const nested = (table: string[][]) =>
  table.flat().filter((entry) => entry.includes("/"));

/**
 * The indexes of the programs that have `file` as a root: an include entry
 * holds it (the path, a folder above it or a glob) and no exclude entry does.
 * The **\/*.d.ts entries add only declaration files.
 */
function rootsOf(programs: Program[], file: string): number[] {
  const holds = (entry: string) =>
    entry.includes("*")
      ? new RegExp(
          `^${entry.split("*").map(RegExp.escape).join("[^/]*")}$`,
        ).test(file)
      : file === entry || file.startsWith(`${entry}/`);
  return programs.flatMap((program, index) =>
    program.include.some((entry) => !entry.includes("**") && holds(entry)) &&
    !program.exclude.some(holds)
      ? [index]
      : [],
  );
}

describe("partitions", () => {
  it("gives each partition its own program, every other entry one more, last, and no empty program", () => {
    const programs = partitions(["c", "a", "b", "d"], [["a"], ["b"]]);
    expect(programs.map((program) => program.include[0])).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(programs.at(-1)!.include).toEqual(["c", "d"]);
    expect(partitions(["c"], [["a"], ["b"]])).toEqual([
      { include: ["c"], exclude: [] },
    ]);
    expect(partitions(["a"], [["a"], ["b"]])).toHaveLength(1);
  });

  it("makes each file a root of exactly one program, also with nested partitions, in any partition order", () => {
    const include = ["a", "s", "lib"];
    const files = ["a/x.ts", "a/n/x.ts", "a/m/x.ts", "a/nn/x.ts"];
    files.push("s/x.ts", "s/p/x.ts", "lib/x.ts");
    const tables = [
      [["a/n", "a/m"], ["a"], ["s/p"]],
      [["s/p"], ["a"], ["a/n", "a/m"]],
    ];
    for (const table of tables) {
      const programs = partitions(include, table);
      const owner = (file: string) => {
        const roots = rootsOf(programs, file);
        expect(roots, `${file} in ${JSON.stringify(programs)}`).toHaveLength(1);
        return programs[roots[0]].include.filter((e) => !e.includes("*"));
      };
      // A nested partition takes its paths from the partition above it and
      // from the program of the entries no partition takes.
      expect(owner("a/n/x.ts")).toEqual(["a/n", "a/m"]);
      expect(owner("a/m/x.ts")).toEqual(["a/n", "a/m"]);
      expect(owner("a/x.ts")).toEqual(["a"]);
      expect(owner("a/nn/x.ts")).toEqual(["a"]);
      expect(owner("s/p/x.ts")).toEqual(["s/p"]);
      expect(owner("s/x.ts")).toEqual(["s", "lib"]);
      expect(owner("lib/x.ts")).toEqual(["s", "lib"]);
      // The entries no partition takes stay last.
      expect(programs.at(-1)!.include).toEqual(["s", "lib"]);
    }
  });

  it("gives a partition of files and globs exactly those files, in any partition order", () => {
    const table = [
      ["a/n/r-*.test.ts"],
      ["a/n"],
      ["a/*.test.ts", "s/one.ts", "s/p/two.ts"],
      ["a"],
      ["s/p"],
    ];
    for (const order of [table, table.toReversed()]) {
      const programs = partitions(["a", "s", "lib"], order);
      const owner = (file: string) => {
        const roots = rootsOf(programs, file);
        expect(roots, `${file} in ${JSON.stringify(programs)}`).toHaveLength(1);
        return programs[roots[0]].include.filter((e) => !e.includes("**"));
      };
      const globs = table[2];
      expect(owner("a/n/r-x.test.ts")).toEqual(["a/n/r-*.test.ts"]);
      expect(owner("a/n/x.test.ts")).toEqual(["a/n"]);
      expect(owner("a/x.test.ts")).toEqual(globs);
      expect(owner("s/one.ts")).toEqual(globs);
      expect(owner("s/p/two.ts")).toEqual(globs);
      expect(owner("a/x.ts")).toEqual(["a"]);
      // The glob's * stays in its folder.
      expect(owner("a/m/x.test.ts")).toEqual(["a"]);
      expect(owner("s/p/x.ts")).toEqual(["s/p"]);
      expect(owner("s/x.ts")).toEqual(["s", "lib"]);
      // The program gets the globals of each folder it takes files from.
      expect(programs[rootsOf(programs, "s/one.ts")[0]].include).toEqual([
        ...globs,
        "a/**/*.d.ts",
        "s/**/*.d.ts",
      ]);
    }
  });

  it("skips a nested partition whose top-level entry is not in include", () => {
    const programs = partitions(["b", "c"], [["a/n"], ["b"]]);
    expect(programs.map((program) => program.include)).toEqual([["b"], ["c"]]);
    expect(programs.flatMap((program) => program.exclude)).toEqual([]);
  });
});

describe("bun run typecheck", () => {
  it("the tsc stage runs the package's typecheck script", async () => {
    const dir = fixture({}, "exit 7");
    expect((await run(dir)).code).toBe(7);
  });

  it("passes a clean package and writes no file into it", async () => {
    const dir = fixture();
    const before = tree(dir);
    const res = await run(dir);
    expect(res.code, res.out).toBe(0);
    expect(tree(dir)).toEqual(before);
  });

  it("keeps tsconfig.json's exclude", async () => {
    // The same file fails in lib/ (the type error case below). One program:
    // the exclude goes to each program alike.
    const dir = fixture(
      { "lib/skip/bad.ts": 'export const n: number = "one";\n' },
      undefined,
      ["lib"],
    );
    const res = await run(dir);
    expect(res.code, res.out).toBe(0);
  });

  it("checks every file when tsconfig.json has no include entry", async () => {
    // tsc's own default then: every file under the package, not none.
    const dir = fixture(
      { "server/bad.ts": 'export const n: number = "one";\n' },
      undefined,
      null,
    );
    const res = await run(dir);
    expect(res.code).not.toBe(0);
    expect(res.out).toContain("server/bad.ts");
  });

  it("checks each area in its own program, every area once, nested partitions too", async () => {
    // Extra arguments go to every tsc run. With --listFilesOnly each program
    // lists its files: the shared file is in every program, each area's own
    // file in exactly one.
    expect(nested(PARTITIONS).length).toBeGreaterThan(0);
    const dir = fixture();
    const res = await run(dir, ["--listFilesOnly"]);
    expect(res.code, res.out).toBe(0);
    const listed = (path: string) =>
      res.out.split("\n").filter((line) => line.trim() === join(dir, path))
        .length;
    const programs = res.out
      .split("\n")
      .filter((line) => line.startsWith("typecheck: ")).length;
    expect(programs).toBe(partitions(TOPS).length);
    expect(listed("lib/shared.ts")).toBe(programs);
    for (const area of AREAS) expect(listed(fileIn(area, "a")), area).toBe(1);
  });

  // One run for every area: each program runs, also after one failed.
  it("names a type error in every area in one run, nested partitions and their parents too", async () => {
    expect(nested(PARTITIONS).length).toBeGreaterThan(0);
    const dir = fixture(
      Object.fromEntries(
        AREAS.map((area) => [
          fileIn(area, "bad"),
          'export const n: number = "one";\n',
        ]),
      ),
    );
    const res = await run(dir);
    expect(res.code).not.toBe(0);
    expect(res.out).toContain("TS2322");
    for (const area of AREAS)
      expect(res.out, area).toContain(fileIn(area, "bad"));
  });

  it("gives a nested partition the globals its top-level area declares in a .d.ts", async () => {
    // A .d.ts with no import or export declares globals, and no import pulls
    // it into a program (ui/speech-recognition.d.ts in the repository).
    const inner = nested(PARTITIONS);
    expect(inner.length).toBeGreaterThan(0);
    const files: Record<string, string> = {};
    for (const area of inner) {
      const top = area.split("/")[0];
      files[`${top}/fixture-globals.d.ts`] =
        "declare var fixtureGlobal: number;\n";
      files[`${top}/uses.ts`] = "export const g: number = fixtureGlobal;\n";
      files[fileIn(area, "uses")] = "export const g: number = fixtureGlobal;\n";
    }
    const dir = fixture(files);
    const res = await run(dir);
    expect(res.code, res.out).toBe(0);
    // The same use with no .d.ts fails: the case checks the global.
    const bare = fixture(
      { "lib/uses.ts": files[fileIn(inner[0], "uses")] },
      undefined,
      ["lib"],
    );
    expect((await run(bare)).out).toContain("TS2304");
  });

  it("gives a program the Bun globals with the repository's compiler options, with no import of bun", async () => {
    // TS 7 adds no ambient types by default, and tsc reads each program's
    // config from a temporary folder outside the package.
    const { compilerOptions } = Bun.JSONC.parse(
      readFileSync(join(ROOT, "tsconfig.json"), "utf8"),
    ) as { compilerOptions: Record<string, unknown> };
    const use = "export const v: string = Bun.version + import.meta.dir;\n";
    // One program: the types load into each program alike, and they make
    // each tsc run about a second slower.
    const dir = fixture(
      { "lib/bun.ts": use },
      undefined,
      ["lib"],
      compilerOptions,
    );
    const res = await run(dir);
    expect(res.code, res.out).toBe(0);
    // The same file fails with no ambient types: the case checks the globals.
    const bare = fixture({ "lib/bun.ts": use }, undefined, ["lib"]);
    expect((await run(bare)).out).toContain("TS2868");
  });

  it("is the native compiler, TypeScript 7", async () => {
    const dir = fixture();
    const res = await run(dir, ["--version"]);
    expect(res.code, res.out).toBe(0);
    const major = /Version (\d+)\./.exec(res.out)?.[1];
    expect(major).toBe("7");
  });
});
