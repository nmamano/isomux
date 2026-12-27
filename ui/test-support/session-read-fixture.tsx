// A previous conversation open for reading over the live chat: LogView over
// the real store, with a geometry for each of the two scroll boxes. Without the
// App: a boot per case costs too much for a DOM file's time cap. Import it with
// `await import(...)` after setUpDomTestFile(), like every DOM module.

import { afterAll, expect } from "bun:test";
const { act, fireEvent, render } = await import("@testing-library/react");
const { useEffect } = await import("react");
const { LogView } = await import("../log-view/LogView.tsx");
const { StateCtx, StoreProvider, useAppState, useDispatch } =
  await import("../store.tsx");
const { setApiShim } = await import("../api.ts");
const { setShim, connect } = await import("../ws.ts");
const { agentIn, entry } = await import("./lazy-chat-fixture.tsx");
const { fakeGeometry } = await import("./scroll-geometry.ts");
type Action = import("../store.tsx").Action;
type AppState = ReturnType<typeof useAppState>;
type FakeScroll = import("./scroll-geometry.ts").FakeScroll;
type View = { container: HTMLElement };

export function setUpSessionReadTests() {
  setShim(() => {});
  afterAll(() => {
    connect(
      () => {},
      () => {},
    );
    setShim(null);
    setApiShim(null);
  });
}

export const agent = agentIn("a1", 0);
const logs = [entry("e1", agent.id)];
// Newest first: the agent's conversation, then two past ones.
export const PAST = {
  sessionId: "sess-past",
  lastModified: 200,
  topic: "Numbers",
};
export const OLDER = {
  sessionId: "sess-older",
  lastModified: 100,
  topic: "Budget",
};
const SESSIONS = {
  sessions: [
    { sessionId: "sess-current", lastModified: 300, topic: "Now" },
    PAST,
    OLDER,
  ],
  currentSessionId: "sess-current",
};

let store: { state: AppState; dispatch: (action: Action) => void };
function Page() {
  const state = useAppState();
  const dispatch = useDispatch();
  useEffect(() => {
    store = { state, dispatch };
  });
  return (
    <StateCtx.Provider value={state}>
      <LogView
        agent={agent}
        logs={logs}
        onBack={() => {}}
        onEditAgent={() => {}}
      />
    </StateCtx.Provider>
  );
}

export const END = 800; // 1000 high, 200 of it in view
export const UP = 100;

export const jumpButtons = (view: View) => [
  ...view.container.querySelectorAll<HTMLElement>("[data-jump-to-bottom]"),
];
export const liveChat = (view: View) =>
  view.container.querySelector<HTMLElement>(".chat-messages")!;

// The chat's follow scrolls run in animation frames.
export const frames = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });

// The member scrolls: the geometry moves, then the scroll event fires.
export async function scrollTo(el: HTMLElement, fake: FakeScroll, top: number) {
  fake.geometry.scrollTop = top;
  await act(async () => {
    fireEvent.scroll(el);
  });
}

// A chat whose live scroller has a geometry and is at its end.
export async function mountAtEnd() {
  setApiShim(async (_method, path) =>
    path === `/api/agents/${agent.id}/sessions` ? SESSIONS : { counts: {} },
  );
  const view = render(
    <StoreProvider>
      <Page />
    </StoreProvider>,
  );
  const live = liveChat(view);
  const liveScroll = fakeGeometry(live);
  await frames();
  await scrollTo(live, liveScroll, END);
  expect(jumpButtons(view)).toHaveLength(0);
  return { view, live, liveScroll };
}

export const readView = (view: View) =>
  view.container.querySelector<HTMLElement>("[data-session-read]");
export const link = (root: Element) =>
  root.querySelector<HTMLElement>("[data-previous-conversation]");

export async function click(el: Element | null | undefined) {
  expect(el ?? null).not.toBeNull();
  await act(async () => fireEvent.click(el!));
}

// Press a link to a past conversation, and give the read's box a geometry
// before its entries come in. A box that stayed from the read before keeps
// the place it had, as in a browser.
const scrolls = new WeakMap<HTMLElement, FakeScroll>();
export async function openRead(view: View, from: Element) {
  await click(link(from));
  // Not while it loads either.
  expect(jumpButtons(view)).toHaveLength(0);
  const read = readView(view)!;
  const scroll = scrolls.get(read) ?? fakeGeometry(read);
  scrolls.set(read, scroll);
  await loadRead([entry("p1", agent.id)]);
  await frames();
  // Enabling condition: the read is at its end.
  expect(scroll.geometry.scrollTop).toBe(END);
  return { read, scroll };
}

// The entries of the open read and its done.
export async function loadRead(entries: ReturnType<typeof entry>[]) {
  const { requestId } = store.state.sessionReads.get(agent.id)!;
  await act(async () => {
    for (const e of entries)
      store.dispatch({ type: "log_entry", entry: e, requestId });
    store.dispatch({ type: "log_open_done", agentId: agent.id, requestId });
  });
}

export async function closeRead(view: View) {
  await click(
    view.container.querySelector("[data-session-read-composer-back]"),
  );
  expect(readView(view)).toBeNull();
}
