// run.ts: checks the models of formal/server-code. README.md says what a model is and what an answer means.
//   bun formal/server-code/run.ts <model> [<run>...]   all runs of a model, or some: links bug:evictKeepsLinks reached:restored
//   bun formal/server-code/run.ts --all
//   bun formal/server-code/run.ts --changed <commit>   the models whose server files changed since the commit
//   bun formal/server-code/run.ts --match [<model>...]  only says which texts of the cases are not in the code any more
// The exit code is 0 when all is as expected, 3 when a model is only stale, else 1. A run that does not exist is an error.
// Options: --kind clean|bug|reached only these runs, --seconds <n> of processor time per run (900), --jobs <n> runs at a time (4), --workers <n> threads per run (1), --out <file> one line of JSON per run.
import { appendFileSync } from "node:fs";
import { type Run, inspect, labelOf, modelNames, runsOf } from "./cases.ts";
import { ROOT, Stale } from "./code.ts";
import type { Result } from "./search/search.ts";

type Line = {
  model: string;
  run: string;
  good: boolean;
  stale: boolean;
  answer: Omit<Result, "what"> & { what: Result["what"] | "STALE" };
};
const args = Bun.argv.slice(2);
const option = (name: string, otherwise: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? otherwise : args.splice(at, 2)[1];
};
const flag = (name: string) => {
  const at = args.indexOf(`--${name}`);
  if (at >= 0) args.splice(at, 1);
  return at >= 0;
};
const seconds = Number(option("seconds", "900")),
  jobs = Number(option("jobs", "4")),
  workers = Number(option("workers", "1")),
  out = option("out", ""),
  since = option("changed", "");
const one = flag("one"),
  match = flag("match"),
  all = flag("all"),
  plain = flag("plain"),
  kind = option("kind", "");
const none = {
  states: 0,
  steps: 0,
  depth: 0,
  seconds: 0,
  cpu: 0,
  mb: 0,
  still: [],
  idle: [],
  notes: [],
};

/** One run, in this process. */
const check = async (run: Run): Promise<Line> => {
  const line = (answer: Line["answer"]): Line => {
    const good =
      run.kind === "clean"
        ? answer.what === "ok" &&
          answer.states > 1 &&
          !answer.still.includes("silent error")
        : answer.what === "BROKEN" &&
          answer.detail.split(":")[0].split(" ").includes(run.expect);
    return {
      model: run.model,
      run: labelOf(run),
      good,
      stale: answer.what === "STALE",
      answer,
    };
  };
  try {
    const source = await run.source();
    const { search } = await import("./search/search.ts");
    try {
      return line(await search(source, { seconds, workers, plain }));
    } finally {
      // A stale text says more than the error that follows from it.
      source.check();
    }
  } catch (error) {
    if (error instanceof Stale)
      return line({ ...none, what: "STALE", detail: error.message });
    return line({
      ...none,
      what: "REFUSED",
      detail: String((error as Error).stack ?? error).slice(0, 1500),
    });
  }
};

if (one) {
  const [model, name] = args;
  const run = (await runsOf(model)).find((each) => labelOf(each) === name);
  if (!run) throw new Error(`no run ${name} in ${model}`);
  console.log(`@@${JSON.stringify(await check(run))}`);
  process.exit(0);
}

if (match) {
  let count = 0;
  for (const name of args.length ? args : modelNames()) {
    const { stale, moved } = await inspect(name);
    count += stale.length;
    for (const { run, move } of moved)
      console.log(`${name} ${run}: moved: ${move}`);
    for (const { run, why } of stale)
      console.log(`${name} ${run}: STALE ${why}`);
  }
  console.log(count ? `${count} stale` : "every text matches");
  process.exit(count ? 3 : 0);
}

let runs: Run[] = [];
if (all || since) {
  if (args.length) throw new Error(`what is ${args.join(" ")}?`);
  let names = modelNames();
  if (since) {
    const git = Bun.spawnSync([
      ...["git", "-C", ROOT, "diff", "--name-only"],
      ...["--end-of-options", since, "--"],
    ]);
    if (git.exitCode !== 0) throw new Error(git.stderr.toString());
    const changed = git.stdout.toString().split("\n");
    if (
      !changed.some((file) => /^formal\/server-code\/(?!models\/)/.test(file))
    ) {
      const wanted: string[] = [];
      for (const name of names) {
        // A folder counts for each file in it, also one that is gone.
        const { files } = await inspect(name);
        if (
          files.some((file) =>
            changed.some((one) => one === file || one.startsWith(`${file}/`)),
          )
        )
          wanted.push(name);
      }
      names = wanted;
    }
  }
  for (const name of names) runs.push(...(await runsOf(name)));
} else {
  const [model, ...names] = args;
  if (!model) throw new Error("give a model, --all or --changed <commit>");
  runs = await runsOf(model);
  const unknown = names.filter(
    (name) => !runs.some((run) => labelOf(run) === name),
  );
  if (unknown.length)
    throw new Error(`${model} has no run ${unknown.join(", ")}`);
  if (names.length) runs = runs.filter((run) => names.includes(labelOf(run)));
}
if (kind) {
  if (!["clean", "bug", "reached"].includes(kind))
    throw new Error("--kind is clean, bug or reached");
  const some = runs.length > 0;
  runs = runs.filter((run) => run.kind === kind);
  if (some && runs.length === 0) throw new Error(`no ${kind} run among them`);
}
if (runs.length === 0) console.log("nothing changed: nothing to run");

const lines: Line[] = [];
const words = ({ model, run, good, answer: a }: Line) =>
  `${good ? "good" : "FAIL"} ${model} ${run}: ${a.what}${a.states ? `, ${a.states} states, depth ${a.depth}, ${a.cpu.toFixed(1)} s` : ""}${a.still.length ? ` (${a.still.join(", ")})` : ""}${a.idle.length ? ` (never did anything: ${a.idle.join(", ")})` : ""}${a.detail ? ` ${a.detail}` : ""}${good ? "" : a.notes.map((note) => `\n    ${note}`).join("")}`;
const tell = (line: Line) => {
  lines.push(line);
  console.log(words(line));
  if (out) appendFileSync(out, `${JSON.stringify(line)}\n`);
};
{
  const spawn = async (run: Run, extra: string[]): Promise<Line> => {
    const child = Bun.spawn(
      [
        "bun",
        import.meta.path,
        "--one",
        "--seconds",
        String(seconds),
        "--workers",
        String(workers),
        ...extra,
        run.model,
        labelOf(run),
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    const [text, errors] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    const said = text.split("\n").find((line) => line.startsWith("@@"));
    if (!said)
      return {
        model: run.model,
        run: labelOf(run),
        good: false,
        stale: false,
        answer: {
          ...none,
          what: "REFUSED",
          detail: `the search ended without an answer: ${errors.slice(-800)}`,
        },
      };
    const line: Line = JSON.parse(said.slice(2));
    return line.answer.what === "PLAIN" ? spawn(run, ["--plain"]) : line;
  };
  const queue = [...runs];
  await Promise.all(
    Array.from({ length: jobs }, async () => {
      for (let run = queue.shift(); run; run = queue.shift())
        tell(await spawn(run, []));
    }),
  );
}
const bad = lines.filter((line) => !line.good);
console.log(
  `${lines.length - bad.length} of ${lines.length} as expected${bad.length ? `; ${bad.filter((line) => line.stale).length} stale` : ""}`,
);
process.exit(bad.length === 0 ? 0 : bad.every((line) => line.stale) ? 3 : 1);
