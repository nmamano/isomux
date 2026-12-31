// The sound and the microphone of a call after the page was away (task
// daf8a779), on a fake browser: what goes on by itself, what the page takes
// anew, and when only the member's press helps. What the call makes of it is
// call-away.test.ts.

import { describe, expect, it } from "bun:test";
import { CallStartError } from "./call.ts";
import {
  createCallDevices,
  NEW_MIC_WAIT_MS,
  NO_QUESTION_MS,
  WAKE_WAIT_MS,
} from "./call-devices.ts";

const SHORT = NO_QUESTION_MS / 2;
const LONG = NO_QUESTION_MS * 5;
const STEP_MS = 10;
// Each wake() has its answer by then, unless a question is open.
const ANSWER_MS = 3 * WAKE_WAIT_MS + NEW_MIC_WAIT_MS;

async function microtasks() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

type Track = { muted: boolean; readyState: string; stop(): void };
interface Question {
  tracks: Track[];
  allow(): Promise<void>;
  refuse(name?: string): Promise<void>;
}

// answers: false when each question for the microphone waits for allow() or
// refuse(). newSoundRuns: false when a new context stands, as the browser does
// with no press.
function browser(
  opts: { answers?: boolean; granted?: boolean | Promise<boolean> } = {},
) {
  let now = 0;
  let timers: { at: number; resolve: () => void }[] = [];
  const audios: FakeAudio[] = [];
  const questions: Question[] = [];
  const b = {
    audios,
    questions,
    // What the call heard of its microphone.
    told: [] as string[],
    newSoundRuns: true,
    // As a phone gives it back when it is asked.
    resumeWorks: false,
    devices: null as unknown as ReturnType<typeof createCallDevices>,
    async run(ms: number) {
      for (let t = 0; t < ms; t += STEP_MS) {
        now += STEP_MS;
        for (const audio of audios)
          if (audio.runs && audio.state === "running")
            audio.currentTime += STEP_MS / 1_000;
        const due = timers.filter(({ at }) => at <= now);
        timers = timers.filter(({ at }) => at > now);
        for (const { resolve } of due) resolve();
        await microtasks();
      }
    },
    async wake(awayMs: number) {
      const woke = b.devices.wake(awayMs);
      await b.run(ANSWER_MS);
      return Promise.race([woke, Promise.resolve("no answer")]);
    },
    // Runs until the page asks for the microphone again.
    async asksAgain() {
      const before = questions.length;
      for (
        let t = 0;
        t < ANSWER_MS && questions.length === before;
        t += STEP_MS
      )
        await b.run(STEP_MS);
      expect(questions).toHaveLength(before + 1);
      return questions[before];
    },
    // What the phone does to them.
    track: () => questions[0].tracks[0],
  };
  class FakeAudio {
    state = b.newSoundRuns ? "running" : "suspended";
    runs = b.newSoundRuns;
    currentTime = 0;
    async resume() {
      if (!b.resumeWorks) return;
      this.state = "running";
      this.runs = true;
    }
    async close() {
      this.state = "closed";
    }
  }
  b.devices = createCallDevices({
    newAudio: () => {
      const audio = new FakeAudio();
      audios.push(audio);
      return audio as unknown as AudioContext;
    },
    askMic: () => {
      const { promise, resolve, reject } = Promise.withResolvers<MediaStream>();
      const track: Track = {
        muted: false,
        readyState: "live",
        stop() {
          track.readyState = "ended";
        },
      };
      const question: Question = {
        tracks: [track],
        allow: async () => {
          resolve({
            getTracks: () => [track],
            getAudioTracks: () => [track],
          } as unknown as MediaStream);
          await microtasks();
        },
        refuse: async (name = "NotAllowedError") => {
          reject(Object.assign(new Error("x"), { name }));
          await microtasks();
        },
      };
      questions.push(question);
      if (opts.answers !== false) void question.allow();
      return promise;
    },
    micGranted: async () => (await opts.granted) === true,
    micProblem: async (name) =>
      name === "NotAllowedError" ? "refused" : "failed",
    sleep: (ms) =>
      new Promise((resolve) => void timers.push({ at: now + ms, resolve })),
    onMic: (on) => void b.told.push(on ? "on" : "off"),
  });
  return b;
}

// A call that runs.
async function running(opts?: Parameters<typeof browser>[0]) {
  const b = browser(opts);
  b.devices.open();
  if (opts?.answers === false) await b.questions[0].allow();
  await b.run(100);
  return b;
}

const micOf = async (b: ReturnType<typeof browser>) =>
  (await b.devices.mic()).getAudioTracks()[0] as unknown as Track;

const live = (b: ReturnType<typeof browser>) =>
  b.questions.map(({ tracks }) => tracks[0].readyState === "live");

describe("after the page was away", () => {
  it("both go on by themselves, also when the phone gives them back a moment later", async () => {
    const b = await running();
    expect(await b.wake(LONG)).toBe("ready");

    const [audio] = b.audios;
    audio.state = "interrupted";
    b.track().muted = true;
    b.resumeWorks = true;
    const woke = b.wake(LONG);
    await b.run(WAKE_WAIT_MS / 2);
    b.track().muted = false;
    await b.run(WAKE_WAIT_MS);
    expect(await woke).toBe("ready");
    expect(b.devices.audio).toBe(audio as unknown as AudioContext);
    expect(audio.state).toBe("running");
    expect([b.audios.length, b.questions.length]).toEqual([1, 1]);
  });

  // "running" with a clock that stands: seen by others on iOS.
  it.each(["interrupted", "running"])(
    "sound that does not go on is replaced, with the state %s",
    async (state) => {
      const b = await running();
      const [old] = b.audios;
      old.state = state;
      old.runs = false;
      expect(await b.wake(SHORT)).toBe("newSound");
      expect(b.audios).toHaveLength(2);
      expect(b.devices.audio).toBe(b.audios[1] as unknown as AudioContext);
      expect(old.state).toBe("closed");
      expect(live(b)).toEqual([true]);
    },
  );

  it("wants a press when a new sound does not start either", async () => {
    const b = await running();
    b.audios[0].runs = false;
    b.newSoundRuns = false;
    expect(await b.wake(SHORT)).toBe("press");
  });

  it.each(["ended", "muted"])(
    "a microphone that is %s is replaced where the browser asks no question for it",
    async (how) => {
      for (const [away, granted, woke] of [
        [SHORT, false, "newMic"],
        [LONG, true, "newMic"],
        [LONG, false, "press"],
      ] as const) {
        const b = await running({ granted });
        const old = b.track();
        if (how === "ended") old.readyState = "ended";
        else old.muted = true;
        expect({ away, granted, woke: await b.wake(away) }).toEqual({
          away,
          granted,
          woke,
        });
        expect(b.questions).toHaveLength(woke === "press" ? 1 : 2);
        if (woke === "press") continue;
        expect(await micOf(b)).toBe(b.questions[1].tracks[0]);
        expect(old.readyState).toBe("ended");
      }
    },
  );

  // No press was there, so the member can still allow it with one.
  it("wants a press when the browser refuses a new microphone, or gives no answer", async () => {
    for (const refuses of [true, false]) {
      const b = await running({ answers: false });
      b.track().readyState = "ended";
      const woke = b.wake(SHORT);
      const question = await b.asksAgain();
      if (refuses) await question.refuse();
      await b.run(ANSWER_MS);
      expect(await woke).toBe("press");
    }
  });
});

// The browser can refuse because the page went away again: no member did that.
describe("a question of the page itself that the browser refused in an earlier return", () => {
  const refusedBefore = async () => {
    const b = await running({ answers: false });
    b.track().muted = true;
    const first = b.wake(SHORT);
    const question = await b.asksAgain();
    await question.refuse();
    await first;
    return b;
  };

  it("counts no more when the microphone works again", async () => {
    const b = await refusedBefore();
    b.track().muted = false;
    expect(await b.wake(SHORT)).toBe("ready");
    expect(await micOf(b)).toBe(b.track());
  });

  it("is asked again when it does not", async () => {
    const b = await refusedBefore();
    const woke = b.wake(SHORT);
    const question = await b.asksAgain();
    await question.allow();
    await b.run(ANSWER_MS);
    expect(await woke).toBe("newMic");
    expect(await micOf(b)).toBe(question.tracks[0]);
  });
});

it("a press that comes while an older return still looks at the permission keeps its own question", async () => {
  const granted = Promise.withResolvers<boolean>();
  const b = await running({ granted: granted.promise });
  b.track().readyState = "ended";
  void b.devices.wake(LONG);
  await b.run(ANSWER_MS);
  b.devices.open();
  granted.resolve(true);
  await b.run(ANSWER_MS);
  expect(b.questions).toHaveLength(2);
  expect(await micOf(b)).toBe(b.questions[1].tracks[0]);
});

it("sound and microphone are both replaced when neither goes on", async () => {
  const b = await running();
  b.audios[0].runs = false;
  b.track().readyState = "ended";
  expect(await b.wake(SHORT)).toBe("newBoth");
  expect(b.devices.audio).toBe(b.audios[1] as unknown as AudioContext);
  expect(live(b)).toEqual([false, true]);
});

describe("the press", () => {
  // A phone allows the sound and the question only inside it.
  it("takes new sound and a new microphone at once, in place of the old ones", async () => {
    const b = await running();
    b.devices.open();
    expect([b.audios.length, b.questions.length]).toEqual([2, 2]);
    await microtasks();
    expect(b.audios.map(({ state }) => state)).toEqual(["closed", "running"]);
    expect(live(b)).toEqual([false, true]);
    expect(await micOf(b)).toBe(b.questions[1].tracks[0]);
    expect(await b.wake(LONG)).toBe("ready");
  });

  it("waits for the member's answer to the question, however long, and a refusal has its reason", async () => {
    for (const allows of [true, false]) {
      const b = browser({ answers: false });
      b.devices.open();
      let settled = false;
      const woke = b.devices.wake(LONG);
      woke.then(
        () => (settled = true),
        () => (settled = true),
      );
      await b.run(60_000);
      expect([settled, b.questions.length]).toEqual([false, 1]);
      if (allows) {
        await b.questions[0].allow();
        await b.run(WAKE_WAIT_MS);
        expect(await woke).toBe("ready");
        continue;
      }
      await b.questions[0].refuse();
      await b.run(WAKE_WAIT_MS);
      const error = await woke.catch((e: unknown) => e);
      expect(error).toBeInstanceOf(CallStartError);
      const end = { kind: "mic", problem: "refused" } as const;
      expect((error as CallStartError).end).toEqual(end);
      const same = await b.devices.mic().catch((e: unknown) => e);
      expect((same as CallStartError).end).toEqual(end);
    }
  });
});

describe("the microphone goes off", () => {
  it("when the call stops, and the sound stays; and both when the call ends", async () => {
    const b = await running();
    b.devices.stopMic();
    await microtasks();
    expect([live(b), b.audios[0].state]).toEqual([[false], "running"]);

    const over = await running();
    over.devices.release();
    await microtasks();
    expect([live(over), over.audios[0].state]).toEqual([[false], "closed"]);
  });

  // The phone's microphone sign would stay on with no call.
  it("also when the member's answer comes after that, or after a newer question", async () => {
    const after: [string, (b: ReturnType<typeof browser>) => void][] = [
      ["stopMic", (b) => b.devices.stopMic()],
      ["release", (b) => b.devices.release()],
      ["open", (b) => b.devices.open()],
    ];
    for (const [what, then] of after) {
      const b = browser({ answers: false });
      b.devices.open();
      then(b);
      await b.questions[0].allow();
      expect({ what, live: live(b)[0] }).toEqual({ what, live: false });
    }

    const byItself = await running({ answers: false });
    byItself.track().readyState = "ended";
    const woke = byItself.wake(SHORT);
    const question = await byItself.asksAgain();
    byItself.devices.stopMic();
    await question.allow();
    expect(live(byItself)).toEqual([false, false]);
    await byItself.run(ANSWER_MS);
    await woke.catch(() => {});
  });
});

// Our phone app keeps Android's microphone service while the call has one. Behind
// the lock, a service that ends does not start again.
describe("the call hears whether it has a microphone", () => {
  it("from the member's yes until it goes off, once each, and again after the press on Continue", async () => {
    const b = browser({ answers: false });
    b.devices.open();
    await b.run(100);
    expect(b.told).toEqual([]);
    await b.questions[0].allow();
    expect(b.told).toEqual(["on"]);
    b.devices.stopMic();
    expect(b.told).toEqual(["on", "off"]);
    b.devices.open();
    expect(b.told).toEqual(["on", "off"]);
    await b.questions[1].allow();
    b.devices.release();
    b.devices.release();
    expect(b.told).toEqual(["on", "off", "on", "off"]);
  });

  it("nothing when the member says no, or says yes too late", async () => {
    const refused = browser({ answers: false });
    refused.devices.open();
    await refused.questions[0].refuse();
    refused.devices.release();
    const late = browser({ answers: false });
    late.devices.open();
    late.devices.stopMic();
    await late.questions[0].allow();
    late.devices.release();
    expect([refused.told, late.told]).toEqual([[], []]);
  });

  it("nothing when a new microphone takes the place of the old one", async () => {
    const b = await running();
    b.track().readyState = "ended";
    expect(await b.wake(SHORT)).toBe("newMic");
    expect(b.told).toEqual(["on"]);
    b.devices.release();
    expect(b.told).toEqual(["on", "off"]);
  });
});
