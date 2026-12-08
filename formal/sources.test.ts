// The manifests of the formal models (formal/<model>/sources.json) and the
// code that reads them (formal/sources.ts). The last block checks the real
// manifests: a renamed or deleted copied symbol is red here at once.
import { describe, expect, it } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  drift,
  fingerprint,
  type Manifest,
  modelInputs,
  normalizedSymbols,
  type Read,
  record,
  staleRecords,
} from "./sources.ts";

const TS = `
// lead comment
export function alpha(a: number, b: number): boolean {
  return check(a, b); // trailing
}
function beta() {
  return "x";
}
export class Store {
  count = 0;
  put(k: string) {
    return k;
  }
  static make() {
    return new Store();
  }
}
export const gamma = (x: number) => x + 1;
let delta = 3;
export type Kind = "a" | "b";
export interface Shape {
  k: Kind;
}
export enum Color {
  Red,
  Blue,
}
export default function main() {
  return 1;
}
export function createThing() {
  const inner = () => 1;
  let counter = 0;
  function flush(q: number[]) {
    function deeper() {
      return 2;
    }
    return q.length + deeper();
  }
  const { a, b } = { a: 1, b: 2 };
  return { inner, flush, counter, a, b };
}
function over(x: string): string;
function over(x: number): number;
function over(x: any) {
  return x;
}
`;

const SH = `#!/usr/bin/env bash
set -e
# top comment
die() { echo "$*" >&2; exit 1; }

install_packages() {
  # comment inside
  apt-get install -y   curl

  echo done
}

function converge {
  local x=1
  echo "$x"
}

cat > /tmp/a.sh <<EOF
die() {
}
EOF
cat > /tmp/b.sh <<"EOF2"
fake_b() {
}
EOF2
cat > /tmp/c.sh <<'EOF3'
fake_c() {
}
EOF3
writer() {
  cat <<-END
	echo inside
}
	END
  read -r line <<< "$1"
  echo after
}
top_level_code
last() {
  echo last
}
`;

const ts = (text: string) => normalizedSymbols("server/x.ts", text);
const sh = (text: string) => normalizedSymbols("deploy/x.sh", text);
const HEX64 = /^[0-9a-f]{64}$/;

describe("normalizedSymbols, TypeScript", () => {
  it("names top-level declarations, class members and one level inside a top-level function", () => {
    const names = ts(TS);
    for (const name of [
      "alpha",
      "beta",
      "Store",
      "Store.count",
      "Store.put",
      "Store.make",
      "gamma",
      "delta",
      "Kind",
      "Shape",
      "Color",
      "main",
      "createThing",
      "createThing.inner",
      "createThing.counter",
      "createThing.flush",
      "over",
    ]) {
      expect({ name, found: names.has(name) }).toEqual({ name, found: true });
    }
  });

  it("does not name deeper nesting, destructured bindings or bare inner names", () => {
    const names = ts(TS);
    for (const name of [
      "deeper",
      "flush",
      "inner",
      "createThing.deeper",
      "createThing.flush.deeper",
      "createThing.a",
      "createThing.b",
      "a",
      "b",
      "put",
    ]) {
      expect({ name, found: names.has(name) }).toEqual({ name, found: false });
    }
  });

  it("ignores comments, line breaks and a trailing comma", () => {
    const reflowed = TS.replace(
      "return check(a, b); // trailing",
      "/* why */ return check(\n    a,\n    b,\n  );",
    )
      .replace("// lead comment", "/** doc */")
      .replace("  Blue,\n}", "  Blue\n}");
    expect(reflowed).not.toBe(TS);
    const before = ts(TS);
    const after = ts(reflowed);
    expect(after.get("alpha")).toBe(before.get("alpha")!);
    expect(after.get("Color")).toBe(before.get("Color")!);
  });

  it("changes a symbol's text on an operator, a literal or a signature change, and only that symbol's", () => {
    const base = ts(TS);
    const op = ts(TS.replace("x + 1", "x - 1"));
    expect(op.get("gamma")).not.toBe(base.get("gamma")!);
    expect(op.get("alpha")).toBe(base.get("alpha")!);

    const lit = ts(TS.replace('return "x";', 'return "y";'));
    expect(lit.get("beta")).not.toBe(base.get("beta")!);
    expect(lit.get("main")).toBe(base.get("main")!);

    const inner = ts(TS.replace("return 2;", "return 3;"));
    expect(inner.get("createThing.flush")).not.toBe(
      base.get("createThing.flush")!,
    );
    expect(inner.get("createThing.inner")).toBe(base.get("createThing.inner")!);

    const member = ts(TS.replace("return k;", "return k + k;"));
    expect(member.get("Store.put")).not.toBe(base.get("Store.put")!);
    expect(member.get("Store.make")).toBe(base.get("Store.make")!);
  });

  it("keeps the text of a template literal after a substitution", () => {
    const src =
      "export function url(p: string, h: string) {\n  return `${p}://${h}/x`;\n}\n" +
      "export function words(n: number) {\n  return `got ${n} items`;\n}\n";
    const base = ts(src);
    // A tail after the first substitution that holds "//" must not read as a comment.
    expect(ts(src.replace("/x`", "/y`")).get("url")).not.toBe(base.get("url")!);
    expect(ts(src.replace("${h}/x", "${h}.other/x")).get("url")).not.toBe(
      base.get("url")!,
    );
    // The tail of a template is string content: its spaces count.
    expect(ts(src.replace("${n} items", "${n}  items")).get("words")).not.toBe(
      base.get("words")!,
    );
    expect(ts(src.replace("/x`", "/y`")).get("words")).toBe(base.get("words")!);
  });

  it("takes every overload signature into the one symbol", () => {
    const base = ts(TS);
    const sig = ts(
      TS.replace(
        "function over(x: string): string;",
        "function over(x: string): number;",
      ),
    );
    expect(sig.get("over")).not.toBe(base.get("over")!);
  });

  it("throws when a name matches two declarations", () => {
    expect(ts("function x() {}\nconst y = 1;\n").has("y")).toBe(true);
    expect(() => ts("function x() {}\nconst x = 1;\n")).toThrow();
    expect(() =>
      ts("class X {\n  m() {}\n}\nfunction X() {\n  function m() {}\n}\n"),
    ).toThrow();
    expect(() =>
      ts("function f() {\n  function abort() {}\n  function abort() {}\n}\n"),
    ).toThrow();
  });
});

describe("normalizedSymbols, shell", () => {
  it("names column-0 functions in both forms and skips every heredoc body", () => {
    const names = sh(SH);
    expect([...names.keys()].sort()).toEqual(
      ["converge", "die", "install_packages", "last", "writer"].sort(),
    );
  });

  it("ends a function only at a column-0 } outside a heredoc", () => {
    const writer = sh(SH).get("writer")!;
    expect(writer).toContain("echo after");
    expect(writer).not.toContain("echo last");
    // A here-string is not a heredoc: the function after it is still found.
    expect(sh(SH).has("last")).toBe(true);
  });

  it("ignores comment lines, blank lines and runs of whitespace, but not the words", () => {
    const base = sh(SH).get("install_packages")!;
    const tidy = sh(
      SH.replace("  # comment inside\n", "").replace(
        "-y   curl\n\n",
        "-y curl\n",
      ),
    ).get("install_packages")!;
    expect(tidy).toBe(base);
    const other = sh(SH.replace("-y   curl", "-y   wget")).get(
      "install_packages",
    )!;
    expect(other).not.toBe(base);
    expect(sh(SH.replace("-y   curl", "-y   wget")).get("converge")).toBe(
      sh(SH).get("converge")!,
    );
  });

  it("reads a first line that ends in a parameter expansion as the start of a block, not a one-liner", () => {
    const src = "f() { echo ${HOME}\n  echo one\n}\ng() {\n  echo g\n}\n";
    const base = sh(src);
    expect([...base.keys()].sort()).toEqual(["f", "g"]);
    expect(sh(src.replace("echo one", "echo two")).get("f")).not.toBe(
      base.get("f")!,
    );
    // A real one-liner ends its list before the brace.
    const one = "h() { echo ${HOME}; }\nk() { echo k & }\n";
    expect([...sh(one).keys()].sort()).toEqual(["h", "k"]);
  });

  it("throws on a function with no end, and on a duplicate name", () => {
    expect(sh("a() {\n  echo a\n}\nb() {\n  echo b\n}\n").size).toBe(2);
    expect(() => sh("broken() {\n  echo x\n")).toThrow();
    expect(() => sh("a() {\n  echo a\nb() {\n  echo b\n}\n")).toThrow();
    expect(() => sh("die() { echo 1; }\ndie() { echo 2; }\n")).toThrow();
  });
});

describe("normalizedSymbols, other files", () => {
  it("throws for a file type that has no symbols", () => {
    expect(normalizedSymbols("deploy/x.sh", "f() {\n  :\n}\n").has("f")).toBe(
      true,
    );
    expect(() =>
      normalizedSymbols("deploy/x.py", "def f():\n  pass\n"),
    ).toThrow();
  });
});

describe("fingerprint", () => {
  it("is a stable sha256 hex that differs for different text", () => {
    expect(fingerprint("a")).toMatch(HEX64);
    expect(fingerprint("a")).toBe(fingerprint("a"));
    expect(fingerprint("a")).not.toBe(fingerprint("b"));
  });
});

// A fake repository: "<repo or ''>:<path>" -> text. Records every read.
function repo(files: Record<string, string>) {
  const reads: string[] = [];
  const read: Read = (r, path) => {
    const key = `${r ?? ""}:${path}`;
    reads.push(key);
    return files[key] ?? null;
  };
  return { read, reads, files };
}

const manifest = (): Manifest => ({
  sources: [
    {
      path: "server/x.ts",
      symbols: { alpha: "", beta: "", "createThing.flush": "" },
    },
    { path: "scripts/u.sh", file: "" },
  ],
});

describe("record and drift", () => {
  it("record fills every fingerprint, leaves its input alone, and then shows no drift", async () => {
    const r = repo({ ":server/x.ts": TS, ":scripts/u.sh": "echo 1\n" });
    const m = manifest();
    const copy = structuredClone(m);
    const rec = await record(m, r.read);
    expect(m).toEqual(copy);
    expect(Object.keys(rec.sources[0].symbols!).sort()).toEqual(
      ["alpha", "beta", "createThing.flush"].sort(),
    );
    for (const fp of Object.values(rec.sources[0].symbols!))
      expect(fp).toMatch(HEX64);
    expect(rec.sources[1].file).toMatch(HEX64);
    expect(rec.sources[1].symbols).toBeUndefined();
    expect(await drift(rec, r.read)).toEqual([]);
  });

  it("record throws on a symbol the code does not have", async () => {
    const r = repo({ ":server/x.ts": TS, ":scripts/u.sh": "echo 1\n" });
    const m = manifest();
    expect((await record(m, r.read)).sources[0].symbols!.alpha).toMatch(HEX64);
    m.sources[0].symbols!.nope = "";
    await expect(record(m, r.read)).rejects.toThrow();
  });

  it("reports the changed symbol only, and not a comment edit", async () => {
    const r = repo({ ":server/x.ts": TS, ":scripts/u.sh": "echo 1\n" });
    const rec = await record(manifest(), r.read);
    r.files[":server/x.ts"] = TS.replace("// trailing", "// other words");
    expect(await drift(rec, r.read)).toEqual([]);
    r.files[":server/x.ts"] = TS.replace("return 2;", "return 3;");
    expect(await drift(rec, r.read)).toEqual([
      { path: "server/x.ts", symbol: "createThing.flush", kind: "changed" },
    ]);
  });

  it("reports a removed symbol as gone", async () => {
    const r = repo({ ":server/x.ts": TS, ":scripts/u.sh": "echo 1\n" });
    const rec = await record(manifest(), r.read);
    r.files[":server/x.ts"] = TS.replace(
      /function beta\(\) \{\n {2}return "x";\n\}\n/,
      "",
    );
    expect(r.files[":server/x.ts"]).not.toContain("function beta");
    expect(await drift(rec, r.read)).toEqual([
      { path: "server/x.ts", symbol: "beta", kind: "gone" },
    ]);
  });

  it("reports every symbol of a removed file as gone", async () => {
    const r = repo({ ":server/x.ts": TS, ":scripts/u.sh": "echo 1\n" });
    const rec = await record(manifest(), r.read);
    delete r.files[":server/x.ts"];
    const items = await drift(rec, r.read);
    expect(items.length).toBeGreaterThan(0);
    for (const item of items)
      expect(item).toMatchObject({ path: "server/x.ts", kind: "gone" });
  });

  it("compares a whole shell file by its bytes", async () => {
    const r = repo({ ":server/x.ts": TS, ":scripts/u.sh": "echo 1\n" });
    const rec = await record(manifest(), r.read);
    r.files[":scripts/u.sh"] = "echo 1\n\n";
    expect(await drift(rec, r.read)).toEqual([
      { path: "scripts/u.sh", kind: "changed" },
    ]);
    delete r.files[":scripts/u.sh"];
    expect(await drift(rec, r.read)).toEqual([
      { path: "scripts/u.sh", kind: "gone" },
    ]);
  });

  it("reads a manifest of another repository from that repository", async () => {
    const r = repo({
      "isomux-loop:src/x.ts": TS,
      ":src/x.ts": "export const other = 1;\n",
    });
    const m: Manifest = {
      repo: "isomux-loop",
      sources: [{ path: "src/x.ts", symbols: { alpha: "" } }],
    };
    const rec = await record(m, r.read);
    expect(rec.repo).toBe("isomux-loop");
    expect(await drift(rec, r.read)).toEqual([]);
    expect(r.reads.length).toBeGreaterThan(0);
    for (const key of r.reads)
      expect(key.startsWith("isomux-loop:")).toBe(true);
  });
});

// A whole TypeScript file is compared by its tokens, as a symbol is: the
// prettier pass at the merge reflows a file recorded on a task branch, and
// that must not read as drift. Every other file is compared by its bytes.
describe("whole-file entries", () => {
  const W = `import { a } from "./a.ts";
// lead
export function alpha(x: number, y: number): number {
  return a(x, y); // trailing
}
register("alpha", alpha);
`;
  // W reflowed: line breaks, indents, trailing commas, other comments.
  const W_REFLOWED = `import {
  a,
} from "./a.ts";

/** doc */
export function alpha(
  x: number,
  y: number,
): number {
  /* inside */ return a(x, y);
}

register(
  "alpha",
  alpha,
);
`;
  const X = `export const C = () => <div className="a" id="b">{x}</div>;
`;
  const X_REFLOWED = `// lead
export const C = () => <div
    className="a"
    id="b"
  >{x}</div>;
`;
  const TS_PATHS = ["server/w.ts", "server/w.mts", "ui/w.tsx"];
  const tsFiles = (w: string, x: string) => ({
    ":server/w.ts": w,
    ":server/w.mts": w,
    ":ui/w.tsx": x,
  });
  const tsManifest = (): Manifest => ({
    sources: TS_PATHS.map((path) => ({ path, file: "" })),
  });

  it("does not report a reflow or a comment edit of a whole .ts, .mts or .tsx file", async () => {
    const r = repo(tsFiles(W, X));
    const rec = await record(tsManifest(), r.read);
    for (const entry of rec.sources) expect(entry.file).toMatch(HEX64);
    Object.assign(r.files, tsFiles(W_REFLOWED, X_REFLOWED));
    // The bytes differ, so a byte compare would report all three.
    expect(fingerprint(W_REFLOWED)).not.toBe(fingerprint(W));
    expect(fingerprint(X_REFLOWED)).not.toBe(fingerprint(X));
    expect(await drift(rec, r.read)).toEqual([]);
  });

  // Each edit is outside a different kind of declaration: a function body,
  // a statement at the top level, an import.
  for (const [where, from, to] of [
    ["a function body", "return a(x, y);", "return a(y, x);"],
    ["a top-level statement", 'register("alpha"', 'register("beta"'],
    ["an import", 'from "./a.ts"', 'from "./b.ts"'],
  ] as const) {
    it(`reports a token change in ${where} of a whole .ts file`, async () => {
      const r = repo({ ":server/w.ts": W });
      const rec = await record(
        { sources: [{ path: "server/w.ts", file: "" }] },
        r.read,
      );
      const edited = W.replace(from, to);
      expect(edited).not.toBe(W);
      r.files[":server/w.ts"] = edited;
      expect(await drift(rec, r.read)).toEqual([
        { path: "server/w.ts", kind: "changed" },
      ]);
    });
  }

  it("reports a token change in a whole .tsx file", async () => {
    const r = repo({ ":ui/w.tsx": X });
    const rec = await record(
      { sources: [{ path: "ui/w.tsx", file: "" }] },
      r.read,
    );
    r.files[":ui/w.tsx"] = X.replace('id="b"', 'id="c"');
    expect(await drift(rec, r.read)).toEqual([
      { path: "ui/w.tsx", kind: "changed" },
    ]);
  });

  it("compares a whole .cedar, .py or .md file by its bytes, a comment edit included", async () => {
    const files = {
      "server/policy/rules/r.cedar": [
        "// one\npermit(principal, action, resource);\n",
        "// two\npermit(principal, action, resource);\n",
      ],
      "deploy/m.py": ["# one\nx = 1\n", "# two\nx = 1\n"],
      "internal-docs/r.md": ["# Title\n\nText.\n", "# Title\n\nText.\n\n"],
    };
    const r = repo(
      Object.fromEntries(
        Object.entries(files).map(([path, [before]]) => [`:${path}`, before]),
      ),
    );
    const rec = await record(
      { sources: Object.keys(files).map((path) => ({ path, file: "" })) },
      r.read,
    );
    expect(await drift(rec, r.read)).toEqual([]);
    for (const [path, [, after]] of Object.entries(files))
      r.files[`:${path}`] = after;
    expect(await drift(rec, r.read)).toEqual(
      Object.keys(files).map((path) => ({ path, kind: "changed" })),
    );
  });
});

describe("modelInputs", () => {
  const m: Manifest = {
    sources: [
      { path: "server/agent-manager.ts", symbols: { x: "" } },
      { path: "deploy/install.sh", file: "" },
    ],
  };

  it("lists the model folder, the shared literal reader and the copied files", () => {
    const inputs = modelInputs("turns", m);
    expect(inputs).toContain("formal/turns/");
    expect(inputs).toContain("formal/tla-literal.ts");
    expect(inputs).toContain("server/agent-manager.ts");
    expect(inputs).toContain("deploy/install.sh");
    expect(inputs).not.toContain("formal/guard-calls.ts");
  });

  it("adds the guard calls for the authority model only", () => {
    expect(modelInputs("authority", m)).toContain("formal/guard-calls.ts");
    expect(modelInputs("authority-bend", m)).not.toContain(
      "formal/guard-calls.ts",
    );
  });

  it("does not take another repository's paths as paths of this one", () => {
    const loop: Manifest = {
      repo: "isomux-loop",
      sources: [{ path: "src/loop.ts", symbols: { tick: "" } }],
    };
    const inputs = modelInputs("push-gate", loop);
    expect(inputs).toContain("formal/push-gate/");
    expect(inputs).not.toContain("src/loop.ts");
  });
});

// The real manifests. Another repository's files are not here. The last case
// reads git history (HEAD^): every CI that runs the whole suite has it.
describe("the manifests in formal/", () => {
  const formalDir = import.meta.dir;
  const root = join(formalDir, "..");
  const models = readdirSync(formalDir).filter((name) =>
    statSync(join(formalDir, name)).isDirectory(),
  );

  it("finds the model folders", () => {
    expect(models).toContain("turns");
    expect(models).toContain("push-gate");
  });

  for (const model of models) {
    it(`${model}: has a sources.json whose every path and symbol resolves, with recorded fingerprints`, () => {
      const file = join(formalDir, model, "sources.json");
      expect({ model, manifest: existsSync(file) }).toEqual({
        model,
        manifest: true,
      });
      const m = JSON.parse(readFileSync(file, "utf8")) as Manifest;
      expect(m.sources.length).toBeGreaterThan(0);
      if (m.repo !== undefined) expect(m.repo).toBe("isomux-loop");
      for (const entry of m.sources) {
        const hasSymbols = entry.symbols !== undefined;
        const hasFile = entry.file !== undefined;
        expect({ path: entry.path, oneKind: hasSymbols !== hasFile }).toEqual({
          path: entry.path,
          oneKind: true,
        });
        const fps = hasSymbols ? Object.values(entry.symbols!) : [entry.file!];
        expect(fps.length).toBeGreaterThan(0);
        for (const fp of fps)
          expect({ path: entry.path, fp }).toEqual({
            path: entry.path,
            fp: expect.stringMatching(HEX64),
          });
        if (m.repo !== undefined) continue;
        const abs = join(root, entry.path);
        expect({ path: entry.path, exists: existsSync(abs) }).toEqual({
          path: entry.path,
          exists: true,
        });
        if (!hasSymbols) continue;
        const names = normalizedSymbols(entry.path, readFileSync(abs, "utf8"));
        for (const symbol of Object.keys(entry.symbols!)) {
          expect({
            path: entry.path,
            symbol,
            found: names.has(symbol),
          }).toEqual({
            path: entry.path,
            symbol,
            found: true,
          });
        }
      }
    });
  }

  // At the merge the squash is one commit on main, so HEAD^..HEAD is the
  // whole task: a record taken on branch code that main changed before the
  // squash is red here. At a worker's gate HEAD^ is the worker's last commit.
  // The cost is bounded by the listed files of the changed models: each one
  // that misses on its raw text is formatted (about 70 ms a file).
  it("the manifests the last commit changes carry that commit's fingerprints", async () => {
    const stale = await staleRecords(root);
    expect({
      stale,
      fix:
        stale.length === 0
          ? ""
          : "Rebase on main, read main's change to each listed path against the model, then run `bun formal/sources.ts record <model>` (formal/README.md, The drift check).",
    }).toEqual({ stale: [], fix: "" });
  }, 60_000);
});
