// The choice that an agent may answer a mailbox's email (task 1afcdfba, part
// 4) on the Messages page: in the route form and in step 3, the sign-in that
// Google's permission to send or to make drafts needs, and what the page says
// without it. What both modes share is tested with sending. The rest of the
// section is in GmailSection.dom.test.tsx. Copy is never matched, only the
// hooks.
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { ApiError, setApiShim } = await import("../api.ts");
const { takeGmailNote, writeGmailNote } = await import("./gmail-setup.ts");
const {
  GOOGLE_SIGN_IN,
  MADE_AGENT,
  agent,
  fakeOffice,
  gmRoute,
  mailbox,
  readOnlyMember,
  refused,
  settle,
  showMessages,
} = await import("../test-support/messages-page-fixture.tsx");
type AppState = import("../store.tsx").AppState;
type GmailReplyMode = import("../../shared/gmail.ts").GmailReplyMode;
type GmailNote = import("./gmail-setup.ts").GmailNote;
type GmailChoice = import("./gmail-setup.ts").GmailChoice;
type FakeOffice =
  import("../test-support/messages-page-fixture.tsx").FakeOffice;
type ShownMessages =
  import("../test-support/messages-page-fixture.tsx").ShownMessages;

let assign: { mock: { calls: unknown[][] }; mockRestore(): void };
let open: { mockRestore(): void };
let popups: { location: { href: string }; closed: boolean }[];
// What the page had left behind when the browser went to Google.
let noteAtLeave: GmailNote | null;
beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  noteAtLeave = null;
  assign = spyOn(window.location, "assign").mockImplementation(() => {
    noteAtLeave = takeGmailNote("u1");
  });
  popups = [];
  open = spyOn(window, "open").mockImplementation(() => {
    const popup = {
      location: { href: "about:blank" },
      closed: false,
      close() {
        popup.closed = true;
      },
    };
    popups.push(popup);
    return popup as unknown as Window;
  });
});
afterEach(() => {
  assign.mockRestore();
  open.mockRestore();
  setApiShim(null);
  window.history.replaceState(null, "", "/");
});

const STATE = {
  rooms: [
    { id: "r1", name: "Office" },
    { id: "r2", name: "Mine" },
  ],
  agents: [agent("a1", { roomId: "r1", desk: 0 })],
  providerAccounts: [
    {
      provider: "claude",
      scope: "office",
      accountStatus: "connected",
      loginStatus: "idle",
      canBrowserLogin: true,
      effective: true,
    },
  ],
} as unknown as Partial<AppState>;

// The steps after an answer, each one a request.
const land = async () => {
  for (let i = 0; i < 8; i++) await settle();
};
async function show(
  over: Partial<AppState> = {},
  back: Parameters<typeof showMessages>[1] = null,
) {
  const s = await showMessages({ ...STATE, ...over }, back);
  await land();
  return s;
}
// The page after the trip to Google, in the same tab.
function back(note: GmailNote | null, office: Partial<FakeOffice>) {
  if (note) writeGmailNote("u1", note);
  return fakeOffice(office);
}
const writes = (o: FakeOffice) =>
  o.calls
    .filter((c) => c.method !== "GET")
    .map((c) => [`${c.method} ${c.path}`, c.body] as const);
const asked = (o: FakeOffice) => writes(o).map(([what]) => what);
const bodyOf = (o: FakeOffice, what: string) =>
  writes(o).find(([w]) => w === what)?.[1];
const refuse = (o: FakeOffice, what: string, error: Error = refused()) => {
  o.before = (method, path) => {
    if (`${method} ${path}` === what) throw error;
  };
};
const modes = (o: FakeOffice) => o.gmRoutes.map((r) => r.replyMode ?? "read");
const press = async (s: ShownMessages, selector: string) => {
  await s.click(selector);
  await land();
};
const value = (s: ShownMessages, name: string) =>
  (s.at(`[name="${name}"]`) as HTMLSelectElement).value;
const alerts = (s: ShownMessages) =>
  s.count('[data-integrations-card="gmail"] [role="alert"]');

const SIGN_IN = "POST /api/gmail/sign-in";
const MAKE = "POST /api/gmail/routes";
const CHANGE = "PATCH /api/gmail/routes/g_1";
const AT = "http://127.0.0.1:47831/?state=s&code=c0de";

const card = '[data-integrations-card="gmail"]';
const form = "[data-gmail-route-form]";
const save = `${form} [data-panel-save]`;
const toSend = "[data-gmail-sign-in-to-send]";
const note = "[data-gmail-send-note]";
const without = "[data-gmail-no-permission]";
const limits = "[data-gmail-reply-limits]";
const stays = "[data-gmail-permission-stays]";
const pick = (s: ShownMessages, to: GmailReplyMode) =>
  s.change('[name="gmailReplies"]', to);
async function add(s: ShownMessages) {
  await s.click(`${card} [data-integrations-add]`);
  await s.change('[name="gmailRouteKind"]', "sender");
  await s.change('[name="gmailRouteSender"]', "shop.example");
}
const edit = (s: ShownMessages) => s.click('[data-gmail-route-edit="g_1"]');
// A Desktop key: the member pastes the address that the browser stopped on.
async function pasteAddress(s: ShownMessages) {
  await s.change('[name="gmailAddress"]', AT);
  await press(s, "[data-gmail-finish]");
}

describe("gmail replies: a route, when Google gave the permission", () => {
  it("is read only until the member picks more, which the form then explains", async () => {
    const o = fakeOffice({
      gmail: mailbox({ canSend: true }),
      gmRoutes: [gmRoute()],
    });
    const s = await show();
    await add(s);
    expect([
      value(s, "gmailReplies"),
      s.count(note),
      // It never was more.
      s.count(stays),
    ]).toEqual(["read", 0, 0]);
    await press(s, save);
    expect(modes(o)).toEqual(["read", "read"]);

    await edit(s);
    await pick(s, "ask");
    expect([s.count(note), s.count(toSend)]).toEqual([1, 0]);
    await press(s, save);
    expect(modes(o)).toEqual(["ask", "read"]);
    expect([s.count(form), asked(o)]).toEqual([0, [MAKE, CHANGE]]);
  });

  it("says in its row which route may answer", async () => {
    const match = { kind: "sender", value: "same.example" } as const;
    fakeOffice({
      gmail: mailbox({ canSend: true, canDraft: true }),
      gmRoutes: [
        gmRoute({ name: "Same", match }),
        gmRoute({ id: "g_2", name: "Same", match, replyMode: "ask" }),
        gmRoute({ id: "g_3", name: "Same", match, replyMode: "draft" }),
      ],
    });
    const s = await show();
    const rows = s.all("[data-gmail-route]").map((row) => row.textContent);
    expect(rows[0]).toContain("Same");
    expect([rows.length, new Set(rows).size]).toEqual([3, 3]);
    expect(s.count("[data-gmail-cannot-send]")).toBe(0);
  });

  it("goes back to read only, and the form says what stays at Google", async () => {
    const o = fakeOffice({
      gmail: mailbox({ canSend: true }),
      gmRoutes: [gmRoute({ replyMode: "ask" })],
    });
    const s = await show();
    await edit(s);
    expect([value(s, "gmailReplies"), s.count(stays)]).toEqual(["ask", 0]);
    await pick(s, "read");
    expect(s.values(stays, "data-gmail-permission-stays")).toEqual(["ask"]);
    expect(s.count(note)).toBe(0);
    await press(s, save);
    expect(bodyOf(o, CHANGE)).toMatchObject({ replyMode: "read" });
    // Nothing stays when Google has not given it.
    o.gmail = mailbox();
    o.gmRoutes = [gmRoute({ replyMode: "ask" })];
    s.view.unmount();
    const without = await show();
    await edit(without);
    await pick(without, "read");
    expect(without.count(stays)).toBe(0);
  });
});

describe("gmail replies: a route, before Google gave the permission", () => {
  it("is saved as it is, then the member signs in for that route", async () => {
    for (const how of ["add", "edit"] as const) {
      const o = fakeOffice({ gmail: mailbox(), gmRoutes: [gmRoute()] });
      const s = await show();
      await (how === "add" ? add(s) : edit(s));
      await s.change('[name="gmailRouteName"]', "Shop");
      await pick(s, "ask");
      // One button: a save alone would leave the route read only.
      expect([how, s.count(toSend), s.count(save)]).toEqual([how, 1, 0]);
      await press(s, toSend);
      expect([how, asked(o)]).toEqual([
        how,
        [how === "add" ? MAKE : CHANGE, SIGN_IN],
      ]);
      const route = o.gmRoutes.find((r) => r.name === "Shop")!;
      expect([how, route.replyMode ?? "read"]).toEqual([how, "read"]);
      expect([how, bodyOf(o, SIGN_IN)]).toEqual([
        how,
        { replies: { mode: "ask", routeId: route.id } },
      ]);
      expect([how, assign.mock.calls.length, noteAtLeave]).toEqual([
        how,
        1,
        { replies: "ask" },
      ]);
      assign.mock.calls.length = 0;
      s.view.unmount();
    }
  });

  it("starts no sign-in when the save fails", async () => {
    const o = fakeOffice({ gmail: mailbox(), gmRoutes: [gmRoute()] });
    const s = await show();
    await edit(s);
    await pick(s, "ask");
    refuse(o, CHANGE);
    await press(s, toSend);
    expect([asked(o), s.count(form), alerts(s)]).toEqual([[CHANGE], 1, 1]);
    expect(assign.mock.calls).toEqual([]);
  });

  it("is not made twice when the sign-in could not begin", async () => {
    const o = fakeOffice({ gmail: mailbox(), gmRoutes: [gmRoute()] });
    const s = await show();
    await add(s);
    await pick(s, "ask");
    refuse(o, SIGN_IN);
    await press(s, toSend);
    expect([s.count(form), alerts(s), o.gmRoutes.length]).toEqual([1, 1, 2]);
    o.before = () => {};
    o.calls.length = 0;
    await press(s, toSend);
    expect([asked(o).includes(MAKE), o.gmRoutes.length]).toEqual([false, 2]);
    expect(bodyOf(o, SIGN_IN)).toEqual({
      replies: { mode: "ask", routeId: o.gmRoutes[1].id },
    });
  });

  // The page can hold a status from before a sign-in in another tab.
  it("that the page did not know of: the form offers the sign-in instead", async () => {
    const o = fakeOffice({
      gmail: mailbox({ canSend: true }),
      gmRoutes: [gmRoute()],
    });
    const s = await show();
    await edit(s);
    await pick(s, "ask");
    o.gmail = mailbox();
    await press(s, save);
    expect([s.count(toSend), s.count(save)]).toEqual([1, 0]);
    // The refusal is for that choice alone.
    await s.push({
      type: "gmail_status",
      gmail: mailbox({ canSend: true, canDraft: true }),
    });
    await pick(s, "draft");
    expect([s.count(toSend), s.count(save)]).toEqual([0, 1]);
    await pick(s, "ask");
    o.calls.length = 0;
    await press(s, toSend);
    expect(bodyOf(o, SIGN_IN)).toEqual({
      replies: { mode: "ask", routeId: "g_1" },
    });
  });

  describe("with a Desktop key", () => {
    const desktop = () =>
      fakeOffice({
        gmail: mailbox({ keyType: "desktop" }),
        gmRoutes: [gmRoute()],
      });

    // A browser lets a page open a tab only in the click itself.
    it("opens Google's tab in the click, before the save, and closes it when that fails", async () => {
      for (const ends of ["well", "badly"] as const) {
        popups = [];
        const o = desktop();
        const s = await show();
        await edit(s);
        await pick(s, "ask");
        const gate = Promise.withResolvers<void>();
        o.before = (method, path) =>
          `${method} ${path}` === CHANGE ? gate.promise : undefined;
        await s.click(toSend);
        expect([ends, popups.length, asked(o)]).toEqual([ends, 1, [CHANGE]]);
        if (ends === "well") gate.resolve();
        else gate.reject(refused());
        await land();
        expect([ends, popups.length, popups[0].closed]).toEqual([
          ends,
          1,
          ends === "badly",
        ]);
        if (ends === "well")
          expect(popups[0].location.href).toBe(GOOGLE_SIGN_IN);
        s.view.unmount();
      }
    });

    it("takes the address in the form; the route then answers, or the page says that Google did not allow it", async () => {
      for (const gives of [true, false]) {
        const o = desktop();
        o.gmGives = gives;
        const s = await show();
        await edit(s);
        await pick(s, "ask");
        await press(s, toSend);
        expect([gives, assign.mock.calls.length]).toEqual([gives, 0]);
        await pasteAddress(s);
        // The server switches the route: no second change goes out.
        expect([gives, asked(o)]).toEqual([
          gives,
          [CHANGE, SIGN_IN, "POST /api/gmail/sign-in/finish"],
        ]);
        expect([gives, modes(o), s.count(without), s.count(form)]).toEqual([
          gives,
          [gives ? "ask" : "read"],
          gives ? 0 : 1,
          0,
        ]);
        s.view.unmount();
      }
    });
  });
});

describe("gmail replies: a route on ask that lost the permission", () => {
  const ask = gmRoute({ replyMode: "ask" });
  const lost = '[data-gmail-cannot-send="g_1"]';

  it("says so in its row, with the sign-in, which changes no route", async () => {
    const o = fakeOffice({ gmail: mailbox(), gmRoutes: [ask] });
    const s = await show();
    await press(s, `${lost} ${toSend}`);
    expect(writes(o)).toEqual([
      [SIGN_IN, { replies: { mode: "ask", routeId: "g_1" } }],
    ]);
    expect(noteAtLeave).toEqual({ replies: "ask" });
  });

  it("is said only at a mailbox that works, and with no button for a member who may only read", async () => {
    const dead = {
      state: "dead",
      reason: "signed_out",
      since: 1,
    } as const;
    fakeOffice({ gmail: mailbox({ status: dead }), gmRoutes: [ask] });
    const s = await show();
    // The attention row has the sign-in.
    expect([
      s.count(lost),
      s.count(toSend),
      s.count("[data-gmail-sign-in-again]"),
    ]).toEqual([0, 0, 1]);
    s.view.unmount();
    fakeOffice({ gmail: mailbox(), gmRoutes: [ask] });
    const reader = await show(readOnlyMember());
    expect([
      reader.count("[data-gmail-route]"),
      reader.count(`${card} button`),
    ]).toEqual([1, 0]);
  });

  it("keeps the choice through an edit, which also ends in the sign-in", async () => {
    const o = fakeOffice({ gmail: mailbox(), gmRoutes: [ask] });
    const s = await show();
    await edit(s);
    expect(value(s, "gmailReplies")).toBe("ask");
    await s.change('[name="gmailRouteName"]', "Inbox");
    await press(s, `${form} ${toSend}`);
    expect(asked(o)).toEqual([CHANGE, SIGN_IN]);
    expect(o.gmRoutes).toMatchObject([{ name: "Inbox", replyMode: "ask" }]);
  });
});

describe("gmail replies: back from Google", () => {
  it("says that Google did not allow it, only after a sign-in that was for it", async () => {
    for (const [was, gives, said] of [
      [{ replies: "ask" }, {}, 1],
      [{ replies: "ask" }, { canSend: true }, 0],
      // The other permission is not the one.
      [{ replies: "draft" }, { canSend: true }, 1],
      [{ replies: "draft" }, { canDraft: true }, 0],
      // Sign in again, or a new key.
      [null, {}, 0],
    ] as const) {
      const o = back(was, { gmail: mailbox(gives), gmRoutes: [gmRoute()] });
      const s = await show({}, "ok");
      expect([was, gives, s.count(without), asked(o)]).toEqual([
        was,
        gives,
        said,
        [],
      ]);
      s.view.unmount();
    }
  });

  it("says it no more once a new sign-in begins", async () => {
    back({ replies: "ask" }, { gmail: mailbox(), gmRoutes: [gmRoute()] });
    const s = await show({}, "ok");
    expect(s.count(without)).toBe(1);
    await edit(s);
    await pick(s, "ask");
    await press(s, toSend);
    expect([assign.mock.calls.length, s.count(without)]).toEqual([1, 0]);
  });

  it("says only why the sign-in failed when it did", async () => {
    back({ replies: "ask" }, { gmail: mailbox(), gmRoutes: [gmRoute()] });
    const s = await show({}, "refused");
    expect([s.count("[data-gmail-sign-in-error]"), s.count(without)]).toEqual([
      1, 0,
    ]);
  });
});

describe("gmail replies: step 3", () => {
  const NEW: GmailChoice = {
    emails: "primary_updates",
    agent: { kind: "new", roomId: "r2", engine: "claude" },
    replies: "ask",
  };
  const asksFor = (s: ShownMessages) =>
    s.values(`[data-gmail-asks-google]`, "data-gmail-asks-google");

  it("asks Google for the permission with the first sign-in, and the page says so before", async () => {
    const o = fakeOffice();
    const s = await show();
    await s.click("[data-gmail-open]");
    expect([value(s, "gmailReplies"), s.count(note), asksFor(s)]).toEqual([
      "read",
      0,
      ["read"],
    ]);
    await pick(s, "ask");
    expect([s.count(note), asksFor(s)]).toEqual([1, ["ask"]]);
    await s.click("[data-gmail-paste]");
    await s.change(
      '[name="gmailClientId"]',
      "111-k.apps.googleusercontent.com",
    );
    await s.change('[name="gmailClientSecret"]', "GOCSPX-abcdefghijk");
    await s.change('[name="gmailEmails"]', "primary_updates");
    await press(s, "[data-gmail-connect]");
    expect(bodyOf(o, SIGN_IN)).toMatchObject({
      keyType: "web",
      replies: { mode: "ask" },
    });
    expect(noteAtLeave).toEqual(NEW);
  });

  it("makes each route on ask with the permission, and read only without it, with a line", async () => {
    for (const canSend of [true, false]) {
      const o = back(NEW, { gmail: mailbox({ canSend }) });
      const s = await show({}, "ok");
      const mode = canSend ? "ask" : "read";
      expect([canSend, modes(o), s.count(without)]).toEqual([
        canSend,
        [mode, mode],
        canSend ? 0 : 1,
      ]);
      expect([canSend, asked(o)]).toEqual([
        canSend,
        ["POST /api/agents", MAKE, MAKE],
      ]);
      s.view.unmount();
    }
  });

  // A sign-in switches one route, and this choice can be two.
  it("of a mailbox with no route signs in first when the permission is missing, and makes nothing before", async () => {
    const o = fakeOffice({ gmail: mailbox() });
    const s = await show();
    await s.change('[name="gmailEmails"]', "primary_updates");
    await pick(s, "ask");
    expect([s.count(toSend), s.count("[data-gmail-save]")]).toEqual([1, 0]);
    await press(s, toSend);
    expect(writes(o)).toEqual([[SIGN_IN, { replies: { mode: "ask" } }]]);
    expect(noteAtLeave).toEqual(NEW);
  });

  it("goes on in the page with a Desktop key: both routes may answer", async () => {
    const o = fakeOffice({
      gmail: mailbox({ keyType: "desktop" }),
      gmGives: true,
    });
    const s = await show();
    await s.change('[name="gmailEmails"]', "primary_updates");
    await pick(s, "ask");
    await press(s, toSend);
    expect(popups.length).toBe(1);
    await pasteAddress(s);
    expect([modes(o), s.count(without)]).toEqual([["ask", "ask"], 0]);
    expect(o.gmRoutes.map((r) => r.agentId)).toEqual([MADE_AGENT, MADE_AGENT]);
  });

  it("saves at once when the permission is there", async () => {
    const o = fakeOffice({ gmail: mailbox({ canSend: true }) });
    const s = await show();
    await pick(s, "ask");
    expect(s.count(toSend)).toBe(0);
    await press(s, "[data-gmail-save]");
    expect([asked(o).includes(SIGN_IN), modes(o)]).toEqual([false, ["ask"]]);
  });

  it("gives the choice to the form of the first sender, also without the permission", async () => {
    for (const canSend of [true, false]) {
      fakeOffice({ gmail: mailbox({ canSend }) });
      const s = await show();
      await s.change('[name="gmailEmails"]', "chosen");
      await pick(s, "ask");
      await press(s, "[data-gmail-save]");
      expect([canSend, s.count(form), value(s, "gmailReplies")]).toEqual([
        canSend,
        1,
        "ask",
      ]);
      expect([canSend, s.count(toSend)]).toEqual([canSend, canSend ? 0 : 1]);
      s.view.unmount();
    }
  });

  it("gives the choice to the form of a route that was not made", async () => {
    const o = back(NEW, { gmail: mailbox({ canSend: true }) });
    o.before = (method, path) => {
      if (`${method} ${path}` === MAKE && o.gmRoutes.length) throw refused();
    };
    const s = await show({}, "ok");
    expect([s.count("[data-gmail-missing]"), value(s, "gmailReplies")]).toEqual(
      [1, "ask"],
    );
    o.before = () => {};
    await press(s, save);
    expect(modes(o)).toEqual(["ask", "ask"]);
  });

  it("takes an agent that was made for a route that Google's permission was missing for", async () => {
    const o = fakeOffice({ gmail: mailbox({ canSend: true }) });
    const s = await show();
    await pick(s, "ask");
    refuse(o, MAKE, new ApiError(409, "gmail_no_permission", "no"));
    await press(s, "[data-gmail-save]");
    // The way on is the sign-in, and no second agent.
    expect([s.count(toSend), s.count("[data-gmail-save]")]).toEqual([1, 0]);
    await press(s, toSend);
    expect(bodyOf(o, SIGN_IN)).toEqual({ replies: { mode: "ask" } });
    expect(noteAtLeave).toMatchObject({
      replies: "ask",
      agent: { kind: "agent", agentId: MADE_AGENT },
    });
  });
});

describe("gmail replies: drafts in Gmail", () => {
  const draftNote = "[data-gmail-draft-note]";

  it("is the choice between reading and sending, with a note of its own and the same limits", async () => {
    fakeOffice({
      gmail: mailbox({ canSend: true, canDraft: true }),
      gmRoutes: [gmRoute()],
    });
    const s = await show();
    await edit(s);
    expect(s.values('[name="gmailReplies"] option', "value")).toEqual([
      "read",
      "draft",
      "ask",
    ]);
    const said: string[] = [];
    for (const [mode, notes] of [
      ["read", [0, 0, 0]],
      ["draft", [1, 0, 1]],
      ["ask", [0, 1, 1]],
    ] as const) {
      await pick(s, mode);
      const seen = [s.count(draftNote), s.count(note), s.count(limits)];
      expect([mode, seen]).toEqual([mode, [...notes]]);
      if (mode !== "read") said.push(s.at(limits).textContent ?? "");
    }
    expect([said[0] === said[1], said[0] !== ""]).toEqual([true, true]);
  });

  it("is saved with Google's permission for drafts, and signs in for it without, whatever Google lets Isomux send", async () => {
    for (const canDraft of [true, false]) {
      const o = fakeOffice({
        gmail: mailbox({ canSend: true, canDraft }),
        gmRoutes: [gmRoute({ replyMode: "ask" })],
      });
      const s = await show();
      await edit(s);
      await pick(s, "draft");
      // With no sign-in the permission to send stays; the new one leaves it out.
      expect([canDraft, s.count(stays), s.count(toSend)]).toEqual([
        canDraft,
        canDraft ? 1 : 0,
        canDraft ? 0 : 1,
      ]);
      await press(s, canDraft ? save : toSend);
      expect([canDraft, modes(o), asked(o), noteAtLeave]).toEqual([
        canDraft,
        [canDraft ? "draft" : "ask"],
        canDraft ? [CHANGE] : [CHANGE, SIGN_IN],
        canDraft ? null : { replies: "draft" },
      ]);
      if (!canDraft)
        expect(bodyOf(o, SIGN_IN)).toEqual({
          replies: { mode: "draft", routeId: "g_1" },
        });
      s.view.unmount();
    }
  });

  it("with a Desktop key sets the route, or the page says that Google did not allow it", async () => {
    for (const gives of [true, false]) {
      const o = fakeOffice({
        gmail: mailbox({ keyType: "desktop" }),
        gmRoutes: [gmRoute()],
        gmGives: gives,
      });
      const s = await show();
      await edit(s);
      await pick(s, "draft");
      await press(s, toSend);
      await pasteAddress(s);
      expect([gives, modes(o), s.count(without), s.count(form)]).toEqual([
        gives,
        [gives ? "draft" : "read"],
        gives ? 0 : 1,
        0,
      ]);
      s.view.unmount();
    }
  });

  it("says in its row when the permission for drafts is missing, with the sign-in for it", async () => {
    const gmRoutes = [gmRoute({ replyMode: "draft" })];
    const lost = '[data-gmail-cannot-send="g_1"]';
    const o = fakeOffice({ gmail: mailbox({ canSend: true }), gmRoutes });
    const s = await show();
    await press(s, `${lost} ${toSend}`);
    expect(writes(o)).toEqual([
      [SIGN_IN, { replies: { mode: "draft", routeId: "g_1" } }],
    ]);
    expect(noteAtLeave).toEqual({ replies: "draft" });
    s.view.unmount();
    // In the row with a Desktop key, where the page says how it ended.
    for (const gives of [true, false]) {
      fakeOffice({
        gmail: mailbox({ keyType: "desktop" }),
        gmRoutes,
        gmGives: gives,
      });
      const row = await show();
      await press(row, `${lost} ${toSend}`);
      await pasteAddress(row);
      expect([gives, row.count(lost), row.count(without)]).toEqual([
        gives,
        gives ? 0 : 1,
        gives ? 0 : 1,
      ]);
      row.view.unmount();
    }
    fakeOffice({ gmail: mailbox({ canDraft: true }), gmRoutes });
    const well = await show();
    expect([
      well.count("[data-gmail-route]"),
      well.count("[data-gmail-cannot-send]"),
    ]).toEqual([1, 0]);
    await edit(well);
    await pick(well, "read");
    expect(well.values(stays, "data-gmail-permission-stays")).toEqual([
      "draft",
    ]);
  });

  it("in step 3 is what the first sign-in asks for, and what each route gets, or read only without the permission", async () => {
    const o = fakeOffice({ gmail: mailbox({ canSend: true }) });
    const s = await show();
    await s.change('[name="gmailEmails"]', "primary_updates");
    await pick(s, "draft");
    await press(s, toSend);
    expect(writes(o)).toEqual([[SIGN_IN, { replies: { mode: "draft" } }]]);
    const choice = noteAtLeave;
    expect(choice).toMatchObject({ replies: "draft" });
    s.view.unmount();
    for (const canDraft of [true, false]) {
      const after = back(choice, {
        gmail: mailbox({ canSend: true, canDraft }),
      });
      const again = await show({}, "ok");
      const mode = canDraft ? "draft" : "read";
      expect([canDraft, modes(after), again.count(without)]).toEqual([
        canDraft,
        [mode, mode],
        canDraft ? 0 : 1,
      ]);
      again.view.unmount();
    }
  });
});

// They hold the address, the subject and the start of an email.
it("gmail replies: Disconnect names the replies that stay when an agent may write some", async () => {
  const notes: (string | null)[] = [];
  for (const replyMode of ["read", "ask", "draft"] as const) {
    fakeOffice({
      gmail: mailbox({ canSend: true, canDraft: true }),
      gmRoutes: [gmRoute({ replyMode })],
    });
    const s = await show();
    await s.click('[data-message-source-manage="gmail"]');
    notes.push(s.at("[data-gmail-disconnect-note]").textContent);
    s.view.unmount();
  }
  const [read, ask, draft] = notes;
  expect(read).toContain("Agent a1");
  expect(ask!.length).toBeGreaterThan(read!.length);
  expect(draft!.length).toBeGreaterThan(read!.length);
});

// The server asks for what the stored routes need, and Google's page shows it.
it("gmail replies: a new key and Sign in again say what they ask Google for", async () => {
  const since = 1;
  const says = "[data-gmail-asks-google]";
  for (const [want, ...modes] of [
    ["read", "read"],
    ["ask", "ask"],
    ["draft", "draft", "read"],
    ["draft ask", "ask", "draft"],
  ] as [string, ...GmailReplyMode[]][]) {
    fakeOffice({
      gmail: mailbox({
        status: { state: "dead", reason: "signed_out", since },
      }),
      gmRoutes: modes.map((replyMode, i) =>
        gmRoute({
          id: `g_${i + 1}`,
          match: { kind: "sender", value: `s${i}.example` },
          replyMode,
        }),
      ),
    });
    const s = await show();
    const at = (where: string) =>
      s.values(`${where} ${says}`, "data-gmail-asks-google");
    expect(at('[data-messages-attention-id="gmail"]')).toEqual([want]);
    await s.click('[data-message-source-manage="gmail"]');
    await s.click(`${card} [data-gmail-new-key]`);
    expect(at(card)).toEqual([want]);
    s.view.unmount();
  }
});
