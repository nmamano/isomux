// Does a new pin of Cua Driver work on a member's Windows computer or Mac?
// (task c213f1e5) The companion's own code (install, start, core) with the
// driver that driver.ts names, on a Chrome of its own.
// Build: bun build --compile --target=bun-windows-x64|bun-darwin-arm64 companion/scripts/driver-check.ts --outfile driver-check[.exe]
// Run it as the member who is signed in at the screen, with a new log file as
// its argument and another program in front. It takes about a minute and at
// most 6, on the Mac about 2 and at most 7: hands off the mouse and the
// keyboard, except when macOS asks something. The installed companion can go on and does not change.
//
// It uses only its own things: a Chrome with a new temporary profile, pages
// on localhost, the driver in a temporary folder and, on the Mac, a socket
// there. At the end it closes and removes all of it. The page's own values,
// read through Chrome's debugging port, are the proof, not the driver's
// answer. Of the member's windows the log has nothing.
//
// Mac: the driver runs from a new place, as after an update. The log says
// whether macOS still knows its permissions and which windows of macOS opened
// (the alert before the first screenshot is one: the check waits up to 15
// minutes for the person's answer, since the alert takes the keyboard focus,
// and that wait does not count for the times above). It starts over
// a daemon of the installed older driver, on the check's own socket. It kills
// its own daemon once.
//
// On Linux it is a dry run of the check itself.
import { appendFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { homedir, release, tmpdir } from "node:os";
import { join } from "node:path";
import type {
  ComputerAction,
  ComputerResult,
} from "../../shared/computer-protocol";
import { createCore } from "../core";
import {
  CUA_DRIVER_VERSION,
  DRIVER_ENV,
  DRIVER_MCP_ARGS,
  driverApp,
  ensureDriver,
} from "../driver";
import {
  createDriverSupervisor,
  macLaunchCommand,
  macProxyCommand,
  socketPath,
  type DriverSupervisor,
} from "../driver-daemon";
import { appKey, GrantStore } from "../grants";
import { createResolver } from "../identity";
import { McpClient } from "../mcp";
import { companionHome } from "../platform";
import { loadDesktop } from "../windows-desktop";
import { systemProgram } from "../windows-system";
import {
  chromeVersion,
  connectPage,
  debuggingPort,
  quitChrome,
  type Page,
} from "./login-page";

const LOG = process.argv[2];
const mac = process.platform === "darwin";
const windows = process.platform === "win32";
// The driver that members have before the update, for the Mac's hand-over.
const OLDER = "0.68.0";
const TITLE = "Isomux driver check";
const COVER = "Isomux cover";
const DOWNLOAD_MS = 120_000;
// Mac: how long the first screenshot can take.
const PICTURE_MS = 60_000;
// Mac: how long a person has for the alert before the first screenshot.
const ANSWER_MS = 15 * 60_000;
// Then the person lets go of the mouse.
const HANDS_OFF_MS = 5_000;
const RUN_MS = mac ? 240_000 : 180_000;
// The tries of each form of a type at x,y.
const TRIES = 3;
const CLEANUP_MS = 45_000;
const STOP_MS = 8_000;
const DRAGS = 4;

const started = Date.now();
// Mac: the numbers of the open alerts, from the first screenshot on.
const alerts = new Set<string>();
const say = (line: string) => {
  const text = `${String(Date.now() - started).padStart(6)} ${line}${alerts.size ? " [alert open]" : ""}`;
  console.log(text);
  if (LOG) appendFileSync(LOG, text + (windows ? "\r\n" : "\n"));
};
let failures = 0;
const check = (name: string, pass: boolean, detail = "") => {
  if (!pass) failures++;
  say(`${pass ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
};
// Something that the computer did not let us measure: no pass, no fail.
let unmeasured = 0;
const noVerdict = (why: string) => {
  unmeasured++;
  say(`NO VERDICT ${why}`);
};
// Ends the check early with no fault.
const ENOUGH = new Error("not measured");
const sleep = (ms: number) => Bun.sleep(ms);
const run = async (cmd: string[], env: Record<string, string> = {}) => {
  const p = Bun.spawn(cmd, {
    stdin: "ignore",
    stderr: "ignore",
    env: { ...process.env, ...env },
  });
  const text = await new Response(p.stdout).text();
  return { code: await p.exited, text };
};

// One word per element: the tree has Chrome's own buttons too.
const LABELS = [
  "Pressme",
  "Namefield",
  "Otherfield",
  "Choicebox",
  "Levelslider",
] as const;
type Label = (typeof LABELS)[number];
const PAGE = `<!doctype html><title>${TITLE}</title>
<style>body{font:18px sans-serif;margin:20px}button,input,select{display:block;width:420px;height:30px;margin:0 0 18px;font:18px sans-serif}</style>
<h2>The Isomux check uses this window. It closes by itself.</h2>
<button onclick="presses++">Pressme</button>
<input aria-label="Namefield">
<input aria-label="Otherfield">
<select aria-label="Choicebox"><option>One<option>Two<option>Three</select>
<input type="range" min="0" max="100" value="50" aria-label="Levelslider">
${Array.from({ length: 20 }, (_, i) => `<p>Paragraph ${i + 1} is some text to scroll to.</p><button>Row ${i + 1}</button>`).join("\n")}
<script>
var presses = 0, keys = [], stroke = [], seen = [];
const nameOf = (e) => e?.getAttribute?.("aria-label") ?? e?.tagName ?? "the document";
for (const type of ["focusin", "focusout", "pointerdown", "pointerup", "keydown", "input"])
  addEventListener(type, (e) => seen.push([Math.round(e.timeStamp), type, nameOf(e.target)]), true);
for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel"])
  addEventListener(type, (e) => stroke.push([type, e.clientX, e.clientY]), true);
addEventListener("keydown", (e) => keys.push(e.code));
</script>`;
const SAW = `seen.map(([at, type, name]) => "+" + (at - seen[0][0]) + " " + type + " " + name).join(", ") || "nothing"`;
const COVER_PAGE = `<!doctype html><title>${COVER}</title><h2>The Isomux check uses this window. It closes by itself.</h2>`;

const answers = (path: string) =>
  new Promise<boolean>((resolve) => {
    const socket = createConnection({ path });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });

// The daemons on the check's own socket: their pids and commands.
const daemonsOn = async (socket: string) =>
  (await run(["/bin/ps", "-axo", "pid=,command="])).text
    .split("\n")
    .filter((l) => l.includes(` serve --socket ${socket}`))
    .map((l) => ({ pid: Number.parseInt(l), command: l.trim() }))
    // A signal goes to these.
    .filter(({ pid }) => Number.isInteger(pid) && pid > 1);

// Prints the number, the owner and the layer of each window of macOS itself
// that opens, and when it closes: an alert is one. Of other apps it prints
// nothing. It ends by itself, but only after the longest run: the alert would
// stay open for the check if the loop missed its end.
const TURN_MS = 250;
const TURNS = Math.ceil((2 * RUN_MS + ANSWER_MS + 2 * CLEANUP_MS) / TURN_MS);
const MAC_WINDOWS = `
ObjC.import('Cocoa');
ObjC.import('CoreGraphics');
function run() {
  const print = (line) => $.NSFileHandle.fileHandleWithStandardOutput.writeData($(line + '\\n').dataUsingEncoding($.NSUTF8StringEncoding));
  const seen = {};
  let ours = {};
  for (let turn = 0; turn < ${TURNS}; turn++) {
    const all = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1, 0))) || [];
    const now = {};
    for (const w of all) {
      const n = w.kCGWindowNumber;
      now[n] = true;
      if (seen[n]) continue;
      seen[n] = true;
      if (!turn) continue;
      const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(w.kCGWindowOwnerPID);
      const id = app.isNil() ? '' : String(ObjC.unwrap(app.bundleIdentifier) || '');
      if (id && !id.startsWith('com.apple.')) continue;
      ours[n] = true;
      print(n + ' opened: ' + w.kCGWindowOwnerName + ', layer ' + w.kCGWindowLayer);
    }
    for (const n of Object.keys(ours)) {
      if (now[n]) continue;
      delete ours[n];
      print(n + ' closed');
    }
    $.NSThread.sleepForTimeInterval(${TURN_MS / 1000});
  }
}
`;
// The owner of the alert that asks the person for a permission.
const ALERT_OWNER = "UserNotificationCenter";

function chromePath(): string {
  const found = (
    mac
      ? ["/Applications/Google Chrome.app"]
      : windows
        ? [process.env.ProgramFiles, process.env.LOCALAPPDATA].flatMap(
            (root) =>
              root
                ? [join(root, "Google\\Chrome\\Application\\chrome.exe")]
                : [],
          )
        : ["/usr/bin/google-chrome"]
  ).find((path) => existsSync(path));
  if (!found) throw new Error("Chrome is not installed");
  return found;
}

interface Win {
  window_id: number;
  pid: number;
  title?: string;
  app_name?: string;
}

async function main() {
  say(`${process.platform} ${release()}, Cua Driver ${CUA_DRIVER_VERSION}`);
  const chromeApp = chromePath();
  const desktop = windows ? loadDesktop() : undefined;
  const prior = desktop?.foreground();
  const dir = mkdtempSync(join(tmpdir(), "isomux-dc-"));
  // The driver keeps its settings under HOME: this folder's. (On the Mac the
  // daemon gets the member's own from macOS, as the companion's does.)
  if (!mac) process.env.HOME = dir;
  const profile = join(dir, "profile");
  const socket = mac ? socketPath(dir) : "";
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) =>
      new Response(
        new URL(request.url).pathname === "/cover" ? COVER_PAGE : PAGE,
        { headers: { "content-type": "text/html; charset=utf-8" } },
      ),
  });
  const origin = `http://localhost:${server.port}`;
  let supervisor: DriverSupervisor | undefined;
  let stopping: Promise<void> | undefined;
  let chrome: Bun.Subprocess | undefined;
  let macWindows: Bun.Subprocess<"ignore", "pipe", "ignore"> | undefined;
  // Mac: keeps the display on. Behind a lock screen an alert looks closed.
  let awake: Bun.Subprocess | undefined;
  // An alert of an earlier run can still be open: only new ones count.
  let alertsCount = false;
  let page: Page | undefined;
  let port = 0;
  let watching: ReturnType<typeof setInterval> | undefined;
  let limit: ReturnType<typeof setTimeout> | undefined;
  let ending = false;
  let stopped = false;
  const goOn = () => {
    if (stopped) throw new Error("the time is over");
  };
  const lastResort = () => {
    if (ending) return;
    ending = true;
    setTimeout(() => {
      macWindows?.kill();
      awake?.kill();
      chrome?.kill();
      say(`ERROR the cleanup did not end; left behind: ${dir}`);
      process.exit(2);
    }, CLEANUP_MS);
  };
  // Also ends a call that hangs. Safe to call twice. A driver that does not
  // end keeps the rest of the cleanup waiting only for a while.
  const stopDrivers = async () => {
    await Promise.race([supervisor?.stop(), sleep(STOP_MS)]);
  };
  try {
    // The companion's install. Until Chrome opens, nothing shows on the
    // screen.
    const exe = await Promise.race([
      ensureDriver(dir, { log: (line) => say(`install: ${line}`) }),
      sleep(DOWNLOAD_MS).then(() => {
        throw new Error("the driver download took too long");
      }),
    ]);
    say("driver installed");
    const startLimit = () => {
      limit = setTimeout(() => {
        say(`ERROR stopped after ${RUN_MS / 1000} s`);
        failures++;
        stopped = true;
        page?.close();
        stopping = stopDrivers().catch(() => {});
        lastResort();
      }, RUN_MS);
    };
    startLimit();

    // -----------------------------------------------------------------------
    // Our own Chrome.
    const flags = [
      `--user-data-dir=${profile}`,
      "--remote-debugging-port=0",
      "--no-first-run",
      "--no-default-browser-check",
      "--window-position=80,80",
      "--window-size=800,760",
    ];
    if (mac)
      await run([
        "/usr/bin/open",
        "-n",
        "-g",
        "-a",
        chromeApp,
        "--args",
        ...flags,
        "--use-mock-keychain",
        `${origin}/`,
      ]);
    else
      chrome = Bun.spawn(
        [
          chromeApp,
          ...flags,
          // Linux: with no toolbar, so that the short read reaches the page.
          ...(windows
            ? [`${origin}/`]
            : [
                "--no-sandbox",
                "--force-renderer-accessibility",
                `--app=${origin}/`,
              ]),
        ],
        { stdin: "ignore", stdout: "ignore", stderr: "ignore" },
      );
    port = await debuggingPort(profile);
    say(`Chrome ${await chromeVersion(port)}`);
    page = await connectPage(port);
    const view = page;
    const pageValue = (label: Label) =>
      view
        .evaluate(`document.querySelector('[aria-label="${label}"]').value`)
        .then(String);
    const setValue = (label: Label, value: string) =>
      view.evaluate(
        `document.querySelector('[aria-label="${label}"]').value = ${JSON.stringify(value)}`,
      );
    const settled = async <T>(
      read: () => Promise<T>,
      right: (value: T) => boolean,
    ): Promise<T> => {
      for (const end = Date.now() + 1500; ; await sleep(50)) {
        const value = await read();
        if (right(value) || Date.now() >= end) return value;
      }
    };

    // -----------------------------------------------------------------------
    // The driver, started as the companion starts it.
    type Call = (
      name: string,
      args: Record<string, unknown>,
    ) => ReturnType<McpClient["call"]>;
    const list = async (call: Call) =>
      ((await call("list_windows", {})).structured?.windows ?? []) as Win[];
    const find = async (call: Call, title: string) => {
      for (let i = 0; i < 50; i++) {
        goOn();
        const found = (await list(call)).find((w) =>
          w.title?.startsWith(title),
        );
        if (found) return found;
        await sleep(100);
      }
      throw new Error("the window of the check was not found");
    };
    interface Place {
      element: string;
      x: number;
      y: number;
      w: number;
    }
    // The page's own element, when the tree has it.
    type Places = Record<Label, Place> & { page?: string };
    const outcome = (r: ComputerResult) => (r.ok ? "ok" : r.code);
    // An agent of the companion's core on the driver, with a grant for Chrome
    // in the temporary folder.
    const agentOn = async (cua: DriverSupervisor) => {
      const { pid, window_id: window } = await find(
        (name, args) => cua.call(name, args),
        TITLE,
      );

      // -----------------------------------------------------------------------
      // The companion's core, with a grant for Chrome in the temporary folder.
      const resolver = createResolver({
        platform: process.platform,
        listWindows: async (of, timeoutMs) =>
          ((
            await cua.call(
              "list_windows",
              of === undefined ? {} : { pid: of, on_screen_only: true },
              timeoutMs,
            )
          ).structured?.windows ?? []) as Win[],
      });
      const resolved = await resolver.resolveWindow(window);
      if (resolved?.pid !== pid) throw new Error("Chrome was not identified");
      const grants = new GrantStore(join(dir, "grants.json"));
      grants.allowForSession(appKey(resolved.identity));
      const core = createCore({
        platform: process.platform,
        driver: cua,
        ...(desktop ? { desktop } : {}),
        ...(resolver.raiseWindow
          ? { raiseWindow: (id: number) => resolver.raiseWindow!(id) }
          : {}),
        resolveWindow: (id) => resolver.resolveWindow(id),
        prompt: () => Promise.resolve("deny"),
        grants,
        ownProcess: () => false,
        log: () => {},
      });
      let calls = 0;
      const ask = async (
        action: ComputerAction,
        args: Record<string, unknown> = {},
      ): Promise<ComputerResult> => {
        goOn();
        const at = Date.now();
        const answer = await core.handleCall({
          kind: "call",
          id: String(++calls),
          agent: { id: "check", name: "Check" },
          action,
          args: { window, ...args },
        });
        say(
          `${action} ${JSON.stringify(args).slice(0, 120)}: ${answer.ok ? `ok ${answer.detail ?? ""}` : `${answer.code} ${answer.error}`} [${Date.now() - at} ms]`,
        );
        return answer;
      };
      // The first read with a screenshot. On the Mac it can wait for the person.
      const firstPicture = async (): Promise<ComputerResult> => {
        const from = Date.now();
        let late = false;
        const wait = () => {
          if (late) return;
          late = true;
          say(`no screenshot yet${mac ? ". macOS asks: allow it" : ""}`);
        };
        // The read itself can wait for the answer too.
        const slow = setTimeout(wait, 5000);
        try {
          while (Date.now() - from < PICTURE_MS) {
            const state = await ask("state", { screenshot: true });
            if (state.ok && state.png) {
              check(
                "a screenshot",
                true,
                `${late ? "late" : "at once"}, ${Date.now() - from} ms`,
              );
              return state;
            }
            wait();
            await sleep(500);
          }
        } finally {
          clearTimeout(slow);
        }
        throw new Error(`no screenshot in ${PICTURE_MS / 1000} s`);
      };
      let pictured = false;
      // Chrome builds a page's tree some time after a program first asks.
      const ready = async (): Promise<Places> => {
        let tree: string[] = [];
        for (let i = 0; i < 12; i++) {
          const state = pictured
            ? await ask("state", { screenshot: true })
            : await firstPicture();
          pictured = true;
          if (state.ok) {
            tree = (state.tree ?? "").split("\n");
            const found = LABELS.flatMap((label) => {
              for (const line of tree) {
                const m =
                  /^\s*(?:- )?\[(\d+)\] frame=(-?\d+),(-?\d+),(\d+),(\d+) (.*)/.exec(
                    line,
                  );
                if (!m?.[6].includes(label)) continue;
                const [x, y, w, h] = m.slice(2, 6).map(Number);
                return [
                  [
                    label,
                    {
                      element: `${state.snapshot}:${m[1]}`,
                      x: x + w / 2,
                      y: y + h / 2,
                      w,
                    },
                  ] as const,
                ];
              }
              return [];
            });
            if (found.length === LABELS.length) {
              const page = tree
                .find((line) => /\b(Document|AXWebArea)\b/.test(line))
                ?.match(/\[(\d+)\]/)?.[1];
              return {
                ...(Object.fromEntries(found) as Record<Label, Place>),
                ...(page ? { page: `${state.snapshot}:${page}` } : {}),
              };
            }
            say(`the read has ${found.length} of ${LABELS.length} elements`);
          }
          await sleep(500);
        }
        // The window is the check's own, so its tree may go to the log.
        for (const line of tree.slice(0, 60)) say(`  ${line.slice(0, 160)}`);
        throw new Error("the elements are not in the tree");
      };
      return { pid, window, resolver, ask, ready, calls: () => calls };
    };
    type Agent = Awaited<ReturnType<typeof agentOn>>;

    // How often a type at x,y arrives in the field, for each way to come to
    // it. The log has what the page saw, in its order.
    const typesAtPoint = async ({ ask, ready }: Agent) => {
      const clear = () => setValue("Namefield", "");
      const forms: Record<string, () => Promise<{ x: number; y: number }>> = {
        "after a read": async () => (await ready()).Namefield,
        // The page's focus stays in the field.
        "after a type by element": async () => {
          const { x, y, element } = (await ready()).Namefield;
          await ask("type", { element, text: "first" });
          await settled(
            () => pageValue("Namefield"),
            (value) => value === "first",
          );
          await clear();
          return { x, y };
        },
        "with no read": () => Promise.resolve(place),
        "after a click there": async () => {
          const { x, y } = (await ready()).Namefield;
          await ask("click", { x, y });
          await sleep(200);
          return { x, y };
        },
      };
      let place = { x: 0, y: 0 };
      const arrived: Record<string, number> = {};
      let tries = 0;
      for (const [form, prepare] of Object.entries(forms)) {
        arrived[form] = 0;
        for (let i = 0; i < TRIES; i++) {
          await clear();
          await view.evaluate("document.activeElement?.blur()");
          const { x, y } = (place = await prepare());
          const active = () =>
            view.evaluate(
              `nameOf(document.activeElement) + (document.hasFocus() ? "" : " (the page has no focus)")`,
            );
          const before = await active();
          await view.evaluate("seen.length = 0");
          const text = `ab${++tries}`;
          const answer = await ask("type", { x, y, text });
          const value = await settled(
            () => pageValue("Namefield"),
            (now) => now === text,
          );
          if (value === text) arrived[form]++;
          const saw = await view.evaluate(SAW);
          say(
            `type at x,y ${form}: ${outcome(answer)}, ${value === text ? "ARRIVED" : `NOT there, the field has ${JSON.stringify(value)}`}; the page's focus ${String(before)} -> ${String(await active())}; the page saw ${String(saw)}`,
          );
        }
      }
      await clear();
      return arrived;
    };

    // Windows: how far the member's own pointer goes from its place.
    const followPointer = () => {
      const home = desktop?.cursor();
      let farthest = 0;
      const away = () => {
        const now = desktop?.cursor();
        const px =
          home && now ? Math.hypot(now.x - home.x, now.y - home.y) : NaN;
        farthest = Math.max(farthest, px);
        return Math.round(px);
      };
      const following = home ? setInterval(away, 1) : undefined;
      return () => {
        clearInterval(following);
        if (!home) return;
        const left = away();
        say(
          `the member's pointer: at most ${Math.round(farthest)} px away, ${left} px at the end`,
        );
      };
    };

    // Which ways to scroll move the page. A false answer is a fault.
    const scrollsBy = async ({ ask, ready }: Agent) => {
      const moved: Record<string, boolean> = {};
      const scrollY = () => view.evaluate("scrollY").then(Number);
      for (const form of ["no place", "x,y", "a field", "the page"]) {
        await view.evaluate("scrollTo(0, 0)");
        await sleep(300);
        const { Namefield, page } = await ready();
        if (form === "the page" && !page) {
          say("scroll by the page: it is not in the tree");
          continue;
        }
        const { x, y } = Namefield;
        const where =
          form === "x,y"
            ? { x, y }
            : form === "a field"
              ? { element: Namefield.element }
              : form === "the page"
                ? { element: page }
                : {};
        for (const direction of ["down", "up"]) {
          if (direction === "up") {
            if (!moved[form]) await view.evaluate("scrollTo(0, 400)");
            // A smooth scroll takes a moment.
            await sleep(700);
          }
          const start = await scrollY();
          const pointer = followPointer();
          const answer = await ask("scroll", {
            direction,
            amount: 3,
            ...where,
          });
          const end = await settled(scrollY, (now) => now !== start);
          pointer();
          const right = direction === "down" ? end > start : end < start;
          if (direction === "down") moved[form] = right;
          const claim = answer.ok ? answer.moved : false;
          check(
            `scroll ${direction} by ${form}: the answer is true`,
            claim === undefined || claim === right,
            `${outcome(answer)}, the answer says moved ${String(claim)}, the page went from ${start} to ${end}`,
          );
        }
      }
      await view.evaluate("scrollTo(0, 0)");
      await sleep(300);
      return moved;
    };
    if (mac) {
      macWindows = Bun.spawn(
        ["/usr/bin/osascript", "-l", "JavaScript", "-e", MAC_WINDOWS],
        { stdin: "ignore", stdout: "pipe", stderr: "ignore" },
      );
      awake = Bun.spawn(
        ["/usr/bin/caffeinate", "-d", "-w", String(process.pid)],
        { stdin: "ignore", stdout: "ignore", stderr: "ignore" },
      );
      const { stdout } = macWindows;
      void (async () => {
        const decoder = new TextDecoder();
        let rest = "";
        for await (const chunk of stdout) {
          const lines = (rest + decoder.decode(chunk)).split("\n");
          rest = lines.pop() ?? "";
          for (const line of lines) {
            const [number] = line.split(" ");
            if (alertsCount && line.includes(` opened: ${ALERT_OWNER}`))
              alerts.add(number);
            else if (line.endsWith(" closed")) alerts.delete(number);
            say(`MACOS WINDOW ${line}`);
          }
        }
      })().catch(() => {});
      // The daemon of the installed driver, as an update can leave it, but on
      // our socket.
      const app = join(
        companionHome(process.platform, process.env, homedir()),
        `cua-driver-${OLDER}`,
        "Isomux.app",
      );
      if (!existsSync(app)) noVerdict(`no installed driver ${OLDER}`);
      else {
        await run(macLaunchCommand(app, socket));
        for (let i = 0; i < 100 && !(await answers(socket)); i++)
          await sleep(100);
      }
    }
    const proxy = mac ? macProxyCommand(exe, socket) : undefined;
    supervisor = createDriverSupervisor({
      ...(mac
        ? {
            launch: async () => {
              say("the check starts its own daemon");
              await run(macLaunchCommand(driverApp(dir), socket));
            },
            socketAnswers: () => answers(socket),
            stop: async () => {
              if (await answers(socket))
                await run([exe, "stop", "--socket", socket], DRIVER_ENV);
            },
          }
        : {}),
      spawnProxy: () =>
        McpClient.spawn(proxy?.cmd ?? [exe, ...DRIVER_MCP_ARGS], {
          env: proxy?.env ?? DRIVER_ENV,
          timeoutMs: 60_000,
        }),
      log: (line) => say(`driver: ${line}`),
    });
    const cua = supervisor;
    const from = Date.now();
    await cua.start();
    say(`the driver started in ${Date.now() - from} ms`);
    if (mac) {
      const on = await daemonsOn(socket);
      check(
        "the daemon on the socket is the new driver, alone",
        on.length === 1 && on[0].command.includes(driverApp(dir)),
        `${on.length} daemons`,
      );
      const { structured } = await cua.call("check_permissions", {
        prompt: false,
      });
      say(
        `macOS permissions from the new place: accessibility ${String(structured?.accessibility)}, screen recording ${String(structured?.screen_recording)}`,
      );
      if (
        structured?.accessibility !== true ||
        structured.screen_recording !== true
      )
        throw new Error("macOS ASKS AGAIN for a permission of the new driver");
      check("macOS keeps the permissions of the driver", true);
    }
    const four = async (what: string) => {
      const got = await Promise.allSettled(
        [1, 2, 3, 4].map(() => cua.call("list_windows", {})),
      );
      check(
        `four calls at once are answered${what}`,
        got.every((r) => r.status === "fulfilled" && !r.value.isError),
      );
    };
    await four("");
    const agent = await agentOn(cua);
    const { pid, window, resolver, ask, ready } = agent;

    // -----------------------------------------------------------------------
    // Windows: who has the keyboard focus, on each change.
    const who = () => {
      const now = desktop!.foreground();
      if (now === 0) return "no window";
      if (now === window) return "our window";
      if (now === prior) return "the program in front at the start";
      return desktop!.topWindows().find((w) => w.window === now)?.pid === pid
        ? "our Chrome"
        : "a different program";
    };
    let changes = 0;
    let last = "";
    const look = () => {
      const now = who();
      if (last && now !== last) {
        changes++;
        say(`FOCUS ${last} -> ${now}, after call ${agent.calls()}`);
      }
      last = now;
    };
    const until = async (good: () => boolean, ms = 500) => {
      for (const end = Date.now() + ms; Date.now() < end; await sleep(10))
        if (good()) return true;
      return good();
    };
    // The start of the background part: the other program has the focus, and
    // our window shows beside it.
    const inBackground = async () => {
      if (!desktop || !prior) return true;
      if (desktop.foreground() !== prior) desktop.setForeground(prior);
      const good = await until(() => desktop.foreground() === prior);
      await resolver.raiseWindow!(window);
      desktop.announce(window);
      await sleep(300);
      return good && desktop.foreground() === prior;
    };

    // -----------------------------------------------------------------------
    // Every action, in the background.
    say("--- in the background");
    if (!(await inBackground()))
      noVerdict("the other program did not get the focus");
    if (desktop) {
      look();
      watching = setInterval(look, 5);
    }
    const firstCall = agent.calls();
    alertsCount = true;
    let at = await ready();
    if (mac) {
      // The alert can come a moment after the first screenshot.
      for (let i = 0; i < 40 && !alerts.size; i++) await sleep(100);
      const from = Date.now();
      if (alerts.size) {
        say("macOS asks something: the person answers it");
        // The person's time is not the check's.
        clearTimeout(limit);
        while (alerts.size && Date.now() - from < ANSWER_MS) await sleep(200);
        if (alerts.size) {
          noVerdict("the alert of macOS stayed open, so nothing more is tried");
          throw ENOUGH;
        }
        say(`the alert closed after ${Date.now() - from} ms`);
        startLimit();
        await sleep(HANDS_OFF_MS);
        at = await ready();
      } else say("macOS showed no alert");
    }
    const presses = () => view.evaluate("presses").then(Number);
    let answer = await ask("click", { element: at.Pressme.element });
    let count = await settled(presses, (n) => n === 1);
    check("click by element", answer.ok && count === 1, `${count} presses`);
    answer = await ask("click", { x: at.Pressme.x, y: at.Pressme.y });
    count = await settled(presses, (n) => n === 2);
    check("click at x,y", answer.ok && count === 2, `${count} presses`);

    const named = (text: string) =>
      settled(
        () => pageValue("Namefield"),
        (value) => value === text,
      );
    answer = await ask("type", {
      element: at.Namefield.element,
      text: "Zo\u00eb 1",
    });
    let value = await named("Zo\u00eb 1");
    check(
      "type by element",
      answer.ok && value === "Zo\u00eb 1",
      JSON.stringify(value),
    );
    if (windows) {
      await setValue("Namefield", "");
      const { x, y } = at.Namefield;
      answer = await ask("type", { x, y, text: "place" });
      value = await named("");
      check(
        "type at x,y without the focus is refused, and nothing arrives",
        outcome(answer) === "focus_needed" && value === "",
        JSON.stringify(value),
      );
    } else
      for (const [form, n] of Object.entries(await typesAtPoint(agent)))
        check(`type at x,y ${form}`, n === TRIES, `${n} of ${TRIES}`);
    if (!windows) {
      // Two at once: each text belongs to its own field.
      await setValue("Namefield", "");
      const { Namefield, Otherfield } = await ready();
      await Promise.all([
        ask("type", { x: Namefield.x, y: Namefield.y, text: "one" }),
        ask("type", { x: Otherfield.x, y: Otherfield.y, text: "two" }),
      ]);
      await named("one");
      const both = `${await pageValue("Namefield")}, ${await pageValue("Otherfield")}`;
      check("two types at once, at two fields", both === "one, two", both);

      // A point that is no field: the log says where the keys went.
      await setValue("Namefield", "");
      const spot = JSON.parse(
        String(
          await view.evaluate(`(() => {
            const f = document.querySelector('[aria-label="Namefield"]');
            f.focus();
            seen.length = 0;
            const a = f.getBoundingClientRect(), b = document.querySelector("h2").getBoundingClientRect();
            return JSON.stringify({ w: a.width, down: b.y + b.height / 2 - a.y - a.height / 2 });
          })()`),
        ),
      ) as { w: number; down: number };
      answer = await ask("type", {
        x: Namefield.x,
        y: Namefield.y + (spot.down * Namefield.w) / spot.w,
        text: "nofield",
      });
      await sleep(500);
      say(
        `type at the heading, with the field focused before: ${outcome(answer)}, the field has ${JSON.stringify(await pageValue("Namefield"))}; the page saw ${String(await view.evaluate(SAW))}`,
      );
    }
    const keysNow = () => view.evaluate("keys.splice(0).join()").then(String);
    await keysNow();
    answer = await ask("key", { keys: "tab" });
    await sleep(300);
    const pressed = await keysNow();
    check(
      windows
        ? "a key without the focus is refused, and nothing arrives"
        : "key",
      windows
        ? outcome(answer) === "focus_needed" && pressed === ""
        : answer.ok && pressed === "Tab",
      pressed || "no key",
    );

    const scrolls = await scrollsBy(agent);
    check(
      "the page scrolls",
      Object.values(scrolls).includes(true),
      JSON.stringify(scrolls),
    );

    for (let i = 0; i < DRAGS; i++) {
      await setValue("Levelslider", "50");
      at = await ready();
      const { x, y, w, element } = at.Levelslider;
      const right = i % 2 === 0;
      const toX = Math.round(x + (right ? 1 : -1) * (w / 4));
      // The same place in the page: the slider's own box gives the scale of
      // the read's pixels.
      const box = JSON.parse(
        String(
          await view.evaluate(`(() => {
            stroke.length = 0;
            const r = document.querySelector('[aria-label="Levelslider"]').getBoundingClientRect();
            return JSON.stringify({ x: r.x + r.width / 2, w: r.width, ratio: devicePixelRatio });
          })()`),
        ),
      ) as { x: number; w: number; ratio: number };
      const target = box.x + ((toX - x) * box.w) / w;
      const pointer = followPointer();
      answer = await ask("drag", {
        // Both forms of a start.
        ...(i < 2 ? { x, y } : { element }),
        toX,
        toY: y,
      });
      const level = await settled(
        () => pageValue("Levelslider").then(Number),
        (n) => n !== 50,
      );
      pointer();
      const stroke = JSON.parse(
        String(await view.evaluate("JSON.stringify(stroke)")),
      ) as [string, number, number][];
      const down = stroke.find(([type]) => type === "pointerdown");
      const move = stroke.findLast(([type]) => type === "pointermove");
      // The real mouse can move after it.
      const end = stroke.findLast(
        ([type]) => type === "pointerup" || type === "pointercancel",
      );
      const place = (e?: [string, number, number]) =>
        e ? `${e[0]} ${Math.round(e[1])},${Math.round(e[2])}` : "none";
      check(
        `drag ${i + 1} ends at its target`,
        end?.[0] === "pointerup" && Math.abs(end[1] - target) <= 4,
        `the page got ${place(down)}, ${place(move)}, ${place(end)}; target x ${Math.round(target)}, ratio ${box.ratio}`,
      );
      check(
        `drag ${i + 1} moves the slider to the ${right ? "right" : "left"}`,
        answer.ok && (right ? level > 60 : level < 40),
        `50 -> ${level}`,
      );
    }

    at = await ready();
    answer = await ask("select", {
      element: at.Choicebox.element,
      option: "Two",
    });
    value = await settled(
      () => pageValue("Choicebox"),
      (v) => v === "Two",
    );
    // A web dropdown on Windows may refuse the option. The answer must then
    // say so.
    const honest = (result: ComputerResult, right: boolean) =>
      result.ok === right ||
      (result.ok && !result.detail?.startsWith("The dropdown shows"));
    check(
      windows ? "select: the answer is true" : "select",
      windows ? honest(answer, value === "Two") : answer.ok && value === "Two",
      `the page has ${value}`,
    );
    if (desktop) {
      await sleep(1000);
      check(
        `the keyboard focus stayed in ${agent.calls() - firstCall} background calls`,
        changes === 0,
        `${changes} changes`,
      );
    }

    // -----------------------------------------------------------------------
    // Windows: a covered Chrome takes no value; after a raise it does.
    if (desktop) {
      say("--- a covered window");
      const opened = await view.send("Target.createTarget", {
        url: `${origin}/cover`,
        newWindow: true,
        left: 60,
        top: 60,
        width: 860,
        height: 840,
      });
      if (opened.error) throw new Error(JSON.stringify(opened.error));
      let cover: number | undefined;
      await until(
        () =>
          (cover = desktop
            .topWindows()
            .find(
              (w) => w.pid === pid && w.title.startsWith(COVER),
            )?.window) !== undefined,
        5000,
      );
      if (cover === undefined) throw new Error("no second window");
      await inBackground();
      await setValue("Namefield", "");
      await setValue("Choicebox", "One");
      at = await ready();
      await resolver.raiseWindow!(cover);
      await sleep(1200);
      answer = await ask("type", {
        element: at.Namefield.element,
        text: "covered",
      });
      check(
        "type into a covered window",
        outcome(answer) === "window_covered" &&
          (await pageValue("Namefield")) === "",
        String(outcome(answer)),
      );
      answer = await ask("select", {
        element: at.Choicebox.element,
        option: "Three",
      });
      check(
        "select in a covered window",
        outcome(answer) === "window_covered" &&
          (await pageValue("Choicebox")) === "One",
        String(outcome(answer)),
      );
    }

    say("--- raise");
    answer = await ask("raise");
    check("raise", answer.ok);
    await sleep(300);
    at = await ready();
    if (desktop) {
      const focused = desktop.foreground() === window;
      if (!focused) noVerdict("Windows gave the window no focus at the raise");
      answer = await ask("type", {
        element: at.Namefield.element,
        text: "raised",
      });
      value = await named("raised");
      check(
        "type by element after the raise",
        answer.ok && value === "raised",
        `${outcome(answer)}, ${JSON.stringify(value)}`,
      );
      await setValue("Choicebox", "One");
      answer = await ask("select", {
        element: at.Choicebox.element,
        option: "Three",
      });
      value = await settled(
        () => pageValue("Choicebox"),
        (v) => v === "Three",
      );
      check(
        "select after the raise: the answer is true",
        honest(answer, value === "Three"),
        `${outcome(answer)}, the page has ${value}`,
      );
      if (focused) {
        check(
          "the window still has the focus after both",
          desktop.foreground() === window,
        );
        await setValue("Namefield", "");
        answer = await ask("type", {
          x: at.Namefield.x,
          y: at.Namefield.y,
          text: "real keys",
        });
        value = await named("real keys");
        check(
          "type at x,y with the focus",
          answer.ok && value === "real keys",
          `${outcome(answer)}, ${JSON.stringify(value)}`,
        );
      }
    }

    // -----------------------------------------------------------------------
    // Mac: the daemon dies, and the next calls bring it back.
    if (mac) {
      say("--- the daemon dies");
      const [ours] = await daemonsOn(socket);
      if (!ours?.command.includes(driverApp(dir)))
        throw new Error("the check's own daemon was not found");
      process.kill(ours.pid, "SIGKILL");
      for (let i = 0; i < 50 && (await answers(socket)); i++) await sleep(50);
      const back = Date.now();
      await four(" after the daemon died");
      const on = await daemonsOn(socket);
      check(
        "the new daemon is from the check's own app",
        on.length === 1 &&
          on[0].pid !== ours.pid &&
          on[0].command.includes(driverApp(dir)),
        `${on.length} daemons, ${Date.now() - back} ms`,
      );
      at = await ready();
      answer = await ask("click", { element: at.Pressme.element });
      count = await settled(presses, (n) => n === 3);
      check("click after that", answer.ok && count === 3, `${count} presses`);
    }
  } catch (error) {
    if (error !== ENOUGH) {
      failures++;
      say(`ERROR ${(error as Error).stack ?? String(error)}`);
    }
  } finally {
    clearInterval(watching);
    clearTimeout(limit);
    lastResort();
    page?.close();
    await stopping;
    await stopDrivers();
    if (mac) {
      for (let i = 0; i < 20 && (await daemonsOn(socket)).length; i++)
        await sleep(200);
      for (const { pid } of await daemonsOn(socket)) {
        say("a daemon of the check did not stop, so it is killed");
        process.kill(pid, "SIGKILL");
      }
      if (port) await quitChrome(port).catch(() => {});
      macWindows?.kill();
      awake?.kill();
      // macOS forgets the temporary copy of the app.
      await run([
        "/System/Library/Frameworks/CoreServices.framework/Versions/A/Frameworks/LaunchServices.framework/Versions/A/Support/lsregister",
        "-u",
        driverApp(dir),
      ]);
    }
    if (chrome) {
      const inFront =
        desktop !== undefined &&
        desktop
          .topWindows()
          .some(
            (w) => w.window === desktop.foreground() && w.pid === chrome!.pid,
          );
      if (windows)
        Bun.spawnSync(
          [
            systemProgram("taskkill.exe"),
            "/F",
            "/T",
            "/PID",
            String(chrome.pid),
          ],
          { timeout: 10_000 },
        );
      else chrome.kill();
      await chrome.exited;
      if (inFront && prior) desktop.setForeground(prior);
    }
    await server.stop(true);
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
        ? `PASSED, but ${unmeasured} not measured`
        : "PASSED",
  );
  process.exit(failures ? 1 : unmeasured ? 3 : 0);
}

void main();
