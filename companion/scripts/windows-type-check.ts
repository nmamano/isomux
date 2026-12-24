// Can an agent type and press keys in Chrome on Windows, with the companion's
// own raise, state, click, type and key? (task 8f6abb9d)
// Build: bun build --compile --target=bun-windows-x64 companion/scripts/windows-type-check.ts --outfile windows-type-check.exe
// Run it in the member's interactive session (not Session 0), with a log
// file as its argument, while another program is in front. It takes about a
// minute: hands off the mouse and the keyboard. Windows can refuse its window
// the focus. Then the program makes the click of a person, once, in an empty
// place of its own window, and puts the pointer back. When that gives no focus
// either, the window asks the person for a click. The companion never does
// this: it leaves the click to the member.
//
// It uses only its own things: a Chrome with a new temporary profile, a page
// on localhost, its own Cua Driver and a temporary folder. It presses real
// keys, only through the companion's own checks and only in its own Chrome
// windows, and submits nothing. At the end it closes and removes all of it.
// The log never has the title of another window. The screens must be on.
//
// The page records its own values and events (read through Chrome's debugging
// port): they are the proof, not what the companion answers.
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
import { loadDesktop } from "../windows-desktop";
import { systemProgram } from "../windows-system";
import {
  chromeVersion,
  connectPage,
  debuggingPort,
  type Page,
} from "./login-page";
import { loadClick } from "./windows-click";

const LOG = process.argv[2];
const TITLE = "Isomux typing check";
const SECOND = "Isomux second window";
const DOWNLOAD_MS = 120_000;
const RUN_MS = 110_000;
const CLICK_WAIT_MS = 30_000;
const SETTLE_MS = 1500;
const FIRST_KEYS_MS = 10_000;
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
// A part that Windows or the person did not let us measure: no pass, no fail.
let unmeasured = 0;
const noVerdict = (why: string) => {
  unmeasured++;
  say(`NO VERDICT ${why}`);
};
const sleep = (ms: number) => Bun.sleep(ms);

// "Stubborn" puts its old text back, as a page that refuses an edit does. No
// label here may also be one of Chrome's own buttons, such as Back: the tree
// has those too.
const FIELDS = `
<input id="name" aria-label="Name">
<textarea id="notes" aria-label="Notes" rows="3"></textarea>
<input id="pass" type="password" autocomplete="off" aria-label="Pass">
<input id="old" aria-label="Old" value="old text">
<input id="stubborn" aria-label="Stubborn" value="kept">
<div id="draft" role="textbox" contenteditable aria-label="Draft"><b>Dear</b> all</div>
<div id="blank" role="textbox" contenteditable aria-label="Blank"></div>
<input id="long" aria-label="Long">
<select id="choice" aria-label="Choice"><option>One<option>Two</select>
<button id="far" aria-label="Far" style="display:block;margin-top:2000px" onclick="this.dataset.pressed = 'yes'">Far</button>`;
const LABELS = [
  "Name",
  "Notes",
  "Pass",
  "Old",
  "Stubborn",
  "Draft",
  "Blank",
  "Long",
] as const;
type Label = (typeof LABELS)[number];
// Only measured: a read may lack them.
type Extra = "Choice" | "Far";
const servePage = () =>
  Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) =>
      new Response(
        new URL(request.url).pathname === "/second"
          ? `<!doctype html><title>${SECOND}</title><textarea id="other" autofocus aria-label="Other"></textarea>
<script>
const other = document.querySelector("#other");
const save = () => localStorage.setItem("other", other.value);
other.addEventListener("input", save);
save();
</script>`
          : `<!doctype html><title>${TITLE}</title>
<style>body{font:18px sans-serif;margin:20px}input,textarea,[contenteditable]{display:block;width:420px;height:26px;margin:0 0 14px;font:18px sans-serif;border:1px solid}textarea,#draft,#blank{height:60px}</style>
<h2 id="say">The Isomux check uses this window. It closes by itself.</h2>${FIELDS}
<script>
window.log = [];
for (const type of ["input", "change", "keydown"])
  document.addEventListener(type, (e) => log.push({ type, id: e.target.id,
    code: e.code, shift: e.shiftKey, numLock: e.getModifierState?.("NumLock") }), true);
document.querySelector("#stubborn").addEventListener("input", (e) => { e.target.value = "kept"; });
</script>`,
        { headers: { "content-type": "text/html; charset=utf-8" } },
      ),
  });

interface PageEvent {
  type: string;
  id: string;
  code?: string;
  shift?: boolean;
  numLock?: boolean;
}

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
  const dir = mkdtempSync(join(tmpdir(), "isomux-type-check-"));
  // Cua Driver keeps its settings under HOME: this folder's, not the
  // member's.
  process.env.HOME = dir;
  const server = servePage();
  const origin = `http://localhost:${server.port}`;
  let driver: McpClient | undefined;
  let chrome: Bun.Subprocess | undefined;
  let page: Page | undefined;
  let limit: ReturnType<typeof setTimeout> | undefined;
  let ending = false;
  let stopped = false;
  const goOn = () => {
    if (stopped) throw new Error("the time is over");
  };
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
        "--window-size=800,860",
        `${origin}/`,
      ],
      { stdin: "ignore", stdout: "ignore", stderr: "ignore" },
    );
    const pid = chrome.pid;
    const port = await debuggingPort(profile);
    say(`Chrome ${await chromeVersion(port)}`);
    page = await connectPage(port);
    const view = page;
    const windowNamed = async (title: string) => {
      for (let i = 0; i < 50; i++) {
        const found = desktop
          .topWindows()
          .find((w) => w.pid === pid && w.title.startsWith(title));
        if (found) return found.window;
        await sleep(100);
      }
      throw new Error("a window of the check was not found");
    };
    const window = await windowNamed(TITLE);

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
    ): Promise<ComputerResult> => {
      goOn();
      const from = Date.now();
      const answer = await core.handleCall({
        kind: "call",
        id: String(++calls),
        agent: { id: "check", name: "Check" },
        action,
        args: { window, ...args },
      });
      say(
        `${action} ${JSON.stringify(args).slice(0, 120)}: ${answer.ok ? `ok ${answer.detail ?? ""}` : `${answer.code} ${answer.error}`} [${Date.now() - from} ms]`,
      );
      return answer;
    };
    const outcome = (r: ComputerResult) => (r.ok ? "ok" : r.code);

    // Chrome can keep a typed space in a rich editor as a no-break space.
    const textOf = async (id: string) =>
      String(
        await view.evaluate(
          `(() => { const e = document.querySelector("#${id}"); return e.isContentEditable ? e.innerText.replaceAll("\\u00a0", " ") : e.value; })()`,
        ),
      );
    // Real keys answer before the page has them: the last value read, once
    // it is the right one or the time is over.
    const settled = async <T>(
      read: () => Promise<T>,
      right: (value: T) => boolean,
    ): Promise<T> => {
      const until = Date.now() + SETTLE_MS;
      for (;;) {
        const value = await read();
        if (right(value) || Date.now() >= until) return value;
        await sleep(20);
      }
    };
    // The events since the last look.
    const events = async () =>
      JSON.parse(
        String(await view.evaluate("JSON.stringify(log.splice(0))")),
      ) as PageEvent[];
    // The fields of a new read: the element ids, and the centres in pixels
    // of its screenshot. Undefined while the read lacks one: Chrome builds a
    // page's tree some time after the first program asks for it.
    const readFields = async () => {
      const state = await ask("state", { screenshot: true });
      if (!state.ok) return undefined;
      const fields = new Map<
        string,
        { element: string; x: number; y: number }
      >();
      for (const line of (state.tree ?? "").split("\n")) {
        const m =
          /^\s*- \[(\d+)\] frame=(-?\d+),(-?\d+),(\d+),(\d+) \w+ "(\w+)"/.exec(
            line,
          );
        if (m && !fields.has(m[6]))
          fields.set(m[6], {
            element: `${state.snapshot}:${m[1]}`,
            x: Number(m[2]) + Number(m[4]) / 2,
            y: Number(m[3]) + Number(m[5]) / 2,
          });
      }
      const missing = LABELS.filter((label) => !fields.has(label));
      if (!missing.length)
        return <L extends Label | Extra>(label: L) =>
          fields.get(label) as L extends Label
            ? { element: string; x: number; y: number }
            : { element: string } | undefined;
      const lines = (state.tree ?? "").split("\n");
      say(
        `the read lacks ${missing.join(", ")}: ${lines.length} lines, ${lines.filter((l) => l.includes(" frame=")).length} with a frame`,
      );
      lastTree = lines;
      return undefined;
    };
    // The window is the check's own, so its tree may go to the log.
    let lastTree: string[] = [];
    const ready = async () => {
      for (let i = 0; i < 10; i++) {
        const field = await readFields();
        if (field) return field;
        await sleep(500);
      }
      for (const line of lastTree.slice(0, 80)) say(`  ${line.slice(0, 160)}`);
      throw new Error("the fields are not in the tree");
    };

    // The signal for a rich editor: rows or texts in the field.
    const signal = async (when: string) => {
      const { structured } = await cua.call("get_window_state", {
        pid,
        window_id: window,
        tree_format: "elements",
        include_screenshot: false,
        max_elements: 5000,
        session: "isomux-type-check",
      });
      const list = (v: unknown) =>
        Array.isArray(v) ? (v as Record<string, unknown>[]) : [];
      const elements = list(structured?.elements);
      const rows = [...elements, ...list(structured?.observations)];
      const found = new Map<string, number>();
      for (const e of elements)
        if (e.role !== "Document" && typeof e.label === "string")
          found.set(
            e.label,
            rows.filter((r) => r.parent_index === e.element_index).length,
          );
      const of = (label: string) => found.get(label);
      const line = ["Name", "Notes", "Old", "Draft", "Blank"]
        .map((l) => `${l} ${of(l)}`)
        .join(", ");
      check(
        `rows in each field, ${when}`,
        of("Name") === 0 &&
          of("Notes") === 0 &&
          of("Old") === 0 &&
          (of("Draft") ?? 0) > 0,
        line,
      );
      return of;
    };

    const TEXT = "Zo\u00eb \u{1f600} 1";
    const behind = async () => {
      say("--- without the focus");
      const front = desktop.foreground();
      check("another program has the focus", !ownsFocus());
      const field = await ready();
      await signal("before the writes");
      await events();
      const fill = async (label: Label, text: string, want = "ok") => {
        const id = label.toLowerCase();
        const before = await textOf(id);
        const answer = await ask("type", {
          element: field(label).element,
          text,
        });
        const now = await textOf(id);
        const seen = (await events()).map((e) => `${e.type}:${e.id}`);
        const expected = want === "ok" ? text : before;
        check(
          `${label} by element: ${want}`,
          outcome(answer) === want && now === expected,
          `${outcome(answer)}, the page has ${JSON.stringify(now)}, events ${seen.join(" ") || "none"}`,
        );
        return seen;
      };
      for (const [label, text] of [
        ["Name", TEXT],
        ["Notes", "one\ntwo"],
        ["Pass", "made-up"],
        ["Old", "new"],
      ] as const) {
        const id = label.toLowerCase();
        const seen = await fill(label, text);
        check(
          `${label}: the page got input and change`,
          seen.includes(`input:${id}`) && seen.includes(`change:${id}`),
        );
      }
      const stubborn = await fill("Stubborn", "new", "text_not_entered");
      check(
        "Stubborn: the write reached the page's field",
        stubborn.includes("input:stubborn"),
      );
      const draft = await fill("Draft", "new", "text_not_entered");
      check("Draft: the page got no input", !draft.includes("input:draft"));
      await fill("Blank", "hello");
      const after = await signal("after the writes");
      check("Blank has a row once it has a text", (after("Blank") ?? 0) > 0);
      const { x, y } = field("Name");
      const typed = await ask("type", { x, y, text: "no" });
      const pressed = await ask("key", { keys: "return" });
      check(
        "real keys are refused",
        outcome(typed) === "focus_needed" &&
          outcome(pressed) === "focus_needed",
      );
      // A key that went out all the same comes a little later.
      await sleep(300);
      check(
        "the page got no key",
        !(await events()).some((e) => e.type === "keydown") &&
          (await textOf("name")) === TEXT,
      );
      check("the focus did not move", desktop.foreground() === front);
    };

    const focusNow = () => {
      const now = desktop.foreground();
      if (now === 0) return "no window";
      if (now === window) return "our window";
      return ownsFocus() ? "our Chrome" : "another program";
    };
    const click = loadClick(desktop);
    // Raises the window. Windows can refuse it the focus: then a click gives
    // it, the program's own or the person's.
    const takeFocus = async () => {
      check("raise", (await ask("raise")).ok);
      if (desktop.foreground() === window) return true;
      // Right of the fields, where the page is empty.
      const rect = desktop.topWindows().find((w) => w.window === window)?.rect;
      if (rect)
        say(
          `own click: ${await click(
            window,
            Math.round(rect.left + (rect.right - rect.left) * 0.85),
            Math.round(rect.top + (rect.bottom - rect.top) * 0.5),
          )}, the focus ${desktop.foreground() === window ? "came" : "did not come"}`,
        );
      if (desktop.foreground() === window) {
        await sleep(500);
        return desktop.foreground() === window;
      }
      await view.evaluate(
        `{ const e = document.querySelector("#say"); e.dataset.text ??= e.textContent; e.textContent = "Please click here once."; e.style.background = "gold"; }`,
      );
      say("waiting for a click by the person");
      for (
        const until = Date.now() + CLICK_WAIT_MS;
        Date.now() < until && desktop.foreground() !== window;
        await sleep(100)
      )
        goOn();
      await view.evaluate(
        `{ const e = document.querySelector("#say"); e.textContent = e.dataset.text; e.style.background = ""; }`,
      );
      await sleep(500);
      return desktop.foreground() === window;
    };

    const inFront = async () => {
      say("--- with the focus");
      const field = await ready();
      const name = field("Name");
      const old = "old words";
      await view.evaluate(`document.querySelector("#name").value = "${old}"`);
      await events();
      const wrote = await ask("type", { element: name.element, text: "new" });
      check(
        "a write by element in the window with the focus",
        wrote.ok && (await textOf("name")) === "new",
        outcome(wrote),
      );
      check(
        "the write leaves the focus with Chrome",
        desktop.foreground() === window,
        `the focus is with ${focusNow()}`,
      );
      if (desktop.foreground() !== window && !(await takeFocus())) {
        noVerdict("real keys: the window did not get the focus back");
        return;
      }
      // What text_not_entered tells the agent to do, in that order.
      await view.evaluate(`document.querySelector("#name").value = "${old}"`);
      await events();
      await ask("click", { element: name.element });
      await ask("key", { keys: "ctrl+a" });
      await ask("key", { keys: "delete" });
      const again = await ask("type", { x: name.x, y: name.y, text: "abc" });
      const only = await settled(
        () => textOf("name"),
        (now) => now === "abc",
      );
      check(
        "the refusal's steps replace the text",
        again.ok && only === "abc",
        JSON.stringify(only),
      );
      await events();
      const { x, y } = field("Draft");
      const text = `${TEXT}\nline two\n`;
      const rich = await ask("type", { x, y, text });
      const hasAll = (now: string) =>
        now.includes(TEXT) && now.includes("line two\n");
      const draft = await settled(() => textOf("draft"), hasAll);
      const keys = (await events()).filter((e) => e.id === "draft");
      check(
        "real keys in a rich editor",
        rich.ok && hasAll(draft),
        `${JSON.stringify(draft)}, input events ${keys.filter((e) => e.type === "input").length}`,
      );

      await ask("click", { element: name.element });
      const press = async (chord: string, code: string) => {
        await events();
        const answer = await ask("key", { keys: chord });
        const seen: PageEvent[] = [];
        await settled(
          async () =>
            seen.push(...(await events()).filter((e) => e.type === "keydown")),
          () => seen.at(-1)?.code === code,
        );
        return { answer, seen, last: seen.at(-1) };
      };
      const selected = (count: number) =>
        settled(
          () =>
            view.evaluate(
              `(() => { const e = document.querySelector("#name"); return e.selectionEnd - e.selectionStart; })()`,
            ),
          (now) => now === count,
        );
      const emptied = (id: string) =>
        settled(
          () => textOf(id),
          (now) => now === "",
        );
      const end = await press("end", "End");
      check(
        "end: the page gets the key with its code",
        end.answer.ok && end.last?.code === "End",
        JSON.stringify(end.seen),
      );
      const left = await press("shift+left", "ArrowLeft");
      check(
        "shift+left selects one character",
        left.last?.code === "ArrowLeft" &&
          left.last.shift === true &&
          (await selected(1)) === 1,
        `Num Lock ${left.last?.numLock ? "on" : "off"}`,
      );
      const all = await press("ctrl+a", "KeyA");
      check("ctrl+a selects all", all.answer.ok && (await selected(3)) === 3);
      await press("delete", "Delete");
      check("delete empties the field", (await emptied("name")) === "");
      const plain = await press("tab", "Tab");
      check(
        "no modifier key stays down",
        plain.last?.code === "Tab" &&
          plain.last.shift === false &&
          !desktop.modifierHeld(),
      );

      const long = Array.from({ length: 50 }, (_, i) =>
        String(i).padStart(3, "0"),
      ).join(" ");
      const at = field("Long");
      const whole = await ask("type", { x: at.x, y: at.y, text: long });
      check(
        "a long text arrives whole",
        whole.ok &&
          (await settled(
            () => textOf("long"),
            (now) => now === long,
          )) === long,
      );

      // The focus goes to the check's own second window in the middle.
      say("--- the focus moves while keys go out");
      await view.send("Target.createTarget", {
        url: `${origin}/second`,
        newWindow: true,
        left: 900,
        top: 80,
        width: 500,
        height: 400,
      });
      const second = await windowNamed(SECOND);
      await sleep(500);
      desktop.setForeground(window);
      await sleep(300);
      if (desktop.foreground() !== window) {
        noVerdict("the focus moves: Windows did not give the focus back");
        return;
      }
      await ask("key", { keys: "ctrl+a" });
      await ask("key", { keys: "delete" });
      if ((await emptied("long")) !== "") {
        noVerdict("the focus moves: the field was not emptied");
        return;
      }
      const typing = ask("type", { x: at.x, y: at.y, text: long.repeat(3) });
      let done = false;
      const ended = () => void (done = true);
      typing.then(ended, ended);
      // Once the first pieces are in the page, and while more go out.
      let begun = false;
      for (
        const until = Date.now() + FIRST_KEYS_MS;
        !begun && !done && Date.now() < until;
        await sleep(5)
      )
        begun = (await textOf("long")).length >= 16;
      if (!begun || done) {
        await typing;
        noVerdict("the focus moves: the typing was not under way");
        return;
      }
      desktop.setForeground(second);
      let moved = desktop.foreground() === second;
      for (let i = 0; i < 20 && !moved; i++) {
        await sleep(10);
        moved = desktop.foreground() === second;
      }
      const cut = await typing;
      if (!moved) {
        noVerdict(
          "the focus moves: Windows did not give it to the second window",
        );
        return;
      }
      check(
        "the typing stops when the focus moves",
        outcome(cut) === "focus_lost",
      );
      // Where each key went: one character for each key press. The second
      // page's text comes through the storage that both pages share.
      const sent = Number(
        /(\d+) of \d+ key presses/.exec(cut.ok ? "" : cut.error)?.[1],
      );
      let here = "";
      let there: string | undefined;
      for (let i = 0; i < 20; i++) {
        await sleep(100);
        here = await textOf("long");
        const stored = await view.evaluate(`localStorage.getItem("other")`);
        there = typeof stored === "string" ? stored : undefined;
        if (here.length + (there?.length ?? NaN) === sent) break;
      }
      const counts = `${sent} sent, ${here.length} in the first window, ${there?.length} in the second`;
      check(
        "at most one piece goes to the other window",
        there !== undefined && there.length <= 8,
        counts,
      );
      check(
        "the error names every key that went out",
        here + there === long.repeat(3).slice(0, sent),
        counts,
      );
    };

    // Calls whose effect on the focus is not known. The log has the result;
    // nothing here passes or fails.
    const measure = async () => {
      say("--- measured only: who has the focus during a call");
      const during = async (name: string, run: () => Promise<unknown>) => {
        if (!(await takeFocus())) return say(`NOT MEASURED ${name}: no focus`);
        const from = Date.now();
        const seen: string[] = [];
        let last = "";
        const look = () => {
          const now = focusNow();
          if (now !== last) seen.push(`${Date.now() - from} ms ${now}`);
          last = now;
        };
        look();
        const timer = setInterval(look, 5);
        let took = 0;
        try {
          await run();
          took = Date.now() - from;
          await sleep(500);
          look();
        } finally {
          clearInterval(timer);
        }
        say(`MEASURED ${name}: ${seen.join(", ")}; the call took ${took} ms`);
      };
      const field = await ready();
      await during("the driver's write to a field", () =>
        cua.call("set_value", {
          pid,
          window_id: window,
          element_token: field("Name").element,
          value: "measured",
          delivery_mode: "background",
        }),
      );
      say(`the field has ${JSON.stringify(await textOf("name"))}`);
      const choice = field("Choice");
      if (choice)
        await during("select", () =>
          ask("select", { element: choice.element, option: "Two" }),
        );
      else say("NOT MEASURED select: not in the tree");
      say(`the dropdown has ${JSON.stringify(await textOf("choice"))}`);
      const far = field("Far");
      if (far)
        await during("a click out of view", () =>
          ask("click", { element: far.element }),
        );
      else say("NOT MEASURED a click out of view: not in the tree");
      say(
        `the button: ${JSON.stringify(await view.evaluate(`document.querySelector("#far").dataset.pressed ?? "not pressed"`))}, scrolled to ${JSON.stringify(await view.evaluate("Math.round(scrollY)"))}`,
      );
    };

    // An error in one part does not take the other part's results.
    const part = async (name: string, run: () => Promise<void>) => {
      try {
        await run();
      } catch (error) {
        goOn();
        failures++;
        say(`ERROR ${name}: ${(error as Error).stack ?? String(error)}`);
      }
    };

    const showMain = async () => {
      await resolver.raiseWindow!(window);
      desktop.announce(window);
      await sleep(500);
    };
    // Chrome can open behind the member's program, and then shows no page.
    await showMain();
    if (ownsFocus()) {
      say("Chrome opened with the focus");
      if (prior) desktop.setForeground(prior);
      await showMain();
    }
    if (ownsFocus()) noVerdict("without the focus: it could not be given back");
    else await part("without the focus", behind);

    if (await takeFocus()) {
      await part("with the focus", inFront);
      await part("measured only", measure);
    } else noVerdict("with the focus: nobody clicked");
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
