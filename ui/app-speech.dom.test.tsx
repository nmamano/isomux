// The phone's own voice on a page in our Android app (task 3f62cede), over a
// stand-in for the app: it reads when the test says so, and its answers have
// the id of the page's message, as Speech.java gives them.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { setUpDomTestFile } from "./test-support/dom.ts";
import { appShell } from "./test-support/app-shell.ts";

setUpDomTestFile();

const { act, fireEvent, render } = await import("@testing-library/react");
const { openAppChannel } = await import("./app-channel.ts");
const { openAppSpeech } = await import("./app-speech.ts");
const { SpeakButton } = await import("./components/SpeakButton.tsx");
const { createSpeaker } = await import("./voice-call/speaker.ts");
const { runTestFileResets } = await import("./test-file-resets.ts");
const { onLanguage, selfUserRecord } =
  await import("./test-support/language-fixture.tsx");

// What Android's TextToSpeech takes at once.
const MOST_CHARACTERS = 4_000;
const VOICES = [
  { name: "es-es-x-eea-local", lang: "es-ES" },
  { name: "en-gb-x-rjs-local", lang: "en-GB" },
  { name: "en-us-x-sfg-local", lang: "en-US" },
  { name: "en-us-x-tpf-local", lang: "en-US", default: true },
];

interface Speak {
  type: "speak";
  id: number;
  parts: string[];
  lang: string;
  voice?: string;
}

function phone() {
  const shell = appShell(["speak"]);
  const of = (type: string) =>
    shell.messages.filter((message) => message.type === type);
  return {
    hello: (...takes: string[]) =>
      shell.say({ type: "hello", phone: "android", takes }),
    voices: (voices: object[] = VOICES) =>
      shell.say({ type: "voices", voices }),
    get given() {
      return of("speak") as unknown as Speak[];
    },
    get stops() {
      return of("speak-stop").length;
    },
    says: (state: "start" | "end" | "error", id: number) =>
      shell.say({ type: "speak", id, state }),
  };
}

function open() {
  const app = phone();
  openAppSpeech();
  openAppChannel();
  return app;
}

const settle = () => new Promise<void>((done) => setImmediate(done));

// What the texts of one test heard, in order.
let heard: string[] = [];
function speak(text: string, voice?: SpeechSynthesisVoice) {
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = "en-US";
  if (voice) utterance.voice = voice;
  for (const type of ["start", "end", "error"] as const)
    utterance[`on${type}`] = () => void heard.push(`${type} ${text}`);
  speechSynthesis.speak(utterance);
}

beforeEach(() => {
  runTestFileResets();
  heard = [];
});
afterEach(() => {
  delete window.isomuxApp;
  runTestFileResets();
  for (const name of ["speechSynthesis", "SpeechSynthesisUtterance"])
    Reflect.deleteProperty(globalThis, name);
});

describe("the voice that a page gets", () => {
  it("reads one text after the other, in parts that Android takes", () => {
    const app = open();
    app.voices();
    // An emoji is 2 of Android's characters.
    const long = `${"One two three. ".repeat(600)}${"🙂".repeat(3_000)}`;
    speak(long, speechSynthesis.getVoices()[1]);
    speak("Then this.");
    expect(app.given).toHaveLength(1);
    const [first] = app.given;
    expect([first.lang, first.voice]).toEqual(["en-US", "en-gb-x-rjs-local"]);
    for (const part of first.parts)
      expect(part.length).toBeLessThanOrEqual(MOST_CHARACTERS);
    expect(first.parts.join("").replaceAll(" ", "")).toBe(
      long.replaceAll(" ", ""),
    );

    app.says("start", first.id);
    app.says("end", first.id);
    expect(app.given).toHaveLength(2);
    const [, second] = app.given;
    expect([second.parts, second.voice]).toEqual([["Then this."], undefined]);
    app.says("start", second.id);
    app.says("end", second.id);
    expect(heard).toEqual([
      `start ${long}`,
      `end ${long}`,
      "start Then this.",
      "end Then this.",
    ]);
    expect(app.stops).toBe(0);
  });

  // A call starts with an empty text, inside the tap.
  it("is over with an empty text at once, and the app hears nothing of it", async () => {
    const app = open();
    speak("");
    speak("Good morning.");
    expect(heard).toEqual([]);
    await settle();
    expect(heard).toEqual(["start ", "end "]);
    expect(app.given.map(({ parts }) => parts)).toEqual([["Good morning."]]);
  });

  it("stops each text that waits, and a late answer does not reach the next one", async () => {
    const app = open();
    // At the start of each call.
    speechSynthesis.cancel();
    expect(app.stops).toBe(0);
    speak("One.");
    speak("Two.");
    speechSynthesis.cancel();
    // As in a browser, the events come after cancel().
    expect([app.stops, heard]).toEqual([1, []]);
    speak("Three.");
    await settle();
    expect(heard).toEqual(["error One.", "error Two."]);
    const [one, three] = app.given;
    app.says("end", one.id);
    app.says("error", one.id);
    expect(heard).toHaveLength(2);
    app.says("start", three.id);
    expect(heard.at(-1)).toBe("start Three.");
  });

  it("gives the app no further text when the phone stops the sound", async () => {
    const app = open();
    speak("One.");
    speak("Two.");
    app.says("start", app.given[0].id);
    app.says("error", app.given[0].id);
    await settle();
    expect(heard).toEqual(["start One.", "error One.", "error Two."]);
    expect([app.given.length, app.stops]).toEqual([1, 0]);
    // The person's next tap.
    speak("Three.");
    expect(app.given).toHaveLength(2);
  });

  it("stops with its page", () => {
    const app = open();
    speak("One.");
    window.dispatchEvent(new Event("pagehide"));
    expect(app.stops).toBe(1);
  });

  it("leaves a web view its own", () => {
    const own = { getVoices: () => [] };
    Object.assign(globalThis, { speechSynthesis: own });
    const app = open();
    app.voices();
    expect(speechSynthesis).toBe(own as unknown as SpeechSynthesis);
    app.hello();
    expect(speechSynthesis).toBe(own as unknown as SpeechSynthesis);
  });

  it("goes when the phone has no voice after all, and comes back with one", async () => {
    const app = open();
    app.voices();
    speak("One.");
    app.hello();
    expect(typeof speechSynthesis).toBe("undefined");
    await settle();
    expect(heard).toEqual(["error One."]);
    app.hello("speak");
    // The phone may have others now.
    expect(speechSynthesis.getVoices()).toEqual([]);
    app.voices();
    expect(speechSynthesis.getVoices()).toHaveLength(VOICES.length);
    speak("Two.");
    app.says("start", app.given.at(-1)!.id);
    expect(heard.at(-1)).toBe("start Two.");
  });
});

describe("the button under a reply", () => {
  function reply(language: "en" | "zh" | null = null) {
    const self = selfUserRecord(language);
    const { container } = render(
      onLanguage(
        language,
        <SpeakButton getText={() => "Good **morning**."} />,
        {
          users: new Map([[self.name.toLowerCase(), self]]),
        },
      ),
    );
    return () => container.querySelector("button");
  }

  // The app can start later than the page.
  it("comes with the app's hello, and reads in the phone's voice for the language", async () => {
    const app = phone();
    openAppSpeech();
    const button = reply("en");
    expect(button()).toBeNull();
    await act(async () => openAppChannel());
    await act(async () => app.voices());
    expect(button()!.disabled).toBe(false);
    const idle = button()!.getAttribute("aria-label");

    await act(async () => void fireEvent.click(button()!));
    const [first] = app.given;
    expect([first.parts, first.lang, first.voice]).toEqual([
      ["Good morning."],
      "en-US",
      "en-us-x-tpf-local",
    ]);
    const stop = button()!.getAttribute("aria-label");
    expect(stop).not.toBe(idle);

    // For example a phone call.
    await act(async () => app.says("error", first.id));
    expect(button()!.getAttribute("aria-label")).toBe(idle);

    await act(async () => void fireEvent.click(button()!));
    expect(button()!.getAttribute("aria-label")).toBe(stop);
    await act(async () => void fireEvent.click(button()!));
    expect(app.stops).toBe(1);
    expect(button()!.getAttribute("aria-label")).toBe(idle);
  });

  it("is off when the phone has no voice for the language, and goes with the last voice", async () => {
    const app = phone();
    openAppSpeech();
    const button = reply("zh");
    await act(async () => openAppChannel());
    await act(async () => app.voices());
    expect(button()!.disabled).toBe(true);
    await act(async () =>
      app.voices([...VOICES, { name: "cmn-cn-x-ccc-local", lang: "zh-CN" }]),
    );
    expect(button()!.disabled).toBe(false);
    await act(async () => app.hello());
    expect(button()).toBeNull();
  });
});

describe("a call that Google's voice leaves", () => {
  const TEXT = "You have milk. There are two eggs in the door! And bread.";

  function call() {
    let now = 1_000;
    const speaker = createSpeaker({
      audio: Object.assign(new EventTarget(), {
        state: "running",
      }) as unknown as AudioContext,
      now: () => now,
      fetch: () => Promise.reject(new TypeError("down")),
      speech: speechSynthesis,
      voice: () => "Puck",
      locale: () => "en-US",
    });
    speaker.prime();
    const ends: boolean[] = [];
    const reading = speaker.read(TEXT, {
      onBrowserVoice() {},
      onLoaded() {},
      onGap() {},
      onEnd: (whole) => void ends.push(whole),
    });
    return {
      ends,
      reading,
      async ticks(count: number) {
        for (let at = 0; at < count; at++) {
          now += 100;
          await settle();
          speaker.tick();
        }
      },
    };
  }

  it("goes on in the phone's voice, to the end of the text", async () => {
    const app = open();
    app.voices();
    const { ends, reading, ticks } = call();
    await ticks(3);
    for (let at = 0; at < 3; at++) {
      const { id, voice } = app.given[at];
      expect(voice).toBe("en-us-x-tpf-local");
      app.says("start", id);
      await ticks(3);
      expect(reading.sounding()).toBe(true);
      app.says("end", id);
      await ticks(2);
    }
    expect(app.given.flatMap(({ parts }) => parts).join(" ")).toBe(TEXT);
    expect(ends).toEqual([true]);
  });

  // The call holds the voice that the page had at its start.
  it("hears at once that the phone has no voice any more", async () => {
    const app = open();
    app.voices();
    const { ends, ticks } = call();
    await ticks(3);
    const [{ id }] = app.given;
    app.says("start", id);
    app.says("end", id);
    app.hello();
    await ticks(3);
    for (const { id: later } of app.given.slice(1)) app.says("error", later);
    await ticks(3);
    expect(ends).toEqual([false]);
  });
});
