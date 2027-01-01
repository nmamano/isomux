// What a check asks Gmail for, which emails of the answer are new, and which
// route takes one. A query is judged by what the stand-in for Gmail finds with
// it, not by its text.

import { describe, expect, it } from "bun:test";
import {
  normaliseGmailSender,
  type GmailMatch,
  type GmailRoute,
} from "../../shared/gmail.ts";
import {
  emptyMailbox,
  queryFits,
  tabLabel,
  type FakeMail,
  type Mailbox,
} from "../test-support/gmail-fake-api.ts";
import type { GmailHit } from "./google.ts";
import {
  checkQuery,
  newHits,
  primaryProbe,
  routeFor,
  tabToProbe,
} from "./search.ts";

const T = Date.UTC(2027, 0, 5, 20);

const route = (
  id: string,
  match: GmailMatch,
  over: Partial<GmailRoute> = {},
): GmailRoute => ({
  id,
  name: id,
  agentId: `agent-${id}`,
  match,
  createdAt: 1,
  ...over,
});
const sender = (id: string, value: string) =>
  route(id, { kind: "sender", value });
const label = (id: string, labelId: string, name: string) =>
  route(id, { kind: "label", labelId, name });
const PRIMARY = route("primary", { kind: "tab", tab: "primary" });

const hit = (over: Partial<GmailHit> = {}): GmailHit => ({
  id: "19b1",
  threadId: "19b1",
  receivedAt: T,
  from: "ana@shop.example",
  subject: "Hello",
  labelIds: ["INBOX", "CATEGORY_PERSONAL"],
  ...over,
});
const mailOf = (h: GmailHit): FakeMail => ({
  id: h.id,
  threadId: h.threadId,
  at: h.receivedAt,
  from: h.from,
  subject: h.subject,
  text: "",
  labels: h.labelIds,
});

describe("a sender as the member types it", () => {
  it("is an address or a domain in lower case", () => {
    for (const [typed, kept] of [
      ["Ana@Shop.Example", "ana@shop.example"],
      ["  ana@shop.example ", "ana@shop.example"],
      ["shop.example", "shop.example"],
      ["@Shop.Example", "shop.example"],
    ])
      expect([typed, normaliseGmailSender(typed)]).toEqual([typed, kept]);
  });

  it("is nothing else", () => {
    for (const typed of [
      "",
      "ana",
      "@",
      "ana@",
      "ana@shop",
      "a b@shop.example",
      "ana@shop.example OR in:sent",
      'ana"@shop.example',
      "a@b@shop.example",
      "Ana <ana@shop.example>",
      "shop.example)",
      `${"a".repeat(400)}.example`,
    ])
      expect([typed, normaliseGmailSender(typed)]).toEqual([typed, null]);
  });
});

describe("the search of a check", () => {
  const box: Mailbox = {
    ...emptyMailbox(),
    labels: [
      { id: "Label_1", name: "Board Prep" },
      { id: "Label_2", name: "home/Bills (2027)" },
      { id: "Label_3", name: "Other" },
    ],
  };
  const routes = [
    PRIMARY,
    label("a", "Label_1", "Board Prep"),
    label("b", "Label_2", "home/Bills (2027)"),
  ];
  const fits = (labels: string[], receivedAt = T, by = routes) =>
    queryFits(
      checkQuery(T, by),
      mailOf(hit({ labelIds: labels, receivedAt })),
      box,
    );

  it("finds the inbox and each label that has a route, and no other email", () => {
    expect({
      inbox: fits(["INBOX"]),
      firstLabel: fits(["Label_1"]),
      secondLabel: fits(["Label_2"]),
      otherLabel: fits(["Label_3"]),
      archived: fits([]),
    }).toEqual({
      inbox: true,
      firstLabel: true,
      secondLabel: true,
      otherLabel: false,
      archived: false,
    });
  });

  it("finds the inbox alone when no route is on a label", () => {
    expect(fits(["INBOX"], T, [PRIMARY])).toBe(true);
    expect(fits(["Label_1"], T, [PRIMARY])).toBe(false);
  });

  it("has the time limit on the labels too", () => {
    for (const labels of [["INBOX"], ["Label_1"], ["Label_2"]])
      expect([labels, fits(labels, T - 60_000)]).toEqual([labels, false]);
  });
});

describe("the new emails of a search", () => {
  const routes = [PRIMARY, label("a", "Label_1", "Bills")];
  const ids = (hits: GmailHit[], known: string[] = []) =>
    newHits(hits, T, new Set(known), routes).map((h) => h.id);

  it("are those received since the time, that nobody saw before, oldest first", () => {
    expect(
      ids(
        [
          hit({ id: "3", receivedAt: T + 3 }),
          hit({ id: "old", receivedAt: T - 1 }),
          hit({ id: "1", receivedAt: T }),
          hit({ id: "seen", receivedAt: T + 2 }),
        ],
        ["seen"],
      ),
    ).toEqual(["1", "3"]);
  });

  it("are in the inbox, or under the label of a route", () => {
    expect(
      ids([
        hit({ id: "inbox", labelIds: ["INBOX"] }),
        hit({ id: "label", labelIds: ["Label_1"] }),
        hit({ id: "archived", labelIds: ["CATEGORY_PERSONAL"] }),
        hit({ id: "other", labelIds: ["Label_9", "CATEGORY_PERSONAL"] }),
      ]),
    ).toEqual(["inbox", "label"]);
  });

  it("are never the member's own, a draft, spam or trash, also in the inbox", () => {
    for (const bad of ["SENT", "DRAFT", "SPAM", "TRASH"])
      expect([
        bad,
        ids([hit({ labelIds: ["INBOX", "Label_1", bad] })]),
      ]).toEqual([bad, []]);
  });
});

describe("the route of an email", () => {
  const idOf = (h: GmailHit, routes: GmailRoute[], tabs = {}) =>
    routeFor(h, routes, tabs)?.id ?? null;

  it("is a sender's, then a label's, then a tab's, in any order of the routes", () => {
    const h = hit({ labelIds: ["INBOX", "Label_1", "CATEGORY_PERSONAL"] });
    const all = [
      PRIMARY,
      label("label", "Label_1", "Bills"),
      sender("sender", "ana@shop.example"),
    ];
    for (const order of [all, all.toReversed()]) {
      expect(idOf(h, order)).toBe("sender");
      const noSender = order.filter((r) => r.id !== "sender");
      expect(idOf(h, noSender)).toBe("label");
      expect(idOf({ ...h, labelIds: ["INBOX"] }, noSender)).toBe("primary");
    }
  });

  it("takes a domain with its subdomains, and no other domain that ends like it", () => {
    for (const [from, taken] of [
      ["ana@shop.example", true],
      ["news@mail.shop.example", true],
      ["ana@notshop.example", false],
      ["ana@shop.example.evil.example", false],
      ["shop.example@evil.example", false],
    ] as const)
      expect([
        from,
        idOf(hit({ from }), [sender("s", "shop.example")]),
      ]).toEqual([from, taken ? "s" : null]);
  });

  it("prefers the address of a sender to its domain", () => {
    const routes = [
      sender("domain", "shop.example"),
      sender("one", "ana@shop.example"),
    ];
    for (const order of [routes, routes.toReversed()]) {
      expect(idOf(hit(), order)).toBe("one");
      expect(idOf(hit({ from: "bo@shop.example" }), order)).toBe("domain");
    }
  });

  it("is a dead route's too: its emails go to no other route", () => {
    const dead = {
      ...sender("dead", "shop.example"),
      dead: "agent_gone" as const,
    };
    expect(idOf(hit(), [PRIMARY, dead])).toBe("dead");
  });

  it("is the tab's route, and Primary's when Gmail shows that tab there", () => {
    const updates = route("updates", { kind: "tab", tab: "updates" });
    const h = hit({ labelIds: ["INBOX", tabLabel("updates")] });
    expect(idOf(h, [PRIMARY], { updates: true })).toBe("primary");
    expect(idOf(h, [PRIMARY], { updates: false })).toBeNull();
    expect(idOf(h, [PRIMARY, updates], { updates: false })).toBe("updates");
    expect(idOf(hit({ labelIds: ["INBOX"] }), [PRIMARY])).toBe("primary");
  });
});

describe("the question if Gmail shows a tab in Primary", () => {
  const promo = hit({ labelIds: ["INBOX", tabLabel("promotions")] });

  it("is asked only when the answer decides the email's route", () => {
    expect(tabToProbe(promo, [PRIMARY], {})).toBe("promotions");
    for (const [why, h, routes, tabs] of [
      ["answered", promo, [PRIMARY], { promotions: false }],
      ["no Primary route", promo, [sender("s", "other.example")], {}],
      [
        "a sender's route takes it",
        promo,
        [PRIMARY, sender("s", "shop.example")],
        {},
      ],
      ["Primary by its label", hit(), [PRIMARY], {}],
      ["no tab label", hit({ labelIds: ["INBOX"] }), [PRIMARY], {}],
    ] as const)
      expect([why, tabToProbe(h, routes, tabs)]).toEqual([why, null]);
  });

  it("looks for this email alone, and an email of the same minute answers nothing", () => {
    const probe = primaryProbe(promo);
    const primary = mailOf(
      hit({ id: "19b2", threadId: "19b2", receivedAt: T + 30_000 }),
    );
    const box = emptyMailbox();
    const thread = (id: string) => ({ id, messageCount: 1, hits: [] });

    expect(queryFits(probe.query, mailOf(promo), box)).toBe(false);
    box.tabsOff.add("promotions");
    expect(queryFits(probe.query, mailOf(promo), box)).toBe(true);
    expect(queryFits(probe.query, primary, box)).toBe(false);

    expect(probe.answer([thread(promo.threadId)])).toBe(true);
    expect(probe.answer([thread("19b2")])).toBe(false);
    expect(probe.answer([])).toBe(false);
  });
});
