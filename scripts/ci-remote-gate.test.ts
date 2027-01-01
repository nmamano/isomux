// scripts/ci-remote.sh --gate: the local half, the tests it sends, and a
// lost connection.

import { afterEach, describe, expect, it } from "bun:test";
import { spawnSync } from "child_process";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { type Manifest, record } from "../formal/sources.ts";
import {
  REMOTE_ROOT,
  TARGET,
  removeDirs,
  git,
  read,
  type Local,
  RETRY_NOW,
  local,
  attempts,
  FORMAL,
  gateCommit,
  linkFormal,
  afterRemote,
  expectFrame,
} from "./ci-remote-fixture.ts";

afterEach(removeDirs);

type GateRun = {
  sha: string;
  id: string;
  web: boolean;
  shell: boolean;
  /** The commit that the diff starts from; undefined with no main. */
  base: string | undefined;
  /** Seconds, or undefined when the local half leaves the default. */
  wait: number | undefined;
  controlPlane: string[];
  lint: string[];
  tests: string[];
};

/**
 * What the remote half got from one logged ssh command. A shell splits the
 * line, as the remote's does, so a path that lost its quotes shows.
 */
function gateRun(line: string | undefined): GateRun {
  const split = spawnSync("bash", ["-c", `printf '%s\\0' ${line ?? ""}`], {
    encoding: "utf8",
  });
  const words = split.stdout.split("\0").slice(0, -1);
  expect(words.slice(0, 4), line).toEqual([
    "bash",
    "-s",
    "--",
    "--remote-gate",
  ]);
  const run: GateRun = {
    sha: words[4]!,
    id: words[5]!,
    web: false,
    shell: false,
    base: undefined,
    wait: undefined,
    controlPlane: [],
    lint: [],
    tests: [],
  };
  let i = 6;
  for (; i < words.length && words[i] !== "--"; i++) {
    const flag = words[i];
    if (flag === "--web") run.web = true;
    else if (flag === "--shell") run.shell = true;
    else if (flag === "--base") run.base = words[++i]!;
    else if (flag === "--wait") run.wait = Number(words[++i]);
    else if (flag === "--cp") run.controlPlane.push(words[++i]!);
    else if (flag === "--lint") run.lint.push(words[++i]!);
    else throw new Error(`unknown flag ${flag} in: ${line}`);
  }
  run.tests = words.slice(i + 1);
  for (const list of [run.controlPlane, run.lint, run.tests]) list.sort();
  return run;
}

describe("ci-remote --gate, the local half", () => {
  it("runs the gate for HEAD on the target and keeps no local file", () => {
    const f = local(0);
    const head = gateCommit(f);
    const r = f.run(["--gate", "server/a.test.ts"], {
      target: TARGET,
      merge: true,
    });
    expectFrame(r, head, 0);
    expect(r.out).toContain("remote output");
    const runs = f.remoteRuns();
    expect(runs).toHaveLength(1);
    expect(gateRun(runs[0])).toMatchObject({
      sha: head,
      web: false,
      controlPlane: [],
      lint: [],
      tests: ["server/a.test.ts"],
    });
    const bare = join(f.home, REMOTE_ROOT, "repo.git");
    expect(git(bare, "cat-file", "-t", head)).toBe("commit");
    expect(f.bunCalls()).toEqual([]);
    // The caller redirects the output; the script writes no log of its own.
    expect(f.logs()).toEqual([]);
  });

  it("sends no test arguments when it is given none", () => {
    const f = local(0);
    const head = gateCommit(f);
    const r = f.run(["--gate"], { target: TARGET, merge: true });
    expectFrame(r, head, 0);
    expect(gateRun(f.remoteRuns()[0])).toMatchObject({
      sha: head,
      web: false,
      shell: false,
      controlPlane: [],
      lint: [],
      tests: [],
    });
  });

  it.each([
    ["red", 1, 1],
    ["no verdict", 3, 3],
    ["wait with no slot", 4, 3],
  ])(
    "relays a remote %s and never runs anything here",
    (_, remoteCode, expected) => {
      const f = local(remoteCode, 0);
      const head = gateCommit(f);
      const r = f.run(["--gate", "server/a.test.ts"], {
        target: TARGET,
        merge: true,
      });
      expectFrame(r, head, expected);
      expect(f.remoteRuns()).toHaveLength(1);
      expect(f.bunCalls()).toEqual([]);
      expect(f.logs()).toEqual([]);
    },
  );

  it("gives no verdict, and runs nothing here, when the remote is unreachable", () => {
    const f = local(0, 0);
    const head = gateCommit(f);
    writeFileSync(join(f.dir, "unreachable"), "");
    const r = f.run(["--gate", "server/a.test.ts"], {
      target: TARGET,
      merge: true,
    });
    expectFrame(r, head, 3);
    expect(f.remoteRuns()).toEqual([]);
    expect(f.bunCalls()).toEqual([]);
  });

  it("gives no verdict, and runs nothing here, with no target", () => {
    const f = local(0, 0);
    const head = gateCommit(f);
    const r = f.run(["--gate", "server/a.test.ts"], { merge: true });
    expectFrame(r, head, 3);
    expect(f.sshCalls()).toEqual([]);
    expect(f.bunCalls()).toEqual([]);
  });

  // Both boxes can be full: a gate that found no slot is worth a longer wait,
  // and a remote that cannot run it is not.
  it("advises a longer --wait only when the wait ended with no slot", () => {
    const advice = (code: number) => {
      const f = local(code);
      gateCommit(f);
      const r = f.run(["--gate"], { target: TARGET, merge: true });
      return r.out.trimEnd().split("\n").at(-2)!;
    };
    const [noSlot, noVerdict] = [advice(4), advice(3)];
    expect(noSlot).toContain("--wait");
    expect(noVerdict).not.toContain("--wait");
    expect(noVerdict).not.toBe("");
  });

  it.each([
    ["45", 2700],
    ["0", 0],
    ["120", 7200],
  ])("sends --wait %s as seconds", (minutes, seconds) => {
    const f = local(0);
    const head = gateCommit(f);
    const r = f.run(["--gate", "--wait", minutes, "server/a.test.ts"], {
      target: TARGET,
      merge: true,
    });
    expectFrame(r, head, 0);
    expect(gateRun(f.remoteRuns()[0])).toMatchObject({
      wait: seconds,
      tests: ["server/a.test.ts"],
    });
  });

  // Each case breaks one rule and names its offender. bun reads a bare
  // argument as a substring filter, and a control-plane test outside the
  // control-plane step has no Postgres.
  const refusals: [
    string,
    string[],
    string,
    "" | "dirty" | "untracked" | "library",
  ][] = [
    [
      "a tracked file differs from HEAD",
      ["server/a.test.ts"],
      "f.txt",
      "dirty",
    ],
    ["an argument holds control-plane/ and more", ["."], "control-plane/", ""],
    [
      "a control-plane argument holds no test",
      ["control-plane/lib"],
      "control-plane/lib",
      "library",
    ],
    ["--wait is over its limit", ["--wait", "121"], "121", ""],
    ["--wait is negative", ["--wait", "-1"], "-1", ""],
    ["--wait is no whole number", ["--wait", "1.5"], "1.5", ""],
    ["--wait is no number", ["--wait", "server/a.test.ts"], "--wait", ""],
    ["--wait has no value", ["--wait"], "--wait", ""],
    [
      "an argument is not a tracked path",
      ["store.test.ts"],
      "store.test.ts",
      "",
    ],
    [
      "an argument is untracked",
      ["server/new.test.ts"],
      "server/new.test.ts",
      "untracked",
    ],
    [
      "an argument is a flag",
      ["--timeout", "server/a.test.ts"],
      "--timeout",
      "",
    ],
  ];
  it.each(refusals)(
    "refuses, sending nothing, when %s",
    (_, args, offender, setup) => {
      const f = local(0, 0);
      if (setup === "library") {
        mkdirSync(join(f.repo, "control-plane", "lib"), { recursive: true });
        writeFileSync(join(f.repo, "control-plane", "lib", "x.ts"), "// x\n");
      }
      const head = gateCommit(f);
      if (setup === "dirty") writeFileSync(join(f.repo, "f.txt"), "edited\n");
      if (setup === "untracked")
        writeFileSync(join(f.repo, "server", "new.test.ts"), "// new\n");
      const r = f.run(["--gate", ...args], { target: TARGET, merge: true });
      expectFrame(r, head, 2);
      expect(r.out).toContain(offender);
      expect(f.sshCalls()).toEqual([]);
      expect(f.bunCalls()).toEqual([]);
    },
  );

  it("accepts a tracked directory with no control-plane file in it", () => {
    const f = local(0);
    const head = gateCommit(f);
    const r = f.run(["--gate", "server"], { target: TARGET, merge: true });
    expectFrame(r, head, 0);
    expect(f.remoteRuns()).toHaveLength(1);
  });
});

/**
 * main holds a module, a test of it, and a control-plane test of it; the
 * branch "lane" changes the module. Returns main's sha and the lane's HEAD.
 */
function laneCommit(f: Local): { base: string; head: string } {
  gateCommit(f);
  writeFileSync(join(f.repo, "server", "mod.ts"), "export const mod = 1;\n");
  writeFileSync(
    join(f.repo, "server", "mod.test.ts"),
    'import { mod } from "./mod.ts";\n',
  );
  writeFileSync(
    join(f.repo, "control-plane", "mod.test.ts"),
    'import { mod } from "../server/mod.ts";\n',
  );
  git(f.repo, "add", ".");
  git(f.repo, "commit", "-qm", "module");
  const base = git(f.repo, "rev-parse", "HEAD");
  git(f.repo, "checkout", "-qb", "lane");
  writeFileSync(join(f.repo, "server", "mod.ts"), "export const mod = 2;\n");
  git(f.repo, "commit", "-qam", "change the module");
  return { base, head: git(f.repo, "rev-parse", "HEAD") };
}

describe("ci-remote --gate, the tests the diff selects", () => {
  it("sends the selected tests with the given paths, once each", () => {
    const f = local(0);
    const { base, head } = laneCommit(f);
    const given = [
      "server/a.test.ts",
      "server/mod.test.ts",
      "control-plane/mod.test.ts",
    ];
    const r = f.run(["--gate", ...given], { target: TARGET, merge: true });
    expectFrame(r, head, 0);
    const runs = f.remoteRuns();
    expect(runs).toHaveLength(1);
    expect(gateRun(runs[0])).toMatchObject({
      sha: head,
      web: false,
      base,
      controlPlane: ["control-plane/mod.test.ts"],
      lint: ["server/mod.ts"],
      tests: ["server/a.test.ts", "server/mod.test.ts"],
    });
    // The log names the base it diffed against, and what it selected.
    expect(r.out).toContain(base);
    expect(r.out).toContain("control-plane/mod.test.ts");
  });

  it("sends the selected tests when it is given no paths", () => {
    const f = local(0);
    const { head } = laneCommit(f);
    const r = f.run(["--gate"], { target: TARGET, merge: true });
    expectFrame(r, head, 0);
    expect(gateRun(f.remoteRuns()[0]).tests).toEqual(["server/mod.test.ts"]);
  });

  // The control-plane step runs its DOM tests apart, so it gets files only.
  it.each([
    ["a file", "control-plane/mod.test.ts", ["control-plane/mod.test.ts"]],
    [
      "a folder",
      "./control-plane/",
      [
        "control-plane/mod.test.ts",
        "control-plane/store.test.ts",
        "control-plane/web/a b.dom.test.tsx",
      ],
    ],
  ])("sends the control-plane tests of %s it is given", (_, path, tests) => {
    const f = local(0);
    laneCommit(f);
    mkdirSync(join(f.repo, "control-plane", "web"));
    writeFileSync(
      join(f.repo, "control-plane", "web", "a b.dom.test.tsx"),
      "// dom\n",
    );
    writeFileSync(join(f.repo, "control-plane", "notes.ts"), "// notes\n");
    git(f.repo, "add", ".");
    git(f.repo, "commit", "-qm", "more control-plane files");
    // Nothing differs from main, so the diff adds no test of its own.
    git(f.repo, "branch", "-qf", "main", "HEAD");
    const head = git(f.repo, "rev-parse", "HEAD");
    const r = f.run(["--gate", path], { target: TARGET, merge: true });
    expectFrame(r, head, 0);
    expect(gateRun(f.remoteRuns()[0])).toMatchObject({
      controlPlane: tests,
      tests: [],
    });
  });

  // ssh sends its command as one argument, and Linux limits one to 128 KiB.
  describe("a diff with too many files for one ssh command", () => {
    // 135,000 bytes of paths, with few files: the checks here cost per file.
    const FOLDER = Array(14).fill("w".repeat(240));
    const COUNT = 40;
    const wide = (f: Local, ext: string) => {
      laneCommit(f);
      const dir = join(f.repo, "server", ...FOLDER);
      mkdirSync(dir, { recursive: true });
      for (let i = 0; i < COUNT; i++)
        writeFileSync(join(dir, `m${i}${ext}`), `// ${i}\n`);
      git(f.repo, "add", ".");
      git(f.repo, "commit", "-qm", "many files");
      return git(f.repo, "rev-parse", "HEAD");
    };

    it("asks for a lint of the whole repo", () => {
      const f = local(0);
      const head = wide(f, ".ts");
      const r = f.run(["--gate"], { target: TARGET, merge: true });
      expectFrame(r, head, 0);
      expect(gateRun(f.remoteRuns()[0])).toMatchObject({
        lint: ["."],
        tests: ["server/mod.test.ts"],
        controlPlane: ["control-plane/mod.test.ts"],
      });
    });

    it("refuses, sending nothing, when the tests alone are too many", () => {
      const f = local(0);
      const head = wide(f, ".test.ts");
      const r = f.run(["--gate"], { target: TARGET, merge: true });
      expectFrame(r, head, 2);
      expect(r.out).toMatch(/^✗/m);
      expect(f.sshCalls()).toEqual([]);
    });
  });

  it("asks the remote for ci:web when the diff changes control-plane/web", () => {
    const f = local(0);
    laneCommit(f);
    mkdirSync(join(f.repo, "control-plane", "web"));
    writeFileSync(
      join(f.repo, "control-plane", "web", "page.tsx"),
      "// page\n",
    );
    git(f.repo, "add", ".");
    git(f.repo, "commit", "-qm", "web page");
    const head = git(f.repo, "rev-parse", "HEAD");
    const r = f.run(["--gate"], { target: TARGET, merge: true });
    expectFrame(r, head, 0);
    // ci:web lints its whole package.
    expect(gateRun(f.remoteRuns()[0])).toMatchObject({
      sha: head,
      web: true,
      shell: false,
      lint: ["server/mod.ts"],
    });
  });

  it("asks the remote for ShellCheck when the diff changes a shell script", () => {
    const f = local(0);
    laneCommit(f);
    writeFileSync(join(f.repo, "scripts", "new.sh"), "exit 0\n");
    git(f.repo, "add", ".");
    git(f.repo, "commit", "-qm", "a script");
    const head = git(f.repo, "rev-parse", "HEAD");
    const r = f.run(["--gate"], { target: TARGET, merge: true });
    expectFrame(r, head, 0);
    expect(gateRun(f.remoteRuns()[0])).toMatchObject({
      sha: head,
      web: false,
      shell: true,
    });
  });

  it("runs the given paths only when there is no main to diff against", () => {
    const f = local(0);
    const { head } = laneCommit(f);
    git(f.repo, "branch", "-m", "main", "trunk");
    const r = f.run(["--gate", "server/a.test.ts"], {
      target: TARGET,
      merge: true,
    });
    expectFrame(r, head, 0);
    const sent = gateRun(f.remoteRuns()[0]);
    expect(sent.tests).toEqual(["server/a.test.ts"]);
    expect(sent.base).toBeUndefined();
  });

  // A selector that fails must not turn into a gate that tests less.
  it("refuses, sending nothing, when the selector fails", () => {
    const f = local(0);
    laneCommit(f);
    writeFileSync(
      join(f.repo, "scripts", "gate-tests.ts"),
      'throw new Error("selector-broke");\n',
    );
    git(f.repo, "commit", "-qam", "break the selector");
    const head = git(f.repo, "rev-parse", "HEAD");
    const r = f.run(["--gate", "server/a.test.ts"], {
      target: TARGET,
      merge: true,
    });
    expectFrame(r, head, 2);
    expect(r.out).toContain("selector-broke");
    expect(f.sshCalls()).toEqual([]);
  });
});

// The gate names the formal models that the diff leaves behind (the "since"
// command of formal/sources.ts), where a reader of the log looks: after the
// remote's output. It is a note, so the exit code stays the remote's.
describe("ci-remote --gate, the formal models the diff leaves behind", () => {
  const formalLines = (out: string) =>
    out.split("\n").filter((l) => l.startsWith("⚠ formal:"));
  /** The lane's check is <script>, or is missing. */
  function checkLane(f: Local, script: string | null): string {
    laneCommit(f);
    if (script === null) git(f.repo, "rm", "-q", FORMAL);
    else writeFileSync(join(f.repo, FORMAL), script);
    git(f.repo, "add", ".");
    git(f.repo, "commit", "-qm", "the check");
    return git(f.repo, "rev-parse", "HEAD");
  }

  // The real check, from the manifest in the commit to the line in the log.
  it("names the model and the function, and says when a model was not checked", async () => {
    const f = local(0);
    laneCommit(f);
    git(f.repo, "checkout", "-q", "main");
    linkFormal(f);
    const code = "export const mod = 1;\nexport const other = 1;\n";
    const manifest = await record(
      {
        sources: [
          { path: "server/listed.ts", symbols: { mod: "", other: "" } },
        ],
      } satisfies Manifest,
      () => code,
      f.repo,
    );
    writeFileSync(join(f.repo, "server", "listed.ts"), code);
    for (const model of ["good", "broken"]) {
      mkdirSync(join(f.repo, "formal", model));
      writeFileSync(
        join(f.repo, "formal", model, "sources.json"),
        JSON.stringify(manifest),
      );
    }
    git(f.repo, "add", ".");
    git(f.repo, "commit", "-qm", "models");
    git(f.repo, "checkout", "-qB", "lane");
    const gate = () => {
      git(f.repo, "add", ".");
      git(f.repo, "commit", "-qm", "lane");
      const r = f.run(["--gate"], { target: TARGET, merge: true });
      expectFrame(r, git(f.repo, "rev-parse", "HEAD"), 0);
      return afterRemote(r.out);
    };
    // No drift: no line at all.
    writeFileSync(join(f.repo, "server", "listed.ts"), `// why\n${code}`);
    expect(gate()).toEqual([]);

    writeFileSync(
      join(f.repo, "server", "listed.ts"),
      code.replace("mod = 1", "mod = 2"),
    );
    writeFileSync(join(f.repo, "formal", "broken", "sources.json"), "{");
    const notes = gate();
    expect(formalLines(notes.join("\n"))).toEqual(notes);
    expect(notes).toHaveLength(2);
    expect(notes[0]).toMatch(/\bbroken\b.*not checked/);
    expect(notes[1]).toMatch(/\bgood\b.*\bmod\b/);
    expect(notes[1]).not.toMatch(/\bother\b|not checked/);
  }, 20_000);

  // The same place for each answer, and no change of its code.
  it("prints the note once, last before the exit line, whatever the remote says", () => {
    const f = local(0);
    const head = checkLane(f, 'console.log("⚠ formal: probe");\n');
    writeFileSync(join(f.dir, "remote-queue"), "0|0|\n1|0|\n3|0|\n");
    const gate = (target: string | undefined, code: number) => {
      const r = f.run(["--gate"], { target, merge: true });
      expectFrame(r, head, code);
      expect(formalLines(r.out), r.out).toHaveLength(1);
      expect(r.out.trimEnd().split("\n").at(-2), r.out).toBe("⚠ formal: probe");
    };
    // With no target first: run() keeps the one it sets.
    gate(undefined, 3);
    expect(f.sshCalls()).toEqual([]);
    for (const code of [0, 1, 3]) gate(TARGET, code);
    expect(f.remoteRuns()).toHaveLength(3);
  }, 20_000);

  // No line must mean no drift, so a check that did not run says so. It is
  // still no red.
  it.each([
    ["throws", 'throw new Error("formal-broke");\n'],
    ["is missing", null],
  ])("says that nothing was checked when the check %s", (_, script) => {
    const f = local(0);
    const head = checkLane(f, script);
    const r = f.run(["--gate"], { target: TARGET, merge: true });
    expectFrame(r, head, 0);
    expect(f.remoteRuns(), r.out).toHaveLength(1);
    const notes = afterRemote(r.out);
    expect(notes, r.out).toHaveLength(1);
    expect(notes[0]).toMatch(/^⚠ formal:.*not checked/);
    // The cause is in the log.
    if (script !== null) expect(r.out).toContain("formal-broke");
  });

  it("says that nothing was checked when there is no main to diff against", () => {
    const f = local(0);
    const { head } = laneCommit(f);
    git(f.repo, "branch", "-m", "main", "trunk");
    const r = f.run(["--gate"], { target: TARGET, merge: true });
    expectFrame(r, head, 0);
    const notes = afterRemote(r.out);
    expect(notes, r.out).toHaveLength(1);
    expect(notes[0]).toMatch(/^⚠ formal:.*not checked/);
  });
});

// A remote-gate ssh that ends with 255 lost its connection: the gate waits for
// the remote to answer and runs once more, on the same commit. A remote 3, a
// first push that fails and a remote down from the start are never retried
// (the "relays a remote no verdict" and "remote is unreachable" tests above,
// and the "second push failure" tests in ci-remote.test.ts).
describe("ci-remote --gate, a lost connection", () => {
  const DROP = "client_loop: send disconnect: Broken pipe";
  // ssh calls that fail after the drop: the lost attempt's ref cleanup and
  // the first polls. A retry that does not wait for the box fails its push.
  const DOWN = 4;

  // A red: a retry whose status is not read again cannot relay it.
  it("waits for the remote, runs the gates once more and relays its red", () => {
    const verdict = 1;
    const f = local(verdict, 0, RETRY_NOW);
    const head = gateCommit(f);
    writeFileSync(join(f.dir, "remote-queue"), `255|0|${DROP}|${DOWN}\n`);
    const r = f.run(["--gate", "server/a.test.ts"], {
      target: TARGET,
      merge: true,
    });
    expectFrame(r, head, verdict);
    // The box was down for DOWN ssh calls after the drop, and is up again.
    expect(read(join(f.dir, "unreachable")).trim()).toBe("0");
    const runs = f.remoteRuns().map(gateRun);
    expect(runs).toHaveLength(2);
    // The same commit, flags and paths, with a new run id.
    expect(runs[0]).toMatchObject({ sha: head, tests: ["server/a.test.ts"] });
    expect({ ...runs[1], id: "" }).toEqual({ ...runs[0], id: "" });
    expect(runs[1]!.id).not.toBe(runs[0]!.id);
    expect(attempts(f)).toBe(2);
    // The log names the retry between the drop and the second run.
    const lines = r.out.split("\n");
    const drop = lines.indexOf(DROP);
    const second = lines.findLastIndex((l) => l.startsWith("remote output"));
    expect(drop, r.out).toBeGreaterThan(-1);
    expect(second, r.out).toBeGreaterThan(drop);
    expect(
      lines.slice(drop + 1, second).filter((l) => l.includes(TARGET)),
      r.out,
    ).not.toEqual([]);
    // Neither attempt's ref stays: the lost one's cleanup failed while
    // the box was down.
    const bare = join(f.home, REMOTE_ROOT, "repo.git");
    expect(git(bare, "for-each-ref", "refs/gate/")).toBe("");
    expect(f.bunCalls()).toEqual([]);
    expect(f.logs()).toEqual([]);
  });

  it.each([
    ["loses the connection again", `255|0|${DROP}`],
    ["gives no verdict", "3|0|"],
    ["finds no slot", "4|0|"],
  ])("gives no verdict, with no third run, when the retry %s", (_, retry) => {
    const f = local(0, 0, RETRY_NOW);
    const head = gateCommit(f);
    writeFileSync(join(f.dir, "remote-queue"), `255|0|${DROP}\n${retry}\n`);
    const r = f.run(["--gate", "server/a.test.ts"], {
      target: TARGET,
      merge: true,
    });
    expectFrame(r, head, 3);
    expect(f.remoteRuns()).toHaveLength(2);
    expect(f.bunCalls()).toEqual([]);
  });

  // The window is real seconds, so the poll count is a lower bound.
  it("gives no verdict when the remote does not answer within the window", () => {
    const f = local(0, 0, { for: 2, every: 1 });
    const head = gateCommit(f);
    writeFileSync(join(f.dir, "remote-queue"), `255|0|${DROP}|-\n`);
    const start = performance.now();
    const r = f.run(["--gate", "server/a.test.ts"], {
      target: TARGET,
      merge: true,
    });
    expectFrame(r, head, 3);
    expect(performance.now() - start).toBeGreaterThanOrEqual(1000);
    expect(f.remoteRuns()).toHaveLength(1);
    expect(attempts(f)).toBe(1);
    // After the drop: the ref cleanup and at least two polls, all refused.
    const calls = f.sshCalls();
    const drop = calls.findIndex((l) => l.includes("--remote-gate"));
    expect(calls.length - drop - 1, calls.join("\n")).toBeGreaterThanOrEqual(3);
    expect(f.bunCalls()).toEqual([]);
  }, 10_000);
});
