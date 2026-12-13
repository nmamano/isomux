// A pinch zoom on a phone opens no agent (task d8f82dd0). Nil, 2026-12-13:
// "when i do the pinch gesture in mobile to zoom in the office, it often
// clicks an agent at the end of the motion." A touchend goes to the element
// where its finger started, so a pinch with a finger on a desk ended in the
// desk's tap when that finger lifted, in either lift order. A long press is
// the desk's other touch action: a finger held still on a desk while the
// other finger pinches must not open the agent's menu either.
//
// The fingers are dispatched as a browser does: each touch event goes to the
// target of the finger that changed, and lists every finger still down.
import { afterEach, expect, it, jest } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();
const fixture = await import("./room-door-fixture.tsx");
const { mount, act, shimEmit, room, menus } = fixture;
const { runTestFileResets } = await import("../test-file-resets.ts");
const { deskOfBackSeat } = await import("../../shared/desks.ts");
fixture.setupRoomDoorTests({ decorations: false });

afterEach(() => {
  jest.useRealTimers();
  fixture.setBackRoomOpen(false);
});

function agent(id: string, desk: number) {
  return {
    id,
    name: id,
    desk,
    roomId: "first",
    cwd: "~",
    state: "idle",
    agentType: "claude",
    modelFamily: "opus",
    effort: "medium",
    topic: null,
    topicState: null,
    customInstructions: null,
    customInstructionsVersion: "0",
    permissionMode: "default",
    outfit: {
      color: "#4A90D9",
      hair: "#222",
      hairStyle: "short",
      skin: "#FFD5B8",
      beard: "none",
      accessory: "none",
      hat: "none",
    },
  };
}

/** The office with one agent. Front: its desk; back: its figure. */
async function office(back = false) {
  // The view outlives a mount (one view per room), so a zoom one case leaves
  // would turn the next case's pinch into a pinch from a pan.
  runTestFileResets();
  fixture.setBackRoomOpen(back);
  const view = mount([room("first")]);
  const desk = back ? deskOfBackSeat({ table: 0, stool: 0 }) : 0;
  await act(async () =>
    shimEmit({
      type: "full_state",
      agents: [agent("A1", desk)],
      rooms: [room("first")],
      office: { name: "Pinch test", prompt: null },
      recentCwds: [],
      killedAgents: [],
      interactions: [],
    } as never),
  );
  const scenes = view.container.querySelectorAll("[data-floor-scene]");
  expect(scenes.length).toBe(1);
  const floor = scenes[0]!;
  expect(floor.closest("[data-back-room]") !== null).toBe(back);
  // The agent's hit box, in the zoomed scene, so its touches reach the
  // viewport's container. (A room tab is draggable too, outside it.)
  const hits = floor.querySelectorAll(
    back ? '[data-back-figure="A1"]' : "[data-turn-anchor][draggable]",
  );
  expect(hits.length).toBe(1);
  const target = hits[0]!;
  // Each case starts at the rest view: a one-finger touch there starts no pan.
  expect(zoomedIn(floor)).toBe(false);
  return { view, floor, target };
}

const zoomedIn = (floor: Element) =>
  !/scale\(1\)/.test((floor.parentElement as HTMLElement).style.transform);

const opened = () => fixture.snapshot.focusedAgentId ?? null;

interface Finger {
  identifier: number;
  clientX: number;
  clientY: number;
  target: Element;
}

const finger = (identifier: number, target: Element, x: number): Finger => ({
  identifier,
  clientX: x,
  clientY: 300,
  target,
});

/** A touch event at the changed finger's target, with the fingers down after it. */
function send(
  type: "touchstart" | "touchmove" | "touchend",
  down: Finger[],
  changed: Finger[],
) {
  const e = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(e, {
    touches: { value: down },
    targetTouches: {
      value: down.filter((f) => f.target === changed[0]!.target),
    },
    changedTouches: { value: changed },
  });
  act(() => {
    changed[0]!.target.dispatchEvent(e);
  });
}

/** Moves finger `f` to x, with `still` down too, in steps of 20 px. */
function moveTo(f: Finger, x: number, still: Finger[], stepMs = 0) {
  while (f.clientX !== x) {
    f.clientX +=
      Math.sign(x - f.clientX) * Math.min(20, Math.abs(x - f.clientX));
    send("touchmove", [...still, f], [f]);
    if (stepMs) act(() => jest.advanceTimersByTime(stepMs));
  }
}

function tap(target: Element) {
  const f = finger(9, target, 400);
  send("touchstart", [f], [f]);
  send("touchend", [], [f]);
}

/** A rest-scale pinch-out: finger 1 on `first`, finger 2 joins on the floor. */
function pinch(
  first: Element,
  floor: Element,
  lift: "first finger first" | "first finger last",
) {
  const a = finger(1, first, 300);
  const b = finger(2, floor, 340);
  send("touchstart", [a], [a]);
  send("touchstart", [a, b], [b]);
  moveTo(b, 520, [a]);
  if (lift === "first finger first") {
    send("touchend", [b], [a]);
    send("touchend", [], [b]);
  } else {
    send("touchend", [a], [b]);
    send("touchend", [], [a]);
  }
}

it("a tap on a desk opens its agent", async () => {
  const { target } = await office();
  tap(target);
  expect(opened()).toBe("A1");
});

for (const lift of ["first finger first", "first finger last"] as const) {
  it(`a pinch that starts on a desk opens no agent (${lift} lifts)`, async () => {
    const { target, floor } = await office();
    pinch(target, floor, lift);
    expect(opened()).toBe(null);
    expect(menus.length).toBe(0);
  });
}

// Zoomed in, the desk finger starts a one-finger pan before the second finger
// lands: the pinch begins from a pan, not from rest.
it("a pinch that grows out of a pan on a desk opens no agent", async () => {
  const { target, floor } = await office();
  pinch(floor, floor, "first finger last");
  expect(zoomedIn(floor)).toBe(true);
  const a = finger(1, target, 300);
  const b = finger(2, floor, 340);
  send("touchstart", [a], [a]);
  moveTo(a, 302, []);
  send("touchstart", [a, b], [b]);
  moveTo(b, 420, [a]);
  send("touchend", [a], [b]);
  send("touchend", [], [a]);
  expect(opened()).toBe(null);
});

it("a tap after a pinch opens the agent", async () => {
  const { target, floor } = await office();
  pinch(target, floor, "first finger last");
  expect(opened()).toBe(null);
  tap(target);
  expect(opened()).toBe("A1");
});

it("a long press on a desk opens its menu, not the agent", async () => {
  const { target } = await office();
  jest.useFakeTimers();
  const a = finger(1, target, 300);
  send("touchstart", [a], [a]);
  act(() => jest.advanceTimersByTime(600));
  send("touchend", [], [a]);
  expect(menus).toEqual(["A1"]);
  expect(opened()).toBe(null);
});

// The common phone pinch: one finger stays put on the desk and the other moves.
// The desk sees no touchmove (they go to the moving finger's target).
it("a finger held still on a desk while the other pinches opens no menu", async () => {
  const { target, floor } = await office();
  jest.useFakeTimers();
  const a = finger(1, target, 300);
  const b = finger(2, floor, 340);
  send("touchstart", [a], [a]);
  send("touchstart", [a, b], [b]);
  moveTo(b, 540, [a], 60);
  send("touchend", [a], [b]);
  send("touchend", [], [a]);
  act(() => jest.advanceTimersByTime(1000));
  expect(menus.length).toBe(0);
  expect(opened()).toBe(null);
});

// Both fingers land on the desk: each touchstart reaches it. A quick tap on the
// floor after the pinch must not let a press timer from the pinch fire.
it("a pinch with both fingers on a desk leaves no long press behind", async () => {
  const { target, floor } = await office();
  jest.useFakeTimers();
  const a = finger(1, target, 300);
  const b = finger(2, target, 330);
  send("touchstart", [a], [a]);
  send("touchstart", [a, b], [b]);
  moveTo(b, 410, [a], 20);
  send("touchend", [b], [a]);
  send("touchend", [], [b]);
  act(() => jest.advanceTimersByTime(100));
  tap(floor);
  act(() => jest.advanceTimersByTime(1000));
  expect(menus.length).toBe(0);
  expect(opened()).toBe(null);
});

it("a long press on a back room figure opens its menu", async () => {
  const { target } = await office(true);
  jest.useFakeTimers();
  const a = finger(1, target, 300);
  send("touchstart", [a], [a]);
  act(() => jest.advanceTimersByTime(600));
  send("touchend", [], [a]);
  expect(menus).toEqual(["A1"]);
});

it("a finger held still on a back room figure while the other pinches opens no menu", async () => {
  const { target, floor } = await office(true);
  jest.useFakeTimers();
  const a = finger(1, target, 300);
  const b = finger(2, floor, 340);
  send("touchstart", [a], [a]);
  send("touchstart", [a, b], [b]);
  moveTo(b, 540, [a], 60);
  send("touchend", [a], [b]);
  send("touchend", [], [a]);
  act(() => jest.advanceTimersByTime(1000));
  expect(menus.length).toBe(0);
  expect(opened()).toBe(null);
});
