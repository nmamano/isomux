// Settings drill-in (task 1f79f2e3), part two: your own member parts are flat
// rows of the You group, and Members > yourself selects You > General; a room
// drills in like a member; a phone goes Settings list > item parts > part.
// The order of the whole list, the office's own parts and your Looks are in
// UserSettingsView.office-self.dom.test.tsx.
// Members are in UserSettingsView.drill-in.dom.test.tsx; the setup and the DOM
// contract in ui/test-support/drill-in-fixture.tsx.

import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { setUpDomTestFile } from "../test-support/dom.ts";

setUpDomTestFile();

const { ApiError, setApiShim } = await import("../api.ts");
const { en } = await import("../../shared/i18n/en.ts");
const { LOBBY_ROOM_ID } = await import("../../shared/types.ts");
const {
  ROOM,
  STEPHEN,
  backRow,
  body,
  bodies,
  click,
  current,
  dirty,
  discardPrompt,
  expectItemBackRow,
  inputWith,
  item,
  mount,
  openPart,
  page,
  partRow,
  parts,
  phoneBack,
  resetDrillIn,
  save,
  settle,
  setRefuse,
  sidebarRow,
  textarea,
  type,
} = await import("../test-support/drill-in-fixture.tsx");

beforeEach(resetDrillIn);
afterAll(() => setApiShim(null));

describe("yourself", () => {
  it("an owner: your parts are flat rows of the You group; selecting one is not a drill-in", async () => {
    const view = await mount({
      initialTarget: { kind: "user", id: "u1", part: "rooms" },
    });
    expect({
      item: item(view),
      parts: parts(view),
      current: current(view),
      bodies: bodies(view),
      back: backRow(view) !== null,
      officeRow: sidebarRow(view, "office:general") !== null,
    }).toEqual({
      item: null,
      // Task 12c796b2: an owner may give themself an OS user.
      parts: [
        "general",
        "instructions",
        "looks",
        "access",
        "signIn",
        "rooms",
        "notifications",
        "osUser",
      ],
      current: ["rooms"],
      bodies: ["rooms"],
      back: false,
      officeRow: true,
    });
    view.unmount();
  });

  it("a member gets every part but Access and OS user", async () => {
    const view = await mount(
      { initialTarget: { kind: "user", id: "u1" } },
      {},
      "member",
    );
    expect(parts(view)).toEqual([
      "general",
      "instructions",
      "looks",
      "signIn",
      "rooms",
      "notifications",
    ]);
    view.unmount();
  });

  it("Members > yourself selects You > General", async () => {
    const view = await mount({
      initialTarget: { kind: "section", section: "recording" },
    });
    // Open the roster, then click your own row in it.
    await click(
      view.baseElement.querySelector('[data-sidebar-group-toggle="members"]'),
    );
    const selfRow = [...view.baseElement.querySelectorAll("button")].find(
      (b) =>
        !b.hasAttribute("data-settings-part") &&
        b.textContent?.includes("Tester"),
    );
    await click(selfRow ?? null);
    expect({
      item: item(view),
      current: current(view),
      bodies: bodies(view),
    }).toEqual({ item: null, current: ["general"], bodies: ["general"] });
    view.unmount();
  });

  it("an edit moves with you between your rows with its dot; This device, which is no part of your form, asks first", async () => {
    const view = await mount({ initialTarget: { kind: "user", id: "u1" } });
    await type(inputWith(body(view, "general"), "Tester"), "Testy");
    await openPart(view, "instructions");
    expect({
      dirty: dirty(view),
      prompt: discardPrompt(view) !== null,
    }).toEqual({ dirty: ["general"], prompt: false });
    await openPart(view, "general");
    expect(inputWith(body(view, "general"), "Testy")).not.toBeNull();
    await click(sidebarRow(view, "device"));
    expect({
      prompt: discardPrompt(view) !== null,
      current: current(view),
    }).toEqual({ prompt: true, current: ["general"] });
    view.unmount();
  });
  it("a change to your own record keeps the pane that shows and its unsaved edit", async () => {
    // Your record changes under the page (a tab reordered on your phone)
    // while you edit another pane: the page must not start again.
    const props = {
      initialTarget: { kind: "section", section: "device" },
    };
    const view = await mount(props);
    const field = () =>
      view.container.querySelector<HTMLInputElement>(
        `input[placeholder="${en["settings.device.placeholder"]}"]`,
      );
    await type(field(), "Desk laptop");
    view.rerender(page(props, {}, "owner", { order: [ROOM.id] }));
    await settle();
    expect(field()?.value).toBe("Desk laptop");
    // The same while one of your own rows shows: its edit stays too.
    view.unmount();
    const own = await mount({ initialTarget: { kind: "user", id: "u1" } });
    await type(inputWith(body(own, "general"), "Tester"), "Testy");
    own.rerender(
      page({ initialTarget: { kind: "user", id: "u1" } }, {}, "owner", {
        order: [ROOM.id],
      }),
    );
    await settle();
    expect(inputWith(body(own, "general"), "Testy")).not.toBeNull();
    own.unmount();
  });
});

// Task 04db1d0c: Rooms holds the level Push, and Notifications what it does.
describe("the way from a room's level to the notifications", () => {
  const from = {
    "your Rooms": { kind: "user", id: "u1", part: "rooms" },
    "a room's view": { kind: "room", roomId: ROOM.id, part: "view" },
  };
  const button = (view: Awaited<ReturnType<typeof mount>>) =>
    view.baseElement.querySelector('[data-testid="open-notifications"]');

  it.each(Object.entries(from))(
    "a button in %s opens your Notifications",
    async (_, initialTarget) => {
      const view = await mount({ initialTarget });
      await click(button(view));
      expect({
        item: item(view),
        current: current(view),
        bodies: bodies(view),
        // Each control saves at once.
        save: view.baseElement.querySelector("[data-settings-footer]"),
      }).toEqual({
        item: null,
        current: ["notifications"],
        bodies: ["notifications"],
        save: null,
      });
      view.unmount();
    },
  );

  it("is absent, as the page is, for a pack with no right to the settings", async () => {
    const pack = {
      areas: { office: "write", rooms: "write" },
      agentCeiling: "office",
    } as const;
    for (const [where, initialTarget] of Object.entries(from)) {
      const view = await mount({ initialTarget }, {}, "member", {
        allowedRooms: [ROOM.id],
        pack,
      });
      // The level itself is there.
      expect([
        where,
        view.baseElement.querySelector("[data-view-level]") !== null,
        button(view),
      ]).toEqual([where, true, null]);
      view.unmount();
    }
  });
});

describe("a room, drilled in from Rooms", () => {
  it("lists General, Instructions and memory, Looks and Your view, each with its fields; General is name, folder, then Delete; the lobby has no Looks", async () => {
    const view = await mount({
      initialTarget: { kind: "room", roomId: ROOM.id },
    });
    const general = body(view, "general");
    // General's fields in page order, each by what it is.
    const fields = [
      ...(general?.querySelectorAll("input, [data-room-decor], button") ?? []),
    ]
      .map((el) =>
        el.closest("[data-room-decor]")
          ? "look"
          : el.getAttribute("data-room-setting") === "cwd"
            ? "folder"
            : el.tagName === "INPUT"
              ? "name"
              : el.textContent === en["settings.room.deleteEmpty"]
                ? "delete"
                : null,
      )
      .filter((f, i, all) => f !== null && f !== all[i - 1]);
    const seen: Record<string, unknown> = {
      item: item(view),
      parts: parts(view),
      current: current(view),
      back: backRow(view) !== null,
      fields,
    };
    await openPart(view, "looks");
    seen.lookInLooks =
      body(view, "looks")?.querySelector("[data-room-decor]") !== null;
    await openPart(view, "instructions");
    seen.promptInInstructions = textarea(body(view, "instructions")) !== null;
    await openPart(view, "view");
    seen.levelInView =
      body(view, "view")?.querySelector(
        '[role="radiogroup"][data-view-level]',
      ) !== null;
    expect(seen).toEqual({
      item: "room:r1",
      parts: ["general", "instructions", "looks", "view"],
      current: ["general"],
      back: true,
      fields: ["name", "folder", "delete"],
      lookInLooks: true,
      promptInInstructions: true,
      levelInView: true,
    });
    view.unmount();

    const lobby = await mount({
      initialTarget: { kind: "room", roomId: LOBBY_ROOM_ID },
    });
    expect(parts(lobby)).toEqual(["general", "instructions"]);
    lobby.unmount();
  });

  it("a refused folder, saved from Instructions and memory, opens General; the edit's dot stays", async () => {
    setRefuse({
      route: `PATCH /api/rooms/${ROOM.id}`,
      error: new ApiError(422, "invalid_request", "fixture: bad folder"),
    });
    const view = await mount({
      initialTarget: { kind: "room", roomId: ROOM.id },
    });
    await type(
      body(view, "general")?.querySelector('[data-room-setting="cwd"]') ?? null,
      "/nowhere",
    );
    await openPart(view, "instructions");
    expect(dirty(view)).toEqual(["general"]);
    await save(view);
    expect({ current: current(view), dirty: dirty(view) }).toEqual({
      current: ["general"],
      dirty: ["general"],
    });
    view.unmount();
  });
});

describe("on a phone", () => {
  it("Settings list > the member's parts > a part, and back up the same way", async () => {
    const view = await mount(
      { initialTarget: { kind: "user", id: STEPHEN.id, part: null } },
      { isMobile: true },
    );
    expect({
      item: item(view),
      parts: parts(view).length,
      bodies: bodies(view),
      back: backRow(view) !== null,
    }).toEqual({ item: "user:u2", parts: 8, bodies: [], back: true });
    await click(partRow(view, "osUser"));
    expect({
      parts: parts(view).length,
      bodies: bodies(view),
      phoneBack: phoneBack(view) !== null,
    }).toEqual({ parts: 0, bodies: ["osUser"], phoneBack: true });
    await click(phoneBack(view));
    expect({ parts: parts(view).length, bodies: bodies(view) }).toEqual({
      parts: 8,
      bodies: [],
    });
    await click(backRow(view));
    expect({
      item: item(view),
      officeRow: sidebarRow(view, "office:general") !== null,
    }).toEqual({ item: null, officeRow: true });
    view.unmount();
  });

  it("a member's and a room's open part has a back row that names the item's settings, not the bare name (task 9ec5ce17)", async () => {
    const member = await mount(
      { initialTarget: { kind: "user", id: STEPHEN.id, part: "osUser" } },
      { isMobile: true },
    );
    expect(bodies(member)).toEqual(["osUser"]);
    expectItemBackRow(member, STEPHEN.name);
    member.unmount();

    const room = await mount(
      { initialTarget: { kind: "room", roomId: ROOM.id, part: "general" } },
      { isMobile: true },
    );
    expect(bodies(room)).toEqual(["general"]);
    expectItemBackRow(room, ROOM.name);
    room.unmount();
  });
});
