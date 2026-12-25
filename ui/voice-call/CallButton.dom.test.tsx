// The button that calls an agent (task d49f6630), in the composer beside the
// mic: what a press does for whom (task 997aa51e), and that a call takes the
// mic's place in every chat.

import { expect, it } from "bun:test";
import { setUpDomTestFile, stubGlobal } from "../test-support/dom.ts";

setUpDomTestFile();

const {
  AGENT_ID,
  AGENT_NAME,
  FakePeer,
  bar,
  barButton,
  call,
  callButton,
  click,
  googleKey,
  openChat,
  setUpCalls,
  world,
} = await import("../test-support/call-fixture.tsx");
const { micButton } = await import("../test-support/openai-voice-fixture.tsx");

type UserRecord = import("../../shared/types.ts").UserRecord;

setUpCalls();

const KEY = googleKey({ source: "member_variable" });
const NO_KEY = googleKey(null);
const GOOGLE = { voiceInput: "google" } as const;
const pack = (voice?: "read" | "write"): Partial<UserRecord> => ({
  role: "member",
  pack: {
    areas: { agents: "write", ...(voice ? { voice } : {}) },
    agentCeiling: "office",
  },
});

const stateOf = (container: HTMLElement) => {
  const button = callButton(container);
  if (!button) return "hidden";
  return button.hasAttribute("data-call-setup") ? "setup" : "ready";
};

// What a press does: a call, or the page where the member sets calls up.
const CALLS = { state: "ready", bar: "live", offers: 1, links: [] };
const SETS_UP = {
  state: "setup",
  bar: null,
  offers: 0,
  links: [{ page: "integrations", tab: "voice", forCalls: true }],
};
const never = () => new Promise(() => {});
const answers = (status: unknown) => async () => status;

for (const [name, prefs, status, press] of [
  ["Google on the mic, with a key", GOOGLE, answers(KEY), CALLS],
  [
    "Google on read aloud, with the office's key",
    { voiceOutput: "google" },
    answers(googleKey({ source: "office_variable", name: "GEMINI_API_KEY" })),
    CALLS,
  ],
  [
    "a pack with voice at write",
    { ...GOOGLE, ...pack("write") },
    answers(KEY),
    CALLS,
  ],
  // The browser gives the mic only inside the press, so an unknown key does
  // not stop it.
  ["a key read that still runs", GOOGLE, never, CALLS],
  [
    "a key read that failed",
    GOOGLE,
    () => Promise.reject(new Error("down")),
    CALLS,
  ],
  ["an answer with no keys in it", GOOGLE, answers({}), CALLS],
  ["no engine picked", {}, answers(KEY), SETS_UP],
  ["OpenAI picked", { voiceInput: "openai" }, answers(KEY), SETS_UP],
  [
    "no engine picked, a pack with voice at write",
    pack("write"),
    answers(KEY),
    SETS_UP,
  ],
  ["Google with no key", GOOGLE, answers(NO_KEY), SETS_UP],
  [
    "Google with the member's key as a secret",
    GOOGLE,
    answers(googleKey({ source: "member_secret" })),
    SETS_UP,
  ],
  [
    "Google with the office's key as a secret",
    GOOGLE,
    answers(googleKey({ source: "office_secret" })),
    SETS_UP,
  ],
] as const)
  it(`${name}: a press ${press === CALLS ? "calls" : "opens Voice in Integrations"}`, async () => {
    world.voiceStatus = status;
    const { container } = await openChat(prefs);
    const state = stateOf(container);
    const button = callButton(container)!;
    expect({ state, there: button !== null }).toEqual({
      state: press.state,
      there: true,
    });
    // Only a button that calls names the agent.
    expect(button.title.includes(AGENT_NAME)).toBe(press === CALLS);
    expect(button.title).not.toBe("");
    expect(button.getAttribute("aria-label")).toBe(button.title);
    await click(button);
    expect({
      state,
      bar: bar(container)?.getAttribute("data-call-bar") ?? null,
      offers: world.offers.length,
      links: world.links,
    }).toEqual(press as never);
    // Set-up asks for no microphone.
    expect(world.tracks.length > 0).toBe(press === CALLS);
  });

it("the button is hidden where neither press can work", async () => {
  for (const [name, prefs, office, without, state] of [
    ["the demo", {}, { llmConnected: false }, null, "hidden"],
    ["the demo, Google", GOOGLE, { llmConnected: false }, null, "hidden"],
    ["no member record yet", {}, { selfKnown: false }, null, "hidden"],
    ["voice at read", pack("read"), {}, null, "hidden"],
    [
      "voice at read, Google",
      { ...GOOGLE, ...pack("read") },
      {},
      null,
      "hidden",
    ],
    ["a pack without voice", pack(), {}, null, "hidden"],
    ["no page opens here", {}, { linksOpen: false }, null, "hidden"],
    // A call needs no page.
    ["no page opens here, Google", GOOGLE, { linksOpen: false }, null, "ready"],
    ["no https", {}, {}, ["isSecureContext", false, true], "hidden"],
    [
      "no WebRTC",
      GOOGLE,
      {},
      ["RTCPeerConnection", undefined, FakePeer],
      "hidden",
    ],
  ] as const) {
    if (without) stubGlobal(without[0], without[1]);
    const view = await openChat(prefs, {}, office);
    expect({ name, state: stateOf(view.container) }).toEqual({ name, state });
    view.unmount();
    if (without) stubGlobal(without[0], without[2]);
  }
});

it("on a phone the button gives its place to a draft, and comes back as it was", async () => {
  for (const [prefs, status, state] of [
    [GOOGLE, KEY, "ready"],
    [GOOGLE, NO_KEY, "setup"],
    [{}, NO_KEY, "setup"],
  ] as const) {
    for (const phone of [true, false]) {
      const during = phone ? "hidden" : state;
      world.voiceStatus = answers(status);
      const { container, draft, unmount } = await openChat(
        prefs,
        {},
        { phone },
      );
      const seen = [stateOf(container)];
      // What the button knows of the key outlives the draft: a second read
      // would not answer in time for the press after it.
      world.voiceStatus = never;
      for (const [text, files] of [
        ["words", []],
        ["", []],
        ["", ["notes.txt"]],
        ["words", ["notes.txt"]],
        ["", []],
      ] as const) {
        await draft(text, files);
        seen.push(stateOf(container));
      }
      expect({ phone, status, seen }).toEqual({
        phone,
        status,
        seen: [state, during, state, during, during, state],
      });
      unmount();
    }
  }
});

it("follows a pick made while the chat is open, and reads the key for it", async () => {
  world.voiceStatus = answers(NO_KEY);
  const { container, pick } = await openChat({});
  expect(stateOf(container)).toBe("setup");
  await pick(GOOGLE);
  expect(stateOf(container)).toBe("setup");
  await pick({});
  world.voiceStatus = answers(KEY);
  await pick({ voiceOutput: "google" });
  expect(stateOf(container)).toBe("ready");
  await pick({ voiceOutput: "browser" });
  expect(stateOf(container)).toBe("setup");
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
