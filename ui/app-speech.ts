// The phone's own voice in our Android app (internal-docs/mobile-apps.md,
// section 7). Android's web view has no speechSynthesis, so here the page gets
// one under the browser's names: read aloud and a call use it as in a browser.
// A web view that has its own keeps it.

import {
  onShellHello,
  post,
  readAppMessage,
  shellTakesNow,
  type AppMessage,
} from "./app-channel.ts";
import { resetBetweenTestFiles } from "./test-file-resets.ts";
import { splitSpeechChunks } from "./voice-output.ts";

// Android takes 4,000 characters at once. A shorter part starts sooner.
const MAX_PART_WEIGHT = 1_000;

// What the page uses of a browser's utterance.
class AppUtterance {
  lang = "";
  voice: SpeechSynthesisVoice | null = null;
  volume = 1;
  onstart: ((event: Event) => void) | null = null;
  onend: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  constructor(public text = "") {}
}

// One text at a time goes to the app; the others wait here, as in a browser.
class AppSpeech extends EventTarget {
  private voices: SpeechSynthesisVoice[] = [];
  private queue: AppUtterance[] = [];
  // Of the first text in the queue.
  private id = 0;
  // Whether the app has it: an empty one stays here.
  private sent = false;

  // Empty also means that the app has not said them yet.
  getVoices(): SpeechSynthesisVoice[] {
    return this.voices;
  }

  takeVoices(voices: { name: string; lang: string; default?: boolean }[]) {
    this.voices = voices.map((voice) => ({
      name: voice.name,
      voiceURI: voice.name,
      lang: voice.lang,
      default: voice.default === true,
      localService: true,
    }));
    this.dispatchEvent(new Event("voiceschanged"));
  }

  speak(utterance: AppUtterance) {
    this.queue.push(utterance);
    if (this.queue.length === 1) this.sayFirst();
  }

  cancel() {
    if (this.queue.length === 0) return;
    if (this.sent) post({ type: "speak-stop" });
    this.drop();
  }

  take(id: unknown, state: unknown) {
    const [utterance] = this.queue;
    // Of a text that was canceled.
    if (!utterance || id !== this.id) return;
    switch (state) {
      case "start":
        utterance.onstart?.(new Event("start"));
        break;
      case "end":
        this.queue.shift();
        if (this.queue.length > 0) this.sayFirst();
        utterance.onend?.(new Event("end"));
        break;
      case "error":
        // Not only this text: the app stopped the sound, for example for a
        // phone call, and the next one must not start behind it.
        this.drop();
        break;
    }
  }

  private sayFirst() {
    const [{ text, lang, voice }] = this.queue;
    const id = ++this.id;
    const parts = splitSpeechChunks(text, MAX_PART_WEIGHT);
    this.sent = parts.length > 0;
    if (this.sent) {
      post({ type: "speak", id, parts, lang, voice: voice?.name });
      return;
    }
    // A call starts with an empty text, which makes no sound.
    queueMicrotask(() => {
      this.take(id, "start");
      this.take(id, "end");
    });
  }

  // As in a browser, the events come after the call that caused them.
  private drop() {
    for (const utterance of this.queue.splice(0))
      queueMicrotask(() => utterance.onerror?.(new Event("error")));
  }
}

// One for the life of the page: a call holds the one of its start, also when
// the app takes the voice away and gives it back.
const speech = new AppSpeech();
// Whether it stands under the browser's name.
let shown = false;

function set(name: string, value: unknown): void {
  Object.defineProperty(globalThis, name, {
    value,
    configurable: true,
    writable: true,
  });
}

function remove(): void {
  if (!shown) return;
  shown = false;
  speech.cancel();
  speech.takeVoices([]);
  // SpeechSynthesisUtterance stays, for that call.
  Reflect.deleteProperty(globalThis, "speechSynthesis");
}

function onHello(): void {
  // The phone has no voice that works without a network.
  if (!shellTakesNow("speak")) remove();
  else if (!shown && typeof speechSynthesis === "undefined") {
    shown = true;
    set("SpeechSynthesisUtterance", AppUtterance);
    set("speechSynthesis", speech);
  }
}

function onPageHide(): void {
  speech.cancel();
}

readAppMessage("voices", (message: AppMessage) => {
  // The app is ours: only what the page does with it needs a check.
  speech.takeVoices(message.voices as Parameters<AppSpeech["takeVoices"]>[0]);
});

readAppMessage("speak", ({ id, state }) => speech.take(id, state));

// Call once, before openAppChannel(), so that the buttons that hear the hello
// too find the voice.
export function openAppSpeech(): void {
  onShellHello(onHello);
  window.addEventListener("pagehide", onPageHide);
}

resetBetweenTestFiles(() => {
  remove();
  if (typeof window !== "undefined")
    window.removeEventListener("pagehide", onPageHide);
});
