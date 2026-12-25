import { expect, it } from "bun:test";
import { elapsedClock } from "./elapsed-clock.ts";

it("shows whole seconds that have passed, with an hour only from the first one", () => {
  const rows: [number, string][] = [
    [-5_000, "0:00"],
    [999, "0:00"],
    [59_999, "0:59"],
    [60_000, "1:00"],
    [3_599_999, "59:59"],
    [3_600_000, "1:00:00"],
    [3_723_000, "1:02:03"],
    [36_000_000, "10:00:00"],
  ];
  expect(rows.map(([ms]) => [ms, elapsedClock(ms)])).toEqual(rows);
});
