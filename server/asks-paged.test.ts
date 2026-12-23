// A paged ask in the store: its alarm and send records, an ask with no agent, the
// page id and the raise count.

import { describe, it, expect, afterEach, spyOn } from "bun:test";
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";
import type { AskEvent, PagerDelivery } from "../shared/types.ts";
import { createAskHistory, type AskHistory } from "./ask-history.ts";
import { openOfficeDatabase } from "./audit-store.ts";
import {
  ASK_PAGES_MAX_OPEN_PER_SOURCE,
  type AskChange,
  createAskStore,
} from "./asks.ts";
import {
  createAskFilePersistence,
  type AskPersistence,
} from "./ask-persistence.ts";
import type { AskAudienceDeps } from "./ask-audience.ts";
import { askAgentWire, askMemberWire } from "./ask-wire.ts";
import {
  fileIn,
  recordingHistory,
  removeAskDirs,
} from "./test-support/ask-store-fixture.ts";

afterEach(removeAskDirs);

// A paged ask (task 74e8fc07): an ask with an alarm. Its recipients are fixed
// at create; an ack stops the alarm and keeps the ask open; the delivery
// engines record each recipient's sends on it; every close of a paged ask
// tells them (onPage). Seam: the store on a temp file, with the history and
// onPage as recording fakes.
describe("a paged ask (task 74e8fc07)", () => {
  function pagedStore(start = 1_000) {
    const { path } = fileIn();
    let t = start;
    const changes: AskChange[] = [];
    const pages: string[] = [];
    const { history, events } = recordingHistory();
    const throwing = { onPage: false };
    const open = () =>
      createAskStore({
        persistence: createAskFilePersistence(path),
        now: () => t,
        history,
        onChange: (c) => changes.push(c),
        onPage: (entry, event) => {
          pages.push(`${event} ${entry.id}`);
          if (throwing.onPage) throw new Error("listener down");
        },
      });
    const store = open();
    const paged = (over: Partial<Parameters<typeof store.create>[0]> = {}) => {
      const made = store.create({
        agentId: "a1",
        memberUserId: "u1",
        otherMemberUserIds: ["u2"],
        prompt: "Restart the box?",
        page: { recipients: ["u1", "u2"] },
        ...over,
      });
      if (!made.ok) throw new Error(`create failed: ${made.code}`);
      return made.entry;
    };
    return {
      store,
      paged,
      reopen: open,
      changes,
      pages,
      events,
      throwing,
      tick: (ms: number) => (t += ms),
      now: () => t,
    };
  }

  const NONE: PagerDelivery = { state: "not_delivered", sends: 0 };

  it("rings at create, with one empty send record per recipient, and tells onPage once", () => {
    const { store, paged, pages, reopen } = pagedStore();
    const plain = store.create({
      agentId: "a1",
      memberUserId: "u1",
      prompt: "Plain?",
    });
    expect(plain.ok).toBe(true);
    expect(pages).toEqual([]);
    const entry = paged();
    expect(entry.page).toEqual({
      state: "ringing",
      pageId: expect.stringMatching(/^[0-9a-f]{16}$/),
      delivery: { u1: NONE, u2: NONE },
    });
    expect(pages).toEqual([`created ${entry.id}`]);
    expect(reopen().get(entry.id)?.page).toEqual(entry.page);
  });

  it("an onPage listener that throws does not undo the create", () => {
    const { store, paged, throwing } = pagedStore();
    throwing.onPage = true;
    const entry = paged();
    expect(store.get(entry.id)?.page?.state).toBe("ringing");
  });

  it("holds at most 50 open paged asks per agent, apart from its plain asks and from an app's", () => {
    const { store, paged } = pagedStore();
    const first = paged();
    for (let i = 1; i < ASK_PAGES_MAX_OPEN_PER_SOURCE; i++) paged();
    const over = store.create({
      agentId: "a1",
      memberUserId: "u1",
      prompt: "One more?",
      page: { recipients: ["u1"] },
    });
    expect(over).toEqual({ ok: false, code: "too_many_pages" });
    // A plain ask, another agent's page and an app's page through this
    // agent are not this agent's pages.
    const kinds = [
      store.create({ agentId: "a1", memberUserId: "u1", prompt: "Plain?" }),
      store.create({
        agentId: "a2",
        memberUserId: "u1",
        prompt: "Other agent?",
        page: { recipients: ["u1"] },
      }),
      store.create({
        agentId: "a1",
        memberUserId: "u1",
        prompt: "From the app?",
        app: { name: "uptime", createdAt: 7 },
        page: { recipients: ["u1"] },
      }),
    ];
    expect(kinds.map((r) => r.ok)).toEqual([true, true, true]);
    // A closed page frees its place.
    store.remove(first.id, { outcome: "withdrawn" });
    expect(paged().page?.state).toBe("ringing");
  });

  it("holds at most 50 open paged asks per app registration, whatever its target agent", () => {
    const { store } = pagedStore();
    const appPage = (agentId: string, createdAt = 7) =>
      store.create({
        agentId,
        memberUserId: "u1",
        prompt: "Down?",
        app: { name: "uptime", createdAt },
        page: { recipients: ["u1"] },
      });
    for (let i = 0; i < ASK_PAGES_MAX_OPEN_PER_SOURCE; i++)
      expect(appPage(i % 2 ? "a1" : "a2").ok).toBe(true);
    expect(appPage("a3")).toEqual({ ok: false, code: "too_many_pages" });
    // A later app of the same name is another source.
    expect(appPage("a3", 8).ok).toBe(true);
    // The agent itself still pages.
    expect(
      store.create({
        agentId: "a1",
        memberUserId: "u1",
        prompt: "Mine?",
        page: { recipients: ["u1"] },
      }).ok,
    ).toBe(true);
  });

  it("an ack stops the alarm and keeps the ask open; a second ack changes nothing", () => {
    const { store, paged, reopen, changes, pages, events, tick, now } =
      pagedStore();
    const entry = paged();
    changes.length = 0;
    pages.length = 0;
    events.length = 0;
    tick(500);
    const acked = store.ack(entry.id, "u2");
    expect(acked?.outcome).toBe("changed");
    expect(acked?.entry.page).toEqual({
      state: "acked",
      pageId: entry.page!.pageId,
      ackedByUserId: "u2",
      ackedAt: now(),
      delivery: entry.page!.delivery,
    });
    // The ack is not an edit.
    expect(acked?.entry.updatedAt).toBe(entry.updatedAt);
    expect(reopen().get(entry.id)?.page?.state).toBe("acked");
    expect(changes.map((c) => [c.kind, c.entry.page?.state])).toEqual([
      ["upserted", "acked"],
    ]);
    expect(pages).toEqual([`acked ${entry.id}`]);
    expect(events).toEqual([
      { askId: entry.id, event: { kind: "acked", at: now(), byUserId: "u2" } },
    ]);

    tick(500);
    const again = store.ack(entry.id, "u1");
    expect(again?.outcome).toBe("unchanged");
    expect(again?.entry.page?.ackedByUserId).toBe("u2");
    expect(changes).toHaveLength(1);
    expect(pages).toHaveLength(1);
    expect(events).toHaveLength(1);
  });

  it("acks no plain ask and no closed one", () => {
    const { store, paged, changes, events } = pagedStore();
    const plain = store.create({
      agentId: "a1",
      memberUserId: "u1",
      prompt: "Plain?",
    });
    if (!plain.ok) throw new Error("create failed");
    const gone = paged();
    store.remove(gone.id, { outcome: "withdrawn" });
    changes.length = 0;
    events.length = 0;
    expect(store.ack(plain.entry.id, "u1")).toBeNull();
    expect(store.ack(gone.id, "u1")).toBeNull();
    expect(store.get(plain.entry.id)?.page).toBeUndefined();
    expect([changes, events]).toEqual([[], []]);
  });

  it("records one recipient's sends durably, and tells no listener", () => {
    const { store, paged, reopen, changes, pages, events, tick } = pagedStore();
    const entry = paged();
    changes.length = 0;
    pages.length = 0;
    events.length = 0;
    tick(500);
    const sent = {
      state: "delivered" as const,
      sends: 1,
      lastAttemptAt: 1_500,
    };
    const after = store.recordPageDelivery(entry.id, "u2", sent);
    expect(after?.page?.delivery).toEqual({ u1: NONE, u2: sent });
    expect(after?.updatedAt).toBe(entry.updatedAt);
    expect(reopen().get(entry.id)?.page?.delivery.u2).toEqual(sent);
    expect([changes, pages, events]).toEqual([[], [], []]);
  });

  it("records no sends for a member it does not ring for, a plain ask or a closed one", () => {
    const { store, paged, reopen } = pagedStore();
    const entry = paged();
    const plain = store.create({
      agentId: "a1",
      memberUserId: "u1",
      prompt: "Plain?",
    });
    if (!plain.ok) throw new Error("create failed");
    const gone = paged();
    store.remove(gone.id, { outcome: "withdrawn" });
    const sent = { state: "delivered" as const, sends: 1 };
    expect(store.recordPageDelivery(entry.id, "u3", sent)).toBeNull();
    expect(store.recordPageDelivery(plain.entry.id, "u1", sent)).toBeNull();
    expect(store.recordPageDelivery(gone.id, "u1", sent)).toBeNull();
    const back = reopen();
    expect(Object.keys(back.get(entry.id)!.page!.delivery).sort()).toEqual([
      "u1",
      "u2",
    ]);
    expect(back.get(plain.entry.id)?.page).toBeUndefined();
  });

  it("tells onPage of every close of a paged ask, by a remove or the agent's removal, and of no plain one", () => {
    const { store, paged, pages } = pagedStore();
    const replied = paged();
    const keptA = paged({ agentId: "a2" });
    const keptB = paged({ agentId: "a2" });
    const plain = store.create({
      agentId: "a2",
      memberUserId: "u1",
      prompt: "Plain?",
    });
    expect(plain.ok).toBe(true);
    pages.length = 0;
    store.remove(replied.id, { outcome: "replied", byUserId: "u1" });
    expect(store.removeAgent("a2")).toBe(3);
    expect(pages.sort()).toEqual(
      [
        `closed ${replied.id}`,
        `closed ${keptA.id}`,
        `closed ${keptB.id}`,
      ].sort(),
    );
  });
});

// An ask with no agent (task 74e8fc07, slice 2): the office itself (a page
// about the member's own WhatsApp or Discord link) or an app with no message
// target opens it. agentId is "" in memory and on disk, so an older release
// still loads the file. A source's key dedupes its open paged ask; a
// re-raise edits the prompt and never re-rings.
describe("an ask with no agent (task 74e8fc07)", () => {
  const WA = { feature: "whatsapp", name: "WhatsApp" };
  const DC = { feature: "discord", name: "Discord" };

  function officeStore(persistence?: AskPersistence) {
    const { path } = fileIn();
    const store = createAskStore({
      persistence: persistence ?? createAskFilePersistence(path),
    });
    const open = (
      over: {
        memberUserId?: string;
        office?: { feature: string; name: string };
        key?: string;
        prompt?: string;
      } = {},
    ) => {
      const memberUserId = over.memberUserId ?? "u1";
      const made = store.create({
        agentId: "",
        memberUserId,
        office: over.office ?? WA,
        prompt: over.prompt ?? "WhatsApp stopped\n\nThe bridge exited.",
        priority: "P1",
        page: { recipients: [memberUserId], key: over.key ?? "k-dead" },
      });
      if (!made.ok) throw new Error(`create failed: ${made.code}`);
      return made.entry;
    };
    return {
      store,
      open,
      path,
      reopen: () =>
        createAskStore({ persistence: createAskFilePersistence(path) }),
    };
  }

  it('keeps agentId "" on disk, where a check that only asks for a string agentId and a member loads every entry', () => {
    const { open, path, reopen } = officeStore();
    const entry = open();
    expect(entry.agentId).toBe("");
    expect(entry.office).toEqual(WA);
    const raw = JSON.parse(readFileSync(path, "utf-8")) as Record<
      string,
      unknown
    >[];
    // The first fields an older release's load check reads.
    expect(
      raw.every(
        (e) =>
          typeof e.id === "string" &&
          typeof e.agentId === "string" &&
          typeof e.memberUserId === "string" &&
          typeof e.prompt === "string",
      ),
    ).toBe(true);
    expect(raw[0].agentId).toBe("");
    // The key is kept with the page, for the next raise.
    expect((raw[0].page as { key?: string }).key).toBe("k-dead");
    expect(reopen().get(entry.id)?.office).toEqual(WA);
  });

  it("finds a source's open paged ask by its key, and no other source's", () => {
    const { store, open } = officeStore();
    const waU1 = open();
    open({ memberUserId: "u2" });
    open({ office: DC });
    const agentPage = store.create({
      agentId: "a1",
      memberUserId: "u1",
      prompt: "Disk full?",
      page: { recipients: ["u1"], key: "k-dead" },
    });
    if (!agentPage.ok) throw new Error("create failed");
    const appPage = store.create({
      agentId: "a1",
      memberUserId: "u1",
      prompt: "Down?",
      app: { name: "uptime", createdAt: 7 },
      page: { recipients: ["u1"], key: "k-dead" },
    });
    if (!appPage.ok) throw new Error("create failed");
    const office = (memberUserId: string, feature = "whatsapp") =>
      store.openPaged({ kind: "office", feature, memberUserId }, "k-dead")?.id;
    expect(office("u1")).toBe(waU1.id);
    expect(office("u3")).toBeUndefined();
    expect(office("u1", "discord")).not.toBe(waU1.id);
    expect(
      store.openPaged(
        { kind: "office", feature: "whatsapp", memberUserId: "u1" },
        "k-other",
      ),
    ).toBeNull();
    const agent = { kind: "agent", agentId: "a1" } as const;
    expect(store.openPaged(agent, "k-dead")?.id).toBe(agentPage.entry.id);
    // For one member only when the caller names one.
    expect(store.openPaged(agent, "k-dead", "u1")?.id).toBe(agentPage.entry.id);
    expect(store.openPaged(agent, "k-dead", "u2")).toBeNull();
    expect(
      store.openPaged({ kind: "app", name: "uptime", createdAt: 7 }, "k-dead")
        ?.id,
    ).toBe(appPage.entry.id);
    expect(
      store.openPaged({ kind: "app", name: "uptime", createdAt: 8 }, "k-dead"),
    ).toBeNull();
    // A closed ask is not open.
    store.remove(waU1.id, { outcome: "dismissed", byUserId: "u1" });
    expect(office("u1")).toBeUndefined();
  });

  it("no re-raise reaches a plain or closed ask", () => {
    const { store, open } = officeStore();
    const entry = open();
    const plain = store.create({
      agentId: "a1",
      memberUserId: "u1",
      prompt: "Plain?",
    });
    if (!plain.ok) throw new Error("create failed");
    expect(store.reraise(plain.entry.id, "New?", { app: "uptime" })).toBeNull();
    store.remove(entry.id, { outcome: "dismissed", byUserId: "u1" });
    expect(store.reraise(entry.id, "Gone?", { office: "whatsapp" })).toBeNull();
  });

  it("holds at most 50 open office pages per feature and member, and no 500-per-agent cap applies", () => {
    const mem: AskPersistence = {
      load: () => ({ kind: "missing" }),
      save: () => {},
      quarantine: () => true,
    };
    const { store, open } = officeStore(mem);
    for (let i = 0; i < ASK_PAGES_MAX_OPEN_PER_SOURCE; i++)
      open({ key: `k${i}` });
    const over = store.create({
      agentId: "",
      memberUserId: "u1",
      office: WA,
      prompt: "One more",
      page: { recipients: ["u1"], key: "k-more" },
    });
    expect(over).toEqual({ ok: false, code: "too_many_pages" });
    expect(open({ memberUserId: "u2", key: "k-more" }).agentId).toBe("");
    expect(open({ office: DC, key: "k-more" }).agentId).toBe("");
    // 11 sources of 50 each: 550 open asks with agentId "".
    for (let m = 3; m <= 11; m++)
      for (let i = 0; i < ASK_PAGES_MAX_OPEN_PER_SOURCE; i++)
        open({ memberUserId: `u${m}`, key: `k${i}` });
    expect(store.listAll().length).toBeGreaterThan(500);
  });
});

// Slice 3 of task 74e8fc07: every paged ask has a page id, indexed in the
// history from its create; a re-raise counts; the migration's create.
describe("a page id and a raise count (task 74e8fc07, slice 3)", () => {
  const databases: { close(): void }[] = [];
  afterEach(() => {
    for (const db of databases.splice(0)) db.close();
  });

  // A store over a file and a real office database.
  // `index.fail`: each page index write throws.
  function indexed(index = { fail: false }) {
    const { dir, path } = fileIn();
    const db = openOfficeDatabase(join(dir, "office.sqlite"));
    databases.push(db);
    const real = createAskHistory(db);
    const history: AskHistory = {
      ...real,
      recordPage: (pageId, askId) => {
        if (index.fail) throw new Error("database locked");
        real.recordPage(pageId, askId);
      },
    };
    let t = 1_000;
    let saves = 0;
    const changes: AskChange[] = [];
    const events: AskEvent[] = [];
    const pages: string[] = [];
    const file = createAskFilePersistence(path);
    const open = () =>
      createAskStore({
        persistence: {
          load: () => file.load(),
          save: (entries) => {
            saves++;
            file.save(entries);
          },
          quarantine: () => file.quarantine(),
        },
        history: {
          ...history,
          recordEvent: (agentId, askId, event) => {
            events.push(event);
            history.recordEvent(agentId, askId, event);
          },
        },
        now: () => t,
        onChange: (c) => changes.push(c),
        onPage: (entry, event) => pages.push(`${event} ${entry.id}`),
      });
    const store = open();
    const paged = (over: Partial<Parameters<typeof store.create>[0]> = {}) => {
      const made = store.create({
        agentId: "a1",
        memberUserId: "u1",
        prompt: "Disk full",
        page: { recipients: ["u1"] },
        ...over,
      });
      if (!made.ok) throw new Error(`create failed: ${made.code}`);
      return made.entry;
    };
    return {
      store,
      paged,
      history: real,
      path,
      reopen: open,
      changes,
      events,
      pages,
      saves: () => saves,
      tick: (ms: number) => (t += ms),
      now: () => t,
    };
  }

  const NO_SENDS: PagerDelivery = { state: "not_delivered", sends: 0 };

  it("gives every paged ask a page id at create, indexed and kept, found by it while open; never a plain ask", () => {
    const { store, paged, history, reopen } = indexed();
    const agent = paged();
    const office = paged({
      agentId: "",
      office: { feature: "whatsapp", name: "WhatsApp" },
      page: { recipients: ["u1"], key: "k" },
    });
    const app = paged({ app: { name: "uptime", createdAt: 7 } });
    const plain = store.create({
      agentId: "a1",
      memberUserId: "u1",
      prompt: "Go?",
    });
    if (!plain.ok) throw new Error("create failed");
    expect(plain.entry.page).toBeUndefined();
    const ids = [agent, office, app].map((e) => e.page?.pageId);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{16}$/);
    expect(new Set(ids).size).toBe(3);
    for (const e of [agent, office, app]) {
      expect(history.pageAskId(e.page!.pageId!)).toBe(e.id);
      expect(store.findPaged(e.page!.pageId!)?.id).toBe(e.id);
      expect(reopen().get(e.id)?.page?.pageId).toBe(e.page!.pageId);
    }
    expect(store.findPaged("ffffffffffffffff")).toBeNull();
    store.remove(agent.id, { outcome: "dismissed", byUserId: "u1" });
    expect(store.findPaged(agent.page!.pageId!)).toBeNull();
    expect(history.pageAskId(agent.page!.pageId!)).toBe(agent.id);
  });

  it("never gives a page id an open ask or the index already holds", () => {
    const index = { fail: false };
    const { paged, history } = indexed(index);
    const real = crypto.getRandomValues.bind(crypto);
    const draws: Uint8Array[] = [];
    // Page ids are 8 random bytes; ask ids are 4 and stay random.
    const spy = spyOn(crypto, "getRandomValues").mockImplementation(
      <T extends ArrayBufferView | null>(array: T): T => {
        if (array instanceof Uint8Array && array.length === 8 && draws.length) {
          array.set(draws.shift()!);
          return array;
        }
        return real(array as never) as T;
      },
    );
    const bytes = (b: number) => new Uint8Array(8).fill(b);
    try {
      draws.push(bytes(0x00));
      const first = paged();
      // Enabling: the store's page id came from the draw.
      expect(first.page?.pageId).toBe("0000000000000000");
      // Taken by an open ask: the next draw.
      draws.push(bytes(0x00), bytes(0x11));
      expect(paged().page?.pageId).toBe("1111111111111111");
      // Taken in the index only (a closed or migrated page).
      history.recordPage("2222222222222222", "gone-ask");
      draws.push(bytes(0x22), bytes(0x33));
      expect(paged().page?.pageId).toBe("3333333333333333");
      // Taken by an open ask whose index row did not land.
      const errors = spyOn(console, "error").mockImplementation(() => {});
      try {
        index.fail = true;
        draws.push(bytes(0x44));
        expect(paged().page?.pageId).toBe("4444444444444444");
        expect(history.pageAskId("4444444444444444")).toBeNull();
        index.fail = false;
        draws.push(bytes(0x44), bytes(0x55));
        expect(paged().page?.pageId).toBe("5555555555555555");
      } finally {
        errors.mockRestore();
      }
    } finally {
      spy.mockRestore();
    }
  });

  it("a failed index write is logged and keeps the create; the boot backfill writes it later", () => {
    const index = { fail: true };
    const { paged, history, store } = indexed(index);
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      const entry = paged();
      expect(store.get(entry.id)?.page?.pageId).toBe(entry.page!.pageId);
      expect(history.pageAskId(entry.page!.pageId!)).toBeNull();
      expect(errors).toHaveBeenCalled();
      index.fail = false;
      store.backfillPages();
      expect(history.pageAskId(entry.page!.pageId!)).toBe(entry.id);
    } finally {
      errors.mockRestore();
    }
  });

  it("the boot backfill gives each open paged ask a page id with one save and indexes every one; a second run writes nothing", () => {
    const { dir, path } = fileIn();
    const sends = { u1: NO_SENDS };
    const old = (id: string, page: Record<string, unknown> | undefined) => ({
      id,
      agentId: "a1",
      memberUserId: "u1",
      prompt: "Disk full",
      createdAt: 1,
      updatedAt: 1,
      ...(page ? { page } : {}),
    });
    // Two pages from a slice 1 or 2 build (no page id), one whose index row
    // never landed, and a plain ask.
    writeFileSync(
      path,
      JSON.stringify([
        old("aaaa0001", { state: "ringing", delivery: sends }),
        old("aaaa0002", {
          state: "acked",
          ackedByUserId: "u1",
          ackedAt: 3,
          delivery: sends,
        }),
        old("aaaa0003", {
          state: "ringing",
          pageId: "4444444444444444",
          delivery: sends,
        }),
        old("aaaa0004", undefined),
      ]),
    );
    const db = openOfficeDatabase(join(dir, "office.sqlite"));
    databases.push(db);
    const history = createAskHistory(db);
    const file = createAskFilePersistence(path);
    let saves = 0;
    const open = () =>
      createAskStore({
        persistence: {
          load: () => file.load(),
          save: (entries) => {
            saves++;
            file.save(entries);
          },
          quarantine: () => file.quarantine(),
        },
        history,
      });
    const store = open();
    store.backfillPages();
    expect(saves).toBe(1);
    const after = open();
    const pageIds = ["aaaa0001", "aaaa0002", "aaaa0003"].map(
      (id) => after.get(id)?.page?.pageId,
    );
    expect(pageIds[2]).toBe("4444444444444444");
    for (const p of pageIds) expect(p).toMatch(/^[0-9a-f]{16}$/);
    expect(new Set(pageIds).size).toBe(3);
    ["aaaa0001", "aaaa0002", "aaaa0003"].forEach((id, i) =>
      expect(history.pageAskId(pageIds[i]!)).toBe(id),
    );
    // The rest of each entry is as it was.
    expect(after.get("aaaa0002")?.page?.state).toBe("acked");
    expect(after.get("aaaa0004")?.page).toBeUndefined();
    after.backfillPages();
    expect(saves).toBe(1);
  });

  it("a re-raise counts every raise, saves it and rings nothing, ringing or acked; only new text is an edit, by the actor named, or with none by the agent", () => {
    const { store, paged, changes, events, pages, saves, tick, now, reopen } =
      indexed();
    const entry = paged();
    expect(entry.page?.raiseCount ?? 1).toBe(1);
    changes.length = 0;
    events.length = 0;
    pages.length = 0;
    const before = saves();
    tick(100);
    const same = store.reraise(entry.id, entry.prompt);
    expect(same?.outcome).toBe("unchanged");
    expect(same?.entry.page).toMatchObject({
      raiseCount: 2,
      lastRaisedAt: now(),
    });
    expect(same?.entry.updatedAt).toBe(entry.updatedAt);
    expect(saves()).toBe(before + 1);
    expect([changes, events, pages]).toEqual([[], [], []]);
    tick(100);
    const changed = store.reraise(entry.id, "Disk full\n\n95%");
    expect(changed?.outcome).toBe("changed");
    expect(changed?.entry.page).toMatchObject({
      raiseCount: 3,
      lastRaisedAt: now(),
      state: "ringing",
      pageId: entry.page!.pageId,
    });
    expect(changes.map((c) => c.kind)).toEqual(["upserted"]);
    expect(events).toEqual([
      { kind: "edited", at: now(), before: { prompt: "Disk full" } },
    ]);
    expect(pages).toEqual([]);
    expect(reopen().get(entry.id)?.page).toMatchObject({
      raiseCount: 3,
      lastRaisedAt: now(),
    });

    // An acked page stays acked, with its send records; the actor the caller
    // names made the edit.
    const sent: PagerDelivery = { state: "delivered", sends: 1 };
    store.recordPageDelivery(entry.id, "u1", sent);
    store.ack(entry.id, "u1");
    events.length = 0;
    pages.length = 0;
    tick(100);
    const text = "Disk full\n\n97%";
    const acked = store.reraise(entry.id, text, { office: "whatsapp" });
    expect(acked?.outcome).toBe("changed");
    expect(acked?.entry.page).toMatchObject({
      raiseCount: 4,
      state: "acked",
      ackedByUserId: "u1",
      delivery: { u1: sent },
    });
    expect(events).toEqual([
      {
        kind: "edited",
        at: now(),
        office: "whatsapp",
        before: { prompt: "Disk full\n\n95%" },
      },
    ]);
    expect(pages).toEqual([]);
  });

  it("a migrated create keeps the page's id, times, count, send record and ack, past every cap, and rings nothing new", () => {
    const { store, paged, history, reopen, pages } = indexed();
    for (let i = 0; i < ASK_PAGES_MAX_OPEN_PER_SOURCE; i++) paged();
    // Enabling: the source is at its cap for a plain create.
    expect(
      store.create({
        agentId: "a1",
        memberUserId: "u1",
        prompt: "One more",
        page: { recipients: ["u1"] },
      }),
    ).toEqual({ ok: false, code: "too_many_pages" });
    pages.length = 0;
    const delivery: PagerDelivery = {
      state: "delivered",
      sends: 3,
      lastAttemptAt: 40,
    };
    const made = store.create({
      agentId: "a1",
      memberUserId: "u1",
      prompt: "Disk full\n\n90%",
      priority: "P1",
      page: { recipients: ["u1"], key: "disk" },
      migrated: {
        pageId: "5555555555555555",
        createdAt: 10,
        raiseCount: 4,
        lastRaisedAt: 30,
        delivery,
        acked: { byUserId: "", at: 35 },
      },
    });
    if (!made.ok) throw new Error(`create failed: ${made.code}`);
    expect(made.entry.createdAt).toBe(10);
    expect(made.entry.page).toEqual({
      state: "acked",
      pageId: "5555555555555555",
      key: "disk",
      raiseCount: 4,
      lastRaisedAt: 30,
      ackedByUserId: "",
      ackedAt: 35,
      delivery: { u1: delivery },
    });
    expect(history.pageAskId("5555555555555555")).toBe(made.entry.id);
    // It loads again: "" is a string to the load check.
    expect(reopen().get(made.entry.id)?.page?.ackedByUserId).toBe("");
    // A ringing one has no ack.
    const ringing = store.create({
      agentId: "a1",
      memberUserId: "u1",
      prompt: "Box down",
      page: { recipients: ["u1"] },
      migrated: {
        pageId: "6666666666666666",
        createdAt: 11,
        raiseCount: 1,
        lastRaisedAt: 11,
        delivery: NO_SENDS,
      },
    });
    if (!ringing.ok) throw new Error("create failed");
    expect(ringing.entry.page?.state).toBe("ringing");
    expect(ringing.entry.page?.ackedByUserId).toBeUndefined();
    // The delivery engines arm it from its send record, not as a new page.
    expect(pages).toEqual([]);
  });

  it("an agent's removal leaves its app pages open with no agent; every other ask of it closes", () => {
    const { store, paged, history, changes, pages } = indexed();
    const APP = { name: "uptime", createdAt: 7 };
    const appPage = paged({ app: APP, sessionId: "s1" });
    // Not a valid ask with no agent: it has options.
    const appPageWithOptions = paged({ app: APP, options: ["Fix it"] });
    const appPlain = store.create({
      agentId: "a1",
      memberUserId: "u1",
      prompt: "Plain?",
      app: APP,
    });
    if (!appPlain.ok) throw new Error("create failed");
    const own = paged();
    const other = paged({ agentId: "a2" });
    changes.length = 0;
    pages.length = 0;
    expect(store.removeAgent("a1")).toBe(3);
    const kept = store.get(appPage.id);
    expect(kept).toMatchObject({ agentId: "", app: APP, memberUserId: "u1" });
    expect(kept?.sessionId).toBeUndefined();
    expect(kept?.page).toEqual(appPage.page);
    expect(history.getById(appPage.id)).toBeNull();
    for (const gone of [appPageWithOptions.id, appPlain.entry.id, own.id]) {
      expect(store.get(gone)).toBeNull();
      expect(history.getById(gone)?.closure.outcome).toBe("agent_removed");
    }
    expect(store.get(other.id)?.agentId).toBe("a2");
    expect(changes.map((c) => [c.kind, c.entry.id]).sort()).toEqual(
      [
        ["upserted", appPage.id],
        ["removed", appPageWithOptions.id],
        ["removed", appPlain.entry.id],
        ["removed", own.id],
      ].sort(),
    );
    expect(pages.sort()).toEqual(
      [`closed ${appPageWithOptions.id}`, `closed ${own.id}`].sort(),
    );
    // It is found by its page id still, and reloads.
    expect(store.findPaged(appPage.page!.pageId!)?.agentId).toBe("");
  });

  it("the page id is on the member and agent wires; the raise count, the last raise and the key never are", () => {
    const { store, paged } = indexed();
    const entry = paged({ page: { recipients: ["u1"], key: "disk" } });
    store.reraise(entry.id, entry.prompt);
    const now = store.get(entry.id)!;
    const audience: AskAudienceDeps = {
      isOfficeOwner: () => false,
      agentRoomId: () => "r1",
      canSeeRoom: () => true,
      roomHidden: () => false,
      roomMemberIds: () => [],
    };
    for (const wire of [
      askMemberWire(now, () => "Uma", audience),
      askAgentWire(now, () => "Uma", audience),
    ]) {
      expect(wire.page).toEqual({
        state: "ringing",
        pageId: entry.page!.pageId,
      });
    }
  });
});
