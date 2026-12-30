import { beforeAll, expect, test } from "bun:test";
import { join } from "path";
import { DOORS } from "./doors.ts";
import { LINES } from "./lines.ts";
import { accessRules, readRuleSource } from "./rules.ts";
import type { Rule } from "./types.ts";

let rules: readonly Rule[];
beforeAll(async () => {
  const source = await readRuleSource(join(import.meta.dir, "../.."), "head");
  rules = accessRules(source).rules;
});

test("each line is for a rule and a kind of today's list, once", () => {
  const rows = new Set(
    rules.flatMap((r) => r.breaks.map((how) => `${r.id} ${how}`)),
  );
  const lines = LINES.map((l) => `${l.rule} ${l.how}`);
  expect(lines.filter((l) => !rows.has(l))).toEqual([]);
  expect(lines.filter((l, at) => lines.indexOf(l) !== at)).toEqual([]);
});

// The score knows a closed door by this name only: under an old one it says
// "not broken in this run" of a door that nobody could try.
test("each door that the score looks at is a rule of today's list", () => {
  const ids = rules.map((r) => r.id);
  const names = Object.values(DOORS)
    .flat()
    .map((name) => `outside:${name}`);
  expect(names).toContain("outside:auth.companyCallback");
  expect(names.filter((n) => !ids.includes(n))).toEqual([]);
});
