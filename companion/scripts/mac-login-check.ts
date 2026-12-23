// Can an agent pick a login that Chrome saved, on a Mac, with the
// companion's own apps, state and click? (task 00258b0a)
// Build: bun build --compile --target=bun-darwin-arm64 companion/scripts/mac-login-check.ts --outfile mac-login-check
// Run it as the member who is signed in at the screen, with a log file as
// its argument, while the Isomux companion runs: the check uses the
// companion's driver, so macOS asks for no new permission. It takes up to
// two minutes: hands off the mouse and the keyboard. Its Chrome window opens
// in the background and can come to the front.
//
// It uses only its own things: a Chrome with a new temporary profile and a
// made-up keychain, two made-up logins, a page on localhost and a temporary
// folder. It never touches the member's Chrome, logins or sites, submits
// nothing and never moves the pointer: it moves its own Chrome window
// instead. The only key it sends is the down arrow, to its own Chrome. At the
// end it closes and removes all of it. Of the member's windows the log has
// nothing.
//
// Chrome fills the first login by itself at page load, so each try picks the
// SECOND one, and the page's own field values (read through Chrome's
// debugging port) are the proof. The log says only whether they are right.
//
// First it looks which click on the password field opens the list: on Linux
// Chrome opens it on a mouse press or an arrow key, not on an accessibility
// press.
// Then the driver alone presses each of the two rows that Chrome makes for
// one login. When the outer one does not fill with our window in front and
// the pointer elsewhere, the companion's way to click is wrong, and the check
// stops there. A try whose pointer moved is void: it says nothing about the
// row.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, release, tmpdir } from "node:os";
import { join } from "node:path";
import type {
  ComputerAction,
  ComputerResult,
} from "../../shared/computer-protocol";
import { createCore } from "../core";
import { DRIVER_ENV, driverPath } from "../driver";
import { socketPath } from "../driver-daemon";
import { appKey, GrantStore } from "../grants";
import { createResolver, isPopupOf } from "../identity";
import { McpClient } from "../mcp";
import { companionHome } from "../platform";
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
const RUN_MS = 110_000;
const SIZE = { width: 700, height: 800 };
// Below the place where Chrome shows its bubbles, with room for the list
// under the fields.
const LOW_FORM = 340;
const HIGH_FORM = 60;
const APP = "/Applications/Google Chrome.app";

const started = Date.now();
const say = (line: string) => {
  const text = `${String(Date.now() - started).padStart(6)} ${line}`;
  console.log(text);
  if (LOG) appendFileSync(LOG, text + "\n");
};
let failures = 0;
const check = (name: string, pass: boolean, detail = "") => {
  if (!pass) failures++;
  say(`${pass ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
};
const sleep = (ms: number) => Bun.sleep(ms);
const run = async (cmd: string[]) => {
  const p = Bun.spawn(cmd, { stdin: "ignore", stderr: "ignore" });
  const text = await new Response(p.stdout).text();
  return { code: await p.exited, text };
};

type Point = { x: number; y: number };
type Rect = { x: number; y: number; width: number; height: number };
type Win = {
  window_id: number;
  pid: number;
  app_name?: string;
  title?: string;
  layer?: number;
  is_on_screen?: boolean;
  z_index?: number;
  bounds?: Rect;
};
type Row = {
  element_index: number;
  role: string;
  label?: string;
  value?: string;
  parent_index?: number;
  frame?: { x: number; y: number; w: number; h: number };
  screenshot_frame?: { x: number; y: number; w: number; h: number };
};
const overlap = (a: Rect, b: Rect) =>
  a.x < b.x + b.width &&
  b.x < a.x + a.width &&
  a.y < b.y + b.height &&
  b.y < a.y + a.height;
const inside = (p: Point, r: Rect) =>
  p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;

// Asks the Chrome on this debugging port to quit.
async function quitChrome(port: number) {
  const { webSocketDebuggerUrl } = (await (
    await fetch(`http://127.0.0.1:${port}/json/version`)
  ).json()) as { webSocketDebuggerUrl: string };
  const socket = new WebSocket(webSocketDebuggerUrl);
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 2000);
    socket.onclose = () => resolve();
    socket.onopen = () =>
      socket.send(JSON.stringify({ id: 1, method: "Browser.close" }));
  });
  socket.close();
}

// The centre of a tree row, in pixels of the read's screenshot.
const centre = (line: string): Point => {
  const frame = /frame=(-?\d+),(-?\d+),(\d+),(\d+)/.exec(line);
  if (!frame) throw new Error("the row has no place: the read has no picture");
  const [x, y, w, h] = frame.slice(1).map(Number);
  return { x: x + Math.round(w / 2), y: y + Math.round(h / 2) };
};

async function main() {
  if (process.platform !== "darwin") throw new Error("run this on a Mac");
  const home = companionHome(process.platform, process.env, homedir());
  const socket = socketPath(home);
  if (!existsSync(socket))
    throw new Error("the Isomux companion is not running");
  if (!existsSync(APP)) throw new Error("Chrome is not installed");
  say(`macOS (Darwin ${release()})`);
  const dir = mkdtempSync(join(tmpdir(), "isomux-login-check-"));
  const profile = join(dir, "profile");
  // On a Mac with Touch ID, Chrome offers it in a bubble once it has filled a
  // page, and it opens no list where one of its bubbles is. As if the member
  // had answered the offer already:
  mkdirSync(join(profile, "Default"), { recursive: true });
  writeFileSync(
    join(profile, "Default", "Preferences"),
    JSON.stringify({
      password_manager: {
        has_user_interacted_with_biometric_authentication_promo: true,
        biometric_authentication_filling_promo_counter: 1000,
      },
    }),
  );
  let formTop = LOW_FORM;
  const server = servePage(() => formTop);
  const origin = `http://localhost:${server.port}`;
  let driver: McpClient | undefined;
  let page: Page | undefined;
  let port = 0;
  let summary = () => {};
  let stopped = false;
  const goOn = () => {
    if (stopped) throw new Error(`the time is over (${RUN_MS / 1000} s)`);
  };
  const limit = setTimeout(() => {
    stopped = true;
    page?.close();
    driver?.close();
  }, RUN_MS);
  try {
    driver = await McpClient.spawn(
      [driverPath(home), "mcp", "--socket", socket],
      { env: DRIVER_ENV, timeoutMs: 15_000 },
    );
    const cua = driver;
    // In the background, as the member's Chrome is when an agent uses it.
    await run([
      "/usr/bin/open",
      "-n",
      "-g",
      "-a",
      APP,
      "--args",
      `--user-data-dir=${profile}`,
      "--remote-debugging-port=0",
      "--use-mock-keychain",
      "--no-first-run",
      "--no-default-browser-check",
      `--window-size=${SIZE.width},${SIZE.height}`,
      "about:blank",
    ]);
    port = await debuggingPort(profile);
    say(`Chrome ${await chromeVersion(port)}`);
    page = await connectPage(port);
    const chrome = page;
    for (const [i, saved] of (await saveLogins(page, origin)).entries())
      check(`made-up login ${i + 1} saved`, saved === "ok");
    // Touch ID before a fill: the list closes and nothing is filled until
    // the member answers.
    say(
      `Touch ID before a fill: ${String(
        await page.evaluate(
          `new Promise((r) => { try { chrome.settingsPrivate.getPref("password_manager.biometric_authentication_filling", (p) => r(p?.value)) } catch { r("unknown") } })`,
        ),
      )}`,
    );

    const windows = async (args: Record<string, unknown>) =>
      ((await cua.call("list_windows", args)).structured?.windows ??
        []) as Win[];
    const pointerNow = async (): Promise<Point> =>
      (await cua.call("get_cursor_position", {}))
        .structured as unknown as Point;
    const until = async <T>(ms: number, look: () => Promise<T | undefined>) => {
      for (const end = Date.now() + ms; ; await sleep(100)) {
        goOn();
        const found = await look();
        if (found !== undefined || Date.now() > end) return found;
      }
    };

    await loadPage(page, origin);
    const own = await until(5000, async () =>
      (await windows({})).find((w) => w.title?.startsWith(PAGE_TITLE)),
    );
    if (!own) throw new Error("the check's Chrome window was not found");
    const pid = own.pid;
    const front = async () => {
      const top = (await windows({ on_screen_only: true }))
        .filter((w) => w.layer === 0 && typeof w.z_index === "number")
        .sort((a, b) => b.z_index! - a.z_index!)[0];
      if (!top) return "unknown";
      return top.pid === pid ? "our Chrome" : "another app";
    };
    // The list of our Chrome, when it is open.
    const listNow = async () =>
      (await windows({ pid, on_screen_only: true })).find((w) =>
        isPopupOf(w, pid),
      );

    // Moves our own window, so that the pointer is where the try needs it.
    const place = async (left: number, top: number) => {
      const target = (await chrome.send("Browser.getWindowForTarget")) as {
        result?: { windowId?: number };
      };
      await chrome.send("Browser.setWindowBounds", {
        windowId: target.result?.windowId,
        bounds: { left: Math.round(left), top: Math.round(top), ...SIZE },
      });
      await sleep(500);
    };
    const away = async () => {
      const at = await pointerNow();
      const screen = (await cua.call("get_screen_size", {}))
        .structured as unknown as { width: number; height: number };
      // The fields and the list are in the left half of our window.
      await place(
        at.x < screen.width / 2 ? screen.width - SIZE.width : 0,
        Math.max(40, (screen.height - SIZE.height) / 2),
      );
    };

    // The companion's own code, with a grant for Chrome in the temporary
    // folder.
    const resolver = createResolver({
      platform: "darwin",
      listWindows: async (of, timeoutMs) =>
        ((
          await cua.call(
            "list_windows",
            of === undefined ? {} : { pid: of, on_screen_only: true },
            timeoutMs,
          )
        ).structured?.windows ?? []) as Win[],
    });
    const grants = new GrantStore(join(dir, "grants.json"));
    const resolved = await resolver.resolveWindow(own.window_id);
    if (resolved?.pid !== pid) throw new Error("Chrome was not identified");
    grants.allowForSession(appKey(resolved.identity));
    const core = createCore({
      platform: "darwin",
      driver: cua,
      resolveWindow: (id) => resolver.resolveWindow(id),
      prompt: () => Promise.resolve("deny"),
      grants,
      ownProcess: () => false,
      log: () => {},
    });
    let calls = 0;
    // apps names the member's own windows too: its answer is not logged.
    const ask = async (
      action: ComputerAction,
      args: Record<string, unknown> = {},
    ): Promise<ComputerResult> => {
      goOn();
      const from = Date.now();
      const answer = await core.handleCall({
        kind: "call",
        id: String(++calls),
        agent: { id: "check", name: "Check" },
        action,
        args,
      });
      if (action !== "apps" || !answer.ok)
        say(
          `${action} ${JSON.stringify(args)}: ${answer.ok ? `ok ${answer.detail ?? ""}` : `${answer.code} ${answer.error}`} [${Date.now() - from} ms]`,
        );
      return answer;
    };

    // Chrome's rows of the second login: the outer one, then the one in it.
    const loginRows = async (list: number) => {
      const read = await cua.call("get_window_state", {
        pid,
        window_id: list,
        tree_format: "both",
      });
      const rows = (read.structured?.elements ?? []) as Row[];
      const mine = rows.filter((r) =>
        `${r.label ?? ""} ${r.value ?? ""}`.includes(USERS[1]),
      );
      const inner = mine.find((r) =>
        mine.some((o) => o.element_index === r.parent_index),
      );
      const outer = mine.find((r) => r.element_index === inner?.parent_index);
      return {
        rows,
        outer,
        inner,
        snapshot: String(read.structured?.snapshot_id),
      };
    };

    // Our own Chrome's windows only.
    const sayWindows = async () => {
      for (const w of await windows({ pid }))
        say(
          `  our window ${w.window_id}${w.window_id === own.window_id ? " (the page)" : ""}: layer ${w.layer}, on screen ${w.is_on_screen}, z ${w.z_index}, ${JSON.stringify(w.bounds)} "${w.title ?? ""}"`,
        );
    };

    // The bubbles of our Chrome. Chrome opens no list where one of them is.
    // The check never presses one: its buttons change a setting or ask for
    // Touch ID.
    const bubbles = async () =>
      (await windows({ pid, on_screen_only: true })).filter(
        (w) => w.window_id !== own.window_id && w.layer === 0 && w.bounds,
      );
    // Where the list opens: below the password field.
    const listPlace = async () =>
      JSON.parse(
        String(
          await chrome.evaluate(
            `(() => { const f = document.querySelector("#p").getBoundingClientRect(); return JSON.stringify({ x: screenX + f.left, y: screenY + outerHeight - innerHeight + f.bottom, width: f.width + 80, height: 180 }) })()`,
          ),
        ),
      ) as Rect;

    // Opens the list with a click on the password field, as an agent does:
    // by its place in the screenshot (a mouse event), or by element (an
    // accessibility press), and then with the down key.
    type Way = "x and y" | "element" | "element, then down";
    let raised = false;
    let bubbleSeen = false;
    // How often each way opened the list, of all its uses.
    const counts = new Map<string, { opened: number; used: number }>();
    summary = () => {
      for (const [how, { opened, used }] of counts)
        say(`SUMMARY ${how}: opened ${opened} of ${used}`);
    };
    const when = () => (raised ? "after a raise" : "before a raise");
    const focused = async () =>
      String(
        await chrome.evaluate(
          `"field " + (document.activeElement?.id || "none") + ", page focused " + document.hasFocus()`,
        ),
      );
    const openList = async (way: Way) => {
      if (!(await loadPage(chrome, origin)))
        say("Chrome did not fill the page by itself in 3 s");
      // A new page: no list, and the focus in no field.
      await until(1500, async () => ((await listNow()) ? undefined : true));
      say(
        `new page: list ${(await listNow()) ? "OPEN" : "closed"}, ${await focused()}`,
      );
      const field = await until(5000, async () => {
        const state = await ask("state", { window: own.window_id });
        const line = state.ok
          ? (state.tree ?? "")
              .split("\n")
              .find((l) => /^\s*(?:- )?\[\d+\].*AXTextField.*Pass/.test(l))
          : undefined;
        return line && state.ok
          ? { line, snapshot: state.snapshot }
          : undefined;
      });
      if (!field) throw new Error("the password field is not in the tree");
      await ask("click", {
        window: own.window_id,
        ...(way === "x and y"
          ? centre(field.line)
          : {
              element: `${field.snapshot}:${/\[(\d+)\]/.exec(field.line)![1]}`,
            }),
      });
      const from = Date.now();
      let list = await until(
        way === "element, then down" ? 700 : 1500,
        listNow,
      );
      // With an open list, down would select a row.
      if (!list && way === "element, then down") {
        await ask("key", { window: own.window_id, keys: "down" });
        list = await until(1500, listNow);
      }
      const seen = Date.now();
      const count = counts.get(`${way}, ${when()}`) ?? { opened: 0, used: 0 };
      counts.set(`${way}, ${when()}`, count);
      count.used++;
      say(
        `${list ? `the list opened ${seen - from} ms after the click, layer ${list.layer}` : "no list"}: ${way}, ${when()}, ${await focused()}, in front ${await front()}`,
      );
      const open = await bubbles();
      if (open.length) bubbleSeen = true;
      if (!list) {
        await sayWindows();
        const place = await listPlace();
        const over = open.find((w) => overlap(w.bounds!, place));
        say(
          `the place of the list ${JSON.stringify(place)}: ${over ? `under our window ${over.window_id}` : "no other window of our Chrome there"}`,
        );
        if (over)
          throw new Error(
            `NO VERDICT: the Chrome bubble "${over.title ?? ""}" lies where the list opens`,
          );
        return undefined;
      }
      for (const w of open)
        say(`a Chrome bubble is open beside the list: "${w.title ?? ""}"`);
      count.opened++;
      // Chrome ignores a pick on a list that is younger than 500 ms.
      await sleep(800);
      return { list, seen };
    };

    // void: the pointer was not where the try needs it, so the try says
    // nothing.
    type Try = {
      result: "filled" | "not filled" | "void" | "no list" | "not in front";
      answer?: ComputerResult;
    };
    // The list was closed when the pick looked for its rows.
    const CLOSED = "closed";
    type Pick = (
      list: Win,
    ) => Promise<ComputerResult | undefined | typeof CLOSED>;
    // The driver can refuse the raise: who is in front is read, not assumed.
    const raise = async () => {
      await ask("raise", { window: own.window_id });
      raised = true;
      await sleep(500);
      await sayWindows();
      return (await front()) === "our Chrome";
    };
    // The way that opens the list. A void try, and one with no list, is done
    // once more.
    let way: Way = "x and y";
    const attempt = async (
      name: string,
      pointer: "outside" | "on the row",
      pick: Pick,
    ): Promise<Try> => {
      let result: Try["result"] = "void";
      for (let turn = 0; turn < 2; turn++) {
        goOn();
        say(`--- ${name}, ${when()}${turn ? ", again" : ""}`);
        const opened = await openList(way);
        if (!opened) {
          result = "no list";
          continue;
        }
        const { list, seen } = opened;
        const before = await pointerNow();
        const { outer } = await loginRows(list.window_id);
        if (!outer && !(await listNow())) {
          say("the list closed before the pick");
          result = "no list";
          continue;
        }
        const f = outer?.frame;
        const on =
          f && inside(before, { x: f.x, y: f.y, width: f.w, height: f.h });
        const right =
          pointer === "outside" ? !inside(before, list.bounds!) : on === true;
        const page = String(await chrome.evaluate("document.visibilityState"));
        say(
          `list ${JSON.stringify(list.bounds)}, pointer ${before.x},${before.y} ${right ? pointer : `NOT ${pointer}`}, in front ${await front()}, page ${page}, list age ${Date.now() - seen} ms`,
        );
        const inFront = (await front()) === "our Chrome";
        const answer = await pick(list);
        if (answer === CLOSED) {
          say("the list closed before the pick");
          result = "no list";
          continue;
        }
        const closed = await until(1500, async () =>
          (await listNow()) ? undefined : true,
        );
        await sleep(200);
        const after = await pointerNow();
        const [user, password] = await fieldValues(chrome);
        const filled = user === USERS[1] && password === PASSWORDS[1];
        say(
          `filled ${filled} (user ${user === USERS[1]}, password ${password === PASSWORDS[1]}), list ${closed ? "closed" : "open"}, pointer after ${after.x},${after.y}, in front ${await front()}`,
        );
        if (right && before.x === after.x && before.y === after.y) {
          // A fill is a fact anywhere; a miss counts only in front.
          if (filled || inFront)
            return { result: filled ? "filled" : "not filled", answer };
          say("our Chrome was not in front, so the miss says nothing");
          result = "not in front";
          continue;
        }
        say("VOID: the pointer was not where the try needs it, or it moved");
        result = "void";
        if (pointer === "outside") await away();
      }
      return { result };
    };
    // A try that says nothing about the row fails the check in its own words.
    const judge = (name: string, tried: Try, pass: boolean) =>
      tried.result !== "filled" && tried.result !== "not filled"
        ? check(
            `${name}: NO VERDICT, ${{ void: "the pointer moved", "no list": "the list did not stay open", "not in front": "our Chrome was not in front" }[tried.result]}`,
            false,
          )
        : check(name, pass, tried.result);
    const press =
      (which: "outer" | "inner"): Pick =>
      async (list) => {
        const found = await loginRows(list.window_id);
        const row = found[which];
        if (!row) {
          if (!(await listNow())) return CLOSED;
          for (const r of found.rows)
            say(`  [${r.element_index}] in ${r.parent_index} ${r.role}`);
          throw new Error("the list does not have the two rows of the login");
        }
        say(
          `the driver presses the ${which} row [${row.element_index}] ${row.role} in [${row.parent_index}]`,
        );
        const result = await cua.call("click", {
          pid,
          window_id: list.window_id,
          element_token: `${found.snapshot}:${row.element_index}`,
          delivery_mode: "background",
        });
        say(
          `the driver answers ${result.isError ? "an error" : "ok"}: ${result.text.slice(0, 300)}`,
        );
        return undefined;
      };

    await away();
    await sayWindows();
    // Which click opens the list, and does a pick work before a raise? Facts,
    // no verdict.
    const ways: Way[] = ["x and y", "element", "element, then down"];
    const opening = async () => {
      const works: Way[] = [];
      for (const each of ways) if (await openList(each)) works.push(each);
      say(`OPENS ${when()}: ${works.join("; ") || "no way"}`);
      return works;
    };
    const behind = await opening();
    if (behind.length) {
      way = behind[0];
      const tried = await attempt(
        "driver, outer row",
        "outside",
        press("outer"),
      );
      say(`FILLS before a raise, outer row: ${tried.result}`);
    }
    const inFront = await raise();
    say(`FRONT after the raise: ${inFront ? "our Chrome" : "NOT our Chrome"}`);
    const opens = await opening();
    check("a click on the field opens the list", opens.length > 0);
    if (!opens.length) {
      say("NO VERDICT on the rows");
      return;
    }
    way = opens[0];
    say(`the tries open the list by: ${way}`);

    const outer = await attempt("driver, outer row", "outside", press("outer"));
    judge(
      "driver: the outer row fills the login",
      outer,
      outer.result === "filled",
    );
    if (outer.result === "not filled") {
      say("STOP: the companion's way to click is wrong on this Mac");
      // A fact for the next design, from the same slot.
      await attempt("driver, inner row", "outside", press("inner"));
    }
    if (outer.result !== "filled") return;
    const inner = await attempt("driver, inner row", "outside", press("inner"));
    judge(
      "driver: the inner row fills nothing",
      inner,
      inner.result === "not filled",
    );

    // From here through the companion, as an agent does it.
    const click =
      (way: "outer" | "inner" | "x and y"): Pick =>
      async (list) => {
        const listed = await ask("apps");
        if (!(await listNow())) return CLOSED;
        check(
          "the list is in apps",
          listed.ok &&
            listed.apps?.some((a) =>
              a.windows?.some((w) => w.window === list.window_id),
            ) === true,
        );
        const state = await ask("state", { window: list.window_id });
        if (!state.ok) return (await listNow()) ? state : CLOSED;
        const lines = (state.tree ?? "")
          .split("\n")
          .filter((l) => /^\s*(?:- )?\[\d+\]/.test(l) && l.includes(USERS[1]));
        const line = way === "outer" ? lines[0] : lines[lines.length - 1];
        if (!line) {
          if (!(await listNow())) return CLOSED;
          throw new Error("the login is not in the list");
        }
        if (way !== "x and y")
          return ask("click", {
            window: list.window_id,
            element: `${state.snapshot}:${/\[(\d+)\]/.exec(line)![1]}`,
          });
        return ask("click", { window: list.window_id, ...centre(line) });
      };
    for (const way of ["outer", "inner", "x and y"] as const) {
      const done = await attempt(`agent, ${way}`, "outside", click(way));
      judge(
        `agent, ${way}: the login is filled and the answer is ok`,
        done,
        done.result === "filled" && done.answer?.ok === true,
      );
    }

    // The window goes to where the login's row opens under the pointer.
    // A pointer high on the screen needs a row high in the window.
    if (!bubbleSeen) formTop = HIGH_FORM;
    say(
      `--- the pointer on the row, form ${bubbleSeen ? "low: a Chrome bubble was open" : "high: no Chrome bubble was open"}`,
    );
    const opened = await openList(way);
    const row = opened && (await loginRows(opened.list.window_id)).outer?.frame;
    if (!row) throw new Error("no list to place under the pointer");
    const at = await pointerNow();
    const bounds = (await windows({ pid, on_screen_only: true })).find(
      (w) => w.window_id === own.window_id,
    )!.bounds!;
    const left = bounds.x + at.x - (row.x + row.w / 2);
    const top = bounds.y + at.y - (row.y + row.h / 2);
    // macOS keeps a window below its menu bar.
    if (left < 0 || top < 40) {
      say("SKIPPED: the pointer is too near the edge of the screen");
      return;
    }
    await place(left, top);
    const under = await attempt(
      "agent, the pointer on the row",
      "on the row",
      click("inner"),
    );
    judge(
      "the pointer on the row: click_ignored, or the login is filled",
      under,
      under.result === "filled"
        ? under.answer?.ok === true
        : under.answer?.ok === false && under.answer.code === "click_ignored",
    );
  } catch (error) {
    failures++;
    say(`ERROR ${(error as Error).stack ?? String(error)}`);
  } finally {
    clearTimeout(limit);
    summary();
    page?.close();
    driver?.close();
    // Our own Chrome only: the program whose arguments name our profile.
    const ours = async () =>
      (await run(["/bin/ps", "-axww", "-o", "pid=,command="])).text
        .split("\n")
        .filter((l) => l.includes(`--user-data-dir=${profile}`))
        .map((l) => Number(l.trim().split(/\s+/)[0]))
        .filter((p) => Number.isSafeInteger(p) && p > 1 && p !== process.pid);
    const gone = async () => {
      for (let i = 0; i < 30 && (await ours()).length; i++) await sleep(100);
      return (await ours()).length === 0;
    };
    if (port) await quitChrome(port).catch(() => {});
    if (!(await gone()))
      for (const signal of ["SIGTERM", "SIGKILL"] as const) {
        const left = await ours();
        if (left.length) say(`Chrome did not quit: ${signal}`);
        for (const p of left)
          try {
            process.kill(p, signal);
          } catch {
            // It ended already.
          }
        await gone();
      }
    say(`our Chrome processes left: ${(await ours()).length}`);
    await server.stop(true);
    for (let i = 0; i < 10 && existsSync(dir); i++) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        await sleep(300);
      }
    }
    say(`temporary folder removed ${!existsSync(dir)}`);
    say(failures ? `FAILED ${failures}` : "ALL PASSED");
  }
}

void main().then(
  () => process.exit(failures ? 1 : 0),
  (error: unknown) => {
    say(`ERROR ${(error as Error).message}`);
    process.exit(1);
  },
);
