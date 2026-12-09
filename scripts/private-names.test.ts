import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DENY_LIST_PATH, denyPatterns, main, parseHits } from "./private-names";

// A name that appears in no real file: the deny list of these tests.
const NAME = "zq-privbox-7";

let repo: string;
let out: string[];
let log: ReturnType<typeof spyOn>;
const savedOverride = process.env.ISOMUX_PRIVATE_DENY_LIST;

function git(...args: string[]) {
  const r = Bun.spawnSync(["git", ...args], { cwd: repo, stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(r.stderr.toString());
}

function commitFile(path: string, text: string) {
  writeFileSync(join(repo, path), text);
  git("add", path);
  git("commit", "-q", "-m", path);
}

function writeList(text: string) {
  mkdirSync(join(repo, "internal-docs/private"), { recursive: true });
  writeFileSync(join(repo, DENY_LIST_PATH), text);
}

beforeEach(() => {
  delete process.env.ISOMUX_PRIVATE_DENY_LIST;
  repo = mkdtempSync(join(tmpdir(), "private-names-"));
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "test");
  // The real repo ignores the private dir; so does this one.
  commitFile(".gitignore", "internal-docs/private/\n");
  out = [];
  log = spyOn(console, "log").mockImplementation((line: string) => {
    out.push(line);
  });
});

afterEach(() => {
  log.mockRestore();
  rmSync(repo, { recursive: true, force: true });
  if (savedOverride === undefined) delete process.env.ISOMUX_PRIVATE_DENY_LIST;
  else process.env.ISOMUX_PRIVATE_DENY_LIST = savedOverride;
});

test("a tracked file with a listed name fails, and the output gives file:line but never the name", () => {
  writeList(`# a comment\n\n${NAME}\n`);
  commitFile("clean.md", "a test box\n");
  commitFile(
    "leak.md",
    `measured on ${NAME.toUpperCase()}\nand ${NAME}:4000\n`,
  );
  expect(main([], repo)).toBe(1);
  const text = out.join("\n");
  expect(text).toContain("leak.md:1");
  expect(text).toContain("leak.md:2");
  expect(text).not.toContain("clean.md");
  expect(text.toLowerCase()).not.toContain(NAME);
});

test("no hit passes, and the list itself (gitignored, under the private dir) is not a hit", () => {
  writeList(`${NAME}\n`);
  commitFile("clean.md", "a test box\n");
  expect(main([], repo)).toBe(0);
});

test("with a rev, the commit's tree is checked, not the working tree", () => {
  writeList(`${NAME}\n`);
  commitFile("doc.md", `on ${NAME}\n`);
  const leaky = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: repo })
    .stdout.toString()
    .trim();
  commitFile("doc.md", "on a test box\n");
  expect(main([], repo)).toBe(0);
  expect(main([leaky], repo)).toBe(1);
  expect(out.join("\n")).toContain("doc.md:1");
});

test("with no list, or a list of only comments, it skips and passes", () => {
  commitFile("doc.md", `on ${NAME}\n`);
  expect(main([], repo)).toBe(0);
  writeList("# nothing yet\n");
  expect(main([], repo)).toBe(0);
  // The enabling condition: the same tree fails once the list names it.
  writeList(`${NAME}\n`);
  expect(main([], repo)).toBe(1);
});

test("a linked worktree reads the list of the main checkout", () => {
  writeList(`${NAME}\n`);
  commitFile("doc.md", `on ${NAME}\n`);
  const linked = join(repo, "..", `${repo.split("/").pop()}-wt`);
  git("worktree", "add", "-q", linked);
  try {
    expect(main([], linked)).toBe(1);
  } finally {
    rmSync(linked, { recursive: true, force: true });
  }
});

test("denyPatterns drops blanks and comments; parseHits strips the rev and the text", () => {
  expect(denyPatterns(" a \n#b\n\nc\n")).toEqual(["a", "c"]);
  expect(parseHits("abc:x/y.md\x002\x00a: b\n", "abc")).toEqual([
    { path: "x/y.md", line: 2 },
  ]);
  expect(parseHits("a:b.md\x003\x00text\n")).toEqual([
    { path: "a:b.md", line: 3 },
  ]);
});
