// The TLA+ models against the TypeScript ones beside them. TLC runs in the
// nightly; this test runs in CI and fails when one side has a constant, a
// rule, a planted bug or a reached state that the other does not have.
// Rules.tla copies rules.ts by hand: formal/company-sign-in/sources.json shows
// a change of it, and check.sh compares the number of states.

import { describe, expect, it } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HOLD_AFTER_MS } from "../../../server/company-sign-in/rules.ts";
import { num, parseConformanceBlock, stringSet } from "../../tla-literal.ts";
import { BUGS } from "../bugs.ts";
import { CONFIGS } from "../configs.ts";
import { REACHED } from "../models.ts";

const read = (name: string) =>
  readFileSync(join(import.meta.dir, name), "utf8");
const CHECK = read("check.sh");
const RULES = read("Rules.tla");

// The lines of a table of check.sh, split at the colons.
function table(name: string): string[][] {
  const body = new RegExp(`^${name}=\\(\\n([^)]*)^\\)`, "m").exec(CHECK)?.[1];
  if (!body) throw new Error(`no table ${name} in check.sh`);
  return body
    .trim()
    .split("\n")
    .map((line) => line.trim().replace(/^"|"$/g, "").split(":"));
}

const moduleOf = (model: string) => model[0].toUpperCase() + model.slice(1);
// A model joins when its spec is there.
const isHere = (config: string) =>
  existsSync(join(import.meta.dir, `${moduleOf(CONFIGS[config].model)}.tla`));
const configs = Object.keys(CONFIGS).filter(isHere);

// The constants and the rules of a TypeScript model.
function typescript(model: string) {
  const text = read(`../${model}.tla.ts`);
  const constants = Object.fromEntries(
    [...text.matchAll(/^const ([A-Z_]+): (?:number|boolean) = ([^;]+);/gm)].map(
      (m): [string, unknown] => [m[1], JSON.parse(m[2])],
    ),
  );
  const rules = [
    ...text.matchAll(/^export const (\w+) = \(\): boolean =>/gm),
  ].map((m) => m[1]);
  return { constants, rules };
}

function cfg(name: string) {
  const text = read(`${name}.cfg`);
  const constants = Object.fromEntries(
    [...text.matchAll(/^ {4}(\w+) = (.+)$/gm)].map((m) => [m[1], m[2]]),
  );
  const rules = /^INVARIANT (.+)$/m.exec(text)?.[1].split(" ") ?? [];
  return { constants, rules };
}

describe("company sign-in in TLA+", () => {
  it("copies the constants of rules.ts", () => {
    const defs = parseConformanceBlock(RULES);
    const hours = num(defs.get("HOLD_AFTER_HOURS")!, "HOLD_AFTER_HOURS");
    expect(hours * 60 * 60 * 1000).toBe(HOLD_AFTER_MS);
    const code = readFileSync(
      join(import.meta.dir, "../../../server/company-sign-in/rules.ts"),
      "utf8",
    );
    const list = /const LINKS_AND_CODES[^=]*= \[([^\]]*)\]/.exec(code)![1];
    const ways = [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(stringSet(defs.get("LINKS_AND_CODES")!, "LINKS_AND_CODES")).toEqual(
      ways.sort(),
    );
  });

  it("has every configuration, with its model", () => {
    expect(table("models").map(([name, module]) => [name, module])).toEqual(
      configs.map((name) => [name, moduleOf(CONFIGS[name].model)]),
    );
    const files = readdirSync(import.meta.dir)
      .filter((file) => file.endsWith(".cfg"))
      .map((file) => file.slice(0, -".cfg".length));
    expect(files.sort()).toEqual([...configs].sort());
  });

  it.each(configs)("has the constants and the rules of %s", (name) => {
    const { model, constants } = CONFIGS[name];
    const source = typescript(model);
    const spec = cfg(name);
    expect(spec.constants).toEqual({
      None: "None",
      Bugs: "{}",
      ...Object.fromEntries(
        Object.entries({ ...source.constants, ...constants }).map(
          ([key, value]) => [key, String(value).toUpperCase()],
        ),
      ),
    });
    expect(spec.rules).toEqual(source.rules);
  });

  it("has every planted bug, and each one changes a spec", () => {
    const here = Object.entries(BUGS).filter(([, bug]) => isHere(bug.config));
    expect(table("bugs")).toEqual(
      here.map(([name, bug]) => [name, bug.config, bug.breaks]),
    );
    for (const [name, bug] of here) {
      const text = RULES + read(`${moduleOf(CONFIGS[bug.config].model)}.tla`);
      expect(text).toContain(`Bug("${name}")`);
    }
  });

  it("has every reached state", () => {
    expect(
      Object.fromEntries(
        table("reached").map(([, config, name]) => [name, config]),
      ),
    ).toEqual(
      Object.fromEntries(
        Object.entries(REACHED)
          .filter(([, [config]]) => isHere(config))
          .map(([name, [config]]) => [name, config]),
      ),
    );
  });
});
