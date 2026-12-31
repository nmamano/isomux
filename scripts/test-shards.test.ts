import { afterEach, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  DOCS_BUILD_FILES,
  DOM_FILES_PER_PROCESS,
  MAX_WORKERS,
  SHARED_AREAS,
  SHARED_EXCLUDED,
  STALL_LINE,
  STALL_MARK,
  UPDATER_FILE,
  WAITING_CPU_LIMIT,
  WAITING_FILES,
  byCost,
  deal,
  failed,
  parseCounts,
  plan,
  ranDuringStall,
  recordStalls,
  sharedProcessOf,
  stallLine,
  stallLines,
  testFiles,
  total,
  waitingCpuLines,
  waitingPlaces,
  watchStalls,
  workerCount,
  type Stall,
} from "./test-shards";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

const RUNNER = new URL("./test-shards.ts", import.meta.url).pathname;
const BODY = `import { test } from "bun:test";\ntest("t", () => {});\n`;

function scratch(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "isomux-test-shards-")));
  roots.push(root);
  return root;
}

function tree(
  paths: string[],
  links: Record<string, string> = {},
  root = scratch(),
): string {
  for (const path of paths) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), BODY);
  }
  for (const [link, target] of Object.entries(links)) {
    mkdirSync(dirname(join(root, link)), { recursive: true });
    symlinkSync(target, join(root, link));
  }
  return root;
}

// No symlink loop here: bun's own scan of one is not stable (task ec7fb691).
// The next case tests the walk's loop handling.
it("finds the same files as bun test", async () => {
  const outside = tree(["o.test.ts", "o.ts"]);
  const root = tree(
    [
      "a.test.ts",
      "sub/b_test.tsx",
      "sub/c.spec.js",
      "sub/d_spec.mjs",
      "sub/e.test.mts",
      "sub/f.test.cjs",
      "sub/g.test.jsx",
      "sub/h.test.cts",
      "sub/.i.test.ts",
      "ignored-by-git/j.test.ts",
      ".hidden/k.test.ts",
      "node_modules/pkg/l.test.ts",
      "sub/node_modules/m.test.ts",
      "sub/n.test.json",
      "sub/o.tests.ts",
      "sub/test.ts",
      "sub/actual.ts",
    ],
    {
      // A test name on a file that has none, two names for one file, a
      // directory reached twice, and a tree outside the root.
      "sub/link.test.ts": "actual.ts",
      "sub/dup.test.ts": "../a.test.ts",
      "sub/p.test.json": "actual.ts",
      again: "sub",
      outside,
      "outside-file.test.ts": join(outside, "o.ts"),
    },
  );
  writeFileSync(join(root, ".gitignore"), "ignored-by-git\n");
  const report = join(root, "report.xml");
  const bun = Bun.spawn(
    ["bun", "test", "--reporter=junit", `--reporter-outfile=${report}`],
    { cwd: root, stdout: "pipe", stderr: "pipe" },
  );
  const [code, out, err] = await Promise.all([
    bun.exited,
    new Response(bun.stdout).text(),
    new Response(bun.stderr).text(),
  ]);
  expect(code, `bun test exited ${code}:\n${out}${err}`).toBe(0);
  // Compare real paths. Bun 1.5 runs a file once per path that reaches it
  // (a.test.ts three times here); the walk lists each file once, by design.
  const fromBun = [
    ...new Set(
      [
        ...readFileSync(report, "utf8").matchAll(/<testsuite name="([^"]+)"/g),
      ].map((match) => realpathSync(resolve(root, match[1]))),
    ),
  ].sort();
  const found = testFiles(root);

  expect(fromBun).toHaveLength(13);
  expect(found).toHaveLength(fromBun.length);
  expect(found.map((file) => realpathSync(join(root, file))).sort()).toEqual(
    fromBun,
  );
});

it("stops at a link back to a directory it is in", () => {
  // One loop per tree: a walk that follows two loops branches at every level.
  // A walk that follows the loop also lists a longer path to x.test.ts
  // (sub/loop/..., sub/deep/up/sub/...), which sorts first and wins the dedupe.
  const self = tree(["sub/x.test.ts"], { "sub/loop": "." });
  expect(testFiles(self)).toEqual(["sub/x.test.ts"]);
  const ancestor = tree(["sub/x.test.ts"], { "sub/deep/up": "../.." });
  expect(testFiles(ancestor)).toEqual(["sub/x.test.ts"]);
});

async function runner(root: string, prefix: string[] = []) {
  const child = Bun.spawn([...prefix, process.execPath, RUNNER], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, out, err] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  const summary = out.slice(out.lastIndexOf("slowest processes:"));
  return { code, out, err, counts: parseCounts(summary) };
}

it("exits 0 and adds the counts when every file passes", async () => {
  const root = tree(["a.test.ts", "sub/b.test.ts", "ui/c.dom.test.tsx"]);
  const { code, counts, out } = await runner(root);
  expect(code).toBe(0);
  // No stall, no stall line.
  expect(stallLines(out)).toEqual([]);
  expect(counts).toEqual({
    pass: 3,
    skip: 0,
    todo: 0,
    fail: 0,
    tests: 3,
    files: 3,
  });
});

it("exits 1 when one file fails", async () => {
  const root = tree(["a.test.ts"]);
  writeFileSync(
    join(root, "b.test.ts"),
    `import { expect, test } from "bun:test";\ntest("f", () => expect(1).toBe(2));\n`,
  );
  const { code, counts, out } = await runner(root);
  expect(code).toBe(1);
  expect(counts).toMatchObject({ pass: 1, fail: 1, files: 2 });
  // A red file with no stall: its ✗ line has no stall mark.
  const red = out.split("\n").filter((line) => line.startsWith("✗ "));
  expect(red).toHaveLength(1);
  expect(red[0]).toContain("b.test.ts");
  expect(red[0]).not.toContain(STALL_MARK);
  expect(stallLines(out)).toEqual([]);
});

// The file stops its parent, the runner, for 2.5 s: the box stall as the
// runner sees it, with no knob in the runner. It first checks that its parent
// really is the runner, so the signal can stop nothing else, and prints a
// marker only when it stopped the runner.
const STOPPED = "STOPPED-THE-RUNNER";
const STALL_FILE = `import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
test("stops the runner", async () => {
  const parent = readFileSync(\`/proc/\${process.ppid}/cmdline\`, "utf8");
  if (!parent.includes("test-shards.ts"))
    throw new Error("the parent is not the runner: " + parent);
  // Starts the stall after the fast files' processes have ended: this one is
  // the runner's only child for half a second, some ticks of its stall watch.
  const ended = () => {
    const children = readFileSync(
      \`/proc/\${process.ppid}/task/\${process.ppid}/children\`, "utf8");
    return children.trim() === String(process.pid);
  };
  const deadline = performance.now() + 10_000;
  for (let since = performance.now(); performance.now() - since < 500; ) {
    if (!ended()) since = performance.now();
    if (performance.now() > deadline)
      throw new Error("the fast files did not end");
    await Bun.sleep(20);
  }
  process.kill(process.ppid, "SIGSTOP");
  try {
    Bun.sleepSync(2500);
  } finally {
    process.kill(process.ppid, "SIGCONT");
  }
  console.log("${STOPPED}");
  expect(1).toBe(2);
}, 20_000);
`;

it("reports a box stall, and marks only the red process that ran during it", async () => {
  const root = tree(["a.test.ts"]);
  writeFileSync(join(root, "s.test.ts"), STALL_FILE);
  writeFileSync(
    join(root, "b.test.ts"),
    `import { expect, test } from "bun:test";\ntest("f", () => expect(1).toBe(2));\n`,
  );
  const { code, out, counts } = await runner(root);
  // The enabling state: the file stopped the runner.
  expect(out).toContain(STOPPED);
  expect(code).toBe(1);
  expect(counts).toMatchObject({ pass: 1, fail: 2, files: 3 });

  const stalls = stallLines(out);
  expect(stalls).toHaveLength(1);
  // Its first number is the monotonic gap in seconds: at least the 2.5 s stop.
  expect(Number(/\d+(?:\.\d+)?/.exec(stalls[0])![0])).toBeGreaterThanOrEqual(
    2.5,
  );

  const red = out.split("\n").filter((line) => line.startsWith("✗ "));
  expect(red).toHaveLength(2);
  const marked = (file: string) => {
    const line = red.find((l) => l.includes(file));
    expect(line, `no ✗ line for ${file}`).toBeDefined();
    return line!.includes(STALL_MARK);
  };
  expect({ stalled: marked("s.test.ts"), fast: marked("b.test.ts") }).toEqual({
    stalled: true,
    fast: false,
  });
}, 20_000);

const clock = () => {
  let mono = 1_000;
  let wall = Date.UTC(2026, 10, 28, 4, 45, 15);
  return {
    clock: { mono: () => mono, wall: () => wall },
    advance(monoMs: number, wallMs = monoMs) {
      mono += monoMs;
      wall += wallMs;
    },
  };
};

it("records a stall when the monotonic gap between two ticks passes 2 s, with the wall gap beside it", () => {
  const t = clock();
  const watch = watchStalls(t.clock);
  t.advance(100);
  watch.tick();
  // Exactly the threshold: not a stall.
  t.advance(2_000);
  watch.tick();
  // The wall clock jumps, the monotonic clock does not: not a stall.
  t.advance(100, 10_000);
  watch.tick();
  expect(watch.stalls).toEqual([]);

  const startMono = t.clock.mono();
  const wallStart = t.clock.wall();
  t.advance(2_001, 7_000);
  watch.tick();
  t.advance(100);
  watch.tick();
  expect(watch.stalls).toHaveLength(1);
  const [stall] = watch.stalls;
  expect(stall).toMatchObject({
    startMono,
    endMono: startMono + 2_001,
    wallStart,
  });
  expect(stall.seconds).toBeCloseTo(2.001, 6);
  expect(stall.wallSeconds).toBeCloseTo(7, 6);

  // The time before the first tick counts too.
  const u = clock();
  const early = watchStalls(u.clock);
  u.advance(3_000);
  early.tick();
  expect(early.stalls).toHaveLength(1);
});

it("records a stall that no timer tick saw before the stop", () => {
  // The last child can end in the stall, and the stop comes before the overdue
  // tick: nothing here yields to the event loop.
  const t = clock();
  const record = recordStalls(t.clock);
  t.advance(3_000);
  record.stop();
  expect(record.stalls).toMatchObject([{ seconds: 3 }]);
});

it("tells whether a process window overlaps a stall", () => {
  const stall: Stall = {
    startMono: 1_000,
    endMono: 4_000,
    seconds: 3,
    wallStart: 0,
    wallSeconds: 3,
  };
  const other = { ...stall, startMono: 9_000, endMono: 9_500 };
  const during = (startMono: number, endMono: number, stalls = [stall]) =>
    ranDuringStall({ startMono, endMono }, stalls);
  expect({
    before: during(0, 500),
    after: during(5_000, 6_000),
    intoIt: during(0, 2_000),
    outOfIt: during(3_000, 5_000),
    inside: during(2_000, 3_000),
    around: during(0, 10_000),
    secondStall: during(8_000, 9_200, [stall, other]),
    noStall: during(0, 10_000, []),
  }).toEqual({
    before: false,
    after: false,
    intoIt: true,
    outOfIt: true,
    inside: true,
    around: true,
    secondStall: true,
    noStall: false,
  });
});

it("writes a stall line with its gaps and time, and finds only stall lines in an output", () => {
  const stall: Stall = {
    startMono: 1_000,
    endMono: 6_500,
    seconds: 5.5,
    wallStart: Date.UTC(2026, 10, 28, 4, 45, 15),
    wallSeconds: 9.1,
  };
  const line = stallLine(stall);
  expect(line).toMatch(STALL_LINE);
  expect(line).toContain("5.5");
  expect(line).toContain("9.1");
  expect(line).toContain("2026-11-28T04:45:15");
  const second = stallLine({ ...stall, seconds: 2.2, wallSeconds: 2.2 });
  const output = [
    "# a.test.ts [1.00s]",
    // A test name that mentions a stall is not a stall line.
    `(fail) prints ${line}`,
    line,
    "✗ a.test.ts (exit 1)",
    second,
    "Ran 2 tests across 2 files. [3.00s]",
  ].join("\n");
  expect(stallLines(output)).toEqual([line, second]);
});

it("exits 1 on a broken link, as bun test does", async () => {
  const root = tree(["a.test.ts"], { "broken.test.ts": "nowhere.ts" });
  expect(testFiles(root)).toEqual(["a.test.ts", "broken.test.ts"]);
  const { code, counts, out } = await runner(root);
  expect(code).toBe(1);
  // The other files still run and the runner still sums up: only the
  // link's process is red.
  expect(counts).toMatchObject({ pass: 1, fail: 0 });
  const red = out.split("\n").filter((line) => line.startsWith("✗ "));
  expect(red).toHaveLength(1);
  expect(red[0]).toContain("broken.test.ts");
});

// One thread gives one worker (workerCount), so the processes run one after
// another in the order the runner starts them. Each file writes its name and
// the threads it sees to a log when it loads: the thread count shows that the
// one-thread limit reached the runner's children.
it("starts the process with the most bytes of test files first, not the first by path", async () => {
  const root = scratch();
  const log = join(root, "order.log");
  const file = (name: string, padding = "") =>
    writeFileSync(
      join(root, `${name}.test.ts`),
      `import { appendFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { test } from "bun:test";
appendFileSync(${JSON.stringify(log)}, \`${name} \${availableParallelism()}\\n\`);
test("t", () => {});
${padding}`,
    );
  file("a");
  file("z", `// ${"x".repeat(4096)}\n`);
  const { code, out, err } = await runner(root, ["taskset", "-c", "0"]);
  expect(code, out + err).toBe(0);
  expect(readFileSync(log, "utf8").trim().split("\n")).toEqual(["z 1", "a 1"]);
});

it("starts an updater test before a somewhat larger file that is not one", async () => {
  const root = scratch();
  const log = join(root, "order.log");
  mkdirSync(join(root, "scripts"));
  const file = (name: string, padding: number) =>
    writeFileSync(
      join(root, `scripts/${name}.test.ts`),
      `import { appendFileSync } from "node:fs";
import { test } from "bun:test";
appendFileSync(${JSON.stringify(log)}, "${name}\\n");
test("t", () => {});
// ${"x".repeat(padding)}
`,
    );
  file("larger", 5_000);
  file("update-sh-x", 4_000);
  file("largest", 12_000);
  const { code, out, err } = await runner(root, ["taskset", "-c", "0"]);
  expect(code, out + err).toBe(0);
  expect(readFileSync(log, "utf8").trim().split("\n")).toEqual([
    "largest",
    "update-sh-x",
    "larger",
  ]);
  // A renamed updater test would start late again.
  expect(testFiles(process.cwd()).some((f) => UPDATER_FILE.test(f))).toBe(true);
});

it("exits 1 when it finds no test files, as bun test does", async () => {
  const { code, counts } = await runner(tree(["sub/actual.ts"]));
  expect(code).toBe(1);
  expect(counts).toBeUndefined();
});

it("uses half the threads, at least one worker and at most the cap", () => {
  expect(workerCount(1)).toBe(1);
  expect(workerCount(4)).toBe(2);
  expect(workerCount(8)).toBe(4);
  expect(workerCount(1_000)).toBe(MAX_WORKERS);
});

const summary = (counts: string) =>
  `bun test v1.3.11\n\nsome/file.test.ts:\n(fail) x\n\n${counts}\n 7 expect() calls\n`;

it("reads the counts a bun test process prints", () => {
  expect(
    parseCounts(
      summary(
        " 5 pass\n 2 skip\n 1 todo\n 1 fail\nRan 9 tests across 1 file. [1.00s]",
      ),
    ),
  ).toEqual({ pass: 5, skip: 2, todo: 1, fail: 1, tests: 9, files: 1 });
  expect(
    parseCounts(summary(" 1 pass\n 0 fail\nRan 1 test across 1 file. [3ms]")),
  ).toEqual({ pass: 1, skip: 0, todo: 0, fail: 0, tests: 1, files: 1 });
  expect(parseCounts("error: preload failed\n")).toBeUndefined();
});

it("counts a file red on a nonzero exit, a failed test or no summary", () => {
  const counts = { pass: 1, skip: 0, todo: 0, fail: 0, tests: 1, files: 1 };
  const result = { files: ["a.test.ts"], seconds: 1, exitCode: 0, counts };
  expect(failed(result)).toBe(false);
  // An error between tests leaves fail at 0 and exits 1.
  expect(failed({ ...result, exitCode: 1 })).toBe(true);
  expect(failed({ ...result, counts: { ...counts, fail: 1 } })).toBe(true);
  expect(failed({ ...result, counts: undefined })).toBe(true);
});

it("adds the counts of every file", () => {
  const one = { pass: 3, skip: 1, todo: 0, fail: 0, tests: 4, files: 1 };
  const two = { pass: 2, skip: 0, todo: 1, fail: 1, tests: 4, files: 1 };
  expect(
    total([
      { files: ["a"], seconds: 1, exitCode: 0, counts: one },
      { files: ["b"], seconds: 1, exitCode: 1, counts: two },
      { files: ["c"], seconds: 1, exitCode: 1, counts: undefined },
    ]),
  ).toEqual({ pass: 5, skip: 1, todo: 1, fail: 1, tests: 8, files: 2 });
});

const PER = DOM_FILES_PER_PROCESS;
const domFiles = (count: number) =>
  Array.from(
    { length: count },
    (_, i) => `ui/f${String(i).padStart(4, "0")}.dom.test.tsx`,
  );
// What round-robin gives: process j holds files j, j + k, j + 2k, ...
const dealt = (dom: string[], k: number) =>
  Array.from({ length: k }, (_, j) => dom.filter((_, i) => i % k === j));

it("splits the DOM files by count, at most one process per worker", () => {
  const processes = (count: number, workers: number) =>
    plan(domFiles(count), workers).length;
  expect(processes(1, 8)).toBe(1);
  expect(processes(PER, 8)).toBe(1);
  expect(processes(PER + 1, 8)).toBe(2);
  expect(processes(4 * PER + 1, 8)).toBe(5);
  expect(processes(10 * PER, 8)).toBe(8);
  expect(processes(10 * PER, 2)).toBe(2);
  expect(processes(10 * PER, 1)).toBe(1);
});

it("deals the DOM files round-robin, each to exactly one process", () => {
  const three = domFiles(2 * PER + 1);
  expect(plan(three, 8)).toStrictEqual(dealt(three, 3));
  // Capped by the workers, the processes grow instead.
  const two = domFiles(3 * PER);
  expect(plan(two, 2)).toStrictEqual(dealt(two, 2));
});

it("plans the DOM processes first, then the docs group, then every other file alone", () => {
  const dom = domFiles(PER + 1);
  // Other files sort before, between and after the DOM files, so a deal
  // that counted every file, not only the DOM files, gives other processes.
  const rest = [
    "a/x.test.ts",
    "companion/a.test.ts",
    "ui/f0001_test.tsx",
    "z.test.ts",
  ];
  expect(plan([...dom, ...DOCS_BUILD_FILES, ...rest].sort(), 8)).toStrictEqual([
    ...dealt(dom, 2),
    DOCS_BUILD_FILES,
    ...rest.map((file) => [file]),
  ]);
});

// Half in server/ and half in server/test-support/, sorted.
const sharedFiles = (count: number) =>
  Array.from(
    { length: count },
    (_, i) =>
      `server/${i % 2 ? "test-support/" : ""}s${String(i).padStart(4, "0")}.test.ts`,
  ).sort();
// The process of each file.
const mates = (processes: string[][]) =>
  new Map(
    processes.flatMap((files) => files.map((file) => [file, files] as const)),
  );

it("puts each file directly in server/ or server/test-support/ in the process its own path hashes to, sorted", () => {
  const files = sharedFiles(200);
  const processes = plan([...files].reverse(), 8);
  // The enabling condition: the files spread over most processes, with files
  // of both folders in some.
  expect(processes.length).toBeGreaterThan(SHARED_AREAS[0]!.processes / 2);
  expect(
    processes.some(
      (group) => new Set(group.map((file) => dirname(file))).size === 2,
    ),
  ).toBe(true);
  expect(processes.flat().sort()).toEqual(files);
  for (const group of processes) {
    expect(group).toEqual([...group].sort());
    expect(new Set(group.map(sharedProcessOf)).size).toBe(1);
  }
  expect(
    new Set(processes.map((group) => sharedProcessOf(group[0]!))).size,
  ).toBe(processes.length);
});

it("keeps every other file's process mates when a shared file comes or goes", () => {
  // 96 files: one more or one fewer changes the file count over 8, so a
  // process count taken from the file count would move files too.
  const before = sharedFiles(96);
  const was = mates(plan(before, 8));
  const changes: ({ add: string } | { remove: string })[] = [
    // A new file that sorts first, one in the middle and one last: a place
    // taken from the file's position in the list moves the files after it.
    { add: "server/a.test.ts" },
    { add: "server/test-support/a.test.ts" },
    { add: "server/test-support/z.test.ts" },
    { remove: before[0]! },
    { remove: before[47]! },
  ];
  let joined = 0;
  for (const change of changes) {
    const after =
      "add" in change
        ? [...before, change.add].sort()
        : before.filter((file) => file !== change.remove);
    const now = mates(plan(after, 8));
    const moved = "add" in change ? change.add : change.remove;
    for (const file of before) {
      if (file === moved) continue;
      expect(
        now.get(file)!.filter((mate) => mate !== moved),
        file,
      ).toEqual(was.get(file)!.filter((mate) => mate !== moved));
    }
    if ("add" in change && now.get(change.add)!.length > 1) joined++;
  }
  // The enabling condition: a new file joined a process of earlier files.
  expect(joined).toBeGreaterThan(0);
});

// 60 files per area, at more than one depth, with both extensions in ui/.
const areaFiles = (area: string, name: (i: number) => string) =>
  [area, Array.from({ length: 60 }, (_, i) => name(i)).sort()] as const;
const pad = (i: number) => String(i).padStart(4, "0");
const AREAS = [
  areaFiles("server/", (i) => `server/s${pad(i)}.test.ts`),
  areaFiles(
    "server/test-support/",
    (i) => `server/test-support/s${pad(i)}.test.ts`,
  ),
  areaFiles("deeper server/", (i) =>
    i % 3 === 0
      ? `server/policy/s${pad(i)}.test.ts`
      : i % 3 === 1
        ? `server/backends/codex/s${pad(i)}.test.ts`
        : `server/test-support/x/s${pad(i)}.test.ts`,
  ),
  areaFiles(
    "ui/",
    (i) =>
      `ui/${i % 2 ? "log-view/" : ""}s${pad(i)}.test.ts${i % 4 < 2 ? "x" : ""}`,
  ),
  areaFiles(
    "shared/",
    (i) => `shared/${i % 2 ? "i18n/" : ""}s${pad(i)}.test.ts`,
  ),
  areaFiles(
    "formal/",
    (i) => `formal/${i % 2 ? "a/b/" : "a/"}s${pad(i)}.test.ts`,
  ),
];

it("shares processes among the files of each area, and never between areas", () => {
  const dom = [
    "server/backends/v.dom.test.tsx",
    "ui/log-view/w.dom.test.tsx",
    "ui/x.dom.test.ts",
    "ui/y.dom.test.tsx",
  ];
  const all = [...AREAS.flatMap(([, files]) => files), ...dom].sort();
  const processes = plan(all, 8);
  // Each file runs once.
  expect(processes.flat().sort()).toEqual(all);
  // The DOM files of an area stay in the DOM process.
  expect(processes[0]).toEqual(dom);

  // The files directly in server/ and server/test-support/ are one area.
  const areaOf = new Map(
    AREAS.flatMap(([area, files]) =>
      files.map(
        (file) =>
          [file, area === "server/test-support/" ? "server/" : area] as const,
      ),
    ),
  );
  for (const group of processes.slice(1))
    expect(new Set(group.map((file) => areaOf.get(file))).size).toBe(1);

  // A file that its area's pattern misses (an extension, a depth) runs alone.
  // The direct server/ files have so many processes that one can be alone.
  for (const [area, files] of AREAS.slice(2))
    expect(
      plan([...files], 8).filter((group) => group.length === 1),
      `${area} files alone`,
    ).toEqual([]);
});

it("plans the files of one area the same with and without the other areas", () => {
  const together = mates(
    plan(
      AREAS.flatMap(([, files]) => files),
      8,
    ),
  );
  const direct = [...AREAS[0]![1], ...AREAS[1]![1]];
  for (const files of [direct, ...AREAS.slice(2).map(([, files]) => files)]) {
    const apart = mates(plan([...files], 8));
    for (const file of files)
      expect(together.get(file), file).toEqual(apart.get(file)!);
  }
});

it("plans the shared processes after the docs group and before the files alone", () => {
  const dom = domFiles(2);
  const shared = sharedFiles(3);
  const alone = ["control-plane/a.test.ts", "scripts/a.test.ts"];
  const processes = plan(
    [...dom, ...DOCS_BUILD_FILES, ...shared, ...alone].sort(),
    8,
  );
  const kind = (files: string[]): string =>
    files[0]!.endsWith(".dom.test.tsx")
      ? "dom"
      : files[0] === DOCS_BUILD_FILES[0]
        ? "docs"
        : shared.includes(files[0]!)
          ? "shared"
          : "alone";
  const sharedProcesses = new Set(shared.map(sharedProcessOf)).size;
  expect(processes.map(kind)).toEqual([
    "dom",
    "docs",
    ...Array<string>(sharedProcesses).fill("shared"),
    "alone",
    "alone",
  ]);
});

it("runs an excluded shared file alone, and names a reason for each", () => {
  for (const [file, reason] of Object.entries(SHARED_EXCLUDED)) {
    // An entry for a file that shares no process has no effect.
    expect(sharedProcessOf(file), `${file} is in an area`).toBeDefined();
    // A renamed file would lose its entry and go back to a shared process.
    expect(existsSync(file), `${file} exists`).toBe(true);
    expect(reason.trim()).not.toBe("");
  }
  // A file whose process has other files: excluded, it leaves them.
  const files = sharedFiles(96);
  const excluded = files.find(
    (file) =>
      files.filter((mate) => sharedProcessOf(mate) === sharedProcessOf(file))
        .length > 1,
  )!;
  expect(plan(files, 8)).not.toContainEqual([excluded]);
  SHARED_EXCLUDED[excluded] = "a leak seen in a shared process";
  try {
    const processes = plan(files, 8);
    expect(processes).toContainEqual([excluded]);
    expect(processes.flat().sort()).toEqual(files);
  } finally {
    delete SHARED_EXCLUDED[excluded];
  }
});

it("orders the processes by the summed bytes of their files, largest first", () => {
  const size: Record<string, number> = {
    "a.test.ts": 10,
    "b.test.ts": 10,
    "c.test.ts": 10,
    "big.test.ts": 25,
    "huge.test.ts": 100,
  };
  const bytes = (file: string) => size[file];
  const group = ["a.test.ts", "b.test.ts", "c.test.ts"];
  // Three small files outweigh one larger file: the sum, not the largest file.
  expect(byCost([["big.test.ts"], group], bytes)).toEqual([
    group,
    ["big.test.ts"],
  ]);
  // One file outweighs three small ones: bytes, not the count of files.
  expect(byCost([group, ["huge.test.ts"]], bytes)).toEqual([
    ["huge.test.ts"],
    group,
  ]);
  // Every process takes its place, not only the largest.
  const cost = (n: number) => [`${n}.test.ts`];
  expect(
    byCost([cost(1), cost(4), cost(2), cost(5), cost(3)], (file) =>
      Number.parseInt(file),
    ),
  ).toEqual([cost(5), cost(4), cost(3), cost(2), cost(1)]);
});

it("keeps the input order of processes with the same bytes", () => {
  const processes = [
    ["m.test.ts"],
    ["x.test.ts"],
    ["b.test.ts"],
    ["q.test.ts"],
  ];
  const bytes = (file: string) => (file === "x.test.ts" ? 50 : 7);
  expect(byCost(processes, bytes)).toEqual([
    ["x.test.ts"],
    ["m.test.ts"],
    ["b.test.ts"],
    ["q.test.ts"],
  ]);
});

it("starts no DOM process when there are no DOM files", () => {
  const rest = ["scripts/a.test.ts", "scripts/b.test.ts", "z.test.ts"];
  expect(plan(rest, 8)).toStrictEqual(rest.map((file) => [file]));
  expect(plan([], 8)).toStrictEqual([]);
});

it("runs the files that rebuild site/docs in one process", () => {
  const rest = ["ui/a.test.tsx"];
  expect(plan([...DOCS_BUILD_FILES, ...rest].sort(), 8)).toEqual([
    DOCS_BUILD_FILES,
    ...rest.map((file) => [file]),
  ]);
});

it("lists every test file that rebuilds site/docs", () => {
  // Built from parts so this file does not match itself.
  const needle = ["main", "as", "buildDocs"].join(" ");
  const builders = testFiles(".").filter((file) =>
    readFileSync(file, "utf8").includes(needle),
  );
  expect(builders.sort()).toEqual([...DOCS_BUILD_FILES].sort());
});

const [WAIT_A, WAIT_B, WAIT_C] = Object.keys(WAITING_FILES);

it("gives a waiting place only threads that the half for tests leaves free, two at most", () => {
  const all = [1, 2, 4, 8, 16, 17, 18, 20, 28, 1_000];
  expect(all.map((threads) => [threads, waitingPlaces(threads)])).toEqual([
    [1, 0],
    [2, 0],
    [4, 0],
    [8, 0],
    [16, 0],
    [17, 0],
    [18, 1],
    [20, 2],
    [28, 2],
    [1_000, 2],
  ]);
});

it("each waiting file is there, names its reason and runs alone", () => {
  const files = testFiles(".");
  const alone = new Set(
    plan(files, MAX_WORKERS)
      .filter((process) => process.length === 1)
      .flat(),
  );
  const rows = Object.entries(WAITING_FILES);
  expect(rows.length).toBeGreaterThan(0);
  expect(
    rows
      .filter(
        ([file, reason]) =>
          !files.includes(file) ||
          !alone.has(file) ||
          reason.trim() === "" ||
          file in SHARED_EXCLUDED,
      )
      .map(([file]) => file),
  ).toEqual([]);
});

// Every order in which the places can ask: a place that never gets a turn, or
// that asks after the queue is empty, must not lose or repeat a process.
it("runs each test file of the repository exactly once, at any number of threads", () => {
  const files = testFiles(".");
  for (const threads of [1, 4, 16, 28]) {
    const workers = workerCount(threads);
    const places = waitingPlaces(threads);
    const queue = plan(files, workers);
    const worker = Array<"worker">(workers).fill("worker");
    const waiting = Array<"waiting">(places).fill("waiting");
    const orders: ("worker" | "waiting")[][] = [
      worker,
      [...worker, ...waiting],
      [...waiting, ...worker],
      // The waiting places take all they can before the first worker asks.
      [...Array.from({ length: queue.length }, () => waiting).flat(), "worker"],
    ];
    for (const [order, takers] of orders.entries()) {
      const take = deal(queue, places);
      const taken: string[][] = [];
      const byWaiting: string[] = [];
      let idle = false;
      while (!idle) {
        idle = true;
        for (const taker of takers) {
          const process = take(taker);
          if (process === undefined) continue;
          idle = false;
          taken.push(process);
          if (taker === "waiting") byWaiting.push(...process);
        }
      }
      const ctx = { threads, order };
      expect({ ...ctx, ran: taken.flat().sort() }).toEqual({
        ...ctx,
        ran: [...files].sort(),
      });
      expect({ ...ctx, n: taken.length }).toEqual({ ...ctx, n: queue.length });
      expect({
        ...ctx,
        others: byWaiting.filter((file) => !(file in WAITING_FILES)),
        some: byWaiting.length > 0,
      }).toEqual({ ...ctx, others: [], some: takers.includes("waiting") });
    }
  }
});

it("a worker takes the waiting files last, and in queue order when there is no waiting place", () => {
  const a = ["a.test.ts", "b.test.ts"];
  const c = ["c.test.ts"];
  const queue = [[WAIT_A], a, [WAIT_B], c, [WAIT_C]];
  const drain = (take: ReturnType<typeof deal>) => {
    const out: string[][] = [];
    for (let next = take("worker"); next; next = take("worker")) out.push(next);
    return out;
  };
  expect(drain(deal(queue, 0))).toEqual(queue);
  const take = deal(queue, 2);
  expect(take("waiting")).toEqual([WAIT_A]);
  expect(drain(take)).toEqual([a, c, [WAIT_B], [WAIT_C]]);
  expect(take("waiting")).toBeUndefined();
});

it("warns about a waiting file over the CPU limit, and about no other", () => {
  const counts = { pass: 1, skip: 0, todo: 0, fail: 0, tests: 1, files: 1 };
  const result = (file: string, cpuSeconds?: number) => ({
    files: [file],
    exitCode: 0,
    seconds: 10,
    cpuSeconds,
    counts,
  });
  const at = WAITING_CPU_LIMIT * 10;
  expect(
    waitingCpuLines([
      result(WAIT_A, at),
      result(WAIT_B),
      result("a.test.ts", 90),
    ]),
  ).toEqual([]);
  const lines = waitingCpuLines([
    result(WAIT_A, 1),
    result(WAIT_B, at + 0.5),
    result(WAIT_C, 90),
  ]);
  expect(lines.map((line) => line.startsWith("⚠"))).toEqual([true, true]);
  expect(lines[0]).toContain(WAIT_B);
  expect(lines[1]).toContain(WAIT_C);
});

// The burner's work is in children that it waits for, a fixed amount of it in
// three at once, so a loaded box does not bring its share under the limit.
it("measures the CPU of a waiting file with its children, and prints the warning", async () => {
  const root = scratch();
  const file = (path: string, body: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(
      join(root, path),
      `import { test } from "bun:test";\ntest("t", async () => {\n${body}\n}, 60_000);\n`,
    );
  };
  const spin = "i=0; while [ $i -lt 500000 ]; do i=$((i+1)); done";
  file(
    WAIT_A,
    `await Bun.spawn(["sh", "-c", ${JSON.stringify(`(${spin}) & (${spin}) & (${spin}) & wait`)}]).exited;`,
  );
  file(WAIT_B, "await Bun.sleep(1_500);");
  const { code, counts, out } = await runner(root);
  expect(code, out).toBe(0);
  expect(counts).toMatchObject({ pass: 2, files: 2 });
  const warned = out.split("\n").filter((line) => line.startsWith("⚠"));
  expect(warned).toHaveLength(1);
  expect(warned[0]).toContain(WAIT_A);
}, 60_000);
