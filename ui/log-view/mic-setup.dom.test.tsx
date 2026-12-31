// The mic button while dictation is not set up for this device (task
// b198ae59): a browser with no recognizer, or our phone app. A press opens
// Integrations > Voice, as the call button's does
// (ui/voice-call/CallButton.dom.test.tsx). What that page then shows is in
// ui/integrations/VoiceSection.dom.test.tsx and
// IntegrationsView.voice-tabs.dom.test.tsx.

import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { setUpDomTestFile, stubGlobal } from "../test-support/dom.ts";
import { ANDROID_ISOMUX_APP, IOS_UA } from "../test-support/ios-browsers.ts";

setUpDomTestFile();

const { act, fireEvent, render } = await import("@testing-library/react");
const { createElement } = await import("react");
const { click, openChat, setUpCalls, world } =
  await import("../test-support/call-fixture.tsx");
const { CountingRecognition, FakeRecorder } =
  await import("../test-support/openai-voice-fixture.tsx");
const { ask } = await import("../test-support/asks-view.ts");
const { selfUserRecord, stateWithSelfUser } =
  await import("../test-support/language-fixture.tsx");
const { AsksView } = await import("../components/AsksView.tsx");
const { WidgetChat } = await import("../AppWidgetPage.tsx");
const { OfficeLinkOpener } = await import("../office-link.tsx");
const { LanguageProvider } = await import("../i18n.tsx");
const { DispatchCtx, StateCtx } = await import("../store.tsx");
const { claimMic, releaseMic } = await import("../mic-claim.ts");

type AgentInfo = import("../../shared/types.ts").AgentInfo;
type OfficeLink = import("../../shared/office-links.ts").OfficeLink;
type UserRecord = import("../../shared/types.ts").UserRecord;

setUpCalls();

const realUserAgent = navigator.userAgent;
const userAgent = (value: string) =>
  Object.defineProperty(navigator, "userAgent", { configurable: true, value });

let opened: unknown[][] = [];
let windowOpen: { mockRestore(): void };
beforeEach(() => {
  stubGlobal("SpeechRecognition", undefined);
  stubGlobal("webkitSpeechRecognition", undefined);
  stubGlobal("MediaRecorder", FakeRecorder);
  stubGlobal("isSecureContext", true);
  FakeRecorder.supported = ["audio/webm"];
  FakeRecorder.instances = [];
  opened = [];
  windowOpen = spyOn(window, "open").mockImplementation((...args) => {
    opened.push(args);
    return null;
  });
});
afterEach(() => {
  userAgent(realUserAgent);
  windowOpen.mockRestore();
});

const VOICE_PAGE: OfficeLink = {
  page: "integrations",
  tab: "voice",
  voiceRow: "mic",
};

const setupButton = (root: Element) =>
  root.querySelector<HTMLButtonElement>("button[data-mic-setup]");
// Each button with the mic's icon: "setup", or "mic" for one that dictates or
// that says why it cannot.
const mics = (root: Element) =>
  [...root.querySelectorAll('svg rect[x="9"]')].map((icon) =>
    icon.closest("button")!.hasAttribute("data-mic-setup") ? "setup" : "mic",
  );

const pack = (voice?: "read" | "write"): Partial<UserRecord> => ({
  role: "member",
  pack: {
    areas: { agents: "write", ...(voice ? { voice } : {}) },
    agentCeiling: "office",
  },
});
const GOOGLE = { voiceInput: "google" } as const;

// Each row changes one thing from the first, where the button shows.
it("sets dictation up only where this member can pick an engine that works on this device", async () => {
  const nothing = () => {};
  const recognizer = () => stubGlobal("SpeechRecognition", CountingRecognition);
  const inApp = (agent: string) => () => {
    recognizer();
    userAgent(agent);
  };
  const plainHttp = () => stubGlobal("isSecureContext", false);
  for (const [name, device, prefs, office, shown] of [
    ["no recognizer", nothing, {}, {}, ["setup"]],
    ["the browser picked", nothing, { voiceInput: "browser" }, {}, ["setup"]],
    ["our app on an iPhone", inApp(IOS_UA.isomuxApp), {}, {}, ["setup"]],
    ["our app on Android", inApp(ANDROID_ISOMUX_APP), {}, {}, ["setup"]],
    ["voice at write", nothing, pack("write"), {}, ["setup"]],
    ["a recognizer", recognizer, {}, {}, ["mic"]],
    ["Google picked", nothing, GOOGLE, {}, ["mic"]],
    ["voice at read", nothing, pack("read"), {}, []],
    ["a pack without voice", nothing, pack(), {}, []],
    ["the demo", nothing, {}, { llmConnected: false }, []],
    ["no member record yet", nothing, {}, { selfKnown: false }, []],
    [
      "a device that cannot record",
      () => stubGlobal("MediaRecorder", undefined),
      {},
      {},
      [],
    ],
    [
      "a recorder with no format of ours",
      () => (FakeRecorder.supported = ["audio/ogg"]),
      {},
      {},
      [],
    ],
    ["no https", plainHttp, {}, {}, []],
    // The hint that the mic needs HTTPS.
    ["no https, Google picked", plainHttp, GOOGLE, {}, ["mic"]],
  ] as const) {
    device();
    const view = await openChat(prefs, {}, office);
    expect({ name, shown: mics(view.container) }).toEqual({
      name,
      shown: [...shown],
    });
    view.unmount();
    stubGlobal("SpeechRecognition", undefined);
    stubGlobal("MediaRecorder", FakeRecorder);
    stubGlobal("isSecureContext", true);
    FakeRecorder.supported = ["audio/webm"];
    userAgent(realUserAgent);
  }
});

it("leaves its place while a call has the mic", async () => {
  const { container } = await openChat({});
  const calling = () => {};
  const seen = [mics(container)];
  act(() => claimMic(calling, { hold: true }));
  seen.push(mics(container));
  act(() => releaseMic(calling));
  seen.push(mics(container));
  expect(seen).toEqual([["setup"], [], ["setup"]]);
});

// --- the other two composers --------------------------------------------------

const agent = {
  id: "a1",
  name: "Scout",
  roomId: "r1",
  state: "idle",
  outfit: { color: "#218cff", hair: "#3e3025", skin: "#FFD5B8" },
  queue: [],
} as unknown as AgentInfo;

const links: OfficeLink[] = [];
function mount(
  element: import("react").ReactElement,
  {
    opener = true,
    answering = false,
    prefs = {},
  }: {
    opener?: boolean;
    answering?: boolean;
    prefs?: Partial<UserRecord>;
  } = {},
) {
  links.length = 0;
  const self = { ...selfUserRecord(null), ...prefs };
  return render(
    createElement(
      StateCtx.Provider,
      {
        value: stateWithSelfUser(null, {
          users: new Map([[self.name.toLowerCase(), self]]),
          agents: [agent],
          rooms: [
            { id: "r1", name: "Room", prompt: null, canCloseWhenEmpty: false },
          ],
          asks: [ask("q1", "a1", 5)],
          answeringAsks: new Set(answering ? ["q1"] : []),
        }),
      },
      createElement(
        DispatchCtx.Provider,
        { value: () => {} },
        createElement(
          OfficeLinkOpener.Provider,
          { value: opener ? (link) => void links.push(link) : null },
          createElement(LanguageProvider, null, element),
        ),
      ),
    ),
  );
}
const widget = () =>
  createElement(WidgetChat, {
    boot: { name: "hello", registration: 1 },
    agent,
    logs: [],
    connected: true,
    open: true,
    onRecheck() {},
  });
const inbox = () =>
  createElement(AsksView, {
    onFocusAgent() {},
    filterAgentId: null,
    onFilterAgentHandled() {},
    focusAskId: null,
    onClearFocus() {},
  });

it("a press opens the Voice page at its Mic row from the chat, an ask and the widget, and asks for no microphone", async () => {
  sessionStorage.clear();
  for (const [name, open, sent] of [
    ["chat", () => openChat({}), () => world.links],
    ["ask", () => mount(inbox()), () => links],
    ["widget", () => mount(widget()), () => links],
  ] as const) {
    const view = await open();
    expect({ name, shown: mics(view.container) }).toEqual({
      name,
      shown: ["setup"],
    });
    const button = setupButton(view.container)!;
    expect(button.title).not.toBe("");
    expect(button.getAttribute("aria-label")).toBe(button.title);
    // It sets a mic up; it is no switch of one.
    expect(button.hasAttribute("aria-pressed")).toBe(false);
    // In a form, a press must not send what is typed.
    expect(button.type).toBe("button");
    await click(button);
    expect({ name, links: sent(), opened }).toEqual({
      name,
      links: [VOICE_PAGE],
      opened: [],
    });
    expect([world.micAsked, FakeRecorder.instances.length]).toEqual([0, 0]);
    view.unmount();
  }
});

// The chat draws one of the two by its own order; here each is on its own.
it("an ask and the widget show the mic alone once it works", () => {
  sessionStorage.clear();
  for (const [name, element] of [
    ["ask", inbox],
    ["widget", widget],
  ] as const)
    for (const [recognizer, prefs, shown] of [
      [false, {}, ["setup"]],
      [true, {}, ["mic"]],
      [false, GOOGLE, ["mic"]],
    ] as const) {
      stubGlobal("SpeechRecognition", recognizer ? class {} : undefined);
      const view = mount(element(), { prefs });
      expect({ name, recognizer, prefs, shown: mics(view.container) }).toEqual({
        name,
        recognizer,
        prefs,
        shown: [...shown],
      });
      view.unmount();
    }
});

it("an ask that sends its answer holds the button, as it holds the mic", () => {
  const view = mount(inbox(), { answering: true });
  expect(setupButton(view.container)?.disabled).toBe(true);
  view.unmount();
});

// An app's own page has no office around it to open the page in.
it("on an app's own page, a press opens the Voice page in a new tab", async () => {
  sessionStorage.clear();
  const view = mount(widget(), { opener: false });
  await click(setupButton(view.container));
  expect(opened).toEqual([["/integrations/voice", "_blank", "noopener"]]);
  view.unmount();
});

// --- the keys, and the way back -----------------------------------------------

it("Ctrl+Space opens nothing, and after a pick the same composer dictates with its draft", async () => {
  const { container, draft, pick } = await openChat({});
  await draft("a long thought");
  const box = container.querySelector("textarea")!;
  box.setAttribute("data-same-box", "");
  const hold = async () => {
    // False: the page took the key.
    const left = fireEvent.keyDown(window, { code: "Space", ctrlKey: true });
    await act(async () => {});
    return left;
  };

  expect(mics(container)).toEqual(["setup"]);
  expect(await hold()).toBe(true);
  expect({ links: world.links, opened, asked: world.micAsked }).toEqual({
    links: [],
    opened: [],
    asked: 0,
  });

  await pick(GOOGLE);
  expect(mics(container)).toEqual(["mic"]);
  expect(
    container.querySelector<HTMLTextAreaElement>("[data-same-box]")?.value,
  ).toBe("a long thought");
  // The same key now holds the mic, so it was the state that kept it still.
  expect(await hold()).toBe(false);
  expect({ links: world.links, asked: world.micAsked }).toEqual({
    links: [],
    asked: 1,
  });

  fireEvent.keyUp(window, { code: "Space", ctrlKey: true });
});
