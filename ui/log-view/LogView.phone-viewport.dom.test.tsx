// Task c968aa63: on a phone the agent chat fills the visible area while the
// member types. The browser can pan the visible area down (to keep the caret
// in view) with no resize; the chat must follow, or the visible area under it
// shows an empty dark gap, up to the whole screen. The keyboard opening still
// puts the log at its bottom, but a pan alone leaves the member's place alone.
//
// Task 80903e4b: iOS can give the visible height late, with no event for it
// (WebKit bug 265578), so the chat also looks again for a moment after
// anything that can go with a keyboard change.
import {
  afterAll,
  afterEach,
  beforeEach,
  expect,
  it,
  jest,
  spyOn,
} from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, render, fireEvent } = await import("@testing-library/react");
const { LogView } = await import("./LogView.tsx");
const { StateCtx, StoreProvider, useAppState } = await import("../store.tsx");
const { setApiShim } = await import("../api.ts");
const { setShim, connect } = await import("../ws.ts");
setShim(() => {});
afterAll(() => {
  connect(
    () => {},
    () => {},
  );
  setShim(null);
  setApiShim(null);
});
type AgentInfo = import("../../shared/types.ts").AgentInfo;
type LogEntry = import("../../shared/types.ts").LogEntry;

const agent = {
  id: "a1",
  name: "Tester",
  desk: 0,
  roomId: "r1",
  cwd: "~",
  state: "waiting_for_response",
  agentType: "codex",
  modelFamily: "gpt-6-astra",
  topic: null,
  capabilities: { edit: true },
  outfit: {
    color: "#4A90D9",
    hair: "#222",
    hairStyle: "short",
    skin: "#FFD5B8",
    beard: "none",
    accessory: "none",
    hat: "none",
  },
} as unknown as AgentInfo;

const logs: LogEntry[] = [
  { id: "t1", agentId: "a1", timestamp: 1, kind: "text", content: "reply" },
];

// The window (layout viewport) of the phone, and the visual viewport inside
// it: the keyboard shrinks its height, a pan moves its offsetTop.
const WINDOW_HEIGHT = 800;
const KEYBOARD_UP = 450;
const originalInnerHeight = Object.getOwnPropertyDescriptor(
  window,
  "innerHeight",
);
function installVisualViewport() {
  const target = new EventTarget();
  const viewport = Object.assign(target, {
    height: WINDOW_HEIGHT,
    offsetTop: 0,
    resize(height: number) {
      viewport.height = height;
      target.dispatchEvent(new Event("resize"));
    },
    pan(offsetTop: number) {
      viewport.offsetTop = offsetTop;
      target.dispatchEvent(new Event("scroll"));
    },
  });
  Object.defineProperty(window, "visualViewport", {
    configurable: true,
    value: viewport,
  });
  return viewport;
}
beforeEach(() => {
  Object.defineProperty(window, "innerHeight", {
    configurable: true,
    value: WINDOW_HEIGHT,
  });
});
afterEach(() => {
  Reflect.deleteProperty(window, "visualViewport");
  if (originalInnerHeight)
    Object.defineProperty(window, "innerHeight", originalInnerHeight);
});

function Page() {
  const state = useAppState();
  return (
    <StateCtx.Provider value={{ ...state, isMobile: true }}>
      <LogView
        agent={agent}
        logs={logs}
        onBack={() => {}}
        onEditAgent={() => {}}
      />
    </StateCtx.Provider>
  );
}

// The first px length in a style value: "450px" or a calc() that takes the
// banner off "450px" (no banner in this test).
const px = (value: string) => {
  const match = /(-?\d+(?:\.\d+)?)px/.exec(value);
  return match ? Number(match[1]) : null;
};

// The log scroller with a fake geometry: every scrollTop write is recorded.
function fakeGeometry(scroller: HTMLElement) {
  const geometry = { scrollTop: 0, scrollHeight: 1000, clientHeight: 200 };
  const writes: number[] = [];
  Object.defineProperty(scroller, "scrollTop", {
    configurable: true,
    get: () => geometry.scrollTop,
    set: (value: number) => {
      writes.push(value);
      geometry.scrollTop = Math.min(
        value,
        geometry.scrollHeight - geometry.clientHeight,
      );
    },
  });
  Object.defineProperty(scroller, "scrollHeight", {
    configurable: true,
    get: () => geometry.scrollHeight,
  });
  Object.defineProperty(scroller, "clientHeight", {
    configurable: true,
    get: () => geometry.clientHeight,
  });
  return { geometry, writes };
}

const realPause = (ms: number) =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });

async function mount(pause = realPause) {
  const viewport = installVisualViewport();
  setApiShim(async () => ({ counts: {} }));
  const view = render(
    <StoreProvider>
      <Page />
    </StoreProvider>,
  );
  const shell = view.container.querySelector<HTMLElement>(".log-view-shell")!;
  const scroller = view.container.querySelector<HTMLElement>(".chat-messages")!;
  const fake = fakeGeometry(scroller);
  // Let the mount-time effects (and their animation frames) settle.
  await pause(50);
  // The phone path is on: the shell is fixed and took the visible height.
  expect(shell.style.position).toBe("fixed");
  expect(px(shell.style.height)).toBe(WINDOW_HEIGHT);
  // The member scrolls: the geometry moves, then the scroll event fires.
  const scrollTo = async (top: number) => {
    fake.geometry.scrollTop = top;
    await act(async () => {
      fireEvent.scroll(scroller);
    });
  };
  // From the bottom up to 100: only a move up leaves the bottom.
  const scrollUp = async () => {
    await scrollTo(fake.geometry.scrollHeight - fake.geometry.clientHeight);
    await scrollTo(100);
  };
  const following = () =>
    view.container.querySelector("[data-jump-to-bottom]") === null;
  const keyboardOpens = async () => {
    await act(async () => viewport.resize(KEYBOARD_UP));
  };
  const browserPans = async (offsetTop: number) => {
    await act(async () => viewport.pan(offsetTop));
  };
  return {
    view,
    viewport,
    shell,
    scrollUp,
    following,
    keyboardOpens,
    browserPans,
    ...fake,
  };
}

it("on a phone, the chat follows the visible area when the browser pans it down with no resize", async () => {
  const { view, shell, keyboardOpens, browserPans } = await mount();
  await keyboardOpens();
  expect(px(shell.style.top) ?? 0).toBe(0);
  expect(px(shell.style.height)).toBe(KEYBOARD_UP);

  // The browser pans the caret into view: the visible area is now the
  // window's band from 350 to 800, and the chat fills exactly that band.
  await browserPans(WINDOW_HEIGHT - KEYBOARD_UP);
  expect(px(shell.style.top)).toBe(WINDOW_HEIGHT - KEYBOARD_UP);
  expect(px(shell.style.height)).toBe(KEYBOARD_UP);

  // The pan back follows too.
  await browserPans(0);
  expect(px(shell.style.top) ?? 0).toBe(0);
  view.unmount();
});

it("on a phone, the keyboard opening puts the log at its bottom, even after the member scrolled up", async () => {
  const { view, shell, scrollUp, following, keyboardOpens, geometry, writes } =
    await mount();
  await scrollUp();
  expect(following()).toBe(false);
  writes.length = 0;

  await keyboardOpens();
  expect(px(shell.style.height)).toBe(KEYBOARD_UP);
  expect(writes.length).toBeGreaterThan(0);
  expect(geometry.scrollTop).toBe(
    geometry.scrollHeight - geometry.clientHeight,
  );
  view.unmount();
});

it("on a phone, a pan alone leaves the member's place in the log alone", async () => {
  const {
    view,
    shell,
    scrollUp,
    following,
    keyboardOpens,
    browserPans,
    geometry,
    writes,
  } = await mount();
  await keyboardOpens();
  // The member scrolls up to read history with the keyboard up.
  await scrollUp();
  expect(following()).toBe(false);
  writes.length = 0;

  await browserPans(WINDOW_HEIGHT - KEYBOARD_UP);
  // The pan reached the chat: it moved with the visible area.
  expect(px(shell.style.top)).toBe(WINDOW_HEIGHT - KEYBOARD_UP);
  expect(writes).toEqual([]);
  expect(geometry.scrollTop).toBe(100);
  view.unmount();
});

// Longer than the chat keeps looking after a trigger.
const SETTLED = 5000;
const fakePause = (ms: number) =>
  act(async () => void jest.advanceTimersByTime(ms));
afterEach(() => {
  jest.useRealTimers();
});

// iOS sets the height last: 1500 ms after the event in the slowest chain of
// re-reads known to fix this on an iPhone (agegr/pi-web pull request 992).
it("on a phone, the chat takes a visible height that comes late with no event: after a resize, when it opens, and after typing goes on", async () => {
  jest.useFakeTimers();
  const { view, viewport, shell } = await mount(fakePause);
  // The chat opened while the keyboard moved.
  viewport.height = 600;
  await fakePause(300);
  expect(px(shell.style.height)).toBe(600);

  await fakePause(SETTLED);
  await act(async () => viewport.resize(543));
  expect(px(shell.style.height)).toBe(543);
  await fakePause(1500);
  viewport.height = 392;
  await fakePause(200);
  expect(px(shell.style.height)).toBe(392);

  // Each key starts the wait again.
  await fakePause(SETTLED);
  const field = view.container.querySelector("textarea")!;
  fireEvent.input(field);
  await fakePause(1000);
  fireEvent.input(field);
  await fakePause(1000);
  viewport.height = 352;
  await fakePause(300);
  expect(px(shell.style.height)).toBe(352);
  view.unmount();
});

it("on a phone, the chat looks at the visible height again after a focus change, a key, and a return to the app", async () => {
  jest.useFakeTimers();
  const { view, viewport, shell } = await mount(fakePause);
  const field = view.container.querySelector("textarea")!;
  // A handler can stop an event at React's root, as e.stopPropagation() in a
  // component does. The chat still learns of it.
  for (const type of ["focusin", "focusout", "input"])
    view.container.addEventListener(type, (e) => e.stopPropagation());
  const triggers: Record<string, () => void> = {
    focusin: () => void fireEvent.focusIn(field),
    focusout: () => void fireEvent.focusOut(field),
    input: () => void fireEvent.input(field),
    visibilitychange: () =>
      void document.dispatchEvent(new Event("visibilitychange")),
    pageshow: () => void window.dispatchEvent(new Event("pageshow")),
  };
  const seen: Record<string, (number | null)[]> = {};
  const wanted: typeof seen = {};
  let height = WINDOW_HEIGHT;
  for (const [name, fire] of Object.entries(triggers)) {
    await fakePause(SETTLED);
    const before = height;
    height -= 50;
    viewport.height = height;
    // Quiet until the trigger: the chat does not poll for good.
    await fakePause(SETTLED);
    const quiet = px(shell.style.height);
    await act(async () => fire());
    await fakePause(300);
    seen[name] = [quiet, px(shell.style.height)];
    wanted[name] = [before, height];
  }
  expect(seen).toEqual(wanted);
  view.unmount();
});

// While the area stays the same, a page scroll by iOS can be what keeps the
// field in view, so typing does not take it back.
it("on a phone, typing undoes the page's scroll only when the visible area changed", async () => {
  jest.useFakeTimers();
  const { view, viewport, shell } = await mount(fakePause);
  await act(async () => viewport.resize(KEYBOARD_UP));
  await fakePause(SETTLED);
  const scrollY = Object.getOwnPropertyDescriptor(window, "scrollY");
  Object.defineProperty(window, "scrollY", { configurable: true, value: 120 });
  const scrollTo = spyOn(window, "scrollTo").mockImplementation(() => {});
  try {
    const field = view.container.querySelector("textarea")!;
    fireEvent.focusIn(field);
    fireEvent.input(field);
    await fakePause(300);
    expect(scrollTo).toHaveBeenCalledTimes(0);
    viewport.height = KEYBOARD_UP - 40;
    await fakePause(300);
    expect(px(shell.style.height)).toBe(KEYBOARD_UP - 40);
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
  } finally {
    scrollTo.mockRestore();
    if (scrollY) Object.defineProperty(window, "scrollY", scrollY);
    else Reflect.deleteProperty(window, "scrollY");
    view.unmount();
  }
});

it("on a phone, a chat that closed while it looked reads the visible area no more", async () => {
  jest.useFakeTimers();
  const { view, viewport } = await mount(fakePause);
  let reads = 0;
  let height = WINDOW_HEIGHT;
  Object.defineProperty(viewport, "height", {
    configurable: true,
    get: () => (reads++, height),
    set: (next: number) => void (height = next),
  });
  const field = view.container.querySelector("textarea")!;
  fireEvent.input(field);
  await fakePause(300);
  // The chat was looking when it closed.
  expect(reads).toBeGreaterThan(0);
  view.unmount();
  reads = 0;
  document.dispatchEvent(new Event("visibilitychange"));
  document.body.dispatchEvent(new Event("input", { bubbles: true }));
  await fakePause(SETTLED);
  expect(reads).toBe(0);
});
