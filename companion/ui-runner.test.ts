// The runner of the companion's own windows: it knows their pids while they
// run (an agent must never use them), and starts them with no console.
import { test, expect, afterAll, spyOn } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  MAC_LOG_SCRIPT,
  MAC_MESSAGE_SCRIPT,
  createUiRunner,
  showLog,
  showMessage,
} from "./ui-runner";
import { expectMacWindow, macRunner } from "./test-fixtures/mac-ui";

const dir = mkdtempSync(join(tmpdir(), "companion-ui-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const fake = join(import.meta.dir, "test-fixtures", "fake-ui.ts");
let n = 0;
function child(mode: string) {
  const out = join(dir, `seen-${++n}.json`);
  const seen = () =>
    JSON.parse(readFileSync(out, "utf8")) as {
      argv: string[];
      env: Record<string, string>;
      pid: number;
    };
  return { command: [process.execPath, fake, out, mode], seen };
}

test("the runner owns a window's process while it runs, and not after", async () => {
  const runner = createUiRunner();
  const c = child("hang");
  const proc = runner.spawn(c.command);
  expect(runner.owns(proc.pid)).toBe(true);
  expect(runner.owns(process.pid)).toBe(false);
  proc.kill("SIGKILL");
  await proc.exited;
  expect(runner.owns(proc.pid)).toBe(false);
});

test("every window starts with no console", async () => {
  const runner = createUiRunner();
  const spawn = spyOn(Bun, "spawn");
  try {
    await runner.spawn(child("exit:0").command).exited;
    expect(spawn.mock.calls).toHaveLength(1);
    expect(
      (spawn.mock.calls[0][1] as { windowsHide?: boolean }).windowsHide,
    ).toBe(true);
  } finally {
    spawn.mockRestore();
  }
});

test("a message reaches its window only in the environment, and resolves when the window closes", async () => {
  const runner = createUiRunner();
  const hostile = "x'; Start-Process calc; $(Remove-Item C:\\) `n";
  const c = child("sleep:150");
  await showMessage(hostile, {
    platform: "linux",
    runner,
    command: c.command,
  });
  const seen = c.seen();
  expect(Object.values(seen.env)).toContain(hostile);
  expect(seen.argv.join(" ")).not.toContain("Start-Process");
  // Closed: the process is gone when the promise resolves.
  expect(() => process.kill(seen.pid, 0)).toThrow();
});

test("a message window that fails or cannot start still resolves", async () => {
  const runner = createUiRunner();
  const c = child("exit:3");
  await showMessage("x", { platform: "linux", runner, command: c.command });
  expect(c.seen().argv).toContain("exit:3");
  await showMessage("x", {
    platform: "linux",
    runner,
    command: [join(dir, "no-such-program")],
  });
});

// Windows starts every child of the runner hidden, and WinForms shows a form
// with that flag: a form script that does not show its form again opens a
// window nobody sees, and the grant prompt then times out as Deny.
test("every form the companion shows is shown again before it waits on it", async () => {
  const modules = await Promise.all([
    import("./ui-runner"),
    import("./prompt"),
    import("./pair-dialog"),
    import("./tray"),
  ]);
  const forms = modules
    .flatMap((m) => Object.values(m))
    .filter(
      (v): v is string => typeof v === "string" && v.includes(".ShowDialog()"),
    );
  expect(forms.length).toBeGreaterThanOrEqual(3);
  for (const script of forms) {
    const shown = script.lastIndexOf("Show-IsomuxForm $form");
    expect(script).toContain("function Show-IsomuxForm");
    expect(shown).toBeGreaterThan(script.indexOf("function Show-IsomuxForm"));
    expect(shown).toBeLessThan(script.indexOf(".ShowDialog()"));
  }
});

// Text an AppleScript or JXA string could be broken out of.
const MAC_HOSTILE = 'x" & (do shell script "touch /tmp/pwned") & "\\" `y`';

test("Mac: a message is an osascript window with its text only in the environment, and resolves when it closes", async () => {
  const c = child("sleep:150");
  const { runner, asked } = macRunner(c.command);
  await showMessage(MAC_HOSTILE, { platform: "darwin", runner });
  expect(asked).toHaveLength(1);
  expectMacWindow(asked[0], MAC_MESSAGE_SCRIPT, { jxa: false });
  expect(Object.values(asked[0].env)).toContain(MAC_HOSTILE);
  // Closed: the process is gone when the promise resolves.
  expect(() => process.kill(c.seen().pid, 0)).toThrow();
});

test("Mac: the activity log is a JXA window of the companion; the paths reach it only in the environment", async () => {
  const c = child("hang");
  const { runner, asked } = macRunner(c.command);
  const path = `/Users/o'brien/${MAC_HOSTILE}/activity.log`;
  const oldPath = `/Users/o'brien/${MAC_HOSTILE}/activity.old.log`;
  showLog({ platform: "darwin", runner, path, oldPath });
  expect(asked).toHaveLength(1);
  expectMacWindow(asked[0], MAC_LOG_SCRIPT, { jxa: true });
  const values = Object.values(asked[0].env);
  expect(values).toContain(path);
  expect(values).toContain(oldPath);
  // An agent must never use it: the runner owns it while it shows.
  let pid = 0;
  for (let i = 0; i < 400 && !pid; i++) {
    try {
      pid = c.seen().pid;
    } catch {
      await Bun.sleep(5);
    }
  }
  expect(runner.owns(pid)).toBe(true);
  runner.killAll();
});
