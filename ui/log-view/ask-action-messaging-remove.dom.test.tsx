// The cards of the asks that take something of a messaging app away (task
// e45ae707): one route deleted, and WhatsApp, Telegram or a Discord bot
// disconnected. The card says what goes, from the member's own lists of that
// app. The button waits for them and asks again before it runs. Only the
// member the ask is for reads the lists and gets the button.
import { afterAll, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";
import { dataChips } from "../test-support/data-values.ts";

setUpDomTestFile();

const { act, fireEvent, waitFor } = await import("@testing-library/react");
const { setApiShim, ApiError } = await import("../api.ts");
const { setShim, connect } = await import("../ws.ts");
const { resetRouteAskData } = await import("../route-ask-data.ts");
const { shows } = await import("../test-support/ask-pick.ts");
const { memberAsk, mount, seeded } =
  await import("../test-support/ask-action-fixture.tsx");

setShim(() => {});
afterAll(() => {
  connect(
    () => {},
    () => {},
  );
  setShim(null);
});

const BOT = "1100000000000000001";
const BOT_2 = "1100000000000000002";
const ID = "rem00001";
type App = "discord" | "whatsapp" | "telegram";
const APPS: App[] = ["discord", "whatsapp", "telegram"];

const route = (id: string, name: string, over: object = {}) => ({
  id,
  name,
  // Curator, an agent of the fixture.
  agentId: "t1",
  chat: `chat-${id}`,
  group: true,
  botId: BOT,
  guildId: "1200000000000000001",
  scope: "channel",
  targetId: id,
  trigger: "mention",
  replyMode: "ask",
  createdAt: 1,
  ...over,
});
const TWO = [route("x_1", "Family chat"), route("x_2", "Board chat")];

let posts: [path: string, body: unknown][] = [];
let gets: string[] = [];
// What the routes list of the app under test answers.
let routes: () => unknown = () => TWO;
beforeEach(() => {
  resetRouteAskData();
  posts = [];
  gets = [];
  routes = () => TWO;
  setApiShim(async (method, path, body) => {
    if (method !== "GET") {
      posts.push([`${method} ${path}`, body]);
      return undefined;
    }
    gets.push(path);
    if (/^\/api\/\w+\/routes$/.test(path)) return routes();
    if (path === "/api/discord")
      return [
        [BOT, "Support bot"],
        [BOT_2, "Other bot"],
      ].map(([id, name]) => ({
        id,
        name,
        addedAt: 1,
        status: { state: "connected" },
        inviteUrl: "https://discord.com/oauth2/authorize",
      }));
    // The chats seen and the servers of a bot.
    return [];
  });
});
afterAll(() => setApiShim(null));

const del = (app: App, routeId = "x_1") => ({
  kind: "messaging-route-delete",
  app,
  routeId,
});
const disconnect = (app: App) => ({
  kind: "messaging-disconnect",
  app,
  ...(app === "discord" ? { botId: BOT } : {}),
});

// The card as Morgan (u1) sees it; `memberUserId` is who the ask is for.
async function card(step: Record<string, unknown>, memberUserId = "u1") {
  const m = await mount([{ ...memberAsk(ID, step), memberUserId } as never]);
  await act(async () => {
    seeded({
      type: "session_context",
      context: {
        userId: "u1",
        username: "Morgan",
        role: "owner",
        currentSessionPrefix: "abcd1234",
      },
    } as never);
  });
  return {
    view: m.view,
    block: () => m.block(ID)!,
    apply: () => m.apply(ID),
    lost: () =>
      m.block(ID)!.querySelector<HTMLElement>("[data-ask-action-routes-lost]"),
  };
}
const messagingReads = () =>
  gets.filter((path) => /^\/api\/(discord|whatsapp|telegram)\b/.test(path));

// Two clicks: the first arms the button, the second runs the ask.
async function runs(apply: () => HTMLButtonElement | null) {
  await waitFor(() => expect(apply()!.disabled).toBe(false));
  await act(async () => {
    fireEvent.click(apply()!);
  });
  expect(posts.length).toBe(0);
  expect(apply()!.hasAttribute("data-ask-action-confirm")).toBe(true);
  await act(async () => {
    fireEvent.click(apply()!);
  });
  expect(posts).toEqual([[`POST /api/asks/${ID}/action`, undefined]]);
}

it.each(APPS)(
  "a %s route's delete card names the route from the member's own list of that app; the button asks again before it runs",
  async (app) => {
    const { view, block, apply } = await card(del(app));
    await waitFor(() => expect(block().textContent).toContain("Family chat"));
    expect(block().dataset.askActionRoute).toBe("x_1");
    expect(block().textContent).not.toContain("Board chat");
    expect(
      messagingReads().filter((path) => !path.startsWith(`/api/${app}`)).length,
    ).toBe(0);
    await runs(apply);
    view.unmount();
  },
);

it("a route that the list no longer has shows as gone, with no button", async () => {
  const { view, block, apply } = await card(del("discord", "x_404"));
  await waitFor(() =>
    expect(block().hasAttribute("data-ask-action-gone")).toBe(true),
  );
  // Only the read told it: the unseen button keeps the height of the foot.
  expect(apply()!.disabled).toBe(true);
  expect(shows(apply())).toBe(false);
  view.unmount();
});

it.each(APPS)(
  "a %s disconnect card names the routes that go with it; the button asks again before it runs",
  async (app) => {
    // Of two Discord bots, the routes of the ask's bot alone.
    routes = () => [...TWO, route("x_3", "Not this bot", { botId: BOT_2 })];
    const { view, block, apply, lost } = await card(disconnect(app));
    await waitFor(() => expect(lost() === null).toBe(false));
    expect(block().dataset.askActionDisconnect).toBe(app);
    expect(dataChips(lost()).toSorted()).toEqual(
      app === "discord"
        ? ["Board chat", "Family chat"]
        : ["Board chat", "Family chat", "Not this bot"],
    );
    if (app === "discord") {
      expect(block().textContent).toContain("Support bot");
      expect(block().textContent).not.toContain("Other bot");
    }
    await runs(apply);
    view.unmount();
  },
);

it("a disconnect card has no line of routes when the app has none, and has one when the list could not be read", async () => {
  routes = () => [];
  const none = await card(disconnect("telegram"));
  await waitFor(() => expect(none.apply()!.disabled).toBe(false));
  expect(none.lost() === null).toBe(true);
  none.view.unmount();

  resetRouteAskData();
  routes = () => {
    throw new ApiError(500, "internal", "No.");
  };
  const unread = await card(disconnect("telegram"));
  await waitFor(() => expect(unread.apply()!.disabled).toBe(false));
  // It must not read as "no route goes".
  expect(unread.lost() === null).toBe(false);
  expect(unread.lost()!.textContent!.trim()).not.toBe("");
  unread.view.unmount();
});

it.each([del("whatsapp"), disconnect("whatsapp")])(
  "the button waits until the card has read what goes: $kind",
  async (step) => {
    let arrive: (value: unknown) => void = () => {};
    routes = () => new Promise((resolve) => (arrive = resolve));
    const { view, block, apply } = await card(step);
    await waitFor(() => expect(gets).toContain("/api/whatsapp/routes"));
    expect(apply()!.disabled).toBe(true);
    await act(async () => arrive(TWO));
    await waitFor(() => expect(apply()!.disabled).toBe(false));
    expect(block().textContent).toContain("Family chat");
    view.unmount();
  },
);

it.each([...APPS.map((app) => del(app)), ...APPS.map(disconnect)])(
  "another member's ask reads none of the viewer's lists and has no button: $kind of $app",
  async (step) => {
    const { view, block, apply } = await card(step, "u2");
    await act(() => new Promise<void>((r) => setTimeout(r, 20)));
    expect(block() === null).toBe(false);
    expect(messagingReads().length).toBe(0);
    expect(apply() === null).toBe(true);
    view.unmount();
  },
);

// Task 557ce78d: the line with the dots is the one that says what goes, so the
// button does not move up when there is nothing to say.
it.each([
  { what: "no route goes", step: disconnect("telegram"), after: [], says: "" },
  {
    what: "routes go",
    step: disconnect("telegram"),
    after: TWO,
    says: "Family",
  },
  {
    what: "the route stopped before",
    step: del("telegram"),
    after: [route("x_1", "Family chat", { dead: "chat" })],
    says: "",
  },
  {
    what: "its agent is not found",
    step: del("telegram"),
    after: [route("x_1", "Family chat", { agentId: "ghost" })],
    says: "",
  },
  { what: "its agent", step: del("telegram"), after: TWO, says: "Curator" },
])(
  "one line holds its place from the read on: $step.kind, $what",
  async ({ step, after, says }) => {
    let arrive: (value: unknown) => void = () => {};
    routes = () => new Promise((resolve) => (arrive = resolve));
    const { view, block, apply } = await card(step);
    const line = () => block().querySelector("[data-ask-action-lost-line]");
    await waitFor(() => expect(gets).toContain("/api/telegram/routes"));
    const held = line();
    expect(held?.querySelector("[data-loading-dots]") ?? null).not.toBe(null);
    await act(async () => arrive(after));
    await waitFor(() => expect(apply()!.disabled).toBe(false));
    expect(line() === held).toBe(true);
    expect(line()!.querySelector("[data-loading-dots]") === null).toBe(true);
    const text = line()!.textContent!.trim();
    expect(says === "" ? text === "" : text.includes(says)).toBe(true);
    view.unmount();
  },
);
