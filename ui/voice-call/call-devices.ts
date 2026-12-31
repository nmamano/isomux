// The sound and the microphone of a call (task daf8a779). A phone that locks its
// screen can stop each of them for good, so a call can get new ones.

import type { CallReason } from "../../shared/voice.ts";
import type { MicProblem } from "../mic-permission.ts";
import { CallStartError } from "./call.ts";

// How long wake() waits for the sound and the microphone to go on by
// themselves, for a new sound to start, and for a new microphone.
export const WAKE_WAIT_MS = 1_500;
export const NEW_MIC_WAIT_MS = 3_000;
export const WAKE_POLL_MS = 100;
// An iPhone gives the microphone again with no question when it was in use less
// than a minute ago (WebKit, inactiveMediaCaptureStreamRepromptWithoutUserGesture).
export const NO_QUESTION_MS = 60_000;

export interface CallDevicesDeps {
  newAudio(): AudioContext;
  // getUserMedia: rejects with the browser's error.
  askMic(): Promise<MediaStream>;
  // The member allowed the microphone for this site for good.
  micGranted(): Promise<boolean>;
  micProblem(errorName: string): Promise<MicProblem>;
  sleep(ms: number): Promise<void>;
  // The call has a microphone from now on, or none any more. A new one in place
  // of the old says nothing.
  onMic?(on: boolean): void;
}

export interface CallDevices {
  // The one of this moment.
  readonly audio: AudioContext;
  // Call inside a press: new sound and a new microphone, in place of the ones
  // before.
  open(): void;
  // The microphone of this moment, when the member allowed it. Rejects with a
  // CallStartError.
  mic(): Promise<MediaStream>;
  // CallDeps.wake
  wake(awayMs: number): Promise<CallReason<"woke">>;
  // CallDeps.micLive
  micLive(): boolean;
  // The sound stays.
  stopMic(): void;
  release(): void;
}

export function createCallDevices(deps: CallDevicesDeps): CallDevices {
  let audio: AudioContext | null = null;
  // The newest question for the microphone, and its answer once it is there.
  let asked: Promise<MediaStream> | null = null;
  let stream: MediaStream | null = null;
  // The member pressed for it, so a refusal is theirs. Without that, the browser
  // can refuse because the page went away again.
  let pressed = false;
  // Only the newest wake() may change anything, and none after stopMic(),
  // open() or release().
  let newest: object | null = null;
  let told = false;

  function tell(on: boolean) {
    if (told === on) return;
    told = on;
    deps.onMic?.(on);
  }

  function stopStream() {
    for (const track of stream?.getTracks() ?? []) track.stop();
    stream = null;
  }

  function ask(): Promise<MediaStream> {
    const question = deps.askMic().then(
      (next) => {
        if (asked !== question) {
          for (const track of next.getTracks()) track.stop();
          throw new CallStartError({ kind: "hungUp" });
        }
        stopStream();
        stream = next;
        tell(true);
        return next;
      },
      async (error: Error) => {
        throw new CallStartError({
          kind: "mic",
          problem: await deps.micProblem(error.name),
        });
      },
    );
    // Whoever needs the microphone reads the failure.
    question.catch(() => {});
    return question;
  }

  function closeAudio() {
    void audio?.close().catch(() => {});
  }

  function stopMic() {
    newest = asked = null;
    stopStream();
    tell(false);
  }

  const track = () => stream?.getAudioTracks()[0];
  const micWorks = () => track()?.readyState === "live" && !track()!.muted;
  // A muted track can come back, an ended one does not.
  const micSettled = () => micWorks() || track()?.readyState !== "live";

  async function within(ms: number, works: () => boolean): Promise<boolean> {
    for (let waited = 0; !works(); waited += WAKE_POLL_MS) {
      if (waited >= ms) return false;
      await deps.sleep(WAKE_POLL_MS);
    }
    return true;
  }

  // An iPhone can say "running" of a sound whose clock stands.
  function runs(context: AudioContext): Promise<boolean> {
    const from = context.currentTime;
    if (context.state !== "running") void context.resume().catch(() => {});
    return within(
      WAKE_WAIT_MS,
      () => context.state === "running" && context.currentTime > from,
    );
  }

  // With no question to the member.
  async function newMicWorks(awayMs: number, mine: object): Promise<boolean> {
    if (awayMs >= NO_QUESTION_MS && !(await deps.micGranted())) return false;
    // A press can have asked meanwhile.
    if (newest !== mine) return false;
    let answer: boolean | null = null;
    pressed = false;
    asked = ask();
    asked.then(
      () => (answer = true),
      () => (answer = false),
    );
    await within(NEW_MIC_WAIT_MS, () => answer !== null);
    return answer === true;
  }

  return {
    get audio() {
      return audio!;
    },
    open() {
      stopMic();
      closeAudio();
      audio = deps.newAudio();
      void audio.resume().catch(() => {});
      pressed = true;
      asked = ask();
    },
    mic: () => asked ?? Promise.reject(new CallStartError({ kind: "hungUp" })),
    async wake(awayMs) {
      const mine = (newest = {});
      if (pressed) await asked;
      if (newest !== mine || !audio) return "press";
      const [sound] = await Promise.all([
        runs(audio),
        within(WAKE_WAIT_MS, micSettled),
      ]);
      if (newest !== mine) return "press";
      const mic = micWorks();
      // An older question of the page, refused or still open, counts no more.
      if (mic) asked = Promise.resolve(stream!);
      else if (!(await newMicWorks(awayMs, mine))) return "press";
      if (newest !== mine) return "press";
      if (sound) return mic ? "ready" : "newMic";
      // With a microphone that works, the page may start sound with no press.
      const next = deps.newAudio();
      const works = await runs(next);
      if (newest !== mine || !works) {
        void next.close().catch(() => {});
        return "press";
      }
      closeAudio();
      audio = next;
      return mic ? "newSound" : "newBoth";
    },
    micLive: () => track()?.readyState === "live",
    stopMic,
    release() {
      stopMic();
      closeAudio();
    },
  };
}
