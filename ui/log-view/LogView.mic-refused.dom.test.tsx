// What the member reads after the browser gives no microphone (task 609977b1):
// the browser's mic outside WebKit, and the recorded mic.

import { expect, it } from "bun:test";
import { setUpDomTestFile, stubGlobal } from "../test-support/dom.ts";

setUpDomTestFile();

const { render } = await import("@testing-library/react");
const { FakeRecorder, heldStatus, openAIKey, page, settle, voice } =
  await import("../test-support/openai-voice-fixture.tsx");
const {
  APPLE,
  GOOGLE,
  listens,
  openIn,
  press,
  problemOn,
  question,
  questions,
  Recognizer,
  setUpMic,
} = await import("../test-support/mic-fixture.tsx");

type Browser = import("../test-support/mic-fixture.tsx").Browser;
type MicProblem = import("../mic-permission.ts").MicProblem;

setUpMic();

// --- the browser's mic elsewhere, and what the member reads -----------------

it("elsewhere the recognizer asks, and the line follows the site's setting", async () => {
  const cases: Array<[Omit<Browser, "vendor">, MicProblem]> = [
    [{ permission: "prompt" }, "refused"],
    [{ permission: "none" }, "refused"],
    [{ permission: "denied" }, "blockedInTab"],
    [{ permission: "denied", displayMode: "standalone" }, "blocked"],
    [{ permission: "denied", framed: true }, "blocked"],
  ];
  openIn({ vendor: GOOGLE });
  const view = render(page("browser"));
  for (const [browser, problem] of cases) {
    openIn({ vendor: GOOGLE, ...browser });
    Recognizer.all = [];
    press(view);
    // At the press, with no question of ours first.
    expect(Recognizer.all).toHaveLength(1);
    expect(questions).toHaveLength(0);
    await Recognizer.all[0].fail("not-allowed");
    expect([browser, problemOn(view)]).toEqual([browser, problem]);

    // Allowed in the settings since: the next press listens, with no reload.
    press(view);
    expect(problemOn(view)).toBeNull();
    Recognizer.all[1].allow();
    expect(listens(view)).toBe(true);
    press(view);
    expect(listens(view)).toBe(false);
  }
  view.unmount();
});

it("a browser with no speech service is blocked, whatever the mic's setting", async () => {
  openIn({ vendor: GOOGLE, permission: "prompt" });
  const view = render(page("browser"));
  press(view);
  await Recognizer.all[0].fail("service-not-allowed");
  expect(problemOn(view)).toBe("blocked");
  view.unmount();
});

it("what an earlier press left behind does not touch the next one, on either mic", async () => {
  for (const mic of ["browser", "openai"] as const) {
    let answer: (status: { state: string }) => void = () => {};
    openIn({
      vendor: GOOGLE,
      query: () => new Promise((resolve) => (answer = resolve)),
    });
    Recognizer.all = [];
    questions.length = 0;
    const view = render(page(mic));
    press(view);
    if (mic === "browser") Recognizer.all[0].error("not-allowed");
    else await question(1).refuse("NotAllowedError");
    const late = answer;
    press(view);
    if (mic === "browser") Recognizer.all[0].end();
    else await question(2).allow();
    late({ state: "denied" });
    await settle();
    expect([mic, problemOn(view), listens(view)]).toEqual([mic, null, true]);
    view.unmount();
  }
});

// --- the recorded mic -------------------------------------------------------

it("the recorded mic names each failure, and the next press asks again", async () => {
  const cases: Array<[string, Browser, MicProblem]> = [
    ["NotAllowedError", { vendor: APPLE, permission: "denied" }, "refused"],
    ["NotAllowedError", { vendor: GOOGLE }, "refused"],
    [
      "NotAllowedError",
      { vendor: GOOGLE, permission: "denied" },
      "blockedInTab",
    ],
    ["SecurityError", { vendor: GOOGLE, permission: "denied" }, "blockedInTab"],
    ["NotFoundError", { vendor: GOOGLE, permission: "denied" }, "noMicrophone"],
    // Another program holds the microphone.
    ["NotReadableError", { vendor: GOOGLE, permission: "denied" }, "failed"],
  ];
  openIn({ vendor: GOOGLE });
  const view = render(page("openai"));
  for (const [error, browser, problem] of cases) {
    openIn(browser);
    questions.length = 0;
    press(view);
    expect(questions).toHaveLength(1);
    await question(1).refuse(error);
    expect([error, browser, problemOn(view)]).toEqual([
      error,
      browser,
      problem,
    ]);
  }
  press(view);
  await question(2).allow();
  expect(listens(view)).toBe(true);
  view.unmount();
});

it("a recorder that cannot start releases the mic, and the next press records", async () => {
  openIn({ vendor: GOOGLE });
  let broken = true;
  class Recorder extends FakeRecorder {
    override start() {
      if (broken) throw new Error("x");
      super.start();
    }
  }
  stubGlobal("MediaRecorder", Recorder);
  const view = render(page("openai"));
  press(view);
  await question(1).allow();
  expect(question(1).released).toBe(true);
  expect(problemOn(view)).toBe("failed");
  expect(listens(view)).toBe(false);

  broken = false;
  press(view);
  await question(2).allow();
  expect(listens(view)).toBe(true);
  expect(question(2).released).toBe(false);
  view.unmount();
});

it("a missing key wins over a refusal whose line is still on its way", async () => {
  let answer: (status: { state: string }) => void = () => {};
  openIn({
    vendor: GOOGLE,
    query: () => new Promise((resolve) => (answer = resolve)),
  });
  const noKey = heldStatus(openAIKey(null));
  voice.statusReplies.push(noKey.reply);
  const view = render(page("openai"));
  press(view);
  await question(1).refuse("NotAllowedError");
  noKey.release();
  await settle();
  const aboutTheKey = problemOn(view);
  expect(view.getByRole("alert").querySelector("a, button")).not.toBeNull();
  answer({ state: "denied" });
  await settle();
  expect(problemOn(view)).toBe(aboutTheKey);
  view.unmount();
});
