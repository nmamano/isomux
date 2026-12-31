// The pure parts of the nightly re-run of the formal models (formal/nightly.ts):
// what to run, how a finished desktop job reads, what the next state is and
// which task it files.
import { describe, expect, it } from "bun:test";
import {
  collect,
  freeThreads,
  type Job,
  driftText,
  noVerdictText,
  OPEN_TASK_TITLE,
  type NightlyState,
  parseJobResults,
  plan,
  redText,
  staleText,
  TASK_KINDS,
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
  it("gives each kind one title that the board query finds", () => {
    expect(new Set(TASK_KINDS).size).toBe(TASK_KINDS.length);
    for (const k of TASK_KINDS)
      expect({
        k,
        found: taskTitle(k)
          .toLowerCase()
          .includes(OPEN_TASK_TITLE.toLowerCase()),
      }).toEqual({ k, found: true });
  });

  it("keeps the titles apart: no title contains another (the open task is matched by contains)", () => {
    for (const a of TASK_KINDS)
      for (const b of TASK_KINDS)
        if (a !== b)
          expect({
            a,
            b,
            contains: taskTitle(a).includes(taskTitle(b)),
          }).toEqual({ a, b, contains: false });
  });
});

describe("staleText", () => {
  const links = {
    model: "links",
    items: ["bug:a: text one", "bug:b: text two"],
  };
  const sudo = { model: "sudo", items: ["bug:a: text one"] };

  it("names each model with each of its texts", () => {
    const { body } = staleText([links, sudo], "2026-12-30");
    for (const line of [
      "- links: bug:a: text one",
      "- links: bug:b: text two",
      "- sudo: bug:a: text one",
    ])
      expect(body.split("\n")).toContain(line);
  });

  it("adds to the open task only what it does not say yet", () => {
    const { body } = staleText([links], "2026-12-30");
    expect(staleText([links], "2026-12-31").addition(body)).toBeUndefined();
    const lines = staleText([links, sudo], "2026-12-31")
      .addition(body)
      ?.split("\n")
      .filter((line) => line.startsWith("- "));
    expect(lines).toEqual(["- sudo: bug:a: text one"]);
  });
});

describe("taskAction", () => {
  it("creates the task when none is open, or only tasks of other kinds", () => {
    for (const k of TASK_KINDS) {
      expect(taskAction([], k)).toEqual({ action: "create" });
      const others = TASK_KINDS.filter((o) => o !== k).map((o) => ({
        id: o,
        title: `[go | ready] ${taskTitle(o)}`,
      }));
      expect({ k, action: taskAction(others, k) }).toEqual({
        k,
        action: { action: "create" },
      });
    }
  });

  it("appends to the open task of the kind, also after the curator put a tag in front of its title", () => {
    const open = TASK_KINDS.map((k, i) => ({
      id: `t${i}`,
      title: i % 2 ? taskTitle(k) : `[go | ready] ${taskTitle(k)}`,
    }));
    TASK_KINDS.forEach((k, i) =>
      expect({ k, action: taskAction(open, k) }).toEqual({
        k,
        action: { action: "append", taskId: `t${i}` },
      }),
    );
  });

  it("does not take an old per-model task for the night's task", () => {
    const old = [
      { id: "o1", title: "Formal model turns: the code it copies changed" },
      {
        id: "o2",
        title: "Formal model turns: the nightly check fails on main",
      },
      {
        id: "o3",
        title: "Formal model turns: the nightly check gives no verdict",
      },
    ];
    for (const k of TASK_KINDS)
      expect({ k, action: taskAction(old, k) }).toEqual({
        k,
        action: { action: "create" },
      });
  });
});

describe("driftText", () => {
  const ROUTE = "server/route-executor.ts executeRoute: changed";
  const GONE = "server/agent-manager.ts createSession: gone";
  const turns = {
    model: "turns",
    items: [ROUTE],
    read: "`git diff aaa..hhh -- server/route-executor.ts`",
  };
  const authority = {
    model: "authority",
    items: [ROUTE, GONE],
    read: "`git diff bbb..hhh -- server/route-executor.ts server/agent-manager.ts`",
  };
  const DATE = "2026-12-09";
  const lines = (text: string) => text.split("\n");
  // The lines that name this model's item.
  const said = (text: string, model: string, item: string) =>
    lines(text).filter((l) => l.includes(`${model}:`) && l.includes(item));

  it("lists every moved item of every model, model by model, with each model's read and the record step", () => {
    const { body } = driftText([turns, authority], DATE);
    expect(said(body, "turns", ROUTE).length).toBe(1);
    expect(said(body, "authority", ROUTE).length).toBe(1);
    expect(said(body, "authority", GONE).length).toBe(1);
    expect(body).toContain(turns.read);
    expect(body).toContain(authority.read);
    expect(body).toContain("formal/sources.ts record");
  });

  it("adds nothing to a task that already says every item", () => {
    const text = driftText([turns, authority], DATE);
    expect(text.addition(text.body)).toBeUndefined();
    const tagged = `Curator note.\n\n${text.body}\n\n2026-12-10: a member line`;
    expect(text.addition(tagged)).toBeUndefined();
  });

  it("adds a dated part with only the new items, also when another model already listed the same symbol", () => {
    const yesterday = driftText([turns], "2026-12-08").body;
    const add = driftText([turns, authority], DATE).addition(yesterday);
    expect(add).toBeDefined();
    expect(add!).toContain(DATE);
    // executeRoute is in the task for turns, not for authority: it is new.
    expect(said(add!, "authority", ROUTE).length).toBe(1);
    expect(said(add!, "authority", GONE).length).toBe(1);
    expect(said(add!, "turns", ROUTE)).toEqual([]);
    expect(add!).toContain(authority.read);
    expect(add!).not.toContain(turns.read);
  });

  it("adds an item whose kind changed (changed, then gone)", () => {
    const before = driftText([turns], "2026-12-08").body;
    const GONE_ROUTE = "server/route-executor.ts executeRoute: gone";
    const add = driftText([{ ...turns, items: [GONE_ROUTE] }], DATE).addition(
      before,
    );
    expect(add).toBeDefined();
    expect(said(add!, "turns", GONE_ROUTE).length).toBe(1);
  });

  it("adds nothing on the next night when the task holds the first body and the added part", () => {
    const first = driftText([turns], "2026-12-08").body;
    const both = driftText([turns, authority], DATE);
    const description = `${first}\n\n${both.addition(first)}`;
    expect(both.addition(description)).toBeUndefined();
  });
});

describe("redText", () => {
  const SHA = "c".repeat(40);
  const DATE = "2026-12-09";
  const entries = [
    {
      model: "turns",
      log: "~/jobs/j1/results/turns.log",
      fails: "FAIL turns-safety: invariant Inv violated",
    },
    { model: "sudo", log: "~/jobs/j1/results/sudo.log", fails: "" },
  ];

  it("names every red model with its log and its FAIL lines, and the sha", () => {
    const { body } = redText(entries, SHA, DATE);
    expect(body).toContain(SHA);
    for (const e of entries) expect(body).toContain(e.log);
    expect(body).toContain(entries[0].fails);
  });

  it("always adds a dated part that names every red model and the sha", () => {
    const text = redText(entries, SHA, DATE);
    const add = text.addition(text.body);
    expect(add).toBeDefined();
    expect(add!).toContain(DATE);
    expect(add!).toContain(SHA);
    for (const e of entries) expect(add!).toContain(e.log);
    expect(add!).toContain(entries[0].fails);
  });
});

describe("noVerdictText", () => {
  const SHA = "d".repeat(40);
  const DATE = "2026-12-09";
  const entries = [
    { model: "turns", nights: 3 },
    { model: "authority-bend", nights: 4 },
  ];
  // The lines that name the model (the date, sha and job id hold no 3 or 4).
  const lineOf = (text: string, model: string) =>
    text.split("\n").filter((l) => l.includes(model));

  it("names every model with its nights in a row, the job and the sha", () => {
    const { body } = noVerdictText(entries, "j7", SHA, DATE);
    expect(body).toContain("j7");
    expect(body).toContain(SHA);
    for (const e of entries) {
      const ls = lineOf(body, e.model);
      expect({
        model: e.model,
        nights: ls.some((l) => l.includes(String(e.nights))),
      }).toEqual({
        model: e.model,
        nights: true,
      });
    }
  });

  it("always adds a dated part that names every model", () => {
    const text = noVerdictText(entries, "j7", SHA, DATE);
    const add = text.addition(text.body);
    expect(add).toBeDefined();
    expect(add!).toContain(DATE);
    for (const e of entries) expect(add!).toContain(e.model);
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
