// The agents that a Gmail route's agent may pass an email to (task 1afcdfba,
// part 3): the list in the route's form, what it says of them, and the route's
// row. The rest of the form is in GmailSection.dom.test.tsx. Copy is never
// matched, only the hooks.
import { afterEach, expect, it, describe } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { setApiShim } = await import("../api.ts");
const { GMAIL_PASS_TO_MAX } = await import("../../shared/gmail.ts");
const { selfUserRecord } = await import("../test-support/language-fixture.tsx");
const { agent, fakeOffice, gmRoute, mailbox, settle, showMessages } =
  await import("../test-support/messages-page-fixture.tsx");
type AgentInfo = import("../../shared/types.ts").AgentInfo;
type AppState = import("../store.tsx").AppState;
type FakeOffice =
  import("../test-support/messages-page-fixture.tsx").FakeOffice;
type ShownMessages =
  import("../test-support/messages-page-fixture.tsx").ShownMessages;

afterEach(() => setApiShim(null));

// a1 and a3 are in the room that Lena sees too; sh, with a shell, is in the
// member's own.
const AGENTS = [
  agent("a1", { roomId: "r1", desk: 0 }),
  agent("sh", { roomId: "r2", desk: 0, access: "standard" }),
  agent("a3", { roomId: "r1", desk: 2 }),
];
const show = (agents: AgentInfo[] = AGENTS) =>
  showMessages({
    rooms: [
      { id: "r1", name: "Office" },
      { id: "r2", name: "Mine" },
    ],
    users: new Map<string, unknown>([
      ["tester", selfUserRecord(null)],
      ["lena", { id: "u2", name: "Lena", role: "member" }],
    ]),
    agents,
  } as unknown as Partial<AppState>);

const form = "[data-gmail-route-form]";
const save = `${form} [data-panel-save]`;
const add = '[data-integrations-card="gmail"] [data-integrations-add]';
const edit = '[data-gmail-route-edit="g_1"]';
const field = (s: ShownMessages, name: string) =>
  s.at(`[name="${name}"]`) as HTMLSelectElement;
const listed = (s: ShownMessages) =>
  s.values("[data-gmail-pass-to]", "data-gmail-pass-to");
const offered = (s: ShownMessages) =>
  [...field(s, "gmailPassTo").options]
    .map((o) => o.value)
    .filter((id) => id !== "");
// The last change that went out.
const sent = (o: FakeOffice) => {
  const last = o.calls.findLast((c) => c.method !== "GET");
  return [`${last?.method} ${last?.path}`, last?.body] as const;
};
// The steps after an answer, each one a request.
const land = async () => {
  for (let i = 0; i < 5; i++) await settle();
};

describe("gmail: the agents a route may pass an email to", () => {
  it("are added and taken off one by one, from the agents that are neither the route's own nor chosen", async () => {
    const o = fakeOffice({ gmail: mailbox(), gmRoutes: [gmRoute()] });
    const s = await show();
    await s.click(edit);
    expect([listed(s), offered(s).toSorted()]).toEqual([[], ["a3", "sh"]]);
    await s.change('[name="gmailPassTo"]', "sh");
    expect([listed(s), offered(s)]).toEqual([["sh"], ["a3"]]);
    await s.change('[name="gmailPassTo"]', "a3");
    expect(listed(s)).toEqual(["sh", "a3"]);
    await s.click('[data-gmail-pass-to-remove="sh"]');
    expect([listed(s), offered(s)]).toEqual([["a3"], ["sh"]]);
    await s.click(save);
    await land();
    expect(sent(o)[1]).toMatchObject({ agentId: "a1", passTo: ["a3"] });
    // The list is there again, and an empty one goes out as a change.
    await s.click(edit);
    expect(listed(s)).toEqual(["a3"]);
    await s.click('[data-gmail-pass-to-remove="a3"]');
    await s.click(save);
    await land();
    const last = sent(o)[1] as { passTo?: string[] | null };
    expect(last.passTo === null || last.passTo?.length === 0).toBe(true);
  });

  it("go with a new route, and a route without one sends none", async () => {
    const o = fakeOffice({ gmail: mailbox(), gmRoutes: [gmRoute()] });
    const s = await show();
    const made = async (value: string, passTo?: string) => {
      await s.click(add);
      await s.change('[name="gmailRouteKind"]', "sender");
      await s.change('[name="gmailRouteSender"]', value);
      if (passTo) await s.change('[name="gmailPassTo"]', passTo);
      await s.click(save);
      await land();
      return sent(o);
    };
    expect(await made("shop.example", "sh")).toMatchObject([
      "POST /api/gmail/routes",
      { agentId: "a1", passTo: ["sh"] },
    ]);
    const [what, body] = await made("bank.example");
    expect(what).toBe("POST /api/gmail/routes");
    expect("passTo" in (body as object)).toBe(false);
  });

  it("lose the one that the member makes the route's own agent", async () => {
    const o = fakeOffice({
      gmail: mailbox(),
      gmRoutes: [gmRoute({ passTo: ["a3", "sh"] })],
    });
    const s = await show();
    await s.click(edit);
    await s.change('[name="gmailAgent"]', "a3");
    expect([listed(s), offered(s)]).toEqual([["sh"], ["a1"]]);
    await s.click(save);
    await land();
    expect(sent(o)[1]).toMatchObject({ agentId: "a3", passTo: ["sh"] });
  });

  it("show one that gets no email now, with the way to take it off, and a save keeps it", async () => {
    // The page does not know a-far: it is in a room that the member cannot
    // open. The other one has a shell, but gets no email.
    const o = fakeOffice({
      gmail: mailbox(),
      gmRoutes: [
        gmRoute({
          passTo: ["sh", "theirs", "a-far"],
          passToProblems: {
            theirs: "agent_not_yours",
            "a-far": "agent_out_of_rooms",
          },
        }),
      ],
    });
    const s = await show([
      ...AGENTS,
      agent("theirs", { roomId: "r2", desk: 1, access: "standard" }),
    ]);
    const row = s.at('[data-gmail-route="g_1"]').textContent;
    expect(row).toContain("Agent sh");
    expect(row).not.toContain("Agent theirs");
    await s.click(edit);
    expect(listed(s)).toEqual(["sh", "theirs", "a-far"]);
    expect(
      s.values("[data-gmail-pass-to-problem]", "data-gmail-pass-to-problem"),
    ).toEqual(["theirs", "a-far"]);
    await s.click(save);
    await land();
    expect(sent(o)[1]).toMatchObject({ passTo: ["sh", "theirs", "a-far"] });
    await s.click(edit);
    await s.click('[data-gmail-pass-to-remove="sh"]');
    expect(s.q("[data-gmail-pass-to-shell]")).toBeNull();
    // Who can open a-far's chat is not known, so the form does not say that
    // only the member can.
    expect(s.q("[data-gmail-pass-to-readers]")).toBeNull();
    await s.click('[data-gmail-pass-to-remove="a-far"]');
    expect(s.q("[data-gmail-pass-to-readers]")).not.toBeNull();
    expect(listed(s)).toEqual(["theirs"]);
  });

  it("name the members who can open their chats, and warn of a shell among them", async () => {
    fakeOffice({ gmail: mailbox(), gmRoutes: [gmRoute()] });
    const s = await show();
    await s.click(edit);
    const notes = () => [
      s.q("[data-gmail-pass-to-readers]")?.textContent?.includes("Lena") ??
        null,
      s.q("[data-gmail-pass-to-shell]") !== null,
    ];
    expect(notes()).toEqual([null, false]);
    await s.change('[name="gmailPassTo"]', "a3");
    expect(notes()).toEqual([true, false]);
    await s.change('[name="gmailPassTo"]', "sh");
    expect(notes()).toEqual([true, true]);
    await s.click('[data-gmail-pass-to-remove="a3"]');
    expect(notes()).toEqual([false, true]);
    // Nor are they named to themselves.
    expect(s.at("[data-gmail-pass-to-readers]").textContent).not.toContain(
      "Tester",
    );
    // The warning of the route's own agent is another one.
    expect(s.q("[data-gmail-shell-warning]")).toBeNull();
  });

  it("are in the route's row, by name, and can be at most ten", async () => {
    const ids = Array.from({ length: GMAIL_PASS_TO_MAX }, (_, i) => `p${i}`);
    fakeOffice({
      gmail: mailbox(),
      gmRoutes: [gmRoute({ passTo: ids })],
    });
    const s = await show([
      ...AGENTS,
      ...ids.map((id, i) => agent(id, { roomId: "r1", desk: i + 3 })),
    ]);
    expect(s.at('[data-gmail-route="g_1"]').textContent).toContain("Agent p0");
    await s.click(edit);
    expect(listed(s)).toEqual(ids);
    const select = s.q('[name="gmailPassTo"]') as HTMLSelectElement | null;
    expect(select === null || select.disabled).toBe(true);
    await s.click('[data-gmail-pass-to-remove="p0"]');
    expect(field(s, "gmailPassTo").disabled).toBe(false);
  });
});
