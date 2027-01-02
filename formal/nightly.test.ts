// The pure parts of the nightly re-run of the formal models (formal/nightly.ts):
// what to run, how a finished desktop job reads, what the next state is and
// which task it files.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  attempts,
  collect,
  type Desktop,
  enoughRam,
  freeThreads,
  type Job,
  driftText,
  night,
  noVerdictText,
  OPEN_TASK_TITLE,
  type NightlyState,
  parseJobResults,
  plan,
  redText,
  refusal,
  staleText,
  startJob,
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

  // A stop can itself write a code such as 143 for the model that ran.
  it("reads an active unit as running and a unit gone with no exit line as lost, where only a green model has a verdict", () => {
    const files = { "results/sudo.exit": "0\n", "results/turns.exit": "143\n" };
    const results = { sudo: "green", turns: "noverdict" } as const;
    expect(parseJobResults(meta + "exit=0\n", files, true)).toEqual({
      kind: "running",
      results,
    });
    expect(parseJobResults(meta, files, false)).toEqual({
      kind: "lost",
      results,
    });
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
    expect(collect(state, { kind: "lost", results: {} }, T0)).toEqual({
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

  it("leaves a job that runs under 20 hours alone", () => {
    const state = base(job(["sudo"]));
    expect(
      collect(
        state,
        { kind: "running", results: { sudo: "green" } },
        T0 + 19 * HOUR,
      ),
    ).toEqual({ state, tasks: [], stopJob: false });
  });

  for (const [what, kind, hours, stopJob] of [
    ["stops a job that runs over 20 hours", "running", 21, true],
    ["drops a lost job", "lost", 1, false],
  ] as const)
    it(`${what}, keeps its green models and counts a night without a verdict for the others`, () => {
      const j = job(["sudo", "turns", "update", "usage"]);
      const out = collect(
        { lastGreen: {}, noVerdict: { sudo: 1, turns: 1, update: 1 }, job: j },
        { kind, results: { sudo: "green", turns: "noverdict" } },
        T0 + hours * HOUR,
      );
      expect(out).toEqual({
        state: {
          lastGreen: { sudo: j.sha },
          noVerdict: { sudo: 0, turns: 2, update: 2, usage: 1 },
        },
        tasks: [
          { model: "turns", kind: "noverdict" },
          { model: "update", kind: "noverdict" },
        ],
        stopJob,
      });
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

  it("does not look at the free RAM", () => {
    expect(freeThreads(status("budget=max 12 threads. x.", 1), [])).toBe(12);
  });
});

describe("enoughRam", () => {
  it("keeps 6 GB free with the job's memory taken, and is false without a RAM line", () => {
    const ram = (gb: number) => `wsl_free_ram_gb=${gb} of 24\nbudget=WAIT: x\n`;
    expect(enoughRam(ram(14), 8)).toBe(true);
    expect(enoughRam(ram(13), 8)).toBe(false);
    expect(enoughRam(ram(10), 4)).toBe(true);
    expect(enoughRam(ram(9), 4)).toBe(false);
    expect(enoughRam("budget=max 12 threads. x.\n", 4)).toBe(false);
  });
});

describe("attempts", () => {
  it("tries all models at the size of the largest, then leaves out those that need more", () => {
    expect(attempts(["turns", "sign-in", "provisioning", "usage"])).toEqual([
      { memGb: 8, models: ["turns", "sign-in", "provisioning", "usage"] },
      { memGb: 6, models: ["turns", "provisioning", "usage"] },
      { memGb: 4, models: ["turns", "usage"] },
    ]);
  });

  it("has no attempt without a model of its size", () => {
    expect(attempts(["sign-in", "turns"]).map((a) => a.memGb)).toEqual([8, 4]);
    expect(attempts(["sign-in"])).toEqual([{ memGb: 8, models: ["sign-in"] }]);
    expect(attempts(["server-code-chat"])).toEqual([
      { memGb: 4, models: ["server-code-chat"] },
    ]);
  });
});

// What desktop-run prints when it gives up.
const refused = (why: string) => ({
  status: 75,
  stdout: "",
  stderr: `desktop-run: waits (until 03:14:10): an older reason\ndesktop-run: NOT STARTED: ${why}\n`,
});

describe("refusal", () => {
  it("is desktop-run's last reason, on one line", () => {
    expect(refusal(75, refused("memory: 6G of 12G held").stderr)).toBe(
      "memory: 6G of 12G held",
    );
    const two = refusal(75, refused("first\nsecond").stderr);
    expect(two).toContain("first");
    expect(two).toContain("second");
    expect(two).not.toContain("\n");
  });

  it("is some text for exit 75 without a reason", () => {
    expect(refusal(75, "")).toBeTruthy();
  });

  it("is undefined for every other end: the job may have started", () => {
    const { stderr } = refused("x");
    for (const status of [0, 1, 64, 255, null])
      expect(refusal(status, stderr)).toBeUndefined();
  });
});

describe("startJob", () => {
  type Reply = ReturnType<Desktop["run"]>;
  const SHA = "c".repeat(40);
  const ID = "20270102T110000Z-isomux-formal-cccccccc";
  const started: Reply = {
    status: 0,
    stdout: `started job-${ID}\nfolder: ~/jobs/${ID} (log, cmd, meta)\n`,
    stderr: "",
  };
  const statusText = (ramGb: number, budget = "budget=max 20 threads. x.") =>
    `wsl_free_ram_gb=${ramGb} of 24\n${budget}\n`;

  // Each call of status() and run() takes the next entry; the last status
  // entry stays. A run() with no reply left fails the test.
  function desktop(
    replies: Reply[],
    { statuses = [statusText(20)], metas = [] as string[] } = {},
  ) {
    const steps: string[] = [];
    const runs: { wait?: string; threads: number; mem: string; cmd: string }[] =
      [];
    let reads = 0;
    const fake: Desktop = {
      status: () => statuses[Math.min(reads++, statuses.length - 1)],
      jobMetas: () => metas,
      copy() {
        steps.push("copy");
        return "/home/x/stage/formal/nightly-run.sh";
      },
      run(args) {
        steps.push("run");
        const rest = [...args];
        const wait = rest[0] === "--wait" ? rest.splice(0, 2)[1] : undefined;
        const [name, threads, mem, dashes, ...cmd] = rest;
        expect(name).toMatch(/^[a-z0-9-]{1,40}$/);
        expect(dashes).toBe("--");
        runs.push({ wait, threads: Number(threads), mem, cmd: cmd.join(" ") });
        const reply = replies.shift();
        if (!reply) throw new Error("one call of desktop-run too many");
        return reply;
      },
      dropCopy() {
        steps.push("drop");
      },
    };
    return { fake, steps, runs };
  }
  const cmd = (memGb: number, models: string) =>
    `env FORMAL_MEM_GB=${memGb} bash /home/x/stage/formal/nightly-run.sh ${models}`;

  it("starts all models at the largest size, with desktop-run's own wait", () => {
    const d = desktop([started]);
    expect(startJob(d.fake, ["turns", "sign-in"], SHA, T0)).toEqual({
      job: { id: ID, sha: SHA, models: ["turns", "sign-in"], startedAt: T0 },
      waiting: [],
    });
    expect(d.runs).toEqual([
      { wait: undefined, threads: 8, mem: "8G", cmd: cmd(8, "turns sign-in") },
    ]);
    expect(d.steps).toEqual(["copy", "run"]);
  });

  it("after a refusal starts the models that fit in less, without a second wait and on a new reading of the desktop", () => {
    const d = desktop([refused("memory: 6G of 12G held"), started], {
      statuses: [statusText(20), statusText(20, "budget=max 6 threads. x.")],
    });
    const out = startJob(d.fake, ["turns", "sign-in"], SHA, T0);
    expect(out.job?.models).toEqual(["turns"]);
    expect(out.waiting).toEqual(["sign-in"]);
    expect(out.reason).toBe("memory: 6G of 12G held");
    expect(d.runs).toEqual([
      { wait: undefined, threads: 8, mem: "8G", cmd: cmd(8, "turns sign-in") },
      { wait: "0", threads: 6, mem: "4G", cmd: cmd(4, "turns") },
    ]);
    // The job runs from the copy.
    expect(d.steps).toEqual(["copy", "run", "run"]);
  });

  it("gives the wait to the first call when the free RAM rules out the larger size", () => {
    const d = desktop([started], { statuses: [statusText(11)] });
    const out = startJob(d.fake, ["turns", "sign-in"], SHA, T0);
    expect(out.waiting).toEqual(["sign-in"]);
    expect(out.reason).toBeTruthy();
    expect(d.runs.map((r) => [r.wait, r.mem])).toEqual([[undefined, "4G"]]);
  });

  it("asks for 4 threads and leaves the decision to desktop-run when fewer look free", () => {
    for (const [budget, metas] of [
      ["budget=max 12 threads. x.", ["threads=6 mem=4G", "threads=4 mem=4G"]],
      ["budget=WAIT: Windows CPU 90%.", []],
    ] as [string, string[]][]) {
      const d = desktop([started], {
        statuses: [statusText(20, budget)],
        metas,
      });
      expect(startJob(d.fake, ["turns"], SHA, T0).job?.id).toBe(ID);
      expect(d.runs.map((r) => r.threads)).toEqual([4]);
    }
  });

  it("deletes the copy when every call was refused, and only reports a failed delete", () => {
    const replies = () => [refused("first"), refused("last")];
    const d = desktop(replies());
    expect(startJob(d.fake, ["turns", "sign-in"], SHA, T0)).toEqual({
      waiting: ["turns", "sign-in"],
      reason: "last",
    });
    expect(d.steps).toEqual(["copy", "run", "run", "drop"]);

    const broken = desktop(replies());
    broken.fake.dropCopy = () => {
      throw new Error("ssh gone");
    };
    const out = startJob(broken.fake, ["turns", "sign-in"], SHA, T0);
    expect(out.waiting).toEqual(["turns", "sign-in"]);
    expect(out.leftover).toContain("ssh gone");
  });

  it("copies nothing when the free RAM rules out every size", () => {
    const d = desktop([], { statuses: [statusText(9)] });
    const out = startJob(d.fake, ["turns", "sign-in"], SHA, T0);
    expect(out.job).toBeUndefined();
    expect(out.waiting).toEqual(["turns", "sign-in"]);
    expect(out.reason).toBeTruthy();
    expect(d.steps).toEqual([]);
  });

  it("throws on any other failure, tries no smaller job and keeps the copy", () => {
    for (const reply of [
      { status: 255, stdout: "", stderr: "ssh dropped" },
      { status: null, stdout: "", stderr: "killed here" },
      { status: 0, stdout: "no id here", stderr: "" },
    ]) {
      const d = desktop([reply, started]);
      expect(() => startJob(d.fake, ["turns", "sign-in"], SHA, T0)).toThrow(
        reply.stderr || reply.stdout,
      );
      expect(d.steps).toEqual(["copy", "run"]);
    }
  });
});

describe("night", () => {
  const collected = (): NightlyState => ({
    lastGreen: { sudo: "b".repeat(40) },
    noVerdict: {},
  });
  // What the night did, in order; a saved state as it was at that moment.
  function steps(over: Partial<Parameters<typeof night>[0]> = {}) {
    const log: unknown[] = [];
    return {
      log,
      steps: {
        async collect(save: (s: NightlyState) => void, out: string[]) {
          const state = collected();
          out.push("sudo: green");
          save(state);
          return state;
        },
        async launch(state: NightlyState, out: string[]) {
          log.push("launch");
          state.skipped = 1;
          out.push("turns waits");
        },
        save: (state: NightlyState) => void log.push(structuredClone(state)),
        print: (lines: string[]) => void log.push([...lines]),
        ...over,
      },
    };
  }

  it("saves what was collected before the launch, and the launch after it", async () => {
    const n = steps();
    await night(n.steps);
    expect(n.log).toEqual([
      collected(),
      "launch",
      { ...collected(), skipped: 1 },
      ["sudo: green", "turns waits"],
    ]);
  });

  it("saves and prints what it has when the launch throws, and passes the error on", async () => {
    const n = steps({
      async launch(state, out) {
        state.skipped = 3;
        out.push("turns waits");
        throw new Error("the board is gone");
      },
    });
    await expect(night(n.steps)).rejects.toThrow("the board is gone");
    expect(n.log).toEqual([
      collected(),
      { ...collected(), skipped: 3 },
      ["sudo: green", "turns waits"],
    ]);
  });

  it("saves nothing when the previous job could not be read", async () => {
    const n = steps({
      async collect(_save, out) {
        out.push("half");
        throw new Error("no ssh");
      },
    });
    await expect(night(n.steps)).rejects.toThrow("no ssh");
    expect(n.log).toEqual([["half"]]);
  });

  it("prints also when the last save fails", async () => {
    let saves = 0;
    const n = steps({
      save() {
        if (++saves > 1) throw new Error("disk full");
      },
    });
    await expect(night(n.steps)).rejects.toThrow("disk full");
    expect(n.log).toEqual(["launch", ["sudo: green", "turns waits"]]);
  });
});

// The script runs in a small stand-in of the repository, where each check
// prints the limits that it gets.
describe("nightly-run.sh", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "nightly-run-"));
    for (const d of ["formal/turns", "formal/server-code", "node_modules"])
      mkdirSync(join(dir, d), { recursive: true });
    copyFileSync(
      join(import.meta.dir, "nightly-run.sh"),
      join(dir, "formal/nightly-run.sh"),
    );
    writeFileSync(join(dir, "package.json"), "{}");
    writeFileSync(
      join(dir, "formal/turns/check.sh"),
      'echo "heap=$TLC_HEAP tamarin=$TAMARIN_RTS"\n',
    );
    writeFileSync(
      join(dir, "formal/server-code/run.ts"),
      'console.log("args=" + process.argv.slice(2).join(" "));\n',
    );
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  function limits(memGb: number | undefined) {
    const { FORMAL_MEM_GB: _, ...env } = process.env;
    const r = spawnSync(
      "bash",
      [join(dir, "formal/nightly-run.sh"), "turns", "server-code-x"],
      {
        cwd: dir,
        encoding: "utf8",
        env: {
          ...env,
          HOME: dir,
          OMP_NUM_THREADS: "8",
          ...(memGb === undefined ? {} : { FORMAL_MEM_GB: String(memGb) }),
        },
      },
    );
    expect(r.status).toBe(0);
    const text = ["turns", "server-code-x"]
      .map((m) => readFileSync(join(dir, `results/${m}.log`), "utf8"))
      .join("\n");
    const number = (re: RegExp) => {
      const m = re.exec(text);
      if (!m) throw new Error(`no ${re} in:\n${text}`);
      return Number(m[1]);
    };
    return {
      heap: number(/heap=(\d+)g/),
      tamarin: number(/tamarin=.*-M(\d+)g/),
      jobs: number(/--jobs (\d+)/),
    };
  }

  it("keeps every check inside the job's memory, 8 GB when no size is given", () => {
    const at = new Map([4, 6, 8].map((gb) => [gb, limits(gb)]));
    for (const [gb, l] of at) {
      expect(l.heap).toBeLessThan(gb);
      expect(l.tamarin).toBeLessThan(gb);
      expect(l.jobs).toBeLessThanOrEqual(gb);
    }
    // A larger job also uses its memory.
    expect(at.get(8)!.heap).toBeGreaterThan(at.get(4)!.heap);
    expect(limits(undefined)).toEqual(at.get(8)!);
  });
});
