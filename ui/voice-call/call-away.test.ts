// A call whose page goes out of sight and comes back (task daf8a779): what
// stops meanwhile, how the call comes back, and when it waits for the member's
// press. The page's own sound and microphone are call-devices.test.ts.

import { describe, expect, it } from "bun:test";
import {
  desk,
  lineOf,
  microtasks,
  SAID_MS,
  SENT_MS,
  text,
  user,
} from "../test-support/voice-call-desk.ts";
import {
  AUTO_BACK_MS,
  AWAY_RETRY_MS,
  BACK_LIMIT_MS,
  BACK_RETRY_MS,
  BACK_TRY_MS,
  CallStartError,
  EXCHANGES_PER_SESSION,
  JOIN_WAIT_MS,
  JUST_BACK_MS,
  MIC_GONE_MS,
  NO_WORDS_MS,
  SILENCE_ENDS_MS,
  UPDATE_AFTER_MS,
} from "./call.ts";

type Desk = ReturnType<typeof desk>;

const STORY = [
  "The first train goes at six. ",
  "The second one goes at seven and stops twice. ",
  "The last one goes at nine.",
];

async function started(opts?: Parameters<typeof desk>[0]): Promise<Desk> {
  const d = desk(opts);
  await d.start();
  return d;
}

// An answer that nobody asked for is given to read.
async function given(d: Desk, answer: string): Promise<void> {
  await d.turn(null, text(answer));
  await d.run(JOIN_WAIT_MS);
  expect(d.reading.text).toBe(answer);
}

// The sessions that can hear the member now.
const hearing = (d: Desk) =>
  d.connects.filter(
    ({ voice }) => voice.activated > 0 && voice.ended === 0 && !voice.muted,
  );

const phase = (d: Desk) => d.call.view.phase;

describe("while the page is out of sight on an iPhone", () => {
  it("nothing is heard, read or replaced, and the quiet does not end the call", async () => {
    const d = await started();
    for (let i = 1; i < EXCHANGES_PER_SESSION; i++)
      await d.exchange(`Question ${i}`, `Answer ${i}.`);
    d.begins();
    const { connects, tones } = d;
    const before = [connects.length, tones.length, d.said().length];
    d.hide();
    expect(hearing(d)).toHaveLength(0);
    // With these the session is due for a new one, and a tone is too.
    connects[0].voice.events.onWords("And the trains?");
    // Google asks for one too.
    connects[0].voice.events.onReplace();
    await d.run(SENT_MS + 3_000);
    d.entry(user({ clientMessageId: d.sent.at(-1)!.id }));
    d.agent(true);
    d.entry(text("They run."));
    await d.run(UPDATE_AFTER_MS + 2_000);
    d.agent(false);
    await d.run(SILENCE_ENDS_MS + 5_000);
    expect(hearing(d)).toHaveLength(0);
    expect([connects.length, tones.length, d.said().length]).toEqual(before);

    await d.show();
    await d.run(SAID_MS);
    expect(phase(d)).toBe("live");
    expect(d.said().slice(before[2])).toEqual(["They run."]);
  });

  it("the member's last words still go to the agent, and the answer waits for the return", async () => {
    const d = await started();
    d.begins();
    await d.run(500);
    d.hide();
    await d.run(500);
    d.connects[0].voice.events.onWords("When does it go");
    await d.run(SENT_MS + 3_000);
    expect(d.texts()).toEqual(["When does it go"]);
    await d.turn(user({ clientMessageId: d.sent[0].id }), text("At six."));
    expect(d.said()).toEqual([]);
    await d.show();
    await d.run(SAID_MS);
    expect(d.said()).toEqual(["At six."]);
  });

  it("a connection that breaks does not end the call, and words that it had written go", async () => {
    const d = await started();
    d.begins();
    d.voice.events.onHearing("When does it");
    d.hide();
    d.connects[0].voice.events.onLost();
    await d.run(SENT_MS + 3_000);
    expect(phase(d)).toBe("reconnecting");
    expect(d.texts()).toEqual(["When does it"]);
    await d.show();
    await d.run(200);
    expect(phase(d)).toBe("live");
    expect(hearing(d)).toEqual([d.connects[1]]);
  });

  // iOS does not freeze every page.
  it("the microphone and Google's session do not stay open for good", async () => {
    const d = await started();
    d.hide();
    await d.run(AUTO_BACK_MS - 5_000);
    expect([phase(d), d.micStops()]).toEqual(["reconnecting", 0]);
    await d.run(6_000);
    expect([phase(d), d.micStops()]).toEqual(["stopped", 1]);
    expect(d.connects.map(({ voice }) => voice.ended)).toEqual([1]);
  });

  it("the agent can end the call: its last words are read after the return", async () => {
    const d = await started();
    const id = await d.ask("Tell me the time and hang up");
    d.hide();
    await d.turn(
      user({ clientMessageId: id }),
      {
        kind: "system",
        content: "line",
        message: [{ key: "systemEntries.callEnding" } as never],
      },
      text("It is six. Goodbye."),
    );
    await d.run(10_000);
    expect(phase(d)).toBe("reconnecting");
    await d.show();
    await d.run(SAID_MS);
    expect(d.said()).toEqual(["It is six. Goodbye."]);
    await d.tells();
    await d.run(SAID_MS);
    expect(d.call.view.end).toEqual({ kind: "hungUp" });
  });
});

describe("what was being read when the page went away", () => {
  it("is read on after the return, from the start of its sentence", async () => {
    const d = await started();
    await given(d, STORY.join(""));
    await d.plays(STORY[0].length + 12);
    const old = d.reading;
    d.hide();
    expect(old.stopped).toBe(true);
    // An answer from meanwhile comes behind it.
    await d.turn(null, text("It rains."));
    await d.run(5_000);
    expect(d.readings).toHaveLength(1);
    await d.show();
    await d.run(SAID_MS);
    expect(d.said().slice(1).join(" ")).toStartWith(STORY[1] + STORY[2]);
    await d.tells();
    await d.run(JOIN_WAIT_MS + SAID_MS);
    await d.tellsAny();
    await d.run(JOIN_WAIT_MS + SAID_MS);
    const said = d.said().slice(1).join(" ");
    expect(said).toBe(`${STORY[1]}${STORY[2]} It rains.`);
  });

  it("is read from its start when nothing of it had sounded, and a line of the office always", async () => {
    const d = await started();
    await given(d, STORY.join(""));
    d.hide();
    await d.show();
    await d.run(SAID_MS);
    expect(d.said()).toEqual([STORY.join(""), STORY.join("")]);

    const asks = await started();
    asks.agent(true, true);
    await asks.run(SAID_MS);
    const line = lineOf("prompt");
    expect(asks.said()).toEqual([line]);
    await asks.plays(5);
    asks.hide();
    await asks.show();
    await asks.run(SAID_MS);
    expect(asks.said()).toEqual([line, line]);
  });

  it("is not read on when the member's last words came meanwhile, and the agent learns how far they heard", async () => {
    const d = await started();
    await given(d, STORY.join(""));
    await d.plays(STORY[0].length);
    d.begins();
    d.hide();
    await d.run(300);
    d.connects[0].voice.events.onWords("Thanks, that is enough");
    await d.run(SENT_MS + 3_000);
    expect(d.sent).toMatchObject([
      { text: "Thanks, that is enough", heard: STORY[0].trim() },
    ]);
    await d.show();
    await d.run(JOIN_WAIT_MS + SAID_MS);
    expect(d.readings).toHaveLength(1);
  });

  // Words after a quiet return are not about a reading that was cut.
  it("does not count as spoken over", async () => {
    const d = await started();
    await given(d, STORY.join(""));
    await d.plays(STORY[0].length + 12);
    d.hide();
    await d.show();
    await d.run(SAID_MS);
    await d.tells();
    await d.run(1_000);
    await d.ask("Thank you");
    expect(d.sent[0].heard).toBeUndefined();
  });
});

describe("the return", () => {
  // After a freeze the state of the old connection proves nothing.
  it("takes a new session, also when the old one looks fine, and nothing is heard or read before it is there", async () => {
    const d = await started({ holdLater: true, holdWakes: true });
    d.hide();
    d.sleep(30_000);
    await d.turn(null, text("It rains."));
    await d.show();
    expect(d.wakes).toHaveLength(1);
    expect(d.wakes[0].awayMs).toBeGreaterThanOrEqual(30_000);
    await d.run(JOIN_WAIT_MS);
    expect(d.connects).toHaveLength(1);
    await d.wakes[0].answer("ready");
    await d.run(1_000);
    expect(d.connects).toHaveLength(2);
    expect([phase(d), hearing(d).length]).toEqual(["reconnecting", 0]);
    expect(d.said()).toEqual([]);

    await d.connects[1].open();
    await d.run(200);
    expect([phase(d), d.call.view.activity]).toEqual(["live", "listening"]);
    expect(d.voice).toBe(d.connects[1].voice);
    await d.run(SAID_MS);
    expect(d.said()).toEqual(["It rains."]);
    await d.tells();
    await d.ask("Thanks");
    expect(d.notes("back", "woke", "stopped", "swap", "end")).toEqual([
      "back",
      "woke ready",
      "swap",
    ]);
  });

  it("starts with a clean slate: no line about a deaf session, and the whole time before a quiet call ends", async () => {
    const d = await started();
    await d.sound(NO_WORDS_MS + 500);
    await d.sound(NO_WORDS_MS + 500);
    expect(d.call.view.activity).toBe("noWords");
    await d.run(SILENCE_ENDS_MS - 20_000);
    d.hide();
    await d.run(30_000);
    await d.show();
    await d.run(SILENCE_ENDS_MS - 5_000);
    expect(d.call.view).toMatchObject({ phase: "live", activity: "listening" });
    await d.run(10_000);
    expect(d.call.view.end).toEqual({ kind: "silence" });
  });

  it("can replace a deaf session at once, also when that failed just before the page went away", async () => {
    const d = await started({ holdLater: true });
    await d.sound(NO_WORDS_MS + 500);
    await d.connects[1].fail(new Error("no"));
    d.hide();
    await d.show();
    await d.connects[2].open();
    await d.sound(NO_WORDS_MS + 500);
    expect(d.connects).toHaveLength(4);
    expect(d.call.view.activity).toBe("listening");
  });

  it("keeps the member's own mute, and a press on it opens no session that is on its way out", async () => {
    const d = await started({ holdLater: true });
    d.call.setMuted(true);
    d.hide();
    d.call.setMuted(false);
    expect(hearing(d)).toHaveLength(0);
    await d.show();
    d.call.setMuted(true);
    d.call.setMuted(false);
    expect(hearing(d)).toHaveLength(0);
    d.call.setMuted(true);
    await d.connects[1].open();
    expect(d.voice.muted).toBe(true);
    expect(d.call.view).toMatchObject({ phase: "live", muted: true });
    d.call.setMuted(false);
    expect(hearing(d)).toEqual([d.connects[1]]);
  });

  it.each([true, false])(
    "starts again when the page goes away in the middle of it, on an iPhone: %p",
    async (iPhone) => {
      const d = await started({ holdLater: true, holdWakes: true });
      d.hide();
      await d.show();
      d.hide(iPhone);
      await d.wakes[0].answer("ready");
      await d.run(1_000);
      expect(d.connects).toHaveLength(1);

      await d.show();
      await d.wakes[1].answer("ready");
      expect(d.connects).toHaveLength(2);
      d.hide(iPhone);
      await d.connects[1].open();
      await d.run(1_000);
      expect(hearing(d)).toHaveLength(0);
      expect(d.connects[1].voice.ended).toBe(1);

      await d.show();
      await d.wakes[2].answer("ready");
      await d.connects[2].open();
      await d.run(200);
      expect(phase(d)).toBe("live");
      expect(hearing(d)).toEqual([d.connects[2]]);
    },
  );

  it("works for a call that had not begun yet", async () => {
    const d = await started({ hold: 1 });
    d.hide();
    await d.connects[0].open();
    await d.run(1_000);
    expect(hearing(d)).toHaveLength(0);
    await d.show();
    await d.run(200);
    expect(phase(d)).toBe("live");
    expect(hearing(d)).toEqual([d.connects[1]]);
    expect(d.connects[0].voice.ended).toBe(1);

    // The question for the microphone, answered while the page was away.
    const asks = await started({ hold: 1 });
    asks.hide();
    await asks.connects[0].fail(new Error("socket"));
    expect(phase(asks)).not.toBe("ended");
    await asks.show();
    await asks.run(200);
    expect(phase(asks)).toBe("live");
  });
});

describe("a return that does not work at once", () => {
  // The network comes back later than the screen.
  it("tries again each second", async () => {
    const d = await started({ holdLater: true });
    d.hide();
    await d.show();
    const failures = [
      new Error("socket"),
      new CallStartError({ kind: "voice", failure: "failed" }),
      new CallStartError({ kind: "connection" }),
    ];
    for (const [i, why] of failures.entries()) {
      await d.connects[i + 1].fail(why);
      expect(phase(d)).toBe("reconnecting");
      await d.run(BACK_RETRY_MS + 200);
      expect(d.connects).toHaveLength(i + 3);
    }
    await d.connects[4].open();
    await d.run(200);
    expect(phase(d)).toBe("live");
    expect(d.micStops()).toBe(0);
  });

  it("stops when no try works, and closes what opens late", async () => {
    const d = await started({ holdLater: true });
    d.hide();
    await d.show();
    // A request on a socket that died in the sleep never ends.
    await d.run(BACK_TRY_MS + BACK_RETRY_MS + 200);
    expect(d.connects).toHaveLength(3);
    expect(phase(d)).toBe("reconnecting");
    await d.run(BACK_LIMIT_MS - BACK_TRY_MS - BACK_RETRY_MS);
    expect([phase(d), d.micStops()]).toEqual(["stopped", 1]);
    for (const { open } of d.connects.slice(1)) await open();
    const tries = d.connects.length;
    await d.run(SILENCE_ENDS_MS + 5_000);
    expect(phase(d)).toBe("stopped");
    expect(d.connects).toHaveLength(tries);
    expect(d.connects.map(({ voice }) => voice.ended)).toEqual(
      Array(tries).fill(1),
    );
  });

  it("stops when the page never gets its sound and microphone back", async () => {
    const d = await started({ holdWakes: true });
    d.hide();
    await d.show();
    await d.run(BACK_LIMIT_MS + 500);
    expect([phase(d), d.micStops()]).toEqual(["stopped", 1]);
    for (const wake of d.wakes) await wake.answer("ready");
    await d.run(1_000);
    expect(phase(d)).toBe("stopped");
    expect(d.connects).toHaveLength(1);
  });

  it("ends the call for a reason that no new try takes away", async () => {
    const end = { kind: "voice", failure: "quotaReached" } as const;
    const d = await started({ holdLater: true });
    d.hide();
    await d.show();
    await d.connects[1].fail(new CallStartError(end));
    expect(d.call.view).toMatchObject({ phase: "ended", end });
  });
});

describe("a call that waits for the press", () => {
  it("does so when the browser wants one, and reads what came meanwhile after it", async () => {
    const d = await started({ holdWakes: true });
    d.hide();
    await d.show();
    await d.wakes[0].answer("press");
    expect([phase(d), d.micStops()]).toEqual(["stopped", 1]);
    expect(d.connects.map(({ voice }) => voice.ended)).toEqual([1]);
    await d.turn(null, text("It rains."));
    // Out of sight and back again is no press.
    d.hide();
    await d.show();
    await d.run(SILENCE_ENDS_MS + 5_000);
    expect(phase(d)).toBe("stopped");
    expect([d.wakes.length, d.connects.length, d.said().length]).toEqual([
      1, 1, 0,
    ]);

    await d.press();
    // A second press finds nothing to do.
    await d.press();
    expect(d.wakes).toHaveLength(2);
    expect(phase(d)).toBe("reconnecting");
    // The browser asks for the microphone, and the member takes their time.
    await d.run(3 * BACK_LIMIT_MS);
    expect(phase(d)).toBe("reconnecting");
    await d.wakes[1].answer("newMic");
    await d.run(200);
    expect(phase(d)).toBe("live");
    expect(hearing(d)).toEqual([d.connects[1]]);
    await d.run(SAID_MS);
    expect(d.said()).toEqual(["It rains."]);
    expect(d.notes("back", "woke", "stopped")).toEqual([
      "back",
      "woke press",
      "stopped",
      "back",
      "woke newMic",
    ]);
  });

  it("ends with the reason when the member refuses the microphone after it", async () => {
    const end = { kind: "mic", problem: "refused" } as const;
    const d = await started({ holdWakes: true });
    d.hide();
    await d.show();
    await d.wakes[0].answer("press");
    await d.press();
    await d.wakes[1].fail(new CallStartError(end));
    expect(d.call.view).toMatchObject({ phase: "ended", end });
  });

  // The page's own clock can stand while the phone sleeps, and the time of day
  // can be set back.
  it("does so after a long time away, by the clock that saw more of it", async () => {
    const forgotten = await started();
    forgotten.hide();
    await forgotten.run(1_000);
    forgotten.sleep(AUTO_BACK_MS);
    await forgotten.show();
    expect(phase(forgotten)).toBe("stopped");
    expect([forgotten.wakes.length, forgotten.micStops()]).toEqual([0, 1]);
    expect(hearing(forgotten)).toHaveLength(0);

    const short = await started();
    short.hide();
    short.sleep(AUTO_BACK_MS - 5_000);
    await short.show();
    await short.run(200);
    expect(phase(short)).toBe("live");

    const setBack = await started();
    setBack.hide();
    setBack.sleep(-3_600_000);
    await setBack.run(20_000);
    await setBack.show();
    expect(setBack.wakes[0].awayMs).toBeGreaterThanOrEqual(20_000);
  });

  it("goes on with nothing when the call is not stopped", async () => {
    const d = await started();
    await d.press();
    await d.run(1_000);
    expect([d.wakes.length, d.connects.length, phase(d)]).toEqual([
      0,
      1,
      "live",
    ]);
  });
});

// A phone changes its network after the unlock, or ends the track late.
describe("just after the page is in sight again", () => {
  const losses: [string, (d: Desk) => void][] = [
    ["connection", (d) => d.voice.events.onLost()],
    ["microphone", (d) => d.voice.events.onMic("ended")],
  ];

  it.each(losses)(
    "a lost %s brings the call back, as its loss was a moment ago",
    async (_what, lose) => {
      for (const iPhone of [true, false]) {
        const d = await started();
        d.hide(iPhone);
        d.sleep(300_000);
        await d.show();
        await d.run(JUST_BACK_MS - 5_000);
        const [wakes, connects] = [d.wakes.length, d.connects.length];
        lose(d);
        await microtasks();
        await d.run(200);
        expect(d.wakes.slice(wakes).map(({ awayMs }) => awayMs)).toEqual([0]);
        expect(phase(d)).toBe("live");
        expect(d.connects).toHaveLength(connects + 1);
        expect(hearing(d)).toEqual([d.connects[connects]]);
      }
    },
  );

  it("a microphone that ends out of sight waits for the next return, also with the member's mute on", async () => {
    const d = await started();
    d.call.setMuted(true);
    d.hide(false);
    await d.show();
    d.hide(false);
    d.voice.events.onMic("ended");
    await d.run(1_000);
    expect(d.wakes).toHaveLength(0);
    await d.show();
    await d.run(200);
    expect([d.wakes.length, d.connects.length, phase(d)]).toEqual([
      1,
      2,
      "live",
    ]);
    expect(d.call.view.muted).toBe(true);
  });

  it("later, both are as in any call", async () => {
    const later = async () => {
      const d = await started();
      d.hide();
      await d.show();
      await d.run(JUST_BACK_MS + 1_000);
      return d;
    };
    const lost = await later();
    lost.voice.events.onLost();
    await lost.run(200);
    expect(lost.call.view.end).toEqual({ kind: "connection" });

    const noMic = await later();
    noMic.voice.events.onMic("ended");
    await noMic.run(MIC_GONE_MS + 500);
    expect(noMic.call.view).toMatchObject({ phase: "live", activity: "noMic" });
    expect(noMic.wakes).toHaveLength(1);
  });
});

describe("on a device where a call goes on out of sight", () => {
  it("nothing changes: the member is heard, the answer is read, and the quiet ends the call", async () => {
    const d = await started();
    await given(d, STORY.join(""));
    await d.plays(10);
    d.hide(false);
    await d.tells();
    await d.ask("Thanks");
    await d.show();
    await d.run(1_000);
    expect([d.connects.length, d.wakes.length]).toEqual([1, 0]);
    d.hide(false);
    d.entry(user({ clientMessageId: d.sent[0].id }));
    d.agent(true);
    d.agent(false);
    await d.run(SAID_MS);
    await d.tellsAny();
    await d.run(SILENCE_ENDS_MS + 5_000);
    expect(d.call.view.end).toEqual({ kind: "silence" });
  });

  // With the microphone that it has: nobody asks for one out of sight.
  it("a lost connection comes back by itself, however often a try fails, and the reading goes on", async () => {
    const d = await started({ holdLater: true });
    await given(d, STORY.join(""));
    await d.plays(STORY[0].length + 12);
    d.hide(false);
    d.voice.events.onLost();
    await d.run(200);
    for (const tries of [1, 2, 3]) {
      expect(d.connects).toHaveLength(1 + tries);
      await d.connects[tries].fail(new Error("no network"));
      await d.run(AWAY_RETRY_MS - 200);
      expect(d.connects).toHaveLength(1 + tries);
      await d.run(400);
    }
    expect([phase(d), d.readings.length]).toEqual(["reconnecting", 1]);
    await d.connects[4].open();
    await d.run(SAID_MS);
    expect([phase(d), d.wakes.length]).toEqual(["live", 0]);
    expect(hearing(d)).toEqual([d.connects[4]]);
    expect(d.said()[1]).toBe(STORY[1] + STORY[2]);
    // One failure in the log, not one for each try.
    expect(d.notes("lost", "openFailed", "swap", "back")).toEqual([
      "lost",
      "openFailed",
      "swap",
    ]);
  });

  it("a try that hangs makes room for the next one, and after a long time the call waits for the press", async () => {
    const d = await started({ holdLater: true });
    d.hide(false);
    d.voice.events.onLost();
    await d.run(BACK_TRY_MS);
    expect(d.connects).toHaveLength(2);
    await d.run(400);
    expect(d.connects).toHaveLength(3);
    await d.connects[1].open();
    expect(d.connects[1].voice).toMatchObject({ activated: 0, ended: 1 });
    await d.run(AUTO_BACK_MS);
    expect([phase(d), d.micStops()]).toEqual(["stopped", 1]);
    const { length } = d.connects;
    await d.run(60_000);
    expect(d.connects).toHaveLength(length);
  });

  // They speak into a network that is gone: the call takes that for a deaf
  // session, and the request for a new one hangs.
  it("a new session that was already on its way when the connection broke is a try like the others", async () => {
    const d = await started({ holdLater: true });
    d.hide(false);
    await d.sound(NO_WORDS_MS + 500);
    expect(d.connects).toHaveLength(2);
    d.voice.events.onLost();
    await d.run(BACK_TRY_MS + 1_000);
    const { length } = d.connects;
    expect(length).toBeGreaterThan(2);
    await d.connects[length - 1].open();
    await d.run(200);
    expect(phase(d)).toBe("live");
    expect(hearing(d)).toEqual([d.connects[length - 1]]);
  });

  it("a reason that no new try takes away ends it", async () => {
    const d = await started({ holdLater: true });
    d.hide(false);
    d.voice.events.onLost();
    await d.run(200);
    const end = { kind: "voice", failure: "quotaReached" } as const;
    await d.connects[1].fail(new CallStartError(end));
    expect(d.call.view.end).toEqual(end);
  });

  it("a page that is shown in the middle of a try takes the return with sound and microphone", async () => {
    const d = await started({ holdLater: true, holdWakes: true });
    d.hide(false);
    d.voice.events.onLost();
    await d.run(200);
    await d.show();
    expect(d.wakes).toHaveLength(1);
    await d.connects[1].open();
    expect(hearing(d)).toHaveLength(0);
    await d.wakes[0].answer("ready");
    await d.connects[2].open();
    await d.run(200);
    expect(phase(d)).toBe("live");
    expect(hearing(d)).toEqual([d.connects[2]]);
  });

  it("the first return gives the whole time before a quiet call ends", async () => {
    const d = await started();
    d.hide(false);
    await d.run(SILENCE_ENDS_MS - 5_000);
    d.voice.events.onLost();
    await d.run(SILENCE_ENDS_MS - 5_000);
    expect(phase(d)).toBe("live");
    await d.run(10_000);
    expect(d.call.view.end).toEqual({ kind: "silence" });
  });

  // A phone in a pocket, with nobody there.
  it.each([200, 10_000])(
    "a connection that breaks again each time after %p ms does not keep the microphone on for good",
    async (lives) => {
      const d = await started();
      d.hide(false);
      let since: number | null = null;
      for (let t = 0; t < AUTO_BACK_MS; t += 100) {
        await d.run(100);
        if (phase(d) !== "live") since = null;
        else if (d.now() - (since ??= d.now()) >= lives)
          d.voice.events.onLost();
        if (phase(d) === "ended") break;
      }
      expect(["ended", "stopped"]).toContain(phase(d));
      const seconds = (d.now() - 5_000_000) / 1_000;
      expect(d.connects.length).toBeLessThanOrEqual(
        2 + (seconds * 1_000) / AWAY_RETRY_MS,
      );
    },
  );

  // A computer that slept with the call in a tab behind another one: only then
  // the connection turns out to be gone, before or after the first tick.
  it.each([true, false])(
    "after a long sleep it does not listen again without the press, tick first: %p",
    async (tickFirst) => {
      const d = await started();
      d.hide(false);
      await d.run(1_000);
      d.sleep(AUTO_BACK_MS);
      const { events } = d.connects[0].voice;
      if (tickFirst) await d.run(100);
      events.onLost();
      await d.run(AWAY_RETRY_MS + 1_000);
      expect([phase(d), d.connects.length, d.micStops()]).toEqual([
        "stopped",
        1,
        1,
      ]);
    },
  );

  it("after a long sleep with the page in sight the call is as before", async () => {
    const d = await started();
    d.sleep(AUTO_BACK_MS);
    await d.run(1_000);
    expect(phase(d)).toBe("live");
    expect(hearing(d)).toEqual([d.connects[0]]);
  });
});
