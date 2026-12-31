// The apps that report their messages, on the Messages tab of Integrations
// (task eea114cc): the state of each, what needs the member, its chats, its
// rows in the log, and when the page reads again for them. The rest of the
// page is in MessagesPage.dom.test.tsx and MessageLog.dom.test.tsx. Copy is
// never matched, only the hooks and the app's own words.
import { afterEach, describe, expect, it, jest } from "bun:test";
import type { AppSource } from "../../shared/message-log.ts";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act } = await import("@testing-library/react");
const { setApiShim } = await import("../api.ts");
const { TG_ID, agent, fakeOffice, logItem, settle, showMessages, tgBot } =
  await import("../test-support/messages-page-fixture.tsx");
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
const idOf = (name: string) => `app:${name}:5`;
const app = (name: string, over: Partial<AppSource> = {}): AppSource => ({
  name,
  reportedAt: Date.now() - 1_000,
  chats: [],
  ...over,
});
const sourcesOf = (apps: AppSource[], paused = false) => ({
  paused,
  sources: [
    { id: TG_ID },
    ...apps.map((a) => ({ id: idOf(a.name), lastAt: 5, app: a })),
  ],
  agents: [],
  lost: { refused: 0, unreadable: 0 },
});
const withApps = (apps: AppSource[], over: Partial<FakeOffice> = {}) =>
  fakeOffice({ telegram: tgBot(), sources: sourcesOf(apps), ...over });
const states = (s: ShownMessages) =>
  Object.fromEntries(
    s
      .all('[data-message-source^="app:"]')
      .map((el) => [
        el.getAttribute("data-message-source")!.split(":")[1],
        el.getAttribute("data-message-source-state"),
      ]),
  );
const attention = (s: ShownMessages) =>
  s
    .values(
      '[data-messages-attention-row="source"]',
      "data-messages-attention-id",
    )
    .map((id) => id!.split(":")[1])
    .sort();
const reads = (o: FakeOffice) =>
  o.calls.filter((c) => c.method === "GET" && c.path === SOURCES).length;
// A wait of the fake clock, in steps that let the page's reads land.
async function pass(ms: number) {
  for (let left = ms; left > 0; left -= 500) {
    await act(async () => {
      jest.advanceTimersByTime(Math.min(left, 500));
    });
    await settle();
  }
}

describe("messages: the apps that report", () => {
  it("each has its state, the first that holds of stopped, down, problem, late and connected; all but a stopped and a connected one need the member", async () => {
    const past = Date.now() - 1;
    const later = Date.now() + 3_600_000;
    const all = { problem: "signed out", lateAt: past };
    withApps([
      app("stopped", { ...all, service: "stopped" }),
      app("down", { ...all, service: "down" }),
      app("problem", all),
      app("late", { lateAt: past }),
      app("fine", { lateAt: later }),
      app("free"),
    ]);
    const s = await showMessages();
    expect(states(s)).toEqual({
      stopped: "stopped",
      down: "down",
      problem: "problem",
      late: "late",
      fine: "connected",
      free: "connected",
    });
    expect(attention(s)).toEqual(["down", "late", "problem"]);
    expect(
      s.at(`[data-messages-attention-id="${idOf("problem")}"]`).textContent,
    ).toContain("signed out");
    // When it last reported: green alone says more than the office knows.
    expect(
      s.count('[data-message-source^="app:"] [data-message-source-report]'),
    ).toBe(6);
    await s.click(
      `[data-messages-attention-id="${idOf("down")}"] [data-message-open-apps]`,
    );
    expect(s.links).toEqual([{ page: "apps" }]);
  });

  it("no app that reports: no section; the company's pause of the member's own apps leaves its state", async () => {
    fakeOffice({ telegram: tgBot() });
    const none = await showMessages();
    expect(states(none)).toEqual({});
    none.view.unmount();
    fakeOffice({
      telegram: tgBot(),
      sources: sourcesOf([app("mail"), app("feed", { problem: "p" })], true),
    });
    const s = await showMessages();
    expect(
      s
        .at(`[data-message-source="${TG_ID}"]`)
        .getAttribute("data-message-source-state"),
    ).toBe("paused");
    expect(states(s)).toEqual({ mail: "connected", feed: "problem" });
  });

  it("each chat is a row with its agent and its right as text: nothing changes it here", async () => {
    withApps([
      app("mail", {
        chats: [
          { name: "Orders", agentId: "a1" },
          { name: "Me" },
          { name: "Old", agentId: "gone" },
        ],
      }),
    ]);
    const s = await showMessages();
    const row = (chat: string) =>
      s.at(`[data-message-route="${idOf("mail")}:${chat}"]`);
    expect(
      s.values('[data-message-route^="app:"]', "data-message-route"),
    ).toEqual(["Orders", "Me", "Old"].map((c) => `${idOf("mail")}:${c}`));
    expect(row("Orders").textContent).toContain("Agent a1");
    for (const chat of ["Orders", "Me", "Old"]) {
      const right = row(chat).querySelector("[data-message-rights]");
      expect([chat, right?.tagName, right?.textContent !== ""]).toEqual([
        chat,
        "SPAN",
        true,
      ]);
      expect(row(chat).querySelectorAll("select, button, input").length).toBe(
        0,
      );
    }
  });

  it("an app turns late by the clock, with no news from the office", async () => {
    jest.useFakeTimers();
    withApps([app("mail", { lateAt: Date.now() + 40_000 })]);
    const s = await showMessages();
    await pass(25_000);
    expect([states(s), attention(s)]).toEqual([{ mail: "connected" }, []]);
    await pass(50_000);
    expect([states(s), attention(s)]).toEqual([{ mail: "late" }, ["mail"]]);
  });
});

describe("messages: when the page reads again for its apps", () => {
  // No event says that a service crashed.
  it("each minute while it shows an app that reports, and not without one", async () => {
    jest.useFakeTimers();
    const none = fakeOffice({ telegram: tgBot() });
    const quiet = await showMessages();
    await pass(130_000);
    expect(reads(none)).toBe(1);
    quiet.view.unmount();

    const o = withApps([app("mail")]);
    const s = await showMessages();
    expect(reads(o)).toBe(1);
    o.sources = sourcesOf([app("mail", { service: "down" })]);
    await pass(65_000);
    expect([reads(o), states(s)]).toEqual([2, { mail: "down" }]);
    await pass(60_000);
    expect(reads(o)).toBe(3);
    s.view.unmount();
    await pass(130_000);
    expect(reads(o)).toBe(3);
  });

  it("after a change of an app, and of an agent that an app names", async () => {
    jest.useFakeTimers();
    const o = withApps([
      app("mail", { chats: [{ name: "Orders", agentId: "a2" }] }),
    ]);
    const s = await showMessages({ agents: [agent("a1"), agent("a2")] });
    await pass(3_000);
    expect(reads(o)).toBe(1);
    await s.push({ type: "app_deleted", name: "other" });
    await pass(3_000);
    expect(reads(o)).toBe(2);
    await s.set({ agents: [agent("a1"), agent("a2", { state: "error" })] });
    await pass(3_000);
    expect(reads(o)).toBe(3);
  });
});

describe("messages: the rows of an app in the log", () => {
  it("a row has the app's name and its words, and opens the agent when it names one; the filter reads one app alone", async () => {
    const mail = { source: idOf("mail"), app: "app", routeId: idOf("mail") };
    const { agentId: _, agentName: __, ...noAgent } = logItem(1, mail);
    const o = withApps([app("mail"), app("feed")], {
      log: () => ({
        items: [
          logItem(2, { ...mail, result: "refused", said: "mailbox is full" }),
          noAgent,
        ],
        nextBefore: null,
      }),
    });
    const s = await showMessages();
    await s.click('[data-message-tab="log"]');
    const row = (id: number) => s.at(`[data-message-log-row="${id}"]`);
    expect(row(2).textContent).toContain("mail");
    expect(row(2).textContent).toContain("mailbox is full");
    const go = (id: number) =>
      (row(id).closest("[data-message-log-go]") ??
        row(id).querySelector("[data-message-log-go]")) as HTMLElement | null;
    expect([2, 1].map((id) => go(id)?.dataset.messageLogGo)).toEqual([
      "agent",
      undefined,
    ]);
    await act(async () => go(2)!.click());
    expect(s.links).toEqual([{ agentId: "a1" }]);

    const select = 'select[name="messageLogSource"]';
    expect(
      [...(s.at(select) as HTMLSelectElement).options].map((x) => x.value),
    ).toEqual(expect.arrayContaining([TG_ID, idOf("mail"), idOf("feed")]));
    await s.change(select, idOf("feed"));
    expect(
      new URL(o.calls.at(-1)!.path, "http://office").searchParams.get("source"),
    ).toBe(idOf("feed"));
  });
});
