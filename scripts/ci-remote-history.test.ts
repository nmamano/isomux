// scripts/ci-remote.sh: the CI run history line each run appends.

import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import {
  HOOK,
  TARGET,
  SSH_DOWN,
  removeDirs,
  read,
  type Local,
  NO_RETRY,
  RETRY_NOW,
  local,
  keptLog,
  gateCommit,
} from "./ci-remote-fixture.ts";

afterEach(removeDirs);

// --- the CI run history (task bb1f152b) ----------------------------------

/** The run history lines of the fixture clone, parsed. */
function history(f: Local): Record<string, unknown>[] {
  return read(join(f.repo, ".git", "isomux-ci-history.jsonl"))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** A record line as ci.ts prints it, with the given total. */
const recordLine = (total: number) =>
  `ci record: ${JSON.stringify({ total, stages: [], failed: [], cases: [] })}`;

/**
 * Two fixtures differ in their run ids, commit shas and temp dirs: masked,
 * so two runs' output can be compared.
 */
const maskIds = (text: string) =>
  text
    .replace(/\d{8}T\d{6}Z-[0-9a-f]+/g, "<id>")
    .replace(/\b[0-9a-f]{40}\b/g, "<sha>")
    // The headroom line names commits by their first 8 hex digits.
    .replace(/\b[0-9a-f]{8}\b/g, "<sha8>")
    .replace(/isomux-ci-remote-[A-Za-z0-9]+/g, "<dir>");

describe("ci-remote, the run history", () => {
  it("writes one line for a remote green, with its record, and still deletes the log", () => {
    const f = local(0);
    writeFileSync(join(f.dir, "remote-queue"), `0|0|${recordLine(42)}\n`);
    const r = f.run([], { target: TARGET });
    expect(r.status, r.out).toBe(0);
    expect(f.logs()).toEqual([]);
    const lines = history(f);
    expect(lines, r.out).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      sha: f.shas[1],
      entry: "ci:remote",
      host: TARGET,
      exit: 0,
      verdict: "green",
      exact: true,
      retries: [],
      ci: { total: 42 },
    });
  });

  it("writes one line for a remote red and keeps the log", () => {
    const f = local(1);
    const r = f.run(["HEAD~1"], { target: TARGET });
    expect(r.status, r.out).toBe(1);
    keptLog(f, r.out, "isomux-ci");
    const lines = history(f);
    expect(lines, r.out).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      sha: f.shas[0],
      host: TARGET,
      exit: 1,
      verdict: "red",
      ci: null,
    });
    expect(lines[0]!.cause).not.toBe("");
  });

  it("records the causes of the tries before the last, and the last try's record only", () => {
    const f = local(0, 0, RETRY_NOW);
    // Try 1 prints a record, then its connection drops; try 2 is red with
    // no record.
    writeFileSync(
      join(f.dir, "remote-queue"),
      `255|0|${recordLine(1)}\n1|0|no summary here\n`,
    );
    const r = f.run([], { target: TARGET });
    expect(r.status, r.out).toBe(1);
    expect(f.remoteRuns()).toHaveLength(2);
    const lines = history(f);
    expect(lines, r.out).toHaveLength(1);
    expect(lines[0]).toMatchObject({ host: TARGET, verdict: "red", ci: null });
    expect(lines[0]!.retries).toHaveLength(1);
  });

  it("writes one line for the fallback run here, with the remote's cause", () => {
    const f = local(0, 0, NO_RETRY);
    writeFileSync(join(f.dir, "unreachable"), "");
    const r = f.run([], { target: TARGET });
    expect(r.status, r.out).toBe(0);
    expect(f.bunCalls()).toEqual([`run ci ${f.shas[1]}`]);
    expect(f.logs()).toEqual([]);
    const lines = history(f);
    expect(lines, r.out).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      sha: f.shas[1],
      host: "here",
      verdict: "green",
      exact: true,
    });
    const retries = lines[0]!.retries as string[];
    expect(retries).toHaveLength(1);
    expect(retries[0]).toContain(SSH_DOWN);
  });

  it("marks a fallback run for a pushed commit that is not HEAD as not exact", () => {
    const f = local(0, 1, NO_RETRY);
    writeFileSync(join(f.dir, "unreachable"), "");
    const [first] = f.shas;
    const r = f.run(["--pre-push"], {
      target: TARGET,
      stdin: `refs/heads/x ${first} refs/heads/x ${"0".repeat(40)}\n`,
    });
    expect(r.status, r.out).toBe(1);
    const lines = history(f);
    expect(lines, r.out).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      sha: first,
      entry: "pre-push",
      host: "here",
      verdict: "red",
      exact: false,
    });
  });

  it("writes one line per pushed commit from the hook", () => {
    const f = local(0);
    const [first, second] = f.shas;
    const r = f.run(["--pre-push"], {
      entry: HOOK,
      target: TARGET,
      stdin: `refs/heads/main ${second} refs/heads/main ${first}\nrefs/heads/x ${first} refs/heads/x ${first}\n`,
    });
    expect(r.status, r.out).toBe(0);
    const lines = history(f);
    expect(lines.map((l) => l.sha).sort()).toEqual([first, second].sort());
    for (const line of lines)
      expect(line).toMatchObject({ entry: "pre-push", verdict: "green" });
  });

  it("writes one line for a run here with no target, exact only for a clean tree", () => {
    const f = local(0, 1);
    const [first, second] = f.shas;
    const r = f.run(["--pre-push"], {
      entry: HOOK,
      os: "Linux",
      stdin: `refs/heads/main ${second} refs/heads/main ${first}\n`,
    });
    expect(r.status, r.out).toBe(1);
    expect(history(f)).toHaveLength(1);
    expect(history(f)[0]).toMatchObject({
      sha: second,
      entry: "pre-push",
      host: "here",
      verdict: "red",
      exact: true,
    });
    writeFileSync(join(f.repo, "f.txt"), "edited\n");
    const dirty = f.run([], {});
    expect(dirty.status, dirty.out).toBe(1);
    const lines = history(f);
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatchObject({
      sha: second,
      entry: "ci:remote",
      host: "here",
      exact: false,
    });
  });

  it("writes no line for a gate run", () => {
    const f = local(0);
    gateCommit(f);
    const r = f.run(["--gate", "server/a.test.ts"], {
      target: TARGET,
      merge: true,
    });
    expect(r.status, r.out).toBe(0);
    expect(existsSync(join(f.repo, ".git", "isomux-ci-history.jsonl"))).toBe(
      false,
    );
  });

  // Each branch of record_run's failure once, and each verdict once: neither
  // caller reads record_run's status.
  it.each([
    ["missing", 1],
    ["broken", 0],
  ] as const)(
    "keeps the exit code and the output when the history writer is %s (remote exit %i)",
    (kind, remoteCode) => {
      // A patched copy runs the writer next to itself, so it can be broken.
      const control = local(remoteCode, 0, NO_RETRY);
      const ok = control.run([], { target: TARGET });
      expect(history(control), ok.out).toHaveLength(1);

      const f = local(remoteCode, 0, NO_RETRY);
      const writer = join(f.dir, "ci-history.ts");
      if (kind === "missing") rmSync(writer);
      else
        writeFileSync(
          writer,
          'console.log("writer output");\nconsole.error("writer error");\nthrow new Error("boom");\n',
        );
      const r = f.run([], { target: TARGET });
      expect(r.status, r.out).toBe(remoteCode);
      expect(maskIds(r.stdout)).toBe(maskIds(ok.stdout));
      // One line says the history was not written, and nothing else.
      const extra = (s: string) => s.split("\n").filter(Boolean).length;
      expect(extra(r.stderr) - extra(ok.stderr), r.stderr).toBe(1);
      expect(history(f)).toEqual([]);
    },
  );
});
