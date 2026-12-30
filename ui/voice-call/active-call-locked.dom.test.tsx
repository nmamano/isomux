// The microphone of a call behind the lock of a phone (task fa2ece93), the
// whole way: the page's timers run once a second there.

import { expect, it } from "bun:test";
import { SPEECH_SAMPLE_RATE } from "../../shared/voice.ts";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const {
  LOUD,
  answer,
  barButton,
  call,
  click,
  google,
  openChat,
  pass,
  say,
  setUpCalls,
  told,
  world,
} = await import("../test-support/call-fixture.tsx");
const { NO_WORDS_MS } = await import("./call.ts");

setUpCalls();

const notes = () => world.reports.flatMap(({ events }) => events);
const begins = (transcript_id: string) =>
  google({
    transcript_id,
    source: "user",
    event_type: "output.transcript.start",
  });
async function ends(transcript_id: string, words: string) {
  await google({
    transcript_id,
    text: words,
    transcription_type: "final",
    event_type: "output.transcript.delta",
  });
  await google({ transcript_id, event_type: "output.transcript.stop" });
}

// Their sound falls between two looks at the microphone.
it("an answer waits for as long as the member speaks over it", async () => {
  const { container } = await openChat();
  await call(container);
  world.read = () => new Response(new Uint8Array(15 * 2 * SPEECH_SAMPLE_RATE));
  await say("What is left?");
  await answer(world.sent[0].clientMessageId, "Milk and eggs. ".repeat(15));
  expect(told()).toHaveLength(1);

  world.timers = "slow";
  await pass(1_000);
  world.loudAt = (at) => (at % 1_000 > 100 && at % 1_000 < 900 ? LOUD : 0);
  await begins("over");
  await pass(7_000);
  await ends("over", "No, tell me about the bread");
  await click(barButton(container, "hang-up"));
  const names = notes().map(({ name }) => name);
  expect(names).toContain("hold");
  expect(names).toContain("cut");
  expect(names).not.toContain("goOn");
  const turn = notes().findLast((e) => e.name === "heard")!;
  expect(turn.peak).toBeCloseTo(LOUD, 2);
  expect(turn.after).toBeGreaterThan(3);
});

it("a session that hears nothing is replaced", async () => {
  const { container } = await openChat();
  await call(container);
  world.timers = "slow";
  world.loud = LOUD;
  await pass(2 * NO_WORDS_MS);
  await click(barButton(container, "hang-up"));
  expect(notes()).toContainEqual(
    expect.objectContaining({ name: "replace", reason: "deaf" }),
  );
});

// A phone call: the page and its sound stand still, and the analyser keeps what
// was before.
it("old sound is not new after the phone froze the page", async () => {
  const { container } = await openChat();
  await call(container);
  await pass(1_000);
  const contexts = world.audio.filter(({ state }) => state === "running");
  const froze = performance.now() + 1_000;
  world.loudAt = (at) => (at < froze ? LOUD : 0);
  await pass(1_000);
  world.timers = "frozen";
  for (const audio of contexts) audio.state = "interrupted";
  await pass(5_000);
  for (const audio of contexts) audio.state = "running";
  world.timers = "all";
  await pass(200);
  await begins("after");
  await pass(200);
  await ends("after", "Hello");
  await click(barButton(container, "hang-up"));
  const turn = notes().findLast((e) => e.name === "heard")!;
  expect(turn.sound).toBeLessThanOrEqual(0.1);
});
