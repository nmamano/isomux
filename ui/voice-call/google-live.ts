// The ears of a call, on Google's live model (task d49f6630): one WebRTC
// connection from the page to Google. The office server trades the offer, so
// the page holds no key and no token. The member's sound goes over it, and
// their written words come back on a data channel. The model talks too: its
// sound is never played, because it speaks into a pause and makes things up.

import type { VoiceSession, VoiceSessionEvents } from "./call.ts";

const LEVEL_EVERY_MS = 50;
// The loudness (RMS) that counts as speech, in a quiet room. In a loud one the
// mic must be this many times over the noise.
const MEMBER_LEVEL = 0.02;
const OVER_NOISE = 3;
// Per sample: the noise level doubles in about 3 s of sound with no pause.
const NOISE_RISE = 1.012;
const NOISE_START = 0.002;
const ICE_WAIT_MS = 1_500;
const CONNECT_MS = 20_000;
// Google needs the last message before the connection goes.
const CLOSE_AFTER_MS = 300;

export interface GoogleLiveDeps {
  mic: MediaStream;
  audio: AudioContext;
  // agents.call: the offer's answer.
  answer(offerSdp: string): Promise<string>;
}

interface GoogleLiveEvent {
  event_type?: string;
  transcript_id?: string;
  source?: string;
  transcription_type?: string;
  text?: string;
}

// Google's events as the call reads them. A turn of the member comes in
// pieces: "interim" ones are a guess that "final" ones replace.
export function googleEventReader(
  events: Pick<
    VoiceSessionEvents,
    "onHearing" | "onWords" | "onReplace" | "onLost"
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
        // The words come only when the member has finished.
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
  analyser.fftSize = 2048;
  source.connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  return {
    now(): number {
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const sample of samples) sum += sample * sample;
      return Math.sqrt(sum / samples.length);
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
  const track = mic.getAudioTracks()[0].clone();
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
    let noise = NOISE_START;
    levels = setInterval(() => {
      const loud = member.now();
      noise = Math.min(Math.max(loud, NOISE_START), noise * NOISE_RISE);
      if (!muted && loud > Math.max(MEMBER_LEVEL, noise * OVER_NOISE))
        events.onSound();
    }, LEVEL_EVERY_MS);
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
    // The offer can fail before anyone waits for it.
    ready.catch(() => {});
    await pc.setLocalDescription(await pc.createOffer());
    await iceDone(pc);
    const sdp = await deps.answer(pc.localDescription!.sdp);
    await pc.setRemoteDescription({
      type: "answer",
      sdp: withFoundations(sdp),
    });
    await ready;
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
