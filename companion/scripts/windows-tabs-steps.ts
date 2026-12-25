// The steps and the verdicts of windows-frames-check.ts's set for the
// companion's own code: a window with several tabs, as an agent reads it and
// clicks in it (task 8ed7503c). The proof of a click is what the page reports,
// not what the companion answers. No Windows call is here, so the verdicts can
// run against a simulated window.
import type {
  ComputerAction,
  ComputerResult,
} from "../../shared/computer-protocol";
import type { ToolResult } from "../mcp";

const NAMES = ["red", "green", "blue", "magenta"] as const;
type Name = (typeof NAMES)[number];

export interface TabsRig {
  // An agent's call, through the companion's code.
  core(
    action: ComputerAction,
    args: Record<string, unknown>,
  ): Promise<ComputerResult>;
  // The driver's own read and click, in another driver session than the
  // companion's. wide: with limits that reach every page.
  raw(wide: boolean): Promise<ToolResult>;
  rawClick(token: string): Promise<ToolResult>;
  // A new tab in front, and a tab shown again.
  openTab(page: string): Promise<void>;
  showTab(page: string): Promise<void>;
  // Maximized to a normal size; "" or what went wrong.
  shrink(): Promise<string>;
  // Whether the page is what a click reaches now; "" or why not. Changes
  // nothing.
  look(page: string): string;
  // The same after it puts the window on top.
  onTop(page: string): Promise<string>;
  // What the pages reported since the last clear.
  presses(): { page: string; on: string }[];
  clearPresses(): void;
  sleep(ms: number): Promise<void>;
  say(line: string): void;
}

export type Verdict = "PASS" | "FAIL" | "NO VERDICT";
export interface StepResult {
  name: string;
  verdict: Verdict;
  detail: string;
}

type RawRow = Record<string, unknown>;
const rowsOf = (r: ToolResult): RawRow[] =>
  Array.isArray(r.structured?.elements)
    ? (r.structured.elements as RawRow[])
    : [];
const cutOf = ({ structured }: ToolResult) =>
  JSON.stringify([structured?.truncated, structured?.truncation_reason]);

const READ_TRIES = 8;
const PRESS_MS = 1200;

export async function tabsSteps(
  rig: TabsRig,
  report: (result: StepResult) => void,
): Promise<void> {
  // One step: what the companion did wrong, and why the window was not in the
  // state that the step is about. A wrong answer is a FAIL in any state.
  const step = (name: string) => {
    const wrong: string[] = [];
    const notes: string[] = [];
    let missing = "";
    return {
      wrong: (what: string) => void wrong.push(what),
      note: (what: string) => void notes.push(what),
      notEntered: (why: string) => void (missing ||= why),
      end() {
        const verdict: Verdict = wrong.length
          ? "FAIL"
          : missing
            ? "NO VERDICT"
            : "PASS";
        report({
          name,
          verdict,
          detail: [
            ...(missing ? [`not entered: ${missing}`] : []),
            ...wrong,
            ...notes,
          ].join("; "),
        });
      },
    };
  };
  type Step = ReturnType<typeof step>;

  // For a finding that the member's window over ours can also cause: it
  // counts only when the page is still what a click reaches.
  const wrongOnTop = (s: Step, page: string, what: string) => {
    const problem = rig.look(page);
    if (problem) s.notEntered(`${problem} (${what})`);
    else s.wrong(what);
  };

  interface Read {
    at: Record<Name, { element: string; x: number; y: number }>;
  }
  // The companion's read of the window, again until the page's four buttons
  // are there: Chrome builds a page's tree once something asks for it. A row
  // of another page is wrong in every try.
  const read = async (s: Step, page: string): Promise<Read | undefined> => {
    const problem = await rig.onTop(page);
    if (problem) {
      s.notEntered(problem);
      return undefined;
    }
    const others = new Set<string>();
    let last = "";
    let lines: string[] = [];
    // The companion's tree, where its pages are: a later read can differ.
    const logTree = () => {
      for (const [i, line] of lines.entries())
        if (i < 40 || /^\s*- \[\d+\] .*\bDocument\b/.test(line))
          rig.say(`  ${line.slice(0, 150)}`);
    };
    for (let tries = 1; tries <= READ_TRIES; tries++) {
      const state = await rig.core("state", { screenshot: true });
      if (!state.ok) {
        last = `${state.code} ${state.error}`;
        await rig.sleep(400);
        continue;
      }
      const at = new Map<string, Read["at"][Name]>();
      const known = others.size;
      lines = (state.tree ?? "").split("\n");
      for (const line of lines) {
        const label =
          /"(red|green|blue|magenta|choice|text|slider|row\d+) (\w+)"/.exec(
            line,
          );
        if (!label) continue;
        if (label[2] !== page) {
          others.add(label[2]);
          continue;
        }
        const row = /^\s*- \[(\d+)\] frame=(-?\d+),(-?\d+),(\d+),(\d+) /.exec(
          line,
        );
        if (row && !at.has(label[1]))
          at.set(label[1], {
            element: `${state.snapshot}:${row[1]}`,
            x: Number(row[2]) + Number(row[4]) / 2,
            y: Number(row[3]) + Number(row[5]) / 2,
          });
      }
      if (others.size > known) logTree();
      last = `${lines.length} lines, detail "${state.detail ?? ""}"`;
      if (NAMES.every((n) => at.has(n))) {
        if (others.size) s.wrong(`rows of page ${[...others].join(", ")}`);
        s.note(`read ${tries}: ${last}`);
        return { at: Object.fromEntries(at) as Read["at"] };
      }
      await rig.sleep(400);
    }
    if (others.size) s.wrong(`rows of page ${[...others].join(", ")}`);
    wrongOnTop(
      s,
      page,
      `the buttons of page ${page} are not in the read (${last})`,
    );
    logTree();
    return undefined;
  };

  // Earlier presses arrive first, then they are forgotten.
  const quiet = async () => {
    for (let seen = -1; seen !== rig.presses().length;) {
      seen = rig.presses().length;
      await rig.sleep(200);
    }
    rig.clearPresses();
  };
  const said = (r: ComputerResult) =>
    r.ok ? `ok ${r.detail ?? ""}`.trim() : `${r.code} ${r.error}`;
  const seenPresses = () =>
    rig
      .presses()
      .map((p) => `${p.on} of ${p.page}`)
      .join(", ") || "nothing";

  // A click that must reach one button of the page.
  const hit = async (
    s: Step,
    how: string,
    args: Record<string, unknown>,
    page: string,
    name: Name,
  ) => {
    const problem = await rig.onTop(page);
    if (problem) return s.notEntered(problem);
    await quiet();
    const answer = await rig.core("click", args);
    for (let i = 0; i < PRESS_MS / 50 && !rig.presses().length; i++)
      await rig.sleep(50);
    // A second press comes a little later.
    await rig.sleep(200);
    const got = rig.presses();
    const right = got.every((p) => p.page === page && p.on === name);
    const what = `${how} on ${name}: ${said(answer)}, pressed ${seenPresses()}`;
    if (!right || got.length > 1) s.wrong(what);
    else if (!answer.ok || !got.length) wrongOnTop(s, page, what);
  };
  // A click from an old read, after another page took its place.
  const refused = async (
    s: Step,
    how: string,
    args: Record<string, unknown>,
    page: string,
  ) => {
    const problem = await rig.onTop(page);
    if (problem) return s.notEntered(problem);
    await quiet();
    const answer = await rig.core("click", args);
    await rig.sleep(PRESS_MS);
    const what = `${how}: ${said(answer)}, not page_moved, pressed ${seenPresses()}`;
    if (rig.presses().length) s.wrong(what);
    else if (answer.ok || answer.code !== "page_moved")
      wrongOnTop(s, page, what);
  };
  const point = ({ x, y }: { x: number; y: number }) => ({ x, y });
  const element = (at: { element: string }) => ({ element: at.element });

  // Whether the driver's own read has the pages behind that the step is about.
  // Always after the companion's read: a read makes Chrome build the tree.
  const control = async (s: Step, behind: string[]) => {
    const raw = await rig.raw(true);
    const pages = rowsOf(raw).filter(
      (r) => r.role === "Document" && r.depth === 1,
    );
    rig.say(
      `raw read: window ${JSON.stringify(raw.structured?.window_bounds)}, cut ${cutOf(raw)}, pages right under the window: ${pages.map((p) => `"${String(p.label)}" ${JSON.stringify(p.frame)}`).join(", ") || "none"}`,
    );
    const absent = behind.filter(
      (page) => !pages.some((p) => String(p.label).endsWith(` ${page}`)),
    );
    if (absent.length)
      s.notEntered(`the driver has no page ${absent.join(", ")} behind`);
    return { raw, count: pages.length };
  };
  // The companion says how many pages it left out.
  const countIs = (s: Step, detail: string, count: number) => {
    const told = Number(/(\d+) web page/.exec(detail)?.[1] ?? 0);
    if (told !== count)
      s.wrong(`the detail names ${told} pages behind, the driver ${count}`);
  };
  const detailOf = async () => {
    const state = await rig.core("state", {});
    return state.ok ? (state.detail ?? "") : "";
  };

  let s = step("one tab");
  await rig.openTab("one");
  await read(s, "one");
  s.end();

  s = step("two tabs, the read");
  await rig.openTab("two");
  let now = await read(s, "two");
  let seen = await control(s, ["one"]);
  countIs(s, await detailOf(), seen.count);
  s.end();

  // Measured, not judged: what the driver does with a row of the page behind.
  const old = rowsOf(seen.raw).find((r) => r.label === "magenta one");
  if (typeof old?.element_token === "string") {
    await quiet();
    const answer = await rig.rawClick(old.element_token);
    await rig.sleep(PRESS_MS);
    rig.say(
      `without the companion, a click on magenta of the page behind: ${answer.isError ? "refused" : "ok"}, pressed ${seenPresses()}`,
    );
  } else rig.say("without the companion: no row of the page behind to click");

  // The raw click can have changed the page: a new read.
  s = step("two tabs, the clicks");
  now = await read(s, "two");
  if (now) {
    for (const name of NAMES)
      await hit(s, "element", element(now.at[name]), "two", name);
    await hit(s, "point", point(now.at.blue), "two", "blue");
  }
  await control(s, ["one"]);
  s.end();

  s = step("the other tab is shown after the read");
  now = await read(s, "two");
  await rig.showTab("one");
  if (now) {
    await refused(s, "point", point(now.at.green), "one");
    await refused(s, "element", element(now.at.green), "one");
  }
  s.end();

  s = step("back to the first tab");
  now = await read(s, "one");
  if (now) await hit(s, "element", element(now.at.green), "one", "green");
  seen = await control(s, ["two"]);
  countIs(s, await detailOf(), seen.count);
  s.end();

  s = step("three tabs");
  await rig.openTab("three");
  now = await read(s, "three");
  if (now) await hit(s, "element", element(now.at.red), "three", "red");
  seen = await control(s, ["one", "two"]);
  countIs(s, await detailOf(), seen.count);
  s.end();

  // The driver stops at 250 elements: a long page behind uses them all.
  const pastLong = async (s: Step) => {
    now = await read(s, "front");
    if (now) {
      await hit(s, "element", element(now.at.magenta), "front", "magenta");
      await hit(s, "point", point(now.at.green), "front", "green");
    }
    await control(s, ["long"]);
    const short = await rig.raw(false);
    rig.say(
      `raw read with the normal limits: ${rowsOf(short).length} rows, cut ${cutOf(short)}`,
    );
    if (rowsOf(short).some((r) => r.label === "green front"))
      s.notEntered("the normal limits reach the shown page");
  };
  s = step("a long page");
  await rig.openTab("long");
  await read(s, "long");
  s.end();
  s = step("a long page behind");
  await rig.openTab("front");
  await pastLong(s);
  s.end();

  s = step("the long page is shown after the read");
  now = await read(s, "front");
  await rig.showTab("long");
  if (now) await refused(s, "point", point(now.at.green), "long");
  s.end();

  // Last: when a page behind keeps the size of the larger window, it can look
  // like a shown one.
  s = step("a long page behind, then a smaller window");
  await rig.showTab("front");
  await read(s, "front");
  const problem = await rig.shrink();
  if (problem) s.notEntered(problem);
  await pastLong(s);
  s.end();
}
