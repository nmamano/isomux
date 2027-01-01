// The call that runs on this page (task d49f6630): one at a time, for the
// whole page, so it goes on while the member opens other views. It connects
// ui/voice-call/call.ts to the mic, the live session, what reads aloud, the
// office's frames and the message route. A reload or an app's own page is
// another document: the call ends there.

import { useSyncExternalStore } from "react";
import { localTimeZone } from "../../shared/time-zone.ts";
import type { AgentInfo, LogEntry, ServerMessage } from "../../shared/types.ts";
import type { SendMessageReq } from "../../shared/contract-shapes.ts";
import {
  DEFAULT_VOICE_NAMES,
  type AgentCallReq,
  type AgentCallRes,
  type CallReportReq,
  type VoiceName,
} from "../../shared/voice.ts";
import { apiFetch } from "../api.ts";
import { getDevice } from "../device-settings.ts";
import { stopReadAloud } from "../hooks/useStreamedSpeech.ts";
import { claimMic, releaseMic } from "../mic-claim.ts";
import { onCallEnd, tellCall } from "../app-channel.ts";
import { isIsomuxApp } from "../../shared/in-app-view.ts";
import { holdCallAudioSession } from "../audio-session.ts";
import { isIos } from "../push-subscription.ts";
import { micProblemOf } from "../mic-permission.ts";
import { onAttempts, outboxFor } from "../log-view/outbox.ts";
import { randomId } from "../random-id.ts";
import { resetBetweenTestFiles } from "../test-file-resets.ts";
import { voiceFailureOf } from "../voice-errors.ts";
import { spokenText } from "../spoken-text.ts";
import { isWorkingState } from "../store-state.ts";
import {
  CallStartError,
  TICK_MS,
  VoiceCall,
  type CallView,
  type OfficeLine,
} from "./call.ts";
import { createCallDevices } from "./call-devices.ts";
import { callReporter } from "./call-report.ts";
import { connectGoogleLive } from "./google-live.ts";
import { callNoise } from "./mic-meter.ts";
import { createSpeaker } from "./speaker.ts";
import { createWaitTone } from "./wait-tone.ts";

export interface ActiveCall {
  agentId: string;
  agentName: string;
  view: CallView;
}

// What the call needs from the page's React side. CallBar keeps it current.
export interface CallPage {
  line(kind: OfficeLine): string;
  // "Call with Ana's agent", for our phone app's notification.
  withAgent(agentName: string): string;
  // The member's voice at Google, and their language: for the words that Google
  // writes down, and for the browser's voice.
  voice(): VoiceName;
  locale(): string;
  appendDraft(agentId: string, text: string): void;
}

type AgentStatus = { working: boolean; prompt: boolean };

interface Running {
  agentId: string;
  call: VoiceCall;
  // Entries from before this moment (server time) are from before the call.
  since: number;
  // The entries that the chat showed at the press.
  known: ReadonlySet<string>;
  status: AgentStatus;
  // After a reconnect the agent's state comes before the entries that the page
  // missed. It waits for them here.
  held: { timer: ReturnType<typeof setTimeout> } | null;
  // The press on Continue.
  goOn(): void;
  release(): void;
}

// How far the clocks of the server and this device may differ. It counts only
// when the chat shows no entry to take the server's time from.
const CLOCK_SLACK_MS = 60_000;
// Replayed entries come within a second or two; a lost answer must not hold
// the state for good.
const REPLAY_WAIT_MS = 5_000;

// The clock of the call: CallView.liveAt is a time on it.
export function callClock(): number {
  return performance.now();
}

let shown: ActiveCall | null = null;
let running: Running | null = null;
let page: CallPage | null = null;
const listeners = new Set<() => void>();

function show(next: ActiveCall | null): void {
  shown = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useActiveCall(): ActiveCall | null {
  return useSyncExternalStore(
    subscribe,
    () => shown,
    () => null,
  );
}

// The agent on the phone now, for the turn-end chime and the mic buttons.
export function calledAgentId(): string | null {
  return running?.agentId ?? null;
}

export function bindCallPage(next: CallPage | null): void {
  page = next;
}

// The browser parts a call needs. The member's voice settings decide the rest
// (useCallAccess in ui/voice-call/CallButton.tsx).
export function browserCanCall(): boolean {
  return (
    window.isSecureContext &&
    typeof RTCPeerConnection !== "undefined" &&
    Boolean(navigator.mediaDevices)
  );
}

function statusOf(
  agent: Pick<AgentInfo, "state" | "pendingPrompt">,
): AgentStatus {
  return {
    working: isWorkingState(agent.state),
    prompt: Boolean(agent.pendingPrompt),
  };
}

function callLocale(): string {
  return page?.locale() ?? navigator.language;
}

async function answerOf(
  agentId: string,
  offerSdp: string,
  signal: AbortSignal,
): Promise<string> {
  let res: Response;
  try {
    res = await fetch(`/api/agents/${encodeURIComponent(agentId)}/call`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        offerSdp,
        language: callLocale(),
      } satisfies AgentCallReq),
      credentials: "same-origin",
      signal,
    });
  } catch {
    throw new CallStartError({ kind: "voice", failure: "failed" });
  }
  if (!res.ok)
    throw new CallStartError({
      kind: "voice",
      failure: await voiceFailureOf(res),
    });
  return ((await res.json()) as AgentCallRes).answerSdp;
}

// Sends a call's events to the server log. Rejects when it is worth another
// try.
async function postReport(
  agentId: string,
  report: CallReportReq,
  last: boolean,
): Promise<void> {
  const res = await fetch(
    `/api/agents/${encodeURIComponent(agentId)}/call-report`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(report),
      credentials: "same-origin",
      // The page can be going away.
      keepalive: last,
    },
  );
  if (res.status >= 500) throw new Error(`HTTP ${res.status}`);
}

function newCallId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(4)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

// Call inside the press: the browser asks for the mic, and a phone lets the
// page play sound, only there.
export function startCall(agent: AgentInfo, log: readonly LogEntry[]): void {
  if (running) return;
  const agentId = agent.id;
  stopReadAloud();
  // Our phone app keeps the microphone of a hidden page: it declares background
  // audio, which a browser does not.
  const inApp = isIsomuxApp(navigator.userAgent);
  const session = inApp ? holdCallAudioSession() : null;
  const leave = () => call.hangUp();
  claimMic(leave, { hold: true });
  const devices = createCallDevices({
    newAudio: () => new AudioContext(),
    askMic: () =>
      navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      }),
    async micGranted() {
      try {
        const name = "microphone" as PermissionName;
        const { state } = await navigator.permissions.query({ name });
        return state === "granted";
      } catch {
        // A browser that cannot say.
        return false;
      }
    },
    micProblem: micProblemOf,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    onMic: (on) =>
      tellCall(on ? (page?.withAgent(agent.name) ?? agent.name) : null),
  });
  onCallEnd(leave);
  devices.open();
  const speaker = createSpeaker({
    get audio() {
      return devices.audio;
    },
    now: callClock,
    fetch: (url, init) => fetch(url, init),
    speech: typeof speechSynthesis === "undefined" ? null : speechSynthesis,
    voice: () => page?.voice() ?? DEFAULT_VOICE_NAMES.google,
    locale: callLocale,
  });
  speaker.prime();
  const waitTone = createWaitTone({
    get audio() {
      return devices.audio;
    },
  });

  const noise = callNoise();
  const callId = newCallId();
  const report = callReporter({
    now: callClock,
    post: (events, last) => postReport(agentId, { callId, events }, last),
  });
  const call = new VoiceCall({
    now: callClock,
    wall: Date.now,
    wake: (awayMs) => devices.wake(awayMs),
    stopMic: () => devices.stopMic(),
    micLive: () => devices.micLive(),
    newId: randomId,
    async connect(events, signal) {
      const mic = await devices.mic();
      // The member hung up while the browser asked.
      if (call.view.phase === "ended")
        throw new CallStartError({ kind: "hungUp" });
      return connectGoogleLive(
        {
          mic,
          audio: devices.audio,
          noise,
          answer: (offerSdp) => answerOf(agentId, offerSdp, signal),
          signal,
        },
        events,
      );
    },
    send: async (text, clientMessageId, callHeard) => {
      await apiFetch(
        "POST",
        `/api/agents/${encodeURIComponent(agentId)}/messages`,
        {
          text,
          clientMessageId,
          call: true,
          callHeard,
          device: getDevice() || undefined,
          timeZone: localTimeZone(),
        } satisfies SendMessageReq,
        // The last words of a call that a reload ended.
        { keepalive: true },
      );
    },
    read: (text, events) => speaker.read(text, events),
    tone: () => waitTone.play(),
    hush: () => waitTone.stop(),
    draft: (text) => page?.appendDraft(agentId, text),
    speakable: spokenText,
    line: (kind) => page?.line(kind) ?? "",
    note: (event) => report.note(event),
    onChange() {
      const { view } = call;
      if (view.phase === "ended") mine.release();
      // The member ended it: nothing to tell.
      show(
        view.end?.kind === "hungUp"
          ? null
          : { agentId, agentName: agent.name, view },
      );
    },
  });

  const ticks = setInterval(() => {
    speaker.tick();
    call.tick();
    report.tick();
  }, TICK_MS);
  // Typed messages of this page belong to the call too.
  const noted = new Map(
    outboxFor(agentId).map(({ id, status }) => [id, status]),
  );
  const stopTyped = onAttempts(() => {
    for (const { id, status } of outboxFor(agentId)) {
      if (noted.get(id) === status) continue;
      noted.set(id, status);
      if (status === "failed") call.typedFailed(id);
      else call.typed(id);
    }
  });
  window.addEventListener("pagehide", leave);
  const noteView = () => {
    const shown = document.visibilityState === "visible";
    report.note({ name: "page", reason: shown ? "shown" : "hidden" });
    if (shown) call.pageShown();
    // An iPhone's browser stops a page soon after the screen locks, or behind
    // another app. Elsewhere a call goes on there.
    else call.pageHidden(isIos(navigator) && !inApp);
  };
  document.addEventListener("visibilitychange", noteView);
  const screen = keepScreenOn();
  const mine: Running = {
    agentId,
    call,
    since: log.at(-1)?.timestamp ?? Date.now() - CLOCK_SLACK_MS,
    known: new Set(log.map(({ id }) => id)),
    status: statusOf(agent),
    held: null,
    goOn() {
      if (call.view.phase !== "stopped") return;
      stopReadAloud();
      devices.open();
      speaker.prime();
      call.resume();
    },
    release() {
      if (running !== mine) return;
      running = null;
      clearInterval(ticks);
      if (mine.held) clearTimeout(mine.held.timer);
      stopTyped();
      window.removeEventListener("pagehide", leave);
      document.removeEventListener("visibilitychange", noteView);
      report.close();
      screen.release();
      session?.release();
      onCallEnd(null);
      releaseMic(leave);
      speaker.close();
      devices.release();
    },
  };
  running = mine;
  call.start(mine.status);
  show({ agentId, agentName: agent.name, view: call.view });
}

export function hangUp(): void {
  running?.call.hangUp();
}

// Call inside the press, as startCall().
export function goOnWithCall(): void {
  running?.goOn();
}

export function muteCall(muted: boolean): void {
  running?.call.setMuted(muted);
}

// Takes the reason of an ended call off the bar.
export function dismissCall(): void {
  if (!running) show(null);
}

// Every frame of the office socket, before the store reads it
// (ui/store.tsx).
export function noteCallFrame(msg: ServerMessage): void {
  const mine = running;
  if (!mine) return;
  switch (msg.type) {
    case "log_entry":
      if (
        msg.entry.agentId === mine.agentId &&
        msg.entry.timestamp >= mine.since &&
        !mine.known.has(msg.entry.id)
      )
        mine.call.entry(msg.entry);
      break;
    case "clear_logs":
      // rollback: the same session's chat comes back after a failed edit.
      if (msg.agentId === mine.agentId && !msg.rollback)
        mine.call.chatCleared();
      break;
    case "agent_updated": {
      if (msg.agentId !== mine.agentId) break;
      const { state, pendingPrompt } = msg.changes;
      if (state !== undefined) mine.status.working = isWorkingState(state);
      if (pendingPrompt !== undefined)
        mine.status.prompt = pendingPrompt !== null;
      if (!mine.held) mine.call.agentChanged({ ...mine.status });
      break;
    }
    case "full_state": {
      const agent = msg.agents.find(({ id }) => id === mine.agentId);
      if (!agent) {
        mine.call.hangUp();
        break;
      }
      mine.status = statusOf(agent);
      if (mine.held) clearTimeout(mine.held.timer);
      mine.held = { timer: setTimeout(() => caughtUp(mine), REPLAY_WAIT_MS) };
      break;
    }
    case "log_open_done":
      // Not the read of a past session.
      if (msg.agentId === mine.agentId && !msg.sessionId) caughtUp(mine);
      break;
    case "agent_removed":
      if (msg.agentId === mine.agentId) mine.call.hangUp();
      break;
  }
}

function caughtUp(mine: Running): void {
  if (!mine.held) return;
  clearTimeout(mine.held.timer);
  mine.held = null;
  mine.call.agentChanged({ ...mine.status });
}

// A phone that turns its screen off stops the call. The browser drops the lock
// when the page is hidden.
function keepScreenOn(): { release(): void } {
  let lock: WakeLockSentinel | null = null;
  let done = false;
  const ask = () => {
    if (document.visibilityState !== "visible" || !navigator.wakeLock) return;
    navigator.wakeLock.request("screen").then(
      (next) => {
        if (done) void next.release();
        else lock = next;
      },
      // A low battery, for example. The call works without it.
      () => {},
    );
  };
  ask();
  document.addEventListener("visibilitychange", ask);
  return {
    release() {
      done = true;
      document.removeEventListener("visibilitychange", ask);
      void lock?.release().catch(() => {});
    },
  };
}

resetBetweenTestFiles(() => {
  running?.release();
  running = null;
  shown = null;
  page = null;
  listeners.clear();
});
