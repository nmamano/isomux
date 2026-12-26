// The search itself: where two different states could look like one, it must
// stop, not go green.
import { expect, it } from "bun:test";
import { CONFIGS } from "./configs.ts";
import { REACHED } from "./models.ts";
import { applyEdits, runSearch, type Edit } from "./search.ts";

const { model, constants } = CONFIGS.lastOwner;
const search = (edits: { model?: Edit[]; rules?: Edit[] }) =>
  runSearch({ model, constants, edits, maxStates: 50 });
const HOUR = "export const HOLD_AFTER_MS";

it("runs the unchanged model", async () => {
  expect((await search({})).states).toBe(50);
});

it.each([
  ["a counter", "let calls = 0;"],
  ["a cache", "const seen: Record<string, boolean> = {};"],
  ["a map", "const seen = new Map<string, boolean>();"],
  ["code of another file", `import { join } from "node:path";`],
])("refuses decisions that can keep %s", async (_what, line) => {
  await expect(search({ rules: [[HOUR, `${line}\n${HOUR}`]] })).rejects.toThrow(
    "may keep a state",
  );
});

it("refuses a state that JSON changes", async () => {
  const told = "  told = after.tellOwners;";
  await expect(
    search({
      model: [[told, `${told}\n  count = { ...count, byHand: NaN };`]],
    }),
  ).rejects.toThrow("JSON does not keep");
});

it("finds a planted bug's text in any layout, but only once and token by token", () => {
  const plant = (source: string) =>
    applyEdits(source, [["if (a && !b(c))", "if (a)"]], "a file");
  for (const source of [
    "  if (a && !b(c)) go();",
    "  if (\n    a &&\n    !b(\n      c,\n    )\n  ) go();",
  ])
    expect(plant(source)).toBe("  if (a) go();");
  for (const [source, times] of [
    ["if (a && !b(c)) x(); if (a &&\n !b(c)) y();", 2],
    ["if (a && b(c)) go();", 0],
    ["if (a && !b(c, d)) go();", 0],
  ] as const)
    expect(() => plant(source)).toThrow(`found ${times} times`);
  // Two words never match one.
  expect(() => applyEdits("returntrue", [["return true", ""]], "f")).toThrow(
    "found 0 times",
  );
});

// The search of a configuration looks for the states that name it.
it("looks for each state of REACHED in a configuration that exists", () => {
  const unknown = Object.entries(REACHED).filter(
    ([, [name]]) => !CONFIGS[name],
  );
  expect(unknown).toEqual([]);
});
