// Live tier: the companion's checks in front of the real Cua Driver (Linux
// build, X11 under Xvfb), on an xmessage window. Runs only with
// ISOMUX_TEST_COMPUTER=1 and CUA_DRIVER_BIN=<path to the pinned linux cua-driver>;
// it spends no model tokens, so it has its own gate, not ISOMUX_TEST_LIVE.
import { test, expect, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Subprocess } from "bun";
import { McpClient } from "./mcp";
import { DRIVER_MCP_ARGS } from "./driver";
import { createResolver } from "./identity";
import { createCore, type PromptAnswer } from "./core";
import { GrantStore, appKey } from "./grants";

const BIN = process.env.CUA_DRIVER_BIN;
const LIVE = process.env.ISOMUX_TEST_COMPUTER === "1" && !!BIN;
const dir = mkdtempSync(join(tmpdir(), "companion-live-"));
const children: Subprocess[] = [];
let driver: McpClient | undefined;
afterAll(() => {
  driver?.close();
  for (const c of children) c.kill();
  rmSync(dir, { recursive: true, force: true });
});

test.skipIf(!LIVE)(
  "a denied app gets nothing; an allowed app's button is pressed in the background",
  async () => {
    const display = `:${200 + (process.pid % 500)}`;
    children.push(
      Bun.spawn(["Xvfb", display, "-screen", "0", "1280x720x24"], {
        stdout: "ignore",
        stderr: "ignore",
      }),
    );
    await Bun.sleep(500);
    const env = { DISPLAY: display, HOME: dir, DO_NOT_TRACK: "1" };
    const message = Bun.spawn(
      [
        "xmessage",
        "-name",
        "isotest",
        "-buttons",
        "Okay:0,Cancel:1",
        "Hello from the test",
      ],
      {
        env: { ...process.env, ...env },
        stdout: "ignore",
        stderr: "ignore",
      },
    );
    children.push(message);
    await Bun.sleep(500);
    driver = await McpClient.spawn([BIN!, ...DRIVER_MCP_ARGS], {
      env: { ...process.env, ...env } as Record<string, string>,
      timeoutMs: 30_000,
    });
    const resolver = createResolver({
      platform: "linux",
      listWindows: async () => {
        const r = await driver!.call("list_windows", {});
        return (r.structured?.windows ?? []) as {
          window_id: number;
          pid: number;
        }[];
      },
    });
    let answer: PromptAnswer = "deny";
    const prompts: string[] = [];
    const grants = new GrantStore(join(dir, "grants.json"));
    const core = createCore({
      driver: driver!,
      resolveWindow: (id) => resolver.resolveWindow(id),
      prompt: (_agent, app) => {
        prompts.push(app.exePath);
        return Promise.resolve(answer);
      },
      grants,
      log: () => {},
      ownProcess: () => false,
    });
    let id = 0;
    const call = (
      action: "apps" | "state" | "click",
      args: Record<string, unknown> = {},
    ) =>
      core.handleCall({
        kind: "call",
        id: String(++id),
        agent: { id: "a", name: "Live" },
        action,
        args,
      });

    // The window map can lag the new process under load: poll for it.
    let window: number | undefined;
    for (let i = 0; i < 50 && window === undefined; i++) {
      const windows = (await driver.call("list_windows", { pid: message.pid }))
        .structured?.windows as
        { window_id: number; pid: number }[] | undefined;
      window = windows?.[0]?.window_id;
      if (window === undefined) await Bun.sleep(100);
    }
    expect(window).toBeDefined();
    const resolved = await resolver.resolveWindow(window!);
    expect(resolved?.pid).toBe(message.pid);
    expect(resolved?.identity.exeName).toBe("xmessage");

    // Denied: the click never reaches the window.
    expect((await call("click", { window, x: 25, y: 38 })).ok).toBe(false);
    expect(prompts).toEqual([resolved!.identity.exePath]);
    await Bun.sleep(300);
    expect(message.exitCode).toBeNull();

    // Allowed until restart: state, then a background pixel click on Okay.
    answer = "session";
    expect((await call("state", { window })).ok).toBe(true);
    expect(grants.grants().session.has(appKey(resolved!.identity))).toBe(true);
    expect((await call("click", { window, x: 25, y: 38 })).ok).toBe(true);
    expect(
      await Promise.race([
        message.exited,
        Bun.sleep(5000).then(() => "still running"),
      ]),
    ).toBe(0);
  },
  60_000,
);
