// The pure parts of the nightly re-run of the formal models (formal/nightly.ts):
// what to run, how a finished desktop job reads, what the next state is and
// which task it files.
import { describe, expect, it } from "bun:test";
import {
  collect,
  freeThreads,
  type Job,
  NIGHTLY,
  OPEN_TASK_TITLE,
  type NightlyState,
  parseJobResults,
  plan,
  type TaskKind,
  taskAction,
  taskTitle,
} from "./nightly.ts";

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 5, 9, 0, 0);

const job = (models: string[], startedAt = T0): Job => ({
  id: "20261205T090000Z-formal-nightly",
  sha: "b".repeat(40),
  models,
  startedAt,
});

describe("plan", () => {
  it("runs a model that was never green, whatever changed says", () => {
    const state: NightlyState = {
      lastGreen: { sudo: "a".repeat(40) },
      noVerdict: {},
    };
    expect(plan(state, () => false, "c".repeat(40), ["sudo", "turns"])).toEqual(
      ["turns"],
    );
  });

  it("runs a green model only when one of its inputs changed", () => {
    const state: NightlyState = {
      lastGreen: { sudo: "a".repeat(40), turns: "a".repeat(40) },
      noVerdict: {},
    };
    expect(
      plan(state, (m) => m === "turns", "c".repeat(40), ["sudo", "turns"]),
    ).toEqual(["turns"]);
    expect(plan(state, () => false, "c".repeat(40), ["sudo", "turns"])).toEqual(
      [],
    );
  });

  it("plans nothing while a job is not collected", () => {
    const state: NightlyState = {
      lastGreen: {},
      noVerdict: {},
      job: job(["sudo"]),
    };
    expect(plan(state, () => true, "c".repeat(40), ["sudo", "turns"])).toEqual(
      [],
    );
  });

  it("plans only the models it is given", () => {
    const state: NightlyState = { lastGreen: {}, noVerdict: {} };
    expect(plan(state, () => true, "c".repeat(40), ["turns"])).toEqual([
      "turns",
    ]);
  });
});

describe("parseJobResults", () => {
  const meta = "started=2026-12-05T09:00:00Z threads=8 mem=8G\n";

  it("reads an active unit as running, whatever the files say", () => {
    expect(
      parseJobResults(meta + "exit=0\n", { "results/sudo.exit": "0\n" }, true),
    ).toEqual({
      kind: "running",
    });
  });

  it("reads a stopped unit with no exit line as lost", () => {
    expect(
      parseJobResults(meta, { "results/sudo.exit": "0\n" }, false),
    ).toEqual({ kind: "lost" });
  });

  it("reads each model's exit code: 0 green, 124 no verdict, any other red", () => {
    expect(
      parseJobResults(
        meta + "exit=1\n",
        {
          "results/sudo.exit": "0\n",
          "results/turns.exit": "1",
          "results/update.exit": "124\n",
          "results/authority-bend.exit": "137\n",
          log: "x",
        },
        false,
      ),
    ).toEqual({
      kind: "done",
      results: {
        sudo: "green",
        turns: "red",
        update: "noverdict",
        "authority-bend": "red",
      },
    });
  });
});

describe("collect", () => {
  const base = (j?: Job): NightlyState => ({
    lastGreen: { turns: "a".repeat(40) },
    noVerdict: {},
    ...(j ? { job: j } : {}),
  });

  it("does nothing without a job", () => {
    const state = base();
    expect(collect(state, { kind: "lost" }, T0)).toEqual({
      state,
      tasks: [],
      stopJob: false,
    });
  });

  it("records the job's sha for a green model and files a task for a red one", () => {
    const j = job(["sudo", "turns"]);
    const out = collect(
      base(j),
      { kind: "done", results: { sudo: "green", turns: "red" } },
      T0 + HOUR,
    );
    expect(out.state.job).toBeUndefined();
    expect(out.state.lastGreen.sudo).toBe(j.sha);
    // A red run keeps the last green sha, so the model is planned again.
    expect(out.state.lastGreen.turns).toBe("a".repeat(40));
    expect(out.tasks).toEqual([{ model: "turns", kind: "red" }]);
    expect(out.stopJob).toBe(false);
  });

  it("files a no-verdict task only on the second night in a row, and a green run resets the count", () => {
    const first = collect(
      base(job(["sudo"])),
      { kind: "done", results: { sudo: "noverdict" } },
      T0,
    );
    expect(first.tasks).toEqual([]);
    expect(first.state.lastGreen.sudo).toBeUndefined();

    const second = collect(
      { ...first.state, job: job(["sudo"]) },
      { kind: "done", results: { sudo: "noverdict" } },
      T0,
    );
    expect(second.tasks).toEqual([{ model: "sudo", kind: "noverdict" }]);

    const green = collect(
      { ...first.state, job: job(["sudo"]) },
      { kind: "done", results: { sudo: "green" } },
      T0,
    );
    const again = collect(
      { ...green.state, job: job(["sudo"]) },
      { kind: "done", results: { sudo: "noverdict" } },
      T0,
    );
    expect(again.tasks).toEqual([]);
  });

  it("counts a model of the job with no result file as a night without a verdict", () => {
    const first = collect(
      base(job(["sudo", "update"])),
      { kind: "done", results: { sudo: "green" } },
      T0,
    );
    expect(first.tasks).toEqual([]);
    const second = collect(
      { ...first.state, job: job(["update"]) },
      { kind: "done", results: {} },
      T0,
    );
    expect(second.tasks).toEqual([{ model: "update", kind: "noverdict" }]);
  });

  it("drops a lost job without a task and without counting a night", () => {
    const state: NightlyState = {
      lastGreen: { turns: "a".repeat(40) },
      noVerdict: { sudo: 1 },
      job: job(["sudo"]),
    };
    const out = collect(state, { kind: "lost" }, T0 + HOUR);
    expect(out).toEqual({
      state: { lastGreen: { turns: "a".repeat(40) }, noVerdict: { sudo: 1 } },
      tasks: [],
      stopJob: false,
    });
  });

  it("leaves a job that runs under 20 hours alone", () => {
    const state = base(job(["sudo"]));
    expect(collect(state, { kind: "running" }, T0 + 19 * HOUR)).toEqual({
      state,
      tasks: [],
      stopJob: false,
    });
  });

  it("stops a job that runs over 20 hours and counts a night without a verdict for each model", () => {
    const state: NightlyState = {
      lastGreen: {},
      noVerdict: { sudo: 1 },
      job: job(["sudo", "turns"]),
    };
    const out = collect(state, { kind: "running" }, T0 + 21 * HOUR);
    expect(out.stopJob).toBe(true);
    expect(out.state.job).toBeUndefined();
    expect(out.tasks).toEqual([{ model: "sudo", kind: "noverdict" }]);
  });
});

describe("task titles", () => {
  const kinds: TaskKind[] = ["red", "drift", "noverdict"];

  it("names the model and tells the three kinds apart", () => {
    const titles = kinds.map((k) => taskTitle("turns", k));
    expect(new Set(titles).size).toBe(3);
    for (const t of titles) expect(t).toContain("turns");
  });

  it("creates a task when none is open for the model and kind", () => {
    expect(taskAction([], "turns", "drift")).toEqual({ action: "create" });
    expect(
      taskAction(
        [{ id: "t1", title: taskTitle("turns", "red") }],
        "turns",
        "drift",
      ),
    ).toEqual({
      action: "create",
    });
  });

  it("appends to the open task, also after the curator put a tag in front of its title", () => {
    expect(
      taskAction(
        [{ id: "t1", title: taskTitle("turns", "drift") }],
        "turns",
        "drift",
      ),
    ).toEqual({
      action: "append",
      taskId: "t1",
    });
    expect(
      taskAction(
        [{ id: "t2", title: `[go | ready] ${taskTitle("turns", "drift")}` }],
        "turns",
        "drift",
      ),
    ).toEqual({ action: "append", taskId: "t2" });
  });

  it("does not take one model's task for a model whose name it starts with, or the other way", () => {
    for (const [open, asked] of [
      ["authority-bend", "authority"],
      ["authority", "authority-bend"],
    ]) {
      for (const k of kinds) {
        expect(
          taskAction([{ id: "t3", title: taskTitle(open, k) }], asked, k),
        ).toEqual({ action: "create" });
      }
    }
  });
});

describe("the board query", () => {
  it("finds every title the run files, the run-wide one included", () => {
    const kinds: TaskKind[] = ["red", "drift", "noverdict"];
    for (const model of ["turns", "authority-bend", NIGHTLY])
      for (const k of kinds)
        expect({
          model,
          k,
          found: taskTitle(model, k)
            .toLowerCase()
            .includes(OPEN_TASK_TITLE.toLowerCase()),
        }).toEqual({
          model,
          k,
          found: true,
        });
  });
});

describe("freeThreads", () => {
  const status = (budget: string, ramGb = 16) =>
    `win_cpu_pct=10\nwsl_free_ram_gb=${ramGb} of 24\njobs:\n  job-x.service active\n${budget}\n`;
  const meta = (threads: number) =>
    `started=2026-12-05T01:00:00Z threads=${threads} mem=8G`;

  it("is the budget less the threads of the running jobs", () => {
    expect(
      freeThreads(
        status("budget=max 12 threads. Nil may use the PC (screen unlocked)."),
        [],
      ),
    ).toBe(12);
    expect(
      freeThreads(
        status("budget=max 20 threads. Nil is away (screen locked)."),
        [meta(6), meta(4)],
      ),
    ).toBe(10);
  });

  it("counts a running job whose meta has no threads as a full job, and never goes below 0", () => {
    expect(freeThreads(status("budget=max 12 threads. x."), ["unknown"])).toBe(
      4,
    );
    expect(
      freeThreads(status("budget=max 12 threads. x."), [meta(8), meta(6)]),
    ).toBe(0);
  });

  it("is 0 when desktop-status says to wait or gives no budget", () => {
    expect(
      freeThreads(
        status("budget=WAIT: Windows CPU 75%. Wait, or ask Infra & Security."),
        [],
      ),
    ).toBe(0);
    expect(
      freeThreads(
        status("budget=UNKNOWN (Windows did not answer). Do not start a job."),
        [],
      ),
    ).toBe(0);
    expect(freeThreads("", [])).toBe(0);
  });

  it("is 0 when the job's 8 GB would take the WSL under its 6 GB floor", () => {
    const ok = status("budget=max 12 threads. x.", 14);
    expect(freeThreads(ok, [])).toBe(12);
    expect(freeThreads(status("budget=max 12 threads. x.", 13), [])).toBe(0);
    expect(
      freeThreads(
        status("budget=max 12 threads. x.").replace(/wsl_free_ram_gb=.*\n/, ""),
        [],
      ),
    ).toBe(0);
  });
});
