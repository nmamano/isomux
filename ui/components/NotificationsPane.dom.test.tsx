// Settings > You > Notifications (ui/components/NotificationsPane.tsx, task
// 04db1d0c): what rings on the member's devices, and where pages also go.
// The devices: PushDevicesBlock.dom.test.tsx. The rows of the Settings list
// and the old address: settings-parts.test.ts, App.integrations-sign-in.
//
// Pins: each menu saves alone and at once; "Off" of agents' answers is no room
// at Push, so the menu and the room switches are one setting; the saved
// Discord address shows only masked; an owner on a member gets the member's
// pages and asks and nothing else; a pack at pager read changes everything
// here but the Discord address, which is one line with no control.
//
// Seam: the real reducer under the page, and a fake office that answers a
// write as the server does: the settings in the response, the record as a
// user_self_updated frame.

import { afterAll, beforeEach, describe, expect, it, test } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";
import { expectMasked } from "../test-support/masked.ts";
import { asData, sentenceValues } from "../test-support/data-values.ts";
import { savedMarkKind, savedMarkOf } from "../test-support/saved-mark.ts";
import { blockShape } from "../test-support/held-shape.ts";

setUpDomTestFile();

const { act, cleanup, fireEvent, render } =
  await import("@testing-library/react");
const { createElement, useReducer } = await import("react");
const { NotificationsPane } = await import("./NotificationsPane.tsx");
const { ApiError, setApiShim } = await import("../api.ts");
const { DispatchCtx, StateCtx, reducer } = await import("../store.tsx");
const { selfUserRecord, stateWithSelfUser } =
  await import("../test-support/language-fixture.tsx");
const { demoApi, seedDemoHeldLayouts } = await import("../demo-server.ts");
const { API_TOKEN_AREAS } = await import("../../shared/api-token-limits.ts");
const { LOBBY_ROOM_ID } = await import("../../shared/types.ts");

type Settings = import("../../shared/contract-shapes.ts").PagerSettingsRes;
type Rec = import("../../shared/types.ts").UserRecord;
type RoomWire = import("../../shared/types.ts").RoomWire;
type View = ReturnType<typeof render>;

const ME = "Tester";
const PATH = `/api/users/${ME}/pager-settings`;
const URL_ = "https://discord.com/api/webhooks/1234/abcdWXYZ";
const MASKED = "https://discord.com/api/webhooks/…WXYZ";

const room = (id: string, type: RoomWire["type"] = "office") =>
  ({ id, name: `Room ${id}`, type, prompt: null }) as RoomWire;
// Hidden rooms are not in the store; "t" is tucked.
const ROOMS = [room(LOBBY_ROOM_ID, "lobby"), room("a"), room("b"), room("t")];

const fake = {
  settings: {} as Settings,
  record: {} as Rec,
  writes: [] as [string, string, unknown][],
  reads: [] as string[],
  // Of a write, before it is stored: may throw, or wait.
  before: (() => {}) as (path: string) => unknown,
  test: { delivered: true } as unknown,
};
let dispatch: (action: Parameters<typeof reducer>[1]) => void = () => {};

beforeEach(() => {
  cleanup();
  window.localStorage.clear();
  fake.settings = {
    webhookUrlMasked: null,
    discordUserId: null,
    repeatMinutes: 5,
    pagesRing: true,
    askRings: "once",
    messageRings: "every",
    answerRings: "every",
  };
  fake.record = { ...selfUserRecord("en"), tucked: ["t"] };
  fake.writes.length = fake.reads.length = 0;
  fake.before = () => {};
  fake.test = { delivered: true };
  setApiShim(async (method, path, body) => {
    if (method === "GET") {
      fake.reads.push(path);
      if (path.endsWith("/pager-settings")) return { ...fake.settings };
      if (path.endsWith("/push-devices")) return { publicKey: "", devices: [] };
      if (path === "/api/me/integration-changes")
        return {
          items: [
            {
              time: Date.now() - 3_600_000,
              by: "Olga",
              kind: "pager",
              action: "set",
            },
            {
              time: Date.now() - 3_600_000,
              by: "Olga",
              kind: "voice",
              action: "set",
            },
          ],
        };
      return {};
    }
    fake.writes.push([method, path, body]);
    await fake.before(path);
    if (method === "POST") return fake.test;
    if (path.endsWith("/pager-settings")) {
      const { webhookUrl, ...rest } = body as Record<string, unknown>;
      fake.settings = {
        ...fake.settings,
        ...rest,
        ...(webhookUrl === undefined
          ? {}
          : { webhookUrlMasked: webhookUrl === null ? null : MASKED }),
      };
      return { ...fake.settings };
    }
    if (path === "/api/me/view/push-rooms") {
      const { pushRooms } = body as { pushRooms: string[] };
      fake.record = {
        ...fake.record,
        pushRooms,
        notifRooms: [...new Set([...fake.record.notifRooms, ...pushRooms])],
      };
      act(() => dispatch({ type: "user_self_updated", user: fake.record }));
      return undefined;
    }
    throw new Error(`no answer for ${method} ${path}`);
  });
});
afterAll(() => {
  setApiShim(null);
  cleanup();
});

async function open(
  over: {
    username?: string;
    member?: string;
    rooms?: RoomWire[];
    record?: Partial<Rec>;
  } = {},
): Promise<View> {
  fake.record = { ...fake.record, ...over.record };
  const base = stateWithSelfUser("en", { rooms: over.rooms ?? ROOMS });
  function Page() {
    const [state, send] = useReducer(reducer, {
      ...base,
      users: new Map([[ME.toLowerCase(), fake.record]]),
      sessionContext: { ...base.sessionContext!, role: fake.record.role },
    });
    dispatch = send;
    return createElement(
      DispatchCtx.Provider,
      { value: send },
      createElement(
        StateCtx.Provider,
        { value: state },
        createElement(NotificationsPane, {
          username: over.username ?? ME,
          member: over.member,
        }),
      ),
    );
  }
  const view = render(createElement(Page));
  await act(async () => {});
  return view;
}

const select = (view: View, id: string) =>
  view.getByTestId(id) as HTMLSelectElement;
async function choose(view: View, id: string, value: string) {
  await act(async () =>
    fireEvent.change(select(view, id), { target: { value } }),
  );
  await act(async () => {});
}
async function click(el: Element) {
  await act(async () => fireEvent.click(el));
  await act(async () => {});
}
const switches = (view: View) =>
  Object.fromEntries(
    view
      .queryAllByTestId("rings-room")
      .map((el) => [
        el.getAttribute("data-room-id"),
        el.getAttribute("aria-checked") === "true",
      ]),
  );
const roomSwitch = (view: View, id: string) =>
  view
    .getAllByTestId("rings-room")
    .find((el) => el.getAttribute("data-room-id") === id)!;
const MENUS = ["rings-pages", "rings-asks", "rings-messages", "rings-answers"];

describe("a menu", () => {
  it("shows the saved value, offers the choices, and saves each at once without the others", async () => {
    const view = await open();
    const values = (id: string) =>
      [...select(view, id).options].map((o) => o.value);
    expect(Object.fromEntries(MENUS.map((id) => [id, values(id)]))).toEqual({
      "rings-pages": [
        "1",
        "5",
        "15",
        "30",
        "60",
        "480",
        "1440",
        "never",
        "off",
      ],
      "rings-asks": ["every", "once", "urgent", "off"],
      "rings-messages": ["every", "once", "off"],
      "rings-answers": ["every", "once", "off"],
    });
    expect(MENUS.slice(0, 3).map((id) => select(view, id).value)).toEqual([
      "5",
      "once",
      "every",
    ]);
    const before = { ...fake.settings };
    for (const [id, value, change] of [
      ["rings-pages", "off", { pagesRing: false }],
      // The interval of before Off is still known to the office.
      ["rings-pages", "never", { pagesRing: true, repeatMinutes: null }],
      ["rings-pages", "60", { repeatMinutes: 60 }],
      ["rings-asks", "urgent", { askRings: "urgent" }],
      ["rings-asks", "off", { askRings: "off" }],
      ["rings-messages", "once", { messageRings: "once" }],
      ["rings-messages", "off", { messageRings: "off" }],
    ] as const) {
      await choose(view, id, value);
      Object.assign(before, change);
      expect([id, value, fake.settings]).toEqual([id, value, before]);
      expect([id, value, select(view, id).value]).toEqual([id, value, value]);
    }
    expect(fake.writes).toHaveLength(7);
  });

  it("offers an interval of the member that is not in the list", async () => {
    fake.settings.repeatMinutes = 42;
    const view = await open();
    expect(select(view, "rings-pages").value).toBe("42");
  });

  // Task b2bfd028.
  it.each([
    ["rings-pages", "5", "never", "off"],
    ["rings-asks", "once", "every", "off"],
    ["rings-messages", "every", "once", "off"],
  ])(
    "%s: its mark says Saved, and a failed change says why and goes back to the stored value",
    async (id, was, next, failed) => {
      const view = await open();
      expect(select(view, id).value).toBe(was);
      expect(savedMarkKind(select(view, id))).toBe("idle");
      await choose(view, id, next);
      expect(savedMarkKind(select(view, id))).toBe("saved");

      const stored = { ...fake.settings };
      fake.before = () => {
        throw new ApiError(500, "internal", "Disk full");
      };
      await choose(view, id, failed);
      expect(fake.settings).toEqual(stored);
      expect(savedMarkKind(select(view, id))).toBe("error");
      expect(savedMarkOf(select(view, id)).textContent).toBe("Disk full");
      expect(select(view, id).value).toBe(next);
    },
  );
});

describe("agents' answers", () => {
  const PUT = "/api/me/view/push-rooms";

  it("is Off with no room at Push; a choice turns on every room of the tab bar, and Off takes them out again", async () => {
    const view = await open();
    expect(select(view, "rings-answers").value).toBe("off");
    // Not the lobby and not a tucked room.
    expect(switches(view)).toEqual({ a: false, b: false });

    await choose(view, "rings-answers", "once");
    expect(fake.settings.answerRings).toBe("once");
    expect([...fake.record.pushRooms].sort()).toEqual(["a", "b"]);
    expect(select(view, "rings-answers").value).toBe("once");
    expect(switches(view)).toEqual({ a: true, b: true });

    await choose(view, "rings-answers", "off");
    expect(fake.record.pushRooms).toEqual([]);
    // Sound stays, and so does the way of before.
    expect([...fake.record.notifRooms].sort()).toEqual(["a", "b"]);
    expect(fake.settings.answerRings).toBe("once");
    expect(select(view, "rings-answers").value).toBe("off");
    expect(switches(view)).toEqual({ a: false, b: false });
  });

  it("between Every and Only the first, no room changes", async () => {
    const view = await open({
      record: { pushRooms: ["a"], notifRooms: ["a"] },
    });
    expect(select(view, "rings-answers").value).toBe("every");
    await choose(view, "rings-answers", "once");
    expect(fake.writes).toEqual([["PATCH", PATH, { answerRings: "once" }]]);
    expect(switches(view)).toEqual({ a: true, b: false });
  });

  it("one tap on a room leaves Off with that room alone, and the last one off is Off", async () => {
    const view = await open();
    await click(roomSwitch(view, "b"));
    expect(fake.writes).toEqual([["PUT", PUT, { pushRooms: ["b"] }]]);
    expect(switches(view)).toEqual({ a: false, b: true });
    expect(select(view, "rings-answers").value).toBe("every");
    await click(roomSwitch(view, "b"));
    expect(fake.record.pushRooms).toEqual([]);
    expect(select(view, "rings-answers").value).toBe("off");
    // The list does not leave under the finger.
    expect(switches(view)).toEqual({ a: false, b: false });
  });

  it("two fast taps both count", async () => {
    let release = () => {};
    const first = new Promise<void>((done) => (release = done));
    fake.before = () => (fake.writes.length === 1 ? first : undefined);
    const view = await open();
    await click(roomSwitch(view, "a"));
    await click(roomSwitch(view, "b"));
    await act(async () => release());
    await act(async () => {});
    expect([...fake.record.pushRooms].sort()).toEqual(["a", "b"]);
    expect(switches(view)).toEqual({ a: true, b: true });
  });

  // A room that comes to such a member rings by this choice
  // (server/push-start.ts), so the menu must not say Off.
  it("with no room on the tab bar it shows the stored choice", async () => {
    fake.settings.answerRings = "once";
    const view = await open({
      rooms: [room(LOBBY_ROOM_ID, "lobby"), room("t")],
    });
    expect(select(view, "rings-answers").value).toBe("once");
    await choose(view, "rings-answers", "every");
    expect(fake.settings).toMatchObject({ answerRings: "every" });
    expect(select(view, "rings-answers").value).toBe("every");
  });

  it("a room that does not save goes back", async () => {
    const view = await open({
      record: { pushRooms: ["a"], notifRooms: ["a"] },
    });
    fake.before = () => {
      throw new ApiError(500, "internal", "Disk full");
    };
    await click(roomSwitch(view, "b"));
    expect(switches(view)).toEqual({ a: true, b: false });
    expect(view.getByTestId("notifications-page").textContent).toContain(
      "Disk full",
    );
  });
});

describe("Discord", () => {
  const openForm = async (view: View) => {
    const button = view.getByTestId("pager-discord-open");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(view.queryByTestId("pager-webhook")).toBeNull();
    await click(button);
    expect(
      view.getByTestId("pager-discord-open").getAttribute("aria-expanded"),
    ).toBe("true");
  };
  const type = (view: View, id: string, value: string) =>
    act(async () =>
      fireEvent.change(view.getByTestId(id), { target: { value } }),
    );

  it("the form saves only what changed, never shows the saved URL, and runs the test send", async () => {
    const view = await open();
    await openForm(view);
    const save = () => view.getByTestId("pager-save") as HTMLButtonElement;
    const send = () => view.getByTestId("pager-test") as HTMLButtonElement;
    // Nothing to save, and nowhere to send a test yet.
    expect([save().disabled, send().disabled]).toEqual([true, true]);
    expect(view.queryByTestId("pager-webhook-remove")).toBeNull();

    await type(view, "pager-webhook", URL_);
    await type(view, "pager-user-id", "112233445566778899");
    await click(save());
    expect(fake.writes).toEqual([
      [
        "PATCH",
        PATH,
        { webhookUrl: URL_, discordUserId: "112233445566778899" },
      ],
    ]);
    const field = view.getByTestId("pager-webhook") as HTMLInputElement;
    expect(field.value).toBe("");
    expectMasked(field);
    expect(view.getByTestId("pager-webhook-current").textContent).toContain(
      "…WXYZ",
    );
    expect(view.container.textContent).not.toContain("abcdWXYZ");

    // A menu saves alone and leaves what is typed in the form.
    await type(view, "pager-user-id", "998877665544332211");
    await choose(view, "rings-pages", "never");
    expect(fake.settings.discordUserId).toBe("112233445566778899");
    expect((view.getByTestId("pager-user-id") as HTMLInputElement).value).toBe(
      "998877665544332211",
    );
    await type(view, "pager-user-id", "112233445566778899");

    await click(send());
    expect(fake.writes.at(-1)).toEqual(["POST", `${PATH}/test`, undefined]);
    expect(view.getByTestId("pager-status").dataset.ok).toBe("true");
    fake.test = { delivered: false, failure: "http_4xx" };
    await click(send());
    expect(view.getByTestId("pager-status").dataset.ok).toBe("false");
  });

  // The server keeps only the mask, so a removed webhook must be copied from
  // Discord again.
  it("asks before it removes the webhook", async () => {
    fake.settings.webhookUrlMasked = MASKED;
    const view = await open();
    await openForm(view);
    const remove = () => view.getByTestId("pager-webhook-remove");
    const armed = () => remove().hasAttribute("data-confirm-armed");
    await click(remove());
    expect([armed(), fake.writes.length]).toEqual([true, 0]);
    await act(async () => fireEvent.keyDown(remove(), { key: "Escape" }));
    expect(armed()).toBe(false);
    await click(remove());
    expect([armed(), fake.writes.length]).toEqual([true, 0]);
    await click(remove());
    expect(fake.writes).toEqual([["PATCH", PATH, { webhookUrl: null }]]);
    expect(view.queryByTestId("pager-webhook-remove")).toBeNull();
  });
});

describe("while the settings load", () => {
  it("reads nothing before the session names the viewer", async () => {
    await open({ username: "" });
    expect(fake.reads).toEqual([]);
    await open();
    expect(fake.reads).toContain(PATH);
  });

  it("shows no value and takes no press", async () => {
    let answer!: (value: unknown) => void;
    const settings = { ...fake.settings };
    setApiShim(async (method, path) => {
      if (method !== "GET") throw new Error(`${method} ${path}`);
      if (path.endsWith("/pager-settings"))
        return new Promise((done) => (answer = done));
      return path.endsWith("/push-devices")
        ? { publicKey: "", devices: [] }
        : {};
    });
    const view = await open();
    const held = (id: string) =>
      select(view, id).closest("[inert]") !== null || select(view, id).disabled;
    expect(MENUS.map((id) => [id, select(view, id).value, held(id)])).toEqual(
      MENUS.map((id) => [id, "", true]),
    );
    await act(async () => answer(settings));
    expect(MENUS.slice(0, 3).map((id) => select(view, id).value)).toEqual([
      "5",
      "once",
      "every",
    ]);
  });

  it("the demo's page holds the layout of its answers", async () => {
    seedDemoHeldLayouts();
    let release!: () => void;
    const gate = new Promise<void>((done) => (release = done));
    let asked = 0;
    setApiShim(async (method, path, body) => {
      asked++;
      await gate;
      return demoApi(method, path, body);
    });
    const view = await open();
    const page = view.getByTestId("notifications-page");
    const shape = () => {
      const copy = page.cloneNode(true) as Element;
      for (const el of [...copy.querySelectorAll("[data-reserved]")].reverse())
        el.replaceWith(...el.childNodes);
      return blockShape(copy);
    };
    const held = shape();
    const hidden = [
      ...page.querySelectorAll<HTMLElement>("[data-reserved]"),
    ].filter((el) => el.style.visibility === "hidden").length;
    expect(asked).toBeGreaterThan(0);
    await act(async () => release());
    for (let i = 0; i < 6; i++)
      await act(async () => new Promise((done) => setTimeout(done, 0)));
    expect({ hidden, held }).toEqual({ hidden: 0, held: shape() });
  });
});

describe("who sees what", () => {
  const shown = (view: View) =>
    [
      "push-devices",
      ...MENUS.slice(0, 3),
      "pager-discord",
      "rings-answers",
      "rings-room",
    ].filter((id) => view.queryAllByTestId(id).length > 0);

  const pack = (over: Partial<Record<string, "read" | "write">>) => {
    const areas: Record<string, string> = {};
    for (const area of API_TOKEN_AREAS) areas[area] = "write";
    for (const [area, level] of Object.entries(over))
      if (level) areas[area] = level;
      else delete areas[area];
    return {
      role: "member",
      pack: { areas, agentCeiling: "office" },
    } as Partial<Rec>;
  };

  test("an owner on a member's page: their pages and asks, on their route, and their name as a value", async () => {
    const MEMBER = "Robin Member";
    const view = await open({ username: "robin", member: MEMBER });
    expect(shown(view)).toEqual(["rings-pages", "rings-asks", "pager-discord"]);
    expect(fake.reads).toEqual(["/api/users/robin/pager-settings"]);
    await choose(view, "rings-asks", "every");
    await click(view.getByTestId("pager-discord-open"));
    await act(async () =>
      fireEvent.change(view.getByTestId("pager-user-id"), {
        target: { value: "112233445566778899" },
      }),
    );
    await click(view.getByTestId("pager-save"));
    expect(fake.writes).toEqual([
      ["PATCH", "/api/users/robin/pager-settings", { askRings: "every" }],
      [
        "PATCH",
        "/api/users/robin/pager-settings",
        { discordUserId: "112233445566778899" },
      ],
    ]);
    const page = view.getByTestId("notifications-page");
    expect(sentenceValues(page, [MEMBER])).toEqual(asData([MEMBER]));
  });

  test("a member whose pack has no 1:1 chats gets no menu for them", async () => {
    const all = [
      "push-devices",
      "rings-pages",
      "rings-asks",
      "rings-messages",
      "pager-discord",
      "rings-answers",
      "rings-room",
    ];
    expect(shown(await open({ record: pack({}) }))).toEqual(all);
    cleanup();
    expect(
      shown(await open({ record: pack({ directMessages: undefined }) })),
    ).toEqual(all.filter((id) => id !== "rings-messages"));
  });

  // Task e721e228: what rings is the member's own phone; the address sends
  // office content to another service.
  test("a pack at pager read chooses what rings, and has a line in place of the Discord form", async () => {
    const record = pack({ pager: "read" });
    const lines: string[] = [];
    for (const webhookUrlMasked of [null, MASKED]) {
      fake.settings = {
        ...fake.settings,
        webhookUrlMasked,
        discordUserId: webhookUrlMasked && "4242",
      };
      const view = await open({ record });
      const row = view.getByTestId("pager-discord");
      expect(row.querySelectorAll("button, input").length).toBe(0);
      const line = view.getByTestId("pager-discord-locked");
      expect(row.contains(line)).toBe(true);
      lines.push(line.textContent ?? "");
      expect(view.queryByTestId("pager-webhook")).toBeNull();
      expect(row.textContent).not.toContain("WXYZ");
      cleanup();
    }
    // The line says whether an address is saved.
    expect(lines.map((text) => text.trim() !== "")).toEqual([true, true]);
    expect(lines[0]).not.toBe(lines[1]);

    const view = await open({ record });
    for (const [id, value, change] of [
      ["rings-pages", "off", { pagesRing: false }],
      ["rings-asks", "every", { askRings: "every" }],
      ["rings-messages", "off", { messageRings: "off" }],
    ] as const) {
      expect([id, select(view, id).disabled]).toEqual([id, false]);
      await choose(view, id, value);
      expect(fake.writes.at(-1)).toEqual(["PATCH", PATH, change]);
      expect([id, select(view, id).value]).toEqual([id, value]);
    }
    await click(roomSwitch(view, "a"));
    expect(fake.record.pushRooms).toEqual(["a"]);
    expect(select(view, "rings-answers").disabled).toBe(false);
    await choose(view, "rings-answers", "once");
    expect(fake.settings.answerRings).toBe("once");
    cleanup();

    // The next visit holds the line of the last answer while it loads.
    setApiShim(() => new Promise(() => {}));
    const loading = await open({ record });
    expect(loading.getByTestId("pager-discord-locked").textContent).toBe(
      lines[1],
    );
    expect(loading.queryByTestId("pager-discord-open")).toBeNull();
  });

  test("a pack at pager write has the Discord form and no line", async () => {
    const view = await open({ record: pack({ pager: "write" }) });
    expect(view.queryByTestId("pager-discord-locked")).toBeNull();
    await click(view.getByTestId("pager-discord-open"));
    for (const id of ["pager-webhook", "pager-user-id"])
      expect((view.getByTestId(id) as HTMLInputElement).disabled).toBe(false);
  });
});

test("the page lists what others changed here for the viewer, and ends with the request for another place", async () => {
  const view = await open();
  const changes = [
    ...view.container.querySelectorAll("[data-integration-change]"),
  ];
  // Not the change of the voice.
  expect(changes).toHaveLength(1);
  expect(changes[0].textContent).toContain("Olga");
  expect(
    view.container.querySelectorAll("[data-request-support]"),
  ).toHaveLength(1);
});
