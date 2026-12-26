// An iPhone's call in the page when its screen locks (task daf8a779): the
// page's events, the microphone, and the press on Continue. What the call makes
// of them is call-away.test.ts.

import { afterAll, afterEach, expect, it, jest } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const {
  answer,
  bar,
  barButton,
  call,
  click,
  openChat,
  pass,
  peer,
  say,
  setUpCalls,
  told,
  world,
} = await import("../test-support/call-fixture.tsx");
const { AUTO_BACK_MS } = await import("./call.ts");
const { fireEvent } = await import("@testing-library/react");

setUpCalls();

// Kept: the harness closes the window before this file's afterAll runs.
const doc = document;
let hidden = false;
Object.defineProperty(doc, "hidden", {
  configurable: true,
  get: () => hidden,
});
Object.defineProperty(doc, "visibilityState", {
  configurable: true,
  get: () => (hidden ? "hidden" : "visible"),
});
afterAll(() => {
  const own = doc as { hidden?: boolean; visibilityState?: string };
  delete own.hidden;
  delete own.visibilityState;
});

function look(at: "away" | "here"): void {
  hidden = at === "away";
  fireEvent(doc, new Event("visibilitychange"));
}

function onAnIPhone(): void {
  Object.defineProperty(navigator, "userAgent", {
    configurable: true,
    value: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)",
  });
}
afterEach(() => {
  hidden = false;
  delete (navigator as { userAgent?: string }).userAgent;
});

// Not on other devices: a call goes on there in a tab that is out of sight.
it("an iPhone's call sends no sound while the page is out of sight, and goes on by itself after it", async () => {
  const { container } = await openChat();
  await call(container);
  look("away");
  await pass(1_000);
  expect(peer().outgoing!.enabled).toBe(true);
  look("here");
  await click(barButton(container, "hang-up"));

  onAnIPhone();
  await call(container);
  const old = peer();
  look("away");
  expect(old.outgoing!.enabled).toBe(false);
  await pass(20_000);
  expect(peer()).toBe(old);
  look("here");
  await pass(3_000);
  expect(bar(container)?.getAttribute("data-call-bar")).toBe("live");
  expect(peer()).not.toBe(old);
  expect(peer().outgoing!.enabled).toBe(true);
  expect(old.outgoing!.stopped).toBe(true);
  await say("Buy milk");
  expect(world.sent).toMatchObject([{ text: "Buy milk", call: true }]);
});

it("a call that was away for long waits with its microphone off, and Continue takes sound and microphone inside the press", async () => {
  onAnIPhone();
  const { container } = await openChat();
  const stops = async () => {
    await call(container);
    look("away");
    jest.setSystemTime(Date.now() + AUTO_BACK_MS);
    look("here");
    await pass(200);
    expect(bar(container)?.getAttribute("data-call-bar")).toBe("stopped");
    expect(bar(container)?.getAttribute("role")).toBe("alert");
    expect(world.tracks.every(({ stopped }) => stopped)).toBe(true);
  };
  await stops();
  const [asked, sounds] = [world.micAsked, world.audio.length];
  // With no wait: after one, the browser no longer counts it as the press.
  fireEvent.click(barButton(container, "continue")!);
  expect(world.micAsked).toBe(asked + 1);
  expect(world.audio.length).toBe(sounds + 1);
  await pass(3_000);
  expect(bar(container)?.getAttribute("data-call-bar")).toBe("live");
  expect(peer().outgoing!.enabled).toBe(true);
  // The answer sounds on the new sound: the old one is closed.
  await say("What is left?");
  await answer(world.sent[0].clientMessageId, "Two eggs.");
  expect(told()).toEqual(["Two eggs."]);

  await click(barButton(container, "hang-up"));
  await stops();
  await click(barButton(container, "hang-up"));
  expect(bar(container)).toBeNull();
});
