// One agent at a time has this computer (task 50c2f102), through the
// companion's one entry point. An agent has it while one of its calls runs
// and for HOLD_IDLE_MS after the last one ended; another agent gets
// computer_busy. After a change of agent a window takes input only when it was
// read since. What a raise is worth after a change of agent is in
// core-keys.test.ts.
import { test, expect, afterAll, beforeAll, mock, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createCore, type PromptAnswer } from "./core";
import { GrantStore, appKey, type AppIdentity } from "./grants";
import { HOLD_IDLE_MS } from "./hold";
import type {
  ComputerAction,
  ComputerAgent,
  ComputerResult,
} from "../shared/computer-protocol";
import { fakeDriver, type FakeWindow } from "./test-fixtures/driver";
import { calculator, charmap } from "./test-fixtures/apps";

const dir = mkdtempSync(join(tmpdir(), "companion-hold-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// The companion's clock: it moves only when a test moves it.
let clock = 0;
beforeAll(() => {
  spyOn(performance, "now").mockImplementation(() => clock);
});
afterAll(() => mock.restore());

const HELPER: ComputerAgent = { id: "agent-1", name: "Helper" };
const SCOUT: ComputerAgent = { id: "agent-2", name: "Scout" };

// The member allowed FORM's app and not ASKS's.
const FORM = 101;
const ASKS = 102;
const element = (index: number, role: string, value: string) => ({
  element_index: index,
  role,
  label: "Field",
  value,
  depth: 1,
  frame: { x: 10, y: 10 + 40 * index, w: 100, h: 20 },
});

type Gate = { open(): void; wait: Promise<void> };
function gate(): Gate {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => (open = resolve));
  return { open, wait };
}

let seq = 0;
function setup() {
  clock = 1_000_000;
  const windows = new Map<number, FakeWindow & { identity: AppIdentity }>([
    [
      FORM,
      {
        pid: 11,
        title: "Form",
        rows: ['[0] Edit "Field"', '[1] ComboBox "Field"'],
        elements: [element(0, "Edit", "text"), element(1, "ComboBox", "One")],
        identity: charmap,
      },
    ],
    [
      ASKS,
      {
        pid: 12,
        title: "Asks",
        rows: ['[0] Edit "Field"', '[1] ComboBox "Field"'],
        elements: [element(0, "Edit", "text"), element(1, "ComboBox", "One")],
        identity: calculator,
      },
    ],
  ]);
  const driver = fakeDriver(windows);
  const grants = new GrantStore(join(dir, `grants-${++seq}.json`));
  grants.allowAlways(appKey(charmap));
  const t = {
    driver,
    windows,
    // The agents whose call opened a prompt, and the member's answer to it.
    prompts: [] as string[],
    answer: undefined as undefined | ((answer: PromptAnswer) => void),
    // The agents that used an app (the tray).
    used: [] as string[],
    raised: [] as number[],
    // Holds back the next lookup of a window or an app.
    lookup: undefined as undefined | Gate,
    lookups: 0,
    // Holds back the reads of the next agent's calls, one gate a read.
    reads: [] as Gate[],
    // Cua Driver's reads name no snapshot.
    noSnapshot: false,
  };
  const looked = async () => {
    t.lookups++;
    const held = t.lookup;
    t.lookup = undefined;
    await held?.wait;
  };
  const core = createCore({
    platform: "win32",
    driver: {
      async call(name, args, timeoutMs) {
        const result = await driver.call(name, args, timeoutMs);
        if (name !== "get_window_state") return result;
        await t.reads.shift()?.wait;
        if (!t.noSnapshot) return result;
        const { snapshot_id: _, ...structured } = result.structured!;
        return {
          ...result,
          structured,
          text: result.text.replace(/ snapshot_id=\w+/, ""),
        };
      },
    },
    async resolveWindow(id) {
      await looked();
      const w = windows.get(id);
      return w ? { pid: w.pid, identity: w.identity } : null;
    },
    async resolveApp(app) {
      await looked();
      return [charmap, calculator].find((a) => appOf(a) === app) ?? null;
    },
    raiseWindow(id) {
      t.raised.push(id);
      return Promise.resolve(true);
    },
    prompt(agent) {
      t.prompts.push(agent.name);
      return new Promise((resolve) => (t.answer = resolve));
    },
    grants,
    log: () => {},
    used: (agent) => t.used.push(agent.name),
    ownProcess: () => false,
    scrollSettle: { firstMs: 0, nextMs: 0 },
  });
  let id = 0;
  const call = (
    agent: ComputerAgent,
    action: ComputerAction,
    args: Record<string, unknown> = {},
  ) => core.handleCall({ kind: "call", id: String(++id), agent, action, args });
  const state = (agent: ComputerAgent, window = FORM) =>
    call(agent, "state", { window });
  return Object.assign(t, { call, state });
}
type Setup = ReturnType<typeof setup>;

const appOf = (app: AppIdentity) => app.aumid ?? app.exePath;
const ok = (result: ComputerResult) => {
  if (!result.ok) throw new Error(`${result.code}: ${result.error}`);
  return result;
};
const code = (result: ComputerResult) => (result.ok ? "ok" : result.code);
const error = (result: ComputerResult) => (result.ok ? "" : result.error);
// A call gets this far through promises only; a call that hangs fails here.
async function until(done: () => boolean, what: string) {
  for (let i = 0; i < 400 && !done(); i++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  if (!done()) throw new Error(`never: ${what}`);
}
// The computer goes from Helper, whose last action ended now, to Scout.
async function handOver(t: Setup, window = FORM) {
  clock += HOLD_IDLE_MS;
  return ok(await t.state(SCOUT, window));
}

type Input = Exclude<ComputerAction, "apps" | "open" | "state" | "raise">;
// Each input action, given a snapshot id of that window. Click and type at a
// point and at an element are checked apart in core.ts.
const INPUTS: [string, Input, (snapshot: string) => Record<string, unknown>][] =
  [
    ["click at a point", "click", () => ({ x: 20, y: 15 })],
    ["click on an element", "click", (s) => ({ element: `${s}:0` })],
    ["type at a point", "type", () => ({ x: 20, y: 15, text: "a" })],
    ["type in an element", "type", (s) => ({ element: `${s}:0`, text: "a" })],
    ["key", "key", () => ({ keys: "return" })],
    ["scroll", "scroll", () => ({ direction: "down" })],
    ["drag", "drag", () => ({ x: 20, y: 15, toX: 40, toY: 15 })],
    ["select", "select", (s) => ({ element: `${s}:1`, option: "One" })],
  ];

// ---------------------------------------------------------------------------
// Busy.

// Every action of the protocol but `apps`: a new one does not compile here
// until it has an entry.
const HOLDING: Record<
  Exclude<ComputerAction, "apps">,
  (window: number) => Record<string, unknown>
> = {
  state: () => ({}),
  open: (window) => ({ app: appOf(window === FORM ? charmap : calculator) }),
  raise: () => ({}),
  click: () => ({ x: 20, y: 15 }),
  type: () => ({ x: 20, y: 15, text: "a" }),
  key: () => ({ keys: "return" }),
  scroll: () => ({ direction: "down" }),
  drag: () => ({ x: 20, y: 15, toX: 40, toY: 15 }),
  select: () => ({ element: "s00000001:1", option: "One" }),
};

test.each(Object.keys(HOLDING) as (keyof typeof HOLDING)[])(
  "%s of another agent is refused while an agent has the computer: no prompt opens and nothing reaches the app",
  async (action) => {
    const t = setup();
    ok(await t.state(HELPER));
    const reached = t.driver.calls.length;
    // An app the member allowed, and one that would ask.
    for (const window of [FORM, ASKS]) {
      const args = HOLDING[action](window);
      const result = await t.call(
        SCOUT,
        action,
        action === "open" ? args : { window, ...args },
      );
      expect(code(result)).toBe("computer_busy");
      expect(error(result)).toContain("Helper");
    }
    expect(t.prompts).toEqual([]);
    expect(t.driver.calls).toHaveLength(reached);
    expect(t.raised).toEqual([]);
    expect(t.used).toEqual(["Helper"]);
    // The agent that has it goes on.
    ok(await t.state(HELPER));
  },
);

test("the busy answer says how many seconds are left, and the name cannot break its line", async () => {
  const t = setup();
  ok(await t.state({ id: HELPER.id, name: "Helper\n\u001bbot" }));
  clock += HOLD_IDLE_MS - 24_500;
  const result = await t.state(SCOUT);
  expect(code(result)).toBe("computer_busy");
  expect(error(result)).toMatch(/\b25\b/);
  expect(error(result)).toContain("Helper");
  // eslint-disable-next-line no-control-regex -- control characters are what it looks for
  expect(error(result)).not.toMatch(/[\u0000-\u001f]/);
  // Never "0 seconds" while it is still refused.
  clock += 24_499;
  const last = await t.state(SCOUT);
  expect(code(last)).toBe("computer_busy");
  expect(error(last)).toMatch(/\b1\b/);
});

test("apps works for every agent at any time, and neither takes nor keeps the computer", async () => {
  const t = setup();
  ok(await t.call(SCOUT, "apps"));
  ok(await t.state(HELPER));
  ok(await t.call(SCOUT, "apps"));
  clock += HOLD_IDLE_MS / 2;
  ok(await t.call(HELPER, "apps"));
  clock += HOLD_IDLE_MS / 2;
  ok(await t.state(SCOUT));
});

// ---------------------------------------------------------------------------
// The hold ends by itself.

test.each<[string, string, (t: Setup) => Promise<ComputerResult>]>([
  ["worked", "ok", (t) => t.state(HELPER)],
  [
    "was refused",
    "element_unknown",
    (t) => t.call(HELPER, "click", { window: FORM, element: "s0000ffff:0" }),
  ],
  [
    "failed in the driver",
    "driver_refused",
    (t) => {
      t.windows.get(FORM)!.reads = [{ error: true }, {}];
      return t.state(HELPER);
    },
  ],
])(
  "the computer is free HOLD_IDLE_MS after the agent's last action, one that %s",
  async (_what, answer, last) => {
    const t = setup();
    ok(await t.state(HELPER));
    clock += HOLD_IDLE_MS - 1;
    expect(code(await last(t))).toBe(answer);
    clock += HOLD_IDLE_MS - 1;
    expect(code(await t.state(SCOUT))).toBe("computer_busy");
    clock += 1;
    ok(await t.state(SCOUT));
    // Now it is Scout's.
    expect(code(await t.state(HELPER))).toBe("computer_busy");
  },
);

test("the computer stays held while a call runs, and the idle time starts when the agent's last call ended", async () => {
  const t = setup();
  const [first, second] = [gate(), gate()];
  t.reads = [first, second];
  const calls = [t.state(HELPER), t.state(HELPER)];
  await until(() => t.reads.length === 0, "both reads started");
  clock += HOLD_IDLE_MS * 2;
  expect(code(await t.state(SCOUT))).toBe("computer_busy");
  // One of the two ends; the other still runs.
  second.open();
  ok(await calls[1]);
  clock += HOLD_IDLE_MS * 2;
  expect(code(await t.state(SCOUT))).toBe("computer_busy");
  first.open();
  ok(await calls[0]);
  clock += HOLD_IDLE_MS - 1;
  expect(code(await t.state(SCOUT))).toBe("computer_busy");
  clock += 1;
  ok(await t.state(SCOUT));
});

// ---------------------------------------------------------------------------
// Prompts.

test("a call that waits for the member's answer neither holds the computer nor extends its agent's hold", async () => {
  const t = setup();
  ok(await t.state(HELPER));
  const waiting = t.state(HELPER, ASKS);
  await until(() => t.prompts.length === 1, "the prompt");
  clock += HOLD_IDLE_MS;
  ok(await t.state(SCOUT));
  const reached = t.driver.calls.length;
  // Allowed, but Scout has the computer now.
  t.answer!("always");
  const result = await waiting;
  expect(code(result)).toBe("computer_busy");
  expect(error(result)).toContain("Scout");
  expect(t.driver.calls).toHaveLength(reached);
  expect(t.used).toEqual(["Helper", "Scout"]);
  // The answer counts for the next try.
  clock += HOLD_IDLE_MS;
  ok(await t.state(HELPER, ASKS));
  expect(t.prompts).toHaveLength(1);
});

test.each<[string, ComputerAction, Record<string, unknown>]>([
  ["window", "state", { window: ASKS }],
  ["app", "open", { app: appOf(calculator) }],
])(
  "no prompt opens when another agent takes the computer during the lookup of the %s",
  async (_what, action, args) => {
    const t = setup();
    const lookup = (t.lookup = gate());
    const slow = t.call(SCOUT, action, args);
    await until(() => t.lookups === 1, "the lookup");
    ok(await t.state(HELPER));
    lookup.open();
    // A prompt here stays unanswered: do not wait for the call first.
    let answer: ComputerResult | undefined;
    void slow.then((result) => (answer = result));
    await until(() => !!answer || t.prompts.length > 0, "the answer");
    expect(t.prompts).toEqual([]);
    expect(code(answer!)).toBe("computer_busy");
  },
);

// ---------------------------------------------------------------------------
// After a change of agent.

test.each(INPUTS)(
  "after a change of agent, %s needs a new read of the window, for either agent",
  async (_what, action, args) => {
    const t = setup();
    const { snapshot: old } = ok(await t.state(HELPER));
    const act = (agent: ComputerAgent, snapshot: string) =>
      t.call(agent, action, { window: FORM, ...args(snapshot) });
    clock += HOLD_IDLE_MS;
    // Scout never read the window.
    expect(code(await act(SCOUT, old!))).toBe("read_again");
    const { snapshot: scouts } = ok(await t.state(SCOUT));
    ok(await act(SCOUT, scouts!));
    const inputs = t.driver.inputCalls().length;
    clock += HOLD_IDLE_MS;
    // Scout's read is not Helper's.
    expect(code(await act(HELPER, old!))).toBe("read_again");
    expect(t.driver.inputCalls()).toHaveLength(inputs);
    const { snapshot: fresh } = ok(await t.state(HELPER));
    ok(await act(HELPER, fresh!));
    expect(t.driver.inputCalls()).toHaveLength(inputs + 1);
  },
);

test("an element id from before the change of agent stays dead after a new read", async () => {
  const t = setup();
  const { snapshot: old } = ok(await t.state(HELPER));
  await handOver(t);
  clock += HOLD_IDLE_MS;
  ok(await t.state(HELPER));
  const click = (element: string) =>
    t.call(HELPER, "click", { window: FORM, element });
  expect(code(await click(`${old}:0`))).toBe("element_unknown");
  expect(t.driver.inputCalls()).toEqual([]);
});

test("a window that no agent read takes input until the first change of agent, and then needs a read that worked", async () => {
  const t = setup();
  const key = () => t.call(HELPER, "key", { window: FORM, keys: "return" });
  ok(await key());
  // Scout works in another window, and Helper comes back.
  clock += HOLD_IDLE_MS;
  const scouts = t.state(SCOUT, ASKS);
  await until(() => t.prompts.length === 1, "the prompt");
  t.answer!("always");
  ok(await scouts);
  clock += HOLD_IDLE_MS;
  expect(code(await key())).toBe("read_again");
  t.windows.get(FORM)!.reads = [{ error: true }, {}];
  expect((await t.state(HELPER)).ok).toBe(false);
  expect(code(await key())).toBe("read_again");
  // raise and open need no read, and are none.
  ok(await t.call(HELPER, "raise", { window: FORM }));
  ok(await t.call(HELPER, "open", { app: appOf(charmap) }));
  expect(code(await key())).toBe("read_again");
  // A read counts also when the driver names no snapshot for it.
  t.noSnapshot = true;
  expect(ok(await t.state(HELPER)).snapshot).toBeUndefined();
  ok(await key());
});

test("an agent that comes back with no other agent in between keeps its elements", async () => {
  const t = setup();
  const { snapshot } = ok(await t.state(HELPER));
  // Scout asked and did not get it.
  expect(code(await t.state(SCOUT))).toBe("computer_busy");
  clock += HOLD_IDLE_MS * 3;
  ok(await t.call(HELPER, "click", { window: FORM, element: `${snapshot}:0` }));
});
