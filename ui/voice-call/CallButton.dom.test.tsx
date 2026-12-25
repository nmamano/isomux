// The button that calls an agent (task d49f6630), in the composer beside the
// mic: who gets it, and that a call takes the mic's place in every chat.

import { expect, it } from "bun:test";
import { setUpDomTestFile, stubGlobal } from "../test-support/dom.ts";

setUpDomTestFile();

const {
  AGENT_ID,
  FakePeer,
  barButton,
  call,
  callButton,
  click,
  openChat,
  setUpCalls,
  world,
} = await import("../test-support/call-fixture.tsx");
const { micButton } = await import("../test-support/openai-voice-fixture.tsx");

setUpCalls();

it("the button is there for Google on either row, in a browser that can call", async () => {
  for (const [prefs, shown] of [
    [{ voiceInput: "google" }, true],
    [{ voiceOutput: "google" }, true],
    [{}, false],
    [{ voiceInput: "openai" }, false],
  ] as const) {
    const view = await openChat(prefs);
    expect({ prefs, shown: callButton(view.container) !== null }).toEqual({
      prefs,
      shown,
    });
    view.unmount();
  }
  for (const [name, without, kept] of [
    ["isSecureContext", false, true],
    ["RTCPeerConnection", undefined, FakePeer],
  ] as const) {
    stubGlobal(name, without);
    const view = await openChat();
    expect({ name, shown: callButton(view.container) !== null }).toEqual({
      name,
      shown: false,
    });
    view.unmount();
    stubGlobal(name, kept);
  }
});

it("a call offers its session to the office for this agent, and hides the mic and the button in every chat", async () => {
  const { container, openOther } = await openChat();
  const composer = () => ({
    mic: micButton(container) !== null,
    call: callButton(container) !== null,
  });
  expect(composer()).toEqual({ mic: true, call: true });
  await call(container);
  expect(world.offers).toEqual([
    { url: `/api/agents/${AGENT_ID}/call`, body: { offerSdp: "v=0 offer" } },
  ]);
  expect(composer()).toEqual({ mic: false, call: false });
  await openOther();
  expect(composer()).toEqual({ mic: false, call: false });
  await click(barButton(container, "hang-up"));
  expect(composer()).toEqual({ mic: true, call: true });
});
