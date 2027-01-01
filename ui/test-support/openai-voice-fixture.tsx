// The recorded mic (OpenAI or Google) through LogView, for DOM tests (tasks
// 4481e64b, 69a9b325, 29f0c0b1):
// a fake MediaRecorder and getUserMedia, GET /api/voice and
// POST /api/voice/transcribe answered from queues, and a live store so the
// draft the mic writes reaches the textarea. It imports ui/store.tsx, which
// touches the window at module scope, so a test loads it with
// `await import(...)` after setUpDomTestFile(), never statically.

import { afterAll, afterEach, beforeEach } from "bun:test";
import { act } from "@testing-library/react";
import { createElement, useEffect, useReducer, type Dispatch } from "react";
import { LogView } from "../log-view/LogView.tsx";
import {
  asMember,
  selfUserRecord,
  stateWithSelfUser,
  withOfficeVoice,
} from "./language-fixture.tsx";
import { stubGlobal } from "./dom.ts";
import { StateCtx, DispatchCtx, reducer } from "../store.tsx";
import { LanguageProvider } from "../i18n.tsx";
import { setApiShim } from "../api.ts";
import { resetBetweenTestFiles } from "../test-file-resets.ts";

type AgentInfo = import("../../shared/types.ts").AgentInfo;
type VoiceInput = import("../../shared/voice.ts").VoiceInput;
type VoiceProvider = import("../../shared/voice.ts").VoiceProvider;
type VoiceChoice = import("../../shared/voice.ts").VoiceChoice;

const agent = {
  id: "voice-agent",
  name: "Worker",
  desk: 0,
  roomId: "r1",
  cwd: "/tmp",
  state: "idle",
  agentType: "claude",
  modelFamily: "opus",
  topic: null,
  userId: "u1",
  username: "Tester",
  queue: [],
  pendingPrompt: null,
  contextUsage: null,
  capabilities: {},
  outfit: {
    color: "#4A90D9",
    hair: "#222",
    hairStyle: "short",
    skin: "#FFD5B8",
    beard: "none",
    accessory: "none",
    hat: "none",
  },
} as unknown as AgentInfo;

// --- browser stand-ins ------------------------------------------------------

export class CountingRecognition {
  static constructed = 0;
  continuous = false;
  interimResults = false;
  lang = "";
  onresult = null;
  onend = null;
  onerror = null;
  constructor() {
    CountingRecognition.constructed++;
  }
  start() {}
  stop() {}
  abort() {}
}

const stream = {
  getTracks: () => [
    {
      stop() {
        voice.tracksStopped++;
      },
    },
  ],
  getAudioTracks() {
    return this.getTracks();
  },
};

export class FakeRecorder extends EventTarget {
  static supported: string[] = ["audio/webm"];
  static instances: FakeRecorder[] = [];
  static isTypeSupported(type: string): boolean {
    return FakeRecorder.supported.some((s) => type.startsWith(s));
  }
  state: "inactive" | "recording" = "inactive";
  mimeType: string;
  ondataavailable: ((e: Event) => void) | null = null;
  onstop: ((e: Event) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  // Each recording has its own bytes, so a test can tell clips apart.
  bytes: Uint8Array<ArrayBuffer>;
  constructor(_stream: unknown, opts?: { mimeType?: string }) {
    super();
    this.mimeType = opts?.mimeType ?? "";
    FakeRecorder.instances.push(this);
    this.bytes = new Uint8Array([FakeRecorder.instances.length, 7, 7, 7]);
  }
  start() {
    this.state = "recording";
  }
  requestData() {
    this.emitData();
  }
  stop() {
    if (this.state === "inactive") return;
    this.state = "inactive";
    queueMicrotask(() => {
      this.emitData();
      this.dispatchEvent(new Event("stop"));
    });
  }
  private emitData() {
    const event = new Event("dataavailable");
    Object.defineProperty(event, "data", {
      value: new Blob([this.bytes], { type: this.mimeType || "audio/webm" }),
    });
    // dispatchEvent alone: happy-dom, like a browser, also runs the on<type>
    // property during it.
    this.dispatchEvent(event);
  }
}

interface Upload {
  url: string;
  audio: File;
  provider: FormDataEntryValue | null;
  language: FormDataEntryValue | null;
  keywords: FormDataEntryValue[];
}

// What a test reads and sets. resetOpenAIVoice puts these defaults back.
function freshVoice() {
  return {
    tracksStopped: 0,
    micDenied: false,
    // When set, getUserMedia waits until the test calls voice.releaseMic().
    holdMic: false,
    releaseMic: (() => {}) as () => void,
    uploads: [] as Upload[],
    replies: [] as Array<() => Promise<Response>>,
    sent: [] as string[],
    // GET /api/voice answers, one per press; a usable member variable when none
    // is queued.
    statusReplies: [] as Array<() => Promise<Response>>,
    statusRequests: 0,
  };
}

export const voice = freshVoice();

const VOICE_KEY: Record<VoiceProvider, string> = {
  openai: "OPENAI_VOICE_API_KEY",
  google: "GEMINI_VOICE_API_KEY",
};
// GET /api/voice with a member variable for each of these providers only.
export const keysFor = (...providers: VoiceProvider[]) => {
  const of = (provider: VoiceProvider) =>
    providers.includes(provider)
      ? { source: "member_variable", name: VOICE_KEY[provider] }
      : null;
  return { keys: { openai: of("openai"), google: of("google") } };
};
// GET /api/voice with this OpenAI key (null: none), and no Google key.
export const openAIKey = (source: string | null, name = VOICE_KEY.openai) => ({
  keys: { openai: source && { source, name }, google: null },
});
export const usableKey = keysFor("openai", "google");
export const status = (body: object) => () =>
  Promise.resolve(Response.json(body));
export function heldStatus(body: object) {
  let release: () => void = () => {};
  const reply = () =>
    new Promise<Response>((resolve) => {
      release = () => resolve(Response.json(body));
    });
  return { reply, release: () => release() };
}

function nextStatus(): Promise<Response> {
  voice.statusRequests++;
  const reply = voice.statusReplies.shift();
  return reply ? reply() : Promise.resolve(Response.json(usableKey));
}

export const ok = (text: string) => () =>
  Promise.resolve(Response.json({ text }));
export const failure =
  (status: number, code: string, extra = {}) =>
  () =>
    Promise.resolve(
      Response.json({ error: { code, message: "x", ...extra } }, { status }),
    );

async function fakeFetch(input: unknown, init?: RequestInit) {
  const url = String(input instanceof Request ? input.url : input);
  if (/\/api\/voice(\?|$)/.test(url)) return nextStatus();
  if (!url.includes("/api/voice/transcribe")) {
    return Response.json({});
  }
  const form = init?.body as FormData;
  voice.uploads.push({
    url,
    audio: form.get("audio") as File,
    provider: form.get("provider"),
    language: form.get("language"),
    keywords: form.getAll("keywords"),
  });
  const reply = voice.replies.shift();
  if (!reply) throw new Error("no reply queued for the upload");
  return reply();
}

export const realSetTimeout = window.setTimeout;

export function installBrowser(opts: { speechRecognition: boolean }) {
  stubGlobal(
    "SpeechRecognition",
    opts.speechRecognition ? CountingRecognition : undefined,
  );
  stubGlobal("webkitSpeechRecognition", undefined);
  stubGlobal("MediaRecorder", FakeRecorder);
  stubGlobal("isSecureContext", true);
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: () => {
        const answer = () =>
          voice.micDenied
            ? Promise.reject(
                Object.assign(new Error("denied"), {
                  name: "NotAllowedError",
                }),
              )
            : Promise.resolve(stream);
        if (!voice.holdMic) return answer();
        return new Promise((resolve, reject) => {
          voice.releaseMic = () => {
            answer().then(resolve, reject);
          };
        });
      },
    },
  });
  stubGlobal("fetch", fakeFetch);
}

// Puts every stand-in back to its default. Bun loads this module once for
// all files in a process, so the DOM harness also runs it at the start of each
// file. A file that does not call setUpOpenAIVoice calls it in its own beforeEach.
export function resetOpenAIVoice(): void {
  Object.assign(voice, freshVoice());
  FakeRecorder.instances = [];
  FakeRecorder.supported = ["audio/webm"];
  CountingRecognition.constructed = 0;
}
resetBetweenTestFiles(resetOpenAIVoice);

// Resets the stand-ins before each test. The render harness gives the
// browser globals back after the file (stubGlobal). Call it once, in the test file's body.
export function setUpOpenAIVoice(): void {
  beforeEach(() => {
    resetOpenAIVoice();
    setApiShim(async (method, path, body) => {
      // As apiFetch on the network: a non-2xx throws, and a body that is not
      // JSON reads as undefined.
      if (method === "GET" && path === "/api/voice") {
        const res = await nextStatus();
        if (!res.ok) throw new Error(`status ${res.status}`);
        const text = await res.text();
        try {
          return JSON.parse(text) as unknown;
        } catch {
          return undefined;
        }
      }
      if (method === "POST" && path.endsWith("/messages")) {
        voice.sent.push((body as { text: string }).text);
      }
      return {};
    });
  });

  afterEach(() => {
    window.setTimeout = realSetTimeout;
  });

  afterAll(() => setApiShim(null));
}

// A live store (the real reducer), so the draft the mic writes reaches the
// textarea as it does in the app.
let liveDispatch: Dispatch<Parameters<typeof reducer>[1]> = () => {};
function LiveStore({
  initial,
  children,
}: {
  initial: import("../store.tsx").AppState;
  children?: import("react").ReactNode;
}) {
  const [state, dispatch] = useReducer(reducer, initial);
  useEffect(() => {
    liveDispatch = dispatch;
  }, [dispatch]);
  return createElement(
    StateCtx.Provider,
    { value: state },
    createElement(
      DispatchCtx.Provider,
      { value: dispatch },
      createElement(LanguageProvider, null, children),
    ),
  );
}

// `member` (asMember) signs in a member instead of the owner; with
// withOfficeVoice as its state, the office has a default.
export function page(
  voiceInput: VoiceInput | undefined,
  draft = "",
  member?: Partial<ReturnType<typeof asMember>>,
) {
  const self = { ...selfUserRecord(null), ...member?.record, voiceInput };
  const initial = stateWithSelfUser(null, {
    ...member?.state,
    agents: [agent],
    users: new Map([[self.name.toLowerCase(), self]]),
    rooms: [{ id: "r1", name: "Room", prompt: null, canCloseWhenEmpty: false }],
    connected: true,
    hasReceivedInitialState: true,
    drafts: new Map([[agent.id, draft]]),
  });
  return createElement(
    LiveStore,
    { initial },
    createElement(LogView, {
      agent,
      logs: [],
      onBack() {},
      onEditAgent() {},
    }),
  );
}

// The member picks another mic in Integrations > Voice, on this page or on
// another device: their record comes over the socket.
// undefined: they go back to the office default. They can pick a language too.
export async function pickMic(
  voiceInput: VoiceInput | undefined,
  language: Parameters<typeof selfUserRecord>[0] = null,
) {
  await act(async () =>
    liveDispatch({
      type: "user_self_updated",
      user: { ...selfUserRecord(language), voiceInput },
    }),
  );
}

// An owner changes the office's default, or a key comes or goes: the server
// sends session_context again.
export async function officeVoiceNow(officeVoice: VoiceChoice) {
  await act(async () =>
    liveDispatch({
      type: "session_context",
      context: withOfficeVoice(officeVoice).sessionContext!,
    }),
  );
}

// The mic that dictates, or that says why it cannot; never the button that sets
// dictation up (mic-setup.dom.test.tsx).
export function micButton(container: HTMLElement): HTMLButtonElement | null {
  const button = container.querySelector('svg rect[x="9"]')?.closest("button");
  return button instanceof HTMLButtonElement &&
    !button.hasAttribute("data-mic-setup")
    ? button
    : null;
}

export function draftOf(container: HTMLElement): string {
  return container.querySelector("textarea")!.value;
}

export async function settle() {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await new Promise((r) => realSetTimeout(r, 0));
    });
  }
}

export async function bytesOf(file: File): Promise<number[]> {
  return [...new Uint8Array(await file.arrayBuffer())];
}
