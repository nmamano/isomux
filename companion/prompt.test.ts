// The first-use prompt runs in a child; names from outside reach it only in
// its environment, and anything but a clear answer is Deny.
import { test, expect, afterAll, jest } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { MAC_PROMPT_SCRIPT, createPrompt, macCommand } from "./prompt";
import { createUiRunner } from "./ui-runner";
import { charmap, cmd } from "./test-fixtures/apps";

const dir = mkdtempSync(join(tmpdir(), "companion-prompt-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const child = join(import.meta.dir, "test-fixtures", "fake-prompt.ts");
let n = 0;
function prompt(mode: string) {
  const out = join(dir, `seen-${++n}.json`);
  // The companion's one runner: it knows the prompt's pid while it shows.
  const runner = createUiRunner();
  const ask = createPrompt({
    platform: "linux",
    command: [process.execPath, child, mode, out],
    runner,
  });
  const seen = () =>
    JSON.parse(readFileSync(out, "utf8")) as {
      argv: string[];
      agent?: string;
      app?: string;
      whole?: string;
      pid: number;
    };
  // Resolves once the child has started and written what it saw.
  const started = async () => {
    for (let i = 0; i < 200 && !existsSync(out); i++) await Bun.sleep(10);
    for (let i = 0; i < 50; i++) {
      try {
        return seen();
      } catch {
        await Bun.sleep(10);
      }
    }
    throw new Error("the prompt child never started");
  };
  // The same, with no timer: it works while timers are fake.
  const startedNoTimer = async () => {
    for (let i = 0; i < 200_000; i++) {
      try {
        if (await Bun.file(out).exists()) return seen();
      } catch {
        // Not all written yet.
      }
    }
    throw new Error("the prompt child never started");
  };
  return { ask, seen, started, startedNoTimer, runner };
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

// The prompt has no time limit (task 157aed42): it stays until the member
// answers or the companion exits (killAll), which is Deny.
test("no clock closes the prompt: it waits for the member, and the companion's exit closes it as Deny", async () => {
  const p = prompt("hang");
  let pending!: Promise<string>;
  let pid = 0;
  jest.useFakeTimers();
  try {
    pending = p.ask({ id: "a", name: "Helper" }, charmap);
    pid = (await p.startedNoTimer()).pid;
    // A day passes for every timer the prompt armed.
    jest.advanceTimersByTime(24 * 60 * 60 * 1000);
  } finally {
    jest.useRealTimers();
  }
  const early = await Promise.race([
    pending,
    Bun.sleep(300).then(() => "still open" as const),
  ]);
  expect(early).toBe("still open");
  expect(p.runner.owns(pid)).toBe(true);
  // Signal 0 checks for the process without touching it; it throws when
  // the process is gone.
  process.kill(pid, 0);
  p.runner.killAll();
  expect(await pending).toBe("deny");
  expect(p.runner.owns(pid)).toBe(false);
  await Bun.sleep(100);
  expect(() => process.kill(pid, 0)).toThrow();
});

test("the whole-computer line is asked for only for an app that reaches the whole computer", async () => {
  // The companion's own environment never turns the line on or off.
  const before = process.env.ISOMUX_WHOLE;
  try {
    process.env.ISOMUX_WHOLE = "1";
    const plain = prompt("deny");
    await plain.ask({ id: "a", name: "Helper" }, charmap);
    expect(plain.seen().app).toContain(charmap.name);
    expect(plain.seen().whole).not.toBe("1");
    delete process.env.ISOMUX_WHOLE;
    const shell = prompt("deny");
    await shell.ask({ id: "a", name: "Helper" }, cmd);
    expect(shell.seen().app).toContain(cmd.name);
    expect(shell.seen().whole).toBe("1");
  } finally {
    if (before === undefined) delete process.env.ISOMUX_WHOLE;
    else process.env.ISOMUX_WHOLE = before;
  }
});

test("the prompt is the companion's own process while it shows, and not after an answer", async () => {
  const p = prompt("slow");
  const pending = p.ask({ id: "a", name: "Helper" }, charmap);
  const { pid } = await p.started();
  expect(p.runner.owns(pid)).toBe(true);
  expect(await pending).toBe("session");
  expect(p.runner.owns(pid)).toBe(false);
});

test("a prompt that crashes is not the companion's own process after it", async () => {
  const p = prompt("crash");
  expect(await p.ask({ id: "a", name: "Helper" }, charmap)).toBe("deny");
  // The child ran: it wrote what it saw before it exited.
  expect(p.seen().pid).toBeGreaterThan(0);
  expect(p.runner.owns(p.seen().pid)).toBe(false);
});

// The Mac prompt (task 545c377a) cannot run here; the live run on a Mac
// shows the dialog. What can be checked here: the program is fixed, it
// shows a plain display dialog with no tell block (a tell to another app
// would put the window in that app's process, out of the pid rule), and it
// reads the names and the warning switch from its environment.
test("the Mac prompt is a fixed osascript program that reads the names from its environment", () => {
  const argv = macCommand();
  expect(argv[0]).toBe("/usr/bin/osascript");
  expect(macCommand()).toEqual(argv);
  expect(argv.join("\n")).toContain(MAC_PROMPT_SCRIPT.trim().split("\n")[0]);
  const script = MAC_PROMPT_SCRIPT;
  expect(script).toContain("display dialog");
  expect(/\btell\b/i.test(script)).toBe(false);
  for (const name of ["ISOMUX_AGENT", "ISOMUX_APP", "ISOMUX_WHOLE"])
    expect(script).toContain(`system attribute "${name}"`);
  // No time limit (task 157aed42): no giving up, and an AppleEvent timeout
  // (120 s by default) cannot end the dialog as Deny.
  expect(/giving up/i.test(script)).toBe(false);
  const limit = /with timeout of (\d+) seconds/.exec(script);
  expect(Number(limit?.[1])).toBeGreaterThanOrEqual(24 * 60 * 60);
  // No shell from the script: names stay text.
  expect(/do shell script/i.test(script)).toBe(false);
  // The script itself prints the answer the companion reads.
  for (const answer of ["session", "always", "deny"])
    expect(script).toContain(`"${answer}"`);
});
