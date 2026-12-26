// Does an agent's scroll move the right part of a page in Chrome on Windows,
// in the background? (task aab05015) The fake page of
// core-scroll-page.test.ts cannot prove these:
// - Chrome moves a page, a pane, a list and a code block by the element that
//   the companion picks, and how far one screen goes;
// - a part with no role, no name and no focus has no row: what is around it
//   moves, or nothing, and the answer says so;
// - for such a part, the way in the answer works: raise, click, pagedown;
// - rows out of view keep their real place, and a scroller keeps its own;
// - the keyboard focus and the member's pointer stay.
// Build: bun build --compile --target=bun-windows-x64 companion/scripts/windows-scroll-check.ts --outfile windows-scroll-check.exe
// Run it in the member's interactive session (not Session 0), with a log file
// as its argument, while another program is in front. It takes about 45
// seconds. Nobody has to click.
//
// It uses only its own things: a Chrome with a new temporary profile, a page
// on localhost, its own Cua Driver and a temporary folder. It does not move
// the pointer. Chrome takes the focus when it opens: the focus goes back to
// the window that had it. The last step brings the check's window to the front
// and presses one real key, pagedown, then gives the focus back. Windows can
// keep the focus for the program in front (on some computers always): then that
// step has no verdict, and the exit code is 3. At the end it closes and removes all of it.
//
// At most 4 new Chrome profiles in 10 minutes on a real Windows account: see
// windows-frames-check.ts.
import { appendFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { release, tmpdir } from "node:os";
import { join } from "node:path";
import type { ComputerAction } from "../../shared/computer-protocol";
import { createCore } from "../core";
import { DRIVER_ENV, DRIVER_MCP_ARGS, ensureDriver } from "../driver";
import { appKey, GrantStore } from "../grants";
import { createResolver } from "../identity";
import { McpClient } from "../mcp";
import { loadDesktop } from "../windows-desktop";
import { systemProgram } from "../windows-system";
import {
  chromeVersion,
  connectPage,
  debuggingPort,
  type Page,
} from "./login-page";

const LOG = process.argv[2];
const TITLE = "Isomux scroll check";
const DOWNLOAD_MS = 120_000;
const RUN_MS = 100_000;
const CLEANUP_MS = 30_000;

const started = Date.now();
const say = (line: string) => {
  const text = `${String(Date.now() - started).padStart(6)} ${line}`;
  console.log(text);
  if (LOG) appendFileSync(LOG, text + "\r\n");
};
const sleep = (ms: number) => Bun.sleep(ms);
let failures = 0;
// A part that Windows did not let us measure: no pass, no fail.
let unmeasured = 0;
const noVerdict = (why: string) => {
  unmeasured++;
  say(`NO VERDICT ${why}`);
};
const check = (name: string, good: boolean, seen: unknown = "") => {
  if (!good) failures++;
  say(`${good ? "PASS" : "FAIL"} ${name} ${JSON.stringify(seen)}`);
};

// Three pages in one: a long one with parts that scroll, and a fixed one with a
// side pane and a main pane, plain or with a role. The parts called plain, and
// the panes of the plain one, have no row in the driver's tree.
const buttons = (name: string, count: number) =>
  Array.from({ length: count }, (_, i) => `<button>${name} ${i}</button>`).join(
    "",
  );
const LONG = `<p>Scroll text at the top.</p><input aria-label="Namefield">
<div id="list" class="box" role="group" aria-label="Notes">${buttons("Note", 24)}</div>
<pre id="code" class="box" tabindex="0"><button>Codeline</button>${" wide text".repeat(60)}</pre>
<div id="plain" class="box">${buttons("Plain", 24)}</div>
<div id="card" role="group" aria-label="Card"><button>Cardtext</button><p>One.</p><p>Two.</p><p>Three.</p></div>
${Array.from({ length: 60 }, (_, i) => `<p>Paragraph ${i} has some text.</p><button>Line ${i}</button>`).join("")}`;
const app = (side: string, main: string, inner: string) =>
  `<div id="side"${side}>${buttons("Room", 60)}</div><div id="main"${main}>${inner}${buttons("Post", 120)}</div>`;
const APPS = {
  plain: app("", "", ""),
  roles: app(
    ' role="navigation"',
    ' role="main"',
    `<div id="inner" class="box">${buttons("Inner", 24)}</div>`,
  ),
};
const servePage = () =>
  Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () =>
      new Response(
        `<!doctype html><title>${TITLE}</title>
<style>body{font:18px sans-serif;margin:20px}button{display:block;height:28px;margin:4px 0}
.box{width:420px;height:180px;overflow:auto;border:1px solid}#code{height:120px}#card{width:420px;height:30px;overflow:hidden;border:1px solid}
.app{margin:0;height:100vh;overflow:hidden;display:flex}#side{width:180px;overflow:auto}#main{flex:1;overflow:auto}</style>
<body></body><script>
const LONG = ${JSON.stringify(LONG)}, APPS = ${JSON.stringify(APPS)};
window.show = (app) => {
  document.body.className = app ? "app" : "";
  document.body.innerHTML = app ? APPS[app] : "<h2>The Isomux check uses this window. It closes by itself.</h2>" + LONG;
  scrollTo(0, 0);
};
// How far each part went.
window.offsets = () => JSON.stringify(Object.fromEntries([
  ["page", document.scrollingElement],
  ...["list", "code", "plain", "card", "side", "main", "inner"].map((id) => [id, document.getElementById(id)]),
].flatMap(([name, el]) => el ? [[name, Math.round(el.scrollTop + el.scrollLeft)]] : [])));
show("");
</script>`,
        { headers: { "content-type": "text/html; charset=utf-8" } },
      ),
  });

type Offsets = Record<string, number>;

async function main() {
  if (process.platform !== "win32") throw new Error("run this on Windows");
  const desktop = loadDesktop();
  const prior = desktop.foreground();
  say(`Windows ${release()}`);
  const chromeExe = [
    process.env.ProgramFiles ?? "C:\\Program Files",
    process.env.LOCALAPPDATA,
  ]
    .flatMap((root) =>
      root ? [join(root, "Google\\Chrome\\Application\\chrome.exe")] : [],
    )
    .find((exe) => existsSync(exe));
  if (!chromeExe) throw new Error("Chrome is not installed");
  const dir = mkdtempSync(join(tmpdir(), "isomux-scroll-check-"));
  // Cua Driver keeps its settings under HOME: this folder's, not the
  // member's.
  process.env.HOME = dir;
  const server = servePage();
  const drivers: McpClient[] = [];
  let chrome: Bun.Subprocess | undefined;
  let page: Page | undefined;
  let limit: ReturnType<typeof setTimeout> | undefined;
  let ending = false;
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
      process.exit(2);
    }, CLEANUP_MS);
  };
  try {
    // The download first: until Chrome opens, nothing shows on the screen.
    const exe = await Promise.race([
      ensureDriver(dir),
      sleep(DOWNLOAD_MS).then(() => {
        throw new Error("the driver download took too long");
      }),
    ]);
    limit = setTimeout(() => {
      say(`ERROR stopped after ${RUN_MS / 1000} s`);
      failures++;
      for (const driver of drivers) driver.close();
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
        "--window-size=800,900",
        `http://localhost:${server.port}/`,
      ],
      { stdin: "ignore", stdout: "ignore", stderr: "ignore" },
    );
    const pid = chrome.pid;
    const port = await debuggingPort(profile);
    say(`Chrome ${await chromeVersion(port)}`);
    page = await connectPage(port);
    const view = page;
    let window = 0;
    for (let i = 0; i < 50 && !window; i++) {
      window =
        desktop
          .topWindows()
          .find((w) => w.pid === pid && w.title.startsWith(TITLE))?.window ?? 0;
      if (!window) await sleep(100);
    }
    if (!window) throw new Error("the window of the check was not found");
    // Chrome can take the focus again while it starts.
    for (let i = 0; i < 10; i++) {
      if (prior && ownsFocus()) desktop.setForeground(prior);
      await sleep(200);
    }

    // The companion's own code on a driver of its own, with a grant for
    // Chrome in the temporary folder.
    const companion = async (name: string, env: Record<string, string>) => {
      const cua = await McpClient.spawn([exe, ...DRIVER_MCP_ARGS], {
        env,
        timeoutMs: 15_000,
      });
      drivers.push(cua);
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
      const grants = new GrantStore(join(dir, `grants-${name}.json`));
      const resolved = await resolver.resolveWindow(window);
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
      return async (
        action: ComputerAction,
        args: Record<string, unknown> = {},
      ) => {
        const from = Date.now();
        const answer = await core.handleCall({
          kind: "call",
          id: String(++calls),
          agent: { id: "check", name: "Check" },
          action,
          args: { window, ...args },
        });
        const { moved, overlap, tree, snapshot, detail } = answer.ok
          ? answer
          : { detail: answer.error };
        say(
          `${action} ${JSON.stringify(args)}: ${answer.ok ? `ok moved ${String(moved)} overlap ${String(overlap)} ${action === "state" ? "" : (answer.detail ?? "")}` : `${answer.code} ${answer.error}`} [${Date.now() - from} ms]`,
        );
        // A row by its name: its id, its centre and its frame in the picture.
        const row = (name: string) => {
          const line = (tree ?? "")
            .split("\n")
            .find((l) => l.includes(`"${name}"`));
          const m = /\[(\d+)\] frame=(-?\d+),(-?\d+),(\d+),(\d+)/.exec(
            line ?? "",
          );
          if (!m) throw new Error(`"${name}" is not in the read`);
          const [n, x, y, w, h] = m.slice(1).map(Number);
          return {
            element: { element: `${snapshot}:${n}` },
            point: { x: Math.round(x + w / 2), y: Math.round(y + h / 2) },
            frame: { x, y, w, h },
          };
        };
        return {
          ok: answer.ok,
          moved,
          overlap,
          detail: detail ?? "",
          tree: tree ?? "",
          row,
        };
      };
    };
    // A check that throws does not end the ones after it.
    const part = async (name: string, run: () => Promise<void>) => {
      try {
        await run();
      } catch (error) {
        check(name, false, (error as Error).stack ?? String(error));
      }
    };

    const ask = await companion("scroll", DRIVER_ENV);
    const offsets = async () =>
      JSON.parse(String(await view.evaluate("offsets()"))) as Offsets;
    // Chrome builds a page's tree some time after the first program asks.
    const readUntil = async (name: string) => {
      for (let i = 0; i < 20; i++) {
        const { tree } = await ask("state");
        if (tree.includes(`"${name}"`)) return;
        await sleep(300);
      }
      throw new Error(`"${name}" did not come into the tree`);
    };
    await readUntil("Note 0");
    const size = JSON.parse(
      String(
        await view.evaluate(
          "JSON.stringify([devicePixelRatio, innerWidth, innerHeight])",
        ),
      ),
    ) as [number, number, number];
    say(`devicePixelRatio, view width, view height: ${size.join(", ")}`);

    // Without this the scrolls prove nothing about the background.
    check("another program is in front", !ownsFocus(), {
      prior,
      now: desktop.foreground(),
      chrome: window,
    });

    // One scroll from a set start. want: the only part that may move. The page
    // is the proof, not the answer.
    type Seen = Awaited<ReturnType<typeof ask>>;
    const scrolls = (
      name: string,
      where: (seen: Seen) => Record<string, unknown>,
      want: string | undefined,
      options: { from?: string; overlap?: boolean; says?: string } = {},
    ) =>
      part(name, async () => {
        await view.evaluate(
          `void (scrollTo(0, 0), document.querySelectorAll("[id]").forEach((e) => e.scrollTo(0, 0)), ${options.from ?? "0"})`,
        );
        await sleep(400);
        const seen = await ask("state", { screenshot: true });
        const args = { direction: "down", ...where(seen) };
        const before = await offsets();
        let inFront = ownsFocus();
        const pointer = desktop.cursor();
        const watch = setInterval(
          () => (inFront ||= desktop.foreground() === window),
          2,
        );
        const answer = await ask("scroll", args);
        clearInterval(watch);
        inFront ||= ownsFocus();
        const after = await offsets();
        const went = Object.fromEntries(
          Object.entries(after).flatMap(([k, v]) =>
            v === before[k] ? [] : [[k, v - before[k]]],
          ),
        );
        check(
          name,
          answer.ok &&
            answer.moved === (want !== undefined) &&
            Object.keys(went).join() === (want ?? "") &&
            (options.overlap === undefined ||
              answer.overlap === options.overlap) &&
            answer.detail.includes(options.says ?? ""),
          went,
        );
        check(`${name}: Chrome stays behind`, !inFront);
        const now = desktop.cursor();
        // The person can move the pointer: only logged.
        say(
          `  the pointer moved ${pointer?.x !== now?.x || pointer?.y !== now?.y}`,
        );
        if (want && went[want] && !("amount" in args))
          say(`  one screen of ${want}: ${went[want]} px`);
      });

    const DOWN = "scrollTo(0, 900)";
    await scrolls("no place, down", () => ({}), "page", { overlap: true });
    await scrolls("no place, up", () => ({ direction: "up" }), "page", {
      from: DOWN,
      overlap: true,
    });
    await scrolls("a field", (s) => s.row("Namefield").element, "page");
    await scrolls(
      "a point on the page",
      (s) => s.row("Namefield").point,
      "page",
    );
    await scrolls("three screens", () => ({ amount: 3 }), "page", {
      overlap: false,
    });
    await scrolls("the end of the page", () => ({}), undefined, {
      from: "scrollTo(0, 1e6)",
    });
    await scrolls("a row of a list", (s) => s.row("Note 1").element, "list");
    await scrolls("a point in a list", (s) => s.row("Note 1").point, "list");
    await scrolls(
      "a list at its end",
      (s) => s.row("Note 23").element,
      "page",
      { from: "list.scrollTo(0, 1e6)" },
    );
    await scrolls(
      "a code block, down",
      (s) => s.row("Codeline").element,
      "page",
    );
    await scrolls(
      "a code block, right",
      (s) => ({ direction: "right", ...s.row("Codeline").element }),
      "code",
    );
    await scrolls("a cut card", (s) => s.row("Cardtext").point, "page");
    const PAGE = "the page itself";
    await scrolls("a plain list", (s) => s.row("Plain 1").element, "page", {
      says: PAGE,
    });
    await scrolls(
      "a point in a plain list",
      (s) => s.row("Plain 1").point,
      "page",
      { says: PAGE },
    );
    await view.evaluate("show('roles')");
    await readUntil("Post 0");
    await scrolls("a fixed page", () => ({}), "main", { overlap: true });
    await scrolls("its side pane", (s) => s.row("Room 1").element, "side");
    await scrolls(
      "a plain list in its main pane",
      (s) => s.row("Inner 1").element,
      "main",
      { says: "the part " },
    );
    await view.evaluate("show('plain')");
    await readUntil("Post 0");
    const KEY = "pagedown";
    await scrolls("a fixed page, plain", () => ({}), undefined, { says: KEY });
    await scrolls(
      "its side pane, plain",
      (s) => s.row("Room 1").element,
      undefined,
      { says: KEY },
    );

    // The only step in front, and the only key.
    await part("raise, click and pagedown in a plain list", async () => {
      await view.evaluate("show('')");
      await readUntil("Plain 1");
      try {
        const raised = await ask("raise");
        if (raised.ok && desktop.foreground() !== window)
          return noVerdict(
            "raise, click and pagedown in a plain list: Windows kept the focus",
          );
        const { frame } = (await ask("state", { screenshot: true })).row(
          "Plain 1",
        );
        // Right of a button nothing is in the list.
        const width = Number(
          await view.evaluate(
            "document.querySelector('#plain button').offsetWidth",
          ),
        );
        const clicked = await ask("click", {
          x: Math.round(frame.x + frame.w + (100 * frame.w) / width),
          y: Math.round(frame.y + frame.h / 2),
        });
        const pressed = await ask("key", { keys: KEY });
        await sleep(600);
        const now = await offsets();
        check(
          "raise, click and pagedown in a plain list",
          raised.ok &&
            clicked.ok &&
            pressed.ok &&
            now.plain > 0 &&
            now.page === 0,
          now,
        );
      } finally {
        if (prior && ownsFocus()) desktop.setForeground(prior);
      }
    });
  } catch (error) {
    failures++;
    say(`ERROR ${(error as Error).stack ?? String(error)}`);
  } finally {
    clearTimeout(limit);
    lastResort();
    page?.close();
    for (const driver of drivers) driver.close();
    const ownedFocus = ownsFocus();
    if (chrome) {
      Bun.spawnSync(
        [systemProgram("taskkill.exe"), "/F", "/T", "/PID", String(chrome.pid)],
        { timeout: 10_000 },
      );
      await chrome.exited;
    }
    await server.stop(true);
    if (prior && ownedFocus) desktop.setForeground(prior);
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
  say(
    failures
      ? `FAILED ${failures}`
      : unmeasured
        ? `PASSED, but ${unmeasured} parts have no verdict`
        : "ALL PASSED",
  );
  process.exit(failures ? 1 : unmeasured ? 3 : 0);
}

void main();
