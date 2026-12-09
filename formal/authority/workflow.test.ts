import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

function lastPartCount(authority: string): number {
  const source = authority.replace(/\\\*.*$/gm, "");
  const definition = /^LastParts\s*==\s*<<([\s\S]*?)>>/m.exec(source);
  if (!definition) throw new Error("Authority.tla has no LastParts sequence");

  const body = definition[1];
  const partPattern = /\{\s*"[^"\\]*"(?:\s*,\s*"[^"\\]*")*\s*\}/g;
  const parts = [...body.matchAll(partPattern)];
  expect(parts.length).toBeGreaterThan(0);
  expect(body.replace(partPattern, "").replace(/[\s,]/g, "")).toBe("");
  return parts.length + 1;
}

test("formal authority CI checks every MCPack final-step part", () => {
  const authority = readFileSync(
    new URL("Authority.tla", import.meta.url),
    "utf8",
  );
  const workflow = Bun.YAML.parse(
    readFileSync(
      new URL("../../.github/workflows/formal-authority.yml", import.meta.url),
      "utf8",
    ),
  ) as {
    jobs?: Record<
      string,
      {
        "timeout-minutes"?: number;
        strategy?: {
          "fail-fast"?: boolean;
          matrix?: { models?: string[] };
        };
        steps?: { run?: string }[];
      }
    >;
  };
  const job = workflow.jobs?.check;
  expect(job).toBeDefined();
  if (!job) throw new Error("formal-authority workflow has no check job");

  expect(job["timeout-minutes"]).toBe(60);
  expect(job.strategy?.matrix?.models).toStrictEqual([
    "Trace MCPack/1",
    ...Array.from(
      { length: lastPartCount(authority) - 1 },
      (_, index) => `MCPack/${index + 2}`,
    ),
  ]);
  expect(job.strategy?.["fail-fast"]).toBe(false);
  const checks = (job.steps ?? [])
    .flatMap((step) => (step.run ? [step.run.trim()] : []))
    .filter((run) => run.startsWith("formal/authority/check.sh "));
  expect(checks).toStrictEqual([
    "formal/authority/check.sh ${{ matrix.models }}",
  ]);
});
