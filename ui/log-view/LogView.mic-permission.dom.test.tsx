// The browser's mic on WebKit (task 609977b1). WebKit's recognizer keeps a
// refusal until the page loads again, so there the question goes through
// getUserMedia, which asks at every press. The lines that a refusal shows
// elsewhere, and the recorded mic: LogView.mic-refused.dom.test.tsx. In our
// phone app: LogView.mic-in-app.dom.test.tsx.

import { expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { fireEvent, render } = await import("@testing-library/react");
const { draftOf, page, settle } =
  await import("../test-support/openai-voice-fixture.tsx");
const {
  APPLE,
  key,
  listens,
  openIn,
  press,
  problemOn,
  question,
  questions,
  Recognizer,
  setUpMic,
  steps,
} = await import("../test-support/mic-fixture.tsx");

setUpMic();

it("WebKit: a refusal never reaches the recognizer, and the next press asks again", async () => {
  // Safari can answer "denied" here although a press asks again.
  openIn({ vendor: APPLE, permission: "denied" });
  const view = render(page("browser"));
  for (const asked of [1, 2]) {
    press(view);
    // Before any await: WebKit asks again only for a call inside the press.
    expect(questions).toHaveLength(asked);
    expect(problemOn(view)).toBeNull();
    expect(listens(view)).toBe(false);
    await question(asked).refuse("NotAllowedError");
    expect(problemOn(view)).toBe("refused");
    expect(Recognizer.all).toHaveLength(0);
    expect(listens(view)).toBe(false);
  }

  press(view);
  expect(questions).toHaveLength(3);
  await question(3).allow();
  expect(steps).toEqual(["mic released", "recognizer started"]);
  Recognizer.all[0].allow();
  expect(listens(view)).toBe(true);
  expect(problemOn(view)).toBeNull();
  Recognizer.all[0].say("hello");
  expect(draftOf(view.container)).toBe("hello");
  view.unmount();
});

it("WebKit: one question a page load, until the recognizer itself is refused", async () => {
  openIn({ vendor: APPLE });
  const view = render(page("browser"));
  press(view);
  await question(1).allow();
  // It ended before the browser let it listen, so nothing is known yet.
  Recognizer.all[0].end();
  press(view);
  expect(questions).toHaveLength(2);
  await question(2).allow();
  Recognizer.all[1].allow();
  Recognizer.all[1].end();

  press(view);
  await settle();
  expect(questions).toHaveLength(2);
  expect(Recognizer.all).toHaveLength(3);

  await Recognizer.all[2].fail("not-allowed");
  // Not "press to ask again": the recognizer keeps this refusal.
  expect(problemOn(view)).toBe("blocked");
  press(view);
  expect(questions).toHaveLength(3);
  expect(Recognizer.all).toHaveLength(3);
  view.unmount();
});

it("WebKit: a second press during the question changes nothing", async () => {
  openIn({ vendor: APPLE });
  const view = render(page("browser"));
  press(view);
  press(view);
  expect(questions).toHaveLength(1);
  await question(1).allow();
  expect(Recognizer.all).toHaveLength(1);
  expect(listens(view)).toBe(true);
  view.unmount();
});

it("WebKit: a hold that ended during its question does not listen, and does not touch the next hold", async () => {
  openIn({ vendor: APPLE });
  const view = render(page("browser"));
  key("keyDown");
  key("keyUp");
  await question(1).allow();
  expect(steps).toEqual(["mic released"]);
  expect(listens(view)).toBe(false);

  // Two more holds end while their questions wait; the fourth is held.
  key("keyDown");
  key("keyUp");
  key("keyDown");
  key("keyUp");
  key("keyDown");
  expect(questions).toHaveLength(4);
  await question(2).allow();
  await question(3).refuse("NotAllowedError");
  expect(steps).toEqual(["mic released", "mic released"]);
  expect(problemOn(view)).toBeNull();

  await question(4).allow();
  expect(Recognizer.all).toHaveLength(1);
  expect(listens(view)).toBe(true);
  view.unmount();
});

it("WebKit: an answer after the composer is gone only releases the mic", async () => {
  openIn({ vendor: APPLE });
  const view = render(page("browser"));
  press(view);
  view.unmount();
  await question(1).allow();
  expect(steps).toEqual(["mic released"]);
});

it("WebKit: words typed during the question stay", async () => {
  openIn({ vendor: APPLE });
  const view = render(page("browser"));
  press(view);
  fireEvent.change(view.container.querySelector("textarea")!, {
    target: { value: "typed" },
  });
  await question(1).allow();
  Recognizer.all[0].allow();
  Recognizer.all[0].say("spoken");
  expect(draftOf(view.container)).toBe("typed spoken");
  view.unmount();
});

it("WebKit: with no getUserMedia, the recognizer asks", () => {
  openIn({ vendor: APPLE, mediaDevices: false });
  const view = render(page("browser"));
  press(view);
  expect(Recognizer.all).toHaveLength(1);
  view.unmount();
});
