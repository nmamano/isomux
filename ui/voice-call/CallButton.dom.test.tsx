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
  agentIs,
  click,
  frame,
  googleKey,
  openChat,
  setUpCalls,
  world,
} = await import("../test-support/call-fixture.tsx");
const { act } = await import("@testing-library/react");
const { micButton } = await import("../test-support/openai-voice-fixture.tsx");
const { notifyManagedEnvSaved } = await import("../connections-events.ts");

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
  links: [{ page: "integrations", tab: "voice", voiceRow: "calls" }],
};
const never = () => new Promise(() => {});
const answers = (status: unknown) => async () => status;

// The key decides, never what the mic and read aloud use (task 49d3a134).
for (const [name, prefs, status, press] of [
  ["all on the browser, with a key", {}, answers(KEY), CALLS],
  [
    "OpenAI on the mic, with a key",
    { voiceInput: "openai" },
    answers(KEY),
    CALLS,
  ],
  [
    "Google on read aloud, with the office's key",
    { voiceOutput: "google" },
    answers(googleKey({ source: "office_variable", name: "GEMINI_API_KEY" })),
    CALLS,
  ],
  ["a pack with voice at write", pack("write"), answers(KEY), CALLS],
  // The browser gives the mic only inside the press, so an unknown key does
  // not stop it.
  ["a key read that still runs", {}, never, CALLS],
  [
    "a key read that failed",
    {},
    () => Promise.reject(new Error("down")),
    CALLS,
  ],
  ["an answer with no keys in it", {}, answers({}), CALLS],
  ["all on the browser, no key", {}, answers(NO_KEY), SETS_UP],
  ["Google with no key", GOOGLE, answers(NO_KEY), SETS_UP],
  [
    "no key, a pack with voice at write",
    pack("write"),
    answers(NO_KEY),
    SETS_UP,
  ],
  [
    "the member's key as a secret",
    {},
    answers(googleKey({ source: "member_secret" })),
    SETS_UP,
  ],
  [
    "the office's key as a secret",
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
  for (const [name, prefs, office, without, state, status = KEY] of [
    ["the demo", {}, { llmConnected: false }, null, "hidden"],
    ["no member record yet", {}, { selfKnown: false }, null, "hidden"],
    ["voice at read", pack("read"), {}, null, "hidden"],
    ["voice at read, no key", pack("read"), {}, null, "hidden", NO_KEY],
    ["a pack without voice", pack(), {}, null, "hidden"],
    [
      "no page opens here, no key",
      {},
      { linksOpen: false },
      null,
      "hidden",
      NO_KEY,
    ],
    // A call needs no page.
    ["no page opens here", {}, { linksOpen: false }, null, "ready"],
    ["no https", {}, {}, ["isSecureContext", false, true], "hidden"],
    ["no WebRTC", {}, {}, ["RTCPeerConnection", undefined, FakePeer], "hidden"],
  ] as const) {
    if (without) stubGlobal(without[0], without[1]);
    world.voiceStatus = answers(status);
    const view = await openChat(prefs, {}, office);
    expect({ name, state: stateOf(view.container) }).toEqual({ name, state });
    view.unmount();
    if (without) stubGlobal(without[0], without[2]);
  }
});

it("on a phone the button gives its place to a draft, and comes back as it was", async () => {
  for (const [prefs, status, state] of [
    [{}, KEY, "ready"],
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

// The key gets there in another tab or window, in this page, or through the
// agent of this chat. The member then calls with no page reload.
const visibility = (state: "hidden" | "visible") => {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: state,
  });
  document.dispatchEvent(new Event("visibilitychange"));
};
const lookBack = async () => {
  await act(async () => void window.dispatchEvent(new Event("focus")));
  await frame();
};
const works = () => frame(agentIs("thinking"));
const rests = () => frame(agentIs("waiting_for_response"));
const nothing = async () => {};

for (const [name, before, trigger] of [
  [
    "the page is visible again",
    () => act(async () => visibility("hidden")),
    async () => {
      await act(async () => visibility("visible"));
      await frame();
    },
  ],
  ["the window has the focus again", nothing, lookBack],
  [
    "a variable is saved in this page",
    nothing,
    async () => {
      await act(async () => notifyManagedEnvSaved());
      await frame();
    },
  ],
  ["the agent starts work", nothing, works],
  ["the agent stops work", works, rests],
] as const)
  it(`${name}: the button reads the key again, and a press calls`, async () => {
    world.voiceStatus = answers(NO_KEY);
    const { container } = await openChat({});
    await before();
    expect(stateOf(container)).toBe("setup");
    world.voiceStatus = answers(KEY);
    await trigger();
    expect(stateOf(container)).toBe("ready");
    await click(callButton(container));
    expect(bar(container)?.getAttribute("data-call-bar")).toBe("live");
  });

it("keeps what it knows of the key until a newer read says otherwise", async () => {
  world.voiceStatus = answers(NO_KEY);
  const { container } = await openChat({});
  for (const [name, status] of [
    ["still runs", never],
    ["failed", () => Promise.reject(new Error("down"))],
    ["no keys in it", answers({})],
  ] as const) {
    world.voiceStatus = status;
    await lookBack();
    expect({ name, state: stateOf(container) }).toEqual({
      name,
      state: "setup",
    });
  }

  // The answer of an older read comes last, and does not count.
  const reads: ((status: unknown) => void)[] = [];
  world.voiceStatus = () => new Promise((resolve) => reads.push(resolve));
  await lookBack();
  const older = reads.length;
  await lookBack();
  expect(older).toBeGreaterThan(0);
  expect(reads.length).toBeGreaterThan(older);
  for (const read of reads.slice(older)) read(KEY);
  await frame();
  expect(stateOf(container)).toBe("ready");
  for (const read of reads.slice(0, older)) read(NO_KEY);
  await frame();
  expect(stateOf(container)).toBe("ready");

  // A key that is gone.
  world.voiceStatus = answers(NO_KEY);
  await lookBack();
  expect(stateOf(container)).toBe("setup");
});

it("with a key, the agent's turns ask the office for nothing", async () => {
  let reads = 0;
  world.voiceStatus = async () => {
    reads++;
    return KEY;
  };
  const { container } = await openChat({});
  const opened = reads;
  expect(opened).toBeGreaterThan(0);
  await works();
  await rests();
  expect(reads).toBe(opened);
  expect(stateOf(container)).toBe("ready");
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
    {
      url: `/api/agents/${AGENT_ID}/call`,
      // This member picked no language.
      body: { offerSdp: "v=0 offer", language: navigator.language },
    },
  ]);
  expect(composer()).toEqual({ mic: false, call: false });
  await openOther();
  expect(composer()).toEqual({ mic: false, call: false });
  await click(barButton(container, "hang-up"));
  expect(composer()).toEqual({ mic: true, call: true });
});
