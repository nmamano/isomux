// The Windows check of the companion: the parts no Linux test reaches.
// Build: bun build --compile --target=bun-windows-x64 companion/scripts/windows-check.ts --outfile windows-check.exe
// Run it in the member's interactive session (not Session 0), with the
// commit it was built from as its argument. It opens Calculator and
// Settings, shows the grant prompt once and leaves it unanswered, then closes
// what it opened and removes its folder. Exit 0 = every check passed.
//
// It shows: standalone `cua-driver mcp` runs; a driver window_id is the HWND;
// Calculator and Settings resolve to different AUMIDs although both belong
// to ApplicationFrameHost.exe; Calculator (hosted by ApplicationFrameHost)
// and Paint (a packaged process) are packaged; a Calculator grant reaches
// Calculator, and Settings and Paint each get their own prompt and are
// refused on Deny; the prompt names the app, shows a hostile agent name as
// text, its own window is refused (by pid), and no answer is Deny.
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appId, createCore, installedIdentity } from "../core";
import { DRIVER_ENV, ensureDriver } from "../driver";
import { GrantStore, NEVER_LIST, appKey } from "../grants";
import { createResolver, loadWin32 } from "../identity";
import { McpClient } from "../mcp";
import { createPrompt } from "../prompt";

const CALCULATOR = "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App";
const SETTINGS =
  "windows.immersivecontrolpanel_cw5n1h2txyewy!microsoft.windows.immersivecontrolpanel";
const PAINT = "Microsoft.Paint_8wekyb3d8bbwe!App";
// If the prompt ran the agent name as code, this file would exist.
const MARKER = join(tmpdir(), `isomux-check-${randomBytes(6).toString("hex")}`);
const HOSTILE = `x'; New-Item -Path '${MARKER}'; $(New-Item -Path '${MARKER}') \`n`;

let failures = 0;
const check = (name: string, pass: boolean, detail = "") => {
  if (!pass) failures++;
  console.log(
    `${pass ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`,
  );
};

type Win = {
  window_id: number;
  pid: number;
  title?: string;
  app_name?: string;
};

async function main() {
  console.log(`windows-check for commit ${process.argv[2] ?? "(none given)"}`);
  if (process.platform !== "win32") throw new Error("run this on Windows");
  const dir = mkdtempSync(join(tmpdir(), "isomux-check-"));
  const opened: number[] = [];
  const ffi = (() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { dlopen, FFIType } = require("bun:ffi") as typeof import("bun:ffi");
    return dlopen("user32.dll", {
      PostMessageW: {
        args: [FFIType.u64, FFIType.u32, FFIType.u64, FFIType.i64],
        returns: FFIType.i32,
      },
    }).symbols;
  })();
  let driver: McpClient | undefined;
  try {
    const exe = await ensureDriver(dir);
    driver = await McpClient.spawn([exe, "mcp"], {
      env: DRIVER_ENV,
      timeoutMs: 60_000,
    });
    check("standalone cua-driver mcp answers", true);
    const listWindows = async (): Promise<Win[]> =>
      ((await driver!.call("list_windows", {})).structured?.windows ??
        []) as Win[];

    const launch = async (aumid: string) => {
      const r = await driver!.call("launch_app", { aumid });
      await Bun.sleep(2500);
      return r;
    };
    const before = new Set((await listWindows()).map((w) => w.window_id));
    await launch(CALCULATOR);
    await launch(SETTINGS);
    await launch(PAINT);
    // Only windows this check opened are closed at the end. An app that was
    // already running (Settings often is) keeps its window, and it counts.
    const win32 = loadWin32();
    // As main.ts reads list_apps: open starts an app by this id.
    const installed = async () =>
      (
        ((await driver!.call("list_apps", {})).structured?.apps ??
          []) as Record<string, unknown>[]
      )
        .map(installedIdentity)
        .filter((app) => app !== null);
    const apps = await installed();
    for (const aumid of [CALCULATOR, PAINT]) {
      const app = apps.find(
        (a) => a.aumid?.toLowerCase() === aumid.toLowerCase(),
      );
      check(
        `list_apps gives ${aumid} as a packaged app id that open can start`,
        !!app && app.packaged === true && appId(app) === app.aumid,
        app ? `name ${app.name}` : "not listed",
      );
    }
    const resolver = createResolver({
      platform: "win32",
      listWindows,
      listApps: installed,
    });
    const found: Record<
      string,
      { window: Win; aumid?: string; pid: number; packaged: boolean }
    > = {};
    const wanted = [
      ["calc", CALCULATOR],
      ["settings", SETTINGS],
      ["paint", PAINT],
    ] as const;
    const seen = new Set<number>();
    for (let i = 0; i < 10 && Object.keys(found).length < wanted.length; i++) {
      if (i) await Bun.sleep(1000);
      for (const w of await listWindows()) {
        const raw = win32.resolve(w.window_id);
        const match = wanted.find(
          ([, aumid]) => raw?.aumid?.toLowerCase() === aumid.toLowerCase(),
        );
        if (!raw || !match || seen.has(w.window_id)) continue;
        seen.add(w.window_id);
        // Only a new window of these three apps: never one the member opened.
        if (!before.has(w.window_id)) opened.push(w.window_id);
        check(
          `window_id ${w.window_id} is an HWND of the same process`,
          raw.pid === w.pid,
          `ffi pid ${raw.pid}, driver pid ${w.pid}, exe ${raw.exePath}`,
        );
        console.log(
          `  window ${w.window_id}: aumid ${raw.aumid ?? "-"}, packaged:${raw.packaged}`,
        );
        found[match[0]] ??= {
          window: w,
          aumid: raw.aumid,
          pid: raw.pid,
          packaged: raw.packaged,
        };
      }
    }
    check("Calculator window found by its AUMID", !!found.calc);
    check("Settings window found by its AUMID", !!found.settings);
    check("Paint window found by its AUMID", !!found.paint);
    check(
      "Calculator is packaged (ApplicationFrameHost window)",
      found.calc?.packaged === true,
    );
    check(
      "Paint is packaged (package identity of its process)",
      found.paint?.packaged === true,
    );
    let calcIdentity: import("../grants").AppIdentity | undefined;
    if (found.calc && found.settings && found.paint) {
      const calc = await resolver.resolveWindow(found.calc.window.window_id);
      const settings = await resolver.resolveWindow(
        found.settings.window.window_id,
      );
      check(
        "Calculator and Settings have different app keys",
        !!calc &&
          !!settings &&
          appKey(calc.identity) !== appKey(settings.identity),
        `${calc?.identity.exeName} / ${settings?.identity.exeName}`,
      );
      calcIdentity = calc?.identity;
      const grants = new GrantStore(join(dir, "grants.json"));
      grants.allowAlways(appKey(calc!.identity));
      const prompts: string[] = [];
      const core = createCore({
        driver: driver,
        resolveWindow: (id) => resolver.resolveWindow(id),
        prompt: (_agent, app) => {
          prompts.push(app.name);
          return Promise.resolve("deny");
        },
        grants,
        never: { ...NEVER_LIST, pathPrefixes: [dir] },
        ownProcess: () => false,
        log: (line) => console.log(`  log: ${line}`),
      });
      let id = 0;
      const call = (window: number) =>
        core.handleCall({
          kind: "call",
          id: String(++id),
          agent: { id: "check", name: "Check" },
          action: "state",
          args: { window },
        });
      const allowed = await call(found.calc.window.window_id);
      check(
        "a Calculator grant reaches Calculator",
        allowed.ok,
        allowed.ok ? "" : allowed.error,
      );
      const asked = await call(found.settings.window.window_id);
      check(
        "a Calculator grant does not reach Settings: Settings gets its own prompt, Deny refuses",
        !asked.ok && asked.code === "app_denied" && prompts.length === 1,
        `${asked.ok ? "allowed!" : asked.code}, prompts ${prompts.length}`,
      );
      const paint = await call(found.paint.window.window_id);
      check(
        "a Calculator grant does not reach Paint: Paint gets its own prompt, Deny refuses",
        !paint.ok && prompts.length === 2,
        `${paint.ok ? "allowed!" : paint.code}, prompts ${prompts.length}`,
      );
    }

    // The real prompt for Calculator, labelled as the companion labels it,
    // left unanswered: it must show, name the app and time out as Deny.
    const promptPids = new Set<number>();
    const ask = createPrompt({
      platform: "win32",
      timeoutMs: 8000,
      pids: promptPids,
    });
    const app = calcIdentity ?? {
      exePath: "C:\\Windows\\System32\\charmap.exe",
      exeName: "charmap.exe",
      name: "Character Map",
    };
    const shown = ask(
      { id: "check", name: HOSTILE },
      {
        ...app,
        name: `${app.name} (${app.aumid ?? app.exeName})`,
      },
    );
    await Bun.sleep(4000);
    const promptWindow = (await listWindows()).find(
      (w) => w.title === "Isomux",
    );
    check("the grant prompt shows", !!promptWindow);
    if (promptWindow) {
      const state = await driver.call("get_window_state", {
        pid: promptWindow.pid,
        window_id: promptWindow.window_id,
      });
      console.log("  prompt tree:");
      for (const line of state.text.split("\n").slice(0, 40))
        console.log(`    ${line}`);
      check(
        "the hostile agent name shows as text",
        state.text.includes("New-Item"),
        "",
      );
      check(
        "the prompt names the app, not its host",
        state.text.includes("Calculator") &&
          !/ApplicationFrameHost/i.test(state.text),
      );
      const shot = state.images[0];
      if (shot)
        writeFileSync(
          join(process.cwd(), "windows-check-prompt.png"),
          Buffer.from(shot.data, "base64"),
        );
      // Its app (PowerShell) allowed, the prompt's window is still refused.
      const prompt = await resolver.resolveWindow(promptWindow.window_id);
      const grants = new GrantStore(join(dir, "grants-prompt.json"));
      if (prompt) grants.allowAlways(appKey(prompt.identity));
      let asked = 0;
      const core = createCore({
        driver,
        resolveWindow: (id) => resolver.resolveWindow(id),
        prompt: () => {
          asked++;
          return Promise.resolve("always");
        },
        grants,
        never: { ...NEVER_LIST, pathPrefixes: [dir] },
        ownProcess: (pid) => promptPids.has(pid),
        log: () => {},
      });
      const refused = await core.handleCall({
        kind: "call",
        id: "prompt",
        agent: { id: "check", name: "Check" },
        action: "state",
        args: { window: promptWindow.window_id },
      });
      check(
        "the prompt's own window is refused by its pid, its app allowed",
        !!prompt &&
          promptPids.has(prompt.pid) &&
          !refused.ok &&
          refused.code === "app_never_allowed" &&
          asked === 0,
        `${prompt?.identity.exeName}, ${refused.ok ? "allowed!" : refused.code}`,
      );
    }
    check("no answer is Deny", (await shown) === "deny");
    check("the hostile name ran nothing", !existsSync(MARKER));
  } finally {
    for (const hwnd of opened) ffi.PostMessageW(BigInt(hwnd), 0x0010, 0n, 0n);
    driver?.close();
    await Bun.sleep(1000);
    rmSync(dir, { recursive: true, force: true });
    rmSync(MARKER, { force: true });
  }
  console.log(failures ? `FAILED ${failures}` : "ALL PASSED");
  process.exit(failures ? 1 : 0);
}

main().catch((error: unknown) => {
  console.log(`FAIL crashed: ${(error as Error).stack ?? String(error)}`);
  process.exit(2);
});
