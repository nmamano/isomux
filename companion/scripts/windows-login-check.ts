// Can an agent pick a login that Chrome saved, on Windows, with the
// companion's own apps, state, raise and click? (task f25c0a80)
// Build: bun build --compile --target=bun-windows-x64 companion/scripts/windows-login-check.ts --outfile windows-login-check.exe
// Run it in the member's interactive session (not Session 0), with a log
// file as its argument, while another program is in front. It takes about
// half a minute: hands off the mouse and the keyboard.
//
// It uses only its own things: a Chrome with a new temporary profile and no
// special flags for the page, two made-up logins, a page on localhost, its
// own Cua Driver and a temporary folder. It never touches the member's
// Chrome, logins or sites, presses no key and submits nothing. Its window
// goes on top of the member's, and raise asks Windows for the keyboard
// focus, once. At the end it closes and removes all of it. Of other windows
// the log has only the class, the place and the style, never a title. The
// screens must be on.
//
// Chrome fills the first login by itself at page load, so each try picks the
// SECOND one, and the page's own field values (read through Chrome's
// debugging port) are the proof.
//
// At most 4 new Chrome profiles in 10 minutes on a real Windows account: see
// windows-frames-check.ts.
import { appendFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { release, tmpdir } from "node:os";
import { join } from "node:path";
import type {
  ComputerAction,
  ComputerResult,
} from "../../shared/computer-protocol";
import { createCore } from "../core";
import { DRIVER_ENV, DRIVER_MCP_ARGS, ensureDriver } from "../driver";
import { appKey, GrantStore } from "../grants";
import { createResolver } from "../identity";
import { McpClient } from "../mcp";
import { loadDesktop, type TopWindow } from "../windows-desktop";
import { systemProgram } from "../windows-system";
import {
  chromeVersion,
  connectPage,
  debuggingPort,
  fieldValues,
  loadPage,
  PAGE_TITLE,
  PASSWORDS,
  saveLogins,
  servePage,
  USERS,
  type Page,
} from "./login-page";

const LOG = process.argv[2];
// The download shows nothing on the screen; the run has its own limit.
const DOWNLOAD_MS = 120_000;
const RUN_MS = 75_000;
const CLEANUP_MS = 30_000;

const started = Date.now();
const say = (line: string) => {
  const text = `${String(Date.now() - started).padStart(6)} ${line}`;
  console.log(text);
  if (LOG) appendFileSync(LOG, text + "\r\n");
};
let failures = 0;
const check = (name: string, pass: boolean, detail = "") => {
  if (!pass) failures++;
  say(`${pass ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
};
const sleep = (ms: number) => Bun.sleep(ms);

// Other ways to make Chrome look again whether its window is covered: only
// for the check's own window, and only when raise did not do it, so that the
// same run tells what does.
function otherWays(window: number): [string, () => void][] {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { dlopen, FFIType } = require("bun:ffi") as typeof import("bun:ffi");
  const user32 = dlopen("user32.dll", {
    GetWindowRect: {
      args: [FFIType.u64, FFIType.ptr],
      returns: FFIType.i32,
    },
    SetWindowPos: {
      args: [
        FFIType.u64,
        FFIType.i64,
        FFIType.i32,
        FFIType.i32,
        FFIType.i32,
        FFIType.i32,
        FFIType.u32,
      ],
      returns: FFIType.i32,
    },
  }).symbols;
  const hwnd = BigInt(window);
  const SWP_NOSIZE = 0x1;
  const SWP_NOMOVE = 0x2;
  const SWP_FRAMECHANGED = 0x20;
  // SWP_NOZORDER and SWP_NOACTIVATE.
  const KEEP = SWP_NOSIZE | 0x4 | 0x10;
  const r = new Int32Array(4);
  user32.GetWindowRect(hwnd, r);
  const set = (x: number, y: number, flags: number) =>
    void user32.SetWindowPos(hwnd, 0n, x, y, 0, 0, KEEP | flags);
  return [
    ["SWP_FRAMECHANGED", () => set(0, 0, SWP_NOMOVE | SWP_FRAMECHANGED)],
    [
      "1 px to the right and back",
      () => {
        set(r[0] + 1, r[1], 0);
        set(r[0], r[1], 0);
      },
    ],
  ];
}

async function main() {
  if (process.platform !== "win32") throw new Error("run this on Windows");
  const desktop = loadDesktop();
  const prior = desktop.foreground();
  say(
    `Windows ${release()}, foreground class ${desktop.topWindows().find((w) => w.window === prior)?.className ?? "none"}`,
  );
  const chromeExe = [
    process.env.ProgramFiles ?? "C:\\Program Files",
    process.env.LOCALAPPDATA,
  ]
    .flatMap((root) =>
      root ? [join(root, "Google\\Chrome\\Application\\chrome.exe")] : [],
    )
    .find((exe) => existsSync(exe));
  if (!chromeExe) throw new Error("Chrome is not installed");
  const dir = mkdtempSync(join(tmpdir(), "isomux-login-check-"));
  // Cua Driver keeps its settings under HOME: this folder's, not the
  // member's.
  process.env.HOME = dir;
  const server = servePage();
  const origin = `http://localhost:${server.port}`;
  let limit: ReturnType<typeof setTimeout> | undefined;
  // From the stop or the start of the cleanup, whichever is first.
  let ending = false;
  let stopped = false;
  const goOn = () => {
    if (stopped) throw new Error("the time is over");
  };
  // The focus is with our own Chrome: only then may it go back to the
  // window that had it before.
  const ownsFocus = () => {
    const now = desktop.foreground();
    return (
      chrome !== undefined &&
      desktop
        .topWindows()
        .some((w) => w.window === now && w.pid === chrome!.pid)
    );
  };
  const lastResort = () => {
    if (ending) return;
    ending = true;
    setTimeout(() => {
      say(`ERROR the cleanup did not end; left behind: ${dir}`);
      if (prior && ownsFocus()) desktop.setForeground(prior);
      process.exit(2);
    }, CLEANUP_MS);
  };
  let driver: McpClient | undefined;
  let chrome: Bun.Subprocess | undefined;
  let page: Page | undefined;
  try {
    // The download first: until Chrome opens, nothing shows on the screen.
    const exe = await Promise.race([
      ensureDriver(dir),
      sleep(DOWNLOAD_MS).then(() => {
        throw new Error("the driver download took too long");
      }),
    ]);
    driver = await McpClient.spawn([exe, ...DRIVER_MCP_ARGS], {
      env: DRIVER_ENV,
      timeoutMs: 15_000,
    });
    say("driver ready, opening Chrome");
    // From here it has the member's screen. Whatever hangs, the check stops
    // and cleans up; when the cleanup hangs too, the process ends.
    limit = setTimeout(() => {
      say(`ERROR stopped after ${RUN_MS / 1000} s`);
      failures++;
      stopped = true;
      driver?.close();
      page?.close();
      chrome?.kill();
      lastResort();
    }, RUN_MS);
    const profile = join(dir, "profile");
    chrome = Bun.spawn(
      [
        chromeExe,
        `--user-data-dir=${profile}`,
        "--remote-debugging-port=0",
        "--no-first-run",
        "--no-default-browser-check",
        "--window-position=80,80",
        "--window-size=1000,800",
        "about:blank",
      ],
      { stdin: "ignore", stdout: "ignore", stderr: "ignore" },
    );
    const port = await debuggingPort(profile);
    say(`Chrome ${await chromeVersion(port)}`);
    page = await connectPage(port);
    for (const [i, saved] of (await saveLogins(page, origin)).entries())
      check(`made-up login ${i + 1} saved`, saved === "ok");

    const pid = chrome.pid;
    const load = async () => {
      goOn();
      if (!(await loadPage(page!, origin)))
        say("Chrome did not fill the page by itself in 3 s");
    };
    await load();
    const main = desktop
      .topWindows()
      .find((w) => w.pid === pid && w.title.startsWith(PAGE_TITLE));
    if (!main) throw new Error("the Chrome window was not found");

    // The companion's own code, with a grant for Chrome in the temporary
    // folder.
    const cua = driver;
    const resolver = createResolver({
      platform: "win32",
      listWindows: async () => {
        const { structured } = await cua.call("list_windows", {});
        return (structured?.windows ?? []) as {
          window_id: number;
          pid: number;
          app_name?: string;
        }[];
      },
    });
    const grants = new GrantStore(join(dir, "grants.json"));
    const resolved = await resolver.resolveWindow(main.window);
    if (resolved?.pid !== pid) throw new Error("Chrome was not identified");
    grants.allowForSession(appKey(resolved.identity));
    const core = createCore({
      platform: "win32",
      driver: cua,
      desktop,
      resolveWindow: (id) => resolver.resolveWindow(id),
      raiseWindow: (id) => resolver.raiseWindow!(id),
      prompt: () => Promise.resolve("deny"),
      grants,
      ownProcess: () => false,
      log: () => {},
    });
    let calls = 0;
    // apps names the member's own Chrome windows too: its answer is not
    // logged.
    const ask = async (
      action: ComputerAction,
      args: Record<string, unknown> = {},
    ): Promise<ComputerResult> => {
      goOn();
      const answer = await core.handleCall({
        kind: "call",
        id: String(++calls),
        agent: { id: "check", name: "Check" },
        action,
        args,
      });
      if (action !== "apps" || !answer.ok)
        say(
          `${action} ${JSON.stringify(args)}: ${answer.ok ? `ok ${answer.detail ?? ""}` : `${answer.code} ${answer.error}`}`,
        );
      return answer;
    };

    const place = (w: TopWindow) =>
      `class ${w.className} rect ${w.rect.left},${w.rect.top},${w.rect.right},${w.rect.bottom} ex 0x${w.exStyle.toString(16)}`;
    // Where our window is, what Chrome thinks of it, and every window that
    // shows in front of a part of it.
    const sight = async (when: string) => {
      const windows = desktop.topWindows();
      const at = windows.findIndex((w) => w.window === main.window);
      const own = windows[at];
      const front = windows.find((w) => w.window === desktop.foreground());
      say(
        `${when}: page ${String(await page!.evaluate("document.visibilityState"))}, our window visible ${own?.visible} cloaked ${own?.cloaked} minimized ${own?.minimized} ${own ? place(own) : "gone"}`,
      );
      say(
        `  the focus is with ${front ? `${front.pid === pid ? "OUR Chrome, " : ""}${place(front)}` : "no window"}`,
      );
      for (const w of windows.slice(0, Math.max(0, at)))
        if (
          w.visible &&
          !w.cloaked &&
          !w.minimized &&
          w.rect.left < own.rect.right &&
          w.rect.right > own.rect.left &&
          w.rect.top < own.rect.bottom &&
          w.rect.bottom > own.rect.top
        )
          say(`  in front of it: ${place(w)}`);
    };

    // The id of the last row of a window that has the text; undefined when
    // the read has none.
    const rowIn = async (window: number, text: string) => {
      const state = await ask("state", { window });
      if (!state.ok) return undefined;
      const row = (state.tree ?? "")
        .split("\n")
        .map((line) => /^\s*- \[(\d+)\]/.exec(line)?.[1] && line)
        .filter((line) => line?.includes(text))
        .pop();
      if (!row) return { tree: state.tree ?? "" };
      return {
        tree: state.tree ?? "",
        element: `${state.snapshot}:${/\[(\d+)\]/.exec(row)![1]}`,
      };
    };
    const until = async <T>(ms: number, look: () => Promise<T | undefined>) => {
      for (const end = Date.now() + ms; ; await sleep(200)) {
        const found = await look();
        if (found !== undefined || Date.now() > end) return found;
      }
    };
    // Our Chrome's popup, as apps names it.
    const popupInApps = async () => {
      const answer = await ask("apps");
      const ours = new Set(
        desktop
          .topWindows()
          .filter((w) => w.pid === pid)
          .map((w) => w.window),
      );
      return answer.ok
        ? answer.apps
            ?.flatMap((a) => a.windows ?? [])
            .find((w) => w.title === "" && ours.has(w.window))?.window
        : undefined;
    };

    // Chrome gives the tree of a page only once it sees that its window
    // shows.
    const pageShows = async (ms: number) =>
      (await until(ms, async () =>
        (await page!.evaluate("document.visibilityState")) === "visible"
          ? true
          : undefined,
      )) === true;
    await sight("as Chrome opened");
    // The control: to the front with no focus and no event. The page is
    // expected to stay hidden.
    say(`to the front only: ${await resolver.raiseWindow!(main.window)}`);
    await sleep(500);
    await sight("to the front only, half a second later");
    const raised = await ask("raise", { window: main.window });
    const from = Date.now();
    check("raise", raised.ok);
    let showing = await pageShows(1000);
    check(
      "raise: Chrome sees that its page shows",
      showing,
      `${Date.now() - from} ms after the answer`,
    );
    await sight("after the raise");
    if (!showing)
      for (const [way, go] of otherWays(main.window)) {
        go();
        showing = await pageShows(500);
        say(`${way}: page ${showing ? "visible" : "still hidden"}`);
        if (showing) break;
      }
    if (!showing) throw new Error("the page stays hidden");

    const pick = async (label: "User" | "Pass") => {
      const name = `pick from the ${label} field`;
      say(`--- ${name}`);
      await load();
      const field = await until(10_000, async () => {
        const found = await rowIn(main.window, `Edit "${label}"`);
        return found?.element;
      });
      if (!field) {
        await sight("no field in the tree");
        return check(`${name}: the page can be read`, false);
      }
      await ask("click", { window: main.window, element: field });
      const popup = await until(3000, popupInApps);
      if (popup === undefined)
        return check(`${name}: the list is in apps`, false);
      say(
        `list ${place(desktop.topWindows().find((w) => w.window === popup)!)}, its owner is our window ${desktop.rootOwner(popup) === main.window}`,
      );
      // The same row in the main window's tree goes to the page under it.
      const under = await rowIn(main.window, USERS[1]);
      if (under?.element) {
        const refused = await ask("click", {
          window: main.window,
          element: under.element,
        });
        check(
          `${name}: a row in the main window is refused`,
          !refused.ok && refused.code === "popup_covers",
        );
      } else say("the main window's tree has no such row");
      const row = await rowIn(popup, USERS[1]);
      if (!row?.element) {
        say(`the list's tree: ${row?.tree.slice(0, 1500) ?? "none"}`);
        return check(`${name}: the login is in the list`, false);
      }
      const title = () =>
        desktop.topWindows().find((w) => w.window === popup)?.title;
      check(`${name}: the list has no title after its read`, title() === "");
      const front = desktop.foreground();
      const ours = desktop
        .topWindows()
        .some((w) => w.window === front && w.pid === pid);
      await ask("click", { window: popup, element: row.element });
      const closed = await until(2000, () =>
        Promise.resolve(title() === undefined ? true : undefined),
      );
      await sleep(300);
      const [user, password] = await fieldValues(page!);
      check(
        name,
        user === USERS[1] && password === PASSWORDS[1],
        `user "${user}", password right ${password === PASSWORDS[1]}, list closed ${closed === true}, our Chrome had the focus ${ours}`,
      );
    };
    await pick("Pass");
    await pick("User");
    await sight("at the end");
  } catch (error) {
    failures++;
    say(`ERROR ${(error as Error).stack ?? String(error)}`);
  } finally {
    clearTimeout(limit);
    lastResort();
    page?.close();
    driver?.close();
    const ownedFocus = ownsFocus();
    if (chrome) {
      Bun.spawnSync(
        [systemProgram("taskkill.exe"), "/F", "/T", "/PID", String(chrome.pid)],
        { timeout: 10_000 },
      );
      await chrome.exited;
    }
    await server.stop(true);
    // Only the check's own focus is given back.
    if (prior && ownedFocus)
      say(`focus given back ${JSON.stringify(desktop.setForeground(prior))}`);
    for (let i = 0; i < 20; i++) {
      try {
        rmSync(dir, { recursive: true, force: true });
        break;
      } catch {
        await sleep(500);
      }
    }
    say(`temporary folder removed ${!existsSync(dir)}`);
  }
  say(failures ? `FAILED ${failures}` : "ALL PASSED");
  process.exit(failures ? 1 : 0);
}

void main();
