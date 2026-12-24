// Two versions of Cua Driver on Windows, side by side (task c213f1e5): does a
// call move the keyboard focus in Chrome, does a slider move in a drag, does a
// value write reach a covered or a minimized window? It measures and judges
// nothing.
// Build: bun build --compile --target=bun-windows-x64 companion/scripts/windows-driver-measure.ts --outfile windows-driver-measure.exe
// Run it in the member's interactive session (not Session 0), with a new log
// file as its argument, while another program is in front at the right side.
// It takes about 2 minutes, at most 7 with the downloads: hands off the mouse
// and the keyboard, and nothing else starts meanwhile.
//
// It uses only its own things: a Chrome with a new temporary profile (two
// windows), a page on localhost, the two drivers in a temporary folder. It
// clicks only in an empty place of its own window. At the end it closes and
// removes all of it. The log has no name and no title.
//
// What it gave for 0.68.0 and 0.85.0 with Chrome 159 on Windows 11:
//                                              0.68.0     0.85.0
//   write, our window has the focus: moved     4 of 4     0 of 12
//   drag in the background: focus moved        4 of 4     0 of 4
//   drag in the background: slider moved       0 of 4     4 of 4
//   write into a covered window: arrived       3 of 3     0 of 3 (refused)
//   write into a minimized window: arrived     3 of 3     0 of 3 (refused)
//   the same: focus moved                      3 of 3     0 of 3
// A drag counts as an input of the member: the driver injects touch input.
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { release, tmpdir } from "node:os";
import { join } from "node:path";
import { DRIVER_ENV, disableDriverUpdateCheck } from "../driver";
import { createResolver } from "../identity";
import { McpClient, type ToolResult } from "../mcp";
import { loadDesktop } from "../windows-desktop";
import { POWERSHELL, systemProgram } from "../windows-system";
import {
  chromeVersion,
  connectPage,
  debuggingPort,
  type Page,
} from "./login-page";
import { loadClick } from "./windows-click";

// The Windows zips and their SHA-256 in each release's SHA256SUMS.
const OLDER = "0.68.0";
const NEWER = "0.85.0";
const DRIVERS = {
  [OLDER]: "44704faba1e013e3859c8c11500e77d3303950c32634fd8980473516e5ba69ea",
  [NEWER]: "6451f99e8b09de726c38bde5b7bf9def1e25d785f370dcdaad3c1452a96bd051",
};
type Version = keyof typeof DRIVERS;

const LOG = process.argv[2];
const TITLE = "Isomux driver check";
const COVER = "Isomux cover";
// The versions take turns, so that a change of the computer in the meantime
// does not look like a difference between them.
const CHAIN_TURNS = 4;
const CHAINS = { [OLDER]: 1, [NEWER]: 3 };
const DRAG_TURNS = 2;
const DRAGS = 2;
const HIDDEN_TURNS = 3;
const BEHIND_ROUNDS = 6;
const RAISE_ROUNDS = 4;
const LOOK_MS = 5;
const QUIET_MS = 1000;
const DOWNLOAD_MS = 120_000;
const RUN_MS = 270_000;
const CLEANUP_MS = 30_000;

const started = Date.now();
const say = (line: string) => {
  const text = `${String(Date.now() - started).padStart(6)} ${line}`;
  console.log(text);
  if (LOG) appendFileSync(LOG, text + "\r\n");
};
const sleep = (ms: number) => Bun.sleep(ms);

const PAGE = `<!doctype html><title>${TITLE}</title>
<style>body{font:18px sans-serif;margin:20px}input,[contenteditable]{display:block;width:420px;height:26px;margin:0 0 14px;font:18px sans-serif;border:1px solid}</style>
<h2>The Isomux check uses this window. It closes by itself.</h2>
<input aria-label="Name"><div role="textbox" contenteditable aria-label="Blank"></div>
<input type="range" min="0" max="100" value="50" aria-label="Level">`;
const COVER_PAGE = `<!doctype html><title>${COVER}</title><h2>The Isomux check uses this window. It closes by itself.</h2>`;

async function fetchDriver(dir: string, version: Version): Promise<string> {
  const target = join(dir, version);
  const answer = await fetch(
    `https://github.com/trycua/cua/releases/download/cua-driver-rs-v${version}/cua-driver-rs-${version}-windows-x86_64-binary.zip`,
  );
  if (!answer.ok) throw new Error(`${version}: HTTP ${answer.status}`);
  const bytes = new Uint8Array(await answer.arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== DRIVERS[version])
    throw new Error(`${version}: the download has another SHA-256`);
  const zip = join(dir, `${version}.zip`);
  writeFileSync(zip, bytes);
  const unpack = Bun.spawn(
    [
      POWERSHELL(),
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "Expand-Archive -LiteralPath $env:ISOMUX_ARCHIVE -DestinationPath $env:ISOMUX_TARGET -Force",
    ],
    {
      env: { ...process.env, ISOMUX_ARCHIVE: zip, ISOMUX_TARGET: target },
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      windowsHide: true,
    },
  );
  if ((await unpack.exited) !== 0)
    throw new Error(`${version}: the zip could not be unpacked`);
  return join(target, "cua-driver.exe");
}

// The time stamp of the session's last mouse or keyboard input. A posted
// message does not change it, SendInput does.
function loadLastInput() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- bun:ffi only on Windows
  const ffi = require("bun:ffi") as typeof import("bun:ffi");
  const { dlopen, FFIType, ptr } = ffi;
  const user32 = dlopen("user32.dll", {
    GetLastInputInfo: { args: [FFIType.ptr], returns: FFIType.i32 },
  }).symbols;
  const kernel32 = dlopen("kernel32.dll", {
    GetTickCount: { args: [], returns: FFIType.u32 },
  }).symbols;
  // LASTINPUTINFO: its size, then the time.
  const info = new Uint32Array([8, 0]);
  return () => {
    const known = user32.GetLastInputInfo(ptr(info)) !== 0;
    return {
      stamp: known ? info[1] : 0,
      ageMs: known ? (kernel32.GetTickCount() - info[1]) >>> 0 : NaN,
    };
  };
}

interface Tally {
  calls: number;
  refused: number;
  // Calls that click: whether the page's own focus came to the field.
  clicks: number;
  reached: number;
  moved: number;
  // Of these, the focus was back where it started at the end of the call's
  // quiet time.
  back: number;
  byPerson: number;
  notMeasured: number;
}

async function main() {
  if (process.platform !== "win32") throw new Error("run this on Windows");
  const desktop = loadDesktop();
  const lastInput = loadLastInput();
  const click = loadClick(desktop);
  const home = desktop.foreground();
  say(
    `Windows ${release()}, last input ${Math.round(lastInput().ageMs / 1000)} s ago`,
  );
  if (!home) throw new Error("no program is in front");
  const chromeExe = [
    process.env.ProgramFiles ?? "C:\\Program Files",
    process.env.LOCALAPPDATA,
  ]
    .flatMap((root) =>
      root ? [join(root, "Google\\Chrome\\Application\\chrome.exe")] : [],
    )
    .find((exe) => existsSync(exe));
  if (!chromeExe) throw new Error("Chrome is not installed");
  const dir = mkdtempSync(join(tmpdir(), "isomux-focus-check-"));
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) =>
      new Response(
        new URL(request.url).pathname === "/cover" ? COVER_PAGE : PAGE,
        { headers: { "content-type": "text/html; charset=utf-8" } },
      ),
  });
  let driver: McpClient | undefined;
  let chrome: Bun.Subprocess | undefined;
  let page: Page | undefined;
  let watching: ReturnType<typeof setInterval> | undefined;
  let limit: ReturnType<typeof setTimeout> | undefined;
  let ending = false;
  let stopped = false;
  let failed = false;
  let broken = false;
  const tallies = new Map<string, Tally>();
  const goOn = () => {
    if (stopped) throw new Error("the time is over");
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
    // Before Chrome opens nothing shows on the screen.
    const exes = await Promise.race([
      Promise.all([fetchDriver(dir, OLDER), fetchDriver(dir, NEWER)]).then(
        ([pinned, newer]) => ({ [OLDER]: pinned, [NEWER]: newer }),
      ),
      sleep(DOWNLOAD_MS).then(() => {
        throw new Error("the driver download took too long");
      }),
    ]);
    say("both drivers ready, opening Chrome");
    limit = setTimeout(() => {
      say(`ERROR stopped after ${RUN_MS / 1000} s`);
      failed = true;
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
        "--window-size=800,860",
        `http://localhost:${server.port}/`,
      ],
      { stdin: "ignore", stdout: "ignore", stderr: "ignore" },
    );
    const pid = chrome.pid;
    const port = await debuggingPort(profile);
    say(`Chrome ${await chromeVersion(port)}`);
    page = await connectPage(port);
    const view = page;
    const findWindow = async (title: string) => {
      for (let i = 0; i < 50; i++) {
        const found = desktop
          .topWindows()
          .find((w) => w.pid === pid && w.title.startsWith(title));
        if (found) return found.window;
        await sleep(100);
      }
      throw new Error("the window of the check was not found");
    };
    const window = await findWindow(TITLE);

    // -----------------------------------------------------------------------
    // Who has the focus, and whether a person did something.
    const who = () => {
      const now = desktop.foreground();
      if (now === 0) return "no window";
      if (now === window) return "our window";
      if (now === home) return "the program in front at the start";
      const owner = desktop.topWindows().find((w) => w.window === now)?.pid;
      if (owner === pid) return "our Chrome";
      // Private in the client, which nothing else needs.
      if (owner !== undefined && owner === driver?.["proc"].pid)
        return "the driver";
      return "a different program";
    };
    let during = "the start";
    let from = Date.now();
    let changes: string[] = [];
    let person: number[] = [];
    let last = "";
    let stamp = lastInput().stamp;
    // True while the check itself clicks.
    let own = false;
    const look = () => {
      const input = lastInput();
      if (input.stamp !== stamp) {
        stamp = input.stamp;
        if (!own) person.push(Date.now() - input.ageMs);
      }
      const now = who();
      if (now === last) return;
      const line = `${Date.now() - from} ms ${now}`;
      if (last) {
        changes.push(line);
        say(
          `FOCUS during "${during}": ${last} -> ${now} at ${Date.now() - from} ms, last input ${input.ageMs} ms before${own ? " (the check's own click)" : ""}`,
        );
      }
      last = now;
    };
    look();
    watching = setInterval(look, LOOK_MS);
    const label = (name: string) => {
      look();
      during = name;
      from = Date.now();
      changes = [];
      person = person.filter((at) => at > from - 1000);
    };

    const tally = (name: string) => {
      let t = tallies.get(name);
      if (!t)
        tallies.set(
          name,
          (t = {
            calls: 0,
            refused: 0,
            clicks: 0,
            reached: 0,
            moved: 0,
            back: 0,
            byPerson: 0,
            notMeasured: 0,
          }),
        );
      return t;
    };
    const call = async (
      name: string,
      run: () => Promise<ToolResult>,
      clicks = false,
    ) => {
      goOn();
      const t = tally(name);
      label(name);
      const start = last;
      const result = await run();
      const took = Date.now() - from;
      await sleep(QUIET_MS);
      look();
      const touched = person.length > 0;
      t.calls++;
      if (result.isError) t.refused++;
      const back = last === start;
      if (changes.length) {
        t.moved++;
        if (back) t.back++;
        if (touched) t.byPerson++;
      }
      // Off the clock: the page answers after the look at the focus.
      const reached =
        clicks &&
        (await view.evaluate(
          `document.activeElement?.getAttribute("aria-label") === "Name"`,
        )) === true;
      if (clicks) t.clicks++;
      if (reached) t.reached++;
      const code = result.structured?.code;
      say(
        `CALL ${name} #${t.calls}: ${result.isError ? `refused ${typeof code === "string" ? code : result.text.slice(0, 120)}` : "ok"}, ${took} ms, ${changes.length ? `focus MOVED${back ? " and came back" : ""}: ${changes.join(", ")}` : "focus stayed"}${clicks ? `, the click ${reached ? "reached" : "did NOT reach"} the page` : ""}${touched ? ", mouse or keyboard INPUT at that time" : ""}`,
      );
    };
    const skip = (names: string[], why: string) => {
      for (const name of names) tally(name).notMeasured++;
      say(`NOT MEASURED ${names.join(", ")}: ${why}`);
    };

    // -----------------------------------------------------------------------
    // The start of each round.
    const until = async (good: () => boolean, ms = 500) => {
      for (const end = Date.now() + ms; Date.now() < end; await sleep(10))
        if (good()) return true;
      return good();
    };
    // Our window to the top without the focus: Chrome hides the page of a
    // covered window, and the own click needs its place free.
    const uncover = async () => {
      await resolver.raiseWindow!(window);
      desktop.announce(window);
      await sleep(300);
    };
    const homeInFront = async () => {
      label("the other program gets the focus");
      const asked = desktop.foreground() !== home;
      if (asked) desktop.setForeground(home);
      if (!(await until(() => desktop.foreground() === home))) return false;
      // That program comes to the top on its own thread, maybe a little later.
      if (asked) await sleep(150);
      // The focus also brings that program over our window, whether it came
      // from here or from the driver, which gives it back.
      const order = desktop.topWindows().map((w) => w.window);
      if (order.indexOf(home) < order.indexOf(window)) await uncover();
      return desktop.foreground() === home;
    };
    const ownClick = async () => {
      label("the check's own click");
      const rect = desktop.topWindows().find((w) => w.window === window)?.rect;
      if (!rect) return false;
      own = true;
      const answer = await click(
        window,
        Math.round(rect.left + (rect.right - rect.left) * 0.85),
        Math.round(rect.top + (rect.bottom - rect.top) * 0.5),
      );
      // The stamp of the last input can come a little late.
      await sleep(100);
      look();
      own = false;
      if (answer !== "clicked") say(`own click: ${answer}`);
      await sleep(400);
      return desktop.foreground() === window;
    };
    const blur = () => view.evaluate("document.activeElement?.blur()");

    // -----------------------------------------------------------------------
    // One driver at a time, each with its own settings folder.
    let cua: McpClient;
    const base = { pid, window_id: window };
    const background = { ...base, delivery_mode: "background" };
    const startDriver = async (version: Version) => {
      label(`the start of driver ${version}`);
      driver?.close();
      const own = join(dir, `home-${version}`);
      mkdirSync(join(own, "local"), { recursive: true });
      disableDriverUpdateCheck({ HOME: own });
      // The newer one lists the tools that the companion calls only with this
      // flag, which the pinned one does not know.
      const flags = version === NEWER ? ["--legacy-mcp"] : [];
      cua = await McpClient.spawn([exes[version], "mcp", ...flags], {
        env: {
          ...DRIVER_ENV,
          HOME: own,
          USERPROFILE: own,
          LOCALAPPDATA: join(own, "local"),
        },
        timeoutMs: 15_000,
      });
      driver = cua;
      say(`--- driver ${version}`);
    };
    interface Field {
      token: string;
      x: number;
      y: number;
    }
    // As the companion reads for an agent. Chrome builds a page's tree some
    // time after the first program asks for it.
    const read = async () => {
      label("a read");
      for (let i = 0; i < 12; i++) {
        goOn();
        const state = await cua.call("get_window_state", {
          ...base,
          tree_format: "both",
        });
        const rows = (
          Array.isArray(state.structured?.elements)
            ? state.structured.elements
            : []
        ) as Record<string, unknown>[];
        const field = (label: string): Field | undefined => {
          const row = rows.find(
            (r) => r.label === label && r.role !== "Document",
          );
          const f = row?.screenshot_frame as
            { x: number; y: number; w: number; h: number } | undefined;
          return typeof row?.element_token === "string" && f
            ? { token: row.element_token, x: f.x + f.w / 2, y: f.y + f.h / 2 }
            : undefined;
        };
        const name = field("Name");
        const blank = field("Blank");
        const level = field("Level");
        if (name && blank && level) return { name, blank, level };
        await sleep(400);
      }
      throw new Error("the fields are not in the tree");
    };
    // The companion's own check read, in a session apart.
    const checkRead = () =>
      cua.call("get_window_state", {
        ...base,
        tree_format: "elements",
        include_screenshot: false,
        session: "isomux-focus-check",
      });
    const clickAt = ({ x, y }: Field) =>
      cua.call("click", { ...background, x, y });
    const typeAt = ({ x, y }: Field) =>
      cua.call("type_text", { ...background, x, y, text: "no" });
    const typeInto = ({ token }: Field) =>
      cua.call("type_text", {
        ...background,
        element_token: token,
        text: "no",
      });
    const write = ({ token }: Field, value: string) =>
      cua.call("set_value", { ...background, element_token: token, value });
    const key = () => cua.call("press_key", { ...background, key: "return" });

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
    const raise = async () => {
      await resolver.raiseWindow!(window);
      desktop.setForeground(window);
      desktop.announce(window);
    };

    // -----------------------------------------------------------------------
    // Another program in front: nothing here may move the focus.
    const behind = async (
      version: Version,
      name: string,
      run: () => Promise<ToolResult>,
      clicks = false,
    ) => {
      const full = `${version}, behind: ${name}`;
      if (!(await homeInFront()))
        return skip([full], "the other program did not get the focus");
      // A click moves the page's own focus only from another place.
      await blur();
      await call(full, run, clicks);
    };
    // An error in one part leaves the other parts their time.
    const part = async (names: string[], run: () => Promise<void>) => {
      try {
        await run();
      } catch (error) {
        goOn();
        broken = true;
        say(`ERROR ${(error as Error).stack ?? String(error)}`);
        skip(names, "an error ended this part");
      }
    };
    const value = (name: string) =>
      view.evaluate(`document.querySelector('[aria-label="${name}"]').value`);
    const codeOf = (r: ToolResult) =>
      r.isError
        ? `refused ${typeof r.structured?.code === "string" ? r.structured.code : r.text.slice(0, 120)}`
        : "ok";
    // Never the same text twice: a write that did nothing leaves an old one.
    let written = 0;
    const textOf = (version: Version) => `${version} text ${++written}`;
    // Turn by turn, and each turn starts with the other version.
    const turns = (count: number): Version[] =>
      Array.from({ length: count }, (_, i) =>
        i % 2 ? [NEWER, OLDER] : [OLDER, NEWER],
      ).flat() as Version[];

    // The write may not take the focus from our window. As the companion did
    // it when the focus went away.
    for (const version of turns(CHAIN_TURNS)) {
      const CHAIN = `${version}, our window has the focus: type, read, write, read`;
      await part([CHAIN], async () => {
        await startDriver(version);
        for (let i = 0; i < CHAINS[version]; i++) {
          if (!(await homeInFront())) {
            skip([CHAIN], "the other program did not get the focus");
            continue;
          }
          if (!(await ownClick())) {
            skip([CHAIN], "our window did not get the focus");
            continue;
          }
          const { name } = await read();
          const text = textOf(version);
          const steps: string[] = [];
          const step = async (what: string, run: () => Promise<ToolResult>) => {
            look();
            const before = last;
            const at = Date.now() - from;
            const result = await run();
            look();
            steps.push(
              `${what} ${codeOf(result)} ${at}-${Date.now() - from} ms [${before} | ${last}]`,
            );
            return result;
          };
          await call(CHAIN, async () => {
            await step("type", () => typeInto(name));
            await step("read", checkRead);
            const result = await step("write", () => write(name, text));
            await step("read", checkRead);
            return result;
          });
          say(`  each call [focus before | after]: ${steps.join("; ")}`);
          say(`  the page has the text: ${(await value("Name")) === text}`);
        }
      });
    }

    // The slider's own value is the proof, not the driver's answer.
    for (const version of turns(DRAG_TURNS)) {
      const DRAG = `${version}, behind: drag of the slider`;
      await part([DRAG], async () => {
        await startDriver(version);
        for (let i = 0; i < DRAGS; i++) {
          await view.evaluate(
            `document.querySelector('[aria-label="Level"]').value = 50`,
          );
          const { level } = await read();
          if (!(await homeInFront())) {
            skip([DRAG], "the other program did not get the focus");
            continue;
          }
          await call(DRAG, () =>
            cua.call("drag", {
              ...background,
              from_x: level.x,
              from_y: level.y,
              to_x: level.x + (i % 2 ? -120 : 120),
              to_y: level.y,
            }),
          );
          say(`  slider: 50 -> ${String(await value("Level"))}`);
        }
      });
    }

    // A write into a window that nobody sees.
    const bounds = async (set: Record<string, unknown>) => {
      const found = (await view.send("Browser.getWindowForTarget")) as {
        result?: { windowId?: number };
      };
      const answer = await view.send("Browser.setWindowBounds", {
        windowId: found.result?.windowId,
        bounds: set,
      });
      if (answer.error) throw new Error(JSON.stringify(answer.error));
    };
    label("the second window opens");
    const opened = await view.send("Target.createTarget", {
      url: `http://localhost:${server.port}/cover`,
      newWindow: true,
      left: 80,
      top: 80,
      width: 800,
      height: 860,
    });
    if (opened.error) throw new Error(JSON.stringify(opened.error));
    const cover = await findWindow(COVER);
    const coversAll = () => {
      const all = desktop.topWindows();
      const over = all.findIndex((w) => w.window === cover);
      const under = all.findIndex((w) => w.window === window);
      const a = all[over]?.rect;
      const b = all[under]?.rect;
      return (
        !!a &&
        !!b &&
        over < under &&
        a.left <= b.left &&
        a.top <= b.top &&
        a.right >= b.right &&
        a.bottom >= b.bottom
      );
    };
    for (const version of turns(HIDDEN_TURNS)) {
      const COVERED = `${version}, covered window: write`;
      const MINIMIZED = `${version}, minimized window: write`;
      await part([COVERED, MINIMIZED], async () => {
        await startDriver(version);
        {
          label("the window comes back");
          await bounds({ windowState: "normal" });
          // Smaller than the window that covers it.
          await bounds({ left: 100, top: 110, width: 700, height: 760 });
          await uncover();
          if (!(await homeInFront())) {
            skip(
              [COVERED, MINIMIZED],
              "the other program did not get the focus",
            );
            return;
          }
          const { name } = await read();
          label("the second window covers it");
          await resolver.raiseWindow!(cover);
          // Chrome looks for covered windows some time after a change.
          await sleep(1200);
          if (coversAll()) {
            const text = textOf(version);
            await call(COVERED, () => write(name, text));
            say(`  the page has the text: ${(await value("Name")) === text}`);
          } else skip([COVERED], "the second window does not cover it");
          label("the window is minimized");
          await bounds({ windowState: "minimized" });
          await sleep(800);
          const text = textOf(version);
          await call(MINIMIZED, () => write(name, text));
          say(`  the page has the text: ${(await value("Name")) === text}`);
        }
      });
    }
    label("the window comes back");
    await bounds({ windowState: "normal" });
    await uncover();

    // Another program has the focus: nothing here may move it.
    const CLICK = "click at x,y";
    const TYPE_AT = "type at x,y";
    const WRITE_BEHIND = "write by element";
    const KEY = "key";
    await part(
      [CLICK, TYPE_AT, WRITE_BEHIND, KEY].map((n) => `${NEWER}, behind: ${n}`),
      async () => {
        await startDriver(NEWER);
        for (let i = 0; i < BEHIND_ROUNDS; i++) {
          const { name, blank } = await read();
          await behind(NEWER, CLICK, () => clickAt(name), true);
          await behind(NEWER, TYPE_AT, () => typeAt(name), true);
          if (i % 2) continue;
          await behind(NEWER, WRITE_BEHIND, () =>
            write(i % 4 ? name : blank, `behind ${i}`),
          );
          await behind(NEWER, KEY, key);
        }
      },
    );
    // As an agent does it after window_covered.
    const RAISED = `${NEWER}, focus from a raise: write`;
    await part([RAISED], async () => {
      for (let i = 0; i < RAISE_ROUNDS; i++) {
        const { name } = await read();
        if (!(await homeInFront())) {
          skip([RAISED], "the other program did not get the focus");
          continue;
        }
        label("a raise");
        await raise();
        if (!(await until(() => desktop.foreground() === window))) {
          skip([RAISED], "Windows refused the focus");
          continue;
        }
        await sleep(300);
        await call(RAISED, () => write(name, `raise ${i}`));
      }
    });
    label("the end");
  } catch (error) {
    failed = true;
    say(`ERROR ${(error as Error).stack ?? String(error)}`);
  } finally {
    clearInterval(watching);
    clearTimeout(limit);
    lastResort();
    page?.close();
    driver?.close();
    const ours =
      chrome !== undefined &&
      desktop
        .topWindows()
        .some(
          (w) => w.window === desktop.foreground() && w.pid === chrome!.pid,
        );
    if (chrome) {
      Bun.spawnSync(
        [systemProgram("taskkill.exe"), "/F", "/T", "/PID", String(chrome.pid)],
        { timeout: 10_000 },
      );
      await chrome.exited;
    }
    await server.stop(true);
    if (ours) desktop.setForeground(home);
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
  let missing = false;
  for (const [name, t] of tallies) {
    if (t.notMeasured) missing = true;
    say(
      `SUMMARY ${name}: moved ${t.moved} of ${t.calls}${t.moved ? `, ${t.back} came back` : ""}${t.byPerson ? `, ${t.byPerson} with mouse or keyboard input at that time` : ""}; refused ${t.refused}${t.clicks ? `; reached the page ${t.reached} of ${t.clicks}` : ""}${t.notMeasured ? `, not measured ${t.notMeasured}` : ""}`,
    );
  }
  say(
    failed
      ? "ENDED EARLY"
      : broken
        ? "MEASURED, but an error ended a part"
        : missing
          ? "MEASURED, but not all"
          : "MEASURED",
  );
  process.exit(failed || broken ? 1 : missing ? 3 : 0);
}

void main();
