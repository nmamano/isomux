// The drag action through the companion's one entry point: its fields, where
// an element end lands, the one driver input call, and the drag check (reads
// of the window before and after, in the check session) that tells the agent
// whether the window changed. internal-docs/computer-use.md, "Drag check".
import { test, expect, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { COMPUTER_CALL_MS } from "../server/computer-service";
import {
  CHECK_SESSION,
  SCROLL_SETTLE,
  createCore,
  type CoreDeps,
} from "./core";
import { GrantStore, appKey } from "./grants";
import type {
  ComputerAction,
  ComputerCall,
  ComputerResult,
} from "../shared/computer-protocol";
import {
  fakeDriver,
  type FakeRead,
  type FakeWindow,
} from "./test-fixtures/driver";
import { encodePng, placePng } from "./test-fixtures/png";
import { charmap } from "./test-fixtures/apps";

const dir = mkdtempSync(join(tmpdir(), "companion-drag-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const SLIDE = 301;
const PID = 4500;
const OTHERS = [302, 303, 304, 305];
// What the fake driver answers to an input it accepts.
const DRIVER_SENT = "Sent, effect not verified.";

// Two screenshots of the window, 200 x 100 pixels, that differ in pixels.
const SHOT_A = encodePng(placePng(200, 100, 1));
const SHOT_B = encodePng(placePng(200, 100, 2));
const SHOT_C = encodePng(placePng(200, 100, 3));

const slideRows = [
  '[0] Slider "Volume" [actions=[set_value]]',
  '[1] Button "Drop here" [actions=[invoke]]',
  '[2] Button "Far away" [actions=[invoke]]',
  '[3] Text "No place" []',
  '[4] Button "Left of the window" [actions=[invoke]]',
];
// The rows' frames: `frame` in screen points (the check compares them),
// `screenshot_frame` in pixels of the read's screenshot (where an element
// end lands). Centres in screenshot pixels: row 0 (40, 20), row 1 (135, 65),
// row 2 (310, 20) right of the 200-pixel screenshot, row 4 (-40, 15) left
// of it; row 3 has no position.
const elements = (volume: string): Record<string, unknown>[] => [
  {
    element_index: 0,
    role: "AXSlider",
    label: "Volume",
    value: volume,
    frame: { x: 10, y: 5, w: 20, h: 10 },
    screenshot_frame: { x: 20, y: 10, w: 40, h: 20 },
  },
  {
    element_index: 1,
    role: "AXButton",
    label: "Drop here",
    frame: { x: 60, y: 30, w: 15, h: 5 },
    screenshot_frame: { x: 120, y: 60, w: 30, h: 10 },
  },
  {
    element_index: 2,
    role: "AXButton",
    label: "Far away",
    frame: { x: 150, y: 5, w: 10, h: 10 },
    screenshot_frame: { x: 300, y: 10, w: 20, h: 20 },
  },
  { element_index: 3, role: "AXStaticText", label: "No place" },
  {
    element_index: 4,
    role: "AXButton",
    label: "Left of the window",
    frame: { x: -25, y: 5, w: 10, h: 5 },
    screenshot_frame: { x: -50, y: 10, w: 20, h: 10 },
  },
];

// One read of the window: the slider at `volume`, with this screenshot
// (none: the read delivers no screenshot).
const shown = (volume: string, png: string | "none"): FakeRead => ({
  elements: elements(volume),
  ...(png === "none" ? { noScreenshot: true } : { png }),
});
// A window with no tree rows the check can compare (a canvas): only its
// pixels show a change.
const canvas = (png: string): FakeRead => ({ elements: [], png });

let seq = 0;
function setup(reads?: FakeRead[]) {
  type Win = FakeWindow & { identity: typeof charmap };
  const windows = new Map<number, Win>();
  windows.set(SLIDE, {
    pid: PID,
    title: "Puzzle",
    rows: slideRows,
    elements: elements("10"),
    png: SHOT_A,
    ...(reads ? { reads } : {}),
    identity: charmap,
  });
  OTHERS.forEach((w, i) =>
    windows.set(w, {
      pid: 5000 + i,
      title: `Other ${i}`,
      rows: ['[0] Button "Other" [actions=[invoke]]'],
      elements: [
        {
          element_index: 0,
          role: "AXButton",
          label: "Other",
          frame: { x: 1, y: 1, w: 5, h: 5 },
          screenshot_frame: { x: 2, y: 2, w: 10, h: 10 },
        },
      ],
      identity: charmap,
    }),
  );
  const fake = fakeDriver(windows);
  // A driver refusal of the drag itself, as the real driver answers one.
  let refuseDrag: string | undefined;
  const driver: CoreDeps["driver"] = {
    async call(name, args, timeoutMs) {
      const result = await fake.call(name, args, timeoutMs);
      return name === "drag" && refuseDrag
        ? { isError: true, text: refuseDrag, images: [] }
        : result;
    },
  } as CoreDeps["driver"];
  const store = new GrantStore(join(dir, `grants-${++seq}.json`));
  store.allowAlways(appKey(charmap));
  const log: string[] = [];
  const core = createCore({
    driver,
    resolveWindow: (id) => {
      const w = windows.get(id);
      return Promise.resolve(w ? { pid: w.pid, identity: w.identity } : null);
    },
    prompt: () => Promise.resolve("deny"),
    grants: store,
    log: (line) => log.push(line),
    ownProcess: () => false,
    scrollSettle: { firstMs: 0, nextMs: 0 },
  });
  let id = 0;
  const call = (
    action: ComputerAction,
    args: Record<string, unknown> = {},
  ): Promise<ComputerResult> =>
    core.handleCall({
      kind: "call",
      id: String(++id),
      agent: { id: "agent-1", name: "Helper" },
      action,
      args,
    } satisfies ComputerCall);
  const read = async (window: number) => {
    const result = await call("state", { window });
    if (!result.ok) throw new Error("state failed: " + result.error);
    expect(result.snapshot).toBeDefined();
    return result.snapshot!;
  };
  const drags = () => fake.calls.filter((c) => c.name === "drag");
  const checkReads = () =>
    fake.calls.filter(
      (c) => c.name === "get_window_state" && c.args.session === CHECK_SESSION,
    );
  return {
    call,
    read,
    fake,
    drags,
    checkReads,
    log,
    refuse: (text: string) => (refuseDrag = text),
  };
}

const ok = (result: ComputerResult) => {
  if (!result.ok) throw new Error(`${result.code}: ${result.error}`);
  return result;
};
const failed = (result: ComputerResult) => {
  expect(result.ok).toBe(false);
  return result as Extract<ComputerResult, { ok: false }>;
};
const changedOf = (result: ComputerResult) =>
  result.ok ? (result as { changed?: unknown }).changed : "not ok";

test("drag: pixel ends go to the driver as given, in the background, with nothing else", async () => {
  const t = setup();
  ok(
    await t.call("drag", { window: SLIDE, x: 10, y: 20, toX: 110.5, toY: 20 }),
  );
  // One input call, and it is the drag.
  expect(t.fake.inputCalls().map((c) => c.name)).toEqual(["drag"]);
  expect(t.drags()[0].args).toEqual({
    pid: PID,
    window_id: SLIDE,
    from_x: 10,
    from_y: 20,
    to_x: 110.5,
    to_y: 20,
    delivery_mode: "background",
  });
  // The member's watch: one log line names the agent and the app.
  expect(t.log.filter((l) => l.includes("Helper"))).toHaveLength(1);
  expect(
    t.log.some((l) => l.includes("Helper") && l.includes("Character Map")),
  ).toBe(true);
});

test("drag: an element end lands on the centre of its frame in the last read's screenshot, and ends mix", async () => {
  const t = setup();
  const s = await t.read(SLIDE);
  const cases: [Record<string, unknown>, Record<string, number>][] = [
    [
      { element: `${s}:0`, toElement: `${s}:1` },
      { from_x: 40, from_y: 20, to_x: 135, to_y: 65 },
    ],
    [
      { element: `${s}:0`, toX: 150, toY: 90 },
      { from_x: 40, from_y: 20, to_x: 150, to_y: 90 },
    ],
    [
      { x: 5, y: 6, toElement: `${s}:1` },
      { from_x: 5, from_y: 6, to_x: 135, to_y: 65 },
    ],
  ];
  for (const [args, want] of cases) {
    ok(await t.call("drag", { window: SLIDE, ...args }));
    expect([args, t.drags().at(-1)!.args]).toEqual([
      args,
      { pid: PID, window_id: SLIDE, ...want, delivery_mode: "background" },
    ]);
  }
});

test("drag: an element end needs the window's last read, a position, and a centre inside that read's screenshot", async () => {
  const t = setup();
  const older = await t.read(SLIDE);
  const other = await t.read(OTHERS[0]);
  const s = await t.read(SLIDE);
  const cases: [string, Record<string, unknown>, string][] = [
    [
      "an older read of the window",
      { element: `${older}:0` },
      "element_unknown",
    ],
    ["another window's element", { element: `${other}:0` }, "element_unknown"],
    ["a row the read does not have", { element: `${s}:9` }, "element_unknown"],
    ["not an element id", { element: "volume" }, "element_unknown"],
    ["a row with no position", { element: `${s}:3` }, "element_unplaced"],
    [
      "a centre right of the screenshot",
      { element: `${s}:2` },
      "element_unplaced",
    ],
    ["a centre left of the window", { element: `${s}:4` }, "element_unplaced"],
  ];
  for (const [name, start, code] of cases)
    for (const args of [
      { ...start, toX: 50, toY: 50 },
      // The same rules for the end.
      {
        x: 50,
        y: 50,
        toElement: (start as { element: string }).element,
      },
    ]) {
      const calls = t.fake.calls.length;
      const result = failed(await t.call("drag", { window: SLIDE, ...args }));
      // Refused before any driver call: no drag, no check read.
      expect([name, args, result.code, t.fake.calls.length - calls]).toEqual([
        name,
        args,
        code,
        0,
      ]);
    }
  expect(t.drags()).toHaveLength(0);
});

test("drag: an element of a read that took no screenshot has no position", async () => {
  const t = setup([shown("10", "none")]);
  const s = await t.read(SLIDE);
  const calls = t.fake.calls.length;
  expect(
    failed(
      await t.call("drag", {
        window: SLIDE,
        element: `${s}:0`,
        toX: 1,
        toY: 1,
      }),
    ).code,
  ).toBe("element_unplaced");
  expect(t.fake.calls.length - calls).toBe(0);
});

test("drag: once the read's screenshot is no longer kept, a centre outside it is not refused, a centre below 0 still is", async () => {
  const t = setup();
  const s = await t.read(SLIDE);
  // Four other windows read since: the companion keeps no image of this
  // window's last read, which is still its last read.
  for (const w of OTHERS) await t.read(w);
  ok(
    await t.call("drag", { window: SLIDE, element: `${s}:2`, toX: 1, toY: 1 }),
  );
  expect(t.drags()[0].args).toMatchObject({ from_x: 310, from_y: 20 });
  expect(
    failed(
      await t.call("drag", {
        window: SLIDE,
        element: `${s}:4`,
        toX: 1,
        toY: 1,
      }),
    ).code,
  ).toBe("element_unplaced");
  expect(t.drags()).toHaveLength(1);
});

test("drag: each end is exactly one of an element or both pixels, checked before any driver call", async () => {
  const t = setup();
  const s = await t.read(SLIDE);
  const e = `${s}:0`;
  const cases: [Record<string, unknown>, string[]][] = [
    [{ toX: 1, toY: 1 }, ["bad_target"]],
    [{ x: 1, y: 1 }, ["bad_target"]],
    [{}, ["bad_target"]],
    [{ element: e, x: 1, y: 1, toX: 1, toY: 1 }, ["bad_target"]],
    [{ x: 1, y: 1, toElement: e, toX: 1, toY: 1 }, ["bad_target"]],
    [{ x: 1, toX: 1, toY: 1 }, ["bad_point", "bad_target"]],
    [{ y: 1, toX: 1, toY: 1 }, ["bad_point", "bad_target"]],
    [{ x: 1, y: 1, toX: 1 }, ["bad_point", "bad_target"]],
    [{ x: 1, y: 1, toY: 1 }, ["bad_point", "bad_target"]],
    [{ x: -1, y: 1, toX: 1, toY: 1 }, ["bad_point"]],
    [{ x: 1, y: 1, toX: 1, toY: -0.5 }, ["bad_point"]],
    [{ x: 1, y: "1", toX: 1, toY: 1 }, ["bad_point"]],
    [{ x: 1, y: 1, toX: 100_000, toY: 1 }, ["bad_point"]],
    [{ x: 1, y: 1, toX: null, toY: 1 }, ["bad_point", "bad_target"]],
    [{ x: 1, y: 1, toElement: 7 }, ["element_unknown"]],
    // Fields of the driver's drag that the action does not take.
    [{ x: 1, y: 1, toX: 2, toY: 2, button: "right" }, ["unknown_field"]],
    [{ x: 1, y: 1, toX: 2, toY: 2, duration_ms: 50 }, ["unknown_field"]],
    [{ x: 1, y: 1, toX: 2, toY: 2, from_x: 3 }, ["unknown_field"]],
  ];
  for (const [args, codes] of cases) {
    const calls = t.fake.calls.length;
    const result = failed(await t.call("drag", { window: SLIDE, ...args }));
    expect([
      args,
      codes.includes(result.code),
      t.fake.calls.length - calls,
    ]).toEqual([args, true, 0]);
  }
  expect(t.drags()).toHaveLength(0);
});

test("drag: the companion tells whether the window changed, from the tree and the screenshot of the reads before and after", async () => {
  // reads: the check read before the drag, then those after it (the last
  // one repeats).
  const cases: { name: string; reads: FakeRead[]; changed?: boolean }[] = [
    {
      name: "nothing changed",
      reads: [shown("10", SHOT_A), shown("10", SHOT_A)],
      changed: false,
    },
    {
      name: "the tree changed",
      reads: [shown("10", SHOT_A), shown("60", SHOT_A)],
      changed: true,
    },
    {
      name: "only pixels changed",
      reads: [shown("10", SHOT_A), shown("10", SHOT_B)],
      changed: true,
    },
    {
      name: "a canvas: no tree, pixels changed",
      reads: [canvas(SHOT_A), canvas(SHOT_B)],
      changed: true,
    },
    {
      name: "a canvas: no tree, nothing changed",
      reads: [canvas(SHOT_A), canvas(SHOT_A)],
      changed: false,
    },
    {
      name: "no screenshots, the tree changed",
      reads: [shown("10", "none"), shown("60", "none")],
      changed: true,
    },
    {
      name: "the tree changed, a screenshot only before",
      reads: [shown("10", SHOT_A), shown("60", "none")],
      changed: true,
    },
    // Nothing to tell: the reads cannot show what a drag did.
    {
      name: "no screenshots, the same tree",
      reads: [shown("10", "none"), shown("10", "none")],
    },
    {
      name: "the same tree, a screenshot only before",
      reads: [shown("10", SHOT_A), shown("10", "none")],
    },
    {
      name: "the same tree, a screenshot only after",
      reads: [shown("10", "none"), shown("10", SHOT_A)],
    },
    {
      name: "the read before fails",
      reads: [{ error: true }, shown("60", SHOT_B)],
    },
    {
      name: "the read before is degraded",
      reads: [
        { ...shown("10", SHOT_A), degraded: "The screen is locked." },
        shown("60", SHOT_B),
      ],
    },
    {
      name: "the first read after fails",
      reads: [shown("10", SHOT_A), { error: true }],
    },
    {
      name: "a later read after fails",
      reads: [shown("10", SHOT_A), shown("60", SHOT_B), { error: true }],
    },
    // The settled read after decides, not the first.
    {
      name: "the window changed and came back",
      reads: [shown("10", SHOT_A), shown("60", SHOT_B), shown("10", SHOT_A)],
      changed: false,
    },
    {
      name: "the pixels moved and settled",
      reads: [shown("10", SHOT_A), shown("10", SHOT_B), shown("10", SHOT_C)],
      changed: true,
    },
  ];
  const details = new Map<boolean, string>();
  for (const c of cases) {
    const t = setup(c.reads.map((r) => structuredClone(r)));
    const result = ok(
      await t.call("drag", { window: SLIDE, x: 40, y: 20, toX: 150, toY: 20 }),
    );
    expect([c.name, changedOf(result)]).toEqual([c.name, c.changed]);
    expect([c.name, "changed" in result]).toEqual([
      c.name,
      c.changed !== undefined,
    ]);
    // The drag went out once, after the read before and before the reads
    // after.
    expect(t.drags()).toHaveLength(1);
    const at = t.fake.calls.indexOf(t.drags()[0]);
    const first = t.fake.calls.indexOf(t.checkReads()[0]);
    expect([c.name, first < at]).toEqual([c.name, true]);
    if (c.changed === undefined)
      expect([c.name, result.detail]).toEqual([c.name, DRIVER_SENT]);
    else {
      expect([
        c.name,
        typeof result.detail,
        result.detail === DRIVER_SENT,
      ]).toEqual([c.name, "string", false]);
      details.set(c.changed, result.detail!);
    }
  }
  // A change and no change read differently to the agent.
  expect(details.size).toBe(2);
  expect(details.get(true)).not.toBe(details.get(false));
});

test("drag: the reads after settle when two agree, at most three, and the last one is compared", async () => {
  const cases: {
    name: string;
    reads: FakeRead[];
    after: number;
    changed: boolean;
  }[] = [
    {
      name: "settled at once",
      reads: [shown("10", SHOT_A), shown("10", SHOT_B)],
      after: 2,
      changed: true,
    },
    {
      name: "settled on the second pair",
      reads: [shown("10", SHOT_A), shown("60", SHOT_B), shown("10", SHOT_A)],
      after: 3,
      changed: false,
    },
    // Never two alike: three reads after, the third compared.
    {
      name: "never settles",
      reads: [
        shown("10", SHOT_A),
        shown("10", SHOT_B),
        shown("10", SHOT_C),
        shown("10", SHOT_A),
        shown("10", SHOT_B),
      ],
      after: 3,
      changed: false,
    },
  ];
  for (const c of cases) {
    const t = setup(c.reads);
    const result = ok(
      await t.call("drag", { window: SLIDE, x: 1, y: 1, toX: 2, toY: 2 }),
    );
    expect([c.name, t.checkReads().length - 1, changedOf(result)]).toEqual([
      c.name,
      c.after,
      c.changed,
    ]);
  }
});

test("drag: every check read is in the check session, takes a screenshot, and has its own short limit that fits the office's wait", async () => {
  const t = setup([
    shown("10", SHOT_A),
    shown("10", SHOT_B),
    shown("10", SHOT_C),
    shown("10", SHOT_A),
    shown("10", SHOT_B),
  ]);
  ok(await t.call("drag", { window: SLIDE, x: 1, y: 1, toX: 2, toY: 2 }));
  const reads = t.fake.calls.filter((c) => c.name === "get_window_state");
  // The most reads a check makes: one before, three after, all of them
  // check reads.
  expect(reads).toHaveLength(4);
  expect(t.checkReads()).toHaveLength(4);
  for (const r of reads)
    expect(r.args).toMatchObject({
      pid: PID,
      window_id: SLIDE,
      include_screenshot: true,
      session: CHECK_SESSION,
    });
  // The drag may take the driver's whole default wait (McpClient, 60 s).
  const DRAG_CALL_MS = 60_000;
  expect(t.drags()[0].timeoutMs).toBeUndefined();
  const limits = reads.map((r) => r.timeoutMs);
  for (const limit of limits) expect(typeof limit).toBe("number");
  const worst =
    reads.length * Math.max(...(limits as number[])) +
    SCROLL_SETTLE.firstMs +
    (reads.length - 2) * SCROLL_SETTLE.nextMs;
  expect(DRAG_CALL_MS + worst).toBeLessThan(COMPUTER_CALL_MS);
});

test("drag: the check leaves the agent's last read as it was, so its elements and their screenshot still work", async () => {
  const t = setup();
  const s = await t.read(SLIDE);
  const logged = t.log.length;
  ok(await t.call("drag", { window: SLIDE, x: 1, y: 1, toX: 2, toY: 2 }));
  expect(t.checkReads().length).toBeGreaterThanOrEqual(2);
  // One log line for the member: the drag.
  expect(t.log.length - logged).toBe(1);
  // The element ids of the read before the drag still place a drag...
  ok(
    await t.call("drag", {
      window: SLIDE,
      element: `${s}:0`,
      toElement: `${s}:1`,
    }),
  );
  expect(t.drags()[1].args).toMatchObject({
    from_x: 40,
    from_y: 20,
    to_x: 135,
    to_y: 65,
  });
  // ...and the screenshot of that read is still the one an element crop
  // comes from.
  const crop = ok(
    await t.call("state", {
      window: SLIDE,
      screenshot: true,
      element: `${s}:1`,
    }),
  );
  expect(crop.snapshot).toBe(s);
  expect(typeof crop.png).toBe("string");
});

test("drag: a drag the driver refuses comes back as its refusal, with no reads after it", async () => {
  const t = setup([shown("10", SHOT_A), shown("60", SHOT_B)]);
  const refusal = "drag_and_drop_session: the app started a drag session.";
  t.refuse(refusal);
  const result = failed(
    await t.call("drag", { window: SLIDE, x: 1, y: 1, toX: 2, toY: 2 }),
  );
  expect([result.code, result.error]).toEqual(["driver_refused", refusal]);
  const at = t.fake.calls.indexOf(t.drags()[0]);
  expect(
    t.checkReads().filter((r) => t.fake.calls.indexOf(r) > at),
  ).toHaveLength(0);
});
