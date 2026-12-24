// The steps on the loading check's command line (task 6f4b6fd9): a click, or
// a pick in a select by the option's label.
import { describe, expect, it } from "bun:test";
import { parseLoadingCheckStep } from "./loading-check-step.ts";

describe("parseLoadingCheckStep", () => {
  it("reads a selector alone as a click", () => {
    const selector = '[data-tab="a"] > button';
    expect(parseLoadingCheckStep(selector)).toEqual({
      kind: "click",
      selector,
    });
  });

  it("reads a selector and an option label as a pick, split at the last arrow", () => {
    expect(parseLoadingCheckStep("select[data-who] -> Ana Maria")).toEqual({
      kind: "select",
      selector: "select[data-who]",
      option: "Ana Maria",
    });
    expect(parseLoadingCheckStep('[data-x="a -> b"] select -> Ana')).toEqual({
      kind: "select",
      selector: '[data-x="a -> b"] select',
      option: "Ana",
    });
  });

  for (const step of ["", " -> Ana", "select -> "])
    it(`refuses ${JSON.stringify(step)}: a part is empty`, () => {
      expect(() => parseLoadingCheckStep(step)).toThrow(
        /empty|selector|option/i,
      );
    });
});
