// The sound of a call while the member waits (task 8297f70b): one soft note.
// The first one says that they were heard, and the next ones that the agent
// still works. ui/voice-call/call.ts decides when each one comes.

export const TONE_MS = 700;

// Nil heard both sides of this level: 0.05 was too quiet next to the voice (task
// 3e246466), and 0.2 was a bit too loud. It must be easy to bear for minutes, so
// it is soft by its slow start and end, and not by a low pitch: a phone's
// loudspeaker gives almost nothing under 400 Hz. Hz, and the share of the level.
const PARTIALS = [
  [523, 0.75],
  [784, 0.25],
] as const;
const TONE_LEVEL = 0.13;
const RISE_SECONDS = 0.15;
// Fast, but with no click.
const FADE_SECONDS = 0.03;

export interface WaitTone {
  play(): void;
  // Ends the note that sounds now.
  stop(): void;
}

// audio: read at each note. A phone can make the call get a new one.
export function createWaitTone(deps: {
  readonly audio: AudioContext;
}): WaitTone {
  let stopNote = () => {};
  return {
    play() {
      stopNote();
      const { audio } = deps;
      const at = audio.currentTime;
      const end = at + TONE_MS / 1000;
      const swell = audio.createGain();
      swell.gain.setValueAtTime(0, at);
      swell.gain.linearRampToValueAtTime(TONE_LEVEL, at + RISE_SECONDS);
      swell.gain.exponentialRampToValueAtTime(TONE_LEVEL / 50, end - 0.05);
      swell.gain.linearRampToValueAtTime(0, end);
      // Of its own, because the level inside a ramp cannot be read everywhere.
      const fade = audio.createGain();
      swell.connect(fade);
      fade.connect(audio.destination);
      const notes = PARTIALS.map(([hz, share]) => {
        const osc = audio.createOscillator();
        osc.frequency.value = hz;
        const part = audio.createGain();
        part.gain.value = share;
        osc.connect(part);
        part.connect(swell);
        osc.start(at);
        osc.stop(end);
        return osc;
      });
      stopNote = () => {
        stopNote = () => {};
        const now = audio.currentTime;
        if (now >= end) return;
        fade.gain.setValueAtTime(1, now);
        fade.gain.linearRampToValueAtTime(0, now + FADE_SECONDS);
        for (const osc of notes) osc.stop(now + FADE_SECONDS);
      };
    },
    stop: () => stopNote(),
  };
}
