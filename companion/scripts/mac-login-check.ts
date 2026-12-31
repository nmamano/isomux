// Can an agent pick a login that Chrome saved, on a Mac, with the
// companion's own apps, state and click? (tasks 00258b0a and ad8d5ce2)
// Build: bun build --compile --target=bun-darwin-arm64 companion/scripts/mac-login-check.ts --outfile mac-login-check
// Run it as the member who is signed in at the screen, with a log file as
// its argument, while the Isomux companion runs: the check uses the
// companion's driver, so macOS asks for no new permission. It takes about
// a minute, three at most: hands off the mouse and the keyboard. Two Chrome windows open
// and come to the front.
//
// It uses only its own things: two Chromes with a new temporary profile and a
// made-up keychain, two made-up logins, a page on localhost and a temporary
// folder. It never touches the member's Chrome, logins or sites, submits
// nothing and never moves the pointer: it moves its own Chrome windows
// instead. At the end it closes and removes all of it. Of the member's windows
// the log has nothing.
//
// Chrome fills the first login by itself at page load, so each try picks the
// SECOND one, and the page's own field values (read through Chrome's
// debugging port) are the proof. The log says only whether they are right.
//
// 1. Which click on the password field opens the list: the driver's press on
//    the element (an accessibility press, as the companion sent it before task
//    ad8d5ce2) and the companion's click by element. Each with the focus in
//    the field already and not, and with our other Chrome in front and not.
//    The keyboard focus must be back in the app that had it.
// 2. The companion's click on the login fills it, by element and by x,y. When
//    it does not, the driver alone presses each of the two rows that Chrome
//    makes for one login. A try whose pointer moved is void: it says nothing.
// 3. The second Chrome has "Use your screen lock when filling passwords" on:
//    a pick closes the list, fills nothing, and macOS asks for Touch ID or the
//    password. Nobody may answer: the check ends that Chrome after some
//    seconds, and the prompt goes with it.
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
import { createCore, type CoreDeps } from "../core";
import { driverPath } from "../driver";
import { macProxyCommand, socketPath } from "../driver-daemon";
import { appKey, GrantStore } from "../grants";
import { createResolver, isPopupOf } from "../identity";
import { McpClient } from "../mcp";
import { companionHome } from "../platform";
import {
  chromeVersion,
  connectPage,
  debuggingPort,
  fieldValues,
  FOCUSED,
  loadPage,
  PAGE_TITLE,
  PASSWORDS,
  quitChrome,
  saveLogins,
  servePage,
  USERS,
  type Page,
} from "./login-page";

const LOG = process.argv[2];
const RUN_MS = 180_000;
const SIZE = { width: 700, height: 800 };
// Below the place where Chrome shows its bubbles, with room for the list
// under the fields.
const LOW_FORM = 340;
const APP = "/Applications/Google Chrome.app";
// How long the confirm prompt stays open before the check ends its Chrome.
const PROMPT_MS = 4000;
// Parts 0 to 2 start nothing new after this, so that part 3 has its time.
const FIRST_PARTS_MS = 130_000;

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
  in_web_content?: boolean;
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
  // One of our two Chromes. confirm: it asks for Touch ID before a fill.
  const makeProfile = (name: string, confirm: boolean) => {
    const profile = join(dir, name);
    mkdirSync(join(profile, "Default"), { recursive: true });
    // On a Mac with Touch ID, Chrome offers it in a bubble once it has filled
    // a page, and it opens no list where one of its bubbles is. As if the
    // member had answered the offer already:
    writeFileSync(
      join(profile, "Default", "Preferences"),
      JSON.stringify({
        password_manager: {
          has_user_interacted_with_biometric_authentication_promo: true,
          biometric_authentication_filling_promo_counter: 1000,
          biometric_authentication_filling: confirm,
        },
      }),
    );
    if (confirm)
      writeFileSync(
        join(profile, "Local State"),
        JSON.stringify({
          password_manager: { had_biometrics_available: true },
        }),
      );
    return profile;
  };
  const server = servePage(() => LOW_FORM);
  const origin = `http://localhost:${server.port}`;
  let driver: McpClient | undefined;
  // To close at the end.
  const pages: Page[] = [];
  const ports: number[] = [];
  let summary = () => {};
  let stopped = false;
  let partMs = RUN_MS;
  const goOn = () => {
    if (stopped || Date.now() - started > partMs)
      throw new Error(`the time is over (${partMs / 1000} s)`);
  };
  const limit = setTimeout(() => {
    stopped = true;
    for (const page of pages) page.close();
    driver?.close();
  }, RUN_MS);
  try {
    const proxy = macProxyCommand(driverPath(home), socket);
    driver = await McpClient.spawn(proxy.cmd, {
      env: proxy.env,
      timeoutMs: 15_000,
    });
    const cua = driver;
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

    // The main process of the Chrome that runs on this profile.
    const mainPid = async (profile: string) => {
      const line = (await run(["/bin/ps", "-axww", "-o", "pid=,command="])).text
        .split("\n")
        .find(
          (l) =>
            l.includes(`--user-data-dir=${profile}`) && !l.includes("--type="),
        );
      const pid = Number(line?.trim().split(/\s+/)[0]);
      if (!Number.isSafeInteger(pid) || pid <= 1)
        throw new Error("the process of our Chrome was not found");
      return pid;
    };
    const goLaunch = async (name: string, confirm: boolean) => {
      goOn();
      const profile = makeProfile(name, confirm);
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
      const port = await debuggingPort(profile);
      ports.push(port);
      const page = await connectPage(port);
      pages.push(page);
      for (const [i, saved] of (await saveLogins(page, origin)).entries())
        check(`${name}: made-up login ${i + 1} saved`, saved === "ok");
      const asks = await page.evaluate(
        `new Promise((r) => { try { chrome.settingsPrivate.getPref("password_manager.biometric_authentication_filling", (p) => r(p?.value)) } catch { r("unknown") } })`,
      );
      say(`${name}: Touch ID before a fill: ${String(asks)}`);
      await loadPage(page, origin, "/", confirm ? 500 : 3000);
      const pid = await mainPid(profile);
      const own = await until(5000, async () =>
        (await windows({ pid })).find((w) => w.title?.startsWith(PAGE_TITLE)),
      );
      if (!own) throw new Error(`the window of ${name} was not found`);
      return { name, page, pid, window: own.window_id, asks };
    };
    type Chrome = Awaited<ReturnType<typeof goLaunch>>;

    // The second one is the other app in part 1 and shows the confirm prompt in
    // part 3.
    const [main, second] = await Promise.all([
      goLaunch("Chrome 1", false),
      goLaunch("Chrome 2", true),
    ]);
    say(`Chrome ${await chromeVersion(ports[0])}`);

    const nameOf = (pid: number | undefined) =>
      pid === main.pid
        ? main.name
        : pid === second.pid
          ? second.name
          : pid === undefined
            ? "unknown"
            : "another app";
    // The app whose window lies on top.
    const front = async () => {
      const top = (await windows({ on_screen_only: true }))
        .filter((w) => w.layer === 0 && typeof w.z_index === "number")
        .sort((a, b) => b.z_index! - a.z_index!)[0];
      return nameOf(top?.pid);
    };
    // The app that has the keyboard.
    const active = async () => {
      const asn = (await run(["/usr/bin/lsappinfo", "front"])).text.trim();
      const info = asn
        ? (await run(["/usr/bin/lsappinfo", "info", "-only", "pid", asn])).text
        : "";
      const pid = /"?pid"?\s*=\s*(\d+)/.exec(info)?.[1];
      return nameOf(pid === undefined ? undefined : Number(pid));
    };
    // The list of one of our Chromes, when it is open.
    const listNow = async (t: Chrome) =>
      (await windows({ pid: t.pid, on_screen_only: true })).find((w) =>
        isPopupOf(w, t.pid),
      );

    // The open Touch ID and password prompts: windows of macOS's own programs
    // for them. The list of all windows can leave them out, as it does Chrome's
    // list.
    const prompts = async () => {
      const lines = (
        await run(["/bin/ps", "-axww", "-o", "pid=,comm="])
      ).text.split("\n");
      const found: string[] = [];
      for (const program of ["coreautha", "SecurityAgent"]) {
        const pids = lines
          .filter((l) => l.trim().endsWith(`/${program}`))
          .map((l) => Number(l.trim().split(/\s+/)[0]));
        let open = 0;
        for (const pid of pids)
          open += (await windows({ pid, on_screen_only: true })).length;
        found.push(`${program} ${open} (${pids.length} running)`);
      }
      return found.join(", ");
    };

    // Moves our own window, so that the pointer is where the try needs it.
    const place = async (t: Chrome, left: number, top: number) => {
      const target = (await t.page.send("Browser.getWindowForTarget")) as {
        result?: { windowId?: number };
      };
      await t.page.send("Browser.setWindowBounds", {
        windowId: target.result?.windowId,
        bounds: { left: Math.round(left), top: Math.round(top), ...SIZE },
      });
      await sleep(500);
    };
    // The fields and the list are in the left half of our window. The other
    // Chrome goes to the other side.
    const away = async (t: Chrome) => {
      const at = await pointerNow();
      const screen = (await cua.call("get_screen_size", {}))
        .structured as unknown as { width: number; height: number };
      const right = screen.width - SIZE.width;
      const top = Math.max(40, (screen.height - SIZE.height) / 2);
      const left = at.x < screen.width / 2 ? right : 0;
      await place(t === main ? second : main, right - left, top);
      await place(t, left, top);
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
    for (const t of [main, second]) {
      const resolved = await resolver.resolveWindow(t.window);
      if (resolved?.pid !== t.pid) throw new Error("Chrome was not identified");
      grants.allowForSession(appKey(resolved.identity));
    }
    // The driver keeps a session name for the client that used it first, and the
    // member's companion uses the names of core.ts on the same driver: the
    // check needs names of its own. Without them each check read is refused,
    // and a click on a field goes out as a press. Each call in such a session
    // is logged: a press after a good read points to a rule of core.ts.
    const ownSessions: CoreDeps["driver"] = {
      async call(name, args, timeoutMs) {
        const session =
          typeof args.session === "string" ? args.session : undefined;
        const what = `the driver, ${name}${session ? ` in ${session}` : ""}`;
        const from = Date.now();
        const result = await cua
          .call(
            name,
            session ? { ...args, session: `login-check-${session}` } : args,
            timeoutMs,
          )
          .catch((error: unknown) => {
            say(
              `${what}: THROWS ${(error as Error).message} [${Date.now() - from} ms]`,
            );
            throw error;
          });
        const s = result.structured;
        if (result.isError)
          say(
            `${what}: REFUSED ${JSON.stringify(s?.code)} ${result.text.slice(0, 300)} [${Date.now() - from} ms]`,
          );
        else if (session)
          say(
            `${what}: ok, snapshot ${JSON.stringify(s?.snapshot_id)}, degraded ${JSON.stringify(s?.degraded)} ${JSON.stringify(s?.degraded_reason)}, cut ${JSON.stringify(s?.truncated)}, elements ${Array.isArray(s?.elements) ? s.elements.length : "none"} [${Date.now() - from} ms]`,
          );
        return result;
      },
    };
    const core = createCore({
      platform: "darwin",
      driver: ownSessions,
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
    const loginRows = async (t: Chrome, list: number) => {
      const read = await cua.call("get_window_state", {
        pid: t.pid,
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

    // One of our own Chromes' windows only.
    const sayWindows = async (t: Chrome) => {
      for (const w of await windows({ pid: t.pid }))
        say(
          `  window ${w.window_id} of ${t.name}${w.window_id === t.window ? " (the page)" : ""}: layer ${w.layer}, on screen ${w.is_on_screen}, z ${w.z_index}, ${JSON.stringify(w.bounds)} "${w.title ?? ""}"`,
        );
    };

    // The bubbles of our Chrome. Chrome opens no list where one of them is.
    // The check never presses one: its buttons change a setting or ask for
    // Touch ID.
    const bubbles = async (t: Chrome) =>
      (await windows({ pid: t.pid, on_screen_only: true })).filter(
        (w) => w.window_id !== t.window && w.layer === 0 && w.bounds,
      );
    // Where the list opens: below the password field.
    const listPlace = async (t: Chrome) =>
      JSON.parse(
        String(
          await t.page.evaluate(
            `(() => { const f = document.querySelector("#p").getBoundingClientRect(); return JSON.stringify({ x: screenX + f.left, y: screenY + outerHeight - innerHeight + f.bottom, width: f.width + 80, height: 180 }) })()`,
          ),
        ),
      ) as Rect;

    // What the companion looks at before it clicks the password field: without
    // this, a press instead of a mouse click would need a second run to explain.
    const sayField = async (t: Chrome, kind: string) => {
      // Right after a page load the field can be missing for some time.
      const found = await until(5000, async () => {
        const read = await cua.call("get_window_state", {
          pid: t.pid,
          window_id: t.window,
          tree_format: "elements",
          include_screenshot: false,
          session: "isomux-login-check",
          max_elements: 5000,
          timeout_ms: 4000,
        });
        const rows = (read.structured?.elements ?? []) as Row[];
        const field = rows.find(
          (r) => r.role === "AXTextField" && r.label?.includes("Pass"),
        );
        return field?.frame && { read, rows, field, f: field.frame };
      });
      if (!found) return say(`the field in ${kind}: not in the read`);
      const { read, rows, field, f } = found;
      const texts = (read.structured?.observations ?? []) as Row[];
      const [x, y] = [f.x + f.w / 2, f.y + f.h / 2];
      const over = rows.filter(
        ({ frame: r }) =>
          r && x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h,
      );
      say(
        `the field in ${kind}: [${field.element_index}] ${field.role}, in a page ${field.in_web_content === true}, rows in it ${[...rows, ...texts].filter((r) => r.parent_index === field.element_index).length}, read cut ${read.structured?.truncated === true}, over its middle ${over.map((r) => `[${r.element_index}] ${r.role} in [${r.parent_index}]`).join(", ")}`,
      );
    };

    // Opens the list with a click on the password field: "press" is the
    // driver's press on the element, "click" the companion's click by element.
    type Way = "press" | "click";
    // How often each way opened the list, of all its uses.
    const counts = new Map<string, { opened: number; used: number }>();
    summary = () => {
      for (const [how, { opened, used }] of counts)
        say(`SUMMARY ${how}: opened ${opened} of ${used}`);
    };
    const focused = async (t: Chrome) => {
      const now = await t.page.evaluate(
        `"field " + (document.activeElement?.id || "none") + ", page focused " + document.hasFocus()`,
      );
      // Ends the part, so that the next one has its time.
      if (typeof now !== "string")
        throw new Error(`the page of ${t.name} does not answer`);
      return now;
    };
    const scene = async (t: Chrome) =>
      `${await focused(t)}, on top ${await front()}, keyboard ${await active()}`;
    const openList = async (t: Chrome, way: Way, inField = false) => {
      const filled = await loadPage(
        t.page,
        origin,
        inField ? FOCUSED : "/",
        t === second ? 500 : 3000,
      );
      if (!filled) say("Chrome did not fill the page by itself");
      // A new page: no list.
      await until(1500, async () => ((await listNow(t)) ? undefined : true));
      const field = await until(5000, async () => {
        const state = await ask("state", { window: t.window });
        const line = state.ok
          ? (state.tree ?? "")
              .split("\n")
              .find((l) => /^\s*(?:- )?\[\d+\].*AXTextField.*Pass/.test(l))
          : undefined;
        return line && state.ok
          ? `${state.snapshot}:${/\[(\d+)\]/.exec(line)![1]}`
          : undefined;
      });
      if (!field) throw new Error("the password field is not in the tree");
      const before = {
        list: await listNow(t),
        scene: await scene(t),
        page: await t.page.evaluate("document.hasFocus()"),
        keyboard: await active(),
        right:
          (await t.page.evaluate("document.activeElement?.id || 'none'")) ===
          (inField ? "p" : "none"),
      };
      say(`before: list ${before.list ? "OPEN" : "closed"}, ${before.scene}`);
      const from = Date.now();
      if (way === "press") {
        const pressed = await cua.call("click", {
          pid: t.pid,
          window_id: t.window,
          element_token: field,
          delivery_mode: "background",
        });
        say(
          `the driver answers ${pressed.isError ? "an error" : "ok"}: ${pressed.text.slice(0, 300)}`,
        );
      } else {
        const clicked = await ask("click", {
          window: t.window,
          element: field,
        });
        say(`right after the answer: keyboard ${await active()}`);
        // A press can open the list too.
        check(
          "the companion sent a mouse click, not a press",
          clicked.ok && !clicked.detail?.includes("AXPress"),
        );
      }
      const list = await until(1500, () => listNow(t));
      const seen = Date.now();
      const how = `${way}, ${inField ? "focus in the field" : "no focus"}, page focused ${String(before.page)}, keyboard ${before.keyboard}`;
      const count = counts.get(how) ?? { opened: 0, used: 0 };
      counts.set(how, count);
      count.used++;
      if (list) count.opened++;
      await sleep(Math.max(0, 500 - (Date.now() - from)));
      const keyboard = await active();
      say(
        `${list ? `the list opened ${seen - from} ms after the click, layer ${list.layer}` : "NO LIST"}: ${how}; after: ${await scene(t)}`,
      );
      const open = await bubbles(t);
      const facts = {
        // Void: the page or the list was not as the try needs it.
        right: before.right && !before.list,
        keyboardBefore: before.keyboard,
        back: keyboard === before.keyboard,
      };
      if (!list) {
        await sayWindows(t);
        const at = await listPlace(t);
        const over = open.find((w) => overlap(w.bounds!, at));
        say(
          `the place of the list ${JSON.stringify(at)}: ${over ? `under our window ${over.window_id}` : "no other window of our Chrome there"}`,
        );
        if (over)
          throw new Error(
            `NO VERDICT: the Chrome bubble "${over.title ?? ""}" lies where the list opens`,
          );
        return { ...facts, list: undefined, seen };
      }
      for (const w of open)
        say(`a Chrome bubble is open beside the list: "${w.title ?? ""}"`);
      return { ...facts, list, seen };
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
      t: Chrome,
      list: Win,
    ) => Promise<ComputerResult | undefined | typeof CLOSED>;
    // The driver can refuse the raise: who is in front is read, not assumed.
    const raise = async (t: Chrome) => {
      await ask("raise", { window: t.window });
      await sleep(500);
      const now = `on top ${await front()}, keyboard ${await active()}`;
      say(`raised ${t.name}: ${now}`);
      return now === `on top ${t.name}, keyboard ${t.name}`;
    };
    // A void try, and one with no list, is done once more.
    const attempt = async (
      t: Chrome,
      name: string,
      pick: Pick,
    ): Promise<Try> => {
      let result: Try["result"] = "void";
      for (let turn = 0; turn < 2; turn++) {
        goOn();
        say(`--- ${name}${turn ? ", again" : ""}`);
        const { list, seen } = await openList(t, "click");
        if (!list) {
          result = "no list";
          continue;
        }
        // Chrome ignores a pick on a list that is younger than 500 ms.
        await sleep(800);
        const before = await pointerNow();
        const right = !inside(before, list.bounds!);
        say(
          `list ${JSON.stringify(list.bounds)}, pointer ${before.x},${before.y} ${right ? "outside" : "NOT outside"}, ${await scene(t)}, list age ${Date.now() - seen} ms`,
        );
        const inFront = (await front()) === t.name;
        const answer = await pick(t, list);
        if (answer === CLOSED) {
          say("the list closed before the pick");
          result = "no list";
          continue;
        }
        const closed = await until(1500, async () =>
          (await listNow(t)) ? undefined : true,
        );
        await sleep(200);
        const after = await pointerNow();
        const [user, password] = await fieldValues(t.page);
        const filled = user === USERS[1] && password === PASSWORDS[1];
        say(
          `filled ${filled} (user ${user === USERS[1]}, password ${password === PASSWORDS[1]}), list ${closed ? "closed" : "open"}, pointer after ${after.x},${after.y}, ${await scene(t)}`,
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
        await away(t);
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
      async (t, list) => {
        const found = await loginRows(t, list.window_id);
        const row = found[which];
        if (!row) {
          if (!(await listNow(t))) return CLOSED;
          for (const r of found.rows)
            say(`  [${r.element_index}] in ${r.parent_index} ${r.role}`);
          throw new Error("the list does not have the two rows of the login");
        }
        say(
          `the driver presses the ${which} row [${row.element_index}] ${row.role} in [${row.parent_index}]`,
        );
        const result = await cua.call("click", {
          pid: t.pid,
          window_id: list.window_id,
          element_token: `${found.snapshot}:${row.element_index}`,
          delivery_mode: "background",
        });
        say(
          `the driver answers ${result.isError ? "an error" : "ok"}: ${result.text.slice(0, 300)}`,
        );
        return undefined;
      };
    // Through the companion, as an agent does it.
    const click =
      (way: "outer" | "inner" | "x and y"): Pick =>
      async (t, list) => {
        const listed = await ask("apps");
        if (!(await listNow(t))) return CLOSED;
        check(
          "the list is in apps",
          listed.ok &&
            listed.apps?.some((a) =>
              a.windows?.some((w) => w.window === list.window_id),
            ) === true,
        );
        const state = await ask("state", { window: list.window_id });
        if (!state.ok) return (await listNow(t)) ? state : CLOSED;
        const lines = (state.tree ?? "")
          .split("\n")
          .filter((l) => /^\s*(?:- )?\[\d+\]/.test(l) && l.includes(USERS[1]));
        const line = way === "outer" ? lines[0] : lines[lines.length - 1];
        if (!line) {
          if (!(await listNow(t))) return CLOSED;
          throw new Error("the login is not in the list");
        }
        if (way !== "x and y")
          return ask("click", {
            window: list.window_id,
            element: `${state.snapshot}:${/\[(\d+)\]/.exec(line)![1]}`,
          });
        return ask("click", { window: list.window_id, ...centre(line) });
      };

    // Each part runs, also when an earlier one ends with an error.
    const part = async (
      name: string,
      endMs: number,
      go: () => Promise<void>,
    ) => {
      partMs = endMs;
      say(`=== ${name}`);
      try {
        await go();
      } catch (error) {
        check(`${name}: ERROR ${(error as Error).message}`, false);
      }
    };

    await part("0. what the companion sees", FIRST_PARTS_MS, async () => {
      await away(main);
      for (const t of [main, second]) await sayWindows(t);
      for (const path of ["/", FOCUSED]) {
        await loadPage(main.page, origin, path);
        await sayField(main, path === "/" ? "a new page" : "a page with focus");
      }
    });

    await part("1. which click opens the list", FIRST_PARTS_MS, async () => {
      await away(main);
      const opened = new Map<string, boolean | undefined>();
      for (const other of [true, false]) {
        const top = other ? second : main;
        for (const inField of [false, true])
          for (const way of ["press", "click"] as const) {
            const name = `${way}, ${inField ? "focus in the field" : "no focus"}, ${other ? "behind another app" : "in front"}`;
            for (let turn = 0; turn < 2; turn++) {
              goOn();
              if ((await active()) !== top.name || (await front()) !== top.name)
                await raise(top);
              say(`--- ${name}${turn ? ", again" : ""}`);
              const tried = await openList(main, way, inField);
              if (!tried.right || tried.keyboardBefore !== top.name) {
                say("VOID: the page or the app in front was not as needed");
                continue;
              }
              opened.set(name, tried.list !== undefined);
              if (way === "click") {
                check(`${name}: the list opens`, tried.list !== undefined);
                check(`${name}: the keyboard stays with its app`, tried.back);
              }
              break;
            }
            if (!opened.has(name)) check(`${name}: NO VERDICT, void`, false);
          }
      }
      for (const [name, list] of opened)
        say(`OPENS ${name}: ${list ? "a list" : "no list"}`);
    });

    await part("2. a click on the login fills it", FIRST_PARTS_MS, async () => {
      await raise(second);
      const behind = await attempt(
        main,
        "agent, outer row, behind another app",
        click("outer"),
      );
      say(`FILLS behind another app: ${behind.result}`);
      await raise(main);
      let fills = true;
      for (const way of ["outer", "x and y"] as const) {
        const done = await attempt(main, `agent, ${way}`, click(way));
        if (done.result === "not filled") fills = false;
        judge(
          `agent, ${way}: the login is filled and the answer is ok`,
          done,
          done.result === "filled" && done.answer?.ok === true,
        );
      }
      // Facts for the next design, from the same slot.
      if (!fills)
        for (const which of ["outer", "inner"] as const) {
          const tried = await attempt(
            main,
            `driver, ${which} row`,
            press(which),
          );
          say(`FILLS driver, ${which} row: ${tried.result}`);
        }
    });

    await part(
      "3. Chrome asks for Touch ID before a fill",
      RUN_MS,
      async () => {
        await away(second);
        await raise(second);
        const { list: asked } = await openList(second, "click");
        if (!asked) {
          check("NO VERDICT: no list in Chrome 2", false);
          return;
        }
        await sleep(800);
        const known = new Set((await windows({})).map((w) => w.window_id));
        const promptsBefore = await prompts();
        const had = (await fieldValues(second.page)).join("\n");
        const picked = await click("outer")(second, asked);
        const closed = await until(1500, async () =>
          (await listNow(second)) ? undefined : true,
        );
        await sleep(PROMPT_MS);
        say(
          `prompt windows of macOS: ${promptsBefore} before the pick; ${await prompts()} after`,
        );
        // Only a program of macOS is named: another new window can be the
        // member's own.
        const fresh = (await windows({})).filter(
          (w) => !known.has(w.window_id),
        );
        for (const w of fresh) {
          const path = (
            await run(["/bin/ps", "-p", String(w.pid), "-o", "comm="])
          ).text.trim();
          const system =
            /^\/(System\/Library\/(Private)?Frameworks|usr\/libexec)\//.test(
              path,
            );
          say(
            `a new window: ${w.pid === second.pid ? "of Chrome 2" : system ? path.split("/").at(-1) : "another window"}, layer ${w.layer}, on screen ${w.is_on_screen}`,
          );
        }
        const values = await fieldValues(second.page);
        const answered = values[0] === USERS[1] && values[1] === PASSWORDS[1];
        say(
          `list ${closed ? "closed" : "open"}, filled ${answered}, fields empty ${values.join("") === ""}, new windows ${fresh.length}, ${await scene(second)}`,
        );
        if (answered)
          check(
            `NO VERDICT: the login was filled: somebody confirmed it, or Chrome did not ask (setting ${String(second.asks)})`,
            false,
          );
        else {
          check(
            "the pick closes the list and the answer is ok",
            closed === true &&
              picked !== CLOSED &&
              picked !== undefined &&
              picked.ok,
          );
          check("the pick fills nothing", values.join("\n") === had);
        }
      },
    );
  } catch (error) {
    failures++;
    say(`ERROR ${(error as Error).stack ?? String(error)}`);
  } finally {
    clearTimeout(limit);
    summary();
    for (const page of pages) page.close();
    driver?.close();
    // Our own Chromes only: the programs whose arguments name our profiles.
    const ours = async () =>
      (await run(["/bin/ps", "-axww", "-o", "pid=,command="])).text
        .split("\n")
        .filter((l) => l.includes(`--user-data-dir=${dir}/`))
        .map((l) => Number(l.trim().split(/\s+/)[0]))
        .filter((p) => Number.isSafeInteger(p) && p > 1 && p !== process.pid);
    const gone = async () => {
      for (let i = 0; i < 30 && (await ours()).length; i++) await sleep(100);
      return (await ours()).length === 0;
    };
    for (const port of ports) await quitChrome(port).catch(() => {});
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
