// The card of a Telegram route ask (task efd4f9dd) and of a messaging-route
// ask on a Telegram route (task 2ff2729f). A telegram-route card lists the
// chats the member's bot has seen whose title holds the step's name, as one
// choice each: one match is picked already, several wait for the member's
// pick, none blocks Apply. A pick that has a route shows that route's values
// now and names the agent it moves from. Apply sends the picked chat id.
// Only the member the ask is for reads their chats and routes and gets
// Apply. A messaging-route card on a Telegram route compares the route's
// values now with the ones asked for, and Apply posts no body.
//
// Hooks: rows are [data-ask-action-key] with data-ask-action-current and
// data-ask-action-requested; the picked chat is data-ask-action-chat-picked.
import { afterAll, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { render, fireEvent, waitFor } = await import("@testing-library/react");
const { useEffect } = await import("react");
const { StoreProvider, useDispatch } = await import("../store.tsx");
const { setApiShim } = await import("../api.ts");
const { setShim, connect } = await import("../ws.ts");
const { AsksStack } = await import("./AsksStack.tsx");
const { resetRouteAskData } = await import("../route-ask-data.ts");
type AskEntry = import("../../shared/types.ts").AskEntry;

const NOW = Date.now();
const agent = (id: string, name: string, userId: string) =>
  ({
    id,
    name,
    roomId: "r1",
    desk: 0,
    access: "standard",
    userId,
  }) as never;
const ASKER = agent("a1", "Asker", "u1");
const PM = agent("a2", "Project Lead", "u2");
const HELPER = agent("a3", "Inbox Helper", "u1");
const MEMBERS = [
  { id: "u1", name: "Morgan" },
  { id: "u2", name: "Casey" },
  { id: "u3", name: "Riley" },
].map((m) => ({
  ...m,
  role: "member",
  avatarColor: "#336699",
  avatarVariant: "classic",
  createdAt: NOW,
})) as never[];

setShim(() => {});
afterAll(() => {
  connect(
    () => {},
    () => {},
  );
  setShim(null);
});

const LEGAL = "-1001000000001";
const BOARD = "-1001000000002";
const BOOK = "-1001000000003";
const chat = (id: string, title: string) => ({
  chat: id,
  type: "supergroup",
  title,
  lastAt: 1,
});

let posts: string[] = [];
let postBodies: unknown[] = [];
let gets: string[] = [];
let chats: unknown[] = [];
let routes: unknown[] = [];
beforeEach(() => {
  // The cards' lists are held per process (ui/route-ask-data.ts).
  resetRouteAskData();
  posts = [];
  postBodies = [];
  gets = [];
  chats = [];
  routes = [];
  setApiShim(async (method, path, body) => {
    if (method === "POST") {
      posts.push(path);
      postBodies.push(body);
      return undefined;
    }
    gets.push(path);
    if (path === "/api/telegram/chats") return chats;
    if (path === "/api/telegram/routes") return routes;
    return undefined;
  });
});
afterAll(() => setApiShim(null));

function Seed({
  entries,
  children,
}: {
  entries: AskEntry[];
  children: React.ReactNode;
}) {
  const dispatch = useDispatch();
  useEffect(() => {
    dispatch({
      type: "session_context",
      context: {
        userId: "u1",
        username: "Morgan",
        role: "owner",
        currentSessionPrefix: "abcd1234",
      } as never,
    });
    for (const a of [ASKER, PM, HELPER])
      dispatch({ type: "agent_added", agent: a });
    dispatch({ type: "users_list", users: MEMBERS });
    dispatch({ type: "asks_loaded", entries, revision: 0 });
  }, [dispatch, entries]);
  return <>{children}</>;
}

async function mount(step: Record<string, unknown>, memberUserId = "u1") {
  const entry = {
    id: "tg000001",
    agentId: "a1",
    memberUserId,
    prompt: "Please route the Akido group to the Project Lead.",
    createdAt: NOW,
    updatedAt: NOW,
    step,
  } as AskEntry;
  const view = render(
    <StoreProvider>
      <Seed entries={[entry]}>
        <AsksStack agentId="a1" isMobile={false} />
      </Seed>
    </StoreProvider>,
  );
  await waitFor(() =>
    expect(view.container.querySelectorAll("[data-ask]").length).toBe(1),
  );
  const block = () =>
    view.container.querySelector<HTMLElement>(
      `[data-ask="tg000001"] [data-ask-action]`,
    );
  const radios = () => [
    ...(block()?.querySelectorAll<HTMLInputElement>('input[type="radio"]') ??
      []),
  ];
  const apply = () =>
    block()?.querySelector<HTMLButtonElement>("[data-ask-action-apply]") ??
    null;
  const picked = () =>
    block()?.getAttribute("data-ask-action-chat-picked") ?? null;
  const has = (mark: string) =>
    (block()?.querySelectorAll(`[${mark}]`).length ?? 0) > 0;
  const rows = () =>
    Object.fromEntries(
      [
        ...(block()?.querySelectorAll<HTMLElement>("[data-ask-action-key]") ??
          []),
      ].map((r) => [
        r.dataset.askActionKey,
        {
          current: r.dataset.askActionCurrent,
          requested: r.dataset.askActionRequested,
        },
      ]),
    );
  return { view, block, radios, apply, picked, has, rows };
}

const step = (extra: Record<string, unknown> = {}) => ({
  kind: "telegram-route",
  chatName: "akido",
  agentId: "a2",
  ...extra,
});
const tick = () => new Promise((r) => setTimeout(r, 20));
// Clicks Apply when the card has one and waits a moment: a card that cannot
// run must post nothing either way.
async function tryApply(m: Awaited<ReturnType<typeof mount>>) {
  const button = m.apply();
  if (button) {
    fireEvent.click(button);
    await tick();
  }
}

it("one matching chat is picked; its route's values are the values now, the card names the agent it moves from, and Apply sends the chat id", async () => {
  chats = [chat(LEGAL, "Akido Legal Team"), chat(BOOK, "Book club")];
  routes = [
    {
      id: "t_1",
      chat: LEGAL,
      name: "Akido Legal Team",
      agentId: "a3",
      replyMode: "read",
      prefix: "[legal]",
      createdAt: 1,
    },
  ];
  const m = await mount(step({ replyMode: "bot" }));
  await waitFor(() => expect(m.picked()).toBe(LEGAL));
  expect(m.radios().length).toBe(0);
  expect(m.rows()).toEqual({
    agent: { current: "a3", requested: "a2" },
    replies: { current: "read", requested: "bot" },
    prefix: { current: "[legal]", requested: "" },
  });
  expect(m.has("data-ask-action-tg-moves")).toBe(true);
  expect(m.has("data-ask-action-tg-none")).toBe(false);
  fireEvent.click(m.apply()!);
  await waitFor(() => expect(posts.length).toBe(1));
  expect([posts[0], postBodies[0]]).toEqual([
    "/api/asks/tg000001/action",
    { chat: LEGAL },
  ]);
});

it("several matches, matched without case, wait for the member's pick; Apply sends the picked chat id", async () => {
  chats = [
    chat(LEGAL, "Akido Legal Team"),
    chat(BOARD, "AKIDO board"),
    chat(BOOK, "Book club"),
  ];
  const m = await mount(step());
  await waitFor(() => expect(m.radios().length).toBe(2));
  expect(m.radios().map((r) => [r.value, r.checked])).toEqual([
    [LEGAL, false],
    [BOARD, false],
  ]);
  expect(m.picked()).toBe(null);
  // No route on either chat: no value now.
  expect(m.rows().agent).toEqual({ current: undefined, requested: "a2" });
  await tryApply(m);
  expect(posts.length).toBe(0);
  fireEvent.click(m.radios()[1]);
  await waitFor(() => expect(m.picked()).toBe(BOARD));
  expect(m.has("data-ask-action-tg-moves")).toBe(false);
  fireEvent.click(m.apply()!);
  await waitFor(() => expect(posts.length).toBe(1));
  expect(postBodies[0]).toEqual({ chat: BOARD });
});

it("no matching chat: the blocker line, no choice and no run", async () => {
  chats = [chat(BOOK, "Book club")];
  const m = await mount(step());
  await waitFor(() => expect(m.has("data-ask-action-tg-none")).toBe(true));
  expect(m.radios().length).toBe(0);
  expect(m.picked()).toBe(null);
  // The blocker replaces the shell warning.
  expect(m.has("data-ask-action-tg-shell")).toBe(false);
  await tryApply(m);
  expect(posts.length).toBe(0);
});

it("a viewer who is not the ask's member reads no Telegram lists and gets no choice and no Apply", async () => {
  chats = [chat(LEGAL, "Akido Legal Team")];
  const m = await mount(step(), "u3");
  await waitFor(() => expect(m.has("data-ask-action-tg-other")).toBe(true));
  await tick();
  expect(gets.filter((p) => p.startsWith("/api/telegram/")).length).toBe(0);
  expect(m.radios().length).toBe(0);
  expect(m.picked()).toBe(null);
  expect(m.apply()).toBe(null);
});

it("a messaging-route card on a Telegram route reads the member's Telegram routes, compares each key of set, and Apply posts no body", async () => {
  routes = [
    {
      id: "t_9",
      chat: LEGAL,
      name: "Akido Legal Team",
      agentId: "a3",
      replyMode: "read",
      createdAt: 1,
    },
  ];
  const m = await mount({
    kind: "messaging-route",
    app: "telegram",
    routeId: "t_9",
    set: { replyMode: "ask", prefix: "[tg]", agentId: "a2" },
  });
  await waitFor(() => expect(m.rows().replyMode?.current).toBe("read"));
  expect(m.rows()).toEqual({
    replyMode: { current: "read", requested: "ask" },
    prefix: { current: "", requested: "[tg]" },
    agentId: { current: "a3", requested: "a2" },
  });
  expect(m.block()!.hasAttribute("data-ask-action-gone")).toBe(false);
  expect(gets.includes("/api/telegram/routes")).toBe(true);
  expect(
    gets.filter(
      (p) => p.startsWith("/api/whatsapp") || p.startsWith("/api/discord"),
    ).length,
  ).toBe(0);
  fireEvent.click(m.apply()!);
  await waitFor(() => expect(posts.length).toBe(1));
  expect([posts[0], postBodies[0]]).toEqual([
    "/api/asks/tg000001/action",
    undefined,
  ]);
});
