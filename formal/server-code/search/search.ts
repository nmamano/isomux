// search.ts: takes every order of the steps of a model, the shortest paths first. Answers: ok (all states seen, each
// rule holds), BROKEN with the shortest path, STOPPED (time), REFUSED (something that the search cannot read, so it says nothing about the model).
import "./setup.ts";
import {
  Worker,
  isMainThread,
  parentPort,
  workerData,
} from "node:worker_threads";
import { build, type Built, type Source } from "./instrument.ts";
import { flags, loader, notes, Refusal, settle, type Copy } from "./copy.ts";
const LIMITS = ["still clock", "random fixed", "delayed timers never fire"];
type Task = { path: number[]; at: number };
type Found = { at: number; action: number; key: string; bad: string };
type Answer = { found: Found[]; stop?: string; notes: string[] };
const expand = (b: Built, plain: boolean) => {
  const fresh = loader(b, plain);
  let checks = 0;
  const reach = (path: number[]): Copy => {
    const c = fresh();
    for (const a of path) c.take(...b.actions[a]);
    return c;
  };
  const words = (path: number[]) =>
    path
      .map((x) => `${b.actions[x][0]}(${b.actions[x][1].join(",")})`)
      .join(" ");
  const broken = (c: Copy, path: number[]) => {
    const out = b.rules.filter((r) => {
      let v;
      try {
        v = c.model[r]();
      } catch (e) {
        if (e instanceof Refusal) throw e;
        // Not "broken": a rule with a wrong name in it would make each planted bug look found.
        throw new Refusal(
          `the rule ${r} throws ${String(e).slice(0, 200)} after: ${words(path)}`,
        );
      }
      if (typeof v !== "boolean")
        throw new Refusal(`the rule ${r} answers ${v}`);
      return !v;
    });
    return out.join(" ");
  };
  // Now and then: a rule must change nothing, and one path must lead to one state each time.
  const sure = (c: Copy, key: string, path: number[]) => {
    if (checks++ > 200 && checks % 32 !== 0) return;
    broken(c, path);
    if (c.key() !== key) throw new Refusal("a rule changes the state");
    if (reach(path).key() !== key)
      throw new Refusal(
        "one path leads to two states (a clock or a random value?): " +
          words(path),
      );
  };
  const all = (t: Task): Found[] => {
    const out: Found[] = [];
    let c: Copy | null = null,
      before = "";
    for (let a = 0; a < b.actions.length; a++) {
      if (!c) {
        c = reach(t.path);
        before = c.key();
      }
      const error = c.take(...b.actions[a]),
        key = c.key();
      if (flags.frozenWrite()) throw new Error("PLAIN");
      if (flags.unmet()) {
        notes.add(
          `the world of the model misses something: ${flags.unmet()} after ${words([...t.path, a])}`.slice(
            0,
            400,
          ),
        );
        flags.reset();
      }
      if (flags.unheard()) {
        notes.add(
          `an error in a promise that nobody hears, for example ${flags.unheard()} after ${words([...t.path, a])}`.slice(
            0,
            400,
          ),
        );
        flags.reset();
      }
      if (key === before && !error) continue;
      const bad = error ? "error " + error : broken(c, [...t.path, a]);
      if (!error) sure(c, key, [...t.path, a]);
      out.push({ at: t.at, action: a, key, bad });
      c = null;
    }
    return out;
  };
  const answer = (tasks: Task[]): Answer => {
    const found: Found[] = [];
    try {
      for (const t of tasks) found.push(...all(t));
    } catch (e) {
      return {
        found,
        stop:
          (e as Error).message === "PLAIN"
            ? "PLAIN"
            : e instanceof Refusal
              ? "REFUSED " + e.message
              : "REFUSED error of the search: " +
                String((e as Error).stack).slice(0, 500),
        notes: [...notes],
      };
    }
    return { found, notes: [...notes] };
  };
  return { reach, broken, answer, words };
};
if (!isMainThread) {
  const { b, plain } = workerData as { b: Built; plain: boolean },
    e = expand(b, plain);
  parentPort!.on("message", (tasks: Task[]) =>
    parentPort!.postMessage(e.answer(tasks)),
  );
}
export type Result = {
  what: "ok" | "BROKEN" | "STOPPED" | "REFUSED" | "PLAIN";
  states: number;
  steps: number;
  depth: number;
  seconds: number;
  cpu: number;
  mb: number;
  detail: string;
  still: string[];
  /** The steps that changed no state, with any values. */
  idle: string[];
  notes: string[];
};
/** `plain`: with no constants, for a model that writes to one. The answer PLAIN asks for that, in a new process. */
export const search = async (
  source: Source,
  { seconds = 50, workers: n = 1, plain = false } = {},
): Promise<Result> => {
  const t0 = performance.now();
  let idle: string[] = [];
  flags.reset();
  notes.clear();
  const say = (
    what: Result["what"],
    states = 0,
    steps = 0,
    depth = 0,
    detail = "",
    still: string[] = [],
  ): Result => {
    const cpu = process.cpuUsage();
    return {
      what,
      states,
      steps,
      depth,
      seconds: (performance.now() - t0) / 1000,
      cpu: (cpu.user + cpu.system) / 1e6,
      mb: Math.round(process.resourceUsage().maxRSS / 1024),
      detail,
      still,
      idle: what === "ok" ? idle : [],
      notes: [...notes],
    };
  };
  let b = await build(source, plain);
  try {
    b = settle(b, plain);
  } catch (x) {
    return say(
      "REFUSED",
      0,
      0,
      0,
      x instanceof Refusal
        ? x.message
        : String((x as Error).stack).slice(0, 400),
    );
  }
  if (b.refused.length) return say("REFUSED", 0, 0, 0, b.refused.join("; "));
  if (b.rules.length === 0) return say("REFUSED", 0, 0, 0, "no rule");
  const e = expand(b, plain);
  let bad = "",
    key0 = "";
  try {
    const c = e.reach([]);
    key0 = c.key();
    if (e.reach([]).key() !== key0)
      throw new Refusal("two fresh copies differ");
    bad = e.broken(c, []);
    if (flags.frozenWrite()) return say("PLAIN");
    if (c.key() !== key0)
      throw new Refusal("a rule changes the state: is it a step?");
    if (bad) bad = "start: " + bad;
  } catch (x) {
    return say(
      "REFUSED",
      0,
      0,
      0,
      x instanceof Refusal
        ? x.message
        : String((x as Error).stack).slice(0, 400),
    );
  }
  const moving = new Set<string>();
  const seen = new Set([key0]),
    parent = new Int32Array(20e6),
    by = new Int16Array(20e6),
    pathOf = (s: number) => {
      const p: number[] = [];
      for (; s > 0; s = parent[s]) p.unshift(by[s]);
      return p;
    };
  let count = 1,
    generated = 0,
    depth = 0,
    level = [0],
    late = false,
    stop = "";
  // The limit is processor time: a machine that is busy or freezes the job does not end a run.
  const isOver = () => {
      const { user, system } = process.cpuUsage();
      return (
        (user + system) / 1e6 > seconds * n ||
        performance.now() - t0 > seconds * 10_000
      );
    },
    workers =
      Number(n) > 1
        ? Array.from(
            { length: Number(n) },
            () => new Worker(import.meta.path, { workerData: { b, plain } }),
          )
        : [];
  while (level.length && !bad && !late && !stop) {
    const next: number[] = [];
    let i = 0;
    const take = (a: Answer) => {
      for (const x of a.notes) notes.add(x);
      if (a.stop) stop ||= a.stop;
      for (const f of a.found) {
        generated++;
        moving.add(b.actions[f.action][0]);
        if (f.bad && !bad)
          bad = `${f.bad}: ${e.words([...pathOf(f.at), f.action])}`;
        if (seen.has(f.key)) continue;
        seen.add(f.key);
        parent[count] = f.at;
        by[count] = f.action;
        next.push(count++);
      }
    };
    const batch = () => {
      const size = Math.max(
          1,
          Math.min(
            20,
            Math.floor(level.length / (4 * Math.max(1, workers.length))),
          ),
        ),
        out = level.slice(i, i + size).map((at) => ({ at, path: pathOf(at) }));
      i += size;
      return out;
    };
    if (workers.length === 0)
      while (i < level.length && !bad && !stop) {
        if (isOver()) {
          late = true;
          break;
        }
        take(e.answer(batch()));
        if (i % 5 === 0) await new Promise((r) => setTimeout(r, 0));
      }
    else
      await Promise.all(
        workers.map(
          (w) =>
            new Promise<void>((done) => {
              const go = () => {
                if (isOver() && i < level.length) late = true;
                if (i >= level.length || late || bad || stop) {
                  w.removeAllListeners("message");
                  return done();
                }
                w.postMessage(batch());
              };
              w.on("message", (a: Answer) => {
                take(a);
                go();
              });
              go();
            }),
        ),
      );
    if (next.length) {
      depth++;
    }
    level = next;
  }
  for (const w of workers) void w.terminate();
  if (bad) return say("BROKEN", count, generated, depth, bad);
  if (stop === "PLAIN") return say("PLAIN");
  if (stop)
    return say(
      "REFUSED",
      count,
      generated,
      depth,
      stop.replace(/^REFUSED /, ""),
    );
  idle = [...new Set(b.actions.map(([name]) => name))].filter(
    (name) => !moving.has(name),
  );
  // What the search never varies: an "ok" of a model that uses it says so.
  const still = LIMITS.filter((x) => notes.delete(x));
  // A call that died in a promise did nothing, so a rule about it may never have been asked.
  if (
    [...notes].some((x) =>
      /^(an error in a promise|the world of the model)/.test(x),
    )
  )
    still.push("silent error");
  return say(late ? "STOPPED" : "ok", count, generated, depth, "", still);
};
