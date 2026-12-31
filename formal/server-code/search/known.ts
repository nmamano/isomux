// known.ts: small models with a known number of states, each for one way in which a search can miss a state or invent one. search.test.ts runs
// this file as a process of its own, because the search changes Map and Set of its process.
import type { BunPlugin } from "bun";
import { search } from "./search.ts";

// -1: the search must refuse the model.
const cases: [string, number, string][] = [
  [
    "null-zero",
    3,
    `let x: number | null | string = "";\nexport const set = (k: "null" | "zero") => { if (x === "") x = k === "null" ? null : 0; };`,
  ],
  [
    "undefined-absent",
    3,
    `let x: any = null;\nexport const set = (k: 1 | 2) => { if (x === null) x = k === 1 ? { a: undefined } : {}; };`,
  ],
  [
    "text-number",
    3,
    `let x: any = null;\nexport const set = (k: 1 | 2) => { if (x === null) x = k === 1 ? 1 : "1"; };`,
  ],
  [
    "nan",
    3,
    `let x: any = "";\nexport const set = (k: 1 | 2) => { if (x === "") x = k === 1 ? NaN : null; };`,
  ],
  [
    "closure-counter",
    4,
    `const make = () => { let n = 0; return { up: () => { if (n < 3) n++; }, read: () => n }; };\nconst box = make();\nexport const up = () => { box.up(); };`,
  ],
  [
    "private-field",
    3,
    `class Box { #n = 0; up() { if (this.#n < 2) this.#n++; } }\nconst box = new Box();\nexport const up = () => { box.up(); };`,
  ],
  [
    "weak-map",
    2,
    `const key = {}; const seen = new WeakMap<object, number>();\nexport const mark = () => { seen.set(key, 1); };`,
  ],
  [
    "weak-dead-key",
    1,
    `const seen = new WeakMap<object, number>();\nexport const read = () => { seen.set({ v: 1 }, 1); };`,
  ],
  [
    "weak-chain",
    4,
    `const a = {}; let b: any = null; const one = new WeakMap<object, object>(), two = new WeakMap<object, number>();\nexport const link = () => { if (!b) { b = {}; one.set(a, b); two.set(b, 1); b = null; } };\nexport const up = () => { const x = one.get(a); if (x && two.get(x)! < 3) two.set(x, two.get(x)! + 1); };`,
  ],
  [
    "loop-over-own-iterator",
    -1,
    `const rows = { list: [1, 2], [Symbol.iterator]() { return this.list[Symbol.iterator](); } }; let go: any = null, begun = false;\nexport const start = () => { if (!begun) { begun = true; void (async () => { for (const _ of rows as any) await new Promise((r) => { go = r; }); go = null; })(); } };\nexport const wake = () => { go?.(); };`,
  ],
  // The iterator stays in a hidden name after the loop. A loop that waits in the middle of it is refused.
  [
    "ended-iterator",
    3,
    `const rows = new Map([[1, 1]]); let go: any = null;\nexport const start = () => { if (!go) void (async () => { let n = 0; for (const x of (rows as Map<number, number> | undefined)?.values() ?? []) n += x; await new Promise((r) => { go = r; }); go = n; })(); };\nexport const wake = () => { if (typeof go === "function") go(); };`,
  ],
  [
    "waiting-iterator",
    -1,
    `const rows = new Map([[1, 1], [2, 2]]); let go: any = null;\nexport const start = () => { if (!go) void (async () => { for (const _ of (rows as Map<number, number> | undefined)?.values() ?? []) await new Promise((r) => { go = r; }); })(); };\nexport const wake = () => { go?.(); };`,
  ],
  [
    "own-timer",
    -1,
    `const setTimeout = (_run: () => void, _ms: number) => 0;\nlet x = 0;\nexport const set = () => { setTimeout(() => { x = 1; }, 0); };`,
  ],
  [
    "cancel-out",
    2,
    `let open = false;\nexport const connect = () => { open = true; };\nexport const close = () => { open = false; };`,
  ],
  [
    "shared",
    3,
    `let a = { n: 0 }, b = { n: 0 };\nexport const join = () => { if (a.n === 0) b = a; };\nexport const up = () => { if (a === b) a.n = 1; };`,
  ],
  // One await: idle, waiting, done. The wait holds the local value 1 or 2.
  [
    "wait-locals",
    5,
    `let go: (() => void) | null = null, got = 0;\nconst run = async (v: number) => { await new Promise<void>((r) => { go = r; }); got = v; go = null; };\nexport const start = (v: 1 | 2) => { if (!go && got === 0) void run(v); };\nexport const wake = () => { go?.(); };`,
  ],
  [
    "then-locals",
    5,
    `let go: (() => void) | null = null, got = 0;\nexport const start = (v: 1 | 2) => { if (!go && got === 0) new Promise<void>((r) => { go = r; }).then(() => { got = v; go = null; }); };\nexport const wake = () => { go?.(); };`,
  ],
  [
    "all-waits",
    5,
    `let gos: (() => void)[] = [], done = false, begun = false;\nexport const start = () => { if (begun) return; begun = true; void Promise.all([0, 1].map((i) => new Promise<void>((r) => { gos[i] = r; }))).then(() => { done = true; }); };\nexport const wake = (i: 0 | 1) => { gos[i]?.(); };`,
  ],
  [
    "key-order",
    5,
    `let x: Record<string, number> = {};\nexport const add = (k: "a" | "b") => { x[k] = 1; };`,
  ],
  [
    "map-order",
    5,
    `const x = new Map<string, number>();\nexport const add = (k: "a" | "b") => { x.set(k, 1); };`,
  ],
  [
    "date",
    2,
    `let x = new Date(0);\nexport const set = () => { x = new Date(5); };`,
  ],
  [
    "bytes",
    2,
    `const x = new Uint8Array(2);\nexport const set = () => { x[1] = 7; };`,
  ],
  [
    "frozen-table",
    1,
    `const TABLE = { a: [1, 2], b: new Set(["x"]) };\nlet n = 0;\nexport const read = () => { n = TABLE.a.length > 5 ? 1 : 0; };`,
  ],
  [
    "alias-write",
    2,
    `const table = { list: [1] };\nconst put = (t: { list: number[] }) => { t.list.length < 2 && t.list.push(2); };\nexport const add = () => { put(table); };`,
  ],
  [
    "same-functions",
    3,
    `let f: (() => number) | null = null;\nexport const pick = (k: 1 | 2) => { if (!f) f = k === 1 ? () => 1 : () => 2; };`,
  ],
  [
    "accessor",
    3,
    `const make = () => { let n = 0; return { get n() { return n; }, up() { if (n < 2) n++; } }; };\nconst box = make();\nexport const up = () => { box.up(); };`,
  ],
  [
    "frozen",
    2,
    `let x = { n: 0 };\nexport const lock = () => { Object.freeze(x); };`,
  ],
  [
    "symbol-key",
    2,
    `const s = Symbol("s"); const x: any = {};\nexport const set = () => { x[s] = 1; };`,
  ],
  [
    "array-hole-length",
    2,
    `const x: number[] = [];\nexport const set = () => { x.length = 2; };`,
  ],
  [
    "array-property",
    2,
    `const x: any = [1];\nexport const set = () => { x.extra = 1; };`,
  ],
  [
    "sent-error",
    2,
    `let e: any = new Error("a");\nexport const set = () => { e = new Error("b"); };`,
  ],
  [
    "bound",
    2,
    `let n = 0; const up = function (this: { k: number }) { n = this.k; }; let f: any = null;\nexport const set = () => { f = up.bind({ k: 1 }); };`,
  ],
  // A rule that throws has no answer: it is neither kept nor broken.
  [
    "rule-throws",
    -1,
    `let n = 0;\nexport const up = () => { n = 1; };\nexport const asks = (): boolean => n === 0 || (null as any).length === 0;`,
  ],
  [
    "zero-delay",
    2,
    `let x = 0;\nexport const set = () => { setTimeout(() => { x = 1; }, 0); };`,
  ],
];

const answers: Record<string, { want: number; got: number; detail: string }> =
  {};
for (const [name, want, steps] of cases) {
  const path = `${import.meta.dir}/${name}.known.ts`,
    text = `${steps}\nexport const fine = (): boolean => true;\n`;
  const plugin: BunPlugin = {
    name: "known",
    setup(build) {
      build.onResolve({ filter: /\.known\.ts$/ }, (args) => ({
        path: args.path,
      }));
      build.onLoad({ filter: /\.known\.ts$/ }, () => ({
        loader: "ts",
        contents: text,
      }));
    },
  };
  let answer = await search({ path, text, plugins: [plugin] });
  if (answer.what === "PLAIN")
    answer = await search({ path, text, plugins: [plugin] }, { plain: true });
  answers[name] = {
    want,
    got: answer.what === "REFUSED" ? -1 : answer.states,
    detail: answer.detail,
  };
}
console.log(JSON.stringify(answers));
process.exit(0);
