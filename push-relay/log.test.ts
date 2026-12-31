// The relay's log.
import { expect, it } from "bun:test";
import { createLog, errorCode } from "./log.ts";

it("writes the same line at most once a minute", () => {
  let now = 0;
  const lines: string[] = [];
  const log = createLog({ now: () => now, write: (line) => lines.push(line) });
  log("a");
  log("b");
  now = 59_000;
  log("a");
  expect(lines).toEqual(["a", "b"]);
  now = 61_000;
  log("a");
  expect(lines).toEqual(["a", "b", "a"]);
});

it("takes only a short word as a service's error code", () => {
  for (const code of ["BadDeviceToken", "INVALID_ARGUMENT", "a".repeat(40)])
    expect(errorCode(code)).toBe(code);
  for (const other of [
    "a".repeat(41),
    "",
    "two words",
    "ab12",
    "a\nb",
    7,
    null,
  ])
    expect(errorCode(other)).toBe("unknown");
});
