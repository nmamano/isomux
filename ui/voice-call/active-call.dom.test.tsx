// A call in the page (task d49f6630): what goes to the office, what of the
// office's frames the call takes, and the chime. What the call makes of them
// is call.test.ts; the bar is CallBar.dom.test.tsx.

import { afterAll, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const {
  AGENT_ID,
  OTHER_ID,
  agentIs,
  answer,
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
const { translatorFor } = await import("../../shared/i18n/translate.ts");
const { fireEvent } = await import("@testing-library/react");

setUpCalls();

// Kept: the harness closes the window before this file's afterAll runs.
const doc = document;
let hidden = false;
Object.defineProperty(doc, "hidden", {
  configurable: true,
  get: () => hidden,
});
afterAll(() => {
  delete (doc as { hidden?: boolean }).hidden;
});

it("spoken words go to the agent marked as a call, typed ones do not, and the voice tells the answers to both", async () => {
  const { container } = await openChat();
  await call(container);
  await say("We are out of milk.");
  expect(world.sent).toMatchObject([
    { text: "We are out of milk.", call: true },
  ]);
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

it("words that the office refuses twice go behind the draft, and the voice says so", async () => {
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
