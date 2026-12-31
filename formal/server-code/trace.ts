// trace.ts: one list of steps of a run, and what each step changes in the state. For a BROKEN answer.
//   bun formal/server-code/trace.ts <model> <run> "firstSignIn(owner) mintLink(0,owner,owner)"
import { labelOf, runsOf } from "./cases.ts";
import "./search/setup.ts";
import { loader, notes, settle, speak } from "./search/copy.ts";
import { build } from "./search/instrument.ts";

const [model, name, path = ""] = Bun.argv.slice(2);
const run = (await runsOf(model)).find((each) => labelOf(each) === name);
if (!run) throw new Error(`no run ${name} in ${model}`);
const built = settle(await build(await run.source(), true), true);
if (built.refused.length) throw new Error(built.refused.join("; "));
speak();
const copy = loader(built, true)();
const lines = () =>
  new Map(
    copy
      .dump()
      .split("\n")
      .map(
        (line) =>
          [
            line.slice(0, line.indexOf("=")),
            line.slice(line.indexOf("=") + 1),
          ] as const,
      ),
  );
let before = lines();
for (const step of path.split(" ").filter(Boolean)) {
  const [action, rest] = step.split("(");
  const values = rest
    .slice(0, -1)
    .split(",")
    .filter(Boolean)
    .map((value) =>
      /^(-?\d+|true|false)$/.test(value) ? JSON.parse(value) : value,
    );
  const error = copy.take(action, values),
    after = lines();
  console.log(`\n== ${step}${error ? ` ERROR ${error}` : ""}`);
  for (const [key, value] of after)
    if (before.get(key) !== value) {
      // From a little before the first difference.
      const old = before.get(key) ?? "";
      let at = 0;
      while (at < value.length && value[at] === old[at]) at++;
      console.log(`${key}: ...${value.slice(Math.max(0, at - 40), at + 260)}`);
    }
  for (const rule of built.rules)
    if (!copy.model[rule]()) console.log(`BROKEN ${rule}`);
  before = after;
}
for (const note of notes) console.log(`note: ${note}`);
process.exit(0);
