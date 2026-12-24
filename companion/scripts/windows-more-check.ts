// Do `more` and `find` work with the real driver and Chrome on Windows?
// (task df47f9b5) The fake driver of core-more.test.ts cannot prove these:
// - the element ids of the first read, of `more` and of `find` work together;
// - the larger read goes on where the first one stopped;
// - the time of a read of 5000 rows with a screenshot;
// - the driver takes the session limit of DRIVER_ENV, and an id of a session
//   that ended answers element_unknown.
// Build: bun build --compile --target=bun-windows-x64 companion/scripts/windows-more-check.ts --outfile windows-more-check.exe
// Run it in the member's interactive session (not Session 0), with a log file
// as its argument. It takes about 75 seconds. Nobody has to click.
//
// It uses only its own things: a Chrome with a new temporary profile, a page
// on localhost, its own Cua Drivers and a temporary folder. It presses no key
// and does not move the pointer. Chrome takes the focus when it opens: the
// focus goes back to the window that had it. At the end it closes and removes
// all of it.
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
const TITLE = "Isomux rows check";
const ROWS = 6000;
// Rows of the first read, of `more` and of `find`. They are in view: a click
// on an element out of view does nothing in Chrome.
const FIRST = "Row 0005";
const LATER = "Row 0300";
const FAR = "Row 4000";
const IN_VIEW = [FIRST, LATER, FAR];
// The driver looks for idle sessions every 30 s.
const SHORT_SESSION_S = 15;
const DRIVER_LOOKS_MS = 30_000;
const DOWNLOAD_MS = 120_000;
const RUN_MS = 110_000;
const CLEANUP_MS = 30_000;

const started = Date.now();
const say = (line: string) => {
  const text = `${String(Date.now() - started).padStart(6)} ${line}`;
  console.log(text);
  if (LOG) appendFileSync(LOG, text + "\r\n");
};
const sleep = (ms: number) => Bun.sleep(ms);
let failures = 0;
const check = (name: string, good: boolean, seen: unknown = "") => {
  if (!good) failures++;
  say(`${good ? "PASS" : "FAIL"} ${name} ${JSON.stringify(seen)}`);
};

const servePage = () =>
  Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () =>
      new Response(
        `<!doctype html><title>${TITLE}</title>
<style>body{font:18px sans-serif;margin:20px}main{margin-top:160px}main button{display:block}
${IN_VIEW.map((_, i) => `.v${i}{position:fixed;left:${20 + i * 160}px;top:80px;height:40px}`).join("")}</style>
<h2 style="position:fixed;top:0">The Isomux check uses this window. It closes by itself.</h2><main></main>
<script>
window.pressed = [];
const main = document.querySelector("main");
for (let i = 0; i < ${ROWS}; i++) {
  const b = document.createElement("button");
  b.textContent = "Row " + String(i).padStart(4, "0");
  const v = ${JSON.stringify(IN_VIEW)}.indexOf(b.textContent);
  if (v >= 0) b.className = "v" + v;
  b.onclick = () => pressed.push(b.textContent);
  main.append(b);
}
</script>`,
        { headers: { "content-type": "text/html; charset=utf-8" } },
      ),
  });

const NUMBERED_ROW = /^\s*- \[\d+\] .*?"(Row \d{4})"/;
// The browser's own rows and the head of the page.
const otherRows = (tree = "") =>
  tree.split("\n").filter((l) => l.trim() && !NUMBERED_ROW.test(l));
const rowNames = (tree = "") =>
  [...tree.matchAll(/^\s*- \[\d+\] .*?"(Row \d{4})"/gm)].map((m) => m[1]);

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
  const dir = mkdtempSync(join(tmpdir(), "isomux-more-check-"));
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
        "--window-size=800,600",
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
    if (prior && ownsFocus()) desktop.setForeground(prior);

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
      const ask = async (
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
        const tree = answer.ok ? answer.tree : undefined;
        const rows = rowNames(tree);
        say(
          `${name}: ${action} ${JSON.stringify(args)}: ${answer.ok ? `ok ${answer.detail ?? ""}` : `${answer.code} ${answer.error}`}${tree === undefined ? "" : ` | ${tree.split("\n").length} lines, ${rows[0] ?? "no row"} to ${rows.at(-1) ?? "no row"}`} [${Date.now() - from} ms]`,
        );
        return {
          code: answer.ok ? "ok" : answer.code,
          rows,
          others: otherRows(tree),
          id: (row: string) => {
            const line = (tree ?? "")
              .split("\n")
              .find((l) => l.includes(`"${row}"`));
            const n = /\[(\d+)\]/.exec(line ?? "")?.[1];
            return answer.ok && n ? `${answer.snapshot}:${n}` : undefined;
          },
        };
      };
      // The page is the proof, not the answer.
      const presses = async (label: string, read: Read, row: string) => {
        const element = read.id(row);
        if (!element) {
          check(
            `${name}: click on an id of ${label}`,
            false,
            "not in the read",
          );
          return;
        }
        await view.evaluate("void (pressed.length = 0)");
        const { code } = await ask("click", { element });
        let seen = "";
        for (let i = 0; i < 20 && !seen; i++) {
          await sleep(50);
          seen = String(await view.evaluate("pressed.join()"));
        }
        check(`${name}: click on an id of ${label}`, seen === row, [
          code,
          seen,
        ]);
      };
      type Read = Awaited<ReturnType<typeof ask>>;
      return { ask, presses };
    };
    // A check that throws does not end the ones after it.
    const part = async (name: string, run: () => Promise<void>) => {
      try {
        await run();
      } catch (error) {
        check(name, false, (error as Error).stack ?? String(error));
      }
    };

    const usual = await companion("usual", DRIVER_ENV);
    // Chrome builds a page's tree some time after the first program asks.
    let first = await usual.ask("state");
    for (let i = 0; i < 20 && !first.rows.length; i++) {
      await sleep(300);
      first = await usual.ask("state");
    }
    // From the second read on, the driver writes a line after the rows.
    first = await usual.ask("state");
    const one = await usual.ask("state", { more: true });
    const two = await usual.ask("state", { more: true });
    // The rows that are no "Row": which of them changed between the reads.
    for (const [label, { others }] of Object.entries({ first, one, two }))
      for (const line of others) say(`  ${label} | ${line}`);
    const inOrder = (rows: string[]) =>
      rows.every((r, i) => r === `Row ${String(i).padStart(4, "0")}`);
    check(
      "more goes on where the read before stopped",
      one.rows.length > 0 &&
        two.rows.length > 0 &&
        inOrder([...first.rows, ...one.rows, ...two.rows]),
      [first.rows.at(-1), one.rows[0], one.rows.at(-1), two.rows[0]],
    );
    await part("find", async () => {
      const far = await usual.ask("state", { find: FAR });
      check("find reaches a far row", far.rows.join() === FAR, far.rows);
      const past = await usual.ask("state", { find: "Row 5999" });
      check("find has a limit and gives no row past it", !past.rows.length);
    });
    const again = await usual.ask("state", { find: FAR });
    await part("click: state", () => usual.presses("state", first, FIRST));
    await part("click: more", () => usual.presses("more", one, LATER));
    await part("click: find", () => usual.presses("find", again, FAR));

    // Its `state` ends the ids of the checks above.
    await part("a changed row", async () => {
      const before = await usual.ask("state");
      await view.evaluate(
        "void (document.querySelector('h2').textContent += ' Changed.')",
      );
      // Chrome can be late with the tree of a page that is covered. `find`
      // does not change what `more` goes on from.
      const until = Date.now() + 5000;
      let seen = false;
      while (!seen && Date.now() < until) {
        await sleep(300);
        const { others } = await usual.ask("state", { find: "Changed." });
        seen = others.some((l) => l.includes("Changed."));
      }
      check("the tree has the changed heading", seen);
      if (!seen) return;
      const after = await usual.ask("state", { more: true });
      for (const line of after.others) say(`  after | ${line}`);
      check(
        "more gives a changed row and no old one",
        after.rows.length > 0 &&
          inOrder([...before.rows, ...after.rows]) &&
          after.others.some((l) => l.includes("Changed.")),
        [before.rows.at(-1), after.rows[0]],
      );
    });
    const older = await usual.ask("state", { find: FAR });

    // A driver whose sessions end soon, and calls in the agent's session only.
    await part("an ended session", async () => {
      const short = await companion("short", {
        ...DRIVER_ENV,
        CUA_DRIVER_RS_SESSION_IDLE_TTL_SECS: String(SHORT_SESSION_S),
      });
      const near = await short.ask("state");
      const gone = await short.ask("state", { find: FAR });
      await short.presses("find", gone, FAR);
      const until =
        Date.now() + SHORT_SESSION_S * 1000 + DRIVER_LOOKS_MS + 3000;
      while (Date.now() < until) {
        await sleep(8000);
        await short.ask("click", { element: near.id(FIRST) });
      }
      const late = await short.ask("click", { element: gone.id(FAR) });
      check(
        "an id of an ended session",
        late.code === "element_unknown",
        late.code,
      );
    });
    await part("click: an older find", () =>
      usual.presses("find, as old as that one", older, FAR),
    );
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
  say(failures ? `FAILED ${failures}` : "ALL PASSED");
  process.exit(failures ? 1 : 0);
}

void main();
