// The file size headroom check (task 7c822650): it warns about each code
// file the diff makes grow to FILE_SIZE_WARN_AT of ESLint's max-lines limit
// or more. The count and the scope are ESLint's, so they are checked against
// ESLint itself. Then the pure check, then the CLI on a real git repo.

import { afterEach, describe, expect, it } from "bun:test";
import { spawnSync } from "child_process";
import { ESLint, Linter } from "eslint";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import {
  countsForFileSize,
  eslintLineCount,
  FILE_SIZE_WARN_AT,
  fileSizeHeadroom,
  MAX_FILE_LINES,
} from "./file-size-headroom.ts";

const ROOT = join(import.meta.dir, "..");
const CLI = join(import.meta.dir, "file-size-headroom.ts");
/** The smallest line count that warns when the file grew. */
const AT = MAX_FILE_LINES * FILE_SIZE_WARN_AT;
/** A file of `n` lines as ESLint counts them. */
const text = (n: number, tag = "x") => `${tag};\n`.repeat(n);

it("warns from a whole line count", () => {
  expect(Number.isInteger(AT)).toBe(true);
  expect(AT).toBeGreaterThan(0);
  expect(AT).toBeLessThan(MAX_FILE_LINES);
});

describe("eslintLineCount", () => {
  // Texts with every line break ESLint knows, with and without a last one.
  const LS = String.fromCharCode(0x2028);
  const PS = String.fromCharCode(0x2029);
  const BOM = String.fromCharCode(0xfeff);
  const samples: [string, string][] = [
    ["one line, no last break", "a;"],
    ["one line and its break", "a;\n"],
    ["two lines, no last break", "a;\nb;"],
    ["two lines and a break", "a;\nb;\n"],
    ["CRLF breaks", "a;\r\nb;\r\n"],
    ["CRLF, no last break", "a;\r\nb;\r\nc;"],
    ["lone CR breaks", "a;\rb;\rc;"],
    ["a lone CR at the end", "a;\rb;\r"],
    ["a line separator", `a;${LS}b;`],
    ["a paragraph separator at the end", `a;${PS}b;${PS}`],
    ["mixed breaks", `a;\r\nb;\rc;\n${LS}d;${PS}\n`],
    ["blank lines inside and at the end", "a;\n\n\nb;\n\n"],
    ["comments", "// c\n/* d\n e */\na;\n"],
    ["a BOM", `${BOM}a;\nb;\n`],
    ["only a break", "\n"],
    ["two breaks", "\n\n"],
    ["empty", ""],
  ];

  it("counts as the max-lines rule does, for every line break ESLint knows", () => {
    const linter = new Linter({ configType: "flat" });
    const over = (source: string, max: number) =>
      linter
        .verify(
          source,
          [
            {
              rules: {
                "max-lines": [
                  "warn",
                  { max, skipBlankLines: false, skipComments: false },
                ],
              },
            },
          ],
          { filename: "probe.js" },
        )
        .filter((m) => m.ruleId === "max-lines").length;
    for (const [name, source] of samples) {
      const n = eslintLineCount(source);
      // The rule passes at max n and reports at max n - 1: n is its count.
      // A parse error would report no rule at all, so the sample must parse.
      expect({ name, parse: linter.verify(source, [], "probe.js") }).toEqual({
        name,
        parse: [],
      });
      expect({ name, n, atN: over(source, n) }).toEqual({ name, n, atN: 0 });
      expect({ name, n, belowN: over(source, n - 1) }).toEqual({
        name,
        n,
        belowN: 1,
      });
    }
  });

  it("does not count a last line break as a line", () => {
    expect(eslintLineCount(text(AT))).toBe(AT);
    expect(eslintLineCount(text(AT) + "y;")).toBe(AT + 1);
    expect(eslintLineCount(text(AT).replaceAll("\n", "\r\n"))).toBe(AT);
  });
});

describe("countsForFileSize", () => {
  // The scope and the limit of max-lines, as ESLint computes them for each
  // path from eslint.config.js: a change there that the check does not follow
  // turns this red.
  const linted = [
    "server/probe.ts",
    "ui/probe.tsx",
    "scripts/probe.mjs",
    "deploy/probe.cjs",
    "probe.js",
    "server/probe.d.ts",
    "shared/i18n/translate.ts",
    "shared/i18n/probe.ts",
    "shared/i18n/en.ts",
    "shared/i18n/es.ts",
    "shared/i18n/ca.ts",
    "shared/i18n/zh.ts",
    "server/probe.md",
    "server/probe.json",
    "server/probe.ts.snap",
    "Makefile",
  ];

  it("reads the files ESLint's max-lines rule reads, with the same limit", async () => {
    const eslint = new ESLint({ cwd: ROOT });
    let counted = 0;
    let exempt = 0;
    for (const path of linted) {
      const config = (await eslint.calculateConfigForFile(join(ROOT, path))) as
        { rules?: Record<string, unknown> } | undefined;
      const rule = config?.rules?.["max-lines"] as
        [number | string, { max?: number }?] | undefined;
      const on = rule !== undefined && rule[0] !== 0 && rule[0] !== "off";
      expect({ path, counts: countsForFileSize(path) }).toEqual({
        path,
        counts: on,
      });
      if (on) {
        counted++;
        expect({ path, max: rule[1]?.max }).toEqual({
          path,
          max: MAX_FILE_LINES,
        });
      } else exempt++;
    }
    // Both kinds are in the list, so the check above compares both ways.
    expect(counted).toBeGreaterThan(0);
    expect(exempt).toBeGreaterThan(4);
  }, 30_000);

  // ESLint does not lint these at all, but a long file there costs an
  // agent's context all the same.
  it("reads code files under ESLint's global ignores", () => {
    for (const path of [
      "control-plane/web/components/probe.tsx",
      "site/probe.js",
      "prototypes/probe/probe.ts",
    ])
      expect({ path, counts: countsForFileSize(path) }).toEqual({
        path,
        counts: true,
      });
  });
});

describe("fileSizeHeadroom", () => {
  const P = "server/probe.ts";

  it("warns about a file that grows to the share, with its line counts", () => {
    expect(
      fileSizeHeadroom([{ path: P, before: text(100), after: text(AT) }]),
    ).toEqual([{ path: P, before: 100, after: AT }]);
  });

  it("does not warn about a file that grows to one line under the share", () => {
    expect(
      fileSizeHeadroom([{ path: P, before: text(100), after: text(AT - 1) }]),
    ).toEqual([]);
  });

  it("does not warn about a file in the band that stays the same size or shrinks", () => {
    for (const after of [AT + 50, AT + 10, AT])
      expect(
        fileSizeHeadroom([
          { path: P, before: text(AT + 50), after: text(after, "changed") },
        ]),
      ).toEqual([]);
  });

  it("warns about a file over the limit that grows", () => {
    const over = MAX_FILE_LINES + 100;
    expect(
      fileSizeHeadroom([
        { path: P, before: text(over), after: text(over + 1) },
      ]),
    ).toEqual([{ path: P, before: over, after: over + 1 }]);
  });

  it("counts a new file from 0 lines", () => {
    expect(
      fileSizeHeadroom([{ path: P, before: undefined, after: text(AT) }]),
    ).toEqual([{ path: P, before: 0, after: AT }]);
    expect(
      fileSizeHeadroom([{ path: P, before: undefined, after: text(AT - 1) }]),
    ).toEqual([]);
  });

  it("never warns about a deleted file", () => {
    expect(
      fileSizeHeadroom([
        { path: P, before: text(MAX_FILE_LINES + 100), after: undefined },
      ]),
    ).toEqual([]);
  });

  it("counts lines as ESLint does", () => {
    // CRLF breaks: a count by "\n" alone would agree, a count of breaks
    // plus one would not; a lone CR is a break that a split on \n misses.
    expect(
      fileSizeHeadroom([
        {
          path: P,
          before: text(100).replaceAll("\n", "\r\n"),
          after: text(AT).replaceAll("\n", "\r"),
        },
      ]),
    ).toEqual([{ path: P, before: 100, after: AT }]);
  });

  it("skips the message catalogs and files that are not code", () => {
    for (const path of [
      "shared/i18n/en.ts",
      "shared/i18n/zh.ts",
      "docs/probe.md",
      "server/probe.json",
    ])
      expect(
        fileSizeHeadroom([
          { path, before: text(100), after: text(MAX_FILE_LINES + 500) },
        ]),
      ).toEqual([]);
  });

  it("reports only the files that warn, in the order given", () => {
    expect(
      fileSizeHeadroom([
        { path: "b.ts", before: text(10), after: text(AT + 2) },
        { path: "calm.ts", before: text(10), after: text(20) },
        { path: "a.tsx", before: undefined, after: text(AT + 1) },
      ]),
    ).toEqual([
      { path: "b.ts", before: 10, after: AT + 2 },
      { path: "a.tsx", before: 0, after: AT + 1 },
    ]);
  });
});

// --- the CLI on a real git repo --------------------------------------------

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "isomux-file-size-"));
  dirs.push(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "probe@probe");
  git(dir, "config", "user.name", "Probe");
  return dir;
}

/** Writes (or, for null, removes) the files, commits, returns HEAD. */
function commit(dir: string, files: Record<string, string | null>): string {
  const entries = Object.entries(files);
  for (const [path, body] of entries) {
    if (body === null) continue;
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), body);
    git(dir, "add", "--", path);
  }
  for (const [path, body] of entries)
    if (body === null) git(dir, "rm", "-q", "--", path);
  git(dir, "commit", "-qm", "change");
  return git(dir, "rev-parse", "HEAD");
}

function cli(dir: string, ...args: string[]) {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env))
    if (v !== undefined && !k.startsWith("GIT_")) env[k] = v;
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: dir,
    env,
    encoding: "utf8",
    timeout: 20_000,
  });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

const lines = (out: string) => out.split("\n").filter(Boolean);
/** The ⚠ lines: the marker Isomux Main reads in a CI log. */
const warned = (out: string) => lines(out).filter((l) => l.startsWith("⚠"));
/** The numbers a line names, in order. */
const numbers = (line: string) => (line.match(/\d+/g) ?? []).map(Number);

describe("file-size-headroom CLI", () => {
  const BIG = "server/big.ts";
  const HUGE = "server/huge.ts";

  // Under the limit the line gives the share only (sign-off of 7c822650);
  // over it, the growth too.
  it("prints one ⚠ line per file: the count and share under the limit, the growth over it", () => {
    const dir = repo();
    const base = commit(dir, {
      [BIG]: text(AT - 10),
      [HUGE]: text(MAX_FILE_LINES + 10),
      "calm.ts": text(5),
    });
    commit(dir, {
      [BIG]: text(AT + 25),
      [HUGE]: text(MAX_FILE_LINES + 57),
      "calm.ts": text(50),
    });
    const r = cli(dir, base);
    expect(r.status, r.out + r.err).toBe(0);
    const w = warned(r.out);
    expect(w, r.out).toHaveLength(2);
    expect(r.out).not.toContain("calm");

    const under = w.find((l) => l.includes(BIG));
    expect(under, r.out).toBeDefined();
    const share = Math.floor(((AT + 25) / MAX_FILE_LINES) * 100);
    // The count, the share and the limit, and no growth (35).
    expect(numbers(under!)).toEqual([AT + 25, share, MAX_FILE_LINES]);
    // Nothing after the limit: no further clause.
    const tail = under!.slice(under!.lastIndexOf(String(MAX_FILE_LINES)));
    expect(tail).not.toMatch(/[,:;]/);

    const over = w.find((l) => l.includes(HUGE));
    expect(over, r.out).toBeDefined();
    expect(numbers(over!)).toContain(MAX_FILE_LINES + 57);
    expect(numbers(over!)).toContain(47);
  });

  it("prints one line and no ⚠ when nothing warns", () => {
    const dir = repo();
    const base = commit(dir, { [BIG]: text(AT + 100) });
    commit(dir, { [BIG]: text(AT + 50), "notes.md": text(MAX_FILE_LINES) });
    const r = cli(dir, base);
    expect(r.status, r.out + r.err).toBe(0);
    expect(lines(r.out), r.out).toHaveLength(1);
    expect(warned(r.out)).toEqual([]);
    expect(r.out).not.toContain("big.ts");
  });

  // A move is not growth: the old path gives the count at the base.
  it("counts a renamed file from its old path", () => {
    const dir = repo();
    // Over the limit, where the line gives the growth.
    const base = commit(dir, { [BIG]: text(MAX_FILE_LINES + 100) });
    git(dir, "mv", BIG, "server/moved.ts");
    git(dir, "commit", "-qm", "move");
    const moved = cli(dir, base);
    expect(moved.status, moved.out + moved.err).toBe(0);
    expect(warned(moved.out), moved.out).toEqual([]);

    // Moved and grown by 5 lines: a growth of 5, not MAX_FILE_LINES + 105.
    commit(dir, { "server/moved.ts": text(MAX_FILE_LINES + 105) });
    const grown = cli(dir, base);
    expect(grown.status, grown.out + grown.err).toBe(0);
    const w = warned(grown.out);
    expect(w, grown.out).toHaveLength(1);
    expect(w[0]).toContain("server/moved.ts");
    expect(w[0]).not.toContain(BIG);
    expect(numbers(w[0])).toEqual([MAX_FILE_LINES + 105, MAX_FILE_LINES, 5]);
  });

  // git quotes such paths in its default output; the check names the file.
  it("names a file whose path has a space and a non-ASCII letter", () => {
    const dir = repo();
    const odd = "server/with space/naïve.ts";
    const base = commit(dir, { "f.ts": text(1) });
    commit(dir, { [odd]: text(AT) });
    const r = cli(dir, base);
    expect(r.status, r.out + r.err).toBe(0);
    const w = warned(r.out);
    expect(w, r.out).toHaveLength(1);
    expect(w[0]).toContain(odd);
  });

  // The gate tests a commit: a file grown on disk only is not in it.
  it("reads the files at the base and at HEAD, not on disk", () => {
    const dir = repo();
    const base = commit(dir, { [BIG]: text(100) });
    commit(dir, { "f.ts": text(1) });
    writeFileSync(join(dir, BIG), text(AT + 500));
    const r = cli(dir, base);
    expect(r.status, r.out + r.err).toBe(0);
    expect(warned(r.out), r.out).toEqual([]);

    const dir2 = repo();
    const base2 = commit(dir2, { [BIG]: text(100) });
    commit(dir2, { [BIG]: text(AT + 500) });
    writeFileSync(join(dir2, BIG), text(100));
    const r2 = cli(dir2, base2);
    expect(r2.status, r2.out + r2.err).toBe(0);
    expect(warned(r2.out), r2.out).toHaveLength(1);
  });

  // From the base it is given, across several commits.
  it("compares HEAD with the given base across several commits", () => {
    const dir = repo();
    const base = commit(dir, { [BIG]: text(100) });
    commit(dir, { [BIG]: text(AT + 300) });
    commit(dir, { [BIG]: text(AT + 200) });
    commit(dir, { "f.ts": text(1) });
    const r = cli(dir, base);
    expect(r.status, r.out + r.err).toBe(0);
    const w = warned(r.out);
    expect(w, r.out).toHaveLength(1);
    expect(w[0]).toContain(String(AT + 200));
  });

  // ci:remote tests a commit that need not be HEAD.
  it("compares the head it is given, not HEAD", () => {
    const dir = repo();
    const base = commit(dir, { [BIG]: text(100) });
    const head = commit(dir, { [BIG]: text(AT + 40) });
    git(dir, "checkout", "-q", base);
    const r = cli(dir, base, head);
    expect(r.status, r.out + r.err).toBe(0);
    const w = warned(r.out);
    expect(w, r.out).toHaveLength(1);
    expect(w[0]).toContain(String(AT + 40));
    // And with no head given, HEAD (the base here) has no growth.
    expect(warned(cli(dir, base).out)).toEqual([]);
  });

  it("exits 2 when the base or the head is not a commit", () => {
    const dir = repo();
    const base = commit(dir, { [BIG]: text(100) });
    commit(dir, { [BIG]: text(AT + 40) });
    expect(cli(dir, "no-such-ref").status).toBe(2);
    expect(cli(dir, base, "no-such-ref").status).toBe(2);
    expect(cli(dir).status).toBe(2);
  });
});
