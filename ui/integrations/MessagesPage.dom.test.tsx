// The Messages tab of Integrations (task eea114cc): each connected app with
// its state, what needs the member, and the right of each chat. The forms of
// each app are in the tests of its section, the log and the page's reads in
// MessageLog.dom.test.tsx. Copy is never matched, only the hooks.
import { afterEach, describe, expect, it, jest } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act } = await import("@testing-library/react");
const { setApiShim } = await import("../api.ts");
const { searchPicker } = await import("../test-support/search-picker.ts");
const {
  DC_ID,
  LINKED,
  TG_ID,
  WA_ID,
  dcBot,
  dcRoute,
  fakeOffice,
  gmRoute,
  mailbox,
  readOnlyMember,
  refused,
  settle,
  showMessages,
  tgBot,
  tgRoute,
  waRow,
} = await import("../test-support/messages-page-fixture.tsx");
type FakeOffice =
  import("../test-support/messages-page-fixture.tsx").FakeOffice;
type ShownMessages =
  import("../test-support/messages-page-fixture.tsx").ShownMessages;

afterEach(() => {
  jest.useRealTimers();
  setApiShim(null);
  window.history.replaceState(null, "", "/");
});

const LOG = "/api/messages/log";
const reads = (o: FakeOffice, path: string) =>
  o.calls.filter((c) => c.method === "GET" && c.path.split("?")[0] === path);
const writes = (o: FakeOffice) => o.calls.filter((c) => c.method !== "GET");
const connected = (over: Partial<FakeOffice> = {}) =>
  fakeOffice({
    whatsapp: LINKED,
    waRows: [waRow()],
    bots: [dcBot()],
    dcRoutes: [dcRoute()],
    telegram: tgBot(),
    tgRoutes: [tgRoute()],
    ...over,
  });
// source id: state, of each head.
const heads = (s: ShownMessages) =>
  Object.fromEntries(
    s
      .all("[data-message-source]")
      .map((el) => [
        el.getAttribute("data-message-source"),
        el.getAttribute("data-message-source-state"),
      ]),
  );
const attention = (s: ShownMessages) =>
  s.values("[data-messages-attention-row]", "data-messages-attention-row");
// A wait of the fake clock, in steps that let the page's reads land.
async function pass(ms: number) {
  for (let left = ms; left > 0; left -= 500) {
    await act(async () => {
      jest.advanceTimersByTime(Math.min(left, 500));
    });
    await settle();
  }
}
describe("messages: the apps", () => {
  it("an app that is not connected has its connect card and no head; one that is has a head with its state", async () => {
    fakeOffice({ telegram: tgBot() });
    const s = await showMessages();
    expect(heads(s)).toEqual({ [TG_ID]: "connected" });
    expect(s.q("[data-whatsapp-link]")).not.toBeNull();
    expect(s.q("form[data-discord-connect-form]")).not.toBeNull();
    expect(s.q("form[data-telegram-connect-form]")).toBeNull();
  });

  it("the head says connecting before the first contact, lost once a contact ended, and dead; a pushed status changes it", async () => {
    const since = Date.now();
    connected({
      whatsapp: { ...LINKED, connected: false },
      bots: [dcBot({ state: "connecting", since })],
      telegram: tgBot({ state: "dead", reason: "conflict", since }),
    });
    const s = await showMessages();
    expect(heads(s)).toEqual({
      [WA_ID]: "connecting",
      [DC_ID]: "lost",
      [TG_ID]: "dead",
    });
    await s.push({
      type: "whatsapp_status",
      status: { ...LINKED, connected: false, since },
    });
    await s.push({ type: "discord_status", bots: [dcBot()] });
    await s.push({ type: "telegram_status", bot: tgBot() });
    expect(heads(s)).toEqual({
      [WA_ID]: "lost",
      [DC_ID]: "connected",
      [TG_ID]: "connected",
    });
  });

  it("Gmail's head has the same states, and a pushed status changes it", async () => {
    fakeOffice({
      gmail: mailbox({ status: { state: "connecting" } }),
      gmRoutes: [gmRoute()],
    });
    const s = await showMessages();
    expect(heads(s)).toEqual({ gmail: "connecting" });
    const since = Date.now();
    for (const [status, state] of [
      [{ state: "connected" }, "connected"],
      [{ state: "no_contact", since }, "lost"],
      [{ state: "dead", reason: "signed_out", since }, "dead"],
    ] as const) {
      await s.push({ type: "gmail_status", gmail: mailbox({ status }) });
      expect(heads(s)).toEqual({ gmail: state });
    }
    await s.push({ type: "gmail_status", gmail: null });
    expect(heads(s)).toEqual({});
  });

  it("while company sign-in pauses the member every head says so, and no app needs them", async () => {
    connected({
      whatsapp: { ...LINKED, connected: false, since: 1 },
      telegram: tgBot({ state: "dead", reason: "crash_loop", since: 1 }),
      gmail: mailbox({
        status: { state: "dead", reason: "signed_out", since: 1 },
      }),
      gmRoutes: [gmRoute()],
      sources: {
        paused: true,
        sources: [],
        agents: [],
        lost: { refused: 0, unreadable: 0 },
      },
    });
    const s = await showMessages();
    expect(heads(s)).toEqual({
      [WA_ID]: "paused",
      [DC_ID]: "paused",
      [TG_ID]: "paused",
      gmail: "paused",
    });
    expect(attention(s)).toEqual([]);
  });
});

describe("messages: what needs the member", () => {
  it("nothing does: the block is not drawn", async () => {
    connected();
    const s = await showMessages();
    expect(s.count("[data-message-route]")).toBe(3);
    expect(s.q("[data-messages-attention]")).toBeNull();
  });

  // A row that Gmail's answer adds would push down what the member reads.
  it("says nothing before every app answered, Gmail too", async () => {
    const o = connected({
      gmail: mailbox({
        status: { state: "dead", reason: "signed_out", since: 1 },
      }),
      sources: {
        paused: false,
        sources: [{ id: TG_ID }],
        agents: [],
        lost: { refused: 1, unreadable: 0 },
      },
    });
    const gate = Promise.withResolvers<void>();
    o.before = (_method, path) =>
      path === "/api/gmail" ? gate.promise : undefined;
    const s = await showMessages();
    await settle();
    expect(attention(s)).toEqual([]);
    gate.resolve();
    await settle();
    await settle();
    expect(attention(s)).toEqual(["source", "lost"]);
  });

  it("a dead app at once, with the way back in its row; a lost one after a minute, and no longer than it is lost", async () => {
    jest.useFakeTimers();
    const now = Date.now();
    connected({
      telegram: tgBot({ state: "dead", reason: "token_refused", since: now }),
      bots: [dcBot({ state: "connecting", since: now })],
    });
    const s = await showMessages();
    expect(attention(s)).toEqual(["source"]);
    await s.click("[data-messages-attention] [data-telegram-reconnect]");
    expect(
      s.q("[data-messages-attention] form[data-telegram-connect-form]"),
    ).not.toBeNull();
    await pass(58_000);
    expect(attention(s)).toEqual(["source"]);
    await pass(4_000);
    expect(attention(s)).toEqual(["source", "source"]);
    await s.push({ type: "discord_status", bots: [dcBot()] });
    expect(attention(s)).toEqual(["source"]);
  });

  it("a dead WhatsApp has its new link in the row", async () => {
    connected({
      whatsapp: { state: "dead", reason: "crash_loop", since: 1 },
    });
    const s = await showMessages();
    expect(attention(s)).toEqual(["source"]);
    for (const hook of ["data-whatsapp-link", "data-whatsapp-code-form"])
      expect([hook, s.count(`[${hook}]`)]).toEqual([hook, 1]);
    expect(
      s.q("[data-messages-attention] [data-whatsapp-link]"),
    ).not.toBeNull();
  });

  it("each dead route, and its button opens that route's form", async () => {
    connected({
      waRows: [waRow(), waRow({ id: "r_2", name: "Dad", dead: "agent_gone" })],
      dcRoutes: [dcRoute({ dead: "agent_chat_only" })],
    });
    const s = await showMessages();
    expect(attention(s)).toEqual(["route", "route"]);
    expect(s.values("[data-message-fix]", "data-message-fix").sort()).toEqual([
      "d_1",
      "r_2",
    ]);
    await s.click('[data-message-fix="r_2"]');
    const name = s.at(
      "[data-whatsapp-add-form] [name=whatsappRowName]",
    ) as HTMLInputElement;
    expect(name.value).toBe("Dad");
    // One form at a time.
    await s.click('[data-message-fix="d_1"]');
    expect(s.q("[data-discord-route-form]")).not.toBeNull();
    expect(s.q("[data-whatsapp-add-form]")).toBeNull();
  });

  it("an agent that cannot run, and its button opens the agent; what got lost, and its button opens the log on the problems", async () => {
    const o = connected({
      sources: {
        paused: false,
        sources: [{ id: TG_ID }],
        agents: [{ agentId: "a1", reason: "signed_out", waiting: 2 }],
        lost: { refused: 1, unreadable: 1 },
      },
    });
    const s = await showMessages();
    expect(attention(s)).toEqual(["agent", "lost"]);
    await s.click('[data-messages-attention-row="lost"] button');
    expect(s.at('[data-message-tab="log"]').getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(reads(o, LOG).at(-1)?.path).toContain("problems=1");
    await s.click('[data-message-tab="chats"]');
    await s.click('[data-messages-attention-row="agent"] button');
    expect(s.links).toContainEqual({ agentId: "a1" });
  });
});

const APPS = [
  {
    app: "whatsapp",
    id: "r_1",
    rows: (right: string): Partial<FakeOffice> => ({
      waRows: [
        waRow(
          right === "read"
            ? { readOnly: true }
            : right === "auto"
              ? { sendDirect: true }
              : {},
        ),
      ],
    }),
    body: {
      read: { readOnly: true },
      draft: { readOnly: false, sendDirect: false },
      auto: { readOnly: false, sendDirect: true },
    },
  },
  ...(["discord", "telegram"] as const).map((app) => ({
    app,
    id: app === "discord" ? "d_1" : "t_1",
    rows: (right: string): Partial<FakeOffice> => {
      const replyMode =
        right === "read" ? "read" : right === "auto" ? "bot" : "ask";
      return app === "discord"
        ? { dcRoutes: [dcRoute({ replyMode })] }
        : { tgRoutes: [tgRoute({ replyMode })] };
    },
    body: {
      read: { replyMode: "read" },
      draft: { replyMode: "ask" },
      auto: { replyMode: "bot" },
    },
  })),
];
type Right = "read" | "draft" | "auto";

describe("messages: the right of a chat", () => {
  const select = (id: string) => `select[data-message-rights="${id}"]`;
  const value = (s: ShownMessages, id: string) =>
    (s.at(select(id)) as HTMLSelectElement).value;

  for (const { app, id, rows, body } of APPS) {
    const patch = (right: Right) => ({
      method: "PATCH",
      path: `/api/${app}/routes/${id}`,
      body: body[right],
    });

    it(`${app}: the row shows it, and a pick is one PATCH of the right alone`, async () => {
      for (const right of ["read", "draft", "auto"] as const) {
        connected(rows(right));
        const s = await showMessages();
        expect([right, value(s, id)]).toEqual([right, right]);
        s.view.unmount();
      }
      const o = connected(rows("auto"));
      const s = await showMessages();
      await s.change(select(id), "read");
      await s.change(select(id), "draft");
      expect(writes(o)).toEqual([patch("read"), patch("draft")]);
      expect(value(s, id)).toBe("draft");
      expect(s.q("[data-message-auto-confirm]")).toBeNull();
    });

    it(`${app}: "sends by itself" asks first, and the row shows it only once the server has it`, async () => {
      const o = connected(rows("draft"));
      const s = await showMessages();
      await s.change(select(id), "auto");
      const confirm = `[data-message-auto-confirm="${id}"]`;
      expect(s.q(confirm)).not.toBeNull();
      expect([writes(o), value(s, id)]).toEqual([[], "draft"]);
      const gate = Promise.withResolvers<void>();
      o.before = (method) => (method === "PATCH" ? gate.promise : undefined);
      await s.click(`${confirm} [data-message-auto-yes]`);
      expect([writes(o), value(s, id)]).toEqual([[patch("auto")], "draft"]);
      gate.resolve();
      await settle();
      await settle();
      expect(value(s, id)).toBe("auto");
      expect(s.q(confirm)).toBeNull();
    });
  }

  it("a refused change leaves the right as it was, with a line", async () => {
    const o = connected();
    const s = await showMessages();
    o.before = (method) => {
      if (method === "PATCH") throw refused();
    };
    await s.change(select("t_1"), "read");
    expect(writes(o)).toHaveLength(1);
    expect(value(s, "t_1")).toBe("draft");
    expect(s.q("[role=alert]")).not.toBeNull();
  });

  it("a member who may only read the environment sees it as text", async () => {
    connected();
    const s = await showMessages(readOnlyMember());
    expect(s.count("[data-message-route]")).toBe(3);
    expect(s.count("select[data-message-rights]")).toBe(0);
    for (const id of ["r_1", "d_1", "t_1"])
      expect([
        id,
        s.at(`[data-message-rights="${id}"]`).textContent !== "",
      ]).toEqual([id, true]);
  });

  it("a half-filled form outlives a look at the log", async () => {
    connected();
    const s = await showMessages();
    await s.click('[data-telegram-route-edit="t_1"]');
    const name = "[data-telegram-route-form] [name=telegramRouteName]";
    await s.change(name, "Half a na");
    await s.click('[data-message-tab="log"]');
    await s.click('[data-message-tab="chats"]');
    expect((s.at(name) as HTMLInputElement).value).toBe("Half a na");
  });

  it("opening one app's form closes another's", async () => {
    connected();
    const s = await showMessages();
    await s.click('[data-whatsapp-row-edit="r_1"]');
    expect(s.q("[data-whatsapp-add-form]")).not.toBeNull();
    await s.click('[data-telegram-route-edit="t_1"]');
    expect(s.q("[data-telegram-route-form]")).not.toBeNull();
    expect(s.q("[data-whatsapp-add-form]")).toBeNull();
  });
});

describe("messages: a new chat", () => {
  // The form names the right always: a request that names none is Read only,
  // also when the member picked drafts.
  const FORMS = [
    {
      app: "discord",
      form: "[data-discord-route-form]",
      add: "[data-discord-routes] [data-integrations-add]",
      over: { dcRoutes: [] },
      pick: async (s: ShownMessages) => {
        const place = s
          .at("[data-discord-route-form]")
          .querySelector<HTMLSelectElement>('[name="discordRouteTarget"]')!;
        await s.change(
          '[data-discord-route-form] [name="discordRouteTarget"]',
          [...place.options].find((o) => !o.disabled && o.value)!.value,
        );
      },
      sent: { replyMode: "ask" } as object,
      first: { replyMode: "read" } as object,
    },
    {
      app: "telegram",
      form: "[data-telegram-route-form]",
      add: "[data-telegram-routes] [data-integrations-add]",
      over: {
        tgRoutes: [],
        tgChats: [{ chat: "42", type: "private", title: "Dad", lastAt: 1 }],
      },
      pick: (s: ShownMessages) =>
        s.change('[data-telegram-route-form] [name="telegramRouteChat"]', "42"),
      sent: { replyMode: "ask" } as object,
      first: { replyMode: "read" } as object,
    },
    {
      app: "whatsapp",
      form: "[data-whatsapp-add-form]",
      add: "[data-whatsapp-rows] [data-integrations-add]",
      over: {
        waRows: [],
        waChats: [
          { chat: "447700900124@s.whatsapp.net", name: "Dad", group: false },
        ],
      },
      pick: (s: ShownMessages) =>
        searchPicker(s.at("[data-whatsapp-add-form]"), "whatsappChat").pick(
          "447700900124@s.whatsapp.net",
        ),
      sent: { readOnly: false, sendDirect: false } as object,
      first: { readOnly: true } as object,
    },
  ];

  for (const { app, form, add, over, pick, sent, first } of FORMS)
    it(`${app}: starts at Read only, and the request always names the right`, async () => {
      for (const right of [null, "draft"] as const) {
        const o = connected(over);
        const s = await showMessages();
        await s.click(add);
        const select = `${form} select[name="messageRight"]`;
        expect((s.at(select) as HTMLSelectElement).value).toBe("read");
        await pick(s);
        if (right) await s.change(select, right);
        await s.click(`${form} [data-panel-save]`);
        const posts = writes(o);
        expect(posts.map((c) => [c.method, c.path])).toEqual([
          ["POST", `/api/${app}/routes`],
        ]);
        expect(posts[0].body).toMatchObject(right ? sent : first);
        s.view.unmount();
      }
    });
});
