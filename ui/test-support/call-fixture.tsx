// A call with an agent in the page (task d49f6630), for DOM tests: the real
// store, composer and call bar, over a fake Google. FakePeer is the browser's
// WebRTC connection, and google() sends an event of Google's down its data
// channel. The office reads a text out as READ_MS of sound. The clock is bun's fake one and moves only in pass(). A test loads
// this module with `await import(...)` after setUpDomTestFile().

import { afterAll, afterEach, beforeEach, expect, jest } from "bun:test";
import { act, fireEvent, render } from "@testing-library/react";
import { createElement, useEffect } from "react";
import { LogView } from "../log-view/LogView.tsx";
import { _resetOutboxForTests } from "../log-view/outbox.ts";
import { selfUserRecord } from "./language-fixture.tsx";
import { stubGlobal } from "./dom.ts";
import {
  FeaturesProvider,
  StoreProvider,
  initialState,
  useAppState,
  useDispatch,
} from "../store.tsx";
import { OfficeLinkOpener } from "../office-link.tsx";
import { PRODUCTION_FEATURES } from "../../shared/features.ts";
import { LanguageProvider } from "../i18n.tsx";
import { ApiError, setApiShim } from "../api.ts";
import {
  SPEECH_SAMPLE_RATE,
  type CallReportReq,
  type VoiceSpeakReq,
} from "../../shared/voice.ts";
import { connect, setShim, shimEmit } from "../ws.ts";
import { runTestFileResets } from "../test-file-resets.ts";
import { CallBar } from "../voice-call/CallBar.tsx";

type AgentInfo = import("../../shared/types.ts").AgentInfo;
type LogEntry = import("../../shared/types.ts").LogEntry;
type ServerMessage = import("../../shared/types.ts").ServerMessage;
type UserRecord = import("../../shared/types.ts").UserRecord;
type OfficeLink = import("../../shared/office-links.ts").OfficeLink;

export const AGENT_ID = "a-call";
export const AGENT_NAME = "Zanzibar";
export const OTHER_ID = "a-other";
const REPORT_URL = `/api/agents/${AGENT_ID}/call-report`;

function agentRecord(id: string, over: Partial<AgentInfo> = {}): AgentInfo {
  return {
    id,
    name: id === AGENT_ID ? AGENT_NAME : "Other",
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
    turnMemberIds: ["u1"],
    outfit: {
      color: "#4A90D9",
      hair: "#222",
      hairStyle: "short",
      skin: "#FFD5B8",
      beard: "none",
      accessory: "none",
      hat: "none",
    },
    ...over,
  } as unknown as AgentInfo;
}

// --- the browser ------------------------------------------------------------

class FakeTrack {
  kind = "audio";
  enabled = true;
  stopped = false;
  // The phone took it away for a while, or for good.
  muted = false;
  readyState = "live";
  constructor(readonly source: "member" | "voice") {}
  clone() {
    const copy = new FakeTrack(this.source);
    world.tracks.push(copy);
    return copy;
  }
  stop() {
    this.stopped = true;
    this.readyState = "ended";
  }
}

class FakeStream {
  constructor(private readonly tracks: FakeTrack[] = []) {}
  getTracks() {
    return this.tracks;
  }
  getAudioTracks() {
    return this.tracks;
  }
}

class FakeChannel extends EventTarget {
  binaryType = "blob";
  readyState = "connecting";
  sent: { event_type: string }[] = [];
  open() {
    this.readyState = "open";
    this.dispatchEvent(new Event("open"));
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
}

export class FakePeer extends EventTarget {
  iceGatheringState = "complete";
  connectionState = "new";
  localDescription: { type: string; sdp: string } | null = null;
  // The track that goes to Google.
  outgoing: FakeTrack | null = null;
  // Google sends its events on a channel that it opens itself, and takes text
  // only there. The page's own channel opens too, and leads nowhere.
  readonly events = new FakeChannel();
  private readonly own = new FakeChannel();
  constructor() {
    super();
    world.peers.push(this);
  }
  addTrack(track: FakeTrack) {
    this.outgoing = track;
  }
  createDataChannel() {
    return this.own;
  }
  async createOffer() {
    return { type: "offer", sdp: "v=0 offer" };
  }
  async setLocalDescription(description: { type: string; sdp: string }) {
    this.localDescription = description;
  }
  async setRemoteDescription({ sdp }: { sdp: string }) {
    // As Firefox: an address with no foundation is dropped, so nothing opens.
    if (!/^a=candidate:\S/m.test(sdp)) return;
    this.connectionState = "connected";
    const voice = new FakeStream([new FakeTrack("voice")]);
    this.dispatchEvent(Object.assign(new Event("track"), { streams: [voice] }));
    this.dispatchEvent(
      Object.assign(new Event("datachannel"), { channel: this.events }),
    );
    this.own.open();
    this.events.open();
  }
  close() {
    this.connectionState = "closed";
  }
}

class FakeAudio {
  srcObject: unknown = null;
  play() {
    world.elements.push(this.srcObject);
    return Promise.resolve();
  }
}

const node = () => ({
  connect<T>(next: T): T {
    return next;
  },
  disconnect() {},
});
const param = () => ({
  value: 0,
  setValueAtTime() {},
  linearRampToValueAtTime() {},
  exponentialRampToValueAtTime() {},
});

class FakeAudioContext {
  #state = "running";
  sampleRate = 48_000;
  destination = node();
  private readonly began = performance.now();
  // Its clock stands still while it does not run: since when, for how long in
  // all, and the last time, with the clock's time then.
  private stopped: number | null = null;
  private stood = 0;
  private last = { clock: -Infinity, ms: 0 };
  constructor() {
    world.audio.push(this);
  }
  get state() {
    return this.#state;
  }
  set state(next) {
    const now = performance.now();
    if (next !== "running") this.stopped ??= now;
    else if (this.stopped !== null) {
      const ms = now - this.stopped;
      this.last = { clock: this.currentTime * 1_000, ms };
      this.stood += ms;
      this.stopped = null;
    }
    this.#state = next;
  }
  get currentTime() {
    const now = this.stopped ?? performance.now();
    return (now - this.began - this.stood) / 1_000;
  }
  // When the sound of so long ago came in, on performance.now().
  heardAt(ago: number): number {
    const clock = this.currentTime * 1_000 - ago;
    const { last } = this;
    const stood = this.stood - (clock < last.clock ? last.ms : 0);
    return this.began + clock + stood;
  }
  async resume() {
    world.resumes++;
    if (this.state !== "running") throw new Error("not allowed now");
  }
  async suspend() {}
  async close() {
    this.state = "closed";
  }
  createBuffer(_channels: number, length: number, rate: number) {
    const samples = new Float32Array(length);
    return {
      duration: length / rate,
      copyToChannel: (from: Float32Array) => samples.set(from),
      getChannelData: () => samples,
    };
  }
  createBufferSource() {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const source = Object.assign(new EventTarget(), node(), {
      buffer: null as { duration: number } | null,
      onended: null as (() => void) | null,
      start: (when = 0, offset = 0) => {
        const wait = Math.max(0, when - this.currentTime);
        const lasts = source.buffer!.duration - offset;
        timer = setTimeout(end, (wait + lasts) * 1_000);
      },
      stop: () => {
        clearTimeout(timer);
        end();
      },
    });
    const end = () => {
      source.onended?.();
      source.dispatchEvent(new Event("ended"));
    };
    return source;
  }
  // The loudness that the test set for the member.
  createMediaStreamSource(stream: FakeStream) {
    const [track] = stream.getAudioTracks();
    return {
      ...node(),
      connect(analyser: { level: (at: number) => number }) {
        const mine = track.source === "member";
        analyser.level = (at) =>
          mine && track.enabled ? (world.loudAt?.(at) ?? world.loud) : 0;
      },
    };
  }
  createAnalyser() {
    const { sampleRate } = this;
    const heardAt = (ago: number) => this.heardAt(ago);
    return {
      fftSize: 0,
      level: (_at: number) => 0,
      // Millisecond by millisecond, the newest one last.
      getFloatTimeDomainData(samples: Float32Array) {
        const step = sampleRate / 1_000;
        for (let end = samples.length, ago = 0; end > 0; end -= step, ago++)
          samples.fill(this.level(heardAt(ago)), Math.max(0, end - step), end);
      },
    };
  }
  // The turn-end chime (ui/notification-sound.ts) and the call's own tone. What
  // starts together is one sound.
  private startedAt = -1;
  createOscillator() {
    return Object.assign(new EventTarget(), node(), {
      frequency: param(),
      type: "sine",
      start: (when = this.currentTime) => {
        if (when !== this.startedAt) world.chimes++;
        this.startedAt = when;
      },
      stop() {},
    });
  }
  createGain() {
    return { ...node(), gain: param() };
  }
}

// Google's answer: its addresses have no foundation.
const googleAnswer = () =>
  Response.json({
    answerSdp:
      "v=0\r\na=candidate: 1 udp 2113932031 192.0.2.7 3478 typ host\r\n",
  });

// How long the office's sound of a text lasts.
export const READ_MS = 1_000;
const readAloud = () =>
  new Response(new Uint8Array((SPEECH_SAMPLE_RATE * 2 * READ_MS) / 1_000));

/** GET /api/voice with this Google key, or with none; OpenAI always has one. */
export const googleKey = (key: { source: string; name?: string } | null) => ({
  keys: {
    openai: { source: "member_variable", name: "OPENAI_VOICE_API_KEY" },
    google: key && { name: "GEMINI_VOICE_API_KEY", ...key },
  },
});

interface Sent {
  text: string;
  clientMessageId: string;
  call?: boolean;
}

function freshWorld() {
  return {
    peers: [] as FakePeer[],
    tracks: [] as FakeTrack[],
    audio: [] as FakeAudioContext[],
    // How often the page asked for the sound to go on.
    resumes: 0,
    chimes: 0,
    // What an <audio> element played.
    elements: [] as unknown[],
    // RMS of the member's microphone, and when set, at each moment of
    // performance.now().
    loud: 0,
    loudAt: null as ((at: number) => number) | null,
    // How the page's intervals run. slow: once a second, behind the lock of a
    // phone. frozen: not at all.
    timers: "all" as "all" | "slow" | "frozen",
    // Null: the member allows the microphone.
    micError: null as string | null,
    // When set, the browser's question for the microphone is open until then.
    micAsks: null as Promise<void> | null,
    // How often the page asked for the microphone.
    micAsked: 0,
    // The answer of agents.call.
    answer: googleAnswer as () => Response | Promise<Response>,
    offers: [] as { url: string; body: unknown }[],
    // How many of them have no answer yet, and the page still waits.
    offersOpen: 0,
    // What agents.callReport got.
    reports: [] as CallReportReq[],
    // voice.speak: its answer, and what it was asked.
    read: readAloud as () => Response,
    readings: [] as VoiceSpeakReq[],
    sent: [] as Sent[],
    // How many of the next messages the office refuses.
    refuse: 0,
    aborts: 0,
    opened: [] as string[],
    // The answer of GET /api/voice.
    voiceStatus: async (): Promise<unknown> =>
      googleKey({ source: "member_variable" }),
    // The office pages that the chat opened.
    links: [] as OfficeLink[],
  };
}

export const world = freshWorld();

export const LOUD = 0.3;

const realImmediate = setImmediate;
async function settle() {
  for (let i = 0; i < 4; i++)
    await act(async () => {
      await new Promise<void>((resolve) => realImmediate(() => resolve()));
    });
}

// The clock goes on, in steps that the call's own timers keep up with.
export async function pass(ms: number, step = 100): Promise<void> {
  await act(async () => {
    for (let t = 0; t < ms; t += step) {
      jest.advanceTimersByTime(step);
      // Enough for a message to go, and for its answer to come.
      for (let i = 0; i < 20; i++) await Promise.resolve();
    }
  });
}

let realInterval = globalThis.setInterval;

/** Puts the stand-ins in the browser. Call it once, in the test file's body. */
export function setUpCalls(): void {
  stubGlobal("RTCPeerConnection", FakePeer);
  stubGlobal("MediaStream", FakeStream);
  stubGlobal("Audio", FakeAudio);
  // The composer's mic shows only where the browser can record.
  stubGlobal("MediaRecorder", { isTypeSupported: () => true });
  stubGlobal("AudioContext", FakeAudioContext);
  stubGlobal("isSecureContext", true);
  stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as unknown;
    if (url === "/api/voice/speak") {
      world.readings.push(body as VoiceSpeakReq);
      return world.read();
    }
    if (url === REPORT_URL) {
      world.reports.push(body as CallReportReq);
      return Response.json({});
    }
    world.offers.push({ url, body });
    world.offersOpen++;
    try {
      const gone = Promise.withResolvers<never>();
      const signal = init?.signal;
      signal?.addEventListener("abort", () => gone.reject(signal.reason));
      return await Promise.race([world.answer(), gone.promise]);
    } finally {
      world.offersOpen--;
    }
  });
  beforeEach(() => {
    runTestFileResets();
    _resetOutboxForTests();
    localStorage.clear();
    Object.assign(world, freshWorld());
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async () => {
          world.micAsked++;
          await world.micAsks;
          if (world.micError)
            throw Object.assign(new Error("x"), { name: world.micError });
          const track = new FakeTrack("member");
          world.tracks.push(track);
          return new FakeStream([track]);
        },
      },
    });
    setApiShim(async (method, path, body) => {
      if (method === "POST" && path === `/api/agents/${AGENT_ID}/messages`) {
        world.sent.push(body as Sent);
        if (world.refuse > 0) {
          world.refuse--;
          throw new ApiError(503, "down", "down");
        }
      }
      if (method === "POST" && path === `/api/agents/${AGENT_ID}/abort`)
        world.aborts++;
      if (path === REPORT_URL) world.reports.push(body as CallReportReq);
      if (method === "GET" && path === "/api/voice") return world.voiceStatus();
      return {};
    });
    setShim(() => {});
    realInterval = globalThis.setInterval;
    jest.useFakeTimers();
    const every = globalThis.setInterval;
    globalThis.setInterval = ((run: () => void, ms?: number) => {
      let second = -1;
      return every(() => {
        const now = Math.floor(performance.now() / 1_000);
        if (world.timers === "frozen") return;
        if (world.timers === "slow" && now === second) return;
        second = now;
        run();
      }, ms);
    }) as typeof setInterval;
  });
  afterEach(() => {
    jest.useRealTimers();
    globalThis.setInterval = realInterval;
  });
  afterAll(() => {
    setApiShim(null);
    setShim(
      () => {},
      () => {},
    );
    connect(
      () => {},
      () => {},
    );
  });
}

// --- the page ---------------------------------------------------------------

let dispatch: ReturnType<typeof useDispatch> = () => {};

function Chat({ agentId }: { agentId: string }) {
  const { agents, logs } = useAppState();
  const storeDispatch = useDispatch();
  useEffect(() => {
    dispatch = storeDispatch;
  }, [storeDispatch]);
  const agent = agents.find(({ id }) => id === agentId);
  if (!agent) return null;
  return createElement(LogView, {
    agent,
    logs: logs.get(agentId) ?? [],
    onBack() {},
    onEditAgent() {},
  });
}

interface Office {
  // False: the demo, with no agents behind it.
  llmConnected?: boolean;
  // False: nothing here opens an office page.
  linksOpen?: boolean;
  // False: the member's own record has not come yet.
  selfKnown?: boolean;
  // The composer at phone width.
  phone?: boolean;
}

const page = (
  agentId: string,
  { llmConnected = true, linksOpen = true }: Office,
) =>
  createElement(FeaturesProvider, {
    features: { ...PRODUCTION_FEATURES, llmConnected },
    children: createElement(
      OfficeLinkOpener.Provider,
      {
        value: linksOpen
          ? (link: OfficeLink) => void world.links.push(link)
          : null,
      },
      createElement(
        StoreProvider,
        null,
        createElement(
          LanguageProvider,
          null,
          createElement(CallBar, {
            onOpenAgent: (id: string) => void world.opened.push(id),
          }),
          createElement(Chat, { key: agentId, agentId }),
        ),
      ),
    ),
  });

export async function frame(...msgs: ServerMessage[]): Promise<void> {
  act(() => {
    for (const msg of msgs) shimEmit(msg);
  });
  await settle();
}

// The socket (re)connected: the agents as they are now.
export const fullState = (over: Partial<AgentInfo> = {}): ServerMessage =>
  ({
    type: "full_state",
    agents: [agentRecord(AGENT_ID, over), agentRecord(OTHER_ID)],
    rooms: [{ id: "r1", name: "Room", prompt: null, canCloseWhenEmpty: false }],
    office: { name: "Office", prompt: null },
    recentCwds: [],
    killedAgents: [],
    interactions: [],
  }) as unknown as ServerMessage;

/** The agent's chat and the call bar, for a member with this voice setting. */
export async function openChat(
  prefs: Partial<UserRecord> = { voiceInput: "google" },
  over: Partial<AgentInfo> = {},
  office: Office = {},
) {
  // The store reads the width once, at import.
  const was = initialState.isMobile;
  initialState.isMobile = office.phone === true;
  const view = render(page(AGENT_ID, office));
  initialState.isMobile = was;
  const user = { ...selfUserRecord(null), ...prefs };
  await frame(
    {
      type: "session_context",
      context: {
        userId: user.id,
        username: user.name,
        role: user.role,
        currentSessionPrefix: "s",
        connectionId: "c1",
      },
    },
    fullState(over),
    ...(office.selfKnown === false
      ? []
      : [{ type: "user_self_updated", user } as const]),
  );
  return {
    ...view,
    // The member changes this voice setting, here or on another device.
    pick: (next: Partial<UserRecord>) =>
      frame({ type: "user_self_updated", user: { ...user, ...next } }),
    // What the member has typed and attached, not sent yet.
    draft: async (text: string, files: readonly string[] = []) => {
      act(() => {
        dispatch({ type: "set_draft", agentId: AGENT_ID, text });
        dispatch({ type: "clear_draft_attachments", agentId: AGENT_ID });
        dispatch({
          type: "add_draft_attachments",
          agentId: AGENT_ID,
          items: files.map((name) => ({
            id: name,
            filename: name,
            originalName: name,
            mediaType: "text/plain",
            size: 3,
            uploading: false,
          })),
        });
      });
      await settle();
    },
    openOther: async () => {
      view.rerender(page(OTHER_ID, office));
      await settle();
    },
  };
}

export const callButton = (c: HTMLElement) =>
  c.querySelector<HTMLButtonElement>("[data-call-start]");
export const bar = (c: HTMLElement) =>
  c.querySelector<HTMLElement>("[data-call-bar]");
export const barState = (c: HTMLElement) =>
  c.querySelector("[data-call-state]")?.getAttribute("data-call-state") ?? null;
export const barButton = (c: HTMLElement, action: string) =>
  c.querySelector<HTMLButtonElement>(`[data-call-action="${action}"]`);

export async function click(element: HTMLElement | null): Promise<void> {
  if (!element) throw new Error("nothing to click");
  fireEvent.click(element);
  await settle();
}

/** Presses the call button and waits until the bar says that it is live. */
export async function call(c: HTMLElement): Promise<void> {
  await click(callButton(c));
  expect(bar(c)?.getAttribute("data-call-bar")).toBe("live");
}

// --- Google -----------------------------------------------------------------

// The connection that the member talks on now.
export function peer(): FakePeer {
  const last = world.peers.at(-1);
  if (!last) throw new Error("no connection to Google");
  return last;
}

/** An event of Google's, as it comes: JSON in bytes. */
export async function google(event: object): Promise<void> {
  const data = new TextEncoder().encode(JSON.stringify(event)).buffer;
  act(() => {
    peer().events.dispatchEvent(new MessageEvent("message", { data }));
  });
  await settle();
}

/** The browser reports this state of the connection to Google. */
export async function link(
  state: "connected" | "disconnected" | "failed",
): Promise<void> {
  const connection = peer();
  connection.connectionState = state;
  act(() => {
    connection.dispatchEvent(new Event("connectionstatechange"));
  });
  await settle();
}

let turns = 0;
/** A turn of the member, as Google writes it down, and time for it to go. */
export async function say(words: string): Promise<void> {
  const transcript_id = `tr_${++turns}`;
  await google({
    transcript_id,
    source: "user",
    event_type: "output.transcript.start",
  });
  await google({
    transcript_id,
    text: words,
    transcription_type: "final",
    event_type: "output.transcript.delta",
  });
  await google({ transcript_id, event_type: "output.transcript.stop" });
  await pass(1_500);
}

/** What was read out to the member, in order. */
export const told = (): string[] => world.readings.map(({ text }) => text);

// --- the agent --------------------------------------------------------------

let entries = 0;
export function entryOf(
  kind: LogEntry["kind"],
  content: string,
  over: Partial<LogEntry> = {},
): ServerMessage & { type: "log_entry" } {
  return {
    type: "log_entry",
    entry: {
      id: `call-e${++entries}`,
      agentId: AGENT_ID,
      timestamp: Date.now(),
      kind,
      content,
      ...over,
    },
  };
}

export const agentIs = (state: string, pendingPrompt?: object | null) =>
  ({
    type: "agent_updated",
    agentId: AGENT_ID,
    changes: {
      state,
      ...(pendingPrompt === undefined ? {} : { pendingPrompt }),
    },
  }) as unknown as ServerMessage;

/** The office shows the message with this id, and the agent answers it. */
export async function answer(id: string, words: string): Promise<void> {
  await frame(
    entryOf("user_message", "words", { metadata: { clientMessageId: id } }),
    agentIs("thinking"),
    entryOf("text", words),
    agentIs("waiting_for_response"),
  );
  await pass(2_500);
}
