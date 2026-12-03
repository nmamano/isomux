// The first-use prompt runs in a child; names from outside reach it only in
// its environment, and anything but a clear answer is Deny.
import { test, expect, afterAll } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createPrompt } from "./prompt";
import { charmap } from "./test-fixtures/apps";

const dir = mkdtempSync(join(tmpdir(), "companion-prompt-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const child = join(import.meta.dir, "test-fixtures", "fake-prompt.ts");
let n = 0;
function prompt(mode: string, timeoutMs = 5000) {
  const out = join(dir, `seen-${++n}.json`);
  const ask = createPrompt({
    platform: "linux",
    timeoutMs,
    command: [process.execPath, child, mode, out],
  });
  const seen = () =>
    JSON.parse(readFileSync(out, "utf8")) as {
      argv: string[];
      agent?: string;
      app?: string;
      pid: number;
    };
  return { ask, seen };
}

test.each(["session", "always", "deny"] as const)(
  "the child's answer %p is the answer",
  async (answer) => {
    const p = prompt(answer);
    expect(await p.ask({ id: "a", name: "Helper" }, charmap)).toBe(answer);
  },
);

test("agent and app names reach the child only in its environment", async () => {
  const hostile = "x'; Start-Process calc; $(Remove-Item C:\\) `n";
  const p = prompt("deny");
  await p.ask(
    { id: "a", name: hostile },
    { ...charmap, name: hostile + "app" },
  );
  const seen = p.seen();
  expect(seen.agent).toBe(hostile);
  expect(seen.app).toContain(hostile + "app");
  expect(seen.argv.join(" ")).not.toContain("Start-Process");
});

test.each(["crash", "maybe"])(
  "a child that does not answer clearly (%p) is Deny",
  async (mode) => {
    expect(await prompt(mode).ask({ id: "a", name: "Helper" }, charmap)).toBe(
      "deny",
    );
  },
);

test("no answer in time is Deny, and the prompt is closed", async () => {
  const p = prompt("hang", 300);
  const started = Date.now();
  expect(await p.ask({ id: "a", name: "Helper" }, charmap)).toBe("deny");
  expect(Date.now() - started).toBeLessThan(3000);
  const { pid } = p.seen();
  await Bun.sleep(100);
  // Signal 0 checks for the process without touching it.
  expect(() => process.kill(pid, 0)).toThrow();
});
