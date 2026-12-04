// The test preload fails a test in which the policy core recorded an event
// (a facts-invalid deny or an engine error; task 00d83732), so every route
// and queue test checks that the loader and the rules agree. Run
// in a child `bun test` from the repo root, so the real preload
// (bunfig.toml) runs.

import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

const ROOT = new URL("../../", import.meta.url).pathname;
const REGISTRY = new URL("./policy-events.ts", import.meta.url).pathname;

const AGENT_ENV = new Set([
  "CLAUDECODE",
  "CLAUDE_CODE_ENTRYPOINT",
  "AGENT",
  "AI_AGENT",
]);

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

test("a test that leaves a policy event fails with its detail; a clean test beside it passes", () => {
  const dir = mkdtempSync(join(tmpdir(), "policy-events-hook-"));
  dirs.push(dir);
  const file = join(dir, "planted.fixture.ts");
  writeFileSync(
    file,
    `import { test } from "bun:test";
import { recordPolicyEvent } from ${JSON.stringify(REGISTRY)};
test("clean case", () => {});
test("planted case", () => {
  recordPolicyEvent({ kind: "engine-error", action: "route.call", detail: "planted-detail-7f3a" });
});
`,
  );
  const run = Bun.spawnSync(["bun", "test", file], {
    cwd: ROOT,
    // The child's preload claims its own app ports and state home. Bun
    // leaves out "(pass)" lines when the env names an AI agent.
    env: Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) =>
          !key.startsWith("ISOMUX_TEST_") &&
          !AGENT_ENV.has(key) &&
          key !== "ISOMUX_HOME",
      ),
    ),
    stdout: "pipe",
    stderr: "pipe",
  });
  const out = `${run.stdout.toString()}${run.stderr.toString()}`;
  expect(run.exitCode).not.toBe(0);
  expect(out).toMatch(/\(pass\) clean case/);
  expect(out).toMatch(/\(fail\) planted case/);
  expect(out).toContain("planted-detail-7f3a");
}, 30_000);
