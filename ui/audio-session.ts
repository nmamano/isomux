// The type of the page's audio session (navigator.audioSession, WebKit only).
// Read aloud and a call both set it, so the call's type counts while it runs.

type AudioSessionType = "auto" | "playback" | "play-and-record";

let outsideCall: AudioSessionType = "auto";
let inCall: AudioSessionType | null = null;

function apply(): void {
  const { audioSession } = navigator as {
    audioSession?: { type: AudioSessionType };
  };
  if (!audioSession) return;
  const type = inCall ?? outsideCall;
  if (audioSession.type !== type) audioSession.type = type;
}

export function setAudioSession(type: "playback" | "auto"): void {
  outsideCall = type;
  apply();
}

// WebKit stops the AudioContext of a page that goes out of sight, except in a
// session of this type. Call it before the call's first sound.
export function holdCallAudioSession(): { release(): void } {
  inCall = "play-and-record";
  apply();
  return {
    release() {
      inCall = null;
      apply();
    },
  };
}
