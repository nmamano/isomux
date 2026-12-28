import { expect, test } from "bun:test";
import { join } from "path";
import { COMPANY_LINES, LINES } from "./lines.ts";
import { accessRules, readRuleSource } from "./rules.ts";

test("each line is for a rule and a kind of today's list, once", async () => {
  const source = await readRuleSource(join(import.meta.dir, "../.."), "head");
  const rows = new Set(
    accessRules(source).rules.flatMap((r) =>
      r.breaks.map((how) => `${r.id} ${how}`),
    ),
  );
  const lines = [...LINES, ...COMPANY_LINES].map((l) => `${l.rule} ${l.how}`);
  expect(lines.filter((l) => !rows.has(l))).toEqual([]);
  expect(lines.filter((l, at) => lines.indexOf(l) !== at)).toEqual([]);
});
