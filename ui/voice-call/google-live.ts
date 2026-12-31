// The ears of a call, on Google's live model (task d49f6630): one WebRTC
// connection from the page to Google. The office server trades the offer, so
// the page holds no key and no token. The member's sound goes over it, and
// their written words come back on a data channel. The model talks too: its
// sound is never played, because it speaks into a pause and makes things up.

import type { CallReason } from "../../shared/voice.ts";
import type { VoiceSession, VoiceSessionEvents } from "./call.ts";
import {
  micMeter,
  slicesSince,
  type CallNoise,
  type MicState,
  type Slice,
} from "./mic-meter.ts";

// A hidden page polls only once a second.
const POLL_MS = 50;
// The most that an analyser can hold: 0.68 s at 48 kHz.
const MIC_SAMPLES = 32_768;
// While the phone stops the sound, the page asks this often for it to go on.
const RESUME_EVERY_MS = 1_000;
const ICE_WAIT_MS = 1_500;
const CONNECT_MS = 20_000;
// Google needs the last message before the connection goes.
const CLOSE_AFTER_MS = 300;

export interface GoogleLiveDeps {
  mic: MediaStream;
  audio: AudioContext;
  noise: CallNoise;
  // agents.call: the offer's answer.
  answer(offerSdp: string): Promise<string>;
  // Aborted when nobody waits for the session any more. Of no use once it is
  // open.
  signal: AbortSignal;
}

interface GoogleLiveEvent {
  event_type?: string;
  transcript_id?: string;
  source?: string;
  transcription_type?: string;
  text?: string;
  status?: string;
  error?: { code?: string | number };
}

// The kind of Google's error. Its text can hold anything, so it stays out.
function errorKind(code: unknown): CallReason<"googleError"> {
  if (code === 429 || code === "RESOURCE_EXHAUSTED") return "limit";
  if (
    code === 401 ||
    code === 403 ||
    code === "UNAUTHENTICATED" ||
    code === "PERMISSION_DENIED"
  )
    return "auth";
  if (
    (typeof code === "number" && code >= 500 && code < 600) ||
    code === "INTERNAL" ||
    code === "UNAVAILABLE"
  )
    return "server";
  return "other";
}

// Google's events as the call reads them. A turn of the member comes in
// pieces: "interim" ones are a guess that "final" ones replace.
export function googleEventReader(
  events: Pick<
    VoiceSessionEvents,
    "onHearing" | "onWords" | "onReplace" | "onLost" | "onGoogleError"
  >,
): (event: GoogleLiveEvent) => void {
  const turns = new Map<string, string>();
  return (event) => {
    const id = event.transcript_id ?? "";
    const turn = turns.get(id);
    switch (event.event_type) {
      case "output.transcript.start":
        if (event.source !== "user") break;
        turns.set(id, "");
        // The words come only when the member has finished. This comes 0.3 s
        // after they begin, and not for a noise: Google hears them.
        events.onHearing("");
        break;
      case "output.transcript.delta":
        if (turn === undefined || !event.text) break;
        if (event.transcription_type !== "interim")
          turns.set(id, turn + event.text);
        events.onHearing(turn + event.text);
        break;
      case "output.transcript.stop":
        turns.delete(id);
        if (turn !== undefined) events.onWords(turn.trim());
        break;
      case "interaction.requires_reconnection":
        events.onReplace();
        break;
      case "interaction.status_update":
        if (event.status !== "failed") break;
        events.onGoogleError("failed");
        events.onReplace();
        break;
      case "error":
        events.onGoogleError(errorKind(event.error?.code));
        break;
      case "interaction.completed":
      case "interaction.cancelled":
        events.onLost();
        break;
    }
  };
}

// Google leaves out the foundation of each ICE candidate. Chrome accepts that;
// Firefox drops the candidate and has nothing to connect to.
export function withFoundations(sdp: string): string {
  let next = 0;
  return sdp.replace(/^a=candidate: /gm, () => `a=candidate:${++next} `);
}

function loudnessOf(audio: AudioContext, stream: MediaStream) {
  const source = audio.createMediaStreamSource(stream);
  const analyser = audio.createAnalyser();
  analyser.fftSize = MIC_SAMPLES;
  source.connect(analyser);
  // Of a shorter array, the browser leaves out the newest samples.
  const samples = new Float32Array(MIC_SAMPLES);
  const clocks = (now: number) => ({ now, sound: audio.currentTime * 1_000 });
  let last = clocks(performance.now());
  return {
    // Since the last call. Call it at every poll, also while the microphone is
    // off. When the phone froze the page or the sound, the samples are from
    // before that: only the time that both clocks counted is new.
    slices(now: number): Slice[] {
      const next = clocks(now);
      const since = Math.min(next.now - last.now, next.sound - last.sound);
      last = next;
      analyser.getFloatTimeDomainData(samples);
      return slicesSince(samples, audio.sampleRate, now, since);
    },
    end: () => source.disconnect(),
  };
}

function iceDone(pc: RTCPeerConnection): Promise<void> {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === "complete") return resolve();
    pc.addEventListener("icegatheringstatechange", () => {
      if (pc.iceGatheringState === "complete") resolve();
    });
    setTimeout(resolve, ICE_WAIT_MS);
  });
}

// Resolves when Google can take sound. Until activate() it hears silence, so a
// session can open while another one still listens.
export async function connectGoogleLive(
  deps: GoogleLiveDeps,
  events: VoiceSessionEvents,
): Promise<VoiceSession> {
  const { mic, audio } = deps;
  const source = mic.getAudioTracks()[0];
  const track = source.clone();
  track.enabled = false;
  const pc = new RTCPeerConnection();
  let active = false;
  let ended = false;
  let muted = false;
  let channel: RTCDataChannel | null = null;
  let levels: ReturnType<typeof setInterval> | undefined;
  let meter: ReturnType<typeof loudnessOf> | null = null;

  function release() {
    if (ended) return;
    ended = true;
    clearInterval(levels);
    meter?.end();
    track.stop();
  }

  function lost() {
    if (ended) return;
    release();
    pc.close();
    events.onLost();
  }

  function listen() {
    const member = (meter = loudnessOf(audio, new MediaStream([track])));
    const poll = micMeter(deps.noise);
    let state: MicState = "ok";
    let askedAt = -Infinity;
    levels = setInterval(() => {
      const now = performance.now();
      for (const { at, loud } of member.slices(now)) {
        const { mic, sound, level, heard } = poll(
          {
            loud,
            track: {
              muted: track.muted || source.muted,
              readyState:
                source.readyState === "live" ? track.readyState : "ended",
            },
            audio: audio.state,
            memberMuted: muted,
          },
          at,
        );
        if (mic !== state) events.onMic((state = mic));
        if (level) events.onLevel(level);
        if (heard) events.onLoud(heard, at);
        if (sound) events.onSound(at);
      }
      if (audio.state !== "running" && now - askedAt >= RESUME_EVERY_MS) {
        askedAt = now;
        // An iPhone refuses while a phone call has the sound.
        void audio.resume().catch(() => {});
      }
    }, POLL_MS);
  }

  const read = googleEventReader({ ...events, onLost: lost });
  const decoder = new TextDecoder();
  try {
    pc.addTrack(track, new MediaStream([track]));
    const ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Google did not connect in time")),
        CONNECT_MS,
      );
      const attach = (next: RTCDataChannel) => {
        next.binaryType = "arraybuffer";
        next.addEventListener("message", ({ data }) => {
          if (ended) return;
          let event: GoogleLiveEvent;
          try {
            event = JSON.parse(
              typeof data === "string"
                ? data
                : decoder.decode(data as ArrayBuffer),
            ) as GoogleLiveEvent;
          } catch {
            return;
          }
          read(event);
        });
        const open = () => {
          channel = next;
          clearTimeout(timer);
          resolve();
        };
        next.addEventListener("close", () => {
          if (next === channel) lost();
        });
        if (next.readyState === "open") open();
        else next.addEventListener("open", open);
      };
      // Google opens a channel of its own and sends its events there. Ours
      // only has to be in the offer; the last one that opened takes our text.
      pc.addEventListener("datachannel", (event) => attach(event.channel));
      attach(pc.createDataChannel("events"));
      // "disconnected" can recover.
      pc.addEventListener("connectionstatechange", () => {
        if (pc.connectionState === "disconnected") events.onLink(false);
        if (pc.connectionState === "connected") events.onLink(true);
        if (pc.connectionState !== "failed" && pc.connectionState !== "closed")
          return;
        clearTimeout(timer);
        reject(new Error(`the connection ${pc.connectionState}`));
        lost();
      });
    });
    const dropped = new Promise<never>((_, reject) => {
      deps.signal.addEventListener("abort", () =>
        reject(new Error("the call dropped it")),
      );
    });
    // The offer can fail before anyone waits for them.
    ready.catch(() => {});
    dropped.catch(() => {});
    await pc.setLocalDescription(await pc.createOffer());
    await iceDone(pc);
    const sdp = await deps.answer(pc.localDescription!.sdp);
    await pc.setRemoteDescription({
      type: "answer",
      sdp: withFoundations(sdp),
    });
    await Promise.race([ready, dropped]);
  } catch (error) {
    release();
    pc.close();
    throw error;
  }

  const send = (event: object) => {
    if (channel?.readyState === "open") channel.send(JSON.stringify(event));
  };
  return {
    activate() {
      if (ended) return;
      active = true;
      track.enabled = !muted;
      listen();
    },
    setMuted(next) {
      muted = next;
      track.enabled = active && !muted;
    },
    end() {
      if (ended) return;
      release();
      send({ event_type: "interaction.complete" });
      setTimeout(() => pc.close(), CLOSE_AFTER_MS);
    },
  };
}
