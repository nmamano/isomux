// The office overview's pull-back waits at its start until the browser has
// drawn the rooms (task 77e45218, agreed with the worker at the design): two
// short gaps between frames in a row, or 1 s. Until then the thick walls are
// off (data-walls="none") and the member sees the room as the room view drew
// it. When a pull-back happens at all is in App.overview-pullback.dom.test.tsx;
// as there, every element gets a box, or the open never pulls back. The setup
// is in ui/test-support/chat-sidebar-fixture.tsx and overview-fixture.ts.

import { afterEach, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";

setUpDomTestFile();

const { act } = await import("@testing-library/react");
const { setUpChatSidebarTests } =
  await import("./test-support/chat-sidebar-fixture.tsx");
const { bootIn, clickRoom, clickTab, overview, wait } =
  await import("./test-support/overview-fixture.ts");

type View = Awaited<ReturnType<typeof bootIn>>;

// The pull-back takes about 520 ms; this is past it.
const CAMERA_DONE_MS = 700;

setUpChatSidebarTests();

const savedRect = Element.prototype.getBoundingClientRect;
const savedRaf = window.requestAnimationFrame;
const savedCancelRaf = window.cancelAnimationFrame;
beforeEach(() => {
  Element.prototype.getBoundingClientRect = () =>
    DOMRect.fromRect({ x: 0, y: 0, width: 800, height: 600 });
});
afterEach(() => {
  Element.prototype.getBoundingClientRect = savedRect;
  window.requestAnimationFrame = savedRaf;
  window.cancelAnimationFrame = savedCancelRaf;
});

/** Opens the overview from a room with the browser's frames held. `draw`
 *  draws one frame at each of the given times (ms). */
async function openHeld() {
  const view = await bootIn("r2");
  let queue = new Map<number, FrameRequestCallback>();
  let id = 0;
  window.requestAnimationFrame = (run) => {
    queue.set(++id, run);
    return id;
  };
  window.cancelAnimationFrame = (handle) => {
    queue.delete(handle);
  };
  await clickTab(view);
  const draw = (...times: number[]) =>
    act(async () => {
      for (const now of times) {
        const due = queue;
        queue = new Map();
        for (const run of due.values()) run(now);
      }
    });
  return { view, draw };
}

const state = (view: View) => ({
  camera: overview(view)?.dataset.camera ?? null,
  walls: overview(view)?.dataset.walls ?? null,
});

/** The animations that still hold or move a part of the overview: one of
 *  them wins over the flight's own transform. happy-dom also lists the
 *  finished ones. */
const liveAnimations = (view: View) =>
  [...(overview(view)?.querySelectorAll("*") ?? [])]
    .flatMap((el) => el.getAnimations())
    .filter((a) => a.playState !== "finished").length;

it("the pull-back waits while the frames are slow, and runs when two short gaps follow each other", async () => {
  const { view, draw } = await openHeld();
  // One short gap alone is not enough.
  await draw(0, 400, 416, 800);
  await wait(CAMERA_DONE_MS);
  expect(state(view)).toEqual({ camera: "opening", walls: "none" });
  await draw(816, 832);
  // The move runs: the walls fade in, the names wait for its end.
  expect(state(view)).toEqual({ camera: "opening", walls: null });
  await wait(CAMERA_DONE_MS);
  expect(state(view)).toEqual({ camera: "idle", walls: null });
  expect(liveAnimations(view)).toBe(0);
  view.unmount();
});

it("frames that stay slow start the pull-back after 1 s", async () => {
  const { view, draw } = await openHeld();
  await draw(5000, 5300, 5600, 5900);
  expect(state(view)).toEqual({ camera: "opening", walls: "none" });
  await draw(6200);
  expect(state(view)).toEqual({ camera: "opening", walls: null });
  view.unmount();
});

it("a wait that outlasts the parked animation (a page hidden for minutes) ends at rest with the walls on", async () => {
  const { view, draw } = await openHeld();
  await draw(0);
  expect(state(view)).toEqual({ camera: "opening", walls: "none" });
  await act(async () => {
    for (const el of overview(view)!.querySelectorAll("*"))
      for (const animation of el.getAnimations()) animation.finish();
  });
  await draw(90_000, 90_016, 90_032);
  expect(state(view)).toEqual({ camera: "idle", walls: null });
  expect(liveAnimations(view)).toBe(0);
  view.unmount();
});

it.each([
  ["waits", [0, 400], "none"],
  ["runs", [0, 16, 32], null],
] as const)(
  "a click while the pull-back %s flies into the room, and no later frame starts the pull-back again",
  async (_name, before, walls) => {
    const { view, draw } = await openHeld();
    await draw(...before);
    expect(state(view)).toEqual({ camera: "opening", walls });
    await clickRoom(view, "r1");
    await draw(700, 716, 732, 1500);
    expect(state(view)).toEqual({ camera: "flying", walls: "out" });
    expect(liveAnimations(view)).toBe(0);
    view.unmount();
  },
);
