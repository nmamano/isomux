// WhatsApp on the Messages tab of Integrations (task d03a61d8): the member
// links their own WhatsApp by QR or by a pairing code, sees the live status
// the server pushes, and unlinks. Rendered over a live reducer, so a
// whatsapp_status message reaches the page as it does from the socket. What
// the apps share is in MessagesPage.dom.test.tsx.
import { afterAll, beforeEach, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { fireEvent, render, act } = await import("@testing-library/react");
const { MessagesPage } = await import("./MessagesPage.tsx");
const { asMember, selfUserRecord, stateWithSelfUser } =
  await import("../test-support/language-fixture.tsx");
const { getWhatsAppLayout, setWhatsAppLayout, WHATSAPP_HELD_ROWS_MAX } =
  await import("../device-settings.ts");
const { StateCtx, DispatchCtx, reducer } = await import("../store.tsx");
const { LanguageProvider } = await import("../i18n.tsx");
const { ApiError, setApiShim } = await import("../api.ts");
const { searchPicker } = await import("../test-support/search-picker.ts");
const { WHATSAPP_ROUTE_NAME_MAX, normaliseWhatsAppRouteName } =
  await import("../../shared/whatsapp.ts");

type WhatsAppStatus = import("../../shared/whatsapp.ts").WhatsAppStatus;
type Action = Parameters<typeof reducer>[1];
type WhatsAppRoute = import("../../shared/whatsapp.ts").WhatsAppRoute;
type WhatsAppChatSeen = import("../../shared/whatsapp.ts").WhatsAppChatSeen;
type AppState = import("../store.tsx").AppState;
type AgentInfo = import("../../shared/types.ts").AgentInfo;
type RoomWire = import("../../shared/types.ts").RoomWire;

let current: WhatsAppStatus = { state: "unlinked" };
let calls: { method: string; path: string; body: unknown }[] = [];
let linkAnswer: () => Promise<unknown> = async () => current;
// The contact rows (slice 2).
let rows: WhatsAppRoute[] = [];
let seenChats: WhatsAppChatSeen[] = [];
let rowAnswer: (body: unknown) => Promise<unknown> = async () => ({});
// An edit (task 70fae82c): the server's answer to a PATCH of a row.
let patchAnswer: (path: string, body: unknown) => Promise<unknown> = async (
  path,
  body,
) => {
  const id = path.split("/").at(-1);
  rows = rows.map((r) =>
    r.id === id ? ({ ...r, ...(body as object) } as WhatsAppRoute) : r,
  );
  return rows.find((r) => r.id === id);
};
const defaultPatchAnswer = patchAnswer;
// The held layout (task eeec205a): a read held open until its release, and a
// read that fails.
let statusGate: Promise<void> | null = null;
let routesGate: Promise<void> | null = null;
let statusFails = false;
let routesFail = false;
// The read of the seen chats: held open until its release, or refused.
let chatsGate: Promise<void> | null = null;
let chatsFail = false;

beforeEach(() => {
  chatsGate = null;
  chatsFail = false;
  statusGate = null;
  routesGate = null;
  statusFails = false;
  routesFail = false;
  window.localStorage.removeItem("isomux-whatsapp-layout");
  window.localStorage.removeItem("isomux-messages-layout");
  current = { state: "unlinked" };
  calls = [];
  linkAnswer = async () => current;
  rows = [];
  seenChats = [];
  rowAnswer = async () => ({});
  patchAnswer = defaultPatchAnswer;
  setApiShim(async (method, path, body) => {
    calls.push({ method, path, body });
    if (method === "GET" && path === "/api/whatsapp/routes") {
      if (routesGate) await routesGate;
      if (routesFail) throw new ApiError(500, "internal", "Internal");
      return rows;
    }
    if (method === "GET" && path === "/api/whatsapp/chats") {
      if (chatsGate) await chatsGate;
      if (chatsFail) throw new ApiError(500, "internal", "Internal");
      return seenChats;
    }
    if (method === "POST" && path === "/api/whatsapp/routes")
      return rowAnswer(body);
    if (method === "PATCH" && path.startsWith("/api/whatsapp/routes/"))
      return patchAnswer(path, body);
    if (method === "DELETE" && path.startsWith("/api/whatsapp/routes/")) {
      rows = rows.filter((r) => !path.endsWith(`/${r.id}`));
      return undefined;
    }
    if (method === "GET" && path === "/api/whatsapp") {
      if (statusGate) await statusGate;
      if (statusFails) throw new ApiError(500, "internal", "Internal");
      return current;
    }
    if (method === "POST" && path === "/api/whatsapp/link") return linkAnswer();
    if (method === "DELETE" && path === "/api/whatsapp") return undefined;
    // The other apps of the page: not connected.
    if (method === "GET" && path === "/api/telegram") return null;
    if (method === "GET" && path === "/api/gmail") return null;
    if (method === "GET" && path === "/api/messages/sources")
      return {
        paused: false,
        sources: [],
        agents: [],
        lost: { refused: 0, unreadable: 0 },
      };
    if (method === "GET" && /^\/api\/(discord|telegram)/.test(path)) return [];
    throw new Error(`unexpected ${method} ${path}`);
  });
});

afterAll(() => setApiShim(null));

async function settle() {
  await act(async () => {});
}

async function show(over: Partial<AppState> = {}) {
  let state = stateWithSelfUser(null, over);
  const tree = () => (
    <StateCtx.Provider value={state}>
      <DispatchCtx.Provider
        value={(action) => {
          state = reducer(state, action);
          view.rerender(tree());
        }}
      >
        <LanguageProvider>
          <MessagesPage />
        </LanguageProvider>
      </DispatchCtx.Provider>
    </StateCtx.Provider>
  );
  const view = render(tree());
  await settle();
  // A server push, as the socket dispatches it.
  const push = async (status: WhatsAppStatus) => {
    const action: Action = { type: "whatsapp_status", status };
    await act(async () => {
      state = reducer(state, action);
      view.rerender(tree());
    });
  };
  const q = (selector: string) => view.container.querySelector(selector);
  const click = async (selector: string) => {
    const el = q(selector);
    if (!(el instanceof HTMLElement)) throw new Error(`no ${selector}`);
    await act(async () => {
      fireEvent.click(el);
    });
    await settle();
  };
  const card = () =>
    q("[data-integrations-card=whatsapp]")?.getAttribute("data-whatsapp-state");
  const head = () =>
    q("[data-message-source=whatsapp]")?.getAttribute(
      "data-message-source-state",
    );
  // Unlink is behind the Edit of the head. It asks first (task c6589760): the
  // first click arms it.
  const unlink = async () => {
    if (!q("[data-whatsapp-unlink]"))
      await click("[data-message-source-manage=whatsapp]");
    const before = calls.length;
    await click("[data-whatsapp-unlink]");
    expect(calls.length).toBe(before);
    expect(
      q("[data-whatsapp-unlink]")?.hasAttribute("data-confirm-armed"),
    ).toBe(true);
    await click("[data-whatsapp-unlink]");
  };
  return { view, push, q, click, card, head, unlink };
}

const writes = () => calls.filter((c) => c.method !== "GET");

it("links by QR: one POST, the pushed QR shows, then the linked number; Unlink sends DELETE", async () => {
  const s = await show();
  expect(s.card()).toBe("unlinked");
  linkAnswer = async () => ({ state: "linking", method: "qr" });
  await s.click("[data-whatsapp-link]");
  expect(writes()).toEqual([
    { method: "POST", path: "/api/whatsapp/link", body: { method: "qr" } },
  ]);
  expect(s.card()).toBe("linking");
  expect(s.q("[data-whatsapp-qr]")).toBeNull();

  const svg = '<svg xmlns="http://www.w3.org/2000/svg" data-code="Q1"></svg>';
  await s.push({ state: "linking", method: "qr", qrSvg: svg });
  const img = s.q("img[data-whatsapp-qr]");
  expect(img).not.toBeNull();
  const src = img!.getAttribute("src") ?? "";
  expect(src.startsWith("data:image/svg+xml")).toBe(true);
  expect(decodeURIComponent(src)).toContain('data-code="Q1"');
  // Never as markup in the page.
  expect(s.q("svg[data-code]")).toBeNull();

  await s.push({
    state: "linked",
    phone: "447700900123",
    linkedAt: 1,
    connected: true,
  });
  expect(s.card()).toBe("linked");
  expect(s.view.container.textContent).toContain("447700900123");
  expect(s.head()).toBe("connected");

  await s.unlink();
  expect(writes().slice(1)).toEqual([
    { method: "DELETE", path: "/api/whatsapp", body: undefined },
  ]);
  expect(s.card()).toBe("unlinked");
});

it("asks for a code with the typed number, once per click, and shows the pushed code", async () => {
  const s = await show();
  await s.click("[data-whatsapp-code-form]");
  const field = s.q('input[name="whatsappPhone"]');
  if (!(field instanceof HTMLInputElement)) throw new Error("no phone field");
  await act(async () => {
    fireEvent.change(field, { target: { value: "+44 7700 900123" } });
  });
  linkAnswer = async () => ({ state: "linking", method: "code" });
  await s.click("[data-whatsapp-get-code]");
  expect(writes()).toEqual([
    {
      method: "POST",
      path: "/api/whatsapp/link",
      body: { method: "code", phone: "+44 7700 900123" },
    },
  ]);
  await s.push({ state: "linking", method: "code", pairingCode: "ABCD1234" });
  expect(s.q("[data-whatsapp-pairing-code]")?.textContent).toContain(
    "ABCD1234",
  );
});

// Task 43fca2c4: WhatsApp refused the code request.
it("a refused code shows its reason, and the QR code is one click away", async () => {
  const s = await show();
  await s.click("[data-whatsapp-code-form]");
  await s.push({ state: "linking", method: "code" });
  await s.push({ state: "unlinked", reason: "code_refused" });
  const line = s.q("[data-whatsapp-reason=code_refused]");
  expect(line?.textContent?.trim()).toBeTruthy();
  linkAnswer = async () => ({ state: "linking", method: "qr" });
  await s.click("[data-whatsapp-link]");
  expect(writes()).toEqual([
    { method: "POST", path: "/api/whatsapp/link", body: { method: "qr" } },
  ]);
  expect(s.q("[data-whatsapp-reason]")).toBeNull();
});

// Task c0d270a9: a code dies with its connection, and the page must not leave
// the member with a dead one.
it("a code that no longer works says so, and one click asks for a new one for the same number, also after a reload", async () => {
  const dead = {
    state: "unlinked",
    reason: "code_expired",
    phone: "447700900123",
  } as const;
  const getCode = "[data-whatsapp-get-code]";
  const reason = (s: Awaited<ReturnType<typeof show>>) =>
    s.q("[data-whatsapp-reason]")?.textContent?.trim() ?? "";
  // The usual form, for what differs.
  current = { state: "unlinked", reason: "link_expired" };
  const usual = await show();
  expect(usual.q(getCode)).toBeNull();
  await usual.click("[data-whatsapp-code-form]");
  const [usualReason, usualButton] = [
    reason(usual),
    usual.q(getCode)?.textContent,
  ];
  usual.view.unmount();

  for (const how of ["pushed", "read"]) {
    calls = [];
    current = how === "read" ? dead : { state: "unlinked" };
    const s = await show();
    if (how === "pushed") {
      await s.push({
        state: "linking",
        method: "code",
        pairingCode: "ABCD1234",
      });
      await s.push(dead);
    }
    expect(s.q("[data-whatsapp-pairing-code]"), how).toBeNull();
    expect(s.q("[data-whatsapp-reason=code_expired]"), how).not.toBeNull();
    expect(reason(s)).toBeTruthy();
    expect(reason(s)).not.toBe(usualReason);
    expect(s.q(getCode)?.textContent).not.toBe(usualButton);
    expect(s.q("[data-whatsapp-link]"), how).not.toBeNull();
    const field = s.q('input[name="whatsappPhone"]') as HTMLInputElement | null;
    expect(field?.value, how).toBe("+447700900123");
    linkAnswer = async () => ({ state: "linking", method: "code" });
    await s.click(getCode);
    expect(writes(), how).toEqual([
      {
        method: "POST",
        path: "/api/whatsapp/link",
        body: { method: "code", phone: "+447700900123" },
      },
    ]);
    expect(s.q("[data-whatsapp-reason]"), how).toBeNull();
    s.view.unmount();
  }
});

it("a refused number and a code asked too soon each show their own line", async () => {
  const s = await show();
  await s.click("[data-whatsapp-code-form]");
  const field = s.q('input[name="whatsappPhone"]') as HTMLInputElement;
  await act(async () => {
    fireEvent.change(field, { target: { value: "12345" } });
  });
  const alertFor = async (status: number, code: string) => {
    linkAnswer = async () => {
      throw new ApiError(status, code, "refused");
    };
    await s.click("[data-whatsapp-get-code]");
    const alert = s.q('[role="alert"]');
    expect(alert, String(status)).not.toBeNull();
    return alert!.textContent;
  };
  const badNumber = await alertFor(400, "invalid_request");
  const tooSoon = await alertFor(429, "too_many_codes");
  expect(badNumber).not.toBe(tooSoon);
  expect(s.card()).toBe("unlinked");
});

it("a dead link shows its reason and offers to link again; it keeps its rows and its Unlink", async () => {
  const row = "[data-messages-attention-row=source]";
  rows = routesOf(1);
  const reasons: string[] = [];
  for (const reason of ["crash_loop", "replaced"] as const) {
    current = { state: "dead", reason, phone: "447700900123" };
    const d = await show({ agents: AGENTS });
    reasons.push(d.q(row)?.textContent ?? "");
    d.view.unmount();
  }
  expect(reasons[0]).not.toBe(reasons[1]);
  const s = await show({ agents: AGENTS });
  expect([s.card(), s.head()]).toEqual(["dead", "dead"]);
  expect(s.q(`${row} [data-whatsapp-link]`)).not.toBeNull();
  expect(s.q("[data-whatsapp-row=r1]")).not.toBeNull();
  await s.unlink();
  expect(writes()).toEqual([
    { method: "DELETE", path: "/api/whatsapp", body: undefined },
  ]);
});

// The contact rows of a linked member (slice 2). The self user is u1.
const LINKED: WhatsAppStatus = {
  state: "linked",
  phone: "447700900111",
  linkedAt: 1,
  connected: true,
};
const agent = (id: string, name: string, userId: string, access: string) =>
  ({ id, name, userId, access }) as unknown as AgentInfo;
const AGENTS = [
  agent("a-office", "Helper", "u1", "office"),
  agent("a-std", "Shell", "u1", "standard"),
  agent("a-chat", "Talker", "u1", "chat"),
  agent("a-other", "Not mine", "u2", "office"),
];
const MOM = "447700900123@s.whatsapp.net";
const FAMILY = "120363000000000001@g.us";
const DAD = "447700900124@s.whatsapp.net";
// The linked member's own chat.
const OWN = "447700900111@s.whatsapp.net";

async function openAdd(s: Awaited<ReturnType<typeof show>>) {
  await s.click("[data-integrations-add]");
  const form = s.q("[data-whatsapp-add-form]");
  if (!(form instanceof HTMLElement)) throw new Error("no add form");
  return form;
}
const field = (root: Element, name: string) => {
  const el = root.querySelector(`[name="${name}"]`);
  if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement))
    throw new Error(`no ${name}`);
  return el;
};
async function change(el: HTMLInputElement | HTMLSelectElement, value: string) {
  await act(async () => {
    fireEvent.change(el, { target: { value } });
  });
}
const posts = () =>
  calls.filter((c) => c.method === "POST" && c.path === "/api/whatsapp/routes");
// The menu of the chats.
const chatMenu = (form: Element) => searchPicker(form, "whatsappChat");
// Its "add a person by phone number" choice.
async function pickByNumber(form: Element) {
  const menu = chatMenu(form);
  await menu.open();
  await menu.pick(byNumberOf(menu));
}
const byNumberOf = (menu: ReturnType<typeof chatMenu>) => {
  const values = new Map(menu.sections()).get("number") ?? [];
  if (values.length !== 1) throw new Error(`${values.length} by-number rows`);
  return values[0];
};
const saveDisabled = (form: Element) =>
  (form.querySelector("[data-panel-save]") as HTMLButtonElement).disabled;
const groupValues = (select: HTMLSelectElement) =>
  [...select.querySelectorAll("optgroup")].map((g) =>
    [...g.querySelectorAll("option")].map((o) => o.value),
  );

it("the chat menu opens on a prompt and Add waits for a pick; by number is above the groups, the groups above the people, each in the server's order", async () => {
  current = LINKED;
  const WORK = "120363000000000002@g.us";
  // Newest first, people and groups mixed, as the server sends them.
  seenChats = [
    { chat: FAMILY, name: "Family", group: true },
    { chat: MOM, name: "Mom", group: false },
    { chat: WORK, name: "Work", group: true },
    { chat: DAD, name: "Dad", group: false },
  ];
  const s = await show({ agents: AGENTS });
  const form = await openAdd(s);
  const menu = chatMenu(form);

  // Nothing picked: no number field, and Add stays disabled even with a name
  // and an agent.
  expect(menu.value()).toBe("");
  expect(form.querySelector('[name="whatsappRowPhone"]')).toBeNull();
  await change(field(form, "whatsappRowName"), "Someone");
  expect((field(form, "whatsappRowAgent") as HTMLSelectElement).value).not.toBe(
    "",
  );
  expect(saveDisabled(form)).toBe(true);

  await menu.open();
  expect(menu.sections()).toEqual([
    ["self", [OWN]],
    ["number", [byNumberOf(menu)]],
    ["groups", [FAMILY, WORK]],
    ["people", [MOM, DAD]],
  ]);

  // By number shows the number field, and a number makes Add ready.
  await pickByNumber(form);
  expect(saveDisabled(form)).toBe(true);
  await change(field(form, "whatsappRowPhone"), "+44 7700 900125");
  expect(saveDisabled(form)).toBe(false);

  // A pick from the list needs no number.
  await menu.pick(WORK);
  expect(form.querySelector('[name="whatsappRowPhone"]')).toBeNull();
  expect(saveDisabled(form)).toBe(false);
});

it("the chat menu leaves out an empty group, and opens on the prompt again after a pick", async () => {
  current = LINKED;
  seenChats = [{ chat: FAMILY, name: "Family", group: true }];
  const s = await show({ agents: AGENTS });
  let form = await openAdd(s);
  let menu = chatMenu(form);
  await menu.open();
  expect(menu.sections().map(([id]) => id)).toEqual([
    "self",
    "number",
    "groups",
  ]);

  await menu.pick(FAMILY);
  expect(menu.value()).toBe(FAMILY);
  // Cancel: the button before Save.
  const cancel =
    form.querySelector("[data-panel-save]")?.previousElementSibling;
  if (!(cancel instanceof HTMLButtonElement)) throw new Error("no cancel");
  await act(async () => {
    fireEvent.click(cancel);
  });
  expect(s.q("[data-whatsapp-add-form]")).toBeNull();
  form = await openAdd(s);
  menu = chatMenu(form);
  expect(menu.value()).toBe("");
  expect(saveDisabled(form)).toBe(true);
});

// Task 92f2af37: with many contacts a chat is found by a search.
it("a search finds a person by number, the member too; a person's number shows beside the name, once", async () => {
  current = LINKED;
  const UNNAMED = "447700900125@s.whatsapp.net";
  const HIDDEN = "99887766554433@lid";
  seenChats = [
    { chat: FAMILY, name: "Family", group: true },
    { chat: DAD, name: "Dad", group: false },
    { chat: UNNAMED, name: "+447700900125", group: false },
    { chat: HIDDEN, name: "Ana", group: false },
  ];
  const s = await show({ agents: AGENTS });
  const menu = chatMenu(await openAdd(s));
  await menu.open();
  const digits = (chat: string) =>
    (menu.row(chat).textContent ?? "").replace(/\D/g, "");
  expect([DAD, UNNAMED, HIDDEN, FAMILY].map(digits)).toEqual([
    "447700900124",
    "447700900125",
    // The id of a hidden number and of a group is no phone number.
    "",
    "",
  ]);
  await menu.search("07700 900124");
  expect(menu.sections()).toEqual([
    ["people", [DAD]],
    ["number", [byNumberOf(menu)]],
  ]);
  await menu.search("+44 7700 900111");
  expect(menu.sections()[0]).toEqual(["self", [OWN]]);
  for (const id of ["99887766", "120363"]) {
    await menu.search(id);
    expect(menu.sections().map(([section]) => section)).toEqual(["number"]);
  }
});

it("a pick of a chat with a name longer than a row's fills in as much of it as the server takes", async () => {
  current = LINKED;
  // One UTF-16 unit more than a character: a cut by units splits the emoji.
  const taken = `${"n".repeat(WHATSAPP_ROUTE_NAME_MAX - 1)}\u{1f3b5}`;
  seenChats = [{ chat: FAMILY, name: `${taken} choir`, group: true }];
  const s = await show({ agents: AGENTS });
  const form = await openAdd(s);
  await chatMenu(form).pick(FAMILY);
  const name = (field(form, "whatsappRowName") as HTMLInputElement).value;
  expect(name).toBe(taken);
  expect(normaliseWhatsAppRouteName(name)).toBe(name);
});

it("by number takes over a searched number that is complete, and nothing else", async () => {
  current = LINKED;
  const s = await show({ agents: AGENTS });
  const form = await openAdd(s);
  const menu = chatMenu(form);
  const phone = () =>
    (field(form, "whatsappRowPhone") as HTMLInputElement).value;
  // With no country code it would go to another person's number.
  for (const query of ["07700 900125", "447700900125", "+44 7700", "Dad"]) {
    await menu.search(query);
    await pickByNumber(form);
    expect(phone(), query).toBe("");
  }
  await menu.search("+44 7700 900125");
  await pickByNumber(form);
  expect(phone()).toBe("+44 7700 900125");
  // A pick with no such search keeps the number that is there.
  await pickByNumber(form);
  expect(phone()).toBe("+44 7700 900125");
  await menu.search("0044 7700 900126");
  await pickByNumber(form);
  expect(phone()).toBe("0044 7700 900126");
});

it("the chat menu cannot open until the seen chats are read; a read that fails still offers the own chat and by number", async () => {
  current = LINKED;
  seenChats = [{ chat: FAMILY, name: "Family", group: true }];
  for (const fails of [false, true]) {
    chatsFail = fails;
    let release = () => {};
    chatsGate = new Promise((resolve) => (release = resolve));
    const s = await show({ agents: AGENTS });
    const menu = chatMenu(await openAdd(s));
    expect(menu.trigger().disabled).toBe(true);
    release();
    await settle();
    expect(menu.trigger().disabled).toBe(false);
    await menu.open();
    expect(menu.sections().map(([id]) => id)).toEqual(
      fails ? ["self", "number"] : ["self", "number", "groups"],
    );
    s.view.unmount();
  }
});

it("the agent picker groups the member's agents by room, in the office's room order and desk order, and starts on the first", async () => {
  current = LINKED;
  const room = (id: string, name: string) =>
    ({ id, name, prompt: null, canCloseWhenEmpty: true }) as RoomWire;
  const placed = (
    id: string,
    roomId: string,
    desk: number,
    userId = "u1",
    access = "office",
  ) => ({ ...agent(id, id, userId, access), roomId, desk }) as AgentInfo;
  const s = await show({
    ...asMember().state,
    // Office order: Beta before Alpha; Empty holds none of the member's.
    rooms: [room("rb", "Beta"), room("rx", "Empty"), room("ra", "Alpha")],
    agents: [
      placed("a1", "ra", 0),
      placed("b2", "rb", 3),
      placed("b1", "rb", 1),
      placed("a-talk", "ra", 2, "u1", "chat"),
      placed("x-other", "rx", 0, "u2"),
    ],
  });
  const form = await openAdd(s);
  const select = field(form, "whatsappRowAgent") as HTMLSelectElement;
  expect(groupValues(select)).toEqual([["b1", "b2"], ["a1"]]);
  expect(select.value).toBe("b1");
});

it("an agent whose room the member does not see is still a choice", async () => {
  current = LINKED;
  const s = await show({
    rooms: [],
    agents: [
      {
        ...agent("lost", "Lost", "u1", "office"),
        roomId: "gone",
        desk: 0,
      } as AgentInfo,
    ],
  });
  const form = await openAdd(s);
  const select = field(form, "whatsappRowAgent") as HTMLSelectElement;
  expect([...select.options].map((o) => o.value)).toEqual(["lost"]);
  expect(select.value).toBe("lost");
});

it("lists the rows with their agent, trigger and a dead marker, and no chat id; Delete is in the Edit form and removes one", async () => {
  current = LINKED;
  rows = [
    {
      id: "r1",
      chat: MOM,
      group: false,
      name: "Mom",
      agentId: "a-office",
      createdAt: 1,
    },
    {
      id: "r2",
      chat: FAMILY,
      group: true,
      name: "Family",
      agentId: "a-std",
      trigger: "mention",
      createdAt: 1,
      dead: "agent_not_yours",
    },
  ];
  const s = await show({ agents: AGENTS });
  const row1 = s.q('[data-whatsapp-row="r1"]');
  expect(row1?.textContent).toContain("Mom");
  expect(row1?.textContent).toContain("Helper");
  expect(s.q('[data-whatsapp-row="r1"] [data-message-route-dead]')).toBeNull();
  expect(
    s
      .q('[data-whatsapp-row="r2"] [data-message-route-dead]')
      ?.getAttribute("data-message-route-dead"),
  ).toBe("agent_not_yours");
  expect(s.q('[data-whatsapp-row="r2"]')?.textContent).not.toContain("120363");

  // Delete asks first (task c6589760).
  const deletes = () =>
    calls.filter((c) => c.method === "DELETE").map((c) => c.path);
  await s.click('[data-whatsapp-row-edit="r1"]');
  expect(s.q("[data-whatsapp-add-form]")?.textContent).toContain(
    "+447700900123",
  );
  await s.click('[data-whatsapp-row-delete="r1"]');
  expect(deletes()).toEqual([]);
  expect(
    s.q('[data-whatsapp-row-delete="r1"]')?.hasAttribute("data-confirm-armed"),
  ).toBe(true);
  await s.click('[data-whatsapp-row-delete="r1"]');
  expect(deletes()).toEqual(["/api/whatsapp/routes/r1"]);
  expect(s.q('[data-whatsapp-row="r1"]')).toBeNull();
  expect(s.q('[data-whatsapp-row="r2"]')).not.toBeNull();
  expect(s.q('[role="alert"]')).toBeNull();
});

it("adds a group from the picker: routed chats left out, the name prefilled, only the member's agents above Chat stop, the trigger sent", async () => {
  current = LINKED;
  rows = [
    {
      id: "r1",
      chat: MOM,
      group: false,
      name: "Mom",
      agentId: "a-office",
      createdAt: 1,
    },
  ];
  seenChats = [
    { chat: MOM, name: "Mom", group: false },
    { chat: FAMILY, name: "Family chat", group: true },
    { chat: "447700900124@s.whatsapp.net", name: "Dad", group: false },
  ];
  const s = await show({ ...asMember().state, agents: AGENTS });
  const form = await openAdd(s);
  const menu = chatMenu(form);
  await menu.open();
  const listed = new Map(menu.sections());
  expect([listed.get("groups"), listed.get("people")]).toEqual([
    [FAMILY],
    [DAD],
  ]);
  const agents = [
    ...(field(form, "whatsappRowAgent") as HTMLSelectElement).options,
  ].map((o) => o.value);
  expect(agents.sort()).toEqual(["a-office", "a-std"]);

  await menu.pick(FAMILY);
  expect((field(form, "whatsappRowName") as HTMLInputElement).value).toBe(
    "Family chat",
  );
  await change(field(form, "whatsappRowAgent"), "a-office");
  expect(s.q("[data-whatsapp-shell-warning]")).toBeNull();
  await change(field(form, "whatsappRowAgent"), "a-std");
  expect(s.q("[data-whatsapp-shell-warning]")).not.toBeNull();
  await s.click('[data-whatsapp-add-form] [data-choice="all"]');
  rowAnswer = async (body) => {
    rows = [
      ...rows,
      {
        id: "r2",
        ...(body as object),
        group: true,
        createdAt: 2,
      } as WhatsAppRoute,
    ];
    return rows.at(-1);
  };
  await s.click("[data-whatsapp-add-form] [data-panel-save]");
  expect(posts().map((c) => c.body)).toEqual([
    {
      chat: FAMILY,
      name: "Family chat",
      agentId: "a-std",
      trigger: "all",
      readOnly: true,
    },
  ]);
  expect(s.q("[data-whatsapp-add-form]")).toBeNull();
  expect(s.q('[data-whatsapp-row="r2"]')).not.toBeNull();
});

// Task 0b53ff37: an office owner may route a chat to any agent.
it("an owner's agent picker offers every agent above Chat stop, another member's too", async () => {
  current = LINKED;
  const s = await show({ agents: AGENTS });
  const form = await openAdd(s);
  const agents = [
    ...(field(form, "whatsappRowAgent") as HTMLSelectElement).options,
  ].map((o) => o.value);
  expect(agents.sort()).toEqual(["a-office", "a-other", "a-std"]);
});

it("adds a contact by number: one POST with the number; a refused number and a taken chat show different lines", async () => {
  current = LINKED;
  const s = await show({ agents: AGENTS });
  const form = await openAdd(s);
  await pickByNumber(form);
  await change(field(form, "whatsappRowPhone"), "+44 7700 900124");
  await change(field(form, "whatsappRowName"), "Dad");
  const lineFor = async (status: number, code: string) => {
    rowAnswer = async () => {
      throw new ApiError(status, code, "refused");
    };
    await s.click("[data-whatsapp-add-form] [data-panel-save]");
    const alert = s.q('[role="alert"]');
    expect(alert, String(status)).not.toBeNull();
    return alert!.textContent;
  };
  const badNumber = await lineFor(400, "invalid_request");
  const taken = await lineFor(409, "conflict");
  expect(badNumber).not.toBe(taken);
  expect(posts().map((c) => c.body)).toEqual([
    {
      phone: "+44 7700 900124",
      name: "Dad",
      agentId: "a-office",
      readOnly: true,
    },
    {
      phone: "+44 7700 900124",
      name: "Dad",
      agentId: "a-office",
      readOnly: true,
    },
  ]);
  // A refused add keeps the form open.
  expect(s.q("[data-whatsapp-add-form]")).not.toBeNull();
});

it("shows no rows card unless linked", async () => {
  const s = await show({ agents: AGENTS });
  expect(s.card()).toBe("unlinked");
  expect(s.q("[data-whatsapp-rows]")).toBeNull();
});

// While a read is out, the card holds the layout this device last saw, so it
// does not grow when the answer arrives (task eeec205a).

function gate(): [Promise<void>, () => Promise<void>] {
  let open!: () => void;
  const held = new Promise<void>((resolve) => (open = resolve));
  return [
    held,
    async () => {
      open();
      await settle();
    },
  ];
}
const route = (id: string): WhatsAppRoute => ({
  id,
  chat: `4477009001${id.slice(1).padStart(2, "0")}@s.whatsapp.net`,
  group: false,
  name: `Contact ${id}`,
  agentId: "a-office",
  createdAt: 1,
});
const routesOf = (n: number) =>
  Array.from({ length: n }, (_, i) => route(`r${i + 1}`));
// Matches outside any held block, that is, what the member can see and use.
function live(root: Element, selector: string): Element[] {
  return [...root.querySelectorAll(selector)].filter(
    (el) => el.closest("[data-reserved]") === null,
  );
}
function heldBlocks(root: Element): Element[] {
  const blocks = [...root.querySelectorAll("[data-reserved]")];
  for (const block of blocks) {
    expect(block.getAttribute("aria-hidden")).toBe("true");
    expect(block.hasAttribute("inert")).toBe(true);
  }
  return blocks;
}
const inHeld = (root: Element, selector: string) =>
  root.querySelectorAll(`[data-reserved] ${selector}`).length;
// The held rows: each one has bars for what it does not know.
const heldRows = (root: Element) =>
  [
    ...root.querySelectorAll("[data-whatsapp-rows] > [data-reserved] > *"),
  ].filter((el) => el.querySelector("[data-placeholder]") !== null);
const section = (s: Awaited<ReturnType<typeof show>>) =>
  s.q("[data-integrations-card=whatsapp]")!;

it("on a first visit, the card holds the link buttons until the status answers, and the live ones take their place", async () => {
  const [held, release] = gate();
  statusGate = held;
  const s = await show();
  expect(s.card()).toBe("loading");
  expect(section(s).getAttribute("aria-busy")).toBe("true");
  expect(heldBlocks(section(s)).length).toBeGreaterThan(0);
  expect(inHeld(section(s), "button")).toBeGreaterThan(0);
  // Nothing held can be used.
  expect(live(section(s), "button")).toHaveLength(0);
  // The unlinked layout has no rows.
  expect(s.q("[data-whatsapp-rows]")).toBeNull();

  await release();
  expect(s.card()).toBe("unlinked");
  expect(section(s).getAttribute("aria-busy")).toBe("false");
  expect(heldBlocks(section(s))).toHaveLength(0);
  expect(live(section(s), "[data-whatsapp-link]")).toHaveLength(1);
  expect(getWhatsAppLayout()).toEqual({ linked: false, rows: 0 });
});

it("a linked load is remembered with its row count, and the next load holds the linked line and that many rows", async () => {
  current = LINKED;
  rows = routesOf(3);
  const first = await show({ agents: AGENTS });
  expect(live(section(first), "[data-whatsapp-row]").length).toBe(3);
  expect(getWhatsAppLayout()).toEqual({ linked: true, rows: 3 });
  first.view.unmount();

  calls = [];
  const [held, release] = gate();
  statusGate = held;
  const [rowsHeld, releaseRows] = gate();
  routesGate = rowsHeld;
  const s = await show({ agents: AGENTS });
  expect(s.card()).toBe("loading");
  expect(heldBlocks(section(s)).length).toBeGreaterThan(0);
  expect(heldRows(section(s)).length).toBe(3);
  expect(inHeld(section(s), "[data-integrations-add]")).toBe(1);
  // Held, not unlinked: no link button anywhere.
  expect(s.q("[data-whatsapp-link]")).toBeNull();
  expect(live(section(s), "button")).toHaveLength(0);

  // The status answers first; the live card holds the count until the rows
  // answer.
  await s.push(LINKED);
  expect(s.card()).toBe("linked");
  expect(s.head()).toBe("connected");
  expect(heldRows(section(s)).length).toBe(3);
  expect(live(section(s), "[data-whatsapp-row]").length).toBe(0);
  await release();
  await releaseRows();
  expect(heldBlocks(section(s)).length).toBe(0);
  expect(live(section(s), "[data-whatsapp-row]").length).toBe(3);
});

it("with the status known, the rows hold the last row count until they answer, and the answer's count is remembered", async () => {
  current = LINKED;
  rows = routesOf(2);
  const first = await show({ agents: AGENTS });
  expect(getWhatsAppLayout()).toEqual({ linked: true, rows: 2 });
  first.view.unmount();

  const [held, release] = gate();
  routesGate = held;
  rows = routesOf(1);
  // A second open in the same page load: the store has the status.
  const s = await show({ agents: AGENTS, whatsappStatus: LINKED });
  expect(s.card()).toBe("linked");
  expect(s.head()).toBe("connected");
  const block = s.q("[data-whatsapp-rows]")!;
  expect(heldBlocks(block).length).toBeGreaterThan(0);
  expect(heldRows(section(s)).length).toBe(2);
  expect(inHeld(block, "[data-integrations-add]")).toBe(1);
  expect(live(block, "button")).toHaveLength(0);

  await release();
  expect(heldBlocks(section(s)).length).toBe(0);
  expect(live(block, "[data-whatsapp-row]").length).toBe(1);
  expect(getWhatsAppLayout()).toEqual({ linked: true, rows: 1 });
});

// A held block paints the real layout grayed out, not an empty box, and
// shows no value it does not know yet: a bar stands in for it (task
// a10fd923, Nil at the sign-off of eeec205a).
function paints(block: Element) {
  const style = (block as HTMLElement).style;
  expect(style.visibility).not.toBe("hidden");
  expect(Number(style.opacity)).toBeGreaterThan(0);
  expect(Number(style.opacity)).toBeLessThan(1);
}
// A row's own text, without its controls.
function rowText(row: Element): string {
  const copy = row.cloneNode(true) as Element;
  for (const el of copy.querySelectorAll("button, select")) el.remove();
  return copy.textContent!.trim();
}
const bars = (root: Element) => root.querySelectorAll("[data-placeholder]");

it("a held linked card paints its line and rows with bars for the number, the connection and each chat", async () => {
  setWhatsAppLayout({ linked: true, rows: 2 });
  statusGate = gate()[0];
  const s = await show({ agents: AGENTS });
  expect(s.card()).toBe("loading");
  const block = heldBlocks(section(s))[0];
  paints(block);
  expect(heldRows(block).length).toBe(2);
  // No number, chat name or connection state it does not know.
  expect(block.textContent).not.toMatch(/[0-9]/);
  expect(block.querySelector("[data-message-source-state]")).toBeNull();
  for (const row of heldRows(block)) {
    expect(rowText(row)).toBe("");
    expect(bars(row).length).toBeGreaterThan(0);
  }
  // The head: bars of its own, for the number and the connection.
  const outsideRows = [...bars(block)].filter(
    (bar) => bar.closest("[data-whatsapp-rows]") === null,
  );
  expect(outsideRows.length).toBe(2);
  // The real controls are there, grayed out and out of reach.
  expect(inHeld(section(s), "select")).toBe(2);
  expect(inHeld(section(s), "[data-integrations-add]")).toBe(1);
  expect(live(section(s), "button").length).toBe(0);
});

it("held rows of a known link paint with a bar for each chat", async () => {
  current = LINKED;
  setWhatsAppLayout({ linked: true, rows: 2 });
  routesGate = gate()[0];
  const s = await show({ agents: AGENTS, whatsappStatus: LINKED });
  const block = s.q("[data-whatsapp-rows]")!;
  const blocks = heldBlocks(block);
  expect(blocks).toHaveLength(1);
  paints(blocks[0]);
  expect(heldRows(section(s)).length).toBe(2);
  expect(blocks[0].textContent).not.toMatch(/[0-9]/);
  for (const row of heldRows(section(s))) {
    expect(rowText(row)).toBe("");
    expect(bars(row).length).toBeGreaterThan(0);
  }
  expect(inHeld(block, "select")).toBe(2);
  expect(live(block, "button").length).toBe(0);
});

it("a held layout keeps at most the row cap", async () => {
  current = LINKED;
  rows = routesOf(WHATSAPP_HELD_ROWS_MAX + 5);
  const first = await show({ agents: AGENTS });
  expect(live(section(first), "[data-whatsapp-row]").length).toBe(
    WHATSAPP_HELD_ROWS_MAX + 5,
  );
  expect(getWhatsAppLayout()).toEqual({
    linked: true,
    rows: WHATSAPP_HELD_ROWS_MAX,
  });
  first.view.unmount();

  statusGate = gate()[0];
  const s = await show({ agents: AGENTS });
  expect(heldRows(section(s)).length).toBe(WHATSAPP_HELD_ROWS_MAX);
});

it("an unlink, a push and a link in progress rewrite the linked flag and keep the row count", async () => {
  current = LINKED;
  rows = routesOf(2);
  const s = await show({ agents: AGENTS });
  expect(getWhatsAppLayout()).toEqual({ linked: true, rows: 2 });

  await s.unlink();
  expect(s.card()).toBe("unlinked");
  expect(getWhatsAppLayout()).toEqual({ linked: false, rows: 2 });

  await s.push({ state: "linking", method: "qr" });
  expect(getWhatsAppLayout()).toEqual({ linked: false, rows: 2 });

  await s.push(LINKED);
  await settle();
  expect(getWhatsAppLayout()).toEqual({ linked: true, rows: 2 });

  // A dead link keeps its card and rows.
  await s.push({ state: "dead", reason: "crash_loop", phone: "447700900111" });
  expect(getWhatsAppLayout()).toEqual({ linked: true, rows: 2 });
});

it("a failed read holds nothing: the error line shows without held space", async () => {
  statusFails = true;
  const s = await show();
  expect(s.q("[role=alert]")).not.toBeNull();
  expect(heldBlocks(section(s))).toHaveLength(0);
  s.view.unmount();

  statusFails = false;
  current = LINKED;
  routesFail = true;
  const r = await show({ agents: AGENTS, whatsappStatus: LINKED });
  const block = r.q("[data-whatsapp-rows]")!;
  expect(block.querySelector("[role=alert]")).not.toBeNull();
  expect(heldBlocks(block)).toHaveLength(0);
});

it("at environment read, the held card holds what the live one shows: no buttons", async () => {
  const member = asMember("read");
  const record = { ...selfUserRecord(null), ...member.record };
  const over = {
    ...member.state,
    users: new Map([[record.name.toLowerCase(), record]]),
    agents: AGENTS,
  };
  // Unlinked: the live card has no button, so nothing holds one.
  statusGate = gate()[0];
  const unlinked = await show(over);
  expect(unlinked.card()).toBe("loading");
  expect(inHeld(section(unlinked), "button")).toBe(0);
  unlinked.view.unmount();

  // Linked: the line and the rows, without Unlink, Delete or Add.
  setWhatsAppLayout({ linked: true, rows: 2 });
  const linked = await show(over);
  expect(heldRows(section(linked)).length).toBe(2);
  expect(inHeld(section(linked), "button")).toBe(0);
});

// A row can carry a prefix (task 70fae82c).
const checkbox = (root: Element, name: string) => {
  const el = root.querySelector(`input[name="${name}"]`);
  if (!(el instanceof HTMLInputElement) || el.type !== "checkbox")
    throw new Error(`no checkbox ${name}`);
  return el;
};
async function toggle(el: HTMLInputElement) {
  await act(async () => {
    fireEvent.click(el);
  });
  await settle();
}
const patches = () => calls.filter((c) => c.method === "PATCH");

it("Add: a row that sends by itself says so in the form, and is added with its prefix", async () => {
  current = LINKED;
  const s = await show({ agents: AGENTS });
  const form = await openAdd(s);
  const text = () => s.q("[data-whatsapp-add-form]")!.textContent;
  expect((field(form, "whatsappRowPrefix") as HTMLInputElement).value).toBe("");
  await pickByNumber(form);
  await change(field(form, "whatsappRowPhone"), "+44 7700 900125");
  await change(field(form, "whatsappRowName"), "Sis");
  await change(field(form, "whatsappRowPrefix"), "[Agent]:");
  await change(field(form, "messageRight"), "draft");
  const before = text();
  await change(field(form, "messageRight"), "auto");
  expect(text()).not.toBe(before);
  await s.click("[data-whatsapp-add-form] [data-panel-save]");
  expect(posts().map((c) => c.body)).toEqual([
    {
      phone: "+44 7700 900125",
      name: "Sis",
      agentId: "a-office",
      readOnly: false,
      sendDirect: true,
      prefix: "[Agent]:",
    },
  ]);
});

it("Edit opens the form on the row as it is, with no chat picker and no right; Save sends one PATCH with the fields, and an empty prefix clears it", async () => {
  current = LINKED;
  rows = [
    {
      id: "r1",
      chat: MOM,
      group: false,
      name: "Mom",
      agentId: "a-std",
      createdAt: 1,
      sendDirect: true,
      prefix: "Bot:",
    },
  ];
  const s = await show({ agents: AGENTS });
  await s.click('[data-whatsapp-row-edit="r1"]');
  const form = s.q("[data-whatsapp-add-form]");
  if (!(form instanceof HTMLElement)) throw new Error("no edit form");
  // The chat cannot change: no picker, and the form names the row.
  expect(form.querySelector("[data-search-picker]")).toBeNull();
  expect((field(form, "whatsappRowName") as HTMLInputElement).value).toBe(
    "Mom",
  );
  expect((field(form, "whatsappRowAgent") as HTMLSelectElement).value).toBe(
    "a-std",
  );
  expect(form.querySelector("[name=messageRight]")).toBeNull();
  expect((field(form, "whatsappRowPrefix") as HTMLInputElement).value).toBe(
    "Bot:",
  );

  await change(field(form, "whatsappRowPrefix"), "");
  await change(field(form, "whatsappRowName"), "Mum");
  await s.click("[data-whatsapp-add-form] [data-panel-save]");
  expect(posts()).toEqual([]);
  expect(patches().map((c) => c.path)).toEqual(["/api/whatsapp/routes/r1"]);
  // No chat and no right: the select of the row is the one place for it.
  expect(patches()[0].body).toEqual({
    name: "Mum",
    agentId: "a-std",
    prefix: "",
    ownMessages: false,
  });
  expect(s.q("[data-whatsapp-add-form]")).toBeNull();
  expect(s.q('[data-whatsapp-row="r1"]')?.textContent).toContain("Mum");
});

it("a refused edit keeps the form open with its line", async () => {
  current = LINKED;
  rows = [
    {
      id: "r1",
      chat: MOM,
      group: false,
      name: "Mom",
      agentId: "a-office",
      createdAt: 1,
    },
  ];
  patchAnswer = async () => {
    throw new ApiError(400, "invalid_request", "refused");
  };
  const s = await show({ agents: AGENTS });
  await s.click('[data-whatsapp-row-edit="r1"]');
  await s.click("[data-whatsapp-add-form] [data-panel-save]");
  expect(patches()).toHaveLength(1);
  expect(s.q("[data-whatsapp-add-form]")).not.toBeNull();
  expect(s.q('[role="alert"]')).not.toBeNull();
});

// The member's own chat first in the picker, and whether the member's own
// messages reach the agent (task 610f7756).

it("the menu lists the member's own chat first, with its number", async () => {
  current = LINKED;
  seenChats = [{ chat: DAD, name: "Dad", group: false }];
  const s = await show({ agents: AGENTS });
  const menu = chatMenu(await openAdd(s));
  await menu.open();
  expect(menu.sections().map(([id]) => id)).toEqual([
    "self",
    "number",
    "people",
  ]);
  expect(menu.row(OWN).textContent).toContain("447700900111");
});

it("the own number is left out once a row has that chat", async () => {
  current = LINKED;
  rows = [
    {
      id: "r1",
      chat: OWN,
      group: false,
      name: "+447700900111",
      agentId: "a-office",
      createdAt: 1,
    },
  ];
  const s = await show({ agents: AGENTS });
  const form = await openAdd(s);
  const menu = chatMenu(form);
  await menu.open();
  expect(menu.sections().map(([id]) => id)).toEqual(["number"]);
});

it("picking the own number fills the name with the number and turns own messages on; the add sends it", async () => {
  current = LINKED;
  const s = await show({ agents: AGENTS });
  const form = await openAdd(s);
  expect(checkbox(form, "whatsappRowOwnMessages").checked).toBe(false);
  await chatMenu(form).pick(OWN);
  expect((field(form, "whatsappRowName") as HTMLInputElement).value).toBe(
    "+447700900111",
  );
  expect(checkbox(form, "whatsappRowOwnMessages").checked).toBe(true);
  rowAnswer = async (body) => {
    rows = [
      ...rows,
      {
        id: "r1",
        group: false,
        createdAt: 2,
        ...(body as object),
      } as WhatsAppRoute,
    ];
    return rows.at(-1);
  };
  await s.click("[data-whatsapp-add-form] [data-panel-save]");
  expect(posts().map((c) => c.body)).toEqual([
    {
      chat: OWN,
      name: "+447700900111",
      agentId: "a-office",
      readOnly: true,
      ownMessages: true,
    },
  ]);
});

it("a pick of another chat after the own number undoes what the own pick filled in", async () => {
  current = LINKED;
  seenChats = [
    { chat: "447700900124@s.whatsapp.net", name: "Dad", group: false },
  ];
  const s = await show({ agents: AGENTS });
  const form = await openAdd(s);
  await chatMenu(form).pick(OWN);
  expect(checkbox(form, "whatsappRowOwnMessages").checked).toBe(true);
  await chatMenu(form).pick(DAD);
  expect((field(form, "whatsappRowName") as HTMLInputElement).value).toBe(
    "Dad",
  );
  expect(checkbox(form, "whatsappRowOwnMessages").checked).toBe(false);
});

it("own messages: off by default and not sent; ticked on another chat it is sent; Edit shows it and sends it on and off", async () => {
  current = LINKED;
  rows = [
    {
      id: "r1",
      chat: MOM,
      group: false,
      name: "Mom",
      agentId: "a-office",
      createdAt: 1,
      ownMessages: true,
    },
  ];
  rowAnswer = async (body) => {
    rows = [
      ...rows,
      {
        id: `r${rows.length + 1}`,
        chat: "447700900124@s.whatsapp.net",
        group: false,
        createdAt: 2,
        ...(body as object),
      } as WhatsAppRoute,
    ];
    return rows.at(-1);
  };
  const s = await show({ agents: AGENTS });
  let form = await openAdd(s);
  await pickByNumber(form);
  await change(field(form, "whatsappRowPhone"), "+44 7700 900124");
  await change(field(form, "whatsappRowName"), "Dad");
  await toggle(checkbox(form, "whatsappRowOwnMessages"));
  await s.click("[data-whatsapp-add-form] [data-panel-save]");
  expect(posts().map((c) => c.body)).toEqual([
    {
      phone: "+44 7700 900124",
      name: "Dad",
      agentId: "a-office",
      readOnly: true,
      ownMessages: true,
    },
  ]);

  await s.click('[data-whatsapp-row-edit="r1"]');
  form = s.q("[data-whatsapp-add-form]") as HTMLElement;
  expect(checkbox(form, "whatsappRowOwnMessages").checked).toBe(true);
  await toggle(checkbox(form, "whatsappRowOwnMessages"));
  await s.click("[data-whatsapp-add-form] [data-panel-save]");
  expect(patches().at(-1)?.body).toMatchObject({ ownMessages: false });

  await s.click('[data-whatsapp-row-edit="r1"]');
  form = s.q("[data-whatsapp-add-form]") as HTMLElement;
  expect(checkbox(form, "whatsappRowOwnMessages").checked).toBe(false);
  await toggle(checkbox(form, "whatsappRowOwnMessages"));
  await s.click("[data-whatsapp-add-form] [data-panel-save]");
  expect(patches().at(-1)?.body).toMatchObject({ ownMessages: true });
  expect(patches()).toHaveLength(2);
});
