// The composer mic on the office's default engine (task d1333d7b), through
// LogView: a member who has not picked an engine records for the office's, and
// a change of it under a running mic ends that mic with its words. What each
// engine does is LogView.voice-engines.dom.test.tsx.
import { expect, it } from "bun:test";
import { setUpDomTestFile, stubGlobal } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent, render } = await import("@testing-library/react");
const {
  FakeRecorder,
  draftOf,
  installBrowser,
  micButton,
  officeVoiceNow,
  ok,
  page,
  pickMic,
  setUpOpenAIVoice,
  settle,
  voice,
} = await import("../test-support/openai-voice-fixture.tsx");
const { withOfficeVoice } =
  await import("../test-support/language-fixture.tsx");

type View = ReturnType<typeof render>;

setUpOpenAIVoice();

async function clickMic(view: View) {
  fireEvent.click(micButton(view.container)!);
  await settle();
}
// One recording from start to its answer.
async function dictate(view: View, reply: () => Promise<Response>) {
  voice.replies.push(reply);
  await clickMic(view);
  expect(FakeRecorder.instances.at(-1)?.state).toBe("recording");
  await clickMic(view);
}

it("a member who has not picked gets the office's engine, and one who picked the browser keeps it", async () => {
  // No recognizer: only a recorded engine gives a mic.
  installBrowser({ speechRecognition: false });
  const office = { state: withOfficeVoice({ voiceInput: "google" }) };
  const follows = render(page(undefined, "", office));
  await dictate(follows, ok("spoken"));
  expect(voice.uploads.map((u) => u.provider)).toEqual(["google"]);
  expect(draftOf(follows.container)).toBe("spoken");
  // The office's default goes, and the browser has no mic here.
  await officeVoiceNow({});
  expect(micButton(follows.container) === null).toBe(true);
  follows.unmount();

  const picked = render(page("browser", "", office));
  expect(micButton(picked.container) === null).toBe(true);
  // They go back to the default: their record comes with no pick.
  await pickMic(undefined);
  expect(micButton(picked.container) !== null).toBe(true);
  picked.unmount();
});

// One change by an owner reaches a member in the middle of a sentence. The
// recognizer cannot stay on behind a button that now stands for a recorder.
it("the browser's mic stops with its words when the office's engine takes over, and the next press records", async () => {
  installBrowser({ speechRecognition: true });
  type Results = (event: { resultIndex: number; results: unknown[] }) => void;
  class Recognizer {
    static all: Recognizer[] = [];
    onresult: Results | null = null;
    onend: (() => void) | null = null;
    onerror = null;
    on = false;
    constructor() {
      Recognizer.all.push(this);
    }
    start() {
      this.on = true;
    }
    say(transcript: string) {
      const result = Object.assign([{ transcript }], { isFinal: true });
      this.onresult?.({ resultIndex: 0, results: [result] });
    }
    // As a browser does: the pending words come after stop(), then the end.
    stop() {
      if (!this.on) return;
      this.on = false;
      queueMicrotask(() => {
        this.say("last words");
        this.onend?.();
      });
    }
    abort() {
      this.on = false;
      queueMicrotask(() => this.onend?.());
    }
  }
  stubGlobal("SpeechRecognition", Recognizer);
  const view = render(page(undefined));
  const idle = micButton(view.container)!.outerHTML;
  await clickMic(view);
  expect(Recognizer.all.map((r) => r.on)).toEqual([true]);
  // Enabling condition: a running mic does not look like an idle one.
  expect(micButton(view.container)!.outerHTML).not.toBe(idle);
  await act(async () => Recognizer.all[0].say("first words"));

  await officeVoiceNow({ voiceInput: "google" });
  await settle();
  expect(Recognizer.all.map((r) => r.on)).toEqual([false]);
  const draft = draftOf(view.container);
  expect([draft.includes("first words"), draft.includes("last words")]).toEqual(
    [true, true],
  );
  expect(FakeRecorder.instances).toHaveLength(0);

  await dictate(view, ok("then this"));
  expect(voice.uploads.map((u) => u.provider)).toEqual(["google"]);
  expect(draftOf(view.container)).toBe(`${draft} then this`);
  expect(Recognizer.all).toHaveLength(1);
  view.unmount();
});
