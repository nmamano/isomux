// Why the newest start failed (scripts/start-error.ts), from journal lines in
// the form that systemd 255 wrote for a unit that ran bun (`journalctl -o
// json`, recorded 2026-12-31). What Bun prints comes from a real run of a
// broken file in each case, so a Bun that reports in another form shows here.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newestStart } from "./start-error.ts";

const STARTED = "39f53479d3a045ac8e11786248231fbf";
const EXITED = "98e322203f7a4ed290d09fe03c09fe15";
const FAILED = "d9b373ed55a64feb8242e02dbe79a49c";
const STOPPED = "9d1aaa27d60140bd96365438aad20286";
const RESTART = "5eb03494b6584870a536b337290809b3";
const T0 = 1_798_700_000_000;

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "isomux-start-error-"));
  writeFileSync(join(dir, "ok.ts"), "export const here = 1;\n");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// The lines of bun for a file with this text, as the journal holds them: it
// drops empty lines.
function bunSays(name: string, text: string): string[] {
  const path = join(dir, `${name}.ts`);
  writeFileSync(path, text);
  const r = Bun.spawnSync([process.execPath, path], {
    env: { PATH: process.env.PATH ?? "", NO_COLOR: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(r.exitCode).not.toBe(0);
  return (r.stdout.toString() + r.stderr.toString())
    .split("\n")
    .filter((l) => l !== "");
}

type Line = Record<string, unknown>;
// A unit's journal, one method per line that systemd or the unit writes.
// `system`: a unit of the machine; else one of the user's manager, whose lines
// name the start in another field.
function journal(system = true) {
  const lines: Line[] = [];
  let at = T0;
  const add = (line: Line) => {
    at += 1000;
    lines.push({
      __REALTIME_TIMESTAMP: String(at * 1000),
      PRIORITY: "6",
      ...line,
    });
    return at;
  };
  const start = (id: string, main = 100) => {
    const inv = id.repeat(32).slice(0, 32);
    const manager = (message: string, messageId: string, more: Line = {}) =>
      add({
        MESSAGE: message,
        MESSAGE_ID: messageId,
        _PID: "1",
        SYSLOG_IDENTIFIER: "systemd",
        [system ? "INVOCATION_ID" : "USER_INVOCATION_ID"]: inv,
        ...more,
      });
    const self = {
      started: () => (manager("Started isomux.service.", STARTED), self),
      says: (messages: (string | number[])[], pid = main) => {
        for (const m of messages)
          add({
            MESSAGE: m,
            _PID: String(pid),
            SYSLOG_IDENTIFIER: "bun",
            _SYSTEMD_INVOCATION_ID: inv,
          });
        return self;
      },
      // Returns when it ended, epoch ms.
      exits: (code: "exited" | "killed", status: string) => {
        const ended = manager(
          `isomux.service: Main process exited, code=${code}, status=${status}`,
          EXITED,
          { EXIT_CODE: code, EXIT_STATUS: status, COMMAND: "ExecStart" },
        );
        manager("isomux.service: Failed with result 'exit-code'.", FAILED);
        return ended;
      },
      // systemd writes no exit line for a clean end.
      stopped: () => manager("Stopped isomux.service.", STOPPED),
      restarts: () =>
        manager("isomux.service: Scheduled restart job.", RESTART),
    };
    return self;
  };
  return {
    start,
    read: (drop = 0) =>
      newestStart(
        lines
          .slice(drop)
          .map((l) => JSON.stringify(l) + "\n")
          .join(""),
      ),
  };
}

describe("a start that failed", () => {
  const kinds: [string, () => string, string, RegExp | null][] = [
    [
      "a syntax error in a file it imports",
      () => {
        writeFileSync(
          join(dir, "cut.ts"),
          "export function f() {\n  return 1;\n",
        );
        return 'import { f } from "./cut.ts";\nf();\n';
      },
      "",
      /cut\.ts:\d+:\d+$/,
    ],
    [
      "a missing module",
      () => 'import { a } from "./gone.ts";\na();\n',
      "./gone.ts",
      null,
    ],
    [
      "a missing export",
      () => 'import { gone } from "./ok.ts";\ngone();\n',
      "gone",
      null,
    ],
    [
      "a throw at the top level",
      () => 'throw new Error("the port is taken");\n',
      "the port is taken",
      /thrown\.ts:1:\d+$/,
    ],
    [
      "an unhandled rejection",
      () => 'void Promise.reject(new Error("no database"));\n',
      "no database",
      /rejected\.ts:1:\d+$/,
    ],
  ];
  const names = ["syntax", "module", "export", "thrown", "rejected"];
  for (const [i, [name, text, holds, where]] of kinds.entries())
    it(`${name}: Bun's error line, and its place when Bun names one`, () => {
      const j = journal();
      const at = j
        .start("a")
        .started()
        .says(["Isomux starts"])
        .says(bunSays(names[i], text()))
        .exits("exited", "1");
      const r = j.read();
      expect(r).toMatchObject({ kind: "failed", at, cause: { at } });
      if (r.kind !== "failed" || !r.cause) throw new Error("no cause");
      // One line, the error itself: not the code frame, not Bun's version.
      expect(r.cause.error).toMatch(/error/i);
      expect(r.cause.error).toContain(holds);
      expect(r.cause.error).not.toContain("\n");
      expect(r.cause.error).not.toMatch(/^\d+ \||^Bun v/);
      if (where) expect(r.cause.where).toMatch(where);
    });

  it("names the newest start's error, not the one of an earlier start", () => {
    const j = journal();
    const first = j.start("a").started();
    first.says(bunSays("first", 'throw new Error("the first fault");\n'));
    first.exits("exited", "1");
    first.restarts();
    const second = j.start("b", 200).started();
    second.says(
      bunSays("second", 'throw new Error("the second fault");\n'),
      200,
    );
    const at = second.exits("exited", "1");
    second.restarts();
    const r = j.read();
    expect(r).toMatchObject({ kind: "failed", at });
    expect(r.kind === "failed" && r.cause?.error).toContain("the second fault");
  });

  it("an earlier start's error is not used for a newest start that shows none", () => {
    const j = journal();
    const first = j.start("a").started();
    first.says(bunSays("first", 'throw new Error("the first fault");\n'));
    first.exits("exited", "1");
    const second = j.start("b", 200).started().says(["Isomux starts"], 200);
    const at = second.exits("exited", "1");
    expect(j.read()).toEqual({ kind: "failed", at, cause: null });
  });

  it("a logged error is no cause, alone or before the real one", () => {
    const logged = ["Error: could not read a file, going on", "  at x.ts:1:1"];
    const alone = journal();
    const at = alone.start("a").started().says(logged).exits("exited", "1");
    expect(alone.read()).toEqual({ kind: "failed", at, cause: null });

    const before = journal();
    before
      .start("a")
      .started()
      .says(logged)
      .says(bunSays("real", 'throw new Error("the real fault");\n'))
      .exits("exited", "1");
    const r = before.read();
    expect(r.kind === "failed" && r.cause?.error).toContain("the real fault");
  });

  // An error that the office caught and logged looks like Bun's own report.
  const handled = 'console.error(new Error("handled, it goes on"));\n';
  const causeOf = (name: string, text: string) => {
    const j = journal();
    j.start("a").started().says(bunSays(name, text)).exits("exited", "1");
    const r = j.read();
    if (r.kind !== "failed") throw new Error(r.kind);
    return r.cause;
  };

  it("a caught error that the office logged is not named in place of the fatal one", () => {
    expect(
      causeOf("caught-module", `${handled}await import("./gone.ts");\n`)?.error,
    ).toContain("./gone.ts");
    const thrown = causeOf(
      "caught-thrown",
      `${handled}throw new Error("the real fault\\nerror: more of it");\n`,
    );
    expect(thrown?.error).toContain("the real fault");
    expect(thrown?.where).toMatch(/caught-thrown\.ts:2:\d+$/);
  });

  // Bun reports a thrown object with no error line.
  it("a fatal report with no error line has no clear error: nothing logged before it is named", () => {
    for (const [name, before] of [
      ["object-caught", handled],
      ["object-log", 'console.log("SETUP: reading the settings");\n'],
      ["object-flat", 'console.error("error: one line, no stack");\n'],
    ] as const)
      expect([name, causeOf(name, `${before}throw { code: 5 };\n`)]).toEqual([
        name,
        null,
      ]);
  });

  it("a line that an exit handler writes into the report does not hide the error", () => {
    const text =
      'process.on("exit", () => console.error("CLOSING: one moment"));\nthrow new Error("the real fault");\n';
    const lines = bunSays("exit-line", text);
    // Bun writes its version after it.
    expect(lines.indexOf("CLOSING: one moment")).toBeGreaterThan(0);
    expect(lines.indexOf("CLOSING: one moment")).toBeLessThan(lines.length - 1);
    expect(causeOf("exit-line", text)?.error).toContain("the real fault");
  });

  // Children write to the office's journal too (stderr "inherit").
  it("the report of a child that crashed is no cause", () => {
    const j = journal();
    const at = j
      .start("a")
      .started()
      .says(["Isomux starts"])
      .says(bunSays("child", 'throw new Error("the child broke");\n'), 101)
      .says(["The office goes on"])
      .exits("exited", "1");
    expect(j.read()).toEqual({ kind: "failed", at, cause: null });
  });

  it("a kill has no clear error", () => {
    const j = journal();
    const at = j
      .start("a")
      .started()
      .says(["Isomux starts"])
      .exits("killed", "9");
    expect(j.read()).toEqual({ kind: "failed", at, cause: null });
  });

  it("without its first lines: the error counts only when one process wrote", () => {
    const fault = bunSays("late", 'throw new Error("the late fault");\n');
    const one = journal();
    one.start("a").started().says(fault).exits("exited", "1");
    const r = one.read(1);
    expect(r.kind === "failed" && r.cause?.error).toContain("the late fault");

    const two = journal();
    const at = two
      .start("a")
      .started()
      .says(["Isomux starts"])
      .says(fault, 101)
      .says(["The office goes on"])
      .exits("exited", "1");
    // Cut after the office's first line: the child's lines come first now.
    expect(two.read(2)).toEqual({ kind: "failed", at, cause: null });
  });

  it("reads a user's unit, and lines that journalctl gives as bytes, without their control characters", () => {
    const j = journal(false);
    const bytes = (s: string) => [...Buffer.from(s)];
    j.start("a")
      .started()
      .says([
        bytes("\x1b[31merror: \x1b[0mthe\x07 colour fault"),
        bytes("\x1b[2m      at /srv/app.ts:3:4\x1b[0m"),
        "Bun v1.5.0 (Linux x64)",
      ])
      .exits("exited", "1");
    const r = j.read();
    if (r.kind !== "failed" || !r.cause) throw new Error("no cause");
    expect(r.cause.error).toContain("the colour fault");
    expect(r.cause.where).toBe("/srv/app.ts:3:4");
    // eslint-disable-next-line no-control-regex
    expect(r.cause.error + r.cause.where).not.toMatch(/[\x00-\x1f\x7f]/);
  });
});

describe("a newest start that did not fail", () => {
  it("still runs: it says so, and gives the start before only when that one failed with a clear error", () => {
    const j = journal();
    const first = j.start("a").started();
    first.says(bunSays("first", 'throw new Error("the first fault");\n'));
    const at = first.exits("exited", "1");
    j.start("b", 200).started().says(["Isomux starts"], 200);
    const r = j.read();
    expect(r).toMatchObject({ kind: "running", before: { at } });
    expect(r.kind === "running" && r.before?.error).toContain(
      "the first fault",
    );

    const clean = journal();
    clean.start("a").started().says(["Isomux starts"]).stopped();
    clean.start("b", 200).started().says(["Isomux starts"], 200);
    expect(clean.read()).toEqual({ kind: "running", before: null });
  });

  // systemd writes no exit line for these, only what follows.
  it("ended cleanly, by a stop or by itself: no error, also after an earlier failure", () => {
    for (const end of ["stopped", "restarts"] as const) {
      const j = journal();
      const first = j.start("a").started();
      first.says(bunSays("first", 'throw new Error("the first fault");\n'));
      first.exits("exited", "1");
      const second = j.start("b", 200).started().says(["Isomux starts"], 200);
      second[end]();
      expect([end, j.read()]).toEqual([end, { kind: "stopped" }]);
    }
  });

  it("lines with no start, or no JSON, hold no start", () => {
    for (const text of ["", "\n", "journal line\n", "{\n", "[]\nnull\n5\n"])
      expect([text, newestStart(text)]).toEqual([text, { kind: "none" }]);
  });
});
