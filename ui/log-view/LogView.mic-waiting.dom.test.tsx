// The browser's mic between the press and the recognizer's start (task
// 23c85c8c). Firefox asks the person there, downloads a model and asks again,
// and sends no event meanwhile. And what the page shows when the recognizer has
// no model for the member's language.

import { expect, it, jest } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { fireEvent, render } = await import("@testing-library/react");
const { draftOf, micButton, page, pickMic, settle } =
  await import("../test-support/openai-voice-fixture.tsx");
const {
  APPLE,
  AskableRecognizer,
  GOOGLE,
  key,
  listens,
  openIn,
  pass,
  press,
  problemOn,
  question,
  Recognizer,
  setUpMic,
  waits,
} = await import("../test-support/mic-fixture.tsx");
const { translatorFor } = await import("../../shared/i18n/translate.ts");

type Browser = import("../test-support/mic-fixture.tsx").Browser;
type Mic = InstanceType<typeof Recognizer>;
type View = ReturnType<typeof render>;

const EN = translatorFor("en");
const NO_WORDS = EN.t("logView.voice.noWords");
const LANGUAGE = EN.t("logView.voice.language");
const NEEDS_DOWNLOAD = EN.t("logView.voice.needsDownload");
const NETWORK = EN.t("logView.voice.network");

setUpMic();

const HOLD = "the end of push-to-talk";
const begin = (view: View, how: string) =>
  how === HOLD ? key("keyDown") : press(view);

// --- the wait ----------------------------------------------------------------

it("a mic that has not started a second after the press says that it waits, until it starts, ends or is stopped", async () => {
  jest.useFakeTimers();
  const ends: [
    string,
    (view: View, mic: Mic) => unknown,
    { on: boolean; line: string | null },
  ][] = [
    ["it starts", (_, mic) => mic.allow(), { on: true, line: null }],
    [
      "a failure",
      (_, mic) => mic.fail("network"),
      { on: false, line: NETWORK },
    ],
    ["an end", (_, mic) => mic.end(), { on: false, line: NO_WORDS }],
    // It never listened, so it says nothing of words.
    ["a press", press, { on: false, line: null }],
    [HOLD, () => key("keyUp"), { on: false, line: null }],
    // Last, for the word that it leaves.
    ["a word", (_, mic) => mic.say("hello"), { on: true, line: null }],
  ];
  openIn({ vendor: GOOGLE });
  const view = render(page("browser"));
  for (const [how, end, after] of ends) {
    Recognizer.all = [];
    begin(view, how);
    const seen = () => ({
      on: listens(view),
      waits: waits(view),
      line: problemOn(view),
    });
    await pass(900);
    expect([how, seen()]).toEqual([
      how,
      { on: true, waits: false, line: null },
    ]);
    await pass(200);
    expect([how, seen()]).toEqual([how, { on: true, waits: true, line: null }]);
    await pass(10_000);
    await end(view, Recognizer.all[0]);
    await pass(5000);
    expect([how, seen()]).toEqual([how, { ...after, waits: false }]);
    if (after.on) press(view);
  }
  view.unmount();
});

it("WebKit: the wait counts from the press, through our own question", async () => {
  jest.useFakeTimers();
  openIn({ vendor: APPLE });
  const view = render(page("browser"));
  press(view);
  await pass(1100);
  expect([waits(view), listens(view)]).toEqual([true, false]);
  await question(1).refuse("NotAllowedError");
  expect([waits(view), problemOn(view)]).toEqual([false, "refused"]);

  press(view);
  await pass(900);
  await question(2).allow();
  expect([waits(view), listens(view)]).toEqual([false, true]);
  await pass(200);
  expect(waits(view)).toBe(true);
  Recognizer.all[0].allow();
  expect([waits(view), listens(view)]).toEqual([false, true]);
  view.unmount();
});

it("a stop before the start turns the mic off with no end from the recognizer, and a late start does not turn it on", async () => {
  openIn({ vendor: GOOGLE });
  const view = render(page("browser"));
  for (const [how, stop] of [
    ["a press", () => press(view)],
    [HOLD, () => key("keyUp")],
  ] as const) {
    Recognizer.all = [];
    begin(view, how);
    const [mic] = Recognizer.all;
    let aborts = 0;
    mic.stop = () => {};
    mic.abort = () => void aborts++;
    stop();
    expect([how, listens(view), aborts]).toEqual([how, false, 1]);
    // The person answers the browser's question late: nothing listens behind a
    // button that is off.
    mic.allow();
    expect([how, listens(view), aborts]).toEqual([how, false, 2]);

    press(view);
    expect(Recognizer.all).toHaveLength(2);
    // Neither does the old one end the new one.
    mic.end();
    Recognizer.all[1].allow();
    expect([how, listens(view), problemOn(view)]).toEqual([how, true, null]);
    press(view);
  }
  view.unmount();
});

it("words typed before the mic starts stay", () => {
  openIn({ vendor: GOOGLE });
  const view = render(page("browser"));
  press(view);
  fireEvent.change(view.container.querySelector("textarea")!, {
    target: { value: "typed" },
  });
  Recognizer.all[0].allow();
  Recognizer.all[0].say("spoken");
  expect(draftOf(view.container)).toBe("typed spoken");
  view.unmount();
});

// The release of Ctrl+Space ends a hold, and only a hold.
it("a space in the text, and Space on the mic button, are no end of push-to-talk", () => {
  openIn({ vendor: GOOGLE });
  const view = render(page("browser"));
  const space = (target: Element) => {
    fireEvent.keyDown(target, { code: "Space", key: " " });
    fireEvent.keyUp(target, { code: "Space", key: " " });
  };
  press(view);
  space(view.container.querySelector("textarea")!);
  expect(listens(view)).toBe(true);

  // A browser clicks the focused button after the release.
  space(micButton(view.container)!);
  press(view);
  expect(listens(view)).toBe(false);
  expect(Recognizer.all).toHaveLength(1);

  // A hold ends at the release of Space, with Ctrl up or down.
  key("keyDown");
  Recognizer.all[1].allow();
  expect(listens(view)).toBe(true);
  key("keyUp");
  expect(listens(view)).toBe(false);
  // It is over: the next space is one of the text again.
  press(view);
  space(view.container.querySelector("textarea")!);
  expect(listens(view)).toBe(true);
  view.unmount();
});

// --- what the recognizer has for a language ------------------------------------

const FIREFOX = { vendor: "", recognizer: AskableRecognizer };
const CHROME = ["available", "downloadable"] as const;
const FRESH = ["unavailable", "downloadable"] as const;
const FETCHED = ["unavailable", "available"] as const;

it("a refused or cancelled download has its own line, and a blocked mic keeps its own", async () => {
  const view = render(page("browser"));
  for (const [models, permission, error, line] of [
    [FRESH, "prompt", "not-allowed", NEEDS_DOWNLOAD],
    [FRESH, "prompt", "network", NEEDS_DOWNLOAD],
    // Then a next press brings no mic.
    [FRESH, "denied", "not-allowed", "blockedInTab"],
    [FETCHED, "prompt", "not-allowed", "refused"],
    [FETCHED, "prompt", "network", NETWORK],
    [CHROME, "prompt", "not-allowed", "refused"],
    [CHROME, "prompt", "network", NETWORK],
  ] as const) {
    AskableRecognizer.models = { "en-US": models };
    openIn({ ...FIREFOX, permission });
    view.rerender(page("browser"));
    await settle();
    Recognizer.all = [];
    press(view);
    await Recognizer.all[0].fail(error);
    expect([models, permission, error, problemOn(view)]).toEqual([
      models,
      permission,
      error,
      line,
    ]);
  }

  // An answer that comes after the next press belongs to the old one.
  AskableRecognizer.models = { "en-US": FRESH };
  for (const error of ["network", "not-allowed"]) {
    let answer = () => {};
    AskableRecognizer.hold = new Promise((resolve) => (answer = resolve));
    Recognizer.all = [];
    press(view);
    await Recognizer.all[0].fail(error);
    press(view);
    answer();
    await settle();
    expect([error, problemOn(view), listens(view)]).toEqual([
      error,
      null,
      true,
    ]);
    press(view);
  }
  view.unmount();
});

it("a failure inside the start, with no end after it, leaves the mic off and ready", async () => {
  let broken = true;
  const inStart = (Base: typeof Recognizer) =>
    class extends Base {
      override start() {
        super.start();
        if (broken)
          this.onerror?.({
            error: "service-not-allowed",
          } as SpeechRecognitionErrorEvent);
      }
    };
  openIn({ vendor: GOOGLE, recognizer: inStart(Recognizer) });
  const view = render(page("browser"));
  press(view);
  await settle();
  expect([listens(view), problemOn(view)]).toEqual([false, "blocked"]);
  broken = false;
  press(view);
  Recognizer.all[1].allow();
  expect([listens(view), problemOn(view)]).toEqual([true, null]);
  view.unmount();

  // Firefox, in a language that it does not have, pressed before its answer.
  broken = true;
  Recognizer.all = [];
  let answer = () => {};
  AskableRecognizer.hold = new Promise((resolve) => (answer = resolve));
  openIn({ ...FIREFOX, recognizer: inStart(AskableRecognizer) });
  const firefox = render(page("browser"));
  press(firefox);
  expect(Recognizer.all).toHaveLength(1);
  answer();
  await settle();
  expect(problemOn(firefox)).toBe(LANGUAGE);
  expect(micShown(firefox)).toBe("setup");
  firefox.unmount();
});

const micShown = (view: View) =>
  view.container.querySelector("button[data-mic-setup]")
    ? "setup"
    : micButton(view.container)
      ? "mic"
      : null;

it("the button follows what the recognizer has for the member's language", async () => {
  openIn(FIREFOX as Browser);
  AskableRecognizer.models = { "en-US": FETCHED, "es-ES": FRESH };
  const view = render(page("browser"));
  const seen = [];
  for (const language of ["en", "ca", "es"] as const) {
    await pickMic("browser", language);
    await settle();
    seen.push([language, micShown(view)]);
  }
  expect(seen).toEqual([
    ["en", "mic"],
    ["ca", "setup"],
    ["es", "mic"],
  ]);

  // A late answer about the language before counts for that one only.
  let answer = () => {};
  AskableRecognizer.hold = new Promise((resolve) => (answer = resolve));
  await pickMic("browser", "ca");
  // Until the answer, the mic is there.
  expect(micShown(view)).toBe("mic");
  AskableRecognizer.hold = null;
  await pickMic("browser", "en");
  answer();
  await settle();
  expect(micShown(view)).toBe("mic");
  view.unmount();
});

it("a mic that runs stops when the member changes to a language it does not have", async () => {
  openIn(FIREFOX as Browser);
  AskableRecognizer.models = { "en-US": FETCHED };
  const view = render(page("browser"));
  await settle();
  press(view);
  const [mic] = Recognizer.all;
  mic.allow();
  let stops = 0;
  // As a real one: the last words come after the stop.
  mic.stop = () => {
    stops++;
    mic.onresult?.({
      resultIndex: 0,
      results: [
        Object.assign([{ transcript: "last words" }], { isFinal: true }),
      ],
    } as unknown as SpeechRecognitionEvent);
    mic.onend?.();
  };
  await pickMic("browser", "ca");
  await settle();
  expect([stops, draftOf(view.container)]).toEqual([1, "last words"]);
  view.unmount();
});
