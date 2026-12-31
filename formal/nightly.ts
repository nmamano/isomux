// The nightly re-run of the formal models (formal/README.md, "How a model
// stays in step with the code"). The nightly launcher runs it in a checkout
// of main, with the office's task token in ISOMUX_AGENT_TOKEN:
//
//   bun formal/nightly.ts --desktop <ssh host> --infra <dir of desktop-run>
//       --room <room id> [--repo isomux-loop=<dir>] [--state <file>]
//       [--no-tasks | --dry-run]
//
// 1. collect the previous desktop job; 2. list the models whose copied code
// moved (drift); 3. start one desktop-run job that re-runs the models whose
// inputs changed since their last green run. A model of server-code/ runs the
// server's functions; it is stale when a text that it looks for is gone, and
// then it is not re-run. Each night files at most one task per kind (drift,
// stale, red, no verdict, no room) that names every model, or adds a dated line
// to the open task of that kind. Results come back at the next night's run.
// --no-tasks prints the tasks instead of filing them (for a test run); a dry
// run also starts no job and keeps the state.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { inspect, modelNames as codeModelNames } from "./server-code/cases.ts";
import {
  drift,
  gitRead,
  loadManifest,
  modelInputs,
  modelNames,
  type DriftItem,
} from "./sources.ts";

export interface Job {
  id: string; // the desktop-run job folder name under ~/jobs
  sha: string; // the main commit it checks
  models: string[];
  startedAt: number; // epoch ms
}

export interface NightlyState {
  lastGreen: Record<string, string>; // model -> main sha of its last green run
  noVerdict: Record<string, number>; // model -> nights in a row without a verdict
  skipped?: number; // nights in a row the desktop had no room for the job
  job?: Job;
}

export type Verdict = "green" | "red" | "noverdict";

export type JobResults =
  | { kind: "running" }
  | { kind: "lost" }
  | { kind: "done"; results: Record<string, Verdict> };

// One task a night per kind, whatever the number of models: "noroom" is the
// run as a whole, when the desktop has no room for the job.
export type TaskKind = "red" | "drift" | "stale" | "noverdict" | "noroom";

export const TASK_KINDS: TaskKind[] = [
  "drift",
  "stale",
  "red",
  "noverdict",
  "noroom",
];

// Every title taskTitle makes contains this: the board query for the open
// tasks of the run (a case-insensitive substring match).
export const OPEN_TASK_TITLE = "Formal ";

export interface OpenTask {
  id: string;
  title: string;
}

export type TaskAction =
  { action: "create" } | { action: "append"; taskId: string };

// The text of a night's task: the body of a new task, and the dated part
// to add to the open one (undefined: it already says everything).
export interface TaskText {
  body: string;
  addition(description: string): string | undefined;
}

export interface DriftEntry {
  model: string;
  items: string[]; // describeDrift lines: "<path> <symbol>: changed|gone"
  read: string; // how to read the change, for example a git diff command
}

export interface RedEntry {
  model: string;
  log: string; // the full log on the desktop
  fails: string; // its FAIL lines, "" when none
}

export interface NoVerdictEntry {
  model: string;
  nights: number; // nights in a row without a verdict
}

// The models to re-run: never green, no verdict last time, or an input
// changed since the last green.
export function plan(
  state: NightlyState,
  changed: (model: string) => boolean,
  head: string,
  models: string[],
): string[] {
  if (state.job) return [];
  return models.filter((m) => {
    const green = state.lastGreen[m];
    if (green === undefined || (state.noVerdict[m] ?? 0) > 0) return true;
    return green !== head && changed(m);
  });
}

// The exit code nightly-run.sh writes for a check that ran over its limit.
const TIMED_OUT = 124;

// The state of a job from its meta file, its results/<model>.exit files and
// whether its unit is active.
export function parseJobResults(
  metaText: string,
  files: Record<string, string>,
  unitActive: boolean,
): JobResults {
  if (unitActive) return { kind: "running" };
  if (!/^exit=\d+$/m.test(metaText)) return { kind: "lost" };
  const results: Record<string, Verdict> = {};
  for (const [name, text] of Object.entries(files)) {
    const m = /^results\/([^/]+)\.exit$/.exec(name);
    if (!m) continue;
    const code = Number(text.trim());
    results[m[1]] =
      text.trim() === "" || Number.isNaN(code)
        ? "noverdict"
        : code === 0
          ? "green"
          : code === TIMED_OUT
            ? "noverdict"
            : "red";
  }
  return { kind: "done", results };
}

export function taskTitle(kind: TaskKind): string {
  switch (kind) {
    case "drift":
      return "Formal nightly: code that models copy changed";
    case "stale":
      return "Formal nightly: a model of the server's code is out of date";
    case "red":
      return "Formal nightly: a model check fails on main";
    case "noverdict":
      return "Formal nightly: a model check gives no verdict";
    case "noroom":
      return "Formal nightly: the desktop has no room for the re-run";
  }
}

// A new task, or a dated line on the open task of the same kind. The curator
// puts a tag before the title, so a title matches when it contains the base
// title.
export function taskAction(openTasks: OpenTask[], kind: TaskKind): TaskAction {
  const title = taskTitle(kind);
  const open = openTasks.find((t) => t.title.includes(title));
  return open ? { action: "append", taskId: open.id } : { action: "create" };
}

const filedBy = (date: string) =>
  `Filed by the formal nightly (formal/nightly.ts), ${date}.`;

// Each item names its model: many models copy the same symbol, and the
// open task counts an item as said only for the model it names.
const itemLine = (model: string, item: string) => `- ${model}: ${item}`;

const readLines = (entries: DriftEntry[]) =>
  entries.map((e) => `- ${e.model}: ${e.read}`);

export function driftText(entries: DriftEntry[], date: string): TaskText {
  const items = (es: DriftEntry[]) =>
    es.flatMap((e) => e.items.map((i) => itemLine(e.model, i)));
  const body = [
    filedBy(date),
    "",
    "Code that these models copy (formal/<model>/sources.json) changed since their fingerprints were recorded:",
    "",
    ...items(entries),
    "",
    "Read each change against its model:",
    "",
    ...readLines(entries),
    "",
    'Bring each model in step (spec, conformance block, README), run its check.sh, then record its new fingerprints with `bun formal/sources.ts record <model>` (formal/README.md, "How a model stays in step with the code").',
  ].join("\n");
  return {
    body,
    addition(description) {
      const said = new Set(description.split("\n").map((l) => l.trim()));
      const fresh = entries
        .map((e) => ({
          ...e,
          items: e.items.filter((i) => !said.has(itemLine(e.model, i))),
        }))
        .filter((e) => e.items.length > 0);
      if (fresh.length === 0) return undefined;
      return [
        `${date}: also moved:`,
        "",
        ...items(fresh),
        "",
        "Read:",
        "",
        ...readLines(fresh),
      ].join("\n");
    },
  };
}

export interface StaleEntry {
  model: string;
  items: string[]; // "<run>: <the text or file that is gone>", or why it cannot be read
}

export function staleText(entries: StaleEntry[], date: string): TaskText {
  const lines = (es: StaleEntry[]) =>
    es.flatMap((e) => e.items.map((i) => itemLine(e.model, i)));
  return {
    body: [
      filedBy(date),
      "",
      "The server's code changed, and these models (formal/server-code/models) look for a text or a file that is gone, or cannot be read. They are not checked until they are repaired. This is no fault of the server:",
      "",
      ...lines(entries),
      "",
      'Repair them as formal/server-code/README.md says ("Repair a stale model"). A model that nobody repairs for a month goes out: delete its two files.',
    ].join("\n"),
    addition(description) {
      const said = new Set(description.split("\n").map((l) => l.trim()));
      const fresh = lines(entries).filter((l) => !said.has(l));
      return fresh.length === 0
        ? undefined
        : [`${date}: also out of date:`, "", ...fresh].join("\n");
    },
  };
}

const redSections = (entries: RedEntry[]) =>
  entries.flatMap((e) => [
    `- ${e.model}: log ${e.log}`,
    "",
    e.fails
      ? "```\n" + e.fails + "\n```"
      : "(no FAIL line in the log: read the full log)",
    "",
  ]);

export function redText(
  entries: RedEntry[],
  sha: string,
  date: string,
): TaskText {
  const body = [
    filedBy(date),
    "",
    `The check.sh of these models fails on main ${sha}. The full logs are on the desktop (kept 14 days).`,
    "",
    ...redSections(entries),
  ]
    .join("\n")
    .trimEnd();
  return {
    body,
    addition: () =>
      [`${date}: red at ${sha}:`, "", ...redSections(entries)]
        .join("\n")
        .trimEnd(),
  };
}

export function noVerdictText(
  entries: NoVerdictEntry[],
  jobId: string,
  sha: string,
  date: string,
): TaskText {
  const lines = entries.map((e) => `- ${e.model}: ${e.nights} nights in a row`);
  const job = `~/jobs/${jobId} on the desktop (main ${sha})`;
  const body = [
    filedBy(date),
    "",
    `The check.sh of these models gave no verdict on two or more nights in a row: it ran over its time limit in formal/nightly-run.sh, or the job ended or was stopped before it. Last job: ${job}.`,
    "",
    ...lines,
  ].join("\n");
  return {
    body,
    addition: () =>
      [`${date}: no verdict again, job ${job}:`, "", ...lines].join("\n"),
  };
}

// The desktop-run job: at most 8 threads, at least 4, and 8 GB
// (formal/nightly-run.sh sizes the checks to the threads it gets).
const JOB_THREADS = 8;
const MIN_THREADS = 4;
const JOB_MEM = "8G";
// Nights in a row with no room on the desktop before a task is filed.
const SKIPPED_NIGHTS = 3;

export interface Collected {
  state: NightlyState;
  tasks: { model: string; kind: TaskKind }[];
  stopJob: boolean; // the job ran too long: stop its unit
}

// A job that still runs after this long is stopped.
export const STALE_MS = 20 * 60 * 60 * 1000;
// Nights in a row without a verdict before a task is filed.
const NO_VERDICT_NIGHTS = 2;

// The state after the previous job's results: a green model records the
// job's sha, a red one files a task, a model without a verdict counts a night
// (a task on the second night in a row), a lost job is planned again, and a
// job that still runs after 20 h is stopped and counts as a night without a
// verdict for each of its models. A stopped unit writes no exit line, so its
// finished models are not read: they run again the next night.
export function collect(
  state: NightlyState,
  results: JobResults,
  now: number,
): Collected {
  const job = state.job;
  if (!job) return { state, tasks: [], stopJob: false };
  if (results.kind === "running" && now - job.startedAt < STALE_MS)
    return { state, tasks: [], stopJob: false };
  const { job: _done, ...rest } = state;
  const next: NightlyState = {
    ...rest,
    lastGreen: { ...state.lastGreen },
    noVerdict: { ...state.noVerdict },
  };
  if (results.kind === "lost")
    return { state: next, tasks: [], stopJob: false };
  const stopJob = results.kind === "running";
  const verdicts = results.kind === "done" ? results.results : {};
  const tasks: Collected["tasks"] = [];
  for (const model of job.models) {
    const v = verdicts[model] ?? "noverdict";
    if (v === "green") {
      next.lastGreen[model] = job.sha;
      next.noVerdict[model] = 0;
    } else if (v === "red") {
      next.noVerdict[model] = 0;
      tasks.push({ model, kind: "red" });
    } else {
      const n = (next.noVerdict[model] ?? 0) + 1;
      next.noVerdict[model] = n;
      if (n >= NO_VERDICT_NIGHTS) tasks.push({ model, kind: "noverdict" });
    }
  }
  return { state: next, tasks, stopJob };
}

// The WSL's available RAM must stay at 6 GB or more with the job's 8 GB
// taken (DESKTOP-COMPUTE.md, rule 1).
const MIN_FREE_RAM_GB = 8 + 6;

// The threads a new job may take: the budget desktop-status prints, less
// the threads of the desktop-run jobs that run now (the first line of each
// one's meta file). 0 when the desktop says to wait, gives no budget, or has
// too little free RAM for the job.
export function freeThreads(
  statusText: string,
  runningMetas: string[],
): number {
  const max = /^budget=max (\d+) threads/m.exec(statusText);
  const ram = /^wsl_free_ram_gb=(\d+)/m.exec(statusText);
  if (!max || !ram || Number(ram[1]) < MIN_FREE_RAM_GB) return 0;
  let used = 0;
  for (const meta of runningMetas) {
    const t = /\bthreads=(\d+)/.exec(meta);
    used += t ? Number(t[1]) : JOB_THREADS;
  }
  return Math.max(0, Number(max[1]) - used);
}

// --- The run ---------------------------------------------------------------

const ROOT = join(import.meta.dir, "..");
const DEFAULT_STATE = join(
  homedir(),
  ".cache/isomux-formal-nightly/state.json",
);

interface Options {
  desktop: string;
  infra: string;
  room: string;
  repos: Record<string, string>;
  stateFile: string;
  dryRun: boolean;
  noTasks: boolean;
}

function parseArgs(args: string[]): Options {
  const value = (flag: string) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const repos: Record<string, string> = {};
  args.forEach((a, i) => {
    if (a === "--repo") {
      const [name, dir] = (args[i + 1] ?? "").split("=");
      if (name && dir) repos[name] = dir;
    }
  });
  const desktop = value("--desktop");
  const infra = value("--infra");
  const room = value("--room");
  if (!desktop || !infra || !room)
    throw new Error(
      "usage: bun formal/nightly.ts --desktop <ssh host> --infra <dir> --room <room id> [--repo name=dir] [--state <file>] [--no-tasks | --dry-run]",
    );
  return {
    desktop,
    infra,
    room,
    repos,
    stateFile: value("--state") ?? DEFAULT_STATE,
    dryRun: args.includes("--dry-run"),
    noTasks: args.includes("--no-tasks") || args.includes("--dry-run"),
  };
}

function git(...args: string[]): string {
  return execFileSync("git", ["-C", ROOT, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function ssh(host: string, script: string, input?: Buffer): string {
  const r = spawnSync(
    "ssh",
    ["-o", "BatchMode=yes", "-o", "ConnectTimeout=20", host, "bash", "-s"],
    {
      input: input ?? script,
      encoding: input ? undefined : "utf8",
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  if (r.status !== 0)
    throw new Error(
      `ssh ${host} failed (exit ${r.status}): ${String(r.stderr).slice(-500)}`,
    );
  return String(r.stdout);
}

function loadState(file: string): NightlyState {
  if (!existsSync(file)) return { lastGreen: {}, noVerdict: {} };
  return JSON.parse(readFileSync(file, "utf8")) as NightlyState;
}

function saveState(file: string, state: NightlyState): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(state, null, 2) + "\n");
}

interface BoardTask extends OpenTask {
  description?: string;
  version: string;
}

class Board {
  private tasks: BoardTask[] | undefined;
  constructor(
    private room: string,
    private dryRun: boolean,
  ) {}

  private async call(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<unknown> {
    const token = process.env.ISOMUX_AGENT_TOKEN;
    if (!token)
      throw new Error(
        "ISOMUX_AGENT_TOKEN is not set: the run cannot file tasks",
      );
    const res = await fetch(`http://localhost:4000${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok)
      throw new Error(
        `${method} ${path}: HTTP ${res.status} ${await res.text()}`,
      );
    return res.json();
  }

  private async open(): Promise<BoardTask[]> {
    if (!this.tasks) {
      const q = new URLSearchParams({
        status: "open,in_progress",
        title: OPEN_TASK_TITLE,
        roomId: this.room,
      });
      const r = (await this.call("GET", `/api/tasks?${q}`)) as
        BoardTask[] | { tasks: BoardTask[] };
      this.tasks = Array.isArray(r) ? r : r.tasks;
    }
    return this.tasks;
  }

  // Files the night's task of this kind, or adds the text's addition to the
  // open one (nothing when it already says everything).
  async file(kind: TaskKind, text: TaskText): Promise<string> {
    const open = await this.open();
    const action = taskAction(open, kind);
    const title = taskTitle(kind);
    if (action.action === "create") {
      if (this.dryRun) return `would file "${title}":\n${indent(text.body)}`;
      const t = (await this.call("POST", "/api/tasks", {
        title,
        description: text.body,
        roomId: this.room,
      })) as BoardTask;
      open.push(t);
      return `filed ${t.id} "${title}"`;
    }
    const task = open.find((t) => t.id === action.taskId)!;
    const description = task.description ?? "";
    const line = text.addition(description);
    if (line === undefined) return `${task.id} already says it`;
    if (this.dryRun) return `would add to ${task.id}:\n${indent(line)}`;
    const t = (await this.call("PATCH", `/api/tasks/${task.id}`, {
      description: `${description}\n\n${line}`,
      version: task.version,
    })) as BoardTask;
    Object.assign(task, t);
    return `added a line to ${task.id}`;
  }
}

const indent = (text: string) => text.replace(/^/gm, "    ");

const today = () => new Date().toISOString().slice(0, 10);

function describeDrift(items: DriftItem[]): string[] {
  return items.map(
    (d) =>
      `${d.path}${d.symbol ? ` ${d.symbol}` : ""}: ${d.kind === "gone" ? "gone" : "changed"}`,
  );
}

// Reads the previous job on the desktop, applies collect() and files its
// tasks. Returns the new state.
async function collectJob(
  opts: Options,
  state: NightlyState,
  board: Board,
  out: string[],
): Promise<NightlyState> {
  const job = state.job;
  if (!job) return state;
  const dir = `~/jobs/${job.id}`;
  const raw = ssh(
    opts.desktop,
    `systemctl --user is-active --quiet job-${job.id} && echo "@@active" || echo "@@inactive"
echo "@@file meta"; cat ${dir}/meta 2>/dev/null || true
for f in ${dir}/results/*.exit; do [ -e "$f" ] || continue; echo "@@file results/$(basename "$f")"; cat "$f"; done
for f in ${dir}/results/*.log; do [ -e "$f" ] || continue; echo "@@file results/$(basename "$f")"; grep -E '^(FAIL|check\\.sh:|nightly-run:)' "$f" | head -40 || true; done
`,
  );
  const files: Record<string, string> = {};
  let current: string | undefined;
  for (const line of raw.split("\n")) {
    const m = /^@@file (.+)$/.exec(line);
    if (m) {
      current = m[1];
      files[current] = "";
    } else if (current !== undefined) files[current] += `${line}\n`;
  }
  const results = parseJobResults(
    files.meta ?? "",
    files,
    raw.includes("@@active\n"),
  );
  const c = collect(state, results, Date.now());
  if (results.kind === "running" && !c.stopJob) {
    out.push(`job ${job.id} still runs`);
    return state;
  }
  if (c.stopJob) {
    if (!opts.dryRun) ssh(opts.desktop, `systemctl --user stop job-${job.id}`);
    out.push(`job ${job.id} ran over 20 h: stopped`);
  }
  if (results.kind === "lost")
    out.push(`job ${job.id} was lost (no exit line, unit gone): planned again`);
  if (results.kind === "done")
    for (const model of job.models)
      out.push(
        `${model}: ${results.results[model] ?? "noverdict"} at ${job.sha.slice(0, 9)}`,
      );
  const red: RedEntry[] = c.tasks
    .filter((t) => t.kind === "red")
    .map((t) => ({
      model: t.model,
      log: `~/jobs/${job.id}/results/${t.model}.log`,
      fails: (files[`results/${t.model}.log`] ?? "").trim(),
    }));
  if (red.length > 0)
    out.push(`red: ${await board.file("red", redText(red, job.sha, today()))}`);
  const noVerdict: NoVerdictEntry[] = c.tasks
    .filter((t) => t.kind === "noverdict")
    .map((t) => ({ model: t.model, nights: c.state.noVerdict[t.model] }));
  if (noVerdict.length > 0)
    out.push(
      `no verdict: ${await board.file("noverdict", noVerdictText(noVerdict, job.id, job.sha, today()))}`,
    );
  if (!opts.dryRun) {
    // A red job's folder stays for its task; jobs-prune removes it later.
    const keep =
      results.kind === "done" && c.tasks.some((t) => t.kind === "red");
    ssh(
      opts.desktop,
      `${keep ? "" : `rm -rf ${dir}; `}rm -rf ~/isomux-formal/${job.sha.slice(0, 12)}`,
    );
  }
  return c.state;
}

async function driftTasks(
  opts: Options,
  head: string,
  board: Board,
  out: string[],
): Promise<void> {
  const entries: DriftEntry[] = [];
  for (const model of modelNames()) {
    const manifest = loadManifest(model);
    if (manifest.repo && !opts.repos[manifest.repo]) {
      out.push(
        `${model}: drift not checked (no --repo ${manifest.repo}=<dir>)`,
      );
      continue;
    }
    let items: DriftItem[];
    try {
      items = await drift(
        manifest,
        gitRead(manifest.repo ? "main" : head, opts.repos),
        manifest.repo ? opts.repos[manifest.repo] : ROOT,
      );
    } catch (err) {
      items = [{ path: `formal/${model}/sources.json`, kind: "changed" }];
      out.push(`${model}: drift check failed: ${(err as Error).message}`);
    }
    if (items.length === 0) continue;
    const lines = describeDrift(items);
    const since =
      manifest.recordedAt ??
      git("log", "-1", "--format=%H", "--", `formal/${model}/sources.json`);
    const read = manifest.repo
      ? `the ${manifest.repo} repository: \`git log -p ${since}..main -- ${manifest.sources.map((s) => s.path).join(" ")}\``
      : `\`git diff ${since}..${head} -- ${manifest.sources.map((s) => s.path).join(" ")}\``;
    entries.push({ model, items: lines, read });
    out.push(`${model}: drift in ${items.length} symbol(s)`);
  }
  if (entries.length > 0)
    out.push(
      `drift: ${await board.file("drift", driftText(entries, today()))}`,
    );
}

// The job's name for a model of server-code/.
export const CODE_MODEL = "server-code-";
// All of them share these.
const CODE_SHARED = [
  "cases.ts",
  "closure.ts",
  "code.ts",
  "text.ts",
  "run.ts",
  "search",
  "stand-ins",
  "parts",
  "changes",
].map((name) => `formal/server-code/${name}`);

// The files of each model of server-code/ that is in step with the code, and
// the task for the others.
async function codeModels(
  board: Board,
  out: string[],
): Promise<Map<string, string[]>> {
  const inputs = new Map<string, string[]>();
  const entries: StaleEntry[] = [];
  for (const name of codeModelNames()) {
    try {
      const { files, stale } = await inspect(name);
      if (stale.length === 0)
        inputs.set(CODE_MODEL + name, [...files, ...CODE_SHARED]);
      else
        entries.push({
          model: name,
          items: stale.map(({ run, why }) => `${run}: ${why}`),
        });
    } catch (e) {
      // One model must not stop the night of the others.
      entries.push({
        model: name,
        items: [`cannot be read: ${String(e).split("\n")[0]}`],
      });
    }
  }
  if (entries.length > 0)
    out.push(
      `stale: ${entries.map((e) => e.model).join(" ")}: ${await board.file("stale", staleText(entries, today()))}`,
    );
  return inputs;
}

function changedSince(inputs: string[], green: string, head: string): boolean {
  const r = spawnSync("git", [
    "-C",
    ROOT,
    "diff",
    "--quiet",
    green,
    head,
    "--",
    ...inputs,
  ]);
  return r.status !== 0; // 1: changed; 128: green is not a commit here
}

async function start(
  opts: Options,
  state: NightlyState,
  head: string,
  code: Map<string, string[]>,
  board: Board,
  out: string[],
): Promise<void> {
  if (state.job) return;
  const models = plan(
    state,
    (m) =>
      changedSince(
        code.get(m) ?? modelInputs(m, loadManifest(m)),
        state.lastGreen[m],
        head,
      ),
    head,
    [...modelNames(), ...code.keys()],
  );
  if (models.length === 0) {
    out.push("no model to re-run");
    return;
  }
  const status = spawnSync(join(opts.infra, "desktop-status"), {
    encoding: "utf8",
  });
  const metas = ssh(
    opts.desktop,
    `for u in $(systemctl --user list-units 'job-*' --state=active --no-legend --plain | awk '{print $1}'); do id=\${u#job-}; id=\${id%.service}; head -1 ~/jobs/$id/meta 2>/dev/null || echo unknown; done`,
  )
    .split("\n")
    .filter((l) => l.trim() !== "");
  const free = freeThreads(status.stdout ?? "", metas);
  if (free < MIN_THREADS) {
    const budget = (status.stdout ?? "").match(/budget=.*/)?.[0] ?? "no answer";
    const nights = (state.skipped ?? 0) + 1;
    if (!opts.dryRun) state.skipped = nights;
    out.push(
      `desktop not free (${budget}; ${metas.length} job(s) run, ${free} threads free), night ${nights} in a row: ${models.join(" ")} wait`,
    );
    if (nights >= SKIPPED_NIGHTS) {
      const body = [
        filedBy(today()),
        "",
        `The desktop had fewer than ${MIN_THREADS} free threads at the nightly launch on ${nights} nights in a row (desktop-status budget less the running desktop-run jobs), so no model was re-run. Waiting: ${models.join(" ")}.`,
      ].join("\n");
      out.push(
        await board.file("noroom", {
          body,
          addition: () =>
            `${today()}: no room again (${nights} nights in a row)`,
        }),
      );
    }
    return;
  }
  const threads = Math.min(JOB_THREADS, free);
  if (opts.dryRun) {
    out.push(`would re-run: ${models.join(" ")}`);
    return;
  }
  const stage = `isomux-formal/${head.slice(0, 12)}`;
  const tar = execFileSync(
    "git",
    ["-C", ROOT, "archive", "--format=tar", head],
    { maxBuffer: 1024 * 1024 * 1024 },
  );
  const put = spawnSync(
    "ssh",
    [
      "-o",
      "BatchMode=yes",
      opts.desktop,
      `rm -rf ~/${stage} && mkdir -p ~/${stage} && tar -x -C ~/${stage}`,
    ],
    { input: tar },
  );
  if (put.status !== 0)
    throw new Error(`copy to the desktop failed: ${String(put.stderr)}`);
  const home = ssh(opts.desktop, "echo $HOME").trim();
  const run = spawnSync(
    join(opts.infra, "desktop-run"),
    [
      `isomux-formal-${head.slice(0, 8)}`,
      String(threads),
      JOB_MEM,
      "--",
      "bash",
      `${home}/${stage}/formal/nightly-run.sh`,
      ...models,
    ],
    { encoding: "utf8" },
  );
  const id = /started job-(\S+)/.exec(run.stdout ?? "")?.[1];
  if (run.status !== 0 || !id)
    throw new Error(`desktop-run failed: ${run.stdout}${run.stderr}`);
  state.job = { id, sha: head, models, startedAt: Date.now() };
  state.skipped = 0;
  out.push(`started ${id} (${threads} threads): ${models.join(" ")}`);
}

async function main(args: string[]): Promise<void> {
  const opts = parseArgs(args);
  const head = git("rev-parse", "HEAD");
  const out: string[] = [];
  const board = new Board(opts.room, opts.noTasks);
  const state = await collectJob(opts, loadState(opts.stateFile), board, out);
  await driftTasks(opts, head, board, out);
  const code = await codeModels(board, out);
  await start(opts, state, head, code, board, out);
  if (!opts.dryRun) saveState(opts.stateFile, state);
  console.log(out.join("\n"));
}

if (import.meta.main) await main(process.argv.slice(2));
