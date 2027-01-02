// The Gmail section of the Messages page (task 1afcdfba): the connect form,
// the way back from Google with its last step, the mailbox and its routes.
// What the form decides by itself is in gmail-setup.test.ts; the states that
// Gmail shares with the other apps are in MessagesPage.dom.test.tsx; the choice
// that the agent may answer is in gmail-replies.dom.test.tsx. Copy is
// never matched, only the hooks.
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { act, fireEvent } = await import("@testing-library/react");
const { ApiError, setApiShim } = await import("../api.ts");
const { GMAIL_ROUTES_MAX } = await import("../../shared/gmail.ts");
const { takeGmailNote, writeGmailNote, googleKeyUrl } =
  await import("./gmail-setup.ts");
const { NEW_AGENT } = await import("./GmailSection.tsx");
const { asMember, selfUserRecord } =
  await import("../test-support/language-fixture.tsx");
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
type GmailChoice = import("./gmail-setup.ts").GmailChoice;
type GmailNote = import("./gmail-setup.ts").GmailNote;
type FakeOffice =
  import("../test-support/messages-page-fixture.tsx").FakeOffice;
type ShownMessages =
  import("../test-support/messages-page-fixture.tsx").ShownMessages;

const ID = "111-k.apps.googleusercontent.com";
const SECRET = "GOCSPX-abcdefghijk";

let assign: { mock: { calls: unknown[][] }; mockRestore(): void };
let popups: {
  location: { href: string };
  opener: unknown;
  closed: boolean;
}[];
let open: { mockRestore(): void };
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
      opener: {},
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

// Two rooms. Only the member can open the second.
const STATE = {
  rooms: [
    { id: "r1", name: "Office" },
    { id: "r2", name: "Mine" },
  ],
  users: new Map<string, unknown>([
    ["tester", selfUserRecord(null)],
    ["lena", { id: "u2", name: "Lena", role: "member" }],
  ]),
  agents: [
    agent("a1", { roomId: "r1", desk: 0 }),
    agent("sh", { roomId: "r2", desk: 0, access: "standard" }),
  ],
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

const show = (
  over: Partial<AppState> = {},
  back: Parameters<typeof showMessages>[1] = null,
) => showMessages({ ...STATE, ...over }, back);

const writes = (o: FakeOffice) =>
  o.calls
    .filter((c) => c.method !== "GET")
    .map((c) => [`${c.method} ${c.path}`, c.body] as const);
const asked = (o: FakeOffice) => writes(o).map(([what]) => what);
const bodyOf = (o: FakeOffice, what: string) =>
  writes(o).find(([w]) => w === what)?.[1];
const steps = (s: ShownMessages) =>
  s.values("[data-gmail-step]", "data-gmail-step");
const field = (s: ShownMessages, name: string) =>
  s.at(`[name="${name}"]`) as HTMLInputElement & HTMLSelectElement;
const options = (s: ShownMessages, name: string) =>
  [...field(s, name).options].map((o) => o.value);
const can = (s: ShownMessages, selector: string) =>
  !(s.at(selector) as HTMLButtonElement).disabled;
const alerts = (s: ShownMessages) =>
  s.count('[data-integrations-card="gmail"] [role="alert"]');
// A request that the office refuses, by its method and path.
const refuse = (o: FakeOffice, what: string, error: Error = refused()) => {
  o.before = (method, path) => {
    if (`${method} ${path}` === what) throw error;
  };
};
// A request that waits for its release.
function hold(o: FakeOffice, what: string): () => Promise<void> {
  const gate = Promise.withResolvers<void>();
  o.before = (method, path) =>
    `${method} ${path}` === what ? gate.promise : undefined;
  return async () => {
    o.before = () => {};
    gate.resolve();
    for (let i = 0; i < 5; i++) await settle();
  };
}
// The steps after an answer, each one a request.
const land = async () => {
  for (let i = 0; i < 5; i++) await settle();
};

async function pickFile(s: ShownMessages, text: string) {
  const input = s.at('[name="gmailKeyFile"]');
  const file = new File([text], "client_secret.json", {
    type: "application/json",
  });
  await act(async () => {
    fireEvent.change(input, { target: { files: [file] } });
    await Bun.sleep(1);
  });
  await land();
}
const KEY_FILE = (kind: string) =>
  JSON.stringify({ [kind]: { client_id: ID, client_secret: SECRET } });
async function paste(s: ShownMessages) {
  await s.click("[data-gmail-paste]");
  await s.change('[name="gmailClientId"]', ID);
  await s.change('[name="gmailClientSecret"]', SECRET);
}

// What the form sends for the offered agent.
const MAIL = {
  name: "Mail",
  roomId: "r2",
  // The member's other agent has the first desk.
  desk: 1,
  agentType: "claude",
  access: "office",
};
const PRIMARY = { kind: "tab", tab: "primary" } as const;
const NEW: GmailChoice = {
  emails: "primary",
  agent: { kind: "new", roomId: "r2", engine: "claude" },
  replies: "read",
};

describe("gmail: the connect form", () => {
  it("is closed until the member asks for it, and closes again", async () => {
    fakeOffice();
    const s = await show();
    expect(steps(s)).toEqual([]);
    await s.click("[data-gmail-open]");
    expect(steps(s)).toEqual(["1", "2", "3"]);
    expect(s.at("a[data-gmail-google]").getAttribute("href")).toBe(
      googleKeyUrl("web"),
    );
    expect(s.q("[data-gmail-redirect]")).not.toBeNull();
    await s.click("[data-gmail-connect-cancel]");
    expect(steps(s)).toEqual([]);
  });

  it("signs in with the key of Google's file, and leaves with the choice noted and the key nowhere", async () => {
    const o = fakeOffice();
    const s = await show();
    await s.click("[data-gmail-open]");
    expect(can(s, "[data-gmail-connect]")).toBe(false);
    await pickFile(s, KEY_FILE("web"));
    await s.change('[name="gmailEmails"]', "primary_updates");
    await s.click("[data-gmail-connect]");
    await land();
    // The agent and the routes come after the sign-in.
    expect(writes(o)).toEqual([
      [
        "POST /api/gmail/sign-in",
        { clientId: ID, clientSecret: SECRET, keyType: "web" },
      ],
    ]);
    expect(assign.mock.calls).toEqual([[GOOGLE_SIGN_IN]]);
    expect(noteAtLeave).toEqual({ ...NEW, emails: "primary_updates" });
  });

  it("keeps the key out of the tab's and the device's storage and out of the store", async () => {
    fakeOffice();
    // The note stays where it is, so this reads all of it.
    assign.mockRestore();
    let stored = "";
    assign = spyOn(window.location, "assign").mockImplementation(() => {
      stored = JSON.stringify([{ ...sessionStorage }, { ...localStorage }]);
    });
    const s = await show();
    await s.click("[data-gmail-open]");
    await paste(s);
    await s.click("[data-gmail-connect]");
    await land();
    expect(stored).toContain("r2");
    for (const secret of [ID, SECRET])
      expect([
        secret,
        stored.includes(secret),
        JSON.stringify(s.actions).includes(secret),
      ]).toEqual([secret, false, false]);
  });

  it("says why a file is no key, and takes the two values instead", async () => {
    const o = fakeOffice();
    const s = await show();
    await s.click("[data-gmail-open]");
    await pickFile(s, KEY_FILE("installed"));
    expect(s.values("[data-gmail-key-error]", "data-gmail-key-error")).toEqual([
      "wrong_type",
    ]);
    expect(can(s, "[data-gmail-connect]")).toBe(false);
    await paste(s);
    expect(s.q("[data-gmail-key-error]")).toBeNull();
    await s.click("[data-gmail-connect]");
    await land();
    expect(bodyOf(o, "POST /api/gmail/sign-in")).toEqual({
      clientId: ID,
      clientSecret: SECRET,
      keyType: "web",
    });
  });

  it("stays when the office refuses to begin, with a line", async () => {
    const o = fakeOffice();
    const s = await show();
    await s.click("[data-gmail-open]");
    await paste(s);
    refuse(o, "POST /api/gmail/sign-in");
    await s.click("[data-gmail-connect]");
    await land();
    expect(assign.mock.calls).toEqual([]);
    expect(alerts(s)).toBe(1);
    expect(field(s, "gmailClientSecret").value).toBe(SECRET);
    expect(can(s, "[data-gmail-connect]")).toBe(true);
  });

  it("names the members who can open the picked agent's chat, and warns of one with a shell", async () => {
    fakeOffice();
    const s = await show();
    await s.click("[data-gmail-open]");
    const readers = () => s.at("[data-gmail-readers]").textContent ?? "";
    const warns = () => s.q("[data-gmail-shell-warning]") !== null;
    // The offered agent, in the room of the member alone.
    expect(field(s, "gmailAgent").value).toBe(NEW_AGENT);
    expect([readers().includes("Lena"), warns()]).toEqual([false, false]);
    await s.change('[name="gmailAgent"]', "a1");
    expect([readers().includes("Lena"), warns()]).toEqual([true, false]);
    await s.change('[name="gmailAgent"]', "sh");
    expect([readers().includes("Lena"), warns()]).toEqual([false, true]);
  });

  it("offers no new agent without an engine for it, nor to a member who may make none", async () => {
    fakeOffice();
    const out = STATE.providerAccounts!.map((a) => ({
      ...a,
      accountStatus: "not_connected" as const,
    }));
    const member = asMember("write");
    const record = { ...selfUserRecord(null), ...member.record };
    delete record.pack!.areas.agentManagement;
    const cases: Partial<AppState>[] = [
      { providerAccounts: [...out, { ...out[0], provider: "codex" }] },
      { ...member.state, users: new Map([["tester", record]]) },
    ];
    for (const over of cases) {
      const s = await show(over);
      await s.click("[data-gmail-open]");
      expect(options(s, "gmailAgent")).not.toContain(NEW_AGENT);
      expect(options(s, "gmailAgent")).toContain("a1");
      s.view.unmount();
    }
  });
});

describe("gmail: a Desktop key, in an office with no https address", () => {
  const AT = "http://127.0.0.1:47831/?state=s&code=c0de";
  const office = (over: Partial<FakeOffice> = {}) =>
    fakeOffice({
      gmSetup: { redirectUri: null, rooms: { r1: ["u1", "u2"], r2: ["u1"] } },
      ...over,
    });
  async function begin() {
    const s = await show();
    await s.click("[data-gmail-open]");
    await pickFile(s, KEY_FILE("installed"));
    await s.click("[data-gmail-connect]");
    await land();
    return s;
  }

  it("has no return address to copy, and opens Google beside the page", async () => {
    const o = office();
    const s = await show();
    await s.click("[data-gmail-open]");
    expect(s.q("[data-gmail-redirect]")).toBeNull();
    expect(s.at("a[data-gmail-google]").getAttribute("href")).toBe(
      googleKeyUrl("desktop"),
    );
    await pickFile(s, KEY_FILE("installed"));
    const release = hold(o, "POST /api/gmail/sign-in");
    await s.click("[data-gmail-connect]");
    // A browser lets a page open a tab only in the click itself.
    expect(popups.length).toBe(1);
    await release();
    expect(popups[0].location.href).toBe(GOOGLE_SIGN_IN);
    expect(popups[0].opener).toBeNull();
    expect(assign.mock.calls).toEqual([]);
    // For a browser that blocked the tab.
    expect(s.at("a[data-gmail-sign-in-link]").getAttribute("href")).toBe(
      GOOGLE_SIGN_IN,
    );
  });

  it("connects with the pasted address, then makes the agent and the route", async () => {
    const o = office();
    const s = await begin();
    await s.change('[name="gmailAddress"]', AT);
    await s.click("[data-gmail-finish]");
    await land();
    expect(asked(o)).toEqual([
      "POST /api/gmail/sign-in",
      "POST /api/gmail/sign-in/finish",
      "POST /api/agents",
      "POST /api/gmail/routes",
    ]);
    expect(bodyOf(o, "POST /api/gmail/sign-in/finish")).toEqual({
      address: AT,
    });
    expect(o.gmRoutes).toMatchObject([{ agentId: MADE_AGENT, match: PRIMARY }]);
    expect([steps(s), s.count("[data-gmail-route]")]).toEqual([[], 1]);
  });

  // Google shows the secret once.
  it("keeps the key for another try when the sign-in did not end well, and not the address", async () => {
    const o = office();
    const s = await begin();
    await s.change('[name="gmailAddress"]', AT);
    refuse(
      o,
      "POST /api/gmail/sign-in/finish",
      new ApiError(409, "gmail_sign_in_failed", "no", { reason: "expired" }),
    );
    await s.click("[data-gmail-finish]");
    await land();
    expect(
      s.values("[data-gmail-sign-in-error]", "data-gmail-sign-in-error"),
    ).toEqual(["expired"]);
    o.before = () => {};
    o.calls.length = 0;
    await s.click("[data-gmail-connect]");
    await land();
    expect(bodyOf(o, "POST /api/gmail/sign-in")).toEqual({
      clientId: ID,
      clientSecret: SECRET,
      keyType: "desktop",
    });
    // The address holds the code of the sign-in that ended.
    expect(field(s, "gmailAddress").value).toBe("");
  });

  it("leaves no blank tab behind when the office refuses to begin", async () => {
    const o = office();
    const s = await show();
    await s.click("[data-gmail-open]");
    await pickFile(s, KEY_FILE("installed"));
    refuse(o, "POST /api/gmail/sign-in");
    await s.click("[data-gmail-connect]");
    await land();
    expect([popups.map((p) => p.closed), alerts(s)]).toEqual([[true], 1]);
  });

  // The page read an empty list before there was a mailbox. That list says
  // nothing of the mailbox that is there now.
  it("makes nothing while the routes cannot be read after it, says so, and goes on when they can", async () => {
    const o = office();
    const s = await begin();
    refuse(o, "GET /api/gmail/routes");
    await s.change('[name="gmailAddress"]', AT);
    await s.click("[data-gmail-finish]");
    await land();
    expect(s.q('[data-message-source="gmail"]')).not.toBeNull();
    expect([bodyOf(o, "POST /api/agents"), steps(s), alerts(s)]).toEqual([
      undefined,
      [],
      1,
    ]);
    o.before = () => {};
    await s.set({ hydrationEpoch: 7 });
    await land();
    expect(o.gmRoutes).toMatchObject([{ agentId: MADE_AGENT, match: PRIMARY }]);
    expect([s.count("[data-gmail-route]"), alerts(s)]).toEqual([1, 0]);
  });
});

describe("gmail: back from Google", () => {
  const back = (
    choice: GmailChoice | null,
    office: Partial<FakeOffice> = {},
    over: Partial<AppState> = {},
    code: Parameters<typeof showMessages>[1] = "ok",
  ) => {
    if (choice) writeGmailNote("u1", choice);
    const o = fakeOffice({ gmail: mailbox(), ...office });
    return { o, shown: show(over, code).then(async (s) => (await land(), s)) };
  };

  it("makes the agent that the form offered, and its route; no form stays", async () => {
    const { o, shown } = back(NEW);
    const s = await shown;
    expect(asked(o)).toEqual(["POST /api/agents", "POST /api/gmail/routes"]);
    const made = bodyOf(o, "POST /api/agents") as Record<string, unknown>;
    expect(made).toMatchObject(MAIL);
    expect(made.instructions).toBeString();
    expect(made.instructions).not.toBe("");
    expect(bodyOf(o, "POST /api/gmail/routes")).toMatchObject({
      agentId: MADE_AGENT,
      match: PRIMARY,
    });
    expect([steps(s), s.count("[data-gmail-route]")]).toEqual([[], 1]);
    expect(s.q("[data-gmail-saving]")).toBeNull();
    // Once: the note is gone.
    expect(sessionStorage.length).toBe(0);
  });

  it("offers nothing to save while it makes them, and events then make no second agent", async () => {
    writeGmailNote("u1", NEW);
    const o = fakeOffice({ gmail: mailbox() });
    const release = hold(o, "POST /api/agents");
    const s = await show({}, "ok");
    await land();
    const now = () => [
      s.q("[data-gmail-saving]") !== null,
      steps(s),
      s.count("[data-gmail-save]"),
    ];
    expect(now()).toEqual([true, [], 0]);
    await s.push({ type: "gmail_status", gmail: mailbox({ others: 1 }) });
    expect(now()).toEqual([true, [], 0]);
    await release();
    expect(asked(o)).toEqual(["POST /api/agents", "POST /api/gmail/routes"]);
  });

  it("makes nothing on the address alone: with no mailbox, or with routes already", async () => {
    for (const office of [{ gmail: null }, { gmRoutes: [gmRoute()] }]) {
      const { o, shown } = back(NEW, office);
      const s = await shown;
      // The page read both answers.
      expect(s.count("[data-gmail-open]") + s.count("[data-gmail-route]")).toBe(
        1,
      );
      expect(asked(o)).toEqual([]);
      s.view.unmount();
    }
  });

  it("makes nothing, and asks nothing, while the routes cannot be read", async () => {
    writeGmailNote("u1", NEW);
    const o = fakeOffice({ gmail: mailbox() });
    refuse(o, "GET /api/gmail/routes");
    const s = await show({}, "ok");
    await land();
    expect(s.q('[data-message-source="gmail"]')).not.toBeNull();
    expect([asked(o), steps(s)]).toEqual([[], []]);
  });

  it("takes step 3 away, with a line, when a later read of the routes fails", async () => {
    const o = fakeOffice({ gmail: mailbox() });
    const s = await show();
    expect([steps(s), alerts(s)]).toEqual([["3"], 0]);
    refuse(o, "GET /api/gmail/routes");
    await s.set({ hydrationEpoch: 7 });
    await land();
    expect([steps(s), alerts(s)]).toEqual([[], 1]);
  });

  it("waits for the session, which says whose note it is", async () => {
    writeGmailNote("u1", NEW);
    const o = fakeOffice({ gmail: mailbox() });
    const s = await show({ sessionContext: null }, "ok");
    await land();
    expect(asked(o)).toEqual([]);
    await s.set({
      sessionContext: {
        userId: "u1",
        username: "Tester",
        role: "owner",
        currentSessionPrefix: "00000000",
        connectionId: "c1",
      },
    });
    await land();
    expect(asked(o)).toEqual(["POST /api/agents", "POST /api/gmail/routes"]);
  });

  it("asks for step 3 again when there is no note, as in any tab of a mailbox with no route", async () => {
    for (const code of ["ok", null] as const) {
      const { o, shown } = back(null, {}, {}, code);
      const s = await shown;
      expect([code, steps(s), asked(o)]).toEqual([code, ["3"], []]);
      await s.change('[name="gmailAgent"]', "a1");
      await s.click("[data-gmail-save]");
      await land();
      expect(asked(o)).toEqual(["POST /api/gmail/routes"]);
      expect(o.gmRoutes).toMatchObject([{ agentId: "a1", match: PRIMARY }]);
      expect(steps(s)).toEqual([]);
      s.view.unmount();
    }
  });

  it("says why Google did not connect it, over the open form with the choice", async () => {
    const { o, shown } = back(
      {
        emails: "chosen",
        agent: { kind: "agent", agentId: "a1" },
        replies: "read",
      },
      { gmail: null },
      {},
      "refused",
    );
    const s = await shown;
    expect(
      s.values("[data-gmail-sign-in-error]", "data-gmail-sign-in-error"),
    ).toEqual(["refused"]);
    expect([steps(s), asked(o)]).toEqual([["1", "2", "3"], []]);
    expect([
      field(s, "gmailEmails").value,
      field(s, "gmailAgent").value,
    ]).toEqual(["chosen", "a1"]);
    // Said once: the form that the member opens again is a new try.
    await s.click("[data-gmail-connect-cancel]");
    await s.click("[data-gmail-open]");
    expect(s.q("[data-gmail-sign-in-error]")).toBeNull();
  });

  it("says it at the mailbox when there is one already", async () => {
    const { o, shown } = back(
      null,
      { gmRoutes: [gmRoute()] },
      {},
      "wrong_account",
    );
    const s = await shown;
    expect(
      s.values("[data-gmail-sign-in-error]", "data-gmail-sign-in-error"),
    ).toEqual(["wrong_account"]);
    expect([steps(s), asked(o)]).toEqual([[], []]);
  });

  it("says it no more once a new try begins, with a new key or at the attention row", async () => {
    const error = "[data-gmail-sign-in-error]";
    const since = 1;
    for (const [what, status] of [
      ["new key", { state: "connected" }],
      ["again", { state: "dead", reason: "signed_out", since }],
    ] as const) {
      const { shown } = back(
        null,
        { gmail: mailbox({ status }), gmRoutes: [gmRoute()] },
        {},
        "refused",
      );
      const s = await shown;
      expect([what, s.count(error)]).toEqual([what, 1]);
      if (what === "again") await s.click("[data-gmail-sign-in-again]");
      else {
        await s.click('[data-message-source-manage="gmail"]');
        await s.click("[data-gmail-new-key]");
        await paste(s);
        await s.click("[data-gmail-connect]");
      }
      await land();
      expect([what, s.count(error)]).toEqual([what, 0]);
      s.view.unmount();
    }
  });

  it("the agent was not made: step 3 again, with no second try by itself", async () => {
    writeGmailNote("u1", NEW);
    const o = fakeOffice({ gmail: mailbox() });
    refuse(o, "POST /api/agents");
    const s = await show({}, "ok");
    await land();
    expect([asked(o), steps(s), alerts(s)]).toEqual([
      ["POST /api/agents"],
      ["3"],
      1,
    ]);
    o.before = () => {};
    await s.click("[data-gmail-save]");
    await land();
    expect(o.gmRoutes).toMatchObject([{ agentId: MADE_AGENT }]);
  });

  // A login can have no Codex model for an agent with no shell: to try again
  // does not help, so the member needs the reason.
  it("the engine has no model for the new agent: says that, in step 3 and in the route form", async () => {
    for (const emails of ["primary", "chosen"] as const) {
      const { o, shown } = back({ ...NEW, emails });
      refuse(
        o,
        "POST /api/agents",
        new ApiError(422, "engine_below_standard", "no"),
      );
      const s = await shown;
      if (emails === "chosen") {
        await s.change('[name="gmailRouteSender"]', "shop.example");
        await s.click("[data-gmail-route-form] [data-panel-save]");
        await land();
      }
      expect([
        emails,
        s.count('[role="alert"][data-gmail-no-model]'),
        alerts(s),
      ]).toEqual([emails, 1, 1]);
      s.view.unmount();
    }
  });

  it("the agent was made and its route was not: the next save takes that agent, which the store may not know yet", async () => {
    writeGmailNote("u1", NEW);
    const o = fakeOffice({ gmail: mailbox() });
    refuse(o, "POST /api/gmail/routes");
    const s = await show({}, "ok");
    await land();
    expect([steps(s), alerts(s)]).toEqual([["3"], 1]);
    o.before = () => {};
    o.calls.length = 0;
    await s.click("[data-gmail-save]");
    await land();
    expect(asked(o)).toEqual(["POST /api/gmail/routes"]);
    expect(o.gmRoutes).toMatchObject([{ agentId: MADE_AGENT, match: PRIMARY }]);
  });

  it("the second route was not made: names it, and has its form ready", async () => {
    writeGmailNote("u1", { ...NEW, emails: "primary_updates" });
    const o = fakeOffice({ gmail: mailbox() });
    o.before = (method, path) => {
      if (
        method === "POST" &&
        path === "/api/gmail/routes" &&
        o.gmRoutes.length
      )
        throw refused();
    };
    const s = await show({}, "ok");
    await land();
    expect(s.count("[data-gmail-route]")).toBe(1);
    expect(s.q("[data-gmail-missing]")).not.toBeNull();
    expect([
      field(s, "gmailRouteKind").value,
      field(s, "gmailRouteTab").value,
    ]).toEqual(["tab", "updates"]);
    o.before = () => {};
    o.calls.length = 0;
    await s.click("[data-gmail-route-form] [data-panel-save]");
    await land();
    expect(asked(o)).toEqual(["POST /api/gmail/routes"]);
    expect(o.gmRoutes.map((r) => [r.agentId, r.match])).toEqual([
      [MADE_AGENT, PRIMARY],
      [MADE_AGENT, { kind: "tab", tab: "updates" }],
    ]);
    expect(s.q("[data-gmail-missing]")).toBeNull();
  });

  it("only senders or labels: makes the agent with the first route, and not before", async () => {
    const { o, shown } = back({ ...NEW, emails: "chosen" });
    const s = await shown;
    expect(asked(o)).toEqual([]);
    expect(steps(s)).toEqual([]);
    expect(field(s, "gmailAgent").value).toBe(NEW_AGENT);
    await s.change('[name="gmailRouteKind"]', "sender");
    await s.change('[name="gmailRouteSender"]', "shop.example");
    await s.change('[name="gmailRouteName"]', "Shop");
    await s.click("[data-gmail-route-form] [data-panel-save]");
    await land();
    expect(asked(o)).toEqual(["POST /api/agents", "POST /api/gmail/routes"]);
    expect(bodyOf(o, "POST /api/agents")).toMatchObject(MAIL);
    expect(o.gmRoutes).toMatchObject([
      {
        name: "Shop",
        agentId: MADE_AGENT,
        match: { kind: "sender", value: "shop.example" },
      },
    ]);
  });
});

describe("gmail: the mailbox", () => {
  it("shows each route as read only, and the emails that no agent got", async () => {
    fakeOffice({
      gmail: mailbox({
        others: 41,
        heldBack: { at: Date.now(), reasons: { SUSPICIOUS: 2, OTHER: 1 } },
      }),
      gmRoutes: [
        gmRoute(),
        gmRoute({
          id: "g_2",
          name: "School",
          match: { kind: "sender", value: "school.example" },
        }),
      ],
    });
    const s = await show();
    expect(s.values("[data-gmail-route]", "data-gmail-route")).toEqual([
      "g_1",
      "g_2",
    ]);
    expect(s.at('[data-gmail-route="g_2"]').textContent).toContain(
      "school.example",
    );
    const card = '[data-integrations-card="gmail"]';
    expect(s.count(`${card} select`)).toBe(0);
    expect(s.values("[data-gmail-others]", "data-gmail-others")).toEqual([
      "41",
    ]);
    expect(s.values("[data-gmail-held-back]", "data-gmail-held-back")).toEqual([
      "3",
    ]);
  });

  it("leaves emails that Google held back more than a day ago out", async () => {
    fakeOffice({
      gmail: mailbox({
        heldBack: {
          at: Date.now() - 25 * 3_600_000,
          reasons: { SUSPICIOUS: 2 },
        },
      }),
      gmRoutes: [gmRoute()],
    });
    const s = await show();
    expect(s.count("[data-gmail-route]")).toBe(1);
    expect(s.count("[data-gmail-held-back]")).toBe(0);
  });

  it("is disconnected on the second press, after it said what goes", async () => {
    const o = fakeOffice({
      gmail: mailbox(),
      gmRoutes: [gmRoute()],
    });
    const s = await show();
    await s.click('[data-message-source-manage="gmail"]');
    // The emails stay in the chats of the agents that got them.
    expect(s.at("[data-gmail-disconnect-note]").textContent).toContain(
      "Agent a1",
    );
    await s.click("[data-gmail-disconnect]");
    expect(asked(o)).toEqual([]);
    await s.click("[data-gmail-disconnect]");
    await land();
    expect(asked(o)).toEqual(["DELETE /api/gmail"]);
    expect(s.q("[data-gmail-open]")).not.toBeNull();
    expect([s.count("[data-gmail-route]"), steps(s)]).toEqual([0, []]);
  });

  // The office's address can change: Google then refuses the stored key on a
  // page of its own, so the member needs this while all looks well.
  it("takes a new key in any state, with no choice to make, and leaves no note", async () => {
    writeGmailNote("u1", NEW);
    fakeOffice({ gmail: mailbox(), gmRoutes: [gmRoute()] });
    const s = await show();
    await s.click('[data-message-source-manage="gmail"]');
    await s.click('[data-integrations-card="gmail"] [data-gmail-new-key]');
    expect(steps(s)).toEqual(["1", "2"]);
    expect(s.q("[data-gmail-new-key-note]")).not.toBeNull();
    await paste(s);
    await s.click("[data-gmail-connect]");
    await land();
    expect(assign.mock.calls).toEqual([[GOOGLE_SIGN_IN]]);
    expect(noteAtLeave).toBeNull();
  });

  it("gives a member who may only read no way to change it", async () => {
    const o = fakeOffice({ gmail: mailbox(), gmRoutes: [gmRoute()] });
    const s = await show(readOnlyMember());
    expect(s.count("[data-gmail-route]")).toBe(1);
    expect(s.count('[data-integrations-card="gmail"] button')).toBe(0);
    s.view.unmount();
    o.gmRoutes = [];
    for (const gmail of [mailbox(), null]) {
      o.gmail = gmail;
      const none = await show(readOnlyMember());
      expect([
        gmail !== null,
        none.count('[data-integrations-card="gmail"]'),
        none.count('[data-integrations-card="gmail"] button'),
        steps(none),
      ]).toEqual([gmail !== null, 1, 0, []]);
      none.view.unmount();
    }
  });
});

describe("gmail: needs attention", () => {
  const since = 1;
  const row = '[data-messages-attention-id="gmail"]';

  it("a sign-in that ended has the way back, with the stored key and no note", async () => {
    for (const reason of ["signed_out", "admin_policy"] as const) {
      writeGmailNote("u1", NEW);
      const o = fakeOffice({
        gmail: mailbox({ status: { state: "dead", reason, since } }),
        gmRoutes: [gmRoute()],
      });
      const s = await show();
      await s.click(`${row} [data-gmail-sign-in-again]`);
      await land();
      expect([reason, writes(o)]).toEqual([
        reason,
        [["POST /api/gmail/sign-in", {}]],
      ]);
      expect(assign.mock.calls.length).toBe(1);
      expect(noteAtLeave).toBeNull();
      assign.mock.calls.length = 0;
      s.view.unmount();
    }
  });

  it("with a stored Desktop key the member pastes the address there", async () => {
    const o = fakeOffice({
      gmail: mailbox({
        keyType: "desktop",
        status: { state: "dead", reason: "signed_out", since },
      }),
      gmRoutes: [gmRoute()],
    });
    const s = await show();
    await s.click(`${row} [data-gmail-sign-in-again]`);
    await land();
    expect(assign.mock.calls).toEqual([]);
    expect(popups.map((p) => p.location.href)).toEqual([GOOGLE_SIGN_IN]);
    await s.change(
      '[name="gmailAddress"]',
      "http://127.0.0.1:47831/?state=s&code=c",
    );
    await s.click("[data-gmail-finish]");
    await land();
    expect(asked(o)).toEqual([
      "POST /api/gmail/sign-in",
      "POST /api/gmail/sign-in/finish",
    ]);
    expect([s.count(row), s.count("[data-gmail-route]")]).toEqual([0, 1]);
  });

  it("a key that is gone at Google needs a new one", async () => {
    fakeOffice({
      gmail: mailbox({
        status: { state: "dead", reason: "key_deleted", since },
      }),
      gmRoutes: [gmRoute()],
    });
    const s = await show();
    expect(s.q("[data-gmail-sign-in-again]")).toBeNull();
    await s.click(`${row} [data-gmail-new-key]`);
    expect(steps(s)).toEqual(["1", "2"]);
  });

  it("no contact asks nothing of the member, and a route with no label opens its form", async () => {
    fakeOffice({
      gmail: mailbox({
        status: { state: "no_contact", since, until: Date.now() + 3_600_000 },
      }),
      gmRoutes: [
        gmRoute({
          match: { kind: "label", labelId: "gone:g_1", name: "Bills" },
          dead: "label_gone",
        }),
      ],
    });
    const s = await show();
    expect(s.count(`${row} button`)).toBe(0);
    await s.click('[data-message-fix="g_1"]');
    expect(s.q("[data-gmail-route-form]")).not.toBeNull();
  });
});

describe("gmail: a route", () => {
  const form = "[data-gmail-route-form]";
  const save = `${form} [data-panel-save]`;
  const add = '[data-integrations-card="gmail"] [data-integrations-add]';
  const sender = async (s: ShownMessages, value: string) => {
    await s.change('[name="gmailRouteKind"]', "sender");
    await s.change('[name="gmailRouteSender"]', value);
    await s.change('[name="gmailRouteName"]', "Shop");
  };

  it("starts on the agent of the newest route, not on a new one", async () => {
    const o = fakeOffice({
      gmail: mailbox(),
      gmRoutes: [
        gmRoute({ agentId: "sh", createdAt: 9 }),
        gmRoute({
          id: "g_2",
          createdAt: 3,
          match: { kind: "tab", tab: "updates" },
        }),
      ],
    });
    const s = await show();
    await s.click(add);
    expect(field(s, "gmailAgent").value).toBe("sh");
    expect(options(s, "gmailAgent")).toContain(NEW_AGENT);
    expect(s.q("[data-gmail-shell-warning]")).not.toBeNull();
    await sender(s, "shop.example");
    await s.click(save);
    await land();
    expect(writes(o)).toMatchObject([
      [
        "POST /api/gmail/routes",
        {
          name: "Shop",
          agentId: "sh",
          match: { kind: "sender", value: "shop.example" },
        },
      ],
    ]);
    expect([s.q(form), s.count("[data-gmail-route]")]).toEqual([null, 3]);
  });

  it("that could not be saved makes no agent: its emails are taken, or there are too many", async () => {
    const shop = gmRoute({
      match: { kind: "sender", value: "shop.example" },
    });
    for (const [gmRoutes, value, conflict] of [
      // As the server compares them.
      [[shop], "@Shop.Example", "taken"],
      [
        Array.from({ length: GMAIL_ROUTES_MAX }, (_, i) =>
          gmRoute({
            id: `g_${i}`,
            match: { kind: "sender", value: `s${i}.example` },
          }),
        ),
        "shop.example",
        "full",
      ],
    ] as const) {
      const o = fakeOffice({ gmail: mailbox(), gmRoutes: [...gmRoutes] });
      const s = await show();
      await s.click(add);
      await s.change('[name="gmailAgent"]', NEW_AGENT);
      await sender(s, value);
      if (can(s, save)) await s.click(save);
      await land();
      expect(
        s.values("[data-gmail-route-conflict]", "data-gmail-route-conflict"),
      ).toEqual([conflict]);
      expect(asked(o)).toEqual([]);
      s.view.unmount();
    }
  });

  it("that failed after its new agent was made takes that agent at the next save", async () => {
    const o = fakeOffice({ gmail: mailbox(), gmRoutes: [gmRoute()] });
    const s = await show();
    await s.click(add);
    await s.change('[name="gmailAgent"]', NEW_AGENT);
    await sender(s, "shop.example");
    refuse(o, "POST /api/gmail/routes");
    await s.click(save);
    await land();
    expect(s.q(`${form} [role="alert"]`)).not.toBeNull();
    o.before = () => {};
    await s.click(save);
    await land();
    expect(asked(o)).toEqual([
      "POST /api/agents",
      "POST /api/gmail/routes",
      "POST /api/gmail/routes",
    ]);
    expect(o.gmRoutes.at(-1)).toMatchObject({ agentId: MADE_AGENT });
  });

  const LABELS = [
    { id: "Label_1", name: "Invoices" },
    { id: "Label_2", name: "Trips" },
  ];
  it("on a label sends its id and its name", async () => {
    const o = fakeOffice({
      gmail: mailbox(),
      gmRoutes: [gmRoute()],
      gmLabels: LABELS,
    });
    const s = await show();
    await s.click(add);
    await s.change('[name="gmailRouteKind"]', "label");
    await land();
    await s.change('[name="gmailRouteLabel"]', "Label_2");
    await s.change('[name="gmailRouteName"]', "Trips");
    await s.click(save);
    await land();
    expect(bodyOf(o, "POST /api/gmail/routes")).toMatchObject({
      match: { kind: "label", labelId: "Label_2", name: "Trips" },
    });
  });

  it("whose label is gone must get another one: nothing is picked for the member", async () => {
    const o = fakeOffice({
      gmail: mailbox(),
      gmLabels: LABELS,
      gmRoutes: [
        gmRoute({
          name: "Bills",
          match: { kind: "label", labelId: "gone:g_1", name: "Bills" },
          dead: "label_gone",
        }),
      ],
    });
    const s = await show();
    await s.click('[data-gmail-route-edit="g_1"]');
    await land();
    expect(field(s, "gmailRouteLabel").value).toBe("");
    expect(can(s, save)).toBe(false);
    await s.change('[name="gmailRouteLabel"]', "Label_1");
    await s.click(save);
    await land();
    expect(writes(o)).toMatchObject([
      [
        "PATCH /api/gmail/routes/g_1",
        { match: { kind: "label", labelId: "Label_1", name: "Invoices" } },
      ],
    ]);
  });

  it("is changed with its own emails, and deleted on the second press", async () => {
    const o = fakeOffice({ gmail: mailbox(), gmRoutes: [gmRoute()] });
    const s = await show();
    await s.click('[data-gmail-route-edit="g_1"]');
    expect([
      field(s, "gmailRouteName").value,
      field(s, "gmailRouteKind").value,
      field(s, "gmailRouteTab").value,
      field(s, "gmailAgent").value,
    ]).toEqual(["Primary", "tab", "primary", "a1"]);
    await s.change('[name="gmailRouteName"]', "Inbox");
    await s.change('[name="gmailAgent"]', "sh");
    // Its own emails are not "taken".
    expect(s.q("[data-gmail-route-conflict]")).toBeNull();
    await s.click(save);
    await land();
    expect(o.gmRoutes).toMatchObject([
      { id: "g_1", name: "Inbox", agentId: "sh", match: PRIMARY },
    ]);
    await s.click('[data-gmail-route-edit="g_1"]');
    await s.click('[data-gmail-route-delete="g_1"]');
    expect(o.gmRoutes.length).toBe(1);
    await s.click('[data-gmail-route-delete="g_1"]');
    await land();
    expect(asked(o).at(-1)).toBe("DELETE /api/gmail/routes/g_1");
  });
});
