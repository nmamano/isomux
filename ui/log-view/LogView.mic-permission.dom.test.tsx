// The mic after the browser refuses it (task 609977b1), on both mics. WebKit's
// recognizer keeps a refusal until the page loads again, so there the question
// goes through getUserMedia, which asks at every press.

import { afterAll, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile, stubGlobal } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent, render } = await import("@testing-library/react");
const {
  draftOf,
  FakeRecorder,
  installBrowser,
  micButton,
  page,
  setUpOpenAIVoice,
  settle,
  heldStatus,
  openAIKey,
  voice,
} = await import("../test-support/openai-voice-fixture.tsx");
const { micProblemMessage } = await import("../mic-permission.ts");
const { translatorFor } = await import("../../shared/i18n/translate.ts");
const { IOS_UA } = await import("../test-support/ios-browsers.ts");
const { runTestFileResets } = await import("../test-file-resets.ts");

type MicProblem = import("../mic-permission.ts").MicProblem;

const APPLE = "Apple Computer, Inc.";
const GOOGLE = "Google Inc.";

// --- the browser -----------------------------------------------------------

// What happened, in order: a released microphone before the recognizer's start.
let steps: string[] = [];

class Recognizer {
  static all: Recognizer[] = [];
  continuous = false;
  interimResults = false;
  lang = "";
  onstart: (() => void) | null = null;
  onresult: ((event: SpeechRecognitionEvent) => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((event: SpeechRecognitionErrorEvent) => void) | null = null;
  start() {
    Recognizer.all.push(this);
    steps.push("recognizer started");
  }
  stop() {
    this.onend?.();
  }
  abort() {
    this.onend?.();
  }
  // The browser allowed the mic: only now does it listen.
  allow() {
    act(() => this.onstart?.());
  }
  end() {
    act(() => this.onend?.());
  }
  // The browser sends the error first, and the end after it.
  error(error: string) {
    act(() => this.onerror?.({ error } as SpeechRecognitionErrorEvent));
  }
  async fail(error: string) {
    this.error(error);
    this.end();
    await settle();
  }
  say(transcript: string) {
    act(() =>
      this.onresult?.({
        resultIndex: 0,
        results: [Object.assign([{ transcript }], { isFinal: true })],
      } as unknown as SpeechRecognitionEvent),
    );
  }
}

// One question by getUserMedia, answered by the test.
interface Question {
  released: boolean;
  allow(): Promise<void>;
  refuse(errorName: string): Promise<void>;
}
let questions: Question[] = [];
// The nth question; it fails when the page has not asked that often.
function question(nth: number): Question {
  expect(questions.length).toBeGreaterThanOrEqual(nth);
  return questions[nth - 1];
}

function getUserMedia(): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const question: Question = {
      released: false,
      async allow() {
        const track = {
          stop() {
            question.released = true;
            steps.push("mic released");
          },
        };
        resolve({ getTracks: () => [track], getAudioTracks: () => [track] });
        await settle();
      },
      async refuse(name) {
        reject(Object.assign(new Error("x"), { name }));
        await settle();
      },
    };
    questions.push(question);
  });
}

const realMatchMedia = window.matchMedia;
const realUserAgent = navigator.userAgent;

interface Browser {
  vendor: string;
  // The stored answer for the site; "none" is a browser that cannot say.
  permission?: "granted" | "prompt" | "denied" | "none";
  displayMode?: "browser" | "standalone";
  framed?: boolean;
  mediaDevices?: boolean;
  userAgent?: string;
  query?: () => Promise<{ state: string }>;
}

function openIn(browser: Browser) {
  const {
    permission = "prompt",
    displayMode = "browser",
    framed = false,
    mediaDevices = true,
  } = browser;
  installBrowser({ speechRecognition: true });
  stubGlobal("SpeechRecognition", Recognizer);
  const onNavigator = (name: string, value: unknown) =>
    Object.defineProperty(navigator, name, { configurable: true, value });
  onNavigator("vendor", browser.vendor);
  onNavigator("userAgent", browser.userAgent ?? realUserAgent);
  onNavigator("mediaDevices", mediaDevices ? { getUserMedia } : undefined);
  onNavigator("permissions", {
    query:
      browser.query ??
      (() =>
        permission === "none"
          ? Promise.reject(new TypeError("no such permission"))
          : Promise.resolve({ state: permission })),
  });
  stubGlobal("matchMedia", (query: string) =>
    query.includes("display-mode")
      ? {
          matches: query.includes(displayMode),
          media: query,
          addEventListener() {},
          removeEventListener() {},
        }
      : realMatchMedia.call(window, query),
  );
  const outer = framed ? {} : window;
  stubGlobal("top", outer);
  stubGlobal("parent", outer);
}

setUpOpenAIVoice();
beforeEach(() => {
  // A fresh page load: what the mic remembers for the page is gone.
  runTestFileResets();
  Recognizer.all = [];
  questions = [];
  steps = [];
});
afterAll(() => {
  for (const name of ["vendor", "userAgent", "mediaDevices", "permissions"])
    delete (navigator as unknown as Record<string, unknown>)[name];
});

// --- the page --------------------------------------------------------------

type View = ReturnType<typeof render>;

const press = (view: View) => fireEvent.click(micButton(view.container)!);
// By its color: happy-dom keeps an old background when the new one is a
// color-mix().
const listens = (view: View) =>
  micButton(view.container)!.style.color === "var(--red-text)";
const key = (type: "keyDown" | "keyUp") =>
  fireEvent[type](window, {
    code: "Space",
    key: " ",
    ctrlKey: type === "keyDown",
  });

// The problem the error line names; null with no line.
const PROBLEMS: MicProblem[] = [
  "refused",
  "blocked",
  "blockedInTab",
  "noMicrophone",
  "failed",
];
const EN = translatorFor("en");
function problemOn(view: View): MicProblem | string | null {
  const line = view.queryByRole("alert")?.textContent;
  if (line === undefined) return null;
  return PROBLEMS.find((p) => EN.t(micProblemMessage(p)) === line) ?? line;
}

// --- the browser's mic on WebKit -------------------------------------------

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
    questions = [];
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
    questions = [];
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

// --- our phone app ----------------------------------------------------------

it("our iPhone app has no mic of the browser's own: the app names who gets the sound, and that recognizer is Apple's", async () => {
  openIn({ vendor: APPLE, userAgent: IOS_UA.isomuxApp });
  const view = render(page("browser"));
  await settle();
  expect(micButton(view.container)).toBeNull();
  key("keyDown");
  key("keyUp");
  await settle();
  expect([questions.length, Recognizer.all.length]).toEqual([0, 0]);
  view.unmount();
});
