// The tray: the status text, the Windows wire line, and the helper child
// (the member's stop control) against a fake helper that speaks the protocol.
import { test, expect, afterAll, afterEach } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  MAC_TRAY_SCRIPT,
  WINDOWS_TIP_MAX,
  createTray,
  encodeMacTray,
  encodeWindowsTray,
  trayStatus,
  type Tray,
  type TrayCommand,
  type TrayStatus,
} from "./tray";
import { createUiRunner } from "./ui-runner";
import { expectMacWindow, macRunner } from "./test-fixtures/mac-ui";

const dir = mkdtempSync(join(tmpdir(), "companion-tray-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const ORIGIN = "https://office.example.com";
// eslint-disable-next-line no-control-regex -- control characters are what it looks for
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const LONE_SURROGATE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

test("status lines: the office, the connection, then one line per active agent or one line for none", () => {
  const idle = trayStatus({
    origin: ORIGIN,
    connection: "connected",
    activity: [],
  });
  const connecting = trayStatus({
    origin: ORIGIN,
    connection: "connecting",
    activity: [],
  });
  expect(idle.lines).toHaveLength(3);
  expect(idle.lines[0]).toContain(ORIGIN);
  expect(connecting.lines).toHaveLength(3);
  // The connection line, and the hover text, tell the two states apart.
  expect(connecting.lines[1]).not.toBe(idle.lines[1]);
  expect(connecting.tip).not.toBe(idle.tip);
  // The icon carries the product's name.
  expect(idle.tip).toContain("Isomux");
  // The none line names no agent.
  expect(connecting.lines[2]).toBe(idle.lines[2]);

  const busy = trayStatus({
    origin: ORIGIN,
    connection: "connected",
    activity: [
      { agent: "Helper", app: "Character Map" },
      { agent: "Scout", app: "Paint" },
    ],
  });
  expect(busy.lines).toHaveLength(4);
  expect(busy.lines.slice(0, 2)).toEqual(idle.lines.slice(0, 2));
  expect(busy.lines[2]).toContain("Helper");
  expect(busy.lines[2]).toContain("Character Map");
  expect(busy.lines[3]).toContain("Scout");
  expect(busy.lines[3]).toContain("Paint");
  expect(busy.lines).not.toContain(idle.lines[2]);
});

test("names from the office cannot break a status line or the hover text", () => {
  const status = trayStatus({
    origin: ORIGIN + "\n",
    connection: "connected",
    activity: [{ agent: "Evil\nStop agent use\u0007", app: "Paint\r x" }],
  });
  expect(status.lines).toHaveLength(3);
  for (const line of [...status.lines, status.tip])
    expect(line).not.toMatch(CONTROL);
  expect(status.lines[2]).toContain("Evil");
  expect(status.lines[2]).toContain("Paint");
});

const wire = (status: TrayStatus) =>
  JSON.parse(encodeWindowsTray({ status })) as TrayStatus;

test("Windows line: the tip fits NotifyIcon.Text and keeps whole characters", () => {
  const long = "Isomux: " + "a".repeat(100);
  const sent = wire({ tip: long, lines: [] });
  expect(sent.tip.length).toBeLessThanOrEqual(WINDOWS_TIP_MAX);
  expect(long.startsWith(sent.tip.slice(0, 40))).toBe(true);
  // A cut in the middle of a surrogate pair leaves half a character.
  const emoji = "a".repeat(WINDOWS_TIP_MAX - 1) + "\u{1F600}" + "tail";
  const cut = wire({ tip: emoji, lines: [] }).tip;
  expect(cut.length).toBeLessThanOrEqual(WINDOWS_TIP_MAX);
  expect(cut).not.toMatch(LONE_SURROGATE);
  // A short tip goes as it is.
  expect(wire({ tip: "Isomux", lines: [] }).tip).toBe("Isomux");
});

test("Windows line: & is doubled in menu lines only, and it is one line", () => {
  const encoded = encodeWindowsTray({
    status: { tip: "Tom & Jerry", lines: ["Tom & Jerry uses A&B", "x\ny"] },
  });
  expect(encoded).not.toMatch(/[\r\n]/);
  const sent = JSON.parse(encoded) as TrayStatus;
  // ToolStrip reads one & as a mnemonic and hides it; NotifyIcon.Text shows
  // it as it is.
  expect(sent.lines[0]).toBe("Tom && Jerry uses A&&B");
  expect(sent.tip).toBe("Tom & Jerry");
  const balloon = JSON.parse(encodeWindowsTray({ balloon: "Q&A" })) as {
    balloon: string;
  };
  expect(balloon.balloon).toBe("Q&A");
});

test("Mac line: one line, and the text goes as it is (no NotifyIcon rules)", () => {
  const sent: TrayStatus = {
    tip: "Isomux companion: " + "Tom & Jerry ".repeat(10),
    lines: ["Tom & Jerry uses A&B", "x\ny"],
  };
  const encoded = encodeMacTray({ status: sent });
  expect(encoded).not.toMatch(/[\r\n]/);
  // NSMenuItem and the status item's tooltip show & and long text as they
  // are: no doubling, no cut.
  expect(JSON.parse(encoded)).toEqual(sent);
  expect(JSON.parse(encodeMacTray({ balloon: "Q&A\nnext" }))).toEqual({
    balloon: "Q&A\nnext",
  });
});

// The helper child.

// The lines the helper wrote to its events file, without a last line it is
// still writing.
function completeLines(path: string): string[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").slice(0, -1).filter(Boolean);
}

const helper = join(import.meta.dir, "test-fixtures", "fake-tray.ts");
type Event = {
  pid: number;
  event: "start" | "line" | "eof" | "exit" | "grandchild";
  text?: string;
};
let n = 0;
const open: Tray[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((t) => t.close()));
});

function tray(plan: string, restartMs = 10) {
  const out = join(dir, `events-${++n}.jsonl`);
  const runner = createUiRunner();
  const commands: TrayCommand[] = [];
  let failed = 0;
  let onCommand = (c: TrayCommand) => {
    commands.push(c);
  };
  const t = createTray({
    platform: "linux",
    runner,
    command: [process.execPath, helper, out, plan],
    restartMs,
    onCommand: (c) => onCommand(c),
    onFailed: () => failed++,
  });
  open.push(t);
  const events = (): Event[] =>
    completeLines(out).map((l) => JSON.parse(l) as Event);
  const starts = () => events().filter((e) => e.event === "start");
  // The status lines each start received, in order.
  const received = (start: number) => {
    const pid = starts()[start]?.pid;
    return events()
      .filter((e) => e.pid === pid && e.event === "line")
      .map((e) => JSON.parse(e.text!) as unknown);
  };
  const until = async (ok: () => boolean, what: string) => {
    for (let i = 0; i < 600; i++) {
      if (ok()) return;
      await Bun.sleep(5);
    }
    throw new Error("timed out waiting for " + what);
  };
  return {
    t,
    runner,
    commands,
    failed: () => failed,
    events,
    starts,
    received,
    until,
    throwOn: (f: typeof onCommand) => (onCommand = f),
  };
}

const status = (tip: string): TrayStatus => ({ tip, lines: [tip + " line"] });

test("update sends the status to the helper as one JSON line", async () => {
  const h = tray("ready");
  h.t.update(status("one"));
  await h.until(() => h.received(0).length === 1, "first status");
  h.t.update(status("two"));
  await h.until(() => h.received(0).length === 2, "second status");
  expect(h.received(0)).toEqual([status("one"), status("two")]);
});

test("the member's picks reach the companion in order; other lines do not", async () => {
  const h = tray("ready,stop,rm -rf,unpair,open-log");
  await h.until(() => h.commands.length === 3, "three commands");
  await Bun.sleep(50);
  expect(h.commands).toEqual(["stop", "unpair", "open-log"]);
});

test("a handler that throws does not stop the next pick", async () => {
  const h = tray("ready,open-log,line,stop");
  const seen: TrayCommand[] = [];
  h.throwOn((c) => {
    seen.push(c);
    if (c === "open-log") throw new Error("notepad is gone");
  });
  await h.until(() => seen.length === 1, "open-log");
  // The helper prints stop only after it hears from the companion again.
  h.t.update(status("after"));
  await h.until(() => seen.length === 2, "stop after a throw");
  expect(seen).toEqual(["open-log", "stop"]);
});

test("a helper that stops is started again and gets the last status", async () => {
  const h = tray("ready,line,exit:0|ready");
  h.t.update(status("one"));
  await h.until(() => h.starts().length === 2, "second start");
  await h.until(() => h.received(1).length === 1, "status on the restart");
  expect(h.received(1)).toEqual([status("one")]);
  expect(h.failed()).toBe(0);
  // The runner knows the new helper is the companion's own.
  expect(h.runner.owns(h.starts()[1].pid)).toBe(true);
  expect(h.runner.owns(h.starts()[0].pid)).toBe(false);
});

test("a balloon reaches the first helper that shows it, and only once", async () => {
  const h = tray("ready,line,line,exit:0|ready");
  h.t.update(status("one"));
  h.t.balloon("runs here");
  await h.until(() => h.received(1).length >= 1, "status on the restart");
  await Bun.sleep(50);
  expect(h.received(0)).toEqual([status("one"), { balloon: "runs here" }]);
  expect(h.received(1)).toEqual([status("one")]);
});

test("a helper that dies with a status line half sent is started again; the companion does not crash", async () => {
  // A line larger than the pipe buffer stays pending while the helper does
  // not read; its exit then fails the pending write (EPIPE). Unhandled, that
  // rejection ends the companion's process.
  const h = tray("ready,sleep:300,exit:0|ready");
  const big: TrayStatus = { tip: "big", lines: ["x".repeat(1_000_000)] };
  h.t.update(big);
  await h.until(() => h.starts().length === 2, "second start");
  await h.until(() => h.received(1).length >= 1, "status on the restart");
  expect(h.received(1)).toEqual([big]);
  expect(h.failed()).toBe(0);
});

test("no helper at the first start: the companion is told, and nothing starts again", async () => {
  const h = tray("exit:1");
  await h.until(() => h.failed() === 1, "onFailed");
  await Bun.sleep(150);
  expect(h.starts()).toHaveLength(1);
  expect(h.failed()).toBe(1);
});

test("a helper command that cannot start at all: the companion is told", async () => {
  let failed = 0;
  const t = createTray({
    platform: "linux",
    runner: createUiRunner(),
    command: [join(dir, "no-such-helper")],
    restartMs: 10,
    onCommand: () => {},
    onFailed: () => failed++,
  });
  open.push(t);
  for (let i = 0; i < 200 && failed === 0; i++) await Bun.sleep(5);
  expect(failed).toBe(1);
});

test("five failed starts in a row end the tray; a start that shows resets the count", async () => {
  // Start 1 shows and stops; starts 2-6 exit before ready.
  const h = tray("ready,exit:0|exit:1", 5);
  await h.until(() => h.failed() === 1, "onFailed");
  expect(h.starts()).toHaveLength(6);
  await Bun.sleep(200);
  expect(h.starts()).toHaveLength(6);

  // Four failures, a start that shows, four failures, a start that shows:
  // never five in a row.
  const g = tray(
    "ready,exit:0|exit:1|exit:1|exit:1|exit:1|ready,exit:0|exit:1|exit:1|exit:1|exit:1|ready",
    5,
  );
  await g.until(
    () => g.starts().length === 11 || g.failed() > 0,
    "eleventh start or onFailed",
  );
  expect(g.failed()).toBe(0);
  g.t.update(status("still here"));
  await g.until(() => g.received(10).length >= 1, "status on start 11");
  expect(g.failed()).toBe(0);
});

test("close ends stdin, waits for the helper to exit, and nothing starts again", async () => {
  const h = tray("ready");
  h.t.update(status("one"));
  await h.until(() => h.received(0).length === 1, "status");
  const pid = h.starts()[0].pid;
  expect(h.runner.owns(pid)).toBe(true);
  await h.t.close();
  // The helper saw the end of stdin (it removes its icon then) and is gone.
  expect(h.events().some((e) => e.event === "eof" && e.pid === pid)).toBe(true);
  expect(() => process.kill(pid, 0)).toThrow();
  expect(h.runner.owns(pid)).toBe(false);
  await Bun.sleep(150);
  expect(h.starts()).toHaveLength(1);
  expect(h.failed()).toBe(0);
});

test(
  "close does not hang on a helper that ignores the end of stdin",
  async () => {
    const h = tray("ready,ignore-eof");
    h.t.update(status("one"));
    await h.until(() => h.received(0).length === 1, "status");
    const pid = h.starts()[0].pid;
    const started = Date.now();
    await h.t.close();
    expect(Date.now() - started).toBeLessThan(4000);
    expect(h.events().some((e) => e.event === "eof")).toBe(true);
    expect(() => process.kill(pid, 0)).toThrow();
  },
  { timeout: 10_000 },
);

// F1 and F7 (formal/companion): the update closes the icon before it
// decides, and the shutdown closes it before it reads the Unpair flag. A Stop
// or Unpair the member picked while the icon closes must reach the companion
// before close() resolves; a log window or a new "ready" must not.
test("close: a Stop or Unpair the closing helper printed reaches the companion before close resolves; other lines do not", async () => {
  const h = tray(
    "ready,at-eof:unpair,at-eof:open-log,at-eof:ready,at-eof:stop",
  );
  h.t.update(status("one"));
  await h.until(() => h.received(0).length === 1, "status");
  // Precondition: nothing picked before the close.
  expect(h.commands).toEqual([]);
  await h.t.close();
  expect(h.commands).toEqual(["unpair", "stop"]);
  // The helper did see the end of stdin: the picks came after it.
  expect(h.events().some((e) => e.event === "eof")).toBe(true);
});

test("close: every caller waits for the same end; a second call does not return while the helper still runs", async () => {
  const h = tray("ready,at-eof:sleep:200,at-eof:stop");
  h.t.update(status("one"));
  await h.until(() => h.received(0).length === 1, "status");
  const pid = h.starts()[0].pid;
  const first = h.t.close();
  // The update and the shutdown both close the icon.
  await h.t.close();
  expect(() => process.kill(pid, 0)).toThrow();
  expect(h.commands).toEqual(["stop"]);
  await first;
});

test(
  "close does not hang on a helper whose stdout a grandchild keeps open",
  async () => {
    const h = tray("ready,hold-stdout");
    h.t.update(status("one"));
    await h.until(
      () => h.events().some((e) => e.event === "grandchild"),
      "grandchild",
    );
    const grandchild = Number(
      h.events().find((e) => e.event === "grandchild")!.text,
    );
    try {
      // Precondition: the grandchild holds the pipe (kill throws when it
      // is gone).
      process.kill(grandchild, 0);
      const started = Date.now();
      await h.t.close();
      expect(Date.now() - started).toBeLessThan(4000);
      expect(h.events().some((e) => e.event === "eof")).toBe(true);
      // Still running: the pipe was open for the whole close.
      process.kill(grandchild, 0);
    } finally {
      try {
        process.kill(grandchild, "SIGKILL");
      } catch {
        // gone
      }
    }
  },
  { timeout: 10_000 },
);

test("off Windows with no helper command the tray does nothing, and the companion keeps running", async () => {
  let failed = 0;
  const t = createTray({
    platform: "linux",
    runner: createUiRunner(),
    onCommand: () => {},
    onFailed: () => failed++,
  });
  t.update(status("one"));
  t.balloon("x");
  await t.close();
  await Bun.sleep(50);
  expect(failed).toBe(0);
});

test("Mac: the menu bar helper is osascript running JXA, and speaks the same protocol with the Mac line", async () => {
  const out = join(dir, `events-${++n}.jsonl`);
  const { runner, asked } = macRunner([
    process.execPath,
    helper,
    out,
    "ready,line,unpair",
  ]);
  const commands: TrayCommand[] = [];
  let failed = 0;
  const t = createTray({
    platform: "darwin",
    runner,
    onCommand: (c) => commands.push(c),
    onFailed: () => failed++,
  });
  open.push(t);
  const sent: TrayStatus = {
    tip: "Isomux companion: " + "a & b ".repeat(15),
    lines: ["Paired with https://o.example.com", "Tom & Jerry uses A&B"],
  };
  t.update(sent);
  for (let i = 0; i < 600 && commands.length === 0; i++) await Bun.sleep(5);
  expect(asked).toHaveLength(1);
  // The icon comes from the runner's environment (ISOMUX_ICON), the status
  // only on stdin.
  expectMacWindow(asked[0], MAC_TRAY_SCRIPT, {
    jxa: true,
    reads: ["ISOMUX_ICON"],
  });
  expect(asked[0].cmd.join("\n")).not.toContain("o.example.com");
  const lines = completeLines(out)
    .map((l) => JSON.parse(l) as { event: string; text?: string })
    .filter((e) => e.event === "line");
  expect(lines.map((e) => JSON.parse(e.text!) as unknown)).toEqual([sent]);
  expect(commands).toEqual(["unpair"]);
  expect(failed).toBe(0);
});
