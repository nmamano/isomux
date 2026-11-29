// The first-run pairing dialog runs in a child: the key comes back on its
// stdout, Cancel is null, and the error line reaches it only as data.
import { test, expect, afterAll } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { MAC_PAIR_SCRIPT, createPairDialog } from "./pair-dialog";
import { parsePairingKey } from "./office";
import { createUiRunner } from "./ui-runner";
import { expectMacWindow, macRunner } from "./test-fixtures/mac-ui";

const dir = mkdtempSync(join(tmpdir(), "companion-pair-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const fake = join(import.meta.dir, "test-fixtures", "fake-ui.ts");
let n = 0;
function dialog(mode: string) {
  const out = join(dir, `seen-${++n}.json`);
  const runner = createUiRunner();
  const ask = createPairDialog({
    platform: "linux",
    runner,
    command: [process.execPath, fake, out, mode],
  });
  const seen = () =>
    JSON.parse(readFileSync(out, "utf8")) as {
      argv: string[];
      env: Record<string, string>;
      pid: number;
    };
  return { ask, seen, runner };
}

const KEY = "https://office.example.com#abc_DEF-123";

test("the key the member enters comes back", async () => {
  const d = dialog("print:" + KEY);
  const text = await d.ask();
  expect(text).not.toBeNull();
  expect(parsePairingKey(text!)).toEqual({
    origin: "https://office.example.com",
    code: "abc_DEF-123",
  });
  // No error line on a first ask.
  expect(d.seen().env.ISOMUX_ERROR ?? "").toBe("");
});

test("Cancel is null", async () => {
  expect(await dialog("exit:1").ask()).toBeNull();
});

test("the error line reaches the dialog only in its environment", async () => {
  const hostile = "x'; Start-Process calc; $(Remove-Item C:\\) `n";
  const d = dialog("exit:1");
  await d.ask(hostile);
  const seen = d.seen();
  expect(seen.env.ISOMUX_ERROR).toBe(hostile);
  expect(seen.argv.join(" ")).not.toContain("Start-Process");
  // The dialog is a window of the companion while it is open; closed now.
  expect(d.runner.owns(seen.pid)).toBe(false);
});

test("Mac: the pairing dialog is an osascript window: the key comes back, Cancel is null, texts only in its environment", async () => {
  const hostile = 'x" & (do shell script "touch /tmp/pwned") & "';
  const pair = (mode: string) => {
    const out = join(dir, `seen-${++n}.json`);
    const mac = macRunner([process.execPath, fake, out, mode]);
    return {
      ...mac,
      ask: createPairDialog({ platform: "darwin", runner: mac.runner }),
    };
  };
  const ok = pair("print:" + KEY);
  const text = await ok.ask();
  expect(ok.asked).toHaveLength(1);
  expect(parsePairingKey(text ?? "")).toEqual({
    origin: "https://office.example.com",
    code: "abc_DEF-123",
  });
  expectMacWindow(ok.asked[0], MAC_PAIR_SCRIPT, { jxa: false });

  const cancel = pair("exit:1");
  expect(await cancel.ask(hostile)).toBeNull();
  expect(Object.values(cancel.asked[0].env)).toContain(hostile);
  expectMacWindow(cancel.asked[0], MAC_PAIR_SCRIPT, { jxa: false });
});
