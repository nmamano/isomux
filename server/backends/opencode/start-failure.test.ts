// The start helper's report on its stdout. The helper of an isolated member
// runs as their OS user, so the supervisor reads it as untrusted text.
import { describe, expect, it } from "bun:test";
import { ISOLATION_SETUP_FAILED } from "../../process-isolation.ts";
import { readStartFailure, startFailureReport } from "./start-failure.ts";

describe("the start helper's report", () => {
  it.each([
    { failure: "It failed." },
    { failure: "It failed.", code: "ENOSPC" },
    { failure: "It failed.", code: "SQLITE_CANTOPEN" },
    { failure: "It failed.", code: ISOLATION_SETUP_FAILED },
  ])("is read: %j", (report) => {
    expect(readStartFailure(JSON.stringify(report))).toEqual(report);
  });

  it.each([
    ["no output", ""],
    ["no JSON", "Killed"],
    ["the record of a start that succeeded", '{"pid":1,"port":2}'],
    ["that record and then a report", '{"pid":1}{"failure":"It failed."}'],
    ["null", "null"],
    ["a list", '["It failed."]'],
    ["a failure that is no text", '{"failure":7}'],
    ["an empty failure", '{"failure":""}'],
    ["two lines", '{"failure":"It failed.\\nat start-server.ts:7"}'],
    ["a long failure", JSON.stringify({ failure: "x".repeat(10_000) })],
    ["a code that is no text", '{"failure":"It failed.","code":7}'],
    ["a code that is a path", '{"failure":"It failed.","code":"/home/a"}'],
  ])("is refused: %s", (_label, stdout) => {
    expect(readStartFailure(stdout)).toBeNull();
  });

  it("names the code of an unexpected error, and none of its words", () => {
    const report = (code?: unknown) =>
      startFailureReport(
        Object.assign(new Error("write '/home/alice/canary'"), { code }),
      ).failure;
    expect(report("ENOSPC")).toMatch(/^.*\bENOSPC\b.*$/);
    expect(report("SQLITE_FULL")).toMatch(/^.*\bSQLITE_FULL\b.*$/);
    for (const code of [undefined, 28, "/home/alice/canary"])
      expect(report(code)).toBe(report());
    expect(report("ENOSPC") + report()).not.toContain("canary");
    expect(startFailureReport("/home/alice/canary").failure).toBe(report());
  });
});
