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
// text, its own window is refused (by pid), and it stays open until it is
// closed (closed is Deny).
// The self-update steps only Windows has: a running exe is renamed
// aside and replaced, and the restart command starts the installed exe from
// a folder whose name holds an apostrophe and a $; the copy it starts
// outlives the old companion and its watchdog. The watchdog (supervise.ts)
// starts a companion killed with taskkill /F again, and ends at its exit 0.
// The companion lock (lock.ts) is an OS lock between two processes, in a
// folder whose name is not ASCII, and a holder killed with taskkill /F frees
// it.
import { randomBytes } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appId, installedIdentity } from "../app-list";
import { createCore } from "../core";
import { DRIVER_ENV, DRIVER_MCP_ARGS, ensureDriver } from "../driver";
import { GrantStore, NEVER_LIST, appKey } from "../grants";
import { createResolver, loadWin32 } from "../identity";
import { McpClient } from "../mcp";
import { createPrompt } from "../prompt";
import { LOCK_FILE, releaseLock, takeLock } from "../lock";
import { createUiRunner } from "../ui-runner";
import { supervise } from "../supervise";
import { restartCommand, swapInstalled } from "../update";
import { systemProgram } from "../windows-system";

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
    await updateCheck(dir);
    await killCheck(dir);
    await lockCheck(dir);
    const exe = await ensureDriver(dir);
    driver = await McpClient.spawn([exe, ...DRIVER_MCP_ARGS], {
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
    // left unanswered: it must show, name the app and stay open; the
    // companion's exit (killAll) ends it as Deny.
    const promptRunner = createUiRunner();
    const ask = createPrompt({
      platform: "win32",
      runner: promptRunner,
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
        ownProcess: (pid) => promptRunner.owns(pid),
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
          promptRunner.owns(prompt.pid) &&
          !refused.ok &&
          refused.code === "app_never_allowed" &&
          asked === 0,
        `${prompt?.identity.exeName}, ${refused.ok ? "allowed!" : refused.code}`,
      );
    }
    const open = await Promise.race([
      shown.then(() => false),
      Bun.sleep(1000).then(() => true),
    ]);
    check("the unanswered prompt is still open", open);
    promptRunner.killAll();
    check(
      "a prompt closed by the companion's exit is Deny",
      (await shown) === "deny",
    );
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

// The self-update on Windows, with copies of this exe standing in for the
// companion: one runs (--idle) while it is swapped; a watchdog copy
// (--watchdog, the real supervise) starts a middle copy (--restart) that
// runs the restart command and exits 0 at once, as the old companion does,
// and the watchdog then exits; the installed copy that command starts
// outlives both and leaves a mark (started below).
async function updateCheck(dir: string) {
  const app = join(dir, "O'Brien $x");
  mkdirSync(app);
  const installed = join(app, "isomux-companion.exe");
  const fresh = join(app, "isomux-companion.new.exe");
  copyFileSync(process.execPath, installed);
  const running = Bun.spawn([installed, "--idle"], {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  });
  await Bun.sleep(1000);
  copyFileSync(process.execPath, fresh);
  let swapped = true;
  try {
    swapInstalled(installed, fresh);
  } catch (error) {
    swapped = false;
    check("a running exe is swapped", false, (error as Error).message);
  }
  if (swapped)
    check(
      "a running exe is swapped",
      existsSync(installed) && !existsSync(fresh),
    );
  running.kill();
  await running.exited;
  const watchdog = Bun.spawn(
    [process.execPath, "--watchdog", "--restart", installed],
    { stdin: "ignore", stdout: "pipe", stderr: "ignore" },
  );
  const [said, code] = await Promise.all([
    new Response(watchdog.stdout).text(),
    watchdog.exited,
  ]);
  check(
    "the old companion's exit 0 after an update ends its watchdog, with no restart",
    code === 0 && said.trim() === "",
    `exit ${code}${said.trim() ? `, log: ${said.trim()}` : ""}`,
  );
  const mark = `${installed}.started`;
  for (let i = 0; i < 300 && !existsSync(mark); i++) await Bun.sleep(100);
  check(
    "the restart command starts the installed exe from a path with ' and $, and it outlives the old companion and its watchdog",
    existsSync(mark) &&
      readFileSync(mark, "utf8").toLowerCase() === installed.toLowerCase(),
  );
}

// A crash under the watchdog: its first child (--victim) records its pid
// and waits; taskkill /F ends it as Task Manager's End task does; the
// watchdog starts it again, and the second child exits 0, which ends the
// watchdog.
async function killCheck(dir: string) {
  const victim = join(dir, "victim");
  const watchdog = Bun.spawn(
    [process.execPath, "--watchdog", "--victim", victim],
    { stdin: "ignore", stdout: "pipe", stderr: "ignore" },
  );
  const said = new Response(watchdog.stdout).text();
  for (let i = 0; i < 100 && !existsSync(`${victim}.1`); i++)
    await Bun.sleep(100);
  const pid = existsSync(`${victim}.1`)
    ? readFileSync(`${victim}.1`, "utf8")
    : "";
  const killed = pid
    ? Bun.spawnSync([systemProgram("taskkill.exe"), "/F", "/PID", pid], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      }).exitCode
    : "no pid";
  const code = await Promise.race([
    watchdog.exited,
    Bun.sleep(30_000).then(() => "timeout" as const),
  ]);
  if (code === "timeout") watchdog.kill();
  const lines = (await said).trim().split("\n").filter(Boolean);
  check(
    "a companion killed with taskkill /F is started again, and its exit 0 ends the watchdog",
    killed === 0 &&
      code === 0 &&
      existsSync(`${victim}.2`) &&
      lines.length === 1,
    `taskkill ${killed}, watchdog ${code}, log: ${lines.join(" | ")}`,
  );
}

// The lock between two processes: a copy (--lock-holder) takes it and
// idles. With its companion.pid removed (a holder between its lock and its
// pid write), this process is still refused: only the OS lock refuses it.
// After taskkill /F of the holder, this process takes it.
async function lockCheck(dir: string) {
  const lockDir = join(dir, "lock-\u00e9\u4e2d");
  const holder = Bun.spawn([process.execPath, "--lock-holder", lockDir], {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  });
  const held = join(lockDir, "held");
  for (let i = 0; i < 100 && !existsSync(held); i++) await Bun.sleep(100);
  const took = existsSync(held) && readFileSync(held, "utf8") === "true";
  rmSync(join(lockDir, LOCK_FILE), { force: true });
  const second = await takeLock(lockDir, { busyMs: 500, log: () => {} });
  check(
    "a second start is refused while another process holds the lock, also with no pid written",
    took && !second,
    `holder took ${took}, second start took ${second}`,
  );
  const killed = Bun.spawnSync(
    [systemProgram("taskkill.exe"), "/F", "/PID", String(holder.pid)],
    { stdin: "ignore", stdout: "ignore", stderr: "ignore" },
  ).exitCode;
  await holder.exited;
  const from = Date.now();
  const after = await takeLock(lockDir, { log: (line) => console.log(line) });
  check(
    "after taskkill /F of the holder, the next start takes the lock",
    killed === 0 && after,
    `taskkill ${killed}, took ${after} in ${Date.now() - from} ms`,
  );
  releaseLock(lockDir);
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// Started by updateCheck and killCheck: the swapped copy idles; the
// watchdog copy runs supervise with the rest of its argv as its child, as
// main.ts starts it (no windowsHide); the middle copy runs the restart
// command and exits; the copy that command starts waits until the middle
// copy and its watchdog are gone, plus 2 s, and only then leaves its mark,
// so a child killed with its starter or with the watchdog's job leaves none.
// A victim's first start records its pid and waits to be killed; its second
// start leaves a mark and exits 0.
const started = process.env.ISOMUX_COMPANION_EXE;
const restartAt = process.argv.indexOf("--restart");
const victimAt = process.argv.indexOf("--victim");
if (process.argv[2] === "--watchdog") {
  void supervise({
    start: () =>
      Bun.spawn([process.execPath, ...process.argv.slice(3)], {
        env: { ...process.env, ISOMUX_CHECK_WATCHDOG: String(process.pid) },
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      }).exited,
    sleep: (ms) => Bun.sleep(ms),
    now: () => Date.now(),
    log: (line) => console.log(line),
  }).then(() => process.exit(0));
} else if (victimAt > 0) {
  const victim = process.argv[victimAt + 1];
  if (existsSync(`${victim}.1`)) {
    writeFileSync(`${victim}.2`, "");
    process.exit(0);
  }
  writeFileSync(`${victim}.1`, String(process.pid));
  setTimeout(() => process.exit(0), 60_000);
} else if (process.argv[2] === "--lock-holder") {
  const lockDir = process.argv[3];
  void takeLock(lockDir, { log: (line) => console.log(line) }).then((took) => {
    writeFileSync(join(lockDir, "held"), String(took));
    setTimeout(() => process.exit(0), 60_000);
  });
} else if (process.argv.includes("--idle")) {
  setTimeout(() => process.exit(0), 20_000);
} else if (restartAt > 0) {
  const command = restartCommand("win32", process.argv[restartAt + 1])!;
  Bun.spawnSync(command.cmd, {
    env: {
      ...process.env,
      ...command.env,
      ISOMUX_CHECK_STARTER: String(process.pid),
    },
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  });
  process.exit(0);
} else if (
  started &&
  started.toLowerCase() === process.execPath.toLowerCase()
) {
  void (async () => {
    for (const name of ["ISOMUX_CHECK_STARTER", "ISOMUX_CHECK_WATCHDOG"]) {
      const pid = Number(process.env[name]);
      for (let i = 0; i < 300 && pid && alive(pid); i++) await Bun.sleep(100);
    }
    await Bun.sleep(2000);
    writeFileSync(`${process.execPath}.started`, process.execPath);
    process.exit(0);
  })();
} else
  main().catch((error: unknown) => {
    console.log(`FAIL crashed: ${(error as Error).stack ?? String(error)}`);
    process.exit(2);
  });
