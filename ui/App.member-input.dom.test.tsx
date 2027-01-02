// What the page tells the office about the member being there (task 04db1d0c):
// how long ago their last input was, the 1:1 chat that shows, and the agent of a
// call. The office
// keeps a phone silent by it (server/presence.ts). The ping's part is
// ws-heartbeat.dom.test.tsx.
//
// Pins: only a visible page says it; an input after 5 quiet minutes, a return
// to the page and a change of the chat are told at once, and not every input.

import { afterAll, afterEach, beforeEach, expect, it, jest } from "bun:test";
import { setUpDomTestFile, stubGlobal } from "./test-support/dom.ts";

setUpDomTestFile();

const { act, cleanup, fireEvent, render } =
  await import("@testing-library/react");
const { createElement } = await import("react");
const { App } = await import("./App.tsx");
const { setApiShim } = await import("./api.ts");
const { setShim, connect } = await import("./ws.ts");
const { startCall } = await import("./voice-call/active-call.ts");
const { onLanguage } = await import("./test-support/language-fixture.tsx");
const { keepLastInput } = await import("./member-input.ts");
const { runTestFileResets } = await import("./test-file-resets.ts");
const { SEEN_ACTIVE_MS } = await import("../shared/member-input.ts");

type AgentInfo = import("../shared/types.ts").AgentInfo;
type AppState = import("./store-state.ts").AppState;
type Command = import("../shared/types.ts").ClientCommand;
type Update = Extract<Command, { type: "presence_update" }>;

const MIN = 60_000;
const commands: Command[] = [];
setShim((cmd) => commands.push(cmd));
const visibility = Object.getOwnPropertyDescriptor(document, "visibilityState");
let hidden = false;

beforeEach(() => {
  commands.length = 0;
  hidden = false;
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => (hidden ? "hidden" : "visible"),
  });
  setApiShim(async (_method, path) =>
    path.includes("/chat")
      ? { messages: [], hasMore: false, readPointer: null, unread: 0 }
      : {},
  );
  jest.useFakeTimers();
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
  if (visibility)
    Object.defineProperty(document, "visibilityState", visibility);
  else delete (document as unknown as Record<string, unknown>).visibilityState;
});
afterAll(() => {
  setApiShim(null);
  setShim(() => {});
  connect(
    () => {},
    () => {},
  );
});

const told = () =>
  commands.filter((c): c is Update => c.type === "presence_update");
const boot = async (over: Partial<AppState> = {}) => {
  const view = render(
    onLanguage("en", createElement(App), {
      hasReceivedInitialState: true,
      connected: true,
      ...over,
    }),
  );
  await act(async () => {});
  return view;
};
const later = (ms: number) => act(async () => jest.advanceTimersByTime(ms));
const show = (visible: boolean) =>
  act(async () => {
    hidden = !visible;
    document.dispatchEvent(new Event("visibilitychange"));
  });
const press = () => act(async () => void fireEvent.pointerDown(document.body));

it("tells of the input when it starts again after 5 quiet minutes, and not of each one", async () => {
  await boot();
  expect(told().at(-1)?.inputAgoMs).toBe(0);
  await later(MIN);
  commands.length = 0;
  await press();
  await later(MIN);
  await press();
  // The ping carries these.
  expect(told()).toEqual([]);

  await later(SEEN_ACTIVE_MS + 1);
  expect(told()).toEqual([]);
  await press();
  expect(told().map((u) => u.inputAgoMs)).toEqual([0]);
});

it("a hidden page says that nobody is there, and the return counts as an input", async () => {
  await boot();
  await later(MIN);
  commands.length = 0;
  await show(false);
  expect(told()).toHaveLength(1);
  expect(told()[0].inputAgoMs).toBeUndefined();
  await later(10 * MIN);
  await show(true);
  expect(told()).toHaveLength(2);
  expect(told()[1].inputAgoMs).toBe(0);
});

// Task 6ecb3e7b: no ping tells of an input just before the hide.
it("a hidden page says when the last input before the hide was, apart from a visible one's", async () => {
  await boot();
  await later(MIN);
  await press();
  await later(10_000);
  expect(told().map((u) => u.hiddenInputAgoMs)).toEqual(
    told().map(() => undefined),
  );
  commands.length = 0;
  await show(false);
  expect(told().map((u) => u.hiddenInputAgoMs)).toEqual([10_000]);
  await show(true);
  expect(told().at(-1)?.hiddenInputAgoMs).toBeUndefined();
});

it("a page that was hidden since it opened says nothing of an input", async () => {
  cleanup();
  runTestFileResets();
  hidden = true;
  await boot();
  expect(told()).not.toHaveLength(0);
  expect(told().at(-1)?.hiddenInputAgoMs).toBeUndefined();
  // Shown and hidden again, it does.
  await show(true);
  await later(1_000);
  await show(false);
  expect(told().at(-1)?.hiddenInputAgoMs).toBe(1_000);
});

it("a reload that nobody pressed is no input, and the next one is", async () => {
  await boot();
  await press();
  await later(10 * MIN);
  const reload = async () => {
    cleanup();
    runTestFileResets();
    await boot();
    return told().at(-1)?.inputAgoMs;
  };
  keepLastInput();
  expect(await reload()).toBe(10 * MIN);
  expect(await reload()).toBe(0);
});

it("names the 1:1 chat that shows, and only while the page is visible", async () => {
  await boot({ openHumanChat: { kind: "dm", peerId: "u3" } });
  expect(told().at(-1)).toMatchObject({ chatMemberId: "u3" });
  await show(false);
  expect(told().at(-1)?.chatMemberId ?? null).toBeNull();
});

// The call goes on while the page is hidden. The bar of an ended call stays to
// say why it ended, and the phone must ring again.
it("names the agent of a call, also while the page is hidden, and nobody once it ended", async () => {
  const view = await boot();
  expect(told().at(-1)?.callAgentId ?? null).toBeNull();
  await show(false);
  // As much of a browser's audio as a call needs before it has a microphone.
  const node = { connect: () => node, start() {}, stop() {} };
  stubGlobal(
    "AudioContext",
    class {
      async resume() {}
      async close() {}
      createBuffer = () => ({});
      createBufferSource = () => node;
    },
  );
  // The report of the call.
  stubGlobal("fetch", async () => Response.json({}));
  let refuse!: (reason: Error) => void;
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: () => new Promise((_, no) => (refuse = no)),
    },
  });
  await act(async () =>
    startCall({ id: "a1", name: "Scout", state: "idle" } as AgentInfo, []),
  );
  expect(told().at(-1)?.callAgentId).toBe("a1");
  await act(async () => refuse(new Error("no microphone")));
  await later(1);
  expect(view.container.querySelector("[data-call-bar]")).not.toBeNull();
  expect(told().at(-1)?.callAgentId).toBeNull();
});
