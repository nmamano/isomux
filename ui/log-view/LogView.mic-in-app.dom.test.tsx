// The composer mic in our phone app (task 3f62cede): it is the phone's own, and
// works from the app's hello that says "dictate". Without that hello the button
// opens Integrations > Voice: mic-setup.dom.test.tsx.

import { afterEach, expect, it, setSystemTime } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent, render } = await import("@testing-library/react");
const { draftOf, micButton, page, settle } =
  await import("../test-support/openai-voice-fixture.tsx");
const {
  APPLE,
  GOOGLE,
  key,
  listens,
  openIn,
  press,
  problemOn,
  question,
  questions,
  Recognizer,
  reload,
  setUpMic,
  steps,
} = await import("../test-support/mic-fixture.tsx");
const { micProblemMessage } = await import("../mic-permission.ts");
const { translatorFor } = await import("../../shared/i18n/translate.ts");
const { ANDROID_ISOMUX_APP, IOS_UA } =
  await import("../test-support/ios-browsers.ts");
const { appShell } = await import("../test-support/app-shell.ts");
const { openAppChannel } = await import("../app-channel.ts");

const EN = translatorFor("en");

setUpMic();
afterEach(() => {
  delete window.isomuxApp;
});

const inApp = {
  iPhone: { vendor: APPLE, userAgent: IOS_UA.isomuxApp },
  Android: { vendor: GOOGLE, userAgent: ANDROID_ISOMUX_APP },
};
// The chat in our app, which said hello with these types.
function openInApp(phone: keyof typeof inApp, takes: string[]) {
  openIn(inApp[phone]);
  const shell = appShell(takes);
  openAppChannel();
  return { shell, view: render(page("browser")) };
}

it("our app has the phone's own mic from the hello that says so", async () => {
  for (const phone of ["iPhone", "Android"] as const) {
    reload();
    const { shell, view } = openInApp(phone, ["call", "share"]);
    await settle();
    expect([phone, micButton(view.container)]).toEqual([phone, null]);
    key("keyDown");
    key("keyUp");
    await settle();
    expect([questions.length, Recognizer.all.length]).toEqual([0, 0]);

    act(() => shell.say({ type: "hello", phone, takes: ["dictate"] }));
    press(view);
    // On the iPhone the app's own question, which says who gets the sound, comes
    // before the recognizer, whose start makes iOS ask.
    if (phone === "iPhone") await question(1).allow();
    expect([phone, ...steps]).toEqual([
      phone,
      ...(phone === "iPhone" ? ["mic released"] : []),
      "recognizer started",
    ]);
    Recognizer.all[0].allow();
    Recognizer.all[0].say("hello");
    expect(draftOf(view.container)).toBe("hello");
    view.unmount();
    delete window.isomuxApp;
  }
});

it("our app names the phone's settings, not the browser's, and a language without a recognizer has its own line everywhere", async () => {
  const LANGUAGE = EN.t("logView.voice.language");
  const PHONE = EN.t("logView.voice.phoneRecognizer");
  const REFUSED = EN.t(micProblemMessage("refusedInApp"));
  for (const [phone, lines] of [
    ["iPhone", [REFUSED, PHONE, LANGUAGE]],
    [null, ["refused", "blocked", LANGUAGE]],
  ] as const) {
    if (phone === null) openIn({ vendor: GOOGLE });
    const view =
      phone === null
        ? render(page("browser"))
        : openInApp(phone, ["dictate"]).view;
    const seen: unknown[] = [];
    for (const error of [
      "not-allowed",
      "service-not-allowed",
      "language-not-supported",
    ]) {
      Recognizer.all = [];
      questions.length = 0;
      press(view);
      if (phone === "iPhone") await question(1).allow();
      await Recognizer.all[0].fail(error);
      seen.push(problemOn(view));
    }
    expect([phone, seen]).toEqual([phone, [...lines]]);
    view.unmount();
    delete window.isomuxApp;
    reload();
  }
});

// The person leaves the page and comes back.
function show(visible: boolean) {
  Object.defineProperty(document, "hidden", {
    configurable: true,
    value: !visible,
  });
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
}
const seenAgain = () =>
  delete (document as unknown as Record<string, unknown>).hidden;
// The chat would keep its words, and one with words has no mic button.
function close(view: ReturnType<typeof render>) {
  fireEvent.change(view.container.querySelector("textarea")!, {
    target: { value: "" },
  });
  view.unmount();
}

it("our app stops the phone's mic when the page goes out of sight, and keeps the words; a browser's tab goes on", async () => {
  try {
    for (const phone of ["Android", null] as const) {
      Recognizer.all = [];
      if (phone === null) openIn({ vendor: GOOGLE });
      const view =
        phone === null
          ? render(page("browser"))
          : openInApp(phone, ["dictate"]).view;
      press(view);
      const [recognizer] = Recognizer.all;
      recognizer.allow();
      // As a real one: the last words come after the stop.
      recognizer.stop = () => {
        recognizer.say("last words");
        recognizer.end();
      };
      show(true);
      expect(listens(view)).toBe(true);
      show(false);
      expect([phone, listens(view), draftOf(view.container)]).toEqual(
        phone === null ? [phone, true, ""] : [phone, false, "last words"],
      );
      show(true);
      view.unmount();
      delete window.isomuxApp;
      reload();
    }
  } finally {
    seenAgain();
  }
});

it("our app stops a mic that has not started yet when the page goes out of sight", () => {
  try {
    const { view } = openInApp("Android", ["dictate"]);
    press(view);
    const [recognizer] = Recognizer.all;
    expect(listens(view)).toBe(true);
    let aborts = 0;
    recognizer.stop = () => {};
    recognizer.abort = () => void aborts++;
    show(false);
    expect([listens(view), aborts]).toEqual([false, 1]);
    close(view);
  } finally {
    seenAgain();
  }
});

it("a stop out of sight that never ends does not leave the mic on when the page is seen again", () => {
  try {
    const { view } = openInApp("Android", ["dictate"]);
    press(view);
    const [recognizer] = Recognizer.all;
    recognizer.allow();
    recognizer.say("hello");
    recognizer.stop = () => {};
    show(false);
    show(true);
    expect([listens(view), draftOf(view.container)]).toEqual([false, "hello"]);
    expect(problemOn(view)).toBeNull();
    close(view);
  } finally {
    seenAgain();
  }
});

// WebKit says "aborted" for each failure of Apple's recognizer.
it("a dictation that ends by itself with no word says so, in every browser", async () => {
  const NO_WORDS = EN.t("logView.voice.noWords");
  // A stop before the first word gives the same error.
  const stopsEarly = (mic: InstanceType<typeof Recognizer>) => () => {
    mic.error("aborted");
    mic.end();
  };
  type Dictation = {
    view: ReturnType<typeof openInApp>["view"];
    mic: InstanceType<typeof Recognizer>;
  };
  const ends: [string, (d: Dictation) => unknown, string | null][] = [
    ["a failure", ({ mic }) => mic.fail("aborted"), NO_WORDS],
    ["silence", ({ mic }) => mic.fail("no-speech"), NO_WORDS],
    ["an end alone", ({ mic }) => mic.end(), NO_WORDS],
    [
      "a result with no word in it",
      ({ mic }) => {
        mic.say(" ");
        return mic.fail("aborted");
      },
      NO_WORDS,
    ],
    [
      "a failure with its own line",
      ({ mic }) => mic.fail("network"),
      EN.t("logView.voice.network"),
    ],
  ];
  // Last, for the words that it leaves.
  const word: (typeof ends)[number] = [
    "a word",
    ({ mic }) => {
      mic.say("hello");
      return mic.fail("aborted");
    },
    null,
  ];
  const leaves: (typeof ends)[number] = [
    "the way out of the app",
    ({ mic }) => {
      mic.stop = stopsEarly(mic);
      show(false);
      show(true);
    },
    null,
  ];
  try {
    for (const phone of ["iPhone", null] as const) {
      if (phone === null) openIn({ vendor: GOOGLE });
      const view =
        phone === null
          ? render(page("browser"))
          : openInApp(phone, ["dictate"]).view;
      for (const [how, end, line] of [
        ...ends,
        ...(phone ? [leaves, word] : []),
      ]) {
        Recognizer.all = [];
        questions.length = 0;
        press(view);
        // The line of the one before goes.
        expect([phone, how, problemOn(view)]).toEqual([phone, how, null]);
        // The app asks once.
        await questions[0]?.allow();
        const [mic] = Recognizer.all;
        mic.allow();
        await end({ view, mic });
        await settle();
        const on = micButton(view.container) !== null && listens(view);
        expect([phone, how, on]).toEqual([phone, how, false]);
        expect([phone, how, problemOn(view)]).toEqual([phone, how, line]);
      }
      close(view);
      delete window.isomuxApp;
      reload();
    }
  } finally {
    seenAgain();
  }
});

// For a language that Apple hears on its servers, a failure comes only after the stop.
it("a dictation that the person stops after 5 seconds with no word says so, and one that the page stops does not", async () => {
  const NO_WORDS = EN.t("logView.voice.noWords");
  const HOLD = "the end of push-to-talk";
  type View = ReturnType<typeof openInApp>["view"];
  type Mic = InstanceType<typeof Recognizer>;
  // Each stops the mic after so many seconds, and the recognizer ends 2 seconds later.
  const stops: [
    string,
    number,
    (view: View, mic: Mic) => void,
    string | null,
  ][] = [
    // First, because only here the app asks, and that time does not count.
    ["a press", 4.9, press, null],
    ["a press", 5, press, NO_WORDS],
    [
      "two presses",
      5,
      (view) => {
        press(view);
        press(view);
      },
      NO_WORDS,
    ],
    [HOLD, 5, () => void key("keyUp"), NO_WORDS],
    [
      "the way out of the app",
      5,
      () => {
        show(false);
        show(true);
      },
      null,
    ],
    [
      "a press, and the words after it",
      5,
      (view, mic) => {
        press(view);
        mic.say("hello");
      },
      null,
    ],
  ];
  let now = Date.now();
  const pass = (seconds: number) =>
    setSystemTime(new Date((now += seconds * 1000)));
  try {
    const { view } = openInApp("iPhone", ["dictate"]);
    for (const [how, seconds, stop, line] of stops) {
      Recognizer.all = [];
      questions.length = 0;
      pass(0);
      if (how === HOLD) key("keyDown");
      else press(view);
      if (questions.length) {
        pass(10);
        await questions[0].allow();
      }
      const [mic] = Recognizer.all;
      // Nor does the time before the recognizer starts.
      pass(10);
      mic.allow();
      mic.stop = mic.abort = () => {};
      pass(seconds);
      stop(view, mic);
      pass(2);
      await mic.fail("aborted");
      expect([how, seconds, problemOn(view)]).toEqual([how, seconds, line]);
    }
    close(view);
  } finally {
    setSystemTime();
    seenAgain();
  }
});
