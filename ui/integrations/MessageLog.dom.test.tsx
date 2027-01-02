// The log of the Messages tab of Integrations (task eea114cc), and when the
// page reads again. The rest of the page is in MessagesPage.dom.test.tsx.
import { afterEach, describe, expect, it, jest } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act } = await import("@testing-library/react");
const { setApiShim } = await import("../api.ts");
const {
  DC_ID,
  LINKED,
  TG_ID,
  agent,
  dcBot,
  dcRoute,
  fakeOffice,
  gmRoute,
  logItem,
  mailbox,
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

const SOURCES = "/api/messages/sources";
const LOG = "/api/messages/log";
const reads = (o: FakeOffice, path: string) =>
  o.calls.filter((c) => c.method === "GET" && c.path.split("?")[0] === path);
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
// A wait of the fake clock, in steps that let the page's reads land.
async function pass(ms: number) {
  for (let left = ms; left > 0; left -= 500) {
    await act(async () => {
      jest.advanceTimersByTime(Math.min(left, 500));
    });
    await settle();
  }
}
// The next read of the path waits for its release.
function holdNext(o: FakeOffice, path: string): () => Promise<void> {
  const gate = Promise.withResolvers<void>();
  o.before = (method, asked) => {
    if (method !== "GET" || asked.split("?")[0] !== path) return;
    o.before = () => {};
    return gate.promise;
  };
  return async () => {
    gate.resolve();
    await settle();
  };
}

describe("messages: the log", () => {
  const openLog = (s: ShownMessages) => s.click('[data-message-tab="log"]');
  const shown = (s: ShownMessages) =>
    s.values("[data-message-log-row]", "data-message-log-row").map(Number);
  // Rows n to 1, in pages of the asked size.
  const pagesOf =
    (newest: () => number): FakeOffice["log"] =>
    (query) => {
      const limit = Number(query.get("limit") ?? 50);
      const from = Number(query.get("before") ?? newest() + 1) - 1;
      const count = Math.min(limit, from);
      return {
        items: Array.from({ length: count }, (_, i) => logItem(from - i)),
        nextBefore: from > count ? String(from - count + 1) : null,
      };
    };
  const range = (from: number, to: number) =>
    Array.from({ length: from - to + 1 }, (_, i) => from - i);

  it("is read once its tab opens: on the problems when something got lost, else on everything", async () => {
    for (const [refusedCount, problems] of [
      [0, null],
      [2, "1"],
    ] as const) {
      const o = connected({
        sources: {
          paused: false,
          sources: [{ id: TG_ID }],
          agents: [],
          lost: { refused: refusedCount, unreadable: 0 },
        },
      });
      const s = await showMessages();
      expect(reads(o, LOG)).toEqual([]);
      await openLog(s);
      expect(reads(o, LOG)).toHaveLength(1);
      const query = new URL(reads(o, LOG)[0].path, "http://office");
      expect([refusedCount, query.searchParams.get("problems")]).toEqual([
        refusedCount,
        problems,
      ]);
      // The chats stay as they were under it.
      expect(s.count("[data-message-route]")).toBe(3);
      s.view.unmount();
    }
  });

  it("a row opens the ask of its draft, the message in its app, or the agent; one with none of them opens nothing", async () => {
    const url = "https://t.me/c/1234567890/3";
    connected({
      log: () => ({
        items: [
          logItem(5, { answer: "draft", askId: "a6b624d3", url }),
          // The agent has it, so the agent helps more than the app.
          logItem(4, { url: "https://t.me/c/1234567890/4" }),
          logItem(3, { result: "skipped", reason: "no_mention", url }),
          logItem(2, { result: "refused", reason: "killed", agentId: "gone" }),
          logItem(1, { result: "refused", reason: "queue_full" }),
        ],
        nextBefore: null,
      }),
    });
    const s = await showMessages();
    await openLog(s);
    const go = (id: number) =>
      s
        .q(`[data-message-log-row="${id}"]`)
        ?.querySelector("[data-message-log-go]") ??
      s.q(`[data-message-log-row="${id}"][data-message-log-go]`);
    expect(
      [5, 4, 3, 2, 1].map((id) => go(id)?.getAttribute("data-message-log-go")),
    ).toEqual(["inbox", "agent", "app", undefined, "agent"]);
    expect(go(3)?.getAttribute("href")).toBe(url);
    await act(async () => (go(4) as HTMLElement).click());
    expect(s.links).toContainEqual({ agentId: "a1" });
  });

  it("the draft's row goes to that ask in the Inbox", async () => {
    connected({
      log: () => ({
        items: [logItem(5, { answer: "draft", askId: "a6b624d3" })],
        nextBefore: null,
      }),
    });
    const s = await showMessages();
    await openLog(s);
    await s.click('[data-message-log-go="inbox"]');
    expect(s.links).toEqual([{ page: "asks", askId: "a6b624d3" }]);
  });

  // The sender and the subject are text of a stranger.
  it("an email's row has its sender and its subject as plain text, and opens the email", async () => {
    const url = "https://mail.google.com/mail/#all/19b1";
    const gmail = { source: "gmail", app: "gmail", chat: "Primary", url };
    fakeOffice({
      gmail: mailbox(),
      gmRoutes: [gmRoute()],
      log: () => ({
        items: [
          logItem(3, {
            ...gmail,
            agentId: "a2",
            agentName: "Trips",
            passedBy: "<b>Mail</b>",
            result: "refused",
            reason: "queue_full",
          }),
          logItem(2, {
            ...gmail,
            sender: "<b>Ana</b> <ana@shop.example>",
            subject: "<img src=x> Your bill",
          }),
          logItem(1, { ...gmail, sender: "bare@shop.example" }),
        ],
        nextBefore: null,
      }),
    });
    const s = await showMessages();
    await openLog(s);
    const row = '[data-message-log-row="2"]';
    const sender = s.at(`${row} [data-message-log-sender]`);
    expect([sender.textContent, sender.getAttribute("title")]).toEqual([
      "<b>Ana</b>",
      "ana@shop.example",
    ]);
    const subject = s.at(`${row} [data-message-log-subject]`);
    expect(subject.textContent).toBe("<img src=x> Your bill");
    for (const el of [sender, subject])
      expect(el.closest('[translate="no"]') !== null).toBe(true);
    // Delivered, and still the email: the other apps open the agent then.
    expect(s.at(row).getAttribute("href")).toBe(url);
    expect(s.at(row).getAttribute("rel")).toContain("noopener");
    expect(
      s.at('[data-message-log-row="1"] [data-message-log-sender]').textContent,
    ).toBe("bare@shop.example");
    // Passed on by an agent: in the row of the one that got it alone.
    expect(
      s.values("[data-message-log-passed-by]", "data-message-log-passed-by"),
    ).toEqual(["<b>Mail</b>"]);
    const passed = s.at('[data-message-log-row="3"]');
    for (const name of ["Trips", "<b>Mail</b>"])
      expect(passed.textContent).toContain(name);
  });

  it("names Gmail's own limit of days for a gap", async () => {
    const gap = { result: "too_old", reason: "age_limit" } as const;
    connected({
      log: () => ({
        items: [
          logItem(2, { ...gap, source: "gmail", app: "gmail" }),
          logItem(1, gap),
        ],
        nextBefore: null,
      }),
    });
    const s = await showMessages();
    await openLog(s);
    const outcome = (id: number) =>
      s.at(`[data-message-log-row="${id}"] [data-message-log-result]`)
        .parentElement!.textContent;
    expect(outcome(2)).not.toBe(outcome(1));
  });

  it("Show more adds the older page; a new message reads what is shown again, and the older rows stay", async () => {
    jest.useFakeTimers();
    let newest = 120;
    const o = connected({ log: pagesOf(() => newest) });
    const s = await showMessages();
    await openLog(s);
    expect(shown(s)).toEqual(range(120, 71));
    await s.click("[data-message-log-more]");
    expect(shown(s)).toEqual(range(120, 21));
    newest = 122;
    await s.push({ type: "messages_changed" });
    await pass(2_500);
    const rows = shown(s);
    expect(rows.slice(0, 3)).toEqual([122, 121, 120]);
    expect(rows).toEqual(range(122, rows.at(-1)!));
    expect(rows.at(-1)).toBeLessThanOrEqual(23);
    // The last page has no more.
    for (let i = 0; i < 5 && s.q("[data-message-log-more]"); i++)
      await s.click("[data-message-log-more]");
    expect(shown(s)).toEqual(range(122, 1));
    for (const { path } of reads(o, LOG))
      expect(
        Number(new URL(path, "http://office").searchParams.get("limit") ?? 50),
      ).toBeLessThanOrEqual(200);
  });

  // The page can miss events for hours: a laptop that slept.
  it("more new messages than one read gives leave no hole between the new rows and the old ones", async () => {
    jest.useFakeTimers();
    let newest = 260;
    const o = connected({ log: pagesOf(() => newest) });
    const s = await showMessages();
    await openLog(s);
    for (let i = 0; i < 4; i++) await s.click("[data-message-log-more]");
    expect(shown(s)).toEqual(range(260, 11));
    newest = 600;
    await s.push({ type: "messages_changed" });
    await pass(2_500);
    const rows = shown(s);
    expect(rows[0]).toBe(600);
    expect(rows).toEqual(range(600, rows.at(-1)!));
    // The most that the route gives in one read.
    const last = new URL(reads(o, LOG).at(-1)!.path, "http://office");
    expect(Number(last.searchParams.get("limit"))).toBeLessThanOrEqual(200);
  });

  it("a new message during a slow Show more does not end it", async () => {
    jest.useFakeTimers();
    let newest = 120;
    const o = connected({ log: pagesOf(() => newest) });
    const s = await showMessages();
    await openLog(s);
    const release = holdNext(o, LOG);
    await s.click("[data-message-log-more]");
    newest = 121;
    await s.push({ type: "messages_changed" });
    await pass(2_500);
    await release();
    expect(shown(s)).toEqual(range(120, 21));
    await pass(2_500);
    expect(shown(s)[0]).toBe(121);
    expect(shown(s).at(-1)).toBeLessThanOrEqual(22);
  });

  it("an answer that comes after the filter or the source changed is dropped", async () => {
    const o = connected({
      log: (query) => ({
        items: [
          logItem(
            query.get("problems") ? 1 : query.get("source") === DC_ID ? 3 : 2,
          ),
        ],
        nextBefore: null,
      }),
    });
    const s = await showMessages();
    const releaseAll = holdNext(o, LOG);
    await openLog(s);
    await s.click('[data-message-log-filter="problems"]');
    expect(shown(s)).toEqual([1]);
    await releaseAll();
    expect(shown(s)).toEqual([1]);
    const releaseEverything = holdNext(o, LOG);
    await s.click('[data-message-log-filter="all"]');
    await s.change('select[name="messageLogSource"]', DC_ID);
    expect(shown(s)).toEqual([3]);
    await releaseEverything();
    expect(shown(s)).toEqual([3]);
  });

  it("a read that fails says so and can be tried again", async () => {
    const o = connected({ log: pagesOf(() => 2) });
    const s = await showMessages();
    o.before = (_method, path) => {
      if (path.startsWith(LOG)) throw refused();
    };
    await openLog(s);
    expect(s.q("[role=alert]")).not.toBeNull();
    expect(shown(s)).toEqual([]);
    o.before = () => {};
    await s.click('[data-message-log-filter="problems"]');
    expect(s.q("[role=alert]")).toBeNull();
    expect(shown(s)).toEqual([2, 1]);
  });
});

describe("messages: when it reads again", () => {
  const LISTS = [
    SOURCES,
    "/api/gmail/routes",
    "/api/whatsapp/routes",
    "/api/discord/routes",
    "/api/telegram/routes",
  ];
  const counts = (o: FakeOffice) => LISTS.map((path) => reads(o, path).length);

  it("many events are one round now at most and one after them, each 2 seconds", async () => {
    jest.useFakeTimers();
    const o = connected();
    const s = await showMessages();
    expect(counts(o)).toEqual([1, 1, 1, 1, 1]);
    await pass(5_000);
    expect(counts(o)).toEqual([1, 1, 1, 1, 1]);
    // 6 seconds of events, ten a second.
    for (let i = 0; i < 12; i++) {
      for (let n = 0; n < 5; n++) await s.push({ type: "messages_changed" });
      await pass(500);
    }
    o.waRows = [waRow({ name: "Last" })];
    await s.push({ type: "messages_changed" });
    await pass(2_500);
    for (const [i, count] of counts(o).entries()) {
      expect([LISTS[i], count >= 3 && count <= 6]).toEqual([LISTS[i], true]);
    }
    expect(s.at('[data-message-route="r_1"]').textContent).toContain("Last");
    const after = counts(o);
    await pass(5_000);
    expect(counts(o)).toEqual(after);
  });

  it("an older answer does not replace a newer one", async () => {
    jest.useFakeTimers();
    const o = connected({ tgRoutes: [tgRoute({ name: "First" })] });
    const s = await showMessages();
    await pass(3_000);
    o.tgRoutes = [tgRoute({ name: "Second" })];
    const release = holdNext(o, "/api/telegram/routes");
    await s.push({ type: "messages_changed" });
    await pass(2_500);
    o.tgRoutes = [tgRoute({ name: "Third" })];
    await s.push({ type: "messages_changed" });
    await pass(2_500);
    const text = () => s.at('[data-message-route="t_1"]').textContent;
    expect(text()).toContain("Third");
    await release();
    expect(text()).toContain("Third");
  });

  it("a routed agent that changes its state, manager or access, or goes, is a reason; any other agent's is none", async () => {
    jest.useFakeTimers();
    const o = connected();
    const routed = agent("a1");
    const other = agent("a2");
    const s = await showMessages({ agents: [routed, other] });
    await pass(3_000);
    const roundsOf = async (agents: (typeof routed)[]) => {
      const before = counts(o);
      await s.set({ agents });
      await pass(3_000);
      return counts(o).map((n, i) => n - before[i]);
    };
    expect(await roundsOf([routed, agent("a2", { state: "error" })])).toEqual([
      0, 0, 0, 0, 0,
    ]);
    for (const next of [
      [agent("a1", { state: "error" }), other],
      [agent("a1", { state: "error", userId: "u2" }), other],
      [agent("a1", { state: "error", userId: "u2", access: "chat" }), other],
      [other],
    ])
      expect(await roundsOf(next)).toEqual([1, 1, 1, 1, 1]);
  });

  // A server that restarted sends no event for what changed meanwhile, and
  // the socket comes back with a new full_state (hydrationEpoch).
  it("after the connection to the office comes back: the states, the lists and an open log", async () => {
    jest.useFakeTimers();
    const o = connected({
      log: () => ({ items: [logItem(1)], nextBefore: null }),
    });
    const s = await showMessages();
    await s.click('[data-message-tab="log"]');
    await pass(3_000);
    o.telegram = tgBot({ state: "dead", reason: "conflict", since: 1 });
    o.tgRoutes = [tgRoute({ name: "Renamed" })];
    o.log = () => ({ items: [logItem(2), logItem(1)], nextBefore: null });
    await s.set({ hydrationEpoch: 7 });
    await pass(3_000);
    expect(
      s
        .at("[data-message-source^=telegram]")
        .getAttribute("data-message-source-state"),
    ).toBe("dead");
    expect(s.at('[data-message-route="t_1"]').textContent).toContain("Renamed");
    expect(s.count("[data-message-log-row]")).toBe(2);
  });

  it("a bot that goes away is a reason, also when the page opened with none", async () => {
    jest.useFakeTimers();
    const o = connected({ telegram: null, tgRoutes: [] });
    const s = await showMessages();
    await pass(3_000);
    for (const bot of [tgBot(), null]) {
      const before = counts(o);
      await s.push({ type: "telegram_status", bot });
      await pass(3_000);
      expect([bot === null, counts(o)]).toEqual([
        bot === null,
        before.map((n) => n + 1),
      ]);
    }
  });

  it("nothing is read after the page closes", async () => {
    jest.useFakeTimers();
    const o = connected();
    const s = await showMessages();
    expect(reads(o, SOURCES)).toHaveLength(1);
    await s.push({ type: "messages_changed" });
    s.view.unmount();
    const after = o.calls.length;
    await pass(5_000);
    expect(o.calls).toHaveLength(after);
  });
});
