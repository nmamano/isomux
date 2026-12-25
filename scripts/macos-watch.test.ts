// .github/workflows/macos-watch.yml follows each "macOS boot" run, so that a
// mail goes out when a test failed and not when GitHub had no free Mac. The
// test takes the step's env and script from the YAML and runs the script as
// GitHub does, against a small model of GitHub Actions with its own clock:
// `gh`, `sleep` and `date +%s` talk to the model.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Step = {
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  "timeout-minutes"?: number;
};
type Workflow = {
  name: string;
  on: { workflow_run?: { workflows: string[]; types: string[] } };
  permissions: unknown;
  jobs: Record<
    string,
    { permissions?: unknown; "timeout-minutes": number; steps: Step[] }
  >;
};

function workflow(file: string): Workflow {
  return Bun.YAML.parse(
    readFileSync(
      new URL(`../.github/workflows/${file}`, import.meta.url),
      "utf8",
    ),
  ) as Workflow;
}

const watch = workflow("macos-watch.yml");
const [watchJob] = Object.values(watch.jobs);

const REPO = "owner/repo";
const RUN_ID = 500;
const START = 1_800_000_000;
const MINUTE = 60;
// GitHub gives up on a job that got no runner after 15 minutes.
const GIVES_UP = 15 * MINUTE;

// What one attempt of a job does: seconds until it gets a Mac (null: never),
// then seconds until it ends.
type Try = {
  wait: number | null;
  run: number;
  result: "success" | "failure";
};
const passes = (wait = 17, run = 154): Try => ({
  wait,
  run,
  result: "success",
});
const fails = (wait = 17, run = 114): Try => ({ wait, run, result: "failure" });
const NO_MAC: Try = { wait: null, run: 0, result: "success" };

type Scenario = {
  /** One list per job: its first attempt, then what each restart does. */
  jobs: Try[][];
  branch?: string;
  /** A newer run of the same branch and event exists from this second on. */
  newerRunAt?: number;
  /** Newer runs that must not count. */
  otherRuns?: { head_branch: string; event: string }[];
  /** A newer push or a person cancels the run. */
  cancelledAt?: number;
  /** A person cancels the run and restarts it at once. */
  restartedByHandAt?: number;
  /** What a waiting job did in the moment before the watcher's cancel. */
  beforeCancel?: { attempt: number; job: number; did: "start" | "fail" };
  /** Reads fail in this window (seconds). */
  outage?: [number, number];
  /** Reads fail from the watcher's first cancel on. */
  outageAfterCancel?: boolean;
  /** This call always fails. */
  broken?: "cancel" | "restart";
  /** Seconds for which the API shows the old attempt after a restart. */
  attemptLag?: number;
  /** After a restart, a sleep takes this many times as long: fewer polls. */
  longSleeps?: number;
  /** Seconds by which the job list is behind the run. */
  jobsLag?: number;
};

type JobRow = {
  id: number;
  name: string;
  run_attempt: number;
  status: string;
  conclusion: string | null;
  runner_id: number | null;
  created_at: string;
  started_at: string;
  completed_at: string | null;
  steps: object[];
};
type RunRow = {
  id: number;
  run_attempt: number;
  event: string;
  head_branch: string;
  status: string;
  conclusion: string | null;
};
type Attempt = { begins: number; tries: Try[]; cancelledAt: number };

const iso = (t: number) => new Date(t * 1000).toISOString().replace(".000", "");

// Real jq, once per question: most polls read the same rows again.
const answers = new Map<string, Promise<string>>();
function applyJq(expression: string, text: string): Promise<string> {
  const key = `${expression}\0${text}`;
  let answer = answers.get(key);
  if (!answer) {
    answer = (async () => {
      const p = Bun.spawn(["jq", "-r", expression], {
        stdin: Buffer.from(text),
        stderr: "pipe",
      });
      const out = await new Response(p.stdout).text();
      if ((await p.exited) === 0) return out;
      throw new Error(await new Response(p.stderr).text());
    })();
    answers.set(key, answer);
  }
  return answer;
}

class GitHub {
  now = START;
  attempts: Attempt[];
  cancels: number[] = [];
  restarts = 0;

  constructor(readonly s: Scenario) {
    this.attempts = [
      {
        begins: START,
        tries: s.jobs.map((tries) => tries[0]),
        cancelledAt: Infinity,
      },
    ];
  }

  get branch() {
    return this.s.branch ?? "main";
  }

  /** Move the clock; what others do on the way happens at its own time. */
  advance(seconds: number) {
    this.now += seconds;
    const { cancelledAt, restartedByHandAt } = this.s;
    if (cancelledAt !== undefined && this.now >= START + cancelledAt) {
      const at = START + cancelledAt;
      const live = this.attempts.findLast((a) => a.begins <= at)!;
      live.cancelledAt = Math.min(live.cancelledAt, at);
    }
    if (
      restartedByHandAt !== undefined &&
      this.now >= START + restartedByHandAt &&
      this.attempts.length === 1
    ) {
      this.attempts[0].cancelledAt = START + restartedByHandAt;
      this.begin(START + restartedByHandAt + 1);
    }
  }

  private begin(at: number) {
    const index = this.attempts.length;
    const old = this.attempts[index - 1];
    const rows = this.jobs(index, at);
    this.attempts.push({
      begins: at,
      cancelledAt: Infinity,
      // A passed job is carried over; every other job runs again.
      tries: rows.map((row, i) =>
        row.conclusion === "success"
          ? { wait: old.begins - at, run: 1, result: "success" as const }
          : (this.s.jobs[i][index] ?? NO_MAC),
      ),
    });
  }

  jobs(attempt: number, t: number): JobRow[] {
    const a = this.attempts[attempt - 1];
    return a.tries.map((plan, i) => {
      const starts = plan.wait === null ? Infinity : a.begins + plan.wait;
      const stops = Math.min(a.cancelledAt, a.begins + GIVES_UP);
      const gotMac = starts < Math.min(stops, t + 1);
      const ends = gotMac
        ? Math.min(starts + plan.run, Math.max(a.cancelledAt, starts))
        : stops;
      const done = t >= ends;
      const cut = !gotMac || ends < starts + plan.run;
      return {
        id: attempt * 1000 + i,
        name: `boot (mac-${i})`,
        run_attempt: attempt,
        status: done ? "completed" : gotMac ? "in_progress" : "queued",
        conclusion: done ? (cut ? "cancelled" : plan.result) : null,
        // GitHub sends null or 0 for a job with no runner.
        runner_id: gotMac ? 1000004617 + i : done ? 0 : null,
        created_at: iso(a.begins),
        started_at: iso(gotMac ? starts : a.begins),
        completed_at: done ? iso(ends) : null,
        steps: gotMac ? [{ name: "Set up job" }, { name: "Test" }] : [],
      };
    });
  }

  run(attempt: number, t: number): RunRow {
    const jobs = this.jobs(attempt, t);
    const done = jobs.every((j) => j.status === "completed");
    const a = this.attempts[attempt - 1];
    // A cancel counts only when it came before the last job ended.
    const cancelled =
      a.cancelledAt <= t &&
      this.jobs(attempt, a.cancelledAt - 1).some(
        (j) => j.status !== "completed",
      );
    return {
      id: RUN_ID,
      run_attempt: attempt,
      event: "push",
      head_branch: this.branch,
      status: done
        ? "completed"
        : jobs.some((j) => j.status === "in_progress")
          ? "in_progress"
          : "queued",
      conclusion: !done
        ? null
        : cancelled
          ? "cancelled"
          : jobs.every((j) => j.conclusion === "success")
            ? "success"
            : "failure",
    };
  }

  /** The attempt that the API shows now. */
  shown(): number {
    const n = this.attempts.length;
    const lag = this.s.attemptLag ?? 0;
    return n > 1 && this.now < this.attempts[n - 1].begins + lag ? n - 1 : n;
  }

  private cancel() {
    const attempt = this.attempts.length;
    if (this.s.broken === "cancel") throw new Error("HTTP 500");
    if (this.run(attempt, this.now).status === "completed")
      throw new Error(
        "HTTP 409: Cannot cancel a workflow run that is completed",
      );
    const a = this.attempts[attempt - 1];
    const late = this.s.beforeCancel;
    if (late?.attempt === attempt) {
      a.tries[late.job] =
        late.did === "start"
          ? passes(this.now - a.begins - 5)
          : fails(this.now - a.begins - 5, 3);
    }
    a.cancelledAt = this.now;
    this.cancels.push(attempt);
  }

  private restart() {
    if (this.s.broken === "restart") throw new Error("HTTP 500");
    if (this.run(this.attempts.length, this.now).status !== "completed")
      throw new Error("HTTP 403: This workflow run is already running");
    this.begin(this.now);
    this.restarts++;
  }

  /** `gh api <path> [-X] [-f k=v] [--jq]`, `gh run cancel`, `gh run rerun`. */
  async gh(args: string[]): Promise<string> {
    this.advance(1);
    if (args[0] === "run" && args.includes(String(RUN_ID))) {
      if (args[1] === "cancel") return (this.cancel(), "");
      if (args[1] === "rerun" && args.includes("--failed"))
        return (this.restart(), "");
    }
    if (args[0] !== "api") throw new Error(`unexpected gh ${args.join(" ")}`);
    let path = "";
    let jq = "";
    let method = "";
    const fields: string[] = [];
    for (let i = 1; i < args.length; i++) {
      const a = args[i];
      if (a === "--jq" || a === "-q") jq = args[++i];
      else if (a === "-X" || a === "--method") method = args[++i];
      else if (["-f", "-F", "--field", "--raw-field"].includes(a))
        fields.push(args[++i]);
      else if (a.startsWith("-")) throw new Error(`unexpected flag ${a}`);
      else path = a;
    }
    method ||= fields.length > 0 ? "POST" : "GET";
    const url = new URL(path.replace(/^\/?/, "https://api/"));
    for (const f of fields)
      url.searchParams.set(
        f.slice(0, f.indexOf("=")),
        f.slice(f.indexOf("=") + 1),
      );
    const at = url.pathname.replace(`/repos/${REPO}/actions/`, "");
    if (method === "POST" && at === `runs/${RUN_ID}/cancel`)
      return (this.cancel(), "");
    if (method === "POST" && at === `runs/${RUN_ID}/rerun-failed-jobs`)
      return (this.restart(), "");
    if (method !== "GET") throw new Error(`unexpected ${method} ${at}`);

    const since = this.now - START;
    const [from, to] = this.s.outage ?? [Infinity, Infinity];
    if (since >= from && since < to) throw new Error("HTTP 502");
    if (this.s.outageAfterCancel && this.cancels.length > 0)
      throw new Error("HTTP 502");
    const text = JSON.stringify(this.read(at, url.searchParams));
    if (!jq) return `${text}\n`;
    return applyJq(jq, text);
  }

  private read(at: string, q: URLSearchParams): unknown {
    const m = /^runs\/500(?:\/attempts\/(\d+))?(\/jobs)?$/.exec(at);
    if (m) {
      const attempt = m[1] ? Number(m[1]) : this.shown();
      if (attempt > this.shown()) throw new Error("HTTP 404");
      if (!m[2]) return this.run(attempt, this.now);
      const begins = this.attempts[attempt - 1].begins;
      const jobs = this.jobs(
        attempt,
        Math.max(begins, this.now - (this.s.jobsLag ?? 0)),
      );
      return { total_count: jobs.length, jobs };
    }
    if (at !== "workflows/macos.yml/runs")
      throw new Error(`unexpected path ${at}`);
    const newer = { status: "queued", conclusion: null, run_attempt: 1 };
    const runs = [this.run(this.shown(), this.now)];
    (this.s.otherRuns ?? []).forEach((r, i) =>
      runs.push({ ...newer, ...r, id: 600 + i }),
    );
    if (this.now >= START + (this.s.newerRunAt ?? Infinity))
      runs.push({ ...newer, id: 501, event: "push", head_branch: this.branch });
    const found = runs
      .filter(
        (r) =>
          (!q.has("branch") || r.head_branch === q.get("branch")) &&
          (!q.has("event") || r.event === q.get("event")),
      )
      .sort((a, b) => b.id - a.id)
      .slice(0, Number(q.get("per_page") ?? 30));
    return { total_count: found.length, workflow_runs: found };
  }
}

// Shell functions in place of processes: a case makes up to 200 calls. Each
// sends its arguments to the model and gets an exit code and the output back.
const TOOLS = `
model() {
  local code body
  exec 9<>"/dev/tcp/127.0.0.1/$MODEL_PORT" || return 1
  printf '%s\\0' "$#" "$@" >&9
  IFS= read -r code <&9 || true
  IFS= read -r -d '' body <&9 || true
  exec 9>&-
  if [ "$code" != 0 ]; then printf '%s\\n' "$body" >&2; return 1; fi
  if [ -n "$body" ]; then printf '%s\\n' "$body"; fi
}
gh() { model gh "$@"; }
sleep() { model sleep "$@"; }
date() {
  # Only the current time comes from the model.
  if [ "$*" = "+%s" ]; then model date; else command date "$@"; fi
}
`;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "macos-watch-"));
  writeFileSync(join(dir, "tools.sh"), TOOLS);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function render(value: string, github: object): string {
  return String(value).replace(
    /\$\{\{\s*github\.([\w.]+)\s*\}\}/g,
    (_, path: string) => {
      const found = path
        .split(".")
        .reduce<unknown>(
          (at, key) => (at as Record<string, unknown>)?.[key],
          github,
        );
      if (found === undefined) throw new Error(`no github.${path} here`);
      return String(found);
    },
  );
}

/** Follow one run to the end of the watcher. */
async function follow(s: Scenario) {
  const model = new GitHub(s);
  const [step] = watchJob.steps;
  const github = {
    token: "placeholder",
    repository: REPO,
    event: { workflow_run: { ...model.run(1, START), status: "requested" } },
  };
  writeFileSync(join(dir, "step.sh"), step.run ?? "");
  const summary = join(dir, "summary.md");
  writeFileSync(summary, "");
  const limit = START + watchJob["timeout-minutes"] * MINUTE;
  let killed = false;

  const answer = async ([tool, ...args]: string[]): Promise<string> => {
    if (tool === "date") return String(model.now);
    if (tool === "gh") return (await model.gh(args)).trimEnd();
    const seconds = /^(\d+)(s|m)?$/.exec(args[0] ?? "");
    if (!seconds) throw new Error(`unexpected sleep ${args.join(" ")}`);
    const factor = model.restarts > 0 ? (s.longSleeps ?? 1) : 1;
    model.advance(
      Number(seconds[1]) * (seconds[2] === "m" ? MINUTE : 1) * factor,
    );
    return "";
  };
  const server = Bun.listen<{ text: string }>({
    port: 0,
    hostname: "127.0.0.1",
    socket: {
      open(socket) {
        socket.data = { text: "" };
      },
      async data(socket, chunk) {
        socket.data.text += chunk.toString();
        const [count, ...args] = socket.data.text.split("\0").slice(0, -1);
        if (count === undefined || args.length < Number(count)) return;
        const reply = await answer(args).then(
          (body) => `0\n${body}`,
          (error) => `1\n${error}`,
        );
        // GitHub stops a job at its time limit.
        if (model.now > limit) {
          killed = true;
          process_.kill("SIGKILL");
        }
        socket.end(reply);
      },
    },
  });
  // GitHub runs a step with no `shell` as bash -e, without pipefail.
  const process_ = Bun.spawn(["bash", "-e", join(dir, "step.sh")], {
    cwd: dir,
    env: {
      PATH: process.env.PATH,
      BASH_ENV: join(dir, "tools.sh"),
      MODEL_PORT: String(server.port),
      GITHUB_STEP_SUMMARY: summary,
      ...Object.fromEntries(
        Object.entries(step.env ?? {}).map(([k, v]) => [k, render(v, github)]),
      ),
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, exit] = await Promise.all([
    new Response(process_.stdout).text(),
    process_.exited,
  ]);
  server.stop(true);

  // Who gets a mail: the first attempt of the run mails when it ends as a
  // failure. A restarted attempt belongs to the workflow token and mails
  // nobody. The watcher mails when it is red, and not when GitHub stops it.
  const mails: string[] = [];
  if (model.run(1, START + 1e6).conclusion === "failure") mails.push("run");
  if (exit !== 0 && !killed) mails.push("watcher");
  return {
    mails,
    cancels: model.cancels,
    restarts: model.restarts,
    out,
    summary: readFileSync(summary, "utf8"),
  };
}

const outcome = async (s: Scenario) => {
  const { mails, cancels, restarts } = await follow(s);
  return { mails, cancels, restarts };
};

describe("no free Mac", () => {
  // The shape of run 51699800417 (e8eec3535).
  test("one job gets no Mac: the run is cancelled before GitHub gives up, starts again and passes, with no mail", async () => {
    expect(await outcome({ jobs: [[passes()], [NO_MAC, passes()]] })).toEqual({
      mails: [],
      cancels: [1],
      restarts: 1,
    });
  });

  test("no job gets a Mac: the same", async () => {
    expect(
      await outcome({
        jobs: [
          [NO_MAC, passes()],
          [NO_MAC, passes()],
        ],
      }),
    ).toEqual({ mails: [], cancels: [1], restarts: 1 });
  });

  test("it stops after the second restart, sends no mail, and says that nothing was tested", async () => {
    const result = await follow({
      jobs: [[passes()], [NO_MAC, NO_MAC, NO_MAC, passes()]],
    });
    expect(result).toMatchObject({
      mails: [],
      cancels: [1, 2, 3],
      restarts: 2,
    });
    expect(result.out).toMatch(/^::warning/m);
    expect(result.summary.trim()).not.toBe("");
  });

  test("a job that gets its Mac late keeps it", async () => {
    expect(
      await outcome({ jobs: [[passes()], [passes(11.5 * MINUTE)]] }),
    ).toEqual({ mails: [], cancels: [], restarts: 0 });
  });

  test("a run with a job at work is not cancelled, and starts again after GitHub gave up", async () => {
    expect(
      await outcome({
        jobs: [[passes(10 * MINUTE, 7 * MINUTE)], [NO_MAC, passes()]],
      }),
    ).toEqual({ mails: ["run"], cancels: [], restarts: 1 });
  });

  test("a job that got a Mac just before the cancel runs again", async () => {
    expect(
      await outcome({
        jobs: [[passes()], [NO_MAC, passes()]],
        beforeCancel: { attempt: 1, job: 1, did: "start" },
      }),
    ).toEqual({ mails: [], cancels: [1], restarts: 1 });
  });

  test("newer runs of another branch or event do not stop the restart, whatever the branch is named", async () => {
    for (const branch of ["main", "fix/a b&event=x#1"])
      expect(
        await outcome({
          branch,
          jobs: [[passes()], [NO_MAC, passes()]],
          otherRuns: [
            { head_branch: "other", event: "push" },
            { head_branch: branch, event: "workflow_dispatch" },
          ],
        }),
      ).toEqual({ mails: [], cancels: [1], restarts: 1 });
  });
});

describe("a real failure sends a mail", () => {
  // The shape of run 51697361205 (3cc3ae50f).
  test("on the first attempt the run mails by itself and does not start again", async () => {
    expect(await outcome({ jobs: [[fails()], [passes()]] })).toEqual({
      mails: ["run"],
      cancels: [],
      restarts: 0,
    });
  });

  test("next to a job that got no Mac, the run stays red", async () => {
    expect(
      await outcome({
        jobs: [
          [fails(), passes()],
          [NO_MAC, passes()],
        ],
      }),
    ).toEqual({ mails: ["run"], cancels: [], restarts: 0 });
  });

  test("after a restart, the watcher mails", async () => {
    expect(await outcome({ jobs: [[passes()], [NO_MAC, fails()]] })).toEqual({
      mails: ["watcher"],
      cancels: [1],
      restarts: 1,
    });
    expect(
      await outcome({ jobs: [[passes()], [NO_MAC, NO_MAC, fails()]] }),
    ).toEqual({ mails: ["watcher"], cancels: [1, 2], restarts: 2 });
  });

  test("after a restart, next to a job that got no Mac again, the watcher mails", async () => {
    expect(
      await outcome({
        jobs: [
          [NO_MAC, fails()],
          [NO_MAC, NO_MAC],
        ],
      }),
    ).toEqual({ mails: ["watcher"], cancels: [1], restarts: 1 });
  });

  test("a job that failed just before the watcher's cancel counts, on every attempt", async () => {
    const jobs = [
      [NO_MAC, NO_MAC, NO_MAC],
      [NO_MAC, NO_MAC, NO_MAC],
    ];
    for (const attempt of [1, 3])
      expect(
        await outcome({
          jobs,
          beforeCancel: { attempt, job: 0, did: "fail" },
        }),
      ).toMatchObject({ mails: ["watcher"], restarts: attempt - 1 });
  });

  test("a job list that is behind the run does not make a failure a missing Mac", async () => {
    expect(
      await outcome({
        jobs: [[fails(2, 20), passes()], [passes(2, 10)]],
        jobsLag: 90,
      }),
    ).toEqual({ mails: ["run"], cancels: [], restarts: 0 });
    // The list shows the job with no Mac as ended and the failed one at work.
    expect(
      await outcome({
        jobs: [
          [fails(10 * MINUTE, 400), passes()],
          [NO_MAC, passes()],
        ],
        jobsLag: 80,
      }),
    ).toEqual({ mails: ["run"], cancels: [], restarts: 0 });
  });

  test("a restarted run that never ends turns the watcher red before its own time limit", async () => {
    expect(
      await outcome({
        jobs: [[passes()], [NO_MAC, passes(10, 1e5)]],
        longSleeps: 5,
      }),
    ).toEqual({ mails: ["watcher"], cancels: [1], restarts: 1 });
  });

  // GitHub ends a job at its limit as cancelled, which mails nobody; a step
  // at its limit fails.
  test("a hang in the macOS workflow meets a step's limit before the job's", () => {
    const [boot] = Object.values(workflow("macos.yml").jobs);
    const steps = boot.steps.filter((step) => step.run);
    expect(steps.length).toBeGreaterThan(3);
    for (const step of steps)
      expect(step["timeout-minutes"]).toBeLessThanOrEqual(
        boot["timeout-minutes"] / 2,
      );
  });
});

describe("what others do to the run", () => {
  test("a cancelled run stays cancelled", async () => {
    expect(
      await outcome({
        jobs: [[passes()], [NO_MAC, passes()]],
        cancelledAt: 5 * MINUTE,
      }),
    ).toEqual({ mails: [], cancels: [], restarts: 0 });
    // Also after the watcher cancelled and restarted it once.
    expect(
      await outcome({
        jobs: [[passes()], [NO_MAC, NO_MAC, passes()]],
        cancelledAt: 20 * MINUTE,
      }),
    ).toEqual({ mails: [], cancels: [1], restarts: 1 });
  });

  test("a run with a newer one for its branch and event does not start again", async () => {
    expect(
      await outcome({
        jobs: [[passes()], [NO_MAC, passes()]],
        newerRunAt: 11 * MINUTE,
      }),
    ).toEqual({ mails: [], cancels: [1], restarts: 0 });
  });

  test("a run that a person started again is theirs", async () => {
    expect(
      await outcome({
        jobs: [[passes()], [NO_MAC, NO_MAC, passes()]],
        restartedByHandAt: 5 * MINUTE,
      }),
    ).toEqual({ mails: [], cancels: [], restarts: 0 });
  });
});

describe("a GitHub API that fails", () => {
  const jobs = [[passes()], [NO_MAC, passes()]];

  test("a short outage changes nothing", async () => {
    expect(await outcome({ jobs, outage: [2 * MINUTE, 6 * MINUTE] })).toEqual({
      mails: [],
      cancels: [1],
      restarts: 1,
    });
  });

  test("a long outage sends no mail while the run still speaks for itself", async () => {
    expect(
      await outcome({ jobs: [[passes()], [passes()]], outage: [0, 1e6] }),
    ).toEqual({ mails: [], cancels: [], restarts: 0 });
  });

  test("a long outage after the watcher's cancel or restart is red", async () => {
    expect(await outcome({ jobs, outageAfterCancel: true })).toEqual({
      mails: ["watcher"],
      cancels: [1],
      restarts: 0,
    });
    expect(await outcome({ jobs, outage: [15 * MINUTE, 1e6] })).toEqual({
      mails: ["watcher"],
      cancels: [1],
      restarts: 1,
    });
  });

  test("a cancel that fails leaves the run to GitHub, and it starts again", async () => {
    expect(await outcome({ jobs, broken: "cancel" })).toEqual({
      mails: ["run"],
      cancels: [],
      restarts: 1,
    });
  });

  test("a restart that fails is red", async () => {
    expect(await outcome({ jobs, broken: "restart" })).toEqual({
      mails: ["watcher"],
      cancels: [1],
      restarts: 0,
    });
  });

  test("an API that still shows the old attempt gets no second restart", async () => {
    expect(await outcome({ jobs, attemptLag: 90 })).toEqual({
      mails: [],
      cancels: [1],
      restarts: 1,
    });
  });
});

describe("the watch workflow", () => {
  test("follows the macOS workflow by its name, once per run", () => {
    expect(watch.on.workflow_run).toEqual({
      workflows: [workflow("macos.yml").name],
      types: ["requested"],
    });
  });

  // It runs with a write token for pull requests from forks, whose branch
  // name is any text: no code from the run, and no text of it in the script.
  test("has one right, runs no other code, and gets run data only through env", () => {
    expect(watch.permissions).toEqual({ actions: "write" });
    expect(Object.keys(watch.jobs)).toHaveLength(1);
    expect(watchJob.permissions).toBeUndefined();
    expect(watchJob.steps).toHaveLength(1);
    expect(watchJob.steps[0].uses).toBeUndefined();
    expect(watchJob.steps[0].run).not.toContain("${{");
  });
});
