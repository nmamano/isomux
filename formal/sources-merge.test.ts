// Records that hold after the squash into main. Isomux Main squashes a task
// branch onto main and runs prettier on the files the task touched, so a
// record taken on the branch must be of the text as prettier formats it,
// and CI checks a commit that changes a manifest against that commit's own
// tree (staleRecords). Before the merge, the gate names the models that a
// branch leaves behind (leftBehind). formal/README.md, "The drift check".
import { afterAll, describe, expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  drift,
  type DriftItem,
  leftBehind,
  type Manifest,
  normalizedSymbols,
  type Read,
  record,
  staleRecords,
} from "./sources.ts";

const temps: string[] = [];
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "formal-sources-merge-"));
  temps.push(d);
  return d;
}

function write(dir: string, path: string, text: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}

// A Read over files in memory, all of this repository.
const files =
  (map: Record<string, string>): Read =>
  (repo, path) =>
    repo === undefined ? (map[path] ?? null) : null;

// U and F (U as prettier formats it) differ in tokens, not only in layout:
// redundant parentheses, semicolons and quotes.
const U = `export function alpha(x: number) {
  return (x + 1)
}
export const beta = 'b'
`;
const F = `export function alpha(x: number) {
  return x + 1;
}
export const beta = "b";
`;

describe("fingerprints of the text as prettier formats it", () => {
  // A folder with the repository's prettier config ({}) and its own
  // .prettierignore and .gitignore, which the real repository's do not
  // match. The prettier CLI skips what either names.
  const prettierRoot = () => {
    const root = tempDir();
    write(root, ".prettierrc.json", "{}\n");
    write(root, ".prettierignore", "ignored/\n");
    write(root, ".gitignore", "generated/\n");
    return root;
  };
  const tsManifest = (): Manifest => ({
    sources: [
      { path: "server/w.ts", symbols: { alpha: "", beta: "" } },
      { path: "server/v.ts", file: "" },
    ],
  });
  const both = (text: string) =>
    files({ "server/w.ts": text, "server/v.ts": text });

  it("records unformatted TypeScript as its prettier output, for a symbol and a whole file", async () => {
    // The token text differs, so a token compare alone reports both.
    for (const symbol of ["alpha", "beta"])
      expect(normalizedSymbols("server/w.ts", U).get(symbol)).not.toBe(
        normalizedSymbols("server/w.ts", F).get(symbol),
      );
    const root = prettierRoot();
    const fromU = await record(tsManifest(), both(U), root);
    const fromF = await record(tsManifest(), both(F), root);
    expect(fromU).toEqual(fromF);
    expect(await drift(fromU, both(F), root)).toEqual([]);
    expect(await drift(fromF, both(U), root)).toEqual([]);
  });

  it("reports a token change that prettier does not undo, formatted or not", async () => {
    const root = prettierRoot();
    const rec = await record(tsManifest(), both(U), root);
    for (const text of [U, F]) {
      const edited = text.replace("x + 1", "x + 2");
      expect(edited).not.toBe(text);
      expect(await drift(rec, both(edited), root)).toEqual([
        { path: "server/w.ts", symbol: "alpha", kind: "changed" },
        { path: "server/v.ts", kind: "changed" },
      ]);
    }
  });

  it("formats any file prettier knows, except one the root's .prettierignore or .gitignore names", async () => {
    const raw = `{"a":1,"b":[1,2]}\n`;
    const formatted = `{ "a": 1, "b": [1, 2] }\n`;
    const root = prettierRoot();
    const m: Manifest = {
      sources: [
        { path: "deploy/c.json", file: "" },
        { path: "ignored/c.json", file: "" },
        { path: "generated/c.json", file: "" },
      ],
    };
    const at = (text: string) =>
      files({
        "deploy/c.json": text,
        "ignored/c.json": text,
        "generated/c.json": text,
      });
    const rec = await record(m, at(raw), root);
    expect(await drift(rec, at(formatted), root)).toEqual([
      { path: "ignored/c.json", kind: "changed" },
      { path: "generated/c.json", kind: "changed" },
    ]);
  });
});

// A temp git repository with formal/<model>/sources.json manifests.
function gitRepo() {
  const dir = tempDir();
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-C",
        dir,
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.com",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    ).trim();
  git("init", "-q", "-b", "main");
  write(dir, ".prettierrc.json", "{}\n");
  // Writes the files (null removes one) and commits; returns the commit.
  const commit = (changes: Record<string, string | null>): string => {
    for (const [path, text] of Object.entries(changes))
      if (text === null) rmSync(join(dir, path));
      else write(dir, path, text);
    git("add", "-A");
    git("commit", "-q", "-m", "c");
    return git("rev-parse", "HEAD");
  };
  return { dir, git, commit };
}

const CODE = "server/x.ts";
const MODEL = (): Manifest => ({
  sources: [{ path: CODE, symbols: { alpha: "", beta: "" } }],
});
const json = (m: Manifest) => JSON.stringify(m, null, 2) + "\n";
// The manifest text with its fingerprints taken from code (and recordedAt
// first, as `record --at` writes it).
async function recorded(
  dir: string,
  code: string,
  recordedAt?: string,
): Promise<string> {
  const rec = await record(MODEL(), files({ [CODE]: code }), dir);
  return json(recordedAt === undefined ? rec : { recordedAt, ...rec });
}

// Main's change to a listed symbol (alpha), and a branch's change to another.
const MAIN = F.replace("x + 1", "x + 2");
const BRANCH = F.replace('"b"', '"c"');
const SQUASH = MAIN.replace('"b"', '"c"');

describe("staleRecords", () => {
  it("passes a commit that records the code it carries", async () => {
    const r = gitRepo();
    r.commit({ [CODE]: F, "formal/m/sources.json": await recorded(r.dir, F) });
    r.commit({
      [CODE]: MAIN,
      "formal/m/sources.json": await recorded(r.dir, MAIN),
    });
    expect(await staleRecords(r.dir)).toEqual([]);
  });

  it("reports a record taken on branch code that main changed before the squash", async () => {
    const r = gitRepo();
    r.commit({ [CODE]: F, "formal/m/sources.json": await recorded(r.dir, F) });
    r.commit({
      [CODE]: SQUASH,
      "formal/m/sources.json": await recorded(r.dir, BRANCH),
    });
    expect(await staleRecords(r.dir)).toEqual([
      { model: "m", items: [{ path: CODE, symbol: "alpha", kind: "changed" }] },
    ]);
  });

  it("reports a new manifest taken on code the commit does not carry", async () => {
    const r = gitRepo();
    r.commit({ [CODE]: F });
    r.commit({
      [CODE]: MAIN,
      "formal/n/sources.json": await recorded(r.dir, F),
    });
    expect(await staleRecords(r.dir)).toEqual([
      { model: "n", items: [{ path: CODE, symbol: "alpha", kind: "changed" }] },
    ]);
  });

  it("passes a record taken on unformatted branch code that the format pass changed", async () => {
    const r = gitRepo();
    const unformatted = U.replace("'b'", "'c'");
    const formatted = F.replace('"b"', '"c"');
    expect(unformatted).not.toBe(formatted);
    r.commit({ [CODE]: F, "formal/m/sources.json": await recorded(r.dir, F) });
    r.commit({
      [CODE]: formatted,
      "formal/m/sources.json": await recorded(r.dir, unformatted),
    });
    expect(await staleRecords(r.dir)).toEqual([]);
  });

  it("checks only the manifests the last commit changes, of this repository", async () => {
    const r = gitRepo();
    const other = (fp: string) =>
      json({
        repo: "isomux-loop",
        sources: [{ path: "src/x.ts", symbols: { alpha: fp } }],
      });
    r.commit({
      [CODE]: F,
      "formal/m/sources.json": await recorded(r.dir, F),
      "formal/kept/sources.json": await recorded(r.dir, F),
      "formal/gone/sources.json": await recorded(r.dir, F),
      "formal/loop/sources.json": other("0"),
    });
    // kept goes stale but its manifest does not change; gone is deleted;
    // loop is another repository's. m is the only one to check.
    r.commit({
      [CODE]: SQUASH,
      "formal/m/sources.json": await recorded(r.dir, BRANCH),
      "formal/gone/sources.json": null,
      "formal/loop/sources.json": other("1"),
    });
    expect(await staleRecords(r.dir)).toEqual([
      { model: "m", items: [{ path: CODE, symbol: "alpha", kind: "changed" }] },
    ]);
  });

  it("reads a manifest with recordedAt at that commit", async () => {
    const r = gitRepo();
    const c1 = r.commit({
      [CODE]: F,
      "formal/m/sources.json": await recorded(r.dir, F),
    });
    r.commit({ [CODE]: MAIN });
    // Recorded at c1 from c1's code: no drift, though the tree moved on.
    r.commit({ "formal/m/sources.json": await recorded(r.dir, F, c1) });
    expect(await staleRecords(r.dir)).toEqual([]);
    // Recorded "at c1" from the tree's code: drift at c1.
    r.commit({ "formal/m/sources.json": await recorded(r.dir, MAIN, c1) });
    expect(await staleRecords(r.dir)).toEqual([
      { model: "m", items: [{ path: CODE, symbol: "alpha", kind: "changed" }] },
    ]);
  });

  it("reports a recordedAt that is not in HEAD's history, such as a deleted task branch", async () => {
    const r = gitRepo();
    r.commit({ [CODE]: F, "formal/m/sources.json": await recorded(r.dir, F) });
    r.git("checkout", "-q", "-b", "task");
    const onBranch = r.commit({ [CODE]: BRANCH });
    r.git("checkout", "-q", "main");
    r.git("branch", "-q", "-D", "task");
    // The commit still exists, and its code matches the record.
    expect(r.git("cat-file", "-t", onBranch)).toBe("commit");
    r.commit({
      [CODE]: SQUASH,
      "formal/m/sources.json": await recorded(r.dir, BRANCH, onBranch),
    });
    expect(await staleRecords(r.dir)).toEqual([
      { model: "m", recordedAt: onBranch, notInHistory: true },
    ]);
  });

  // A task that moves listed code edits only the paths of a manifest. The
  // drift that main already had stays the nightly's task: a new fingerprint
  // would say that someone read the change against the model.
  const MOVED = "server/x/y.ts";
  async function driftedRepo() {
    const r = gitRepo();
    r.commit({ [CODE]: F, "formal/m/sources.json": await recorded(r.dir, F) });
    r.commit({ [CODE]: MAIN });
    const moved = (await recorded(r.dir, F)).replace(CODE, MOVED);
    return { ...r, moved };
  }

  it("passes a commit that only moves listed code, with a symbol that was stale before it", async () => {
    const r = await driftedRepo();
    r.commit({
      [CODE]: null,
      [MOVED]: MAIN,
      "formal/m/sources.json": r.moved,
    });
    expect(await staleRecords(r.dir)).toEqual([]);
  });

  it("reports a symbol that the move itself changed, and not the one that was stale before it", async () => {
    const r = await driftedRepo();
    r.commit({
      [CODE]: null,
      [MOVED]: SQUASH,
      "formal/m/sources.json": r.moved,
    });
    expect(await staleRecords(r.dir)).toEqual([
      { model: "m", items: [{ path: MOVED, symbol: "beta", kind: "changed" }] },
    ]);
  });

  it("reports a new wrong fingerprint of a symbol that was stale before", async () => {
    const r = await driftedRepo();
    r.commit({
      "formal/m/sources.json": await recorded(
        r.dir,
        F.replace("x + 1", "x + 3"),
      ),
    });
    expect(await staleRecords(r.dir)).toEqual([
      { model: "m", items: [{ path: CODE, symbol: "alpha", kind: "changed" }] },
    ]);
  });

  it("throws outside a git work tree, and when HEAD has no parent", async () => {
    const plain = tempDir();
    write(plain, CODE, F);
    write(plain, "formal/m/sources.json", await recorded(plain, MAIN));
    await expect(staleRecords(plain)).rejects.toThrow();
    const r = gitRepo();
    r.commit({
      [CODE]: F,
      "formal/m/sources.json": await recorded(r.dir, MAIN),
    });
    await expect(staleRecords(r.dir)).rejects.toThrow();
  });
});

// The gate's note (scripts/ci-remote.sh --gate): what the branch changed and
// did not record, and nothing that main had before it.
describe("leftBehind", () => {
  const MANIFEST = (model: string) => `formal/${model}/sources.json`;
  const only = async (dir: string, symbol: string, code: string) =>
    json(
      await record(
        { sources: [{ path: CODE, symbols: { [symbol]: "" } }] },
        files({ [CODE]: code }),
        dir,
      ),
    );
  const item = (
    symbol: string,
    kind: DriftItem["kind"] = "changed",
    path = CODE,
  ): DriftItem => ({ path, symbol, kind });

  it("names each model whose listed code any commit of the diff changed, by name", async () => {
    const r = gitRepo();
    const base = r.commit({
      [CODE]: F,
      [MANIFEST("z")]: await recorded(r.dir, F),
      [MANIFEST("a")]: await only(r.dir, "alpha", F),
      [MANIFEST("b")]: await only(r.dir, "beta", F),
    });
    const first = r.commit({ [CODE]: MAIN });
    const head = r.commit({ "server/other.ts": "export const o = 1;\n" });
    expect(await leftBehind(r.dir, base, head)).toEqual([
      { model: "a", items: [item("alpha")] },
      { model: "z", items: [item("alpha")] },
    ]);
    // The second commit alone leaves nothing behind.
    expect(await leftBehind(r.dir, first, head)).toEqual([]);
  });

  it("names nothing when the diff records the change, or changes only comments and format", async () => {
    const r = gitRepo();
    const base = r.commit({
      [CODE]: F,
      [MANIFEST("m")]: await recorded(r.dir, F),
    });
    const reflowed = r.commit({ [CODE]: `// why\n${U}` });
    expect(await leftBehind(r.dir, base, reflowed)).toEqual([]);
    const changed = r.commit({ [CODE]: MAIN });
    expect(await leftBehind(r.dir, base, changed)).toEqual([
      { model: "m", items: [item("alpha")] },
    ]);
    const rec = r.commit({ [MANIFEST("m")]: await recorded(r.dir, MAIN) });
    expect(await leftBehind(r.dir, base, rec)).toEqual([]);
  });

  it("names removed code as gone, and a whole file by its path", async () => {
    const r = gitRepo();
    // A name that git quotes in its plain output.
    const script = "scripts/é.sh";
    const whole = await record(
      { sources: [{ path: script, file: "" }] },
      files({ [script]: "echo 1\n" }),
      r.dir,
    );
    const base = r.commit({
      [CODE]: F,
      [script]: "echo 1\n",
      [MANIFEST("m")]: await recorded(r.dir, F),
      [MANIFEST("w")]: json(whole),
    });
    const edited = r.commit({
      [CODE]: F.replace('export const beta = "b";\n', ""),
      [script]: "echo 2\n",
    });
    expect(await leftBehind(r.dir, base, edited)).toEqual([
      { model: "m", items: [item("beta", "gone")] },
      { model: "w", items: [{ path: script, kind: "changed" }] },
    ]);
    const removed = r.commit({ [CODE]: null, [script]: null });
    expect(await leftBehind(r.dir, base, removed)).toEqual([
      { model: "m", items: [item("alpha", "gone"), item("beta", "gone")] },
      { model: "w", items: [{ path: script, kind: "gone" }] },
    ]);
  });

  it("names the code as gone when the diff renames its file and not the path in the manifest", async () => {
    const r = gitRepo();
    const base = r.commit({
      [CODE]: F,
      [MANIFEST("m")]: await recorded(r.dir, F),
    });
    const head = r.commit({ [CODE]: null, "server/renamed.ts": F });
    expect(await leftBehind(r.dir, base, head)).toEqual([
      { model: "m", items: [item("alpha", "gone"), item("beta", "gone")] },
    ]);
  });

  // alpha is stale on main before the branch starts.
  describe("with drift that main had before the diff", () => {
    const MOVED = "server/x/y.ts";
    const stale = async () => {
      const r = gitRepo();
      r.commit({ [CODE]: F, [MANIFEST("m")]: await recorded(r.dir, F) });
      const base = r.commit({ [CODE]: MAIN });
      return { ...r, base };
    };

    it("leaves it out, and names the other symbol that the diff changed", async () => {
      const r = await stale();
      const head = r.commit({ [CODE]: SQUASH });
      expect(await leftBehind(r.dir, r.base, head)).toEqual([
        { model: "m", items: [item("beta")] },
      ]);
    });

    it("names it when the diff changes the same symbol again, or removes it", async () => {
      const r = await stale();
      const again = r.commit({ [CODE]: F.replace("x + 1", "x + 3") });
      expect(await leftBehind(r.dir, r.base, again)).toEqual([
        { model: "m", items: [item("alpha")] },
      ]);
      const gone = r.commit({ [CODE]: 'export const beta = "b";\n' });
      expect(await leftBehind(r.dir, r.base, gone)).toEqual([
        { model: "m", items: [item("alpha", "gone")] },
      ]);
    });

    it("leaves it out when the diff only moves the code", async () => {
      const r = await stale();
      const moved = (await recorded(r.dir, F)).replace(CODE, MOVED);
      const head = r.commit({
        [CODE]: null,
        [MOVED]: MAIN,
        [MANIFEST("m")]: moved,
      });
      expect(await leftBehind(r.dir, r.base, head)).toEqual([]);
      const more = r.commit({ [MOVED]: SQUASH });
      expect(await leftBehind(r.dir, r.base, more)).toEqual([
        { model: "m", items: [item("beta", "changed", MOVED)] },
      ]);
    });

    it("names it in a model that the diff adds", async () => {
      const r = await stale();
      const head = r.commit({ [MANIFEST("n")]: await recorded(r.dir, F) });
      expect(await leftBehind(r.dir, r.base, head)).toEqual([
        { model: "n", items: [item("alpha")] },
      ]);
    });
  });

  it("leaves out a model of another repository, also when it lists a path that the diff changed", async () => {
    const r = gitRepo();
    const own = await recorded(r.dir, F);
    const loop = json({
      repo: "isomux-loop",
      ...(JSON.parse(own) as Manifest),
    });
    const base = r.commit({
      [CODE]: F,
      [MANIFEST("loop")]: loop,
      [MANIFEST("m")]: own,
    });
    const head = r.commit({ [CODE]: MAIN });
    expect(await leftBehind(r.dir, base, head)).toEqual([
      { model: "m", items: [item("alpha")] },
    ]);
  });

  it("reads both commits from git, whatever the working tree holds", async () => {
    const r = gitRepo();
    const base = r.commit({
      [CODE]: F,
      [MANIFEST("m")]: await recorded(r.dir, F),
    });
    const head = r.commit({ [CODE]: MAIN });
    r.git("checkout", "-q", base);
    write(r.dir, MANIFEST("m"), "{");
    expect(await leftBehind(r.dir, base, head)).toEqual([
      { model: "m", items: [item("alpha")] },
    ]);
  });

  // A model with a fault is never silent, and never hides another model.
  it.each([
    ["a manifest that is no JSON", { [MANIFEST("bad")]: "{" }],
    ["a manifest with no sources", { [MANIFEST("bad")]: "{}" }],
    [
      "a listed file that names a symbol twice",
      { "server/bad.ts": `${F}function beta() {}\n` },
    ],
  ])("gives a fault for %s, and still checks the others", async (_, broken) => {
    const r = gitRepo();
    const own = await recorded(r.dir, F);
    const base = r.commit({
      [CODE]: F,
      "server/bad.ts": F,
      [MANIFEST("bad")]: own.replace(CODE, "server/bad.ts"),
      [MANIFEST("m")]: own,
    });
    const head = r.commit({ [CODE]: MAIN, ...broken });
    expect(await leftBehind(r.dir, base, head)).toEqual([
      { model: "bad", fault: expect.stringMatching(/\S/) },
      { model: "m", items: [item("alpha")] },
    ]);
  });

  it("gives a fault when the code at the base cannot be read for a model with drift", async () => {
    const r = gitRepo();
    const base = r.commit({
      [CODE]: `${F}function beta() {}\n`,
      [MANIFEST("m")]: await recorded(r.dir, F),
    });
    const head = r.commit({ [CODE]: MAIN });
    expect(await leftBehind(r.dir, base, head)).toEqual([
      { model: "m", fault: expect.stringMatching(/\S/) },
    ]);
  });

  it("throws on a commit that does not exist", async () => {
    const r = gitRepo();
    const base = r.commit({
      [CODE]: F,
      [MANIFEST("m")]: await recorded(r.dir, F),
    });
    expect(await leftBehind(r.dir, base, base)).toEqual([]);
    const none = "0123456789".repeat(4);
    await expect(leftBehind(r.dir, none, base)).rejects.toThrow();
    await expect(leftBehind(r.dir, base, none)).rejects.toThrow();
  });
});
