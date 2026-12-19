// Settings > Usage keeps its layout while GET /api/usage loads (task 3755fad4,
// the UI rule in AGENTS.md): its tables are drawn with blank rows before the
// report answers, as many as this device saw last, or, on a first visit, as
// many agents and rooms as the office shows the reader. A member's report is
// scoped to their rooms, and its line is drawn before the answer too.
//
// happy-dom lays nothing out: blockShape compares the block tree drawn while
// the report waits with the tree drawn once it answered.
//
// Seam: UsagePane over setApiShim, under the state of the language fixture.

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";
import { blockShape, deferred } from "../test-support/held-shape.ts";
import type {
  UsageBucketWire,
  UsageReportWire,
  UsageSplitWire,
} from "../../shared/contract-shapes.ts";
import type { AgentInfo, RoomWire } from "../../shared/types.ts";

setUpDomTestFile();

const { act, cleanup, render } = await import("@testing-library/react");
const { createElement } = await import("react");
const { UsagePane } = await import("./UsagePane.tsx");
const { onLanguage, stateWithSelfUser } =
  await import("../test-support/language-fixture.tsx");
const { setApiShim } = await import("../api.ts");
const { translatorFor } = await import("../../shared/i18n/translate.ts");

const BUCKET: UsageBucketWire = {
  totalIn: 120_000,
  cacheRead: 90_000,
  cacheCreation: 10_000,
  totalOut: 4_000,
  costUSD: 1.25,
};

const room = (n: number): RoomWire =>
  ({
    type: "office",
    id: `room000${n}`,
    name: `Room ${n}`,
    prompt: null,
    canCloseWhenEmpty: true,
  }) as RoomWire;
const agent = (n: number, roomId: string): AgentInfo =>
  ({ id: `agent-${n}`, name: `Agent ${n}`, roomId }) as unknown as AgentInfo;

function report(
  agents: number,
  rooms: number,
  schedules: number,
  scoped: boolean,
): UsageReportWire {
  const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
  return {
    scoped,
    agents: range(agents).map((i) => ({
      id: `agent-${i}`,
      name: `Agent ${i}`,
      roomId: "room0001",
      roomName: "Room 1",
      session: BUCKET,
      lifetime: BUCKET,
    })),
    rooms: range(rooms).map((i) => ({
      id: `room000${i}`,
      name: `Room ${i}`,
      deleted: false,
      session: BUCKET,
      lifetime: BUCKET,
    })),
    ...(scoped
      ? {}
      : {
          cronjobs: range(schedules).map((i) => ({
            id: `cron-${i}`,
            name: `Schedule ${i}`,
            deleted: false,
            lifetime: BUCKET,
          })),
        }),
    total: { session: BUCKET, lifetime: BUCKET },
  };
}

// GET /api/usage answers with `answer` when the returned function runs; with
// `now`, at once.
function serve(answer: UsageReportWire, now = false) {
  const read = deferred<UsageReportWire>();
  setApiShim(async (method, path) => {
    if (method === "GET" && path === "/api/usage")
      return now ? answer : read.promise;
    throw new Error(`no shim for ${method} ${path}`);
  });
  return () => read.resolve(answer);
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

// The office the reader sees: two agents in three rooms, and `schedules`
// schedules.
async function mount(role: "owner" | "member" = "owner", schedules = 0) {
  const session = stateWithSelfUser(null).sessionContext!;
  const view = render(
    onLanguage(null, createElement(UsagePane), {
      rooms: [room(1), room(2), room(3)],
      agents: [agent(1, "room0001"), agent(2, "room0002")],
      cronjobs: Array.from(
        { length: schedules },
        (_, i) => ({ id: `cron-${i + 1}`, name: `Schedule ${i + 1}` }) as never,
      ),
      sessionContext: { ...session, role },
    }),
  );
  await settle();
  return view;
}

// Shape while the report waits, then once it answered.
async function shapes(
  answer: () => void,
  role: "owner" | "member",
  schedules = 0,
) {
  const view = await mount(role, schedules);
  const busy = () => view.container.querySelector('[aria-busy="true"]');
  expect(busy()).not.toBeNull();
  const held = blockShape(view.container);
  await act(async () => answer());
  await settle();
  expect(busy()).toBeNull();
  return { held, shown: blockShape(view.container) };
}

beforeEach(() => window.localStorage.clear());
afterEach(() => cleanup());
afterAll(() => setApiShim(null));

describe("Usage while the report loads", () => {
  it("draws a row per agent and room the office shows, on a device that never loaded it", async () => {
    const { held, shown } = await shapes(
      serve(report(2, 3, 0, false)),
      "owner",
    );
    expect(held).toBe(shown);
  });

  it("holds the rows of the last report, schedules included", async () => {
    // A first visit shows a report longer than the office in view.
    serve(report(5, 4, 2, false), true);
    (await mount("owner")).unmount();

    const { held, shown } = await shapes(
      serve(report(5, 4, 2, false)),
      "owner",
    );
    expect(held).toBe(shown);
  });

  // Task 69c5f413: the report lists the schedules to an owner only.
  it("draws a row per schedule the office shows an owner, on a device that never loaded it", async () => {
    const { held, shown } = await shapes(
      serve(report(2, 3, 2, false)),
      "owner",
      2,
    );
    expect(shown).toContain("TR(TD()TD()TD()TD())");
    expect(held).toBe(shown);
  });

  it("draws no schedule table for a member who sees schedules in the office", async () => {
    const { held, shown } = await shapes(
      serve(report(2, 3, 0, true)),
      "member",
      2,
    );
    expect(shown).not.toContain("TR(TD()TD()TD()TD())");
    expect(held).toBe(shown);
  });

  // Task 69c5f413: the number columns keep their width when the numbers come;
  // the name column takes the rest of the table.
  it("gives each number column a fixed width and the name column the rest, held and loaded", async () => {
    const answer = serve(report(2, 3, 2, false));
    const view = await mount("owner", 2);
    const widths = () =>
      [...view.container.querySelectorAll("table")].map((table) => {
        // In an auto layout a col width is only a minimum, and a long name
        // still takes space from the number columns (task daa9e1c2).
        expect(table.style.tableLayout).toBe("fixed");
        const heads = table.querySelectorAll("thead th").length;
        const cols = [...table.querySelectorAll("col")].map(
          (col) => (col as HTMLElement).style.width,
        );
        expect(cols.length).toBe(heads);
        return cols;
      });
    const held = widths();
    // The office total, room, schedule, agent and two usage split tables
    // (the split tables are drawn with or without a split).
    expect(held.length).toBe(6);
    for (const cols of held) {
      expect(cols[0]).toBe("");
      for (const width of cols.slice(1))
        expect(width).toMatch(/^\d+(\.\d+)?(px|em|rem|ch)$/);
    }
    await act(async () => answer());
    await settle();
    expect(view.container.querySelector('[aria-busy="true"]')).toBeNull();
    expect(widths()).toEqual(held);
  });

  it("draws the scoped line for a member before the report answers", async () => {
    const { held, shown } = await shapes(
      serve(report(2, 3, 0, true)),
      "member",
    );
    expect(held).toBe(shown);
  });
});

// GitHub #109 (task fd6aaeff): two lifetime tables after the agents table,
// what went to the office and who started the turns, a row per agent with a
// split and the office total. Shares are of the agent's own split totals.
describe("Usage split tables", () => {
  const starter = (inT: number, out: number) => ({ in: inT, out, costUSD: 0 });
  // In: 1,000 (member 750, agent 250); out: 250 (all the member's).
  const SPLIT: UsageSplitWire = {
    officeCalls: 37,
    agentMessageCalls: 11,
    // 150% of the input in the ledger: shown as all of it.
    office: { in: 1_500, out: 125 },
    agentMessages: { in: 100, out: 25 },
    startedBy: {
      member: starter(750, 250),
      agent: starter(250, 0),
      schedule: starter(0, 0),
      outside: starter(0, 0),
      office: starter(0, 0),
    },
  };

  // Agent 1 has a split; agent 2's turns all ran before the split existed.
  function splitReport(agents = 2, rooms = 3, schedules = 0): UsageReportWire {
    const base = report(agents, rooms, schedules, false);
    base.agents[0] = { ...base.agents[0], split: SPLIT };
    base.total = { ...base.total, split: SPLIT };
    return base;
  }

  // The name cell also holds the agent's room.
  const rowsNaming = (root: HTMLElement, name: string) =>
    [...root.querySelectorAll("tbody tr")].filter(
      (tr) => tr.querySelector("td,th")?.textContent?.startsWith(name) === true,
    );
  const cells = (tr: Element) =>
    [...tr.querySelectorAll("td,th")].map((c) => c.textContent ?? "");
  // The number cells of a row, as one string.
  const numbers = (tr: Element) => cells(tr).slice(1).join(" ");

  // The split tables have a row per agent of the agents table, so they keep
  // their rows while the report loads as that table does.
  it("gives each agent a row in both tables, with numbers only where it has a split, and the office total", async () => {
    serve(splitReport(), true);
    const view = await mount("owner");
    const tables = [...view.container.querySelectorAll("table")];
    const tableOf = (tr: Element) => tables.indexOf(tr.closest("table")!);
    const agent1 = rowsNaming(view.container, "Agent 1");
    const agent2 = rowsNaming(view.container, "Agent 2");
    // The agents table and the two split tables.
    expect(agent1.length).toBe(3);
    expect(agent2.length).toBe(3);

    const calls = agent1.find((tr) => numbers(tr).includes("37"));
    const started = agent1.find((tr) => numbers(tr).includes("80"));
    expect(calls).toBeDefined();
    expect(started).toBeDefined();
    expect(tableOf(calls!)).not.toBe(tableOf(started!));
    // Calls, and the messages among them.
    expect(numbers(calls!)).toContain("11");
    // Office in caps at all of the input; office out is half; messages a tenth.
    expect(numbers(calls!)).not.toContain("150");
    expect(numbers(calls!)).toContain("100");
    expect(numbers(calls!)).toContain("50");
    // Member 80% and agent 20% of the 1,250 tokens.
    expect(numbers(started!)).toContain("20");

    for (const tr of [calls!, started!]) {
      // Each split table: a row per agent, and the total.
      expect(tr.closest("tbody")!.querySelectorAll("tr").length).toBe(3);
      // Agent 2 has no split: its row shows no number.
      const row2 = agent2.find((r) => tableOf(r) === tableOf(tr));
      expect(row2).toBeDefined();
      expect(numbers(row2!)).not.toMatch(/\d/);
    }
  });

  // The loading check found the two tables appearing under the agents table
  // after the report answered, moving the room and total tables down.
  it("draws the split tables on a device that never loaded the report", async () => {
    const { held, shown } = await shapes(serve(splitReport()), "owner");
    expect(held).toBe(shown);
  });

  // Nil at sign-off (task 3aa6a9bb): the most aggregate table first, and more
  // detail the further down the page.
  it("orders the tables from the office total down to who started the turns", async () => {
    serve(splitReport(2, 3, 1), true);
    const view = await mount("owner", 1);
    const { t } = translatorFor("en");
    expect(
      [...view.container.querySelectorAll("h4")].map((h) => h.textContent),
    ).toEqual([
      t("settings.usage.officeTotal"),
      t("settings.usage.rooms"),
      t("settings.usage.schedules"),
      t("settings.usage.agents"),
      t("settings.usage.officeCalls"),
      t("settings.usage.startedBy"),
    ]);
  });

  it("holds the split rows of the last report while the report loads", async () => {
    // A first visit shows a report longer than the office in view.
    serve(splitReport(5, 4), true);
    (await mount("owner")).unmount();
    const { held, shown } = await shapes(serve(splitReport(5, 4)), "owner");
    expect(held).toBe(shown);
  });
});
