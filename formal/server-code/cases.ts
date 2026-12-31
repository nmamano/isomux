// cases.ts: the runs of a model (models/<name>.cases.ts), and the text of the model file for each run.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Changes,
  type Edit,
  type Edits,
  HERE,
  ROOT,
  Stale,
  applyEdits,
  serverCode,
} from "./code.ts";
import type { Source } from "./search/instrument.ts";

/** Constants of the model file: name -> value. A string that starts with "=" is TypeScript. */
export type Constants = Record<string, string | number | boolean>;
export type Cases = {
  /** Files of changes/ that the model needs besides common.ts. */
  uses?: string[];
  /** Server files whose order of steps the model follows by hand. They count as files that the model loads, so a change runs it again. */
  byHand?: string[];
  /** Must be ok. */
  clean: Record<string, Constants>;
  /** Smaller limits of the server's own code, per clean run; its planted bugs and states have them too. */
  limits?: Record<string, Edits>;
  /** Must break the rule `breaks`. */
  bugs: Record<string, { in: string; breaks: string; edits: Edits }>;
  /** Must be reached: a rule that nothing can break says nothing. */
  reached: Record<string, { in: string; when: string; edits?: Edit[] }>;
};
export type Run = {
  model: string;
  kind: "clean" | "bug" | "reached";
  name: string;
  expect: string;
  source: () => Promise<
    Source &
      Pick<ReturnType<typeof serverCode>, "check" | "files"> & {
        moved: string[];
        placed: Edits;
      }
  >;
};

const modelPath = (name: string) => join(HERE, "models", `${name}.ts`);
export const modelNames = () =>
  readdirSync(join(HERE, "models"))
    .filter((file) => file.endsWith(".cases.ts"))
    .map((file) => file.slice(0, -".cases.ts".length))
    .sort();

const configured = (source: string, constants: Constants) => {
  let text = source;
  for (const [name, value] of Object.entries(constants)) {
    const written =
      typeof value === "string" && value.startsWith("=")
        ? value.slice(1)
        : JSON.stringify(value);
    let count = 0;
    text = text.replace(
      new RegExp(
        name.startsWith("type ")
          ? `(${name} =\\s)[^;]+;`
          : `(const ${name}(?:: [^=;]+)? =\\s)[^;]+;`,
        "g",
      ),
      (_all, head) => {
        count += 1;
        return `${head}${written};`;
      },
    );
    if (count !== 1)
      throw new Stale(`the model has ${count} constants with the name ${name}`);
  }
  return text;
};
const rulesOf = (text: string) =>
  [...text.matchAll(/^export const (\w+) = \(\): boolean =>/gm)].map(
    (m) => m[1],
  );
/** A run that must break one rule checks only that one: another rule can break in the same step. */
const only = (text: string, rule: string) => {
  const rules = rulesOf(text);
  if (rule && !rules.includes(rule))
    throw new Stale(`the model has no rule ${rule}`);
  return rules.reduce(
    (now, one) =>
      one === rule
        ? now
        : now.replace(`export const ${one} = `, `const ${one} = `),
    text,
  );
};
const join2 = (a: Edits = {}, b: Edits = {}): Edits => {
  const out: Edits = { ...a };
  for (const [file, edits] of Object.entries(b))
    out[file] = [...(out[file] ?? []), ...edits];
  return out;
};

const setCache = new Map<string, Changes>();
const setOf = async (name: string): Promise<Changes> => {
  if (!setCache.has(name))
    setCache.set(
      name,
      (await import(join(HERE, "changes", `${name}.ts`)))[name],
    );
  return setCache.get(name)!;
};

const casesOf = async (model: string): Promise<Cases> => {
  if (!existsSync(modelPath(model)))
    throw new Error(`no model ${model}; there are ${modelNames().join(", ")}`);
  return (await import(join(HERE, "models", `${model}.cases.ts`))).default;
};
export const runsOf = async (model: string): Promise<Run[]> => {
  const cases = await casesOf(model);
  const make =
    (config: string, edits: Edits, last: (text: string) => string) =>
    async () => {
      if (!cases.clean[config]) throw new Stale(`no clean run ${config}`);
      const every = join2(cases.limits?.[config], edits);
      let text = configured(
        readFileSync(modelPath(model), "utf8"),
        cases.clean[config],
      );
      if (every.model) text = applyEdits(text, every.model, "model");
      text = last(text);
      const sets = await Promise.all(
        ["common", ...(cases.uses ?? [])].map(setOf),
      );
      const { model: _model, ...outside } = every;
      const { edits: placed, moved } = await serverCode(
        modelPath(model),
        text,
        sets,
        outside,
      ).locate();
      const { plugin, files, check } = serverCode(
        modelPath(model),
        text,
        sets,
        placed,
      );
      return {
        path: modelPath(model),
        text,
        plugins: [plugin],
        check,
        files,
        moved,
        placed,
      };
    };
  return [
    ...Object.keys(cases.clean).map((name): Run => ({
      model,
      kind: "clean",
      name,
      expect: "ok",
      source: make(name, {}, (text) => text),
    })),
    ...Object.entries(cases.bugs).map(([name, bug]): Run => ({
      model,
      kind: "bug",
      name,
      expect: bug.breaks,
      source: make(bug.in, bug.edits, (text) => only(text, bug.breaks)),
    })),
    ...Object.entries(cases.reached).map(([name, state]): Run => ({
      model,
      kind: "reached",
      name,
      expect: "neverReached",
      source: make(
        state.in,
        state.edits ? { model: state.edits } : {},
        (text) =>
          `${only(text, "")}\nexport const neverReached = (): boolean => !(${state.when});\n`,
      ),
    })),
  ];
};

export const labelOf = (run: Run) =>
  run.kind === "clean" ? run.name : `${run.kind}:${run.name}`;
/** Which files a model reads (paths in this repository, its own files too), and which of its texts the code does not have any more. Runs no search. */
export const inspect = async (model: string) => {
  const files = new Set([
    `formal/server-code/models/${model}.ts`,
    `formal/server-code/models/${model}.cases.ts`,
  ]);
  const stale: { run: string; why: string }[] = [],
    moved: { run: string; move: string }[] = [];
  for (const file of (await casesOf(model)).byHand ?? []) {
    files.add(file);
    if (!existsSync(join(ROOT, file)))
      stale.push({ run: "byHand", why: `${file}: this file is gone` });
  }
  for (const run of await runsOf(model))
    try {
      const source = await run.source();
      moved.push(...source.moved.map((move) => ({ run: labelOf(run), move })));
      if (run.kind !== "clean") continue;
      const made = await Bun.build({
        entrypoints: [source.path],
        target: "bun",
        plugins: source.plugins,
        throw: false,
      });
      source.check();
      for (const file of source.files) files.add(file);
      if (!made.success)
        stale.push({ run: labelOf(run), why: made.logs.join(" ") });
    } catch (error) {
      if (!(error instanceof Stale)) throw error;
      stale.push({ run: labelOf(run), why: error.message });
    }
  return { files: [...files].sort(), stale, moved };
};
