// A call in the page (task d49f6630): what goes to the office, what of the
// office's frames the call takes, and the chime. What the call makes of them
// is call.test.ts; the bar is CallBar.dom.test.tsx.

import { afterAll, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const {
  AGENT_ID,
  OTHER_ID,
  LOUD,
  READ_MS,
  agentIs,
  answer,
  bar,
  barButton,
  barState,
  call,
  click,
  entryOf,
  frame,
  fullState,
  openChat,
  pass,
  say,
  setUpCalls,
  told,
  world,
} = await import("../test-support/call-fixture.tsx");
const { REPORT_EVERY_MS } = await import("./call-report.ts");
const { NO_WORDS_MS } = await import("./call.ts");
const { translatorFor } = await import("../../shared/i18n/translate.ts");
const { withOfficeVoice } =
  await import("../test-support/language-fixture.tsx");
const { fireEvent } = await import("@testing-library/react");
const { DEFAULT_VOICE_NAMES } = await import("../../shared/voice.ts");

type AgentVoiceNames = import("../../shared/voice.ts").AgentVoiceNames;

setUpCalls();

// Kept: the harness closes the window before this file's afterAll runs.
const doc = document;
let hidden = false;
Object.defineProperty(doc, "hidden", {
  configurable: true,
  get: () => hidden,
});
Object.defineProperty(doc, "visibilityState", {
  configurable: true,
  get: () => (hidden ? "hidden" : "visible"),
});
afterAll(() => {
  const own = doc as { hidden?: boolean; visibilityState?: string };
  delete own.hidden;
  delete own.visibilityState;
});

it("spoken words go to the agent marked as a call, typed ones do not, and the answers to both are read out", async () => {
  const { container } = await openChat();
  await call(container);
  await say("We are out of milk.");
  expect(world.sent).toMatchObject([
    { text: "We are out of milk.", call: true },
  ]);
  // The member hears that they were heard.
  await pass(1_500);
  expect(world.chimes).toBe(1);
  await answer(world.sent[0].clientMessageId, "Milk is on the list.");
  expect(told()).toEqual(["Milk is on the list."]);

  const box = container.querySelector("textarea")!;
  fireEvent.change(box, { target: { value: "And bread" } });
  fireEvent.keyDown(box, { key: "Enter" });
  await pass(200);
  expect(world.sent).toHaveLength(2);
  expect(world.sent[1]).toMatchObject({ text: "And bread" });
  expect(world.sent[1].call).toBeUndefined();
  await answer(world.sent[1].clientMessageId, "Bread too.");
  expect(told()).toEqual(["Milk is on the list.", "Bread too."]);
  // Google's model talks too, and nobody hears it.
  expect(world.elements).toEqual([]);
});

it("an answer is read in the member's own voice of Google, or else in the office's", async () => {
  const { container, pick } = await openChat({
    voiceInput: "google",
    voiceName: "Puck",
  });
  await call(container);
  await say("What is left?");
  await answer(world.sent[0].clientMessageId, "Two eggs.");
  // A change on another device counts for the next answer.
  await pick({ voiceName: "Zephyr" });
  await pass(2_000);
  await say("And bread?");
  await answer(world.sent[1].clientMessageId, "No bread.");
  // An owner sets a voice for the office: the member's own still wins.
  await frame({
    type: "session_context",
    context: withOfficeVoice({ voiceName: "Leda" }).sessionContext!,
  });
  await pass(2_000);
  await say("And rice?");
  await answer(world.sent[2].clientMessageId, "Some rice.");
  // With no pick of a voice it is the office's, although OpenAI reads the chat
  // aloud to this member.
  await pick({ voiceName: undefined, voiceOutput: "openai" });
  await pass(2_000);
  await say("And tea?");
  await answer(world.sent[3].clientMessageId, "No tea.");
  expect(world.readings.map(({ voice }) => voice)).toEqual([
    "Puck",
    "Zephyr",
    "Zephyr",
    "Leda",
  ]);
});

it("Google gets the member's language at each session, so a new pick counts from the next one", async () => {
  const { container, pick } = await openChat({ language: "ca" });
  await call(container);
  await pick({ language: "es" });
  expect(world.offers).toHaveLength(1);
  // A session that hears nothing is replaced.
  world.loud = LOUD;
  await pass(2 * NO_WORDS_MS);
  expect(bar(container)?.getAttribute("data-call-bar")).toBe("live");
  expect(world.offers).toMatchObject([
    { body: { language: "ca-ES" } },
    { body: { language: "es-ES" } },
  ]);
});

// Task 0aa92b5d. The chat's Speak buttons and the call, through one office.
it("an agent's own voice reads its replies in the chat and in a call, before the member's; cleared, the member's is back", async () => {
  const { container, openOther } = await openChat(
    { voiceInput: "google", voiceOutput: "openai", voiceName: "Puck" },
    { voiceNames: { google: "Zephyr", openai: "cedar" } },
  );
  // Speak on the last reply of the chat.
  const speak = async () => {
    const replies =
      container.querySelectorAll<HTMLElement>("[data-agent-reply]");
    expect(replies.length).toBeGreaterThan(0);
    await click(replies[replies.length - 1].querySelector("button"));
    await pass(READ_MS + 500);
  };
  const heard = () => {
    const last = world.readings.at(-1);
    return [last?.text, last?.provider, last?.voice];
  };
  const voicesAre = (voiceNames: AgentVoiceNames) =>
    frame({
      type: "agent_updated",
      agentId: AGENT_ID,
      changes: { voiceNames },
    });
  // The reply that a handoff carried into the chat is a card of its own.
  await frame(
    entryOf("system", "Carried.", { metadata: { carriedReply: true } }),
  );
  await speak();
  expect(heard()).toEqual(["Carried.", "openai", "cedar"]);

  await call(container);
  await say("What is left?");
  await answer(world.sent[0].clientMessageId, "Two eggs.");
  expect(heard()).toEqual(["Two eggs.", "google", "Zephyr"]);
  await voicesAre({});
  await pass(2_000);
  await say("And bread?");
  await answer(world.sent[1].clientMessageId, "No bread.");
  expect(heard()).toEqual(["No bread.", "google", "Puck"]);

  // An ordinary reply, by the agent with a voice and by one with none.
  await voicesAre({ openai: "sage" });
  await speak();
  expect(heard()).toEqual(["No bread.", "openai", "sage"]);
  await frame(entryOf("text", "Other here.", { agentId: OTHER_ID }));
  await openOther();
  await speak();
  expect(heard()).toEqual([
    "Other here.",
    "openai",
    DEFAULT_VOICE_NAMES.openai,
  ]);
});

it("the agent learns what the member heard of an answer that they spoke over", async () => {
  const { container } = await openChat();
  await call(container);
  await say("What is left?");
  const words = "Two eggs and bread and milk.";
  await frame(
    entryOf("user_message", "words", {
      metadata: { clientMessageId: world.sent[0].clientMessageId },
    }),
    agentIs("thinking"),
    entryOf("text", words),
    agentIs("waiting_for_response"),
  );
  while (barState(container) !== "speaking") await pass(100);
  await pass(400);
  await say("Stop, please.");
  expect(world.sent[1]).toMatchObject({
    text: "Stop, please.",
    callHeard: expect.stringMatching(/^Two /),
  });
});

// A chat with nothing in it when the call starts: a new conversation, or one
// that still loads. A past conversation that the member opens comes over the
// same frames.
it("tells nothing of entries that are older than the call, or of another agent", async () => {
  const { container } = await openChat();
  await call(container);
  const timestamp = Date.now() - 3_600_000;
  await frame(
    entryOf("user_message", "Old question", { timestamp }),
    entryOf("text", "Old answer", { timestamp }),
  );
  await say("What is left?");
  await frame(entryOf("text", "Not for you", { agentId: OTHER_ID }));
  await answer(world.sent[0].clientMessageId, "Two eggs.");
  expect(told()).toEqual(["Two eggs."]);
});

// After a gap the agent's state comes before the entries of the turn that
// ended meanwhile.
it("tells the answer of a turn that ended while the page was offline", async () => {
  const { container } = await openChat();
  await call(container);
  await say("What is left?");
  const [{ clientMessageId }] = world.sent;
  await frame(
    entryOf("user_message", "words", { metadata: { clientMessageId } }),
    agentIs("thinking"),
  );
  await frame(
    fullState({ state: "waiting_for_response" }),
    agentIs("waiting_for_response"),
  );
  await pass(1_000);
  await frame(entryOf("text", "Two eggs."), {
    type: "log_open_done",
    agentId: AGENT_ID,
    requestId: "r1",
  });
  await pass(2_500);
  expect(told()).toEqual(["Two eggs."]);
  expect(barState(container)).toBe("listening");
});

// An empty chat cuts the agent's turn. The chat of another agent does not, and
// neither does the old chat that comes back after an edit that failed.
it("the call goes on with the agent's next session, and only the agent's own new chat cuts its turn", async () => {
  const { container } = await openChat();
  await call(container);
  const failed = translatorFor("en").t("call.say.failed");
  const asks = async (words: string) => {
    await say(words);
    const { clientMessageId } = world.sent.at(-1)!;
    await frame(
      entryOf("user_message", "words", { metadata: { clientMessageId } }),
      agentIs("thinking"),
      entryOf("tool_call", "Bash"),
    );
  };

  await asks("Hand yourself off.");
  await frame({ type: "clear_logs", agentId: AGENT_ID }, agentIs("idle"));
  await pass(2_500);
  expect(told()).toEqual([]);
  await frame(
    entryOf("user_message", "note", {
      metadata: { sender_agent_id: AGENT_ID, handoff: true },
    }),
    agentIs("thinking"),
    entryOf("text", "I am back."),
    agentIs("waiting_for_response"),
  );
  await pass(5_000);
  expect(told()).toEqual(["I am back."]);

  await asks("What is left?");
  await frame(
    { type: "clear_logs", agentId: OTHER_ID },
    agentIs("waiting_for_response"),
  );
  await pass(5_000);
  expect(told()).toEqual(["I am back.", failed]);

  // Another member's edit, which fails.
  await frame(
    entryOf("user_message", "words", { metadata: { username: "Mia" } }),
    agentIs("thinking"),
    { type: "clear_logs", agentId: AGENT_ID, rollback: true },
    entryOf("error", "boom"),
    agentIs("waiting_for_response"),
  );
  await pass(5_000);
  expect(told()).toEqual(["I am back.", failed]);
});

// The agent ended the call (agents.endCall): the entry comes live, or after a
// gap, when the agent's state comes before it.
it.each(["live", "after a reconnect"])(
  "the bar closes when the agent ended the call and its goodbye was read: %s",
  async (way) => {
    const { container } = await openChat();
    await call(container);
    await say("Okay, end the call.");
    const [{ clientMessageId }] = world.sent;
    await frame(
      entryOf("user_message", "words", { metadata: { clientMessageId } }),
      agentIs("thinking"),
    );
    const rest = [
      entryOf("system", "line", {
        message: [{ key: "systemEntries.callEnding" }],
      }),
      entryOf("text", "Goodbye."),
    ];
    if (way === "live") await frame(...rest, agentIs("waiting_for_response"));
    else {
      await frame(fullState({ state: "waiting_for_response" }));
      await pass(1_000);
      await frame(...rest, {
        type: "log_open_done",
        agentId: AGENT_ID,
        requestId: "r1",
      });
    }
    while (barState(container) !== "speaking") await pass(100);
    expect(told()).toEqual(["Goodbye."]);
    expect(bar(container)?.getAttribute("data-call-bar")).toBe("live");
    await pass(READ_MS + 1_500);
    // No reason stays on the bar, as after Hang up.
    expect(bar(container)).toBeNull();
    expect(world.tracks.every((track) => track.stopped)).toBe(true);
  },
);

it("words that the office refuses twice go behind the draft, and a line says so", async () => {
  const { container } = await openChat();
  const box = () => container.querySelector("textarea")!;
  fireEvent.change(box(), { target: { value: "Dear team," } });
  await call(container);
  world.refuse = 2;
  await say("please buy milk");
  await pass(3_000);
  expect(world.sent.map((m) => m.clientMessageId)).toEqual(
    Array(2).fill(world.sent[0].clientMessageId),
  );
  expect(box().value).toBe("Dear team, please buy milk");
  expect(told()).toEqual([translatorFor("en").t("call.say.notSent")]);
});

// The answer to newer words is told together with the one before it. A typed
// message that the office refused gets no answer, so nothing waits for it. It
// is the member's own again when they send it again.
it("an answer does not wait for a typed message that the office refused", async () => {
  const { container } = await openChat();
  await call(container);
  await say("What is left?");
  const [{ clientMessageId }] = world.sent;
  await frame(
    entryOf("user_message", "words", { metadata: { clientMessageId } }),
    agentIs("thinking"),
  );
  world.refuse = 1;
  const box = container.querySelector("textarea")!;
  fireEvent.change(box, { target: { value: "And bread?" } });
  fireEvent.keyDown(box, { key: "Enter" });
  await pass(200);
  expect(world.sent).toHaveLength(2);
  await frame(entryOf("text", "Two eggs."), agentIs("waiting_for_response"));
  await pass(3_000);
  expect(told()).toEqual(["Two eggs."]);

  await click(container.querySelector("[data-outbox-action='resend']")!);
  await pass(200);
  expect(world.sent.map((m) => m.clientMessageId)).toEqual([
    clientMessageId,
    world.sent[1].clientMessageId,
    world.sent[1].clientMessageId,
  ]);
  await answer(world.sent[2].clientMessageId, "And bread.");
  expect(told()).toEqual(["Two eggs.", "And bread."]);
});

it("the chime of the agent on the phone is silent, and comes back after the call", async () => {
  hidden = true;
  const { container } = await openChat({
    voiceInput: "google",
    notifRooms: ["r1"],
  });
  const turnEnd = async () => {
    const before = world.chimes;
    await frame(agentIs("thinking"));
    await frame(agentIs("waiting_for_response"));
    return world.chimes > before;
  };
  // The first click lets the page play sound.
  await click(container);
  await call(container);
  const during = await turnEnd();
  await click(barButton(container, "hang-up"));
  expect({ during, after: await turnEnd() }).toEqual({
    during: false,
    after: true,
  });
  hidden = false;
});

it("the server log gets the call in pieces, with one id, and the end of it at once", async () => {
  const { container } = await openChat();
  await call(container);
  await pass(REPORT_EVERY_MS + 200);
  expect(world.reports).toHaveLength(1);
  // The member locks the phone.
  hidden = true;
  fireEvent(doc, new Event("visibilitychange"));
  hidden = false;
  fireEvent(doc, new Event("visibilitychange"));
  world.loud = LOUD;
  await pass(500);
  world.loud = 0;
  await say("Buy milk");
  await click(barButton(container, "hang-up"));
  const names = world.reports.flatMap(({ events }) =>
    events.map((e) => ("reason" in e ? `${e.name} ${e.reason}` : e.name)),
  );
  expect(names).toEqual([
    "start",
    "live",
    "page hidden",
    "page shown",
    "turn",
    "heard",
    "words sent",
    "sent",
    "end hungUp",
  ]);
  // Measured, not made up.
  const heard = world.reports
    .flatMap(({ events }) => events)
    .find((e) => e.name === "heard")!;
  expect(heard.peak).toBeCloseTo(LOUD, 2);
  expect(heard.sound).toBeGreaterThanOrEqual(0.4);
  // Each moment is measured once: more often, the noise would rise with it.
  expect(heard.noise).toBeLessThan(0.005);
  expect(JSON.stringify(world.reports)).not.toContain("milk");
  const ids = new Set(world.reports.map(({ callId }) => callId));
  expect(ids.size).toBe(1);
  expect([...ids][0]).toMatch(/^[0-9a-f]{8}$/);
  await pass(3 * REPORT_EVERY_MS);
  expect(names).toHaveLength(9);

  await call(container);
  await click(barButton(container, "hang-up"));
  expect(ids).not.toContain(world.reports.at(-1)!.callId);
});

// An iPhone stops the sound for a phone call or a locked screen.
it("asks for the sound to go on while it is stopped, and no longer than the call", async () => {
  const { container } = await openChat();
  await call(container);
  // The one of the call, not of the chime.
  const contexts = world.audio.filter(({ state }) => state === "running");
  await pass(2_000);
  const before = world.resumes;
  for (const audio of contexts) audio.state = "interrupted";
  await pass(4_000);
  expect(barState(container)).toBe("noMic");
  const asked = world.resumes - before;
  expect(asked).toBeGreaterThanOrEqual(3);
  expect(asked).toBeLessThanOrEqual(5);
  for (const audio of contexts) audio.state = "running";
  await pass(1_000);
  expect(barState(container)).toBe("listening");

  for (const audio of contexts) audio.state = "interrupted";
  await click(barButton(container, "hang-up"));
  const after = world.resumes;
  await pass(3_000);
  expect(world.resumes).toBe(after);
});
