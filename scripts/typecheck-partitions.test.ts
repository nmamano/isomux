// The partition table of scripts/typecheck.ts against the repository's own
// files; scripts/typecheck.test.ts checks the script on fixture packages.
import { afterAll, beforeAll, expect, it } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { PARTITIONS, partitionConfig, partitions } from "./typecheck";

const ROOT = join(import.meta.dir, "..");
const TSC = join(ROOT, "node_modules/typescript-native/bin/tsc");
const { include, exclude } = Bun.JSONC.parse(
  readFileSync(join(ROOT, "tsconfig.json"), "utf8"),
) as { include: string[]; exclude: string[] };

/** The configs of the programs that `bun run typecheck` runs. */
const programs = partitions(include).map((program) => ({
  entries: program.include,
  config: partitionConfig(ROOT, program.include, [
    ...exclude,
    ...program.exclude,
  ]),
}));

let dir = "";
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "typecheck-partitions-"));
});
afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

it("makes each file of tsconfig.json a root of exactly one program, and no table entry is empty", () => {
  // The TypeScript of the ESLint parser: TypeScript 7 has no such API.
  const parser = createRequire(import.meta.url).resolve(
    "@typescript-eslint/typescript-estree",
  );
  const ts = createRequire(parser)("typescript") as typeof import("typescript");
  const rootsOf = (config: { include: string[]; exclude: string[] }) =>
    ts
      .parseJsonConfigFileContent(config, ts.sys, ROOT)
      .fileNames.map((file) => relative(ROOT, file))
      // Programs share the .d.ts files, which declare globals.
      .filter((file) => !file.endsWith(".d.ts"));

  const whole = rootsOf({ include, exclude });
  expect(whole).toContain("server/agent-turn.ts");
  // One list, not a set: a file in two programs is in it twice.
  const split = programs.flatMap(({ config }) =>
    rootsOf({ include: config.include, exclude: config.exclude }),
  );
  const count = new Map<string, number>();
  for (const file of split) count.set(file, (count.get(file) ?? 0) + 1);
  expect({
    missing: whole.filter((file) => !count.has(file)),
    twice: [...count].filter(([, n]) => n > 1).map(([file]) => file),
    extra: [...count.keys()].filter((file) => !whole.includes(file)),
  }).toEqual({ missing: [], twice: [], extra: [] });

  // tsc takes an entry that matches no file without a word, so a renamed test
  // would move to the program of its folder.
  const empty = PARTITIONS.flat().filter(
    (entry) => rootsOf({ include: [entry], exclude }).length === 0,
  );
  expect(empty).toEqual([]);
});

// server/routes/table.ts imports most of the server. One UI test that imports
// it, itself or through another module, adds about 400,000 lines to its
// program, which is far too little for the 80% warning of CI's tsc stage
// (task e183e6d1).
it("keeps the server's route table out of the UI programs", async () => {
  const table = "server/routes/table.ts";
  expect(existsSync(join(ROOT, table))).toBe(true);
  const ui = programs.filter(({ entries }) =>
    entries.every((entry) => entry === "ui" || entry.startsWith("ui/")),
  );
  expect(ui.length).toBeGreaterThan(0);
  const lists = await Promise.all(
    ui.map(async ({ entries, config }, index) => {
      const path = join(dir, `tsconfig.${index}.json`);
      writeFileSync(path, JSON.stringify(config));
      const child = Bun.spawn(
        [process.execPath, TSC, "--noEmit", "-p", path, "--listFilesOnly"],
        { cwd: ROOT, stdin: "ignore", stdout: "pipe", stderr: "inherit" },
      );
      const [out, code] = await Promise.all([
        new Response(child.stdout).text(),
        child.exited,
      ]);
      expect(code, out).toBe(0);
      return {
        program: entries.join(", "),
        files: out.split("\n").map((line) => relative(ROOT, line.trim())),
      };
    }),
  );
  for (const { files } of lists)
    expect(files.some((file) => /^ui\/.*\.tsx$/.test(file))).toBe(true);
  const reach = lists
    .filter(({ files }) => files.includes(table))
    .map(({ program }) => program);
  expect(
    reach,
    `A file of these programs imports ${table}, itself or through another module. If it is a test that needs the table, add it to the partition of the server's tests in PARTITIONS (scripts/typecheck.ts).`,
  ).toEqual([]);
}, 20_000);
