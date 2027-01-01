// The browser's side of the composer mic, for DOM tests (tasks 609977b1,
// 3f62cede): a recognizer and a getUserMedia that the test answers, and the
// page's mic button and error line. Load it with `await import(...)` after
// setUpDomTestFile(), as openai-voice-fixture.tsx says.

import { afterAll, beforeEach, expect, jest } from "bun:test";
import { act, fireEvent, type render } from "@testing-library/react";
import { translatorFor } from "../../shared/i18n/translate.ts";
import { micProblemMessage, type MicProblem } from "../mic-permission.ts";
import { runTestFileResets } from "../test-file-resets.ts";
import { stubGlobal } from "./dom.ts";
import {
  installBrowser,
  micButton,
  setUpOpenAIVoice,
  settle,
} from "./openai-voice-fixture.tsx";

export const APPLE = "Apple Computer, Inc.";
export const GOOGLE = "Google Inc.";

// --- the browser -----------------------------------------------------------

// What happened, in order: a released microphone before the recognizer's start.
export const steps: string[] = [];

export class Recognizer {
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

type Model = "unavailable" | "downloadable" | "downloading" | "available";
// A recognizer that can say what it has for a language, as Chrome's and
// Firefox's can.
export class AskableRecognizer extends Recognizer {
  // By locale: its answer for a server, and for a model on the device.
  static models: Record<string, readonly [Model, Model]> = {};
  // When set, an answer waits for it.
  static hold: Promise<void> | null = null;
  static async available(options: {
    langs: string[];
    processLocally: boolean;
  }): Promise<Model> {
    const model = AskableRecognizer.models[options.langs[0]];
    await AskableRecognizer.hold;
    return model?.[options.processLocally ? 1 : 0] ?? "unavailable";
  }
}

// One question by getUserMedia, answered by the test.
interface Question {
  released: boolean;
  allow(): Promise<void>;
  refuse(errorName: string): Promise<void>;
}
export const questions: Question[] = [];
// The nth question; it fails when the page has not asked that often.
export function question(nth: number): Question {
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

export interface Browser {
  vendor: string;
  // The stored answer for the site; "none" is a browser that cannot say.
  permission?: "granted" | "prompt" | "denied" | "none";
  displayMode?: "browser" | "standalone";
  framed?: boolean;
  mediaDevices?: boolean;
  userAgent?: string;
  query?: () => Promise<{ state: string }>;
  recognizer?: typeof Recognizer;
}

export function openIn(browser: Browser) {
  const {
    permission = "prompt",
    displayMode = "browser",
    framed = false,
    mediaDevices = true,
  } = browser;
  installBrowser({ speechRecognition: true });
  stubGlobal("SpeechRecognition", browser.recognizer ?? Recognizer);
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

// A fresh page load: what the mic remembers for the page is gone.
export function reload(): void {
  runTestFileResets();
  Recognizer.all = [];
  AskableRecognizer.models = {};
  AskableRecognizer.hold = null;
  questions.length = steps.length = 0;
}

export function setUpMic(): void {
  setUpOpenAIVoice();
  beforeEach(reload);
  afterAll(() => {
    for (const name of ["vendor", "userAgent", "mediaDevices", "permissions"])
      delete (navigator as unknown as Record<string, unknown>)[name];
  });
}

// --- the page --------------------------------------------------------------

type View = ReturnType<typeof render>;

export const press = (view: View) =>
  fireEvent.click(micButton(view.container)!);
// By its color: happy-dom keeps an old background when the new one is a
// color-mix().
export const listens = (view: View) =>
  micButton(view.container)!.style.color === "var(--red-text)";
export const key = (type: "keyDown" | "keyUp") =>
  fireEvent[type](window, {
    code: "Space",
    key: " ",
    ctrlKey: type === "keyDown",
  });

// The line that the mic has not started yet.
export const waits = (view: View) =>
  view
    .queryAllByRole("status")
    .some((line) => line.textContent === EN.t("logView.voice.waiting"));
// Moves the fake clock.
export const pass = (ms: number) =>
  act(async () => void jest.advanceTimersByTime(ms));

// The problem the error line names; null with no line.
const PROBLEMS: MicProblem[] = [
  "refused",
  "blocked",
  "blockedInTab",
  "noMicrophone",
  "failed",
];
const EN = translatorFor("en");
export function problemOn(view: View): MicProblem | string | null {
  const line = view.queryByRole("alert")?.textContent;
  if (line === undefined) return null;
  return PROBLEMS.find((p) => EN.t(micProblemMessage(p)) === line) ?? line;
}
